#[cfg(test)]
mod tests {
    use super::*;

    // Gateway integration tests share GW_STATE; serialize them.
    static GW_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn gw_test_guard() -> std::sync::MutexGuard<'static, ()> {
        GW_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn test_failover_safe_and_sse_truncation() {
        assert!(!failover_safe_class(UpstreamErrClass::ServerError));
        assert!(!failover_safe_class(UpstreamErrClass::NonPenaltyClient));
        assert!(failover_safe_class(UpstreamErrClass::HardCredit));
        assert!(failover_safe_class(UpstreamErrClass::SoftRate));
        assert!(!is_retryable_error_body(500, b"{}"));
        assert!(!is_retryable_error_body(408, b"{}"));
        assert!(explicit_auth_reject(br#"{"error":"invalid api key"}"#));
        assert!(!explicit_auth_reject(br#"{"error":"forbidden"}"#));
        let rt = crate::try_runtime().unwrap();
        rt.block_on(async {
            // truncated openai stream: collector returns error, not fake stop
            let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![
                Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}\n\n".to_vec()),
            ];
            let v = collect_openai_sse_to_json(b"", futures_util::stream::iter(chunks), "m", 5).await;
            assert_eq!(v["error"]["type"], "upstream_stream_truncated", "{}", v);
            // complete stream still collects normally
            let chunks2: Vec<Result<Vec<u8>, std::io::Error>> = vec![
                Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".to_vec()),
            ];
            let v2 = collect_openai_sse_to_json(b"", futures_util::stream::iter(chunks2), "m", 5).await;
            assert_eq!(v2["choices"][0]["finish_reason"], "stop", "{}", v2);
            // truncated anthropic / responses collectors
            let c3: Vec<Result<Vec<u8>, std::io::Error>> = vec![
                Ok(b"data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"x\"}}\n\n".to_vec()),
            ];
            let v3 = collect_anthropic_sse_to_json(b"", futures_util::stream::iter(c3), "m", 5).await;
            assert_eq!(v3["error"]["type"], "upstream_stream_truncated", "{}", v3);
            let c4: Vec<Result<Vec<u8>, std::io::Error>> = vec![
                Ok(b"data: {\"type\":\"response.output_text.delta\",\"delta\":\"x\"}\n\n".to_vec()),
            ];
            let v4 = collect_responses_sse_to_json(b"", futures_util::stream::iter(c4), "m", 5).await;
            assert_eq!(v4["error"]["type"], "upstream_stream_truncated", "{}", v4);
        });
    }

    #[test]
    fn test_r32_idempotency_key_derived_per_origin() {
        let a = derived_idempotency_key("client-key-1", "https://a.example");
        let a2 = derived_idempotency_key("client-key-1", "https://a.example/");
        let b = derived_idempotency_key("client-key-1", "https://b.example");
        assert_eq!(a, a2, "same origin retry must dedupe");
        assert_ne!(a, b, "cross-origin must not share the key");
        assert!(!a.contains("client-key-1"), "raw client key must not leak");
    }
    #[test]
    fn test_r51_app_locked_rejects_gateway_mutation() {
        let _g = gw_test_guard();
        set_app_locked(true);
        let r: Value = serde_json::from_str(&gateway_sync_routes_json("{}")).unwrap();
        set_app_locked(false);
        assert_eq!(r["ok"], false);
        assert_eq!(r["reasonCode"], "app_locked");
    }
    #[test]
    fn test_r25_chunked_eof_header_is_error_not_body() {
        let rt = crate::try_runtime().unwrap();
        rt.block_on(async {
            // truncated chunk header then FIN
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                let (sock, _) = listener.accept().await.unwrap();
                let mut sock = GwStream::Plain(sock);
                let mut reader = BufReader::with_capacity(8192, &mut sock);
                let mut headers = HashMap::new();
                headers.insert("transfer-encoding".to_string(), "chunked".to_string());
                read_http_body(&mut reader, &headers).await.map(|(b, _)| b)
            });
            let mut client = TcpStream::connect(addr).await.unwrap();
            client.write_all(b"5\r\nhello\r\n").await.unwrap();
            client.shutdown().await.unwrap();
            let res = srv.await.unwrap();
            assert!(res.is_err(), "chunk EOF must error, not forward truncated body: {:?}", res.map(|b| b.len()));
            // well-formed chunked still parses
            let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr2 = listener2.local_addr().unwrap();
            let srv2 = tokio::spawn(async move {
                let (sock, _) = listener2.accept().await.unwrap();
                let mut sock = GwStream::Plain(sock);
                let mut reader = BufReader::with_capacity(8192, &mut sock);
                let mut headers = HashMap::new();
                headers.insert("transfer-encoding".to_string(), "chunked".to_string());
                read_http_body(&mut reader, &headers).await.map(|(b, _)| b)
            });
            let mut client2 = TcpStream::connect(addr2).await.unwrap();
            client2.write_all(b"5\r\nhello\r\n0\r\n\r\n").await.unwrap();
            assert_eq!(srv2.await.unwrap().unwrap(), b"hello");
        });
    }
    #[test]
    fn test_sse_payload_reader_first_chunk_split_and_cap() {
        let rt = crate::try_runtime().unwrap();
        rt.block_on(async {
            // first_chunk holds a partial line; stream completes it + [DONE] + junk lines
            let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![
                Ok(b"1}\n\ndata: [DONE]\n: ping\ndata: {\"b\":2}\n".to_vec()),
            ];
            let mut stream = futures_util::stream::iter(chunks);
            let mut rdr = SsePayloadReader::new(b"event: x\ndata: {\"a\":", None);
            let b1 = rdr.next_batch(&mut stream, 5).await.unwrap();
            assert!(b1.is_empty());
            let b2 = rdr.next_batch(&mut stream, 5).await.unwrap();
            assert_eq!(b2.len(), 2);
            assert_eq!(b2[0]["a"], 1);
            assert_eq!(b2[1]["b"], 2);
            assert!(rdr.next_batch(&mut stream, 5).await.is_none());
            // cap: checked before a read, first_chunk still consumed
            let chunks2: Vec<Result<Vec<u8>, std::io::Error>> = vec![Ok(b"data: {\"c\":3}\n".to_vec())];
            let mut stream2 = futures_util::stream::iter(chunks2);
            let mut rdr2 = SsePayloadReader::new(b"data: {\"d\":4}\n", Some(4));
            let c1 = rdr2.next_batch(&mut stream2, 5).await.unwrap();
            assert_eq!(c1.len(), 1);
            assert!(rdr2.next_batch(&mut stream2, 5).await.is_none());
        });
    }
    async fn send_raw_http(port: u16, raw: &str) -> String {
        let mut s = TcpStream::connect(format!("127.0.0.1:{}", port)).await.unwrap();
        s.write_all(raw.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).to_string()
    }
    async fn spawn_mock_upstream(status: u16, ct: &'static str, body: &'static str) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let p = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            for _ in 0..8 {
                if let Ok((sock, _)) = l.accept().await {
                    let mut sock = GwStream::Plain(sock);
                    let _ = read_http_request(&mut sock).await;
                    write_bytes_response(&mut sock, status, ct, &[], body.as_bytes()).await;
                }
            }
        });
        p
    }
    #[test]
    fn test_gateway_port_change_no_zombie_listener() {
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let free_port = || rt.block_on(async {
            let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let p = tmp.local_addr().unwrap().port(); drop(tmp); p
        });
        let (p1, p2) = (free_port(), free_port());
        let req = |port: u16| json!({
            "port": port, "allowLan": false, "apiKey": "gw-test-key-123456",
            "strategy": "smart", "routes": []
        }).to_string();
        let can_connect = |port: u16| rt.block_on(async {
            tokio::time::timeout(Duration::from_millis(800),
                TcpStream::connect(format!("127.0.0.1:{}", port))).await
                .map(|r| r.is_ok()).unwrap_or(false)
        });
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&req(p1))).unwrap()["ok"], true);
        assert!(can_connect(p1));
        // 改端口: 返回成功时旧端口必须已拒绝连接(无僵尸监听)
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&req(p2))).unwrap()["ok"], true);
        assert!(!can_connect(p1), "old port zombie listener");
        assert!(can_connect(p2));
        // 同址重启
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&req(p2))).unwrap()["ok"], true);
        assert!(can_connect(p2));
        // 停止: 返回成功时端口必须已不可连
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
        assert!(!can_connect(p2), "stopped port still accepting");
    }
    #[test]
    fn tradeoff_b7_lan_tls_pinning_and_plaintext_rules() {
        // 明文拒绝判定：TLS 开+非回环+明文才拒；回环/TLS/默认关不拒
        assert!(lan_plaintext_forbidden(true, false, b'G'));
        assert!(!lan_plaintext_forbidden(true, false, 0x16));
        assert!(!lan_plaintext_forbidden(true, true, b'G'));
        assert!(!lan_plaintext_forbidden(false, false, b'G'));
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let start_req = json!({
            "port": gw_port, "allowLan": true, "lanTls": true,
            "apiKey": "gw-test-key-123456", "strategy": "smart", "routes": []
        }).to_string();
        let start_v: Value = serde_json::from_str(&gateway_start_json(&start_req)).unwrap();
        assert_eq!(start_v["ok"], true, "{}", start_v);
        assert_eq!(start_v["lanTls"], true);
        let fp = start_v["tlsFingerprint"].as_str().unwrap_or("").to_string();
        assert_eq!(fp.replace(':', "").len(), 64, "SHA-256 fingerprint: {}", fp);
        let status_v: Value = serde_json::from_str(&gateway_status_json()).unwrap();
        assert_eq!(status_v["tlsFingerprint"], fp);
        rt.block_on(async {
            // 回环明文不变（现有本机连接不破坏）
            let plain = send_raw_http(gw_port, &format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", gw_port)).await;
            assert!(plain.starts_with("HTTP/1.1 200"), "loopback plain must stay: {}", plain);
            // 指纹 pinning 客户端真握手 + health
            #[derive(Debug)]
            struct PinVerifier(String);
            impl rustls::client::danger::ServerCertVerifier for PinVerifier {
                fn verify_server_cert(&self, end_entity: &rustls::pki_types::CertificateDer<'_>,
                    _i: &[rustls::pki_types::CertificateDer<'_>],
                    _n: &rustls::pki_types::ServerName<'_>, _o: &[u8],
                    _t: rustls::pki_types::UnixTime)
                    -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
                    if tls_fingerprint_hex(end_entity.as_ref()) == self.0 {
                        Ok(rustls::client::danger::ServerCertVerified::assertion())
                    } else {
                        Err(rustls::Error::General("fingerprint pin mismatch".into()))
                    }
                }
                fn verify_tls12_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>,
                    d: &rustls::DigitallySignedStruct)
                    -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
                    rustls::crypto::verify_tls12_signature(m, c, d,
                        &rustls::crypto::ring::default_provider().signature_verification_algorithms)
                }
                fn verify_tls13_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>,
                    d: &rustls::DigitallySignedStruct)
                    -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
                    rustls::crypto::verify_tls13_signature(m, c, d,
                        &rustls::crypto::ring::default_provider().signature_verification_algorithms)
                }
                fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
                    rustls::crypto::ring::default_provider()
                        .signature_verification_algorithms.supported_schemes()
                }
            }
            let mk_client = |pin: String| {
                let provider = Arc::new(rustls::crypto::ring::default_provider());
                let cfg = rustls::ClientConfig::builder_with_provider(provider)
                    .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12]).unwrap()
                    .dangerous().with_custom_certificate_verifier(Arc::new(PinVerifier(pin)))
                    .with_no_client_auth();
                tokio_rustls::TlsConnector::from(Arc::new(cfg))
            };
            let server_name = rustls::pki_types::ServerName::try_from("localhost").unwrap();
            let sock = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
            let mut tls = mk_client(fp.clone()).connect(server_name.clone(), sock).await
                .expect("pinned TLS handshake must succeed");
            tls.write_all(format!("GET /health HTTP/1.1\r\nHost: localhost:{}\r\nConnection: close\r\n\r\n", gw_port).as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            tls.read_to_end(&mut buf).await.unwrap();
            assert!(String::from_utf8_lossy(&buf).starts_with("HTTP/1.1 200"), "TLS health: {}", String::from_utf8_lossy(&buf));
            // 错指纹 pinning 必须握手失败
            let sock2 = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
            let bad = mk_client("00:11:22:33".to_string()).connect(server_name, sock2).await;
            assert!(bad.is_err(), "wrong fingerprint must be rejected");
        });
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
    }

    #[test]
    fn tradeoff_b7_tls_cert_failure_stops_previous_plaintext_gateway() {
        // P1-1: 旧明文网关运行中开启 TLS 且证书落盘失败时，必须停旧
        // 网关并如实回 running=false，绝不留明文监听让 UI 误报已停。
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let plain_req = json!({
            "port": gw_port, "allowLan": true, "lanTls": false,
            "apiKey": "gw-test-key-123456", "strategy": "smart", "routes": []
        }).to_string();
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&plain_req)).unwrap()["ok"], true);
        let can_connect = |port: u16| rt.block_on(async {
            tokio::time::timeout(Duration::from_millis(800),
                TcpStream::connect(format!("127.0.0.1:{}", port))).await
                .map(|r| r.is_ok()).unwrap_or(false)
        });
        assert!(can_connect(gw_port), "plaintext gateway must be running first");
        // stateFile 父目录不存在 -> 证书落盘必失败
        let tls_req = json!({
            "port": gw_port, "allowLan": true, "lanTls": true,
            "apiKey": "gw-test-key-123456", "strategy": "smart", "routes": [],
            "stateFile": "/mirror-nonexistent-dir-xyz/state.json"
        }).to_string();
        let v: Value = serde_json::from_str(&gateway_start_json(&tls_req)).unwrap();
        assert_eq!(v["ok"], false, "{}", v);
        assert_eq!(v["reasonCode"], "tls_cert_failed", "{}", v);
        assert_eq!(v["running"], false, "{}", v);
        assert_eq!(v["stoppedPrevious"], true, "{}", v);
        assert!(v["error"].as_str().unwrap_or("").contains("已停止旧网关"), "{}", v);
        assert!(v["error"].as_str().unwrap_or("").contains("未回落明文"), "{}", v);
        let status_v: Value = serde_json::from_str(&gateway_status_json()).unwrap();
        assert_eq!(status_v["running"], false, "{}", status_v);
        assert!(!can_connect(gw_port), "old plaintext listener must be stopped");
        let _ = gateway_stop_json();
    }

    #[test]
    fn test_self_test_slow_stream_early_terminal_exit() {
        // Q P0 慢流18s同源提级：终局标记已到、上游不关连接拖尾时，
        // 自检读必须立即返回，不得等满 18s 单项上限。
        let _gw_guard = gw_test_guard();
        SELF_TEST_CANCEL.store(false, Ordering::SeqCst);
        let rt = try_runtime().unwrap();
        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await;
                tokio::time::sleep(Duration::from_secs(30)).await;
            });
            let mut client = TcpStream::connect(addr).await.unwrap();
            let t0 = std::time::Instant::now();
            let (buf, st) = read_self_test_inner(
                &mut client, 2 * 1024 * 1024,
                tokio::time::Instant::now() + Duration::from_secs(18),
                tokio::time::Instant::now() + Duration::from_secs(90),
                true,
            ).await;
            assert_eq!(st, "terminal");
            assert!(t0.elapsed() < Duration::from_secs(3),
                "early terminal must not wait 18s, took {:?}", t0.elapsed());
            assert!(String::from_utf8_lossy(&buf).contains("[DONE]"));
        });
    }

    #[test]
    fn test_breaker_account_isolation() {
        // Q P0 breaker 账号隔离：键 = stId::acctId|model，
        // A 账号熔断不得连带同站 B 账号/同账号其它模型。
        let ck_a = "st_iso::acct_a|gpt-x";
        let ck_b = "st_iso::acct_b|gpt-x";
        let ck_a2 = "st_iso::acct_a|gpt-y";
        for ck in [ck_a, ck_b, ck_a2] { BREAKER_MAP.remove(ck); }
        breaker_record_fail(ck_a, "net", 60_000, true);
        assert!(breaker_is_open(ck_a, now_ms()));
        assert!(!breaker_is_open(ck_b, now_ms()), "acct_b must not inherit acct_a breaker");
        assert!(!breaker_is_open(ck_a2, now_ms()), "other model must not inherit breaker");
        breaker_record_ok(ck_a);
        assert!(!breaker_is_open(ck_a, now_ms()));
        for ck in [ck_a, ck_b, ck_a2] { BREAKER_MAP.remove(ck); }
    }

    #[test]
    fn test_gateway_self_test_cancel_progress_and_concurrency_guard() {
        // 自检卡死修复：慢上游拖住流式真测时，进度可查、并发第二次
        // 被拒、取消后秒回 cancelled（不再串行等满单项/总超时）。
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let up_port = rt.block_on(async {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let p = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                for _ in 0..4 {
                    if let Ok((sock, _)) = l.accept().await {
                        tokio::spawn(async move {
                            let mut sock = GwStream::Plain(sock);
                            let _ = read_http_request(&mut sock).await;
                            tokio::time::sleep(Duration::from_secs(30)).await;
                        });
                    }
                }
            });
            p
        });
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let start_req = json!({
            "port": gw_port, "allowLan": false, "apiKey": "gw-test-key-123456",
            "strategy": "smart",
            "routes": [
                {"stId": "s_slow", "stName": "SlowMain", "acctId": "default", "providerSlug": "slow-main",
                 "apiBase": format!("http://127.0.0.1:{}/v1", up_port), "apiKey": "sk-slow",
                 "allowPrivate": true, "proxySpec": "direct", "costTier": 0, "probeShape": "chat",
                 "models": ["gpt-slow"], "okModels": ["gpt-slow"], "latencyMs": 50}
            ]
        }).to_string();
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&start_req)).unwrap()["ok"], true);
        let handle = std::thread::spawn(|| gateway_self_test_json());
        // 等进入 chat 阶段
        let mut phase = String::new();
        for _ in 0..50 {
            let pv: Value = serde_json::from_str(&gateway_self_test_progress_json()).unwrap();
            phase = pv["phase"].as_str().unwrap_or("").to_string();
            if phase == "chat" { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(phase, "chat", "progress must reach chat phase");
        let pv: Value = serde_json::from_str(&gateway_self_test_progress_json()).unwrap();
        assert_eq!(pv["running"], true);
        assert!(pv["total"].as_u64().unwrap_or(0) >= 1);
        // 并发第二次自检被拒，不排队叠加
        let second: Value = serde_json::from_str(&gateway_self_test_json()).unwrap();
        assert_eq!(second["ok"], false);
        assert!(second["error"].as_str().unwrap_or("").contains("已在进行中"), "{}", second);
        // 取消后秒回
        let t0 = std::time::Instant::now();
        let cv: Value = serde_json::from_str(&gateway_self_test_cancel_json()).unwrap();
        assert_eq!(cv["ok"], true);
        let res: Value = serde_json::from_str(&handle.join().unwrap()).unwrap();
        assert!(t0.elapsed() < Duration::from_secs(5),
            "cancel must return fast, took {:?}", t0.elapsed());
        assert_eq!(res["cancelled"], true, "{}", res);
        assert_eq!(res["ok"], false);
        let pv2: Value = serde_json::from_str(&gateway_self_test_progress_json()).unwrap();
        assert_eq!(pv2["running"], false);
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
    }

    #[test]
    fn test_gateway_self_test_early_close_logs_200_not_499() {
        // 自检首字达标主动关流时，日志必须如实记为 200（网关自检），不得误报 499 客户端主动中断，
        // 且内部 /v1/models 探测不虚增 totalRequests/okRequests，与日志条数完全一致。
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let up_port = rt.block_on(async {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let p = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                for _ in 0..4 {
                    if let Ok((sock, _)) = l.accept().await {
                        tokio::spawn(async move {
                            let mut sock = GwStream::Plain(sock);
                            let _ = read_http_request(&mut sock).await;
                            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
                            let first = "data: {\"id\":\"cmpl-st\",\"choices\":[{\"delta\":{\"content\":\"pong\"}}]}\n\n";
                            let _ = sock.write_all(head.as_bytes()).await;
                            let _ = sock.write_all(first.as_bytes()).await;
                            let _ = sock.flush().await;
                            // 模拟真实流式上游持续输出后续分片（未发 [DONE]），自检端收到首字后即刻断开
                            for _ in 0..8 {
                                tokio::time::sleep(Duration::from_millis(40)).await;
                                let more = "data: {\"id\":\"cmpl-st\",\"choices\":[{\"delta\":{\"content\":\"!\"}}]}\n\n";
                                if sock.write_all(more.as_bytes()).await.is_err() { break; }
                                let _ = sock.flush().await;
                            }
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        });
                    }
                }
            });
            p
        });
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let start_req = json!({
            "port": gw_port, "allowLan": false, "apiKey": "gw-selftest-200-key",
            "strategy": "smart",
            "routes": [
                {"stId": "s_fast", "stName": "星驰", "acctId": "default", "providerSlug": "xingchi",
                 "apiBase": format!("http://127.0.0.1:{}/v1", up_port), "apiKey": "sk-xc",
                 "allowPrivate": true, "proxySpec": "direct", "costTier": 0, "probeShape": "chat",
                 "models": ["gpt-6.1-sol"], "okModels": ["gpt-6.1-sol"], "latencyMs": 50}
            ]
        }).to_string();
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&start_req)).unwrap()["ok"], true);
        let _ = gateway_clear_logs_json();
        let before_st: Value = serde_json::from_str(&gateway_status_json()).unwrap();
        let before_total = before_st["totalRequests"].as_u64().unwrap_or(0);
        let before_ok = before_st["okRequests"].as_u64().unwrap_or(0);
        let st_res: Value = serde_json::from_str(&gateway_self_test_json()).unwrap();
        assert_eq!(st_res["ok"], true, "self_test must pass: {}", st_res);
        assert_eq!(st_res["chatOk"], true, "chatOk must be true: {}", st_res);
        // 等待服务端 handler 完成日志落盘
        let mut logs = Vec::new();
        let mut status_v = json!({});
        for _ in 0..40 {
            status_v = serde_json::from_str(&gateway_status_json()).unwrap();
            if let Some(arr) = status_v["logs"].as_array() {
                if arr.iter().any(|x| x["stationName"] == "星驰") {
                    logs = arr.clone();
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(logs.len(), 1, "expected 1 log entry: {}", status_v);
        assert_eq!(logs[0]["stationName"], "星驰", "{}", logs[0]);
        assert_eq!(logs[0]["status"], 200, "self-test early close must log 200 not 499: {}", logs[0]);
        assert_eq!(logs[0]["errorSummary"].as_str().unwrap_or(""), "", "must have no errorSummary: {}", logs[0]);
        assert_eq!(logs[0]["clientName"].as_str().unwrap_or(""), "网关自检", "clientName: {}", logs[0]);
        assert!(!logs[0]["attempts"].as_str().unwrap_or("").contains("client-abort"), "attempts: {}", logs[0]);
        assert_eq!(status_v["totalRequests"].as_u64().unwrap_or(0) - before_total, 1, "meta probes must not inflate totalRequests: {}", status_v);
        assert_eq!(status_v["okRequests"].as_u64().unwrap_or(0) - before_ok, 1, "okRequests must match: {}", status_v);
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
    }

    #[test]
    fn test_gateway_cost_routing_cross_protocol_failover_and_stats() {
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let (up_charity_402, up_paid_openai, up_anth_sse) = rt.block_on(async {
            let p1 = spawn_mock_upstream(402, "application/json", r#"{"error":{"message":"insufficient quota"}}"#).await;
            let p2 = spawn_mock_upstream(200, "application/json", r#"{"id":"cmpl-9","model":"claude-sonnet-4","choices":[{"message":{"role":"assistant","content":"translated ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}"#).await;
            let p3 = spawn_mock_upstream(200, "text/event-stream", "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7}}}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n").await;
            (p1, p2, p3)
        });
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let start_req = json!({
            "port": gw_port, "allowLan": false, "apiKey": "sk-jz-phase3test123", "strategy": "cost", "affinity": true, "failover": true, "crossProtocol": true,
            "routes": [
                {"stId": "s_paid", "stName": "PaidMain", "acctId": "default", "providerSlug": "paid-main", "apiBase": format!("http://127.0.0.1:{}/v1", up_paid_openai), "apiKey": "sk-paid", "allowPrivate": true, "proxySpec": "direct", "costTier": 2, "probeShape": "chat", "models": ["claude-sonnet-4"], "okModels": ["claude-sonnet-4"], "latencyMs": 90},
                {"stId": "s_free", "stName": "CharityFree", "acctId": "default", "providerSlug": "charity-free", "apiBase": format!("http://127.0.0.1:{}/v1", up_charity_402), "apiKey": "sk-free", "allowPrivate": true, "proxySpec": "direct", "costTier": 0, "probeShape": "chat", "models": ["claude-sonnet-4"], "okModels": ["claude-sonnet-4"], "latencyMs": 300},
                {"stId": "s_anth", "stName": "AnthropicNative", "acctId": "default", "providerSlug": "anth-native", "apiBase": format!("http://127.0.0.1:{}/v1", up_anth_sse), "apiKey": "sk-anth", "allowPrivate": true, "proxySpec": "direct", "costTier": 1, "probeShape": "messages", "models": ["claude-opus-4"], "okModels": ["claude-opus-4"], "latencyMs": 120}
            ]
        }).to_string();
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&start_req)).unwrap()["ok"], true);
        let st_res: Value = serde_json::from_str(&gateway_self_test_json()).unwrap();
        assert_eq!(st_res["ok"], true);
        assert_eq!(st_res["authGuardOk"], true);
        rt.block_on(async {
            let anth_body = r#"{"model":"auto/claude-sonnet-4","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}"#;
            let resp1 = send_raw_http(gw_port, &format!("POST /v1/messages HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nx-api-key: sk-jz-phase3test123\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", gw_port, anth_body.len(), anth_body)).await;
            assert!(resp1.starts_with("HTTP/1.1 200"));
            assert!(resp1.contains("X-Mirror-Translated: messages->chat"));
            assert!(resp1.contains("translated ok"));
            let oai_body = r#"{"model":"auto/claude-opus-4","stream":true,"messages":[{"role":"user","content":"hi"}]}"#;
            let resp2 = send_raw_http(gw_port, &format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer sk-jz-phase3test123\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", gw_port, oai_body.len(), oai_body)).await;
            assert!(resp2.starts_with("HTTP/1.1 200"));
            assert!(resp2.contains("X-Mirror-Translated: chat->messages"));
            assert!(resp2.contains("hello"));
        });
        let status_v: Value = serde_json::from_str(&gateway_status_json()).unwrap();
        // 2027-01-02 对齐生产：两条成功请求均计入 okReq
        assert_eq!(status_v["stationStats"]["s_paid::default"]["okReq"], 2);
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
    }

    #[test]
    fn test_read_line_bounded_and_deleted_model_blocked() {
        let rt = try_runtime().expect("runtime");
        rt.block_on(async {
            let huge = vec![b'A'; 12 * 1024];
            let mut r_big = tokio::io::BufReader::new(&huge[..]);
            let err = read_line_bounded(&mut r_big, MAX_LINE_BYTES, Duration::from_secs(2), 431, "Too Large").await.unwrap_err();
            assert_eq!(err.0, 431);
        });
        let raw_route: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "mind", "stName": "mind", "providerSlug": "mind",
            "apiBase": "https://example.com/v1", "apiKey": "sk-test",
            "models": ["gpt-6-astra", "gpt-6.3-astra"],
            "okModels": ["gpt-6-astra", "gpt-6.3-astra"],
            "deletedModels": ["gpt-6.3-astra"]
        })).expect("route");
        let routes = sanitize_routes(vec![raw_route]);
        assert_eq!(routes.len(), 1);
        assert_eq!(routes[0].models, vec!["gpt-6-astra".to_string()]);
        let cfg = RuntimeConfig { routes, ..RuntimeConfig::default() };
        assert!(resolve_candidates(&cfg, "auto/gpt-6.3-astra", "").0.is_empty());
        assert!(resolve_candidates(&cfg, "mind/gpt-6.3-astra", "").0.is_empty());
        assert_eq!(resolve_candidates(&cfg, "auto/gpt-6-astra", "").0.len(), 1);
        let list_single = build_models_list_json(&cfg);
        let ids_single: Vec<&str> = list_single["data"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        assert!(!ids_single.contains(&"auto"));
        assert!(!ids_single.contains(&"auto/gpt-6-astra"));
        assert!(ids_single.contains(&"mind/gpt-6-astra"));
        let mut r2 = cfg.routes[0].clone();
        r2.st_id = "mind2".to_string(); r2.st_name = "mind2".to_string(); r2.provider_slug = "mind2".to_string();
        let cfg2 = RuntimeConfig { routes: vec![cfg.routes[0].clone(), r2], ..RuntimeConfig::default() };
        let list_multi = build_models_list_json(&cfg2);
        let ids_multi: Vec<&str> = list_multi["data"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        assert!(ids_multi.contains(&"auto"));
        assert!(ids_multi.contains(&"auto/gpt-6-astra"));
        assert!(is_first_sse_chunk_error(b"data: {\"error\":{\"message\":\"no available channel\"}}\n\n"));
        assert!(!is_first_sse_chunk_error(b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"));
    }

    #[test]
    fn test_gateway_auth_utf8_safe_and_percent_decode() {
        let mut h = HashMap::new();
        h.insert("authorization".to_string(), "中文密钥测试1234".to_string());
        let req = ParsedHttpReq {
            method: "GET".to_string(),
            path: "/v1/models/auto%2Fgpt-4o".to_string(),
            query: "key=sk-test%2B123%2Fabc".to_string(),
            headers: h,
            body: Vec::new(),
            _body_guard: BodyBudgetGuard::default(),
        };
        assert_eq!(extract_client_key(&req).as_deref(), Some("中文密钥测试1234"));
        assert_eq!(percent_decode_str("auto%2Fgpt-4o", false), "auto/gpt-4o");
        assert_eq!(extract_query_param(&req.query, "key").as_deref(), Some("sk-test+123/abc"));
    }

    #[test]
    fn test_stream_required_responses_and_s295_stability() {
        // 1. stream_required & responses translation
        let jarvis_err = r#"{"error":{"code":"stream_required","message":"贾维斯只接受流式输出，请在客户端把 stream 设为 true 后再试。Jarvis answers in streaming mode only; set stream to true.","type":"invalid_request_error"}}"#.as_bytes();
        assert!(is_stream_required_error(400, jarvis_err));
        assert!(!is_stream_required_error(500, jarvis_err));
        assert!(!is_stream_required_error(400, br#"{"error":{"message":"invalid api key"}}"#));
        let chat_req = json!({"model": "gpt-6-astra", "max_completion_tokens": 1, "messages": [{"role": "user", "content": "hi"}]});
        let resp_req = translate_openai_chat_req_to_responses(&chat_req, "gpt-6-astra", true);
        assert_eq!(resp_req["stream"], true);
        // 2027-01-02 对齐生产：max_completion_tokens=1 原样保留为 max_output_tokens=1（无 .max(16) 下限）
        assert_eq!(resp_req["max_output_tokens"], 1);
        let resp_json = json!({
            "id": "resp_123", "object": "response", "status": "completed", "model": "gpt-6-astra",
            "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "hello from responses"}]}],
            "usage": {"input_tokens": 5, "output_tokens": 3}
        });
        let (oai_v, pt, ct) = translate_responses_resp_to_openai(&resp_json, "auto/gpt-6-astra");
        assert_eq!(oai_v["choices"][0]["message"]["content"], "hello from responses");
        assert_eq!((pt, ct), (5, 3));

        // 2. NetGuard DNS rebinding check
        assert!(is_allowed_host_header("127.0.0.1:18080", true));
        assert!(is_allowed_host_header("localhost:18080", true));
        assert!(is_allowed_host_header("192.168.1.10:18080", true));
        assert!(is_allowed_host_header("[::1]:18080", true));
        assert!(is_allowed_host_header("myphone.local:18080", true));
        assert!(!is_allowed_host_header("evil-rebind.example.com:18080", true));

        // 3. developer -> system normalization
        let mut chat_b = json!({"model": "gpt-5", "messages": [{"role": "developer", "content": "sys"}, {"role": "user", "content": "hi"}]});
        normalize_chat_messages_developer_role(&mut chat_b);
        assert_eq!(chat_b["messages"][0]["role"], "system");

        // 4. Upstream error classification (non-penalty vs penalty)
        assert_eq!(classify_upstream_error(429, br#"{"code":"6021","message":"upstream queue is full, please retry in 5 seconds"}"#), UpstreamErrClass::UpstreamBusy);
        assert_eq!(classify_upstream_error(403, br#"{"error":{"code":"unauthorized_client_error"}}"#), UpstreamErrClass::ClientRejected);
        // GW403: API Key 所属分组已删除 = 钥死，必须换钥/转移，不能当 NonPenalty 终局
        assert_eq!(classify_upstream_error(403, "{\"error\":{\"message\":\"API Key 所属分组已删除\"}}".as_bytes()), UpstreamErrClass::AuthDead);
        assert!(failover_safe_class(classify_upstream_error(403, "{\"error\":{\"message\":\"API Key 所属分组已删除\"}}".as_bytes())));
        // 裸 403（站级 IP/WAF/地区限制，预生成拒绝）必须转移到通的站，
        // 但归 EnvRejected 不当钥死（Q P0-C）
        assert_eq!(classify_upstream_error(403, br#"{"error":{"message":"forbidden"}}"#), UpstreamErrClass::EnvRejected);
        assert!(failover_safe_class(UpstreamErrClass::EnvRejected));
        assert_eq!(classify_upstream_error(403, br#"{"error":{"message":"Access Denied by WAF"}}"#), UpstreamErrClass::EnvRejected);
        // Q P0-B：permission_error + message 分组已删除 不能被 NonPenalty 吞
        assert_eq!(classify_upstream_error(403, "{\"error\":{\"type\":\"permission_error\",\"message\":\"API Key 所属分组已删除\"}}".as_bytes()), UpstreamErrClass::AuthDead);
        // Q P0-B：混合文案「无权访问，所属分组已删除」必须 AuthDead
        assert_eq!(classify_upstream_error(403, "{\"error\":{\"message\":\"无权访问，所属分组已删除\"}}".as_bytes()), UpstreamErrClass::AuthDead);
        // 纯权限文案仍 ClientRejected 换钥
        assert_eq!(classify_upstream_error(403, "{\"error\":{\"message\":\"该分组无权访问此模型，VIP 专享\"}}".as_bytes()), UpstreamErrClass::ClientRejected);
        // Q P0-E：错误信封 text 不算自检首增量，真实 delta 才算
        assert!(!self_test_sse_visible("data: {\"error\":{\"text\":\"rate limited\"}}\n\n"));
        assert!(!self_test_sse_visible("data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n"));
        assert!(self_test_sse_visible("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"));
        assert!(self_test_sse_visible("data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"think\"}}]}\n\n"));
        assert!(self_test_sse_visible("data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\n"));
        // 内容策略 403 仍不转移（同 prompt 换站无意义）
        assert_eq!(classify_upstream_error(403, br#"{"error":{"message":"content_filter: blocked"}}"#), UpstreamErrClass::NonPenaltyClient);
        assert_eq!(classify_upstream_error(429, br#"{"code":"14018","message":"quota exceeded"}"#), UpstreamErrClass::HardCredit);
        assert_eq!(classify_upstream_error(400, br#"{"code":"11115","message":"prompt is too long"}"#), UpstreamErrClass::NonPenaltyClient);
        assert_eq!(parse_suggested_wait_ms(&HeaderMap::new(), br#"please retry in 7 seconds"#), Some(7000));

        // 5. SSE VisibilityProbe
        let mut p1 = SseVisibilityProbe::new("chat");
        assert!(matches!(p1.feed_and_check(b": keep-alive\n\ndata: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n"), SseProbeVerdict::Pending));
        assert!(matches!(p1.feed_and_check(b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"), SseProbeVerdict::Visible));
        let mut p2 = SseVisibilityProbe::new("chat");
        assert!(matches!(p2.feed_and_check(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n"), SseProbeVerdict::Refusal(_)));
        let mut p3 = SseVisibilityProbe::new("chat");
        assert!(matches!(p3.feed_and_check(b"data: {\"error\":{\"message\":\"upstream fail\"}}\n\n"), SseProbeVerdict::StreamError(_)));

        // 6. AutoContinue helpers
        assert!(is_truncated_finish_reason("length"));
        assert!(is_truncated_finish_reason("max_output_tokens"));
        assert!(!is_truncated_finish_reason("stop"));
        assert!(positional_similarity("abcdef", "abcdef") > 0.9);
        assert!(positional_similarity("abcdef", "xyz123") < 0.1);
    }

    #[test]
    fn test_v6_dsml_body_budget_multikey_and_messages_responses() {
        // 1. DSML tool call rescue (full-width & typed parameter)
        let dsml_text = "Calling tool now.\n<\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}tool_calls><\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}invoke name=\"Bash\"><\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}parameter name=\"command\" string=\"true\">ls -la</\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}parameter><\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}parameter name=\"timeout\" string=\"false\">30</\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}parameter></\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}invoke></\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}tool_calls>";
        let mut resp_oai = json!({
            "id": "chatcmpl_dsml", "object": "chat.completion", "model": "deepseek-chat",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": dsml_text}, "finish_reason": "stop"}]
        });
        assert!(rescue_dsml_in_openai_resp(&mut resp_oai));
        assert_eq!(resp_oai["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(resp_oai["choices"][0]["message"]["content"], "Calling tool now.");
        let tcs = resp_oai["choices"][0]["message"]["tool_calls"].as_array().unwrap();
        assert_eq!(tcs.len(), 1);
        assert_eq!(tcs[0]["function"]["name"], "Bash");
        let parsed_args: Value = serde_json::from_str(tcs[0]["function"]["arguments"].as_str().unwrap()).unwrap();
        assert_eq!(parsed_args["command"], "ls -la");
        assert_eq!(parsed_args["timeout"], 30);

        // 2. Anthropic /v1/messages <-> OpenAI /v1/responses translation
        let anth_req = json!({
            "model": "gpt-6-astra", "max_tokens": 128, "system": "Be concise",
            "messages": [{"role": "user", "content": "ping"}]
        });
        let resp_req = translate_anthropic_req_to_responses(&anth_req, "gpt-6-astra", true);
        assert_eq!(resp_req["model"], "gpt-6-astra");
        assert_eq!(resp_req["stream"], true);
        assert_eq!(resp_req["instructions"], "Be concise");
        let resp_out = json!({
            "id": "resp_99", "object": "response", "status": "completed", "model": "gpt-6-astra",
            "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "pong"}]}],
            "usage": {"input_tokens": 4, "output_tokens": 2}
        });
        let (anth_out, it, ot) = translate_responses_resp_to_anthropic(&resp_out, "auto/gpt-6-astra");
        assert_eq!(anth_out["type"], "message");
        assert_eq!(anth_out["content"][0]["text"], "pong");
        assert_eq!((it, ot), (4, 2));

        // 3. Global body memory budget guard RAII
        let before_mem = BODY_BYTES_IN_USE.load(Ordering::Acquire);
        {
            let mut g = BodyBudgetGuard::try_reserve(1024).unwrap();
            assert_eq!(BODY_BYTES_IN_USE.load(Ordering::Acquire), before_mem + 1024);
            g.try_grow(512).unwrap();
            assert_eq!(BODY_BYTES_IN_USE.load(Ordering::Acquire), before_mem + 1536);
            assert!(BodyBudgetGuard::try_reserve(MAX_GLOBAL_BODY_BYTES + 1).is_err());
        }
        assert_eq!(BODY_BYTES_IN_USE.load(Ordering::Acquire), before_mem);

        // 4. Multi-key pool rotation order when key #1 is cooled down
        let mut r: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_mk", "stName": "mk", "apiBase": "https://example.com/v1",
            "apiKey": "sk-k1", "apiKeys": ["sk-k1", "sk-k2", "sk-k3"], "models": ["gpt-4o"]
        })).unwrap();
        let routes = sanitize_routes(vec![r.clone()]);
        r = routes[0].clone();
        let now = now_ms();
        KEY_COOLDOWN_MAP.insert(key_cooldown_id(&r.route_key(), "sk-k1"), now + 60_000);
        let ord = r.ordered_active_keys(now);
        assert_eq!(ord, vec!["sk-k2".to_string(), "sk-k3".to_string(), "sk-k1".to_string()]);
        KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&r.route_key(), "sk-k1"));
    }

    #[test]
    fn test_v13_image_models_multipart_and_gemini_paths() {
        assert!(is_image_model("gpt-image-1"));
        assert!(is_image_model("dall-e-3"));
        assert!(is_image_model("flux-pro-1.1"));
        assert!(is_image_model("gemini-2.5-flash-image"));
        assert!(is_image_model("nano-banana-pro"));
        assert!(is_image_model("seedream-3.0"));
        assert!(!is_image_model("gpt-4o"));
        assert!(!is_image_model("claude-sonnet-4"));
        assert!(!is_image_model("text-embedding-3-large"));

        // Bare "auto" excludes image models while "auto/gpt-image-1" resolves cleanly
        let r: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_img", "stName": "ImgSite", "apiBase": "https://example.com/v1",
            "apiKey": "sk-img", "models": ["gpt-image-1", "gpt-4o"], "okModels": ["gpt-4o", "gpt-image-1"]
        })).unwrap();
        let cfg = RuntimeConfig {
            port: 18080, allow_lan: false, lan_tls: false, tls_fingerprint: String::new(), tls_san_ips: Vec::new(), api_key: "sk-test1234".to_string(), checkin_ack_key: String::new(), strategy: "smart".to_string(),
            affinity: true, failover: true, only_verified: true, cross_protocol: true,
            auto_continue: false, client_header_profile: "auto".to_string(), turn_limit_guard: true, turn_fold_threshold: 80, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
            routes: vec![r], model_policies: Vec::new(), model_aliases: Vec::new(), clients: Vec::new(),
        };
        let (auto_cands, _) = resolve_candidates(&cfg, "auto", "");
        assert_eq!(auto_cands.len(), 1);
        assert_eq!(auto_cands[0].actual_model, "gpt-4o");
        // auto/<生图> 聊天用途拒绝；生图端点（resolve_image_candidates）仍可显式选
        assert!(resolve_candidates(&cfg, "auto/gpt-image-1", "").0.is_empty());
        let img_cands = resolve_image_candidates(&cfg, "auto/gpt-image-1", None);
        assert_eq!(img_cands.len(), 1);
        assert_eq!(img_cands[0].actual_model, "gpt-image-1");

        // Multipart model extraction & rewrite preserves binary payload
        let ct = "multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW";
        let bnd = parse_multipart_boundary(ct).unwrap();
        let raw_mp = b"------WebKitFormBoundary7MA4YWxkTrZu0gW\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nauto/gpt-image-1\r\n------WebKitFormBoundary7MA4YWxkTrZu0gW\r\nContent-Disposition: form-data; name=\"image\"; filename=\"a.png\"\r\nContent-Type: image/png\r\n\r\n\x89PNG\r\n\x1a\nBIN\r\n------WebKitFormBoundary7MA4YWxkTrZu0gW--\r\n";
        assert_eq!(extract_multipart_field(raw_mp, &bnd, "model").as_deref(), Some("auto/gpt-image-1"));
        let rewritten = rewrite_multipart_field(raw_mp, &bnd, "model", "gpt-image-1");
        assert_eq!(extract_multipart_field(&rewritten, &bnd, "model").as_deref(), Some("gpt-image-1"));
        assert!(rewritten.windows(11).any(|w| w == b"\x89PNG\r\n\x1a\nBIN"));

        // Gemini native path parser
        assert_eq!(parse_gemini_native_path("/v1beta/models/auto%2Fgemini-2.5-flash-image:generateContent"), Some(("auto/gemini-2.5-flash-image".to_string(), false)));
        assert_eq!(parse_gemini_native_path("/v1beta/models/gemini-2.5-flash-image:streamGenerateContent"), Some(("gemini-2.5-flash-image".to_string(), true)));
        assert_eq!(parse_gemini_native_path("/v1/chat/completions"), None);
    }

    #[test]
    fn test_p1_gateway_auth_cors_images_guards() {
        // ?key= 查询串不再鉴权
        let mut h = HashMap::new();
        let req = ParsedHttpReq {
            method: "GET".to_string(), path: "/v1/models".to_string(),
            query: "key=sk-should-not-work-123".to_string(), headers: h.clone(),
            body: Vec::new(), _body_guard: BodyBudgetGuard::default(),
        };
        assert_eq!(extract_client_key(&req), None);
        h.insert("x-api-key".to_string(), "sk-header-key-123456".to_string());
        let req2 = ParsedHttpReq { headers: h, ..ParsedHttpReq {
            method: "GET".to_string(), path: "/v1/models".to_string(), query: String::new(),
            headers: HashMap::new(), body: Vec::new(), _body_guard: BodyBudgetGuard::default(),
        } };
        assert_eq!(extract_client_key(&req2).as_deref(), Some("sk-header-key-123456"));
        // CORS 只认 loopback Origin
        assert!(is_loopback_origin("http://127.0.0.1:3000"));
        assert!(is_loopback_origin("http://localhost:5173"));
        assert!(!is_loopback_origin("https://evil.example.com"));
        assert!(!is_loopback_origin("http://192.168.1.5:3000"));
        // 200 软错误/无图判定
        assert!(images_response_has_image(200, br#"{"data":[{"b64_json":"abc"}]}"#));
        assert!(!images_response_has_image(200, br#"{"error":{"message":"soft fail"}}"#));
        assert!(!images_response_has_image(200, br#"{"data":[]}"#));
        assert!(!images_response_has_image(200, b""));
        // 鉴权失败限速
        let ip = "203.0.113.99";
        AUTH_FAIL_MAP.remove(ip);
        for i in 0..5 { record_auth_failure(ip, 1_000_000 + i); }
        assert!(auth_blocked_until(ip, 1_000_100).is_some());
        record_auth_success(ip);
        assert!(auth_blocked_until(ip, 1_000_100).is_none());
        // images 裸 auto 只选画图模型
        let r: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_img2", "stName": "ImgStation2", "apiBase": "https://example.com/v1",
            "apiKey": "sk-img", "models": ["gpt-4o", "gpt-image-1"], "okModels": ["gpt-4o", "gpt-image-1"]
        })).unwrap();
        let cfg = RuntimeConfig {
            port: 18080, allow_lan: false, lan_tls: false, tls_fingerprint: String::new(), tls_san_ips: Vec::new(), api_key: "sk-test123456789".to_string(), checkin_ack_key: String::new(), strategy: "smart".to_string(),
            affinity: true, failover: true, only_verified: true, cross_protocol: true,
            auto_continue: false, client_header_profile: "auto".to_string(), turn_limit_guard: true, turn_fold_threshold: 80, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
            routes: vec![r], model_policies: Vec::new(), model_aliases: Vec::new(), clients: Vec::new(),
        };
        let img_auto = resolve_image_candidates(&cfg, "auto", None);
        assert_eq!(img_auto.len(), 1);
        assert_eq!(img_auto[0].actual_model, "gpt-image-1");
        assert!(resolve_image_candidates(&cfg, "gpt-4o", None).is_empty());
    }

    // P0 复现：错误分类子串绕过防双扣。子串只出现在生成内容/回显字段里时
    // 不得判为可重试；5xx/200 的 message 子串不得推翻"可能已扣费"的保守判定，
    // 只有结构化 code/type 精确命中才可切站。
    #[test]
    fn test_p0_error_classification_substring_bypass() {
        // 生成内容里含可重试子串，error 信封本身只是普通参数错误
        let echo = br#"{"error":{"message":"invalid request shape","type":"invalid_request_error"},"choices":[{"message":{"role":"assistant","content":"rate limit insufficient_quota model_not_found overloaded"}}]}"#;
        assert_eq!(classify_upstream_error(400, echo), UpstreamErrClass::NonPenaltyClient);
        assert!(!is_retryable_error_body(400, echo));
        // 回显在 error.detail.prompt 里同样不算
        let detail_echo = br#"{"error":{"message":"bad request","detail":{"prompt":"insufficient_quota rate limit"}}}"#;
        assert_eq!(classify_upstream_error(400, detail_echo), UpstreamErrClass::NonPenaltyClient);
        // 5xx message 子串不得判可重试（可能已生成扣费）；精确 code 才可以
        assert_eq!(classify_upstream_error(500, br#"{"error":{"message":"insufficient_quota: quota exceeded"}}"#), UpstreamErrClass::ServerError);
        assert_eq!(classify_upstream_error(502, br#"{"error":{"message":"no available channel"}}"#), UpstreamErrClass::ServerError);
        assert_eq!(classify_upstream_error(500, br#"{"error":{"code":"insufficient_quota","message":"x"}}"#), UpstreamErrClass::HardCredit);
        // 200 软错误 message 子串不得切站；精确 code 才可以
        assert_eq!(classify_upstream_error(200, br#"{"error":{"message":"quota exceeded, rate limit"}}"#), UpstreamErrClass::NonPenaltyClient);
        assert_eq!(classify_upstream_error(200, br#"{"error":{"code":"insufficient_quota"}}"#), UpstreamErrClass::HardCredit);
        // 混合文案：内容审核 + 限流子串 -> 保守不重试
        assert_eq!(classify_upstream_error(400, br#"{"error":{"message":"content_filter: text mentions rate limit and overloaded"}}"#), UpstreamErrClass::NonPenaltyClient);
        // code 精确匹配：60210 不是 6021；数字 code 也要认
        assert_eq!(classify_upstream_error(400, br#"{"code":"60210","message":"bad request"}"#), UpstreamErrClass::NonPenaltyClient);
        assert_eq!(classify_upstream_error(429, br#"{"code":6021,"message":"queue"}"#), UpstreamErrClass::UpstreamBusy);
        // explicit_auth_reject 只认 error 信封，不认内容回显/成功文案
        assert!(!explicit_auth_reject(br#"{"choices":[{"message":{"content":"invalid api key"}}]}"#));
        assert!(!explicit_auth_reject(br#"{"error":{"message":"authentication succeeded; content blocked"}}"#));
        assert!(explicit_auth_reject(br#"{"error":{"code":"invalid_api_key","message":"x"}}"#));
        // stream/wrong-endpoint 子串只认 error 信封
        assert!(!is_stream_required_error(400, br#"{"choices":[{"message":{"content":"stream_required only supports stream"}}]}"#));
        assert!(!is_wrong_endpoint_error(400, br#"{"choices":[{"message":{"content":"use /v1/responses endpoint is disabled"}}]}"#));
        // 合法结构化信号仍要认：error.message 里的渠道/限流（400/429 预生成拒绝）
        assert_eq!(classify_upstream_error(400, "{\"error\":{\"message\":\"无可用渠道\"}}".as_bytes()), UpstreamErrClass::ModelGone);
        assert_eq!(classify_upstream_error(429, br#"{"error":{"code":"rate_limit_exceeded","message":"slow down"}}"#), UpstreamErrClass::SoftRate);
        assert!(is_retryable_error_body(400, br#"{"error":{"message":"no available channel"}}"#));
        assert!(!is_retryable_error_body(200, br#"{"error":{"message":"no available channel"}}"#));
    }

    // P0：上游响应体限长读取 + SSE 首包 error 信封分类 + SSE carry 上限
    #[test]
    fn test_p0_upstream_body_cap_and_sse_classify() {
        // SSE 首包 error 信封 message 仍可作证据；内容子串不行
        assert_eq!(classify_sse_error("{\"error\":{\"message\":\"无可用渠道\"}}".as_bytes()), UpstreamErrClass::ModelGone);
        assert_eq!(classify_sse_error(br#"data: {"error":{"message":"no available channel"}}"#), UpstreamErrClass::ModelGone);
        assert_eq!(classify_sse_error(br#"data: {"choices":[{"delta":{"content":"rate limit"}}]}"#), UpstreamErrClass::ServerError);
        let rt = try_runtime().unwrap();
        rt.block_on(async {
            // 本地 mock 上游返回 64KiB body，cap 1KiB 应丢弃返回 None
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                for _ in 0..2 {
                    if let Ok((sock, _)) = l.accept().await {
                        let mut sock = GwStream::Plain(sock);
                        let _ = read_http_request(&mut sock).await;
                        let big = "x".repeat(64 * 1024);
                        write_bytes_response(&mut sock, 200, "application/json", &[], big.as_bytes()).await;
                    }
                }
            });
            let client = reqwest::Client::new();
            let resp = client.get(format!("http://127.0.0.1:{}/big", port)).send().await.unwrap();
            assert!(read_resp_bytes_capped(resp, 1024, Duration::from_secs(5)).await.is_none());
            let resp2 = client.get(format!("http://127.0.0.1:{}/big", port)).send().await.unwrap();
            let ok = read_resp_bytes_capped(resp2, 128 * 1024, Duration::from_secs(5)).await.unwrap();
            assert_eq!(ok.len(), 64 * 1024);
            // SSE 单行无上限累积被 carry 上限截断
            let huge_line = vec![b'a'; MAX_SSE_CARRY_BYTES + 1];
            let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![Ok(huge_line)];
            let mut stream = futures_util::stream::iter(chunks);
            let mut rdr = SsePayloadReader::new(b"", None);
            assert!(rdr.next_batch(&mut stream, 5).await.is_none());
            assert!(rdr.abnormal);
        });
    }

    // P0 复现：未鉴权慢连接占并发。鉴权必须在读 body 之前完成，
    // 且单 IP 未鉴权在途连接有上限、超限立即 503 而不是占满 64 并发池。
    #[test]
    fn test_p0_preauth_slow_conn_isolation() {
        let _gw_guard = gw_test_guard();
        let rt = try_runtime().unwrap();
        let gw_port = rt.block_on(async { let tmp = TcpListener::bind("127.0.0.1:0").await.unwrap(); let p = tmp.local_addr().unwrap().port(); drop(tmp); p });
        let start_req = json!({
            "port": gw_port, "allowLan": false, "apiKey": "sk-jz-preauth-test123", "strategy": "smart", "affinity": false, "failover": true, "crossProtocol": true,
            "routes": [
                {"stId": "s1", "stName": "S1", "acctId": "default", "providerSlug": "s1", "apiBase": "http://127.0.0.1:9/v1", "apiKey": "sk-up", "allowPrivate": true, "proxySpec": "direct", "costTier": 0, "probeShape": "chat", "models": ["gpt-4o"], "okModels": ["gpt-4o"], "latencyMs": 10}
            ]
        }).to_string();
        assert_eq!(serde_json::from_str::<Value>(&gateway_start_json(&start_req)).unwrap()["ok"], true);
        rt.block_on(async {
            // 坏密钥 + 只发请求头（声明大 body 但不发）：应立即 401，不等 body
            let mut s = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
            let head = format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer wrong-key-1234567890\r\nContent-Type: application/json\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n", gw_port);
            s.write_all(head.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            let read_res = timeout(Duration::from_secs(3), s.read_to_end(&mut buf)).await;
            assert!(read_res.is_ok(), "unauthenticated request was not rejected before body read");
            assert!(String::from_utf8_lossy(&buf).starts_with("HTTP/1.1 401"), "{}", String::from_utf8_lossy(&buf));
            drop(s);

            // 2027-01-02 对齐生产：loopback 单 IP pre-auth 配额为 32
            // （MAX_PREAUTH_PER_LOOPBACK_IP / MAX_PREAUTH_CONNS），
            // 32 条慢连接（请求头不发完）占满配额后，
            // 第 33 条应立即 503，而不是进入 64 并发池慢慢等
            let mut slow: Vec<TcpStream> = Vec::new();
            for _ in 0..32 {
                let mut c = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
                c.write_all(format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n", gw_port).as_bytes()).await.unwrap();
                slow.push(c);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
            let mut thirty_third = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
            thirty_third.write_all(format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer sk-jz-preauth-test123\r\nConnection: close\r\n\r\n", gw_port).as_bytes()).await.unwrap();
            let mut buf9 = Vec::new();
            let _ = timeout(Duration::from_secs(3), thirty_third.read_to_end(&mut buf9)).await;
            assert!(String::from_utf8_lossy(&buf9).starts_with("HTTP/1.1 503"), "33rd pre-auth conn not shed: {}", String::from_utf8_lossy(&buf9));
            drop(thirty_third);
            drop(slow);
            // 慢连接断开后配额释放，合法请求恢复
            let mut ok = false;
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let resp = send_raw_http(gw_port, &format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer sk-jz-preauth-test123\r\nConnection: close\r\n\r\n", gw_port)).await;
                if resp.starts_with("HTTP/1.1 200") { ok = true; break; }
            }
            assert!(ok, "gateway did not recover after slow conns closed");
        });
        assert_eq!(serde_json::from_str::<Value>(&gateway_stop_json()).unwrap()["ok"], true);
    }

    #[test]
    fn test_p1b_gateway_hardening() {
        // slug/model 未列模型不绕过 + onlyVerified 强制
        let route: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s1", "stName": "SiteOne", "providerSlug": "site-one",
            "apiBase": "https://example.com/v1", "apiKey": "sk-secret-123456",
            "models": ["gpt-4o", "gpt-secret"], "okModels": ["gpt-4o"],
            "customHeaders": {"Authorization": "Bearer evil", "X-Custom": "yes", "Content-Type": "text/plain"}
        })).expect("route");
        let cfg = RuntimeConfig { routes: vec![route.clone()], only_verified: true, ..RuntimeConfig::default() };
        assert!(resolve_candidates(&cfg, "site-one/not-listed", "").0.is_empty(), "slug unlisted bypass");
        assert!(resolve_candidates(&cfg, "site-one/gpt-secret", "").0.is_empty(), "slug unverified bypass");
        assert!(resolve_candidates(&cfg, "gpt-secret", "").0.is_empty(), "bare unverified bypass");
        assert!(resolve_candidates(&cfg, "auto/gpt-secret", "").0.is_empty(), "auto unverified bypass");
        assert_eq!(resolve_candidates(&cfg, "site-one/gpt-4o", "").0.len(), 1);
        // 救援池：fallback 未验证可被 auto/显式选到，但不进模型清单
        let mut route2 = route.clone();
        route2.fallback_models = vec!["deepseek-v4-flash".to_string()];
        let cfg2 = RuntimeConfig { routes: vec![route2], only_verified: true, ..RuntimeConfig::default() };
        assert_eq!(resolve_candidates(&cfg2, "deepseek-v4-flash", "").0.len(), 1, "fallback explicit rescue");
        assert!(!resolve_candidates(&cfg2, "auto", "").0.is_empty(), "fallback auto rescue");
        let list2 = build_models_list_json(&cfg2);
        let ids2: Vec<&str> = list2["data"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        assert!(!ids2.iter().any(|i| i.contains("deepseek")), "fallback leaks into list: {:?}", ids2);
        let list = build_models_list_json(&cfg);
        let ids: Vec<&str> = list["data"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        assert!(!ids.iter().any(|i| i.contains("gpt-secret")), "models list leaks unverified: {:?}", ids);
        // SSE 终局子串不误判
        assert!(!sse_bytes_has_terminal(b"data: {\"choices\":[{\"delta\":{\"content\":\"[DONE] message_stop finish_reason\"}}]}\n\n"));
        assert!(sse_bytes_has_terminal(b"data: [DONE]\n\n"));
        assert!(sse_bytes_has_terminal(b"data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\n"));
        // 自定义头不覆盖鉴权
        let mut hmap = HeaderMap::new();
        hmap.insert(HeaderName::from_static("authorization"), HeaderValue::from_static("Bearer real"));
        hmap.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("application/json"));
        apply_custom_headers(&mut hmap, &route);
        assert_eq!(hmap.get("authorization").unwrap(), "Bearer real");
        assert_eq!(hmap.get("content-type").unwrap(), "application/json");
        assert_eq!(hmap.get("x-custom").unwrap(), "yes");
        // 错误脱敏
        let red = String::from_utf8(redact_upstream_error(
            b"{\"error\":{\"message\":\"fail https://example.com/v1/chat key sk-secret-123456\"}}", &cfg)).unwrap();
        assert!(!red.contains("example.com") && !red.contains("sk-secret"), "redact failed: {}", red);
        // Gemini 软错误
        assert!(gemini_soft_error(&json!({"error": {"code": 400, "message": "bad"}})));
        assert!(gemini_soft_error(&json!({"success": false})));
        assert!(gemini_soft_error(&json!({"promptFeedback": {"blockReason": "SAFETY"}})));
        assert!(gemini_soft_error(&json!({"candidates": [{"finishReason": "SAFETY", "content": {"parts": []}}]})));
        assert!(!gemini_soft_error(&json!({"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "hi"}]}}]})));
        // 协议翻译关键字段
        let a2o = translate_anthropic_req_to_openai(&json!({
            "model": "m", "max_tokens": 100, "top_k": 5,
            "thinking": {"type": "enabled", "budget_tokens": 9000},
            "tool_choice": {"type": "tool", "name": "f1", "disable_parallel_tool_use": true},
            "metadata": {"user_id": "u1"},
            "messages": [{"role": "user", "content": [
                {"type": "image", "source": {"type": "url", "url": "https://img.example/x.png"}},
                {"type": "tool_result", "tool_use_id": "t1", "is_error": true, "content": "boom"}
            ]}],
            "tools": [{"name": "f1", "description": "d", "input_schema": {"type": "object"}, "strict": true}]
        }), "m");
        assert_eq!(a2o["top_k"], 5);
        assert_eq!(a2o["reasoning_effort"], "high");
        assert_eq!(a2o["tool_choice"]["function"]["name"], "f1");
        assert_eq!(a2o["parallel_tool_calls"], false);
        assert_eq!(a2o["tools"][0]["function"]["strict"], true);
        let a2o_s = a2o.to_string();
        assert!(a2o_s.contains("img.example") && a2o_s.contains("[tool_error]"), "{}", a2o_s);
        let o2a = translate_openai_req_to_anthropic(&json!({
            "model": "m", "max_tokens": 100, "reasoning_effort": "high",
            "tool_choice": {"type": "function", "function": {"name": "f1"}},
            "parallel_tool_calls": false, "user": "u9",
            "messages": [
                {"role": "assistant", "content": "", "reasoning_content": "think1"},
                {"role": "user", "content": [{"type": "image_url", "image_url": {"url": "https://img.example/y.png"}}]}
            ]
        }), "m");
        assert_eq!(o2a["tool_choice"]["name"], "f1");
        assert_eq!(o2a["tool_choice"]["disable_parallel_tool_use"], true);
        assert_eq!(o2a["thinking"]["budget_tokens"], 16384);
        assert!(o2a["max_tokens"].as_u64().unwrap() > 16384);
        assert_eq!(o2a["metadata"]["user_id"], "u9");
        let o2a_s = o2a.to_string();
        assert!(o2a_s.contains("think1") && o2a_s.contains("img.example"), "{}", o2a_s);
        let c2r = translate_openai_chat_req_to_responses(&json!({
            "model": "m", "reasoning_effort": "medium", "parallel_tool_calls": false,
            "tool_choice": {"type": "function", "function": {"name": "f1"}},
            "response_format": {"type": "json_schema", "json_schema": {"name": "out", "schema": {"type": "object"}, "strict": true}},
            "metadata": {"k": "v"},
            "messages": [{"role": "user", "content": "hi"}]
        }), "m", false);
        assert_eq!(c2r["reasoning"]["effort"], "medium");
        assert_eq!(c2r["tool_choice"]["name"], "f1");
        assert_eq!(c2r["parallel_tool_calls"], false);
        assert_eq!(c2r["text"]["format"]["type"], "json_schema");
        assert_eq!(c2r["metadata"]["k"], "v");
    }

    #[test]
    fn test_r30_half_close_does_not_abort() {
        let rt = crate::try_runtime().unwrap();
        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move {
                let (sock, _) = listener.accept().await.unwrap();
                let (mut rd, _wr) = sock.into_split();
                // ReadHalf wrapper: wait_client_closed takes &mut ReadHalf of TcpStream;
                // emulate via split halves is different type, so use timeout on a
                // raw read classification instead through a real TcpStream pair below.
                let mut buf = [0u8; 16];
                let _ = rd.read(&mut buf).await;
            });
            let mut client = TcpStream::connect(addr).await.unwrap();
            client.write_all(b"hello").await.unwrap();
            client.shutdown().await.unwrap(); // half-close FIN, still reading
            let _ = timeout(Duration::from_millis(300), srv).await;
            // Direct: wait_client_closed on a half-closed peer must NOT return.
            let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr2 = listener2.local_addr().unwrap();
            let srv2 = tokio::spawn(async move {
                let (mut sock, _) = listener2.accept().await.unwrap();
                let (mut rd, _wr) = sock.split();
                timeout(Duration::from_millis(400), wait_client_closed(&mut rd)).await.is_err()
            });
            let mut client2 = TcpStream::connect(addr2).await.unwrap();
            client2.write_all(b"GET / HTTP/1.1\r\n\r\n").await.unwrap();
            client2.shutdown().await.unwrap();
            assert!(srv2.await.unwrap(), "half-close FIN must not abort upstream");
        });
    }

    #[test]
    fn test_group_a_stream_trunc_thinking_and_auto_routing() {
        // 4: JS 口径 t2i/i2i/my-image 类
        assert!(is_image_model("foo-t2i"));
        assert!(is_image_model("t2i-v2"));
        assert!(is_image_model("bar_i2i_hd"));
        assert!(is_image_model("my-image-v2"));
        assert!(is_image_model("my-image-model"));
        assert!(!is_image_model("foo-t2ix"));
        assert!(!is_image_model("gpt-4o"));
        assert!(is_embedding_model("text-embedding-3-small"));
        assert!(is_embedding_model("bge-embed-v1"));

        // 4/5: 裸 auto 排除 embedding；路由内选模看冷却与 score
        let mk_cfg = |models: Vec<&str>| {
            let r: GatewayRouteEntry = serde_json::from_value(json!({
                "stId": "s_a", "stName": "A", "apiBase": "https://example.com/v1",
                "apiKey": "sk-a", "models": models, "okModels": models
            })).unwrap();
            RuntimeConfig { routes: vec![r], only_verified: true, ..RuntimeConfig::default() }
        };
        let cfg = mk_cfg(vec!["text-embedding-3-small", "gpt-4o"]);
        assert_eq!(resolve_candidates(&cfg, "auto", "").0[0].actual_model, "gpt-4o");
        let cfg = mk_cfg(vec!["claude-opus-4", "gpt-4o"]);
        assert_eq!(resolve_candidates(&cfg, "auto", "").0[0].actual_model, "claude-opus-4");
        COOLDOWN_MAP.insert("s_a::default|claude-opus-4".to_string(), now_ms() + 60_000);
        assert_eq!(resolve_candidates(&cfg, "auto", "").0[0].actual_model, "gpt-4o",
            "cooled flagship must not win bare auto");
        COOLDOWN_MAP.remove("s_a::default|claude-opus-4");
        let cfg = mk_cfg(vec!["gpt-4o", "gpt-4.1"]);
        LATENCY_MAP.insert("s_a::default|gpt-4o".to_string(), 9_000);
        LATENCY_MAP.insert("s_a::default|gpt-4.1".to_string(), 100);
        assert_eq!(resolve_candidates(&cfg, "auto", "").0[0].actual_model, "gpt-4.1",
            "same flagship rank: lower health score wins");
        LATENCY_MAP.remove("s_a::default|gpt-4o");
        LATENCY_MAP.remove("s_a::default|gpt-4.1");

        // 3: 签名/redacted 透传往返；无签名 reasoning 降 text 不伪造 thinking
        let (oai, _, _) = translate_anthropic_resp_to_openai(&json!({
            "id": "msg_1", "stop_reason": "tool_use",
            "content": [
                {"type": "thinking", "thinking": "plan", "signature": "sig-abc"},
                {"type": "redacted_thinking", "data": "red-xyz"},
                {"type": "text", "text": "hi"}
            ],
            "usage": {"input_tokens": 3, "output_tokens": 5}
        }), "m");
        let msg = &oai["choices"][0]["message"];
        assert_eq!(msg["reasoning_content"], "plan");
        assert_eq!(msg["reasoning_signature"], "sig-abc");
        assert_eq!(msg["redacted_thinking"][0]["data"], "red-xyz");
        assert!(!oai.to_string().contains("[redacted_thinking]"));
        let back = translate_openai_req_to_anthropic(&json!({
            "model": "m", "messages": [
                {"role": "assistant", "content": "hi",
                 "reasoning_content": msg["reasoning_content"],
                 "reasoning_signature": msg["reasoning_signature"],
                 "thinking_blocks": msg["thinking_blocks"],
                 "redacted_thinking": msg["redacted_thinking"]},
                {"role": "user", "content": "next"}
            ]
        }), "m");
        let blks = &back["messages"][0]["content"];
        assert_eq!(blks[0], json!({"type": "thinking", "thinking": "plan", "signature": "sig-abc"}));
        assert_eq!(blks[1], json!({"type": "redacted_thinking", "data": "red-xyz"}));
        let unsigned = translate_openai_req_to_anthropic(&json!({
            "model": "m", "messages": [
                {"role": "assistant", "content": "ans", "reasoning_content": "secret-plan"},
                {"role": "user", "content": "next"}
            ]
        }), "m");
        let ublks = unsigned["messages"][0]["content"].as_array().unwrap();
        assert!(ublks.iter().all(|b| b["type"] != "thinking"), "unsigned reasoning forged thinking: {}", unsigned);
        assert!(ublks.iter().any(|b| b["type"] == "text" && b["text"] == "secret-plan"));
        let (anth, _, _) = translate_openai_resp_to_anthropic(&json!({
            "choices": [{"message": {"role": "assistant", "content": "ans", "reasoning_content": "p2"},
                         "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 2}
        }), "m");
        assert!(anth["content"].as_array().unwrap().iter().all(|b| b["type"] != "thinking"));

        let rt = crate::try_runtime().unwrap();
        rt.block_on(async {
            // 2: EOF 残行 flush（无尾换行的 [DONE] 与 JSON 行）
            let empty: Vec<Result<Vec<u8>, std::io::Error>> = vec![];
            let mut st = futures_util::stream::iter(empty);
            let mut rdr = SsePayloadReader::new(b"data: {\"a\":1}\ndata: [DONE]", None);
            assert_eq!(rdr.next_batch(&mut st, 5).await.unwrap().len(), 1);
            assert!(rdr.next_batch(&mut st, 5).await.unwrap().is_empty());
            assert!(rdr.terminal && !rdr.truncated(), "EOF [DONE] residual dropped");
            assert!(rdr.next_batch(&mut st, 5).await.is_none());
            let empty2: Vec<Result<Vec<u8>, std::io::Error>> = vec![];
            let mut st2 = futures_util::stream::iter(empty2);
            let mut rdr2 = SsePayloadReader::new(b"data: {\"type\":\"message_stop\"}", None);
            let b = rdr2.next_batch(&mut st2, 5).await.unwrap();
            assert!(b.is_empty());
            let b2 = rdr2.next_batch(&mut st2, 5).await.unwrap();
            assert_eq!(b2.len(), 1);
            assert!(rdr2.terminal);

            // 1: message_delta 后无 message_stop = 截断：false、无 finish、无 [DONE]
            let trunc = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7}}}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\n";
            let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![];
            let mut out: Vec<u8> = Vec::new();
            let (_, _, ok) = stream_translate_anthropic_to_openai(
                &mut out, trunc.as_bytes(), futures_util::stream::iter(chunks), "m", 5).await;
            let txt = String::from_utf8_lossy(&out).to_string();
            assert!(!ok, "truncated anthropic stream reported success: {}", txt);
            assert!(!txt.contains("\"finish_reason\":\"stop\""), "finish sent before message_stop: {}", txt);
            assert!(!txt.contains("[DONE]"), "{}", txt);
            assert!(txt.contains("upstream_stream_truncated"), "{}", txt);

            // 1+3: 完整流 finish 在 message_stop 后；signature/redacted 透传
            let full = "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"plan\"}}\n\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig-1\"}}\n\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"redacted_thinking\",\"data\":\"red-1\"}}\n\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\ndata: {\"type\":\"message_stop\"}\n\n";
            let chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![];
            let mut out: Vec<u8> = Vec::new();
            let (_, _, ok) = stream_translate_anthropic_to_openai(
                &mut out, full.as_bytes(), futures_util::stream::iter(chunks), "m", 5).await;
            let txt = String::from_utf8_lossy(&out).to_string();
            assert!(ok, "{}", txt);
            assert!(txt.contains("\"reasoning_signature\":\"sig-1\""), "{}", txt);
            assert!(txt.contains("red-1"), "{}", txt);
            let fin = txt.find("\"finish_reason\":\"stop\"").unwrap();
            let done = txt.find("[DONE]").unwrap();
            assert!(fin < done, "{}", txt);
        });
    }


    #[test]
    fn test_breaker_half_open_and_sanitize_base() {
        let ck = "test-half-open|m";
        BREAKER_MAP.remove(ck);
        for _ in 0..3 { breaker_record_fail(ck, "net", 1, false); }
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(!breaker_is_open(ck, now_ms()));
        // 半开后一次失败不立即再熔
        breaker_record_fail(ck, "net", 60_000, false);
        assert!(!breaker_is_open(ck, now_ms()));
        BREAKER_MAP.remove(ck);
        let raw: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "x", "stName": "x", "apiBase": "https://user:pass@example.com/v1?token=abc#frag",
            "apiKey": "sk-test", "models": ["m1"], "okModels": ["m1"],
            "fallbackModels": ["gone"], "deletedModels": ["gone"]
        })).unwrap();
        let clean = sanitize_routes(vec![raw]);
        assert_eq!(clean[0].api_base, "https://example.com/v1");
        assert!(clean[0].fallback_models.is_empty());
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean, true);
        assert_eq!((auto_cnt, pair_cnt), (0, 1));
    }

    #[test]
    fn test_self_test_probe_model_ordering() {
        let models = json!({
            "data": [
                {"id": "auto"},
                {"id": "auto/gpt-4o"},
                {"id": "st_a/dall-e-3"},
                {"id": "st_a/text-embedding-3-small"},
                {"id": "st_a/claude-opus-4-6"},
                {"id": "st_a/gpt-4o"},
                {"id": "st_b/gpt-4o-mini"},
                {"id": "st_c/deepseek-chat"}
            ]
        });
        let list = build_self_test_probe_models(&models, true, 6);
        assert_eq!(list[0], "auto");
        // Round-robin across stations A, B, C before repeating station A
        assert_eq!(list[1], "st_a/claude-opus-4-6");
        assert_eq!(list[2], "st_b/gpt-4o-mini");
        assert_eq!(list[3], "st_c/deepseek-chat");
        assert_eq!(list[4], "st_a/gpt-4o");
        assert_eq!(list[5], "auto/gpt-4o");
        assert!(!list.iter().any(|m| m.contains("dall-e") || m.contains("embedding")));
    }

    #[test]
    fn test_420_model_policy_and_unknown_price_not_free() {
        let now = now_ms();
        let r_unknown_price: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_unk", "stName": "UnknownPrice", "apiBase": "https://a.example.com/v1",
            "apiKey": "sk-aaa1111111111111", "costTier": 0, "latencyMs": 100,
            "models": ["claude-sonnet-4"], "okModels": ["claude-sonnet-4"],
            "expireAtMs": now + 10 * 86_400_000, "priorityWeight": 10
        })).unwrap();
        let r_known_paid: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_paid", "stName": "KnownPaid", "apiBase": "https://b.example.com/v1",
            "apiKey": "sk-bbb2222222222222", "costTier": 2, "latencyMs": 400,
            "models": ["claude-sonnet-4"], "okModels": ["claude-sonnet-4"],
            "knownPricePer1k": 0.003, "expireAtMs": now + 2 * 86_400_000, "priorityWeight": 50
        })).unwrap();
        let cfg = RuntimeConfig {
            strategy: "smart".to_string(),
            only_verified: true,
            routes: vec![r_unknown_price.clone(), r_known_paid.clone()],
            model_policies: vec![
                ModelPolicyRule {
                    model_pattern: "claude-*".to_string(),
                    strategy: "cost".to_string(),
                    preferred_routes: Vec::new(),
                },
            ],
            ..RuntimeConfig::default()
        };
        // 4.2.0-02: unknown price must NEVER default to free (0); known price ranks first under cost policy
        let (cands_cost, _) = resolve_candidates(&cfg, "auto/claude-sonnet-4", "");
        assert_eq!(cands_cost.len(), 2);
        assert_eq!(cands_cost[0].route.st_id, "s_paid");
        assert_eq!(cands_cost[1].route.st_id, "s_unk");

        // Expiry strategy prefers soonest non-expired route
        let cfg_exp = RuntimeConfig {
            model_policies: vec![ModelPolicyRule {
                model_pattern: "claude-sonnet-4".to_string(),
                strategy: "expiry".to_string(),
                preferred_routes: Vec::new(),
            }],
            ..cfg.clone()
        };
        let (cands_exp, _) = resolve_candidates(&cfg_exp, "claude-sonnet-4", "");
        assert_eq!(cands_exp[0].route.st_id, "s_paid");

        // Priority strategy respects preferredRoutes & priorityWeight
        let cfg_prio = RuntimeConfig {
            model_policies: vec![ModelPolicyRule {
                model_pattern: "claude-sonnet-4".to_string(),
                strategy: "priority".to_string(),
                preferred_routes: vec!["s_unk".to_string()],
            }],
            ..cfg
        };
        let (cands_prio, _) = resolve_candidates(&cfg_prio, "claude-sonnet-4", "");
        assert_eq!(cands_prio[0].route.st_id, "s_unk");
    }

    #[test]
    fn test_420_client_auth_scope_budget_reserve_settle_rollback_restart() {
        let _gw_guard = gw_test_guard();
        let cid = format!("cli_t420_{}", now_ms());
        let client_ok = GatewayClientRule {
            id: cid.clone(),
            name: "DevCLI".to_string(),
            api_key: "sk-jzc-client-valid-key-123456".to_string(),
            revoked: false,
            allowed_models: vec!["gpt-4o*".to_string()],
            budget_requests: 2,
            budget_tokens: 2500,
            reserve_tokens_per_req: 1000,
        };
        let client_rev = GatewayClientRule {
            id: format!("{}_rev", cid),
            name: "RevokedCLI".to_string(),
            api_key: "sk-jzc-client-revoked-key-9999".to_string(),
            revoked: true,
            allowed_models: Vec::new(),
            budget_requests: 0,
            budget_tokens: 0,
            reserve_tokens_per_req: 1000,
        };
        let r: GatewayRouteEntry = serde_json::from_value(json!({
            "stId": "s_cli", "stName": "CliSite", "apiBase": "https://cli.example.com/v1",
            "apiKey": "sk-up1111111111111", "models": ["gpt-4o", "claude-sonnet-4"], "okModels": ["gpt-4o", "claude-sonnet-4"]
        })).unwrap();
        let cfg = RuntimeConfig {
            api_key: "sk-master-key-1234567890".to_string(),
            only_verified: true,
            routes: vec![r],
            clients: vec![client_ok.clone(), client_rev.clone()],
            ..RuntimeConfig::default()
        };
        assert!(matches!(resolve_client_auth(&cfg, "sk-master-key-1234567890"), ClientAuthVerdict::Master));
        assert!(matches!(resolve_client_auth(&cfg, "sk-jzc-client-valid-key-123456"), ClientAuthVerdict::Client(_)));
        assert!(matches!(resolve_client_auth(&cfg, "sk-jzc-client-revoked-key-9999"), ClientAuthVerdict::Revoked(_)));
        assert!(matches!(resolve_client_auth(&cfg, "sk-wrong-key"), ClientAuthVerdict::Invalid));

        // Model scope filtering (including anti-bypass on "auto" resolved candidates)
        assert!(client_allows_model(&client_ok, "auto/gpt-4o-mini"));
        assert!(!client_allows_model(&client_ok, "claude-sonnet-4"));
        let (mut auto_cands_all, _) = resolve_candidates(&cfg, "auto", "");
        filter_candidates_for_client(&mut auto_cands_all, Some(&client_ok));
        assert!(auto_cands_all.iter().all(|c| c.actual_model.starts_with("gpt-4o")));
        // Small token budget (< reserve_tokens_per_req) must not deadlock
        let small_cli = GatewayClientRule {
            id: format!("{}_small", cid), name: "Small".to_string(),
            api_key: "sk-jzc-small-budget-key-123456".to_string(),
            budget_tokens: 500, reserve_tokens_per_req: 1000, ..GatewayClientRule::default()
        };
        let g_small = ClientBudgetGuard::try_reserve(&small_cli).unwrap();
        drop(g_small);
        // Client abort after first byte must settle reserved budget (no free streaming bypass)
        let g_abort = ClientBudgetGuard::try_reserve(&small_cli).unwrap();
        g_abort.settle_on_client_abort();
        let after_abort = CLIENT_USAGE_MAP.get(&small_cli.id).unwrap().clone();
        assert_eq!(after_abort.requests, 1);
        assert_eq!(after_abort.tokens, 500);
        assert!(ClientBudgetGuard::try_reserve(&small_cli).is_err());
        CLIENT_USAGE_MAP.remove(&small_cli.id);

        // Scoped client calling "auto" picks allowed gpt-4o instead of starving behind higher-flagship claude-sonnet-4
        let client_auto_scoped = GatewayClientRule {
            allowed_models: vec!["auto".to_string(), "gpt-4o*".to_string()],
            ..client_ok.clone()
        };
        let (scoped_auto_cands, _) = resolve_candidates_for_client(&cfg, "auto", "", ResolvePurpose::Chat, Some(&client_auto_scoped));
        assert_eq!(scoped_auto_cands.len(), 1);
        assert_eq!(scoped_auto_cands[0].actual_model, "gpt-4o");
        let scoped_models = build_models_list_json_for_client(&cfg, Some(&client_ok));
        let ids: Vec<String> = scoped_models["data"].as_array().unwrap().iter()
            .filter_map(|v| v["id"].as_str().map(|s| s.to_string())).collect();
        assert!(ids.iter().any(|s| s.contains("gpt-4o")));
        assert!(!ids.iter().any(|s| s.contains("claude-sonnet-4")));

        // Concurrent budget reservation, failure rollback (Drop), settlement, and restart persistence
        CLIENT_USAGE_MAP.remove(&cid);
        let tmp_state = std::env::temp_dir().join(format!("mirror_gw_b3_{}.json", now_ms()));
        let tmp_path = tmp_state.to_string_lossy().to_string();
        set_state_file_and_load(&tmp_path);

        let g1 = ClientBudgetGuard::try_reserve(&client_ok).unwrap();
        let g2 = ClientBudgetGuard::try_reserve(&client_ok).unwrap();
        assert!(ClientBudgetGuard::try_reserve(&client_ok).is_err());
        drop(g2);
        g1.settle(600);
        let g3 = ClientBudgetGuard::try_reserve(&client_ok).unwrap();
        g3.settle(400);
        assert!(ClientBudgetGuard::try_reserve(&client_ok).is_err());
        persist_gateway_state(true);

        CLIENT_USAGE_MAP.remove(&cid);
        set_state_file_and_load(&tmp_path);
        let restored = CLIENT_USAGE_MAP.get(&cid).unwrap().clone();
        assert_eq!(restored.requests, 2);
        assert_eq!(restored.tokens, 1000);
        assert_eq!(restored.reserved_requests, 0);
        assert_eq!(restored.reserved_tokens, 0);
        CLIENT_USAGE_MAP.remove(&cid);
        if let Ok(mut sp) = STATE_FILE_PATH.write() { sp.clear(); }
        let _ = fs::remove_file(&tmp_state);
    }

    #[test]
    fn test_420_request_log_details_and_no_secret_leak() {
        let client_secret = "sk-jzc-super-secret-client-key-999";
        let cfg = RuntimeConfig {
            api_key: "sk-master-secret-key-123456".to_string(),
            clients: vec![GatewayClientRule {
                id: "c1".to_string(), name: "Cursor".to_string(),
                api_key: client_secret.to_string(), ..GatewayClientRule::default()
            }],
            ..RuntimeConfig::default()
        };
        let leaked = format!("upstream echoed {} and https://secret.example.com/v1", client_secret);
        let redacted = String::from_utf8(redact_upstream_error(leaked.as_bytes(), &cfg)).unwrap();
        assert!(!redacted.contains(client_secret));
        assert!(!redacted.contains("secret.example.com"));

        let trail = vec!["SiteA(429)".to_string(), "SiteB(200)".to_string()];
        assert_eq!(failover_reason_from_trail(&trail, true), "SiteA(429)");
        assert_eq!(failover_reason_from_trail(&["SiteA(200)".to_string()], true), "");
        let log_val = serde_json::to_value(&GatewayLogItem {
            at: 1, path: "/v1/chat/completions".to_string(), requested_model: "auto/gpt-4o".to_string(),
            actual_model: "gpt-4o".to_string(), station_name: "SiteB".to_string(), status: 200,
            ms: 820, attempts: "SiteA(429) -> SiteB(200)".to_string(), failover_used: true,
            affinity_hit: false, stream: true, translated: String::new(), client_ip: "127.0.0.1".to_string(),
            ttft_ms: 210, prompt_tokens: 120, completion_tokens: 80, total_tokens: 200,
            failover_reason: "SiteA(429)".to_string(), client_name: "Cursor".to_string(), policy_used: "cost".to_string(),
            error_summary: String::new(),
            cached_tokens: 60, finish_reason: "stop".to_string(), route_mode: "同协议直通 (chat)".to_string(),
        }).unwrap();
        assert_eq!(log_val["ttftMs"], 210);
        assert_eq!(log_val["totalTokens"], 200);
        assert_eq!(log_val["failoverReason"], "SiteA(429)");
        assert_eq!(log_val["clientName"], "Cursor");
        assert_eq!(log_val["policyUsed"], "cost");
    }

    #[test]
    fn test_420_external_checkin_ack_origin_and_auth() {
        let _gw_guard = gw_test_guard();
        if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
        assert!(record_external_checkin_ack("http://127.0.0.1:8080/checkin", "chrome").is_err());
        assert!(record_external_checkin_ack("javascript:alert(1)", "chrome").is_err());
        let a1 = record_external_checkin_ack("https://TokenRouter.cv/benefits/?tab=1", "chrome-tm").unwrap();
        assert_eq!(a1.origin, "https://tokenrouter.cv");
        let a2 = record_external_checkin_ack("https://tokenrouter.cv/dashboard", "chrome-tm").unwrap();
        assert!(a2.id > a1.id);
        let snap = snapshot_external_checkin_acks();
        assert_eq!(snap.len(), 1);
        assert_eq!(snap[0].id, a2.id);
        assert_eq!(snap[0].origin, "https://tokenrouter.cv");
        if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
    }

    #[test]
    fn test_420_checkin_ack_key_scope_and_runtime_require_tools() {
        let _gw_guard = gw_test_guard();
        let ack_secret = "sk-jz-ck-least-privilege-99999999";
        let cfg = RuntimeConfig {
            api_key: "sk-master-secret-key-123456".to_string(),
            checkin_ack_key: ack_secret.to_string(),
            ..RuntimeConfig::default()
        };
        assert!(matches!(resolve_client_auth(&cfg, ack_secret), ClientAuthVerdict::CheckinAckOnly));
        assert!(matches!(resolve_client_auth(&cfg, "sk-master-secret-key-123456"), ClientAuthVerdict::Master));
        let leaked = format!("upstream echoed {}", ack_secret);
        let redacted = String::from_utf8(redact_upstream_error(leaked.as_bytes(), &cfg)).unwrap();
        assert!(!redacted.contains(ack_secret));

        let pirten_err = r#"{"error":{"message":"本站仅支持带工具调用的编程 Agent 客户端，不支持纯聊天/无工具调用，本次不扣额度"}}"#.as_bytes();
        assert!(is_tools_required_error(400, pirten_err));
        assert!(is_tools_required_error(422, br#"{"error":{"message":"tools required for coding agent"}}"#));
        assert!(!is_tools_required_error(400, br#"{"error":{"message":"invalid model name"}}"#));
        let rk = "test-pirten::default";
        let sk_claude = require_tools_slot_key(rk, "claude-sonnet-4");
        let sk_o1 = require_tools_slot_key(rk, "o1-mini");
        REQUIRE_TOOLS_MAP.remove(&sk_claude);
        REQUIRE_TOOLS_MAP.remove(&sk_o1);
        assert!(!is_route_require_tools(rk, "claude-sonnet-4"));
        record_route_require_tools(rk, "claude-sonnet-4");
        assert!(is_route_require_tools(rk, "claude-sonnet-4"));
        assert!(!is_route_require_tools(rk, "o1-mini"), "require_tools must be scoped by model family");
        REQUIRE_TOOLS_MAP.remove(&sk_claude);

        // P2-10 + Pinning contract: LAN IP SAN private-only + no silent cert rotation on IP change
        let ips = normalize_lan_san_ips(&["127.0.0.1".to_string(), "8.8.8.8".to_string(), "192.168.1.50".to_string(), "invalid".to_string(), "192.168.1.50".to_string()]);
        assert_eq!(ips, vec!["192.168.1.50".to_string()]);
        let (cert_der, key_der) = gen_self_signed_cert(&ips).unwrap();
        assert!(cert_der.windows(4).any(|w| w == [192, 168, 1, 50]));
        assert!(build_tls_acceptor(cert_der, key_der).is_ok());

        let tmp_dir = std::env::temp_dir().join(format!("jz_tls_pin_{}", now_ms()));
        let _ = fs::create_dir_all(&tmp_dir);
        let st_file = tmp_dir.join("gw_state.json");
        let st_str = st_file.to_string_lossy().to_string();
        let (_, fp1, san1) = load_or_gen_tls_acceptor(&st_str, &["192.168.1.50".to_string()], false).unwrap();
        assert_eq!(san1, vec!["192.168.1.50".to_string()]);
        let (_, fp2, san2) = load_or_gen_tls_acceptor(&st_str, &["192.168.2.99".to_string()], false).unwrap();
        assert_eq!(fp2, fp1, "existing valid cert must never be silently rotated");
        assert_eq!(san2, vec!["192.168.1.50".to_string()]);
        let (_, fp3, san3) = load_or_gen_tls_acceptor(&st_str, &["192.168.2.99".to_string()], true).unwrap();
        assert_ne!(fp3, fp1);
        assert_eq!(san3, vec!["192.168.2.99".to_string()]);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_421_gateway_security_hardening() {
        // 1. Loopback-only mode rejects non-loopback IP / .local Host headers; LAN mode accepts private IP
        assert!(is_allowed_host_header("127.0.0.1:18080", false));
        assert!(is_allowed_host_header("localhost:18080", false));
        assert!(!is_allowed_host_header("192.168.1.50:18080", false));
        assert!(!is_allowed_host_header("8.8.8.8:18080", true));
        assert!(is_allowed_host_header("192.168.1.50:18080", true));
        assert!(!is_allowed_host_header("127.0.0.1@evil.com", true));

        // 2. Path traversal & null-byte rejection
        assert!(!has_malformed_request_path("/v1/chat/completions"));
        assert!(has_malformed_request_path("/v1/../admin"));
        assert!(has_malformed_request_path("/v1/%2e%2e/secret"));
        assert!(has_malformed_request_path("/v1/models%00.json"));

        // 3. Generic secret fallback redaction in upstream errors
        let cfg = RuntimeConfig::default();
        let leaked = b"upstream failed with Bearer secret_token_abcdefghijklmnop and sk-live-1234567890abcdefghij";
        let red = String::from_utf8(redact_upstream_error(leaked, &cfg)).unwrap();
        assert!(!red.contains("secret_token_abcdefghijklmnop"), "Bearer leaked: {}", red);
        assert!(!red.contains("1234567890abcdefghij"), "sk- key leaked: {}", red);
        assert!(red.contains("[redacted]"), "{}", red);
    }

    #[test]
    fn test_421_sse_probe_crlf_lf_and_chunk_split() {
        // 1. Standard CRLF short stream with trailing [DONE] must be recognized as Visible (not empty-sse)
        let mut p1 = SseVisibilityProbe::new("chat");
        let crlf_stream = b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n";
        assert!(matches!(p1.feed_and_check(crlf_stream), SseProbeVerdict::Visible));

        // 2. CRLF boundary split across network chunks (\r\n | \r\n)
        let mut p2 = SseVisibilityProbe::new("chat");
        assert!(matches!(p2.feed_and_check(b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\r\n"), SseProbeVerdict::Pending));
        assert!(matches!(p2.feed_and_check(b"\r\ndata: [DONE]\r\n\r\n"), SseProbeVerdict::Visible));

        // 3. Standard LF stream still works
        let mut p3 = SseVisibilityProbe::new("chat");
        assert!(matches!(p3.feed_and_check(b"data: {\"choices\":[{\"delta\":{\"content\":\"lf\"}}]}\n\ndata: [DONE]\n\n"), SseProbeVerdict::Visible));
    }


    #[test]
    fn test_421_gateway_stability_alias_match_and_scoring() {
        let mut r = GatewayRouteEntry::default();
        r.st_id = "st-alias".to_string();
        r.acct_id = "default".to_string();
        r.st_name = "AliasSite".to_string();
        r.models = vec![
            "anthropic/claude-3.5-sonnet".to_string(),
            "Pro/deepseek-ai/DeepSeek-V3".to_string(),
            "gpt-4o-mini".to_string(),
        ];
        r.deleted_models = vec!["deepseek-r1".to_string()];
        assert_eq!(r.matched_model_name("claude-3-5-sonnet").as_deref(), Some("anthropic/claude-3.5-sonnet"));
        assert_eq!(r.matched_model_name("deepseek-v3").as_deref(), Some("Pro/deepseek-ai/DeepSeek-V3"));
        assert_eq!(r.matched_model_name("gpt-4o"), None);
        assert_eq!(r.matched_model_name("deepseek-r1"), None);

        let mut r_good = GatewayRouteEntry::default();
        r_good.st_id = "st-stab-good".to_string(); r_good.acct_id = "default".to_string(); r_good.latency_ms = 300;
        let mut r_flaky = GatewayRouteEntry::default();
        r_flaky.st_id = "st-stab-flaky".to_string(); r_flaky.acct_id = "default".to_string(); r_flaky.latency_ms = 200;
        let rk_flaky = r_flaky.route_key();
        STATION_STATS.insert(rk_flaky.clone(), GatewayStationStat {
            st_id: r_flaky.st_id.clone(), acct_id: r_flaky.acct_id.clone(), st_name: "Flaky".to_string(),
            total_req: 10, ok_req: 3, fail_req: 7, ewma_ms: 200, last_status: 502, last_at: now_ms(),
            last_model: "m".to_string(), ..GatewayStationStat::default()
        });
        let (_, score_good) = candidate_cooled_and_score(&r_good, "m", now_ms(), 0);
        let (_, score_flaky) = candidate_cooled_and_score(&r_flaky, "m", now_ms(), 0);
        assert!(score_good < score_flaky, "good={} should beat flaky={}", score_good, score_flaky);
        STATION_STATS.remove(&rk_flaky);
    }

    #[test]
    fn test_421_sse_passthrough_usage_extraction() {
        // OpenAI trailing usage chunk
        let oai_tail = b"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1200,\"completion_tokens\":340}}\n\ndata: [DONE]\n\n";
        assert_eq!(extract_sse_usage_from_bytes(b"", oai_tail), (1200, 340));
        // Anthropic split: input_tokens in message_start (head), output_tokens in message_delta (tail)
        let ant_head = b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":880,\"output_tokens\":1}}}\n\n";
        let ant_tail = b"event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":265}}\n\n";
        assert_eq!(extract_sse_usage_from_bytes(ant_head, ant_tail), (880, 265));
        // Responses API response.completed usage
        let resp_tail = b"data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":512,\"output_tokens\":128}}}\n\n";
        assert_eq!(extract_sse_usage_from_bytes(b"", resp_tail), (512, 128));
        // Gemini usageMetadata
        let gem_tail = b"data: {\"usageMetadata\":{\"promptTokenCount\":640,\"candidatesTokenCount\":190}}\n\n";
        assert_eq!(extract_sse_usage_from_bytes(b"", gem_tail), (640, 190));
    }

    #[test]
    fn test_421_audit_security_fixes() {
        // 1. Strict loopback Origin parsing (blocks [::1].evil.com and userinfo)
        assert!(is_loopback_origin("http://127.0.0.1:8080"));
        assert!(is_loopback_origin("http://localhost:3000"));
        assert!(is_loopback_origin("http://[::1]:18080"));
        assert!(!is_loopback_origin("http://[::1].evil.com"));
        assert!(!is_loopback_origin("https://localhost:80@evil.com"));
        assert!(!is_loopback_origin("http://127.0.0.1/extra"));

        // 2. Constant-time compare handles equal & unequal lengths cleanly
        assert!(const_time_eq("sk-jz-secret-1234", "sk-jz-secret-1234"));
        assert!(!const_time_eq("sk-jz-secret-1234", "sk-jz-secret-123"));
        assert!(!const_time_eq("", ""));

        // 3. Literal fake-IP SSRF ranges blocked on raw IP literals; /64 mask on mihomo IPv6
        assert!(crate::security::is_disallowed_host_literal("198.18.0.1"));
        assert!(crate::security::is_disallowed_host_literal("[fc00::1]"));
        assert!(crate::security::is_fake_ip("fdfe:dcba:9876::1".parse().unwrap()));
        assert!(!crate::security::is_fake_ip("fdfe:dcba:9876:1::1".parse().unwrap()));

        // 4. WebDAV path traversal segments stripped
        assert_eq!(crate::webdav::join_webdav_url("https://dav.example.com/root/", "../../etc/passwd"), "https://dav.example.com/root/etc/passwd");

        // 5. StationPack canonical_json aligns with ECMAScript for 0.000002 & integer floats
        assert_eq!(crate::stationpack::canonical_json(&json!({"scale": 0.000002, "n": 1.0})), r#"{"n":1,"scale":0.000002}"#);

        // 6. rewardExtract blocks sensitive field paths
        let step = json!({"okWhen": "status == 200", "rewardExtract": "data.api_token"});
        let adj = crate::stationpack::adjudicate_step(&step, &json!({"data": {"api_token": "sk-secret"}}), 200, &Map::new());
        assert!(adj["reward"].is_null());
    }

    #[test]
    fn test_421_live_verified_promotes_fallback_model() {
        let mut r = GatewayRouteEntry::default();
        r.st_id = "st-live-prom".to_string();
        r.acct_id = "acct-main".to_string();
        r.st_name = "LivePromSite".to_string();
        r.models = vec![];
        r.ok_models = vec![];
        r.fallback_models = vec!["claude-sonnet-4".to_string()];
        let mut cfg = RuntimeConfig::default();
        cfg.only_verified = true;
        cfg.routes = vec![r.clone()];

        // Before live 2xx: fallback model is routable with verified=false, not exposed in /v1/models
        let (cands0, _) = resolve_candidates_for_client(&cfg, "claude-sonnet-4", "", ResolvePurpose::Chat, None);
        assert_eq!(cands0.len(), 1);
        assert!(!cands0[0].verified);
        assert_eq!(summarize_exposed_models(&cfg.routes, true), (0, 0));

        // After real 2xx via gateway: immediately promoted in LIVE_VERIFIED_MAP & exposed in /v1/models
        record_station_stat("st-live-prom", "acct-main", "LivePromSite", "claude-sonnet-4", 200, 120, false, 10, 20);
        let (cands1, _) = resolve_candidates_for_client(&cfg, "claude-sonnet-4", "", ResolvePurpose::Chat, None);
        assert_eq!(cands1.len(), 1);
        assert!(cands1[0].verified, "live 2xx must immediately promote fallback model to verified");
        assert_eq!(summarize_exposed_models(&cfg.routes, true), (0, 1));
        let listed = build_models_list_json_for_client(&cfg, None);
        let ids: Vec<&str> = listed["data"].as_array().unwrap().iter().filter_map(|v| v["id"].as_str()).collect();
        assert!(ids.iter().any(|id| id.ends_with("/claude-sonnet-4")), "promoted model must appear in /v1/models: {:?}", ids);

        // Cleanup global state so parallel tests remain isolated
        LIVE_VERIFIED_MAP.remove(&live_verified_key("st-live-prom", "acct-main", "claude-sonnet-4"));
        STATION_STATS.remove(&r.route_key());
    }

    #[test]
    fn test_421_proxy_ssrf_and_dry_run_lock_guard() {
        let _g = gw_test_guard();
        set_app_locked(true);
        let locked_res: Value = serde_json::from_str(&gateway_dry_run_route_json(r#"{"model":"gpt-4o"}"#)).unwrap();
        set_app_locked(false);
        assert_eq!(locked_res["ok"], false);
        assert_eq!(locked_res["error"], "app_locked");
    }

    #[test]
    fn test_421_pre_generation_500_failover_and_error_summary() {
        assert!(is_pre_generation_500_failover(500, br#"{"error":{"message":"No available channel for model gemini-4-neon"}}"#, 4200));
        assert!(is_pre_generation_500_failover(500, "{\"error\":{\"message\":\"当前分组无可用渠道\"}}".as_bytes(), 3500));
        assert!(is_pre_generation_500_failover(500, br#"{"error":{"message":"internal server error"}}"#, 429));
        assert!(!is_pre_generation_500_failover(500, br#"{"error":{"message":"internal server error"}}"#, 6500));
        assert!(!is_pre_generation_500_failover(500, br#"{"error":{"message":"content_filter triggered"}}"#, 300));
        assert!(!is_pre_generation_500_failover(500, br#"{"error":{"message":"maximum context length exceeded"}}"#, 200));
        let cfg = RuntimeConfig { api_key: "sk-jz-secret1234567890".to_string(), ..RuntimeConfig::default() };
        let sum = extract_redacted_error_summary(br#"{"error":{"code":"no_channel","message":"key sk-jz-secret1234567890 has no available channel"}}"#, &cfg);
        assert!(sum.contains("no_channel") && sum.contains("no available channel") && !sum.contains("sk-jz-secret1234567890"), "sum={}", sum);
    }
    #[test]
    fn test_421_responses_stream_fixes_and_bare_auto_same_protocol() {
        // 1. Empty reasoning-only response.completed: feed stays Pending,
        //    finalize_on_eof treats terminal-ok as Visible (2027-01-02 对齐生产 saw_terminal_ok)
        let mut p_empty = SseVisibilityProbe::new("responses");
        let empty_ev = b"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"r1\",\"status\":\"completed\",\"output\":[{\"type\":\"reasoning\",\"summary\":[]}]}}\n\n";
        assert!(matches!(p_empty.feed_and_check(empty_ev), SseProbeVerdict::Pending));
        assert!(matches!(p_empty.finalize_on_eof(), SseProbeVerdict::Visible));

        // 2. response.output_text.done & function_call_arguments.done ARE Visible
        let mut p_done = SseVisibilityProbe::new("responses");
        assert!(matches!(
            p_done.feed_and_check(b"data: {\"type\":\"response.output_text.done\",\"text\":\"hello\"}\n\n"),
            SseProbeVerdict::Visible
        ));
        let mut p_fc = SseVisibilityProbe::new("responses");
        assert!(matches!(
            p_fc.feed_and_check(b"data: {\"type\":\"response.function_call_arguments.done\",\"arguments\":\"{\\\"q\\\":1}\"}\n\n"),
            SseProbeVerdict::Visible
        ));

        // 3. stream_translate_responses_to_openai: completed-only tool_call + short stream (sniff_eof)
        let rt = try_runtime().unwrap();
        let fc_sse = concat!(
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_tc\",\"status\":\"completed\",",
            "\"output\":[{\"type\":\"function_call\",\"call_id\":\"call_9\",\"name\":\"ping\",\"arguments\":\"{\\\"ok\\\":true}\"}],",
            "\"usage\":{\"input_tokens\":12,\"output_tokens\":5}}}\n\n"
        );
        let (pt, ct, ok, out_str) = rt.block_on(async {
            let mut buf: Vec<u8> = Vec::new();
            let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
            let (p, c, ok) = stream_translate_responses_to_openai(&mut buf, fc_sse.as_bytes(), empty_s, "auto", 10).await;
            (p, c, ok, String::from_utf8_lossy(&buf).to_string())
        });
        assert!(ok && pt == 12 && ct == 5, "ok={} pt={} ct={} out={}", ok, pt, ct, out_str);
        assert!(out_str.contains("\"name\":\"ping\"") && out_str.contains("\"finish_reason\":\"tool_calls\"") && out_str.contains("[DONE]"), "out={}", out_str);

        // 4. Mid-stream response.failed must return ok=false and NOT emit finish_reason stop / [DONE]
        let fail_sse = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\n",
            "data: {\"type\":\"response.failed\",\"response\":{\"status\":\"failed\",\"error\":{\"message\":\"upstream overloaded\"}}}\n\n"
        );
        let (ok_fail, fail_out) = rt.block_on(async {
            let mut buf: Vec<u8> = Vec::new();
            let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
            let (_, _, ok) = stream_translate_responses_to_openai(&mut buf, fail_sse.as_bytes(), empty_s, "auto", 10).await;
            (ok, String::from_utf8_lossy(&buf).to_string())
        });
        assert!(!ok_fail, "response.failed must return stream_ok=false");
        assert!(fail_out.contains("upstream overloaded") && !fail_out.contains("[DONE]"), "fail_out={}", fail_out);

        // 5. Bare "auto" prefers same-protocol chat->chat route over cross-protocol chat->responses
        let mut r_resp = GatewayRouteEntry::default();
        r_resp.st_id = "st-codex".to_string();
        r_resp.st_name = "Alcodex".to_string();
        r_resp.probe_shape = "responses".to_string();
        r_resp.models = vec!["gpt-5-codex".to_string()];
        r_resp.ok_models = vec!["gpt-5-codex".to_string()];

        let mut r_chat = GatewayRouteEntry::default();
        r_chat.st_id = "st-chat".to_string();
        r_chat.st_name = "Casa".to_string();
        r_chat.probe_shape = "chat".to_string();
        r_chat.models = vec!["gpt-6.3-astra".to_string()];
        r_chat.ok_models = vec!["gpt-6.3-astra".to_string()];

        let mut cfg = RuntimeConfig::default();
        cfg.cross_protocol = true;
        cfg.routes = vec![r_resp, r_chat];
        let (mut cands, aff) = resolve_candidates_for_client(&cfg, "auto", "", ResolvePurpose::Chat, None);
        prefer_same_protocol_for_bare_auto(&mut cands, &cfg, "chat", aff);
        assert_eq!(cands[0].route.st_name, "Casa", "bare auto on /chat/completions must prefer native chat route over chat->responses");

        // On /v1/responses, bare auto prefers native responses route
        let (mut cands_r, aff_r) = resolve_candidates_for_client(&cfg, "auto", "", ResolvePurpose::Chat, None);
        prefer_same_protocol_for_bare_auto(&mut cands_r, &cfg, "responses", aff_r);
        assert_eq!(cands_r[0].route.st_name, "Alcodex", "bare auto on /responses must prefer native responses route");

        // 6. Dry-run with rotate strategy must NOT advance RR_MAP counter
        let mut cfg_rot = RuntimeConfig::default();
        cfg_rot.strategy = "rotate".to_string();
        let mut ra = GatewayRouteEntry::default();
        ra.st_id = "rot-a".to_string(); ra.st_name = "RotA".to_string(); ra.models = vec!["m-rot".to_string()]; ra.ok_models = vec!["m-rot".to_string()];
        let mut rb = GatewayRouteEntry::default();
        rb.st_id = "rot-b".to_string(); rb.st_name = "RotB".to_string(); rb.models = vec!["m-rot".to_string()]; rb.ok_models = vec!["m-rot".to_string()];
        cfg_rot.routes = vec![ra, rb];
        RR_MAP.remove("m-rot");
        let (d1, _) = resolve_candidates_readonly(&cfg_rot, "m-rot", "");
        let (d2, _) = resolve_candidates_readonly(&cfg_rot, "m-rot", "");
        assert_eq!(d1[0].route.st_id, "rot-a");
        assert_eq!(d2[0].route.st_id, "rot-a", "dry-run must not mutate RR_MAP");
        assert!(RR_MAP.get("m-rot").is_none());
        // 7. Virtual Model Alias resolves target, exposes in /v1/models, and applies alias preferred route
        let mut cfg_al = RuntimeConfig::default();
        cfg_al.cross_protocol = true;
        let mut r1 = GatewayRouteEntry::default();
        r1.st_id = "s-casa".to_string(); r1.st_name = "Casa".to_string(); r1.probe_shape = "chat".to_string();
        r1.models = vec!["gpt-6.3-astra".to_string()]; r1.ok_models = vec!["gpt-6.3-astra".to_string()];
        let mut r2 = GatewayRouteEntry::default();
        r2.st_id = "s-other".to_string(); r2.st_name = "Other".to_string(); r2.probe_shape = "chat".to_string();
        r2.models = vec!["gpt-6.3-astra".to_string()]; r2.ok_models = vec!["gpt-6.3-astra".to_string()];
        cfg_al.routes = vec![r2, r1];
        cfg_al.model_aliases = sanitize_model_aliases(vec![ModelAliasRule {
            alias: "dsh-main".to_string(),
            target_model: "auto/gpt-6.3-astra".to_string(),
            strategy: "priority".to_string(),
            preferred_routes: vec!["s-casa".to_string()],
            prefer_same_protocol: true,
        }]);
        let (al_cands, _) = resolve_candidates_readonly(&cfg_al, "dsh-main", "");
        assert_eq!(al_cands.len(), 2);
        assert_eq!(al_cands[0].route.st_id, "s-casa", "alias preferred_routes must win");
        assert_eq!(al_cands[0].actual_model, "gpt-6.3-astra");
        let al_list = build_models_list_json_for_client(&cfg_al, None);
        let al_ids: Vec<&str> = al_list["data"].as_array().unwrap().iter().filter_map(|v| v["id"].as_str()).collect();
        assert!(al_ids.contains(&"dsh-main"), "virtual alias must appear in /v1/models");
        assert_eq!(extract_cached_tokens(&json!({"usage": {"prompt_tokens": 1000, "prompt_tokens_details": {"cached_tokens": 800}}})), 800);
    }

    #[test]
    fn test_mobile_client_compat_headers_sanitize_inflight_and_retry_after() {
        let _gw_guard = gw_test_guard();
        // 1. Body sanitization for Anthropic & OpenAI reasoning models
        let mut ant = json!({
            "model": "claude-sonnet-4",
            "temperature": 0.7,
            "top_p": 0.9,
            "system": "",
            "tools": [],
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "user", "content": "again"}
            ]
        });
        sanitize_client_request_body(&mut ant, "messages", "claude-sonnet-4");
        assert!(ant.get("top_p").is_none(), "Anthropic drops top_p when temperature is present");
        assert!(ant.get("tools").is_none(), "empty tools array dropped");
        assert!(ant.get("system").is_none(), "empty system string dropped");
        assert_eq!(ant["messages"].as_array().unwrap().len(), 1, "consecutive same-role messages merged");

        let mut o3 = json!({
            "model": "o3-mini",
            "max_tokens": 2048,
            "top_p": null,
            "messages": [{"role": "user", "content": "solve"}]
        });
        sanitize_client_request_body(&mut o3, "chat", "o3-mini");
        assert!(o3.get("max_tokens").is_none());
        assert_eq!(o3["max_completion_tokens"], 2048);
        assert!(o3.get("top_p").is_none());

        // 2. Precise Retry-After & x-ratelimit-reset-* parsing
        let mut h1 = HeaderMap::new();
        h1.insert(HeaderName::from_static("retry-after"), HeaderValue::from_static("3"));
        assert_eq!(parse_retry_after_ms(&h1), Some(3_000));
        let mut h2 = HeaderMap::new();
        h2.insert(HeaderName::from_static("x-ratelimit-reset-requests"), HeaderValue::from_static("1m5s"));
        assert_eq!(parse_retry_after_ms(&h2), Some(65_000));

        // 3. In-flight RAII guard & concurrency-aware score penalty
        let r = GatewayRouteEntry {
            st_id: "s-inf".to_string(),
            st_name: "PubFree".to_string(),
            api_base: "https://pub.example.com/v1".to_string(),
            api_key: "sk-pub123456".to_string(),
            models: vec!["gpt-4o".to_string()],
            ok_models: vec!["gpt-4o".to_string()],
            latency_ms: 500,
            ..GatewayRouteEntry::default()
        };
        let rk = r.route_key();
        let (_, base_sc) = candidate_cooled_and_score(&r, "gpt-4o", now_ms(), 0);
        {
            let _g = RouteInFlightGuard::acquire(&rk);
            assert_eq!(in_flight_count(&rk), 1);
            let (_, busy_sc) = candidate_cooled_and_score(&r, "gpt-4o", now_ms(), 0);
            assert!(busy_sc >= base_sc + 2_200, "in-flight route must get concurrency spread penalty");
        }
        assert_eq!(in_flight_count(&rk), 0, "RAII guard must release in-flight slot on drop");

        // 4. Auto header profile override & learned profile
        let cand = ResolvedCandidate { route: r.clone(), actual_model: "gpt-4o".to_string(), verified: true, cooled_down: false, score_ms: 500, orig_idx: 0 };
        let mut body = json!({"model": "gpt-4o", "messages": [{"role": "user", "content": "hi"}]});
        let (_, hdrs) = build_upstream_target_and_headers_with_profile(&cand, "chat", true, &mut body, "sk-pub123456", Some("cherry"));
        assert_eq!(hdrs.get("x-title").and_then(|v| v.to_str().ok()), Some("Cherry Studio"));
        assert_eq!(normalize_header_profile("Cherry"), "cherry");
        assert_eq!(normalize_header_profile("unknown"), "auto");

        // 5. api-key header auth supported while ?key= remains disabled
        let mut ah = HashMap::new();
        ah.insert("api-key".to_string(), "sk-jz-mobile-key-123456".to_string());
        assert_eq!(extract_client_key_from_headers(&ah).as_deref(), Some("sk-jz-mobile-key-123456"));
    }

    #[test]
    fn test_long_conversation_100_turn_break_epoch_and_folding() {
        let _gw_guard = gw_test_guard();
        // 1. SessionTurnLimit classification & failover-safe
        assert_eq!(
            classify_upstream_error(400, r#"{"error":{"message":"当前会话已达100轮限制，请新开会话"}}"#.as_bytes()),
            UpstreamErrClass::SessionTurnLimit
        );
        assert_eq!(
            classify_upstream_error(403, br#"{"error":{"code":"turn_limit_exceeded","message":"Max turns reached, please start a new session"}}"#),
            UpstreamErrClass::SessionTurnLimit
        );
        assert!(failover_safe_class(UpstreamErrClass::SessionTurnLimit));

        // 2. Per-session epoch UUID isolation & rotation (no static route_key collision)
        let (_, _, s_a0) = derive_epoch_uuids("st1:acct1", "fp:convA", 0);
        let (_, _, s_b0) = derive_epoch_uuids("st1:acct1", "fp:convB", 0);
        let (_, _, s_a1) = derive_epoch_uuids("st1:acct1", "fp:convA", 1);
        assert_ne!(s_a0, s_b0, "different conversations must use distinct session IDs");
        assert_ne!(s_a0, s_a1, "bumping epoch must rotate session ID");

        let rk_ep = format!("st_ep_{}:default", now_ms());
        assert_eq!(current_session_epoch(&rk_ep, "fp:test"), 0);
        for _ in 0..3 { record_session_epoch_turn(&rk_ep, "fp:test", 3); }
        assert_eq!(current_session_epoch(&rk_ep, "fp:test"), 1, "proactive turn counter auto-rotates epoch");
        assert_eq!(bump_session_epoch(&rk_ep, "fp:test"), 2);

        // 3. OpenAI Chat lossless segmented folding preserves system + tool_call/tool boundary
        let mut msgs = vec![json!({"role": "system", "content": "sys prompt"})];
        for i in 0..95 {
            msgs.push(json!({"role": "user", "content": format!("question {}", i)}));
            if i == 70 {
                msgs.push(json!({"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "read", "arguments": "{}"}}]}));
                msgs.push(json!({"role": "tool", "tool_call_id": "c1", "content": "file body"}));
                msgs.push(json!({"role": "assistant", "content": format!("answer {}", i)}));
            } else {
                msgs.push(json!({"role": "assistant", "content": format!("answer {}", i)}));
            }
        }
        let mut chat_body = json!({"model": "gpt-4o", "messages": msgs});
        assert!(count_conversation_turns(&chat_body, "chat") >= 95);
        assert!(fold_long_conversation_turns(&mut chat_body, "chat", 80, None));
        let folded_turns = count_conversation_turns(&chat_body, "chat");
        // 2027-01-02 对齐生产：折叠后轮次 <= 60
        assert!(folded_turns <= 60, "folded turns must stay well below 100 (got {})", folded_turns);
        let arr = chat_body["messages"].as_array().unwrap();
        assert_eq!(arr[0]["role"], "system", "system message preserved");
        assert!(arr[1]["content"].as_str().unwrap().contains("早先对话历史归档"), "folded archive inserted");
        assert_eq!(arr[3]["role"], "user", "kept slice starts cleanly on user turn");

        // 4. Anthropic Messages folding keeps tool_use/tool_result intact
        let mut amsgs = Vec::new();
        for i in 0..90 {
            amsgs.push(json!({"role": "user", "content": format!("u{}", i)}));
            amsgs.push(json!({"role": "assistant", "content": [{"type": "tool_use", "id": format!("t{}", i), "name": "Read", "input": {}}]}));
            amsgs.push(json!({"role": "user", "content": [{"type": "tool_result", "tool_use_id": format!("t{}", i), "content": "ok"}]}));
            amsgs.push(json!({"role": "assistant", "content": format!("a{}", i)}));
        }
        let mut ant_body = json!({"model": "claude-sonnet-4", "system": "be helpful", "messages": amsgs});
        assert!(fold_long_conversation_turns(&mut ant_body, "messages", 80, Some(24)));
        let a_arr = ant_body["messages"].as_array().unwrap();
        assert_eq!(a_arr[0]["role"], "user");
        assert_eq!(a_arr[1]["role"], "assistant");
        assert!(!is_tool_result_msg(&a_arr[2]), "never start kept slice with orphan tool_result");

        // 5. Gemini native contents folding
        let mut g_contents = Vec::new();
        for i in 0..90 {
            g_contents.push(json!({"role": "user", "parts": [{"text": format!("gu{}", i)}]}));
            g_contents.push(json!({"role": "model", "parts": [{"text": format!("gm{}", i)}]}));
        }
        let mut gem_body = json!({"contents": g_contents});
        assert!(fold_long_conversation_turns(&mut gem_body, "gemini", 80, None));
        assert!(count_conversation_turns(&gem_body, "gemini") <= 60); // 2027-01-02 对齐生产：Gemini 折叠同样 <= 60

        // 6. Force fresh session overwrites stale metadata.user_id
        let r_cc = GatewayRouteEntry {
            st_id: "s-cc".to_string(),
            st_name: "PubCC".to_string(),
            api_base: "https://pubcc.example.com/v1".to_string(),
            api_key: "sk-cc123456".to_string(),
            models: vec!["claude-sonnet-4".to_string()],
            ok_models: vec!["claude-sonnet-4".to_string()],
            ..GatewayRouteEntry::default()
        };
        let cand_cc = ResolvedCandidate { route: r_cc, actual_model: "claude-sonnet-4".to_string(), verified: true, cooled_down: false, score_ms: 400, orig_idx: 0 };
        let mut m_body = json!({"model": "claude-sonnet-4", "metadata": {"user_id": "stale_old_uid"}, "messages": [{"role": "user", "content": "hi"}]});
        let (_, _) = build_upstream_target_and_headers_ex(&cand_cc, "messages", true, &mut m_body, "sk-cc123456", Some("claude"), "fp:conv1", 1, true);
        assert_ne!(m_body["metadata"]["user_id"].as_str(), Some("stale_old_uid"), "stale metadata.user_id rotated on epoch > 0");

        // 7. HTTP 500 explicit turn limit still classified as SessionTurnLimit
        assert_eq!(
            classify_upstream_error(500, r#"{"error":{"message":"已达到100轮对话限制，请新开会话"}}"#.as_bytes()),
            UpstreamErrClass::SessionTurnLimit
        );

        // 8. Fixed-stride chunked folding stability: turn 81 and turn 105 share identical folded archive prefix!
        let make_chat_n = |n: usize| {
            let mut ms = vec![json!({"role": "system", "content": "sys"})];
            for i in 0..n {
                ms.push(json!({"role": "user", "content": format!("u_{}", i)}));
                ms.push(json!({"role": "assistant", "content": format!("a_{}", i)}));
            }
            json!({"model": "gpt-4o", "messages": ms})
        };
        let mut c81 = make_chat_n(81);
        let mut c105 = make_chat_n(105);
        assert!(fold_long_conversation_turns(&mut c81, "chat", 80, None));
        assert!(fold_long_conversation_turns(&mut c105, "chat", 80, None));
        assert_eq!(c81["messages"][1]["content"], c105["messages"][1]["content"], "fixed-stride chunk keeps identical archive prefix across turns 81..119");
        assert!(count_conversation_turns(&c105, "chat") <= 80);

        // 9. Reverse-priority archive keeps first user goal + newest entries under 48KB cap
        let mut big_older = vec![json!({"role": "user", "content": "GOAL_FIRST_KEEP"})];
        for i in 0..60 {
            big_older.push(json!({"role": "user", "content": format!("OLD_{}_{}", i, "x".repeat(1200))}));
        }
        big_older.push(json!({"role": "user", "content": "RECENT_TAIL_KEEP"}));
        let arch = build_folded_archive_text(&big_older);
        assert!(arch.contains("GOAL_FIRST_KEEP"), "first goal must survive 48KB cap");
        assert!(arch.contains("RECENT_TAIL_KEEP"), "newest older turns must survive 48KB cap");

        // 10. Non-claude OpenAI Chat body session fields rotate on epoch > 0
        let mut chat_rot = json!({"model": "gpt-4o", "user": "old_user", "session_id": "old_sid", "prompt_cache_key": "old_pck", "messages": [{"role": "user", "content": "hi"}]});
        let (_, _) = build_upstream_target_and_headers_ex(&cand_cc, "chat", true, &mut chat_rot, "sk-cc123456", Some("opencode"), "fp:conv1", 1, false);
        assert_ne!(chat_rot["user"].as_str(), Some("old_user"));
        assert_ne!(chat_rot["session_id"].as_str(), Some("old_sid"));
        assert_ne!(chat_rot["prompt_cache_key"].as_str(), Some("old_pck"));

        // 11. x-client-request-id does NOT break session fingerprint stability
        // 2027-01-02 对齐生产：ParsedHttpReq 无 Clone（_body_guard 不可克隆），各自构造 BodyBudgetGuard::default()
        let mut req1 = ParsedHttpReq { method: "POST".to_string(), path: "/v1/chat/completions".to_string(), query: String::new(), headers: HashMap::new(), body: Vec::new(), _body_guard: BodyBudgetGuard::default() };
        req1.headers.insert("x-client-request-id".to_string(), "req-uuid-1".to_string());
        let mut req2 = ParsedHttpReq { method: "POST".to_string(), path: "/v1/chat/completions".to_string(), query: String::new(), headers: HashMap::new(), body: Vec::new(), _body_guard: BodyBudgetGuard::default() };
        req2.headers.insert("x-client-request-id".to_string(), "req-uuid-2".to_string());
        let b_fp = json!({"model": "gpt-4o", "messages": [{"role": "user", "content": "same conv"}]});
        assert_eq!(compute_session_fingerprint(&req1, "gpt-4o", &b_fp), compute_session_fingerprint(&req2, "gpt-4o", &b_fp));

        // 12. Latest official Cherry Studio Electron UA still attaches X-Title & HTTP-Referer
        let mut ch_b = json!({"model": "gpt-4o", "messages": [{"role": "user", "content": "hi"}]});
        let (_, ch_h) = build_upstream_target_and_headers_ex(&cand_cc, "chat", true, &mut ch_b, "sk-cc123456", Some("cherry"), "fp:c", 0, false);
        assert_eq!(ch_h.get("x-title").and_then(|v| v.to_str().ok()), Some("Cherry Studio"));
        assert!(ch_h.get("user-agent").and_then(|v| v.to_str().ok()).unwrap_or("").contains("CherryStudio/2.2.12"));
    }

    #[test]
    fn test_redact_upstream_error_scrubs_custom_header_secret_values() {
        let mut cfg = RuntimeConfig::default();
        let mut hdrs = BTreeMap::new();
        hdrs.insert("X-Custom-Tenant-Secret".to_string(), "opaque_tenant_pass_987654".to_string());
        hdrs.insert("X-Session-Id".to_string(), "sess_abc99887766".to_string());
        hdrs.insert("User-Agent".to_string(), "MirrorStation/4.2".to_string());
        cfg.routes.push(GatewayRouteEntry {
            st_id: "s1".to_string(),
            st_name: "CustomHdrStation".to_string(),
            acct_id: "default".to_string(),
            api_base: "https://relay.example.com/v1".to_string(),
            api_key: "sk-main-1234567890".to_string(),
            custom_headers: hdrs,
            ..Default::default()
        });
        let echoed = r#"{"error":{"message":"rejected opaque_tenant_pass_987654 and sess_abc99887766 from MirrorStation/4.2"}}"#;
        let out = String::from_utf8(redact_upstream_error(echoed.as_bytes(), &cfg)).unwrap_or_default();
        assert!(!out.contains("opaque_tenant_pass_987654"), "custom header secret must be redacted: {}", out);
        assert!(!out.contains("sess_abc99887766"), "session header secret must be redacted: {}", out);
        assert!(out.contains("MirrorStation/4.2"), "benign User-Agent should remain readable: {}", out);
    }

    #[test]
    fn test_xingchi_upgrades_profiles_stream_only_and_reasoning_nonstream() {
        for (raw, want, ua_prefix) in [
            ("cursor", "cursor", "Cursor/"),
            ("cline", "cline", "vscode/"),
            ("roo-code", "roo", "vscode/"),
            ("kilo-code", "kilo", "vscode/"),
            ("github-copilot", "copilot", "GitHubCopilotChat/"),
            ("grok", "grok-cli", "grok-cli/"),
            ("trae", "trae", "Trae/"),
            ("qoder", "qoder", "Qoder/"),
        ] {
            let norm = normalize_header_profile(raw);
            assert_eq!(norm, want);
            let (ua, _, _) = header_profile_ua_and_compat(&norm);
            assert!(ua.starts_with(ua_prefix), "ua={} for {}", ua, norm);
        }

        let route = GatewayRouteEntry {
            st_id: "xc1".to_string(),
            st_name: "Xingchi".to_string(),
            api_base: "https://api.xingchiapi.com/v1/responses".to_string(),
            api_key: "sk-xingchi-1234567890".to_string(),
            ..Default::default()
        };
        assert!(is_known_stream_only(&route, "xc1|default", "xc1|default|gpt-6.1-sol", "gpt-6.1-sol"));
        assert_eq!(derive_models_url_from_api_base("https://api.xingchiapi.com/v1/responses").as_deref(), Some("https://api.xingchiapi.com/v1/models"));
        assert_eq!(derive_models_url_from_api_base("https://relay.example.com/v1/chat/completions").as_deref(), Some("https://relay.example.com/v1/models"));
        assert_eq!(derive_models_url_from_api_base("https://relay.example.com").as_deref(), Some("https://relay.example.com/v1/models"));
        assert_eq!(derive_models_url_from_api_base("https://relay.example.com/custom/v1").as_deref(), Some("https://relay.example.com/custom/v1/models"));

        let resp_json = json!({
            "id": "resp_r1",
            "status": "completed",
            "output": [
                {"type": "reasoning", "summary": [], "content": [{"type": "reasoning_text", "text": "chain-of-thought"}]},
                {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "final answer"}]}
            ]
        });
        let (chat, _, _) = translate_responses_resp_to_openai(&resp_json, "gpt-6.1-sol");
        assert_eq!(chat["choices"][0]["message"]["reasoning_content"], "chain-of-thought");
        assert_eq!(chat["choices"][0]["message"]["content"], "final answer");

        let tail_openai = b"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":637800,\"completion_tokens\":396,\"prompt_tokens_details\":{\"cached_tokens\":520000}}}\n\ndata: [DONE]\n\n";
        assert_eq!(extract_sse_cached_tokens_from_bytes(b"data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n", tail_openai), 520000);
        let tail_ds = b"data: {\"usage\":{\"prompt_tokens\":10000,\"prompt_cache_hit_tokens\":8500}}\n\n";
        assert_eq!(extract_sse_cached_tokens_from_bytes(b"", tail_ds), 8500);
        let tail_truncated_resp = b"...truncated_prefix,\"usage\":{\"input_tokens\":130647,\"input_tokens_details\":{\"cached_tokens\":130000},\"output_tokens\":1674}}}\n\n";
        assert_eq!(extract_sse_cached_tokens_from_bytes(b"", tail_truncated_resp), 130000);

        let enc_zh = sanitize_http_header_value("星驰/gpt-6.1-sol");
        assert!(enc_zh.is_ascii());
        assert!(enc_zh.ends_with("/gpt-6.1-sol"));
        assert_eq!(sanitize_http_header_value("casa(200) -> AgentRouter(200)"), "casa(200) -> AgentRouter(200)");

        let mut sp = SseVisibilityProbe::new("chat");
        let _ = sp.feed_and_check(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":1}}\n\ndata: [DONE]\n\n");
        assert!(matches!(sp.finalize_on_eof(), SseProbeVerdict::Visible));

        assert!(is_safe_followed_model_id("gpt-6.2-sol", &route, "sk-xingchi-1234567890"));
        assert!(!is_safe_followed_model_id("text-embedding-3-large", &route, "sk-xingchi-1234567890"));
        assert!(!is_safe_followed_model_id("gpt-image-1", &route, "sk-xingchi-1234567890"));
        assert!(!is_safe_followed_model_id("leak-sk-xingchi-1234567890", &route, "sk-xingchi-1234567890"));
    }

    #[test]
    fn test_active_request_guard_and_unblock_route() {
        let _g = gw_test_guard();
        {
            let guard = ActiveRequestGuard::begin("/v1/chat/completions", "claude-opus-4-6", true, "Cursor");
            guard.update_attempt("星池", "claude-opus-4-6", "connecting", "星池(try)");
            guard.mark_streaming(320, "streaming");
            let snap = snapshot_active_requests();
            assert!(snap.iter().any(|v| v["stationName"] == "星池" && v["stage"] == "streaming" && v["ttftMs"] == 320));
        }
        let after_drop = snapshot_active_requests();
        assert!(!after_drop.iter().any(|v| v["stationName"] == "星池" && v["requestedModel"] == "claude-opus-4-6"));

        let ck = "st_unblock|default|gpt-5";
        breaker_record_fail(ck, "timeout", 120_000, true);
        let routes = vec![GatewayRouteEntry {
            st_id: "st_unblock".to_string(),
            st_name: "测试熔断站".to_string(),
            acct_id: "default".to_string(),
            ..Default::default()
        }];
        let brks = snapshot_breakers_and_cooldowns(&routes);
        assert!(brks.iter().any(|b| b["key"] == ck && b["stationName"] == "测试熔断站"));

        set_app_locked(true);
        let locked_raw = gateway_unblock_route_json(&json!({"key": ck, "kind": "breaker"}).to_string());
        let locked_cl = gateway_clear_logs_json();
        set_app_locked(false);
        let locked_v: Value = serde_json::from_str(&locked_raw).unwrap_or_default();
        let locked_cl_v: Value = serde_json::from_str(&locked_cl).unwrap_or_default();
        assert_eq!(locked_v["error"], "app_locked");
        assert_eq!(locked_cl_v["error"], "app_locked");

        let res_raw = gateway_unblock_route_json(&json!({"key": ck, "kind": "breaker", "routeKey": "st_unblock|default"}).to_string());
        let res_v: Value = serde_json::from_str(&res_raw).unwrap_or_default();
        assert_eq!(res_v["ok"], true);
        assert!(res_v["cleared"].as_u64().unwrap_or(0) >= 1);
        assert!(!snapshot_breakers_and_cooldowns(&routes).iter().any(|b| b["key"] == ck));
    }

    #[test]
    fn test_gemini_b05_b06_b07_b08_regressions() {
        // B05: tool message resolves function name from assistant.tool_calls without duplicating text part
        let req_tool = json!({
            "model": "gemini-2.5-pro",
            "messages": [
                {"role": "user", "content": "check weather"},
                {
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [{
                        "id": "call_weather_1",
                        "type": "function",
                        "function": {"name": "lookup_weather", "arguments": "{\"city\":\"Tokyo\"}"}
                    }]
                },
                {"role": "tool", "tool_call_id": "call_weather_1", "content": "sunny 22C"}
            ]
        });
        let gem_req = translate_openai_req_to_gemini(&req_tool, "gemini-2.5-pro").expect("tool translation should succeed");
        let contents = gem_req["contents"].as_array().expect("contents array");
        let tool_turn = contents.last().expect("tool turn");
        let tool_parts = tool_turn["parts"].as_array().expect("tool parts");
        assert_eq!(tool_parts.len(), 1, "tool response must not duplicate plain text part");
        assert_eq!(tool_parts[0]["functionResponse"]["name"], "lookup_weather");
        assert_eq!(tool_parts[0]["functionResponse"]["response"]["content"], "sunny 22C");

        // B05 negative: unresolvable tool message returns Err instead of hardcoding "tool"
        let req_orphan = json!({
            "model": "gemini-2.5-pro",
            "messages": [
                {"role": "tool", "tool_call_id": "call_missing", "content": "orphan"}
            ]
        });
        assert!(translate_openai_req_to_gemini(&req_orphan, "gemini-2.5-pro").is_err());

        // B06 + M03: remote HTTPS image_url returns UnsupportedByProtocol so failover can try chat/messages
        let req_img_url = json!({
            "model": "gemini-2.5-pro",
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "text", "text": "describe attached image"},
                    {"type": "image_url", "image_url": {"url": "https://example.com/a.png"}}
                ]
            }]
        });
        let img_err = translate_openai_req_to_gemini(&req_img_url, "gemini-2.5-pro").expect_err("remote URL should fail Gemini translation");
        assert!(img_err.is_protocol_unsupported(), "remote URL must allow protocol failover");

        // M04: Responses API preserves max_tokens=1 as max_output_tokens=1 (no .max(16))
        let req_resp_cap = json!({
            "model": "gpt-5",
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "hi"}]
        });
        let resp_out = translate_openai_chat_req_to_responses(&req_resp_cap, "gpt-5", false);
        assert_eq!(resp_out["max_output_tokens"], 1);

        // M04: Gemini tool_calls preserves pre-parsed JSON Object arguments
        let req_obj_args = json!({
            "model": "gemini-2.5-pro",
            "messages": [
                {"role": "user", "content": "search"},
                {
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [{
                        "id": "call_obj_1",
                        "type": "function",
                        "function": {"name": "search_docs", "arguments": {"q": "rust", "limit": 5}}
                    }]
                },
                {"role": "tool", "tool_call_id": "call_obj_1", "content": "ok"}
            ]
        });
        let gem_obj = translate_openai_req_to_gemini(&req_obj_args, "gemini-2.5-pro").expect("object args should succeed");
        assert_eq!(gem_obj["contents"][1]["parts"][0]["functionCall"]["args"]["q"], "rust");
        assert_eq!(gem_obj["contents"][1]["parts"][0]["functionCall"]["args"]["limit"], 5);

        // B06 positive: valid base64 data URI converts to inlineData
        let req_img_b64 = json!({
            "model": "gemini-2.5-pro",
            "messages": [{
                "role": "user",
                "content": [
                    {"type": "text", "text": "describe"},
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
                ]
            }]
        });
        let gem_img = translate_openai_req_to_gemini(&req_img_b64, "gemini-2.5-pro").expect("data URI should succeed");
        let img_parts = gem_img["contents"][0]["parts"].as_array().unwrap();
        assert_eq!(img_parts.len(), 2);
        assert_eq!(img_parts[1]["inlineData"]["mimeType"], "image/png");

        // B08: max_tokens=1 is preserved as maxOutputTokens=1 (no .max(16) expansion)
        let req_cap = json!({
            "model": "gemini-2.5-pro",
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "yes or no"}]
        });
        let gem_cap = translate_openai_req_to_gemini(&req_cap, "gemini-2.5-pro").expect("cap=1 should succeed");
        assert_eq!(gem_cap["generationConfig"]["maxOutputTokens"], 1);

        // B07: thoughtsTokenCount is accounted in completion_tokens, total_tokens, and billing tuple
        let gem_resp = json!({
            "candidates": [{
                "content": {"role": "model", "parts": [{"thought": true, "text": "plan"}, {"text": "answer"}]},
                "finishReason": "STOP"
            }],
            "usageMetadata": {
                "promptTokenCount": 100,
                "candidatesTokenCount": 10,
                "thoughtsTokenCount": 900,
                "totalTokenCount": 1010
            }
        });
        let (oai_resp, pt, ct) = translate_gemini_resp_to_openai(&gem_resp, "gemini-2.5-pro");
        assert_eq!((pt, ct), (100, 910));
        assert_eq!(oai_resp["usage"]["prompt_tokens"], 100);
        assert_eq!(oai_resp["usage"]["completion_tokens"], 910);
        assert_eq!(oai_resp["usage"]["total_tokens"], 1010);
        assert_eq!(oai_resp["usage"]["completion_tokens_details"]["reasoning_tokens"], 900);
        assert_eq!(extract_usage_tokens(&gem_resp), (100, 910));
    }
}
