#[derive(Debug)]
struct ParsedHttpReq { method: String, path: String, query: String, headers: HashMap<String, String>, body: Vec<u8>, _body_guard: BodyBudgetGuard }

async fn read_line_bounded<R: AsyncBufRead + Unpin>(
    reader: &mut R, max_bytes: usize, dur: Duration, overflow_code: u16, overflow_msg: &'static str,
) -> Result<Vec<u8>, (u16, &'static str)> {
    read_line_bounded_deadline(reader, max_bytes, tokio::time::Instant::now() + dur, overflow_code, overflow_msg).await
}

async fn read_line_bounded_deadline<R: AsyncBufRead + Unpin>(
    reader: &mut R, max_bytes: usize, deadline: tokio::time::Instant, overflow_code: u16, overflow_msg: &'static str,
) -> Result<Vec<u8>, (u16, &'static str)> {
    let mut out = Vec::with_capacity(max_bytes.min(512));
    loop {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() { return Err((408, "Request Timeout")); }
        let buf = timeout(rem, reader.fill_buf()).await.map_err(|_| (408, "Request Timeout"))?.map_err(|_| (400, "Read Error"))?;
        if buf.is_empty() { break; }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if out.len().saturating_add(take) > max_bytes { return Err((overflow_code, overflow_msg)); }
            out.extend_from_slice(&buf[..take]);
            reader.consume(take);
            break;
        } else {
            let avail = buf.len();
            if out.len().saturating_add(avail) > max_bytes { return Err((overflow_code, overflow_msg)); }
            out.extend_from_slice(buf);
            reader.consume(avail);
        }
    }
    Ok(out)
}

struct ParsedHttpHead { method: String, path: String, query: String, headers: HashMap<String, String> }

// P0: 请求头与 body 分开读，鉴权插在两者之间；请求头整体一个截止时间，
// 逐行滴水（slowloris）不能把连接拖到几十分钟。
async fn read_http_head(reader: &mut BufReader<&mut GwStream>) -> Result<ParsedHttpHead, (u16, &'static str)> {
    let head_deadline = tokio::time::Instant::now() + Duration::from_secs(HEAD_READ_TIMEOUT_SECS);
    let req_bytes = read_line_bounded_deadline(reader, MAX_LINE_BYTES, head_deadline, 431, "Request Line Too Large").await?;
    if req_bytes.is_empty() { return Err((400, "Empty Request")); }
    let req_line = String::from_utf8(req_bytes).map_err(|_| (400, "Invalid Request Line UTF-8"))?;
    let parts: Vec<&str> = req_line.trim().split_whitespace().collect();
    if parts.len() < 2 { return Err((400, "Malformed Request Line")); }
    if parts[0].len() > 16 { return Err((400, "Invalid Method")); }
    if parts[1].len() > MAX_PATH_BYTES { return Err((414, "URI Too Long")); }
    let method = parts[0].to_ascii_uppercase();
    let (path, query) = match parts[1].split_once('?') { Some((p, q)) => (p.to_string(), q.to_string()), None => (parts[1].to_string(), String::new()) };

    let mut headers: HashMap<String, String> = HashMap::new();
    let mut total_hdr = req_line.len();
    let mut hdr_done = false;
    for _ in 0..128 {
        let remaining_budget = MAX_HEADER_BYTES.saturating_sub(total_hdr);
        if remaining_budget == 0 { return Err((431, "Request Header Fields Too Large")); }
        let line_cap = MAX_LINE_BYTES.min(remaining_budget);
        let line_bytes = read_line_bounded_deadline(reader, line_cap, head_deadline, 431, "Request Header Fields Too Large").await?;
        // 请求头未发完就断开不是完整请求，不进鉴权（也不记鉴权失败）
        if line_bytes.is_empty() { return Err((400, "Incomplete Request Headers")); }
        total_hdr = total_hdr.saturating_add(line_bytes.len());
        if total_hdr > MAX_HEADER_BYTES { return Err((431, "Request Header Fields Too Large")); }
        let line = String::from_utf8_lossy(&line_bytes);
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() { hdr_done = true; break; }
        match trimmed.split_once(':') {
            Some((k, v)) => {
                let kn = k.trim();
                if kn.is_empty() || kn.len() > 256 { return Err((400, "Invalid Header")); }
                let kl = kn.to_ascii_lowercase();
                // 重复关键头拒绝，防与客户端/代理理解不一致
                if matches!(kl.as_str(), "content-length" | "transfer-encoding" | "host" | "authorization" | "x-api-key")
                    && headers.contains_key(&kl) {
                    return Err((400, "Duplicate Header"));
                }
                headers.insert(kl, v.trim().to_string());
            }
            None => return Err((400, "Malformed Header")),
        }
    }
    if !hdr_done { return Err((431, "Too Many Request Headers")); }
    if headers.contains_key("transfer-encoding") && headers.contains_key("content-length") {
        return Err((400, "Transfer-Encoding With Content-Length"));
    }
    Ok(ParsedHttpHead { method, path, query, headers })
}

async fn read_http_body(
    reader: &mut BufReader<&mut GwStream>, headers: &HashMap<String, String>,
) -> Result<(Vec<u8>, BodyBudgetGuard), (u16, &'static str)> {
    if headers.get("expect").map(|v| v.to_ascii_lowercase().contains("100-continue")).unwrap_or(false) {
        let _ = reader.get_mut().write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
        let _ = reader.get_mut().flush().await;
    }
    // P0: body 整体截止时间（chunked 逐块滴水也不能无限拖）+ chunk 数上限。
    // R25: one overall body deadline for chunked and Content-Length alike.
    let body_deadline = tokio::time::Instant::now() + Duration::from_secs(BODY_READ_TIMEOUT_SECS);
    let op_deadline = |_secs: u64| body_deadline;
    let mut body = Vec::new();
    let mut body_guard = BodyBudgetGuard::default();
    let is_chunked = headers.get("transfer-encoding").map(|v| v.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
    if is_chunked {
        let mut chunk_count = 0usize;
        loop {
            chunk_count += 1;
            if chunk_count > MAX_CHUNK_COUNT { return Err((413, "Too Many Chunks")); }
            let sz_bytes = read_line_bounded_deadline(reader, MAX_CHUNK_LINE_BYTES, op_deadline(15), 400, "Chunk Header Too Large").await?;
            // R25: EOF/truncated chunk header is an error, never a complete body.
            if sz_bytes.is_empty() || !sz_bytes.ends_with(b"\n") { return Err((400, "Incomplete Chunk Header")); }
            let sz_line = String::from_utf8_lossy(&sz_bytes);
            let hex_part = sz_line.trim().split(';').next().unwrap_or("").trim();
            let chunk_len = usize::from_str_radix(hex_part, 16).map_err(|_| (400, "Invalid Chunk Size"))?;
            if chunk_len == 0 {
                let mut trailer_done = false;
                for _ in 0..32 {
                    let tr_bytes = read_line_bounded_deadline(reader, MAX_CHUNK_LINE_BYTES, op_deadline(2), 400, "Chunk Trailer Too Large").await?;
                    if tr_bytes.is_empty() { return Err((400, "Incomplete Chunk Trailer")); }
                    if tr_bytes == b"\r\n" || tr_bytes == b"\n" { trailer_done = true; break; }
                }
                if !trailer_done { return Err((400, "Chunk Trailer Not Terminated")); }
                break;
            }
            if body.len().saturating_add(chunk_len) > MAX_BODY_BYTES { return Err((413, "Payload Too Large")); }
            body_guard.try_grow(chunk_len).map_err(|_| (503, "Gateway Body Memory Budget Exhausted"))?;
            let mut chunk = vec![0u8; chunk_len];
            let rem = op_deadline(20).saturating_duration_since(tokio::time::Instant::now());
            if rem.is_zero() { return Err((408, "Chunk Body Timeout")); }
            timeout(rem, reader.read_exact(&mut chunk)).await.map_err(|_| (408, "Chunk Body Timeout"))?.map_err(|_| (400, "Incomplete Chunk"))?;
            body.extend_from_slice(&chunk);
            let mut crlf = [0u8; 2];
            let rem = op_deadline(5).saturating_duration_since(tokio::time::Instant::now());
            if rem.is_zero() { return Err((408, "Chunk Terminator Timeout")); }
            timeout(rem, reader.read_exact(&mut crlf)).await
                .map_err(|_| (408, "Chunk Terminator Timeout"))?
                .map_err(|_| (400, "Incomplete Chunk Terminator"))?;
            if crlf != *b"\r\n" { return Err((400, "Malformed Chunk Terminator")); }
        }
    } else if let Some(cl_str) = headers.get("content-length") {
        let cl: usize = cl_str.trim().parse().map_err(|_| (400, "Invalid Content-Length"))?;
        if cl > MAX_BODY_BYTES { return Err((413, "Payload Too Large")); }
        if cl > 0 {
            // Read incrementally in bounded 64KB chunks, reserving global memory budget
            // only as bytes actually arrive (prevents upfront Content-Length memory exhaustion).
            let mut remaining = cl;
            let mut tmp = [0u8; 64 * 1024];
            while remaining > 0 {
                let want = remaining.min(tmp.len());
                let rem = body_deadline.saturating_duration_since(tokio::time::Instant::now());
                if rem.is_zero() { return Err((408, "Body Timeout")); }
                let n = timeout(rem, reader.read(&mut tmp[..want])).await
                    .map_err(|_| (408, "Body Timeout"))?
                    .map_err(|_| (400, "Incomplete Body"))?;
                if n == 0 { return Err((400, "Incomplete Body")); }
                body_guard.try_grow(n).map_err(|_| (503, "Gateway Body Memory Budget Exhausted"))?;
                body.extend_from_slice(&tmp[..n]);
                remaining -= n;
            }
        }
    }
    Ok((body, body_guard))
}

async fn read_http_request(stream: &mut GwStream) -> Result<ParsedHttpReq, (u16, &'static str)> {
    let mut reader = BufReader::with_capacity(8192, stream);
    let head = read_http_head(&mut reader).await?;
    let (body, body_guard) = read_http_body(&mut reader, &head.headers).await?;
    Ok(ParsedHttpReq { method: head.method, path: head.path, query: head.query, headers: head.headers, body, _body_guard: body_guard })
}

/// P0 上游响应体限长流式读取：超限/超时/传输错误返回 None（调用方保守处理，
/// 不切站重试），绝不把无上限 body（或 gzip 炸弹）整包读进内存。
async fn read_resp_bytes_capped(resp: reqwest::Response, cap: usize, dur: Duration) -> Option<Vec<u8>> {
    let deadline = tokio::time::Instant::now() + dur;
    let mut byte_stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    loop {
        let rem = deadline.saturating_duration_since(tokio::time::Instant::now());
        if rem.is_zero() { return None; }
        match timeout(rem, byte_stream.next()).await {
            Ok(Some(Ok(chunk))) => {
                if buf.len().saturating_add(chunk.len()) > cap { return None; }
                buf.extend_from_slice(&chunk);
            }
            Ok(Some(Err(_))) => return None,
            Ok(None) => return Some(buf),
            Err(_) => return None,
        }
    }
}

fn reason_phrase(code: u16) -> &'static str {
    match code {
        200 => "OK", 204 => "No Content", 400 => "Bad Request", 401 => "Unauthorized",
        402 => "Payment Required", 403 => "Forbidden", 404 => "Not Found", 405 => "Method Not Allowed",
        408 => "Request Timeout", 413 => "Payload Too Large", 414 => "URI Too Long", 429 => "Too Many Requests", 431 => "Request Header Fields Too Large",
        500 => "Internal Server Error", 502 => "Bad Gateway", 503 => "Service Unavailable", 504 => "Gateway Timeout",
        _ => "OK",
    }
}

async fn write_all_bounded<W: AsyncWrite + Unpin>(stream: &mut W, data: &[u8]) -> bool {
    if data.is_empty() { return true; }
    matches!(timeout(Duration::from_secs(DOWNSTREAM_WRITE_TIMEOUT_SECS), stream.write_all(data)).await, Ok(Ok(())))
}

async fn flush_bounded<W: AsyncWrite + Unpin>(stream: &mut W) -> bool {
    matches!(timeout(Duration::from_secs(DOWNSTREAM_WRITE_TIMEOUT_SECS), stream.flush()).await, Ok(Ok(())))
}

// v8: RFC 7230 strict ASCII header sanitizer — percent-encodes non-ASCII bytes
// (e.g., Chinese station names like 星驰) so strict OkHttp/Ktor Android clients never throw on speed/connectivity tests.
fn sanitize_http_header_value(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for &b in raw.as_bytes() {
        if b == b'\r' || b == b'\n' || b == b'\t' {
            out.push(' ');
        } else if (0x20..=0x7E).contains(&b) {
            out.push(b as char);
        } else {
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0F) as usize] as char);
        }
    }
    out
}

async fn write_bytes_response<W: AsyncWrite + Unpin>(stream: &mut W, status: u16, content_type: &str, extra_headers: &[(&str, String)], body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n{}",
        status, reason_phrase(status), content_type, body.len(), cors_header_lines()
    );
    for (k, v) in extra_headers { head.push_str(k); head.push_str(": "); head.push_str(&sanitize_http_header_value(v)); head.push_str("\r\n"); }
    head.push_str("\r\n");
    if write_all_bounded(stream, head.as_bytes()).await {
        if !body.is_empty() { let _ = write_all_bounded(stream, body).await; }
        let _ = flush_bounded(stream).await;
    }
}

async fn write_chunk<W: AsyncWrite + Unpin>(stream: &mut W, data: &[u8]) -> bool {
    if data.is_empty() { return true; }
    let sz = format!("{:x}\r\n", data.len());
    write_all_bounded(stream, sz.as_bytes()).await
        && write_all_bounded(stream, data).await
        && write_all_bounded(stream, b"\r\n").await
        && flush_bounded(stream).await
}

async fn write_json_error<W: AsyncWrite + Unpin>(stream: &mut W, status: u16, err_type: &str, msg: &str) {
    let payload = json!({ "error": { "message": msg, "type": err_type, "code": status } }).to_string();
    write_bytes_response(stream, status, "application/json; charset=utf-8", &[], payload.as_bytes()).await;
}

async fn wait_client_closed<R: AsyncRead + Unpin>(rd: &mut R) {
    // R30: a client half-close (FIN after sending the request, still
    // reading the response) is indistinguishable from full close on the
    // read side; treating FIN as abort kills legitimate requests. Only a
    // hard read error (RST) aborts upstream; FIN parks forever and the
    // bounded downstream write decides if the peer is really gone.
    let mut buf = [0u8; 16];
    loop {
        match rd.read(&mut buf).await {
            Ok(0) => { std::future::pending::<()>().await; }
            Err(_) => return,
            Ok(_) => {}
        }
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_str(input: &str, plus_as_space: bool) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                let decoded = percent_decode_str(v, true);
                let trimmed = decoded.trim();
                if !trimmed.is_empty() { return Some(trimmed.to_string()); }
            }
        }
    }
    None
}

fn extract_client_key(req: &ParsedHttpReq) -> Option<String> {
    extract_client_key_from_headers(&req.headers)
}

fn extract_client_key_from_headers(headers: &HashMap<String, String>) -> Option<String> {
    if let Some(auth) = headers.get("authorization") {
        let a = auth.trim();
        let ab = a.as_bytes();
        if ab.len() > 7 && ab[..7].eq_ignore_ascii_case(b"bearer ") {
            let tok = a[7..].trim();
            if !tok.is_empty() { return Some(tok.to_string()); }
        } else if !a.is_empty() { return Some(a.to_string()); }
    }
    if let Some(k) = headers.get("x-api-key") { let kt = k.trim(); if !kt.is_empty() { return Some(kt.to_string()); } }
    if let Some(k) = headers.get("api-key") { let kt = k.trim(); if !kt.is_empty() { return Some(kt.to_string()); } }
    if let Some(k) = headers.get("x-goog-api-key") { let kt = k.trim(); if !kt.is_empty() { return Some(kt.to_string()); } }
    // P1: 不再接受 ?key= 查询串鉴权（密钥会进 URL/日志/历史）
    None
}

fn build_models_list_json(cfg: &RuntimeConfig) -> Value {
    build_models_list_json_for_client(cfg, None)
}

fn build_models_list_json_for_client(cfg: &RuntimeConfig, client: Option<&GatewayClientRule>) -> Value {
    let ts = now_secs();
    let mut data: Vec<Value> = Vec::new();
    let mut by_model: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut route_keys_seen: HashSet<String> = HashSet::new();
    let mut provider_pairs: Vec<(String, String, String)> = Vec::new();
    let mut seen_pairs: HashSet<String> = HashSet::new();
    let now = now_ms();
    for r in &cfg.routes {
        let slug = r.effective_slug();
        let mut seen_r: HashSet<String> = HashSet::new();
        let deleted_set: HashSet<String> = r.deleted_models.iter().map(|d| d.trim().to_ascii_lowercase()).filter(|d| !d.is_empty()).collect();
        let ok_set: HashSet<String> = r.ok_models.iter().map(|d| d.trim().to_ascii_lowercase()).filter(|d| !d.is_empty()).collect();
        for m in r.models.iter().chain(r.fallback_models.iter().filter(|fm| is_live_verified(&r.st_id, &r.acct_id, fm, now))) {
            let ml = m.trim().to_ascii_lowercase();
            if ml.is_empty() || !seen_r.insert(ml.clone()) { continue; }
            if deleted_set.contains(&ml) { continue; }
            // P1 onlyVerified 强制：模型清单也不暴露未验证模型（实况 2xx 晋升的救援模型除外）
            if cfg.only_verified && !ok_set.contains(&ml) && !is_live_verified(&r.st_id, &r.acct_id, m, now) { continue; }
            let full_id = format!("{}/{}", slug, m);
            if let Some(c) = client {
                if !client_allows_model(c, m) && !client_allows_model(c, &full_id) { continue; }
            }
            route_keys_seen.insert(r.route_key());
            let entry = by_model.entry(m.clone()).or_default();
            if !entry.contains(&r.st_name) { entry.push(r.st_name.clone()); }
            if seen_pairs.insert(full_id.clone()) { provider_pairs.push((full_id, r.st_name.clone(), m.clone())); }
        }
    }
    let allow_auto = client.map(|c| client_allows_model(c, "auto")).unwrap_or(true);
    if route_keys_seen.len() >= 2 && allow_auto { data.push(json!({"id": "auto", "object": "model", "created": ts, "owned_by": "mirror-auto", "route_type": "smart-auto"})); }
    for al in &cfg.model_aliases {
        if al.alias.is_empty() || al.target_model.is_empty() { continue; }
        if let Some(c) = client {
            if !client_allows_model(c, &al.alias) { continue; }
        }
        data.push(json!({
            "id": al.alias,
            "object": "model",
            "created": ts,
            "owned_by": "mirror-alias",
            "route_type": "alias",
            "target_model": al.target_model,
            "kind": if is_image_model(&al.target_model) { "image" } else if is_embedding_model(&al.target_model) { "embedding" } else { "chat" }
        }));
    }
    for (model_id, providers) in &by_model {
        if providers.len() >= 2 {
            let auto_id = format!("auto/{}", model_id);
            if let Some(c) = client {
                if !client_allows_model(c, &auto_id) { continue; }
            }
            let kind = if is_image_model(model_id) { "image" } else if is_embedding_model(model_id) { "embedding" } else { "chat" };
            data.push(json!({"id": auto_id, "object": "model", "created": ts, "owned_by": "mirror-auto", "route_type": "auto-group", "kind": kind, "providers": providers}));
        }
    }
    for (full_id, st_name, raw_m) in provider_pairs {
        let kind = if is_image_model(&raw_m) { "image" } else if is_embedding_model(&raw_m) { "embedding" } else { "chat" };
        data.push(json!({"id": full_id, "object": "model", "created": ts, "owned_by": st_name, "route_type": "provider", "kind": kind}));
    }
    json!({ "object": "list", "data": data })
}

fn get_cached_models_list_string(cfg: &RuntimeConfig, client: Option<&GatewayClientRule>) -> String {
    let rev = MODELS_CACHE_REV.load(Ordering::Acquire);
    let cache_key = match client {
        Some(c) => format!("c:{}", c.id),
        None => "__master__".to_string(),
    };
    if let Some(hit) = MODELS_LIST_CACHE.get(&cache_key) {
        if hit.0 == rev {
            return hit.1.clone();
        }
    }
    let serialized = build_models_list_json_for_client(cfg, client).to_string();
    if MODELS_LIST_CACHE.len() > 64 {
        MODELS_LIST_CACHE.retain(|_, (r, _)| *r == rev);
    }
    MODELS_LIST_CACHE.insert(cache_key, (rev, serialized.clone()));
    serialized
}

