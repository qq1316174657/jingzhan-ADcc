use crate::security::{
    is_disallowed_host_literal, is_disallowed_ip, is_http_or_https_url, is_https_downgrade,
    is_sensitive_header_name, origin_of_url, stationpack_host_allowed,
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

pub fn next_req_id(prefix: &str) -> String {
    let seq = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}", prefix, seq)
}

struct SafeDnsResolver {
    allow_private: bool,
    proxy_host: Option<String>,
}

/// 过滤解析结果：剔除私网/保留地址后用其余地址连接，全部被剔才算
/// 拦截。此前任一地址被拦就整单失败——手机 DNS 常同时回 A 假 IP
/// （198.18 放行）+ AAAA ULA/NAT64/CGNAT（被拦），整单误杀；
/// 站点请求因 allowPrivate 放行不受影响，非站点域名（分享接口）
/// 全挂。过滤后仍绝不连接被拦地址，SSRF 口径不变。
/// 返回 (保留地址, 被剔数量)。
fn filter_resolved_addrs(addrs: Vec<SocketAddr>, allow_private: bool) -> (Vec<SocketAddr>, usize) {
    if allow_private {
        return (addrs, 0);
    }
    let mut kept = Vec::new();
    let mut blocked = 0usize;
    for addr in addrs {
        if is_disallowed_ip(addr.ip()) {
            blocked += 1;
        } else {
            kept.push(addr);
        }
    }
    (kept, blocked)
}

static DNS_SEM: std::sync::OnceLock<Arc<tokio::sync::Semaphore>> = std::sync::OnceLock::new();
const DNS_DEADLINE: Duration = Duration::from_secs(8); // R34

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let allow_private = self.allow_private
            || self.proxy_host.as_deref().map(|ph| ph.eq_ignore_ascii_case(&host)).unwrap_or(false);
        Box::pin(async move {
            // R34: bound concurrent blocking DNS (8 of 16 blocking threads)
            // and deadline the whole resolve; a hung resolver releases its
            // async waiter + semaphore slot instead of starving spawn_blocking.
            let sem = DNS_SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(8))).clone();
            let permit = tokio::time::timeout(DNS_DEADLINE, sem.acquire_owned()).await
                .map_err(|_| Box::new(std::io::Error::new(std::io::ErrorKind::TimedOut,
                    "DNS_FAIL: resolve deadline exceeded (queue)")) as Box<dyn std::error::Error + Send + Sync>)?
                .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())) as Box<dyn std::error::Error + Send + Sync>)?;
            let join = tokio::task::spawn_blocking(move || -> Result<Vec<SocketAddr>, std::io::Error> {
                if !allow_private && is_disallowed_host_literal(&host) {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        format!("安全拦截：禁止访问本机、私网或保留地址 ({})", host),
                    ));
                }
                let resolved: Vec<SocketAddr> = (host.as_str(), 0).to_socket_addrs()?.collect();
                let (out, blocked) = filter_resolved_addrs(resolved, allow_private);
                if out.is_empty() {
                    if blocked > 0 {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::PermissionDenied,
                            format!("安全拦截：目标域名解析到本机/私网/保留地址 ({})", host),
                        ));
                    }
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        format!("DNS_FAIL: Unable to resolve host \"{}\"", host),
                    ));
                }
                Ok(out)
            });
            let addrs = match tokio::time::timeout(DNS_DEADLINE, join).await {
                Ok(joined) => joined
                    .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())) as Box<dyn std::error::Error + Send + Sync>)?
                    .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?,
                Err(_) => return Err(Box::new(std::io::Error::new(std::io::ErrorKind::TimedOut,
                    "DNS_FAIL: resolve deadline exceeded")) as Box<dyn std::error::Error + Send + Sync>),
            };
            drop(permit);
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
    /// Phase2 站型包规格（JS 发占位符+规格，真值 stationpack_auth 由
    /// Java 按 acctKey 读 vault 注入，永不经 JS）。
    #[serde(default)]
    pub stationpack: Option<crate::stationpack::StationpackSpec>,
    #[serde(default)]
    pub stationpack_auth: BTreeMap<String, String>,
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
    fn err_cookies(msg: impl Into<String>, dns_fail: bool, is_network_err: bool, set_cookies: Vec<String>) -> Self {
        // R01: Set-Cookie already received must survive error/timeout paths.
        let mut r = Self::err(msg, dns_fail, is_network_err, false);
        r.set_cookies = set_cookies;
        r
    }
    fn err(msg: impl Into<String>, dns_fail: bool, is_network_err: bool, cancelled: bool) -> Self {
        Self {
            status: 0, text: String::new(), url: String::new(), content_type: String::new(),
            retry_after: String::new(), date: String::new(), truncated: false, dns_fail,
            is_network_err, cancelled, sse_incomplete: String::new(), set_cookies: Vec::new(),
            error: msg.into(),
        }
    }
}

pub fn reset_http_client_pool() -> usize {
    let count = CLIENT_POOL.len();
    CLIENT_POOL.clear();
    count
}

pub fn get_or_build_client(proxy_spec: &str, allow_private: bool) -> Result<Client, String> {
    get_or_build_client_with_timeout(proxy_spec, allow_private, 0)
}

pub fn get_or_build_client_with_timeout(proxy_spec: &str, allow_private: bool, connect_timeout_sec: u64) -> Result<Client, String> {
    let clean_proxy = proxy_spec.trim();
    let eff_ct = if connect_timeout_sec == 0 { 8 } else { connect_timeout_sec.clamp(2, 120) };
    let cache_key = {
        let mut h = Sha256::new(); h.update(clean_proxy.as_bytes());
        format!("{:x}|priv={}|ct={}", h.finalize(), if allow_private { 1 } else { 0 }, eff_ct)
    };
    if let Some(existing) = CLIENT_POOL.get(&cache_key) {
        return Ok(existing.clone());
    }
    let proxy_host = if clean_proxy.eq_ignore_ascii_case("direct") || clean_proxy.is_empty() {
        None
    } else {
        reqwest::Url::parse(clean_proxy)
            .ok()
            .and_then(|u| u.host_str().map(|s| s.trim_matches(|c| c == '[' || c == ']').to_string()))
    };
    let mut builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(SafeDnsResolver { allow_private, proxy_host }))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(8)
        .pool_idle_timeout(Duration::from_secs(20))
        .tcp_keepalive(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(eff_ct));
    if clean_proxy.eq_ignore_ascii_case("direct") || clean_proxy.is_empty() {
        builder = builder.no_proxy();
    } else {
        let proxy = Proxy::all(clean_proxy).map_err(|_| "代理配置无效（规格已脱敏）".to_string())?;
        builder = builder.proxy(proxy);
    }
    let client = builder.build().map_err(|e| format!("Rust HTTP 客户端初始化失败: {}", e))?;
    if CLIENT_POOL.len() > 48 { CLIENT_POOL.clear(); }
    CLIENT_POOL.insert(cache_key, client.clone());
    Ok(client)
}

/// When an HTTP/HTTPS/SOCKS5h proxy is configured, reqwest delegates target DNS resolution
/// to the proxy without calling SafeDnsResolver for the target host. Pre-resolve locally and
/// reject any non-fake private/loopback/metadata IP answers to close proxy-mode SSRF across
/// http_fetch, downloads, SSE, WebDAV, and gateway forwarding.
pub(crate) async fn check_proxy_dns_ssrf(proxy_spec: &str, parsed: &Url, allow_private: bool) -> Result<(), String> {
    let uses_proxy = !proxy_spec.trim().is_empty() && !proxy_spec.trim().eq_ignore_ascii_case("direct");
    let host = parsed.host_str().unwrap_or("");
    if !allow_private && uses_proxy && !host.is_empty() && host.parse::<std::net::IpAddr>().is_err() {
        let port = parsed.port_or_known_default().unwrap_or(443);
        match tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host((host, port))).await {
            Ok(Ok(addrs)) => {
                let list: Vec<std::net::SocketAddr> = addrs.collect();
                // FB-01: 代理模式下 fail-closed：空解析或命中任一私网/回环/元数据地址均拦截（Clash Fake-IP 已在 is_disallowed_ip 放行）
                if list.is_empty() {
                    return Err(format!("安全拦截：代理模式下域名 {} DNS 解析结果为空，已按 fail-closed 拦截", host));
                }
                if list.iter().any(|sa| is_disallowed_ip(sa.ip())) {
                    return Err(format!("安全拦截：代理模式下域名 {} 解析包含本机/私网/保留地址，已拦截", host));
                }
            }
            Ok(Err(_)) | Err(_) => {
                return Err(format!("安全拦截：代理模式下域名 {} 本地 DNS 预检失败或超时，已按 fail-closed 拦截", host));
            }
        }
    }
    Ok(())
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

/// 原子替换：rename 前 sync_all 刷盘，只 rename 不 copy 回退——copy 会
/// 先截断 dest 再慢慢写，崩溃/断电留半成品且非原子；rename 失败如实
/// 报错、tmp 保留，dest 原文件不动。tmp 与 dest 同目录（make_download_
/// temp_path 保证），rename 不跨文件系统。
fn atomic_replace_file(tmp: &Path, dest: &Path) -> std::io::Result<()> {
    {
        let f = std::fs::OpenOptions::new().write(true).open(tmp)?;
        f.sync_all()?;
    }
    std::fs::rename(tmp, dest)?;
    // 目录项落盘（best-effort：部分平台/文件系统不支持目录 sync）
    if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(dir) = File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}

/// content_length 与实收字节核对。无 content_length（chunked）不核；
/// 带 content-encoding（gzip 等）时 header 是压缩后长度、实收为解压后，
/// 不可比，跳过。identity/无编码时不一致 = 截断/多收，报错不落盘。
fn verify_content_length(expected: Option<u64>, content_encoding: Option<&str>, actual: u64) -> Result<(), String> {
    let Some(exp) = expected else { return Ok(()) };
    if let Some(enc) = content_encoding {
        let enc = enc.trim().to_ascii_lowercase();
        if !enc.is_empty() && enc != "identity" { return Ok(()); }
    }
    if exp != actual {
        return Err(format!("下载字节数与 Content-Length 不符（声明 {}，实收 {}），疑似截断", exp, actual));
    }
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
    // R01: shared cookie sink so cancel path also returns received Set-Cookie.
    let cookie_sink = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let fut = execute_http_fetch_inner(&req, cookie_sink.clone());
    let out = tokio::select! {
        _ = &mut cancel_rx => {
            let sc = cookie_sink.lock().map(|g| g.clone()).unwrap_or_default();
            let mut r = HttpFetchResponse::err_cookies("cancelled", false, false, sc);
            r.cancelled = true;
            r
        },
        res = fut => res,
    };
    remove_active_http_if_token(&reg_key, token);
    let mut out = out;
    if req.stationpack.is_some() && !req.stationpack_auth.is_empty() {
        out.text = crate::stationpack::redact_text(&out.text, &req.stationpack_auth);
        out.error = crate::stationpack::redact_text(&out.error, &req.stationpack_auth);
    }
    out
}

async fn execute_http_fetch_inner(req: &HttpFetchRequest, cookie_sink: Arc<std::sync::Mutex<Vec<String>>>) -> HttpFetchResponse {
    let mut cur_url = req.url.trim().to_string();
    let orig_origin = origin_of_url(&cur_url);
    let mut cur_method = if req.method.trim().is_empty() { "GET".to_string() } else { req.method.trim().to_ascii_uppercase() };
    let mut cur_body = req.body.clone();
    let eff_timeout = if req.timeout_ms == 0 { 15000 } else { req.timeout_ms.clamp(1, 300000) };
    /* 批一真机形状: timeout 是全程预算, 不是每跳预算。此前每跳
       builder.timeout(eff_timeout) 重置, 4 跳重定向最长 5 倍超时,
       JS 守卫先超时报失败、原生还在跑, 重试与原请求并发双扣。
       现定全程 deadline, 每跳只给剩余时间。 */
    let deadline = Instant::now() + Duration::from_millis(eff_timeout);
    let max_body_bytes = if req.max_bytes == 0 { DEFAULT_MAX_HTTP_BODY_BYTES } else { req.max_bytes.min(HARD_CAP_HTTP_BODY_BYTES) };
    let max_redirects = match req.max_redirects { Some(v) => (v as usize).min(6), None => 4 };
    // 站型包白名单（铁律 1）：JS 经合成头 X-Mirror-Stationpack-Allow 声明
    // match.domains，Rust 逐跳（含重定向）强制，越界报错留信号不静默；
    // 合成头本身剥离，绝不发往站点。
    let stationpack_allow: Vec<String> = if let Some(spec) = &req.stationpack {
        spec.allow.clone()
    } else {
        req.headers.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("x-mirror-stationpack-allow"))
            .map(|(_, v)| v.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect())
            .unwrap_or_default()
    };
    // Phase2 Rust 代注：占位符在此替换，缺值/CRLF/带凭据非本站源 fail-closed。
    let (eff_headers, sp_injected, sp_carries_auth) = if let Some(spec) = &req.stationpack {
        match crate::stationpack::prepare_request(spec, &cur_url, &req.headers, &req.body, &req.stationpack_auth) {
            Ok(prep) => {
                cur_body = prep.body.clone();
                (prep.headers, prep.injected_headers, prep.carries_auth)
            }
            Err(e) => return HttpFetchResponse::err(
                crate::stationpack::redact_text(&e, &req.stationpack_auth), false, false, false),
        }
    } else {
        (req.headers.clone(), Vec::new(), false)
    };

    // detect 真匿名：关 cookie jar 合并/收集，不回存 Set-Cookie。
    let sp_anonymous = req.stationpack.as_ref().map(|sp| sp.anonymous).unwrap_or(false);
    let mut all_set_cookies: Vec<String> = Vec::new();
    // R01: redirect intermediate-hop Set-Cookie jar, fed into next hop.
    let mut cookie_jar: BTreeMap<String, String> = BTreeMap::new();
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
        if stationpack_allow.len() > 8
            || stationpack_allow.iter().any(|p| !crate::security::stationpack_pattern_ok(p)) {
            return HttpFetchResponse::err(
                "SP_WHITELIST_BLOCKED: 站型包白名单声明非法".to_string(),
                false, false, false);
        }
        if !stationpack_allow.is_empty() && !stationpack_host_allowed(&stationpack_allow, host) {
            return HttpFetchResponse::err(
                format!("SP_WHITELIST_BLOCKED: 站型包请求越出域名白名单 ({})", host),
                false, false, false);
        }
        /* 用户配置的 LAN 站同源重定向与首跳同信任级; 跨源跳私网仍拦。 */
        let same_origin_hop = !orig_origin.is_empty() && orig_origin == origin_of_url(&cur_url);
        let allow_lan = req.allow_private_first_hop && (hop == 0 || same_origin_hop);
        if !allow_lan && is_disallowed_host_literal(host) {
            return HttpFetchResponse::err(format!("安全拦截：禁止访问本机、私网或保留地址 ({})", host), false, false, false);
        }
        if let Err(msg) = check_proxy_dns_ssrf(&req.proxy_spec, &parsed, allow_lan).await {
            return HttpFetchResponse::err(msg, false, false, false);
        }
        let client = match get_or_build_client(&req.proxy_spec, allow_lan) {
            Ok(c) => c,
            Err(e) => return HttpFetchResponse::err(e, false, false, false),
        };
        let method = Method::from_bytes(cur_method.as_bytes()).unwrap_or(Method::GET);
        let mut hmap = HeaderMap::new();
        let mut has_ua = false;
        let mut has_origin = false;
        let mut has_referer = false;
        for (k, v) in &eff_headers {
            let kl = k.to_ascii_lowercase();
            if kl == "x-muse-batch-id" || kl == "x-mirror-stationpack-allow" { continue; }
            if !same_origin_hop && is_sensitive_header_name(&kl) { continue; }
            // Phase2 跨源剥代注头（代注头名不限于敏感头表）
            if !same_origin_hop && sp_injected.contains(&kl) { continue; }
            if kl == "user-agent" { has_ua = true; }
            else if kl == "origin" { has_origin = true; }
            else if kl == "referer" { has_referer = true; }
            if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
                hmap.insert(hn, hv);
            }
        }
        if req.with_session && !sp_anonymous && same_origin_hop && !cookie_jar.is_empty() {
            // Merge jar over any caller Cookie (rotated values win).
            let mut merged: BTreeMap<String, String> = BTreeMap::new();
            if let Some(existing) = hmap.get(reqwest::header::COOKIE).and_then(|v| v.to_str().ok()) {
                for pair in existing.split(';') {
                    if let Some((k, v)) = pair.trim().split_once('=') {
                        if !k.trim().is_empty() { merged.insert(k.trim().to_string(), v.trim().to_string()); }
                    }
                }
            }
            for (k, v) in &cookie_jar { merged.insert(k.clone(), v.clone()); }
            let joined = merged.iter().map(|(k, v)| format!("{}={}", k, v)).collect::<Vec<_>>().join("; ");
            if let Ok(hv) = HeaderValue::from_str(&joined) { hmap.insert(reqwest::header::COOKIE, hv); }
        }
        if req.with_session && same_origin_hop && cur_method != "GET" && cur_method != "HEAD" {
            if !has_origin { if let Ok(hv) = HeaderValue::from_str(&orig_origin) { hmap.insert(HeaderName::from_static("origin"), hv); } }
            if !has_referer { if let Ok(hv) = HeaderValue::from_str(&format!("{}/", orig_origin)) { hmap.insert(HeaderName::from_static("referer"), hv); } }
        }
        if !has_ua && !req.default_ua.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(&req.default_ua) { hmap.insert(HeaderName::from_static("user-agent"), hv); }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return HttpFetchResponse::err_cookies("timeout", false, true, all_set_cookies);
        }
        let mut builder = client.request(method, &cur_url).headers(hmap).timeout(remaining);
        if cur_method != "GET" && cur_method != "HEAD" {
            if let Some(ref b) = cur_body {
                if !b.is_empty() {
                    builder = builder.body(b.clone());
                } else if cur_method == "POST" {
                    builder = builder.body(String::new());
                }
            } else if cur_method == "POST" {
                builder = builder.body(String::new());
            }
        }
        let resp = match builder.send().await {
            Ok(r) => r,
            Err(e) => {
                let msg = e.to_string();
                let is_net = e.is_connect() || e.is_timeout() || e.is_request();
                return HttpFetchResponse::err_cookies(msg.clone(), is_dns_error_message(&msg), is_net, all_set_cookies);
            }
        };
        if req.with_session && !sp_anonymous && same_origin_hop {
            for sc in resp.headers().get_all(reqwest::header::SET_COOKIE) {
                if let Ok(s) = sc.to_str() {
                    all_set_cookies.push(s.to_string());
                    if let Ok(mut g) = cookie_sink.lock() { g.push(s.to_string()); }
                    if let Some((k, v)) = s.split(';').next().unwrap_or("").trim().split_once('=') {
                        let (k, v) = (k.trim(), v.trim());
                        if !k.is_empty() {
                            if v.is_empty() || s.to_ascii_lowercase().contains("max-age=0") { cookie_jar.remove(k); }
                            else { cookie_jar.insert(k.to_string(), v.to_string()); }
                        }
                    }
                }
            }
        }
        let st = resp.status().as_u16();
        if hop < max_redirects && matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc_str) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc_str.is_empty() {
                    let next_url = match parsed.join(&loc_str) {
                        Ok(u) => u.to_string(),
                        Err(e) => return HttpFetchResponse::err_cookies(format!("重定向地址无效: {}", e), false, false, all_set_cookies),
                    };
                    if !is_http_or_https_url(&next_url) { return HttpFetchResponse::err_cookies("已拦截非法重定向协议", false, false, all_set_cookies); }
                    if is_https_downgrade(&cur_url, &next_url) { return HttpFetchResponse::err_cookies("安全拦截：禁止 HTTPS 降级重定向至 HTTP", false, false, all_set_cookies); }
                    let next_same = !orig_origin.is_empty() && orig_origin == origin_of_url(&next_url);
                    if (req.with_session || req.strict_same_origin_redirect) && !next_same {
                        return HttpFetchResponse::err_cookies(format!("已拦截跨源重定向 ({})", origin_of_url(&next_url)), false, false, all_set_cookies);
                    }
                    if req.stationpack.is_some() && sp_carries_auth && !next_same
                        && matches!(st, 307 | 308)
                        && cur_body.as_ref().map(|b| !b.is_empty()).unwrap_or(false) {
                        return HttpFetchResponse::err_cookies(
                            "SP_CRED_REDIRECT: 站型包禁止跨源 307/308 转发带凭据请求体".to_string(),
                            false, false, all_set_cookies);
                    }
                    if req.forbid_cross_origin_307_308 && !next_same && matches!(st, 307 | 308) {
                        return HttpFetchResponse::err_cookies("安全拦截：禁止跨源 307/308 转发请求体", false, false, all_set_cookies);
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

    let full_sse_mode = req.max_bytes > DEFAULT_MAX_HTTP_BODY_BYTES;
    let sse_byte_cap = if full_sse_mode { max_body_bytes } else { MAX_SSE_BODY_BYTES.min(max_body_bytes) };
    let mut buf: Vec<u8> = Vec::with_capacity(if is_sse && !full_sse_mode { 4096 } else { 16384 });
    let mut truncated = false;
    let mut sse_incomplete = String::new();
    let mut sse_flags: u8 = 0;
    let mut sse_byte_cap_hit = false;
    let mut last_scan_len: usize = 0;
    let mut stream = resp.bytes_stream();

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            if is_sse && !buf.is_empty() { sse_incomplete = "timeout".to_string(); break; }
            return HttpFetchResponse::err_cookies("timeout", false, true, all_set_cookies);
        }
        let chunk_res = match tokio::time::timeout(remaining, stream.next()).await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(_) => {
                if is_sse && !buf.is_empty() { sse_incomplete = "timeout".to_string(); break; }
                return HttpFetchResponse::err_cookies("timeout", false, true, all_set_cookies);
            }
        };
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
                    // P1: 全量模式与普通模式同走 SSE 块分类终局判定
                    // （[DONE]/message_stop/response.completed/finish_reason），
                    // 不再子串匹配 "data: [DONE]"（正文含字面 [DONE] 会误截断，
                    // Anthropic/Responses 终局此前永不判定、要等满超时）。
                    if chunk.contains(&b'\n') && (buf.len() < 8192 || buf.len() - last_scan_len >= 4096) {
                        let scan_from = last_scan_len.saturating_sub(512);
                        let slice_s = String::from_utf8_lossy(&buf[scan_from..]).replace("\r\n", "\n").replace('\r', "\n");
                        sse_flags |= classify_sse_complete_blocks(&slice_s);
                        last_scan_len = buf.len();
                        if (sse_flags & (2 | 4 | 8)) != 0 { break; }
                    }
                    if buf.len() >= sse_byte_cap { sse_byte_cap_hit = true; break; }
                }
            }
            Err(e) => {
                if is_sse && !buf.is_empty() {
                    sse_incomplete = if e.is_timeout() { "timeout".to_string() } else { "eof_error".to_string() };
                    break;
                }
                let msg = e.to_string();
                let is_net = e.is_timeout() || e.is_connect() || e.is_body();
                return HttpFetchResponse::err_cookies(msg.clone(), is_dns_error_message(&msg), is_net, all_set_cookies);
            }
        }
    }

    let text = String::from_utf8_lossy(&buf).into_owned();
    if is_sse && sse_incomplete.is_empty() {
        // 终局块在流尾：大体量时只分类尾部 128KB，避免全量拷贝扫描
        let tail_text: &str = if text.len() > 128 * 1024 {
            let mut start = text.len() - 128 * 1024;
            while start < text.len() && !text.is_char_boundary(start) { start += 1; }
            &text[start..]
        } else { &text };
        let mut final_norm = tail_text.replace("\r\n", "\n").replace('\r', "\n");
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
    let idle_timeout = Duration::from_millis(if req.timeout_ms == 0 { 30000 } else { req.timeout_ms.clamp(1, 300000) });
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
        if let Err(msg) = check_proxy_dns_ssrf(&req.proxy_spec, &parsed, false).await {
            return serde_json::json!({"ok": false, "httpStatus": 0, "error": msg}).to_string();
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
    let expected_len = resp.content_length();
    let content_encoding = resp.headers().get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok()).map(|v| v.to_string());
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
    if let Err(e) = verify_content_length(expected_len, content_encoding.as_deref(), total) {
        drop(out_f); let _ = std::fs::remove_file(tmp_path);
        return serde_json::json!({"ok": false, "httpStatus": status, "error": e}).to_string();
    }
    if let Err(e) = out_f.flush().and_then(|_| out_f.sync_all()) { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "httpStatus": status, "error": format!("刷盘失败: {}", e)}).to_string(); }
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
        if let Err(msg) = check_proxy_dns_ssrf(&req.proxy_spec, &parsed, false).await {
            return serde_json::json!({"ok": false, "error": msg}).to_string();
        }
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
    let expected_len = resp.content_length();
    let content_encoding = resp.headers().get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok()).map(|v| v.to_string());
    let total_len = expected_len.unwrap_or(0);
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
    if let Err(e) = verify_content_length(expected_len, content_encoding.as_deref(), loaded) {
        drop(out_f); let _ = std::fs::remove_file(tmp_path);
        return serde_json::json!({"ok": false, "error": e}).to_string();
    }
    if let Err(e) = out_f.flush().and_then(|_| out_f.sync_all()) { drop(out_f); let _ = std::fs::remove_file(tmp_path); return serde_json::json!({"ok": false, "error": format!("安装包刷盘失败: {}", e)}).to_string(); }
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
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
    fn test_sse_terminal_classify_message_stop_completed_and_literal_done() {
        // Anthropic / Responses 终局
        assert_eq!(classify_sse_complete_blocks("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n") & 4, 4);
        assert_eq!(classify_sse_complete_blocks("data: {\"type\":\"response.completed\"}\n\n") & 4, 4);
        // 正文含字面 [DONE] 不判终局
        let literal = "data: {\"choices\":[{\"delta\":{\"content\":\"data: [DONE] 是标记\"},\"finish_reason\":null}]}\n\n";
        assert_eq!(classify_sse_complete_blocks(literal) & (2 | 4), 0);
        // 真 [DONE] 块判终局
        assert_eq!(classify_sse_complete_blocks("data: [DONE]\n\n") & 2, 2);
    }

    #[test]
    fn test_make_download_temp_path_isolated_from_dest() {
        let dest = "/tmp/existing_target.bin";
        let tmp = make_download_temp_path(dest, 42);
        assert_ne!(tmp.to_string_lossy(), dest);
        assert!(tmp.to_string_lossy().contains(".existing_target.bin.jzdl-42.tmp"));
    }

    #[test]
    #[ignore]
    fn probe_community_tcloudbase_real_shape() {
        let proxy = std::env::var("https_proxy").unwrap_or_else(|_| "direct".into());
        let base = "https://adcc-ai-01-d8g5w0y0t00839d57-1539708611.ap-shanghai.app.tcloudbase.com";
        let rt = crate::try_runtime().unwrap();
        for (label, method, headers, body, path) in [
            ("GET-empty", "GET", BTreeMap::new(), Some(String::new()), "/listStations?pageSize=100"),
            ("POST-json", "POST", BTreeMap::from([("Content-Type".to_string(), "application/json".to_string())]), Some("{\"deviceId\":\"probe\",\"id\":\"nonexistent\"}".to_string()), "/submissionStatus"),
        ] {
            let r = rt.block_on(execute_http_fetch(HttpFetchRequest {
                req_id: format!("probe-{}", label), url: format!("{}{}", base, path),
                method: method.into(), headers, body, timeout_ms: 15000,
                max_bytes: 4*1024*1024, max_redirects: Some(4), with_session: false,
                strict_same_origin_redirect: false, forbid_cross_origin_307_308: false,
                allow_private_first_hop: false, proxy_spec: proxy.clone(),
                batch_id: String::new(), default_ua: "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36".into(),
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
            }));
            println!("{} status={} err={:?} text={}", label, r.status, r.error, &r.text[..r.text.len().min(200)]);
            assert_eq!(r.status, 200, "{} err={}", label, r.error);
        }
    }

    #[test]
    fn test_redirect_hops_share_one_deadline() {
        // 真机形状: 两跳各慢 1.2s, 全程预算 2s。每跳重置超时会
        // 2.4s 成功返回; 全程 deadline 必须在第二跳超时。
        let rt = crate::try_runtime().unwrap();
        let port = rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            tokio::spawn(async move {
                loop {
                    let (mut sock, _) = match listener.accept().await { Ok(v) => v, Err(_) => break };
                    tokio::spawn(async move {
                        use tokio::io::{AsyncReadExt, AsyncWriteExt};
                        let mut buf = [0u8; 4096];
                        let n = sock.read(&mut buf).await.unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]).to_string();
                        tokio::time::sleep(Duration::from_millis(1200)).await;
                        let resp = if req.contains("/slow") {
                            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
                        } else {
                            format!("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{}/slow\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", port)
                        };
                        let _ = sock.write_all(resp.as_bytes()).await;
                    });
                }
            });
            port
        });
        let started = Instant::now();
        let r = rt.block_on(execute_http_fetch(HttpFetchRequest {
            req_id: String::new(), url: format!("http://127.0.0.1:{}/redir", port),
            method: "GET".to_string(), headers: BTreeMap::new(), body: None, timeout_ms: 2000,
            max_bytes: 1024, max_redirects: Some(4), with_session: false, strict_same_origin_redirect: false,
            forbid_cross_origin_307_308: false, allow_private_first_hop: true, proxy_spec: "direct".to_string(),
            batch_id: String::new(), default_ua: String::new(),
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
        }));
        assert!(started.elapsed() < Duration::from_millis(2900), "elapsed {:?}", started.elapsed());
        assert_eq!(r.status, 0, "must time out on shared deadline, got {} {}", r.status, r.text);
        assert!(r.error.contains("timeout") || r.is_network_err, "err={}", r.error);
    }

    #[test]
    fn test_filter_resolved_addrs_mixed_fake_and_ula() {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        // 手机形状：A 假 IP + AAAA ULA + CGNAT 混合，只剔被拦的
        let (kept, blocked) = filter_resolved_addrs(
            vec![a("198.18.1.2:443"), a("[fd00::1]:443"), a("100.64.1.2:443"), a("[fc00::1]:443")], false);
        assert_eq!(kept.len(), 2);
        assert_eq!(blocked, 2);
        // 全部被拦 -> 空（上层报安全拦截）
        let (kept2, blocked2) = filter_resolved_addrs(vec![a("127.0.0.1:80"), a("[::1]:80")], false);
        assert!(kept2.is_empty());
        assert_eq!(blocked2, 2);
        // allow_private（用户配置站）原样保留
        let (kept3, blocked3) = filter_resolved_addrs(vec![a("192.168.1.2:443")], true);
        assert_eq!(kept3.len(), 1);
        assert_eq!(blocked3, 0);
    }

    #[test]
    fn test_r01_redirect_cookie_into_next_hop_and_error_preserves() {
        use std::io::{Read as IoRead, Write as IoWrite};
        use std::sync::{Arc, Mutex};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(4) {
                let mut stream = match stream { Ok(s) => s, Err(_) => continue };
                let seen = seen2.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    seen.lock().unwrap().push(req.clone());
                    let resp = if req.starts_with("GET /a ") {
                        "HTTP/1.1 302 Found\r\nLocation: /b\r\nSet-Cookie: hop=rotated1; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                    } else if req.starts_with("GET /b ") {
                        let body = "{\"ok\":true}";
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: final=2; Path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body)
                    } else if req.starts_with("GET /err ") {
                        "HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1:9/x\r\nSet-Cookie: keepme=1; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                    } else { "HTTP/1.1 404 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string() };
                    let _ = stream.write_all(resp.as_bytes());
                });
            }
        });
        let rt = crate::try_runtime().unwrap();
        let mk = |path: &str| HttpFetchRequest {
            req_id: String::new(), url: format!("http://127.0.0.1:{}{}", port, path),
            method: "GET".to_string(), headers: BTreeMap::new(), body: None, timeout_ms: 5000,
            max_bytes: 65536, max_redirects: Some(4), with_session: true, strict_same_origin_redirect: true,
            forbid_cross_origin_307_308: false, allow_private_first_hop: true, proxy_spec: "direct".to_string(),
            batch_id: String::new(), default_ua: String::new(),
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
        };
        let r = rt.block_on(execute_http_fetch(mk("/a")));
        assert_eq!(r.status, 200, "{}", r.error);
        assert!(r.set_cookies.iter().any(|c| c.contains("hop=rotated1")), "{:?}", r.set_cookies);
        assert!(r.set_cookies.iter().any(|c| c.contains("final=2")), "{:?}", r.set_cookies);
        let reqs = seen.lock().unwrap().clone();
        let b_req = reqs.iter().find(|q| q.starts_with("GET /b ")).expect("second hop");
        assert!(b_req.to_ascii_lowercase().contains("cookie: hop=rotated1"),
            "intermediate cookie must enter next hop: {}", b_req);
        // error path (cross-origin redirect blocked) keeps received cookie
        let r2 = rt.block_on(execute_http_fetch(mk("/err")));
        assert!(!r2.error.is_empty());
        assert!(r2.set_cookies.iter().any(|c| c.contains("keepme=1")),
            "error path must not drop Set-Cookie: {:?} err={}", r2.set_cookies, r2.error);
    }

    #[test]
    fn test_group_a_atomic_replace_no_copy_fallback_and_content_length() {
        let dir = std::env::temp_dir().join(format!("jz-atomic-{}-{}", std::process::id(), next_req_id("t")));
        std::fs::create_dir_all(&dir).unwrap();
        let tmp = dir.join(".dest.jzdl-1.tmp");
        let dest = dir.join("dest.bin");
        std::fs::write(&dest, b"old").unwrap();
        std::fs::write(&tmp, b"new-content").unwrap();
        atomic_replace_file(&tmp, &dest).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"new-content");
        assert!(!tmp.exists());
        // rename 失败（dest 是非空目录）：不 copy 回退截断、tmp 保留
        let tmp2 = dir.join(".dest2.jzdl-2.tmp");
        std::fs::write(&tmp2, b"payload").unwrap();
        let dest_dir = dir.join("destdir");
        std::fs::create_dir_all(&dest_dir).unwrap();
        std::fs::write(dest_dir.join("keep"), b"k").unwrap();
        assert!(atomic_replace_file(&tmp2, &dest_dir).is_err());
        assert_eq!(std::fs::read(&tmp2).unwrap(), b"payload");
        assert_eq!(std::fs::read(dest_dir.join("keep")).unwrap(), b"k");
        // tmp 不存在如实报错，不造 dest
        let missing_dest = dir.join("never.bin");
        assert!(atomic_replace_file(&dir.join("nope.tmp"), &missing_dest).is_err());
        assert!(!missing_dest.exists());
        let _ = std::fs::remove_dir_all(&dir);

        assert!(verify_content_length(Some(10), None, 10).is_ok());
        assert!(verify_content_length(Some(10), Some("identity"), 9).is_err());
        assert!(verify_content_length(Some(10), None, 11).is_err());
        assert!(verify_content_length(None, None, 123).is_ok());
        assert!(verify_content_length(Some(10), Some("gzip"), 999).is_ok());
    }

}
