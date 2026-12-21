use crate::http::get_or_build_client;
use crate::protocol::{build_client_headers_json, CLAUDE_CLI_UA, CODEX_CLI_UA};
use crate::security::{is_disallowed_host_literal, is_http_or_https_url};
use crate::try_runtime;
use dashmap::DashMap;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex, RwLock};
use tokio::time::timeout;

const MAX_LINE_BYTES: usize = 8 * 1024;
const MAX_PATH_BYTES: usize = 4 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 256;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const MAX_LOGS: usize = 60;
const AFFINITY_TTL_MS: u64 = 15 * 60 * 1000;
const COOLDOWN_RATE_LIMIT_MS: u64 = 45 * 1000;
const COOLDOWN_AUTH_MS: u64 = 90 * 1000;
const COOLDOWN_QUOTA_MS: u64 = 180 * 1000;
const COOLDOWN_NET_MS: u64 = 30 * 1000;
const COOLDOWN_MAX_MS: u64 = 300 * 1000;
const SSE_CHUNK_IDLE_SECS: u64 = 60;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn now_secs() -> u64 { now_ms() / 1000 }

fn const_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() || ab.is_empty() { return false; }
    let mut diff: u8 = 0;
    for (x, y) in ab.iter().zip(bb.iter()) { diff |= x ^ y; }
    diff == 0
}

fn slugify_provider(raw: &str, fallback_id: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() { out.push(ch.to_ascii_lowercase()); prev_dash = false; }
        else if ch > '\u{7f}' && !ch.is_whitespace() { out.push(ch); prev_dash = false; }
        else if (ch == '-' || ch == '_' || ch == '.' || ch.is_whitespace()) && !out.is_empty() && !prev_dash { out.push('-'); prev_dash = true; }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() { fallback_id.trim().to_ascii_lowercase() } else { trimmed }
}

fn family_key_of(model: &str) -> &'static str {
    let m = model.to_ascii_lowercase();
    if m.contains("claude") { "claude" }
    else if m.contains("gemini") { "gemini" }
    else if m.contains("codex") || m.starts_with("o1") || m.starts_with("o3") || m.starts_with("o4") || m.contains("gpt-5") || m.contains("gpt-6") { "codex" }
    else { "openai" }
}

fn flagship_rank(model: &str) -> u32 {
    let m = model.to_ascii_lowercase();
    if m.contains("claude-opus-4") || m.contains("claude-sonnet-4") { 10 }
    else if m.contains("gpt-5") || m.contains("codex") { 20 }
    else if m.contains("gemini-2.5-pro") || m.contains("gemini-3") { 25 }
    else if m.contains("claude-3-7") || m.contains("claude-3-5-sonnet") || m.contains("o3") || m.contains("o4") { 30 }
    else if m.contains("deepseek-r1") || m.contains("deepseek-v3") || m.contains("deepseek-chat") { 40 }
    else if m.contains("gpt-4o") || m.contains("gpt-4.1") || m.contains("gemini-2.5-flash") { 50 }
    else { 80 }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayRouteEntry {
    pub st_id: String,
    #[serde(default)]
    pub st_name: String,
    #[serde(default = "def_acct_id")]
    pub acct_id: String,
    #[serde(default)]
    pub acct_label: String,
    #[serde(default)]
    pub provider_slug: String,
    pub api_base: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub proxy_spec: String,
    #[serde(default)]
    pub allow_private: bool,
    #[serde(default)]
    pub allow_no_key: bool,
    #[serde(default = "def_cost_tier")]
    pub cost_tier: u8,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub ok_models: Vec<String>,
    #[serde(default)]
    pub deleted_models: Vec<String>,
    #[serde(default)]
    pub latency_ms: u64,
    #[serde(default)]
    pub default_ua: String,
    #[serde(default)]
    pub probe_shape: String,
    #[serde(default)]
    pub probe_path: String,
    #[serde(default)]
    pub probe_compat: String,
    #[serde(default)]
    pub veloera: bool,
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub custom_headers: BTreeMap<String, String>,
    #[serde(default)]
    pub probe_cache: Value,
    #[serde(default)]
    pub default_web_ua: String,
}

fn def_acct_id() -> String { "default".to_string() }
fn def_cost_tier() -> u8 { 1 }

impl GatewayRouteEntry {
    fn route_key(&self) -> String { format!("{}::{}", self.st_id, self.acct_id) }
    fn effective_slug(&self) -> String {
        if !self.provider_slug.trim().is_empty() { self.provider_slug.trim().to_string() }
        else { slugify_provider(&self.st_name, &self.st_id) }
    }
    fn is_deleted_model(&self, model: &str) -> bool {
        let t = model.trim();
        !t.is_empty() && self.deleted_models.iter().any(|m| m.trim().eq_ignore_ascii_case(t))
    }
    fn is_verified_model(&self, model: &str) -> bool {
        !self.is_deleted_model(model) && self.ok_models.iter().any(|m| m.eq_ignore_ascii_case(model))
    }
    fn matched_model_name(&self, want: &str) -> Option<String> {
        if self.is_deleted_model(want) { return None; }
        for m in &self.models { if m == want && !self.is_deleted_model(m) { return Some(m.clone()); } }
        for m in &self.models { if m.eq_ignore_ascii_case(want) && !self.is_deleted_model(m) { return Some(m.clone()); } }
        None
    }
    fn preferred_shape_for(&self, model: &str) -> String {
        let fk = family_key_of(model);
        if let Some(s) = self.probe_cache.get(fk).and_then(|v| v.get("shape")).and_then(|v| v.as_str()) {
            if !s.trim().is_empty() { return s.trim().to_ascii_lowercase(); }
        }
        let ps = self.probe_shape.trim().to_ascii_lowercase();
        if !ps.is_empty() {
            // Only reuse station-wide probe_shape when compatible with the model family
            let compat = match fk {
                "claude" => ps == "messages" || ps == "chat",
                "codex" => ps == "responses" || ps == "chat",
                "gemini" => ps == "chat" || ps == "gemini",
                _ => ps == "chat",
            };
            if compat { return ps; }
        }
        String::new()
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStartReq {
    #[serde(default = "def_port")]
    pub port: u16,
    #[serde(default)]
    pub allow_lan: bool,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "def_strategy")]
    pub strategy: String,
    #[serde(default = "def_true")]
    pub affinity: bool,
    #[serde(default = "def_true")]
    pub failover: bool,
    #[serde(default = "def_true")]
    pub only_verified: bool,
    #[serde(default = "def_true")]
    pub cross_protocol: bool,
    #[serde(default)]
    pub routes: Vec<GatewayRouteEntry>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewaySyncReq {
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub strategy: Option<String>,
    #[serde(default)]
    pub affinity: Option<bool>,
    #[serde(default)]
    pub failover: Option<bool>,
    #[serde(default)]
    pub only_verified: Option<bool>,
    #[serde(default)]
    pub cross_protocol: Option<bool>,
    #[serde(default)]
    pub routes: Vec<GatewayRouteEntry>,
}

fn def_port() -> u16 { 18080 }
fn def_strategy() -> String { "smart".to_string() }
fn def_true() -> bool { true }

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayLogItem {
    pub at: u64,
    pub path: String,
    pub requested_model: String,
    pub actual_model: String,
    pub station_name: String,
    pub status: u16,
    pub ms: u64,
    pub attempts: String,
    pub failover_used: bool,
    pub affinity_hit: bool,
    pub stream: bool,
    pub translated: String,
    pub client_ip: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStationStat {
    pub st_id: String,
    pub st_name: String,
    pub total_req: u64,
    pub ok_req: u64,
    pub fail_req: u64,
    pub translated_req: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub ewma_ms: u64,
    pub last_at: u64,
    pub last_status: u16,
    pub last_model: String,
}

#[derive(Clone, Debug, Default)]
struct RuntimeConfig {
    port: u16, allow_lan: bool, api_key: String, strategy: String,
    affinity: bool, failover: bool, only_verified: bool, cross_protocol: bool,
    routes: Vec<GatewayRouteEntry>,
}

struct GatewayState {
    running: bool, started_at: u64, bind_addr: String, config: RuntimeConfig,
    shutdown_tx: Option<watch::Sender<bool>>, logs: VecDeque<GatewayLogItem>,
    total_requests: AtomicU64, ok_requests: AtomicU64, failover_count: AtomicU64,
    affinity_hits: AtomicU64, translated_count: AtomicU64,
}

impl GatewayState {
    fn new() -> Self {
        Self {
            running: false, started_at: 0, bind_addr: String::new(),
            config: RuntimeConfig {
                port: 18080, allow_lan: false, api_key: String::new(), strategy: "smart".to_string(),
                affinity: true, failover: true, only_verified: true, cross_protocol: true, routes: Vec::new(),
            },
            shutdown_tx: None, logs: VecDeque::with_capacity(MAX_LOGS + 4),
            total_requests: AtomicU64::new(0), ok_requests: AtomicU64::new(0), failover_count: AtomicU64::new(0),
            affinity_hits: AtomicU64::new(0), translated_count: AtomicU64::new(0),
        }
    }
}

static GW_STATE: Lazy<Arc<RwLock<GatewayState>>> = Lazy::new(|| Arc::new(RwLock::new(GatewayState::new())));
static GW_CTRL_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static COOLDOWN_MAP: Lazy<DashMap<String, u64>> = Lazy::new(DashMap::new);
static STATION_COOLDOWN_MAP: Lazy<DashMap<String, u64>> = Lazy::new(DashMap::new);
static FAIL_STREAK_MAP: Lazy<DashMap<String, u32>> = Lazy::new(DashMap::new);
static LATENCY_MAP: Lazy<DashMap<String, u64>> = Lazy::new(DashMap::new);
static AFFINITY_MAP: Lazy<DashMap<String, (String, u64)>> = Lazy::new(DashMap::new);
static RR_MAP: Lazy<DashMap<String, AtomicU64>> = Lazy::new(DashMap::new);
static STATION_STATS: Lazy<DashMap<String, GatewayStationStat>> = Lazy::new(DashMap::new);

fn normalize_strategy(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "order" => "order".to_string(), "rotate" => "rotate".to_string(), "cost" => "cost".to_string(), _ => "smart".to_string(),
    }
}

fn self_name_or_id(r: &GatewayRouteEntry) -> String {
    if !r.st_name.trim().is_empty() { r.st_name.clone() } else { r.st_id.clone() }
}

fn sanitize_routes(mut routes: Vec<GatewayRouteEntry>) -> Vec<GatewayRouteEntry> {
    let mut out = Vec::new();
    for mut r in routes.drain(..) {
        if !r.deleted_models.is_empty() {
            let del_set: HashSet<String> = r.deleted_models.iter().map(|d| d.trim().to_ascii_lowercase()).filter(|d| !d.is_empty()).collect();
            r.models.retain(|m| !del_set.contains(&m.trim().to_ascii_lowercase()));
            r.ok_models.retain(|m| !del_set.contains(&m.trim().to_ascii_lowercase()));
        }
        r.api_base = r.api_base.trim().trim_end_matches('/').to_string();
        r.api_key = r.api_key.trim().to_string();
        if r.api_base.is_empty() || (!r.allow_no_key && r.api_key.is_empty()) || !is_http_or_https_url(&r.api_base) { continue; }
        let mut dedup_m = Vec::new();
        let mut seen = HashSet::new();
        for m in r.models.drain(..) {
            let mt = m.trim().to_string();
            if !mt.is_empty() && seen.insert(mt.clone()) { dedup_m.push(mt); }
        }
        r.models = dedup_m;
        if r.provider_slug.trim().is_empty() { r.provider_slug = slugify_provider(&self_name_or_id(&r), &r.st_id); }
        out.push(r);
    }
    out
}

fn summarize_exposed_models(routes: &[GatewayRouteEntry]) -> (usize, usize) {
    let mut model_route_cnt: HashMap<String, usize> = HashMap::new();
    let mut pair_cnt = 0usize;
    for r in routes {
        for m in &r.models {
            *model_route_cnt.entry(m.clone()).or_insert(0) += 1;
            pair_cnt += 1;
        }
    }
    let auto_cnt = model_route_cnt.values().filter(|&&c| c >= 2).count();
    (auto_cnt, pair_cnt)
}

fn record_station_stat(st_id: &str, st_name: &str, model: &str, status: u16, ms: u64, translated: bool, prompt_toks: u64, comp_toks: u64) {
    if st_id.trim().is_empty() { return; }
    let ok = (200..300).contains(&status);
    let now = now_ms();
    STATION_STATS
        .entry(st_id.to_string())
        .and_modify(|s| {
            s.st_name = st_name.to_string();
            s.total_req = s.total_req.saturating_add(1);
            if ok {
                s.ok_req = s.ok_req.saturating_add(1);
                let cl = ms.clamp(20, 60_000);
                s.ewma_ms = if s.ewma_ms == 0 { cl } else { (s.ewma_ms * 7 + cl * 3) / 10 };
            } else { s.fail_req = s.fail_req.saturating_add(1); }
            if translated { s.translated_req = s.translated_req.saturating_add(1); }
            s.prompt_tokens = s.prompt_tokens.saturating_add(prompt_toks);
            s.completion_tokens = s.completion_tokens.saturating_add(comp_toks);
            s.last_at = now; s.last_status = status; s.last_model = model.to_string();
        })
        .or_insert_with(|| GatewayStationStat {
            st_id: st_id.to_string(), st_name: st_name.to_string(),
            total_req: 1, ok_req: if ok { 1 } else { 0 }, fail_req: if ok { 0 } else { 1 },
            translated_req: if translated { 1 } else { 0 },
            prompt_tokens: prompt_toks, completion_tokens: comp_toks,
            ewma_ms: if ok { ms.clamp(20, 60_000) } else { 0 },
            last_at: now, last_status: status, last_model: model.to_string(),
        });
}

async fn push_log(item: GatewayLogItem) {
    let mut st = GW_STATE.write().await;
    if st.logs.len() >= MAX_LOGS { st.logs.pop_back(); }
    st.logs.push_front(item);
}

#[derive(Debug)]
struct ParsedHttpReq { method: String, path: String, query: String, headers: HashMap<String, String>, body: Vec<u8> }

async fn read_line_bounded<R: AsyncBufRead + Unpin>(
    reader: &mut R, max_bytes: usize, dur: Duration, overflow_code: u16, overflow_msg: &'static str,
) -> Result<Vec<u8>, (u16, &'static str)> {
    let mut out = Vec::with_capacity(max_bytes.min(512));
    let deadline = tokio::time::Instant::now() + dur;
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

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpReq, (u16, &'static str)> {
    let mut reader = BufReader::with_capacity(8192, stream);
    let req_bytes = read_line_bounded(&mut reader, MAX_LINE_BYTES, Duration::from_secs(12), 431, "Request Line Too Large").await?;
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
    for _ in 0..128 {
        let remaining_budget = MAX_HEADER_BYTES.saturating_sub(total_hdr);
        if remaining_budget == 0 { return Err((431, "Request Header Fields Too Large")); }
        let line_cap = MAX_LINE_BYTES.min(remaining_budget);
        let line_bytes = read_line_bounded(&mut reader, line_cap, Duration::from_secs(10), 431, "Request Header Fields Too Large").await?;
        if line_bytes.is_empty() { break; }
        total_hdr = total_hdr.saturating_add(line_bytes.len());
        if total_hdr > MAX_HEADER_BYTES { return Err((431, "Request Header Fields Too Large")); }
        let line = String::from_utf8_lossy(&line_bytes);
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() { break; }
        if let Some((k, v)) = trimmed.split_once(':') {
            let kn = k.trim();
            if kn.len() > 256 { return Err((431, "Header Name Too Large")); }
            headers.insert(kn.to_ascii_lowercase(), v.trim().to_string());
        }
    }
    if headers.get("expect").map(|v| v.to_ascii_lowercase().contains("100-continue")).unwrap_or(false) {
        let _ = reader.get_mut().write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
        let _ = reader.get_mut().flush().await;
    }

    let mut body = Vec::new();
    let is_chunked = headers.get("transfer-encoding").map(|v| v.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
    if is_chunked {
        loop {
            let sz_bytes = read_line_bounded(&mut reader, MAX_CHUNK_LINE_BYTES, Duration::from_secs(15), 400, "Chunk Header Too Large").await?;
            if sz_bytes.is_empty() { break; }
            let sz_line = String::from_utf8_lossy(&sz_bytes);
            let hex_part = sz_line.trim().split(';').next().unwrap_or("").trim();
            let chunk_len = usize::from_str_radix(hex_part, 16).map_err(|_| (400, "Invalid Chunk Size"))?;
            if chunk_len == 0 {
                let _ = read_line_bounded(&mut reader, MAX_CHUNK_LINE_BYTES, Duration::from_secs(2), 400, "Chunk Trailer Too Large").await;
                break;
            }
            if body.len().saturating_add(chunk_len) > MAX_BODY_BYTES { return Err((413, "Payload Too Large")); }
            let mut chunk = vec![0u8; chunk_len];
            timeout(Duration::from_secs(20), reader.read_exact(&mut chunk)).await.map_err(|_| (408, "Chunk Body Timeout"))?.map_err(|_| (400, "Incomplete Chunk"))?;
            body.extend_from_slice(&chunk);
            let mut crlf = [0u8; 2];
            let _ = timeout(Duration::from_secs(5), reader.read_exact(&mut crlf)).await;
        }
    } else if let Some(cl_str) = headers.get("content-length") {
        let cl: usize = cl_str.trim().parse().map_err(|_| (400, "Invalid Content-Length"))?;
        if cl > MAX_BODY_BYTES { return Err((413, "Payload Too Large")); }
        if cl > 0 {
            body.resize(cl, 0);
            timeout(Duration::from_secs(20), reader.read_exact(&mut body)).await.map_err(|_| (408, "Body Timeout"))?.map_err(|_| (400, "Incomplete Body"))?;
        }
    }
    Ok(ParsedHttpReq { method, path, query, headers, body })
}

fn reason_phrase(code: u16) -> &'static str {
    match code {
        200 => "OK", 204 => "No Content", 400 => "Bad Request", 401 => "Unauthorized",
        402 => "Payment Required", 403 => "Forbidden", 404 => "Not Found", 405 => "Method Not Allowed",
        408 => "Request Timeout", 413 => "Payload Too Large", 429 => "Too Many Requests",
        500 => "Internal Server Error", 502 => "Bad Gateway", 503 => "Service Unavailable", 504 => "Gateway Timeout",
        _ => "OK",
    }
}

async fn write_bytes_response(stream: &mut TcpStream, status: u16, content_type: &str, extra_headers: &[(&str, String)], body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
        status, reason_phrase(status), content_type, body.len()
    );
    for (k, v) in extra_headers { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes()).await;
    if !body.is_empty() { let _ = stream.write_all(body).await; }
    let _ = stream.flush().await;
}

async fn write_chunk(stream: &mut TcpStream, data: &[u8]) -> bool {
    if data.is_empty() { return true; }
    let sz = format!("{:x}\r\n", data.len());
    stream.write_all(sz.as_bytes()).await.is_ok()
        && stream.write_all(data).await.is_ok()
        && stream.write_all(b"\r\n").await.is_ok()
        && stream.flush().await.is_ok()
}

async fn write_json_error(stream: &mut TcpStream, status: u16, err_type: &str, msg: &str) {
    let payload = json!({ "error": { "message": msg, "type": err_type, "code": status } }).to_string();
    write_bytes_response(stream, status, "application/json; charset=utf-8", &[], payload.as_bytes()).await;
}

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') { if let Some((k, v)) = pair.split_once('=') { if k == key && !v.is_empty() { return Some(v.to_string()); } } }
    None
}

fn extract_client_key(req: &ParsedHttpReq) -> Option<String> {
    if let Some(auth) = req.headers.get("authorization") {
        let a = auth.trim();
        if a.len() > 7 && a[..7].eq_ignore_ascii_case("bearer ") {
            let tok = a[7..].trim();
            if !tok.is_empty() { return Some(tok.to_string()); }
        } else if !a.is_empty() { return Some(a.to_string()); }
    }
    if let Some(k) = req.headers.get("x-api-key") { let kt = k.trim(); if !kt.is_empty() { return Some(kt.to_string()); } }
    if let Some(k) = req.headers.get("x-goog-api-key") { let kt = k.trim(); if !kt.is_empty() { return Some(kt.to_string()); } }
    extract_query_param(&req.query, "key")
}

fn build_models_list_json(cfg: &RuntimeConfig) -> Value {
    let ts = now_secs();
    let mut data: Vec<Value> = Vec::new();
    let mut by_model: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut provider_pairs: Vec<(String, String, String)> = Vec::new();
    let mut seen_pairs: HashSet<String> = HashSet::new();
    for r in &cfg.routes {
        let slug = r.effective_slug();
        for m in &r.models {
            let entry = by_model.entry(m.clone()).or_default();
            entry.push(r.st_name.clone());
            let full_id = format!("{}/{}", slug, m);
            if seen_pairs.insert(full_id.clone()) { provider_pairs.push((full_id, r.st_name.clone(), m.clone())); }
        }
    }
    if provider_pairs.len() >= 2 { data.push(json!({"id": "auto", "object": "model", "created": ts, "owned_by": "mirror-auto", "route_type": "smart-auto"})); }
    for (model_id, providers) in &by_model {
        if providers.len() >= 2 {
            data.push(json!({"id": format!("auto/{}", model_id), "object": "model", "created": ts, "owned_by": "mirror-auto", "route_type": "auto-group", "providers": providers}));
        }
    }
    for (full_id, st_name, _) in provider_pairs { data.push(json!({"id": full_id, "object": "model", "created": ts, "owned_by": st_name, "route_type": "provider"})); }
    json!({ "object": "list", "data": data })
}

#[derive(Clone, Debug)]
struct ResolvedCandidate { route: GatewayRouteEntry, actual_model: String, verified: bool, cooled_down: bool, score_ms: u64, orig_idx: usize }

fn compute_session_fingerprint(req: &ParsedHttpReq, requested_model: &str, body_json: &Value) -> String {
    for hk in ["x-session-id", "x-claude-code-session-id", "session_id", "session-id", "x-client-request-id"] {
        if let Some(v) = req.headers.get(hk) { if !v.trim().is_empty() { return format!("hdr:{}:{}", requested_model, v.trim()); } }
    }
    let mut hasher = Sha256::new();
    hasher.update(requested_model.as_bytes());
    hasher.update(b"|");
    if let Some(sys) = body_json.get("system") { let s = sys.to_string(); hasher.update(&s.as_bytes()[..s.len().min(256)]); }
    else if let Some(ins) = body_json.get("instructions").and_then(|v| v.as_str()) { hasher.update(&ins.as_bytes()[..ins.len().min(256)]); }
    if let Some(msgs) = body_json.get("messages").and_then(|v| v.as_array()) { if let Some(first) = msgs.first() { let s = first.to_string(); hasher.update(&s.as_bytes()[..s.len().min(256)]); } }
    else if let Some(inp) = body_json.get("input") { let s = inp.to_string(); hasher.update(&s.as_bytes()[..s.len().min(256)]); }
    let dig = hasher.finalize();
    format!("fp:{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}", dig[0], dig[1], dig[2], dig[3], dig[4], dig[5], dig[6], dig[7])
}

fn resolve_candidates(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str) -> (Vec<ResolvedCandidate>, bool) {
    let req_m = requested_model.trim();
    let now = now_ms();
    let mut cands: Vec<ResolvedCandidate> = Vec::new();
    if req_m.eq_ignore_ascii_case("auto") {
        for (idx, r) in cfg.routes.iter().enumerate() {
            let mut best_m: Option<(String, bool, u32)> = None;
            for m in &r.models {
                let ver = r.is_verified_model(m);
                let fr = flagship_rank(m);
                let better = match &best_m { None => true, Some((_, b_ver, b_fr)) => (ver && !*b_ver) || (ver == *b_ver && fr < *b_fr) };
                if better { best_m = Some((m.clone(), ver, fr)); }
            }
            if let Some((m, ver, fr)) = best_m {
                let rk = r.route_key();
                let ck = format!("{}|{}", rk, m);
                let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false) || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false);
                let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 });
                cands.push(ResolvedCandidate { route: r.clone(), actual_model: m, verified: ver, cooled_down: cooled, score_ms: (fr as u64) * 100 + ewma.saturating_add(fail_pen), orig_idx: idx });
            }
        }
    } else if let Some(stripped) = req_m.strip_prefix("auto/").or_else(|| req_m.strip_prefix("AUTO/")) {
        let inner = stripped.trim();
        for (idx, r) in cfg.routes.iter().enumerate() {
            if let Some(actual) = r.matched_model_name(inner) {
                let rk = r.route_key();
                let ck = format!("{}|{}", rk, actual);
                let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false) || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false);
                let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 });
                cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms: ewma.saturating_add(fail_pen), orig_idx: idx });
            }
        }
    } else {
        let mut matched_explicit = false;
        if let Some((prefix, rest)) = req_m.split_once('/') {
            let p_trim = prefix.trim();
            let rest_trim = rest.trim();
            if !p_trim.is_empty() && !rest_trim.is_empty() {
                for (idx, r) in cfg.routes.iter().enumerate() {
                    let slug = r.effective_slug();
                    if slug.eq_ignore_ascii_case(p_trim) || r.st_name.eq_ignore_ascii_case(p_trim) || r.st_id.eq_ignore_ascii_case(p_trim) {
                        matched_explicit = true;
                        if r.is_deleted_model(rest_trim) { continue; }
                        let actual = r.matched_model_name(rest_trim).unwrap_or_else(|| rest_trim.to_string());
                        let rk = r.route_key();
                        let ck = format!("{}|{}", rk, actual);
                        let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false) || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false);
                        let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                        let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 });
                        cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms: ewma.saturating_add(fail_pen), orig_idx: idx });
                    }
                }
            }
        }
        if !matched_explicit {
            for (idx, r) in cfg.routes.iter().enumerate() {
                if let Some(actual) = r.matched_model_name(req_m) {
                    let rk = r.route_key();
                    let ck = format!("{}|{}", rk, actual);
                    let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false) || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false);
                    let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                    let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 });
                    cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms: ewma.saturating_add(fail_pen), orig_idx: idx });
                }
            }
        }
    }
    if cands.is_empty() { return (cands, false); }
    match cfg.strategy.as_str() {
        "order" => cands.sort_by_key(|c| (c.cooled_down, c.orig_idx)),
        "cost" => cands.sort_by_key(|c| (c.cooled_down, c.route.cost_tier, !c.verified, c.score_ms, c.orig_idx)),
        "rotate" => {
            cands.sort_by_key(|c| (c.cooled_down, c.orig_idx));
            let healthy_n = cands.iter().filter(|c| !c.cooled_down).count();
            if healthy_n > 1 {
                let counter = RR_MAP.entry(req_m.to_ascii_lowercase()).or_insert_with(|| AtomicU64::new(0));
                let step = (counter.fetch_add(1, Ordering::Relaxed) as usize) % healthy_n;
                cands[..healthy_n].rotate_left(step);
            }
        }
        _ => cands.sort_by_key(|c| (c.cooled_down, !c.verified, c.score_ms, c.orig_idx)),
    }
    let mut affinity_hit = false;
    if cfg.affinity && !session_fp.is_empty() && cands.len() > 1 {
        if let Some(aff) = AFFINITY_MAP.get(session_fp) {
            let (pref_rk, exp_at) = aff.value().clone();
            if exp_at > now {
                if let Some(pos) = cands.iter().position(|c| c.route.route_key() == pref_rk && !c.cooled_down) {
                    if pos > 0 { let picked = cands.remove(pos); cands.insert(0, picked); }
                    affinity_hit = true;
                }
            }
        }
    }
    (cands, affinity_hit)
}

fn extract_text_from_blocks(v: &Value) -> String {
    if let Some(s) = v.as_str() { return s.to_string(); }
    if let Some(arr) = v.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(|x| x.as_str()) { parts.push(t.to_string()); }
            else if let Some(s) = item.as_str() { parts.push(s.to_string()); }
        }
        return parts.join("\n");
    }
    String::new()
}

fn translate_anthropic_req_to_openai(req_body: &Value, actual_model: &str) -> Value {
    let mut out = Map::new();
    out.insert("model".to_string(), Value::String(actual_model.to_string()));
    if let Some(st) = req_body.get("stream").and_then(|v| v.as_bool()) { out.insert("stream".to_string(), Value::Bool(st)); }
    if let Some(mt) = req_body.get("max_tokens").and_then(|v| v.as_u64()) { out.insert("max_tokens".to_string(), json!(mt)); }
    if let Some(temp) = req_body.get("temperature").and_then(|v| v.as_f64()) { out.insert("temperature".to_string(), json!(temp)); }
    if let Some(tp) = req_body.get("top_p").and_then(|v| v.as_f64()) { out.insert("top_p".to_string(), json!(tp)); }
    if let Some(stops) = req_body.get("stop_sequences") { out.insert("stop".to_string(), stops.clone()); }
    let mut msgs: Vec<Value> = Vec::new();
    if let Some(sys) = req_body.get("system") {
        let sys_txt = extract_text_from_blocks(sys);
        if !sys_txt.trim().is_empty() { msgs.push(json!({"role": "system", "content": sys_txt})); }
    }
    if let Some(in_msgs) = req_body.get("messages").and_then(|v| v.as_array()) {
        for m in in_msgs {
            let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
            let content = m.get("content");
            if let Some(arr) = content.and_then(|c| c.as_array()) {
                let mut text_parts: Vec<Value> = Vec::new();
                let mut think_parts: Vec<String> = Vec::new();
                let mut tool_calls: Vec<Value> = Vec::new();
                let mut tool_results: Vec<Value> = Vec::new();
                for blk in arr {
                    let btype = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if btype == "thinking" {
                        if let Some(th) = blk.get("thinking").and_then(|v| v.as_str()) {
                            if !th.is_empty() { think_parts.push(th.to_string()); }
                        }
                    } else if btype == "text" {
                        if let Some(t) = blk.get("text").and_then(|v| v.as_str()) { text_parts.push(json!({"type": "text", "text": t})); }
                    } else if btype == "image" {
                        if let Some(src) = blk.get("source").and_then(|v| v.as_object()) {
                            let mt = src.get("media_type").and_then(|v| v.as_str()).unwrap_or("image/png");
                            let dat = src.get("data").and_then(|v| v.as_str()).unwrap_or("");
                            if !dat.is_empty() { text_parts.push(json!({"type": "image_url", "image_url": {"url": format!("data:{};base64,{}", mt, dat)}})); }
                        }
                    } else if btype == "tool_use" {
                        let id = blk.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let name = blk.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let args_str = blk.get("input").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                        tool_calls.push(json!({"id": id, "type": "function", "function": {"name": name, "arguments": args_str}}));
                    } else if btype == "tool_result" {
                        let tid = blk.get("tool_use_id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let res_txt = blk.get("content").map(extract_text_from_blocks).unwrap_or_default();
                        tool_results.push(json!({"role": "tool", "tool_call_id": tid, "content": res_txt}));
                    }
                }
                for tr in tool_results { msgs.push(tr); }
                if role == "assistant" && !tool_calls.is_empty() {
                    let joined_txt = text_parts.iter().filter_map(|p| p.get("text").and_then(|v| v.as_str())).collect::<Vec<_>>().join("\n");
                    let mut am = json!({"role": "assistant", "tool_calls": tool_calls});
                    am["content"] = if !joined_txt.is_empty() { Value::String(joined_txt) } else { Value::String(String::new()) };
                    if !think_parts.is_empty() { am["reasoning_content"] = Value::String(think_parts.join("\n")); }
                    msgs.push(am);
                } else if !text_parts.is_empty() || (role == "assistant" && !think_parts.is_empty()) {
                    if text_parts.iter().all(|p| p.get("type").and_then(|v| v.as_str()) == Some("text")) {
                        let joined = text_parts.iter().filter_map(|p| p.get("text").and_then(|v| v.as_str())).collect::<Vec<_>>().join("\n");
                        let mut mm = json!({"role": role, "content": joined});
                        if role == "assistant" && !think_parts.is_empty() { mm["reasoning_content"] = Value::String(think_parts.join("\n")); }
                        msgs.push(mm);
                    } else { msgs.push(json!({"role": role, "content": text_parts})); }
                }
            } else if let Some(s) = content.and_then(|c| c.as_str()) { msgs.push(json!({"role": role, "content": s})); }
        }
    }
    out.insert("messages".to_string(), Value::Array(msgs));
    if let Some(tools) = req_body.get("tools").and_then(|v| v.as_array()) {
        let mut o_tools = Vec::new();
        for t in tools {
            let name = t.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.is_empty() { continue; }
            let desc = t.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let params = t.get("input_schema").cloned().unwrap_or_else(|| json!({"type": "object", "properties": {}}));
            o_tools.push(json!({"type": "function", "function": {"name": name, "description": desc, "parameters": params}}));
        }
        if !o_tools.is_empty() { out.insert("tools".to_string(), Value::Array(o_tools)); }
    }
    Value::Object(out)
}

fn translate_openai_req_to_anthropic(req_body: &Value, actual_model: &str) -> Value {
    let mut out = Map::new();
    out.insert("model".to_string(), Value::String(actual_model.to_string()));
    let max_tok = req_body.get("max_tokens").or_else(|| req_body.get("max_completion_tokens")).and_then(|v| v.as_u64()).unwrap_or(4096);
    out.insert("max_tokens".to_string(), json!(max_tok));
    if let Some(st) = req_body.get("stream").and_then(|v| v.as_bool()) { out.insert("stream".to_string(), Value::Bool(st)); }
    if let Some(temp) = req_body.get("temperature").and_then(|v| v.as_f64()) { out.insert("temperature".to_string(), json!(temp)); }
    if let Some(tp) = req_body.get("top_p").and_then(|v| v.as_f64()) { out.insert("top_p".to_string(), json!(tp)); }
    if let Some(stop) = req_body.get("stop") {
        if let Some(s) = stop.as_str() { out.insert("stop_sequences".to_string(), json!([s])); }
        else if stop.is_array() { out.insert("stop_sequences".to_string(), stop.clone()); }
    }
    let mut sys_parts: Vec<String> = Vec::new();
    let mut c_msgs: Vec<Value> = Vec::new();
    let push_merged = |list: &mut Vec<Value>, role: &str, mut new_blks: Vec<Value>| {
        if new_blks.is_empty() { return; }
        if let Some(last) = list.last_mut() {
            if last.get("role").and_then(|v| v.as_str()) == Some(role) {
                if let Some(arr) = last.get_mut("content").and_then(|v| v.as_array_mut()) {
                    arr.append(&mut new_blks);
                    return;
                } else if let Some(prev_s) = last.get("content").and_then(|v| v.as_str()).map(|s| s.to_string()) {
                    let mut merged = vec![json!({"type": "text", "text": prev_s})];
                    merged.append(&mut new_blks);
                    last["content"] = Value::Array(merged);
                    return;
                }
            }
        }
        list.push(json!({"role": role, "content": new_blks}));
    };
    if let Some(in_msgs) = req_body.get("messages").and_then(|v| v.as_array()) {
        for m in in_msgs {
            let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
            if role == "system" || role == "developer" {
                let s = m.get("content").map(extract_text_from_blocks).unwrap_or_default();
                if !s.trim().is_empty() { sys_parts.push(s); }
                continue;
            }
            if role == "tool" {
                let tid = m.get("tool_call_id").and_then(|v| v.as_str()).unwrap_or("call_1");
                let txt = m.get("content").map(extract_text_from_blocks).unwrap_or_default();
                push_merged(&mut c_msgs, "user", vec![json!({"type": "tool_result", "tool_use_id": tid, "content": txt})]);
                continue;
            }
            if role == "assistant" {
                let mut blks: Vec<Value> = Vec::new();
                let txt = m.get("content").map(extract_text_from_blocks).unwrap_or_default();
                if !txt.is_empty() { blks.push(json!({"type": "text", "text": txt})); }
                if let Some(tcs) = m.get("tool_calls").and_then(|v| v.as_array()) {
                    for tc in tcs {
                        let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                        let arg_raw = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
                        let inp: Value = serde_json::from_str(arg_raw).unwrap_or_else(|_| json!({}));
                        blks.push(json!({"type": "tool_use", "id": id, "name": fname, "input": inp}));
                    }
                }
                if !blks.is_empty() { push_merged(&mut c_msgs, "assistant", blks); }
                continue;
            }
            if let Some(arr) = m.get("content").and_then(|v| v.as_array()) {
                let mut u_blks = Vec::new();
                for part in arr {
                    let pt = part.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if pt == "text" { if let Some(t) = part.get("text").and_then(|v| v.as_str()) { u_blks.push(json!({"type": "text", "text": t})); } }
                    else if pt == "image_url" {
                        if let Some(u) = part.get("image_url").and_then(|x| x.get("url")).and_then(|v| v.as_str()) {
                            if let Some(rest) = u.strip_prefix("data:") {
                                if let Some((mime_part, b64)) = rest.split_once(";base64,") {
                                    u_blks.push(json!({"type": "image", "source": {"type": "base64", "media_type": mime_part, "data": b64}}));
                                }
                            }
                        }
                    }
                }
                if !u_blks.is_empty() { push_merged(&mut c_msgs, "user", u_blks); }
            } else {
                let utxt = m.get("content").and_then(|v| v.as_str()).unwrap_or(" ");
                push_merged(&mut c_msgs, "user", vec![json!({"type": "text", "text": utxt})]);
            }
        }
    }
    if !sys_parts.is_empty() { out.insert("system".to_string(), Value::String(sys_parts.join("\n\n"))); }
    out.insert("messages".to_string(), Value::Array(c_msgs));
    if let Some(tools) = req_body.get("tools").and_then(|v| v.as_array()) {
        let mut a_tools = Vec::new();
        for t in tools {
            if let Some(f) = t.get("function") {
                let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() { continue; }
                let desc = f.get("description").and_then(|v| v.as_str()).unwrap_or("");
                let schema = f.get("parameters").cloned().unwrap_or_else(|| json!({"type": "object", "properties": {}}));
                a_tools.push(json!({"name": name, "description": desc, "input_schema": schema}));
            }
        }
        if !a_tools.is_empty() { out.insert("tools".to_string(), Value::Array(a_tools)); }
    }
    Value::Object(out)
}

fn translate_openai_resp_to_anthropic(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let id = resp_json.get("id").and_then(|v| v.as_str()).map(|s| format!("msg_{}", s)).unwrap_or_else(|| format!("msg_gw_{}", now_ms()));
    let ch = resp_json.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first());
    let msg = ch.and_then(|c| c.get("message"));
    let stop_reason = match ch.and_then(|c| c.get("finish_reason")).and_then(|v| v.as_str()).unwrap_or("stop") {
        "length" => "max_tokens", "tool_calls" => "tool_use", _ => "end_turn",
    };
    let mut content: Vec<Value> = Vec::new();
    if let Some(rc) = msg.and_then(|m| m.get("reasoning_content")).and_then(|v| v.as_str()) { if !rc.is_empty() { content.push(json!({"type": "thinking", "thinking": rc})); } }
    if let Some(txt) = msg.and_then(|m| m.get("content")).and_then(|v| v.as_str()) { if !txt.is_empty() { content.push(json!({"type": "text", "text": txt})); } }
    if let Some(tcs) = msg.and_then(|m| m.get("tool_calls")).and_then(|v| v.as_array()) {
        for tc in tcs {
            let tid = tc.get("id").and_then(|v| v.as_str()).unwrap_or("toolu_1");
            let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
            let arg_s = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
            let inp: Value = serde_json::from_str(arg_s).unwrap_or_else(|_| json!({}));
            content.push(json!({"type": "tool_use", "id": tid, "name": fname, "input": inp}));
        }
    }
    if content.is_empty() { content.push(json!({"type": "text", "text": ""})); }
    let in_tok = resp_json.get("usage").and_then(|u| u.get("prompt_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let out_tok = resp_json.get("usage").and_then(|u| u.get("completion_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    (json!({
        "id": id, "type": "message", "role": "assistant", "model": requested_model, "content": content,
        "stop_reason": stop_reason, "stop_sequence": Value::Null, "usage": {"input_tokens": in_tok, "output_tokens": out_tok}
    }), in_tok, out_tok)
}

fn translate_anthropic_resp_to_openai(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let id = resp_json.get("id").and_then(|v| v.as_str()).map(|s| format!("chatcmpl_{}", s)).unwrap_or_else(|| format!("chatcmpl_gw_{}", now_ms()));
    let finish_reason = match resp_json.get("stop_reason").and_then(|v| v.as_str()).unwrap_or("end_turn") {
        "max_tokens" => "length", "tool_use" => "tool_calls", _ => "stop",
    };
    let mut texts = Vec::new();
    let mut thinks = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(arr) = resp_json.get("content").and_then(|v| v.as_array()) {
        for blk in arr {
            let bt = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if bt == "text" { if let Some(t) = blk.get("text").and_then(|v| v.as_str()) { texts.push(t.to_string()); } }
            else if bt == "thinking" { if let Some(t) = blk.get("thinking").and_then(|v| v.as_str()) { thinks.push(t.to_string()); } }
            else if bt == "tool_use" {
                let tid = blk.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                let fname = blk.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let arg_s = blk.get("input").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                tool_calls.push(json!({"id": tid, "type": "function", "function": {"name": fname, "arguments": arg_s}}));
            }
        }
    }
    let mut msg = Map::new();
    msg.insert("role".to_string(), Value::String("assistant".to_string()));
    msg.insert("content".to_string(), Value::String(texts.join("")));
    if !thinks.is_empty() { msg.insert("reasoning_content".to_string(), Value::String(thinks.join(""))); }
    if !tool_calls.is_empty() { msg.insert("tool_calls".to_string(), Value::Array(tool_calls)); }
    let in_tok = resp_json.get("usage").and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let out_tok = resp_json.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    (json!({
        "id": id, "object": "chat.completion", "created": now_secs(), "model": requested_model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish_reason}],
        "usage": {"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok}
    }), in_tok, out_tok)
}

fn extract_usage_tokens(v: &Value) -> (u64, u64) {
    if let Some(u) = v.get("usage") {
        let p = u.get("prompt_tokens").or_else(|| u.get("input_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("completion_tokens").or_else(|| u.get("output_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        return (p, c);
    }
    (0, 0)
}

async fn emit_anthropic_json_as_sse(stream: &mut TcpStream, msg_json: &Value) {
    let msg_id = msg_json.get("id").and_then(|v| v.as_str()).unwrap_or("msg_gw");
    let model = msg_json.get("model").and_then(|v| v.as_str()).unwrap_or("");
    let in_tok = msg_json.get("usage").and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let out_tok = msg_json.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let stop_reason = msg_json.get("stop_reason").and_then(|v| v.as_str()).unwrap_or("end_turn");
    let start_ev = format!("event: message_start\ndata: {}\n\n", json!({"type": "message_start", "message": {"id": msg_id, "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": Value::Null, "stop_sequence": Value::Null, "usage": {"input_tokens": in_tok, "output_tokens": 0}}}));
    if !write_chunk(stream, start_ev.as_bytes()).await { return; }
    if let Some(arr) = msg_json.get("content").and_then(|v| v.as_array()) {
        for (idx, blk) in arr.iter().enumerate() {
            let bt = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if bt == "thinking" {
                let th = blk.get("thinking").and_then(|v| v.as_str()).unwrap_or("");
                let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": idx, "content_block": {"type": "thinking", "thinking": ""}})).as_bytes()).await;
                if !th.is_empty() { let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": idx, "delta": {"type": "thinking_delta", "thinking": th}})).as_bytes()).await; }
                let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": idx})).as_bytes()).await;
            } else if bt == "tool_use" {
                let tid = blk.get("id").and_then(|v| v.as_str()).unwrap_or("toolu_1");
                let name = blk.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let inp_s = blk.get("input").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": idx, "content_block": {"type": "tool_use", "id": tid, "name": name, "input": {}}})).as_bytes()).await;
                let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": idx, "delta": {"type": "input_json_delta", "partial_json": inp_s}})).as_bytes()).await;
                let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": idx})).as_bytes()).await;
            } else {
                let txt = blk.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await;
                if !txt.is_empty() { let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": idx, "delta": {"type": "text_delta", "text": txt}})).as_bytes()).await; }
                let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": idx})).as_bytes()).await;
            }
        }
    }
    let tail = format!("event: message_delta\ndata: {}\n\nevent: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n", json!({"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": Value::Null}, "usage": {"output_tokens": out_tok}}));
    let _ = write_chunk(stream, tail.as_bytes()).await;
}

async fn emit_openai_json_as_sse(stream: &mut TcpStream, resp_json: &Value, requested_model: &str) {
    let cid = resp_json.get("id").and_then(|v| v.as_str()).unwrap_or("chatcmpl_gw");
    let created = resp_json.get("created").and_then(|v| v.as_u64()).unwrap_or_else(now_secs);
    let ch = resp_json.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first());
    let msg = ch.and_then(|c| c.get("message"));
    let fr = ch.and_then(|c| c.get("finish_reason")).and_then(|v| v.as_str()).unwrap_or("stop");
    if let Some(rc) = msg.and_then(|m| m.get("reasoning_content")).and_then(|v| v.as_str()) {
        if !rc.is_empty() {
            let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"role": "assistant", "reasoning_content": rc}, "finish_reason": Value::Null}]})).as_bytes()).await;
        }
    }
    if let Some(txt) = msg.and_then(|m| m.get("content")).and_then(|v| v.as_str()) {
        if !txt.is_empty() {
            let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"role": "assistant", "content": txt}, "finish_reason": Value::Null}]})).as_bytes()).await;
        }
    }
    if let Some(tcs) = msg.and_then(|m| m.get("tool_calls")).and_then(|v| v.as_array()) {
        for (ti, tc) in tcs.iter().enumerate() {
            let tid = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
            let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
            let fargs = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
            let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [{"index": ti, "id": tid, "type": "function", "function": {"name": fname, "arguments": fargs}}]}, "finish_reason": Value::Null}]})).as_bytes()).await;
        }
    }
    let mut fin_chunk = json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]});
    if let Some(u) = resp_json.get("usage") { fin_chunk["usage"] = u.clone(); }
    let _ = write_chunk(stream, format!("data: {}\n\n", fin_chunk).as_bytes()).await;
    let _ = write_chunk(stream, b"data: [DONE]\n\n").await;
}

async fn stream_translate_openai_to_anthropic<S, B, E>(stream: &mut TcpStream, first_chunk: &[u8], mut byte_stream: S, requested_model: &str) -> (u64, u64)
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let msg_id = format!("msg_gw_{}", now_ms());
    let start_ev = format!("event: message_start\ndata: {}\n\n", json!({"type": "message_start", "message": {"id": msg_id, "type": "message", "role": "assistant", "model": requested_model, "content": [], "stop_reason": Value::Null, "stop_sequence": Value::Null, "usage": {"input_tokens": 0, "output_tokens": 0}}}));
    if !write_chunk(stream, start_ev.as_bytes()).await { return (0, 0); }
    let mut text_started = false;
    let mut think_started = false;
    let mut text_idx = 0usize;
    let mut think_idx = 0usize;
    let mut next_idx = 0usize;
    // Map OpenAI tool_call index -> (anthropic_block_idx, started, id, name, pending_args, closed)
    let mut tool_slots: BTreeMap<usize, (usize, bool, String, String, String, bool)> = BTreeMap::new();
    let mut saw_tool_calls = false;
    let mut stop_reason = "end_turn".to_string();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            carry_bytes.extend_from_slice(&fb);
        } else {
            match timeout(Duration::from_secs(SSE_CHUNK_IDLE_SECS), byte_stream.next()).await {
                Ok(Some(Ok(b))) => carry_bytes.extend_from_slice(b.as_ref()),
                _ => break,
            }
        }
        while let Some(nl) = carry_bytes.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = carry_bytes.drain(..=nl).collect();
            let line = String::from_utf8_lossy(&line_bytes).trim().to_string();
            if !line.starts_with("data:") { continue; }
            let payload = line[5..].trim();
            if payload == "[DONE]" || payload.is_empty() { continue; }
            let j: Value = match serde_json::from_str(payload) { Ok(v) => v, Err(_) => continue };
            let (pt, ct) = extract_usage_tokens(&j);
            if pt > 0 { in_tok = pt; }
            if ct > 0 { out_tok = ct; }
            if let Some(ch) = j.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                if let Some(fr) = ch.get("finish_reason").and_then(|v| v.as_str()) {
                    stop_reason = match fr { "length" => "max_tokens".to_string(), "tool_calls" | "function_call" => "tool_use".to_string(), _ => "end_turn".to_string() };
                }
                if let Some(delta) = ch.get("delta") {
                    if let Some(rc) = delta.get("reasoning_content").or_else(|| delta.get("reasoning")).and_then(|v| v.as_str()) {
                        if !rc.is_empty() {
                            if !think_started {
                                think_started = true; think_idx = next_idx; next_idx += 1;
                                let ev = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": think_idx, "content_block": {"type": "thinking", "thinking": ""}}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                            }
                            let ev = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": think_idx, "delta": {"type": "thinking_delta", "thinking": rc}}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                        }
                    }
                    if let Some(txt) = delta.get("content").and_then(|v| v.as_str()) {
                        if !txt.is_empty() {
                            if think_started {
                                think_started = false;
                                let ev = format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": think_idx}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                            }
                            if !text_started {
                                text_started = true; text_idx = next_idx; next_idx += 1;
                                let ev = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                            }
                            let ev = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                        }
                    }
                    if let Some(tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                        if !tcs.is_empty() {
                            saw_tool_calls = true;
                            if think_started {
                                think_started = false;
                                let ev = format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": think_idx}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                            }
                            if text_started {
                                text_started = false;
                                let ev = format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                            }
                            for (pos_i, tc) in tcs.iter().enumerate() {
                                let oai_idx = tc.get("index").and_then(|v| v.as_u64()).map(|u| u as usize).unwrap_or(pos_i);
                                let tid_delta = tc.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                let name_delta = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                                let arg_delta = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("");
                                let entry = tool_slots.entry(oai_idx).or_insert_with(|| {
                                    let b_idx = next_idx; next_idx += 1;
                                    (b_idx, false, format!("toolu_gw_{}_{}", now_ms(), b_idx), String::new(), String::new(), false)
                                });
                                if !tid_delta.is_empty() { entry.2 = tid_delta.to_string(); }
                                if !name_delta.is_empty() {
                                    if entry.3.is_empty() { entry.3 = name_delta.to_string(); }
                                    else if name_delta.starts_with(&entry.3) { entry.3 = name_delta.to_string(); }
                                    else if !entry.3.starts_with(name_delta) { entry.3.push_str(name_delta); }
                                }
                                if !entry.1 && !entry.3.is_empty() {
                                    entry.1 = true;
                                    let ev_s = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": entry.0, "content_block": {"type": "tool_use", "id": entry.2, "name": entry.3, "input": {}}}));
                                    if !write_chunk(stream, ev_s.as_bytes()).await { return (in_tok, out_tok); }
                                    if !entry.4.is_empty() {
                                        let flushed = std::mem::take(&mut entry.4);
                                        let ev_p = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": entry.0, "delta": {"type": "input_json_delta", "partial_json": flushed}}));
                                        if !write_chunk(stream, ev_p.as_bytes()).await { return (in_tok, out_tok); }
                                    }
                                }
                                if !arg_delta.is_empty() {
                                    if entry.1 {
                                        let ev_d = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": entry.0, "delta": {"type": "input_json_delta", "partial_json": arg_delta}}));
                                        if !write_chunk(stream, ev_d.as_bytes()).await { return (in_tok, out_tok); }
                                    } else {
                                        entry.4.push_str(arg_delta);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if think_started { let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": think_idx})).as_bytes()).await; }
    if text_started { let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx})).as_bytes()).await; }
    for (_, (b_idx, started, tid, name, pend, closed)) in tool_slots.into_iter() {
        if closed { continue; }
        let mut was_started = started;
        if !was_started && !name.is_empty() {
            was_started = true;
            let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": b_idx, "content_block": {"type": "tool_use", "id": tid, "name": name, "input": {}}})).as_bytes()).await;
            if !pend.is_empty() {
                let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": b_idx, "delta": {"type": "input_json_delta", "partial_json": pend}})).as_bytes()).await;
            }
        }
        if was_started {
            let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": b_idx})).as_bytes()).await;
        }
    }
    if saw_tool_calls && stop_reason == "end_turn" { stop_reason = "tool_use".to_string(); }
    let tail = format!("event: message_delta\ndata: {}\n\nevent: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n", json!({"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": Value::Null}, "usage": {"output_tokens": out_tok}}));
    let _ = write_chunk(stream, tail.as_bytes()).await;
    (in_tok, out_tok)
}

async fn stream_translate_anthropic_to_openai<S, B, E>(stream: &mut TcpStream, first_chunk: &[u8], mut byte_stream: S, requested_model: &str) -> (u64, u64)
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let cid = format!("chatcmpl_gw_{}", now_ms());
    let created = now_secs();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut sent_done = false;
    let mut sent_role = false;
    let mut tool_idx_map: HashMap<usize, usize> = HashMap::new();
    let mut next_tool_idx = 0usize;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            carry_bytes.extend_from_slice(&fb);
        } else {
            match timeout(Duration::from_secs(SSE_CHUNK_IDLE_SECS), byte_stream.next()).await {
                Ok(Some(Ok(b))) => carry_bytes.extend_from_slice(b.as_ref()),
                _ => break,
            }
        }
        while let Some(nl) = carry_bytes.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = carry_bytes.drain(..=nl).collect();
            let line = String::from_utf8_lossy(&line_bytes).trim().to_string();
            if !line.starts_with("data:") { continue; }
            let payload = line[5..].trim();
            if payload.is_empty() || payload == "[DONE]" { continue; }
            let j: Value = match serde_json::from_str(payload) { Ok(v) => v, Err(_) => continue };
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "message_start" {
                if let Some(it) = j.get("message").and_then(|m| m.get("usage")).and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()) { in_tok = it; }
            } else if ev_type == "content_block_start" {
                if let Some(cb) = j.get("content_block") {
                    if cb.get("type").and_then(|v| v.as_str()) == Some("tool_use") {
                        let blk_idx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                        let oai_tidx = next_tool_idx;
                        next_tool_idx += 1;
                        tool_idx_map.insert(blk_idx, oai_tidx);
                        let tid = cb.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let name = cb.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let mut delta_obj = json!({"tool_calls": [{"index": oai_tidx, "id": tid, "type": "function", "function": {"name": name, "arguments": ""}}]});
                        if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                    }
                }
            } else if ev_type == "content_block_delta" {
                if let Some(d) = j.get("delta") {
                    let dt = d.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if dt == "text_delta" {
                        if let Some(txt) = d.get("text").and_then(|v| v.as_str()) {
                            let mut delta_obj = json!({"content": txt});
                            if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                        }
                    } else if dt == "thinking_delta" {
                        if let Some(th) = d.get("thinking").and_then(|v| v.as_str()) {
                            let mut delta_obj = json!({"reasoning_content": th});
                            if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                        }
                    } else if dt == "input_json_delta" {
                        if let Some(pj) = d.get("partial_json").and_then(|v| v.as_str()) {
                            let blk_idx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                            let oai_tidx = *tool_idx_map.get(&blk_idx).unwrap_or(&0);
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": oai_tidx, "function": {"arguments": pj}}]}, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                        }
                    }
                }
            } else if ev_type == "message_delta" {
                if let Some(ot) = j.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()) { out_tok = ot; }
                let sr = j.get("delta").and_then(|d| d.get("stop_reason")).and_then(|v| v.as_str()).unwrap_or("end_turn");
                let fr = match sr { "max_tokens" => "length", "tool_use" => "tool_calls", _ => "stop" };
                let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]})).as_bytes()).await;
            } else if ev_type == "message_stop" {
                sent_done = true;
                let _ = write_chunk(stream, b"data: [DONE]\n\n").await;
            }
        }
    }
    if !sent_done { let _ = write_chunk(stream, b"data: [DONE]\n\n").await; }
    (in_tok, out_tok)
}

fn decide_upstream_shape(cand: &ResolvedCandidate, client_shape: &str, cross_protocol: bool) -> &'static str {
    if !cross_protocol {
        return match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" };
    }
    let pref = cand.route.preferred_shape_for(&cand.actual_model);
    if client_shape == "messages" && pref == "chat" { return "chat"; }
    if client_shape == "chat" && pref == "messages" { return "messages"; }
    match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" }
}

fn build_upstream_target_and_headers(cand: &ResolvedCandidate, shape: &str, want_stream: bool, body_json: &mut Value) -> (String, HeaderMap) {
    let r = &cand.route;
    let fk = family_key_of(&cand.actual_model);
    let slot = r.probe_cache.get(fk).and_then(|v| v.as_object());
    let slot_ua = slot.and_then(|s| s.get("ua")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_path = slot.and_then(|s| s.get("path")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_shape = slot.and_then(|s| s.get("shape")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_compat = slot.and_then(|s| s.get("compat")).and_then(|v| v.as_str()).unwrap_or("");
    let eff_compat = if !slot_compat.is_empty() { slot_compat } else { r.probe_compat.as_str() };
    let no_beta = eff_compat.split(',').any(|t| t == "no_beta");
    let bearer_auth = eff_compat.split(',').any(|t| t == "bearer_auth");
    let cc_billing = eff_compat.split(',').any(|t| t == "cc_billing");

    let raw_ua = if !slot_ua.is_empty() { slot_ua }
        else if !r.default_ua.is_empty() { r.default_ua.as_str() }
        else if shape == "messages" || fk == "claude" { CLAUDE_CLI_UA }
        else if shape == "responses" || fk == "codex" { CODEX_CLI_UA }
        else { "OpenAI/JS 4.77.0" };
    let eff_ua = if raw_ua.starts_with("claude-cli/") { CLAUDE_CLI_UA.to_string() }
        else if raw_ua.starts_with("codex_cli_rs/") { CODEX_CLI_UA.to_string() }
        else { raw_ua.to_string() };

    let base = r.api_base.trim_end_matches('/');
    let root_base = base.strip_suffix("/v1").unwrap_or(base);
    let use_learned_path = if !slot_path.is_empty() && (slot_shape.is_empty() || slot_shape == shape) { Some(slot_path) }
        else if !r.probe_path.is_empty() && r.probe_shape == shape { Some(r.probe_path.as_str()) }
        else { None };
    let mut url = match use_learned_path {
        Some(p) if p.starts_with('/') => format!("{}{}", root_base, p),
        _ => match shape { "messages" => format!("{}/messages", base), "responses" => format!("{}/responses", base), "completions" => format!("{}/completions", base), _ => format!("{}/chat/completions", base) },
    };
    if shape == "messages" && eff_ua.starts_with("claude-cli") && !no_beta && !url.contains('?') { url.push_str("?beta=true"); }

    if let Some(obj) = body_json.as_object_mut() {
        obj.insert("model".to_string(), Value::String(cand.actual_model.clone()));
        if shape == "messages" && eff_ua.starts_with("claude-cli") {
            let need_uid = obj.get("metadata").and_then(|m| m.get("user_id")).and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true);
            if need_uid {
                let mut h = Sha256::new();
                h.update(r.route_key().as_bytes());
                let d = h.finalize();
                let mut hex64 = String::with_capacity(64);
                for b in d.iter() { hex64.push_str(&format!("{:02x}", b)); }
                let uid_val = format!(
                    "user_{}_account_{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-a{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}_session_{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-9{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                    hex64, d[0], d[1], d[2], d[3], d[4], d[5], d[6] & 0x0f, d[7], d[8] & 0x0f, d[9], d[10], d[11], d[12], d[13], d[14], d[15],
                    d[16], d[17], d[18], d[19], d[20], d[21], d[22] & 0x0f, d[23], d[24] & 0x0f, d[25], d[26], d[27], d[28], d[29], d[30], d[31]
                );
                match obj.get_mut("metadata").and_then(|m| m.as_object_mut()) {
                    Some(meta_obj) => { meta_obj.insert("user_id".to_string(), Value::String(uid_val)); }
                    None => { obj.insert("metadata".to_string(), json!({"user_id": uid_val})); }
                }
            }
        }
        if shape == "messages" && cc_billing {
            let billing_blk = json!({"type": "text", "text": "x-anthropic-billing-header: cc_version=2.1.353; cc_entrypoint=cli; cch=00000;"});
            match obj.get_mut("system") {
                Some(Value::Array(arr)) => { if !arr.iter().any(|x| x.get("text").and_then(|v| v.as_str()).map(|s| s.contains("x-anthropic-billing-header")).unwrap_or(false)) { arr.insert(0, billing_blk); } }
                Some(Value::String(s)) => { let prev = s.clone(); obj.insert("system".to_string(), Value::Array(vec![billing_blk, json!({"type": "text", "text": prev})])); }
                _ => { obj.insert("system".to_string(), Value::Array(vec![billing_blk, json!({"type": "text", "text": "You are Claude Code, Anthropic's official CLI for Claude.", "cache_control": {"type": "ephemeral"}})])); }
            }
        }
    }
    let mut hmap = HeaderMap::new();
    hmap.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("application/json"));
    hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static(if shape == "messages" || !want_stream { "application/json" } else { "text/event-stream, application/json" }));
    let hdr_req = json!({"ua": eff_ua, "shape": shape, "stripBeta": no_beta, "uid": r.uid, "veloera": r.veloera}).to_string();
    if let Ok(hv_json) = serde_json::from_str::<Value>(&build_client_headers_json(&hdr_req)) {
        if let Some(obj) = hv_json.get("headers").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if let Some(vs) = v.as_str() {
                    if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(vs)) { hmap.insert(hn, hv); }
                }
            }
        }
    }
    if shape == "messages" {
        hmap.insert(HeaderName::from_static("anthropic-version"), HeaderValue::from_static("2023-06-01"));
        if !r.api_key.is_empty() {
            if bearer_auth {
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", r.api_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
                if !no_beta { hmap.insert(HeaderName::from_static("anthropic-beta"), HeaderValue::from_static("claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31")); }
            } else if let Ok(hv) = HeaderValue::from_str(&r.api_key) { hmap.insert(HeaderName::from_static("x-api-key"), hv); }
        }
    } else if !r.api_key.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", r.api_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
    }
    for (ck, cv) in &r.custom_headers {
        let kl = ck.trim().to_ascii_lowercase();
        if kl.is_empty() || kl == "host" || kl == "content-length" || kl == "transfer-encoding" || kl == "connection" { continue; }
        if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(ck.trim().as_bytes()), HeaderValue::from_str(cv.trim())) { hmap.insert(hn, hv); }
    }
    (url, hmap)
}

fn is_retryable_status(status: u16) -> bool {
    matches!(status, 401 | 402 | 403 | 404 | 405 | 408 | 429 | 500 | 502 | 503 | 504 | 520..=529)
}

fn is_retryable_error_body(status: u16, body: &[u8]) -> bool {
    if is_retryable_status(status) { return true; }
    if status != 400 && status != 422 && !(200..300).contains(&status) { return false; }
    let low = String::from_utf8_lossy(&body[..body.len().min(1024)]).to_ascii_lowercase();
    low.contains("no available channel")
        || low.contains("no_available_channel")
        || low.contains("model_not_found")
        || low.contains("model not found")
        || low.contains("temporarily unavailable")
        || low.contains("overloaded")
        || low.contains("rate limit")
        || low.contains("too many requests")
        || low.contains("insufficient_quota")
        || low.contains("quota exceeded")
        || low.contains("bad gateway")
        || low.contains("无可用渠道")
        || low.contains("渠道不可用")
        || low.contains("余额不足")
        || low.contains("限流")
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

fn parse_retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    let raw = headers.get("retry-after")?.to_str().ok()?.trim();
    if let Ok(secs) = raw.parse::<u64>() {
        return Some((secs.saturating_mul(1000)).clamp(5_000, COOLDOWN_MAX_MS));
    }
    None
}

fn update_ewma_latency(key: &str, sample_ms: u64) {
    let clamped = sample_ms.clamp(20, 30_000);
    LATENCY_MAP.entry(key.to_string()).and_modify(|prev| *prev = (*prev * 7 + clamped * 3) / 10).or_insert(clamped);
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
    let eff_ms = retry_after_ms.map(|ra| ra.max(backoff_ms)).unwrap_or(backoff_ms);
    COOLDOWN_MAP.insert(ck.to_string(), now + eff_ms);
    if station_wide || streak >= 3 {
        STATION_COOLDOWN_MAP.insert(route_key.to_string(), now + eff_ms.min(COOLDOWN_QUOTA_MS));
    }
}

fn record_success_health(route_key: &str, ck: &str, ttft_ms: u64) {
    COOLDOWN_MAP.remove(ck);
    FAIL_STREAK_MAP.remove(ck);
    STATION_COOLDOWN_MAP.remove(route_key);
    update_ewma_latency(ck, ttft_ms);
}

async fn handle_proxy_post(stream: &mut TcpStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, client_shape: &str) {
    let t0 = now_ms();
    let body_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => { write_json_error(stream, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
    };
    let requested_model = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model.is_empty() { write_json_error(stream, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    let want_stream = body_json.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
    let session_fp = compute_session_fingerprint(req, &requested_model, &body_json);
    let (candidates, affinity_hit) = resolve_candidates(cfg, &requested_model, &session_fp);
    if candidates.is_empty() {
        write_json_error(stream, 404, "model_not_found", &format!("未找到提供模型「{}」的可用站点，请确认已在镜站拉取模型并配置有效密钥", requested_model)).await;
        return;
    }

    let max_tries = if cfg.failover { candidates.len().min(6) } else { 1 };
    let mut attempt_trail: Vec<String> = Vec::new();
    let mut last_err_status: u16 = 502;
    let mut last_err_body: Vec<u8> = Vec::new();
    let mut last_err_ct = "application/json; charset=utf-8".to_string();
    let mut last_station = candidates[0].route.st_name.clone();
    let mut last_actual = candidates[0].actual_model.clone();

    for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let has_backup = cfg.failover && idx + 1 < max_tries;
        let primary_up_shape = decide_upstream_shape(cand, client_shape, cfg.cross_protocol);
        let mut shape_plan: Vec<&'static str> = vec![primary_up_shape];
        if cfg.cross_protocol {
            if client_shape == "messages" && primary_up_shape == "messages" { shape_plan.push("chat"); }
            else if client_shape == "chat" && primary_up_shape == "chat" { shape_plan.push("messages"); }
        }
        let rk = cand.route.route_key();
        let ck = format!("{}|{}", rk, cand.actual_model);

        for (sp_i, up_shape) in shape_plan.iter().enumerate() {
            let translated_tag = if *up_shape != client_shape { format!("{}->{}", client_shape, up_shape) } else { String::new() };
            let mut out_body = if client_shape == "messages" && *up_shape == "chat" { translate_anthropic_req_to_openai(&body_json, &cand.actual_model) }
                else if client_shape == "chat" && *up_shape == "messages" { translate_openai_req_to_anthropic(&body_json, &cand.actual_model) }
                else { body_json.clone() };
            let (target_url, hmap) = build_upstream_target_and_headers(cand, up_shape, want_stream, &mut out_body);
            if let Ok(parsed) = url::Url::parse(&target_url) {
                let host = parsed.host_str().unwrap_or("");
                if !cand.route.allow_private && is_disallowed_host_literal(host) { attempt_trail.push(format!("{}(blocked)", cand.route.st_name)); break; }
            }
            let client = match get_or_build_client(&cand.route.proxy_spec, cand.route.allow_private) {
                Ok(c) => c,
                Err(_) => { attempt_trail.push(format!("{}(proxy-err)", cand.route.st_name)); break; }
            };
            let out_bytes = serde_json::to_vec(&out_body).unwrap_or_else(|_| req.body.clone());
            let req_t0 = now_ms();
            let head_timeout_secs = if want_stream {
                if has_backup { 22 } else { 60 }
            } else if has_backup {
                45
            } else {
                120
            };
            let send_res = timeout(
                Duration::from_secs(head_timeout_secs),
                client.request(Method::POST, &target_url).headers(hmap).body(out_bytes).send(),
            ).await;
            let resp = match send_res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}(net)", cand.route.st_name));
                    last_err_status = 502;
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 连接失败: {}", cand.route.st_name, e), "type": "upstream_error"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                    break;
                }
                Err(_) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}(timeout)", cand.route.st_name));
                    last_err_status = 504;
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 首字节响应超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 504, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                    break;
                }
            };
            let status = resp.status().as_u16();
            let retry_after_ms = parse_retry_after_ms(resp.headers());
            let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json; charset=utf-8").to_string();
            if !(200..300).contains(&status) {
                let err_bytes = timeout(Duration::from_secs(10), resp.bytes()).await.ok().and_then(|r| r.ok()).map(|b| b.to_vec()).unwrap_or_default();
                if sp_i + 1 < shape_plan.len() && (status == 404 || status == 405) {
                    attempt_trail.push(format!("{}({}->{})", cand.route.st_name, status, shape_plan[sp_i + 1]));
                    continue;
                }
                if is_retryable_error_body(status, &err_bytes) {
                    let (cd_ms, st_wide) = if status == 402 { (COOLDOWN_QUOTA_MS, true) }
                        else if status == 401 || status == 403 { (COOLDOWN_AUTH_MS, true) }
                        else { (COOLDOWN_RATE_LIMIT_MS, false) };
                    record_failure_cooldown(&rk, &ck, cd_ms, retry_after_ms, st_wide);
                    last_err_status = if status == 400 || status == 422 { 502 } else { status };
                } else {
                    last_err_status = status;
                }
                attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                last_err_ct = ct; last_err_body = err_bytes;
                record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, status, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                break;
            }

            let ct_low = ct.to_ascii_lowercase();
            let up_is_json = ct_low.contains("application/json") && !ct_low.contains("text/event-stream");
            let is_sse = want_stream || ct_low.contains("text/event-stream");
            let is_translated = !translated_tag.is_empty();
            let failover_used = idx > 0;
            let used_affinity = affinity_hit && idx == 0;

            if is_sse && !up_is_json {
                let mut byte_stream = resp.bytes_stream();
                let first_timeout_secs = if has_backup { 25 } else { 60 };
                let mut first_chunk: Option<Vec<u8>> = None;
                let mut first_fail_tag: Option<&'static str> = None;
                let mut first_err_payload: Vec<u8> = Vec::new();
                for _ in 0..8 {
                    match timeout(Duration::from_secs(first_timeout_secs), byte_stream.next()).await {
                        Ok(Some(Ok(b))) => {
                            if b.is_empty() { continue; }
                            if is_first_sse_chunk_error(b.as_ref()) {
                                first_fail_tag = Some("sse-err");
                                first_err_payload = b.to_vec();
                            } else {
                                first_chunk = Some(b.to_vec());
                            }
                            break;
                        }
                        Ok(Some(Err(_))) => { first_fail_tag = Some("sse-net"); break; }
                        Ok(None) => { first_fail_tag = Some("empty-sse"); break; }
                        Err(_) => { first_fail_tag = Some("ttft-timeout"); break; }
                    }
                }
                if let Some(ftag) = first_fail_tag {
                    let fcode: u16 = if ftag == "ttft-timeout" { 504 } else { 502 };
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}({})", cand.route.st_name, ftag));
                    last_err_status = fcode;
                    last_err_ct = "application/json; charset=utf-8".to_string();
                    last_err_body = if !first_err_payload.is_empty() {
                        first_err_payload
                    } else {
                        json!({"error": {"message": format!("上游站点 {} 流式首包异常 ({})", cand.route.st_name, ftag), "type": "upstream_stream_error"}}).to_string().into_bytes()
                    };
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, fcode, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                    break;
                }
                let first_bytes = first_chunk.unwrap_or_default();
                let ttft_ms = now_ms().saturating_sub(req_t0);
                record_success_health(&rk, &ck, ttft_ms);
                if cfg.affinity && !session_fp.is_empty() {
                    AFFINITY_MAP.insert(session_fp.clone(), (rk.clone(), now_ms() + AFFINITY_TTL_MS));
                    if AFFINITY_MAP.len() > 256 { let now_c = now_ms(); AFFINITY_MAP.retain(|_, (_, exp)| *exp > now_c); }
                }
                attempt_trail.push(if translated_tag.is_empty() { format!("{}(200)", cand.route.st_name) } else { format!("{}(200,{})", cand.route.st_name, translated_tag) });
                let trail_str = attempt_trail.join(" -> ");
                {
                    let st_r = GW_STATE.read().await;
                    st_r.ok_requests.fetch_add(1, Ordering::Relaxed);
                    if failover_used { st_r.failover_count.fetch_add(1, Ordering::Relaxed); }
                    if used_affinity { st_r.affinity_hits.fetch_add(1, Ordering::Relaxed); }
                    if is_translated { st_r.translated_count.fetch_add(1, Ordering::Relaxed); }
                }
                let mut extra = vec![
                    ("X-Mirror-Route", cand.route.st_name.clone()),
                    ("X-Mirror-Model", cand.actual_model.clone()),
                    ("X-Mirror-Requested-Model", requested_model.clone()),
                    ("X-Mirror-Attempts", trail_str.clone()),
                    ("X-Mirror-Affinity", if used_affinity { "hit" } else { "miss" }.to_string()),
                    ("X-Mirror-TTFT-Ms", ttft_ms.to_string()),
                ];
                if is_translated { extra.push(("X-Mirror-Translated", translated_tag.clone())); }
                let mut prompt_toks = 0u64;
                let mut comp_toks = 0u64;
                let out_ct = if is_translated { "text/event-stream; charset=utf-8" } else { ct.as_str() };
                let mut head = format!("HTTP/1.1 {} {}\r\nContent-Type: {}\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n", status, reason_phrase(status), out_ct);
                for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                head.push_str("\r\n");
                if stream.write_all(head.as_bytes()).await.is_ok() {
                    let _ = stream.flush().await;
                    if client_shape == "messages" && *up_shape == "chat" {
                        let (pt, ct2) = stream_translate_openai_to_anthropic(stream, &first_bytes, byte_stream, &requested_model).await;
                        prompt_toks = pt; comp_toks = ct2;
                    } else if client_shape == "chat" && *up_shape == "messages" {
                        let (pt, ct2) = stream_translate_anthropic_to_openai(stream, &first_bytes, byte_stream, &requested_model).await;
                        prompt_toks = pt; comp_toks = ct2;
                    } else {
                        if first_bytes.is_empty() || write_chunk(stream, &first_bytes).await {
                            while let Ok(Some(chunk_res)) = timeout(Duration::from_secs(SSE_CHUNK_IDLE_SECS), byte_stream.next()).await {
                                match chunk_res {
                                    Ok(bytes) if !bytes.is_empty() => { if !write_chunk(stream, &bytes).await { break; } }
                                    Ok(_) => {}
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                    let _ = stream.write_all(b"0\r\n\r\n").await;
                    let _ = stream.flush().await;
                }
                let total_ms = now_ms().saturating_sub(t0);
                record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, status, total_ms, is_translated, prompt_toks, comp_toks);
                push_log(GatewayLogItem {
                    at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                    station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                    failover_used, affinity_hit: used_affinity, stream: true, translated: translated_tag, client_ip: peer.ip().to_string(),
                }).await;
                return;
            }

            let body_read_timeout = if has_backup { 45 } else { 90 };
            let resp_bytes_opt = timeout(Duration::from_secs(body_read_timeout), resp.bytes()).await.ok().and_then(|r| r.ok()).map(|b| b.to_vec());
            let mut resp_bytes = match resp_bytes_opt {
                Some(b) if !b.is_empty() => b,
                _ => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}(empty-body)", cand.route.st_name));
                    last_err_status = 502;
                    last_err_ct = "application/json; charset=utf-8".to_string();
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 返回空响应体", cand.route.st_name), "type": "upstream_empty_error"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                    break;
                }
            };
            if let Ok(jv_chk) = serde_json::from_slice::<Value>(&resp_bytes) {
                if is_soft_error_json(&jv_chk) {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                    attempt_trail.push(format!("{}(200-err)", cand.route.st_name));
                    last_err_status = 502;
                    last_err_ct = "application/json; charset=utf-8".to_string();
                    last_err_body = resp_bytes;
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                    break;
                }
            }

            let elapsed_first = now_ms().saturating_sub(req_t0);
            record_success_health(&rk, &ck, elapsed_first);
            if cfg.affinity && !session_fp.is_empty() {
                AFFINITY_MAP.insert(session_fp.clone(), (rk.clone(), now_ms() + AFFINITY_TTL_MS));
                if AFFINITY_MAP.len() > 256 { let now_c = now_ms(); AFFINITY_MAP.retain(|_, (_, exp)| *exp > now_c); }
            }
            attempt_trail.push(if translated_tag.is_empty() { format!("{}(200)", cand.route.st_name) } else { format!("{}(200,{})", cand.route.st_name, translated_tag) });
            let trail_str = attempt_trail.join(" -> ");
            {
                let st_r = GW_STATE.read().await;
                st_r.ok_requests.fetch_add(1, Ordering::Relaxed);
                if failover_used { st_r.failover_count.fetch_add(1, Ordering::Relaxed); }
                if used_affinity { st_r.affinity_hits.fetch_add(1, Ordering::Relaxed); }
                if is_translated { st_r.translated_count.fetch_add(1, Ordering::Relaxed); }
            }
            let mut extra = vec![
                ("X-Mirror-Route", cand.route.st_name.clone()),
                ("X-Mirror-Model", cand.actual_model.clone()),
                ("X-Mirror-Requested-Model", requested_model.clone()),
                ("X-Mirror-Attempts", trail_str.clone()),
                ("X-Mirror-Affinity", if used_affinity { "hit" } else { "miss" }.to_string()),
                ("X-Mirror-TTFT-Ms", elapsed_first.to_string()),
            ];
            if is_translated { extra.push(("X-Mirror-Translated", translated_tag.clone())); }
            let mut prompt_toks = 0u64;
            let mut comp_toks = 0u64;

            if is_sse && up_is_json {
                if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                    if client_shape == "messages" || client_shape == "chat" {
                        let mut head = format!("HTTP/1.1 {} {}\r\nContent-Type: text/event-stream; charset=utf-8\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n", status, reason_phrase(status));
                        for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                        head.push_str("\r\n");
                        if stream.write_all(head.as_bytes()).await.is_ok() {
                            let _ = stream.flush().await;
                            if client_shape == "messages" {
                                if *up_shape == "chat" {
                                    let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv, &requested_model);
                                    prompt_toks = pt; comp_toks = ct2;
                                    emit_anthropic_json_as_sse(stream, &tr_v).await;
                                } else {
                                    let (pt, ct2) = extract_usage_tokens(&jv);
                                    prompt_toks = pt; comp_toks = ct2;
                                    emit_anthropic_json_as_sse(stream, &jv).await;
                                }
                            } else {
                                if *up_shape == "messages" {
                                    let (tr_v, pt, ct2) = translate_anthropic_resp_to_openai(&jv, &requested_model);
                                    prompt_toks = pt; comp_toks = ct2;
                                    emit_openai_json_as_sse(stream, &tr_v, &requested_model).await;
                                } else {
                                    let (pt, ct2) = extract_usage_tokens(&jv);
                                    prompt_toks = pt; comp_toks = ct2;
                                    emit_openai_json_as_sse(stream, &jv, &requested_model).await;
                                }
                            }
                            let _ = stream.write_all(b"0\r\n\r\n").await;
                            let _ = stream.flush().await;
                        }
                    } else {
                        let (pt, ct2) = extract_usage_tokens(&jv);
                        prompt_toks = pt; comp_toks = ct2;
                        write_bytes_response(stream, status, &ct, &extra, &resp_bytes).await;
                    }
                } else {
                    write_bytes_response(stream, status, &ct, &extra, &resp_bytes).await;
                }
            } else {
                let mut out_ct = ct.clone();
                if client_shape == "messages" && *up_shape == "chat" {
                    if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                        let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv, &requested_model);
                        prompt_toks = pt; comp_toks = ct2;
                        if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                    }
                } else if client_shape == "chat" && *up_shape == "messages" {
                    if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                        let (tr_v, pt, ct2) = translate_anthropic_resp_to_openai(&jv, &requested_model);
                        prompt_toks = pt; comp_toks = ct2;
                        if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                    }
                } else if ct.to_ascii_lowercase().contains("json") {
                    if let Ok(mut jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                        let (pt, ct2) = extract_usage_tokens(&jv);
                        prompt_toks = pt; comp_toks = ct2;
                        if requested_model != cand.actual_model {
                            if let Some(obj) = jv.as_object_mut() {
                                if obj.get("model").and_then(|v| v.as_str()).is_some() {
                                    obj.insert("model".to_string(), Value::String(requested_model.clone()));
                                    if let Ok(rewritten) = serde_json::to_vec(&jv) { resp_bytes = rewritten; }
                                }
                            }
                        }
                    }
                }
                write_bytes_response(stream, status, &out_ct, &extra, &resp_bytes).await;
            }
            let total_ms = now_ms().saturating_sub(t0);
            record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, status, total_ms, is_translated, prompt_toks, comp_toks);
            push_log(GatewayLogItem {
                at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                failover_used, affinity_hit: used_affinity, stream: is_sse, translated: translated_tag, client_ip: peer.ip().to_string(),
            }).await;
            return;
        }
        if !cfg.failover || !is_retryable_status(last_err_status) { break; }
    }

    let trail_str = attempt_trail.join(" -> ");
    let extra = vec![("X-Mirror-Route", last_station.clone()), ("X-Mirror-Attempts", trail_str.clone())];
    if last_err_body.is_empty() {
        let fallback = json!({"error": {"message": format!("所有候选站点均转发失败 ({})", trail_str), "type": "gateway_failover_exhausted"}}).to_string();
        write_bytes_response(stream, last_err_status, "application/json; charset=utf-8", &extra, fallback.as_bytes()).await;
    } else {
        write_bytes_response(stream, last_err_status, &last_err_ct, &extra, &last_err_body).await;
    }
    push_log(GatewayLogItem {
        at: now_ms(), path: req.path.clone(), requested_model, actual_model: last_actual,
        station_name: last_station, status: last_err_status, ms: now_ms().saturating_sub(t0),
        attempts: trail_str, failover_used: attempt_trail.len() > 1, affinity_hit: false,
        stream: want_stream, translated: String::new(), client_ip: peer.ip().to_string(),
    }).await;
}

async fn handle_client_conn(mut stream: TcpStream, peer: SocketAddr) {
    let _ = stream.set_nodelay(true);
    let cfg = { let st = GW_STATE.read().await; st.config.clone() };
    if !cfg.allow_lan && !peer.ip().is_loopback() {
        write_json_error(&mut stream, 403, "forbidden", "当前仅允许本机回环访问，请在镜站开启局域网共享").await;
        return;
    }
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err((code, msg)) => { write_json_error(&mut stream, code, "invalid_request_error", msg).await; return; }
    };
    if req.method == "OPTIONS" { write_bytes_response(&mut stream, 204, "text/plain", &[], b"").await; return; }
    { let st = GW_STATE.read().await; st.total_requests.fetch_add(1, Ordering::Relaxed); }
    let clean_path = req.path.trim_end_matches('/');
    if req.method == "GET" && (clean_path == "/health" || clean_path == "/v1/health" || clean_path.is_empty()) {
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&cfg.routes);
        let body = json!({"ok": true, "service": "mirror-gateway", "version": env!("CARGO_PKG_VERSION"), "strategy": cfg.strategy, "crossProtocol": cfg.cross_protocol, "autoModels": auto_cnt, "providerModels": pair_cnt, "routes": cfg.routes.len()}).to_string();
        write_bytes_response(&mut stream, 200, "application/json; charset=utf-8", &[], body.as_bytes()).await;
        return;
    }
    if !cfg.api_key.is_empty() {
        let provided = extract_client_key(&req).unwrap_or_default();
        if !const_time_eq(&provided, &cfg.api_key) {
            write_json_error(&mut stream, 401, "authentication_error", "本地网关密钥无效或缺失，请检查 Authorization / x-api-key 请求头").await;
            return;
        }
    }
    if req.method == "GET" && (clean_path == "/v1/models" || clean_path == "/models") {
        let list = build_models_list_json(&cfg).to_string();
        { let st = GW_STATE.read().await; st.ok_requests.fetch_add(1, Ordering::Relaxed); }
        write_bytes_response(&mut stream, 200, "application/json; charset=utf-8", &[], list.as_bytes()).await;
        return;
    }
    if req.method == "GET" {
        if let Some(model_id_raw) = clean_path.strip_prefix("/v1/models/").or_else(|| clean_path.strip_prefix("/models/")) {
            let want_id = model_id_raw.trim();
            if !want_id.is_empty() {
                let list_val = build_models_list_json(&cfg);
                if let Some(found) = list_val.get("data").and_then(|v| v.as_array()).and_then(|arr| arr.iter().find(|item| item.get("id").and_then(|s| s.as_str()).map(|id| id.eq_ignore_ascii_case(want_id)).unwrap_or(false))) {
                    write_bytes_response(&mut stream, 200, "application/json; charset=utf-8", &[], found.to_string().as_bytes()).await;
                    return;
                }
                write_json_error(&mut stream, 404, "model_not_found", &format!("未找到模型 {}", want_id)).await;
                return;
            }
        }
    }
    if req.method == "POST" {
        if clean_path == "/v1/chat/completions" || clean_path == "/chat/completions" { handle_proxy_post(&mut stream, peer, &req, &cfg, "chat").await; return; }
        if clean_path == "/v1/responses" || clean_path == "/responses" { handle_proxy_post(&mut stream, peer, &req, &cfg, "responses").await; return; }
        if clean_path == "/v1/messages" || clean_path == "/messages" { handle_proxy_post(&mut stream, peer, &req, &cfg, "messages").await; return; }
        if clean_path == "/v1/completions" || clean_path == "/completions" { handle_proxy_post(&mut stream, peer, &req, &cfg, "completions").await; return; }
    }
    write_json_error(&mut stream, 404, "not_found", &format!("不支持的接口路径: {} {}", req.method, req.path)).await;
}

pub fn gateway_start_json(req_json: &str) -> String {
    let req: GatewayStartReq = match serde_json::from_str(req_json) { Ok(r) => r, Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string() };
    if req.port < 1024 { return json!({"ok": false, "error": "端口号必须在 1024 ~ 65535 之间"}).to_string(); }
    if req.api_key.trim().len() < 8 { return json!({"ok": false, "error": "本地网关密钥长度至少 8 位"}).to_string(); }
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async move {
        let _guard = GW_CTRL_LOCK.lock().await;
        let prev_tx = { let mut st = GW_STATE.write().await; st.running = false; st.shutdown_tx.take() };
        if let Some(tx) = prev_tx { let _ = tx.send(true); tokio::time::sleep(Duration::from_millis(35)).await; }
        let bind_host = if req.allow_lan { "0.0.0.0" } else { "127.0.0.1" };
        let bind_addr = format!("{}:{}", bind_host, req.port);
        let listener = match TcpListener::bind(&bind_addr).await {
            Ok(l) => l,
            Err(e) => return json!({"ok": false, "error": format!("监听 {} 失败（端口可能被占用）: {}", bind_addr, e)}).to_string(),
        };
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(req.port);
        let actual_bind = format!("{}:{}", bind_host, actual_port);
        let clean_routes = sanitize_routes(req.routes);
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean_routes);
        let (tx, mut rx) = watch::channel(false);
        {
            let mut st = GW_STATE.write().await;
            st.running = true; st.started_at = now_ms(); st.bind_addr = actual_bind.clone();
            st.config = RuntimeConfig {
                port: actual_port, allow_lan: req.allow_lan, api_key: req.api_key.trim().to_string(),
                strategy: normalize_strategy(&req.strategy), affinity: req.affinity, failover: req.failover,
                only_verified: req.only_verified, cross_protocol: req.cross_protocol, routes: clean_routes,
            };
            st.shutdown_tx = Some(tx);
        }
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = rx.changed() => { if *rx.borrow() { break; } }
                    acc = listener.accept() => {
                        match acc {
                            Ok((sock, peer)) => { let _ = sock.set_nodelay(true); tokio::spawn(async move { handle_client_conn(sock, peer).await; }); }
                            Err(_) => { tokio::time::sleep(Duration::from_millis(20)).await; }
                        }
                    }
                }
            }
            drop(listener);
        });
        json!({"ok": true, "running": true, "port": actual_port, "allowLan": req.allow_lan, "bindAddr": actual_bind, "autoModels": auto_cnt, "providerModels": pair_cnt}).to_string()
    })
}

pub fn gateway_stop_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let _guard = GW_CTRL_LOCK.lock().await;
        let prev_tx = { let mut st = GW_STATE.write().await; st.running = false; st.bind_addr.clear(); st.shutdown_tx.take() };
        if let Some(tx) = prev_tx { let _ = tx.send(true); }
        json!({"ok": true, "running": false}).to_string()
    })
}

pub fn gateway_sync_routes_json(req_json: &str) -> String {
    let req: GatewaySyncReq = match serde_json::from_str(req_json) { Ok(r) => r, Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string() };
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async move {
        let clean_routes = sanitize_routes(req.routes);
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean_routes);
        let mut st = GW_STATE.write().await;
        if let Some(k) = req.api_key { if k.trim().len() >= 8 { st.config.api_key = k.trim().to_string(); } }
        if let Some(s) = req.strategy { st.config.strategy = normalize_strategy(&s); }
        if let Some(a) = req.affinity { st.config.affinity = a; }
        if let Some(f) = req.failover { st.config.failover = f; }
        if let Some(ov) = req.only_verified { st.config.only_verified = ov; }
        if let Some(cp) = req.cross_protocol { st.config.cross_protocol = cp; }
        st.config.routes = clean_routes;
        json!({"ok": true, "running": st.running, "routeCount": st.config.routes.len(), "autoModels": auto_cnt, "providerModels": pair_cnt}).to_string()
    })
}

pub fn gateway_status_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let st = GW_STATE.read().await;
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&st.config.routes);
        let logs: Vec<GatewayLogItem> = st.logs.iter().cloned().collect();
        let mut st_stats = Map::new();
        for ent in STATION_STATS.iter() { if let Ok(v) = serde_json::to_value(ent.value()) { st_stats.insert(ent.key().clone(), v); } }
        json!({
            "ok": true, "running": st.running, "startedAt": st.started_at, "port": st.config.port,
            "allowLan": st.config.allow_lan, "bindAddr": st.bind_addr, "strategy": st.config.strategy,
            "affinity": st.config.affinity, "failover": st.config.failover, "onlyVerified": st.config.only_verified,
            "crossProtocol": st.config.cross_protocol, "routeCount": st.config.routes.len(),
            "autoModels": auto_cnt, "providerModels": pair_cnt,
            "totalRequests": st.total_requests.load(Ordering::Relaxed),
            "okRequests": st.ok_requests.load(Ordering::Relaxed),
            "failoverCount": st.failover_count.load(Ordering::Relaxed),
            "affinityHits": st.affinity_hits.load(Ordering::Relaxed),
            "translatedCount": st.translated_count.load(Ordering::Relaxed),
            "stationStats": Value::Object(st_stats), "logs": logs
        }).to_string()
    })
}

pub fn gateway_clear_logs_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let mut st = GW_STATE.write().await;
        st.logs.clear(); COOLDOWN_MAP.clear(); AFFINITY_MAP.clear(); STATION_STATS.clear();
        json!({"ok": true}).to_string()
    })
}

pub fn gateway_self_test_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let (running, port, api_key) = { let st = GW_STATE.read().await; (st.running, st.config.port, st.config.api_key.clone()) };
        if !running || port == 0 { return json!({"ok": false, "error": "本地聚合网关尚未开启"}).to_string(); }
        let t0 = now_ms();
        let addr = format!("127.0.0.1:{}", port);
        let mut auth_guard_ok = false;
        if let Ok(Ok(mut s_unauth)) = timeout(Duration::from_secs(2), TcpStream::connect(&addr)).await {
            let raw_u = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", port);
            if s_unauth.write_all(raw_u.as_bytes()).await.is_ok() {
                let mut ubuf = Vec::new();
                let _ = timeout(Duration::from_secs(2), s_unauth.read_to_end(&mut ubuf)).await;
                if String::from_utf8_lossy(&ubuf).starts_with("HTTP/1.1 401") { auth_guard_ok = true; }
            }
        }
        let mut sock = match timeout(Duration::from_secs(4), TcpStream::connect(&addr)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => return json!({"ok": false, "error": format!("连接本地端口失败: {}", e)}).to_string(),
            Err(_) => return json!({"ok": false, "error": "连接本地端口超时"}).to_string(),
        };
        let req_raw = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n", port, api_key);
        if sock.write_all(req_raw.as_bytes()).await.is_err() { return json!({"ok": false, "error": "发送自检请求失败"}).to_string(); }
        let mut resp_buf = Vec::new();
        let _ = timeout(Duration::from_secs(4), sock.read_to_end(&mut resp_buf)).await;
        let ms = now_ms().saturating_sub(t0);
        let resp_str = String::from_utf8_lossy(&resp_buf);
        let (head, body) = match resp_str.split_once("\r\n\r\n") { Some(p) => p, None => return json!({"ok": false, "error": "自检回包格式异常"}).to_string() };
        let status_code = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
        if status_code != 200 { return json!({"ok": false, "status": status_code, "ms": ms, "error": format!("本地自检返回 HTTP {}", status_code)}).to_string(); }
        let parsed: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
        let total_exposed = parsed.get("data").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
        let has_auto = parsed.get("data").and_then(|v| v.as_array()).map(|a| a.iter().any(|x| x.get("id").and_then(|s| s.as_str()) == Some("auto"))).unwrap_or(false);
        json!({"ok": true, "status": status_code, "ms": ms, "exposedCount": total_exposed, "hasAuto": has_auto, "authGuardOk": auth_guard_ok}).to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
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
                if let Ok((mut sock, _)) = l.accept().await {
                    let _ = read_http_request(&mut sock).await;
                    write_bytes_response(&mut sock, status, ct, &[], body.as_bytes()).await;
                }
            }
        });
        p
    }
    #[test]
    fn test_gateway_cost_routing_cross_protocol_failover_and_stats() {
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
        assert_eq!(status_v["stationStats"]["s_paid"]["okReq"], 1);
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
}
