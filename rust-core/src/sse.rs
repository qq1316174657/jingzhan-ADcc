use crate::http::{check_proxy_dns_ssrf, get_or_build_client};
use crate::security::{
    is_disallowed_host_literal, is_http_or_https_url, is_https_downgrade,
    is_sensitive_header_name, origin_of_url,
};
use dashmap::DashMap;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use url::Url;

const MAX_STREAM_TOTAL_BYTES: usize = 16 * 1024 * 1024;
const MAX_STREAM_DURATION: Duration = Duration::from_secs(10 * 60);
const MAX_SSE_STREAMS_GLOBAL: usize = 32; // R37
const MAX_SSE_STREAMS_PER_ORIGIN: usize = 8;

struct StreamHandle {
    origin: String,
    token: u64,
    cancelled: Arc<AtomicBool>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static ACTIVE_STREAMS: Lazy<DashMap<String, StreamHandle>> = Lazy::new(DashMap::new);
static STREAM_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStartRequest {
    pub stream_id: String,
    pub url: String,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: u64,
    #[serde(default)]
    pub allow_private_first_hop: bool,
    #[serde(default)]
    pub proxy_spec: String,
    #[serde(default)]
    pub default_ua: String,
}

pub fn cancel_stream(stream_id: &str) -> bool {
    if let Some((_, mut h)) = ACTIVE_STREAMS.remove(stream_id) {
        h.cancelled.store(true, Ordering::SeqCst);
        if let Some(tx) = h.cancel_tx.take() { let _ = tx.send(()); }
        true
    } else {
        false
    }
}

pub(crate) fn utf8_safe_boundary(bytes: &[u8]) -> usize {
    let n = bytes.len();
    if n == 0 { return 0; }
    let check_from = n.saturating_sub(3);
    for i in (check_from..n).rev() {
        let b = bytes[i];
        if (b & 0x80) == 0 { return n; }
        if (b & 0xC0) != 0x80 {
            let expected_len = if (b & 0xE0) == 0xC0 { 2 } else if (b & 0xF0) == 0xE0 { 3 } else if (b & 0xF8) == 0xF0 { 4 } else { return n; };
            let avail = n - i;
            if avail < expected_len && bytes[i + 1..].iter().all(|&c| (c & 0xC0) == 0x80) {
                return i;
            }
            return n;
        }
    }
    n
}

pub fn spawn_http_stream<F>(req: StreamStartRequest, emit: F) -> bool
where
    F: Fn(&str, String) + Send + Sync + 'static,
{
    let sid = req.stream_id.clone();
    if sid.trim().is_empty() { return false; }
    let _ = cancel_stream(&sid);
    if !is_http_or_https_url(&req.url) {
        emit(&sid, json!({"type": "error", "status": 0, "error": "无效的请求地址"}).to_string());
        return true;
    }
    let rt = match crate::try_runtime() {
        Ok(r) => r,
        Err(e) => { emit(&sid, json!({"type": "error", "status": 0, "error": e}).to_string()); return false; }
    };
    // R37: global + per-origin concurrency caps, explicit rejection.
    let req_origin = origin_of_url(&req.url);
    if ACTIVE_STREAMS.len() >= MAX_SSE_STREAMS_GLOBAL
        || ACTIVE_STREAMS.iter().filter(|e| e.value().origin == req_origin).count() >= MAX_SSE_STREAMS_PER_ORIGIN {
        emit(&sid, json!({"type": "error", "status": 0, "code": "sse_concurrency_limit",
            "error": "SSE 并发流数已达上限，请稍后再试"}).to_string());
        return false;
    }
    let token = STREAM_SEQ.fetch_add(1, Ordering::Relaxed);
    let cancelled = Arc::new(AtomicBool::new(false));
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    ACTIVE_STREAMS.insert(sid.clone(), StreamHandle { origin: req_origin, token, cancelled: cancelled.clone(), cancel_tx: Some(cancel_tx) });
    rt.spawn(async move {
        let cancel_flag = cancelled.clone();
        let sid_inner = sid.clone();
        let emit_safe = move |s: &str, payload: String| { let _ = catch_unwind(AssertUnwindSafe(|| emit(s, payload))); };
        let res = tokio::select! {
            _ = &mut cancel_rx => { emit_safe(&sid_inner, json!({"type": "cancelled", "status": 0, "error": "cancelled"}).to_string()); Ok(()) }
            r = run_stream_task(&req, &cancel_flag, &emit_safe) => r,
        };
        if let Err((is_net, msg)) = res {
            if cancel_flag.load(Ordering::SeqCst) {
                emit_safe(&sid, json!({"type": "cancelled", "status": 0, "error": "cancelled"}).to_string());
            } else {
                emit_safe(&sid, json!({"type": "error", "status": 0, "isNetworkErr": is_net, "error": msg}).to_string());
            }
        }
        ACTIVE_STREAMS.remove_if(&sid, |_, v| v.token == token);
    });
    true
}

async fn run_stream_task<F>(req: &StreamStartRequest, cancelled: &AtomicBool, emit: &F) -> Result<(), (bool, String)>
where
    F: Fn(&str, String),
{
    let mut cur_url = req.url.trim().to_string();
    let orig_origin = origin_of_url(&cur_url);
    let mut cur_method = if req.method.trim().is_empty() { "POST".to_string() } else { req.method.trim().to_ascii_uppercase() };
    let mut cur_body = req.body.clone();
    let idle_timeout = Duration::from_millis(if req.timeout_ms == 0 { 180000 } else { req.timeout_ms.clamp(5000, 300000) });
    let mut final_resp: Option<reqwest::Response> = None;

    for hop in 0..4 {
        if cancelled.load(Ordering::SeqCst) { emit(&req.stream_id, json!({"type": "cancelled", "status": 0, "error": "cancelled"}).to_string()); return Ok(()); }
        let parsed = Url::parse(&cur_url).map_err(|e| (false, format!("URL 无效: {}", e)))?;
        if !parsed.username().is_empty() || parsed.password().is_some() { return Err((false, "安全拦截：URL 禁止包含凭据片段".to_string())); }
        let host = parsed.host_str().unwrap_or("");
        let allow_lan = hop == 0 && req.allow_private_first_hop;
        if !allow_lan && is_disallowed_host_literal(host) { return Err((false, format!("安全拦截：禁止访问本机、私网或保留地址 ({})", host))); }
        check_proxy_dns_ssrf(&req.proxy_spec, &parsed, allow_lan).await.map_err(|e| (false, e))?;
        let client = get_or_build_client(&req.proxy_spec, allow_lan).map_err(|e| (false, e))?;
        let same_orig = !orig_origin.is_empty() && orig_origin == origin_of_url(&cur_url);
        let method = Method::from_bytes(cur_method.as_bytes()).unwrap_or(Method::POST);
        let mut hmap = HeaderMap::new();
        let mut caller_ua = false;
        for (k, v) in &req.headers {
            let kl = k.to_ascii_lowercase();
            if !same_orig && is_sensitive_header_name(&kl) { continue; }
            if kl == "user-agent" { caller_ua = true; }
            if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) { hmap.insert(hn, hv); }
        }
        if !caller_ua && !req.default_ua.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&req.default_ua) { hmap.insert(HeaderName::from_static("user-agent"), hv); }
        }
        let mut builder = client.request(method, &cur_url).headers(hmap);
        if let Some(ref b) = cur_body {
            if !b.is_empty() && cur_method != "GET" && cur_method != "HEAD" { builder = builder.body(b.clone()); }
        }
        let resp = match tokio::time::timeout(idle_timeout, builder.send()).await {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => return Err((e.is_connect() || e.is_timeout(), e.to_string())),
            Err(_) => return Err((true, "流式连接建连/首包超时".to_string())),
        };
        let st = resp.status().as_u16();
        if matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc_str) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc_str.is_empty() {
                    let next_url = parsed.join(&loc_str).map_err(|e| (false, format!("重定向地址无效: {}", e)))?.to_string();
                    if !is_http_or_https_url(&next_url) { return Err((false, "非法重定向协议".to_string())); }
                    if is_https_downgrade(&cur_url, &next_url) { return Err((false, "安全拦截：禁止 HTTPS 降级重定向至 HTTP".to_string())); }
                    let next_same = !orig_origin.is_empty() && orig_origin == origin_of_url(&next_url);
                    if !next_same && matches!(st, 307 | 308) { return Err((false, "安全拦截：禁止跨源 307/308 转发请求体".to_string())); }
                    cur_url = next_url;
                    if st == 303 || ((st == 301 || st == 302) && cur_method == "POST") { cur_method = "GET".to_string(); cur_body = None; }
                    continue;
                }
            }
        }
        final_resp = Some(resp);
        break;
    }

    let resp = final_resp.ok_or_else(|| (false, "重定向次数过多".to_string()))?;
    let status = resp.status().as_u16();
    let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let retry_after = resp.headers().get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()).unwrap_or_default();
    let mut open_ev = json!({"type": "open", "status": status, "contentType": ct});
    if !retry_after.is_empty() { open_ev["retryAfter"] = json!(retry_after); }
    emit(&req.stream_id, open_ev.to_string());

    let started = Instant::now();
    let mut last_data_at = started;
    let mut last_flush = started;
    let mut total_bytes: usize = 0;
    let mut carry: Vec<u8> = Vec::with_capacity(4096);
    let mut stream = resp.bytes_stream();

    loop {
        if cancelled.load(Ordering::SeqCst) { emit(&req.stream_id, json!({"type": "cancelled", "status": status, "error": "cancelled"}).to_string()); return Ok(()); }
        if started.elapsed() > MAX_STREAM_DURATION { return Err((false, "流式响应超过 10 分钟总时长上限，已中止".to_string())); }
        if last_data_at.elapsed() > idle_timeout { return Err((true, "流式响应空闲超时，已中止".to_string())); }
        let next_opt = if !carry.is_empty() {
            tokio::select! {
                it = stream.next() => Some(it),
                _ = tokio::time::sleep(Duration::from_millis(80)) => {
                    let valid_len = utf8_safe_boundary(&carry);
                    if valid_len > 0 {
                        let text = String::from_utf8_lossy(&carry[..valid_len]).into_owned();
                        carry.drain(..valid_len);
                        last_flush = Instant::now();
                        emit(&req.stream_id, json!({"type": "chunk", "status": status, "data": text}).to_string());
                    }
                    None
                }
            }
        } else {
            let rem_idle = idle_timeout.saturating_sub(last_data_at.elapsed());
            let rem_total = MAX_STREAM_DURATION.saturating_sub(started.elapsed());
            let wait_cap = rem_idle.min(rem_total).max(Duration::from_millis(10));
            match tokio::time::timeout(wait_cap, stream.next()).await {
                Ok(it) => Some(it),
                Err(_) => {
                    if started.elapsed() >= MAX_STREAM_DURATION { return Err((false, "流式响应超过 10 分钟总时长上限，已中止".to_string())); }
                    return Err((true, "流式响应空闲超时，已中止".to_string()));
                }
            }
        };
        let item = match next_opt { Some(Some(it)) => it, Some(None) => break, None => continue };
        let chunk = item.map_err(|e| (e.is_timeout() || e.is_connect(), e.to_string()))?;
        last_data_at = Instant::now();
        total_bytes += chunk.len();
        if total_bytes > MAX_STREAM_TOTAL_BYTES { return Err((false, "流式响应超过 16MB 安全上限，已中止".to_string())); }
        carry.extend_from_slice(&chunk);
        let valid_len = utf8_safe_boundary(&carry);
        if valid_len > 0 && (valid_len >= 2048 || last_flush.elapsed() >= Duration::from_millis(80)) {
            let text = String::from_utf8_lossy(&carry[..valid_len]).into_owned();
            carry.drain(..valid_len);
            last_flush = Instant::now();
            emit(&req.stream_id, json!({"type": "chunk", "status": status, "data": text}).to_string());
        }
    }

    if !cancelled.load(Ordering::SeqCst) && !carry.is_empty() {
        let text = String::from_utf8_lossy(&carry).into_owned();
        emit(&req.stream_id, json!({"type": "chunk", "status": status, "data": text}).to_string());
    }
    if cancelled.load(Ordering::SeqCst) {
        emit(&req.stream_id, json!({"type": "cancelled", "status": status, "error": "cancelled"}).to_string());
    } else {
        emit(&req.stream_id, json!({"type": "done", "status": status}).to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_utf8_safe_boundary_split_with_earlier_invalid_byte() {
        let mut buf = vec![0xFF, b'a'];
        buf.extend_from_slice("镜".as_bytes());
        assert_eq!(utf8_safe_boundary(&buf[..buf.len() - 1]), 2);
        assert_eq!(utf8_safe_boundary("你好".as_bytes()), 6);
    }

    #[test]
    fn test_r37_sse_concurrency_cap_rejects() {
        // Fill per-origin cap with dummy handles, next spawn must reject explicitly.
        for i in 0..MAX_SSE_STREAMS_PER_ORIGIN {
            ACTIVE_STREAMS.insert(format!("r37-dummy-{}", i), StreamHandle {
                origin: "http://127.0.0.1:9".to_string(), token: 9000 + i as u64,
                cancelled: Arc::new(AtomicBool::new(false)), cancel_tx: None });
        }
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        let ok = spawn_http_stream(StreamStartRequest {
            stream_id: "r37-overflow".to_string(), url: "http://127.0.0.1:9/x".to_string(),
            method: "GET".to_string(), headers: BTreeMap::new(), body: None, timeout_ms: 0,
            allow_private_first_hop: true, proxy_spec: String::new(), default_ua: String::new(),
        }, move |_sid, payload| seen2.lock().unwrap().push(payload));
        for i in 0..MAX_SSE_STREAMS_PER_ORIGIN { ACTIVE_STREAMS.remove(&format!("r37-dummy-{}", i)); }
        assert!(!ok, "over-cap stream must be rejected");
        assert!(seen.lock().unwrap().iter().any(|p| p.contains("sse_concurrency_limit")));
    }
    #[test]
    fn test_cancel_missing_stream_is_safe() {
        assert!(!cancel_stream("nonexistent-stream-id"));
    }
}
