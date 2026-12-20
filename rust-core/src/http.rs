use crate::security::{
    is_disallowed_host_literal, is_disallowed_ip, is_http_or_https_url, is_https_downgrade,
    is_sensitive_header_name, origin_of_url,
};
use dashmap::DashMap;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method, Proxy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use url::Url;

const DEFAULT_MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024;
const HARD_CAP_HTTP_BODY_BYTES: usize = 24 * 1024 * 1024;
const MAX_SSE_BODY_BYTES: usize = 256 * 1024;

struct ActiveHttp {
    token: u64,
    batch_id: String,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static ACTIVE_HTTP: Lazy<DashMap<String, ActiveHttp>> = Lazy::new(DashMap::new);
static HTTP_EPOCH: AtomicU64 = AtomicU64::new(0);
static REQ_SEQ: AtomicU64 = AtomicU64::new(1);
static CLIENT_POOL: Lazy<DashMap<String, Client>> = Lazy::new(DashMap::new);
static DNS_CACHE: Lazy<DashMap<String, (Instant, Vec<SocketAddr>)>> = Lazy::new(DashMap::new);
const DNS_CACHE_TTL: Duration = Duration::from_secs(60);

pub fn clear_dns_cache() {
    DNS_CACHE.clear();
}

pub fn next_req_id(prefix: &str) -> String {
    let seq = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}", prefix, seq)
}

struct SafeDnsResolver {
    allow_private: bool,
}

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let allow_private = self.allow_private;
        Box::pin(async move {
            let cache_key = format!("{}|priv={}", host.to_ascii_lowercase(), if allow_private { 1 } else { 0 });
            if let Some(ent) = DNS_CACHE.get(&cache_key) {
                if ent.0.elapsed() < DNS_CACHE_TTL && !ent.1.is_empty() {
                    let cached = ent.1.clone();
                    return Ok(Box::new(cached.into_iter()) as Addrs);
                }
            }
            let host_for_block = host.clone();
            let addrs = tokio::task::spawn_blocking(move || -> Result<Vec<SocketAddr>, std::io::Error> {
                if !allow_private && is_disallowed_host_literal(&host_for_block) {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        format!("安全拦截：禁止访问本机、私网或保留地址 ({})", host_for_block),
                    ));
                }
                let mut out = Vec::new();
                for addr in (host_for_block.as_str(), 0).to_socket_addrs()? {
                    if !allow_private && is_disallowed_ip(addr.ip()) {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::PermissionDenied,
                            format!("安全拦截：目标域名解析到本机/私网/保留地址 ({})", host_for_block),
                        ));
                    }
                    out.push(addr);
                }
                if out.is_empty() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        format!("DNS_FAIL: Unable to resolve host \"{}\"", host_for_block),
                    ));
                }
                Ok(out)
            })
            .await
            .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())) as Box<dyn std::error::Error + Send + Sync>)?
            .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
            if DNS_CACHE.len() > 256 {
                DNS_CACHE.retain(|_, (ts, _)| ts.elapsed() < DNS_CACHE_TTL);
            }
            DNS_CACHE.insert(cache_key, (Instant::now(), addrs.clone()));
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchRequest {
    #[serde(default)]
    pub req_id: String,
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
    pub max_bytes: usize,
    #[serde(default)]
    pub max_redirects: Option<u8>,
    #[serde(default)]
    pub with_session: bool,
    #[serde(default)]
    pub strict_same_origin_redirect: bool,
    #[serde(default)]
    pub forbid_cross_origin_307_308: bool,
    #[serde(default)]
    pub allow_private_first_hop: bool,
    #[serde(default)]
    pub proxy_spec: String,
    #[serde(default)]
    pub batch_id: String,
    #[serde(default)]
    pub default_ua: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchResponse {
    pub status: u16,
    pub text: String,
    pub url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub content_type: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub retry_after: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub date: String,
    #[serde(skip_serializing_if = "is_false")]
    pub truncated: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub dns_fail: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub is_network_err: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub cancelled: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sse_incomplete: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub set_cookies: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub error: String,
}

fn is_false(v: &bool) -> bool { !*v }

impl HttpFetchResponse {
    fn err(msg: impl Into<String>, dns_fail: bool, is_network_err: bool, cancelled: bool) -> Self {
        Self {
            status: 0, text: String::new(), url: String::new(), content_type: String::new(),
            retry_after: String::new(), date: String::new(), truncated: false, dns_fail,
            is_network_err, cancelled, sse_incomplete: String::new(), set_cookies: Vec::new(),
            error: msg.into(),
        }
    }
}

pub fn get_or_build_client(proxy_spec: &str, allow_private: bool) -> Result<Client, String> {
    let clean_proxy = proxy_spec.trim();
    let cache_key = format!("{}|priv={}", clean_proxy, if allow_private { 1 } else { 0 });
    if let Some(existing) = CLIENT_POOL.get(&cache_key) {
        return Ok(existing.clone());
    }
    let mut builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(SafeDnsResolver { allow_private }))
        .pool_max_idle_per_host(24)
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(30))
        .tcp_nodelay(true)
        .connect_timeout(Duration::from_secs(12));
    if clean_proxy.eq_ignore_ascii_case("direct") || clean_proxy.is_empty() {
        builder = builder.no_proxy();
    } else {
        let proxy = Proxy::all(clean_proxy).map_err(|e| format!("代理配置无效 ({}): {}", clean_proxy, e))?;
        builder = builder.proxy(proxy);
    }
    let client = builder.build().map_err(|e| format!("Rust HTTP 客户端初始化失败: {}", e))?;
    if CLIENT_POOL.len() > 48 { CLIENT_POOL.clear(); }
    CLIENT_POOL.insert(cache_key, client.clone());
    Ok(client)
}

pub fn cancel_all_http() {
    HTTP_EPOCH.fetch_add(1, Ordering::SeqCst);
    let keys: Vec<String> = ACTIVE_HTTP.iter().map(|e| e.key().clone()).collect();
    for k in keys {
        if let Some((_, mut entry)) = ACTIVE_HTTP.remove(&k) {
            if let Some(tx) = entry.cancel_tx.take() { let _ = tx.send(()); }
        }
    }
}

pub fn cancel_http_batch(batch_id: &str) {
    if batch_id.is_empty() { return; }
    let keys: Vec<String> = ACTIVE_HTTP.iter().filter(|e| e.value().batch_id == batch_id).map(|e| e.key().clone()).collect();
    for k in keys {
        if let Some((_, mut entry)) = ACTIVE_HTTP.remove(&k) {
            if let Some(tx) = entry.cancel_tx.take() { let _ = tx.send(()); }
        }
    }
}

pub fn cancel_http_req(req_id: &str) {
    let want = req_id.trim();
    if want.is_empty() { return; }
    if let Some((_, mut entry)) = ACTIVE_HTTP.remove(want) {
        if let Some(tx) = entry.cancel_tx.take() { let _ = tx.send(()); }
    }
    let prefix = format!("{}#", want);
    let matched: Vec<String> = ACTIVE_HTTP.iter().filter(|e| e.key().starts_with(&prefix)).map(|e| e.key().clone()).collect();
    for k in matched {
        if let Some((_, mut entry)) = ACTIVE_HTTP.remove(&k) {
            if let Some(tx) = entry.cancel_tx.take() { let _ = tx.send(()); }
        }
    }
}

fn make_download_temp_path(dest_path: &str, token: u64) -> PathBuf {
    let dest = Path::new(dest_path);
    let fname = dest.file_name().and_then(|s| s.to_str()).unwrap_or("download");
    let tmp_name = format!(".{}.jzdl-{}.tmp", fname, token);
    match dest.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

fn atomic_replace_file(tmp: &Path, dest: &Path) -> std::io::Result<()> {
    if std::fs::rename(tmp, dest).is_ok() { return Ok(()); }
    std::fs::copy(tmp, dest)?;
    let _ = std::fs::remove_file(tmp);
    Ok(())
}

fn remove_active_http_if_token(key: &str, token: u64) {
    ACTIVE_HTTP.remove_if(key, |_, v| v.token == token);
}

pub(crate) fn classify_sse_complete_blocks(norm: &str) -> u8 {
    let mut flags: u8 = 0;
    for block in norm.split("\n\n") {
        let trimmed = block.trim();
        if trimmed.is_empty() { continue; }
        let mut data_lines = Vec::new();
        for line in trimmed.lines() {
            if let Some(rest) = line.strip_prefix("data:") { data_lines.push(rest.trim()); }
        }
        if data_lines.is_empty() { continue; }
        let joined = data_lines.join("\n");
        if joined == "[DONE]" { flags |= 2; break; }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&joined) {
            if let Some(err_v) = v.get("error") {
                if !err_v.is_null() && err_v != &serde_json::Value::Bool(false) { flags |= 8; break; }
            }
            if let Some(t) = v.get("type").and_then(|x| x.as_str()) {
                if matches!(t, "response.created" | "message_start") { flags |= 1; }
                if matches!(t, "response.completed" | "response.done" | "message_stop") { flags |= 4; break; }
            }
            if let Some(choices) = v.get("choices").and_then(|x| x.as_array()) {
                for ch in choices {
                    if let Some(fr) = ch.get("finish_reason").and_then(|x| x.as_str()) {
                        if !fr.trim().is_empty() { flags |= 4; break; }
                    }
                }
            }
        }
    }
    flags
}

fn is_dns_error_message(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("dns_fail") || low.contains("dns error") || low.contains("failed to lookup address")
        || low.contains("no such host") || low.contains("name or service not known") || low.contains("nodename nor servname")
}

pub async fn execute_http_fetch(req: HttpFetchRequest) -> HttpFetchResponse {
    if !is_http_or_https_url(&req.url) {
        return HttpFetchResponse::err("仅允许访问 http:// 或 https:// 地址", false, false, false);
    }
    let submit_epoch = HTTP_EPOCH.load(Ordering::SeqCst);
    let token = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let reg_key = if req.req_id.trim().is_empty() {
        format!("anon-{}", token)
    } else if ACTIVE_HTTP.contains_key(req.req_id.trim()) {
        format!("{}#{}", req.req_id.trim(), token)
    } else {
        req.req_id.trim().to_string()
    };
    ACTIVE_HTTP.insert(reg_key.clone(), ActiveHttp { token, batch_id: req.batch_id.clone(), cancel_tx: Some(cancel_tx) });
    if HTTP_EPOCH.load(Ordering::SeqCst) != submit_epoch {
        remove_active_http_if_token(&reg_key, token);
        return HttpFetchResponse::err("cancelled", false, false, true);
    }
    let fut = execute_http_fetch_inner(&req);
    let out = tokio::select! {
        _ = &mut cancel_rx => HttpFetchResponse::err("cancelled", false, false, true),
        res = fut => res,
    };
    remove_active_http_if_token(&reg_key, token);
    out
}

async fn execute_http_fetch_inner(req: &HttpFetchRequest) -> HttpFetchResponse {
    let mut cur_url = req.url.trim().to_string();
    let orig_origin = origin_of_url(&cur_url);
    let mut cur_method = if req.method.trim().is_empty() { "GET".to_string() } else { req.method.trim().to_ascii_uppercase() };
    let mut cur_body = req.body.clone();
    let eff_timeout = if req.timeout_ms == 0 { 15000 } else { req.timeout_ms.clamp(2000, 300000) };
    let max_body_bytes = if req.max_bytes == 0 { DEFAULT_MAX_HTTP_BODY_BYTES } else { req.max_bytes.min(HARD_CAP_HTTP_BODY_BYTES) };
    let max_redirects = match req.max_redirects { Some(v) => (v as usize).min(6), None => 4 };

    let mut all_set_cookies: Vec<String> = Vec::new();
    let mut last_resp: Option<reqwest::Response> = None;

    for hop in 0..=max_redirects {
        let parsed = match Url::parse(&cur_url) {
            Ok(u) => u,
            Err(e) => return HttpFetchResponse::err(format!("URL 无效: {}", e), false, false, false),
        };
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return HttpFetchResponse::err("安全拦截：URL 禁止包含凭据片段", false, false, false);
        }
        let host = parsed.host_str().unwrap_or("");
        let allow_lan = hop == 0 && req.allow_private_first_hop;
        if !allow_lan && is_disallowed_host_literal(host) {
            return HttpFetchResponse::err(format!("安全拦截：禁止访问本机、私网或保留地址 ({})", host), false, false, false);
        }
        let client = match get_or_build_client(&req.proxy_spec, allow_lan) {
            Ok(c) => c,
            Err(e) => return HttpFetchResponse::err(e, false, false, false),
        };
        let same_origin_hop = !orig_origin.is_empty() && orig_origin == origin_of_url(&cur_url);
        let method = Method::from_bytes(cur_method.as_bytes()).unwrap_or(Method::GET);
        let mut hmap = HeaderMap::new();
        let mut has_ua = false;
        let mut has_origin = false;
        let mut has_referer = false;
        for (k, v) in &req.headers {
            let kl = k.to_ascii_lowercase();
            if kl == "x-muse-batch-id" { continue; }
            if !same_origin_hop && is_sensitive_header_name(&kl) { continue; }
            if kl == "user-agent" { has_ua = true; }
            else if kl == "origin" { has_origin = true; }
            else if kl == "referer" { has_referer = true; }
            if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                hmap.insert(hn, hv);
            }
        }
        if req.with_session && same_origin_hop && cur_method != "GET" && cur_method != "HEAD" {
            if !has_origin { if let Ok(hv) = HeaderValue::from_str(&orig_origin) { hmap.insert(HeaderName::from_static("origin"), hv); } }
            if !has_referer { if let Ok(hv) = HeaderValue::from_str(&format!("{}/", orig_origin)) { hmap.insert(HeaderName::from_static("referer"), hv); } }
        }
        if !has_ua && !req.default_ua.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&req.default_ua) { hmap.insert(HeaderName::from_static("user-agent"), hv); }
        }
        let mut builder = client.request(method, &cur_url).headers(hmap).timeout(Duration::from_millis(eff_timeout));
        if let Some(ref b) = cur_body {
            if !b.is_empty() && cur_method != "GET" && cur_method != "HEAD" { builder = builder.body(b.clone()); }
        } else if cur_method == "POST" {
            builder = builder.body(String::new());
        }
        let resp = match builder.send().await {
            Ok(r) => r,
            Err(e) => {
                let msg = e.to_string();
                let is_net = e.is_connect() || e.is_timeout() || e.is_request();
                return HttpFetchResponse::err(msg.clone(), is_dns_error_message(&msg), is_net, false);
            }
        };
        if req.with_session && same_origin_hop {
            for sc in resp.headers().get_all(reqwest::header::SET_COOKIE) {
                if let Ok(s) = sc.to_str() { all_set_cookies.push(s.to_string()); }
            }
        }
        let st = resp.status().as_u16();
        if hop < max_redirects && matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc_str) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc_str.is_empty() {
                    let next_url = match parsed.join(&loc_str) {
                        Ok(u) => u.to_string(),
                        Err(e) => return HttpFetchResponse::err(format!("重定向地址无效: {}", e), false, false, false),
                    };
                    if !is_http_or_https_url(&next_url) { return HttpFetchResponse::err("已拦截非法重定向协议", false, false, false); }
                    if is_https_downgrade(&cur_url, &next_url) { return HttpFetchResponse::err("安全拦截：禁止 HTTPS 降级重定向至 HTTP", false, false, false); }
                    let next_same = !orig_origin.is_empty() && orig_origin == origin_of_url(&next_url);
                    if (req.with_session || req.strict_same_origin_redirect) && !next_same {
                        return HttpFetchResponse::err(format!("已拦截跨源重定向 ({})", origin_of_url(&next_url)), false, false, false);
                    }
                    if req.forbid_cross_origin_307_308 && !next_same && matches!(st, 307 | 308) {
                        return HttpFetchResponse::err("安全拦截：禁止跨源 307/308 转发请求体", false, false, false);
                    }
                    cur_url = next_url;
                    if st == 303 || ((st == 301 || st == 302) && cur_method == "POST") { cur_method = "GET".to_string(); cur_body = None; }
                    continue;
                }
            }
        }
        last_resp = Some(resp);
        break;
    }

    let resp = match last_resp { Some(r) => r, None => return HttpFetchResponse::err("重定向次数过多", false, false, false) };
    let status = resp.status().as_u16();
    let date = resp.headers().get(reqwest::header::DATE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let content_type_raw = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let retry_after = resp.headers().get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()).unwrap_or_default();
    let is_sse = (200..300).contains(&status) && content_type_raw.to_ascii_lowercase().contains("text/event-stream");

    let mut buf: Vec<u8> = Vec::with_capacity(if is_sse { 4096 } else { 16384 });
    let mut truncated = false;
    let mut sse_incomplete = String::new();
    let mut sse_flags: u8 = 0;
    let mut sse_byte_cap_hit = false;
    let mut last_scan_len: usize = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        match chunk_res {
            Ok(chunk) => {
                if buf.len() + chunk.len() > max_body_bytes {
                    let take = max_body_bytes.saturating_sub(buf.len());
                    buf.extend_from_slice(&chunk[..take]);
                    truncated = true;
                    break;
                }
                buf.extend_from_slice(&chunk);
                if is_sse {
                    if chunk.contains(&b'\n') && (buf.len() < 8192 || buf.len() - last_scan_len >= 4096) {
                        let scan_from = last_scan_len.saturating_sub(512);
                        let slice_s = String::from_utf8_lossy(&buf[scan_from..]).replace("\r\n", "\n").replace('\r', "\n");
                        sse_flags |= classify_sse_complete_blocks(&slice_s);
                        last_scan_len = buf.len();
                        if (sse_flags & (2 | 4 | 8)) != 0 { break; }
                    }
                    if buf.len() >= MAX_SSE_BODY_BYTES { sse_byte_cap_hit = true; break; }
                }
            }
            Err(e) => {
                if is_sse && !buf.is_empty() {
                    sse_incomplete = if e.is_timeout() { "timeout".to_string() } else { "eof_error".to_string() };
                    break;
                }
                let msg = e.to_string();
                let is_net = e.is_timeout() || e.is_connect() || e.is_body();
                return HttpFetchResponse::err(msg.clone(), is_dns_error_message(&msg), is_net, false);
            }
        }
    }

    let text = String::from_utf8_lossy(&buf).into_owned();
    if is_sse && sse_incomplete.is_empty() {
        let mut final_norm = text.replace("\r\n", "\n").replace('\r', "\n");
        if !final_norm.ends_with("\n\n") { final_norm.push_str("\n\n"); }
        sse_flags |= classify_sse_complete_blocks(&final_norm);
        if (sse_flags & (2 | 4 | 8)) == 0 {
            if sse_byte_cap_hit { sse_incomplete = "byte_limit".to_string(); }
            else if (sse_flags & 1) != 0 { sse_incomplete = "created_only".to_string(); }
            else if text.trim().is_empty() { sse_incomplete = "empty_stream".to_string(); }
        }
    }

    HttpFetchResponse {
        status, text, url: cur_url, content_type: content_type_raw, retry_after, date, truncated,
        dns_fail: false, is_network_err: false, cancelled: false, sse_incomplete,
        set_cookies: all_set_cookies, error: String::new(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadToFileRequest {
    #[serde(default)]
    pub req_id: String,
    pub url: String,
    pub dest_path: String,
    #[serde(default)]
    pub ua: String,
    #[serde(default)]
    pub referer: String,
    #[serde(default)]
    pub max_bytes: u64,
    #[serde(default)]
    pub timeout_ms: u64,
    #[serde(default)]
    pub expected_sha256: String,
    #[serde(default)]
    pub proxy_spec: String,
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut s, "{:02x}", b);
    }
    s
}

pub async fn execute_download_to_file(req: DownloadToFileRequest) -> String {
    if !is_http_or_https_url(&req.url) {
        return serde_json::json!({"ok": false, "httpStatus": 0, "error": "仅支持 http/https 下载链接"}).to_string();
    }
    let token = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let reg_key = if req.req_id.trim().is_empty() { format!("dl-{}", token) } else { format!("{}#{}", req.req_id.trim(), token) };
    ACTIVE_HTTP.insert(reg_key.clone(), ActiveHttp { token, batch_id: String::new(), cancel_tx: Some(cancel_tx) });
    let tmp_path = make_download_temp_path(&req.dest_path, token);
    let fut = execute_download_to_file_inner(&req, &tmp_path);
    let out = tokio::select! {
        _ = &mut cancel_rx => {
            let _ = std::fs::remove_file(&tmp_path);
            serde_json::json!({"ok": false, "httpStatus": 0, "cancelled": true, "error": "cancelled"}).to_string()
        }
        res = fut => res,
    };
    remove_active_http_if_token(&reg_key, token);
    out
}

async fn execute_download_to_file_inner(req: &DownloadToFileRequest, tmp_path: &Path) -> String {
    let client = match get_or_build_client(&req.proxy_spec, false) {
        Ok(c) => c,
        Err(e) => return serde_json::json!({"ok": false, "httpStatus": 0, "error": e}).to_string(),
    };
    let max_bytes = if req.max_bytes == 0 { 32 * 1024 * 1024 } else { req.max_bytes.min(128 * 1024 * 1024) };
    let idle_timeout = Duration::from_millis(if req.timeout_ms == 0 { 30000 } else { req.timeout_ms.clamp(5000, 300000) });
    let mut cur_url = req.url.trim().to_string();
    let init_orig = origin_of_url(&cur_url);
    let mut final_resp: Option<reqwest::Response> = None;

    for _hop in 0..5 {
        let parsed = match Url::parse(&cur_url) {
            Ok(u) => u,
            Err(e) => return serde_json::json!({"ok": false, "httpStatus": 0, "error": format!("URL 无效: {}", e)}).to_string(),
        };
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return serde_json::json!({"ok": false, "httpStatus": 0, "error": "安全拦截：URL 禁止包含凭据片段"}).to_string();
        }
        let host = parsed.host_str().unwrap_or("");
        if is_disallowed_host_literal(host) {
            return serde_json::json!({"ok": false, "httpStatus": 0, "error": format!("安全拦截：禁止访问保留地址 ({})", host)}).to_string();
        }
        let mut hmap = HeaderMap::new();
        if !req.ua.trim().is_empty() { if let Ok(hv) = HeaderValue::from_str(req.ua.trim()) { hmap.insert(HeaderName::from_static("user-agent"), hv); } }
        if !req.referer.trim().is_empty() && init_orig == origin_of_url(&cur_url) { if let Ok(hv) = HeaderValue::from_str(req.referer.trim()) { hmap.insert(HeaderName::from_static("referer"), hv); } }
        let resp = match tokio::time::timeout(idle_timeout, client.get(&cur_url).headers(hmap).send()).await {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => return serde_json::json!({"ok": false, "httpStatus": 0, "error": e.to_string()}).to_string(),
            Err(_) => return serde_json::json!({"ok": false, "httpStatus": 0, "error": "下载建连超时"}).to_string(),
        };
        let st = resp.status().as_u16();
        if (300..400).contains(&st) {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc.is_empty() {
                    let next = match parsed.join(&loc) {
                        Ok(u) => u.to_string(),
                        Err(e) => return serde_json::json!({"ok": false, "httpStatus": st, "error": format!("重定向无效: {}", e)}).to_string(),
                    };
                    if !is_http_or_https_url(&next) { return serde_json::json!({"ok": false, "httpStatus": st, "error": "重定向目标协议不受支持"}).to_string(); }
                    if is_https_downgrade(&cur_url, &next) { return serde_json::json!({"ok": false, "httpStatus": st, "error": "安全拦截：禁止 HTTPS 降级重定向"}).to_string(); }
                    cur_url = next;
                    continue;
                }
            }
            return serde_json::json!({"ok": false, "httpStatus": st, "error": "重定向地址为空"}).to_string();
        }
        if !(200..300).contains(&st) { return serde_json::json!({"ok": false, "httpStatus": st, "error": format!("HTTP {}", st)}).to_string(); }
        final_resp = Some(resp);
        break;
    }

    let resp = match final_resp { Some(r) => r, None => return serde_json::json!({"ok": false, "httpStatus": 0, "error": "重定向次数过多"}).to_string() };
    let status = resp.status().as_u16();
    let mime = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_string();
    let mut out_f = match File::create(tmp_path) {
        Ok(f) => f,
        Err(e) => return serde_json::json!({"ok": false, "httpStatus": status, "error": format!("创建下载缓存失败: {}", e)}).to_string(),
    };
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut stream = resp.bytes_stream();
    loop {
        let next_item = match tokio::time::timeout(idle_timeout, stream.next()).await {
            Ok(it) => it,
            Err(_) => { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": "下载读取超时"}).to_string(); }
        };
        match next_item {
            Some(Ok(chunk)) => {
                total += chunk.len() as u64;
                if total > max_bytes { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": "下载文件超过安全体积上限"}).to_string(); }
                hasher.update(&chunk);
                if let Err(e) = out_f.write_all(&chunk) { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": format!("写入下载文件失败: {}", e)}).to_string(); }
            }
            Some(Err(e)) => { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": e.to_string()}).to_string(); }
            None => break,
        }
    }
    if let Err(e) = out_f.flush() { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": format!("刷盘失败: {}", e)}).to_string(); }
    drop(out_f);
    let actual_sha = hex_lower(&hasher.finalize());
    let exp = req.expected_sha256.trim().to_ascii_lowercase();
    if !exp.is_empty() && exp != actual_sha { let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": "SHA-256 校验不匹配"}).to_string(); }
    if let Err(e) = atomic_replace_file(tmp_path, Path::new(&req.dest_path)) { let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": format!("落盘目标文件失败: {}", e)}).to_string(); }
    serde_json::json!({"ok": true, "httpStatus": status, "finalUrl": cur_url, "mime": mime, "bytes": total, "sha256": actual_sha}).to_string()
}

struct ActiveApkDl {
    token: u64,
    cancelled: Arc<AtomicBool>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

static ACTIVE_APK_DLS: Lazy<DashMap<String, ActiveApkDl>> = Lazy::new(DashMap::new);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkDownloadRequest {
    pub dl_id: String,
    pub url: String,
    pub dest_path: String,
    #[serde(default)]
    pub ua: String,
    #[serde(default)]
    pub max_bytes: u64,
    #[serde(default)]
    pub proxy_spec: String,
}

pub fn cancel_apk_download(dl_id: &str) {
    if dl_id.is_empty() {
        let keys: Vec<String> = ACTIVE_APK_DLS.iter().map(|e| e.key().clone()).collect();
        for k in keys {
            if let Some((_, mut h)) = ACTIVE_APK_DLS.remove(&k) {
                h.cancelled.store(true, Ordering::SeqCst);
                if let Some(tx) = h.cancel_tx.take() { let _ = tx.send(()); }
            }
        }
        return;
    }
    if let Some((_, mut h)) = ACTIVE_APK_DLS.remove(dl_id) {
        h.cancelled.store(true, Ordering::SeqCst);
        if let Some(tx) = h.cancel_tx.take() { let _ = tx.send(()); }
    }
}

pub async fn execute_apk_download_with_progress<F>(req: ApkDownloadRequest, emit: F) -> String
where
    F: Fn(String),
{
    let dl_id = if req.dl_id.is_empty() { "apk-dl".to_string() } else { req.dl_id.clone() };
    cancel_apk_download(&dl_id);
    let token = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    let cancelled = Arc::new(AtomicBool::new(false));
    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    ACTIVE_APK_DLS.insert(dl_id.clone(), ActiveApkDl { token, cancelled: cancelled.clone(), cancel_tx: Some(cancel_tx) });
    let tmp_path = make_download_temp_path(&req.dest_path, token);
    let fut = execute_apk_download_inner(&req, &tmp_path, &cancelled, &emit);
    let res = tokio::select! {
        _ = &mut cancel_rx => {
            let _ = std::fs::remove_file(&tmp_path);
            serde_json::json!({"ok": false, "cancelled": true, "error": "cancelled"}).to_string()
        }
        out = fut => out,
    };
    ACTIVE_APK_DLS.remove_if(&dl_id, |_, v| v.token == token);
    res
}

async fn execute_apk_download_inner<F>(req: &ApkDownloadRequest, tmp_path: &Path, cancelled: &AtomicBool, emit: &F) -> String
where
    F: Fn(String),
{
    let client = match get_or_build_client(&req.proxy_spec, false) {
        Ok(c) => c,
        Err(e) => return serde_json::json!({"ok": false, "error": e}).to_string(),
    };
    let max_bytes = if req.max_bytes == 0 { 64 * 1024 * 1024 } else { req.max_bytes.min(128 * 1024 * 1024) };
    let idle_timeout = Duration::from_secs(45);
    let mut cur_url = req.url.trim().to_string();
    let mut final_resp: Option<reqwest::Response> = None;

    for _hop in 0..6 {
        if cancelled.load(Ordering::SeqCst) { return serde_json::json!({"ok": false, "cancelled": true, "error": "cancelled"}).to_string(); }
        let parsed = match Url::parse(&cur_url) {
            Ok(u) => u,
            Err(e) => return serde_json::json!({"ok": false, "error": format!("下载地址无效: {}", e)}).to_string(),
        };
        if !parsed.scheme().eq_ignore_ascii_case("https") { return serde_json::json!({"ok": false, "error": "重定向地址不安全（仅支持 HTTPS）"}).to_string(); }
        if !parsed.username().is_empty() || parsed.password().is_some() { return serde_json::json!({"ok": false, "error": "安全拦截：下载地址禁止包含凭据片段"}).to_string(); }
        let host = parsed.host_str().unwrap_or("");
        if is_disallowed_host_literal(host) { return serde_json::json!({"ok": false, "error": format!("安全拦截：禁止访问保留地址 ({})", host)}).to_string(); }
        let mut hmap = HeaderMap::new();
        if let Ok(hv) = HeaderValue::from_str("application/octet-stream, application/vnd.android.package-archive, */*") { hmap.insert(HeaderName::from_static("accept"), hv); }
        if !req.ua.trim().is_empty() { if let Ok(hv) = HeaderValue::from_str(req.ua.trim()) { hmap.insert(HeaderName::from_static("user-agent"), hv); } }
        let resp = match tokio::time::timeout(idle_timeout, client.get(&cur_url).headers(hmap).send()).await {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => return serde_json::json!({"ok": false, "error": e.to_string()}).to_string(),
            Err(_) => return serde_json::json!({"ok": false, "error": "更新包建连超时"}).to_string(),
        };
        let st = resp.status().as_u16();
        if matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc.is_empty() {
                    cur_url = match parsed.join(&loc) {
                        Ok(u) => u.to_string(),
                        Err(e) => return serde_json::json!({"ok": false, "error": format!("下载重定向无效: {}", e)}).to_string(),
                    };
                    continue;
                }
            }
            return serde_json::json!({"ok": false, "error": "下载重定向缺少目标地址"}).to_string();
        }
        if !(200..300).contains(&st) { return serde_json::json!({"ok": false, "httpStatus": st, "error": format!("下载失败 (HTTP {})", st)}).to_string(); }
        final_resp = Some(resp);
        break;
    }

    let resp = match final_resp { Some(r) => r, None => return serde_json::json!({"ok": false, "error": "下载重定向次数过多"}).to_string() };
    let total_len = resp.content_length().unwrap_or(0);
    if total_len > max_bytes { return serde_json::json!({"ok": false, "error": "安装包体积超过安全上限 (64MB)"}).to_string(); }
    let mut out_f = match File::create(tmp_path) {
        Ok(f) => f,
        Err(e) => return serde_json::json!({"ok": false, "error": format!("无法创建临时安装包: {}", e)}).to_string(),
    };
    let mut hasher = Sha256::new();
    let mut loaded: u64 = 0;
    let started = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut stream = resp.bytes_stream();

    loop {
        if cancelled.load(Ordering::SeqCst) { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "cancelled": true, "error": "cancelled"}).to_string(); }
        let next_item = match tokio::time::timeout(idle_timeout, stream.next()).await {
            Ok(it) => it,
            Err(_) => { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": "安装包下载读取超时（45秒无数据）"}).to_string(); }
        };
        match next_item {
            Some(Ok(chunk)) => {
                loaded += chunk.len() as u64;
                if loaded > max_bytes { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": "安装包体积超过安全上限 (64MB)"}).to_string(); }
                if let Err(e) = out_f.write_all(&chunk) { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": format!("写入安装包失败: {}", e)}).to_string(); }
                hasher.update(&chunk);
                if last_emit.elapsed() >= Duration::from_millis(180) {
                    last_emit = Instant::now();
                    let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
                    let speed_bps = (loaded.saturating_mul(1000)) / elapsed_ms;
                    let pct = if total_len > 0 { ((loaded.saturating_mul(100)) / total_len).min(99) } else { 0 };
                    emit(serde_json::json!({"phase": "downloading", "loaded": loaded, "total": total_len, "pct": pct, "speedBps": speed_bps}).to_string());
                }
            }
            Some(Err(e)) => { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": e.to_string()}).to_string(); }
            None => break,
        }
    }
    if let Err(e) = out_f.flush() { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": format!("安装包刷盘失败: {}", e)}).to_string(); }
    drop(out_f);
    if let Err(e) = atomic_replace_file(tmp_path, Path::new(&req.dest_path)) { let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": format!("安装包落盘失败: {}", e)}).to_string(); }
    let actual_sha = hex_lower(&hasher.finalize());
    serde_json::json!({"ok": true, "sha256": actual_sha, "bytes": loaded}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_classify_sse_handles_null_error_and_empty_finish_reason() {
        let null_err = "data: {\"id\":\"1\",\"error\":null,\"choices\":[{\"finish_reason\":\"\"}]}\n\n";
        assert_eq!(classify_sse_complete_blocks(null_err), 0);
        let real_err = "data: {\"error\":{\"message\":\"rate limit\"}}\n\n";
        assert_eq!(classify_sse_complete_blocks(real_err) & 8, 8);
        let done = "data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\n";
        assert_eq!(classify_sse_complete_blocks(done) & 4, 4);
    }

    #[test]
    fn test_unique_req_id_and_ssrf_blocks() {
        assert_ne!(next_req_id("search"), next_req_id("search"));
        let rt = crate::try_runtime().unwrap();
        let r1 = rt.block_on(execute_http_fetch(HttpFetchRequest {
            req_id: String::new(), url: "http://127.0.0.1:8080/secret".to_string(),
            method: "GET".to_string(), headers: BTreeMap::new(), body: None, timeout_ms: 3000,
            max_bytes: 1024, max_redirects: Some(0), with_session: false, strict_same_origin_redirect: false,
            forbid_cross_origin_307_308: false, allow_private_first_hop: false, proxy_spec: "direct".to_string(),
            batch_id: String::new(), default_ua: String::new(),
        }));
        assert!(r1.error.contains("安全拦截"));
    }

    #[test]
    fn test_http_rejects_userinfo_and_apk_cancel_is_safe() {
        let rt = crate::try_runtime().unwrap();
        let r2 = rt.block_on(execute_http_fetch(HttpFetchRequest {
            req_id: String::new(), url: "https://user:pass@example.com/api".to_string(),
            method: "GET".to_string(), headers: BTreeMap::new(), body: None, timeout_ms: 3000,
            max_bytes: 1024, max_redirects: Some(0), with_session: false, strict_same_origin_redirect: false,
            forbid_cross_origin_307_308: false, allow_private_first_hop: false, proxy_spec: "direct".to_string(),
            batch_id: String::new(), default_ua: String::new(),
        }));
        assert!(r2.error.contains("凭据"));
        cancel_apk_download("nonexistent-apk-dl");
    }

    #[test]
    fn test_cancel_http_req_matches_token_suffixed_download_key() {
        let (tx, mut rx) = oneshot::channel::<()>();
        ACTIVE_HTTP.insert("audit-dl#999".to_string(), ActiveHttp { token: 999, batch_id: String::new(), cancel_tx: Some(tx) });
        cancel_http_req("audit-dl");
        assert!(rx.try_recv().is_ok());
        assert!(!ACTIVE_HTTP.contains_key("audit-dl#999"));
    }

    #[test]
    fn test_make_download_temp_path_isolated_from_dest() {
        let dest = "/tmp/existing_target.bin";
        let tmp = make_download_temp_path(dest, 42);
        assert_ne!(tmp.to_string_lossy(), dest);
        assert!(tmp.to_string_lossy().contains(".existing_target.bin.jzdl-42.tmp"));
    }
}
