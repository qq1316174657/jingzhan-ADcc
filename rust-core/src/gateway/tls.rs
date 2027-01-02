// ============================================================================
// B7 LAN TLS（可选，默认关）：自签 ECDSA P-256 证书 + SHA-256 指纹
// pinning。开启后非回环明文一律拒绝（lan_plaintext_forbidden），回环
// 保持 http 不变，现有连接默认不受影响。证书/私钥持久化在 state_file
// 同目录 mirror_gateway_tls.json（应用私有目录，unix 600 best-effort），
// 指纹经 start/status 回 JS 展示与复制配置；生成/加载失败拒绝启动，
// 绝不静默回落明文。
// ============================================================================
enum GwStream {
    Plain(TcpStream),
    Tls(Box<tokio_rustls::server::TlsStream<TcpStream>>),
}
impl AsyncRead for GwStream {
    fn poll_read(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &mut ReadBuf<'_>)
        -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            GwStream::Plain(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            GwStream::Tls(s) => std::pin::Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}
impl AsyncWrite for GwStream {
    fn poll_write(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &[u8])
        -> std::task::Poll<std::io::Result<usize>> {
        match self.get_mut() {
            GwStream::Plain(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            GwStream::Tls(s) => std::pin::Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>)
        -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            GwStream::Plain(s) => std::pin::Pin::new(s).poll_flush(cx),
            GwStream::Tls(s) => std::pin::Pin::new(s.as_mut()).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>)
        -> std::task::Poll<std::io::Result<()>> {
        match self.get_mut() {
            GwStream::Plain(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            GwStream::Tls(s) => std::pin::Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

/// B7 明文拒绝判定（纯函数可测）：TLS 开 + 非回环 + 非 TLS ClientHello。
fn lan_plaintext_forbidden(lan_tls: bool, peer_is_loopback: bool, first_byte: u8) -> bool {
    lan_tls && !peer_is_loopback && first_byte != 0x16
}

fn der_len(out: &mut Vec<u8>, len: usize) {
    if len < 0x80 { out.push(len as u8); }
    else if len < 0x100 { out.push(0x81); out.push(len as u8); }
    else { out.push(0x82); out.push((len >> 8) as u8); out.push(len as u8); }
}
fn der_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    der_len(&mut out, content.len());
    out.extend_from_slice(content);
    out
}
fn der_seq(parts: &[Vec<u8>]) -> Vec<u8> {
    let mut c = Vec::new();
    for p in parts { c.extend_from_slice(p); }
    der_tlv(0x30, &c)
}
fn der_oid(content: &[u8]) -> Vec<u8> { der_tlv(0x06, content) }

/// 手写自签 X.509（ECDSA P-256/SHA-256，SAN localhost+127.0.0.1+::1，
/// EKU serverAuth，2024-2044）。返回 (cert_der, pkcs8_der)。
fn is_allowed_lan_san_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            if v4.is_loopback() || v4.is_unspecified() || v4.is_multicast() || v4.is_broadcast() {
                return false;
            }
            let o = v4.octets();
            v4.is_private()
                || v4.is_link_local()
                || (o[0] == 100 && (o[1] & 0xC0) == 64) // CGNAT / Tailscale 100.64.0.0/10
        }
        std::net::IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return false;
            }
            let seg0 = v6.segments()[0];
            (seg0 & 0xFE00) == 0xFC00 // ULA fc00::/7
                || (seg0 & 0xFFC0) == 0xFE80 // link-local fe80::/10
        }
    }
}

fn normalize_lan_san_ips(lan_ips: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in lan_ips {
        let s = raw.trim().trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = s.parse::<std::net::IpAddr>() {
            if !is_allowed_lan_san_ip(ip) { continue; }
            let norm = ip.to_string();
            if !out.contains(&norm) {
                out.push(norm);
                if out.len() >= 8 { break; }
            }
        }
    }
    out.sort();
    out
}

fn gen_self_signed_cert(lan_ips: &[String]) -> Result<(Vec<u8>, Vec<u8>), String> {
    use ring::rand::SecureRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
    let rng = ring::rand::SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng)
        .map_err(|_| "TLS 密钥生成失败".to_string())?;
    let kp = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng)
        .map_err(|_| "TLS 密钥解析失败".to_string())?;
    let pub_point = kp.public_key().as_ref().to_vec();
    let alg_id = der_seq(&[der_oid(&[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02])]);
    let spki = der_seq(&[
        der_seq(&[
            der_oid(&[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01]),
            der_oid(&[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07]),
        ]),
        der_tlv(0x03, &[&[0u8][..], &pub_point[..]].concat()),
    ]);
    let name = der_seq(&[der_tlv(0x31, &der_seq(&[
        der_oid(&[0x55, 0x04, 0x03]),
        der_tlv(0x0C, b"MirrorStation LAN Gateway"),
    ]))]);
    let validity = der_seq(&[
        der_tlv(0x18, b"20240101000000Z"),
        der_tlv(0x18, b"20440101000000Z"),
    ]);
    let mut serial = [0u8; 16];
    rng.fill(&mut serial).map_err(|_| "TLS 随机数失败".to_string())?;
    serial[0] &= 0x7F;
    if serial.iter().all(|b| *b == 0) { serial[15] = 1; }
    let mut san_items: Vec<Vec<u8>> = vec![
        der_tlv(0x82, b"localhost"),
        der_tlv(0x87, &[127, 0, 0, 1]),
        der_tlv(0x87, &[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
    ];
    for ip_s in normalize_lan_san_ips(lan_ips) {
        if let Ok(ip) = ip_s.parse::<std::net::IpAddr>() {
            match ip {
                std::net::IpAddr::V4(v4) => san_items.push(der_tlv(0x87, &v4.octets())),
                std::net::IpAddr::V6(v6) => san_items.push(der_tlv(0x87, &v6.octets())),
            }
        }
    }
    let san = der_seq(&[
        der_oid(&[0x55, 0x1D, 0x11]),
        der_tlv(0x04, &der_seq(&san_items)),
    ]);
    let eku = der_seq(&[
        der_oid(&[0x55, 0x1D, 0x25]),
        der_tlv(0x04, &der_seq(&[der_oid(&[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01])])),
    ]);
    let tbs = der_seq(&[
        der_tlv(0xA0, &der_tlv(0x02, &[2])),
        der_tlv(0x02, &serial),
        alg_id.clone(),
        name.clone(),
        validity,
        name,
        spki,
        der_tlv(0xA3, &der_seq(&[san, eku])),
    ]);
    let sig = kp.sign(&rng, &tbs).map_err(|_| "TLS 证书签名失败".to_string())?;
    let cert = der_seq(&[
        tbs,
        alg_id,
        der_tlv(0x03, &[&[0u8][..], sig.as_ref()].concat()),
    ]);
    Ok((cert, pkcs8.as_ref().to_vec()))
}

fn tls_fingerprint_hex(cert_der: &[u8]) -> String {
    let digest = Sha256::digest(cert_der);
    digest.iter().map(|b| format!("{:02X}", b)).collect::<Vec<_>>().join(":")
}

fn build_tls_acceptor(cert_der: Vec<u8>, key_der: Vec<u8>)
    -> Result<(tokio_rustls::TlsAcceptor, String), String> {
    let fp = tls_fingerprint_hex(&cert_der);
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = rustls::ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| format!("TLS 配置失败: {}", e))?
        .with_no_client_auth()
        .with_single_cert(
            vec![rustls::pki_types::CertificateDer::from(cert_der)],
            rustls::pki_types::PrivateKeyDer::Pkcs8(
                rustls::pki_types::PrivatePkcs8KeyDer::from(key_der)),
        )
        .map_err(|e| format!("TLS 证书加载失败: {}", e))?;
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok((tokio_rustls::TlsAcceptor::from(Arc::new(cfg)), fp))
}

/// 加载持久化证书（state_file 同目录），无/损坏则生成并落盘；
/// state_file 为空（测试）用临时证书。失败 Err，调用方拒绝启动。
fn load_or_gen_tls_acceptor(state_file: &str, lan_ips: &[String], reset_tls_cert: bool)
    -> Result<(tokio_rustls::TlsAcceptor, String, Vec<String>), String> {
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    let want_ips = normalize_lan_san_ips(lan_ips);
    let tls_path = if state_file.trim().is_empty() { None } else {
        Path::new(state_file).parent()
            .map(|d| d.join("mirror_gateway_tls.json"))
    };
    if let Some(path) = &tls_path {
        if path.exists() && !reset_tls_cert {
            // Existing cert (valid OR corrupt) is NEVER silently replaced:
            // fingerprint stability is required for pinned clients. Only
            // explicit `reset_tls_cert: true` may re-sign a new cert.
            let raw = fs::read_to_string(path)
                .map_err(|e| format!("tls_cert_corrupt: TLS 证书文件不可读（{}），未自动换证，请显式重置证书", e))?;
            let v = serde_json::from_str::<Value>(&raw)
                .map_err(|_| "tls_cert_corrupt: TLS 证书文件损坏，未自动换证，请显式重置证书".to_string())?;
            let cert = v.get("certB64").and_then(|x| x.as_str())
                .and_then(|s| B64.decode(s).ok());
            let key = v.get("keyB64").and_then(|x| x.as_str())
                .and_then(|s| B64.decode(s).ok());
            let saved_ips: Vec<String> = v.get("sanIps").and_then(|x| x.as_array())
                .map(|arr| arr.iter().filter_map(|i| i.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            match (cert, key) {
                (Some(c), Some(k)) => {
                    let (acc, fp) = build_tls_acceptor(c, k)
                        .map_err(|e| format!("tls_cert_corrupt: TLS 证书无法加载（{}），未自动换证，请显式重置证书", e))?;
                    return Ok((acc, fp, saved_ips));
                }
                _ => return Err("tls_cert_corrupt: TLS 证书字段缺失/损坏，未自动换证，请显式重置证书".to_string()),
            }
        }
    }
    let (cert, key) = gen_self_signed_cert(&want_ips)?;
    if let Some(path) = &tls_path {
        let body = json!({"v": 2, "certB64": B64.encode(&cert), "keyB64": B64.encode(&key), "sanIps": want_ips}).to_string();
        let tmp_path = path.with_extension(format!("json.tmp.{}", now_ms()));
        {
            use std::io::Write;
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut f = opts.open(&tmp_path).map_err(|e| format!("TLS 证书落盘失败: {}", e))?;
            f.write_all(body.as_bytes()).map_err(|e| format!("TLS 证书落盘失败: {}", e))?;
        }
        if let Err(e) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("TLS 证书原子替换失败: {}", e));
        }
    }
    let (acc, fp) = build_tls_acceptor(cert, key)?;
    Ok((acc, fp, want_ips))
}

// P0 未鉴权在途连接单 IP 上限（RAII 计数，连接结束/被 abort 都释放）
static PREAUTH_PER_IP: Lazy<DashMap<IpAddr, usize>> = Lazy::new(DashMap::new);
struct PreauthIpGuard(IpAddr);
impl PreauthIpGuard {
    fn try_acquire(ip: IpAddr) -> Option<Self> {
        let cap = if ip.is_loopback() { MAX_PREAUTH_PER_LOOPBACK_IP } else { MAX_PREAUTH_PER_IP };
        let mut entry = PREAUTH_PER_IP.entry(ip).or_insert(0);
        if *entry >= cap { return None; }
        *entry += 1;
        Some(Self(ip))
    }
}
impl Drop for PreauthIpGuard {
    fn drop(&mut self) {
        if let Some(mut entry) = PREAUTH_PER_IP.get_mut(&self.0) {
            *entry = entry.saturating_sub(1);
        }
        PREAUTH_PER_IP.remove_if(&self.0, |_, v| *v == 0);
    }
}

/// 鉴权前置门：请求头读完、body 未读之前完成运行状态/LAN/Host/密钥校验，
/// 未鉴权连接不许靠慢 body 占并发与 body 内存预算。health/OPTIONS 与
/// handle_client_req 口径一致免鉴权（仍受 pre-auth 并发与整体超时约束）；
/// body 读完后 handle_client_req 会再校验一次，密钥轮换/关 LAN/停止即时生效。
async fn preauth_gate(head: &ParsedHttpHead, peer: SocketAddr, stream: &mut GwStream) -> bool {
    if is_app_locked() {
        write_json_error(stream, 423, "app_locked_gateway", "应用已锁定，本地网关暂停转发").await;
        return false;
    }
    let provided_pre = extract_client_key_from_headers(&head.headers).unwrap_or_default();
    let (running, allow_lan, auth_enabled, auth_verdict) = {
        let st = GW_STATE.read().await;
        let en = !st.config.api_key.is_empty() || !st.config.checkin_ack_key.is_empty() || !st.config.clients.is_empty();
        let v = if en { resolve_client_auth(&st.config, &provided_pre) } else { ClientAuthVerdict::Master };
        (st.running, st.config.allow_lan, en, v)
    };
    if !running {
        write_json_error(stream, 503, "gateway_stopped", "本地网关已停止").await;
        return false;
    }
    if !allow_lan && !peer.ip().is_loopback() {
        write_json_error(stream, 403, "forbidden", "当前仅允许本机回环访问，请在镜站开启局域网共享").await;
        return false;
    }
    if let Some(host_hdr) = head.headers.get("host") {
        if !is_allowed_host_header(host_hdr, allow_lan) {
            write_json_error(stream, 403, "forbidden", "安全拦截：禁止非本机/非IP域名 Host 访问本地网关（防 DNS Rebinding）").await;
            return false;
        }
    }
    if has_malformed_request_path(&head.path) {
        write_json_error(stream, 400, "invalid_request_error", "安全拦截：非法请求路径").await;
        return false;
    }
    let clean_path = head.path.trim_end_matches('/');
    if head.method == "OPTIONS" {
        let origin = head.headers.get("origin").map(|s| s.as_str()).unwrap_or("");
        if !origin.is_empty() && !is_loopback_origin(origin) {
            write_json_error(stream, 403, "forbidden", "CORS 仅允许本机回环 Origin").await;
            return false;
        }
        return true;
    }
    if head.method == "GET" && (clean_path == "/health" || clean_path == "/v1/health" || clean_path.is_empty()) {
        return true;
    }
    if auth_enabled {
        let peer_ip = peer.ip().to_string();
        let now = now_ms();
        // Enforce brute-force lockout BEFORE evaluating credentials for non-loopback peers
        // (prevents valid-guess bypass oracle while still protecting local owner on loopback).
        if !peer.ip().is_loopback() {
            if let Some(until) = auth_blocked_until(&peer_ip, now) {
                let retry_s = ((until - now) / 1000).max(1).to_string();
                let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                return false;
            }
        }
        match auth_verdict {
            ClientAuthVerdict::Master | ClientAuthVerdict::Client(_) => {
                record_auth_success(&peer_ip);
            }
            ClientAuthVerdict::CheckinAckOnly => {
                record_auth_success(&peer_ip);
                let is_ack_path = head.method == "POST" && (clean_path == "/v1/mirror/checkin-ack" || clean_path == "/mirror/checkin-ack");
                if !is_ack_path {
                    write_json_error(stream, 403, "checkin_ack_key_scope_forbidden", "签到同步专用密钥仅允许调用 /v1/mirror/checkin-ack，不可用于模型调用").await;
                    return false;
                }
            }
            ClientAuthVerdict::Revoked(_) => {
                if let Some(until) = auth_blocked_until(&peer_ip, now) {
                    let retry_s = ((until - now) / 1000).max(1).to_string();
                    let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                    write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                    return false;
                }
                record_auth_failure(&peer_ip, now);
                write_json_error(stream, 403, "client_key_revoked", "该客户端密钥已被撤销，请在镜站重新签发").await;
                return false;
            }
            ClientAuthVerdict::Invalid => {
                if let Some(until) = auth_blocked_until(&peer_ip, now) {
                    let retry_s = ((until - now) / 1000).max(1).to_string();
                    let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                    write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                    return false;
                }
                record_auth_failure(&peer_ip, now);
                write_json_error(stream, 401, "authentication_error", "本地网关密钥无效或缺失，请检查 Authorization / x-api-key 请求头").await;
                return false;
            }
        }
    }
    true
}

async fn handle_client_conn(
    mut stream: GwStream, peer: SocketAddr,
    preauth_permit: OwnedSemaphorePermit, preauth_ip_guard: PreauthIpGuard,
) {
    let allow_lan0 = { let st = GW_STATE.read().await; st.config.allow_lan };
    if !allow_lan0 && !peer.ip().is_loopback() {
        write_json_error(&mut stream, 403, "forbidden", "当前仅允许本机回环访问，请在镜站开启局域网共享").await;
        return;
    }
    let mut reader = BufReader::with_capacity(8192, &mut stream);
    let head = match read_http_head(&mut reader).await {
        Ok(h) => h,
        Err((code, msg)) => { write_json_error(&mut *reader.get_mut(), code, "invalid_request_error", msg).await; return; }
    };
    if !preauth_gate(&head, peer, &mut *reader.get_mut()).await { return; }
    let bodyless_method = matches!(head.method.as_str(), "GET" | "HEAD" | "OPTIONS");
    let (body, body_guard) = if bodyless_method {
        let has_nonzero_cl = head.headers.get("content-length")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .map(|n| n > 0)
            .unwrap_or(false);
        let has_te = head.headers.contains_key("transfer-encoding");
        if has_nonzero_cl || has_te {
            write_json_error(&mut *reader.get_mut(), 400, "invalid_request_error", "GET/HEAD/OPTIONS 请求不允许携带非空请求体").await;
            return;
        }
        (Vec::new(), BodyBudgetGuard::default())
    } else {
        match read_http_body(&mut reader, &head.headers).await {
            Ok(v) => v,
            Err((code, msg)) => { write_json_error(&mut *reader.get_mut(), code, "invalid_request_error", msg).await; return; }
        }
    };
    let cors_origin = head.headers.get("origin").cloned().unwrap_or_default();
    drop(reader);
    // 已鉴权且 body 读完：释放 pre-auth 配额，长流只占总并发池
    drop(preauth_permit);
    drop(preauth_ip_guard);
    let req = ParsedHttpReq {
        method: head.method, path: head.path, query: head.query,
        headers: head.headers, body, _body_guard: body_guard,
    };
    GW_CORS_ORIGIN.scope(cors_origin, handle_client_req(&mut stream, peer, req)).await;
    // B7: TLS 连接发 close_notify 再关，pinning 客户端不报 UnexpectedEof
    let _ = stream.shutdown().await;
}

async fn handle_client_req(stream: &mut GwStream, peer: SocketAddr, req: ParsedHttpReq) {
    if is_app_locked() {
        write_json_error(stream, 423, "app_locked_gateway", "应用已锁定，本地网关暂停转发").await;
        return;
    }
    // P1: 请求读完后重读配置，重置密钥/关 LAN/停止对已进门请求立即生效
    let (running, cfg) = { let st = GW_STATE.read().await; (st.running, st.config.clone()) };
    if !running {
        write_json_error(stream, 503, "gateway_stopped", "本地网关已停止").await;
        return;
    }
    if !cfg.allow_lan && !peer.ip().is_loopback() {
        write_json_error(stream, 403, "forbidden", "当前仅允许本机回环访问，请在镜站开启局域网共享").await;
        return;
    }
    if let Some(host_hdr) = req.headers.get("host") {
        if !is_allowed_host_header(host_hdr, cfg.allow_lan) {
            write_json_error(stream, 403, "forbidden", "安全拦截：禁止非本机/非IP域名 Host 访问本地网关（防 DNS Rebinding）").await;
            return;
        }
    }
    if req.method == "OPTIONS" {
        let origin = req.headers.get("origin").map(|s| s.as_str()).unwrap_or("");
        if !origin.is_empty() && !is_loopback_origin(origin) {
            write_json_error(stream, 403, "forbidden", "CORS 仅允许本机回环 Origin").await;
            return;
        }
        write_bytes_response(stream, 204, "text/plain", &[], b"").await;
        return;
    }
    let raw_clean_path = req.path.trim_end_matches('/');
    // 兼容手机端客户端把 Base URL 填成 /v1 后又自动拼 /v1/... 产生的 /v1/v1/... 双重前缀
    let clean_path = raw_clean_path.strip_prefix("/v1/v1/").map(|rest| format!("/v1/{}", rest))
        .unwrap_or_else(|| raw_clean_path.to_string());
    let clean_path = clean_path.as_str();
    let is_self_test_meta_probe = peer.ip().is_loopback()
        && SELF_TEST_ACTIVE.load(Ordering::Relaxed) > 0
        && req.headers.get("x-mirror-self-test").map(|v| v.trim() == "1").unwrap_or(false)
        && req.method == "GET"
        && (clean_path == "/v1/models" || clean_path == "/models");
    if !is_self_test_meta_probe {
        let st = GW_STATE.read().await;
        st.total_requests.fetch_add(1, Ordering::Relaxed);
    }
    if req.method == "GET" && (clean_path == "/health" || clean_path == "/v1/health" || clean_path.is_empty()) {
        // Security: never expose an unthrottled master-key oracle on /health to remote/LAN peers.
        // Only loopback requests with valid master key receive detailed metadata; all others get {"ok":true}.
        let authed = peer.ip().is_loopback()
            && !cfg.api_key.is_empty()
            && extract_client_key(&req).map(|k| const_time_eq(&k, &cfg.api_key)).unwrap_or(false);
        let body = if authed {
            let (auto_cnt, pair_cnt) = summarize_exposed_models(&cfg.routes, cfg.only_verified);
            json!({"ok": true, "service": "mirror-gateway", "version": env!("CARGO_PKG_VERSION"), "strategy": cfg.strategy, "crossProtocol": cfg.cross_protocol, "autoModels": auto_cnt, "providerModels": pair_cnt, "routes": cfg.routes.len()}).to_string()
        } else {
            json!({"ok": true}).to_string()
        };
        write_bytes_response(stream, 200, "application/json; charset=utf-8", &[], body.as_bytes()).await;
        return;
    }
    let auth_ctx = if !cfg.api_key.is_empty() || !cfg.checkin_ack_key.is_empty() || !cfg.clients.is_empty() {
        let peer_ip = peer.ip().to_string();
        let now = now_ms();
        if !peer.ip().is_loopback() {
            if let Some(until) = auth_blocked_until(&peer_ip, now) {
                let retry_s = ((until - now) / 1000).max(1).to_string();
                let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                return;
            }
        }
        let provided = extract_client_key(&req).unwrap_or_default();
        match resolve_client_auth(&cfg, &provided) {
            ClientAuthVerdict::Master => {
                record_auth_success(&peer_ip);
                ClientAuthContext { client_name: "master".to_string(), client: None, ack_only: false }
            }
            ClientAuthVerdict::CheckinAckOnly => {
                record_auth_success(&peer_ip);
                ClientAuthContext { client_name: "checkin-sync".to_string(), client: None, ack_only: true }
            }
            ClientAuthVerdict::Client(rule) => {
                record_auth_success(&peer_ip);
                let cname = rule.name.clone();
                ClientAuthContext { client_name: cname, client: Some(rule), ack_only: false }
            }
            ClientAuthVerdict::Revoked(_) => {
                if let Some(until) = auth_blocked_until(&peer_ip, now) {
                    let retry_s = ((until - now) / 1000).max(1).to_string();
                    let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                    write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                    return;
                }
                record_auth_failure(&peer_ip, now);
                write_json_error(stream, 403, "client_key_revoked", "该客户端密钥已被撤销，请在镜站重新签发").await;
                return;
            }
            ClientAuthVerdict::Invalid => {
                if let Some(until) = auth_blocked_until(&peer_ip, now) {
                    let retry_s = ((until - now) / 1000).max(1).to_string();
                    let body = json!({"error": {"message": "鉴权失败次数过多，已临时限速", "type": "rate_limit_error", "code": 429}}).to_string();
                    write_bytes_response(stream, 429, "application/json; charset=utf-8", &[("Retry-After", retry_s)], body.as_bytes()).await;
                    return;
                }
                record_auth_failure(&peer_ip, now);
                write_json_error(stream, 401, "authentication_error", "本地网关密钥无效或缺失，请检查 Authorization / x-api-key 请求头").await;
                return;
            }
        }
    } else {
        ClientAuthContext { client_name: "master".to_string(), client: None, ack_only: false }
    };
    let is_checkin_ack_route = req.method == "POST" && (clean_path == "/v1/mirror/checkin-ack" || clean_path == "/mirror/checkin-ack");
    if auth_ctx.ack_only && !is_checkin_ack_route {
        write_json_error(stream, 403, "checkin_ack_key_scope_forbidden", "签到同步专用密钥仅允许调用 /v1/mirror/checkin-ack，不可用于模型调用").await;
        return;
    }
    if is_checkin_ack_route {
        let ack_authorized = (!auth_ctx.ack_only && auth_ctx.client.is_none() && !cfg.api_key.trim().is_empty())
            || (auth_ctx.ack_only && !cfg.checkin_ack_key.trim().is_empty());
        if !ack_authorized {
            write_json_error(stream, 403, "master_key_required", "外部签到同步接口仅允许签到同步专用密钥或网关主密钥调用").await;
            return;
        }
        let parsed: Value = match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(_) => {
                write_json_error(stream, 400, "invalid_request_error", "请求体须为合法 JSON，需包含 origin 字段").await;
                return;
            }
        };
        let raw_origin = parsed.get("origin").and_then(|v| v.as_str())
            .or_else(|| parsed.get("url").and_then(|v| v.as_str()))
            .or_else(|| parsed.get("host").and_then(|v| v.as_str()))
            .unwrap_or("");
        let src_tag = parsed.get("source").and_then(|v| v.as_str()).unwrap_or("chrome-script");
        match record_external_checkin_ack(raw_origin, src_tag) {
            Ok(ack) => {
                let resp = json!({"ok": true, "id": ack.id, "origin": ack.origin, "at": ack.at}).to_string();
                write_bytes_response(stream, 200, "application/json; charset=utf-8", &[], resp.as_bytes()).await;
            }
            Err(msg) => {
                write_json_error(stream, 400, "invalid_origin", msg).await;
            }
        }
        return;
    }
    if req.method == "GET" && (clean_path == "/v1/models" || clean_path == "/models" || clean_path == "/v1beta/models") {
        let list = get_cached_models_list_string(&cfg, auth_ctx.client.as_ref());
        if !is_self_test_meta_probe {
            let st = GW_STATE.read().await;
            st.ok_requests.fetch_add(1, Ordering::Relaxed);
        }
        write_bytes_response(stream, 200, "application/json; charset=utf-8", &[], list.as_bytes()).await;
        return;
    }
    if req.method == "GET" {
        if let Some(model_id_raw) = clean_path.strip_prefix("/v1/models/").or_else(|| clean_path.strip_prefix("/models/")) {
            let want_decoded = percent_decode_str(model_id_raw.trim(), false);
            let want_id = want_decoded.trim();
            if !want_id.is_empty() {
                let list_val = build_models_list_json_for_client(&cfg, auth_ctx.client.as_ref());
                if let Some(found) = list_val.get("data").and_then(|v| v.as_array()).and_then(|arr| arr.iter().find(|item| item.get("id").and_then(|s| s.as_str()).map(|id| id.eq_ignore_ascii_case(want_id)).unwrap_or(false))) {
                    write_bytes_response(stream, 200, "application/json; charset=utf-8", &[], found.to_string().as_bytes()).await;
                    return;
                }
                write_json_error(stream, 404, "model_not_found", &format!("未找到模型 {}", want_id)).await;
                return;
            }
        }
    }
    if req.method == "POST" {
        if clean_path == "/v1/chat/completions" || clean_path == "/chat/completions" { handle_proxy_post(stream, peer, &req, &cfg, "chat", &auth_ctx).await; return; }
        if clean_path == "/v1/responses" || clean_path == "/responses" { handle_proxy_post(stream, peer, &req, &cfg, "responses", &auth_ctx).await; return; }
        if clean_path == "/v1/messages" || clean_path == "/messages" { handle_proxy_post(stream, peer, &req, &cfg, "messages", &auth_ctx).await; return; }
        if clean_path == "/v1/completions" || clean_path == "/completions" { handle_proxy_post(stream, peer, &req, &cfg, "completions", &auth_ctx).await; return; }
        if clean_path == "/v1/embeddings" || clean_path == "/embeddings" { handle_embeddings_proxy(stream, peer, &req, &cfg, &auth_ctx).await; return; }
        if clean_path == "/v1/images/generations" || clean_path == "/images/generations" { handle_images_proxy(stream, peer, &req, &cfg, "generations", &auth_ctx).await; return; }
        if clean_path == "/v1/images/edits" || clean_path == "/images/edits" { handle_images_proxy(stream, peer, &req, &cfg, "edits", &auth_ctx).await; return; }
        if let Some((gem_model, gem_stream)) = parse_gemini_native_path(clean_path) {
            handle_gemini_native_proxy(stream, peer, &req, &cfg, &gem_model, gem_stream, &auth_ctx).await;
            return;
        }
    }
    write_json_error(stream, 404, "not_found", &format!("不支持的接口路径: {} {}", req.method, req.path)).await;
}

async fn stop_listener_and_wait(tx: Option<watch::Sender<bool>>, done: Option<watch::Receiver<bool>>) -> bool {
    if let Some(tx) = tx { let _ = tx.send(true); }
    match done {
        Some(mut rx) => {
            if *rx.borrow() { return true; }
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if rx.changed().await.is_err() { break; }
                    if *rx.borrow() { break; }
                }
            }).await.is_ok()
        }
        None => true,
    }
}

