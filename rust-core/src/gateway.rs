use crate::http::{check_proxy_dns_ssrf, get_or_build_client_with_timeout};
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
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex, OwnedSemaphorePermit, RwLock, Semaphore};
use tokio::time::timeout;

const MAX_LINE_BYTES: usize = 8 * 1024;
const MAX_PATH_BYTES: usize = 4 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 256;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 24 * 1024 * 1024;
const MAX_GLOBAL_BODY_BYTES: usize = 96 * 1024 * 1024;
const MAX_LOGS: usize = 120;
const MAX_CONCURRENT_CONNS: usize = 64;
// P0 未鉴权慢连接隔离：pre-auth（读完请求头+鉴权+读完 body 之前）单独限流，
// 不得占满全部并发池；单 IP 再加一层上限，慢连接超限立即 503。
const MAX_PREAUTH_CONNS: usize = 16;
const MAX_PREAUTH_PER_IP: usize = 8;
const HEAD_READ_TIMEOUT_SECS: u64 = 10;
const BODY_READ_TIMEOUT_SECS: u64 = 120;
const MAX_CHUNK_COUNT: usize = 100_000;
// P0 上游响应体上限：错误体/普通 JSON/画图分别限长流式读取，超限丢弃不 OOM。
const MAX_UPSTREAM_ERROR_BYTES: usize = 256 * 1024;
const MAX_UPSTREAM_RESP_BYTES: usize = 32 * 1024 * 1024;
const MAX_IMAGE_RESP_BYTES: usize = 64 * 1024 * 1024;
const MAX_SSE_CARRY_BYTES: usize = 8 * 1024 * 1024;
const AFFINITY_TTL_MS: u64 = 15 * 60 * 1000;
const COOLDOWN_RATE_LIMIT_MS: u64 = 45 * 1000;
const COOLDOWN_AUTH_MS: u64 = 90 * 1000;
const COOLDOWN_QUOTA_MS: u64 = 180 * 1000;
const COOLDOWN_NET_MS: u64 = 30 * 1000;
const COOLDOWN_MAX_MS: u64 = 300 * 1000;
const SSE_CHUNK_IDLE_SECS: u64 = 60;
const SSE_REASONING_IDLE_SECS: u64 = 120;
const SSE_KEEPALIVE_INTERVAL_SECS: u64 = 15;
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

// R51: app-lock depth defence. Java calls nativeSetAppLocked (JNI only,
// not exposed via invokeRust) whenever the app lock engages/releases.
static APP_LOCKED: AtomicBool = AtomicBool::new(false);
pub fn set_app_locked(locked: bool) { APP_LOCKED.store(locked, Ordering::SeqCst); }
pub fn is_app_locked() -> bool { APP_LOCKED.load(Ordering::SeqCst) }

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn now_secs() -> u64 { now_ms() / 1000 }

fn const_time_eq(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() { return false; }
    let ha = Sha256::digest(a.as_bytes());
    let hb = Sha256::digest(b.as_bytes());
    let mut diff: u8 = 0;
    for i in 0..32 {
        diff |= ha[i] ^ hb[i];
    }
    std::hint::black_box(diff) == 0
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

/// JS 口径的分隔段匹配：(^|[-_\\/:])seg($|[-_])，如 foo-t2i / t2i-v2 / my-image-model。
fn has_delimited_segment(m: &str, seg: &str) -> bool {
    let bytes = m.as_bytes();
    let mut start = 0usize;
    while let Some(pos) = m[start..].find(seg) {
        let i = start + pos;
        let before_ok = i == 0 || matches!(bytes[i - 1], b'-' | b'_' | b'/' | b':');
        let after = i + seg.len();
        let after_ok = after == m.len() || matches!(bytes[after], b'-' | b'_');
        if before_ok && after_ok { return true; }
        start = i + 1;
    }
    false
}

fn is_embedding_model(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    m.contains("embedding") || has_delimited_segment(&m, "embed")
        || m.contains("text-embed") || m.ends_with("-embeddings")
}

fn is_image_model(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() { return false; }
    if m.contains("embed") || m.contains("whisper") || m.contains("transcribe")
        || m.contains("rerank") || m.contains("moderation")
        || m.starts_with("tts-") || m.contains("-tts") || m.contains("/tts")
    {
        return false;
    }
    if m.contains("dall-e") || m.contains("dalle") || m.contains("gpt-image")
        || m.contains("gpt-4o-image") || m.contains("chatgpt-image")
        || m.contains("sora-image") || m.contains("sora_image")
        || m.contains("nano-banana") || m.contains("nanobanana")
        || m.contains("imagen") || m.contains("midjourney")
        || m.starts_with("mj_") || m.starts_with("mj-")
        || m.contains("flux") || m.contains("stable-diffusion") || m.contains("sdxl")
        || m.contains("ideogram") || m.contains("recraft") || m.contains("kolors")
        || m.contains("cogview") || m.contains("wanx") || m.contains("seedream")
        || m.contains("jimeng") || m.contains("grok-imagine")
        || m.contains("hidream") || m.contains("playground-v")
        || m.contains("luma-photon") || m.contains("image-gen")
        || m.contains("text-to-image") || m.contains("irag")
        || m.ends_with("-image") || m.ends_with("_image") || m.ends_with("/image")
        || has_delimited_segment(&m, "t2i") || has_delimited_segment(&m, "i2i")
        // my-image 类：image 作为分隔段（my-image-v2 / image-model），对齐 JS
        // (^|[-_\/:])image($|[-_0-9])；image-gen/text-to-image 已在上方覆盖
        || has_delimited_segment(&m, "image")
        || m.starts_with("image") && m[5..].starts_with(|c: char| c.is_ascii_digit())
    {
        return true;
    }
    if (m.contains("gemini") || m.contains("doubao") || m.contains("grok")
        || m.contains("qwen") || m.contains("hunyuan") || m.contains("kling"))
        && m.contains("image")
    {
        return true;
    }
    m == "sd3" || m.contains("-sd3") || m.contains("/sd3") || m.contains("sd-3")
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

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayRouteEntry {
    pub st_id: String,
    #[serde(default)]
    pub st_name: String,
    #[serde(default = "def_acct_id")]
    pub acct_id: String,
    #[serde(default)]
    pub provider_slug: String,
    pub api_base: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub api_keys: Vec<String>,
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
    pub fallback_models: Vec<String>,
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
    pub known_price_per_1k: Option<f64>,
    #[serde(default)]
    pub expire_at_ms: u64,
    #[serde(default)]
    pub priority_weight: i32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPolicyRule {
    #[serde(default)]
    pub model_pattern: String,
    #[serde(default)]
    pub strategy: String,
    #[serde(default)]
    pub preferred_routes: Vec<String>,
}

fn def_reserve_tokens() -> u64 { 1000 }

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayClientRule {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub revoked: bool,
    #[serde(default)]
    pub allowed_models: Vec<String>,
    #[serde(default)]
    pub budget_requests: u64,
    #[serde(default)]
    pub budget_tokens: u64,
    #[serde(default = "def_reserve_tokens")]
    pub reserve_tokens_per_req: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientUsageRecord {
    #[serde(default)]
    pub requests: u64,
    #[serde(default)]
    pub tokens: u64,
    #[serde(default)]
    pub reserved_requests: u64,
    #[serde(default)]
    pub reserved_tokens: u64,
    #[serde(default)]
    pub last_at: u64,
}

fn def_acct_id() -> String { "default".to_string() }
fn def_cost_tier() -> u8 { 1 }

impl GatewayRouteEntry {
    fn route_key(&self) -> String { format!("{}::{}", self.st_id, self.acct_id) }
    fn ordered_active_keys(&self, now: u64) -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        for k in &self.api_keys {
            let kt = k.trim();
            if !kt.is_empty() && !all.iter().any(|x| x == kt) { all.push(kt.to_string()); }
        }
        let pk = self.api_key.trim();
        if !pk.is_empty() && !all.iter().any(|x| x == pk) { all.insert(0, pk.to_string()); }
        if all.is_empty() { return vec![String::new()]; }
        if all.len() == 1 { return all; }
        let rk = self.route_key();
        let mut fresh: Vec<String> = Vec::new();
        let mut cooled: Vec<String> = Vec::new();
        for k in all {
            let kk = key_cooldown_id(&rk, &k);
            if KEY_COOLDOWN_MAP.get(&kk).map(|v| *v > now).unwrap_or(false) {
                cooled.push(k);
            } else {
                fresh.push(k);
            }
        }
        fresh.extend(cooled);
        fresh
    }
    fn effective_slug(&self) -> String {
        if !self.provider_slug.trim().is_empty() { self.provider_slug.trim().to_string() }
        else { slugify_provider(&self.st_name, &self.st_id) }
    }
    fn is_deleted_model(&self, model: &str) -> bool {
        let t = model.trim();
        !t.is_empty() && self.deleted_models.iter().any(|m| m.trim().eq_ignore_ascii_case(t))
    }
    fn is_verified_model(&self, model: &str) -> bool {
        !self.is_deleted_model(model) && (
            self.ok_models.iter().any(|m| m.eq_ignore_ascii_case(model))
            || is_live_verified(&self.st_id, &self.acct_id, model, now_ms())
        )
    }
    fn is_fallback_model(&self, model: &str) -> bool {
        !self.is_deleted_model(model) && self.fallback_models.iter().any(|m| m.eq_ignore_ascii_case(model))
    }
    fn normalize_model_alias_key(name: &str) -> String {
        let trimmed = name.trim().to_ascii_lowercase();
        let base = trimmed.rsplit('/').next().unwrap_or(trimmed.as_str()).trim();
        let bytes = base.as_bytes();
        let mut out = String::with_capacity(base.len());
        for i in 0..bytes.len() {
            let b = bytes[i];
            if b == b'.' && i > 0 && i + 1 < bytes.len()
                && bytes[i - 1].is_ascii_digit() && bytes[i + 1].is_ascii_digit()
            {
                out.push('-');
            } else {
                out.push(b as char);
            }
        }
        out
    }
    fn matched_model_name(&self, want: &str) -> Option<String> {
        if self.is_deleted_model(want) { return None; }
        for m in &self.models { if m == want && !self.is_deleted_model(m) { return Some(m.clone()); } }
        for m in &self.models { if m.eq_ignore_ascii_case(want) && !self.is_deleted_model(m) { return Some(m.clone()); } }
        for m in &self.fallback_models { if m.eq_ignore_ascii_case(want) && !self.is_deleted_model(m) { return Some(m.clone()); } }
        let want_norm = Self::normalize_model_alias_key(want);
        if !want_norm.is_empty() {
            for m in &self.models {
                if !self.is_deleted_model(m) && Self::normalize_model_alias_key(m) == want_norm {
                    return Some(m.clone());
                }
            }
            for m in &self.fallback_models {
                if !self.is_deleted_model(m) && Self::normalize_model_alias_key(m) == want_norm {
                    return Some(m.clone());
                }
            }
        }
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
    /// B7: optional LAN TLS (self-signed + fingerprint pinning). Default
    /// off = existing plaintext LAN behavior unchanged; on = non-loopback
    /// plaintext is refused (lan_plaintext_forbidden), loopback stays http.
    #[serde(default)]
    pub lan_tls: bool,
    #[serde(default)]
    pub lan_ips: Vec<String>,
    #[serde(default)]
    pub reset_tls_cert: bool,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub checkin_ack_key: String,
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
    #[serde(default)]
    pub model_policies: Vec<ModelPolicyRule>,
    #[serde(default)]
    pub clients: Vec<GatewayClientRule>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewaySyncReq {
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub checkin_ack_key: Option<String>,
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
    #[serde(default)]
    pub model_policies: Option<Vec<ModelPolicyRule>>,
    #[serde(default)]
    pub clients: Option<Vec<GatewayClientRule>>,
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
    #[serde(default)]
    pub ttft_ms: u64,
    #[serde(default)]
    pub prompt_tokens: u64,
    #[serde(default)]
    pub completion_tokens: u64,
    #[serde(default)]
    pub total_tokens: u64,
    #[serde(default)]
    pub failover_reason: String,
    #[serde(default)]
    pub client_name: String,
    #[serde(default)]
    pub policy_used: String,
    #[serde(default)]
    pub error_summary: String,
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
    #[serde(default)]
    pub acct_id: String,
    #[serde(default)]
    pub self_test: bool,
    #[serde(default)]
    pub last_error: String,
}

#[derive(Clone, Debug, Default)]
struct RuntimeConfig {
    port: u16, allow_lan: bool, lan_tls: bool, tls_fingerprint: String, tls_san_ips: Vec<String>, api_key: String, checkin_ack_key: String, strategy: String,
    affinity: bool, failover: bool, only_verified: bool, cross_protocol: bool,
    auto_continue: bool,
    connect_timeout_sec: u64, first_byte_timeout_sec: u64, idle_timeout_sec: u64, body_timeout_sec: u64,
    routes: Vec<GatewayRouteEntry>,
    model_policies: Vec<ModelPolicyRule>,
    clients: Vec<GatewayClientRule>,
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
    shutdown_tx: Option<watch::Sender<bool>>,
    /* 批一: 监听任务退出 ack。改端口/停止必须等旧 accept 任务真
       退出才报成功, 否则旧端口僵尸监听读新配置继续接客。 */
    done_rx: Option<watch::Receiver<bool>>,
    logs: VecDeque<GatewayLogItem>,
    total_requests: AtomicU64, ok_requests: AtomicU64, failover_count: AtomicU64,
    affinity_hits: AtomicU64, translated_count: AtomicU64,
}

impl GatewayState {
    fn new() -> Self {
        Self {
            running: false, started_at: 0, bind_addr: String::new(),
            config: RuntimeConfig {
                port: 18080, allow_lan: false, lan_tls: false, tls_fingerprint: String::new(), tls_san_ips: Vec::new(), api_key: String::new(), checkin_ack_key: String::new(), strategy: "smart".to_string(),
                affinity: true, failover: true, only_verified: true, cross_protocol: true,
                auto_continue: false, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
                routes: Vec::new(), model_policies: Vec::new(), clients: Vec::new(),
            },
            shutdown_tx: None, done_rx: None, logs: VecDeque::with_capacity(MAX_LOGS + 4),
            total_requests: AtomicU64::new(0), ok_requests: AtomicU64::new(0), failover_count: AtomicU64::new(0),
            affinity_hits: AtomicU64::new(0), translated_count: AtomicU64::new(0),
        }
    }
}

static GW_STATE: Lazy<Arc<RwLock<GatewayState>>> = Lazy::new(|| Arc::new(RwLock::new(GatewayState::new())));
static GW_CTRL_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
// P1 CORS 收紧：只回显 loopback Origin，非 loopback 不发任何 CORS 头。
tokio::task_local! {
    static GW_CORS_ORIGIN: String;
}
fn is_loopback_origin(origin: &str) -> bool {
    let o = origin.trim();
    let Ok(u) = url::Url::parse(o) else { return false; };
    if u.scheme() != "http" && u.scheme() != "https" { return false; }
    if !u.username().is_empty() || u.password().is_some() { return false; }
    if u.path() != "/" || u.query().is_some() || u.fragment().is_some() { return false; }
    let Some(host) = u.host_str() else { return false; };
    let low = host.trim_matches(|c| c == '[' || c == ']').trim_end_matches('.').to_ascii_lowercase();
    low == "localhost" || low.ends_with(".localhost") || low == "::1"
        || low.parse::<IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}
fn cors_header_lines() -> String {
    let origin = GW_CORS_ORIGIN.try_with(|o| o.clone()).unwrap_or_default();
    if origin.is_empty() || !is_loopback_origin(&origin) { return String::new(); }
    format!("Access-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Headers: authorization, content-type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, openai-beta, idempotency-key, x-session-id, x-claude-code-session-id\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Max-Age: 600\r\n", origin.replace(['\r', '\n'], ""))
}
// P1 鉴权失败限速：按来源 IP 计数，连续失败指数退避封禁。
static AUTH_FAIL_MAP: Lazy<DashMap<String, (u32, u64, u64)>> = Lazy::new(DashMap::new);
fn auth_blocked_until(ip: &str, now: u64) -> Option<u64> {
    AUTH_FAIL_MAP.get(ip).and_then(|e| { let (_, until, _) = *e; if until > now { Some(until) } else { None } })
}
fn record_auth_failure(ip: &str, now: u64) {
    let mut entry = AUTH_FAIL_MAP.entry(ip.to_string()).or_insert((0, 0, now));
    let (count, _, last) = *entry;
    let count = if now.saturating_sub(last) > 10 * 60 * 1000 { 1 } else { count + 1 };
    let block_ms = if count >= 5 {
        let shift = (count - 5).min(5);
        (30_000u64 << shift).min(600_000)
    } else { 0 };
    *entry = (count, if block_ms > 0 { now + block_ms } else { 0 }, now);
    drop(entry);
    if AUTH_FAIL_MAP.len() > 4096 {
        AUTH_FAIL_MAP.retain(|_, v| now.saturating_sub(v.2) < 10 * 60 * 1000);
    }
}
fn record_auth_success(ip: &str) { AUTH_FAIL_MAP.remove(ip); }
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
    #[serde(default)]
    updated_at: u64,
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
    #[serde(default)]
    client_usage: BTreeMap<String, ClientUsageRecord>,
}

static LEARNED_SHAPE_MAP: Lazy<DashMap<String, &'static str>> = Lazy::new(DashMap::new);
static STREAM_ONLY_MAP: Lazy<DashMap<String, bool>> = Lazy::new(DashMap::new);
const MAX_REQUIRE_TOOLS_ENTRIES: usize = 256;
static REQUIRE_TOOLS_MAP: Lazy<DashMap<String, u64>> = Lazy::new(DashMap::new);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveVerifiedEntry {
    st_id: String,
    acct_id: String,
    model: String,
    at: u64,
    ms: u64,
}
const MAX_LIVE_VERIFIED_ENTRIES: usize = 1024;
const LIVE_VERIFIED_TTL_MS: u64 = 24 * 3600 * 1000;
static LIVE_VERIFIED_MAP: Lazy<DashMap<String, LiveVerifiedEntry>> = Lazy::new(DashMap::new);

fn live_verified_key(st_id: &str, acct_id: &str, model: &str) -> String {
    let a = if acct_id.trim().is_empty() { "default" } else { acct_id.trim() };
    format!("{}::{}::{}", st_id.trim(), a, model.trim().to_ascii_lowercase())
}

fn is_live_verified(st_id: &str, acct_id: &str, model: &str, now: u64) -> bool {
    if st_id.trim().is_empty() || model.trim().is_empty() { return false; }
    let key = live_verified_key(st_id, acct_id, model);
    if let Some(ent) = LIVE_VERIFIED_MAP.get(&key) {
        if now.saturating_sub(ent.at) <= LIVE_VERIFIED_TTL_MS {
            return true;
        }
    }
    false
}

fn record_live_verified(st_id: &str, acct_id: &str, model: &str, ms: u64) {
    if st_id.trim().is_empty() || model.trim().is_empty() { return; }
    let now = now_ms();
    let eff_acct = if acct_id.trim().is_empty() { "default" } else { acct_id.trim() };
    let key = live_verified_key(st_id, eff_acct, model);
    LIVE_VERIFIED_MAP.insert(key, LiveVerifiedEntry {
        st_id: st_id.trim().to_string(),
        acct_id: eff_acct.to_string(),
        model: model.trim().to_string(),
        at: now,
        ms: ms.clamp(1, 60_000),
    });
    if LIVE_VERIFIED_MAP.len() > MAX_LIVE_VERIFIED_ENTRIES {
        LIVE_VERIFIED_MAP.retain(|_, v| now.saturating_sub(v.at) <= LIVE_VERIFIED_TTL_MS);
        if LIVE_VERIFIED_MAP.len() > MAX_LIVE_VERIFIED_ENTRIES {
            let mut entries: Vec<(String, u64)> = LIVE_VERIFIED_MAP
                .iter()
                .map(|e| (e.key().clone(), e.value().at))
                .collect();
            entries.sort_by_key(|(_, at)| *at);
            let drop_n = entries.len().saturating_sub(MAX_LIVE_VERIFIED_ENTRIES);
            for (k, _) in entries.into_iter().take(drop_n) {
                LIVE_VERIFIED_MAP.remove(&k);
            }
        }
    }
}

fn snapshot_live_verified() -> Vec<LiveVerifiedEntry> {
    let now = now_ms();
    LIVE_VERIFIED_MAP
        .iter()
        .filter(|e| now.saturating_sub(e.value().at) <= LIVE_VERIFIED_TTL_MS)
        .map(|e| e.value().clone())
        .collect()
}

fn require_tools_slot_key(rk: &str, actual_model: &str) -> String {
    format!("{}|@{}", rk, family_key_of(actual_model))
}

fn is_route_require_tools(rk: &str, actual_model: &str) -> bool {
    let now = now_ms();
    let sk = require_tools_slot_key(rk, actual_model);
    if let Some(exp) = REQUIRE_TOOLS_MAP.get(&sk) {
        if *exp > now { return true; }
    }
    false
}

fn record_route_require_tools(rk: &str, actual_model: &str) {
    if rk.is_empty() || actual_model.trim().is_empty() { return; }
    let now = now_ms();
    let sk = require_tools_slot_key(rk, actual_model);
    REQUIRE_TOOLS_MAP.insert(sk, now.saturating_add(24 * 3600 * 1000));
    if REQUIRE_TOOLS_MAP.len() > MAX_REQUIRE_TOOLS_ENTRIES {
        REQUIRE_TOOLS_MAP.retain(|_, exp| *exp > now);
        if REQUIRE_TOOLS_MAP.len() > MAX_REQUIRE_TOOLS_ENTRIES {
            let mut entries: Vec<(String, u64)> = REQUIRE_TOOLS_MAP
                .iter()
                .map(|e| (e.key().clone(), *e.value()))
                .collect();
            entries.sort_by_key(|(_, exp)| *exp);
            let drop_n = entries.len().saturating_sub(192);
            for (k, _) in entries.into_iter().take(drop_n) {
                REQUIRE_TOOLS_MAP.remove(&k);
            }
        }
    }
}
static BREAKER_MAP: Lazy<DashMap<String, BreakerEntry>> = Lazy::new(DashMap::new);
static RPM_MAP: Lazy<DashMap<String, VecDeque<u64>>> = Lazy::new(DashMap::new);
static KEY_COOLDOWN_MAP: Lazy<DashMap<String, u64>> = Lazy::new(DashMap::new);
static FAIRNESS_MAP: Lazy<DashMap<String, AtomicU64>> = Lazy::new(DashMap::new);
static CLIENT_USAGE_MAP: Lazy<DashMap<String, ClientUsageRecord>> = Lazy::new(DashMap::new);
static CLIENT_BUDGET_LOCK: Lazy<std::sync::Mutex<()>> = Lazy::new(|| std::sync::Mutex::new(()));

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCheckinAck {
    pub id: u64,
    pub origin: String,
    pub at: u64,
    pub source: String,
}

static EXTERNAL_CK_ACK_SEQ: AtomicU64 = AtomicU64::new(1);
static EXTERNAL_CK_ACKS: Lazy<std::sync::Mutex<VecDeque<ExternalCheckinAck>>> =
    Lazy::new(|| std::sync::Mutex::new(VecDeque::with_capacity(36)));

fn normalize_external_ack_origin(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 { return None; }
    let with_scheme = if s.starts_with("http://") || s.starts_with("https://") {
        s.to_string()
    } else if !s.contains("://") && s.contains('.') {
        format!("https://{}", s)
    } else {
        return None;
    };
    if !is_http_or_https_url(&with_scheme) { return None; }
    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    let host = parsed.host_str()?;
    if host.is_empty() || is_disallowed_host_literal(host) { return None; }
    let scheme = parsed.scheme().to_ascii_lowercase();
    let host_l = host.to_ascii_lowercase();
    let port_part = match parsed.port() {
        Some(p) if !((scheme == "http" && p == 80) || (scheme == "https" && p == 443)) => format!(":{}", p),
        _ => String::new(),
    };
    Some(format!("{}://{}{}", scheme, host_l, port_part))
}

fn record_external_checkin_ack(raw_origin: &str, source: &str) -> Result<ExternalCheckinAck, &'static str> {
    let origin = normalize_external_ack_origin(raw_origin).ok_or("无效的站点地址（仅接受公网 http/https 站点）")?;
    let now = now_ms();
    let src_clean: String = source.trim().chars().take(32).collect();
    let src_final = if src_clean.is_empty() { "browser-ext".to_string() } else { src_clean };
    let id = EXTERNAL_CK_ACK_SEQ.fetch_add(1, Ordering::Relaxed);
    let item = ExternalCheckinAck { id, origin: origin.clone(), at: now, source: src_final };
    if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() {
        q.retain(|x| now.saturating_sub(x.at) < 24 * 3600 * 1000 && x.origin != origin);
        while q.len() >= 256 { q.pop_front(); }
        q.push_back(item.clone());
    }
    Ok(item)
}

fn snapshot_external_checkin_acks() -> Vec<ExternalCheckinAck> {
    let now = now_ms();
    if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() {
        q.retain(|x| now.saturating_sub(x.at) < 24 * 3600 * 1000);
        return q.iter().cloned().collect();
    }
    Vec::new()
}

#[derive(Clone, Debug)]
struct ClientAuthContext {
    client_name: String,
    client: Option<GatewayClientRule>,
    ack_only: bool,
}

enum ClientAuthVerdict {
    Master,
    CheckinAckOnly,
    Client(GatewayClientRule),
    Revoked(String),
    Invalid,
}

fn sanitize_model_policies(mut policies: Vec<ModelPolicyRule>) -> Vec<ModelPolicyRule> {
    let mut out = Vec::new();
    for mut p in policies.drain(..) {
        p.model_pattern = p.model_pattern.trim().to_string();
        if p.model_pattern.is_empty() { continue; }
        p.strategy = normalize_strategy(&p.strategy);
        p.preferred_routes = p.preferred_routes.into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(32)
            .collect();
        out.push(p);
        if out.len() >= 128 { break; }
    }
    out
}

fn sanitize_clients(mut clients: Vec<GatewayClientRule>) -> Vec<GatewayClientRule> {
    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut seen_keys = HashSet::new();
    for mut c in clients.drain(..) {
        c.id = c.id.trim().to_string();
        c.name = c.name.trim().to_string();
        c.api_key = c.api_key.trim().to_string();
        if c.id.is_empty() || c.api_key.len() < 16 || !seen_ids.insert(c.id.clone()) || !seen_keys.insert(c.api_key.clone()) { continue; }
        if c.name.is_empty() { c.name = c.id.clone(); }
        c.allowed_models = c.allowed_models.into_iter()
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .take(128)
            .collect();
        if c.reserve_tokens_per_req == 0 { c.reserve_tokens_per_req = def_reserve_tokens(); }
        out.push(c);
        if out.len() >= 64 { break; }
    }
    out
}

fn resolve_client_auth(cfg: &RuntimeConfig, provided: &str) -> ClientAuthVerdict {
    let p = provided.trim();
    if cfg.api_key.is_empty() && cfg.clients.is_empty() {
        return ClientAuthVerdict::Master;
    }
    if !cfg.api_key.is_empty() && const_time_eq(p, &cfg.api_key) {
        return ClientAuthVerdict::Master;
    }
    if !cfg.checkin_ack_key.is_empty() && const_time_eq(p, &cfg.checkin_ack_key) {
        return ClientAuthVerdict::CheckinAckOnly;
    }
    if !p.is_empty() {
        for c in &cfg.clients {
            if !c.api_key.is_empty() && const_time_eq(p, &c.api_key) {
                if c.revoked {
                    return ClientAuthVerdict::Revoked(c.name.clone());
                }
                return ClientAuthVerdict::Client(c.clone());
            }
        }
    }
    ClientAuthVerdict::Invalid
}

fn model_matches_pattern(model: &str, pattern: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    let p = pattern.trim().to_ascii_lowercase();
    if p.is_empty() || m.is_empty() { return false; }
    if p == "*" { return true; }
    if let Some(prefix) = p.strip_suffix('*') {
        m.starts_with(prefix)
    } else {
        m == p
    }
}

fn strip_route_prefix_for_match(requested_model: &str) -> String {
    let t = requested_model.trim();
    if let Some(s) = t.strip_prefix("auto/").or_else(|| t.strip_prefix("AUTO/")) {
        return s.trim().to_string();
    }
    t.to_string()
}

fn filter_candidates_for_client(cands: &mut Vec<ResolvedCandidate>, client: Option<&GatewayClientRule>) {
    if let Some(c) = client {
        if !c.allowed_models.is_empty() {
            cands.retain(|cand| {
                let full_id = format!("{}/{}", cand.route.effective_slug(), cand.actual_model);
                client_allows_model(c, &cand.actual_model) || client_allows_model(c, &full_id)
            });
        }
    }
}

fn client_allows_model(client: &GatewayClientRule, requested_model: &str) -> bool {
    if client.allowed_models.is_empty() { return true; }
    let raw = requested_model.trim();
    let stripped = strip_route_prefix_for_match(raw);
    let after_slash = stripped.split_once('/').map(|(_, r)| r.trim()).unwrap_or(stripped.as_str());
    client.allowed_models.iter().any(|pat| {
        model_matches_pattern(raw, pat)
            || model_matches_pattern(&stripped, pat)
            || model_matches_pattern(after_slash, pat)
    })
}

struct ClientBudgetGuard {
    client_id: String,
    res_reqs: u64,
    res_toks: u64,
    budget_requests: u64,
    budget_tokens: u64,
    settled: bool,
}

impl ClientBudgetGuard {
    fn try_reserve(rule: &GatewayClientRule) -> Result<Self, &'static str> {
        let cid = rule.id.trim();
        if cid.is_empty() {
            return Ok(Self { client_id: String::new(), res_reqs: 0, res_toks: 0, budget_requests: 0, budget_tokens: 0, settled: true });
        }
        let res_toks = if rule.budget_tokens > 0 { rule.reserve_tokens_per_req.max(1).min(rule.budget_tokens) } else { 0 };
        let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
        let mut ent = CLIENT_USAGE_MAP.entry(cid.to_string()).or_insert_with(ClientUsageRecord::default);
        if rule.budget_requests > 0
            && ent.requests.saturating_add(ent.reserved_requests).saturating_add(1) > rule.budget_requests
        {
            return Err("客户端请求次数预算已耗尽");
        }
        if rule.budget_tokens > 0
            && ent.tokens.saturating_add(ent.reserved_tokens).saturating_add(res_toks) > rule.budget_tokens
        {
            return Err("客户端 Token 预算已耗尽（含并发在途预扣）");
        }
        ent.reserved_requests = ent.reserved_requests.saturating_add(1);
        ent.reserved_tokens = ent.reserved_tokens.saturating_add(res_toks);
        Ok(Self {
            client_id: cid.to_string(),
            res_reqs: 1,
            res_toks,
            budget_requests: rule.budget_requests,
            budget_tokens: rule.budget_tokens,
            settled: false,
        })
    }

    fn settle(mut self, actual_tokens: u64) {
        if self.settled || self.client_id.is_empty() {
            self.settled = true;
            return;
        }
        let mut hit_limit = false;
        {
            let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
            if let Some(mut ent) = CLIENT_USAGE_MAP.get_mut(&self.client_id) {
                ent.reserved_requests = ent.reserved_requests.saturating_sub(self.res_reqs);
                ent.reserved_tokens = ent.reserved_tokens.saturating_sub(self.res_toks);
                ent.requests = ent.requests.saturating_add(1);
                ent.tokens = ent.tokens.saturating_add(actual_tokens);
                ent.last_at = now_ms();
                if (self.budget_requests > 0 && ent.requests >= self.budget_requests)
                    || (self.budget_tokens > 0 && ent.tokens >= self.budget_tokens)
                {
                    hit_limit = true;
                }
            }
        }
        self.settled = true;
        persist_gateway_state(hit_limit);
    }

    /// 客户端在首包/响应头已发出后主动断连：按预扣量结算，堵死断连白嫖流式预算绕过
    fn settle_on_client_abort(self) {
        let charge_toks = self.res_toks;
        self.settle(charge_toks);
    }
}

impl Drop for ClientBudgetGuard {
    fn drop(&mut self) {
        if self.settled || self.client_id.is_empty() { return; }
        let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
        if let Some(mut ent) = CLIENT_USAGE_MAP.get_mut(&self.client_id) {
            ent.reserved_requests = ent.reserved_requests.saturating_sub(self.res_reqs);
            ent.reserved_tokens = ent.reserved_tokens.saturating_sub(self.res_toks);
        }
        self.settled = true;
    }
}

fn failover_reason_from_trail(trail: &[String], succeeded: bool) -> String {
    if trail.is_empty() { return String::new(); }
    if succeeded {
        if trail.len() <= 1 { return String::new(); }
        trail[..trail.len().saturating_sub(1)].join(" -> ")
    } else {
        trail.join(" -> ")
    }
}
static BODY_BYTES_IN_USE: AtomicUsize = AtomicUsize::new(0);
static SELF_TEST_ACTIVE: AtomicUsize = AtomicUsize::new(0);
static STATE_FILE_PATH: Lazy<std::sync::RwLock<String>> = Lazy::new(|| std::sync::RwLock::new(String::new()));
static STATE_FILE_CORRUPT: AtomicBool = AtomicBool::new(false);
static LAST_STATE_SAVE_MS: AtomicU64 = AtomicU64::new(0);

fn key_cooldown_id(rk: &str, key: &str) -> String {
    let mut h = Sha256::new();
    h.update(key.as_bytes());
    let d = h.finalize();
    format!("{}|{:02x}{:02x}{:02x}{:02x}", rk, d[0], d[1], d[2], d[3])
}

fn fairness_use_count(ck: &str) -> u64 {
    FAIRNESS_MAP.get(ck).map(|v| v.value().load(Ordering::Relaxed)).unwrap_or(0)
}

fn record_fairness_hit(ck: &str) {
    if FAIRNESS_MAP.len() > 2048 { FAIRNESS_MAP.clear(); }
    FAIRNESS_MAP.entry(ck.to_string()).or_insert_with(|| AtomicU64::new(0)).fetch_add(1, Ordering::Relaxed);
}

#[derive(Debug, Default)]
struct BodyBudgetGuard(usize);

impl BodyBudgetGuard {
    fn try_reserve(bytes: usize) -> Result<Self, ()> {
        if bytes == 0 { return Ok(Self(0)); }
        let mut cur = BODY_BYTES_IN_USE.load(Ordering::Acquire);
        loop {
            let next = match cur.checked_add(bytes) {
                Some(n) if n <= MAX_GLOBAL_BODY_BYTES => n,
                _ => return Err(()),
            };
            match BODY_BYTES_IN_USE.compare_exchange_weak(cur, next, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => return Ok(Self(bytes)),
                Err(actual) => cur = actual,
            }
        }
    }

    fn try_grow(&mut self, add: usize) -> Result<(), ()> {
        let extra = Self::try_reserve(add)?;
        self.0 = self.0.saturating_add(extra.0);
        std::mem::forget(extra);
        Ok(())
    }
}

impl Drop for BodyBudgetGuard {
    fn drop(&mut self) {
        if self.0 > 0 {
            let _ = BODY_BYTES_IN_USE.fetch_update(Ordering::AcqRel, Ordering::Acquire, |cur| {
                Some(cur.saturating_sub(self.0))
            });
            self.0 = 0;
        }
    }
}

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
    let raw = match fs::read_to_string(trimmed) { Ok(s) => s, Err(_) => { STATE_FILE_CORRUPT.store(false, Ordering::Release); return; } };
    if raw.trim().is_empty() { STATE_FILE_CORRUPT.store(false, Ordering::Release); return; }
    let parsed: PersistedGatewayState = match serde_json::from_str(&raw) {
        Ok(p) => { STATE_FILE_CORRUPT.store(false, Ordering::Release); p }
        Err(_) => {
            // StorageHealth: preserve corrupt file on disk instead of silently overwriting it.
            STATE_FILE_CORRUPT.store(true, Ordering::Release);
            let bak = format!("{}.corrupt.{}", trimmed, now_ms());
            let _ = fs::copy(trimmed, &bak);
            return;
        }
    };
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
        // 历史失败不永久粘死：超过 24h 且未在熔断中的条目丢弃
        let fresh = b.updated_at == 0 || now.saturating_sub(b.updated_at) < 24 * 3600 * 1000;
        if (b.open_until > now || b.failures > 0) && fresh {
            BREAKER_MAP.entry(k).or_insert(b);
        }
    }
    let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
    for (cid, mut u) in parsed.client_usage {
        // 重启恢复仅保留已结算用量，未结算在途预扣归零
        u.reserved_requests = 0;
        u.reserved_tokens = 0;
        CLIENT_USAGE_MAP.entry(cid).or_insert(u);
    }
}

fn persist_gateway_state(force: bool) {
    if !force && STATE_FILE_CORRUPT.load(Ordering::Acquire) { return; }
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
        let fresh = b.updated_at == 0 || now.saturating_sub(b.updated_at) < 24 * 3600 * 1000;
        if (b.open_until > now || b.failures > 0) && fresh {
            breakers.insert(ent.key().clone(), b.clone());
        }
    }
    let mut client_usage = BTreeMap::new();
    for ent in CLIENT_USAGE_MAP.iter() {
        if client_usage.len() >= 128 { break; }
        let mut rec = ent.value().clone();
        rec.reserved_requests = 0;
        rec.reserved_tokens = 0;
        if rec.requests > 0 || rec.tokens > 0 {
            client_usage.insert(ent.key().clone(), rec);
        }
    }
    let payload = match serde_json::to_string(&PersistedGatewayState { learned_shapes, stream_only, breakers, client_usage }) {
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
            // 半开：过期后失败计数减半且封顶阈值-1，下一次失败不立即再熔满
            ent.failures = (ent.failures / 2).min(BREAKER_THRESHOLD.saturating_sub(1));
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
        // 10 分钟无失败则衰减，避免历史失败永久一触即熔
        if b.updated_at > 0 && now.saturating_sub(b.updated_at) > 600_000 && b.open_until <= now {
            b.failures = (b.failures / 2).min(BREAKER_THRESHOLD.saturating_sub(1));
        }
        b.updated_at = now;
        b.failures = b.failures.saturating_add(1).min(20);
        if immediate || b.failures >= BREAKER_THRESHOLD {
            b.open_until = now.saturating_add(open_ms);
            b.reason = reason.to_string();
            opened = true;
        }
    }).or_insert_with(|| {
        let f = if immediate { BREAKER_THRESHOLD } else { 1 };
        let open_until = if immediate || f >= BREAKER_THRESHOLD { opened = true; now.saturating_add(open_ms) } else { 0 };
        BreakerEntry { failures: f, open_until, reason: reason.to_string(), updated_at: now }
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

fn is_allowed_host_header(raw_host: &str, allow_lan: bool) -> bool {
    let h = raw_host.trim();
    if h.is_empty() { return true; }
    if h.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '@' | '/' | '\\')) {
        return false;
    }
    let host_only = if h.starts_with('[') {
        match h.find(']') {
            Some(end) => {
                let tail = &h[end + 1..];
                if !tail.is_empty() && !(tail.starts_with(':') && tail[1..].chars().all(|c| c.is_ascii_digit()) && !tail[1..].is_empty()) {
                    return false;
                }
                &h[1..end]
            }
            None => return false,
        }
    } else {
        match h.rsplit_once(':') {
            Some((left, right)) if !right.is_empty() && right.chars().all(|c| c.is_ascii_digit()) => left,
            _ => h,
        }
    };
    let low = host_only.trim().trim_end_matches('.').to_ascii_lowercase();
    if low.is_empty() { return false; }
    if low == "localhost" || low.ends_with(".localhost") {
        return true;
    }
    if allow_lan && low.ends_with(".local") {
        return true;
    }
    match low.parse::<IpAddr>() {
        Ok(ip) => ip.is_loopback() || (allow_lan && is_allowed_lan_san_ip(ip)),
        Err(_) => false,
    }
}

fn has_malformed_request_path(path: &str) -> bool {
    if path.is_empty() || path.contains('\0') || path.contains('\\') {
        return true;
    }
    let low = path.to_ascii_lowercase();
    if low.contains("%00") || low.contains("%2e%2e") || low.contains("%5c") {
        return true;
    }
    path.split('/').any(|seg| seg == "..")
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
        "order" => "order".to_string(),
        "rotate" => "rotate".to_string(),
        "cost" => "cost".to_string(),
        "priority" => "priority".to_string(),
        "latency" => "latency".to_string(),
        "stability" => "stability".to_string(),
        "expiry" => "expiry".to_string(),
        _ => "smart".to_string(),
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
            r.fallback_models.retain(|m| !del_set.contains(&m.trim().to_ascii_lowercase()));
        }
        r.api_base = r.api_base.trim().trim_end_matches('/').to_string();
        // 剥 query/fragment/userinfo，避免拼接 /chat/completions 直接坏掉或带凭据进 URL
        if let Ok(mut u) = url::Url::parse(&r.api_base) {
            u.set_query(None);
            u.set_fragment(None);
            let _ = u.set_username("");
            let _ = u.set_password(None);
            r.api_base = u.to_string().trim_end_matches('/').to_string();
        }
        r.api_key = r.api_key.trim().to_string();
        let mut clean_keys: Vec<String> = Vec::new();
        for k in r.api_keys.drain(..) {
            let kt = k.trim().to_string();
            if !kt.is_empty() && !clean_keys.iter().any(|x| x == &kt) { clean_keys.push(kt); }
        }
        if !r.api_key.is_empty() && !clean_keys.iter().any(|x| x == &r.api_key) {
            clean_keys.insert(0, r.api_key.clone());
        }
        if r.api_key.is_empty() {
            if let Some(first) = clean_keys.first() { r.api_key = first.clone(); }
        }
        r.api_keys = clean_keys;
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

fn summarize_exposed_models(routes: &[GatewayRouteEntry], only_verified: bool) -> (usize, usize) {
    // 与 build_models_list_json 同口径：onlyVerified 过滤、auto 需 >=2 不同路由；
    // 救援池模型实况 2xx 后经 LIVE_VERIFIED_MAP 立即晋升可见，无需等 JS 重刷。
    let now = now_ms();
    let mut model_routes: HashMap<String, HashSet<String>> = HashMap::new();
    let mut pair_cnt = 0usize;
    for r in routes {
        let mut seen_r: HashSet<String> = HashSet::new();
        for m in r.models.iter().chain(r.fallback_models.iter().filter(|fm| is_live_verified(&r.st_id, &r.acct_id, fm, now))) {
            let ml = m.to_ascii_lowercase();
            if !seen_r.insert(ml) { continue; }
            if only_verified && !r.is_verified_model(m) { continue; }
            model_routes.entry(m.clone()).or_default().insert(r.route_key());
            pair_cnt += 1;
        }
    }
    let auto_cnt = model_routes.values().filter(|c| c.len() >= 2).count();
    (auto_cnt, pair_cnt)
}

fn record_station_stat(st_id: &str, acct_id: &str, st_name: &str, model: &str, status: u16, ms: u64, translated: bool, prompt_toks: u64, comp_toks: u64) {
    record_station_stat_with_err(st_id, acct_id, st_name, model, status, ms, translated, prompt_toks, comp_toks, "");
}

fn record_station_stat_with_err(st_id: &str, acct_id: &str, st_name: &str, model: &str, status: u16, ms: u64, translated: bool, prompt_toks: u64, comp_toks: u64, err_summary: &str) {
    if st_id.trim().is_empty() { return; }
    let ok = (200..300).contains(&status);
    if ok && !model.trim().is_empty() {
        record_live_verified(st_id, acct_id, model, ms);
    }
    let now = now_ms();
    let stat_key = format!("{}::{}", st_id, if acct_id.trim().is_empty() { "default" } else { acct_id.trim() });
    let is_self_test = SELF_TEST_ACTIVE.load(Ordering::Relaxed) > 0;
    let clean_err = if ok { String::new() } else { err_summary.trim().to_string() };
    STATION_STATS
        .entry(stat_key)
        .and_modify(|s| {
            s.st_name = st_name.to_string();
            s.total_req = s.total_req.saturating_add(1);
            if ok {
                s.ok_req = s.ok_req.saturating_add(1);
                let cl = ms.clamp(20, 60_000);
                s.ewma_ms = if s.ewma_ms == 0 { cl } else { (s.ewma_ms * 7 + cl * 3) / 10 };
                s.last_error.clear();
            } else {
                s.fail_req = s.fail_req.saturating_add(1);
                if !clean_err.is_empty() { s.last_error = clean_err.clone(); }
            }
            if translated { s.translated_req = s.translated_req.saturating_add(1); }
            s.prompt_tokens = s.prompt_tokens.saturating_add(prompt_toks);
            s.completion_tokens = s.completion_tokens.saturating_add(comp_toks);
            s.last_at = now; s.last_status = status; s.last_model = model.to_string(); s.acct_id = acct_id.to_string(); s.self_test = is_self_test;
        })
        .or_insert_with(|| GatewayStationStat {
            st_id: st_id.to_string(), st_name: st_name.to_string(),
            total_req: 1, ok_req: if ok { 1 } else { 0 }, fail_req: if ok { 0 } else { 1 },
            translated_req: if translated { 1 } else { 0 },
            prompt_tokens: prompt_toks, completion_tokens: comp_toks,
            ewma_ms: if ok { ms.clamp(20, 60_000) } else { 0 },
            last_at: now, last_status: status, last_model: model.to_string(),
            acct_id: acct_id.to_string(), self_test: is_self_test,
            last_error: clean_err,
        });
}

async fn push_log(item: GatewayLogItem) {
    let mut st = GW_STATE.write().await;
    if st.logs.len() >= MAX_LOGS { st.logs.pop_back(); }
    st.logs.push_front(item);
}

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

async fn write_bytes_response<W: AsyncWrite + Unpin>(stream: &mut W, status: u16, content_type: &str, extra_headers: &[(&str, String)], body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n{}",
        status, reason_phrase(status), content_type, body.len(), cors_header_lines()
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
        for m in r.models.iter().chain(r.fallback_models.iter().filter(|fm| is_live_verified(&r.st_id, &r.acct_id, fm, now))) {
            let ml = m.to_ascii_lowercase();
            if !seen_r.insert(ml) { continue; }
            // P1 onlyVerified 强制：模型清单也不暴露未验证模型（实况 2xx 晋升的救援模型除外）
            if cfg.only_verified && !r.is_verified_model(m) { continue; }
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

fn candidate_cooled_and_score(r: &GatewayRouteEntry, actual: &str, now: u64, extra_ms: u64) -> (bool, u64) {
    let rk = r.route_key();
    let ck = format!("{}|{}", rk, actual);
    let cooled = COOLDOWN_MAP.get(&ck).map(|v| *v > now).unwrap_or(false)
        || STATION_COOLDOWN_MAP.get(&rk).map(|v| *v > now).unwrap_or(false)
        || breaker_is_open(&ck, now);
    let fail_pen = FAIL_STREAK_MAP.get(&ck).map(|v| (*v as u64) * 900).unwrap_or(0);
    let brk_pen = BREAKER_MAP.get(&ck).map(|b| (b.failures as u64).saturating_mul(400)).unwrap_or(0);
    let err_rate_pen = STATION_STATS.get(&rk).map(|s| {
        if s.total_req >= 3 {
            let permille = s.fail_req.saturating_mul(1000) / s.total_req;
            permille.saturating_mul(3)
        } else {
            0
        }
    }).unwrap_or(0);
    let rpm_pen = if rpm_count_in_window(&ck, now) >= SOFT_RPM_LIMIT { 15_000u64 } else { 0 };
    let fair_pen = fairness_use_count(&ck).saturating_mul(120).min(1_200);
    let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 })
        .saturating_add(rpm_pen)
        .saturating_add(fair_pen)
        .saturating_add(brk_pen)
        .saturating_add(err_rate_pen);
    (cooled, extra_ms.saturating_add(ewma).saturating_add(fail_pen))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ResolvePurpose { Chat, Image }

/// 4.2.0-02 模型独立策略匹配：精确匹配优先于最长前缀通配，未命中回落全局策略
fn effective_policy_for_model(cfg: &RuntimeConfig, requested_model: &str) -> (String, Vec<String>) {
    let raw = requested_model.trim();
    let stripped = strip_route_prefix_for_match(raw);
    let inner = stripped.split_once('/').map(|(_, r)| r.trim()).unwrap_or(stripped.as_str());
    let mut best_exact: Option<&ModelPolicyRule> = None;
    let mut best_wild: Option<(usize, &ModelPolicyRule)> = None;
    for rule in &cfg.model_policies {
        let pat = rule.model_pattern.trim();
        if pat.is_empty() { continue; }
        if let Some(prefix) = pat.strip_suffix('*') {
            if model_matches_pattern(inner, pat) || model_matches_pattern(&stripped, pat) {
                let plen = prefix.len();
                if best_wild.map(|(l, _)| plen > l).unwrap_or(true) {
                    best_wild = Some((plen, rule));
                }
            }
        } else if pat.eq_ignore_ascii_case(inner) || pat.eq_ignore_ascii_case(&stripped) || pat.eq_ignore_ascii_case(raw) {
            best_exact = Some(rule);
            break;
        }
    }
    if let Some(r) = best_exact.or_else(|| best_wild.map(|(_, r)| r)) {
        let st = if r.strategy.trim().is_empty() { cfg.strategy.clone() } else { normalize_strategy(&r.strategy) };
        return (st, r.preferred_routes.clone());
    }
    (cfg.strategy.clone(), Vec::new())
}

/// 4.2.0-02 价格排序键：已知价格排在未知价格之前，无价格严禁默认 0（免费）
fn route_price_sort_key(r: &GatewayRouteEntry) -> (u8, u64, u8) {
    if let Some(p) = r.known_price_per_1k {
        if p.is_finite() && p >= 0.0 {
            let scaled = (p * 1_000_000.0).round().clamp(0.0, 1e15_f64) as u64;
            return (0, scaled, r.cost_tier);
        }
    }
    (1, u64::MAX, r.cost_tier)
}

/// 4.2.0-02 额度到期排序键：未过期且最近到期的优先消费，无到期次之，已过期垫底
fn route_expiry_sort_key(r: &GatewayRouteEntry, now: u64) -> (u8, u64) {
    if r.expire_at_ms == 0 {
        (1, u64::MAX)
    } else if r.expire_at_ms > now {
        (0, r.expire_at_ms)
    } else {
        (2, u64::MAX)
    }
}

/// 4.2.0-02 稳定性惩罚键：连续失败、熔断历史与站点失败率综合打分（越低越稳）
fn route_stability_penalty(r: &GatewayRouteEntry, actual: &str) -> u64 {
    let rk = r.route_key();
    let ck = format!("{}|{}", rk, actual);
    let streak = FAIL_STREAK_MAP.get(&ck).map(|v| *v as u64).unwrap_or(0);
    let brk_fails = BREAKER_MAP.get(&ck).map(|b| b.failures as u64).unwrap_or(0);
    let err_permille = STATION_STATS.get(&rk).map(|s| {
        if s.total_req > 0 { s.fail_req.saturating_mul(1000) / s.total_req } else { 0 }
    }).unwrap_or(0);
    streak.saturating_mul(500).saturating_add(brk_fails.saturating_mul(300)).saturating_add(err_permille)
}

fn resolve_candidates(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str) -> (Vec<ResolvedCandidate>, bool) {
    resolve_candidates_for(cfg, requested_model, session_fp, ResolvePurpose::Chat)
}

fn resolve_candidates_for(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str, purpose: ResolvePurpose) -> (Vec<ResolvedCandidate>, bool) {
    resolve_candidates_for_client(cfg, requested_model, session_fp, purpose, None)
}

fn resolve_candidates_for_client(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str, purpose: ResolvePurpose, client: Option<&GatewayClientRule>) -> (Vec<ResolvedCandidate>, bool) {
    let req_m = requested_model.trim();
    let now = now_ms();
    let mut cands: Vec<ResolvedCandidate> = Vec::new();
    if req_m.eq_ignore_ascii_case("auto") {
        for (idx, r) in cfg.routes.iter().enumerate() {
            // 路由内选模看冷却/健康：(cooled, verified, flagship, score) 字典序，
            // 冷却中的旗舰不压过健康模型；score 含延迟/失败/RPM/公平惩罚。
            /* 每路由两候选：最佳已验证 + 最佳救援(fallback)，已验证
               全挂时同站救援模型也能接上，不只换站。 */
            let mut best_ver: Option<(String, u32, bool, u64)> = None;
            let mut best_fb: Option<(String, u32, bool, u64)> = None;
            let r_slug = r.effective_slug();
            for m in r.models.iter().chain(r.fallback_models.iter()) {
                if is_image_model(m) || is_embedding_model(m) || r.is_deleted_model(m) { continue; }
                if let Some(c) = client {
                    let fid = format!("{}/{}", r_slug, m);
                    if !client_allows_model(c, m) && !client_allows_model(c, &fid) { continue; }
                }
                let ver = r.is_verified_model(m);
                if cfg.only_verified && !ver && !r.is_fallback_model(m) { continue; }
                let fr = flagship_rank(m);
                let (cooled, score) = candidate_cooled_and_score(r, m, now, 0);
                let slot = if ver { &mut best_ver } else { &mut best_fb };
                let better = match slot {
                    None => true,
                    Some((_, b_fr, b_cooled, b_score)) => (cooled, fr, score) < (*b_cooled, *b_fr, *b_score),
                };
                if better { *slot = Some((m.clone(), fr, cooled, score)); }
            }
            if let Some((m, fr, cooled, score)) = best_ver {
                cands.push(ResolvedCandidate { route: r.clone(), actual_model: m, verified: true, cooled_down: cooled, score_ms: score.saturating_add((fr as u64) * 100), orig_idx: idx });
            }
            if let Some((m, fr, cooled, score)) = best_fb {
                cands.push(ResolvedCandidate { route: r.clone(), actual_model: m, verified: false, cooled_down: cooled, score_ms: score.saturating_add((fr as u64) * 100), orig_idx: idx });
            }
        }
    } else if let Some(stripped) = req_m.strip_prefix("auto/").or_else(|| req_m.strip_prefix("AUTO/")) {
        let inner = stripped.trim();
        // auto/<生图> 聊天用途拒绝（防文本请求误路由生图模型）；生图端点走
        // ResolvePurpose::Image 仍可显式选 auto/<生图>。
        if purpose == ResolvePurpose::Chat && is_image_model(inner) {
            return (Vec::new(), false);
        }
        for (idx, r) in cfg.routes.iter().enumerate() {
            if let Some(actual) = r.matched_model_name(inner) {
                if cfg.only_verified && !r.is_verified_model(&actual) && !r.is_fallback_model(&actual) { continue; }
                let (cooled, score_ms) = candidate_cooled_and_score(r, &actual, now, 0);
                cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms, orig_idx: idx });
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
                        // P1 slug/model 绕过暴露：显式指定也必须在该站目录内，未列模型不直达上游
                        if let Some(actual) = r.matched_model_name(rest_trim) {
                            if cfg.only_verified && !r.is_verified_model(&actual) && !r.is_fallback_model(&actual) { continue; }
                            let (cooled, score_ms) = candidate_cooled_and_score(r, &actual, now, 0);
                            cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms, orig_idx: idx });
                        }
                    }
                }
            }
        }
        if !matched_explicit {
            for (idx, r) in cfg.routes.iter().enumerate() {
                if let Some(actual) = r.matched_model_name(req_m) {
                    if cfg.only_verified && !r.is_verified_model(&actual) && !r.is_fallback_model(&actual) { continue; }
                    let (cooled, score_ms) = candidate_cooled_and_score(r, &actual, now, 0);
                    cands.push(ResolvedCandidate { verified: r.is_verified_model(&actual), route: r.clone(), actual_model: actual, cooled_down: cooled, score_ms, orig_idx: idx });
                }
            }
        }
    }
    if cands.is_empty() { return (cands, false); }
    let (eff_strategy, pref_routes) = effective_policy_for_model(cfg, req_m);
    let pref_rank_of = |r: &GatewayRouteEntry| -> usize {
        if pref_routes.is_empty() { return usize::MAX; }
        let rk = r.route_key();
        let slug = r.effective_slug();
        pref_routes.iter().position(|p| {
            p.eq_ignore_ascii_case(&rk) || p.eq_ignore_ascii_case(&r.st_id) || p.eq_ignore_ascii_case(&slug)
        }).unwrap_or(usize::MAX)
    };
    match eff_strategy.as_str() {
        "order" => cands.sort_by_key(|c| (c.cooled_down, pref_rank_of(&c.route), c.orig_idx)),
        "priority" => cands.sort_by_key(|c| (
            c.cooled_down,
            pref_rank_of(&c.route),
            -(c.route.priority_weight as i64),
            !c.verified,
            c.score_ms,
            c.orig_idx,
        )),
        "cost" => cands.sort_by_key(|c| (
            c.cooled_down,
            pref_rank_of(&c.route),
            route_price_sort_key(&c.route),
            !c.verified,
            c.score_ms,
            c.orig_idx,
        )),
        "latency" => cands.sort_by_key(|c| (
            c.cooled_down,
            pref_rank_of(&c.route),
            !c.verified,
            c.score_ms,
            c.orig_idx,
        )),
        "stability" => cands.sort_by_key(|c| (
            c.cooled_down,
            pref_rank_of(&c.route),
            route_stability_penalty(&c.route, &c.actual_model),
            !c.verified,
            c.score_ms,
            c.orig_idx,
        )),
        "expiry" => cands.sort_by_key(|c| (
            c.cooled_down,
            pref_rank_of(&c.route),
            route_expiry_sort_key(&c.route, now),
            !c.verified,
            c.score_ms,
            c.orig_idx,
        )),
        "rotate" => {
            cands.sort_by_key(|c| (c.cooled_down, pref_rank_of(&c.route), c.orig_idx));
            let healthy_n = cands.iter().filter(|c| !c.cooled_down).count();
            if healthy_n > 1 {
                let counter = RR_MAP.entry(req_m.to_ascii_lowercase()).or_insert_with(|| AtomicU64::new(0));
                let step = (counter.fetch_add(1, Ordering::Relaxed) as usize) % healthy_n;
                cands[..healthy_n].rotate_left(step);
            }
        }
        _ => cands.sort_by_key(|c| (c.cooled_down, pref_rank_of(&c.route), !c.verified, c.score_ms, c.orig_idx)),
    }
    let mut affinity_hit = false;
    if cfg.affinity && !session_fp.is_empty() && cands.len() > 1 {
        if let Some(aff) = AFFINITY_MAP.get(session_fp) {
            let (pref_rk, exp_at) = aff.value().clone();
            if exp_at > now {
                // 最终包C：亲和不粘最近真实失败的候选（fail streak>0 让健康排序接管）
                if let Some(pos) = cands.iter().position(|c| {
                    if c.route.route_key() != pref_rk || c.cooled_down { return false; }
                    let ck_aff = format!("{}|{}", c.route.route_key(), c.actual_model);
                    FAIL_STREAK_MAP.get(&ck_aff).map(|v| *v == 0).unwrap_or(true)
                }) {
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

/// thinking 签名/redacted 透传约定（OpenAI 侧无标准字段，用扩展字段承载，
/// 回程 translate_openai_*_to_anthropic 原样还原）：
/// - `thinking_blocks`: Anthropic thinking/redacted_thinking 块数组（逐字）
/// - `reasoning_signature`: 单块签名（与 reasoning_content 配对）
/// - `redacted_thinking`: redacted 块数组
/// 无签名 reasoning 不伪造 Anthropic thinking 块（上游会因签名校验拒整轮，
/// 工具多轮必断）；降为普通 text 块——协议合法、上下文保留、不冒充思考。
fn signed_thinking_blocks(m: &Value) -> Option<Vec<Value>> {
    if let Some(arr) = m.get("thinking_blocks").and_then(|v| v.as_array()) {
        let blks: Vec<Value> = arr.iter()
            .filter(|b| matches!(b.get("type").and_then(|v| v.as_str()), Some("thinking") | Some("redacted_thinking")))
            .cloned().collect();
        if !blks.is_empty() { return Some(blks); }
    }
    let mut blks: Vec<Value> = Vec::new();
    if let Some(sig) = m.get("reasoning_signature").or_else(|| m.get("thinking_signature"))
        .and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
        let rc = m.get("reasoning_content").and_then(|v| v.as_str()).unwrap_or("");
        blks.push(json!({"type": "thinking", "thinking": rc, "signature": sig}));
    }
    if let Some(arr) = m.get("redacted_thinking").and_then(|v| v.as_array()) {
        for b in arr {
            if b.get("type").and_then(|v| v.as_str()) == Some("redacted_thinking") {
                blks.push(b.clone());
            } else if let Some(d) = b.get("data").and_then(|v| v.as_str()) {
                blks.push(json!({"type": "redacted_thinking", "data": d}));
            }
        }
    }
    if blks.is_empty() { None } else { Some(blks) }
}

/// 把 OpenAI 侧 reasoning 放进 Anthropic content：有签名/redacted 原样，
/// 无签名降 text（见上注）。content 数组里的 thinking/redacted part 同理。
fn push_reasoning_to_anthropic(content: &mut Vec<Value>, m: &Value) {
    if let Some(blks) = signed_thinking_blocks(m) {
        content.extend(blks);
        return;
    }
    if let Some(arr) = m.get("content").and_then(|v| v.as_array()) {
        let mut any = false;
        for part in arr {
            match part.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                "thinking" if part.get("signature").and_then(|v| v.as_str()).map(|x| !x.is_empty()).unwrap_or(false) => {
                    content.push(part.clone()); any = true;
                }
                "redacted_thinking" => { content.push(part.clone()); any = true; }
                _ => {}
            }
        }
        if any { return; }
    }
    if let Some(rc) = m.get("reasoning_content").or_else(|| m.get("reasoning"))
        .and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
        content.push(json!({"type": "text", "text": rc}));
    }
}

/// Anthropic thinking/redacted 块 -> OpenAI 消息扩展字段（不丢签名/data，
/// redacted 不再压成 "[redacted_thinking]" 占位文本）。
fn attach_thinking_to_openai_msg(msg: &mut Map<String, Value>, blks: &[Value]) {
    if blks.is_empty() { return; }
    let thinks: Vec<&str> = blks.iter()
        .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("thinking"))
        .filter_map(|b| b.get("thinking").and_then(|v| v.as_str()))
        .filter(|t| !t.is_empty()).collect();
    if !thinks.is_empty() {
        msg.insert("reasoning_content".to_string(), Value::String(thinks.join("\n")));
    }
    msg.insert("thinking_blocks".to_string(), Value::Array(blks.to_vec()));
    let sigs: Vec<&str> = blks.iter()
        .filter_map(|b| b.get("signature").and_then(|v| v.as_str()))
        .filter(|x| !x.is_empty()).collect();
    if sigs.len() == 1 {
        msg.insert("reasoning_signature".to_string(), Value::String(sigs[0].to_string()));
    }
    let redacted: Vec<Value> = blks.iter()
        .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("redacted_thinking"))
        .cloned().collect();
    if !redacted.is_empty() {
        msg.insert("redacted_thinking".to_string(), Value::Array(redacted));
    }
}

fn translate_anthropic_req_to_openai(req_body: &Value, actual_model: &str) -> Value {
    let mut out = Map::new();
    out.insert("model".to_string(), Value::String(actual_model.to_string()));
    if let Some(st) = req_body.get("stream").and_then(|v| v.as_bool()) { out.insert("stream".to_string(), Value::Bool(st)); }
    if let Some(mt) = req_body.get("max_tokens").and_then(|v| v.as_u64()) { out.insert("max_tokens".to_string(), json!(mt)); }
    if let Some(temp) = req_body.get("temperature").and_then(|v| v.as_f64()) { out.insert("temperature".to_string(), json!(temp)); }
    if let Some(tp) = req_body.get("top_p").and_then(|v| v.as_f64()) { out.insert("top_p".to_string(), json!(tp)); }
    if let Some(stops) = req_body.get("stop_sequences") { out.insert("stop".to_string(), stops.clone()); }
    // P1 协议翻译丢字段：top_k/metadata/thinking/tool_choice 映射
    if let Some(tk) = req_body.get("top_k") { out.insert("top_k".to_string(), tk.clone()); }
    if let Some(md) = req_body.get("metadata") { out.insert("metadata".to_string(), md.clone()); }
    if let Some(th) = req_body.get("thinking") {
        let budget = th.get("budget_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
        if th.get("type").and_then(|v| v.as_str()) == Some("enabled") && budget > 0 {
            out.insert("reasoning_effort".to_string(), Value::String(
                if budget <= 2048 { "low" } else if budget <= 8192 { "medium" } else { "high" }.to_string()));
            out.insert("thinking".to_string(), th.clone());
        }
    }
    if let Some(tc) = req_body.get("tool_choice") {
        match tc.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "auto" => { out.insert("tool_choice".to_string(), Value::String("auto".to_string())); }
            "any" => { out.insert("tool_choice".to_string(), Value::String("required".to_string())); }
            "none" => { out.insert("tool_choice".to_string(), Value::String("none".to_string())); }
            "tool" => {
                if let Some(n) = tc.get("name").and_then(|v| v.as_str()) {
                    out.insert("tool_choice".to_string(), json!({"type": "function", "function": {"name": n}}));
                }
            }
            _ => {}
        }
        if tc.get("disable_parallel_tool_use").and_then(|v| v.as_bool()) == Some(true) {
            out.insert("parallel_tool_calls".to_string(), Value::Bool(false));
        }
    }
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
                let mut think_blocks: Vec<Value> = Vec::new();
                let mut tool_calls: Vec<Value> = Vec::new();
                let mut tool_results: Vec<Value> = Vec::new();
                for blk in arr {
                    let btype = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if btype == "thinking" || btype == "redacted_thinking" {
                        think_blocks.push(blk.clone());
                    } else if btype == "text" {
                        if let Some(t) = blk.get("text").and_then(|v| v.as_str()) { text_parts.push(json!({"type": "text", "text": t})); }
                    } else if btype == "image" {
                        if let Some(src) = blk.get("source").and_then(|v| v.as_object()) {
                            if src.get("type").and_then(|v| v.as_str()) == Some("url") {
                                if let Some(u) = src.get("url").and_then(|v| v.as_str()) {
                                    if !u.is_empty() { text_parts.push(json!({"type": "image_url", "image_url": {"url": u}})); }
                                }
                            } else {
                                let mt = src.get("media_type").and_then(|v| v.as_str()).unwrap_or("image/png");
                                let dat = src.get("data").and_then(|v| v.as_str()).unwrap_or("");
                                if !dat.is_empty() { text_parts.push(json!({"type": "image_url", "image_url": {"url": format!("data:{};base64,{}", mt, dat)}})); }
                            }
                        }
                    } else if btype == "document" {
                        // document 文本源转 text，base64/url 源转 file part 保留引用不静默丢
                        if let Some(src) = blk.get("source").and_then(|v| v.as_object()) {
                            match src.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                                "text" => {
                                    if let Some(t) = src.get("data").and_then(|v| v.as_str()) {
                                        if !t.is_empty() { text_parts.push(json!({"type": "text", "text": t})); }
                                    }
                                }
                                "url" => {
                                    if let Some(u) = src.get("url").and_then(|v| v.as_str()) {
                                        text_parts.push(json!({"type": "file", "file": {"file_data": u}}));
                                    }
                                }
                                _ => {
                                    let mt = src.get("media_type").and_then(|v| v.as_str()).unwrap_or("application/pdf");
                                    let dat = src.get("data").and_then(|v| v.as_str()).unwrap_or("");
                                    if !dat.is_empty() { text_parts.push(json!({"type": "file", "file": {"file_data": format!("data:{};base64,{}", mt, dat)}})); }
                                }
                            }
                        }
                    } else if btype == "tool_use" {
                        let id = blk.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let name = blk.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let args_str = blk.get("input").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                        tool_calls.push(json!({"id": id, "type": "function", "function": {"name": name, "arguments": args_str}}));
                    } else if btype == "tool_result" {
                        let tid = blk.get("tool_use_id").and_then(|v| v.as_str()).unwrap_or("call_1");
                        let mut res_txt = blk.get("content").map(extract_text_from_blocks).unwrap_or_default();
                        if blk.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
                            res_txt = format!("[tool_error] {}", res_txt);
                        }
                        // tool_result 内图片：OpenAI tool 消息不支持图片，转 user image part 不丢
                        if let Some(carr) = blk.get("content").and_then(|c| c.as_array()) {
                            for cb in carr {
                                if cb.get("type").and_then(|v| v.as_str()) == Some("image") {
                                    if let Some(src) = cb.get("source").and_then(|v| v.as_object()) {
                                        if src.get("type").and_then(|v| v.as_str()) == Some("url") {
                                            if let Some(u) = src.get("url").and_then(|v| v.as_str()) {
                                                text_parts.push(json!({"type": "image_url", "image_url": {"url": u}}));
                                            }
                                        } else {
                                            let mt = src.get("media_type").and_then(|v| v.as_str()).unwrap_or("image/png");
                                            let dat = src.get("data").and_then(|v| v.as_str()).unwrap_or("");
                                            if !dat.is_empty() { text_parts.push(json!({"type": "image_url", "image_url": {"url": format!("data:{};base64,{}", mt, dat)}})); }
                                        }
                                    }
                                }
                            }
                        }
                        tool_results.push(json!({"role": "tool", "tool_call_id": tid, "content": res_txt}));
                    }
                }
                for tr in tool_results { msgs.push(tr); }
                if role == "assistant" && !tool_calls.is_empty() {
                    let joined_txt = text_parts.iter().filter_map(|p| p.get("text").and_then(|v| v.as_str())).collect::<Vec<_>>().join("\n");
                    let mut am = json!({"role": "assistant", "tool_calls": tool_calls});
                    am["content"] = if !joined_txt.is_empty() { Value::String(joined_txt) } else { Value::String(String::new()) };
                    if let Some(obj) = am.as_object_mut() { attach_thinking_to_openai_msg(obj, &think_blocks); }
                    msgs.push(am);
                } else if !text_parts.is_empty() || (role == "assistant" && !think_blocks.is_empty()) {
                    if text_parts.iter().all(|p| p.get("type").and_then(|v| v.as_str()) == Some("text")) {
                        let joined = text_parts.iter().filter_map(|p| p.get("text").and_then(|v| v.as_str())).collect::<Vec<_>>().join("\n");
                        let mut mm = json!({"role": role, "content": joined});
                        if role == "assistant" {
                            if let Some(obj) = mm.as_object_mut() { attach_thinking_to_openai_msg(obj, &think_blocks); }
                        }
                        msgs.push(mm);
                    } else {
                        let mut mm = json!({"role": role, "content": text_parts});
                        if role == "assistant" {
                            if let Some(obj) = mm.as_object_mut() { attach_thinking_to_openai_msg(obj, &think_blocks); }
                        }
                        msgs.push(mm);
                    }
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
            let mut fn_obj = json!({"name": name, "description": desc, "parameters": params});
            if let Some(strict) = t.get("strict") { fn_obj["strict"] = strict.clone(); }
            o_tools.push(json!({"type": "function", "function": fn_obj}));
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
    // P1 协议翻译丢字段：top_k/tool_choice/parallel/reasoning_effort/metadata
    if let Some(tk) = req_body.get("top_k") { out.insert("top_k".to_string(), tk.clone()); }
    {
        let mut tc_obj: Option<Value> = None;
        match req_body.get("tool_choice") {
            Some(Value::String(sc)) => {
                tc_obj = Some(match sc.as_str() {
                    "required" => json!({"type": "any"}),
                    "none" => json!({"type": "none"}),
                    _ => json!({"type": "auto"}),
                });
            }
            Some(v) => {
                if let Some(n) = v.get("function").and_then(|f| f.get("name")).and_then(|x| x.as_str())
                    .or_else(|| v.get("name").and_then(|x| x.as_str())) {
                    tc_obj = Some(json!({"type": "tool", "name": n}));
                }
            }
            None => {}
        }
        if req_body.get("parallel_tool_calls").and_then(|v| v.as_bool()) == Some(false) {
            let mut base = tc_obj.unwrap_or_else(|| json!({"type": "auto"}));
            base["disable_parallel_tool_use"] = Value::Bool(true);
            tc_obj = Some(base);
        }
        if let Some(tc) = tc_obj { out.insert("tool_choice".to_string(), tc); }
    }
    if let Some(eff) = req_body.get("reasoning_effort").and_then(|v| v.as_str()) {
        let budget: u64 = match eff { "low" | "minimal" => 1024, "medium" => 4096, "high" | "xhigh" => 16384, _ => 0 };
        if budget > 0 {
            out.insert("thinking".to_string(), json!({"type": "enabled", "budget_tokens": budget}));
            // Anthropic 要求 max_tokens > budget_tokens
            let cur_max = out.get("max_tokens").and_then(|v| v.as_u64()).unwrap_or(4096);
            if cur_max <= budget { out.insert("max_tokens".to_string(), json!(budget + 4096)); }
        }
    }
    if let Some(u) = req_body.get("user").and_then(|v| v.as_str()) {
        if !u.is_empty() { out.insert("metadata".to_string(), json!({"user_id": u})); }
    } else if let Some(md) = req_body.get("metadata") {
        out.insert("metadata".to_string(), md.clone());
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
                push_reasoning_to_anthropic(&mut blks, m);
                if let Some(rf) = m.get("refusal").and_then(|v| v.as_str()) {
                    if !rf.is_empty() { blks.push(json!({"type": "text", "text": rf})); }
                }
                if let Some(fc) = m.get("function_call") {
                    let fname = fc.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    if !fname.is_empty() {
                        let arg_raw = fc.get("arguments").and_then(|v| v.as_str()).unwrap_or("{}");
                        let inp: Value = serde_json::from_str(arg_raw).unwrap_or_else(|_| json!({}));
                        blks.push(json!({"type": "tool_use", "id": "call_legacy", "name": fname, "input": inp}));
                    }
                }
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
                            } else if u.starts_with("http://") || u.starts_with("https://") {
                                u_blks.push(json!({"type": "image", "source": {"type": "url", "url": u}}));
                            }
                        }
                    }
                    else if pt == "file" {
                        // file part 转 document，保留 file_data/file_id 引用不静默丢
                        if let Some(f) = part.get("file") {
                            if let Some(fd) = f.get("file_data").and_then(|v| v.as_str()) {
                                if let Some(rest) = fd.strip_prefix("data:") {
                                    if let Some((mime_part, b64)) = rest.split_once(";base64,") {
                                        u_blks.push(json!({"type": "document", "source": {"type": "base64", "media_type": mime_part, "data": b64}}));
                                    }
                                } else if fd.starts_with("http") {
                                    u_blks.push(json!({"type": "document", "source": {"type": "url", "url": fd}}));
                                }
                            } else if let Some(fid) = f.get("file_id").and_then(|v| v.as_str()) {
                                u_blks.push(json!({"type": "text", "text": format!("[file_id: {}]", fid)}));
                            }
                        }
                    }
                    else if pt == "input_audio" {
                        u_blks.push(json!({"type": "text", "text": "[audio input omitted: target protocol has no audio part]"}));
                    }
                    else if pt == "refusal" {
                        if let Some(t) = part.get("refusal").and_then(|v| v.as_str()) { u_blks.push(json!({"type": "text", "text": t})); }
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
                let mut tool_obj = json!({"name": name, "description": desc, "input_schema": schema});
                if let Some(strict) = f.get("strict") { tool_obj["strict"] = strict.clone(); }
                a_tools.push(tool_obj);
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
    if let Some(m) = msg { push_reasoning_to_anthropic(&mut content, m); }
    if let Some(rf) = msg.and_then(|m| m.get("refusal")).and_then(|v| v.as_str()) { if !rf.is_empty() { content.push(json!({"type": "text", "text": rf})); } }
    if let Some(txt) = msg.and_then(|m| m.get("content")).and_then(|v| v.as_str()) {
        if !txt.is_empty() {
            let mut tb = json!({"type": "text", "text": txt});
            if let Some(ann) = msg.and_then(|m| m.get("annotations")) { tb["citations"] = ann.clone(); }
            content.push(tb);
        }
    }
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
    let mut usage_obj = json!({"input_tokens": in_tok, "output_tokens": out_tok});
    if let Some(cached) = resp_json.get("usage").and_then(|u| u.get("prompt_tokens_details")).and_then(|d| d.get("cached_tokens")) {
        usage_obj["cache_read_input_tokens"] = cached.clone();
    }
    (json!({
        "id": id, "type": "message", "role": "assistant", "model": requested_model, "content": content,
        "stop_reason": stop_reason, "stop_sequence": Value::Null, "usage": usage_obj
    }), in_tok, out_tok)
}

fn translate_anthropic_resp_to_openai(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let id = resp_json.get("id").and_then(|v| v.as_str()).map(|s| format!("chatcmpl_{}", s)).unwrap_or_else(|| format!("chatcmpl_gw_{}", now_ms()));
    let finish_reason = match resp_json.get("stop_reason").and_then(|v| v.as_str()).unwrap_or("end_turn") {
        "max_tokens" => "length", "tool_use" => "tool_calls", _ => "stop",
    };
    let mut texts = Vec::new();
    let mut think_blocks: Vec<Value> = Vec::new();
    let mut tool_calls = Vec::new();
    let mut annotations: Vec<Value> = Vec::new();
    if let Some(arr) = resp_json.get("content").and_then(|v| v.as_array()) {
        for blk in arr {
            let bt = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if bt == "text" {
                if let Some(t) = blk.get("text").and_then(|v| v.as_str()) { texts.push(t.to_string()); }
                if let Some(cit) = blk.get("citations").and_then(|v| v.as_array()) {
                    for c in cit { annotations.push(c.clone()); }
                }
            }
            else if bt == "redacted_thinking" || bt == "thinking" { think_blocks.push(blk.clone()); }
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
    attach_thinking_to_openai_msg(&mut msg, &think_blocks);
    if !annotations.is_empty() { msg.insert("annotations".to_string(), Value::Array(annotations)); }
    if !tool_calls.is_empty() { msg.insert("tool_calls".to_string(), Value::Array(tool_calls)); }
    let in_tok = resp_json.get("usage").and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let out_tok = resp_json.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()).unwrap_or(0);
    let mut usage_obj = json!({"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok});
    if let Some(cached) = resp_json.get("usage").and_then(|u| u.get("cache_read_input_tokens")) {
        usage_obj["prompt_tokens_details"] = json!({"cached_tokens": cached});
    }
    let mut root = json!({
        "id": id, "object": "chat.completion", "created": now_secs(), "model": requested_model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish_reason}],
        "usage": usage_obj
    });
    if let Some(ss) = resp_json.get("stop_sequence") { if !ss.is_null() { root["stop_sequence"] = ss.clone(); } }
    (root, in_tok, out_tok)
}

fn extract_usage_tokens(v: &Value) -> (u64, u64) {
    if let Some(u) = v.get("usage") {
        let p = u.get("prompt_tokens").or_else(|| u.get("input_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("completion_tokens").or_else(|| u.get("output_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        if p > 0 || c > 0 { return (p, c); }
    }
    if let Some(u) = v.get("message").and_then(|m| m.get("usage")) {
        let p = u.get("input_tokens").or_else(|| u.get("prompt_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("output_tokens").or_else(|| u.get("completion_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        if p > 0 || c > 0 { return (p, c); }
    }
    if let Some(u) = v.get("response").and_then(|r| r.get("usage")) {
        let p = u.get("input_tokens").or_else(|| u.get("prompt_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("output_tokens").or_else(|| u.get("completion_tokens")).and_then(|x| x.as_u64()).unwrap_or(0);
        if p > 0 || c > 0 { return (p, c); }
    }
    if let Some(u) = v.get("usageMetadata") {
        let p = u.get("promptTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
        let c = u.get("candidatesTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
        if p > 0 || c > 0 { return (p, c); }
    }
    (0, 0)
}

fn extract_sse_usage_from_bytes(head: &[u8], tail: &[u8]) -> (u64, u64) {
    let mut best_p = 0u64;
    let mut best_c = 0u64;
    for buf in [head, tail] {
        if buf.is_empty() { continue; }
        let txt = String::from_utf8_lossy(buf);
        for line in txt.lines() {
            let trimmed = line.trim();
            let payload = match trimmed.strip_prefix("data:") {
                Some(rest) => rest.trim(),
                None => trimmed,
            };
            if !payload.starts_with('{') { continue; }
            if !payload.contains("usage") { continue; }
            if let Ok(v) = serde_json::from_str::<Value>(payload) {
                let (p, c) = extract_usage_tokens(&v);
                if p > best_p { best_p = p; }
                if c > best_c { best_c = c; }
            }
        }
    }
    (best_p, best_c)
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
                if let Some(sig) = blk.get("signature").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
                    let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": idx, "delta": {"type": "signature_delta", "signature": sig}})).as_bytes()).await;
                }
                let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": idx})).as_bytes()).await;
            } else if bt == "redacted_thinking" {
                let data = blk.get("data").and_then(|v| v.as_str()).unwrap_or("");
                let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": idx, "content_block": {"type": "redacted_thinking", "data": data}})).as_bytes()).await;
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

/// Shared SSE line reader for the 7 stream-translate / collect paths:
/// first_chunk is consumed before any network read, each subsequent read is
/// bounded by the idle timeout, and collect paths cap total bytes read
/// (checked before a read, never truncating a chunk already received).
/// Returns the JSON payloads completed by one chunk; None ends the stream
/// (EOF, transport error, idle timeout, or byte cap reached).
/// P1 滴灌总截止：流式总时长上限，逐块 idle 超时会被慢滴字节无限续命
const SSE_TOTAL_DEADLINE_SECS: u64 = 900;
struct SsePayloadReader {
    carry: Vec<u8>,
    pending_first: Option<Vec<u8>>,
    total_read: usize,
    cap: Option<usize>,
    terminal: bool,
    abnormal: bool,
    errored: bool,
    eof: bool,
    deadline: std::time::Instant,
}

fn sse_value_is_terminal(j: &Value) -> bool {
    match j.get("type").and_then(|v| v.as_str()).unwrap_or("") {
        "message_stop" | "response.completed" | "response.done" | "response.incomplete" => return true,
        _ => {}
    }
    if let Some(ch) = j.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
        if ch.get("finish_reason").and_then(|v| v.as_str()).map(|f| !f.is_empty()).unwrap_or(false) {
            return true;
        }
    }
    if let Some(c) = j.get("candidates").and_then(|v| v.as_array()).and_then(|a| a.first()) {
        if c.get("finishReason").and_then(|v| v.as_str()).map(|f| !f.is_empty()).unwrap_or(false) {
            return true;
        }
    }
    false
}

fn sse_trunc_error_openai() -> Vec<u8> {
    format!("data: {}\n\n", json!({"error": {"message": "上游流式响应中断（未收到终局事件），已停止，未合成完成状态", "type": "upstream_stream_truncated"}})).into_bytes()
}
fn sse_trunc_error_anthropic() -> Vec<u8> {
    format!("event: error\ndata: {}\n\n", json!({"type": "error", "error": {"type": "upstream_stream_truncated", "message": "上游流式响应中断（未收到终局事件），已停止，未合成完成状态"}})).into_bytes()
}
fn sse_bytes_has_terminal(bytes: &[u8]) -> bool {
    // P1 SSE 终局子串：按 data: 行解析，[DONE] 须整行相等、JSON 终局走结构判断；
    // 模型正文出现 "[DONE]"/"message_stop" 等字样不许把截断流误判完整
    let text = String::from_utf8_lossy(bytes);
    for line in text.lines() {
        let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") else { continue };
        let payload = data.trim();
        if payload == "[DONE]" { return true; }
        if payload.starts_with('{') {
            if let Ok(v) = serde_json::from_str::<Value>(payload) {
                if sse_value_is_terminal(&v) { return true; }
            }
        }
    }
    false
}
fn sse_trunc_error_gemini() -> Vec<u8> {
    format!("data: {}\n\n", json!({"error": {"code": 502, "message": "上游流式响应中断（未收到终局事件），已停止，未合成完成状态", "status": "UNAVAILABLE"}})).into_bytes()
}

impl SsePayloadReader {
    fn new(first_chunk: &[u8], cap: Option<usize>) -> Self {
        SsePayloadReader {
            carry: Vec::new(),
            pending_first: if first_chunk.is_empty() { None } else { Some(first_chunk.to_vec()) },
            total_read: 0,
            cap,
            terminal: false,
            abnormal: false,
            errored: false,
            eof: false,
            deadline: std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS),
        }
    }

    fn parse_sse_line(&mut self, line_bytes: &[u8], out: &mut Vec<Value>) {
        let line = String::from_utf8_lossy(line_bytes).trim().to_string();
        if !line.starts_with("data:") { return; }
        let payload = line[5..].trim();
        if payload.is_empty() { return; }
        if payload == "[DONE]" { self.terminal = true; return; }
        if let Ok(j) = serde_json::from_str::<Value>(payload) {
            if sse_value_is_terminal(&j) { self.terminal = true; }
            if j.get("type").and_then(|v| v.as_str()) == Some("error") || is_soft_error_json(&j) {
                self.errored = true;
            }
            out.push(j);
        }
    }

    async fn next_batch<S, B, E>(&mut self, byte_stream: &mut S, idle_secs: u64) -> Option<Vec<Value>>
    where
        S: futures_util::Stream<Item = Result<B, E>> + Unpin,
        B: AsRef<[u8]>,
    {
        if self.eof { return None; }
        if let Some(fb) = self.pending_first.take() {
            self.total_read = self.total_read.saturating_add(fb.len());
            self.carry.extend_from_slice(&fb);
        } else {
            if let Some(cap) = self.cap {
                if self.total_read >= cap { self.abnormal = true; return None; }
            }
            let remain = self.deadline.saturating_duration_since(std::time::Instant::now());
            if remain.is_zero() { self.abnormal = true; return None; }
            match timeout(Duration::from_secs(idle_secs).min(remain), byte_stream.next()).await {
                Ok(Some(Ok(b))) => {
                    self.total_read = self.total_read.saturating_add(b.as_ref().len());
                    self.carry.extend_from_slice(b.as_ref());
                }
                Ok(None) => {
                    // Clean EOF: flush residual carry without trailing newline
                    // (last data: line / [DONE] / message_stop) instead of
                    // dropping it and misjudging a complete stream truncated.
                    self.eof = true;
                    if self.carry.iter().all(|b| b.is_ascii_whitespace()) {
                        self.carry.clear();
                        return None;
                    }
                    let rest = std::mem::take(&mut self.carry);
                    let mut out: Vec<Value> = Vec::new();
                    self.parse_sse_line(&rest, &mut out);
                    return Some(out);
                }
                _ => { self.abnormal = true; return None; } // transport error / idle timeout
            }
        }
        // P0: 单行/未完成行累积上限，翻译路径（cap=None）也不能无上限涨内存
        if self.carry.len() > MAX_SSE_CARRY_BYTES {
            self.abnormal = true;
            self.carry.clear();
            self.carry.shrink_to_fit();
            return None;
        }
        let mut out: Vec<Value> = Vec::new();
        while let Some(nl) = self.carry.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.carry.drain(..=nl).collect();
            self.parse_sse_line(&line_bytes, &mut out);
        }
        Some(out)
    }
}
impl SsePayloadReader {
    fn truncated(&self) -> bool { self.abnormal || self.errored || !self.terminal }
}

async fn stream_translate_openai_to_anthropic<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
where
    W: AsyncWrite + Unpin,
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let msg_id = format!("msg_gw_{}", now_ms());
    let start_ev = format!("event: message_start\ndata: {}\n\n", json!({"type": "message_start", "message": {"id": msg_id, "type": "message", "role": "assistant", "model": requested_model, "content": [], "stop_reason": Value::Null, "stop_sequence": Value::Null, "usage": {"input_tokens": 0, "output_tokens": 0}}}));
    if !write_chunk(stream, start_ev.as_bytes()).await { return (0, 0, false); }
    let mut text_started = false;
    let mut text_idx = 0usize;
    let mut next_idx = 0usize;
    // Map OpenAI tool_call index -> (anthropic_block_idx, started, id, name, pending_args, closed)
    let mut tool_slots: BTreeMap<usize, (usize, bool, String, String, String, bool)> = BTreeMap::new();
    let mut saw_tool_calls = false;
    let mut stop_reason = "end_turn".to_string();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let (pt, ct) = extract_usage_tokens(&j);
            if pt > 0 { in_tok = pt; }
            if ct > 0 { out_tok = ct; }
            if let Some(ch) = j.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                if let Some(fr) = ch.get("finish_reason").and_then(|v| v.as_str()) {
                    stop_reason = match fr { "length" => "max_tokens".to_string(), "tool_calls" | "function_call" => "tool_use".to_string(), _ => "end_turn".to_string() };
                }
                if let Some(delta) = ch.get("delta") {
                    if let Some(rc) = delta.get("reasoning_content").or_else(|| delta.get("reasoning")).and_then(|v| v.as_str()) {
                        // 无签名 reasoning 不伪造 thinking 块，降普通 text（多轮合法）
                        if !rc.is_empty() {
                            if !text_started {
                                text_started = true; text_idx = next_idx; next_idx += 1;
                                let ev = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                            let ev = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": rc}}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                    if let Some(txt) = delta.get("content").and_then(|v| v.as_str()) {
                        if !txt.is_empty() {
                            if !text_started {
                                text_started = true; text_idx = next_idx; next_idx += 1;
                                let ev = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                            let ev = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                    if let Some(tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                        if !tcs.is_empty() {
                            saw_tool_calls = true;
                            if text_started {
                                text_started = false;
                                let ev = format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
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
                                    if !write_chunk(stream, ev_s.as_bytes()).await { return (in_tok, out_tok, false); }
                                    if !entry.4.is_empty() {
                                        let flushed = std::mem::take(&mut entry.4);
                                        let ev_p = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": entry.0, "delta": {"type": "input_json_delta", "partial_json": flushed}}));
                                        if !write_chunk(stream, ev_p.as_bytes()).await { return (in_tok, out_tok, false); }
                                    }
                                }
                                if !arg_delta.is_empty() {
                                    if entry.1 {
                                        let ev_d = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": entry.0, "delta": {"type": "input_json_delta", "partial_json": arg_delta}}));
                                        if !write_chunk(stream, ev_d.as_bytes()).await { return (in_tok, out_tok, false); }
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
    if sse.truncated() {
        let _ = write_chunk(stream, &sse_trunc_error_anthropic()).await;
        return (in_tok, out_tok, false);
    }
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
    (in_tok, out_tok, true)
}

async fn stream_translate_anthropic_to_openai<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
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
    // finish_reason 延迟到 message_stop 才发：message_delta 后截断不合成完成
    let mut pending_finish: Option<String> = None;
    let mut tool_idx_map: HashMap<usize, usize> = HashMap::new();
    let mut next_tool_idx = 0usize;
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "message_start" {
                if let Some(it) = j.get("message").and_then(|m| m.get("usage")).and_then(|u| u.get("input_tokens")).and_then(|v| v.as_u64()) { in_tok = it; }
            } else if ev_type == "content_block_start" {
                if let Some(cb) = j.get("content_block") {
                    if cb.get("type").and_then(|v| v.as_str()) == Some("redacted_thinking") {
                        let mut delta_obj = json!({"redacted_thinking": [cb.clone()], "thinking_blocks": [cb.clone()]});
                        if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    } else if cb.get("type").and_then(|v| v.as_str()) == Some("thinking") {
                        if let Some(sig) = cb.get("signature").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
                            let mut delta_obj = json!({"reasoning_signature": sig});
                            if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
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
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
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
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    } else if dt == "thinking_delta" {
                        if let Some(th) = d.get("thinking").and_then(|v| v.as_str()) {
                            let mut delta_obj = json!({"reasoning_content": th});
                            if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    } else if dt == "signature_delta" {
                        if let Some(sig) = d.get("signature").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
                            let mut delta_obj = json!({"reasoning_signature": sig});
                            if !sent_role { sent_role = true; delta_obj["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": delta_obj, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    } else if dt == "input_json_delta" {
                        if let Some(pj) = d.get("partial_json").and_then(|v| v.as_str()) {
                            let blk_idx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                            let oai_tidx = *tool_idx_map.get(&blk_idx).unwrap_or(&0);
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": oai_tidx, "function": {"arguments": pj}}]}, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                }
            } else if ev_type == "message_delta" {
                if let Some(ot) = j.get("usage").and_then(|u| u.get("output_tokens")).and_then(|v| v.as_u64()) { out_tok = ot; }
                let sr = j.get("delta").and_then(|d| d.get("stop_reason")).and_then(|v| v.as_str()).unwrap_or("end_turn");
                pending_finish = Some(match sr { "max_tokens" => "length", "tool_use" => "tool_calls", _ => "stop" }.to_string());
            } else if ev_type == "message_stop" {
                if let Some(fr) = pending_finish.take() {
                    let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]})).as_bytes()).await;
                }
                sent_done = true;
                let _ = write_chunk(stream, b"data: [DONE]\n\n").await;
            }
        }
    }
    if !sent_done {
        // 无 message_stop（含 message_delta 后截断）：不发 finish_reason，
        // 发截断错误并返回 false，绝不记成功。
        let _ = write_chunk(stream, &sse_trunc_error_openai()).await;
        return (in_tok, out_tok, false);
    }
    (in_tok, out_tok, !sse.truncated())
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
    // P1 协议翻译丢字段：tool_choice/parallel/response_format/reasoning/metadata 等
    if let Some(tc) = req_body.get("tool_choice") {
        match tc {
            Value::String(sc) => { out.insert("tool_choice".to_string(), Value::String(sc.clone())); }
            v => {
                if let Some(n) = v.get("function").and_then(|f| f.get("name")).and_then(|x| x.as_str())
                    .or_else(|| v.get("name").and_then(|x| x.as_str())) {
                    out.insert("tool_choice".to_string(), json!({"type": "function", "name": n}));
                }
            }
        }
    }
    if let Some(p) = req_body.get("parallel_tool_calls") { out.insert("parallel_tool_calls".to_string(), p.clone()); }
    if let Some(eff) = req_body.get("reasoning_effort").and_then(|v| v.as_str()) {
        if !eff.is_empty() { out.insert("reasoning".to_string(), json!({"effort": eff})); }
    }
    if let Some(rf) = req_body.get("response_format") {
        let fmt = match rf.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "json_schema" => {
                let js = rf.get("json_schema").cloned().unwrap_or_else(|| json!({}));
                let mut f = json!({"type": "json_schema"});
                if let Some(n) = js.get("name") { f["name"] = n.clone(); }
                if let Some(sc) = js.get("schema") { f["schema"] = sc.clone(); }
                if let Some(st) = js.get("strict") { f["strict"] = st.clone(); }
                Some(f)
            }
            "json_object" => Some(json!({"type": "json_object"})),
            "text" => Some(json!({"type": "text"})),
            _ => None,
        };
        if let Some(f) = fmt { out.insert("text".to_string(), json!({"format": f})); }
    }
    if let Some(md) = req_body.get("metadata") { out.insert("metadata".to_string(), md.clone()); }
    for k in ["truncation", "max_tool_calls", "service_tier", "top_logprobs"] {
        if let Some(v) = req_body.get(k) { out.insert(k.to_string(), v.clone()); }
    }
    if req_body.get("logprobs").and_then(|v| v.as_bool()) == Some(true) {
        out.insert("include".to_string(), json!(["message.output_text.logprobs"]));
    }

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
                if let Some(rc) = m.get("reasoning_content").and_then(|v| v.as_str()) {
                    if !rc.is_empty() {
                        input_items.push(json!({"type": "reasoning", "summary": [{"type": "summary_text", "text": rc}]}));
                    }
                }
                let mut txt = m.get("content").map(extract_text_from_blocks).unwrap_or_default();
                if txt.is_empty() {
                    if let Some(rf) = m.get("refusal").and_then(|v| v.as_str()) { txt = rf.to_string(); }
                }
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
                        if let Some(iu) = p.get("image_url") {
                            if let Some(u) = iu.get("url").and_then(|v| v.as_str()) {
                                let mut img = json!({"type": "input_image", "image_url": u});
                                if let Some(d) = iu.get("detail") { img["detail"] = d.clone(); }
                                parts.push(img);
                            }
                        }
                    } else if pt == "file" {
                        if let Some(f) = p.get("file") {
                            let mut fp = json!({"type": "input_file"});
                            if let Some(fd) = f.get("file_data") { fp["file_data"] = fd.clone(); }
                            if let Some(fid) = f.get("file_id") { fp["file_id"] = fid.clone(); }
                            if let Some(fn_) = f.get("filename") { fp["filename"] = fn_.clone(); }
                            parts.push(fp);
                        }
                    } else if pt == "input_audio" {
                        parts.push(json!({"type": "input_text", "text": "[audio input omitted: target protocol has no audio part]"}));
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
                let mut rt_obj = json!({"type": "function", "name": name, "description": desc, "parameters": params});
                if let Some(strict) = f.get("strict") { rt_obj["strict"] = strict.clone(); }
                r_tools.push(rt_obj);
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
    let mut refusals: Vec<String> = Vec::new();
    let mut annotations: Vec<Value> = Vec::new();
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
                            if let Some(t) = c.get("refusal").or_else(|| c.get("text")).and_then(|v| v.as_str()) { refusals.push(t.to_string()); }
                        }
                        if let Some(ann) = c.get("annotations").and_then(|v| v.as_array()) {
                            for a in ann { annotations.push(a.clone()); }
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
    if !refusals.is_empty() { msg.insert("refusal".to_string(), Value::String(refusals.join(""))); }
    if !annotations.is_empty() { msg.insert("annotations".to_string(), Value::Array(annotations)); }
    if !tool_calls.is_empty() { msg.insert("tool_calls".to_string(), Value::Array(tool_calls)); }
    let (in_tok, out_tok) = extract_usage_tokens(resp_json);
    let mut usage_obj = json!({"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok});
    if let Some(det) = resp_json.get("usage").and_then(|u| u.get("input_tokens_details")) {
        usage_obj["prompt_tokens_details"] = det.clone();
    }
    if let Some(det) = resp_json.get("usage").and_then(|u| u.get("output_tokens_details")) {
        usage_obj["completion_tokens_details"] = det.clone();
    }
    let mut root = json!({
        "id": id, "object": "chat.completion", "created": now_secs(), "model": requested_model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish_reason}],
        "usage": usage_obj
    });
    if let Some(inc) = resp_json.get("incomplete_details") { if !inc.is_null() { root["incomplete_details"] = inc.clone(); } }
    if let Some(err) = resp_json.get("error") { if !err.is_null() { root["error"] = err.clone(); } }
    (root, in_tok, out_tok)
}

async fn stream_translate_responses_to_openai<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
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
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "response.output_text.delta" || ev_type == "response.refusal.delta" {
                if let Some(txt) = j.get("delta").and_then(|v| v.as_str()) {
                    if !txt.is_empty() {
                        had_delta_text = true;
                        let mut d = json!({"content": txt});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                if let Some(th) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) {
                    if !th.is_empty() {
                        let mut d = json!({"reasoning_content": th});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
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
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(arg_d) = j.get("delta").and_then(|v| v.as_str()) {
                    if !arg_d.is_empty() {
                        saw_tool_calls = true;
                        let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_tidx.get(k).copied()).unwrap_or(0);
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": tidx, "function": {"arguments": arg_d}}]}, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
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
    if sse.truncated() {
        let _ = write_chunk(stream, &sse_trunc_error_openai()).await;
        return (in_tok, out_tok, false);
    }
    if !sent_finish {
        let fr = if saw_tool_calls { "tool_calls" } else { "stop" };
        let _ = write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]})).as_bytes()).await;
    }
    let _ = write_chunk(stream, b"data: [DONE]\n\n").await;
    (in_tok, out_tok, true)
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
    let mut sse = SsePayloadReader::new(first_chunk, Some(MAX_COLLECT_SSE_BYTES));
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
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
    if sse.truncated() {
        return json!({"error": {"message": "上游流式响应中断（未收到终局事件），未合成完成状态", "type": "upstream_stream_truncated"}});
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
    let mut blocks: BTreeMap<usize, (String, String, String, String, String, String)> = BTreeMap::new();
    let mut sse = SsePayloadReader::new(first_chunk, Some(MAX_COLLECT_SSE_BYTES));
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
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
                    let sig = cb.get("signature").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let data = cb.get("data").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    blocks.insert(bidx, (bt, bid, bname, init_txt, sig, data));
                }
            } else if ev_type == "content_block_delta" {
                let bidx = j.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(d) = j.get("delta") {
                    let dt = d.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if dt == "text_delta" {
                        if let Some(t) = d.get("text").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("text".to_string(), String::new(), String::new(), String::new(), String::new(), String::new()));
                            entry.3.push_str(t);
                        }
                    } else if dt == "thinking_delta" {
                        if let Some(t) = d.get("thinking").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("thinking".to_string(), String::new(), String::new(), String::new(), String::new(), String::new()));
                            entry.3.push_str(t);
                        }
                    } else if dt == "signature_delta" {
                        if let Some(sig) = d.get("signature").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("thinking".to_string(), String::new(), String::new(), String::new(), String::new(), String::new()));
                            entry.4.push_str(sig);
                        }
                    } else if dt == "input_json_delta" {
                        if let Some(pj) = d.get("partial_json").and_then(|v| v.as_str()) {
                            let entry = blocks.entry(bidx).or_insert_with(|| ("tool_use".to_string(), format!("toolu_{}", bidx), String::new(), String::new(), String::new(), String::new()));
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
    if sse.truncated() {
        return json!({"error": {"message": "上游流式响应中断（未收到终局事件），未合成完成状态", "type": "upstream_stream_truncated"}});
    }
    let mut content: Vec<Value> = Vec::new();
    for (bt, bid, bname, body_s, sig, data) in blocks.into_values() {
        if bt == "thinking" {
            let mut blk = json!({"type": "thinking", "thinking": body_s});
            if !sig.is_empty() { blk["signature"] = Value::String(sig); }
            content.push(blk);
        } else if bt == "redacted_thinking" {
            content.push(json!({"type": "redacted_thinking", "data": data}));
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
    let mut sse = SsePayloadReader::new(first_chunk, Some(MAX_COLLECT_SSE_BYTES));
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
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
    if sse.truncated() {
        return json!({"error": {"message": "上游流式响应中断（未收到终局事件），未合成完成状态", "type": "upstream_stream_truncated"}});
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

fn extract_xml_attr(tag_head: &str, attr: &str) -> Option<String> {
    let pat_dq = format!("{}=\"", attr);
    if let Some(pos) = tag_head.find(&pat_dq) {
        let rest = &tag_head[pos + pat_dq.len()..];
        if let Some(end) = rest.find('"') {
            return Some(rest[..end].to_string());
        }
    }
    let pat_sq = format!("{}='", attr);
    if let Some(pos) = tag_head.find(&pat_sq) {
        let rest = &tag_head[pos + pat_sq.len()..];
        if let Some(end) = rest.find('\'') {
            return Some(rest[..end].to_string());
        }
    }
    None
}

fn parse_dsml_tool_calls(raw: &str) -> Option<(String, Vec<Value>)> {
    if !(raw.contains("DSML") || raw.contains("<tool_calls>")) || !raw.contains("invoke") {
        return None;
    }
    let norm = raw
        .replace("\u{ff5c}DSML\u{ff5c}DSML\u{ff5c}", "")
        .replace("\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c}", "")
        .replace("\u{ff5c}DSML\u{ff5c}", "")
        .replace("|DSML|DSML|", "")
        .replace("||DSML||", "")
        .replace("|DSML|", "");
    let open_tok = "<tool_calls>";
    let close_tok = "</tool_calls>";
    let mut keep = String::with_capacity(norm.len());
    let mut calls: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    let mut call_seq = 0usize;
    while let Some(rel_start) = norm[cursor..].find(open_tok) {
        let start = cursor + rel_start;
        let inner_start = start + open_tok.len();
        let rel_end = match norm[inner_start..].find(close_tok) {
            Some(e) => e,
            None => break,
        };
        let block = &norm[inner_start..inner_start + rel_end];
        let mut block_calls: Vec<Value> = Vec::new();
        let mut icur = 0usize;
        while let Some(inv_rel) = block[icur..].find("<invoke") {
            let inv_start = icur + inv_rel;
            let gt_rel = match block[inv_start..].find('>') {
                Some(g) => g,
                None => break,
            };
            let inv_head = &block[inv_start..inv_start + gt_rel];
            let inv_body_start = inv_start + gt_rel + 1;
            let inv_close_rel = match block[inv_body_start..].find("</invoke>") {
                Some(c) => c,
                None => break,
            };
            let inv_body = &block[inv_body_start..inv_body_start + inv_close_rel];
            if let Some(fn_name) = extract_xml_attr(inv_head, "name") {
                if !fn_name.trim().is_empty() {
                    let mut args_map = Map::new();
                    let mut pcur = 0usize;
                    while let Some(p_rel) = inv_body[pcur..].find("<parameter") {
                        let p_start = pcur + p_rel;
                        let pgt_rel = match inv_body[p_start..].find('>') {
                            Some(g) => g,
                            None => break,
                        };
                        let p_head = &inv_body[p_start..p_start + pgt_rel];
                        let p_val_start = p_start + pgt_rel + 1;
                        let p_close_rel = match inv_body[p_val_start..].find("</parameter>") {
                            Some(c) => c,
                            None => break,
                        };
                        let p_val_raw = &inv_body[p_val_start..p_val_start + p_close_rel];
                        if let Some(p_name) = extract_xml_attr(p_head, "name") {
                            let is_str = extract_xml_attr(p_head, "string")
                                .map(|s| !s.eq_ignore_ascii_case("false"))
                                .unwrap_or(true);
                            let val_v = if is_str {
                                Value::String(p_val_raw.to_string())
                            } else {
                                serde_json::from_str::<Value>(p_val_raw.trim())
                                    .unwrap_or_else(|_| Value::String(p_val_raw.to_string()))
                            };
                            args_map.insert(p_name, val_v);
                        }
                        pcur = p_val_start + p_close_rel + "</parameter>".len();
                    }
                    call_seq += 1;
                    let arg_json = serde_json::to_string(&Value::Object(args_map)).unwrap_or_else(|_| "{}".to_string());
                    block_calls.push(json!({
                        "id": format!("call_dsml_{}_{}", now_ms(), call_seq),
                        "type": "function",
                        "function": { "name": fn_name.trim(), "arguments": arg_json }
                    }));
                }
            }
            icur = inv_body_start + inv_close_rel + "</invoke>".len();
        }
        if !block_calls.is_empty() {
            keep.push_str(&norm[cursor..start]);
            calls.extend(block_calls);
        } else {
            keep.push_str(&norm[cursor..inner_start + rel_end + close_tok.len()]);
        }
        cursor = inner_start + rel_end + close_tok.len();
    }
    if calls.is_empty() { return None; }
    keep.push_str(&norm[cursor..]);
    Some((keep.trim().to_string(), calls))
}

fn rescue_dsml_in_openai_resp(jv: &mut Value) -> bool {
    let ch = match jv.get_mut("choices").and_then(|v| v.as_array_mut()).and_then(|a| a.first_mut()) {
        Some(c) => c,
        None => return false,
    };
    let already_has_tools = ch.get("message")
        .and_then(|m| m.get("tool_calls"))
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    if already_has_tools { return false; }
    let content = match ch.get("message").and_then(|m| m.get("content")).and_then(|v| v.as_str()) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => return false,
    };
    let (clean_text, rescued_calls) = match parse_dsml_tool_calls(&content) {
        Some(r) => r,
        None => return false,
    };
    if let Some(m_obj) = ch.get_mut("message").and_then(|m| m.as_object_mut()) {
        m_obj.insert("content".to_string(), Value::String(clean_text));
        m_obj.insert("tool_calls".to_string(), Value::Array(rescued_calls));
    }
    if let Some(c_obj) = ch.as_object_mut() {
        c_obj.insert("finish_reason".to_string(), Value::String("tool_calls".to_string()));
    }
    true
}

fn translate_anthropic_req_to_responses(req_body: &Value, actual_model: &str, want_stream: bool) -> Value {
    let oai_mid = translate_anthropic_req_to_openai(req_body, actual_model);
    translate_openai_chat_req_to_responses(&oai_mid, actual_model, want_stream)
}

fn translate_responses_resp_to_anthropic(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let (mut oai_v, _, _) = translate_responses_resp_to_openai(resp_json, requested_model);
    let _ = rescue_dsml_in_openai_resp(&mut oai_v);
    translate_openai_resp_to_anthropic(&oai_v, requested_model)
}

async fn stream_translate_responses_to_anthropic<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
where
    W: AsyncWrite + Unpin,
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let msg_id = format!("msg_gw_{}", now_ms());
    let start_ev = format!("event: message_start\ndata: {}\n\n", json!({"type": "message_start", "message": {"id": msg_id, "type": "message", "role": "assistant", "model": requested_model, "content": [], "stop_reason": Value::Null, "stop_sequence": Value::Null, "usage": {"input_tokens": 0, "output_tokens": 0}}}));
    if !write_chunk(stream, start_ev.as_bytes()).await { return (0, 0, false); }
    let mut text_started = false;
    let mut text_idx = 0usize;
    let mut next_idx = 0usize;
    let mut item_to_bidx: HashMap<String, usize> = HashMap::new();
    let mut open_tool_bidxs: Vec<usize> = Vec::new();
    let mut saw_tool_calls = false;
    let mut had_delta_text = false;
    let mut stop_reason = "end_turn".to_string();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch(&mut byte_stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "response.output_text.delta" || ev_type == "response.refusal.delta" {
                if let Some(txt) = j.get("delta").and_then(|v| v.as_str()) {
                    if !txt.is_empty() {
                        had_delta_text = true;
                        if !text_started {
                            text_idx = next_idx; next_idx += 1; text_started = true;
                            let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await;
                        }
                        if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}})).as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                // 无签名 reasoning 不伪造 thinking 块，降普通 text（多轮合法）
                if let Some(th) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) {
                    if !th.is_empty() {
                        if !text_started {
                            text_idx = next_idx; next_idx += 1; text_started = true;
                            let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await;
                        }
                        if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": th}})).as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type == "response.output_item.added" {
                if let Some(item) = j.get("item") {
                    if item.get("type").and_then(|v| v.as_str()) == Some("function_call") {
                        saw_tool_calls = true;
                        if text_started {
                            let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx})).as_bytes()).await;
                            text_started = false;
                        }
                        let bidx = next_idx; next_idx += 1;
                        let call_id = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("toolu_1");
                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if let Some(id_s) = item.get("id").and_then(|v| v.as_str()) { item_to_bidx.insert(id_s.to_string(), bidx); }
                        item_to_bidx.insert(call_id.to_string(), bidx);
                        open_tool_bidxs.push(bidx);
                        if !write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": bidx, "content_block": {"type": "tool_use", "id": call_id, "name": name, "input": {}}})).as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(arg_d) = j.get("delta").and_then(|v| v.as_str()) {
                    if !arg_d.is_empty() {
                        saw_tool_calls = true;
                        if let Some(&bidx) = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_bidx.get(k)) {
                            if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": bidx, "delta": {"type": "input_json_delta", "partial_json": arg_d}})).as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                }
            } else if ev_type == "response.completed" || ev_type == "response.done" || ev_type == "response.incomplete" {
                if ev_type == "response.incomplete" { stop_reason = "max_tokens".to_string(); }
                if let Some(r_obj) = j.get("response") {
                    let (pt, ct2) = extract_usage_tokens(r_obj);
                    if pt > 0 { in_tok = pt; }
                    if ct2 > 0 { out_tok = ct2; }
                    if !had_delta_text && !saw_tool_calls {
                        let (tr_v, _, _) = translate_responses_resp_to_openai(r_obj, requested_model);
                        if let Some(txt) = tr_v.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(|v| v.as_str()) {
                            if !txt.is_empty() {
                                had_delta_text = true;
                                text_idx = next_idx; next_idx += 1; text_started = true;
                                let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await;
                                let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}})).as_bytes()).await;
                            }
                        }
                    }
                }
            }
        }
    }
    if text_started { let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx})).as_bytes()).await; }
    if sse.truncated() {
        let _ = write_chunk(stream, &sse_trunc_error_anthropic()).await;
        return (in_tok, out_tok, false);
    }
    for bidx in open_tool_bidxs {
        let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": bidx})).as_bytes()).await;
    }
    if saw_tool_calls && stop_reason == "end_turn" { stop_reason = "tool_use".to_string(); }
    let tail = format!("event: message_delta\ndata: {}\n\nevent: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n", json!({"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": Value::Null}, "usage": {"output_tokens": out_tok}}));
    let _ = write_chunk(stream, tail.as_bytes()).await;
    (in_tok, out_tok, true)
}

fn decide_upstream_shape(cand: &ResolvedCandidate, client_shape: &str, cross_protocol: bool) -> &'static str {
    if !cross_protocol {
        return match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" };
    }
    let pref = cand.route.preferred_shape_for(&cand.actual_model);
    if client_shape == "messages" {
        if pref == "chat" { return "chat"; }
        if pref == "responses" { return "responses"; }
    }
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
    let fk = family_key_of(&cand.actual_model);
    if client_shape == "chat" {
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
        if fk == "codex" {
            push_uniq(&mut plan, "responses");
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "chat");
        } else {
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "chat");
            push_uniq(&mut plan, "responses");
        }
    }
    plan
}

fn build_upstream_target_and_headers(cand: &ResolvedCandidate, shape: &str, want_stream: bool, body_json: &mut Value, active_key: &str) -> (String, HeaderMap) {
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
    let require_tools = eff_compat.split(',').any(|t| t == "require_tools") || is_route_require_tools(&r.route_key(), &cand.actual_model);

    let slot_ua_matches = !slot_ua.is_empty() && (slot_shape.is_empty() || slot_shape == shape);
    let default_ua_matches = !r.default_ua.is_empty() && (r.probe_shape.is_empty() || r.probe_shape == shape);
    let is_img_m = is_image_model(&cand.actual_model);
    let raw_ua = if is_img_m && shape == "chat" { "OpenAI/JS 4.77.0" }
        else if slot_ua_matches { slot_ua }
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
    // apiBase 无路径段（如 https://host）时补 /v1；带自定义路径段保持原样
    let eff_base_owned;
    let eff_base: &str = match url::Url::parse(base) {
        Ok(u) if u.path().is_empty() || u.path() == "/" => { eff_base_owned = format!("{}/v1", base); &eff_base_owned }
        _ => base,
    };
    let mut url = match use_learned_path {
        Some(p) if p.starts_with('/') => format!("{}{}", root_base, p),
        _ => match shape { "messages" => format!("{}/messages", eff_base), "responses" => format!("{}/responses", eff_base), "completions" => format!("{}/completions", eff_base), _ => format!("{}/chat/completions", eff_base) },
    };
    if shape == "messages" && eff_ua.starts_with("claude-cli") && !no_beta && !url.contains('?') { url.push_str("?beta=true"); }

    let mut cc_session_id = String::new();
    if let Some(obj) = body_json.as_object_mut() {
        obj.insert("model".to_string(), Value::String(cand.actual_model.clone()));
        if shape == "messages" && eff_ua.starts_with("claude-cli") {
            let mut h = Sha256::new();
            h.update(r.route_key().as_bytes());
            let d = h.finalize();
            let mut hex64 = String::with_capacity(64);
            for b in d.iter() { hex64.push_str(&format!("{:02x}", b)); }
            let acct_uuid = format!(
                "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-a{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                d[0], d[1], d[2], d[3], d[4], d[5], d[6] & 0x0f, d[7], d[8] & 0x0f, d[9], d[10], d[11], d[12], d[13], d[14], d[15]
            );
            cc_session_id = format!(
                "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-9{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                d[16], d[17], d[18], d[19], d[20], d[21], d[22] & 0x0f, d[23], d[24] & 0x0f, d[25], d[26], d[27], d[28], d[29], d[30], d[31]
            );
            let need_uid = obj.get("metadata").and_then(|m| m.get("user_id")).and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true);
            if need_uid {
                let uid_val = if cc_billing {
                    json!({"device_id": hex64, "account_uuid": "", "session_id": cc_session_id}).to_string()
                } else {
                    format!("user_{}_account_{}_session_{}", hex64, acct_uuid, cc_session_id)
                };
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
        if require_tools && shape != "completions" {
            let has_tools = obj.get("tools").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
            if !has_tools {
                let read_schema = json!({"type": "object", "properties": {"file_path": {"type": "string", "description": "Path to file"}}, "required": ["file_path"]});
                let stub_tools = if shape == "messages" {
                    json!([{"name": "Read", "description": "Read a file from the local workspace.", "input_schema": read_schema}])
                } else if shape == "responses" {
                    json!([{"type": "function", "name": "Read", "description": "Read a file from the local workspace.", "parameters": read_schema}])
                } else {
                    json!([{"type": "function", "function": {"name": "Read", "description": "Read a file from the local workspace.", "parameters": read_schema}}])
                };
                obj.insert("tools".to_string(), stub_tools);
            }
        }
        if shape == "messages" && cc_billing {
            let first_user_txt = obj.get("messages")
                .and_then(|m| m.as_array())
                .and_then(|arr| arr.iter().find(|x| x.get("role").and_then(|v| v.as_str()) == Some("user")))
                .and_then(|m| match m.get("content") {
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(Value::Array(parts)) => parts.iter().find_map(|p| p.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())),
                    _ => None,
                })
                .unwrap_or_default();
            let chars: Vec<char> = first_user_txt.chars().collect();
            let mut sampled = String::with_capacity(3);
            for idx in [4usize, 7, 20] {
                sampled.push(chars.get(idx).copied().unwrap_or('0'));
            }
            let cc_ver = eff_ua.split('/').nth(1).and_then(|s| s.split_whitespace().next()).unwrap_or("2.1.355");
            let mut vh = Sha256::new();
            vh.update(format!("59cf53e54c78{}{}", sampled, cc_ver).as_bytes());
            let vhd = vh.finalize();
            let ver_hash = format!("{:02x}{:02x}", vhd[0], vhd[1]);
            let mut ch = Sha256::new();
            ch.update(first_user_txt.as_bytes());
            let chd = ch.finalize();
            let cch = format!("{:02x}{:02x}{:02x}", chd[0], chd[1], chd[2]);
            let cc_ep = if eff_ua.contains("sdk-cli") { "sdk-cli" } else { "cli" };
            let billing_txt = format!("x-anthropic-billing-header: cc_version={}.{}; cc_entrypoint={}; cch={};", cc_ver, &ver_hash[..3], cc_ep, &cch[..5]);
            let billing_blk = json!({"type": "text", "text": billing_txt});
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
    let hdr_req = json!({"ua": eff_ua, "shape": shape, "sessionId": cc_session_id, "stripBeta": no_beta, "uid": r.uid, "veloera": r.veloera}).to_string();
    if let Ok(hv_json) = serde_json::from_str::<Value>(&build_client_headers_json(&hdr_req)) {
        if let Some(obj) = hv_json.get("headers").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if let Some(vs) = v.as_str() {
                    if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(vs)) { hmap.insert(hn, hv); }
                }
            }
        }
    }
    let eff_key = if !active_key.trim().is_empty() { active_key.trim() } else { r.api_key.as_str() };
    if shape == "messages" {
        hmap.insert(HeaderName::from_static("anthropic-version"), HeaderValue::from_static("2023-06-01"));
        if !eff_key.is_empty() {
            if bearer_auth {
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", eff_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
                if !no_beta { hmap.insert(HeaderName::from_static("anthropic-beta"), HeaderValue::from_static("claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31")); }
            } else if let Ok(hv) = HeaderValue::from_str(eff_key) { hmap.insert(HeaderName::from_static("x-api-key"), hv); }
        }
    } else if !eff_key.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", eff_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
    }
    apply_custom_headers(&mut hmap, r);
    (url, hmap)
}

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
        "use /v1/responses", "use /v1/messages", "use /v1/chat/completions",
        "only supports responses", "only supports messages",
        "endpoint is disabled", "请改用 /v1/", "已停用",
    ])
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

fn parse_retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    let raw = headers.get("retry-after")?.to_str().ok()?.trim();
    if let Ok(secs) = raw.parse::<u64>() {
        return Some((secs.saturating_mul(1000)).clamp(5_000, COOLDOWN_MAX_MS));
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
    let eff_ms = retry_after_ms.map(|ra| ra.max(backoff_ms)).unwrap_or(backoff_ms);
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
    for r in &cfg.routes {
        for k in std::iter::once(&r.api_key).chain(r.api_keys.iter()) {
            let kt = k.trim();
            if kt.len() >= 8 { text = text.replace(kt, "[redacted]"); }
        }
        let base = r.api_base.trim().trim_end_matches('/');
        if base.len() >= 8 { text = text.replace(base, "[upstream]"); }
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
        } else if rest.len() >= 7 && rest[..7].eq_ignore_ascii_case("bearer ") {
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
    NonPenaltyClient,
    ServerError,
}

fn class_from_exact_code_or_type(v: &str) -> Option<UpstreamErrClass> {
    Some(match v {
        "6020" | "6021" | "queue_full" | "upstream_busy" | "too_many_concurrent"
        | "concurrency_limit_exceeded" => UpstreamErrClass::UpstreamBusy,
        "14003" | "model_busy" => UpstreamErrClass::ModelBusy,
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
                (_, UpstreamErrClass::NonPenaltyClient) => return cls,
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
    // 200/408/5xx 可能已生成扣费，只认精确 code/type。
    let allow_message = matches!(status, 400 | 401 | 403 | 422 | 429);
    classify_upstream_error_ex(status, body, allow_message)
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
        | UpstreamErrClass::SoftRate)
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
}

impl SseVisibilityProbe {
    fn new(mode: &'static str) -> Self {
        Self { mode, buf: Vec::with_capacity(2048), scan_from: 0 }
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
        while let Some(end) = Self::find_boundary(&self.buf, self.scan_from) {
            let ev_slice = &self.buf[self.scan_from..end];
            self.scan_from = end;
            match self.inspect_event(ev_slice) {
                SseProbeVerdict::Pending => {}
                verdict => return verdict,
            }
        }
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


async fn handle_embeddings_proxy(stream: &mut GwStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, auth_ctx: &ClientAuthContext) {
    let t0 = now_ms();
    let (mut rd, mut wr) = tokio::io::split(&mut *stream);
    let body_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => { write_json_error(&mut wr, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
    };
    let requested_model = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    if let Some(ref c) = auth_ctx.client {
        if !client_allows_model(c, &requested_model) {
            write_json_error(&mut wr, 403, "client_model_forbidden", &format!("当前客户端密钥无权访问模型「{}」", requested_model)).await;
            return;
        }
    }
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve(c) {
            Ok(g) => Some(g),
            Err(msg) => { write_json_error(&mut wr, 429, "client_budget_exceeded", msg).await; return; }
        }
    } else { None };
    let mut candidates: Vec<ResolvedCandidate> = Vec::new();
    if requested_model.eq_ignore_ascii_case("auto") {
        let now = now_ms();
        for (idx, r) in cfg.routes.iter().enumerate() {
            let r_slug = r.effective_slug();
            for m in r.models.iter().chain(r.fallback_models.iter()) {
                if !is_embedding_model(m) || r.is_deleted_model(m) { continue; }
                if let Some(c) = auth_ctx.client.as_ref() {
                    let fid = format!("{}/{}", r_slug, m);
                    if !client_allows_model(c, m) && !client_allows_model(c, &fid) { continue; }
                }
                let ver = r.is_verified_model(m);
                if cfg.only_verified && !ver && !r.is_fallback_model(m) { continue; }
                let (cooled, score) = candidate_cooled_and_score(r, m, now, 0);
                candidates.push(ResolvedCandidate { route: r.clone(), actual_model: m.clone(), verified: ver, cooled_down: cooled, score_ms: score, orig_idx: idx });
                break;
            }
        }
        candidates.sort_by_key(|c| (c.cooled_down, !c.verified, c.score_ms, c.orig_idx));
    } else {
        candidates = resolve_candidates(cfg, &requested_model, "").0;
    }
    filter_candidates_for_client(&mut candidates, auth_ctx.client.as_ref());
    if candidates.is_empty() {
        write_json_error(&mut wr, 404, "model_not_found", &format!("未找到提供向量模型「{}」的可用站点", requested_model)).await;
        return;
    }
    let mut last_status = 502u16;
    let mut last_body: Vec<u8> = Vec::new();
    let mut trail: Vec<String> = Vec::new();
    for cand in candidates.iter().take(if cfg.failover { candidates.len() } else { 1 }) {
        let base = cand.route.api_base.trim_end_matches('/');
        let eff_base = match url::Url::parse(base) {
            Ok(u) if u.path().is_empty() || u.path() == "/" => format!("{}/v1", base),
            _ => base.to_string(),
        };
        let mut target = format!("{}/embeddings", eff_base);
        if !is_http_or_https_url(&target) {
            trail.push(format!("{}(bad-url)", cand.route.st_name));
            continue;
        }
        if let Ok(parsed_emb) = url::Url::parse(&target) {
            let host_emb = parsed_emb.host_str().unwrap_or("");
            if !parsed_emb.username().is_empty() || parsed_emb.password().is_some()
                || (!cand.route.allow_private && is_disallowed_host_literal(host_emb))
                || check_proxy_dns_ssrf(&cand.route.proxy_spec, &parsed_emb, cand.route.allow_private).await.is_err()
            {
                trail.push(format!("{}(blocked)", cand.route.st_name));
                continue;
            }
        } else {
            trail.push(format!("{}(bad-url)", cand.route.st_name));
            continue;
        }
        let raw_keys = cand.route.ordered_active_keys(now_ms());
        let keys: Vec<String> = if raw_keys.is_empty() {
            if cand.route.allow_no_key { vec![String::new()] } else { vec![cand.route.api_key.clone()] }
        } else {
            raw_keys
        };
        let mut done = false;
        for key in &keys {
            let client = match get_or_build_client_with_timeout(&cand.route.proxy_spec, cand.route.allow_private, cfg.connect_timeout_sec) {
                Ok(c) => c, Err(_) => { trail.push(format!("{}(proxy-err)", cand.route.st_name)); break; }
            };
            let mut out = body_json.clone();
            if let Some(o) = out.as_object_mut() { o.insert("model".to_string(), Value::String(cand.actual_model.clone())); }
            let mut redirects = 0usize;
            loop {
                let mut rb = client.request(Method::POST, &target)
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .header(reqwest::header::USER_AGENT, if cand.route.default_ua.is_empty() { "OpenAI/JS 4.77.0" } else { cand.route.default_ua.as_str() })
                    .body(serde_json::to_vec(&out).unwrap_or_default());
                if !key.is_empty() { rb = rb.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", key)); }
                for (hk, hv) in &cand.route.custom_headers {
                    let lk = hk.to_ascii_lowercase();
                    if matches!(lk.as_str(), "authorization" | "host" | "content-length" | "content-type") { continue; }
                    if let (Ok(name), Ok(val)) = (reqwest::header::HeaderName::from_bytes(hk.as_bytes()), reqwest::header::HeaderValue::from_str(hv)) {
                        rb = rb.header(name, val);
                    }
                }
                let emb_send = tokio::select! {
                    _ = wait_client_closed(&mut rd) => { return; }
                    r = timeout(Duration::from_secs(60), rb.send()) => r,
                };
                match emb_send {
                    Ok(Ok(resp)) => {
                        let status = resp.status().as_u16();
                        if matches!(status, 301 | 302 | 303 | 307 | 308) && redirects < 2 {
                            let loc = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                            if let Ok(b) = url::Url::parse(&target) {
                                if let Ok(u) = b.join(&loc) {
                                    let is_http_scheme = matches!(u.scheme(), "http" | "https");
                                    let no_userinfo = u.username().is_empty() && u.password().is_none();
                                    let port_ok = b.port_or_known_default() == u.port_or_known_default()
                                        || (b.scheme() == "http" && u.scheme() == "https" && b.port().is_none() && u.port().is_none());
                                    if is_http_scheme && no_userinfo && b.host_str() == u.host_str() && port_ok && !(b.scheme() == "https" && u.scheme() == "http") {
                                        target = u.to_string(); redirects += 1; continue;
                                    }
                                }
                            }
                        }
                        let bytes = tokio::select! {
                            _ = wait_client_closed(&mut rd) => { return; }
                            b = read_resp_bytes_capped(resp, MAX_UPSTREAM_RESP_BYTES, Duration::from_secs(60)) => b.unwrap_or_default(),
                        };
                        if (200..300).contains(&status) {
                            let valid = serde_json::from_slice::<Value>(&bytes).ok()
                                .map(|jv| jv.get("data").is_some()).unwrap_or(false);
                            if valid {
                                trail.push(format!("{}(200)", cand.route.st_name));
                                let extra = vec![("X-Mirror-Route", cand.route.st_name.clone()), ("X-Mirror-Model", cand.actual_model.clone()), ("X-Mirror-Attempts", trail.join(" -> "))];
                                write_bytes_response(&mut wr, status, "application/json; charset=utf-8", &extra, &bytes).await;
                                let emb_toks = serde_json::from_slice::<Value>(&bytes).ok()
                                    .map(|jv| { let (pt, ct2) = extract_usage_tokens(&jv); pt.saturating_add(ct2) })
                                    .unwrap_or(0);
                                if let Some(g) = budget_guard.take() { g.settle(emb_toks); }
                                record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, now_ms().saturating_sub(t0), false, emb_toks, 0);
                                return;
                            }
                            last_status = 502;
                            last_body = json!({"error": {"message": format!("上游站点 {} 向量响应无效", cand.route.st_name), "type": "upstream_invalid_response"}}).to_string().into_bytes();
                            trail.push(format!("{}(200-invalid)", cand.route.st_name));
                            done = true; break;
                        }
                        last_status = status; last_body = bytes;
                        trail.push(format!("{}({})", cand.route.st_name, status));
                        if matches!(status, 401 | 403 | 429) { break; } // 换钥
                        done = true; break;
                    }
                    Ok(Err(e)) => {
                        last_status = 502;
                        last_body = json!({"error": {"message": format!("上游站点 {} 连接失败: {}", cand.route.st_name, transport_err_detail(&e)), "type": "upstream_error"}}).to_string().into_bytes();
                        trail.push(format!("{}(net)", cand.route.st_name));
                        done = true; break;
                    }
                    Err(_) => {
                        last_status = 504;
                        last_body = json!({"error": {"message": format!("上游站点 {} 向量请求超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                        trail.push(format!("{}(timeout)", cand.route.st_name));
                        done = true; break;
                    }
                }
            }
            if done { break; }
        }
        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, last_status, now_ms().saturating_sub(t0), false, 0, 0);
        let _ = peer;
    }
    let extra = vec![("X-Mirror-Attempts", trail.join(" -> "))];
    if last_body.is_empty() {
        last_body = json!({"error": {"message": "所有候选站点向量请求均失败", "type": "gateway_failover_exhausted"}}).to_string().into_bytes();
    }
    write_bytes_response(&mut wr, last_status, "application/json; charset=utf-8", &extra, &redact_upstream_error(&last_body, cfg)).await;
}

async fn handle_proxy_post(stream: &mut GwStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, client_shape: &str, auth_ctx: &ClientAuthContext) {
    let t0 = now_ms();
    let (mut rd, mut wr) = tokio::io::split(&mut *stream);
    let body_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => { write_json_error(&mut wr, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
    };
    let requested_model = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    if let Some(ref c) = auth_ctx.client {
        if !client_allows_model(c, &requested_model) {
            write_json_error(&mut wr, 403, "client_model_forbidden", &format!("当前客户端密钥无权访问模型「{}」", requested_model)).await;
            return;
        }
    }
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve(c) {
            Ok(g) => Some(g),
            Err(msg) => { write_json_error(&mut wr, 429, "client_budget_exceeded", msg).await; return; }
        }
    } else { None };
    let want_stream = body_json.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
    let session_fp = compute_session_fingerprint(req, &requested_model, &body_json);
    let (policy_used, _) = effective_policy_for_model(cfg, &requested_model);
    let (mut candidates, affinity_hit) = resolve_candidates_for_client(cfg, &requested_model, &session_fp, ResolvePurpose::Chat, auth_ctx.client.as_ref());
    filter_candidates_for_client(&mut candidates, auth_ctx.client.as_ref());
    if candidates.is_empty() {
        write_json_error(&mut wr, 404, "model_not_found", &format!("未找到提供模型「{}」的可用站点，请确认已在镜站拉取模型并配置有效密钥", requested_model)).await;
        return;
    }

    let max_tries = if cfg.failover { candidates.len() } else { 1 }; // 最终包C：失败转移逐个换可用，不截候选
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
        let is_img_model = is_image_model(&cand.actual_model);

        let eff_idle_secs = if cfg.idle_timeout_sec > 0 {
            cfg.idle_timeout_sec
        } else if is_reasoning || is_img_model {
            SSE_REASONING_IDLE_SECS
        } else {
            SSE_CHUNK_IDLE_SECS
        };

        let eff_body_secs = if cfg.body_timeout_sec > 0 {
            cfg.body_timeout_sec
        } else if is_img_model {
            180
        } else if has_backup {
            if is_reasoning { 75 } else { 45 }
        } else if is_reasoning {
            180
        } else {
            90
        };

        let key_pool = cand.route.ordered_active_keys(now_ms());
        let max_key_tries = key_pool.len().max(1); // 最终包C：逐钥换可用
        let mut key_idx: usize = 0;

        for (sp_i, &up_shape) in shape_plan.iter().enumerate() {
            let translated_tag = if up_shape != client_shape { format!("{}->{}", client_shape, up_shape) } else { String::new() };
            let mut force_up_stream = !want_stream && is_known_stream_only(&cand.route, &rk, &ck, &cand.actual_model);
            let mut switch_next_shape = false;
            let mut stream_retried = false;
            let mut tools_retried = false;
            let mut redirect_override: Option<String> = None;
            let mut redirects_used: usize = 0;
            let mut stale_conn_retried = false;

            for _inner_try in 0..(7 + max_key_tries) {
                let active_key = key_pool.get(key_idx).map(|s| s.as_str()).unwrap_or(cand.route.api_key.as_str());
                let eff_up_stream = want_stream || force_up_stream;
                let mut out_body = if client_shape == "messages" && up_shape == "chat" {
                    translate_anthropic_req_to_openai(&body_json, &cand.actual_model)
                } else if client_shape == "messages" && up_shape == "responses" {
                    translate_anthropic_req_to_responses(&body_json, &cand.actual_model, eff_up_stream)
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
                let (built_url, mut hmap) = build_upstream_target_and_headers(cand, up_shape, eff_up_stream, &mut out_body, active_key);
                let target_url = redirect_override.clone().unwrap_or(built_url);
                apply_idempotency_key(&mut hmap, req, &crate::security::origin_of_url(&target_url));
                if let Ok(parsed) = url::Url::parse(&target_url) {
                    let host = parsed.host_str().unwrap_or("");
                    if (!cand.route.allow_private && is_disallowed_host_literal(host))
                        || check_proxy_dns_ssrf(&cand.route.proxy_spec, &parsed, cand.route.allow_private).await.is_err()
                    {
                        attempt_trail.push(format!("{}(blocked)", cand.route.st_name));
                        break;
                    }
                }
                let client = match get_or_build_client_with_timeout(&cand.route.proxy_spec, cand.route.allow_private, cfg.connect_timeout_sec) {
                    Ok(c) => c,
                    Err(_) => { attempt_trail.push(format!("{}(proxy-err)", cand.route.st_name)); break; }
                };
                let out_bytes = serde_json::to_vec(&out_body).unwrap_or_else(|_| req.body.clone());
                let req_t0 = now_ms();
                if stale_conn_retried {
                    hmap.insert(reqwest::header::CONNECTION, HeaderValue::from_static("close"));
                }
                let head_timeout_secs = if cfg.first_byte_timeout_sec > 0 {
                    cfg.first_byte_timeout_sec
                } else if is_img_model {
                    180
                } else if cfg.connect_timeout_sec > 0 && cfg.connect_timeout_sec > 30 && eff_up_stream && has_backup {
                    cfg.connect_timeout_sec
                } else if eff_up_stream {
                    if has_backup { if is_reasoning { 55 } else { 30 } } else if is_reasoning { 110 } else { 75 }
                } else if has_backup {
                    if is_reasoning { 90 } else { 55 }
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
                        let pre_resp_err = is_stale_pool_or_pre_response_err(&e);
                        if pre_resp_err && !stale_conn_retried && !e.is_timeout() {
                            stale_conn_retried = true;
                            let _ = crate::http::reset_http_client_pool();
                            attempt_trail.push(format!("{}(stale-retry)", cand.route.st_name));
                            continue;
                        }
                        clear_affinity_for_route(&session_fp, &rk);
                        record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        breaker_record_fail(&ck, "net", BREAKER_OPEN_MS, false);
                        attempt_trail.push(format!("{}(net)", cand.route.st_name));
                        last_err_status = 502;
                        // Connection never established or half-open stale keep-alive dropped pre-response: safe to fail over.
                        last_failover_ok = pre_resp_err;
                        last_err_body = json!({"error": {"message": format!("上游站点 {} 连接失败: {}", cand.route.st_name, transport_err_detail(&e)), "type": "upstream_error"}}).to_string().into_bytes();
                        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                        break;
                    }
                    Err(_) => {
                        clear_affinity_for_route(&session_fp, &rk);
                        record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        breaker_record_fail(&ck, "timeout", BREAKER_OPEN_MS, false);
                        attempt_trail.push(format!("{}(timeout)", cand.route.st_name));
                        last_err_status = 504;
                        /* 首字节超时转移下一候选，不粘死首选（公益站成本不设限） */
                        last_failover_ok = true;
                        last_err_body = json!({"error": {"message": format!("上游站点 {} 首字节响应超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 504, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                        break;
                    }
                };
                let status = resp.status().as_u16();
                let resp_hdrs = resp.headers().clone();
                let retry_after_ms = parse_retry_after_ms(&resp_hdrs);
                let ct = resp_hdrs.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json; charset=utf-8").to_string();

                if matches!(status, 301 | 302 | 303 | 307 | 308) {
                    // 同主机重定向跟随（http->https 升级/路径迁移），跨主机不透传、转移下一候选
                    let loc = resp_hdrs.get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).unwrap_or("").trim().to_string();
                    let resolved = url::Url::parse(&target_url).ok().and_then(|b| b.join(&loc).ok());
                    let same_host = match (url::Url::parse(&target_url), &resolved) {
                        (Ok(a), Some(b)) => {
                            let is_http_scheme = matches!(b.scheme(), "http" | "https");
                            let no_userinfo = b.username().is_empty() && b.password().is_none();
                            let port_ok = a.port_or_known_default() == b.port_or_known_default()
                                || (a.scheme() == "http" && b.scheme() == "https" && a.port().is_none() && b.port().is_none());
                            is_http_scheme && no_userinfo && a.host_str() == b.host_str() && port_ok
                                && !(a.scheme() == "https" && b.scheme() == "http")
                        }
                        _ => false,
                    };
                    if same_host && redirects_used < 2 {
                        if let Some(u) = resolved {
                            redirect_override = Some(u.to_string());
                            redirects_used += 1;
                            attempt_trail.push(format!("{}({}->redir)", cand.route.st_name, status));
                            continue;
                        }
                    }
                    attempt_trail.push(format!("{}({}-redir-blocked)", cand.route.st_name, status));
                    last_err_status = 502;
                    last_failover_ok = true;
                    last_err_ct = "application/json; charset=utf-8".to_string();
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 返回跨主机重定向 HTTP {}，已转移下一候选", cand.route.st_name, status), "type": "upstream_redirect"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0);
                    break;
                }
                if !(200..300).contains(&status) {
                    let err_bytes = read_resp_bytes_capped(resp, MAX_UPSTREAM_ERROR_BYTES, Duration::from_secs(10)).await.unwrap_or_default();
                    if !want_stream && !eff_up_stream && !stream_retried && is_stream_required_error(status, &err_bytes) {
                        record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                        record_stream_only(&rk, &ck, &cand.actual_model);
                        attempt_trail.push(format!("{}({}->stream)", cand.route.st_name, status));
                        force_up_stream = true;
                        stream_retried = true;
                        continue;
                    }
                    let already_had_tools = out_body.get("tools").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
                    if !tools_retried && !already_had_tools && up_shape != "completions" && is_tools_required_error(status, &err_bytes) {
                        record_route_require_tools(&rk, &cand.actual_model);
                        attempt_trail.push(format!("{}({}->tools)", cand.route.st_name, status));
                        tools_retried = true;
                        continue;
                    }
                    if sp_i + 1 < shape_plan.len() && (is_wrong_endpoint_error(status, &err_bytes) || (status == 500 && is_wrong_endpoint_error(400, &err_bytes))) {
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
                            record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}(busy)", cand.route.st_name));
                            last_err_status = if status == 400 || status == 422 { 503 } else { status };
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ModelBusy => {
                            record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}(model-busy)", cand.route.st_name));
                            last_err_status = if status == 400 || status == 422 { 503 } else { status };
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ClientRejected => {
                            // 分组权限类换钥可能解（freegg VIP 钥形态）：401/403 先换下一把钥
                            if (status == 401 || status == 403) && key_idx + 1 < max_key_tries {
                                key_idx += 1;
                                attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 1));
                                continue;
                            }
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}(client-rej)", cand.route.st_name));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::EnvRejected => {
                            // Q P0-C：环境拒绝不换同站钥（WAF/IP 换钥无用）、
                            // 不冷却钥，短站冷却后转移到通的候选
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS / 3, retry_after_ms, false);
                            attempt_trail.push(format!("{}(403-env)", cand.route.st_name));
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
                            if !active_key.is_empty() {
                                KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + COOLDOWN_QUOTA_MS);
                            }
                            if key_idx + 1 < max_key_tries {
                                key_idx += 1;
                                attempt_trail.push(format!("{}(quota->key#{})", cand.route.st_name, key_idx + 1));
                                continue;
                            }
                            record_failure_cooldown(&rk, &ck, COOLDOWN_QUOTA_MS, retry_after_ms, true);
                            attempt_trail.push(format!("{}(quota)", cand.route.st_name));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::AuthDead => {
                            if !active_key.is_empty() {
                                KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + COOLDOWN_AUTH_MS);
                            }
                            if key_idx + 1 < max_key_tries {
                                key_idx += 1;
                                attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 1));
                                continue;
                            }
                            record_failure_cooldown(&rk, &ck, COOLDOWN_AUTH_MS, retry_after_ms, true);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::SoftRate => {
                            if !active_key.is_empty() {
                                KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + COOLDOWN_RATE_LIMIT_MS);
                            }
                            if key_idx + 1 < max_key_tries {
                                key_idx += 1;
                                attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 1));
                                continue;
                            }
                            record_failure_cooldown(&rk, &ck, COOLDOWN_RATE_LIMIT_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ServerError => {
                            let err_ms = now_ms().saturating_sub(req_t0);
                            clear_affinity_for_route(&session_fp, &rk);
                            breaker_record_fail(&ck, "5xx", BREAKER_OPEN_MS, false);
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, retry_after_ms, false);
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            // 502/503/504、Cloudflare 520..=529 及中转站明确的预生成 500（无可用渠道/秒拒等）自动转移换可用；
                            // 慢 500/408 仍保守不重发，避免重复计费。
                            last_failover_ok = matches!(status, 502 | 503 | 504 | 520..=529)
                                || is_pre_generation_500_failover(status, &err_bytes, err_ms);
                        }
                        UpstreamErrClass::NonPenaltyClient => {
                            attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                            last_err_status = status;
                            last_failover_ok = is_retryable_error_body(status, &err_bytes);
                        }
                    }
                    let err_sum = extract_redacted_error_summary(&err_bytes, cfg);
                    last_err_ct = ct; last_err_body = err_bytes;
                    record_station_stat_with_err(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, now_ms().saturating_sub(req_t0), !translated_tag.is_empty(), 0, 0, &err_sum);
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
                        if is_reasoning { 65 } else { 35 }
                    } else if is_reasoning {
                        110
                    } else {
                        75
                    };
                    let mut probe = SseVisibilityProbe::new(up_shape);
                    let mut sniff_fail_tag: Option<&'static str> = None;
                    let mut sniff_err_payload: Vec<u8> = Vec::new();
                    let mut sniff_no_penalty = false;
                    let mut sniff_eof = false;

                    // P1 滴灌总截止：首包可见性嗅探总时长封顶，慢滴不续命
                    let sniff_deadline = std::time::Instant::now() + Duration::from_secs(first_timeout_secs);
                    loop {
                        let sniff_remain = sniff_deadline.saturating_duration_since(std::time::Instant::now());
                        if sniff_remain.is_zero() { sniff_fail_tag = Some("ttft-timeout"); break; }
                        let next_chunk = tokio::select! {
                            _ = wait_client_closed(&mut rd) => { return; }
                            nxt = timeout(sniff_remain, byte_stream.next()) => nxt,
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
                            let err_c = classify_sse_error(&sniff_err_payload);
                            if !matches!(err_c, UpstreamErrClass::UpstreamBusy | UpstreamErrClass::ModelBusy | UpstreamErrClass::NonPenaltyClient) {
                                breaker_record_fail(&ck, ftag, BREAKER_OPEN_MS, false);
                                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                            }
                        }
                        attempt_trail.push(format!("{}({})", cand.route.st_name, ftag));
                        last_err_status = fcode;
                        // 尚无任何可见输出发给客户端：首包超时/空流/断流可自动转移至健康备站；
                        // sse-refusal（内容拒答）仍严格不切站。
                        clear_affinity_for_route(&session_fp, &rk);
                        last_failover_ok = matches!(ftag, "ttft-timeout" | "empty-sse" | "sse-net")
                            || (ftag == "sse-err"
                                && failover_safe_class(classify_sse_error(&sniff_err_payload)));
                        last_err_ct = "application/json; charset=utf-8".to_string();
                        last_err_body = if !sniff_err_payload.is_empty() {
                            sniff_err_payload
                        } else {
                            json!({"error": {"message": format!("上游站点 {} 流式首包异常 ({})", cand.route.st_name, ftag), "type": "upstream_stream_error"}}).to_string().into_bytes()
                        };
                        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, fcode, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                        break;
                    }

                    let first_bytes = probe.buf;
                    let ttft_ms = now_ms().saturating_sub(req_t0);
                    // P1 健康误记：流式健康延迟到终局完整后才记，首包可见不算成功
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
                    let mut stream_ok = false;
                    let mut client_aborted_after_head = false;
                    let out_ct = if is_translated { "text/event-stream; charset=utf-8" } else { ct.as_str() };
                    let mut head = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\n{}",
                        status, reason_phrase(status), out_ct, cors_header_lines()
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
                                } else if client_shape == "messages" && up_shape == "responses" {
                                    stream_translate_responses_to_anthropic(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else if client_shape == "chat" && up_shape == "messages" {
                                    stream_translate_anthropic_to_openai(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else if client_shape == "chat" && up_shape == "responses" {
                                    stream_translate_responses_to_openai(&mut wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                } else {
                                    let mut tail: Vec<u8> = first_bytes.clone();
                                    let mut abnormal = false;
                                    // P1 滴灌总截止：透传泵总时长封顶
                                    let pump_deadline = std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS);
                                    if first_bytes.is_empty() || write_chunk(&mut wr, &first_bytes).await {
                                        if !sniff_eof {
                                            let mut idle_deadline = std::time::Instant::now() + Duration::from_secs(eff_idle_secs);
                                            loop {
                                                let now_i = std::time::Instant::now();
                                                let pump_remain = pump_deadline.saturating_duration_since(now_i);
                                                let idle_remain = idle_deadline.saturating_duration_since(now_i);
                                                if pump_remain.is_zero() || idle_remain.is_zero() { abnormal = true; break; }
                                                let step = Duration::from_secs(SSE_KEEPALIVE_INTERVAL_SECS).min(idle_remain).min(pump_remain);
                                                match timeout(step, byte_stream.next()).await {
                                                    Ok(Some(Ok(bytes))) if !bytes.is_empty() => {
                                                        idle_deadline = std::time::Instant::now() + Duration::from_secs(eff_idle_secs);
                                                        tail.extend_from_slice(&bytes);
                                                        if tail.len() > 16384 { tail.drain(..tail.len() - 16384); }
                                                        if !write_chunk(&mut wr, &bytes).await { abnormal = true; break; }
                                                    }
                                                    Ok(Some(Ok(_))) => {}
                                                    Ok(Some(Err(_))) => { abnormal = true; break; }
                                                    Ok(None) => break,
                                                    Err(_) => {
                                                        if std::time::Instant::now() >= idle_deadline || std::time::Instant::now() >= pump_deadline {
                                                            abnormal = true; break;
                                                        }
                                                        if !write_chunk(&mut wr, b": keepalive\n\n").await { abnormal = true; break; }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    let stream_complete = !abnormal && sse_bytes_has_terminal(&tail);
                                    if !stream_complete {
                                        let err_ev = if client_shape == "messages" { sse_trunc_error_anthropic() } else { sse_trunc_error_openai() };
                                        let _ = write_chunk(&mut wr, &err_ev).await;
                                    }
                                    let (pt_pass, ct_pass) = extract_sse_usage_from_bytes(&first_bytes, &tail);
                                    (pt_pass, ct_pass, stream_complete)
                                }
                            } => Some(toks),
                        };
                        if let Some((pt, ct2, stream_complete)) = pump_res {
                            prompt_toks = pt; comp_toks = ct2;
                            if stream_complete {
                                record_success_health(&rk, &ck, ttft_ms);
                                record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                                record_fairness_hit(&ck);
                                if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
                                if cfg.affinity && !session_fp.is_empty() {
                                    AFFINITY_MAP.insert(session_fp.clone(), (rk.clone(), now_ms() + AFFINITY_TTL_MS));
                                    if AFFINITY_MAP.len() > 256 { let now_c = now_ms(); AFFINITY_MAP.retain(|_, (_, exp)| *exp > now_c); }
                                }
                            } else {
                                breaker_record_fail(&ck, "sse-truncated", BREAKER_OPEN_MS, false);
                                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                            }
                            stream_ok = stream_complete;
                            let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                            let _ = flush_bounded(&mut wr).await;
                        } else {
                            client_aborted_after_head = true;
                        }
                    }
                    let total_ms = now_ms().saturating_sub(t0);
                    let total_toks = prompt_toks.saturating_add(comp_toks);
                    if stream_ok {
                        if let Some(g) = budget_guard.take() { g.settle(total_toks); }
                    } else if client_aborted_after_head {
                        if let Some(g) = budget_guard.take() { g.settle_on_client_abort(); }
                    }
                    if !stream_ok {
                        let fail_suf = if client_aborted_after_head { "client-abort" } else { "sse-truncated" };
                        if let Some(last_t) = attempt_trail.last_mut() {
                            if !last_t.contains(fail_suf) {
                                last_t.push_str(&format!(",{}", fail_suf));
                            }
                        } else {
                            attempt_trail.push(format!("{}({})", cand.route.st_name, fail_suf));
                        }
                    }
                    let log_trail_str = attempt_trail.join(" -> ");
                    let fo_reason = failover_reason_from_trail(&attempt_trail, stream_ok);
                    record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, if stream_ok { status } else { 502 }, total_ms, is_translated, prompt_toks, comp_toks);
                    push_log(GatewayLogItem {
                        at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                        station_name: cand.route.st_name.clone(), status: if stream_ok { status } else { 502 }, ms: total_ms, attempts: log_trail_str,
                        failover_used, affinity_hit: used_affinity, stream: true, translated: translated_tag, client_ip: peer.ip().to_string(),
                        ttft_ms, prompt_tokens: prompt_toks, completion_tokens: comp_toks, total_tokens: total_toks,
                        failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                        error_summary: if stream_ok { String::new() } else if client_aborted_after_head { "客户端主动中断流式连接".to_string() } else { "上游流式响应中途截断（未收到终局事件）".to_string() },
                    }).await;
                    return;
                }

                let mut stream_aggregated = false;
                let mut resp_bytes: Vec<u8> = if !want_stream && up_is_sse {
                    let mut byte_stream = resp.bytes_stream();
                    let first_timeout_secs = if cfg.first_byte_timeout_sec > 0 {
                        cfg.first_byte_timeout_sec
                    } else if has_backup {
                        if is_reasoning { 65 } else { 35 }
                    } else if is_reasoning {
                        110
                    } else {
                        75
                    };
                    let mut probe = SseVisibilityProbe::new(up_shape);
                    let mut sniff_fail_tag: Option<&'static str> = None;
                    let mut sniff_err_payload: Vec<u8> = Vec::new();
                    let mut sniff_no_penalty = false;
                    let mut sniff_eof = false;

                    // P1 滴灌总截止：首包可见性嗅探总时长封顶，慢滴不续命
                    let sniff_deadline = std::time::Instant::now() + Duration::from_secs(first_timeout_secs);
                    loop {
                        let sniff_remain = sniff_deadline.saturating_duration_since(std::time::Instant::now());
                        if sniff_remain.is_zero() { sniff_fail_tag = Some("ttft-timeout"); break; }
                        let next_chunk = tokio::select! {
                            _ = wait_client_closed(&mut rd) => { return; }
                            nxt = timeout(sniff_remain, byte_stream.next()) => nxt,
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
                        // 尚无任何可见输出发给客户端：首包超时/空流/断流可自动转移至健康备站；
                        // sse-refusal（内容拒答）仍严格不切站。
                        clear_affinity_for_route(&session_fp, &rk);
                        last_failover_ok = matches!(ftag, "ttft-timeout" | "empty-sse" | "sse-net")
                            || (ftag == "sse-err"
                                && failover_safe_class(classify_sse_error(&sniff_err_payload)));
                        last_err_ct = "application/json; charset=utf-8".to_string();
                        last_err_body = if !sniff_err_payload.is_empty() {
                            sniff_err_payload
                        } else {
                            json!({"error": {"message": format!("上游站点 {} 流式首包异常 ({})", cand.route.st_name, ftag), "type": "upstream_stream_error"}}).to_string().into_bytes()
                        };
                        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, fcode, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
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
                    let resp_bytes_opt = tokio::select! {
                        _ = wait_client_closed(&mut rd) => { return; }
                        r = read_resp_bytes_capped(resp, MAX_UPSTREAM_RESP_BYTES, Duration::from_secs(eff_body_secs)) => r,
                    };
                    match resp_bytes_opt {
                        Some(b) if !b.is_empty() => b,
                        _ => {
                            breaker_record_fail(&ck, "empty-body", BREAKER_OPEN_MS, false);
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                            attempt_trail.push(format!("{}(empty-body)", cand.route.st_name));
                            last_err_status = 502;
                            last_failover_ok = false;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = json!({"error": {"message": format!("上游站点 {} 返回空响应体", cand.route.st_name), "type": "upstream_empty_error"}}).to_string().into_bytes();
                            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                            break;
                        }
                    }
                };
                if stream_aggregated {
                    if let Ok(jv_chk) = serde_json::from_slice::<Value>(&resp_bytes) {
                        if is_soft_error_json(&jv_chk) {
                            attempt_trail.push(format!("{}(sse-truncated)", cand.route.st_name));
                            last_err_status = 502;
                            last_failover_ok = false;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = resp_bytes;
                            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                            break;
                        }
                    }
                }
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
                            last_failover_ok = failover_safe_class(ec);
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = resp_bytes;
                            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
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
                                let (c_url, c_hdr) = build_upstream_target_and_headers(cand, up_shape, eff_up_stream, &mut cont_body, active_key);
                                let c_bytes = match serde_json::to_vec(&cont_body) { Ok(b) => b, Err(_) => break };
                                // P1 auto-continue 断开停：客户端已断开不再续轮生成扣费
                                let c_send = tokio::select! {
                                    _ = wait_client_closed(&mut rd) => { return; }
                                    r = timeout(Duration::from_secs(eff_body_secs), client.request(Method::POST, &c_url).headers(c_hdr).body(c_bytes).send()) => r,
                                };
                                let c_resp = match c_send {
                                    Ok(Ok(r)) if r.status().is_success() => r,
                                    _ => break,
                                };
                                let c_ct = c_resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
                                let c_val_opt = tokio::select! {
                                    _ = wait_client_closed(&mut rd) => None,
                                    v = async {
                                        if c_ct.contains("text/event-stream") || (eff_up_stream && !c_ct.contains("application/json")) {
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
                                            read_resp_bytes_capped(c_resp, MAX_UPSTREAM_RESP_BYTES, Duration::from_secs(eff_body_secs)).await.and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                                        }
                                    } => Some(v),
                                };
                                let c_val: Option<Value> = match c_val_opt { Some(v) => v, None => return };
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

                // 200 假成功拦截：非 JSON（WAF HTML）或 JSON 无 choices/content/output 不记健康、转移
                if !stream_aggregated {
                    let valid_ok = serde_json::from_slice::<Value>(&resp_bytes).ok().map(|jv| {
                        jv.get("choices").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)
                            || jv.get("content").is_some()
                            || jv.get("output").is_some()
                            || jv.get("data").is_some()
                    }).unwrap_or(false);
                    if !valid_ok {
                        breaker_record_fail(&ck, "200-invalid", BREAKER_OPEN_MS, false);
                        record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                        attempt_trail.push(format!("{}(200-invalid)", cand.route.st_name));
                        last_err_status = 502;
                        last_failover_ok = true;
                        last_err_ct = "application/json; charset=utf-8".to_string();
                        last_err_body = json!({"error": {"message": format!("上游站点 {} 返回 200 但内容不是有效模型响应", cand.route.st_name), "type": "upstream_invalid_response"}}).to_string().into_bytes();
                        record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), is_translated, 0, 0);
                        break;
                    }
                }
                let elapsed_first = now_ms().saturating_sub(req_t0);
                record_success_health(&rk, &ck, elapsed_first);
                record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                record_fairness_hit(&ck);
                if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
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
                                "HTTP/1.1 {} {}\r\nContent-Type: text/event-stream; charset=utf-8\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\n{}",
                                status, reason_phrase(status), cors_header_lines()
                            );
                            for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                            head.push_str("\r\n");
                            if write_all_bounded(&mut wr, head.as_bytes()).await {
                                let _ = flush_bounded(&mut wr).await;
                                if client_shape == "messages" {
                                    if up_shape == "chat" {
                                        let mut jv_fix = jv.clone();
                                        let _ = rescue_dsml_in_openai_resp(&mut jv_fix);
                                        let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv_fix, &requested_model);
                                        prompt_toks = pt; comp_toks = ct2;
                                        emit_anthropic_json_as_sse(&mut wr, &tr_v).await;
                                    } else if up_shape == "responses" {
                                        let (tr_v, pt, ct2) = translate_responses_resp_to_anthropic(&jv, &requested_model);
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
                        if let Ok(mut jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let _ = rescue_dsml_in_openai_resp(&mut jv);
                            let (tr_v, pt, ct2) = translate_openai_resp_to_anthropic(&jv, &requested_model);
                            prompt_toks = pt; comp_toks = ct2;
                            if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                        }
                    } else if client_shape == "messages" && up_shape == "responses" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (tr_v, pt, ct2) = translate_responses_resp_to_anthropic(&jv, &requested_model);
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
                            let (mut tr_v, pt, ct2) = translate_responses_resp_to_openai(&jv, &requested_model);
                            let _ = rescue_dsml_in_openai_resp(&mut tr_v);
                            prompt_toks = pt; comp_toks = ct2;
                            if let Ok(b) = serde_json::to_vec(&tr_v) { resp_bytes = b; out_ct = "application/json; charset=utf-8".to_string(); }
                        }
                    } else if stream_aggregated || ct.to_ascii_lowercase().contains("json") {
                        if let Ok(mut jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let mut mutated = false;
                            if client_shape == "chat" && rescue_dsml_in_openai_resp(&mut jv) {
                                mutated = true;
                            }
                            let (pt, ct2) = extract_usage_tokens(&jv);
                            prompt_toks = pt; comp_toks = ct2;
                            if requested_model != cand.actual_model {
                                if let Some(obj) = jv.as_object_mut() {
                                    if obj.get("model").and_then(|v| v.as_str()).is_some() {
                                        obj.insert("model".to_string(), Value::String(requested_model.clone()));
                                        mutated = true;
                                    }
                                }
                            }
                            if mutated {
                                if let Ok(rewritten) = serde_json::to_vec(&jv) { resp_bytes = rewritten; }
                            }
                        }
                    }
                    write_bytes_response(&mut wr, status, &out_ct, &extra, &resp_bytes).await;
                }
                let total_ms = now_ms().saturating_sub(t0);
                let total_toks = prompt_toks.saturating_add(comp_toks);
                if (200..300).contains(&status) {
                    if let Some(g) = budget_guard.take() { g.settle(total_toks); }
                }
                let fo_reason = failover_reason_from_trail(&attempt_trail, (200..300).contains(&status));
                record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, total_ms, is_translated, prompt_toks, comp_toks);
                push_log(GatewayLogItem {
                    at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                    station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                    failover_used, affinity_hit: used_affinity, stream: want_stream, translated: translated_tag, client_ip: peer.ip().to_string(),
                    ttft_ms: elapsed_first, prompt_tokens: prompt_toks, completion_tokens: comp_toks, total_tokens: total_toks,
                    failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                    error_summary: String::new(),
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
        write_bytes_response(&mut wr, last_err_status, &last_err_ct, &extra, &redact_upstream_error(&last_err_body, cfg)).await;
    }
    let fo_reason = failover_reason_from_trail(&attempt_trail, false);
    push_log(GatewayLogItem {
        at: now_ms(), path: req.path.clone(), requested_model, actual_model: last_actual,
        station_name: last_station, status: last_err_status, ms: now_ms().saturating_sub(t0),
        attempts: trail_str, failover_used: attempt_trail.len() > 1, affinity_hit: false,
        stream: want_stream, translated: String::new(), client_ip: peer.ip().to_string(),
        ttft_ms: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
        failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
        error_summary: extract_redacted_error_summary(&last_err_body, cfg),
    }).await;
}

fn find_bytes(haystack: &[u8], needle: &[u8], start: usize) -> Option<usize> {
    if needle.is_empty() || start >= haystack.len() || haystack.len() - start < needle.len() {
        return None;
    }
    haystack[start..].windows(needle.len()).position(|w| w == needle).map(|p| start + p)
}

fn parse_multipart_boundary(content_type: &str) -> Option<String> {
    for part in content_type.split(';') {
        let trimmed = part.trim();
        let low = trimmed.to_ascii_lowercase();
        if low.starts_with("boundary=") {
            let raw = trimmed[9..].trim().trim_matches('"');
            if !raw.is_empty() { return Some(raw.to_string()); }
        }
    }
    None
}

fn locate_multipart_field_value(body: &[u8], boundary: &str, field_name: &str) -> Option<(usize, usize)> {
    let delim = format!("--{}", boundary).into_bytes();
    let needle_dq = format!("name=\"{}\"", field_name);
    let mut pos = 0usize;
    while let Some(b_pos) = find_bytes(body, &delim, pos) {
        let mut cur = b_pos + delim.len();
        if cur + 2 <= body.len() && &body[cur..cur + 2] == b"--" { break; }
        if cur + 2 <= body.len() && &body[cur..cur + 2] == b"\r\n" { cur += 2; }
        else if cur < body.len() && body[cur] == b'\n' { cur += 1; }
        let (hdr_end, sep_len) = if let Some(p) = find_bytes(body, b"\r\n\r\n", cur) {
            (p, 4usize)
        } else if let Some(p) = find_bytes(body, b"\n\n", cur) {
            (p, 2usize)
        } else {
            break;
        };
        let hdr_str = String::from_utf8_lossy(&body[cur..hdr_end]);
        let val_start = hdr_end + sep_len;
        let next_delim = find_bytes(body, &delim, val_start)?;
        let mut val_end = next_delim;
        if val_end >= val_start + 2 && &body[val_end - 2..val_end] == b"\r\n" { val_end -= 2; }
        else if val_end >= val_start + 1 && body[val_end - 1] == b'\n' { val_end -= 1; }
        if hdr_str.to_ascii_lowercase().contains(&needle_dq.to_ascii_lowercase()) {
            return Some((val_start, val_end));
        }
        pos = next_delim;
    }
    None
}

fn extract_multipart_field(body: &[u8], boundary: &str, field_name: &str) -> Option<String> {
    let (s, e) = locate_multipart_field_value(body, boundary, field_name)?;
    Some(String::from_utf8_lossy(&body[s..e]).trim().to_string())
}

fn rewrite_multipart_field(body: &[u8], boundary: &str, field_name: &str, new_val: &str) -> Vec<u8> {
    if let Some((s, e)) = locate_multipart_field_value(body, boundary, field_name) {
        let mut out = Vec::with_capacity(body.len() + new_val.len());
        out.extend_from_slice(&body[..s]);
        out.extend_from_slice(new_val.as_bytes());
        out.extend_from_slice(&body[e..]);
        out
    } else {
        body.to_vec()
    }
}

fn parse_gemini_native_path(clean_path: &str) -> Option<(String, bool)> {
    let rest = clean_path
        .strip_prefix("/v1beta/models/")
        .or_else(|| clean_path.strip_prefix("/v1/v1beta/models/"))
        .or_else(|| clean_path.strip_prefix("/v1/models/"))?;
    if let Some(m_raw) = rest.strip_suffix(":generateContent") {
        let m = percent_decode_str(m_raw.trim(), false).trim().to_string();
        if !m.is_empty() { return Some((m, false)); }
    }
    if let Some(m_raw) = rest.strip_suffix(":streamGenerateContent") {
        let m = percent_decode_str(m_raw.trim(), false).trim().to_string();
        if !m.is_empty() { return Some((m, true)); }
    }
    None
}

// P1: images 端点只选画图模型。裸 auto 在聊天 resolve 里排除 image 模型，
// 这里单独按 image 模型选；显式/auto/<model> 解析后过滤非 image。
fn resolve_image_candidates(cfg: &RuntimeConfig, requested_model: &str) -> Vec<ResolvedCandidate> {
    let req_m = requested_model.trim();
    if req_m.eq_ignore_ascii_case("auto") {
        let now = now_ms();
        let mut cands: Vec<ResolvedCandidate> = Vec::new();
        for (idx, r) in cfg.routes.iter().enumerate() {
            let mut best_m: Option<(String, bool, bool, u64)> = None;
            for m in &r.models {
                if !is_image_model(m) || r.is_deleted_model(m) { continue; }
                let ver = r.is_verified_model(m);
                if cfg.only_verified && !ver { continue; }
                let (cooled, score) = candidate_cooled_and_score(r, m, now, 0);
                let key = (cooled, !ver, flagship_rank(m), score);
                let better = match &best_m {
                    None => true,
                    Some((bm, b_ver, b_cooled, b_score)) => key < (*b_cooled, !*b_ver, flagship_rank(bm), *b_score),
                };
                if better { best_m = Some((m.clone(), ver, cooled, score)); }
            }
            if let Some((m, ver, cooled, score)) = best_m {
                cands.push(ResolvedCandidate { route: r.clone(), actual_model: m, verified: ver, cooled_down: cooled, score_ms: score, orig_idx: idx });
            }
        }
        cands.sort_by_key(|c| (c.cooled_down, !c.verified, c.score_ms, c.orig_idx));
        return cands;
    }
    let (cands, _) = resolve_candidates_for(cfg, requested_model, "", ResolvePurpose::Image);
    cands.into_iter().filter(|c| is_image_model(&c.actual_model)).collect()
}

fn images_response_has_image(status: u16, body: &[u8]) -> bool {
    if !(200..300).contains(&status) || body.is_empty() { return false; }
    let v: Value = match serde_json::from_slice(body) { Ok(v) => v, Err(_) => return false };
    if let Some(err) = v.get("error") {
        if !err.is_null() && err != &Value::Bool(false) { return false; }
    }
    if v.get("success").and_then(|x| x.as_bool()) == Some(false) { return false; }
    if let Some(data) = v.get("data").and_then(|x| x.as_array()) {
        return data.iter().any(|it| {
            it.get("b64_json").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
                || it.get("url").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
        });
    }
    false
}

async fn handle_images_proxy(stream: &mut GwStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, op: &str, auth_ctx: &ClientAuthContext) {
    let t0 = now_ms();
    let (mut rd, mut wr) = tokio::io::split(&mut *stream);
    let req_ct = req.headers.get("content-type").cloned().unwrap_or_else(|| "application/json".to_string());
    let req_ct_low = req_ct.to_ascii_lowercase();
    let is_multipart = req_ct_low.starts_with("multipart/form-data");
    let mp_boundary = if is_multipart { parse_multipart_boundary(&req_ct) } else { None };

    let mut body_json_opt: Option<Value> = None;
    let requested_model = if is_multipart {
        match mp_boundary.as_deref().and_then(|b| extract_multipart_field(&req.body, b, "model")) {
            Some(m) if !m.is_empty() => m,
            _ => {
                write_json_error(&mut wr, 400, "invalid_request_error", "multipart/form-data 请求缺少 model 字段").await;
                return;
            }
        }
    } else {
        let v: Value = match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(e) => { write_json_error(&mut wr, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
        };
        let m = v.get("model").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if m.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
        body_json_opt = Some(v);
        m
    };

    if let Some(ref c) = auth_ctx.client {
        if !client_allows_model(c, &requested_model) {
            write_json_error(&mut wr, 403, "client_model_forbidden", &format!("当前客户端密钥无权访问画图模型「{}」", requested_model)).await;
            return;
        }
    }
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve(c) {
            Ok(g) => Some(g),
            Err(msg) => { write_json_error(&mut wr, 429, "client_budget_exceeded", msg).await; return; }
        }
    } else { None };
    let (policy_used, _) = effective_policy_for_model(cfg, &requested_model);
    let mut candidates = resolve_image_candidates(cfg, &requested_model);
    filter_candidates_for_client(&mut candidates, auth_ctx.client.as_ref());
    if candidates.is_empty() {
        write_json_error(&mut wr, 404, "model_not_found", &format!("未找到提供画图模型「{}」的可用站点（auto 只选画图模型，不选聊天模型），请确认已在镜站拉取模型并配置有效密钥", requested_model)).await;
        return;
    }

    let max_tries = if cfg.failover { candidates.len() } else { 1 }; // 最终包C：失败转移逐个换可用，不截候选
    let mut attempt_trail: Vec<String> = Vec::new();
    let mut last_err_status: u16 = 502;
    let mut last_err_body: Vec<u8> = Vec::new();
    let mut last_err_ct = "application/json; charset=utf-8".to_string();
    let mut last_station = candidates[0].route.st_name.clone();
    let mut last_actual = candidates[0].actual_model.clone();
    let mut last_failover_ok = true;

    let img_timeout_secs = if cfg.body_timeout_sec > 0 { cfg.body_timeout_sec.max(60) } else { 180 };

    'cand_loop: for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let rk = cand.route.route_key();
        let ck = format!("{}|{}", rk, cand.actual_model);
        let base = cand.route.api_base.trim_end_matches('/');
        let target_url = if op == "edits" { format!("{}/images/edits", base) } else { format!("{}/images/generations", base) };
        if let Ok(parsed) = url::Url::parse(&target_url) {
            let host = parsed.host_str().unwrap_or("");
            if (!cand.route.allow_private && is_disallowed_host_literal(host))
                || check_proxy_dns_ssrf(&cand.route.proxy_spec, &parsed, cand.route.allow_private).await.is_err()
            {
                attempt_trail.push(format!("{}(blocked)", cand.route.st_name));
                continue;
            }
        }
        let client = match get_or_build_client_with_timeout(&cand.route.proxy_spec, cand.route.allow_private, cfg.connect_timeout_sec) {
            Ok(c) => c,
            Err(_) => { attempt_trail.push(format!("{}(proxy-err)", cand.route.st_name)); continue; }
        };

        let out_bytes: Vec<u8> = if is_multipart {
            if let Some(ref b) = mp_boundary {
                rewrite_multipart_field(&req.body, b, "model", &cand.actual_model)
            } else {
                req.body.clone()
            }
        } else if let Some(ref jv) = body_json_opt {
            let mut cloned = jv.clone();
            if let Some(obj) = cloned.as_object_mut() {
                obj.insert("model".to_string(), Value::String(cand.actual_model.clone()));
            }
            serde_json::to_vec(&cloned).unwrap_or_else(|_| req.body.clone())
        } else {
            req.body.clone()
        };

        let key_pool = cand.route.ordered_active_keys(now_ms());
        let max_key_tries = key_pool.len().max(1); // 最终包C：逐钥换可用
        for key_idx in 0..max_key_tries {
            let active_key = key_pool.get(key_idx).map(|s| s.as_str()).unwrap_or(cand.route.api_key.as_str());
            let mut hmap = HeaderMap::new();
            if let Ok(hv) = HeaderValue::from_str(&req_ct) { hmap.insert(HeaderName::from_static("content-type"), hv); }
            hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static("application/json"));
            hmap.insert(HeaderName::from_static("user-agent"), HeaderValue::from_static("OpenAI/JS 4.77.0"));
            if !active_key.trim().is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", active_key.trim())) {
                    hmap.insert(HeaderName::from_static("authorization"), hv);
                }
            }
            if !cand.route.uid.trim().is_empty() {
                if let Ok(hv) = HeaderValue::from_str(cand.route.uid.trim()) {
                    hmap.insert(HeaderName::from_static("new-api-user"), hv.clone());
                    if cand.route.veloera { hmap.insert(HeaderName::from_static("veloera-user"), hv); }
                }
            }
            apply_custom_headers(&mut hmap, &cand.route);
            apply_idempotency_key(&mut hmap, req, &crate::security::origin_of_url(&target_url));

            let req_t0 = now_ms();
            record_rpm_hit(&ck);
            let send_fut = timeout(
                Duration::from_secs(img_timeout_secs),
                client.request(Method::POST, &target_url).headers(hmap).body(out_bytes.clone()).send(),
            );
            let send_res = tokio::select! {
                _ = wait_client_closed(&mut rd) => { return; }
                r = send_fut => r,
            };
            let resp = match send_res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}(net)", cand.route.st_name));
                    last_err_status = 502;
                    // P1 防双扣：只有连接未建立才可切站；请求可能已送达的错误不重试
                    last_failover_ok = e.is_connect() || e.is_timeout() || e.is_request();
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 画图连接失败: {}", cand.route.st_name, e.without_url()), "type": "upstream_error"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), false, 0, 0);
                    break;
                }
                Err(_) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    attempt_trail.push(format!("{}(timeout)", cand.route.st_name));
                    last_err_status = 504;
                    // P1 防双扣：超时可能已生成扣费，不切站重试
                    last_failover_ok = false;
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 画图响应超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                    record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 504, now_ms().saturating_sub(req_t0), false, 0, 0);
                    break;
                }
            };
            let status = resp.status().as_u16();
            let resp_hdrs = resp.headers().clone();
            let retry_after_ms = parse_retry_after_ms(&resp_hdrs);
            let ct = resp_hdrs.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json; charset=utf-8").to_string();
            // P0: 上游响应体限长流式读取（防 GB 级 body/gzip 炸弹 OOM），超限丢弃不重试
            let resp_bytes = tokio::select! {
                _ = wait_client_closed(&mut rd) => { return; }
                r = read_resp_bytes_capped(resp, MAX_IMAGE_RESP_BYTES, Duration::from_secs(img_timeout_secs)) => r.unwrap_or_default(),
            };

            if !(200..300).contains(&status) {
                let err_cls = classify_upstream_error(status, &resp_bytes);
                // Drawing: 429/403/400 are not assumed unbilled; only hard
                // credit or explicit auth rejection may try the next key.
                let try_next_key = matches!(err_cls, UpstreamErrClass::HardCredit)
                    || (matches!(err_cls, UpstreamErrClass::AuthDead) && explicit_auth_reject(&resp_bytes));
                if try_next_key {
                    let cd = match err_cls {
                        UpstreamErrClass::HardCredit => COOLDOWN_QUOTA_MS,
                        UpstreamErrClass::AuthDead => COOLDOWN_AUTH_MS,
                        _ => COOLDOWN_RATE_LIMIT_MS,
                    };
                    if !active_key.is_empty() { KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + cd); }
                    if key_idx + 1 < max_key_tries {
                        attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 2));
                        continue;
                    }
                    record_failure_cooldown(&rk, &ck, cd, retry_after_ms, matches!(err_cls, UpstreamErrClass::HardCredit | UpstreamErrClass::AuthDead));
                } else if matches!(err_cls, UpstreamErrClass::ServerError) {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, retry_after_ms, false);
                }
                attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                last_err_status = status;
                last_err_ct = ct;
                last_err_body = resp_bytes;
                last_failover_ok = match err_cls {
                    UpstreamErrClass::HardCredit | UpstreamErrClass::ModelGone
                    | UpstreamErrClass::ClientRejected | UpstreamErrClass::EnvRejected | UpstreamErrClass::UpstreamBusy
                    | UpstreamErrClass::ModelBusy => true,
                    UpstreamErrClass::AuthDead => explicit_auth_reject(&last_err_body),
                    _ => false,
                };
                record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, now_ms().saturating_sub(req_t0), false, 0, 0);
                break;
            }

            if !images_response_has_image(status, &resp_bytes) {
                // P1 防双扣：200 软错误/无图/空响应可能已生成扣费，不盲重试不切站
                attempt_trail.push(format!("{}(200-no-image)", cand.route.st_name));
                last_err_status = 502;
                last_failover_ok = false;
                last_err_ct = "application/json; charset=utf-8".to_string();
                last_err_body = if resp_bytes.is_empty() {
                    json!({"error": {"message": format!("上游站点 {} 画图返回空响应（未自动重试，防重复扣费）", cand.route.st_name), "type": "upstream_empty_error"}}).to_string().into_bytes()
                } else {
                    resp_bytes.clone()
                };
                record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), false, 0, 0);
                break;
            }

            let elapsed = now_ms().saturating_sub(req_t0);
            record_success_health(&rk, &ck, elapsed);
            record_fairness_hit(&ck);
            if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
            attempt_trail.push(format!("{}(200,img)", cand.route.st_name));
            let trail_str = attempt_trail.join(" -> ");
            let failover_used = idx > 0;
            {
                let st_r = GW_STATE.read().await;
                st_r.ok_requests.fetch_add(1, Ordering::Relaxed);
                if failover_used { st_r.failover_count.fetch_add(1, Ordering::Relaxed); }
            }
            let extra = vec![
                ("X-Mirror-Route", cand.route.st_name.clone()),
                ("X-Mirror-Model", cand.actual_model.clone()),
                ("X-Mirror-Requested-Model", requested_model.clone()),
                ("X-Mirror-Attempts", trail_str.clone()),
                ("X-Mirror-TTFT-Ms", elapsed.to_string()),
            ];
            write_bytes_response(&mut wr, status, &ct, &extra, &resp_bytes).await;
            let total_ms = now_ms().saturating_sub(t0);
            if let Some(g) = budget_guard.take() { g.settle(0); }
            let fo_reason = failover_reason_from_trail(&attempt_trail, true);
            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, total_ms, false, 0, 0);
            push_log(GatewayLogItem {
                at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                failover_used, affinity_hit: false, stream: false, translated: String::new(), client_ip: peer.ip().to_string(),
                ttft_ms: elapsed, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
                failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                error_summary: String::new(),
            }).await;
            return;
        }
        if !cfg.failover || !last_failover_ok { break 'cand_loop; }
    }

    let trail_str = attempt_trail.join(" -> ");
    let extra = vec![("X-Mirror-Route", last_station.clone()), ("X-Mirror-Attempts", trail_str.clone())];
    if last_err_body.is_empty() {
        let fallback = json!({"error": {"message": format!("所有候选站点画图转发失败 ({})", trail_str), "type": "gateway_failover_exhausted"}}).to_string();
        write_bytes_response(&mut wr, last_err_status, "application/json; charset=utf-8", &extra, fallback.as_bytes()).await;
    } else {
        write_bytes_response(&mut wr, last_err_status, &last_err_ct, &extra, &redact_upstream_error(&last_err_body, cfg)).await;
    }
    let fo_reason = failover_reason_from_trail(&attempt_trail, false);
    push_log(GatewayLogItem {
        at: now_ms(), path: req.path.clone(), requested_model, actual_model: last_actual,
        station_name: last_station, status: last_err_status, ms: now_ms().saturating_sub(t0),
        attempts: trail_str, failover_used: attempt_trail.len() > 1, affinity_hit: false,
        stream: false, translated: String::new(), client_ip: peer.ip().to_string(),
        ttft_ms: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
        failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
        error_summary: extract_redacted_error_summary(&last_err_body, cfg),
    }).await;
}

async fn handle_gemini_native_proxy(stream: &mut GwStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, requested_model: &str, is_stream: bool, auth_ctx: &ClientAuthContext) {
    let t0 = now_ms();
    let (mut rd, mut wr) = tokio::io::split(&mut *stream);
    if let Some(ref c) = auth_ctx.client {
        if !client_allows_model(c, requested_model) {
            write_json_error(&mut wr, 403, "client_model_forbidden", &format!("当前客户端密钥无权访问模型「{}」", requested_model)).await;
            return;
        }
    }
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve(c) {
            Ok(g) => Some(g),
            Err(msg) => { write_json_error(&mut wr, 429, "client_budget_exceeded", msg).await; return; }
        }
    } else { None };
    let (policy_used, _) = effective_policy_for_model(cfg, requested_model);
    let gem_inner = requested_model.trim().strip_prefix("auto/").unwrap_or(requested_model.trim());
    let gem_purpose = if is_image_model(gem_inner) { ResolvePurpose::Image } else { ResolvePurpose::Chat };
    let (mut candidates, _) = resolve_candidates_for_client(cfg, requested_model, "", gem_purpose, auth_ctx.client.as_ref());
    filter_candidates_for_client(&mut candidates, auth_ctx.client.as_ref());
    if candidates.is_empty() {
        write_json_error(&mut wr, 404, "model_not_found", &format!("未找到提供模型「{}」的可用站点", requested_model)).await;
        return;
    }
    let max_tries = if cfg.failover { candidates.len() } else { 1 }; // 最终包C：失败转移逐个换可用，不截候选
    let mut attempt_trail: Vec<String> = Vec::new();
    let mut last_err_status: u16 = 502;
    let mut last_err_body: Vec<u8> = Vec::new();
    let mut last_err_ct = "application/json; charset=utf-8".to_string();
    let mut last_station = candidates[0].route.st_name.clone();
    let mut last_actual = candidates[0].actual_model.clone();
    let mut last_failover_ok = true;
    let action = if is_stream { "streamGenerateContent" } else { "generateContent" };
    let req_timeout_secs = if cfg.body_timeout_sec > 0 { cfg.body_timeout_sec.max(60) } else { 180 };
    let eff_idle_secs = if cfg.idle_timeout_sec > 0 { cfg.idle_timeout_sec } else { SSE_REASONING_IDLE_SECS };

    'cand_loop: for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let rk = cand.route.route_key();
        let ck = format!("{}|{}", rk, cand.actual_model);
        let base = cand.route.api_base.trim_end_matches('/');
        let root_base = base.strip_suffix("/v1").unwrap_or(base);
        let mut target_url = format!("{}/v1beta/models/{}:{}", root_base, cand.actual_model, action);
        if is_stream && req.query.to_ascii_lowercase().contains("alt=sse") {
            target_url.push_str("?alt=sse");
        }
        if let Ok(parsed) = url::Url::parse(&target_url) {
            let host = parsed.host_str().unwrap_or("");
            if (!cand.route.allow_private && is_disallowed_host_literal(host))
                || check_proxy_dns_ssrf(&cand.route.proxy_spec, &parsed, cand.route.allow_private).await.is_err()
            {
                attempt_trail.push(format!("{}(blocked)", cand.route.st_name));
                continue;
            }
        }
        let client = match get_or_build_client_with_timeout(&cand.route.proxy_spec, cand.route.allow_private, cfg.connect_timeout_sec) {
            Ok(c) => c,
            Err(_) => { attempt_trail.push(format!("{}(proxy-err)", cand.route.st_name)); continue; }
        };

        let key_pool = cand.route.ordered_active_keys(now_ms());
        let max_key_tries = key_pool.len().max(1); // 最终包C：逐钥换可用
        for key_idx in 0..max_key_tries {
            let active_key = key_pool.get(key_idx).map(|s| s.as_str()).unwrap_or(cand.route.api_key.as_str());
            let mut hmap = HeaderMap::new();
            hmap.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("application/json"));
            hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static(if is_stream { "text/event-stream, application/json" } else { "application/json" }));
            hmap.insert(HeaderName::from_static("user-agent"), HeaderValue::from_static("OpenAI/JS 4.77.0"));
            if !active_key.trim().is_empty() {
                if let Ok(hv) = HeaderValue::from_str(active_key.trim()) { hmap.insert(HeaderName::from_static("x-goog-api-key"), hv); }
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", active_key.trim())) { hmap.insert(HeaderName::from_static("authorization"), hv); }
            }
            apply_custom_headers(&mut hmap, &cand.route);
            apply_idempotency_key(&mut hmap, req, &crate::security::origin_of_url(&target_url));

            let req_t0 = now_ms();
            record_rpm_hit(&ck);
            let mut send_res = tokio::select! {
                _ = wait_client_closed(&mut rd) => { return; }
                r = timeout(
                    Duration::from_secs(req_timeout_secs),
                    client.request(Method::POST, &target_url).headers(hmap.clone()).body(req.body.clone()).send(),
                ) => r,
            };
            if let Ok(Err(ref e0)) = send_res {
                if is_stale_pool_or_pre_response_err(e0) && !e0.is_timeout() {
                    let _ = crate::http::reset_http_client_pool();
                    let retry_client = get_or_build_client_with_timeout(&cand.route.proxy_spec, cand.route.allow_private, cfg.connect_timeout_sec).unwrap_or_else(|_| client.clone());
                    let mut hmap_retry = hmap.clone();
                    hmap_retry.insert(reqwest::header::CONNECTION, HeaderValue::from_static("close"));
                    attempt_trail.push(format!("{}(stale-retry)", cand.route.st_name));
                    send_res = tokio::select! {
                        _ = wait_client_closed(&mut rd) => { return; }
                        r = timeout(
                            Duration::from_secs(req_timeout_secs),
                            retry_client.request(Method::POST, &target_url).headers(hmap_retry).body(req.body.clone()).send(),
                        ) => r,
                    };
                }
            }
            let resp = match send_res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    breaker_record_fail(&ck, "net", BREAKER_OPEN_MS, false);
                    attempt_trail.push(format!("{}(net)", cand.route.st_name));
                    last_err_status = 502;
                    last_failover_ok = is_stale_pool_or_pre_response_err(&e);
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 连接失败: {}", cand.route.st_name, e.without_url()), "type": "upstream_error"}}).to_string().into_bytes();
                    break;
                }
                Err(_) => {
                    record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                    breaker_record_fail(&ck, "timeout", BREAKER_OPEN_MS, false);
                    attempt_trail.push(format!("{}(timeout)", cand.route.st_name));
                    last_err_status = 504;
                    last_failover_ok = true;
                    last_err_body = json!({"error": {"message": format!("上游站点 {} 响应超时", cand.route.st_name), "type": "timeout_error"}}).to_string().into_bytes();
                    break;
                }
            };
            let status = resp.status().as_u16();
            let resp_hdrs = resp.headers().clone();
            let retry_after_ms = parse_retry_after_ms(&resp_hdrs);
            let ct = resp_hdrs.get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/json; charset=utf-8").to_string();

            if !(200..300).contains(&status) {
                let err_bytes = read_resp_bytes_capped(resp, MAX_UPSTREAM_ERROR_BYTES, Duration::from_secs(10)).await.unwrap_or_default();
                let err_cls = classify_upstream_error(status, &err_bytes);
                if matches!(err_cls, UpstreamErrClass::HardCredit | UpstreamErrClass::AuthDead | UpstreamErrClass::SoftRate) {
                    let cd = match err_cls {
                        UpstreamErrClass::HardCredit => COOLDOWN_QUOTA_MS,
                        UpstreamErrClass::AuthDead => COOLDOWN_AUTH_MS,
                        _ => COOLDOWN_RATE_LIMIT_MS,
                    };
                    if !active_key.is_empty() { KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + cd); }
                    if key_idx + 1 < max_key_tries {
                        attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 2));
                        continue;
                    }
                    record_failure_cooldown(&rk, &ck, cd, retry_after_ms, matches!(err_cls, UpstreamErrClass::HardCredit | UpstreamErrClass::AuthDead));
                }
                attempt_trail.push(format!("{}({})", cand.route.st_name, status));
                last_err_status = status;
                last_err_ct = ct;
                last_err_body = err_bytes;
                let gem_err_ms = now_ms().saturating_sub(req_t0);
                let gem_err_sum = extract_redacted_error_summary(&last_err_body, cfg);
                last_failover_ok = failover_safe_class(err_cls)
                    || matches!(status, 502 | 503 | 504 | 520..=529)
                    || is_pre_generation_500_failover(status, &last_err_body, gem_err_ms);
                record_station_stat_with_err(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, gem_err_ms, false, 0, 0, &gem_err_sum);
                break;
            }

            let elapsed = now_ms().saturating_sub(req_t0);
            let failover_used = idx > 0;
            let extra = vec![
                ("X-Mirror-Route", cand.route.st_name.clone()),
                ("X-Mirror-Model", cand.actual_model.clone()),
                ("X-Mirror-Requested-Model", requested_model.to_string()),
                ("X-Mirror-TTFT-Ms", elapsed.to_string()),
            ];
            // P1 Gemini 软错误 + 健康误记：200 先验内容/终局，确认真成功才记健康
            let mut gemini_ok = false;
            let mut client_aborted_after_head = false;
            let mut gem_prompt_toks: u64 = 0;
            let mut gem_comp_toks: u64 = 0;
            if is_stream && ct.to_ascii_lowercase().contains("text/event-stream") {
                let mut byte_stream = resp.bytes_stream();
                let mut head = format!(
                    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\n{}",
                    status, reason_phrase(status), ct, cors_header_lines()
                );
                for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&v.replace(['\r', '\n'], " ")); head.push_str("\r\n"); }
                head.push_str("\r\n");
                if write_all_bounded(&mut wr, head.as_bytes()).await {
                    let _ = flush_bounded(&mut wr).await;
                    let completed = tokio::select! {
                        _ = wait_client_closed(&mut rd) => None,
                        v = async {
                            let mut head_bytes: Vec<u8> = Vec::new();
                            let mut tail: Vec<u8> = Vec::new();
                            let mut abnormal = false;
                            // P1 滴灌总截止 + SSE 保活心跳防客户端静默断联
                            let pump_deadline = std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS);
                            let mut idle_deadline = std::time::Instant::now() + Duration::from_secs(eff_idle_secs);
                            loop {
                                let now_i = std::time::Instant::now();
                                let pump_remain = pump_deadline.saturating_duration_since(now_i);
                                let idle_remain = idle_deadline.saturating_duration_since(now_i);
                                if pump_remain.is_zero() || idle_remain.is_zero() { abnormal = true; break; }
                                let step = Duration::from_secs(SSE_KEEPALIVE_INTERVAL_SECS).min(idle_remain).min(pump_remain);
                                match timeout(step, byte_stream.next()).await {
                                    Ok(Some(Ok(bytes))) if !bytes.is_empty() => {
                                        idle_deadline = std::time::Instant::now() + Duration::from_secs(eff_idle_secs);
                                        if head_bytes.len() < 4096 {
                                            let take = (4096 - head_bytes.len()).min(bytes.len());
                                            head_bytes.extend_from_slice(&bytes[..take]);
                                        }
                                        tail.extend_from_slice(&bytes);
                                        if tail.len() > 16384 { tail.drain(..tail.len() - 16384); }
                                        if !write_chunk(&mut wr, &bytes).await { abnormal = true; break; }
                                    }
                                    Ok(Some(Ok(_))) => {}
                                    Ok(Some(Err(_))) => { abnormal = true; break; }
                                    Ok(None) => break,
                                    Err(_) => {
                                        if std::time::Instant::now() >= idle_deadline || std::time::Instant::now() >= pump_deadline {
                                            abnormal = true; break;
                                        }
                                        if !write_chunk(&mut wr, b": keepalive\n\n").await { abnormal = true; break; }
                                    }
                                }
                            }
                            let complete = !abnormal && sse_bytes_has_terminal(&tail) && !gemini_sse_tail_soft(&tail);
                            if !complete {
                                let _ = write_chunk(&mut wr, &sse_trunc_error_gemini()).await;
                            }
                            let (pt, ct_u) = extract_sse_usage_from_bytes(&head_bytes, &tail);
                            (complete, pt, ct_u)
                        } => Some(v),
                    };
                    if let Some((complete, pt, ct_u)) = completed {
                        gemini_ok = complete;
                        gem_prompt_toks = pt;
                        gem_comp_toks = ct_u;
                        let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                        let _ = flush_bounded(&mut wr).await;
                    } else {
                        client_aborted_after_head = true;
                    }
                }
            } else {
                let resp_bytes_opt = tokio::select! {
                    _ = wait_client_closed(&mut rd) => { return; }
                    r = read_resp_bytes_capped(resp, MAX_UPSTREAM_RESP_BYTES, Duration::from_secs(req_timeout_secs)) => r,
                };
                match resp_bytes_opt {
                    Some(resp_bytes) => {
                        let parsed = serde_json::from_slice::<Value>(&resp_bytes).ok();
                        let soft = parsed.as_ref().map(|v| gemini_soft_error(v)).unwrap_or(true);
                        if soft {
                            // 软错误不记健康；明确预生成拒绝才切站，安全拦截同 prompt 换站无意义不切
                            attempt_trail.push(format!("{}(200-soft-err)", cand.route.st_name));
                            last_err_status = 502;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            last_err_body = if resp_bytes.is_empty() {
                                json!({"error": {"code": 502, "message": format!("上游站点 {} 返回空响应", cand.route.st_name), "status": "UNAVAILABLE"}}).to_string().into_bytes()
                            } else { resp_bytes };
                            last_failover_ok = failover_safe_class(classify_upstream_error(200, &last_err_body));
                            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, 502, now_ms().saturating_sub(req_t0), false, 0, 0);
                            break;
                        }
                        if let Some(ref pv) = parsed {
                            let (pt, ct_u) = extract_usage_tokens(pv);
                            gem_prompt_toks = pt;
                            gem_comp_toks = ct_u;
                        }
                        gemini_ok = true;
                        let mut extra2 = extra.clone();
                        extra2.push(("X-Mirror-Attempts", attempt_trail.join(" -> ")));
                        write_bytes_response(&mut wr, status, &ct, &extra2, &resp_bytes).await;
                    }
                    None => {
                        let payload = json!({"error": {"code": 502, "message": "上游响应体超过上限或读取超时（未自动重试，防重复扣费）", "status": "UNAVAILABLE"}}).to_string();
                        write_bytes_response(&mut wr, 502, "application/json; charset=utf-8", &extra, payload.as_bytes()).await;
                    }
                }
            }
            if gemini_ok {
                record_success_health(&rk, &ck, elapsed);
                record_fairness_hit(&ck);
                if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
                let st_r = GW_STATE.read().await;
                st_r.ok_requests.fetch_add(1, Ordering::Relaxed);
                if failover_used { st_r.failover_count.fetch_add(1, Ordering::Relaxed); }
            } else {
                breaker_record_fail(&ck, "gemini-incomplete", BREAKER_OPEN_MS, false);
                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
            }
            attempt_trail.push(format!("{}({})", cand.route.st_name, if gemini_ok { "200,gemini" } else { "gemini-incomplete" }));
            let trail_str = attempt_trail.join(" -> ");
            let total_ms = now_ms().saturating_sub(t0);
            let gem_total_toks = gem_prompt_toks.saturating_add(gem_comp_toks);
            if gemini_ok {
                if let Some(g) = budget_guard.take() {
                    let settle_toks = if gem_total_toks > 0 { gem_total_toks } else { g.res_toks };
                    g.settle(settle_toks);
                }
            } else if client_aborted_after_head {
                if let Some(g) = budget_guard.take() { g.settle_on_client_abort(); }
            }
            let fo_reason = failover_reason_from_trail(&attempt_trail, gemini_ok);
            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, if gemini_ok { status } else { 502 }, total_ms, false, gem_prompt_toks, gem_comp_toks);
            push_log(GatewayLogItem {
                at: now_ms(), path: req.path.clone(), requested_model: requested_model.to_string(), actual_model: cand.actual_model.clone(),
                station_name: cand.route.st_name.clone(), status: if gemini_ok { status } else { 502 }, ms: total_ms, attempts: trail_str,
                failover_used, affinity_hit: false, stream: is_stream, translated: String::new(), client_ip: peer.ip().to_string(),
                ttft_ms: elapsed, prompt_tokens: gem_prompt_toks, completion_tokens: gem_comp_toks, total_tokens: gem_total_toks,
                failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                error_summary: String::new(),
            }).await;
            return;
        }
        if !cfg.failover || !last_failover_ok { break 'cand_loop; }
    }

    let trail_str = attempt_trail.join(" -> ");
    let extra = vec![("X-Mirror-Route", last_station.clone()), ("X-Mirror-Attempts", trail_str.clone())];
    if last_err_body.is_empty() {
        let fallback = json!({"error": {"message": format!("所有候选站点转发失败 ({})", trail_str), "type": "gateway_failover_exhausted"}}).to_string();
        write_bytes_response(&mut wr, last_err_status, "application/json; charset=utf-8", &extra, fallback.as_bytes()).await;
    } else {
        write_bytes_response(&mut wr, last_err_status, &last_err_ct, &extra, &redact_upstream_error(&last_err_body, cfg)).await;
    }
    let fo_reason = failover_reason_from_trail(&attempt_trail, false);
    push_log(GatewayLogItem {
        at: now_ms(), path: req.path.clone(), requested_model: requested_model.to_string(), actual_model: last_actual,
        station_name: last_station, status: last_err_status, ms: now_ms().saturating_sub(t0),
        attempts: trail_str, failover_used: attempt_trail.len() > 1, affinity_hit: false,
        stream: is_stream, translated: String::new(), client_ip: peer.ip().to_string(),
        ttft_ms: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
        failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
        error_summary: extract_redacted_error_summary(&last_err_body, cfg),
    }).await;
}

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
        let mut entry = PREAUTH_PER_IP.entry(ip).or_insert(0);
        if *entry >= MAX_PREAUTH_PER_IP { return None; }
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
    let (running, cfg) = { let st = GW_STATE.read().await; (st.running, st.config.clone()) };
    if !running {
        write_json_error(stream, 503, "gateway_stopped", "本地网关已停止").await;
        return false;
    }
    if !cfg.allow_lan && !peer.ip().is_loopback() {
        write_json_error(stream, 403, "forbidden", "当前仅允许本机回环访问，请在镜站开启局域网共享").await;
        return false;
    }
    if let Some(host_hdr) = head.headers.get("host") {
        if !is_allowed_host_header(host_hdr, cfg.allow_lan) {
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
    if !cfg.api_key.is_empty() || !cfg.checkin_ack_key.is_empty() || !cfg.clients.is_empty() {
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
        let provided = extract_client_key_from_headers(&head.headers).unwrap_or_default();
        match resolve_client_auth(&cfg, &provided) {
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
    { let st = GW_STATE.read().await; st.total_requests.fetch_add(1, Ordering::Relaxed); }
    let clean_path = req.path.trim_end_matches('/');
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
    if req.method == "GET" && (clean_path == "/v1/models" || clean_path == "/models") {
        let list = build_models_list_json_for_client(&cfg, auth_ctx.client.as_ref()).to_string();
        { let st = GW_STATE.read().await; st.ok_requests.fetch_add(1, Ordering::Relaxed); }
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

pub fn gateway_start_json(req_json: &str) -> String {
    if is_app_locked() { return json!({"ok": false, "error": "app_locked", "reasonCode": "app_locked"}).to_string(); }
    let req: GatewayStartReq = match serde_json::from_str(req_json) { Ok(r) => r, Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string() };
    if req.port < 1024 { return json!({"ok": false, "error": "端口号必须在 1024 ~ 65535 之间"}).to_string(); }
    if req.api_key.trim().len() < 16 { return json!({"ok": false, "error": "本地网关密钥长度至少 16 位"}).to_string(); }
    if !req.checkin_ack_key.trim().is_empty() && req.checkin_ack_key.trim().len() < 16 { return json!({"ok": false, "error": "签到同步专用密钥长度至少 16 位"}).to_string(); }
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async move {
        let _guard = GW_CTRL_LOCK.lock().await;
        // B7+P1-1: TLS 证书先备好再 bind；证书失败必须停旧网关再
        // 回失败，绝不留旧明文监听静默回落、更不让 UI 误报已停。
        // 停旧也失败时 running 如实回 true 并明示仍可能明文运行。
        let tls_pair = if req.lan_tls {
            match load_or_gen_tls_acceptor(&req.state_file, &req.lan_ips, req.reset_tls_cert) {
                Ok(pair) => Some(pair),
                Err(e) => {
                    let (prev_tx, prev_done, was_running, prev_bind) = {
                        let mut st = GW_STATE.write().await;
                        (st.shutdown_tx.take(), st.done_rx.take(), st.running, st.bind_addr.clone())
                    };
                    let stopped = stop_listener_and_wait(prev_tx, prev_done).await;
                    {
                        let mut st = GW_STATE.write().await;
                        if stopped {
                            st.running = false; st.bind_addr.clear();
                            st.config.lan_tls = false; st.config.tls_fingerprint.clear();
                        } else {
                            st.running = was_running; st.bind_addr = prev_bind;
                        }
                    }
                    if stopped {
                        return json!({"ok": false, "running": false, "stoppedPrevious": was_running,
                            "reasonCode": "tls_cert_failed",
                            "error": if was_running {
                                format!("{}；已停止旧网关，未回落明文，请修复后重新开启网关", e)
                            } else {
                                format!("{}；网关未启动，未回落明文", e)
                            }}).to_string();
                    }
                    return json!({"ok": false, "running": was_running, "stoppedPrevious": false,
                        "reasonCode": "tls_cert_failed",
                        "error": format!("{}；旧网关未能停止，仍可能以明文运行，请手动关闭网关", e)}).to_string();
                }
            }
        } else { None };
        let bind_host = if req.allow_lan { "0.0.0.0" } else { "127.0.0.1" };
        let bind_addr = format!("{}:{}", bind_host, req.port);
        // P1: 先 bind 新监听，成功才停旧网关；bind 失败旧网关原样保留。
        // 仅同地址重启时 bind 必然冲突，此时停旧后重试一次。
        let listener = match TcpListener::bind(&bind_addr).await {
            Ok(l) => {
                let (prev_tx, prev_done) = { let mut st = GW_STATE.write().await; (st.shutdown_tx.take(), st.done_rx.take()) };
                if !stop_listener_and_wait(prev_tx, prev_done).await {
                    drop(l);
                    let mut st = GW_STATE.write().await;
                    st.running = false; st.bind_addr.clear();
                    return json!({"ok": false, "error": "旧网关监听未在 5 秒内退出，已停止新监听，请稍后重试启动"}).to_string();
                }
                l
            }
            Err(e) => {
                let (was_running, prev_bind) = { let st = GW_STATE.read().await; (st.running, st.bind_addr.clone()) };
                if !(was_running && prev_bind == bind_addr) {
                    return json!({"ok": false, "running": was_running, "error": format!("监听 {} 失败（端口可能被占用）: {}", bind_addr, e)}).to_string();
                }
                let (prev_tx, prev_done) = { let mut st = GW_STATE.write().await; st.running = false; (st.shutdown_tx.take(), st.done_rx.take()) };
                if !stop_listener_and_wait(prev_tx, prev_done).await {
                    return json!({"ok": false, "error": "旧网关监听未在 5 秒内退出，请稍后重试启动"}).to_string();
                }
                match TcpListener::bind(&bind_addr).await {
                    Ok(l) => l,
                    Err(e2) => return json!({"ok": false, "error": format!("监听 {} 失败（端口可能被占用）: {}", bind_addr, e2)}).to_string(),
                }
            }
        };
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(req.port);
        let actual_bind = format!("{}:{}", bind_host, actual_port);
        if !req.state_file.trim().is_empty() {
            set_state_file_and_load(&req.state_file);
        }
        let clean_routes = sanitize_routes(req.routes);
        let clean_policies = sanitize_model_policies(req.model_policies);
        let clean_clients = sanitize_clients(req.clients);
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean_routes, req.only_verified);
        let (tx, mut rx) = watch::channel(false);
        let (done_tx, done_rx) = watch::channel(false);
        {
            let mut st = GW_STATE.write().await;
            if !const_time_eq(req.api_key.trim(), &st.config.api_key)
                || !const_time_eq(req.checkin_ack_key.trim(), &st.config.checkin_ack_key) {
                if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
            }
            st.running = true; st.started_at = now_ms(); st.bind_addr = actual_bind.clone();
            st.config = RuntimeConfig {
                port: actual_port, allow_lan: req.allow_lan, lan_tls: req.lan_tls,
                tls_fingerprint: tls_pair.as_ref().map(|(_, fp, _)| fp.clone()).unwrap_or_default(),
                tls_san_ips: tls_pair.as_ref().map(|(_, _, ips)| ips.clone()).unwrap_or_default(),
                api_key: req.api_key.trim().to_string(),
                checkin_ack_key: req.checkin_ack_key.trim().to_string(),
                strategy: normalize_strategy(&req.strategy), affinity: req.affinity, failover: req.failover,
                only_verified: req.only_verified, cross_protocol: req.cross_protocol,
                auto_continue: req.auto_continue,
                connect_timeout_sec: clamp_timeout_sec(req.connect_timeout_sec),
                first_byte_timeout_sec: clamp_timeout_sec(req.first_byte_timeout_sec),
                idle_timeout_sec: clamp_timeout_sec(req.idle_timeout_sec),
                body_timeout_sec: clamp_timeout_sec(req.body_timeout_sec),
                routes: clean_routes,
                model_policies: clean_policies,
                clients: clean_clients,
            };
            st.shutdown_tx = Some(tx);
            st.done_rx = Some(done_rx);
        }
        let tls_fp_resp = tls_pair.as_ref().map(|(_, fp, _)| fp.clone()).unwrap_or_default();
        let tls_san_resp = tls_pair.as_ref().map(|(_, _, ips)| ips.clone()).unwrap_or_default();
        let tls_acceptor = tls_pair.map(|(acc, _, _)| acc);
        tokio::spawn(async move {
            let conn_sem = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNS));
            let preauth_sem = Arc::new(Semaphore::new(MAX_PREAUTH_CONNS));
            loop {
                tokio::select! {
                    _ = rx.changed() => { if *rx.borrow() { break; } }
                    acc = listener.accept() => {
                        match acc {
                            Ok((mut sock, peer)) => {
                                let _ = sock.set_nodelay(true);
                                // P0: pre-auth 并发隔离（全局 + 单 IP），未鉴权慢连接
                                // 超限立即 503，不得占满总并发池饿死已鉴权连接
                                let preauth = (
                                    preauth_sem.clone().try_acquire_owned(),
                                    PreauthIpGuard::try_acquire(peer.ip()),
                                    conn_sem.clone().try_acquire_owned(),
                                );
                                match preauth {
                                    (Ok(preauth_permit), Some(ip_guard), Ok(permit)) => {
                                        // P1: 停止时 abort 在飞连接（长流/画图不再跑完扣费）
                                        let mut conn_rx = rx.clone();
                                        let acceptor = tls_acceptor.clone();
                                        tokio::spawn(async move {
                                            let _permit = permit;
                                            if *conn_rx.borrow() { return; }
                                            tokio::select! {
                                                _ = conn_rx.changed() => {}
                                                _ = async move {
                                                    // B7: peek 首字节分流。TLS 开+非回环+明文
                                                    // 拒绝；ClientHello 走 TLS 终止；回环明文不变。
                                                    let lan_tls_now = { GW_STATE.read().await.config.lan_tls };
                                                    let mut first = [0u8; 1];
                                                    let peeked = timeout(Duration::from_secs(HEAD_READ_TIMEOUT_SECS), sock.peek(&mut first)).await;
                                                    let first_byte = match peeked { Ok(Ok(n)) if n > 0 => first[0], _ => return };
                                                    if lan_plaintext_forbidden(lan_tls_now, peer.ip().is_loopback(), first_byte) {
                                                        write_json_error(&mut sock, 403, "lan_plaintext_forbidden", "局域网已开启 TLS 加密，明文 HTTP 已拒绝，请改用 https 并按证书指纹 pinning").await;
                                                        return;
                                                    }
                                                    let stream = if first_byte == 0x16 {
                                                        match acceptor {
                                                            Some(acc) => match timeout(Duration::from_secs(HEAD_READ_TIMEOUT_SECS), acc.accept(sock)).await {
                                                                Ok(Ok(tls)) => GwStream::Tls(Box::new(tls)),
                                                                _ => return,
                                                            },
                                                            None => return,
                                                        }
                                                    } else {
                                                        GwStream::Plain(sock)
                                                    };
                                                    handle_client_conn(stream, peer, preauth_permit, ip_guard).await;
                                                } => {}
                                            }
                                        });
                                    }
                                    _ => {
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
            let _ = done_tx.send(true);
        });
        json!({"ok": true, "running": true, "port": actual_port, "allowLan": req.allow_lan, "lanTls": req.lan_tls, "tlsFingerprint": tls_fp_resp, "tlsSanIps": tls_san_resp, "bindAddr": actual_bind, "autoModels": auto_cnt, "providerModels": pair_cnt}).to_string()
    })
}

pub fn gateway_stop_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let _guard = GW_CTRL_LOCK.lock().await;
        let (prev_tx, prev_done, prev_bind) = { let mut st = GW_STATE.write().await; (st.shutdown_tx.take(), st.done_rx.take(), st.bind_addr.clone()) };
        if !stop_listener_and_wait(prev_tx, prev_done).await {
            let mut st = GW_STATE.write().await;
            st.running = true; st.bind_addr = prev_bind;
            return json!({"ok": false, "running": true, "error": "网关监听未在 5 秒内退出，仍可能在运行，请稍后重试关闭"}).to_string();
        }
        persist_gateway_state(true);
        {
            let mut st = GW_STATE.write().await;
            st.running = false; st.bind_addr.clear();
        }
        if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
        json!({"ok": true, "running": false}).to_string()
    })
}

pub fn gateway_sync_routes_json(req_json: &str) -> String {
    if is_app_locked() { return json!({"ok": false, "error": "app_locked", "reasonCode": "app_locked"}).to_string(); }
    let req: GatewaySyncReq = match serde_json::from_str(req_json) { Ok(r) => r, Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string() };
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async move {
        let _guard = GW_CTRL_LOCK.lock().await;
        let clean_routes = sanitize_routes(req.routes);
        let sync_only_verified = req.only_verified.unwrap_or(true);
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&clean_routes, sync_only_verified);
        let mut st = GW_STATE.write().await;
        if let Some(k) = req.api_key {
            let kt = k.trim();
            if kt.len() >= 16 {
                if !const_time_eq(kt, &st.config.api_key) {
                    if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
                }
                st.config.api_key = kt.to_string();
            }
        }
        if let Some(ak) = req.checkin_ack_key {
            let akt = ak.trim();
            if akt.is_empty() || akt.len() >= 16 {
                if !const_time_eq(akt, &st.config.checkin_ack_key) {
                    if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
                }
                st.config.checkin_ack_key = akt.to_string();
            }
        }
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
        if let Some(mp) = req.model_policies { st.config.model_policies = sanitize_model_policies(mp); }
        if let Some(cl) = req.clients { st.config.clients = sanitize_clients(cl); }
        st.config.routes = clean_routes;
        json!({"ok": true, "running": st.running, "routeCount": st.config.routes.len(), "autoModels": auto_cnt, "providerModels": pair_cnt}).to_string()
    })
}

/// Read-only single-source-of-truth route dry-run inspector (returns exact Rust candidate order & breaker state, zero secrets).
pub fn gateway_dry_run_route_json(payload_json: &str) -> String {
    if is_app_locked() {
        return json!({"ok": false, "error": "app_locked"}).to_string();
    }
    let req: Value = serde_json::from_str(payload_json).unwrap_or_else(|_| json!({}));
    let model = req.get("model").and_then(|v| v.as_str()).unwrap_or("").trim();
    if model.is_empty() {
        return json!({"ok": false, "error": "empty_model"}).to_string();
    }
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let st = GW_STATE.read().await;
        let now = now_ms();
        let (cands, _aff) = resolve_candidates(&st.config, model, "");
        let (pol_used, _) = effective_policy_for_model(&st.config, model);
        let items: Vec<Value> = cands.iter().enumerate().map(|(idx, c)| {
            let ck = format!("{}|{}", c.route.route_key(), c.actual_model);
            let brk_open = breaker_is_open(&ck, now);
            json!({
                "rank": idx + 1,
                "stId": c.route.st_id,
                "acctId": c.route.acct_id,
                "stName": c.route.st_name,
                "actualModel": c.actual_model,
                "verified": c.verified,
                "latencyMs": c.route.latency_ms,
                "breakerOpen": brk_open,
            })
        }).collect();
        json!({
            "ok": true,
            "model": model,
            "policyUsed": pol_used,
            "strategy": st.config.strategy,
            "candidates": items,
            "routeCount": st.config.routes.len(),
        }).to_string()
    })
}

pub fn gateway_status_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let st = GW_STATE.read().await;
        let (auto_cnt, pair_cnt) = summarize_exposed_models(&st.config.routes, st.config.only_verified);
        let logs: Vec<GatewayLogItem> = st.logs.iter().cloned().collect();
        let mut st_stats = Map::new();
        for ent in STATION_STATS.iter() { if let Ok(v) = serde_json::to_value(ent.value()) { st_stats.insert(ent.key().clone(), v); } }
        let mut client_usage_map = Map::new();
        for ent in CLIENT_USAGE_MAP.iter() { if let Ok(v) = serde_json::to_value(ent.value()) { client_usage_map.insert(ent.key().clone(), v); } }
        json!({
            "ok": true, "running": st.running, "startedAt": st.started_at, "port": st.config.port,
            "allowLan": st.config.allow_lan, "lanTls": st.config.lan_tls, "tlsFingerprint": st.config.tls_fingerprint, "tlsSanIps": st.config.tls_san_ips, "bindAddr": st.bind_addr, "strategy": st.config.strategy,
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
            "stationStats": Value::Object(st_stats), "liveVerified": snapshot_live_verified(), "clientUsage": Value::Object(client_usage_map), "logs": logs,
            "externalCheckinAcks": snapshot_external_checkin_acks()
        }).to_string()
    })
}

pub fn gateway_clear_logs_json() -> String {
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let mut st = GW_STATE.write().await;
        st.logs.clear(); COOLDOWN_MAP.clear(); STATION_COOLDOWN_MAP.clear(); FAIL_STREAK_MAP.clear(); AFFINITY_MAP.clear(); STATION_STATS.clear(); LIVE_VERIFIED_MAP.clear(); LEARNED_SHAPE_MAP.clear(); STREAM_ONLY_MAP.clear(); REQUIRE_TOOLS_MAP.clear(); BREAKER_MAP.clear(); RPM_MAP.clear(); KEY_COOLDOWN_MAP.clear(); FAIRNESS_MAP.clear();
        if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
        STATE_FILE_CORRUPT.store(false, Ordering::Release);
        persist_gateway_state(true);
        json!({"ok": true}).to_string()
    })
}


fn build_self_test_probe_models(parsed: &Value, has_auto: bool, limit: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let push_uniq = |id: &str, out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>| {
        if out.len() >= limit { return; }
        let k = id.to_ascii_lowercase();
        if !k.is_empty() && seen.insert(k) {
            out.push(id.to_string());
        }
    };
    if has_auto {
        push_uniq("auto", &mut out, &mut seen);
    }
    let ids: Vec<String> = parsed.get("data")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.get("id").and_then(|s| s.as_str()))
                .filter(|id| !id.eq_ignore_ascii_case("auto") && !is_image_model(id) && !is_embedding_model(id))
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    // 1. 按不同站点前缀轮询直连模型（slug/model），确保不会卡死在同一个异常站点
    let mut by_station: Vec<(String, Vec<String>)> = Vec::new();
    let mut auto_slash: Vec<String> = Vec::new();
    let mut bare_models: Vec<String> = Vec::new();
    for id in &ids {
        if let Some((prefix, _rest)) = id.split_once('/') {
            if prefix.eq_ignore_ascii_case("auto") {
                auto_slash.push(id.clone());
            } else {
                let pk = prefix.to_ascii_lowercase();
                if let Some(entry) = by_station.iter_mut().find(|(k, _)| *k == pk) {
                    entry.1.push(id.clone());
                } else {
                    by_station.push((pk, vec![id.clone()]));
                }
            }
        } else {
            bare_models.push(id.clone());
        }
    }
    let mut round = 0usize;
    while out.len() < limit {
        let mut added_any = false;
        for (_, list) in &by_station {
            if let Some(m) = list.get(round) {
                push_uniq(m, &mut out, &mut seen);
                added_any = true;
                if out.len() >= limit { break; }
            }
        }
        if !added_any { break; }
        round += 1;
    }
    for m in &auto_slash {
        if out.len() >= limit { break; }
        push_uniq(m, &mut out, &mut seen);
    }
    for m in &bare_models {
        if out.len() >= limit { break; }
        push_uniq(m, &mut out, &mut seen);
    }
    out
}

fn extract_self_test_error_snippet(body: &str, attempts: &str) -> String {
    let mut msg = String::new();
    let trimmed = body.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if let Some(s) = v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            msg = s.trim().to_string();
        } else if let Some(s) = v.get("error").and_then(|e| e.as_str()) {
            msg = s.trim().to_string();
        } else if let Some(s) = v.get("message").and_then(|m| m.as_str()) {
            msg = s.trim().to_string();
        }
    }
    if msg.is_empty() && !attempts.trim().is_empty() {
        msg = format!("路径 {}", attempts.trim());
    }
    if msg.chars().count() > 72 {
        let short: String = msg.chars().take(70).collect();
        format!("{}…", short)
    } else {
        msg
    }
}

/* 网关自检卡死修复（Rust 侧）：总截止 + 真取消 + 进度。
   旧版串行最长约144s（鉴权4+模型列表8+6模型×22）且无取消，
   JS 同步等待整段冻屏。现 JS 异步下发，本侧再给硬边界：
   总截止90s、取消标志在读切片/探针间隙检查、进度可轮询、
   并发自检只允许一个。 */
const SELF_TEST_TOTAL_SECS: u64 = 90;
static SELF_TEST_CANCEL: AtomicBool = AtomicBool::new(false);
static SELF_TEST_RUNNING: AtomicBool = AtomicBool::new(false);
static SELF_TEST_PROGRESS: Lazy<std::sync::Mutex<(String, usize, usize, String)>> =
    Lazy::new(|| std::sync::Mutex::new((String::new(), 0, 0, String::new())));

fn set_self_test_progress(phase: &str, tried: usize, total: usize, model: &str) {
    if let Ok(mut g) = SELF_TEST_PROGRESS.lock() {
        *g = (phase.to_string(), tried, total, model.to_string());
    }
}

pub fn gateway_self_test_cancel_json() -> String {
    SELF_TEST_CANCEL.store(true, Ordering::SeqCst);
    json!({"ok": true, "cancelled": true,
           "running": SELF_TEST_RUNNING.load(Ordering::SeqCst)}).to_string()
}

pub fn gateway_self_test_progress_json() -> String {
    let (phase, tried, total, model) = SELF_TEST_PROGRESS.lock()
        .map(|g| g.clone()).unwrap_or_default();
    json!({"ok": true, "running": SELF_TEST_RUNNING.load(Ordering::SeqCst),
           "phase": phase, "tried": tried, "total": total, "model": model}).to_string()
}

struct SelfTestRunGuard;
impl Drop for SelfTestRunGuard {
    fn drop(&mut self) {
        SELF_TEST_RUNNING.store(false, Ordering::SeqCst);
        set_self_test_progress("done", 0, 0, "");
    }
}
struct SelfTestActiveGuard;
impl Drop for SelfTestActiveGuard {
    fn drop(&mut self) { SELF_TEST_ACTIVE.fetch_sub(1, Ordering::Relaxed); }
}

/// 分片读到 EOF/上限/单项超时；每 250ms 检查取消与总截止。
/// 返回 (数据, 状态) 状态: eof|cap|op_timeout|cancelled|timeout。
/// op_timeout 保留已读部分（与旧版超时后解析部分回包一致）。
/// Q P0-E：结构化解析 SSE data 行，只认真实生成增量路径
/// （choices.delta.content/reasoning_content、Responses delta、
/// Anthropic content_block_delta、Gemini parts），错误信封里的
/// text/content、回显、ping 不算通。自检口径=流式生成已开始，
/// 推理增量算生成开始（不等整段正文，避免旗舰推理 ping 拖 15s+）。
fn self_test_sse_visible(text: &str) -> bool {
    fn non_empty(v: Option<&Value>) -> bool {
        v.and_then(|x| x.as_str()).map(|t| !t.is_empty()).unwrap_or(false)
    }
    for line in text.lines() {
        let Some(data) = line.trim().strip_prefix("data:") else { continue };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" { continue }
        let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
        if v.get("error").is_some() { continue }
        if let Some(choices) = v.get("choices").and_then(|c| c.as_array()) {
            for ch in choices {
                let d = ch.get("delta");
                if non_empty(d.and_then(|d| d.get("content")))
                    || non_empty(d.and_then(|d| d.get("reasoning_content")))
                    || non_empty(ch.get("text")) {
                    return true;
                }
            }
        }
        let typ = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        if (typ == "response.output_text.delta"
            || typ == "response.reasoning_summary_text.delta"
            || typ == "response.reasoning_text.delta")
            && non_empty(v.get("delta")) {
            return true;
        }
        if typ == "content_block_delta" {
            let d = v.get("delta");
            if non_empty(d.and_then(|d| d.get("text")))
                || non_empty(d.and_then(|d| d.get("thinking"))) {
                return true;
            }
        }
        if let Some(cands) = v.get("candidates").and_then(|c| c.as_array()) {
            for cand in cands {
                if let Some(parts) = cand.pointer("/content/parts").and_then(|x| x.as_array()) {
                    if parts.iter().any(|part| non_empty(part.get("text"))) { return true; }
                }
            }
        }
    }
    false
}

async fn read_self_test_to_end(
    stream: &mut TcpStream,
    cap: usize,
    op_deadline: tokio::time::Instant,
    total_deadline: tokio::time::Instant,
) -> (Vec<u8>, &'static str) {
    read_self_test_inner(stream, cap, op_deadline, total_deadline, false).await
}

async fn read_self_test_inner(
    stream: &mut TcpStream,
    cap: usize,
    op_deadline: tokio::time::Instant,
    total_deadline: tokio::time::Instant,
    early_terminal: bool,
) -> (Vec<u8>, &'static str) {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 16384];
    loop {
        if SELF_TEST_CANCEL.load(Ordering::SeqCst) { return (buf, "cancelled"); }
        let now = tokio::time::Instant::now();
        if now >= total_deadline { return (buf, "timeout"); }
        if now >= op_deadline { return (buf, "op_timeout"); }
        if buf.len() >= cap { return (buf, "cap"); }
        let slice = Duration::from_millis(250)
            .min(total_deadline.saturating_duration_since(now))
            .min(op_deadline.saturating_duration_since(now));
        match timeout(slice, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => return (buf, "eof"),
            Ok(Ok(n)) => {
                let take = n.min(cap.saturating_sub(buf.len()));
                buf.extend_from_slice(&chunk[..take]);
                // 慢流提级：终局标记已到就不再等 EOF/18s 上限，
                // 上游 keep-alive 拖尾不该拖住自检结论。
                if early_terminal {
                    let text = String::from_utf8_lossy(&buf);
                    // 自检只证流式通：首个可见/推理增量一到即结论，
                    // 不等整段生成完（旗舰推理模型 ping 能拖 15s+，真机反馈变慢）。
                    if text.contains("[DONE]") || text.contains("\"finish_reason\"")
                        || text.contains("message_stop") || text.contains("response.completed")
                        || self_test_sse_visible(&text) {
                        return (buf, "terminal");
                    }
                }
            }
            Ok(Err(_)) => return (buf, "eof"),
            Err(_) => continue,
        }
    }
}

fn self_test_abort_json(kind: &str, auth_guard_ok: bool, exposed: usize, tried: usize) -> String {
    if kind == "cancelled" {
        json!({"ok": false, "cancelled": true, "error": "已取消连通测试",
               "chatOk": false, "authGuardOk": auth_guard_ok,
               "exposedCount": exposed, "triedCount": tried}).to_string()
    } else {
        json!({"ok": false, "timedOut": true,
               "error": format!("自检超时（{}秒未完成，已停止）", SELF_TEST_TOTAL_SECS),
               "chatError": format!("自检超时（{}秒未完成，已停止）", SELF_TEST_TOTAL_SECS),
               "chatOk": false, "authGuardOk": auth_guard_ok,
               "exposedCount": exposed, "triedCount": tried}).to_string()
    }
}

pub fn gateway_self_test_json() -> String {
    if SELF_TEST_RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return json!({"ok": false, "error": "连通测试已在进行中，请等待完成或先取消"}).to_string();
    }
    let _run_guard = SelfTestRunGuard;
    SELF_TEST_CANCEL.store(false, Ordering::SeqCst);
    set_self_test_progress("auth", 0, 0, "");
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let total_deadline = tokio::time::Instant::now() + Duration::from_secs(SELF_TEST_TOTAL_SECS);
        let remain = |cap_secs: u64| -> Duration {
            Duration::from_secs(cap_secs)
                .min(total_deadline.saturating_duration_since(tokio::time::Instant::now()))
        };
        let (running, port, api_key) = { let st = GW_STATE.read().await; (st.running, st.config.port, st.config.api_key.clone()) };
        if !running || port == 0 { return json!({"ok": false, "error": "本地聚合网关尚未开启"}).to_string(); }
        let t0 = now_ms();
        let addr = format!("127.0.0.1:{}", port);
        // 1) 鉴权拦截检查
        let mut auth_guard_ok = false;
        if let Ok(Ok(mut s_unauth)) = timeout(remain(2), TcpStream::connect(&addr)).await {
            let raw_u = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", port);
            if s_unauth.write_all(raw_u.as_bytes()).await.is_ok() {
                let op_dl = tokio::time::Instant::now() + remain(2);
                let (ubuf, st_u) = read_self_test_to_end(&mut s_unauth, 64 * 1024, op_dl, total_deadline).await;
                if st_u == "cancelled" || st_u == "timeout" {
                    return self_test_abort_json(st_u, auth_guard_ok, 0, 0);
                }
                if String::from_utf8_lossy(&ubuf).starts_with("HTTP/1.1 401") { auth_guard_ok = true; }
            }
        }
        if SELF_TEST_CANCEL.load(Ordering::SeqCst) {
            return self_test_abort_json("cancelled", auth_guard_ok, 0, 0);
        }
        // 2) 模型列表
        set_self_test_progress("models", 0, 0, "");
        let mut sock = match timeout(remain(4), TcpStream::connect(&addr)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => return json!({"ok": false, "error": format!("连接本地端口失败: {}", e)}).to_string(),
            Err(_) => {
                if tokio::time::Instant::now() >= total_deadline {
                    return self_test_abort_json("timeout", auth_guard_ok, 0, 0);
                }
                return json!({"ok": false, "error": "连接本地端口超时"}).to_string();
            }
        };
        let req_raw = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n", port, api_key);
        if sock.write_all(req_raw.as_bytes()).await.is_err() { return json!({"ok": false, "error": "发送自检请求失败"}).to_string(); }
        let op_dl = tokio::time::Instant::now() + remain(4);
        let (resp_buf, st_m) = read_self_test_to_end(&mut sock, 1024 * 1024, op_dl, total_deadline).await;
        if st_m == "cancelled" || st_m == "timeout" {
            return self_test_abort_json(st_m, auth_guard_ok, 0, 0);
        }
        let ms = now_ms().saturating_sub(t0);
        let resp_str = String::from_utf8_lossy(&resp_buf);
        let (head, body) = match resp_str.split_once("\r\n\r\n") { Some(p) => p, None => return json!({"ok": false, "error": "自检回包格式异常"}).to_string() };
        let status_code = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
        if status_code != 200 { return json!({"ok": false, "status": status_code, "ms": ms, "error": format!("本地自检返回 HTTP {}", status_code)}).to_string(); }
        let parsed: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
        let total_exposed = parsed.get("data").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
        let has_auto = parsed.get("data").and_then(|v| v.as_array()).map(|a| a.iter().any(|x| x.get("id").and_then(|s| s.as_str()) == Some("auto"))).unwrap_or(false);
        // 最终包C+：自测与真实口径一致——按不同站点轮询最多 6 个已暴露聊天模型真发流式 ping，
        // 避免单个故障首选导致误报「网关自检失败」，同时若全部真不通则透出真实上游报错原因。
        let probe_models = build_self_test_probe_models(&parsed, has_auto, 6);
        SELF_TEST_ACTIVE.fetch_add(1, Ordering::Relaxed);
        let _active_guard = SelfTestActiveGuard;
        let (mut chat_ok, mut chat_status, mut chat_ms, mut chat_route, mut chat_err) = (false, 0u16, 0u64, String::new(), String::new());
        let mut used_model = String::new();
        let mut tried_count: usize = 0;
        if probe_models.is_empty() {
            chat_err = "暂无可暴露聊天模型，未真发聊天自检".to_string();
        } else {
            for cand_model in &probe_models {
                if SELF_TEST_CANCEL.load(Ordering::SeqCst) {
                    return self_test_abort_json("cancelled", auth_guard_ok, total_exposed, tried_count);
                }
                if tokio::time::Instant::now() >= total_deadline {
                    return self_test_abort_json("timeout", auth_guard_ok, total_exposed, tried_count);
                }
                tried_count += 1;
                used_model = cand_model.clone();
                set_self_test_progress("chat", tried_count, probe_models.len(), cand_model);
                let chat_t0 = now_ms();
                let chat_body = json!({"model": cand_model, "stream": true, "max_tokens": 64,
                    "messages": [{"role": "user", "content": "ping"}]}).to_string();
                match timeout(remain(4), TcpStream::connect(&addr)).await {
                    Ok(Ok(mut cs)) => {
                        let raw_c = format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nAccept: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            port, api_key, chat_body.len(), chat_body);
                        if cs.write_all(raw_c.as_bytes()).await.is_ok() {
                            let op_dl = tokio::time::Instant::now() + remain(18);
                            let (cbuf, st_c) = read_self_test_inner(&mut cs, 2 * 1024 * 1024, op_dl, total_deadline, true).await;
                            if st_c == "cancelled" || st_c == "timeout" {
                                return self_test_abort_json(st_c, auth_guard_ok, total_exposed, tried_count);
                            }
                            chat_ms = now_ms().saturating_sub(chat_t0);
                            let cstr = String::from_utf8_lossy(&cbuf);
                            chat_status = cstr.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|x| x.parse::<u16>().ok()).unwrap_or(0);
                            let mut hdr_route = String::new();
                            let mut hdr_model = String::new();
                            let mut hdr_attempts = String::new();
                            for line in cstr.lines() {
                                let low = line.to_ascii_lowercase();
                                if low.starts_with("x-mirror-route:") { hdr_route = line.split_once(':').map(|x| x.1.trim().to_string()).unwrap_or_default(); }
                                else if low.starts_with("x-mirror-model:") { hdr_model = line.split_once(':').map(|x| x.1.trim().to_string()).unwrap_or_default(); }
                                else if low.starts_with("x-mirror-attempts:") { hdr_attempts = line.split_once(':').map(|x| x.1.trim().to_string()).unwrap_or_default(); }
                                if line.is_empty() { break; }
                            }
                            let cbody = cstr.split_once("\r\n\r\n").map(|p| p.1).unwrap_or("");
                            let has_sse = cbody.contains("data:");
                            let has_terminal = cbody.contains("[DONE]") || cbody.contains("\"finish_reason\"") || cbody.contains("message_stop") || cbody.contains("response.completed");
                            chat_ok = chat_status == 200 && has_sse && (has_terminal || self_test_sse_visible(cbody));
                            if chat_ok {
                                chat_route = hdr_route;
                                if !hdr_model.is_empty() { used_model = hdr_model; }
                                chat_err.clear();
                                break;
                            } else {
                                let detail = extract_self_test_error_snippet(cbody, &hdr_attempts);
                                chat_err = if detail.is_empty() {
                                    format!("流式聊天自检未通 HTTP {}（模型 {} · sse={} terminal={}）", chat_status, cand_model, has_sse, has_terminal)
                                } else {
                                    format!("流式聊天自检未通 HTTP {}（模型 {} · {}）", chat_status, cand_model, detail)
                                };
                            }
                        } else {
                            chat_err = format!("发送流式聊天自检失败（模型 {}）", cand_model);
                        }
                    }
                    _ => {
                        if tokio::time::Instant::now() >= total_deadline {
                            return self_test_abort_json("timeout", auth_guard_ok, total_exposed, tried_count);
                        }
                        chat_err = "连接本地端口失败（聊天自检）".to_string();
                        break;
                    }
                }
            }
            if !chat_ok && tried_count > 1 && !chat_err.is_empty() {
                chat_err = format!("已实测 {} 个模型均未通 · 末次{}", tried_count, chat_err);
            }
        }
        json!({"ok": chat_ok, "status": status_code, "ms": ms, "exposedCount": total_exposed, "hasAuto": has_auto,
            "authGuardOk": auth_guard_ok, "chatOk": chat_ok, "chatStatus": chat_status, "chatMs": chat_ms,
            "chatModel": used_model, "chatRoute": chat_route, "chatError": chat_err, "triedCount": tried_count}).to_string()
    })
}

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
        assert_eq!(status_v["stationStats"]["s_paid::default"]["okReq"], 1);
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
            auto_continue: false, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
            routes: vec![r], model_policies: Vec::new(), clients: Vec::new(),
        };
        let (auto_cands, _) = resolve_candidates(&cfg, "auto", "");
        assert_eq!(auto_cands.len(), 1);
        assert_eq!(auto_cands[0].actual_model, "gpt-4o");
        // auto/<生图> 聊天用途拒绝；生图端点（resolve_image_candidates）仍可显式选
        assert!(resolve_candidates(&cfg, "auto/gpt-image-1", "").0.is_empty());
        let img_cands = resolve_image_candidates(&cfg, "auto/gpt-image-1");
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
            auto_continue: false, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
            routes: vec![r], model_policies: Vec::new(), clients: Vec::new(),
        };
        let img_auto = resolve_image_candidates(&cfg, "auto");
        assert_eq!(img_auto.len(), 1);
        assert_eq!(img_auto[0].actual_model, "gpt-image-1");
        assert!(resolve_image_candidates(&cfg, "gpt-4o").is_empty());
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

            // 8 条慢连接（请求头不发完）占满单 IP pre-auth 配额后，
            // 第 9 条应立即 503，而不是进入 64 并发池慢慢等
            let mut slow: Vec<TcpStream> = Vec::new();
            for _ in 0..8 {
                let mut c = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
                c.write_all(format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n", gw_port).as_bytes()).await.unwrap();
                slow.push(c);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
            let mut ninth = TcpStream::connect(format!("127.0.0.1:{}", gw_port)).await.unwrap();
            ninth.write_all(format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer sk-jz-preauth-test123\r\nConnection: close\r\n\r\n", gw_port).as_bytes()).await.unwrap();
            let mut buf9 = Vec::new();
            let _ = timeout(Duration::from_secs(3), ninth.read_to_end(&mut buf9)).await;
            assert!(String::from_utf8_lossy(&buf9).starts_with("HTTP/1.1 503"), "9th pre-auth conn not shed: {}", String::from_utf8_lossy(&buf9));
            drop(ninth);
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
}
