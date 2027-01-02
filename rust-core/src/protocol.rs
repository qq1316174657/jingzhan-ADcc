use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub const CODEX_CLI_VERSION: &str = "0.180.0";
pub const CODEX_CLI_UA: &str = "codex_cli_rs/0.180.0 (Linux 6.6.0; aarch64) xterm-256color";
pub const CODEX_VSCODE_UA: &str = "codex_vscode/0.180.0 (Linux 6.6.0; aarch64)";
pub const CLAUDE_CLI_UA: &str = "claude-cli/2.1.358 (external, cli)";
pub const OPENCODE_UA: &str = "opencode/2.6.7";
pub const CHERRY_STUDIO_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) CherryStudio/2.2.12 Chrome/134.0.6998.179 Electron/35.1.5 Safari/537.36";
pub const OPENAI_JS_UA: &str = "OpenAI/JS 7.83.0";
pub const CURSOR_UA: &str = "Cursor/0.46.11 (darwin arm64)";
pub const CLINE_UA: &str = "vscode/1.96.2 Cline/3.2.3 (darwin arm64)";
pub const ROO_CODE_UA: &str = "vscode/1.96.2 Roo-Code/3.18.0 (darwin arm64)";
pub const KILO_CODE_UA: &str = "vscode/1.96.2 Kilo-Code/4.60.0 (darwin arm64)";
pub const COPILOT_UA: &str = "GitHubCopilotChat/0.23.2";
pub const GROK_CLI_UA: &str = "grok-cli/0.1.8 (darwin arm64)";
pub const TRAE_UA: &str = "Trae/1.2.7 (darwin arm64)";
pub const QODER_UA: &str = "Qoder/0.9.4 (darwin arm64)";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientHeadersRequest {
    #[serde(default)]
    pub ua: String,
    #[serde(default)]
    pub shape: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub strip_beta: bool,
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub veloera: bool,
}

fn gen_uuid_v4() -> String {
    let mut b = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

pub fn build_client_headers_json(req_json: &str) -> String {
    let req: ClientHeadersRequest = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string(),
    };
    let u = req.ua.trim();
    let mut h = Map::new();
    if !u.is_empty() { h.insert("User-Agent".to_string(), Value::String(u.to_string())); }
    let sid = if req.session_id.trim().is_empty() { gen_uuid_v4() } else { req.session_id.trim().to_string() };

    if u.starts_with("codex_cli_rs") || u.starts_with("codex_vscode") {
        let is_vs = u.starts_with("codex_vscode");
        h.insert("originator".to_string(), Value::String(if is_vs { "codex_vscode" } else { "codex_cli_rs" }.to_string()));
        let ver = u.split('/').nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or(CODEX_CLI_VERSION);
        h.insert("version".to_string(), Value::String(ver.to_string()));
        if !req.strip_beta {
            h.insert("session_id".to_string(), Value::String(sid.clone()));
            h.insert("session-id".to_string(), Value::String(sid.clone()));
            h.insert("thread_id".to_string(), Value::String(sid.clone()));
            h.insert("thread-id".to_string(), Value::String(sid.clone()));
            h.insert("x-client-request-id".to_string(), Value::String(sid.clone()));
            h.insert("x-codex-window-id".to_string(), Value::String(format!("{}:0", sid)));
            if req.shape == "responses" { h.insert("OpenAI-Beta".to_string(), Value::String("responses=experimental".to_string())); }
        }
    } else if u.starts_with("claude-cli") {
        h.insert("x-app".to_string(), Value::String("cli".to_string()));
        h.insert("anthropic-client-platform".to_string(), Value::String("claude-code".to_string()));
        h.insert("x-claude-code-session-id".to_string(), Value::String(sid));
        h.insert("anthropic-version".to_string(), Value::String("2023-06-01".to_string()));
        if !req.strip_beta {
            h.insert("anthropic-beta".to_string(), Value::String("claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31".to_string()));
            h.insert("anthropic-dangerous-direct-browser-access".to_string(), Value::String("true".to_string()));
            h.insert("x-stainless-lang".to_string(), Value::String("js".to_string()));
            h.insert("x-stainless-package-version".to_string(), Value::String("1.25.0".to_string()));
            h.insert("x-stainless-os".to_string(), Value::String("Linux".to_string()));
            h.insert("x-stainless-arch".to_string(), Value::String("arm64".to_string()));
            h.insert("x-stainless-runtime".to_string(), Value::String("node".to_string()));
            h.insert("x-stainless-runtime-version".to_string(), Value::String("v22.14.0".to_string()));
            h.insert("x-stainless-retry-count".to_string(), Value::String("0".to_string()));
            h.insert("x-stainless-timeout".to_string(), Value::String("600".to_string()));
            if req.shape == "messages" {
                h.insert("x-stainless-helper-method".to_string(), Value::String("stream".to_string()));
            }
        }
    } else if u.starts_with("opencode") && !u.starts_with("opencode-kilo") {
        h.insert("HTTP-Referer".to_string(), Value::String("https://opencode.ai".to_string()));
        h.insert("X-Title".to_string(), Value::String("opencode".to_string()));
    } else if u.starts_with("AiCode") || u.starts_with("aicode") {
        h.insert("X-Title".to_string(), Value::String("AiCode".to_string()));
        h.insert("x-aicode-client".to_string(), Value::String("aicode".to_string()));
    } else if u.starts_with("Cursor/") {
        let ver = u.split('/').nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or("0.46.11");
        h.insert("x-cursor-client-version".to_string(), Value::String(ver.to_string()));
        h.insert("x-cursor-checksum".to_string(), Value::String("00000000000000000000000000000000".to_string()));
        h.insert("x-ghost-mode".to_string(), Value::String("true".to_string()));
    } else if u.starts_with("RooCode") || u.contains("Roo-Code/") {
        h.insert("HTTP-Referer".to_string(), Value::String("https://roocode.com".to_string()));
        h.insert("X-Title".to_string(), Value::String("Roo Code".to_string()));
        let ver = u.split("Roo-Code/").nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or("3.18.0");
        h.insert("x-roo-version".to_string(), Value::String(ver.to_string()));
    } else if u.starts_with("Cline") || u.contains("Cline/") {
        h.insert("HTTP-Referer".to_string(), Value::String("https://cline.bot".to_string()));
        h.insert("X-Title".to_string(), Value::String("Cline".to_string()));
        h.insert("x-vscode-client".to_string(), Value::String("cline".to_string()));
        let ver = u.split("Cline/").nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or("3.2.3");
        h.insert("x-cline-version".to_string(), Value::String(ver.to_string()));
    } else if u.contains("Kilo-Code/") || u.starts_with("opencode-kilo") {
        let ver = u.split("Kilo-Code/").nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or("4.60.0");
        h.insert("x-kilo-version".to_string(), Value::String(ver.to_string()));
    } else if u.starts_with("GitHubCopilotChat/") {
        let ver = u.split('/').nth(1).and_then(|s| s.split_whitespace().next()).filter(|s| !s.is_empty()).unwrap_or("0.23.2");
        h.insert("editor-version".to_string(), Value::String("vscode/1.96.2".to_string()));
        h.insert("editor-plugin-version".to_string(), Value::String(format!("copilot-chat/{}", ver)));
        h.insert("copilot-integration-id".to_string(), Value::String("vscode-chat".to_string()));
    } else if u.starts_with("grok-cli/") {
        h.insert("x-grok-client".to_string(), Value::String("cli".to_string()));
    } else if u.starts_with("Trae/") {
        h.insert("x-trae-client".to_string(), Value::String("ide".to_string()));
    } else if u.starts_with("Qoder/") {
        h.insert("x-qoder-client".to_string(), Value::String("ide".to_string()));
    } else if u.contains("CherryStudio") || u.starts_with("cherry-studio") {
        h.insert("HTTP-Referer".to_string(), Value::String("https://cherry-ai.com".to_string()));
        h.insert("X-Title".to_string(), Value::String("Cherry Studio".to_string()));
    }

    let uid_trim = req.uid.trim();
    if !uid_trim.is_empty() && req.shape != "messages" && req.shape != "gemini" {
        h.insert("New-API-User".to_string(), Value::String(uid_trim.to_string()));
        if req.veloera { h.insert("Veloera-User".to_string(), Value::String(uid_trim.to_string())); }
    }

    json!({
        "ok": true, "headers": h,
        "defaults": { "codexCliUa": CODEX_CLI_UA, "codexVscodeUa": CODEX_VSCODE_UA, "claudeCliUa": CLAUDE_CLI_UA, "opencodeUa": OPENCODE_UA }
    }).to_string()
}

fn is_envelope_error(val: &Value) -> bool {
    if val.get("success").and_then(|v| v.as_bool()) == Some(false) { return true; }
    if let Some(code) = val.get("code").and_then(|v| v.as_i64()) {
        if code != 0 && code != 200 { return true; }
    }
    if let Some(err_v) = val.get("error") {
        if !err_v.is_null() && err_v != &Value::Bool(false) && err_v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(true) {
            return true;
        }
    }
    false
}

const META_KEYS: &[&str] = &[
    "items", "models", "data", "list", "total", "count", "page", "page_size", "limit", "offset",
    "cursor", "next_cursor", "prev_cursor", "has_more",
    "success", "ok", "code", "message", "msg", "error", "error_code", "err_code", "errno", "ret",
    "group_ratio", "usable_group", "auto_groups", "auto_group", "default_group", "user_group", "group_name",
    "vendors", "supported_endpoint", "quota_per_unit", "usd_exchange_rate", "status", "timestamp",
    "pool_id", "pool_name", "pool", "pools", "channel_id", "channel", "channels", "provider", "providers",
    "owner", "object", "created", "created_at", "updated_at", "expires_at", "permission", "group", "groups",
    "enabled", "disabled", "available", "ratio", "model_ratio", "completion_ratio", "pricing", "price",
    "type", "currency", "version", "meta", "metadata", "config", "settings", "info", "stats", "summary",
    "result", "results", "response", "flag", "flags", "debug", "trace_id", "request_id", "req_id",
    "id", "uid", "user_id", "token", "tokens", "key", "keys", "quota", "balance", "used", "remaining",
];

fn add_model_id(raw: &str, seen: &mut HashSet<String>, out: &mut Vec<String>) {
    let s = raw.trim().strip_prefix("models/").unwrap_or(raw.trim());
    if s.is_empty() || s.len() > 140 || s.contains("  ") || s.to_ascii_lowercase().contains("<html") { return; }
    let low = s.to_ascii_lowercase();
    if matches!(low.as_str(), "true" | "false" | "null" | "undefined" | "ok" | "success" | "error") { return; }
    if META_KEYS.contains(&low.as_str()) { return; }
    if s.chars().all(|c| c.is_ascii_digit()) { return; }
    if seen.insert(s.to_string()) { out.push(s.to_string()); }
}

fn collect_usable_groups(val: &Value) -> HashSet<String> {
    let mut allowed: HashSet<String> = HashSet::new();
    let mut inspect = |ug: &Value| {
        if let Some(m) = ug.as_object() {
            for (k, _) in m {
                let kt = k.trim();
                if !kt.is_empty() { allowed.insert(kt.to_string()); }
            }
        } else if let Some(arr) = ug.as_array() {
            for v in arr {
                if let Some(s) = v.as_str() {
                    let st = s.trim();
                    if !st.is_empty() { allowed.insert(st.to_string()); }
                }
            }
        }
    };
    if let Some(ug) = val.get("usable_group") { inspect(ug); }
    if let Some(d) = val.get("data") {
        if let Some(ug) = d.get("usable_group") { inspect(ug); }
    }
    allowed
}

fn item_allowed_by_groups(obj: &Map<String, Value>, allowed: &HashSet<String>) -> bool {
    if obj.get("available").and_then(|v| v.as_bool()) == Some(false) { return false; }
    if obj.get("enabled").and_then(|v| v.as_bool()) == Some(false) { return false; }
    if let Some(eg) = obj.get("enable_groups").and_then(|v| v.as_array()) {
        if eg.is_empty() { return false; }
        if !allowed.is_empty() {
            let hit = eg.iter().filter_map(|v| v.as_str()).any(|g| allowed.contains(g.trim()));
            if !hit { return false; }
        }
    }
    true
}

fn walk_model_array(arr: &[Value], allowed: &HashSet<String>, seen: &mut HashSet<String>, out: &mut Vec<String>) {
    for item in arr {
        if let Some(s) = item.as_str() { add_model_id(s, seen, out); }
        else if let Some(obj) = item.as_object() {
            if !item_allowed_by_groups(obj, allowed) { continue; }
            for k in ["id", "model", "name", "model_name"] {
                if let Some(s) = obj.get(k).and_then(|v| v.as_str()) { add_model_id(s, seen, out); break; }
            }
        }
    }
}

pub fn parse_models_catalog_json(raw_body: &str) -> String {
    let val: Value = match serde_json::from_str(raw_body) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "hasStruct": false, "models": [], "error": format!("JSON 解析失败: {}", e)}).to_string(),
    };
    if is_envelope_error(&val) { return json!({"ok": false, "hasStruct": false, "models": []}).to_string(); }
    let allowed = collect_usable_groups(&val);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    let mut has_struct = false;
    if let Some(arr) = val.as_array() {
        has_struct = true;
        walk_model_array(arr, &allowed, &mut seen, &mut out);
    } else if let Some(obj) = val.as_object() {
        for key in ["data", "models", "items", "list"] {
            if let Some(sub) = obj.get(key) {
                if let Some(arr) = sub.as_array() {
                    has_struct = true;
                    walk_model_array(arr, &allowed, &mut seen, &mut out);
                } else if let Some(sub_obj) = sub.as_object() {
                    for sub_key in ["data", "models", "items", "list"] {
                        if let Some(arr2) = sub_obj.get(sub_key).and_then(|v| v.as_array()) {
                            has_struct = true;
                            walk_model_array(arr2, &allowed, &mut seen, &mut out);
                        }
                    }
                    if out.is_empty() {
                        let has_grouped_arrays = sub_obj.iter().any(|(mk, mv)| !META_KEYS.contains(&mk.to_ascii_lowercase().as_str()) && mv.is_array());
                        if has_grouped_arrays {
                            for (mk, mv) in sub_obj {
                                if !META_KEYS.contains(&mk.to_ascii_lowercase().as_str()) {
                                    if let Some(g_arr) = mv.as_array() { walk_model_array(g_arr, &allowed, &mut seen, &mut out); }
                                }
                            }
                        } else {
                            for (mk, mv) in sub_obj {
                                let mk_low = mk.to_ascii_lowercase();
                                if META_KEYS.contains(&mk_low.as_str()) { continue; }
                                if let Some(mobj) = mv.as_object() {
                                    if !item_allowed_by_groups(mobj, &allowed) { continue; }
                                    add_model_id(mk, &mut seen, &mut out);
                                } else if (mv.is_number() || mv.is_boolean()) && (mk.contains('-') || mk.contains('/') || mk.contains('.') || mk.chars().any(|c| c.is_ascii_digit())) {
                                    add_model_id(mk, &mut seen, &mut out);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let count = out.len();
    if count > 0 { has_struct = true; }
    json!({"ok": count > 0, "hasStruct": has_struct, "count": count, "models": out}).to_string()
}

fn pick_f64(obj: &Map<String, Value>, keys: &[&str]) -> Option<f64> {
    for &k in keys {
        if let Some(v) = obj.get(k) {
            if let Some(n) = v.as_f64() { if n.is_finite() { return Some(n); } }
            else if let Some(s) = v.as_str() { if let Ok(n) = s.trim().parse::<f64>() { if n.is_finite() { return Some(n); } } }
        }
    }
    None
}

fn safe_sum_opt(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) { (Some(x), Some(y)) => Some(x + y), (Some(x), None) => Some(x), (None, Some(y)) => Some(y), (None, None) => None }
        .filter(|v| v.is_finite())
}

pub fn parse_station_snapshot_json(family: &str, raw_body: &str, quota_per_unit: f64) -> String {
    let val: Value = match serde_json::from_str(raw_body) {
        Ok(v) => v,
        Err(e) => return json!({"ok": false, "error": format!("JSON 解析失败: {}", e)}).to_string(),
    };
    if is_envelope_error(&val) { return json!({"ok": false, "error": "envelope_error"}).to_string(); }
    let unit = if quota_per_unit.is_finite() && quota_per_unit > 0.0 { quota_per_unit } else { 500_000.0 };
    let obj = match val.get("data").and_then(|v| v.as_object()).or_else(|| val.as_object()) {
        Some(o) => o,
        None => return json!({"ok": false, "error": "非对象响应"}).to_string(),
    };
    let fam = family.trim().to_ascii_lowercase();
    let mut vo_currency = String::new();
    let (balance, total_cost, requests) = if fam == "sub2" {
        (pick_f64(obj, &["balance"]), pick_f64(obj, &["total_actual_cost"]), pick_f64(obj, &["total_requests"]).map(|x| x.round() as i64))
    } else if fam == "voapi" {
        if let Some(cur) = obj.get("currency").and_then(|v| v.as_str()) { vo_currency = cur.trim().to_string(); }
        (safe_sum_opt(pick_f64(obj, &["basicBalance"]), pick_f64(obj, &["bindBalance"])),
         safe_sum_opt(pick_f64(obj, &["usedBasicBalance"]), pick_f64(obj, &["usedBindBalance"])),
         pick_f64(obj, &["totalRequest"]).map(|x| x.round() as i64))
    } else if fam == "chatgpt2api" || fam == "generic" {
        let bal_pts = pick_f64(obj, &[
            "remaining_credits", "remaining_credit", "credit_balance", "available_credit", "available_credits",
            "usable_credits", "usable_points", "balance_points", "point_balance", "points_balance",
            "compute_points", "user_credits", "user_credit", "points", "credits", "credit", "balance"
        ]).or_else(|| {
            for sub in ["wallet", "account", "credit_info", "credits_info", "balance_info", "quota_info", "user"] {
                if let Some(so) = obj.get(sub).and_then(|v| v.as_object()) {
                    if let Some(v) = pick_f64(so, &[
                        "remaining_credits", "remaining_credit", "credit_balance", "available_credit", "available_credits",
                        "usable_credits", "usable_points", "balance_points", "point_balance", "points_balance",
                        "compute_points", "user_credits", "user_credit", "points", "credits", "credit", "balance"
                    ]) {
                        return Some(v);
                    }
                }
            }
            None
        });
        (bal_pts, None, None)
    } else {
        (pick_f64(obj, &["quota"]).map(|q| q / unit).filter(|v| v.is_finite()),
         pick_f64(obj, &["used_quota"]).map(|u| u / unit).filter(|v| v.is_finite()),
         pick_f64(obj, &["request_count"]).map(|r| r.round() as i64))
    };
    // R42: bare checked_in/is_checked_in is not structured today-evidence.
    let today_keys = ["checked_in_today", "checkin_today", "today_checked", "claimed_today", "signed_today"];
    let stats_obj = obj.get("stats").and_then(|v| v.as_object());
    let checked_in = today_keys.iter().any(|&k| obj.get(k).and_then(|v| v.as_bool()) == Some(true)
        || stats_obj.map(|s| s.get(k).and_then(|v| v.as_bool()) == Some(true)).unwrap_or(false));
    let mut out = json!({
        "ok": balance.is_some() || total_cost.is_some() || requests.is_some(),
        "family": fam, "balance": balance, "totalCost": total_cost, "requests": requests, "checkedIn": checked_in
    });
    if !vo_currency.is_empty() { out["voCurrency"] = json!(vo_currency); }
    out.to_string()
}

fn looks_like_waf_html(raw: &str) -> bool {
    let t = raw.trim().to_ascii_lowercase();
    t.starts_with("<!doctype") || t.starts_with("<html") || t.contains("just a moment")
        || t.contains("cf-browser-verification") || t.contains("challenges.cloudflare")
}

fn is_explicit_already_msg(msg: &str) -> bool {
    if msg.trim().is_empty() { return false; }
    let low = msg.to_ascii_lowercase();
    // Negation guard: "not already checked" / "尚未签到" must never read as already.
    if low.contains("not already") || low.contains("not checked") || low.contains("not claimed")
        || low.contains("not signed") || low.contains("unclaimed") || low.contains("haven't")
        || low.contains("has not") || low.contains("have not") || low.contains("not yet")
        || msg.contains("尚未") || msg.contains("未签") || msg.contains("未领取")
        || msg.contains("未领") || msg.contains("还没有") || msg.contains("没签到")
        || msg.contains("未打卡") {
        return false;
    }
    msg.contains("已签") || msg.contains("已经签到") || msg.contains("已领") || msg.contains("重复签到")
        || msg.contains("明天再来") || msg.contains("明日再来")
        || low.contains("already checked") || low.contains("already signed")
        || low.contains("already_check") || low.contains("already check")
        || low.contains("already claimed") || low.contains("already_claimed") || low.contains("claimed today")
}

pub fn is_explicit_site_disabled_msg(msg: &str) -> bool {
    let s = msg.trim();
    if s.is_empty() { return false; }
    let low = s.to_ascii_lowercase();
    // Exclude account-level restrictions, bans, permissions, already-checked messages.
    if s.contains("封禁") || s.contains("封号") || s.contains("禁用此账号") || s.contains("禁用该账号")
        || s.contains("账号已禁用") || s.contains("账号已被禁用") || s.contains("账号禁用")
        || s.contains("账户已禁用") || s.contains("账户已被禁用") || s.contains("账户禁用")
        || s.contains("用户组")
        || s.contains("等级不足") || s.contains("权限不足") || s.contains("积分不足")
        || s.contains("额度不足") || s.contains("余额不足") || s.contains("今日已签")
        || s.contains("已经签过") || s.contains("已领取") || s.contains("已签到")
        || low.contains("already checked") || low.contains("already claimed") || low.contains("already signed")
        || low.contains("account is banned") || low.contains("account has been banned") || low.contains("account banned")
        || low.contains("account is disabled") || low.contains("account has been disabled") || low.contains("account disabled")
        || low.contains("account suspended") || low.contains("user is disabled")
        || low.contains("user has been disabled") || low.contains("user disabled")
        || low.contains("permission") || low.contains("group") || low.contains("level")
    {
        return false;
    }
    if s.contains("签到功能未开启") || s.contains("签到功能已关闭") || s.contains("签到功能禁用")
        || s.contains("签到功能停用") || s.contains("签到功能未开放") || s.contains("签到功能未启用")
        || s.contains("签到已关闭") || s.contains("签到已禁用") || s.contains("签到已停用")
        || s.contains("签到未开启") || s.contains("签到未开放") || s.contains("签到未启用")
        || s.contains("签到暂未开启") || s.contains("签到暂未开放") || s.contains("签到暂未启用")
        || s.contains("未开启签到") || s.contains("未启用签到") || s.contains("未开放签到")
        || s.contains("暂未开放签到") || s.contains("管理员已关闭签到") || s.contains("管理员关闭签到")
        || s.contains("站方已关闭签到") || s.contains("系统已关闭签到")
        || s.contains("不支持签到") || s.contains("暂无签到功能")
    {
        return true;
    }
    (low.contains("checkin") || low.contains("check-in") || low.contains("check_in") || low.contains("check in"))
        && (low.contains("disabled") || low.contains("not enabled") || low.contains("turned off")
            || low.contains("unavailable") || low.contains("closed"))
}

pub fn parse_checkin_response_json(family: &str, http_status: i32, raw_body: &str) -> String {
    let fam = family.trim().to_ascii_lowercase();
    let trimmed = raw_body.trim();
    if looks_like_waf_html(trimmed) {
        return json!({"kind": "waf", "status": http_status, "message": "命中人机盾或返回网页"}).to_string();
    }
    if http_status == 401 {
        return json!({"kind": "expired", "status": http_status, "message": "登录已失效"}).to_string();
    }
    let val_opt: Option<Value> = serde_json::from_str(trimmed).ok();
    let msg = val_opt.as_ref().and_then(|v| {
        v.get("message").and_then(|s| s.as_str())
            .or_else(|| v.get("msg").and_then(|s| s.as_str()))
            .or_else(|| v.get("detail").and_then(|s| s.as_str()))
            .or_else(|| v.get("error").and_then(|e| e.as_str().or_else(|| e.get("message").and_then(|s| s.as_str()))))
    }).unwrap_or("").to_string();

    if http_status == 403 {
        // R47/R48: only structured message wording, never body substrings.
        // Aligned with bg_engine::is_auth_dead_403 (unauthorized_client is a
        // client rejection, not a dead session).
        let low = msg.to_ascii_lowercase();
        let is_auth_fail = low.contains("unauthenticated") || low.contains("not logged in") || low.contains("login required")
            || low.contains("invalid token") || low.contains("token expired") || low.contains("session expired")
            || (low.contains("unauthorized") && !low.contains("client"))
            || msg.contains("未登录") || msg.contains("登录失效") || msg.contains("重新登录");
        if !is_auth_fail && is_explicit_site_disabled_msg(&msg) {
            return json!({"kind": "site_disabled", "status": http_status, "message": msg}).to_string();
        }
        let kind = if is_auth_fail { "expired" } else { "fail" };
        return json!({"kind": kind, "status": http_status, "message": if msg.is_empty() { "HTTP 403".to_string() } else { msg }}).to_string();
    }

    let msg_explicit_already = is_explicit_already_msg(&msg);
    let is_already = msg_explicit_already;
    if let Some(ref v) = val_opt {
        let data_opt = v.get("data").and_then(|d| d.as_object());
        let extract_obj = data_opt.or_else(|| v.as_object());
        let stats_opt = extract_obj.and_then(|d| d.get("stats")).and_then(|s| s.as_object());
        let amount = extract_obj.and_then(|d| pick_f64(d, &["amount", "reward", "bonus", "granted", "added", "claimed_amount", "credit", "reward_points"]))
            .or_else(|| stats_opt.and_then(|s| pick_f64(s, &["amount", "reward", "bonus", "granted", "added", "claimed_amount", "credit", "reward_points"])));
        let quota = extract_obj.and_then(|d| pick_f64(d, &["quota_awarded"]))
            .or_else(|| stats_opt.and_then(|s| pick_f64(s, &["quota_awarded"])));
        let not_checked_in = |d: &Map<String, Value>| {
            ["checked_in", "claimed_today", "checked_in_today", "signed_today",
             "today_signed", "has_checked_in", "claimed"]
                .iter().any(|k| d.get(*k).and_then(|b| b.as_bool()) == Some(false))
        };
        let explicit_not_checked = extract_obj.map(|d| not_checked_in(d)).unwrap_or(false)
            || stats_opt.map(|d| not_checked_in(d)).unwrap_or(false);
        if fam == "voapi" {
            let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
            if code == 2 { return json!({"kind": "expired", "status": http_status, "message": msg}).to_string(); }
            if explicit_not_checked { return json!({"kind": "unconfirmed", "status": http_status, "message": msg}).to_string(); }
            // VoAPI code=1 alone is not proof of already-checked (unverified
            // second-hand semantics); require explicit already evidence.
            if is_already { return json!({"kind": "already", "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string(); }
            if (code != 0 && code != 200) && is_explicit_site_disabled_msg(&msg) {
                return json!({"kind": "site_disabled", "status": http_status, "message": msg}).to_string();
            }
            if code == 1 { return json!({"kind": "unconfirmed", "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string(); }
            // code:200 is a success envelope too (is_envelope_error parity).
            if (code == 0 || code == 200) && (200..300).contains(&http_status) { return json!({"kind": "done", "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string(); }
            return json!({"kind": "fail", "status": http_status, "message": msg}).to_string();
        }
        // Explicit not-checked fields override amount/data/already/409 text:
        // checked_in=false is NEVER a completed check-in.
        let enabled_false = extract_obj.and_then(|d| d.get("enabled").and_then(|b| b.as_bool())) == Some(false)
            || stats_opt.and_then(|d| d.get("enabled").and_then(|b| b.as_bool())) == Some(false)
            || v.get("enabled").and_then(|b| b.as_bool()) == Some(false);
        if enabled_false || is_explicit_site_disabled_msg(&msg) {
            return json!({"kind": "site_disabled", "status": http_status, "message": if msg.is_empty() { "站方已关闭签到".to_string() } else { msg }}).to_string();
        }
        if explicit_not_checked {
            return json!({"kind": "unconfirmed", "status": http_status, "message": msg}).to_string();
        }
        if is_already { return json!({"kind": "already", "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string(); }
        if http_status == 409 {
            return json!({"kind": "unconfirmed", "status": http_status, "message": if msg.is_empty() { "HTTP 409 冲突，待状态核验".to_string() } else { msg }}).to_string();
        }
        if is_envelope_error(v) { return json!({"kind": "fail", "status": http_status, "message": msg}).to_string(); }
        if (200..300).contains(&http_status) {
            let checked_true = extract_obj.map(|d| {
                ["checked_in", "claimed_today", "checked_in_today", "signed_today",
                 "today_signed", "has_checked_in", "claimed"]
                    .iter().any(|k| d.get(*k).and_then(|b| b.as_bool()) == Some(true))
            }).unwrap_or(false);
            // Arbitrary non-empty `data` is NOT a success signal; require an
            // explicit success envelope, checked flag, positive amount/quota,
            // or explicit success wording. Bare Sub2 2xx stays unconfirmed.
            let has_positive_signal = v.get("success").and_then(|b| b.as_bool()) == Some(true)
                || v.get("code").and_then(|c| c.as_i64()).map(|c| c == 0 || c == 200).unwrap_or(false)
                || checked_true
                || amount.map(|a| a > 0.0).unwrap_or(false)
                || quota.map(|q| q > 0.0).unwrap_or(false)
                || msg.contains("签到成功") || msg.contains("领取成功")
                || msg.to_ascii_lowercase().contains("check-in success")
                || msg.to_ascii_lowercase().contains("checked in successfully");
            if has_positive_signal {
                return json!({"kind": "done", "explicit": true, "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string();
            }
            return json!({"kind": "unconfirmed", "status": http_status, "amount": amount, "quota": quota, "message": msg}).to_string();
        }
    }
    if is_already { return json!({"kind": "already", "status": http_status, "message": msg}).to_string(); }
    if is_explicit_site_disabled_msg(&msg) {
        return json!({"kind": "site_disabled", "status": http_status, "message": msg}).to_string();
    }
    if http_status == 409 {
        return json!({"kind": "unconfirmed", "status": http_status, "message": if msg.is_empty() { "HTTP 409 冲突，待状态核验".to_string() } else { msg }}).to_string();
    }
    json!({"kind": "fail", "status": http_status, "message": msg}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_models_catalog_rejects_200_error_and_flattens_groups() {
        let e200: Value = serde_json::from_str(&parse_models_catalog_json(r#"{"code":500,"data":[]}"#)).unwrap();
        assert_eq!(e200["hasStruct"], false);
        let g: Value = serde_json::from_str(&parse_models_catalog_json(r#"{"data":{"openai":["gpt-4o"]}}"#)).unwrap();
        assert_eq!(g["models"][0], "gpt-4o");
        let p: Value = serde_json::from_str(&parse_models_catalog_json(
            r#"{"usable_group":{"default":"默认"},"data":[{"model_name":"claude-sonnet-4","enable_groups":["default"]},{"model_name":"vip-only","enable_groups":["svip"]},{"model_name":"disabled-m","enable_groups":[]}]}"#
        )).unwrap();
        assert_eq!(p["count"], 1);
        assert_eq!(p["models"][0], "claude-sonnet-4");
        let m: Value = serde_json::from_str(&parse_models_catalog_json(
            r#"{"data":{"pool_id":12,"has_more":false,"limit":50,"gpt-4o-mini":true}}"#
        )).unwrap();
        assert_eq!(m["count"], 1);
        assert_eq!(m["models"][0], "gpt-4o-mini");
    }

    #[test]
    fn test_checkin_r05_guards() {
        let f: Value = serde_json::from_str(&parse_checkin_response_json("sub2", 200, r#"{"data":{"claimed_today":false}}"#)).unwrap();
        assert_eq!(f["kind"], "unconfirmed");
        let w: Value = serde_json::from_str(&parse_checkin_response_json("newapi", 403, "<!DOCTYPE html><html>Just a moment</html>")).unwrap();
        assert_eq!(w["kind"], "waf");
        let v: Value = serde_json::from_str(&parse_checkin_response_json("voapi", 200, r#"{"code":0,"data":{"amount":1.5}}"#)).unwrap();
        assert_eq!(v["kind"], "done");
        assert_eq!(v["amount"], 1.5);
        // P1 false-already tightening
        let kind = |fam: &str, st: i32, body: &str| -> String {
            let v: Value = serde_json::from_str(&parse_checkin_response_json(fam, st, body)).unwrap();
            v["kind"].as_str().unwrap_or("").to_string()
        };
        assert_eq!(kind("sub2", 200, r#"{"data":{"checked_in":false,"amount":5}}"#), "unconfirmed");
        assert_eq!(kind("sub2", 200, r#"{"data":{"foo":1}}"#), "unconfirmed");
        assert_eq!(kind("sub2", 200, r#"{}"#), "unconfirmed");
        assert_eq!(kind("sub2", 200, r#"{"message":"not already checked in"}"#), "unconfirmed");
        assert_eq!(kind("sub2", 200, r#"{"message":"尚未签到"}"#), "unconfirmed");
        assert_eq!(kind("voapi", 200, r#"{"code":1}"#), "unconfirmed");
        assert_eq!(kind("voapi", 200, r#"{"code":1,"msg":"今日已签到"}"#), "already");
        assert_eq!(kind("sub2", 200, r#"{"code":0,"data":{"amount":2}}"#), "done");
        assert_eq!(kind("newapi", 200, r#"{"success":true,"data":{"quota_awarded":5000}}"#), "done");
    }

    #[test]
    fn test_build_codex_and_claude_headers() {
        let c_req = json!({"ua": CODEX_CLI_UA, "shape": "responses", "uid": "7", "veloera": true}).to_string();
        let c_out: Value = serde_json::from_str(&build_client_headers_json(&c_req)).unwrap();
        assert_eq!(c_out["headers"]["originator"], "codex_cli_rs");
        assert_eq!(c_out["headers"]["OpenAI-Beta"], "responses=experimental");
        assert_eq!(c_out["headers"]["Veloera-User"], "7");

        let a_req = json!({"ua": CLAUDE_CLI_UA, "shape": "messages", "uid": "9"}).to_string();
        let a_out: Value = serde_json::from_str(&build_client_headers_json(&a_req)).unwrap();
        assert_eq!(a_out["headers"]["x-app"], "cli");
        assert!(a_out["headers"].get("New-API-User").is_none());
    }

    #[test]
    fn test_station_snapshot_all_families_and_error_rejection() {
        let bad: Value = serde_json::from_str(&parse_station_snapshot_json("sub2", r#"{"code":401,"data":{"balance":0}}"#, 500000.0)).unwrap();
        assert_eq!(bad["ok"], false);

        let na: Value = serde_json::from_str(&parse_station_snapshot_json("newapi", r#"{"success":true,"data":{"quota":1000000,"used_quota":500000,"request_count":5,"checked_in_today":true}}"#, 500000.0)).unwrap();
        assert_eq!(na["balance"], 2.0);
        assert_eq!(na["checkedIn"], true);

        let vo: Value = serde_json::from_str(&parse_station_snapshot_json("voapi", r#"{"code":0,"data":{"basicBalance":3.5,"bindBalance":1.5,"currency":"CNY"}}"#, 500000.0)).unwrap();
        assert_eq!(vo["balance"], 5.0);
        assert_eq!(vo["voCurrency"], "CNY");
    }

    #[test]
    fn test_r42_bare_checked_in_not_snapshot_checked() {
        let bare: Value = serde_json::from_str(&parse_station_snapshot_json("newapi",
            r#"{"success":true,"data":{"quota":500000,"checked_in":true,"is_checked_in":true}}"#, 500000.0)).unwrap();
        assert_eq!(bare["checkedIn"], false);
        let today: Value = serde_json::from_str(&parse_station_snapshot_json("newapi",
            r#"{"success":true,"data":{"quota":500000,"stats":{"checked_in_today":true}}}"#, 500000.0)).unwrap();
        assert_eq!(today["checkedIn"], true);
        let r: Value = serde_json::from_str(&parse_checkin_response_json("newapi", 403,
            "<html>login expired</html>")).unwrap();
        assert_ne!(r["kind"], "expired");
    }
    #[test]
    fn test_checkin_response_nested_stats_reward_string_done() {
        let r: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 200, r#"{"data":{"stats":{"reward":"2.5"}}}"#
        )).unwrap();
        assert_eq!(r["kind"], "done");
        assert_eq!(r["amount"], 2.5);
        let r2: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 200, r#"{"data":{"stats":{"quota_awarded":"500000"}}}"#
        )).unwrap();
        assert_eq!(r2["kind"], "done");
        assert_eq!(r2["quota"], 500000.0);
        // Negative guard: stats reward must not override explicit not-checked.
        let r3: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 200, r#"{"data":{"stats":{"checked_in_today":false,"reward":"2.5"}}}"#
        )).unwrap();
        assert_eq!(r3["kind"], "unconfirmed");
    }

    #[test]
    fn resid_code200_envelope_proto_parity() {
        // code:200 is a success envelope everywhere (is_envelope_error parity),
        // including the voapi branch.
        let v: Value = serde_json::from_str(&parse_checkin_response_json(
            "voapi", 200, r#"{"code":200,"data":{"amount":1.5}}"#)).unwrap();
        assert_eq!(v["kind"], "done", "{}", v);
        let n: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 200, r#"{"code":200,"data":{"amount":2}}"#)).unwrap();
        assert_eq!(n["kind"], "done", "{}", n);
        // Structured 403 auth semantics align with bg is_auth_dead_403.
        let a: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 403, r#"{"message":"unauthorized"}"#)).unwrap();
        assert_eq!(a["kind"], "expired", "{}", a);
        let b: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 403, "forbidden unauth token expired")).unwrap();
        assert_ne!(b["kind"], "expired", "{}", b);
    }

    #[test]
    fn test_421_site_disabled_detection_and_false_positive_guards() {
        for (fam, status, body) in [
            ("newapi", 200, r#"{"success":false,"message":"签到功能未开启"}"#),
            ("newapi", 400, r#"{"success":false,"message":"管理员已关闭签到"}"#),
            ("newapi", 403, r#"{"message":"Check-in is disabled by administrator"}"#),
            ("newapi", 200, r#"{"success":true,"data":{"enabled":false,"checked_in_today":false}}"#),
            ("sub2", 200, r#"{"code":0,"data":{"enabled":false}}"#),
            ("voapi", 200, r#"{"code":1,"msg":"暂未开放签到"}"#),
            ("newapi", 200, r#"{"success":false,"message":"该站签到未开启"}"#),
        ] {
            let r: Value = serde_json::from_str(&parse_checkin_response_json(fam, status, body)).unwrap();
            assert_eq!(r["kind"], "site_disabled", "expected site_disabled for {} {} {}: {}", fam, status, body, r);
        }
        // Account-level / ban / group / already must NEVER be misclassified as site_disabled
        for (fam, status, body) in [
            ("newapi", 403, r#"{"success":false,"message":"账号已被封禁，签到已关闭"}"#),
            ("newapi", 403, r#"{"success":false,"message":"当前用户组不支持签到"}"#),
            ("newapi", 403, r#"{"message":"account is disabled"}"#),
            ("newapi", 409, r#"{"success":false,"message":"今日已签到"}"#),
            ("newapi", 400, r#"{"success":false,"message":"签到功能已开启，请稍后重试"}"#),
            ("newapi", 400, r#"{"success":false,"message":"签到已开启"}"#),
        ] {
            let r: Value = serde_json::from_str(&parse_checkin_response_json(fam, status, body)).unwrap();
            assert_ne!(r["kind"], "site_disabled", "false positive site_disabled for {} {} {}: {}", fam, status, body, r);
        }
        // P1-5: HTTP 409 with checked_in_today:false or generic conflict must NEVER be marked already
        let c1: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 409, r#"{"data":{"checked_in_today":false},"message":"请稍后重试"}"#)).unwrap();
        assert_eq!(c1["kind"], "unconfirmed", "409 + checked_in_today:false must not be already: {}", c1);
        let c2: Value = serde_json::from_str(&parse_checkin_response_json(
            "sub2", 409, r#"{"message":"request conflict, retry later"}"#)).unwrap();
        assert_eq!(c2["kind"], "unconfirmed", "generic 409 conflict must not be already: {}", c2);
        let c3: Value = serde_json::from_str(&parse_checkin_response_json(
            "newapi", 409, r#"{"message":"今日已签到"}"#)).unwrap();
        assert_eq!(c3["kind"], "already", "explicit already 409 stays already: {}", c3);
    }
}
