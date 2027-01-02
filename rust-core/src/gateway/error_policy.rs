// MirrorStation Gateway — Structured Error Classification, Precise Retry-After Cooldown, Redaction & SSE Visibility Probe (ADR-011)
// P0 结构化错误分类：只看 error 信封里的 code/type/message 字段，
// 生成内容（choices/content/output/candidates/data）、回显的 prompt/detail
// 里出现的子串一律不算证据，避免误判可重试导致重复扣费。
#[derive(Default)]
struct UpstreamErrorFields {
    codes: Vec<String>,
    types: Vec<String>,
    messages: Vec<String>, // ascii-lowercased
}

impl UpstreamErrorFields {
    fn has_code_or_type(&self, want: &str) -> bool {
        self.codes.iter().chain(self.types.iter()).any(|v| v == want)
    }
    fn msg_contains_any(&self, pats: &[&str]) -> bool {
        self.messages.iter().any(|m| pats.iter().any(|pat| m.contains(pat)))
    }
}

fn push_error_field_value(out: &mut Vec<String>, v: &Value) {
    let raw = match v {
        Value::String(t) => t.trim().to_ascii_lowercase(),
        Value::Number(n) => n.to_string(),
        _ => return,
    };
    if !raw.is_empty() && raw.len() <= 128 && !out.contains(&raw) { out.push(raw); }
}

fn collect_error_object(obj: &Map<String, Value>, f: &mut UpstreamErrorFields, top_level: bool) {
    for key in ["code", "error_code", "status_code"] {
        if let Some(v) = obj.get(key) { push_error_field_value(&mut f.codes, v); }
    }
    for key in ["type", "error_type", "status"] {
        if let Some(v) = obj.get(key) {
            // Gemini 的 error.status 是字符串枚举；数字 status 当 code 处理
            if v.is_number() { push_error_field_value(&mut f.codes, v); }
            else { push_error_field_value(&mut f.types, v); }
        }
    }
    for key in ["message", "msg"] {
        if let Some(t) = obj.get(key).and_then(|v| v.as_str()) {
            let m = t.trim().to_ascii_lowercase();
            if !m.is_empty() { f.messages.push(m.chars().take(2048).collect()); }
        }
    }
    if top_level {
        // FastAPI 风格 {"detail": "..."}；error.detail 可能是回显，不收集
        if let Some(t) = obj.get("detail").and_then(|v| v.as_str()) {
            let m = t.trim().to_ascii_lowercase();
            if !m.is_empty() { f.messages.push(m.chars().take(2048).collect()); }
        }
    }
    if let Some(inner) = obj.get("error").and_then(|v| v.as_object()) {
        collect_error_object(inner, f, false);
    }
}

fn collect_error_json_value(jv: &Value, f: &mut UpstreamErrorFields) {
    let obj = match jv.as_object() {
        Some(o) => o,
        None => {
            if let Some(t) = jv.as_str() {
                let m = t.trim().to_ascii_lowercase();
                if !m.is_empty() { f.messages.push(m.chars().take(2048).collect()); }
            }
            return;
        }
    };
    let has_success_payload = ["choices", "content", "output", "candidates", "data"]
        .iter().any(|k| obj.get(*k).map(|v| !v.is_null()).unwrap_or(false));
    match obj.get("error") {
        Some(Value::String(t)) => {
            let m = t.trim().to_ascii_lowercase();
            if !m.is_empty() { f.messages.push(m.chars().take(2048).collect()); }
            if !has_success_payload { collect_error_object(obj, f, true); }
        }
        Some(Value::Object(err_obj)) => {
            collect_error_object(err_obj, f, false);
            if !has_success_payload { collect_error_object(obj, f, true); }
        }
        Some(_) => {
            if !has_success_payload { collect_error_object(obj, f, true); }
        }
        None => {
            // 无 error 信封且带成功载荷 = 不是错误响应，内容子串不算证据
            if !has_success_payload { collect_error_object(obj, f, true); }
        }
    }
}

fn extract_error_fields(body: &[u8]) -> UpstreamErrorFields {
    let mut f = UpstreamErrorFields::default();
    if body.is_empty() || body.len() > 1024 * 1024 { return f; }
    let text = String::from_utf8_lossy(body);
    let trimmed = text.trim();
    if trimmed.is_empty() { return f; }
    // SSE 帧：只解析 data: 行里的 JSON
    if trimmed.starts_with("data:") || trimmed.starts_with("event:") || trimmed.contains("\ndata:") {
        for line in trimmed.lines() {
            if let Some(rest) = line.trim().strip_prefix("data:") {
                let payload = rest.trim();
                if payload.starts_with('{') {
                    if let Ok(jv) = serde_json::from_str::<Value>(payload) {
                        collect_error_json_value(&jv, &mut f);
                    }
                }
            }
        }
        return f;
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with('"') {
        // JSON 解析失败（截断等）保守返回空，不退回整包子串
        if let Ok(jv) = serde_json::from_str::<Value>(trimmed) {
            collect_error_json_value(&jv, &mut f);
        }
        return f;
    }
    // 纯文本/HTML 错误页：整段就是错误文案，作为 message 证据
    // （调用方按状态决定 message 是否可作可重试证据，5xx/200 不认）
    f.messages.push(trimmed.to_ascii_lowercase().chars().take(2048).collect());
    f
}

fn is_tools_required_error(status: u16, body: &[u8]) -> bool {
    if status != 400 && status != 422 && status != 403 { return false; }
    let f = extract_error_fields(body);
    f.msg_contains_any(&[
        "带工具调用的编程", "带工具调用", "不支持纯聊天", "无工具调用", "不带工具",
        "仅支持工具调用", "需要工具调用", "必须携带工具", "编程 agent", "coding agent",
        "tools required", "tools_required", "tool_required", "tools must be provided",
        "tools cannot be empty", "pure chat is not supported", "without tools",
        "chat-only is not supported",
    ])
}

fn is_stream_required_error(status: u16, body: &[u8]) -> bool {
    if status != 400 && status != 422 { return false; }
    let f = extract_error_fields(body);
    if f.has_code_or_type("stream_required") { return true; }
    f.msg_contains_any(&[
        "stream_required", "streaming mode only", "stream must be",
        "set stream to true", "only supports stream", "only support stream",
        "streaming is required", "requires stream", "require stream",
        "non-stream", "non stream",
        "只接受流式", "只支持流式", "仅支持流式", "不支持非流式",
        "流式输出", "开启流式", "请使用流式",
    ])
}

fn is_wrong_endpoint_error(status: u16, body: &[u8]) -> bool {
    if status == 404 || status == 405 { return true; }
    if status != 400 && status != 422 { return false; }
    let f = extract_error_fields(body);
    f.msg_contains_any(&[
        "use /v1/responses", "use /v1/messages", "use /v1/chat/completions", "use /v1beta/",
        "use the responses api", "not supported in chat/completions", "not supported in the v1/chat",
        "not a chat model", "does not support chat", "unsupported endpoint", "invalid path",
        "only supports responses", "only supports messages", "only supported in v1/responses",
        "endpoint is disabled", "请改用 /v1/", "已停用", "不支持该接口",
    ])
}

fn detect_param_compat_fix(status: u16, body: &[u8], up_shape: &str) -> Option<&'static str> {
    if status != 400 && status != 422 { return None; }
    let f = extract_error_fields(body);
    if up_shape == "chat" && f.msg_contains_any(&[
        "max_completion_tokens", "use 'max_completion_tokens' instead",
        "unsupported parameter: 'max_tokens'", "unsupported parameter: \"max_tokens\"",
    ]) {
        return Some("max_completion_tokens");
    }
    if f.msg_contains_any(&[
        "max_tokens is not supported", "max_output_tokens is not supported",
        "unknown parameter: 'max_tokens'", "unknown field \"max_tokens\"",
        "max_completion_tokens is not supported",
    ]) {
        return Some("no_max_tokens");
    }
    if up_shape == "responses" && f.msg_contains_any(&[
        "instructions are required", "missing required parameter: 'instructions'",
        "missing required field: instructions", "instructions must be",
    ]) {
        return Some("codex_instructions");
    }
    if up_shape == "messages" && f.msg_contains_any(&[
        "x-anthropic-billing-header", "cc_version", "claude code",
    ]) {
        return Some("cc_billing");
    }
    None
}

fn is_retryable_status(status: u16) -> bool {
    matches!(status, 401 | 402 | 403 | 404 | 405 | 408 | 429 | 500 | 502 | 503 | 504 | 520..=529)
}

fn is_retryable_error_body(status: u16, body: &[u8]) -> bool {
    // 408/5xx alone are ambiguous (request may have been processed/billed);
    // only explicit pre-generation rejection signals are retryable.
    // 结构化判定：200 只认精确 code/type，400/422 才认 error.message 文案。
    if matches!(status, 402 | 404 | 405) { return true; }
    if status != 400 && status != 422 && !(200..300).contains(&status) { return false; }
    failover_safe_class(classify_upstream_error(status, body))
}

fn is_soft_error_json(jv: &Value) -> bool {
    let has_err = jv.get("error").map(|v| !v.is_null() && v != &Value::Bool(false)).unwrap_or(false);
    has_err
        && jv.get("choices").is_none()
        && jv.get("content").is_none()
        && jv.get("output").is_none()
        && jv.get("candidates").is_none()
}

fn is_first_sse_chunk_error(chunk: &[u8]) -> bool {
    let s = String::from_utf8_lossy(&chunk[..chunk.len().min(2048)]);
    let trimmed = s.trim();
    if trimmed.is_empty() { return false; }
    if trimmed.starts_with('{') {
        if let Ok(jv) = serde_json::from_str::<Value>(trimmed) {
            if is_soft_error_json(&jv) { return true; }
        }
    }
    let low = trimmed.to_ascii_lowercase();
    if low.contains("event: error") || low.contains("event:error") { return true; }
    for line in trimmed.lines() {
        let lt = line.trim();
        if let Some(rest) = lt.strip_prefix("data:") {
            let p = rest.trim();
            if p.starts_with('{') {
                if let Ok(jv) = serde_json::from_str::<Value>(p) {
                    if is_soft_error_json(&jv) { return true; }
                }
            }
        }
    }
    false
}

fn parse_reset_duration_ms(raw: &str) -> Option<u64> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() { return None; }
    if let Ok(secs) = s.parse::<f64>() {
        if secs.is_finite() && secs > 0.0 {
            return Some(((secs * 1000.0).round() as u64).clamp(1_000, COOLDOWN_MAX_MS));
        }
    }
    let mut total_ms: u64 = 0;
    let mut num = String::new();
    let mut unit = String::new();
    let flush = |n_str: &mut String, u_str: &mut String, acc: &mut u64| -> bool {
        if n_str.is_empty() { u_str.clear(); return false; }
        let ok = if let Ok(v) = n_str.parse::<f64>() {
            if v.is_finite() && v >= 0.0 {
                let mult = match u_str.as_str() {
                    "ms" => 1.0,
                    "s" | "sec" | "secs" | "" => 1000.0,
                    "m" | "min" | "mins" => 60_000.0,
                    "h" | "hr" | "hrs" => 3_600_000.0,
                    _ => 0.0,
                };
                if mult > 0.0 { *acc = acc.saturating_add((v * mult).round() as u64); true } else { false }
            } else { false }
        } else { false };
        n_str.clear();
        u_str.clear();
        ok
    };
    let mut any_ok = false;
    for ch in s.chars() {
        if ch.is_ascii_digit() || ch == '.' {
            if !unit.is_empty() && flush(&mut num, &mut unit, &mut total_ms) { any_ok = true; }
            num.push(ch);
        } else if ch.is_ascii_alphabetic() {
            unit.push(ch);
        }
    }
    if flush(&mut num, &mut unit, &mut total_ms) { any_ok = true; }
    if any_ok && total_ms > 0 { Some(total_ms.clamp(1_000, COOLDOWN_MAX_MS)) } else { None }
}

fn parse_retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    if let Some(raw) = headers.get("retry-after").and_then(|v| v.to_str().ok()).map(|s| s.trim()) {
        if let Ok(secs) = raw.parse::<u64>() {
            return Some((secs.saturating_mul(1000)).clamp(1_000, COOLDOWN_MAX_MS));
        }
        if let Some(ms) = parse_reset_duration_ms(raw) {
            return Some(ms);
        }
    }
    for hk in ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens", "ratelimit-reset"] {
        if let Some(raw) = headers.get(hk).and_then(|v| v.to_str().ok()) {
            if let Some(ms) = parse_reset_duration_ms(raw) {
                return Some(ms);
            }
        }
    }
    None
}

fn update_ewma_latency(key: &str, sample_ms: u64) {
    let clamped = sample_ms.clamp(20, 30_000);
    LATENCY_MAP.entry(key.to_string()).and_modify(|prev| *prev = (*prev * 6 + clamped * 4) / 10).or_insert(clamped);
}

fn is_stale_pool_or_pre_response_err(e: &reqwest::Error) -> bool {
    if e.is_connect() || e.is_timeout() || e.is_request() {
        return true;
    }
    if e.status().is_none() {
        let low = transport_err_detail(e).to_ascii_lowercase();
        if low.contains("connection closed before message completed")
            || low.contains("incomplete message")
            || low.contains("broken pipe")
            || low.contains("connection reset")
            || low.contains("unexpected eof")
            || low.contains("channel closed")
        {
            return true;
        }
    }
    false
}

fn clear_affinity_for_route(session_fp: &str, rk: &str) {
    if session_fp.is_empty() { return; }
    let should_remove = AFFINITY_MAP.get(session_fp).map(|v| v.0 == rk).unwrap_or(false);
    if should_remove {
        AFFINITY_MAP.remove(session_fp);
    }
}

fn record_failure_cooldown(route_key: &str, ck: &str, base_ms: u64, retry_after_ms: Option<u64>, station_wide: bool) {
    let now = now_ms();
    let streak = {
        let mut entry = FAIL_STREAK_MAP.entry(ck.to_string()).or_insert(0);
        *entry = (*entry).saturating_add(1).min(6);
        *entry
    };
    let mult = 1u64 << streak.saturating_sub(1).min(3);
    let backoff_ms = base_ms.saturating_mul(mult).min(COOLDOWN_MAX_MS);
    // 上游明确给出 Retry-After 时精准按其冷却（不再把 3s 强行锁死成 45s），仅站级硬故障才取大值
    let eff_ms = match retry_after_ms {
        Some(ra) if !station_wide => ra.clamp(1_000, COOLDOWN_MAX_MS),
        Some(ra) => ra.max(backoff_ms).min(COOLDOWN_MAX_MS),
        None => backoff_ms,
    };
    COOLDOWN_MAP.insert(ck.to_string(), now + eff_ms);
    if station_wide || streak >= 3 {
        STATION_COOLDOWN_MAP.insert(route_key.to_string(), now + eff_ms.min(COOLDOWN_QUOTA_MS));
    }
}

/// P1 自定义头覆盖鉴权：自定义头不许覆盖鉴权/协议头，否则多钥轮换与协议协商被破坏
fn apply_custom_headers(hmap: &mut HeaderMap, r: &GatewayRouteEntry) {
    for (ck, cv) in &r.custom_headers {
        let kl = ck.trim().to_ascii_lowercase();
        if matches!(kl.as_str(), "" | "host" | "content-length" | "transfer-encoding" | "connection"
            | "authorization" | "x-api-key" | "x-goog-api-key" | "anthropic-version" | "content-type") { continue; }
        if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(ck.trim().as_bytes()), HeaderValue::from_str(cv.trim())) { hmap.insert(hn, hv); }
    }
}
/// R32: derive the forwarded idempotency key per upstream origin
/// (sha256(origin + NUL + client key)). Same-origin retries still dedupe;
/// a different upstream never sees the same key or the raw client key.
fn derived_idempotency_key(client_key: &str, upstream_origin: &str) -> String {
    let mut h = Sha256::new();
    h.update(upstream_origin.trim().trim_end_matches('/').to_ascii_lowercase().as_bytes());
    h.update([0u8]);
    h.update(client_key.as_bytes());
    h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}
fn apply_idempotency_key(hmap: &mut HeaderMap, req: &ParsedHttpReq, upstream_origin: &str) {
    if let Some(v) = req.headers.get("idempotency-key") {
        let t = v.trim();
        if !t.is_empty() && t.len() <= 256 {
            let derived = derived_idempotency_key(t, upstream_origin);
            if let Ok(hv) = HeaderValue::from_str(&derived) { hmap.insert(HeaderName::from_static("idempotency-key"), hv); }
        }
    }
}
/// P1 错误 URL 泄露：错误体回客户端前抹掉各站密钥、apiBase 与任意上游 URL
fn redact_upstream_error(body: &[u8], cfg: &RuntimeConfig) -> Vec<u8> {
    let mut text = String::from_utf8_lossy(body).to_string();
    let mk = cfg.api_key.trim();
    if mk.len() >= 8 { text = text.replace(mk, "[redacted]"); }
    let ak = cfg.checkin_ack_key.trim();
    if ak.len() >= 8 { text = text.replace(ak, "[redacted]"); }
    for c in &cfg.clients {
        let ck = c.api_key.trim();
        if ck.len() >= 8 { text = text.replace(ck, "[redacted]"); }
    }
    let mut custom_secrets: Vec<&str> = Vec::new();
    for r in &cfg.routes {
        for k in std::iter::once(&r.api_key).chain(r.api_keys.iter()) {
            let kt = k.trim();
            if kt.len() >= 8 { text = text.replace(kt, "[redacted]"); }
        }
        // JZ-07: Scrub non-public custom header secret values so upstream error echoes never leak them.
        for (hk, hv) in &r.custom_headers {
            let hkl = hk.trim().to_ascii_lowercase();
            if matches!(
                hkl.as_str(),
                "user-agent" | "accept" | "accept-language" | "accept-encoding"
                | "content-type" | "referer" | "origin" | "x-requested-with"
                | "http-referer" | "x-title" | "cache-control" | "pragma"
                | "anthropic-version" | "anthropic-beta" | "openai-beta"
                | "openai-organization" | "openai-project"
            ) {
                continue;
            }
            let vt = hv.trim();
            if vt.len() >= 6 {
                custom_secrets.push(vt);
            }
        }
        let base = r.api_base.trim().trim_end_matches('/');
        if base.len() >= 8 { text = text.replace(base, "[upstream]"); }
    }
    custom_secrets.sort_by(|a, b| b.len().cmp(&a.len()));
    custom_secrets.dedup();
    for sec in custom_secrets {
        text = text.replace(sec, "[redacted]");
    }
    // 兜底：任意 http(s) URL 整段抹掉（上游错误常回显完整请求地址）
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    loop {
        let pos = ["https://", "http://"].iter().filter_map(|p| rest.find(p)).min();
        match pos {
            None => { out.push_str(rest); break; }
            Some(i) => {
                out.push_str(&rest[..i]);
                out.push_str("[upstream]");
                let tail = &rest[i..];
                let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')' | ']' | '}')).unwrap_or(tail.len());
                rest = &tail[end..];
            }
        }
    }
    redact_generic_secret_tokens(&out).into_bytes()
}

fn redact_generic_secret_tokens(input: &str) -> String {
    let bytes = input.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut i = 0;
    let is_tok = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.');
    while i < n {
        let rest = &input[i..];
        let matched_prefix = if rest.starts_with("sk-") {
            Some(("sk-", 16usize))
        } else if rest.starts_with("eyJ") {
            Some(("eyJ", 24usize))
        } else if rest.as_bytes().len() >= 7 && rest.as_bytes()[..7].eq_ignore_ascii_case(b"bearer ") {
            Some(("Bearer ", 16usize))
        } else {
            None
        };
        if let Some((pfx, min_len)) = matched_prefix {
            let mut j = i + pfx.len();
            while j < n && is_tok(bytes[j]) { j += 1; }
            let tok_len = j - (i + pfx.len());
            if tok_len >= min_len && (pfx != "eyJ" || input[i..j].matches('.').count() >= 2) {
                if pfx == "Bearer " { out.push_str("Bearer "); }
                out.push_str("[redacted]");
                i = j;
                continue;
            }
        }
        if let Some(ch) = rest.chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}
/// P1 Gemini 软错误：200 也可能是 error/success:false/安全拦截/无内容
fn gemini_soft_error(v: &Value) -> bool {
    if let Some(e) = v.get("error") { if !e.is_null() && e != &Value::Bool(false) { return true; } }
    if v.get("success").and_then(|x| x.as_bool()) == Some(false) { return true; }
    if v.get("promptFeedback").and_then(|f| f.get("blockReason")).and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return true; }
    let cands = v.get("candidates").and_then(|c| c.as_array());
    match cands {
        None => true,
        Some(arr) if arr.is_empty() => true,
        Some(arr) => {
            let first = &arr[0];
            let fr = first.get("finishReason").and_then(|x| x.as_str()).unwrap_or("");
            if matches!(fr, "SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII") { return true; }
            let has_parts = first.get("content").and_then(|c| c.get("parts")).and_then(|p| p.as_array())
                .map(|ps| ps.iter().any(|p| p.get("text").and_then(|t| t.as_str()).map(|t| !t.is_empty()).unwrap_or(false)
                    || p.get("inlineData").is_some() || p.get("functionCall").is_some()))
                .unwrap_or(false);
            !has_parts && fr != "STOP" && fr != "MAX_TOKENS"
        }
    }
}
fn gemini_sse_tail_soft(tail: &[u8]) -> bool {
    let text = String::from_utf8_lossy(tail);
    for line in text.lines() {
        let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") else { continue };
        let payload = data.trim();
        if !payload.starts_with('{') { continue; }
        if let Ok(v) = serde_json::from_str::<Value>(payload) {
            if v.get("error").map(|e| !e.is_null() && e != &Value::Bool(false)).unwrap_or(false) { return true; }
            if v.get("success").and_then(|x| x.as_bool()) == Some(false) { return true; }
            if v.get("promptFeedback").and_then(|f| f.get("blockReason")).and_then(|x| x.as_str()).map(|x| !x.is_empty()).unwrap_or(false) { return true; }
            if let Some(fr) = v.get("candidates").and_then(|c| c.as_array()).and_then(|a| a.first())
                .and_then(|f| f.get("finishReason")).and_then(|x| x.as_str()) {
                if matches!(fr, "SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII") { return true; }
            }
        }
    }
    false
}
fn record_success_health(route_key: &str, ck: &str, ttft_ms: u64) {
    COOLDOWN_MAP.remove(ck);
    FAIL_STREAK_MAP.remove(ck);
    STATION_COOLDOWN_MAP.remove(route_key);
    breaker_record_ok(ck);
    update_ewma_latency(ck, ttft_ms);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpstreamErrClass {
    UpstreamBusy,
    ModelBusy,
    ClientRejected,
    /// Q P0-C：裸 403/WAF/IP/地区等环境拒绝——预生成拒绝可转移到通的站，
    /// 但不当钥死：不换同站钥、不冷却钥、短站冷却，日志单独标记。
    EnvRejected,
    ModelGone,
    HardCredit,
    AuthDead,
    SoftRate,
    /// 公益站 100 轮/会话轮数上限拒绝：自动换新会话 ID + 无损折卷历史重试，失败再跨站接力
    SessionTurnLimit,
    NonPenaltyClient,
    ServerError,
}

fn class_from_exact_code_or_type(v: &str) -> Option<UpstreamErrClass> {
    Some(match v {
        "6020" | "6021" | "queue_full" | "upstream_busy" | "too_many_concurrent"
        | "concurrency_limit_exceeded" => UpstreamErrClass::UpstreamBusy,
        "14003" | "model_busy" => UpstreamErrClass::ModelBusy,
        "turn_limit_exceeded" | "max_turns_exceeded" | "session_turn_limit"
        | "session_limit_exceeded" | "conversation_limit_exceeded"
        | "too_many_turns" | "too_many_messages" => UpstreamErrClass::SessionTurnLimit,
        "unauthorized_client_error" | "unsupported_client" | "client_not_allowed"
        | "client_not_authorized" => UpstreamErrClass::ClientRejected,
        "14018" | "insufficient_quota" | "quota_exceeded" | "insufficient_balance"
        | "credit_balance_too_low" | "billing_hard_limit_reached" => UpstreamErrClass::HardCredit,
        "11102" | "model_not_found" | "no_available_channel" | "channel_not_found"
        | "model_not_available" | "not_found_error" => UpstreamErrClass::ModelGone,
        "11115" | "11133" | "11140" | "content_filter" | "content_policy_violation"
        | "content_policy" | "prompt_too_long" | "context_length_exceeded"
        | "invalid_image" | "request_illegal" | "permission_error" => UpstreamErrClass::NonPenaltyClient,
        "invalid_api_key" | "incorrect_api_key" | "invalid_token" | "token_expired"
        | "authentication_error" | "unauthorized" | "invalid_authentication" => UpstreamErrClass::AuthDead,
        "rate_limit_exceeded" | "rate_limit_error" | "too_many_requests"
        | "resource_exhausted" | "rate_limited" => UpstreamErrClass::SoftRate,
        "overloaded_error" | "overloaded" | "api_error" | "server_error"
        | "internal_error" | "internal_server_error" | "service_unavailable"
        | "bad_gateway" => UpstreamErrClass::ServerError,
        _ => return None,
    })
}

fn class_from_exact_fields(f: &UpstreamErrorFields) -> Option<UpstreamErrClass> {
    // 保守优先：精确信号冲突时，不可重试类（NonPenalty/ServerError）压过可重试类
    let mut first: Option<UpstreamErrClass> = None;
    for v in f.codes.iter().chain(f.types.iter()) {
        if let Some(cls) = class_from_exact_code_or_type(v) {
            match cls {
                UpstreamErrClass::NonPenaltyClient => return Some(cls),
                UpstreamErrClass::ServerError => {
                    if first.is_none() { first = Some(cls); }
                    else if !matches!(first, Some(UpstreamErrClass::ServerError)) {
                        return Some(UpstreamErrClass::ServerError);
                    }
                }
                _ => { if first.is_none() { first = Some(cls); } }
            }
        }
    }
    first
}

const AUTH_REJECT_PHRASES: &[&str] = &[
    "invalid api key", "incorrect api key", "invalid_api_key", "token expired",
    "invalid token", "authentication failed", "authentication error",
    "api key is invalid", "api key invalid", "密钥无效", "无效密钥",
    // GW403 真机：钥所属分组被站方删除 = 这把钥永久死，必须换钥+转移，
    // 不能落裸 403 的 NonPenalty 终局（通的站排后面永远试不到）。
    "所属分组已删除", "分组已删除", "分组不存在", "所属分组不存在",
    "group has been deleted", "group deleted", "group not found",
    "api key group deleted", "key group deleted",
];

fn class_from_error_message(f: &UpstreamErrorFields) -> Option<UpstreamErrClass> {
    // 公益站轮数限制/要求新开会话：可安全换新会话 ID + 折卷历史自愈，不能当死胡同 400 拦截
    if f.msg_contains_any(&[
        "100轮", "100 轮", "轮数限制", "轮次限制", "轮数超限", "轮次超限",
        "达到最大轮", "超过最大轮", "对话轮数", "对话轮次", "会话轮数", "会话轮次",
        "新开会话", "开启新会话", "新建会话", "开启新对话", "重新开始对话",
        "消息条数超限", "消息数量超过", "消息数超过",
        "turn limit", "max turns", "maximum turns", "too many turns",
        "session limit", "start a new session", "start a new conversation",
        "new session required", "too many messages", "message count limit", "conversation limit",
    ]) {
        return Some(UpstreamErrClass::SessionTurnLimit);
    }
    // 顺序即保守策略：不可重试信号先于可重试信号，混合文案不重试
    if f.msg_contains_any(&[
        "prompt is too long", "context length", "maximum context", "invalid image",
        "content_filter", "content policy", "request illegal", "unusual activity",
        "违规内容", "敏感内容", "敏感词",
    ]) {
        return Some(UpstreamErrClass::NonPenaltyClient);
    }
    // Q P0-B：明示钥死先于笼统权限文案——「分组已删除，无权访问」混合文案
    // 必须 AuthDead 换钥+钥冷却，不能被 ClientRejected 先行吞掉。
    if f.msg_contains_any(AUTH_REJECT_PHRASES) {
        return Some(UpstreamErrClass::AuthDead);
    }
    if f.msg_contains_any(&[
        "unauthorized_client_error", "unauthorized client detected", "unsupported client",
        "client is not authorized", "client not authorized", "client not allowed",
        // 与 JS 探针同口径：分组/VIP/套餐权限拒绝是站/钥级拒绝，换钥换站可解
        "分组权限", "无权访问", "无权限", "会员专享", "vip", "套餐",
    ]) {
        return Some(UpstreamErrClass::ClientRejected);
    }
    // Q P0-C：环境/风控拒绝单独成类，转移但不当钥死处理
    if f.msg_contains_any(&[
        "access denied by waf", "blocked by waf", "cloudflare", "attention required",
        "ip has been blocked", "ip blocked", "ip被封", "ip 已被封", "地区限制",
        "不在服务区域", "region not supported", "country not supported",
        "账号已被封禁", "account banned", "account has been banned",
    ]) {
        return Some(UpstreamErrClass::EnvRejected);
    }
    if f.msg_contains_any(&[
        "queue is full", "upstream queue", "please retry in a few seconds",
        "too many concurrent", "frequency limit", "too frequent",
        "并发已满", "频率超限", "请求频率", "近期请求过多", "访问过于频繁",
    ]) {
        return Some(UpstreamErrClass::UpstreamBusy);
    }
    if f.msg_contains_any(&["model busy", "model is busy", "currently busy", "模型繁忙", "请求繁忙"]) {
        return Some(UpstreamErrClass::ModelBusy);
    }
    if f.msg_contains_any(&[
        "insufficient_quota", "quota exceeded", "insufficient balance", "余额不足", "额度不足",
    ]) {
        return Some(UpstreamErrClass::HardCredit);
    }
    if f.msg_contains_any(&[
        "model_not_found", "model not found", "no available channel",
        "no_available_channel", "无可用渠道", "渠道不可用",
    ]) {
        return Some(UpstreamErrClass::ModelGone);
    }
    if f.msg_contains_any(&["rate limit", "too many requests", "请求过于频繁", "限流"]) {
        return Some(UpstreamErrClass::SoftRate);
    }
    if f.msg_contains_any(&["bad gateway", "overloaded", "temporarily unavailable"]) {
        return Some(UpstreamErrClass::ServerError);
    }
    None
}

fn classify_upstream_error_ex(status: u16, body: &[u8], allow_message: bool) -> UpstreamErrClass {
    let f = extract_error_fields(body);
    // Q P0-B：401/403 明示钥死（分组已删除等）压过泛化 exact 字段——
    // type=permission_error + message 分组已删除 不能被 NonPenalty 终局吞掉；
    // 仅明确内容策略 code（content_filter 等）仍优先不转移。
    if (status == 401 || status == 403) && explicit_auth_reject(body)
        && !f.codes.iter().chain(f.types.iter())
            .any(|v| matches!(v.as_str(), "content_filter" | "content_policy_violation" | "content_policy"))
    {
        return UpstreamErrClass::AuthDead;
    }
    if let Some(cls) = class_from_exact_fields(&f) { return cls; }
    if status == 402 { return UpstreamErrClass::HardCredit; }
    if allow_message {
        if let Some(cls) = class_from_error_message(&f) {
            // 状态码本身是结构化证据：401/403/429 不被弱文案降级，
            // 但不可重试文案与额度/排队等关键区分仍以文案为准
            match (status, cls) {
                (_, UpstreamErrClass::NonPenaltyClient | UpstreamErrClass::SessionTurnLimit) => return cls,
                (401 | 403, UpstreamErrClass::ClientRejected | UpstreamErrClass::EnvRejected | UpstreamErrClass::HardCredit) => return cls,
                (401, _) => return UpstreamErrClass::AuthDead,
                (403, _) => return if explicit_auth_reject(body) { UpstreamErrClass::AuthDead } else { cls },
                (429, UpstreamErrClass::SoftRate | UpstreamErrClass::ServerError
                    | UpstreamErrClass::AuthDead) => return UpstreamErrClass::SoftRate,
                _ => return cls,
            }
        }
    }
    match status {
        401 => UpstreamErrClass::AuthDead,
        // GW403+Q P0-C: 裸 403 是站级预生成拒绝（IP/WAF/地区），必须转移到
        // 通的候选（NonPenalty 终局会全挡），但归 EnvRejected：不换同站钥、
        // 不冷却钥、短站冷却，日志标记 403-env 与钥死区分。
        // 内容策略类已在 class_from_error_message 前置命中 NonPenalty，不受影响。
        403 => if explicit_auth_reject(body) { UpstreamErrClass::AuthDead } else { UpstreamErrClass::EnvRejected },
        404 | 405 => UpstreamErrClass::ModelGone,
        429 => UpstreamErrClass::SoftRate,
        408 => UpstreamErrClass::ServerError,
        s if s >= 500 => UpstreamErrClass::ServerError,
        _ => UpstreamErrClass::NonPenaltyClient,
    }
}

fn classify_upstream_error(status: u16, body: &[u8]) -> UpstreamErrClass {
    // message 文案只在预生成拒绝状态（400/401/403/422/429）作证据；
    // 200/408/5xx 可能已生成扣费，只认精确 code/type（例外：公益站反代 500 明确拦截轮数上限属预生成拒绝）。
    let allow_message = matches!(status, 400 | 401 | 403 | 422 | 429);
    let cls = classify_upstream_error_ex(status, body, allow_message);
    if status == 500 && matches!(cls, UpstreamErrClass::ServerError) {
        let f = extract_error_fields(body);
        if matches!(class_from_error_message(&f), Some(UpstreamErrClass::SessionTurnLimit)) {
            return UpstreamErrClass::SessionTurnLimit;
        }
    }
    cls
}

/// SSE 首包 error 事件（尚无可见输出）的分类：error 信封明确，
/// 允许 error.message 作证据，但仍只看信封字段、不可重试信号优先。
fn classify_sse_error(body: &[u8]) -> UpstreamErrClass {
    classify_upstream_error_ex(502, body, true)
}

/// Failover/re-POST is only safe on explicit pre-generation rejection:
/// queue/model busy, client rejected, model gone, hard credit, auth dead,
/// explicit rate limit. ServerError (5xx/408) and generic client errors are
/// ambiguous and must not be re-sent to another station/key.
fn failover_safe_class(cls: UpstreamErrClass) -> bool {
    matches!(cls,
        UpstreamErrClass::UpstreamBusy | UpstreamErrClass::ModelBusy
        | UpstreamErrClass::ClientRejected | UpstreamErrClass::EnvRejected | UpstreamErrClass::ModelGone
        | UpstreamErrClass::HardCredit | UpstreamErrClass::AuthDead
        | UpstreamErrClass::SoftRate | UpstreamErrClass::SessionTurnLimit)
}

fn extract_redacted_error_summary(body: &[u8], cfg: &RuntimeConfig) -> String {
    if body.is_empty() { return String::new(); }
    let redacted = redact_upstream_error(body, cfg);
    let mut raw = String::new();
    if let Ok(jv) = serde_json::from_slice::<Value>(&redacted) {
        if let Some(err) = jv.get("error") {
            if let Some(s) = err.as_str() {
                raw = s.to_string();
            } else if let Some(eo) = err.as_object() {
                let msg = eo.get("message").or_else(|| eo.get("detail")).or_else(|| eo.get("msg"))
                    .and_then(|v| v.as_str()).unwrap_or("").trim();
                let code = eo.get("code").or_else(|| eo.get("type"))
                    .and_then(|v| v.as_str()).unwrap_or("").trim();
                if !msg.is_empty() {
                    raw = if !code.is_empty() && !msg.to_ascii_lowercase().contains(&code.to_ascii_lowercase()) {
                        format!("[{}] {}", code, msg)
                    } else {
                        msg.to_string()
                    };
                } else if !code.is_empty() {
                    raw = code.to_string();
                }
            }
        }
        if raw.is_empty() {
            for k in ["message", "detail", "msg", "reason"] {
                if let Some(s) = jv.get(k).and_then(|v| v.as_str()).map(|x| x.trim()).filter(|x| !x.is_empty()) {
                    raw = s.to_string();
                    break;
                }
            }
        }
    }
    if raw.is_empty() {
        let s = String::from_utf8_lossy(&redacted[..redacted.len().min(512)]);
        let t = s.trim();
        let low = t.to_ascii_lowercase();
        if low.starts_with("<!doctype") || low.starts_with("<html") || low.contains("<body") {
            if low.contains("cloudflare") || low.contains("just a moment") {
                raw = "上游返回 Cloudflare 拦截页".to_string();
            } else {
                raw = "上游返回 HTML 错误页".to_string();
            }
        } else if !t.starts_with('{') && !t.starts_with('[') {
            raw = t.to_string();
        }
    }
    let collapsed: String = raw.split_whitespace().collect::<Vec<&str>>().join(" ");
    let mut out = String::new();
    for (idx, ch) in collapsed.chars().enumerate() {
        if idx >= 120 { out.push('…'); break; }
        out.push(ch);
    }
    out
}

fn is_pre_generation_500_failover(status: u16, body: &[u8], elapsed_ms: u64) -> bool {
    if status != 500 { return false; }
    let f = extract_error_fields(body);
    if matches!(class_from_error_message(&f), Some(UpstreamErrClass::NonPenaltyClient)) {
        return false;
    }
    if f.msg_contains_any(&[
        "no available channel", "no_available_channel", "无可用渠道", "渠道不可用",
        "model_not_found", "model not found", "channel not found", "distributor",
        "bad gateway", "overloaded", "service unavailable", "temporarily unavailable",
        "currently unavailable", "upstream", "empty response", "connection refused",
        "reset by peer", "unexpected eof", "timeout", "failed to connect",
        "not supported", "unsupported", "invalid_api_key", "分组", "未找到",
        "不支持", "无法连接", "负载", "繁忙", "403", "502", "503", "504",
    ]) {
        return true;
    }
    let has_gen_payload = serde_json::from_slice::<Value>(body).ok().map(|v| {
        v.get("choices").is_some() || v.get("content").is_some() || v.get("output").is_some() || v.get("candidates").is_some()
    }).unwrap_or(false);
    !has_gen_payload && elapsed_ms < 2500
}

fn explicit_auth_reject(body: &[u8]) -> bool {
    let f = extract_error_fields(body);
    if f.codes.iter().chain(f.types.iter())
        .any(|v| matches!(class_from_exact_code_or_type(v), Some(UpstreamErrClass::AuthDead)))
    {
        return true;
    }
    f.msg_contains_any(AUTH_REJECT_PHRASES)
}

fn parse_suggested_wait_ms(headers: &HeaderMap, body: &[u8]) -> Option<u64> {
    if let Some(ra) = parse_retry_after_ms(headers) {
        return Some(ra.min(12_000));
    }
    // 只在 error.message 里找等待秒数，不扫整包内容
    let f = extract_error_fields(body);
    for low in &f.messages {
        for pat in ["retry in ", "retry after ", "wait ", "请 ", "请"] {
            if let Some(idx) = low.find(pat) {
                let rest = &low[idx + pat.len()..];
                let digits: String = rest.chars().skip_while(|c| c.is_whitespace()).take_while(|c| c.is_ascii_digit()).collect();
                if let Ok(secs) = digits.parse::<u64>() {
                    if (1..=60).contains(&secs) {
                        return Some((secs * 1000).min(12_000));
                    }
                }
            }
        }
    }
    None
}

fn queue_jitter_ms(seed: u64) -> u64 {
    let mixed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    (mixed >> 33) % 1500
}

#[derive(Debug)]
enum SseProbeVerdict {
    Pending,
    Visible,
    Refusal(String),
    StreamError(Vec<u8>),
}

struct SseVisibilityProbe {
    mode: &'static str,
    buf: Vec<u8>,
    scan_from: usize,
    saw_terminal_ok: bool,
}

impl SseVisibilityProbe {
    fn new(mode: &'static str) -> Self {
        Self { mode, buf: Vec::with_capacity(2048), scan_from: 0, saw_terminal_ok: false }
    }

    fn find_boundary(a: &[u8], from: usize) -> Option<usize> {
        let mut i = from;
        while i < a.len() {
            if a[i] == b'\r' {
                if i + 3 < a.len() && a[i + 1] == b'\n' && a[i + 2] == b'\r' && a[i + 3] == b'\n' {
                    return Some(i + 4);
                }
            } else if a[i] == b'\n' {
                if i + 1 < a.len() && a[i + 1] == b'\n' {
                    return Some(i + 2);
                }
                if i + 2 < a.len() && a[i + 1] == b'\r' && a[i + 2] == b'\n' {
                    return Some(i + 3);
                }
            }
            i += 1;
        }
        None
    }

    fn feed_and_check(&mut self, chunk: &[u8]) -> SseProbeVerdict {
        if !chunk.is_empty() {
            self.buf.extend_from_slice(chunk);
        }
        if self.scan_from == 0 && !self.buf.is_empty() {
            let trimmed_start = self.buf.iter().copied().skip_while(|b| b.is_ascii_whitespace()).next();
            if trimmed_start == Some(b'{') {
                if let Ok(jv) = serde_json::from_slice::<Value>(&self.buf) {
                    if is_soft_error_json(&jv) {
                        return SseProbeVerdict::StreamError(self.buf.clone());
                    }
                    return SseProbeVerdict::Visible;
                }
            }
        }
        while let Some(end) = Self::find_boundary(&self.buf, self.scan_from) {
            let ev_slice = self.buf[self.scan_from..end].to_vec();
            self.scan_from = end;
            match self.inspect_event(&ev_slice) {
                SseProbeVerdict::Pending => {}
                verdict => return verdict,
            }
        }
        if self.buf.len().saturating_sub(self.scan_from) >= MAX_SNIFF_BYTES || self.buf.len() >= MAX_SNIFF_BYTES {
            return SseProbeVerdict::Visible;
        }
        SseProbeVerdict::Pending
    }

    fn finalize_on_eof(&mut self) -> SseProbeVerdict {
        while let Some(end) = Self::find_boundary(&self.buf, self.scan_from) {
            let ev_slice = self.buf[self.scan_from..end].to_vec();
            self.scan_from = end;
            match self.inspect_event(&ev_slice) {
                SseProbeVerdict::Pending => {}
                verdict => return verdict,
            }
        }
        if self.scan_from < self.buf.len() {
            let tail = self.buf[self.scan_from..].to_vec();
            self.scan_from = self.buf.len();
            let v = self.inspect_event(&tail);
            if !matches!(v, SseProbeVerdict::Pending) { return v; }
        }
        if self.saw_terminal_ok {
            return SseProbeVerdict::Visible;
        }
        SseProbeVerdict::Pending
    }

    fn inspect_event(&mut self, ev_bytes: &[u8]) -> SseProbeVerdict {
        let ev_str = String::from_utf8_lossy(ev_bytes);
        let mut ev_name = String::new();
        let mut data_lines: Vec<&str> = Vec::new();
        for line in ev_str.lines() {
            let lt = line.trim_end_matches('\r');
            if lt.is_empty() || lt.starts_with(':') { continue; }
            if let Some(rest) = lt.strip_prefix("event:") {
                ev_name = rest.trim().to_ascii_lowercase();
            } else if let Some(rest) = lt.strip_prefix("data:") {
                data_lines.push(rest.trim_start());
            }
        }
        if ev_name == "error" {
            let payload = data_lines.join("\n");
            let err_b = if payload.starts_with('{') { payload.into_bytes() } else {
                json!({"error": {"message": if payload.is_empty() { "Upstream SSE error event".to_string() } else { payload }, "type": "upstream_stream_error"}}).to_string().into_bytes()
            };
            return SseProbeVerdict::StreamError(err_b);
        }
        if data_lines.is_empty() { return SseProbeVerdict::Pending; }
        let payload = data_lines.join("\n");
        let p_trim = payload.trim();
        if p_trim.is_empty() || p_trim == "[DONE]" { return SseProbeVerdict::Pending; }
        let jv: Value = match serde_json::from_str(p_trim) {
            Ok(v) => v,
            Err(_) => return SseProbeVerdict::Pending,
        };
        if is_soft_error_json(&jv) {
            return SseProbeVerdict::StreamError(p_trim.as_bytes().to_vec());
        }
        let jtype = jv.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if jtype == "error" || jtype == "response.failed"
            || jv.get("response").and_then(|r| r.get("status")).and_then(|v| v.as_str()) == Some("failed")
        {
            return SseProbeVerdict::StreamError(p_trim.as_bytes().to_vec());
        }
        if matches!(jtype, "response.completed" | "response.done" | "response.incomplete" | "message_stop")
            || jv.get("usage").and_then(|u| u.as_object()).map(|m| !m.is_empty()).unwrap_or(false)
            || jv.get("response").and_then(|r| r.get("usage")).and_then(|u| u.as_object()).map(|m| !m.is_empty()).unwrap_or(false)
            || jv.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first())
                .and_then(|c| c.get("finish_reason")).and_then(|v| v.as_str())
                .map(|fr| matches!(fr, "stop" | "length" | "tool_calls" | "function_call")).unwrap_or(false)
        {
            self.saw_terminal_ok = true;
        }
        match self.mode {
            "gemini" => {
                if let Some(cand) = jv.get("candidates").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    if let Some(parts) = cand.get("content").and_then(|c| c.get("parts")).and_then(|v| v.as_array()) {
                        for p in parts {
                            if p.get("text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) {
                                return SseProbeVerdict::Visible;
                            }
                            if p.get("functionCall").is_some() {
                                return SseProbeVerdict::Visible;
                            }
                        }
                    }
                    let fr = cand.get("finishReason").and_then(|v| v.as_str()).unwrap_or("");
                    if matches!(fr, "SAFETY" | "PROHIBITED_CONTENT") {
                        return SseProbeVerdict::Refusal(fr.to_string());
                    }
                }
                return SseProbeVerdict::Pending;
            }
            "chat" => {
                if jv.get("data").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)
                    || jv.get("candidates").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)
                {
                    return SseProbeVerdict::Visible;
                }
                if let Some(ch) = jv.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    let fr = ch.get("finish_reason").and_then(|v| v.as_str()).unwrap_or("");
                    if fr.eq_ignore_ascii_case("content_filter") {
                        return SseProbeVerdict::Refusal("content_filter".to_string());
                    }
                    if let Some(d) = ch.get("delta") {
                        if d.get("content").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if d.get("content").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if d.get("images").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if d.get("reasoning_content").or_else(|| d.get("reasoning")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if let Some(tcs) = d.get("tool_calls").and_then(|v| v.as_array()) {
                            for tc in tcs {
                                let has_id = tc.get("id").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                                let has_nm = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                                let has_ar = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                                if has_id || has_nm || has_ar { return SseProbeVerdict::Visible; }
                            }
                        }
                    }
                    if let Some(m) = ch.get("message") {
                        if m.get("content").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if m.get("tool_calls").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                    }
                }
                SseProbeVerdict::Pending
            }
            "messages" => {
                if jtype == "content_block_delta" {
                    if let Some(d) = jv.get("delta") {
                        if d.get("text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if d.get("thinking").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if d.get("partial_json").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                    }
                } else if jtype == "content_block_start" {
                    if let Some(cb) = jv.get("content_block") {
                        if cb.get("type").and_then(|v| v.as_str()) == Some("tool_use") { return SseProbeVerdict::Visible; }
                        if cb.get("text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                        if cb.get("thinking").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
                    }
                } else if jtype == "message_delta" {
                    if jv.get("delta").and_then(|d| d.get("stop_reason")).and_then(|v| v.as_str()) == Some("refusal") {
                        return SseProbeVerdict::Refusal("refusal".to_string());
                    }
                }
                SseProbeVerdict::Pending
            }
            "responses" => {
                if jtype.ends_with(".delta") {
                    if jv.get("delta").or_else(|| jv.get("text")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) {
                        return SseProbeVerdict::Visible;
                    }
                } else if jtype == "response.output_text.done" || jtype == "response.refusal.done" {
                    if jv.get("text").or_else(|| jv.get("refusal")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) {
                        return SseProbeVerdict::Visible;
                    }
                } else if jtype == "response.function_call_arguments.done" {
                    if jv.get("arguments").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) {
                        return SseProbeVerdict::Visible;
                    }
                } else if jtype == "response.output_item.added" || jtype == "response.output_item.done" {
                    if let Some(item) = jv.get("item") {
                        if responses_item_has_visible_content(item) {
                            return SseProbeVerdict::Visible;
                        }
                    }
                } else if jtype == "response.completed" || jtype == "response.done" || jtype == "response.incomplete" {
                    if let Some(r_obj) = jv.get("response") {
                        if responses_obj_has_visible_content(r_obj) {
                            return SseProbeVerdict::Visible;
                        }
                    }
                }
                SseProbeVerdict::Pending
            }
            _ => SseProbeVerdict::Visible,
        }
    }
}

fn responses_item_has_visible_content(item: &Value) -> bool {
    let it = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if it == "function_call" {
        return item.get("name").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
            || item.get("arguments").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
    }
    if it == "message" {
        if let Some(carr) = item.get("content").and_then(|v| v.as_array()) {
            for c in carr {
                let ct = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if (ct == "output_text" || ct == "text")
                    && c.get("text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
                {
                    return true;
                }
                if ct == "refusal"
                    && c.get("refusal").or_else(|| c.get("text")).and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
                {
                    return true;
                }
            }
        }
        return false;
    }
    if it == "reasoning" {
        if let Some(sarr) = item.get("summary").or_else(|| item.get("content")).and_then(|v| v.as_array()) {
            for s in sarr {
                if s.get("text").or_else(|| s.get("summary")).and_then(|v| v.as_str()).map(|t| !t.is_empty()).unwrap_or(false) {
                    return true;
                }
            }
        }
        return false;
    }
    false
}

fn responses_obj_has_visible_content(r_obj: &Value) -> bool {
    if r_obj.get("output_text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) {
        return true;
    }
    if let Some(arr) = r_obj.get("output").and_then(|v| v.as_array()) {
        for item in arr {
            if responses_item_has_visible_content(item) {
                return true;
            }
        }
    }
    false
}

fn is_truncated_finish_reason(fr: &str) -> bool {
    matches!(
        fr.trim().to_ascii_lowercase().as_str(),
        "length" | "max_tokens" | "max_output_tokens" | "max_completion_tokens"
            | "token_limit" | "context_length_exceeded" | "length_exceeded" | "output_limit"
    )
}

fn positional_similarity(a: &str, b: &str) -> f64 {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let n = ac.len().min(bc.len());
    if n == 0 { return 0.0; }
    let matches = ac.iter().zip(bc.iter()).filter(|(x, y)| x == y).count();
    (matches as f64) / (n as f64)
}

fn transport_err_detail(e: &reqwest::Error) -> String {
    let mut chain = e.to_string();
    let mut src0: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(e);
    while let Some(x) = src0 { chain.push_str(" "); chain.push_str(&x.to_string()); src0 = x.source(); }
    let low = chain.to_ascii_lowercase();
    let kind = if low.contains("dns") || low.contains("failed to lookup") || low.contains("name resolution") || low.contains("no addresses") || low.contains("filtered") { "dns" }
        else if low.contains("proxy") || low.contains("connect tunnel") { "proxy_connect" }
        else if low.contains("certificate") || low.contains("tls") || low.contains("ssl") || low.contains("handshake") { "tls" }
        else if e.is_connect() { "connect" } else if e.is_timeout() { "timeout" }
        else if e.is_request() { "request" } else if e.is_body() { "body" } else { "transport" };
    let top = e.to_string(); let top = top.split(" for url").next().unwrap_or("").trim().to_string();
    let mut parts = vec![format!("{}: {}", kind, top)];
    let mut src: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(e);
    let mut depth = 0;
    while let Some(s) = src {
        if depth >= 3 { break; }
        let t = s.to_string();
        let t = t.split(" for url").next().unwrap_or("").trim().to_string();
        if !t.is_empty() && !parts.iter().any(|p| p.contains(&t)) { parts.push(t.chars().take(90).collect()); }
        src = s.source(); depth += 1;
    }
    parts.join(" / ")
}
