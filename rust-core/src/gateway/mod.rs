use crate::http::{check_proxy_dns_ssrf, get_or_build_client_with_timeout};
use crate::protocol::{build_client_headers_json, CHERRY_STUDIO_UA, CLAUDE_CLI_UA, CLINE_UA, CODEX_CLI_UA, COPILOT_UA, CURSOR_UA, GROK_CLI_UA, KILO_CODE_UA, OPENAI_JS_UA, OPENCODE_UA, QODER_UA, ROO_CODE_UA, TRAE_UA};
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
const MAX_PREAUTH_CONNS: usize = 32;
const MAX_PREAUTH_PER_IP: usize = 8;
const MAX_PREAUTH_PER_LOOPBACK_IP: usize = 32;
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
    pub model_probes: BTreeMap<String, Value>,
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

/// 虚拟模型别名 / 场景预设（例如 dsh-main / fast / coding）：
/// 客户端固定填别名，网关自动映射到目标模型与优先站点/策略，并默认暴露在 /v1/models。
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelAliasRule {
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub target_model: String,
    #[serde(default)]
    pub strategy: String,
    #[serde(default)]
    pub preferred_routes: Vec<String>,
    #[serde(default)]
    pub prefer_same_protocol: bool,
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
    fn probe_slot_for(&self, model: &str) -> Option<&Map<String, Value>> {
        if let Some(v) = self.model_probes.get(model).and_then(|v| v.as_object()) {
            return Some(v);
        }
        let want_low = model.trim().to_ascii_lowercase();
        if !want_low.is_empty() {
            for (k, v) in &self.model_probes {
                if k.trim().to_ascii_lowercase() == want_low {
                    if let Some(obj) = v.as_object() {
                        return Some(obj);
                    }
                }
            }
        }
        let fk = family_key_of(model);
        self.probe_cache.get(fk).and_then(|v| v.as_object())
    }
    fn is_probe_stream_only(&self, model: &str) -> bool {
        self.probe_slot_for(model)
            .and_then(|s| s.get("streamOnly"))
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
        if let Some(s) = self.probe_slot_for(model).and_then(|m| m.get("shape")).and_then(|v| v.as_str()) {
            let st = s.trim().to_ascii_lowercase();
            if !st.is_empty() { return st; }
        }
        let fkey = format!("{}|@{}", rk, fk);
        if let Some(ls) = LEARNED_SHAPE_MAP.get(&fkey) {
            return (*ls.value()).to_string();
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
    #[serde(default = "def_header_profile")]
    pub client_header_profile: String,
    #[serde(default = "def_true")]
    pub turn_limit_guard: bool,
    #[serde(default = "def_turn_fold_threshold")]
    pub turn_fold_threshold: u32,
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
    pub model_aliases: Vec<ModelAliasRule>,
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
    pub client_header_profile: Option<String>,
    #[serde(default)]
    pub turn_limit_guard: Option<bool>,
    #[serde(default)]
    pub turn_fold_threshold: Option<u32>,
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
    pub model_aliases: Option<Vec<ModelAliasRule>>,
    #[serde(default)]
    pub clients: Option<Vec<GatewayClientRule>>,
}

fn def_port() -> u16 { 18080 }
fn def_strategy() -> String { "smart".to_string() }
fn def_header_profile() -> String { "auto".to_string() }
fn def_turn_fold_threshold() -> u32 { 80 }
fn clamp_turn_fold_threshold(v: u32) -> u32 {
    if v == 0 { 0 } else { v.clamp(20, 200) }
}
fn normalize_header_profile(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-cli" => "claude".to_string(),
        "opencode" => "opencode".to_string(),
        "codex" | "codex-cli" => "codex".to_string(),
        "cherry" | "cherry-studio" => "cherry".to_string(),
        "cursor" => "cursor".to_string(),
        "cline" => "cline".to_string(),
        "roo" | "roo-code" | "roocode" => "roo".to_string(),
        "kilo" | "kilo-code" | "kilocode" => "kilo".to_string(),
        "copilot" | "github-copilot" => "copilot".to_string(),
        "grok-cli" | "grok" => "grok-cli".to_string(),
        "trae" => "trae".to_string(),
        "qoder" => "qoder".to_string(),
        "minimal" | "openai" => "minimal".to_string(),
        _ => "auto".to_string(),
    }
}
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
    #[serde(default)]
    pub cached_tokens: u64,
    #[serde(default)]
    pub finish_reason: String,
    #[serde(default)]
    pub route_mode: String,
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
    client_header_profile: String,
    turn_limit_guard: bool,
    turn_fold_threshold: u32,
    connect_timeout_sec: u64, first_byte_timeout_sec: u64, idle_timeout_sec: u64, body_timeout_sec: u64,
    routes: Vec<GatewayRouteEntry>,
    model_policies: Vec<ModelPolicyRule>,
    model_aliases: Vec<ModelAliasRule>,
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
    running: bool, started_at: u64, bind_addr: String, requested_port: u16, port_fallback: bool, config: RuntimeConfig,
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
            running: false, started_at: 0, bind_addr: String::new(), requested_port: 18080, port_fallback: false,
            config: RuntimeConfig {
                port: 18080, allow_lan: false, lan_tls: false, tls_fingerprint: String::new(), tls_san_ips: Vec::new(), api_key: String::new(), checkin_ack_key: String::new(), strategy: "smart".to_string(),
                affinity: true, failover: true, only_verified: true, cross_protocol: true,
                auto_continue: false, client_header_profile: "auto".to_string(), turn_limit_guard: true, turn_fold_threshold: 80, connect_timeout_sec: 0, first_byte_timeout_sec: 0, idle_timeout_sec: 0, body_timeout_sec: 0,
                routes: Vec::new(), model_policies: Vec::new(), model_aliases: Vec::new(), clients: Vec::new(),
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
    format!("Access-Control-Allow-Origin: {}\r\nVary: Origin\r\nAccess-Control-Allow-Headers: authorization, content-type, x-api-key, api-key, x-goog-api-key, anthropic-version, anthropic-beta, openai-beta, idempotency-key, x-session-id, x-claude-code-session-id\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Max-Age: 600\r\n", origin.replace(['\r', '\n'], ""))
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
static ROUTE_PARAM_COMPAT_MAP: Lazy<DashMap<String, (String, u64)>> = Lazy::new(DashMap::new);
const MAX_PARAM_COMPAT_ENTRIES: usize = 512;
// 全客户端自动请求头自学习（站点 × 模型族，24h 有效，命中 403/拒收后自动换头记住可用档案）
const MAX_LEARNED_HDR_ENTRIES: usize = 256;
static LEARNED_HEADER_PROFILE_MAP: Lazy<DashMap<String, (String, u64)>> = Lazy::new(DashMap::new);
// 长对话突破 100 轮限制：按 (route_key, client_session_fp) 追踪上游会话分代 epoch 与已用轮数
const MAX_SESSION_EPOCH_ENTRIES: usize = 512;
const SESSION_EPOCH_TTL_MS: u64 = 24 * 3600 * 1000;
static SESSION_EPOCH_MAP: Lazy<DashMap<String, (u32, u32, u64)>> = Lazy::new(DashMap::new);

fn session_epoch_key(rk: &str, session_fp: &str) -> String {
    let fp = if session_fp.trim().is_empty() { "default" } else { session_fp.trim() };
    format!("{}|{}", rk, fp)
}
fn current_session_epoch(rk: &str, session_fp: &str) -> u32 {
    if rk.is_empty() { return 0; }
    let now = now_ms();
    let k = session_epoch_key(rk, session_fp);
    if let Some(ent) = SESSION_EPOCH_MAP.get(&k) {
        if ent.value().2 > now {
            return ent.value().0;
        }
    }
    0
}
fn bump_session_epoch(rk: &str, session_fp: &str) -> u32 {
    if rk.is_empty() { return 1; }
    let now = now_ms();
    let exp = now.saturating_add(SESSION_EPOCH_TTL_MS);
    let k = session_epoch_key(rk, session_fp);
    let next_ep = {
        let mut ent = SESSION_EPOCH_MAP.entry(k).or_insert((0, 0, exp));
        let cur = if ent.2 > now { ent.0 } else { 0 };
        let nxt = cur.saturating_add(1);
        *ent = (nxt, 0, exp);
        nxt
    };
    if SESSION_EPOCH_MAP.len() > MAX_SESSION_EPOCH_ENTRIES {
        SESSION_EPOCH_MAP.retain(|_, (_, _, e)| *e > now);
    }
    next_ep
}
fn record_session_epoch_turn(rk: &str, session_fp: &str, auto_rotate_at: u32) {
    if rk.is_empty() { return; }
    let now = now_ms();
    let exp = now.saturating_add(SESSION_EPOCH_TTL_MS);
    let k = session_epoch_key(rk, session_fp);
    let mut ent = SESSION_EPOCH_MAP.entry(k).or_insert((0, 0, exp));
    if ent.2 <= now {
        *ent = (0, 0, exp);
    }
    ent.1 = ent.1.saturating_add(1);
    ent.2 = exp;
    if auto_rotate_at > 0 && ent.1 >= auto_rotate_at {
        ent.0 = ent.0.saturating_add(1);
        ent.1 = 0;
    }
}
// 公益站并发感知：实时追踪每站点在途请求数，RAII Drop 自动释放（客户端断连即时释放并发位）
static IN_FLIGHT_MAP: Lazy<DashMap<String, AtomicUsize>> = Lazy::new(DashMap::new);

// v8: Pre-serialized /v1/models response cache keyed by client scope + config revision
static MODELS_CACHE_REV: AtomicU64 = AtomicU64::new(1);
static MODELS_LIST_CACHE: Lazy<DashMap<String, (u64, String)>> = Lazy::new(DashMap::new);

fn bump_models_cache_rev() {
    MODELS_CACHE_REV.fetch_add(1, Ordering::Release);
    MODELS_LIST_CACHE.clear();
}

#[derive(Clone, Debug)]
struct ActiveRequestEntry {
    id: u64,
    started_at: u64,
    path: String,
    requested_model: String,
    actual_model: String,
    station_name: String,
    stream: bool,
    stage: String,
    ttft_ms: u64,
    client_name: String,
    attempts: String,
}

static ACTIVE_REQUEST_SEQ: AtomicU64 = AtomicU64::new(1);
static ACTIVE_REQUESTS: Lazy<DashMap<u64, ActiveRequestEntry>> = Lazy::new(DashMap::new);

struct ActiveRequestGuard(u64);

impl ActiveRequestGuard {
    fn begin(path: &str, requested_model: &str, stream: bool, client_name: &str) -> Self {
        let id = ACTIVE_REQUEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let now = now_ms();
        if ACTIVE_REQUESTS.len() > 256 {
            ACTIVE_REQUESTS.retain(|_, v| now.saturating_sub(v.started_at) < 30 * 60 * 1000);
        }
        ACTIVE_REQUESTS.insert(id, ActiveRequestEntry {
            id,
            started_at: now,
            path: path.to_string(),
            requested_model: requested_model.to_string(),
            actual_model: requested_model.to_string(),
            station_name: String::new(),
            stream,
            stage: "routing".to_string(),
            ttft_ms: 0,
            client_name: client_name.to_string(),
            attempts: String::new(),
        });
        Self(id)
    }

    fn update_attempt(&self, station_name: &str, actual_model: &str, stage: &str, attempts: &str) {
        if let Some(mut ent) = ACTIVE_REQUESTS.get_mut(&self.0) {
            if !station_name.is_empty() { ent.station_name = station_name.to_string(); }
            if !actual_model.is_empty() { ent.actual_model = actual_model.to_string(); }
            if !stage.is_empty() { ent.stage = stage.to_string(); }
            if !attempts.is_empty() { ent.attempts = attempts.to_string(); }
        }
    }

    fn mark_streaming(&self, ttft_ms: u64, stage: &str) {
        if let Some(mut ent) = ACTIVE_REQUESTS.get_mut(&self.0) {
            if ttft_ms > 0 && ent.ttft_ms == 0 { ent.ttft_ms = ttft_ms; }
            ent.stage = stage.to_string();
        }
    }
}

impl Drop for ActiveRequestGuard {
    fn drop(&mut self) {
        ACTIVE_REQUESTS.remove(&self.0);
    }
}

fn snapshot_active_requests() -> Vec<Value> {
    let now = now_ms();
    let mut list: Vec<ActiveRequestEntry> = ACTIVE_REQUESTS.iter().map(|e| e.value().clone()).collect();
    list.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    list.into_iter().take(40).map(|e| json!({
        "id": e.id,
        "startedAt": e.started_at,
        "elapsedMs": now.saturating_sub(e.started_at),
        "path": e.path,
        "requestedModel": e.requested_model,
        "actualModel": e.actual_model,
        "stationName": e.station_name,
        "stream": e.stream,
        "stage": e.stage,
        "ttftMs": e.ttft_ms,
        "clientName": e.client_name,
        "attempts": e.attempts,
    })).collect()
}

fn total_in_flight_count() -> usize {
    let active_n = ACTIVE_REQUESTS.len();
    let map_n: usize = IN_FLIGHT_MAP.iter().map(|e| e.value().load(Ordering::Relaxed)).sum();
    active_n.max(map_n)
}

fn total_recent_rpm(now: u64) -> usize {
    let cutoff = now.saturating_sub(RPM_WINDOW_MS);
    let mut sum = 0usize;
    for ent in RPM_MAP.iter() {
        for &ts in ent.value().iter() {
            if ts >= cutoff { sum += 1; }
        }
    }
    sum
}

fn resolve_station_name_for_rk(routes: &[GatewayRouteEntry], rk: &str) -> String {
    if let Some(r) = routes.iter().find(|r| r.route_key() == rk) {
        if !r.st_name.trim().is_empty() { return r.st_name.clone(); }
    }
    let st_prefix = rk.split('|').next().unwrap_or(rk);
    if let Some(r) = routes.iter().find(|r| r.st_id == st_prefix) {
        if !r.st_name.trim().is_empty() { return r.st_name.clone(); }
    }
    st_prefix.to_string()
}

fn split_ck_parts(ck: &str) -> (String, String) {
    let parts: Vec<&str> = ck.splitn(3, '|').collect();
    if parts.len() == 3 {
        (format!("{}|{}", parts[0], parts[1]), parts[2].to_string())
    } else if parts.len() == 2 {
        (parts[0].to_string(), parts[1].to_string())
    } else {
        (ck.to_string(), String::new())
    }
}

fn snapshot_breakers_and_cooldowns(routes: &[GatewayRouteEntry]) -> Vec<Value> {
    let now = now_ms();
    let mut items: Vec<(u64, Value)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for ent in BREAKER_MAP.iter() {
        let b = ent.value();
        if b.open_until <= now { continue; }
        let key = ent.key().clone();
        let (rk, model) = split_ck_parts(&key);
        let st_name = resolve_station_name_for_rk(routes, &rk);
        let rem_ms = b.open_until.saturating_sub(now);
        seen.insert(format!("m:{}", key));
        items.push((rem_ms, json!({
            "kind": "breaker",
            "key": key,
            "routeKey": rk,
            "stationName": st_name,
            "model": model,
            "reason": if b.reason.is_empty() { "circuit_open" } else { b.reason.as_str() },
            "failures": b.failures,
            "openUntil": b.open_until,
            "remainSec": ((rem_ms + 999) / 1000).max(1),
        })));
    }
    for ent in COOLDOWN_MAP.iter() {
        let until = *ent.value();
        if until <= now { continue; }
        let key = ent.key().clone();
        if seen.contains(&format!("m:{}", key)) { continue; }
        let (rk, model) = split_ck_parts(&key);
        let st_name = resolve_station_name_for_rk(routes, &rk);
        let rem_ms = until.saturating_sub(now);
        items.push((rem_ms, json!({
            "kind": "cooldown",
            "key": key,
            "routeKey": rk,
            "stationName": st_name,
            "model": model,
            "reason": "cooldown",
            "failures": FAIL_STREAK_MAP.get(&key).map(|v| *v.value()).unwrap_or(1),
            "openUntil": until,
            "remainSec": ((rem_ms + 999) / 1000).max(1),
        })));
    }
    for ent in STATION_COOLDOWN_MAP.iter() {
        let until = *ent.value();
        if until <= now { continue; }
        let rk = ent.key().clone();
        let st_name = resolve_station_name_for_rk(routes, &rk);
        let rem_ms = until.saturating_sub(now);
        items.push((rem_ms, json!({
            "kind": "station_cooldown",
            "key": rk.clone(),
            "routeKey": rk,
            "stationName": st_name,
            "model": "整站冷却",
            "reason": "station_cooldown",
            "failures": 1,
            "openUntil": until,
            "remainSec": ((rem_ms + 999) / 1000).max(1),
        })));
    }
    for ent in KEY_COOLDOWN_MAP.iter() {
        let until = *ent.value();
        if until <= now { continue; }
        let key = ent.key().clone();
        let (rk, key_tag) = split_ck_parts(&key);
        let st_name = resolve_station_name_for_rk(routes, &rk);
        let rem_ms = until.saturating_sub(now);
        items.push((rem_ms, json!({
            "kind": "key_cooldown",
            "key": key,
            "routeKey": rk,
            "stationName": st_name,
            "model": format!("Key#{}", key_tag),
            "reason": "key_cooldown",
            "failures": 1,
            "openUntil": until,
            "remainSec": ((rem_ms + 999) / 1000).max(1),
        })));
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.into_iter().take(60).map(|(_, v)| v).collect()
}

pub fn gateway_unblock_route_json(payload_json: &str) -> String {
    if is_app_locked() {
        return json!({"ok": false, "error": "app_locked", "reasonCode": "app_locked"}).to_string();
    }
    let req: Value = serde_json::from_str(payload_json).unwrap_or_else(|_| json!({}));
    let clear_all = req.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
    let key = req.get("key").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let kind = req.get("kind").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let route_key = req.get("routeKey").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();

    let mut cleared: usize = 0;
    if clear_all {
        cleared += BREAKER_MAP.len() + COOLDOWN_MAP.len() + STATION_COOLDOWN_MAP.len() + KEY_COOLDOWN_MAP.len();
        BREAKER_MAP.clear();
        COOLDOWN_MAP.clear();
        STATION_COOLDOWN_MAP.clear();
        KEY_COOLDOWN_MAP.clear();
        FAIL_STREAK_MAP.clear();
    } else if !key.is_empty() {
        if kind == "station_cooldown" {
            if STATION_COOLDOWN_MAP.remove(&key).is_some() { cleared += 1; }
            let pref = format!("{}|", key);
            let mut rm_b: Vec<String> = Vec::new();
            for e in BREAKER_MAP.iter() { if e.key().starts_with(&pref) { rm_b.push(e.key().clone()); } }
            for k in rm_b { if BREAKER_MAP.remove(&k).is_some() { cleared += 1; } }
            let mut rm_c: Vec<String> = Vec::new();
            for e in COOLDOWN_MAP.iter() { if e.key().starts_with(&pref) { rm_c.push(e.key().clone()); } }
            for k in rm_c { if COOLDOWN_MAP.remove(&k).is_some() { cleared += 1; } }
        } else if kind == "key_cooldown" {
            if KEY_COOLDOWN_MAP.remove(&key).is_some() { cleared += 1; }
        } else {
            if BREAKER_MAP.remove(&key).is_some() { cleared += 1; }
            if COOLDOWN_MAP.remove(&key).is_some() { cleared += 1; }
            FAIL_STREAK_MAP.remove(&key);
            if !route_key.is_empty() && STATION_COOLDOWN_MAP.remove(&route_key).is_some() {
                cleared += 1;
            }
        }
    } else if !route_key.is_empty() {
        if STATION_COOLDOWN_MAP.remove(&route_key).is_some() { cleared += 1; }
        let pref = format!("{}|", route_key);
        let mut rm_keys: Vec<String> = Vec::new();
        for e in BREAKER_MAP.iter() { if e.key().starts_with(&pref) { rm_keys.push(e.key().clone()); } }
        for k in rm_keys { if BREAKER_MAP.remove(&k).is_some() { cleared += 1; } }
        let mut rm_cd: Vec<String> = Vec::new();
        for e in COOLDOWN_MAP.iter() { if e.key().starts_with(&pref) { rm_cd.push(e.key().clone()); } }
        for k in rm_cd { if COOLDOWN_MAP.remove(&k).is_some() { cleared += 1; } }
        let mut rm_kc: Vec<String> = Vec::new();
        for e in KEY_COOLDOWN_MAP.iter() { if e.key().starts_with(&pref) { rm_kc.push(e.key().clone()); } }
        for k in rm_kc { if KEY_COOLDOWN_MAP.remove(&k).is_some() { cleared += 1; } }
    }
    persist_gateway_state(true);
    json!({
        "ok": true,
        "cleared": cleared,
        "breakerOpenCount": breaker_open_count()
    }).to_string()
}

struct RouteInFlightGuard {
    rk: String,
}
impl RouteInFlightGuard {
    fn acquire(rk: &str) -> Self {
        let key = rk.to_string();
        IN_FLIGHT_MAP
            .entry(key.clone())
            .or_insert_with(|| AtomicUsize::new(0))
            .fetch_add(1, Ordering::Relaxed);
        Self { rk: key }
    }
}
impl Drop for RouteInFlightGuard {
    fn drop(&mut self) {
        if let Some(ent) = IN_FLIGHT_MAP.get(&self.rk) {
            let _ = ent.value().fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| Some(v.saturating_sub(1)));
        }
    }
}
fn in_flight_count(rk: &str) -> usize {
    IN_FLIGHT_MAP.get(rk).map(|v| v.value().load(Ordering::Relaxed)).unwrap_or(0)
}
fn learned_header_profile(rk: &str, actual_model: &str) -> Option<String> {
    let now = now_ms();
    let sk = require_tools_slot_key(rk, actual_model);
    if let Some(ent) = LEARNED_HEADER_PROFILE_MAP.get(&sk) {
        if ent.value().1 > now && !ent.value().0.is_empty() {
            return Some(ent.value().0.clone());
        }
    }
    None
}
fn record_learned_header_profile(rk: &str, actual_model: &str, profile: &str) {
    if rk.is_empty() || actual_model.trim().is_empty() || profile.trim().is_empty() { return; }
    let now = now_ms();
    let sk = require_tools_slot_key(rk, actual_model);
    LEARNED_HEADER_PROFILE_MAP.insert(sk, (profile.trim().to_string(), now.saturating_add(24 * 3600 * 1000)));
    if LEARNED_HEADER_PROFILE_MAP.len() > MAX_LEARNED_HDR_ENTRIES {
        LEARNED_HEADER_PROFILE_MAP.retain(|_, (_, exp)| *exp > now);
    }
}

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
    bump_models_cache_rev();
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

fn param_compat_slot_key(rk: &str, actual_model: &str) -> String {
    format!("{}|{}", rk, actual_model.trim().to_ascii_lowercase())
}

fn get_route_param_compat(rk: &str, actual_model: &str) -> String {
    let now = now_ms();
    let sk = param_compat_slot_key(rk, actual_model);
    if let Some(e) = ROUTE_PARAM_COMPAT_MAP.get(&sk) {
        if e.value().1 > now { return e.value().0.clone(); }
    }
    let fk = require_tools_slot_key(rk, actual_model);
    if let Some(e) = ROUTE_PARAM_COMPAT_MAP.get(&fk) {
        if e.value().1 > now { return e.value().0.clone(); }
    }
    String::new()
}

fn record_route_param_compat(rk: &str, actual_model: &str, token: &str) {
    let tok = token.trim();
    if rk.is_empty() || actual_model.trim().is_empty() || tok.is_empty() { return; }
    let now = now_ms();
    let sk = param_compat_slot_key(rk, actual_model);
    let mut parts: Vec<String> = ROUTE_PARAM_COMPAT_MAP
        .get(&sk)
        .filter(|e| e.value().1 > now)
        .map(|e| e.value().0.split(',').filter(|s| !s.is_empty()).map(|s| s.to_string()).collect())
        .unwrap_or_default();
    if !parts.iter().any(|p| p == tok) {
        parts.push(tok.to_string());
    }
    ROUTE_PARAM_COMPAT_MAP.insert(sk, (parts.join(","), now.saturating_add(24 * 3600 * 1000)));
    if ROUTE_PARAM_COMPAT_MAP.len() > MAX_PARAM_COMPAT_ENTRIES {
        ROUTE_PARAM_COMPAT_MAP.retain(|_, (_, exp)| *exp > now);
    }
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


// --- ADR-006: Cohesive gateway submodules (same module scope, zero ABI/visibility drift) ---
include!("budget.rs");
include!("http_framing.rs");
include!("router.rs");
include!("translate.rs");
include!("session_fold.rs");
include!("error_policy.rs");
include!("handlers.rs");
include!("tls.rs");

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
        let mut port_fallback = false;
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
                let (was_running, prev_bind, prev_port) = { let st = GW_STATE.read().await; (st.running, st.bind_addr.clone(), st.config.port) };
                if was_running && (prev_bind == bind_addr || prev_port == req.port) {
                    let (prev_tx, prev_done) = { let mut st = GW_STATE.write().await; st.running = false; (st.shutdown_tx.take(), st.done_rx.take()) };
                    if !stop_listener_and_wait(prev_tx, prev_done).await {
                        return json!({"ok": false, "error": "旧网关监听未在 5 秒内退出，请稍后重试启动"}).to_string();
                    }
                    match TcpListener::bind(&bind_addr).await {
                        Ok(l) => l,
                        Err(e2) => return json!({"ok": false, "error": format!("监听 {} 失败（端口可能被占用）: {}", bind_addr, e2)}).to_string(),
                    }
                } else if e.kind() == std::io::ErrorKind::AddrInUse && req.port > 0 {
                    let mut bound_alt: Option<TcpListener> = None;
                    let mut cand_port = req.port;
                    for _attempt in 1..=20 {
                        cand_port = if cand_port >= 65535 { 18080 } else { cand_port.saturating_add(1) };
                        let alt_addr = format!("{}:{}", bind_host, cand_port);
                        if let Ok(l_alt) = TcpListener::bind(&alt_addr).await {
                            bound_alt = Some(l_alt);
                            break;
                        }
                    }
                    match bound_alt {
                        Some(l_alt) => {
                            let (prev_tx, prev_done) = { let mut st = GW_STATE.write().await; (st.shutdown_tx.take(), st.done_rx.take()) };
                            if !stop_listener_and_wait(prev_tx, prev_done).await {
                                drop(l_alt);
                                let mut st = GW_STATE.write().await;
                                st.running = false; st.bind_addr.clear();
                                return json!({"ok": false, "error": "旧网关监听未在 5 秒内退出，已停止新监听，请稍后重试启动"}).to_string();
                            }
                            port_fallback = true;
                            l_alt
                        }
                        None => return json!({"ok": false, "running": was_running, "error": format!("监听 {} 失败且顺延 20 个端口均被占用: {}", bind_addr, e)}).to_string(),
                    }
                } else {
                    return json!({"ok": false, "running": was_running, "error": format!("监听 {} 失败（端口可能被占用）: {}", bind_addr, e)}).to_string();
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
        let clean_aliases = sanitize_model_aliases(req.model_aliases);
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
            st.requested_port = req.port; st.port_fallback = port_fallback;
            bump_models_cache_rev();
            st.config = RuntimeConfig {
                port: actual_port, allow_lan: req.allow_lan, lan_tls: req.lan_tls,
                tls_fingerprint: tls_pair.as_ref().map(|(_, fp, _)| fp.clone()).unwrap_or_default(),
                tls_san_ips: tls_pair.as_ref().map(|(_, _, ips)| ips.clone()).unwrap_or_default(),
                api_key: req.api_key.trim().to_string(),
                checkin_ack_key: req.checkin_ack_key.trim().to_string(),
                strategy: normalize_strategy(&req.strategy), affinity: req.affinity, failover: req.failover,
                only_verified: req.only_verified, cross_protocol: req.cross_protocol,
                auto_continue: req.auto_continue,
                client_header_profile: normalize_header_profile(&req.client_header_profile),
                turn_limit_guard: req.turn_limit_guard,
                turn_fold_threshold: clamp_turn_fold_threshold(req.turn_fold_threshold),
                connect_timeout_sec: clamp_timeout_sec(req.connect_timeout_sec),
                first_byte_timeout_sec: clamp_timeout_sec(req.first_byte_timeout_sec),
                idle_timeout_sec: clamp_timeout_sec(req.idle_timeout_sec),
                body_timeout_sec: clamp_timeout_sec(req.body_timeout_sec),
                routes: clean_routes,
                model_policies: clean_policies,
                model_aliases: clean_aliases,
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
        json!({"ok": true, "running": true, "port": actual_port, "requestedPort": req.port, "portFallback": port_fallback, "allowLan": req.allow_lan, "lanTls": req.lan_tls, "tlsFingerprint": tls_fp_resp, "tlsSanIps": tls_san_resp, "bindAddr": actual_bind, "autoModels": auto_cnt, "providerModels": pair_cnt}).to_string()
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
        bump_models_cache_rev();
        if let Some(s) = req.strategy { st.config.strategy = normalize_strategy(&s); }
        if let Some(a) = req.affinity { st.config.affinity = a; }
        if let Some(f) = req.failover { st.config.failover = f; }
        if let Some(ov) = req.only_verified { st.config.only_verified = ov; }
        if let Some(cp) = req.cross_protocol { st.config.cross_protocol = cp; }
        if let Some(ac) = req.auto_continue { st.config.auto_continue = ac; }
        if let Some(hp) = req.client_header_profile { st.config.client_header_profile = normalize_header_profile(&hp); }
        if let Some(tg) = req.turn_limit_guard { st.config.turn_limit_guard = tg; }
        if let Some(tf) = req.turn_fold_threshold { st.config.turn_fold_threshold = clamp_turn_fold_threshold(tf); }
        if let Some(v) = req.connect_timeout_sec { st.config.connect_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.first_byte_timeout_sec { st.config.first_byte_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.idle_timeout_sec { st.config.idle_timeout_sec = clamp_timeout_sec(v); }
        if let Some(v) = req.body_timeout_sec { st.config.body_timeout_sec = clamp_timeout_sec(v); }
        if let Some(mp) = req.model_policies { st.config.model_policies = sanitize_model_policies(mp); }
        if let Some(ma) = req.model_aliases { st.config.model_aliases = sanitize_model_aliases(ma); }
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
        let (mut cands, _aff) = resolve_candidates_readonly(&st.config, model, "");
        let dry_alias_same = find_model_alias(&st.config, model).map(|a| a.prefer_same_protocol || a.target_model.eq_ignore_ascii_case("auto")).unwrap_or(false);
        if model.eq_ignore_ascii_case("auto") || dry_alias_same {
            let dry_shape = req.get("clientShape").and_then(|v| v.as_str()).unwrap_or("chat");
            prefer_same_protocol_for_bare_auto(&mut cands, &st.config, dry_shape, false);
        }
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
                "cooledDown": c.cooled_down || brk_open,
                "breakerOpen": brk_open,
                "scoreMs": c.score_ms,
                "latencyMs": c.route.latency_ms,
            })
        }).collect();
        json!({
            "ok": true,
            "model": model,
            "policy": pol_used,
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
            "ok": true, "running": st.running, "startedAt": st.started_at, "port": st.config.port, "requestedPort": st.requested_port, "portFallback": st.port_fallback,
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
            "clientHeaderProfile": st.config.client_header_profile,
            "turnLimitGuard": st.config.turn_limit_guard,
            "turnFoldThreshold": st.config.turn_fold_threshold,
            "connectTimeoutSec": st.config.connect_timeout_sec,
            "firstByteTimeoutSec": st.config.first_byte_timeout_sec,
            "idleTimeoutSec": st.config.idle_timeout_sec,
            "bodyTimeoutSec": st.config.body_timeout_sec,
            "breakerOpenCount": breaker_open_count(),
            "breakers": snapshot_breakers_and_cooldowns(&st.config.routes),
            "activeRequests": snapshot_active_requests(),
            "inFlightTotal": total_in_flight_count(),
            "recentRpm": total_recent_rpm(now_ms()),
            "learnedCount": LEARNED_SHAPE_MAP.len(),
            "stationStats": Value::Object(st_stats), "liveVerified": snapshot_live_verified(), "clientUsage": Value::Object(client_usage_map), "logs": logs,
            "externalCheckinAcks": snapshot_external_checkin_acks()
        }).to_string()
    })
}

pub fn gateway_clear_logs_json() -> String {
    if is_app_locked() {
        return json!({"ok": false, "error": "app_locked", "reasonCode": "app_locked"}).to_string();
    }
    let rt = match try_runtime() { Ok(r) => r, Err(e) => return json!({"ok": false, "error": e}).to_string() };
    rt.block_on(async {
        let mut st = GW_STATE.write().await;
        st.logs.clear(); COOLDOWN_MAP.clear(); STATION_COOLDOWN_MAP.clear(); FAIL_STREAK_MAP.clear(); AFFINITY_MAP.clear(); STATION_STATS.clear(); LIVE_VERIFIED_MAP.clear(); LEARNED_SHAPE_MAP.clear(); STREAM_ONLY_MAP.clear(); REQUIRE_TOOLS_MAP.clear(); ROUTE_PARAM_COMPAT_MAP.clear(); LEARNED_HEADER_PROFILE_MAP.clear(); SESSION_EPOCH_MAP.clear(); BREAKER_MAP.clear(); RPM_MAP.clear(); KEY_COOLDOWN_MAP.clear(); FAIRNESS_MAP.clear();
        if let Ok(mut q) = EXTERNAL_CK_ACKS.lock() { q.clear(); }
        STATE_FILE_CORRUPT.store(false, Ordering::Release);
        STATE_PERSIST_FAILED.store(false, Ordering::Release);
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
        SELF_TEST_ACTIVE.fetch_add(1, Ordering::Relaxed);
        let _active_guard = SelfTestActiveGuard;
        // 1) 鉴权拦截检查
        let mut auth_guard_ok = false;
        if let Ok(Ok(mut s_unauth)) = timeout(remain(2), TcpStream::connect(&addr)).await {
            let raw_u = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Mirror-Self-Test: 1\r\nConnection: close\r\n\r\n", port);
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
        let req_raw = format!("GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nX-Mirror-Self-Test: 1\r\nConnection: close\r\n\r\n", port, api_key);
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
                        let raw_c = format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nX-Mirror-Self-Test: 1\r\nContent-Type: application/json\r\nAccept: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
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


include!("tests.rs");
