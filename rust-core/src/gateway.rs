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
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::tcp::ReadHalf;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex, RwLock, Semaphore};
use tokio::time::timeout;

const MAX_LINE_BYTES: usize = 8 * 1024;
const MAX_PATH_BYTES: usize = 4 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 256;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const MAX_LOGS: usize = 60;
const MAX_CONCURRENT_CONNS: usize = 64;
const AFFINITY_TTL_MS: u64 = 15 * 60 * 1000;
const COOLDOWN_RATE_LIMIT_MS: u64 = 45 * 1000;
const COOLDOWN_AUTH_MS: u64 = 90 * 1000;
const COOLDOWN_QUOTA_MS: u64 = 180 * 1000;
const COOLDOWN_NET_MS: u64 = 30 * 1000;
const COOLDOWN_MAX_MS: u64 = 300 * 1000;
const SSE_CHUNK_IDLE_SECS: u64 = 45;
const SSE_REASONING_IDLE_SECS: u64 = 90;
const DOWNSTREAM_WRITE_TIMEOUT_SECS: u64 = 15;
const MAX_SNIFF_BYTES: usize = 64 * 1024;
const MAX_COLLECT_SSE_BYTES: usize = 8 * 1024 * 1024;
const BREAKER_THRESHOLD: u32 = 3;
const BREAKER_OPEN_MS: u64 = 60 * 1000;
const QUEUE_MAX_WAITS: usize = 2;
const QUEUE_BUDGET_MS: u64 = 9_000;
const RPM_WINDOW_MS: u64 = 60_000;
const SOFT_RPM_LIMIT: usize = 45;
const AUTO_CONTINUE_MAX_ROUNDS: usize = 3;
const AUTO_CONTINUE_SIM_STOP: f64 = 0.5;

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
    fn is_probe_stream_only(&self, model: &str) -> bool {
        let fk = family_key_of(model);
        self.probe_cache
            .get(fk)
            .and_then(|v| v.get("streamOnly"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    }
    fn preferred_shape_for(&self, model: &str) -> String {
        let fk = family_key_of(model);
        let rk = self.route_key();
        let ck = format!("{}|{}", rk, model);
        if let Some(ls) = LEARNED_SHAPE_MAP.get(&ck) {
            return (*ls.value()).to_string();
        }
        let fkey = format!("{}|@{}", rk, fk);
        if let Some(ls) = LEARNED_SHAPE_MAP.get(&fkey) {
            return (*ls.value()).to_string();
        }
        if let Some(s) = self.probe_cache.get(fk).and_then(|v| v.get("shape")).and_then(|v| v.as_str()) {
            let st = s.trim().to_ascii_lowercase();
            if !st.is_empty() { return st; }
        }
        let ps = self.probe_shape.trim().to_ascii_lowercase();
        if !ps.is_empty() {
            let compat = match fk {
                "claude" => ps == "messages" || ps == "chat",
                "codex" => ps == "responses" || ps == "chat" || ps == "messages",
                "gemini" => ps == "chat" || ps == "gemini",
                _ => ps == "chat" || ps == "messages" || ps == "responses",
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
    pub auto_continue: bool,
    #[serde(default)]
    pub connect_timeout_sec: u64,
    #[serde(default)]
    pub first_byte_timeout_sec: u64,
    #[serde(default)]
    pub idle_timeout_sec: u64,
    #[serde(default)]
    pub body_timeout_sec: u64,
    #[serde(default)]
    pub state_file: String,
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
    pub auto_continue: Option<bool>,
    #[serde(default)]
    pub connect_timeout_sec: Option<u64>,
    #[serde(default)]
    pub first_byte_timeout_sec: Option<u64>,
    #[serde(default)]
    pub idle_timeout_sec: Option<u64>,
    #[serde(default)]
    pub body_timeout_sec: Option<u64>,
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
    auto_continue: bool,
    connect_timeout_sec: u64, first_byte_timeout_sec: u64, idle_timeout_sec: u64, body_timeout_sec: u64,
    routes: Vec<GatewayRouteEntry>,
}

fn clamp_timeout_sec(v: u64) -> u64 {
    if v == 0 { 0 } else { v.clamp(1, 3600) }
}

fn is_reasoning_model(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    m.starts_with("o1") || m.starts_with("o3") || m.starts_with("o4")
        || m.contains("deepseek-r1") || m.contains("reasoner") || m.contains("thinking")
        || m.contains("gpt-5") || m.contains("gpt-6")
        || m.contains("claude-opus-4") || m.contains("claude-sonnet-4")
        || m.contains("gemini-2.5-pro") || m.contains("gemini-3")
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
                affinity: true, failover: true, only_verified: true, cross_protocol: true,
                auto_continue: false, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
                routes: Vec::new(),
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

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BreakerEntry {
    failures: u32,
    open_until: u64,
    #[serde(default)]
    reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedGatewayState {
    #[serde(default)]
    learned_shapes: BTreeMap<String, String>,
    #[serde(default)]
    stream_only: BTreeMap<String, bool>,
    #[serde(default)]
    breakers: BTreeMap<String, BreakerEntry>,
}

static LEARNED_SHAPE_MAP: Lazy<DashMap<String, &'static str>> = Lazy::new(DashMap::new);
static STREAM_ONLY_MAP: Lazy<DashMap<String, bool>> = Lazy::new(DashMap::new);
static BREAKER_MAP: Lazy<DashMap<String, BreakerEntry>> = Lazy::new(DashMap::new);
static RPM_MAP: Lazy<DashMap<String, VecDeque<u64>>> = Lazy::new(DashMap::new);
static STATE_FILE_PATH: Lazy<std::sync::RwLock<String>> = Lazy::new(|| std::sync::RwLock::new(String::new()));
static LAST_STATE_SAVE_MS: AtomicU64 = AtomicU64::new(0);

fn intern_shape(s: &str) -> Option<&'static str> {
    match s.trim().to_ascii_lowercase().as_str() {
        "chat" => Some("chat"),
        "messages" => Some("messages"),
        "responses" => Some("responses"),
        "completions" => Some("completions"),
        _ => None,
    }
}

fn set_state_file_and_load(path: &str) {
    let trimmed = path.trim();
    if trimmed.is_empty() { return; }
    if let Ok(mut guard) = STATE_FILE_PATH.write() {
        *guard = trimmed.to_string();
    }
    let raw = match fs::read_to_string(trimmed) { Ok(s) => s, Err(_) => return };
    let parsed: PersistedGatewayState = match serde_json::from_str(&raw) { Ok(p) => p, Err(_) => return };
    let now = now_ms();
    for (k, v) in parsed.learned_shapes {
        if let Some(st_shape) = intern_shape(&v) {
            LEARNED_SHAPE_MAP.entry(k).or_insert(st_shape);
        }
    }
    for (k, v) in parsed.stream_only {
        if v { STREAM_ONLY_MAP.entry(k).or_insert(true); }
    }
    for (k, b) in parsed.breakers {
        if b.open_until > now || b.failures > 0 {
            BREAKER_MAP.entry(k).or_insert(b);
        }
    }
}

fn persist_gateway_state(force: bool) {
    let path = match STATE_FILE_PATH.read() {
        Ok(g) if !g.is_empty() => g.clone(),
        _ => return,
    };
    let now = now_ms();
    if !force {
        let prev = LAST_STATE_SAVE_MS.load(Ordering::Relaxed);
        if now.saturating_sub(prev) < 2000 { return; }
    }
    LAST_STATE_SAVE_MS.store(now, Ordering::Relaxed);
    let mut learned_shapes = BTreeMap::new();
    for ent in LEARNED_SHAPE_MAP.iter() {
        if learned_shapes.len() >= 512 { break; }
        learned_shapes.insert(ent.key().clone(), (*ent.value()).to_string());
    }
    let mut stream_only = BTreeMap::new();
    for ent in STREAM_ONLY_MAP.iter() {
        if stream_only.len() >= 512 { break; }
        if *ent.value() { stream_only.insert(ent.key().clone(), true); }
    }
    let mut breakers = BTreeMap::new();
    for ent in BREAKER_MAP.iter() {
        if breakers.len() >= 512 { break; }
        let b = ent.value();
        if b.open_until > now || b.failures > 0 {
            breakers.insert(ent.key().clone(), b.clone());
        }
    }
    let payload = match serde_json::to_string(&PersistedGatewayState { learned_shapes, stream_only, breakers }) {
        Ok(s) => s,
        Err(_) => return,
    };
    let p = Path::new(&path);
    if let Some(parent) = p.parent() { let _ = fs::create_dir_all(parent); }
    let tmp = format!("{}.tmp.{}", path, now);
    if fs::write(&tmp, payload.as_bytes()).is_ok() {
        if fs::rename(&tmp, &path).is_err() {
            let _ = fs::write(&path, payload.as_bytes());
            let _ = fs::remove_file(&tmp);
        }
    }
}

fn breaker_is_open(ck: &str, now: u64) -> bool {
    if let Some(mut ent) = BREAKER_MAP.get_mut(ck) {
        if ent.open_until == 0 { return false; }
        if now >= ent.open_until {
            ent.open_until = 0;
            return false;
        }
        return true;
    }
    false
}

fn breaker_record_fail(ck: &str, reason: &str, open_ms: u64, immediate: bool) {
    let now = now_ms();
    let mut opened = false;
    BREAKER_MAP.entry(ck.to_string()).and_modify(|b| {
        b.failures = b.failures.saturating_add(1).min(20);
        if immediate || b.failures >= BREAKER_THRESHOLD {
            b.open_until = now.saturating_add(open_ms);
            b.reason = reason.to_string();
            opened = true;
        }
    }).or_insert_with(|| {
        let f = if immediate { BREAKER_THRESHOLD } else { 1 };
        let open_until = if immediate || f >= BREAKER_THRESHOLD { opened = true; now.saturating_add(open_ms) } else { 0 };
        BreakerEntry { failures: f, open_until, reason: reason.to_string() }
    });
    if opened { persist_gateway_state(false); }
}

fn breaker_record_ok(ck: &str) {
    if BREAKER_MAP.remove(ck).is_some() {
        persist_gateway_state(false);
    }
}

fn breaker_open_count() -> usize {
    let now = now_ms();
    BREAKER_MAP.iter().filter(|e| e.value().open_until > now).count()
}

fn rpm_count_in_window(ck: &str, now: u64) -> usize {
    if let Some(mut q) = RPM_MAP.get_mut(ck) {
        let cutoff = now.saturating_sub(RPM_WINDOW_MS);
        while let Some(&front) = q.front() {
            if front < cutoff { q.pop_front(); } else { break; }
        }
        q.len()
    } else {
        0
    }
}

fn record_rpm_hit(ck: &str) {
    let now = now_ms();
    let cutoff = now.saturating_sub(RPM_WINDOW_MS);
    if RPM_MAP.len() > 1024 {
        RPM_MAP.retain(|_, q| q.back().map(|&t| t >= cutoff).unwrap_or(false));
    }
    let mut entry = RPM_MAP.entry(ck.to_string()).or_insert_with(|| VecDeque::with_capacity(16));
    while let Some(&front) = entry.front() {
        if front < cutoff { entry.pop_front(); } else { break; }
    }
    entry.push_back(now);
}

fn record_learned_shape(rk: &str, ck: &str, actual_model: &str, shape: &'static str) {
    let prev = LEARNED_SHAPE_MAP.insert(ck.to_string(), shape);
    let fkey = format!("{}|@{}", rk, family_key_of(actual_model));
    LEARNED_SHAPE_MAP.insert(fkey, shape);
    if prev != Some(shape) { persist_gateway_state(false); }
}

fn record_stream_only(rk: &str, ck: &str, actual_model: &str) {
    let prev = STREAM_ONLY_MAP.insert(ck.to_string(), true);
    let fkey = format!("{}|@{}", rk, family_key_of(actual_model));
    STREAM_ONLY_MAP.insert(fkey, true);
    if prev != Some(true) { persist_gateway_state(false); }
}

fn is_known_stream_only(route: &GatewayRouteEntry, rk: &str, ck: &str, actual_model: &str) -> bool {
    if STREAM_ONLY_MAP.get(ck).map(|v| *v.value()).unwrap_or(false) { return true; }
    let fkey = format!("{}|@{}", rk, family_key_of(actual_model));
    if STREAM_ONLY_MAP.get(&fkey).map(|v| *v.value()).unwrap_or(false) { return true; }
    route.is_probe_stream_only(actual_model)
}

fn is_allowed_host_header(raw_host: &str) -> bool {
    let h = raw_host.trim();
    if h.is_empty() { return true; }
    let host_only = if h.starts_with('[') {
        match h.find(']') {
            Some(end) => &h[1..end],
            None => return false,
        }
    } else {
        match h.rsplit_once(':') {
            Some((left, right)) if right.chars().all(|c| c.is_ascii_digit()) => left,
            _ => h,
        }
    };
    let low = host_only.trim().trim_end_matches('.').to_ascii_lowercase();
    if low.is_empty() { return false; }
    if low == "localhost" || low.ends_with(".localhost") || low.ends_with(".local") {
        return true;
    }
    low.parse::<IpAddr>().is_ok()
}

fn normalize_chat_messages_developer_role(body: &mut Value) {
    if let Some(msgs) = body.get_mut("messages").and_then(|v| v.as_array_mut()) {
        for m in msgs.iter_mut() {
            if let Some(obj) = m.as_object_mut() {
                if obj.get("role").and_then(|v| v.as_str()) == Some("developer") {
                    obj.insert("role".to_string(), Value::String("system".to_string()));
                }
            }
        }
    }
}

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
    let mut hdr_done = false;
    for _ in 0..128 {
        let remaining_budget = MAX_HEADER_BYTES.saturating_sub(total_hdr);
        if remaining_budget == 0 { return Err((431, "Request Header Fields Too Large")); }
        let line_cap = MAX_LINE_BYTES.min(remaining_budget);
        let line_bytes = read_line_bounded(&mut reader, line_cap, Duration::from_secs(10), 431, "Request Header Fields Too Large").await?;
        if line_bytes.is_empty() { hdr_done = true; break; }
        total_hdr = total_hdr.saturating_add(line_bytes.len());
        if total_hdr > MAX_HEADER_BYTES { return Err((431, "Request Header Fields Too Large")); }
        let line = String::from_utf8_lossy(&line_bytes);
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() { hdr_done = true; break; }
        if let Some((k, v)) = trimmed.split_once(':') {
            let kn = k.trim();
            if kn.len() > 256 { return Err((431, "Header Name Too Large")); }
            headers.insert(kn.to_ascii_lowercase(), v.trim().to_string());
        }
    }
    if !hdr_done { return Err((431, "Too Many Request Headers")); }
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
                for _ in 0..32 {
                    let tr_bytes = read_line_bounded(&mut reader, MAX_CHUNK_LINE_BYTES, Duration::from_secs(2), 400, "Chunk Trailer Too Large").await?;
                    if tr_bytes.is_empty() || tr_bytes == b"\r\n" || tr_bytes == b"\n" { break; }
                }
                break;
            }
            if body.len().saturating_add(chunk_len) > MAX_BODY_BYTES { return Err((413, "Payload Too Large")); }
            let mut chunk = vec![0u8; chunk_len];
            timeout(Duration::from_secs(20), reader.read_exact(&mut chunk)).await.map_err(|_| (408, "Chunk Body Timeout"))?.map_err(|_| (400, "Incomplete Chunk"))?;
            body.extend_from_slice(&chunk);
            let mut crlf = [0u8; 2];
            timeout(Duration::from_secs(5), reader.read_exact(&mut crlf)).await
                .map_err(|_| (408, "Chunk Terminator Timeout"))?
                .map_err(|_| (400, "Incomplete Chunk Terminator"))?;
            if crlf != *b"\r\n" { return Err((400, "Malformed Chunk Terminator")); }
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

async fn write_bytes_response<W: AsyncWrite + Unpin>(stream: &mut W, status: u16, content_type: &str, extra_headers: &[(&str, String)], body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
        status, reason_phrase(status), content_type, body.len()
    );
    for (k, v) in extra_headers { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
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

async fn wait_client_closed(rd: &mut ReadHalf<'_>) {
    let mut buf = [0u8; 16];
    loop {
        match rd.read(&mut buf).await {
            Ok(0) | Err(_) => return,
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
    if let Some(auth) = req.headers.get("authorization") {
        let a = auth.trim();
        let ab = a.as_bytes();
        if ab.len() > 7 && ab[..7].eq_ignore_ascii_case(b"bearer ") {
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
                let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false)
                    || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false)
                    || breaker_is_open(&ck, now);
                let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                let rpm_pen = if rpm_count_in_window(&ck, now) >= SOFT_RPM_LIMIT { 15_000u64 } else { 0 };
                let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 }).saturating_add(rpm_pen);
                cands.push(ResolvedCandidate { route: r.clone(), actual_model: m, verified: ver, cooled_down: cooled, score_ms: (fr as u64) * 100 + ewma.saturating_add(fail_pen), orig_idx: idx });
            }
        }
    } else if let Some(stripped) = req_m.strip_prefix("auto/").or_else(|| req_m.strip_prefix("AUTO/")) {
        let inner = stripped.trim();
        for (idx, r) in cfg.routes.iter().enumerate() {
            if let Some(actual) = r.matched_model_name(inner) {
                let rk = r.route_key();
                let ck = format!("{}|{}", rk, actual);
                let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false)
                    || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false)
                    || breaker_is_open(&ck, now);
                let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                let rpm_pen = if rpm_count_in_window(&ck, now) >= SOFT_RPM_LIMIT { 15_000u64 } else { 0 };
                let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 }).saturating_add(rpm_pen);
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
                        let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false)
                            || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false)
                            || breaker_is_open(&ck, now);
                        let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                        let rpm_pen = if rpm_count_in_window(&ck, now) >= SOFT_RPM_LIMIT { 15_000u64 } else { 0 };
                        let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 }).saturating_add(rpm_pen);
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
                    let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false)
                        || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false)
                        || breaker_is_open(&ck, now);
                    let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 800).unwrap_or(0);
                    let rpm_pen = if rpm_count_in_window(&ck, now) >= SOFT_RPM_LIMIT { 15_000u64 } else { 0 };
                    let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 }).saturating_add(rpm_pen);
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

async fn emit_anthropic_json_as_sse<W: AsyncWrite + Unpin>(stream: &mut W, msg_json: &Value) {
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

async fn emit_openai_json_as_sse<W: AsyncWrite + Unpin>(stream: &mut W, resp_json: &Value, requested_model: &str) {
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

async fn stream_translate_openai_to_anthropic<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64)
where
    W: AsyncWrite + Unpin,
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
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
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

async fn stream_translate_anthropic_to_openai<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64)
where
    W: AsyncWrite + Unpin,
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
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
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

fn translate_openai_chat_req_to_responses(req_body: &Value, actual_model: &str, want_stream: bool) -> Value {
    let mut out = Map::new();
    out.insert("model".to_string(), Value::String(actual_model.to_string()));
    out.insert("stream".to_string(), Value::Bool(want_stream));
    out.insert("store".to_string(), Value::Bool(false));
    if let Some(mt) = req_body.get("max_completion_tokens").or_else(|| req_body.get("max_tokens")).and_then(|v| v.as_u64()) {
        out.insert("max_output_tokens".to_string(), json!(mt.max(16)));
    }
    if let Some(temp) = req_body.get("temperature").and_then(|v| v.as_f64()) { out.insert("temperature".to_string(), json!(temp)); }
    if let Some(tp) = req_body.get("top_p").and_then(|v| v.as_f64()) { out.insert("top_p".to_string(), json!(tp)); }

    let mut sys_parts: Vec<String> = Vec::new();
    let mut input_items: Vec<Value> = Vec::new();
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
                input_items.push(json!({"type": "function_call_output", "call_id": tid, "output": txt}));
                continue;
            }
            if role == "assistant" {
                let txt = m.get("content").map(extract_text_from_blocks).unwrap_or_default();
                if !txt.is_empty() {
                    input_items.push(json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": txt}]}));
                }
                if let Some(tcs) = m.get("tool_calls").and_then(|v| v.as_array()) {
                    for tc in tcs {
                        let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                        let arg_raw = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
                        input_items.push(json!({"type": "function_call", "call_id": id, "name": fname, "arguments": arg_raw}));
                    }
                }
                continue;
            }
            let mut parts: Vec<Value> = Vec::new();
            if let Some(arr) = m.get("content").and_then(|v| v.as_array()) {
                for p in arr {
                    let pt = p.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if pt == "text" || pt == "input_text" {
                        if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                            parts.push(json!({"type": "input_text", "text": t}));
                        }
                    } else if pt == "image_url" {
                        if let Some(u) = p.get("image_url").and_then(|x| x.get("url")).and_then(|v| v.as_str()) {
                            parts.push(json!({"type": "input_image", "image_url": u}));
                        }
                    }
                }
            } else {
                let utxt = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
                parts.push(json!({"type": "input_text", "text": utxt}));
            }
            if !parts.is_empty() {
                input_items.push(json!({"type": "message", "role": "user", "content": parts}));
            }
        }
    }
    if !sys_parts.is_empty() {
        out.insert("instructions".to_string(), Value::String(sys_parts.join("\n\n")));
    }
    out.insert("input".to_string(), Value::Array(input_items));
    if let Some(tools) = req_body.get("tools").and_then(|v| v.as_array()) {
        let mut r_tools = Vec::new();
        for t in tools {
            if let Some(f) = t.get("function") {
                let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() { continue; }
                let desc = f.get("description").and_then(|v| v.as_str()).unwrap_or("");
                let params = f.get("parameters").cloned().unwrap_or_else(|| json!({"type": "object", "properties": {}}));
                r_tools.push(json!({"type": "function", "name": name, "description": desc, "parameters": params}));
            }
        }
        if !r_tools.is_empty() { out.insert("tools".to_string(), Value::Array(r_tools)); }
    }
    Value::Object(out)
}

fn translate_responses_resp_to_openai(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let raw_id = resp_json.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let id = if raw_id.is_empty() { format!("chatcmpl_gw_{}", now_ms()) }
        else if raw_id.starts_with("chatcmpl") { raw_id.to_string() }
        else { format!("chatcmpl_{}", raw_id) };
    let mut texts: Vec<String> = Vec::new();
    let mut thinks: Vec<String> = Vec::new();
    let mut tool_calls: Vec<Value> = Vec::new();
    if let Some(arr) = resp_json.get("output").and_then(|v| v.as_array()) {
        for item in arr {
            let it = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if it == "message" {
                if let Some(carr) = item.get("content").and_then(|v| v.as_array()) {
                    for c in carr {
                        let ct = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        if ct == "output_text" || ct == "text" {
                            if let Some(t) = c.get("text").and_then(|v| v.as_str()) { texts.push(t.to_string()); }
                        } else if ct == "refusal" {
                            if let Some(t) = c.get("refusal").or_else(|| c.get("text")).and_then(|v| v.as_str()) { texts.push(t.to_string()); }
                        }
                    }
                }
            } else if it == "reasoning" {
                if let Some(sarr) = item.get("summary").or_else(|| item.get("content")).and_then(|v| v.as_array()) {
                    for s in sarr {
                        if let Some(t) = s.get("text").or_else(|| s.get("summary")).and_then(|v| v.as_str()) {
                            if !t.is_empty() { thinks.push(t.to_string()); }
                        }
                    }
                }
            } else if it == "function_call" {
                let cid = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("call_1");
                let fname = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let fargs = item.get("arguments").and_then(|v| v.as_str()).unwrap_or("{}");
                tool_calls.push(json!({"id": cid, "type": "function", "function": {"name": fname, "arguments": fargs}}));
            }
        }
    }
    if texts.is_empty() {
        if let Some(ot) = resp_json.get("output_text").and_then(|v| v.as_str()) {
            if !ot.is_empty() { texts.push(ot.to_string()); }
        }
    }
    let st_str = resp_json.get("status").and_then(|v| v.as_str()).unwrap_or("completed");
    let finish_reason = if !tool_calls.is_empty() { "tool_calls" } else if st_str == "incomplete" { "length" } else { "stop" };
    let mut msg = Map::new();
    msg.insert("role".to_string(), Value::String("assistant".to_string()));
    msg.insert("content".to_string(), Value::String(texts.join("")));
    if !thinks.is_empty() { msg.insert("reasoning_content".to_string(), Value::String(thinks.join("\n"))); }
    if !tool_calls.is_empty() { msg.insert("tool_calls".to_string(), Value::Array(tool_calls)); }
    let (in_tok, out_tok) = extract_usage_tokens(resp_json);
    (json!({
        "id": id, "object": "chat.completion", "created": now_secs(), "model": requested_model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish_reason}],
        "usage": {"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok}
    }), in_tok, out_tok)
}

async fn stream_translate_responses_to_openai<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64)
where
    W: AsyncWrite + Unpin,
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let cid = format!("chatcmpl_gw_{}", now_ms());
    let created = now_secs();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut sent_role = false;
    let mut sent_finish = false;
    let mut had_delta_text = false;
    let mut saw_tool_calls = false;
    let mut item_to_tidx: HashMap<String, usize> = HashMap::new();
    let mut next_tidx = 0usize;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            carry_bytes.extend_from_slice(&fb);
        } else {
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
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
            if ev_type == "response.output_text.delta" || ev_type == "response.refusal.delta" {
                if let Some(txt) = j.get("delta").and_then(|v| v.as_str()) {
                    if !txt.is_empty() {
                        had_delta_text = true;
                        let mut d = json!({"content": txt});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                if let Some(th) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) {
                    if !th.is_empty() {
                        let mut d = json!({"reasoning_content": th});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                    }
                }
            } else if ev_type == "response.output_item.added" {
                if let Some(item) = j.get("item") {
                    if item.get("type").and_then(|v| v.as_str()) == Some("function_call") {
                        saw_tool_calls = true;
                        let key = item.get("id").or_else(|| item.get("call_id")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let tidx = next_tidx;
                        next_tidx += 1;
                        if !key.is_empty() { item_to_tidx.insert(key, tidx); }
                        if let Some(call_id) = item.get("call_id").and_then(|v| v.as_str()) { item_to_tidx.insert(call_id.to_string(), tidx); }
                        let call_id = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("call_1");
                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let mut d = json!({"tool_calls": [{"index": tidx, "id": call_id, "type": "function", "function": {"name": name, "arguments": ""}}]});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(arg_d) = j.get("delta").and_then(|v| v.as_str()) {
                    if !arg_d.is_empty() {
                        saw_tool_calls = true;
                        let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_tidx.get(k).copied()).unwrap_or(0);
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": tidx, "function": {"arguments": arg_d}}]}, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok); }
                    }
                }
            } else if ev_type == "response.completed" || ev_type == "response.done" || ev_type == "response.incomplete" {
                if let Some(r_obj) = j.get("response") {
                    let (pt, ct2) = extract_usage_tokens(r_obj);
                    if pt > 0 { in_tok = pt; }
                    if ct2 > 0 { out_tok = ct2; }
                    if !had_delta_text {
                        let (tr_v, _, _) = translate_responses_resp_to_openai(r_obj, requested_model);
                        if let Some(txt) = tr_v.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(|v| v.as_str()) {
                            if !txt.is_empty() {
                                had_delta_text = true;
                                let mut d = json!({"content": txt});
                                if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                                let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]})).as_bytes()).await;
                            }
                        }
                    }
                }
                let fr = if saw_tool_calls { "tool_calls" } else if ev_type == "response.incomplete" { "length" } else { "stop" };
                sent_finish = true;
                let mut fin = json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]});
                if in_tok > 0 || out_tok > 0 { fin["usage"] = json!({"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok}); }
                let _ = write_chunk(stream, format!("data: {}\n\n", fin).as_bytes()).await;
            }
        }
    }
    if !sent_finish {
        let fr = if saw_tool_calls { "tool_calls" } else { "stop" };
        let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]})).as_bytes()).await;
    }
    let _ = write_chunk(stream, b"data: [DONE]\n\n").await;
    (in_tok, out_tok)
}

async fn collect_openai_sse_to_json<S, B, E>(first_chunk: &[u8], mut byte_stream: S, fallback_model: &str, idle_secs: u64) -> Value
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut id = format!("chatcmpl_gw_{}", now_ms());
    let mut created = now_secs();
    let mut model = fallback_model.to_string();
    let mut content = String::new();
    let mut reasoning = String::new();
    let mut finish_reason = "stop".to_string();
    let mut tool_slots: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut usage_opt: Option<Value> = None;
    let mut total_read = 0usize;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            total_read = total_read.saturating_add(fb.len());
            carry_bytes.extend_from_slice(&fb);
        } else {
            if total_read >= MAX_COLLECT_SSE_BYTES { break; }
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
                Ok(Some(Ok(b))) => {
                    total_read = total_read.saturating_add(b.as_ref().len());
                    carry_bytes.extend_from_slice(b.as_ref());
                }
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
            if let Some(s) = j.get("id").and_then(|v| v.as_str()) { if !s.is_empty() { id = s.to_string(); } }
            if let Some(c) = j.get("created").and_then(|v| v.as_u64()) { if c > 0 { created = c; } }
            if let Some(m) = j.get("model").and_then(|v| v.as_str()) { if !m.is_empty() { model = m.to_string(); } }
            if let Some(u) = j.get("usage") { if u.is_object() { usage_opt = Some(u.clone()); } }
            if let Some(ch) = j.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                if let Some(fr) = ch.get("finish_reason").and_then(|v| v.as_str()) { if !fr.is_empty() { finish_reason = fr.to_string(); } }
                if let Some(d) = ch.get("delta") {
                    if let Some(t) = d.get("content").and_then(|v| v.as_str()) { content.push_str(t); }
                    if let Some(r) = d.get("reasoning_content").or_else(|| d.get("reasoning")).and_then(|v| v.as_str()) { reasoning.push_str(r); }
                    if let Some(tcs) = d.get("tool_calls").and_then(|v| v.as_array()) {
                        for (pos, tc) in tcs.iter().enumerate() {
                            let tidx = tc.get("index").and_then(|v| v.as_u64()).map(|n| n as usize).unwrap_or(pos);
                            let entry = tool_slots.entry(tidx).or_insert_with(|| (format!("call_{}", tidx), String::new(), String::new()));
                            if let Some(tid) = tc.get("id").and_then(|v| v.as_str()) { if !tid.is_empty() { entry.0 = tid.to_string(); } }
                            if let Some(f) = tc.get("function") {
                                if let Some(nm) = f.get("name").and_then(|v| v.as_str()) {
                                    if !nm.is_empty() {
                                        if entry.1.is_empty() { entry.1 = nm.to_string(); }
                                        else if nm.starts_with(&entry.1) { entry.1 = nm.to_string(); }
                                        else if !entry.1.starts_with(nm) { entry.1.push_str(nm); }
                                    }
                                }
                                if let Some(ad) = f.get("arguments").and_then(|v| v.as_str()) { entry.2.push_str(ad); }
                            }
                        }
                    }
                } else if let Some(m) = ch.get("message") {
                    if content.is_empty() { if let Some(t) = m.get("content").and_then(|v| v.as_str()) { content.push_str(t); } }
                    if reasoning.is_empty() { if let Some(r) = m.get("reasoning_content").and_then(|v| v.as_str()) { reasoning.push_str(r); } }
                }
            }
        }
    }
    let mut msg = Map::new();
    msg.insert("role".to_string(), Value::String("assistant".to_string()));
    msg.insert("content".to_string(), Value::String(content));
    if !reasoning.is_empty() { msg.insert("reasoning_content".to_string(), Value::String(reasoning)); }
    if !tool_slots.is_empty() {
        let tcs: Vec<Value> = tool_slots.into_values().map(|(tid, nm, args)| {
            json!({"id": tid, "type": "function", "function": {"name": nm, "arguments": if args.is_empty() { "{}".to_string() } else { args }}})
        }).collect();
        msg.insert("tool_calls".to_string(), Value::Array(tcs));
        if finish_reason == "stop" { finish_reason = "tool_calls".to_string(); }
    }
    let usage = usage_opt.unwrap_or_else(|| json!({"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}));
    json!({
        "id": id, "object": "chat.completion", "created": created, "model": model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish_reason}],
        "usage": usage
    })
}

async fn collect_anthropic_sse_to_json<S, B, E>(first_chunk: &[u8], mut byte_stream: S, fallback_model: &str, idle_secs: u64) -> Value
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut id = format!("msg_gw_{}", now_ms());
    let mut model = fallback_model.to_string();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut stop_reason = "end_turn".to_string();
    let mut blocks: BTreeMap<usize, (String, String, String, String)> = BTreeMap::new();
    let mut total_read = 0usize;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            total_read = total_read.saturating_add(fb.len());
            carry_bytes.extend_from_slice(&fb);
        } else {
            if total_read >= MAX_COLLECT_SSE_BYTES { break; }
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
                Ok(Some(Ok(b))) => {
                    total_read = total_read.saturating_add(b.as_ref().len());
                    carry_bytes.extend_from_slice(b.as_ref());
                }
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
                if let Some(m) = j.get("message") {
                    if let Some(s) = m.get("id").and_then(|v| v.as_str()) { if !s.is_empty() { id = s.to_string(); } }
                    if let Some(ms) = m.get("model").and_then(|v| v.as_str()) { if !ms.is_empty() { model = ms.to_string(); } }
                    if let Some(it) = m.get("usage").and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()) { in_tok = it; }
                }
            } else if ev_type == "content_block_start" {
                let bidx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(cb) = j.get("content_block") {
                    let bt = cb.get("type").and_then(|v| v.as_str()).unwrap_or("text").to_string();
                    let bid = cb.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let bname = cb.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let init_txt = if bt == "thinking" {
                        cb.get("thinking").and_then(|v| v.as_str()).unwrap_or("").to_string()
                    } else if bt == "text" {
                        cb.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string()
                    } else { String::new() };
                    blocks.insert(bidx, (bt, bid, bname, init_txt));
                }
            } else if ev_type == "content_block_delta" {
                let bidx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(d) = j.get("delta") {
                    let dt = d.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if dt == "text_delta" {
                        if let Some(t) = d.get("text").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("text".to_string(), String::new(), String::new(), String::new()));
                            entry.3.push_str(t);
                        }
                    } else if dt == "thinking_delta" {
                        if let Some(t) = d.get("thinking").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("thinking".to_string(), String::new(), String::new(), String::new()));
                            entry.3.push_str(t);
                        }
                    } else if dt == "input_json_delta" {
                        if let Some(pj) = d.get("partial_json").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("tool_use".to_string(), format!("toolu_{}", bidx), String::new(), String::new()));
                            entry.3.push_str(pj);
                        }
                    }
                }
            } else if ev_type == "message_delta" {
                if let Some(ot) = j.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()) { out_tok = ot; }
                if let Some(sr) = j.get("delta").and_then(|d| d.get("stop_reason")).and_then(|v| v.as_str()) {
                    if !sr.is_empty() { stop_reason = sr.to_string(); }
                }
            }
        }
    }
    let mut content: Vec<Value> = Vec::new();
    for (bt, bid, bname, body_s) in blocks.into_values() {
        if bt == "thinking" {
            content.push(json!({"type": "thinking", "thinking": body_s}));
        } else if bt == "tool_use" {
            let inp: Value = serde_json::from_str(&body_s).unwrap_or_else(|_| json!({}));
            content.push(json!({"type": "tool_use", "id": if bid.is_empty() { "toolu_1".to_string() } else { bid }, "name": bname, "input": inp}));
        } else {
            content.push(json!({"type": "text", "text": body_s}));
        }
    }
    if content.is_empty() { content.push(json!({"type": "text", "text": ""})); }
    json!({
        "id": id, "type": "message", "role": "assistant", "model": model, "content": content,
        "stop_reason": stop_reason, "stop_sequence": Value::Null,
        "usage": {"input_tokens": in_tok, "output_tokens": out_tok}
    })
}

async fn collect_responses_sse_to_json<S, B, E>(first_chunk: &[u8], mut byte_stream: S, fallback_model: &str, idle_secs: u64) -> Value
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut final_resp: Option<Value> = None;
    let mut text_acc = String::new();
    let mut think_acc = String::new();
    let mut status_str = "completed".to_string();
    let mut tool_map: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut item_to_idx: HashMap<String, usize> = HashMap::new();
    let mut next_idx = 0usize;
    let mut total_read = 0usize;
    let mut carry_bytes: Vec<u8> = Vec::new();
    let mut pending_first: Option<Vec<u8>> = if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) };
    loop {
        if let Some(fb) = pending_first.take() {
            total_read = total_read.saturating_add(fb.len());
            carry_bytes.extend_from_slice(&fb);
        } else {
            if total_read >= MAX_COLLECT_SSE_BYTES { break; }
            match timeout(Duration::from_secs(idle_secs), byte_stream.next()).await {
                Ok(Some(Ok(b))) => {
                    total_read = total_read.saturating_add(b.as_ref().len());
                    carry_bytes.extend_from_slice(b.as_ref());
                }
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
            if ev_type == "response.output_text.delta" || ev_type == "response.refusal.delta" {
                if let Some(t) = j.get("delta").and_then(|v| v.as_str()) { text_acc.push_str(t); }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                if let Some(t) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) { think_acc.push_str(t); }
            } else if ev_type == "response.output_item.added" {
                if let Some(item) = j.get("item") {
                    if item.get("type").and_then(|v| v.as_str()) == Some("function_call") {
                        let tidx = next_idx;
                        next_idx += 1;
                        let call_id = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("call_1").to_string();
                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        if let Some(id_s) = item.get("id").and_then(|v| v.as_str()) { item_to_idx.insert(id_s.to_string(), tidx); }
                        item_to_idx.insert(call_id.clone(), tidx);
                        tool_map.insert(tidx, (call_id, name, String::new()));
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(ad) = j.get("delta").and_then(|v| v.as_str()) {
                    let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_idx.get(k).copied()).unwrap_or(0);
                    let entry = tool_map.entry(tidx).or_insert_with(|| (format!("call_{}", tidx), String::new(), String::new()));
                    entry.2.push_str(ad);
                }
            } else if ev_type == "response.completed" || ev_type == "response.done" || ev_type == "response.incomplete" {
                if ev_type == "response.incomplete" { status_str = "incomplete".to_string(); }
                if let Some(r_obj) = j.get("response") { if r_obj.is_object() { final_resp = Some(r_obj.clone()); } }
            }
        }
    }
    if let Some(mut fr) = final_resp {
        let has_out = fr.get("output").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)
            || fr.get("output_text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
        if has_out { return fr; }
        if !text_acc.is_empty() {
            if let Some(obj) = fr.as_object_mut() { obj.insert("output_text".to_string(), Value::String(text_acc)); }
            return fr;
        }
    }
    let mut output: Vec<Value> = Vec::new();
    if !think_acc.is_empty() { output.push(json!({"type": "reasoning", "summary": [{"type": "summary_text", "text": think_acc}]})); }
    if !text_acc.is_empty() || tool_map.is_empty() {
        output.push(json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text_acc}]}));
    }
    for (cid, nm, args) in tool_map.into_values() {
        output.push(json!({"type": "function_call", "call_id": cid, "name": nm, "arguments": if args.is_empty() { "{}".to_string() } else { args }}));
    }
    json!({
        "id": format!("resp_gw_{}", now_ms()), "object": "response", "status": status_str,
        "model": fallback_model, "output": output, "output_text": text_acc,
        "usage": {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
    })
}

fn decide_upstream_shape(cand: &ResolvedCandidate, client_shape: &str, cross_protocol: bool) -> &'static str {
    if !cross_protocol {
        return match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" };
    }
    let pref = cand.route.preferred_shape_for(&cand.actual_model);
    if client_shape == "messages" && pref == "chat" { return "chat"; }
    if client_shape == "chat" {
        if pref == "messages" { return "messages"; }
        if pref == "responses" { return "responses"; }
    }
    match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" }
}

fn build_shape_plan(cand: &ResolvedCandidate, client_shape: &str, cross_protocol: bool) -> Vec<&'static str> {
    let primary = decide_upstream_shape(cand, client_shape, cross_protocol);
    let mut plan: Vec<&'static str> = vec![primary];
    if !cross_protocol { return plan; }
    let push_uniq = |list: &mut Vec<&'static str>, s: &'static str| {
        if !list.contains(&s) { list.push(s); }
    };
    if client_shape == "chat" {
        let fk = family_key_of(&cand.actual_model);
        if fk == "codex" {
            push_uniq(&mut plan, "responses");
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "chat");
        } else if fk == "claude" {
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "chat");
        } else {
            push_uniq(&mut plan, "chat");
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "responses");
        }
    } else if client_shape == "messages" {
        push_uniq(&mut plan, "messages");
        push_uniq(&mut plan, "chat");
    }
    plan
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

    let slot_ua_matches = !slot_ua.is_empty() && (slot_shape.is_empty() || slot_shape == shape);
    let default_ua_matches = !r.default_ua.is_empty() && (r.probe_shape.is_empty() || r.probe_shape == shape);
    let raw_ua = if slot_ua_matches { slot_ua }
        else if default_ua_matches { r.default_ua.as_str() }
        else if shape == "messages" { CLAUDE_CLI_UA }
        else if shape == "responses" { CODEX_CLI_UA }
        else if fk == "claude" { CLAUDE_CLI_UA }
        else if fk == "codex" { CODEX_CLI_UA }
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
        if shape == "responses" {
            let need_ins = obj.get("instructions").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true);
            let want_codex_ins = eff_compat.split(',').any(|t| t == "codex_instructions") || eff_ua.starts_with("codex_cli_rs");
            if need_ins && want_codex_ins {
                obj.insert("instructions".to_string(), Value::String("You are a helpful assistant.".to_string()));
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
    hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static(if !want_stream { "application/json" } else { "text/event-stream, application/json" }));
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

fn is_stream_required_error(status: u16, body: &[u8]) -> bool {
    if status != 400 && status != 422 { return false; }
    let raw = String::from_utf8_lossy(&body[..body.len().min(2048)]);
    let low = raw.to_ascii_lowercase();
    low.contains("stream_required")
        || low.contains("streaming mode only")
        || low.contains("stream must be")
        || low.contains("set stream to true")
        || low.contains("only supports stream")
        || low.contains("only support stream")
        || low.contains("streaming is required")
        || low.contains("requires stream")
        || low.contains("require stream")
        || low.contains("non-stream")
        || low.contains("non stream")
        || raw.contains("只接受流式")
        || raw.contains("只支持流式")
        || raw.contains("仅支持流式")
        || raw.contains("不支持非流式")
        || raw.contains("流式输出")
        || raw.contains("开启流式")
        || raw.contains("请使用流式")
}

fn is_wrong_endpoint_error(status: u16, body: &[u8]) -> bool {
    if status == 404 || status == 405 { return true; }
    if status != 400 && status != 422 { return false; }
    let raw = String::from_utf8_lossy(&body[..body.len().min(1024)]);
    let low = raw.to_ascii_lowercase();
    low.contains("use /v1/responses")
        || low.contains("use /v1/messages")
        || low.contains("use /v1/chat/completions")
        || low.contains("only supports responses")
        || low.contains("only supports messages")
        || low.contains("endpoint is disabled")
        || raw.contains("请改用 /v1/")
        || raw.contains("已停用")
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
    breaker_record_ok(ck);
    update_ewma_latency(ck, ttft_ms);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpstreamErrClass {
    UpstreamBusy,
    ModelBusy,
    ClientRejected,
    ModelGone,
    HardCredit,
    AuthDead,
    SoftRate,
    NonPenaltyClient,
    ServerError,
}

fn classify_upstream_error(status: u16, body: &[u8]) -> UpstreamErrClass {
    let raw = String::from_utf8_lossy(&body[..body.len().min(2048)]);
    let low = raw.to_ascii_lowercase();
    let flat = low.replace('\\', "");

    if flat.contains("\"6020\"") || flat.contains("\"6021\"")
        || low.contains("queue is full") || low.contains("upstream queue")
        || low.contains("please retry in a few seconds") || low.contains("too many concurrent")
        || low.contains("frequency limit") || low.contains("too frequent")
        || raw.contains("并发已满") || raw.contains("频率超限") || raw.contains("请求频率")
        || raw.contains("近期请求过多") || raw.contains("访问过于频繁")
    {
        return UpstreamErrClass::UpstreamBusy;
    }

    if (status == 401 || status == 403)
        && (low.contains("unauthorized_client_error")
            || low.contains("unauthorized client detected")
            || low.contains("unsupported client")
            || low.contains("client is not authorized")
            || low.contains("client not authorized")
            || low.contains("client not allowed"))
    {
        return UpstreamErrClass::ClientRejected;
    }

    if flat.contains("\"14003\"")
        || low.contains("model busy") || low.contains("model is busy") || low.contains("currently busy")
        || raw.contains("模型繁忙") || raw.contains("请求繁忙")
    {
        return UpstreamErrClass::ModelBusy;
    }

    if status == 402
        || flat.contains("\"14018\"")
        || low.contains("insufficient_quota") || low.contains("quota exceeded") || low.contains("insufficient balance")
        || raw.contains("余额不足") || raw.contains("额度不足")
    {
        return UpstreamErrClass::HardCredit;
    }

    if flat.contains("\"11102\"")
        || low.contains("model_not_found") || low.contains("model not found")
        || low.contains("no available channel") || low.contains("no_available_channel")
        || raw.contains("无可用渠道") || raw.contains("渠道不可用")
    {
        return UpstreamErrClass::ModelGone;
    }

    if flat.contains("\"11115\"") || flat.contains("\"11133\"") || flat.contains("\"11140\"")
        || low.contains("prompt is too long") || low.contains("context length") || low.contains("maximum context")
        || low.contains("invalid image") || low.contains("content_filter") || low.contains("content policy")
        || low.contains("request illegal") || low.contains("unusual activity")
        || raw.contains("违规内容") || raw.contains("敏感内容")
    {
        return UpstreamErrClass::NonPenaltyClient;
    }

    if status == 401 || status == 403 {
        return UpstreamErrClass::AuthDead;
    }
    if status == 429 || low.contains("rate limit") || low.contains("too many requests") || raw.contains("限流") {
        return UpstreamErrClass::SoftRate;
    }
    if status >= 500 || status == 408 || low.contains("bad gateway") || low.contains("overloaded") || low.contains("temporarily unavailable") {
        return UpstreamErrClass::ServerError;
    }
    UpstreamErrClass::NonPenaltyClient
}

fn parse_suggested_wait_ms(headers: &HeaderMap, body: &[u8]) -> Option<u64> {
    if let Some(ra) = parse_retry_after_ms(headers) {
        return Some(ra.min(12_000));
    }
    let raw = String::from_utf8_lossy(&body[..body.len().min(1024)]);
    let low = raw.to_ascii_lowercase();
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
}

impl SseVisibilityProbe {
    fn new(mode: &'static str) -> Self {
        Self { mode, buf: Vec::with_capacity(2048), scan_from: 0 }
    }

    fn find_boundary(a: &[u8], from: usize) -> Option<usize> {
        let mut i = from;
        while i < a.len() {
            if a[i] == b'\n' {
                if i + 1 < a.len() && a[i + 1] == b'\n' {
                    return Some(i + 2);
                }
                if i + 3 < a.len() && a[i + 1] == b'\r' && a[i + 2] == b'\n' && a[i + 3] == b'\n' {
                    return Some(i + 4);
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
            let ev_slice = &self.buf[self.scan_from..end];
            self.scan_from = end;
            match self.inspect_event(ev_slice) {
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
        if self.scan_from < self.buf.len() {
            let tail = self.buf[self.scan_from..].to_vec();
            self.scan_from = self.buf.len();
            return self.inspect_event(&tail);
        }
        SseProbeVerdict::Pending
    }

    fn inspect_event(&self, ev_bytes: &[u8]) -> SseProbeVerdict {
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
        match self.mode {
            "chat" => {
                if let Some(ch) = jv.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    let fr = ch.get("finish_reason").and_then(|v| v.as_str()).unwrap_or("");
                    if fr.eq_ignore_ascii_case("content_filter") {
                        return SseProbeVerdict::Refusal("content_filter".to_string());
                    }
                    if let Some(d) = ch.get("delta") {
                        if d.get("content").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false) { return SseProbeVerdict::Visible; }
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
                } else if jtype == "response.output_item.added" {
                    if jv.get("item").and_then(|i| i.get("type")).and_then(|v| v.as_str()) == Some("function_call") {
                        return SseProbeVerdict::Visible;
                    }
                } else if jtype == "response.completed" || jtype == "response.done" {
                    if let Some(r_obj) = jv.get("response") {
                        let has_out = r_obj.get("output").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)
                            || r_obj.get("output_text").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
                        if has_out { return SseProbeVerdict::Visible; }
                    }
                }
                SseProbeVerdict::Pending
            }
            _ => SseProbeVerdict::Visible,
        }
    }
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

async fn handle_proxy_post(stream: &mut TcpStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, client_shape: &str) {
    let t0 = now_ms();
    let (mut rd, mut wr) = stream.split();
    let body_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => { write_json_error(&mut wr, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
    };
    let requested_model = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    let want_stream = body_json.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
    let session_fp = compute_session_fingerprint(req, &requested_model, &body_json);
    let (candidates, affinity_hit) = resolve_candidates(cfg, &requested_model, &session_fp);
    if candidates.is_empty() {
        write_json_error(&mut wr, 404, "model_not_found", &format!("未找到提供模型「{}」的可用站点，请确认已在镜站拉取模型并配置有效密钥", requested_model)).await;
        return;
    }

    let max_tries = if cfg.failover { candidates.len().min(6) } else { 1 };
    let mut attempt_trail: Vec<String> = Vec::new();
    let mut last_err_status: u16 = 502;
    let mut last_err_body: Vec<u8> = Vec::new();
    let mut last_err_ct = "application/json; charset=utf-8".to_string();
    let mut last_station = candidates[0].route.st_name.clone();
    let mut last_actual = candidates[0].actual_model.clone();
    let mut last_failover_ok = true;
    let mut queue_waits_used: usize = 0;
    let mut queue_waited_ms: u64 = 0;

    'cand_loop: for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let has_backup = cfg.failover && idx + 1 < max_tries;
        let shape_plan = build_shape_plan(cand, client_shape, cfg.cross_protocol);
        let rk = cand.route.route_key();
        let ck = format!("{}|{}", rk, cand.actual_model);
        let is_reasoning = is_reasoning_model(&cand.actual_model);

        let eff_idle_secs = if cfg.idle_timeout_sec > 0 {
            cfg.idle_timeout_sec
        } else if is_reasoning {
            SSE_REASONING_IDLE_SECS
        } else {
            SSE_CHUNK_IDLE_SECS
        };

        let eff_body_secs = if cfg.body_timeout_sec > 0 {
            cfg.body_timeout_sec
        } else if has_backup {
            if is_reasoning { 75 } else { 45 }
        } else if is_reasoning {
            180
        } else {
            90
        };

        for (sp_i, &up_shape) in shape_plan.iter().enumerate() {
            let translated_tag = if up_shape != client_shape { format!("{}->{}", client_shape, up_shape) } else { String::new() };
            let mut force_up_stream = !want_stream && is_known_stream_only(&cand.route, &rk, &ck, &cand.actual_model);
            let mut switch_next_shape = false;
            let mut stream_retried = false;

            for _inner_try in 0..4 {
                let eff_up_stream = want_stream || force_up_stream;
                let mut out_body = if client_shape == "messages" && up_shape == "chat" {
                    translate_anthropic_req_to_openai(&body_json, &cand.actual_model)
                } else if client_shape == "chat" && up_shape == "messages" {
                    translate_openai_req_to_anthropic(&body_json, &cand.actual_model)
                } else if client_shape == "chat" && up_shape == "responses" {
                    translate_openai_chat_req_to_responses(&body_json, &cand.actual_model, eff_up_stream)
                } else {
                    let mut cloned = body_json.clone();
                    if up_shape == "chat" {
                        normalize_chat_messages_developer_role(&mut cloned);
                    }
                    cloned
                };
                if eff_up_stream {
                    if let Some(obj) = out_body.as_object_mut() {
                        obj.insert("stream".to_string(), Value::Bool(true));
                    }
                }
                let (target_url, hmap) = build_upstream_target_and_headers(cand, up_shape, eff_up_stream, &mut out_body);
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
                let head_timeout_secs = if cfg.first_byte_timeout_sec > 0 {
                    cfg.first_byte_timeout_sec
                } else if cfg.connect_timeout_sec > 0 && cfg.connect_timeout_sec > 22 && eff_up_stream && has_backup {
                    cfg.connect_timeout_sec
                } else if eff_up_stream {
                    if has_backup { if is_reasoning { 40 } else { 22 } } else if is_reasoning { 90 } else { 60 }
                } else if has_backup {
                    if is_reasoning { 75 } else { 45 }
                } else if is_reasoning {
                    180
                } else {
                    120
                };
                record_rpm_hit(&ck);

                let send_fut = timeout(
                    Duration::from_secs(head_timeout_secs),
                    client.request(Method::POST, &target_url).headers(hmap.clone()).body(out_bytes).send(),
                );
                let send_res = tokio::select! {
                    _ = wait_client_closed(&mut rd) => { return; }
                    r = send_fut => r,
                };
                let resp = match send_res {
                    Ok(Ok(r)) => r,
                    Ok(Err(e)) => {
                        record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        breaker_record_fail(&ck, "net", BREAKER_OPEN_MS, false);
                        attempt_trail.push(format!("{}(net)", cand.route.st_name));
                        last_err_status = 502;
                        last_failover_ok = true;
                        last_err_body = json!({"error": {"message": format!("上游站点 {} 连接失败: {}", cand.route.st_name, e), "type": "upstream_error"}}).to_string().into_bytes();
                        record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                        break;
                    }
                    Err(_) => {
                        record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        breaker_record_fail(&ck, "timeout", BREAKER_OPEN_MS, false);
                        attempt_trail.push(format!("{}(timeout)", cand.route.st_name));
                        last_err_status = 504;
                        last_failover_ok = true;
                        last_err_body = json!({"error": {"message": format!("上游站点 {} 首字节响应超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                        record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 504, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                        break;
                    }
                };
                let status = resp.status().as_u16();
                let resp_hdrs = resp.headers().clone();
                let retry_after_ms = parse_retry_after_ms(&resp_hdrs);
                let ct = resp_hdrs.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json; charset=utf-8").to_string();

                if !(200..300).contains(&status) {
                    let err_bytes = timeout(Duration::from_secs(10), resp.bytes()).await.ok().and_then(|r| r.ok()).map(|b| b.to_vec()).unwrap_or_default();
                    if !want_stream && !eff_up_stream && !stream_retried && is_stream_required_error(status, &err_bytes) {
                        record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                        record_stream_only(&rk, &ck, &cand.actual_model);
                        attempt_trail.push(format!("{}({}->stream)", cand.route.st_name, status));
                        force_up_stream = true;
                        stream_retried = true;
                        continue;
                    }
                    if sp_i + 1 < shape_plan.len() && is_wrong_endpoint_error(status, &err_bytes) {
                        attempt_trail.push(format!("{}({}->{})", cand.route.st_name, status, shape_plan[sp_i + 1]));
                        switch_next_shape = true;
                        break;
                    }
                    let err_cls = classify_upstream_error(status, &err_bytes);
                    match err_cls {
                        UpstreamErrClass::UpstreamBusy => {
                            if queue_waits_used < QUEUE_MAX_WAITS && queue_waited_ms < QUEUE_BUDGET_MS {
                                let base_wait = parse_suggested_wait_ms(&resp_hdrs, &err_bytes).unwrap_or(3000);
                                let jitter = queue_jitter_ms(now_ms().wrapping_add(idx as u64));
                                let rem = QUEUE_BUDGET_MS.saturating_sub(queue_waited_ms);
                                let wait_ms = base_wait.saturating_add(jitter).min(rem).max(400);
                                queue_waits_used += 1;
                                queue_waited_ms = queue_waited_ms.saturating_add(wait_ms);
                                attempt_trail.push(format!("{}(busy-wait:{}ms)", cand.route.st_name, wait_ms));
                                tokio::select! {
                                    _ = wait_client_closed(&mut rd) => { return; }
                                    _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {}
                                }
                                continue;
                            }
                            attempt_trail.push(format!("{}(busy)", cand.route.st_name));
                            last_err_status = if status == 400 || status == 422 { 503 } else { status };
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ModelBusy => {
                            attempt_trail.push(format!("{}(model-busy)", cand.route.st_name));
                            last_err_status = if status == 400 || status == 422 { 503 } else { status };
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ClientRejected => {
                            attempt_trail.push(format!("{}(client-rej)", cand.route.st_name));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ModelGone => {
                            breaker_record_fail(&ck, "model_gone", COOLDOWN_QUOTA_MS, true);
                            attempt_trail.push(format!("{}(model-gone)", cand.route.st_name));
                            last_err_status = if status == 400 || status == 422 { 502 } else { status };
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::HardCredit => {
                            record_failure_cooldown(&rk, &ck, COOLDOWN_QUOTA_MS, retry_after_ms, true);
                            attempt_trail.push(format!("{}(quota)", cand.route.st_name));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::AuthDead => {
                            record_failure_cooldown(&rk, &ck, COOLDOWN_AUTH_MS, retry_after_ms, true);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::SoftRate => {
                            record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ServerError => {
                            breaker_record_fail(&ck, "5xx", BREAKER_OPEN_MS, false);
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::NonPenaltyClient => {
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = is_retryable_error_body(status, &err_bytes);
                        }
                    }
                    last_err_ct = ct; last_err_body = err_bytes;
                    record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, status, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                    break;
                }

                let ct_low = ct.to_ascii_lowercase();
                let up_is_json = ct_low.contains("application/json") && !ct_low.contains("text/event-stream");
                let up_is_sse = ct_low.contains("text/event-stream") || (eff_up_stream && !up_is_json);
                let is_translated = !translated_tag.is_empty();
                let failover_used = idx > 0;
                let used_affinity = affinity_hit && idx == 0;

                if want_stream && up_is_sse {
                    let mut byte_stream = resp.bytes_stream();
                    let first_timeout_secs = if cfg.first_byte_timeout_sec > 0 {
                        cfg.first_byte_timeout_sec
                    } else if has_backup {
                        if is_reasoning { 45 } else { 25 }
                    } else if is_reasoning {
                        90
                    } else {
                        60
                    };
                    let mut probe = SseVisibilityProbe::new(up_shape);
                    let mut sniff_fail_tag: Option<&'static str> = None;
                    let mut sniff_err_payload: Vec<u8> = Vec::new();
                    let mut sniff_no_penalty = false;
                    let mut sniff_eof = false;

                    loop {
                        let next_chunk = tokio::select! {
                            _ = wait_client_closed(&mut rd) => { return; }
                            nxt = timeout(Duration::from_secs(first_timeout_secs), byte_stream.next()) => nxt,
                        };
                        match next_chunk {
                            Ok(Some(Ok(b))) => {
                                if b.is_empty() { continue; }
                                match probe.feed_and_check(b.as_ref()) {
                                    SseProbeVerdict::Pending => continue,
                                    SseProbeVerdict::Visible => break,
                                    SseProbeVerdict::Refusal(_) => {
                                        sniff_fail_tag = Some("sse-refusal");
                                        sniff_no_penalty = true;
                                        break;
                                    }
                                    SseProbeVerdict::StreamError(eb) => {
                                        sniff_fail_tag = Some("sse-err");
                                        sniff_err_payload = eb;
                                        break;
                                    }
                                }
                            }
                            Ok(Some(Err(_))) => { sniff_fail_tag = Some("sse-net"); break; }
                            Ok(None) => {
                                sniff_eof = true;
                                match probe.finalize_on_eof() {
                                    SseProbeVerdict::Visible => break,
                                    SseProbeVerdict::Refusal(_) => {
                                        sniff_fail_tag = Some("sse-refusal");
                                        sniff_no_penalty = true;
                                        break;
                                    }
                                    SseProbeVerdict::StreamError(eb) => {
                                        sniff_fail_tag = Some("sse-err");
                                        sniff_err_payload = eb;
                                        break;
                                    }
                                    SseProbeVerdict::Pending => {
                                        sniff_fail_tag = Some("empty-sse");
                                        break;
                                    }
                                }
                            }
                            Err(_) => { sniff_fail_tag = Some("ttft-timeout"); break; }
                        }
                    }

                    if let Some(ftag) = sniff_fail_tag {
                        let fcode: u16 = if ftag == "ttft-timeout" { 504 } else { 502 };
                        if !sniff_no_penalty {
                            let err_c = classify_upstream_error(fcode, &sniff_err_payload);
                            if !matches!(err_c, UpstreamErrClass::UpstreamBusy | UpstreamErrClass::ModelBusy | UpstreamErrClass::NonPenaltyClient) {
                                breaker_record_fail(&ck, ftag, BREAKER_OPEN_MS, false);
                                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                            }
                        }
                        attempt_trail.push(format!("{}({})", cand.route.st_name, ftag));
                        last_err_status = fcode;
                        last_failover_ok = true;
                        last_err_ct = "application/json; charset=utf-8".to_string();
                        last_err_body = if !sniff_err_payload.is_empty() {
                            sniff_err_payload
                        } else {
                            json!({"error": {"message": format!("上游站点 {} 流式首包异常 ({})", cand.route.st_name, ftag), "type": "upstream_stream_error"}}).to_string().into_bytes()
                        };
                        record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, fcode, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                        break;
                    }

                    let first_bytes = probe.buf;
                    let ttft_ms = now_ms().saturating_sub(req_t0);
                    record_success_health(&rk, &ck, ttft_ms);
                    record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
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
                    let mut head = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
                        status, reason_phrase(status), out_ct
                    );
                    for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                    head.push_str("\r\n");
                    if write_all_bounded(&mut wr, head.as_bytes()).await {
                        let _ = flush_bounded(&mut wr).await;
                        let pump_res = tokio::select! {
                            _ = wait_client_closed(&mut rd) => None,
                            toks = async {
                                if client_shape == "messages" && up_shape == "chat" {
                                    stream_translate_openai_to_anthropic(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else if client_shape == "chat" && up_shape == "messages" {
                                    stream_translate_anthropic_to_openai(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else if client_shape == "chat" && up_shape == "responses" {
                                    stream_translate_responses_to_openai(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else {
                                    if first_bytes.is_empty() || write_chunk(&mut wr, &first_bytes).await {
                                        if !sniff_eof {
                                            while let Ok(Some(chunk_res)) = timeout(Duration::from_secs(eff_idle_secs), byte_stream.next()).await {
                                                match chunk_res {
                                                    Ok(bytes) if !bytes.is_empty() => { if !write_chunk(&mut wr, &bytes).await { break; } }
                                                    Ok(_) => {}
                                                    Err(_) => break,
                                                }
                                            }
                                        }
                                    }
                                    (0u64, 0u64)
                                }
                            } => Some(toks),
                        };
                        if let Some((pt, ct2)) = pump_res {
                            prompt_toks = pt; comp_toks = ct2;
                            let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                            let _ = flush_bounded(&mut wr).await;
                        }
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

                let mut stream_aggregated = false;
                let mut resp_bytes: Vec<u8> = if !want_stream && up_is_sse {
                    let mut byte_stream = resp.bytes_stream();
                    let first_timeout_secs = if cfg.first_byte_timeout_sec > 0 {
                        cfg.first_byte_timeout_sec
                    } else if has_backup {
                        if is_reasoning { 45 } else { 25 }
                    } else if is_reasoning {
                        90
                    } else {
                        60
                    };
                    let mut probe = SseVisibilityProbe::new(up_shape);
                    let mut sniff_fail_tag: Option<&'static str> = None;
                    let mut sniff_err_payload: Vec<u8> = Vec::new();
                    let mut sniff_no_penalty = false;
                    let mut sniff_eof = false;

                    loop {
                        let next_chunk = tokio::select! {
                            _ = wait_client_closed(&mut rd) => { return; }
                            nxt = timeout(Duration::from_secs(first_timeout_secs), byte_stream.next()) => nxt,
                        };
                        match next_chunk {
                            Ok(Some(Ok(b))) => {
                                if b.is_empty() { continue; }
                                match probe.feed_and_check(b.as_ref()) {
                                    SseProbeVerdict::Pending => continue,
                                    SseProbeVerdict::Visible => break,
                                    SseProbeVerdict::Refusal(_) => { sniff_fail_tag = Some("sse-refusal"); sniff_no_penalty = true; break; }
                                    SseProbeVerdict::StreamError(eb) => { sniff_fail_tag = Some("sse-err"); sniff_err_payload = eb; break; }
                                }
                            }
                            Ok(Some(Err(_))) => { sniff_fail_tag = Some("sse-net"); break; }
                            Ok(None) => {
                                sniff_eof = true;
                                match probe.finalize_on_eof() {
                                    SseProbeVerdict::Visible => break,
                                    SseProbeVerdict::Refusal(_) => { sniff_fail_tag = Some("sse-refusal"); sniff_no_penalty = true; break; }
                                    SseProbeVerdict::StreamError(eb) => { sniff_fail_tag = Some("sse-err"); sniff_err_payload = eb; break; }
                                    SseProbeVerdict::Pending => { sniff_fail_tag = Some("empty-sse"); break; }
                                }
                            }
                            Err(_) => { sniff_fail_tag = Some("ttft-timeout"); break; }
                        }
                    }
                    if let Some(ftag) = sniff_fail_tag {
                        let fcode: u16 = if ftag == "ttft-timeout" { 504 } else { 502 };
                        if !sniff_no_penalty {
                            breaker_record_fail(&ck, ftag, BREAKER_OPEN_MS, false);
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        }
                        attempt_trail.push(format!("{}({})", cand.route.st_name, ftag));
                        last_err_status = fcode;
                        last_failover_ok = true;
                        last_err_ct = "application/json; charset=utf-8".to_string();
                        last_err_body = if !sniff_err_payload.is_empty() {
                            sniff_err_payload
                        } else {
                            json!({"error": {"message": format!("上游站点 {} 流式首包异常 ({})", cand.route.st_name, ftag), "type": "upstream_stream_error"}}).to_string().into_bytes()
                        };
                        record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, fcode, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                        break;
                    }
                    let first_bytes = probe.buf;
                    let agg_opt = tokio::select! {
                        _ = wait_client_closed(&mut rd) => None,
                        v = async {
                            if sniff_eof {
                                let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                if up_shape == "messages" {
                                    collect_anthropic_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                } else if up_shape == "responses" {
                                    collect_responses_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                } else {
                                    collect_openai_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                }
                            } else if up_shape == "messages" {
                                collect_anthropic_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
                            } else if up_shape == "responses" {
                                collect_responses_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
                            } else {
                                collect_openai_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
                            }
                        } => Some(v),
                    };
                    let agg_val = match agg_opt { Some(v) => v, None => return };
                    stream_aggregated = true;
                    serde_json::to_vec(&agg_val).unwrap_or_default()
                } else {
                    let body_fut = timeout(Duration::from_secs(eff_body_secs), resp.bytes());
                    let resp_bytes_opt = tokio::select! {
                        _ = wait_client_closed(&mut rd) => { return; }
                        r = body_fut => r.ok().and_then(|x| x.ok()).map(|b| b.to_vec()),
                    };
                    match resp_bytes_opt {
                        Some(b) if !b.is_empty() => b,
                        _ => {
                            breaker_record_fail(&ck, "empty-body", BREAKER_OPEN_MS, false);
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                            attempt_trail.push(format!("{}(empty-body)", cand.route.st_name));
                            last_err_status = 502;
                            last_failover_ok = true;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = json!({"error": {"message": format!("上游站点 {} 返回空响应体", cand.route.st_name), "type": "upstream_empty_error"}}).to_string().into_bytes();
                            record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                            break;
                        }
                    }
                };
                if !stream_aggregated {
                    if let Ok(jv_chk) = serde_json::from_slice::<Value>(&resp_bytes) {
                        if is_soft_error_json(&jv_chk) {
                            let ec = classify_upstream_error(200, &resp_bytes);
                            if !matches!(ec, UpstreamErrClass::UpstreamBusy | UpstreamErrClass::ModelBusy | UpstreamErrClass::NonPenaltyClient) {
                                breaker_record_fail(&ck, "200-err", BREAKER_OPEN_MS, false);
                                record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                            }
                            attempt_trail.push(format!("{}(200-err)", cand.route.st_name));
                            last_err_status = 502;
                            last_failover_ok = true;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = resp_bytes;
                            record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                            break;
                        }
                    }
                }

                let mut auto_cont_rounds: usize = 0;
                if cfg.auto_continue && !want_stream && client_shape == "chat" {
                    let init_oai: Option<Value> = if up_shape == "messages" {
                        serde_json::from_slice::<Value>(&resp_bytes).ok().map(|v| translate_anthropic_resp_to_openai(&v, &requested_model).0)
                    } else if up_shape == "responses" {
                        serde_json::from_slice::<Value>(&resp_bytes).ok().map(|v| translate_responses_resp_to_openai(&v, &requested_model).0)
                    } else {
                        serde_json::from_slice::<Value>(&resp_bytes).ok()
                    };
                    if let Some(mut cur_v) = init_oai {
                        let first_ch = cur_v.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first());
                        let first_fr = first_ch.and_then(|c| c.get("finish_reason")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let first_has_tools = first_ch.and_then(|c| c.get("message")).and_then(|m| m.get("tool_calls")).and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
                        let mut acc_text = first_ch.and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let mut acc_reason = first_ch.and_then(|c| c.get("message")).and_then(|m| m.get("reasoning_content")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let (mut sum_in, mut sum_out) = extract_usage_tokens(&cur_v);
                        if !first_has_tools && !acc_text.is_empty() && is_truncated_finish_reason(&first_fr) {
                            let mut prev_seg = acc_text.clone();
                            let mut last_fr = first_fr;
                            for _r_i in 0..AUTO_CONTINUE_MAX_ROUNDS {
                                let mut next_req = body_json.clone();
                                if let Some(msgs) = next_req.get_mut("messages").and_then(|v| v.as_array_mut()) {
                                    msgs.push(json!({"role": "assistant", "content": acc_text}));
                                    msgs.push(json!({"role": "user", "content": "请继续输出，从你中断的地方继续，不要重复已经写过的内容，不要重新开始。"}));
                                }
                                let mut cont_body = if up_shape == "messages" {
                                    translate_openai_req_to_anthropic(&next_req, &cand.actual_model)
                                } else if up_shape == "responses" {
                                    translate_openai_chat_req_to_responses(&next_req, &cand.actual_model, eff_up_stream)
                                } else {
                                    normalize_chat_messages_developer_role(&mut next_req);
                                    next_req
                                };
                                if eff_up_stream {
                                    if let Some(o) = cont_body.as_object_mut() { o.insert("stream".to_string(), Value::Bool(true)); }
                                }
                                let (c_url, c_hdr) = build_upstream_target_and_headers(cand, up_shape, eff_up_stream, &mut cont_body);
                                let c_bytes = match serde_json::to_vec(&cont_body) { Ok(b) => b, Err(_) => break };
                                let c_resp = match timeout(Duration::from_secs(eff_body_secs), client.request(Method::POST, &c_url).headers(c_hdr).body(c_bytes).send()).await {
                                    Ok(Ok(r)) if r.status().is_success() => r,
                                    _ => break,
                                };
                                let c_ct = c_resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
                                let c_val: Option<Value> = if c_ct.contains("text/event-stream") || (eff_up_stream && !c_ct.contains("application/json")) {
                                    let bs = c_resp.bytes_stream();
                                    let av = if up_shape == "messages" {
                                        collect_anthropic_sse_to_json(&[], bs, &cand.actual_model, eff_idle_secs).await
                                    } else if up_shape == "responses" {
                                        collect_responses_sse_to_json(&[], bs, &cand.actual_model, eff_idle_secs).await
                                    } else {
                                        collect_openai_sse_to_json(&[], bs, &cand.actual_model, eff_idle_secs).await
                                    };
                                    Some(av)
                                } else {
                                    timeout(Duration::from_secs(eff_body_secs), c_resp.bytes()).await.ok().and_then(|x| x.ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                                };
                                let next_oai = match c_val {
                                    Some(v) if up_shape == "messages" => translate_anthropic_resp_to_openai(&v, &requested_model).0,
                                    Some(v) if up_shape == "responses" => translate_responses_resp_to_openai(&v, &requested_model).0,
                                    Some(v) => v,
                                    None => break,
                                };
                                let (ni, no) = extract_usage_tokens(&next_oai);
                                sum_in = sum_in.saturating_add(ni);
                                sum_out = sum_out.saturating_add(no);
                                let n_ch = next_oai.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first());
                                let n_txt = n_ch.and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(|v| v.as_str()).unwrap_or("");
                                let n_rsn = n_ch.and_then(|c| c.get("message")).and_then(|m| m.get("reasoning_content")).and_then(|v| v.as_str()).unwrap_or("");
                                let n_fr = n_ch.and_then(|c| c.get("finish_reason")).and_then(|v| v.as_str()).unwrap_or("stop");
                                let n_tools = n_ch.and_then(|c| c.get("message")).and_then(|m| m.get("tool_calls")).and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
                                if n_txt.is_empty() && !n_tools { break; }
                                acc_text.push_str(n_txt);
                                if !n_rsn.is_empty() { acc_reason.push_str(n_rsn); }
                                last_fr = n_fr.to_string();
                                auto_cont_rounds += 1;
                                if n_tools || !is_truncated_finish_reason(&last_fr) { break; }
                                if positional_similarity(&prev_seg, n_txt) > AUTO_CONTINUE_SIM_STOP { break; }
                                prev_seg = n_txt.to_string();
                            }
                            if auto_cont_rounds > 0 {
                                if let Some(ch0) = cur_v.get_mut("choices").and_then(|v| v.as_array_mut()).and_then(|a| a.first_mut()) {
                                    if let Some(m0) = ch0.get_mut("message").and_then(|m| m.as_object_mut()) {
                                        m0.insert("content".to_string(), Value::String(acc_text));
                                        if !acc_reason.is_empty() { m0.insert("reasoning_content".to_string(), Value::String(acc_reason)); }
                                    }
                                    if let Some(c0) = ch0.as_object_mut() {
                                        c0.insert("finish_reason".to_string(), Value::String(last_fr));
                                    }
                                }
                                if let Some(root) = cur_v.as_object_mut() {
                                    root.insert("model".to_string(), Value::String(requested_model.clone()));
                                    root.insert("usage".to_string(), json!({"prompt_tokens": sum_in, "completion_tokens": sum_out, "total_tokens": sum_in.saturating_add(sum_out)}));
                                }
                                if let Ok(merged_b) = serde_json::to_vec(&cur_v) {
                                    resp_bytes = merged_b;
                                    stream_aggregated = true;
                                }
                            }
                        }
                    }
                }

                let elapsed_first = now_ms().saturating_sub(req_t0);
                record_success_health(&rk, &ck, elapsed_first);
                record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                if cfg.affinity && !session_fp.is_empty() {
                    AFFINITY_MAP.insert(session_fp.clone(), (rk.clone(), now_ms() + AFFINITY_TTL_MS));
                    if AFFINITY_MAP.len() > 256 { let now_c = now_ms(); AFFINITY_MAP.retain(|_, (_, exp)| *exp > now_c); }
                }
                let ok_tag = match (translated_tag.is_empty(), stream_aggregated) {
                    (true, false) => format!("{}(200)", cand.route.st_name),
                    (true, true) => format!("{}(200,sse->json)", cand.route.st_name),
                    (false, false) => format!("{}(200,{})", cand.route.st_name, translated_tag),
                    (false, true) => format!("{}(200,{},sse->json)", cand.route.st_name, translated_tag),
                };
                attempt_trail.push(ok_tag);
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
                if stream_aggregated { extra.push(("X-Mirror-Stream-Aggregated", "1".to_string())); }
                if auto_cont_rounds > 0 { extra.push(("X-Mirror-Auto-Continue", auto_cont_rounds.to_string())); }
                let mut prompt_toks = 0u64;
                let mut comp_toks = 0u64;

                if want_stream && up_is_json {
                    if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                        if client_shape == "messages" || client_shape == "chat" {
                            let mut head = format!(
                                "HTTP/1.1 {} {}\r\nContent-Type: text/event-stream; charset=utf-8\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
                                status, reason_phrase(status)
                            );
                            for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                            head.push_str("\r\n");
                            if write_all_bounded(&mut wr, head.as_bytes()).await {
                                let _ = flush_bounded(&mut wr).await;
                                if client_shape == "messages" {
                                    if up_shape == "chat" {
                                        let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv, &requested_model);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_anthropic_json_as_sse(&mut wr, &tr_v).await;
                                    } else {
                                        let (pt, ct2) = extract_usage_tokens(&jv);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_anthropic_json_as_sse(&mut wr, &jv).await;
                                    }
                                } else {
                                    if up_shape == "messages" {
                                        let (tr_v, pt, ct2) = translate_anthropic_resp_to_openai(&jv, &requested_model);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_openai_json_as_sse(&mut wr, &tr_v, &requested_model).await;
                                    } else if up_shape == "responses" {
                                        let (tr_v, pt, ct2) = translate_responses_resp_to_openai(&jv, &requested_model);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_openai_json_as_sse(&mut wr, &tr_v, &requested_model).await;
                                    } else {
                                        let (pt, ct2) = extract_usage_tokens(&jv);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_openai_json_as_sse(&mut wr, &jv, &requested_model).await;
                                    }
                                }
                                let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                                let _ = flush_bounded(&mut wr).await;
                            }
                        } else {
                            let (pt, ct2) = extract_usage_tokens(&jv);
                            prompt_toks = pt; comp_toks = ct2;
                            write_bytes_response(&mut wr, status, &ct, &extra, &resp_bytes).await;
                        }
                    } else {
                        write_bytes_response(&mut wr, status, &ct, &extra, &resp_bytes).await;
                    }
                } else {
                    let mut out_ct = if stream_aggregated { "application/json; charset=utf-8".to_string() } else { ct.clone() };
                    if auto_cont_rounds > 0 {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (pt, ct2) = extract_usage_tokens(&jv);
                            prompt_toks = pt; comp_toks = ct2;
                        }
                        out_ct = "application/json; charset=utf-8".to_string();
                    } else if client_shape == "messages" && up_shape == "chat" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv, &requested_model);
                            prompt_toks = pt; comp_toks = ct2;
                            if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                        }
                    } else if client_shape == "chat" && up_shape == "messages" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (tr_v, pt, ct2) = translate_anthropic_resp_to_openai(&jv, &requested_model);
                            prompt_toks = pt; comp_toks = ct2;
                            if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                        }
                    } else if client_shape == "chat" && up_shape == "responses" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (tr_v, pt, ct2) = translate_responses_resp_to_openai(&jv, &requested_model);
                            prompt_toks = pt; comp_toks = ct2;
                            if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                        }
                    } else if stream_aggregated || ct.to_ascii_lowercase().contains("json") {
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
                    write_bytes_response(&mut wr, status, &out_ct, &extra, &resp_bytes).await;
                }
                let total_ms = now_ms().saturating_sub(t0);
                record_station_stat(&cand.route.st_id, &cand.route.st_name, &cand.actual_model, status, total_ms, is_translated, prompt_toks, comp_toks);
                push_log(GatewayLogItem {
                    at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                    station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                    failover_used, affinity_hit: used_affinity, stream: want_stream, translated: translated_tag, client_ip: peer.ip().to_string(),
                }).await;
                return;
            }
            if !switch_next_shape { break; }
        }
        if !cfg.failover || !last_failover_ok { break 'cand_loop; }
    }

    let trail_str = attempt_trail.join(" -> ");
    let extra = vec![("X-Mirror-Route", last_station.clone()), ("X-Mirror-Attempts", trail_str.clone())];
    if last_err_body.is_empty() {
        let fallback = json!({"error": {"message": format!("所有候选站点均转发失败 ({})", trail_str), "type": "gateway_failover_exhausted"}}).to_string();
        write_bytes_response(&mut wr, last_err_status, "application/json; charset=utf-8", &extra, fallback.as_bytes()).await;
    } else {
        write_bytes_response(&mut wr, last_err_status, &last_err_ct, &extra, &last_err_body).await;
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
    if let Some(host_hdr) = req.headers.get("host") {
        if !is_allowed_host_header(host_hdr) {
            write_json_error(&mut stream, 403, "forbidden", "安全拦截：禁止非本机/非IP域名 Host 访问本地网关（防 DNS Rebinding）").await;
            return;
        }
    }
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
            let want_decoded = percent_decode_str(model_id_raw.trim(), false);
            let want_id = want_decoded.trim();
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
        if !req.state_file.trim().is_empty() {
            set_state_file_and_load(&req.state_file);
        }
        let clean_routes = sanitize_routes(req.routes);
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean_routes);
        let (tx, mut rx) = watch::channel(false);
        {
            let mut st = GW_STATE.write().await;
            st.running = true; st.started_at = now_ms(); st.bind_addr = actual_bind.clone();
            st.config = RuntimeConfig {
                port: actual_port, allow_lan: req.allow_lan, api_key: req.api_key.trim().to_string(),
                strategy: normalize_strategy(&req.strategy), affinity: req.affinity, failover: req.failover,
                only_verified: req.only_verified, cross_protocol: req.cross_protocol,
                auto_continue: req.auto_continue,
                connect_timeout_sec: clamp_timeout_sec(req.connect_timeout_sec),
                first_byte_timeout_sec: clamp_timeout_sec(req.first_byte_timeout_sec),
                idle_timeout_sec: clamp_timeout_sec(req.idle_timeout_sec),
                body_timeout_sec: clamp_timeout_sec(req.body_timeout_sec),
                routes: clean_routes,
            };
            st.shutdown_tx = Some(tx);
        }
        tokio::spawn(async move {
            let conn_sem = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNS));
            loop {
                tokio::select! {
                    _ = rx.changed() => { if *rx.borrow() { break; } }
                    acc = listener.accept() => {
                        match acc {
                            Ok((mut sock, peer)) => {
                                let _ = sock.set_nodelay(true);
                                match conn_sem.clone().try_acquire_owned() {
                                    Ok(permit) => {
                                        tokio::spawn(async move {
                                            let _permit = permit;
                                            handle_client_conn(sock, peer).await;
                                        });
                                    }
                                    Err(_) => {
                                        tokio::spawn(async move {
                                            write_json_error(&mut sock, 503, "server_busy", "本地网关并发连接数已达上限，请稍后重试").await;
                                        });
                                    }
                                }
                            }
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
        if let Some(ac) = req.auto_continue { st.config.auto_continue = ac; }
        if let Some(v) = req.connect_timeout_sec { st.config.connect_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.first_byte_timeout_sec { st.config.first_byte_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.idle_timeout_sec { st.config.idle_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.body_timeout_sec { st.config.body_timeout_sec = clamp_timeout_sec(v); }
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
            "autoContinue": st.config.auto_continue,
            "connectTimeoutSec": st.config.connect_timeout_sec,
            "firstByteTimeoutSec": st.config.first_byte_timeout_sec,
            "idleTimeoutSec": st.config.idle_timeout_sec,
            "bodyTimeoutSec": st.config.body_timeout_sec,
            "breakerOpenCount": breaker_open_count(),
            "learnedCount": LEARNED_SHAPE_MAP.len(),
            "stationStats": Value::Object(st_stats), "logs": logs
        }).to_string()
    })
}

pub fn gateway_clear_logs_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let mut st = GW_STATE.write().await;
        st.logs.clear(); COOLDOWN_MAP.clear(); STATION_COOLDOWN_MAP.clear(); FAIL_STREAK_MAP.clear(); AFFINITY_MAP.clear(); STATION_STATS.clear(); LEARNED_SHAPE_MAP.clear(); STREAM_ONLY_MAP.clear(); BREAKER_MAP.clear(); RPM_MAP.clear();
        persist_gateway_state(true);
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
        assert_eq!(resp_req["max_output_tokens"], 16);
        let resp_json = json!({
            "id": "resp_123", "object": "response", "status": "completed", "model": "gpt-6-astra",
            "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "hello from responses"}]}],
            "usage": {"input_tokens": 5, "output_tokens": 3}
        });
        let (oai_v, pt, ct) = translate_responses_resp_to_openai(&resp_json, "auto/gpt-6-astra");
        assert_eq!(oai_v["choices"][0]["message"]["content"], "hello from responses");
        assert_eq!((pt, ct), (5, 3));

        // 2. NetGuard DNS rebinding check
        assert!(is_allowed_host_header("127.0.0.1:18080"));
        assert!(is_allowed_host_header("localhost:18080"));
        assert!(is_allowed_host_header("192.168.1.10:18080"));
        assert!(is_allowed_host_header("[::1]:18080"));
        assert!(is_allowed_host_header("myphone.local:18080"));
        assert!(!is_allowed_host_header("evil-rebind.example.com:18080"));

        // 3. developer -> system normalization
        let mut chat_b = json!({"model": "gpt-5", "messages": [{"role": "developer", "content": "sys"}, {"role": "user", "content": "hi"}]});
        normalize_chat_messages_developer_role(&mut chat_b);
        assert_eq!(chat_b["messages"][0]["role"], "system");

        // 4. Upstream error classification (non-penalty vs penalty)
        assert_eq!(classify_upstream_error(429, br#"{"code":"6021","message":"upstream queue is full, please retry in 5 seconds"}"#), UpstreamErrClass::UpstreamBusy);
        assert_eq!(classify_upstream_error(403, br#"{"error":{"code":"unauthorized_client_error"}}"#), UpstreamErrClass::ClientRejected);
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
}
