use crate::http::{execute_http_fetch, next_req_id, HttpFetchRequest};
use crate::protocol::{
    build_client_headers_json, parse_checkin_response_json,
    parse_station_snapshot_json, CLAUDE_CLI_UA, CODEX_CLI_UA, OPENCODE_UA,
};
use crate::security::{is_http_or_https_url, origin_of_url};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const MAX_CLOCK_OFFSET_MS: i64 = 14 * 3600 * 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSnapshotRequest {
    pub stations: Vec<Value>,
    #[serde(default)]
    pub prev_snap: Option<Value>,
    #[serde(default)]
    pub today: String,
    #[serde(default)]
    pub now_hm: String,
    #[serde(default)]
    pub now_ms: i64,
    #[serde(default)]
    pub tz_offset_ms: i64,
    #[serde(default)]
    pub added_delta_usd: f64,
}

fn clamp_clock_offset(ms: i64) -> i64 {
    ms.clamp(-MAX_CLOCK_OFFSET_MS, MAX_CLOCK_OFFSET_MS)
}

/// Convert Unix epoch milliseconds + local timezone offset + server clock offset to YYYY-MM-DD
/// using Howard Hinnant's civil-from-days algorithm (zero external crate dependency).
pub(crate) fn format_day_from_ms(epoch_ms: i64, tz_offset_ms: i64, clock_offset_ms: i64) -> String {
    let local_ms = epoch_ms
        .saturating_add(tz_offset_ms)
        .saturating_add(clamp_clock_offset(clock_offset_ms));
    let days = local_ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}", year, m, d)
}

pub(crate) fn is_waf_shielded(status: u16, body: &str) -> bool {
    let low = body.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    let is_html = low.starts_with("<!doctype") || low.starts_with("<html") || low.contains("<head>");
    if low.contains("just a moment")
        || low.contains("cf-browser-verification")
        || low.contains("challenges.cloudflare")
        || low.contains("attention required! | cloudflare")
        || low.contains("ray id") && is_html
    {
        return true;
    }
    is_html && matches!(status, 403 | 429 | 503 | 520 | 521 | 522 | 523 | 525)
}

fn is_points_station(st: &Value) -> bool {
    st.get("points").and_then(|v| v.as_bool()) == Some(true)
        || st
            .get("dispType")
            .and_then(|v| v.as_str())
            .map(|s| s.eq_ignore_ascii_case("POINTS"))
            .unwrap_or(false)
}

fn is_tokens_station(st: &Value) -> bool {
    st.get("tokens").and_then(|v| v.as_bool()) == Some(true)
        || st.get("dispType").and_then(|v| v.as_str()).map(|s| s.eq_ignore_ascii_case("TOKENS")).unwrap_or(false)
}
fn is_requests_station(st: &Value) -> bool {
    st.get("requestsUnit").and_then(|v| v.as_bool()) == Some(true)
        || st.get("dispType").and_then(|v| v.as_str()).map(|s| s.eq_ignore_ascii_case("REQUESTS")).unwrap_or(false)
}
fn is_usd_countable_station(st: &Value) -> bool {
    if is_points_station(st) || is_tokens_station(st) || is_requests_station(st) { return false; }
    if st.get("voCny").and_then(|v| v.as_bool()) == Some(true) { return false; }
    let nat = st.get("nativeCurrency").and_then(|v| v.as_str()).unwrap_or("").trim();
    if !nat.is_empty() && !nat.eq_ignore_ascii_case("USD") { return false; }
    let dt = st.get("dispType").and_then(|v| v.as_str()).unwrap_or("").trim();
    if dt.eq_ignore_ascii_case("CUSTOM") || dt.eq_ignore_ascii_case("EUR") || dt.eq_ignore_ascii_case("HKD") || dt.eq_ignore_ascii_case("JPY") || dt.eq_ignore_ascii_case("GBP") { return false; }
    let bm = st.get("billingMode").and_then(|v| v.as_str()).unwrap_or("").trim();
    if bm.eq_ignore_ascii_case("payg") || bm.eq_ignore_ascii_case("unmetered") { return false; }
    true
}
fn format_compact_tokens(raw_tok: f64) -> String {
    let abs = raw_tok.abs();
    if abs >= 1_000_000_000.0 { format!("{:.1}B tok", raw_tok / 1_000_000_000.0) }
    else if abs >= 1_000_000.0 { format!("{:.1}M tok", raw_tok / 1_000_000.0) }
    else if abs >= 10_000.0 { format!("{:.1}K tok", raw_tok / 1_000.0) }
    else { format!("{} tok", raw_tok.round() as i64) }
}
pub(crate) fn format_widget_val(st: &Value, cur_bal: Option<f64>) -> String {
    let bm = st.get("billingMode").and_then(|v| v.as_str()).unwrap_or("");
    let bal = match cur_bal {
        Some(v) if v.is_finite() => v,
        _ => {
            if bm.eq_ignore_ascii_case("unmetered") { return "本地直连".to_string(); }
            if bm.eq_ignore_ascii_case("payg") { return "按量直连".to_string(); }
            if bm.eq_ignore_ascii_case("subscription") { return "订阅套餐".to_string(); }
            return "—".to_string();
        }
    };
    if is_points_station(st) { return format!("{} 积分", bal.round() as i64); }
    if is_requests_station(st) { return format!("{} 次", bal.round() as i64); }
    if is_tokens_station(st) {
        let qpu = st.get("quotaPerUnit").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v > 0.0).unwrap_or(500_000.0);
        return format_compact_tokens(bal * qpu);
    }
    let sym = st.get("sym").and_then(|v| v.as_str()).unwrap_or("$");
    let rate = st.get("rate").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v > 0.0).unwrap_or(1.0);
    format!("{}{:.2}", sym, bal * rate)
}

struct RowCand {
    priority: u8,
    orig_idx: usize,
    row: Value,
}

pub fn build_widget_snapshot_json(req_json: &str) -> String {
    let req: WidgetSnapshotRequest = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string(),
    };

    let mut rows: Vec<RowCand> = Vec::with_capacity(req.stations.len());
    let mut total_elig: i64 = 0;
    let mut total_done: i64 = 0;
    let mut connected_n: i64 = 0;
    let mut warn_st_n: i64 = 0;
    let mut ok_st_n: i64 = 0;
    let mut total_usd: f64 = 0.0;

    for (idx, st) in req.stations.iter().enumerate() {
        let accts = match st.get("accounts").and_then(|v| v.as_array()) {
            Some(a) => a,
            None => continue,
        };
        let is_usd_ok = is_usd_countable_station(st);
        let st_low_th = st.get("lowBalThreshold").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0);
        let st_sub_days = st.get("subDaysLeft").and_then(|v| v.as_i64());
        let active_aid = st
            .get("activeAcctId")
            .and_then(|v| v.as_str())
            .unwrap_or("default");
        let st_ck_disabled = st.get("checkinDisabled").and_then(|v| v.as_bool()) == Some(true);
        let st_clock_off = st
            .get("srvClockOffsetMs")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        let mut st_conn = false;
        let mut st_has_warn = false;
        let mut st_any_ck_elig = false;
        let mut st_any_ck_todo = false;
        let mut st_warn_tag = String::new();
        let mut st_warn_lvl = "err";
        let mut st_total_bal: Option<f64> = None;

        let _ = active_aid;
        for a in accts.iter() {
            let cur_bal = a
                .get("balance")
                .and_then(|v| v.as_f64())
                .filter(|v| v.is_finite());
            let state = a.get("state").and_then(|v| v.as_str()).unwrap_or("");
            if cur_bal.is_some() || state == "ok" {
                st_conn = true;
            }
            if let Some(b) = cur_bal {
                if b >= 0.0 && is_usd_ok {
                    total_usd += b;
                }
            }

            let w_clock_off = a
                .get("srvClockOffsetMs")
                .and_then(|v| v.as_i64())
                .unwrap_or(st_clock_off);
            let w_today = if req.now_ms > 0 {
                format_day_from_ms(req.now_ms, req.tz_offset_ms, w_clock_off)
            } else {
                req.today.clone()
            };
            let a_banned = a.get("banned").and_then(|v| v.as_bool()) == Some(true);
            let w_ck_state = a.get("checkin").and_then(|v| v.as_str()).unwrap_or("");
            let ck_elig = !a_banned
                && !st_ck_disabled
                && w_ck_state != "none"
                && (w_ck_state == "todo" || w_ck_state == "done");
            let ck_day = a.get("checkinDay").and_then(|v| v.as_str()).unwrap_or("");
            let ck_done = ck_elig && w_ck_state == "done" && ck_day == w_today;

            if ck_elig {
                total_elig += 1;
                st_any_ck_elig = true;
                if ck_done {
                    total_done += 1;
                } else {
                    st_any_ck_todo = true;
                }
            }

            let usage_off = a.get("usageDisabled").and_then(|v| v.as_bool()) == Some(true);
            let meta_conn_state = a.get("connState").and_then(|v| v.as_str()).unwrap_or("");
            let (acct_warn_tag, acct_warn_lvl) = if a_banned {
                ("封禁", "err")
            } else if state == "needlogin" {
                ("掉线", "warn")
            } else if !usage_off && meta_conn_state == "fail" {
                ("不通", "err")
            } else if !usage_off && meta_conn_state == "existent" {
                ("探针", "warn")
            } else if !usage_off && meta_conn_state == "nokey" {
                ("无钥", "warn")
            } else if state == "error" {
                ("异常", "err")
            } else {
                ("", "err")
            };

            if !acct_warn_tag.is_empty()
                && (!st_has_warn || (st_warn_lvl == "warn" && acct_warn_lvl == "err"))
            {
                st_has_warn = true;
                st_warn_tag = acct_warn_tag.to_string();
                st_warn_lvl = acct_warn_lvl;
            }
            if let Some(b) = cur_bal {
                st_total_bal = Some(st_total_bal.unwrap_or(0.0) + b);
            }
        }

        if !st_has_warn {
            if let Some(dl) = st_sub_days {
                if dl <= 3 {
                    st_has_warn = true;
                    st_warn_tag = if dl <= 0 { "已到期".to_string() } else { format!("剩{}天", dl) };
                    st_warn_lvl = "warn";
                }
            } else if st_low_th > 0.0 {
                if let Some(tb) = st_total_bal {
                    if tb < st_low_th {
                        st_has_warn = true;
                        st_warn_tag = "低余额".to_string();
                        st_warn_lvl = "warn";
                    }
                }
            }
        }
        if st_conn {
            connected_n += 1;
        }
        if st_has_warn {
            warn_st_n += 1;
        } else if st_conn {
            ok_st_n += 1;
        }

        let st_ck_badge = if st_any_ck_elig {
            if st_any_ck_todo { "todo" } else { "done" }
        } else {
            ""
        };
        let mut wi = json!({
            "name": st.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "val": format_widget_val(st, st_total_bal),
            "ok": !st_has_warn,
            "ck": st_ck_badge
        });
        if st_has_warn {
            wi["tag"] = json!(st_warn_tag);
            wi["lvl"] = json!(st_warn_lvl);
        }

        let priority = if st_has_warn && st_warn_lvl == "err" {
            0
        } else if st_has_warn {
            1
        } else if st_ck_badge == "todo" {
            2
        } else if st_conn {
            3
        } else {
            4
        };
        rows.push(RowCand {
            priority,
            orig_idx: idx,
            row: wi,
        });
    }

    rows.sort_by(|a, b| a.priority.cmp(&b.priority).then(a.orig_idx.cmp(&b.orig_idx)));
    let widget_items: Vec<Value> = rows.into_iter().take(6).map(|r| r.row).collect();

    let prev_inc_usd = req
        .prev_snap
        .as_ref()
        .and_then(|ps| {
            let pday = ps.get("todayIncomeDay").and_then(|v| v.as_str()).unwrap_or("");
            if pday == req.today {
                ps.get("todayIncomeUsd")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite())
            } else {
                Some(0.0)
            }
        })
        .unwrap_or(0.0);
    let added = if req.added_delta_usd.is_finite() { req.added_delta_usd } else { 0.0 };
    let accum_today_inc_usd = prev_inc_usd + added;
    let ck_denom = total_elig.max(total_done);
    let todo_rem = (ck_denom - total_done).max(0);
    let right_v = if accum_today_inc_usd > 0.0001 {
        format!("今日进账 +${:.2}", accum_today_inc_usd)
    } else if warn_st_n > 0 {
        format!("正常 {} · 异常 {}", ok_st_n, warn_st_n)
    } else if todo_rem > 0 {
        format!("待签 {} 项", todo_rem)
    } else {
        format!("正常 {} 家 · 全畅通", ok_st_n)
    };

    let ck_text = if ck_denom > 0 {
        format!("今日已签 {}/{}", total_done, ck_denom)
    } else if warn_st_n > 0 {
        format!("正常 {} · 异常 {}", ok_st_n, warn_st_n)
    } else {
        format!("已接 {}/{} 家 · 免签", connected_n, req.stations.len())
    };
    json!({
        "ok": true,
        "time": format!("更新 {}", req.now_hm),
        "leftK": format!("总余额 · 已接 {}/{} 家", connected_n, req.stations.len()),
        "balOnly": format!("${:.2}", total_usd),
        "totalBal": format!("${:.2} · {}家", total_usd, connected_n),
        "ckText": ck_text,
        "allCkDone": (ck_denom > 0 && todo_rem == 0) || (ck_denom == 0 && warn_st_n == 0),
        "todayIncomeUsd": accum_today_inc_usd,
        "todayIncomeDay": req.today,
        "rightV": right_v,
        "connCount": connected_n,
        "okCount": ok_st_n,
        "warnCount": warn_st_n,
        "totalCount": req.stations.len(),
        "items": widget_items
    })
    .to_string()
}

// ============================================================================
// Phase 8: Rust Async Background Sync, API Key Probe & Check-in State Machine
// ============================================================================

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CkApiCfg {
    #[serde(default)] pub url: String,
    #[serde(default)] pub method: String,
    #[serde(default)] pub body: String,
    #[serde(default)] pub ct: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BgAccountSyncReq {
    pub st_id: String,
    #[serde(default)] pub st_name: String,
    #[serde(default)] pub acct_id: String,
    #[serde(default)] pub family: String,
    #[serde(default)] pub gen_style: String,
    #[serde(default)] pub site_url: String,
    #[serde(default)] pub api_base: String,
    #[serde(default)] pub api_host: String,
    #[serde(default)] pub cookie: String,
    #[serde(default)] pub web_token: String,
    #[serde(default)] pub web_access_token: String,
    #[serde(default)] pub web_refresh: String,
    #[serde(default)] pub web_sid: String,
    #[serde(default)] pub web_no_refresh: bool,
    #[serde(default)] pub sub2_no_refresh: bool,
    #[serde(default)] pub api_token: String,
    #[serde(default)] pub user_id: String,
    #[serde(default)] pub email: String,
    #[serde(default)] pub primary_api_key: String,
    #[serde(default)] pub probe_ua: String,
    #[serde(default)] pub veloera: bool,
    #[serde(default)] pub visit_ck: Option<bool>,
    #[serde(default)] pub ck_page: String,
    #[serde(default)] pub checkin_path: String,
    #[serde(default)] pub ck_api: Option<CkApiCfg>,
    #[serde(default)] pub ck_api_url: String,
    #[serde(default)] pub ck_api_method: String,
    #[serde(default)] pub ck_api_body: String,
    #[serde(default)] pub ck_delay_sec: f64,
    #[serde(default)] pub quota_per_unit: f64,
    #[serde(default)] pub prev_balance: Option<f64>,
    #[serde(default)] pub is_points: bool,
    #[serde(default)] pub is_tokens: bool,
    #[serde(default)] pub is_vo_cny: bool,
    #[serde(default)] pub do_refresh: bool,
    #[serde(default)] pub do_probe_key: bool,
    #[serde(default)] pub do_checkin: bool,
    #[serde(default)] pub allow_private: bool,
    #[serde(default)] pub proxy_spec: String,
    #[serde(default)] pub default_ua: String,
    #[serde(default)] pub custom_headers: BTreeMap<String, String>,
}

/// Mutable per-account sync state: token rotation + credential patch-back + diag.
/// Mirrors the former Java implementation (refresh/query/probe/checkin in
/// MirrorNativeKit) so the orchestrator can switch without behaviour change.
struct BgCtx {
    req: BgAccountSyncReq,
    fam: String,
    site_orig: String,
    api_orig: String,
    cred_patch: Map<String, Value>,
    cred_removals: Vec<String>,
    diag: Vec<Value>,
    last_date: String,
}

impl BgCtx {
    fn diag(&mut self, cat: &str, target: &str, status: u16, msg: &str) {
        self.diag.push(json!({"cat": cat, "target": target, "status": status, "msg": msg}));
    }
    fn patch(&mut self, k: &str, v: Value) { self.cred_patch.insert(k.to_string(), v); }
    fn remove_cred(&mut self, k: &str) {
        self.cred_patch.remove(k);
        if !self.cred_removals.iter().any(|x| x == k) { self.cred_removals.push(k.to_string()); }
    }
    fn eff_orig(&self) -> String {
        if !self.site_orig.is_empty() { self.site_orig.clone() } else { self.api_orig.clone() }
    }
    fn is_visit(&self) -> bool {
        if let Some(v) = self.req.visit_ck { return v; }
        // freegg default visit-type (Java parity)
        let host = origin_of_url(&self.req.site_url).split("://").nth(1).unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
        self.req.st_id == "freegg" || host == "freegg.app" || host.ends_with(".freegg.app")
    }
    async fn http(&mut self, url: &str, method: &str, mut headers: BTreeMap<String, String>, body: Option<String>)
        -> (u16, String, String, String) {
        let m = if method.trim().is_empty() { "GET".to_string() } else { method.trim().to_ascii_uppercase() };
        if !headers.keys().any(|k| k.eq_ignore_ascii_case("user-agent")) && !self.req.default_ua.trim().is_empty() {
            headers.insert("User-Agent".to_string(), self.req.default_ua.trim().to_string());
        }
        let orig = origin_of_url(url);
        if m != "GET" && m != "HEAD" && !orig.is_empty() {
            headers.entry("Origin".to_string()).or_insert_with(|| orig.clone());
            headers.entry("Referer".to_string()).or_insert_with(|| format!("{}/", orig));
            if !headers.keys().any(|k| k.eq_ignore_ascii_case("x-csrf-token")) {
                if let Some(ck) = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("cookie")).map(|(_, v)| v.clone()) {
                    for part in ck.split(';') {
                        let tr = part.trim();
                        if let Some(v) = tr.strip_prefix("chatgpt2api_csrf=") {
                            let dec = percent_decode(v);
                            if !dec.is_empty() { headers.insert("X-CSRF-Token".to_string(), dec); }
                            break;
                        }
                    }
                }
            }
        }
        let resp = execute_http_fetch(HttpFetchRequest {
            req_id: next_req_id("bg-sm"),
            url: url.to_string(),
            method: m,
            headers,
            body,
            timeout_ms: 12000,
            max_bytes: 512 * 1024,
            max_redirects: Some(4),
            with_session: false,
            strict_same_origin_redirect: true,
            forbid_cross_origin_307_308: false,
            // LAN boundary: only user-configured stations (Java computes this)
            allow_private_first_hop: self.req.allow_private,
            proxy_spec: self.req.proxy_spec.clone(),
            batch_id: String::new(),
            default_ua: self.req.default_ua.clone(),
        }).await;
        if !resp.date.is_empty() { self.last_date = resp.date.clone(); }
        (resp.status, resp.text, resp.date, resp.error)
    }
    fn base_headers(&self) -> BTreeMap<String, String> {
        let mut h = BTreeMap::new();
        if !self.req.cookie.trim().is_empty() {
            h.insert("Cookie".to_string(), self.req.cookie.trim().to_string());
        }
        for (k, v) in &self.req.custom_headers {
            if !k.trim().is_empty() && !v.trim().is_empty() { h.insert(k.clone(), v.clone()); }
        }
        h
    }
    fn auth_headers(&self) -> BTreeMap<String, String> {
        let mut hd = self.base_headers();
        match self.fam.as_str() {
            "sub2" | "voapi" => {
                if !self.req.web_token.is_empty() {
                    hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_token));
                }
            }
            "generic" => {
                if !self.req.web_token.is_empty() {
                    hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_token));
                }
            }
            _ => {
                if !self.req.api_token.is_empty() && !self.req.user_id.is_empty() {
                    hd.insert("Authorization".to_string(), self.req.api_token.clone());
                } else if !self.req.web_access_token.is_empty() {
                    hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_access_token));
                } else if !self.req.web_token.is_empty() {
                    hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_token));
                }
            }
        }
        if !self.req.user_id.is_empty() {
            hd.insert("New-Api-User".to_string(), self.req.user_id.clone());
            if self.req.veloera { hd.insert("Veloera-User".to_string(), self.req.user_id.clone()); }
        }
        hd
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) { out.push(v); i += 3; continue; }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn is_waf_challenge_html(status: u16, body: &str) -> bool {
    if body.is_empty() { return false; }
    let low: String = body.chars().take(2400).collect::<String>().to_ascii_lowercase();
    let sig = low.contains("just a moment") || low.contains("cf-browser-verification")
        || low.contains("challenges.cloudflare") || low.contains("_cf_chl_opt")
        || low.contains("attention required") || low.contains("ddos-guard")
        || low.contains("enable javascript and cookies");
    if sig { return true; }
    let t = body.trim_start().to_ascii_lowercase();
    let html = t.starts_with("<!doctype") || t.starts_with("<html") || t.starts_with("<head") || t.starts_with("<body");
    matches!(status, 403 | 503 | 429) && html
}

/// Java isWafShielded: any HTML body counts as shielded for bg API calls.
fn is_waf_shielded_java(status: u16, body: &str) -> bool {
    let t = body.trim_start().to_ascii_lowercase();
    if t.starts_with("<!doctype") || t.starts_with("<html") || t.starts_with("<head") || t.starts_with("<body") {
        return true;
    }
    if body.is_empty() { return false; }
    if matches!(status, 403 | 503 | 429) {
        let low: String = body.chars().take(1600).collect::<String>().to_ascii_lowercase();
        return low.contains("just a moment") || low.contains("cf-browser-verification")
            || low.contains("challenges.cloudflare") || low.contains("_cf_chl_opt")
            || low.contains("attention required") || low.contains("ddos-guard")
            || low.contains("enable javascript and cookies");
    }
    false
}

fn identity_mismatch(resp: &Value, expected_id: &str, expected_email: &str) -> bool {
    // Only a positive contradiction counts; missing fields prove nothing.
    let mut objs: Vec<&Value> = vec![resp];
    if let Some(d) = resp.get("data") { objs.push(d); }
    if let Some(u) = resp.get("user") { objs.push(u); }
    if let Some(u) = resp.get("data").and_then(|d| d.get("user")) { objs.push(u); }
    for o in objs {
        if !expected_id.is_empty() {
            for k in ["id", "user_id", "uid"] {
                if let Some(v) = o.get(k) {
                    let got = v.as_str().map(|x| x.to_string())
                        .or_else(|| v.as_i64().map(|x| x.to_string())).unwrap_or_default();
                    if !got.is_empty() && got != expected_id { return true; }
                }
            }
        }
        if !expected_email.is_empty() {
            if let Some(em) = o.get("email").and_then(|x| x.as_str()) {
                if !em.is_empty() && !em.eq_ignore_ascii_case(expected_email) { return true; }
            }
        }
    }
    false
}

async fn refresh_newapi_token(ctx: &mut BgCtx) -> bool {
    if ctx.req.web_no_refresh { return false; }
    let site = ctx.site_orig.clone();
    if site.is_empty() { return false; }
    let mut hd = BTreeMap::new();
    hd.insert("Origin".to_string(), site.clone());
    hd.insert("Referer".to_string(), format!("{}/", site));
    if !ctx.req.cookie.trim().is_empty() { hd.insert("Cookie".to_string(), ctx.req.cookie.trim().to_string()); }
    if !ctx.req.user_id.is_empty() {
        hd.insert("New-Api-User".to_string(), ctx.req.user_id.clone());
        if ctx.req.veloera { hd.insert("Veloera-User".to_string(), ctx.req.user_id.clone()); }
    }
    if !ctx.req.web_sid.is_empty() { hd.insert("X-Auth-Session".to_string(), ctx.req.web_sid.clone()); }
    let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/auth/refresh", site), "POST", hd, None).await;
    if !err.is_empty() { return false; }
    if code == 404 || code == 405 {
        ctx.req.web_no_refresh = true;
        ctx.patch("webNoRefresh", json!(true));
        return false;
    }
    if !(200..300).contains(&code) { return false; }
    let j: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => return false };
    // Refresh identity check: never store another account's token.
    if identity_mismatch(&j, &ctx.req.user_id, &ctx.req.email) { return false; }
    let bundle = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
    let tok = bundle.get("access_token").and_then(|v| v.as_str()).unwrap_or("");
    if tok.is_empty() { return false; }
    let exp = bundle.get("access_expires_at").and_then(|v| v.as_i64()).unwrap_or(0);
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    let exp_ms = if exp > 1_000_000_000_000 { exp } else if exp > 0 { exp * 1000 } else { now_ms + 600_000 };
    ctx.req.web_access_token = tok.to_string();
    ctx.patch("webAccessToken", json!(tok));
    ctx.patch("webAccessExp", json!(exp_ms));
    true
}

async fn refresh_sub2_token(ctx: &mut BgCtx) -> bool {
    if ctx.req.sub2_no_refresh { return false; }
    let rt = ctx.req.web_refresh.clone();
    if rt.is_empty() { return false; }
    let api = ctx.api_orig.clone();
    if api.is_empty() { return false; }
    let mut hd = BTreeMap::new();
    hd.insert("Content-Type".to_string(), "application/json".to_string());
    if !ctx.req.cookie.trim().is_empty() { hd.insert("Cookie".to_string(), ctx.req.cookie.trim().to_string()); }
    let body = json!({"refresh_token": rt}).to_string();
    let (code, txt, _d, err) = ctx.http(&format!("{}/api/v1/auth/refresh", api), "POST", hd, Some(body)).await;
    if !err.is_empty() { return false; }
    if code == 401 && !is_waf_shielded_java(code, &txt) {
        ctx.req.web_refresh.clear();
        ctx.remove_cred("webRefresh");
        return false;
    }
    if code == 403 && !is_waf_shielded_java(code, &txt) {
        let low = txt.to_ascii_lowercase();
        if low.contains("invalid") || low.contains("expired") || low.contains("revoked") || low.contains("refresh") {
            ctx.req.web_refresh.clear();
            ctx.remove_cred("webRefresh");
        }
        return false;
    }
    if !(200..300).contains(&code) || is_waf_shielded_java(code, &txt) { return false; }
    let j: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => return false };
    if identity_mismatch(&j, &ctx.req.user_id, &ctx.req.email) { return false; }
    let d = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
    let at = ["access_token", "accessToken", "token"].iter()
        .find_map(|k| d.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    if at.is_empty() { return false; }
    let nrt = ["refresh_token", "refreshToken"].iter()
        .find_map(|k| d.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    ctx.req.web_token = at.to_string();
    ctx.patch("webToken", json!(at));
    if !nrt.is_empty() {
        ctx.req.web_refresh = nrt.to_string();
        ctx.patch("webRefresh", json!(nrt));
    }
    ctx.patch("sessionAt", json!(now_ms));
    true
}

#[derive(Default)]
struct BalResult {
    balance: Option<f64>,
    expired: bool,
    waf_blocked: bool,
    net_error: bool,
    status: u16,
    checked_in_hint: bool,
}

fn snap_balance(fam: &str, txt: &str, qpu: f64) -> Option<f64> {
    let snap: Value = serde_json::from_str(&parse_station_snapshot_json(fam, txt, qpu)).ok()?;
    if snap.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        snap.get("balance").and_then(|v| v.as_f64()).filter(|v| v.is_finite())
    } else { None }
}

async fn query_balance(ctx: &mut BgCtx) -> BalResult {
    let mut out = BalResult::default();
    if ctx.site_orig.is_empty() && ctx.api_orig.is_empty() { return out; }
    let qpu = if ctx.req.quota_per_unit.is_finite() && ctx.req.quota_per_unit > 0.0 {
        ctx.req.quota_per_unit
    } else { 500_000.0 };
    let fam = ctx.fam.clone();
    let site = ctx.eff_orig();
    let api = if ctx.api_orig.is_empty() { site.clone() } else { ctx.api_orig.clone() };

    if fam == "sub2" {
        let mut hd = ctx.base_headers();
        if !ctx.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        }
        let url = format!("{}/api/v1/auth/me", api);
        let (mut code, mut txt, _d, err) = ctx.http(&url, "GET", hd.clone(), None).await;
        if err.is_empty() && (code == 401 || code == 403) && !is_waf_shielded_java(code, &txt) {
            if refresh_sub2_token(ctx).await {
                hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
                let r = ctx.http(&url, "GET", hd, None).await;
                code = r.0; txt = r.1;
            }
        }
        out.status = code;
        if !err.is_empty() || code == 0 { out.net_error = true; return out; }
        if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
        if code == 401 || code == 403 { out.expired = true; return out; }
        if (200..300).contains(&code) {
            if let Some(b) = snap_balance("sub2", &txt, qpu) { out.balance = Some(b); return out; }
            if let Ok(j) = serde_json::from_str::<Value>(&txt) {
                let u = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
                if let Some(b) = u.get("balance").and_then(|v| v.as_f64()) { out.balance = Some(b); return out; }
            }
        }
        if code >= 500 || !(200..300).contains(&code) { out.net_error = true; }
        return out;
    }
    if fam == "generic" {
        let mut hd = ctx.base_headers();
        if !ctx.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        }
        if ctx.req.gen_style == "chatgpt2api" || ctx.req.gen_style.is_empty() {
            let (a_code, a_txt, _d, a_err) = ctx.http(&format!("{}/auth/status", site), "GET", hd.clone(), None).await;
            if a_err.is_empty() {
                if is_waf_shielded_java(a_code, &a_txt) { out.status = a_code; out.waf_blocked = true; return out; }
                if (200..300).contains(&a_code) {
                    if let Ok(aj) = serde_json::from_str::<Value>(&a_txt) {
                        if let Some(auth) = aj.get("authenticated").and_then(|v| v.as_bool()) {
                            if !auth { out.status = a_code; out.expired = true; return out; }
                            let (p_code, p_txt, _d2, _e2) = ctx.http(&format!("{}/api/user/profile", site), "GET", hd, None).await;
                            out.status = p_code;
                            if (200..300).contains(&p_code) {
                                if let Ok(pj) = serde_json::from_str::<Value>(&p_txt) {
                                    let pd = pj.get("data").filter(|v| v.is_object()).unwrap_or(&pj);
                                    if let Some(b) = pd.get("balance_points").and_then(|v| v.as_f64()) {
                                        out.balance = Some(b);
                                    }
                                }
                            }
                            return out;
                        }
                    }
                }
                if a_code == 401 || a_code == 403 { out.status = a_code; out.expired = true; return out; }
            }
        }
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/profile", site), "GET", hd, None).await;
        out.status = code;
        if !err.is_empty() || code == 0 { out.net_error = true; return out; }
        if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
        if code == 401 || code == 403 { out.expired = true; return out; }
        if code >= 500 || !(200..300).contains(&code) { out.net_error = true; }
        if (200..300).contains(&code) {
            if let Some(b) = snap_balance("generic", &txt, qpu) { out.balance = Some(b); return out; }
            if let Ok(pj) = serde_json::from_str::<Value>(&txt) {
                let pd = pj.get("data").filter(|v| v.is_object()).unwrap_or(&pj);
                out.balance = pd.get("balance").and_then(|v| v.as_f64())
                    .or_else(|| pd.get("balance_points").and_then(|v| v.as_f64()));
            }
        }
        return out;
    }
    if fam == "voapi" {
        if ctx.req.web_token.is_empty() { out.expired = true; out.status = 401; return out; }
        let mut hd = ctx.base_headers();
        hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/info", site), "GET", hd, None).await;
        out.status = code;
        if !err.is_empty() || code == 0 { out.net_error = true; return out; }
        if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
        if code == 401 || code == 403 { out.expired = true; return out; }
        if (200..300).contains(&code) {
            if let Ok(j) = serde_json::from_str::<Value>(&txt) {
                if j.get("code").and_then(|c| c.as_i64()) == Some(2) { out.expired = true; return out; }
            }
            if let Some(b) = snap_balance("voapi", &txt, qpu) { out.balance = Some(b); return out; }
            if let Ok(j) = serde_json::from_str::<Value>(&txt) {
                if let Some(d) = j.get("data") {
                    out.balance = Some(d.get("basicBalance").and_then(|v| v.as_f64()).unwrap_or(0.0)
                        + d.get("bindBalance").and_then(|v| v.as_f64()).unwrap_or(0.0));
                    return out;
                }
            }
        }
        if code >= 500 || !(200..300).contains(&code) { out.net_error = true; }
        return out;
    }
    // newapi
    let mut hd = ctx.base_headers();
    if !ctx.req.api_token.is_empty() && !ctx.req.user_id.is_empty() {
        hd.insert("Authorization".to_string(), ctx.req.api_token.clone());
    } else if !ctx.req.web_access_token.is_empty() {
        hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_access_token));
    }
    if !ctx.req.user_id.is_empty() {
        hd.insert("New-Api-User".to_string(), ctx.req.user_id.clone());
        if ctx.req.veloera { hd.insert("Veloera-User".to_string(), ctx.req.user_id.clone()); }
    }
    let url = format!("{}/api/user/self", site);
    let (mut code, mut txt, _d, err) = ctx.http(&url, "GET", hd.clone(), None).await;
    if err.is_empty() && (code == 401 || code == 403) && !is_waf_shielded_java(code, &txt)
        && ctx.req.api_token.is_empty() {
        if refresh_newapi_token(ctx).await {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_access_token));
            let r = ctx.http(&url, "GET", hd, None).await;
            code = r.0; txt = r.1;
        }
    }
    out.status = code;
    if !err.is_empty() || code == 0 { out.net_error = true; return out; }
    if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
    if code == 401 || code == 403 { out.expired = true; return out; }
    if (200..300).contains(&code) {
        if let Ok(j) = serde_json::from_str::<Value>(&txt) {
            if j.get("success").and_then(|v| v.as_bool()) == Some(false) {
                let em = j.get("message").or_else(|| j.get("msg")).and_then(|v| v.as_str()).unwrap_or("");
                if em.contains("未登录") || em.contains("无权") || em.contains("登录")
                    || em.to_ascii_lowercase().contains("unauth") || em.to_ascii_lowercase().contains("login")
                    || em.to_ascii_lowercase().contains("token") {
                    out.expired = true;
                } else {
                    out.net_error = true;
                }
                return out;
            }
            if let Some(d) = j.get("data") {
                out.checked_in_hint = d.get("checked_in").and_then(|v| v.as_bool()) == Some(true);
            }
        }
        if let Some(b) = snap_balance("newapi", &txt, qpu) { out.balance = Some(b); return out; }
        if let Ok(j) = serde_json::from_str::<Value>(&txt) {
            if let Some(q) = j.get("data").and_then(|d| d.get("quota")).and_then(|v| v.as_f64()) {
                out.balance = Some(q / qpu);
                return out;
            }
        }
    }
    if code >= 500 || !(200..300).contains(&code) { out.net_error = true; }
    out
}

async fn probe_api_key(ctx: &mut BgCtx) -> String {
    let key = ctx.req.primary_api_key.trim().to_string();
    if key.is_empty() { return "nokey".to_string(); }
    let mut api_base = ctx.req.api_base.trim().trim_end_matches('/').to_string();
    if api_base.is_empty() {
        let orig = if !ctx.api_orig.is_empty() { ctx.api_orig.clone() } else { ctx.site_orig.clone() };
        if orig.is_empty() { return "skip".to_string(); }
        api_base = format!("{}/v1", orig);
    }
    let url = format!("{}/models", api_base);
    let mut uas: Vec<String> = Vec::new();
    if !ctx.req.probe_ua.trim().is_empty() { uas.push(ctx.req.probe_ua.trim().to_string()); }
    else { uas.push("OpenAI/JS 4.77.0".to_string()); }
    for fb in [CODEX_CLI_UA, CLAUDE_CLI_UA, OPENCODE_UA] {
        if !uas.iter().any(|x| x == fb) { uas.push(fb.to_string()); }
    }
    let uid = if ctx.fam == "newapi" { ctx.req.user_id.clone() } else { String::new() };
    let mut code = 0u16;
    let mut txt = String::new();
    let mut last_err = String::new();
    for ua in &uas {
        let shape = if ua.starts_with("claude-cli") { "messages" } else { "chat" };
        let hdr_req = json!({"ua": ua, "shape": shape, "stripBeta": false, "uid": uid, "veloera": ctx.req.veloera}).to_string();
        let mut hd = BTreeMap::new();
        hd.insert("Authorization".to_string(), format!("Bearer {}", key));
        let mut built_ok = false;
        if let Ok(built) = serde_json::from_str::<Value>(&build_client_headers_json(&hdr_req)) {
            if built.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                if let Some(obj) = built.get("headers").and_then(|v| v.as_object()) {
                    for (k, v) in obj {
                        if let Some(sv) = v.as_str() { hd.insert(k.clone(), sv.to_string()); }
                    }
                    built_ok = true;
                }
            }
        }
        if !built_ok {
            hd.insert("User-Agent".to_string(), ua.clone());
            if !uid.is_empty() {
                hd.insert("New-Api-User".to_string(), uid.clone());
                if ctx.req.veloera { hd.insert("Veloera-User".to_string(), uid.clone()); }
            }
        }
        for (k, v) in &ctx.req.custom_headers {
            if !k.trim().is_empty() && !v.trim().is_empty() { hd.insert(k.clone(), v.clone()); }
        }
        let (c, t, _d, e) = ctx.http(&url, "GET", hd, None).await;
        code = c; txt = t; last_err = e;
        if is_waf_shielded_java(code, &txt) { return "waf".to_string(); }
        if (200..300).contains(&code) { return "ok".to_string(); }
        let low = txt.to_ascii_lowercase();
        let is_client_rej = low.contains("client_not_allowed") || low.contains("unauthorized_client")
            || low.contains("user-agent") || low.contains("user_agent") || low.contains("forbidden")
            || txt.contains("客户端") || txt.contains("仅支持");
        let is_key_dead = (low.contains("invalid") && (low.contains("key") || low.contains("token")))
            || low.contains("disabled") || low.contains("revoked")
            || txt.contains("无效") || txt.contains("禁用") || txt.contains("令牌");
        if (code == 401 || code == 403) && !is_key_dead && (is_client_rej || code == 403) { continue; }
        break;
    }
    if code == 401 || code == 403 {
        let low = txt.to_ascii_lowercase();
        if (low.contains("invalid") && (low.contains("key") || low.contains("token")))
            || low.contains("disabled") || low.contains("revoked")
            || txt.contains("无效") || txt.contains("禁用") || txt.contains("令牌") {
            ctx.diag("bg-conn", &url, code, &format!("后台密钥探活被拒 HTTP {}（响应体已省略 len={}）", code, txt.len()));
            return "fail".to_string();
        }
        return "skip".to_string();
    }
    if code == 0 || code >= 500 {
        let msg = if !last_err.is_empty() { format!("后台接口不可达: {}", last_err) }
            else { format!("后台接口不可达: HTTP {}", code) };
        ctx.diag("bg-conn", &url, code, &msg);
        return "net_err".to_string();
    }
    "skip".to_string()
}

fn envelope_failed(j: &Value) -> bool {
    if j.get("success").and_then(|v| v.as_bool()) == Some(false) { return true; }
    if let Some(c) = j.get("code").and_then(|v| v.as_i64()) { if c != 0 { return true; } }
    false
}
fn is_already_checked_msg(msg: &str) -> bool {
    if msg.is_empty() { return false; }
    let low = msg.to_ascii_lowercase();
    if low.contains("not already") || low.contains("not checked") || low.contains("not claimed")
        || low.contains("unclaimed") || low.contains("not yet")
        || low.contains("fail") || low.contains("error")
        || msg.contains("尚未") || msg.contains("未签") || msg.contains("未领取")
        || msg.contains("还没有") || msg.contains("没签到") || msg.contains("失败")
        || msg.contains("未成功") { return false; }
    msg.contains("已签") || msg.contains("已经签到") || msg.contains("重复签到")
        || low.contains("already checked") || low.contains("already signed")
        || low.contains("already_check") || low.contains("already check")
}

/// New API checkin status precheck, adapted from the state-machine logic of
/// millylee/anyrouter-check-in (BSD-2-Clause, Copyright (c) 2025, Milly;
/// see THIRD-PARTY-NOTICES) and oner8/newapi-checkin (MIT).
/// Returns "checked" | "unchecked" | "disabled" | "absent" (404/405 legacy
/// fork without status endpoint) | "unknown" (fail-closed: do not POST).
async fn newapi_checkin_status(ctx: &mut BgCtx, url: &str, hd: &BTreeMap<String, String>) -> &'static str {
    let (code, txt, _d, err) = ctx.http(url, "GET", hd.clone(), None).await;
    if !err.is_empty() || code == 0 { return "unknown"; }
    if code == 404 || code == 405 { return "absent"; }
    if code == 401 || code == 403 { return "unauth"; }
    if !(200..300).contains(&code) { return "unknown"; }
    let j: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => return "unknown" };
    if j.get("success").and_then(|v| v.as_bool()) != Some(true) { return "unknown"; }
    let data = match j.get("data").filter(|v| v.is_object()) { Some(d) => d, None => return "unknown" };
    match data.get("enabled").and_then(|v| v.as_bool()) {
        Some(false) => return "disabled",
        Some(true) => {}
        None => return "unknown",
    }
    match data.get("stats").and_then(|s| s.get("checked_in_today")).and_then(|v| v.as_bool()) {
        Some(true) => "checked",
        Some(false) => "unchecked",
        None => "unknown",
    }
}

/// All-family status precheck: "already"|"unchecked"|"absent"|"unknown"|"unauth".
/// absent = status endpoint definitively missing (404/405) or no status field
/// exposed; then a single claim POST is allowed but never repeated on ambiguity.
async fn family_precheck(ctx: &mut BgCtx, hd: &BTreeMap<String, String>) -> &'static str {
    let fam = ctx.fam.clone();
    let site = ctx.eff_orig();
    let api = if ctx.api_orig.is_empty() { site.clone() } else { ctx.api_orig.clone() };
    // 今日字段优先于历史/裸字段；can_check_in=false 不等同已签，
    // 只说明当前不可签 -> None（unknown，fail-closed 不提交）
    let today_fields = ["checked_in_today", "checkin_today", "today_checked",
        "claimed_today", "signed_today"];
    let bare_fields = ["checked_in", "is_checked_in", "has_checked_in", "claimed"];
    let scan = |v: &Value| -> Option<bool> {
        if v.get("success").and_then(|b| b.as_bool()) == Some(false) { return None; }
        if let Some(c) = v.get("code").and_then(|c| c.as_i64()) {
            if c != 0 && !(fam == "voapi" && c == 1) { return None; }
        }
        let mut objs: Vec<&Value> = vec![v];
        if let Some(d) = v.get("data") { objs.push(d); }
        if let Some(st) = v.get("data").and_then(|d| d.get("stats")) { objs.push(st); }
        if let Some(ck) = v.get("data").and_then(|d| d.get("checkin")) { objs.push(ck); }
        let (mut today_true, mut today_false) = (false, false);
        let (mut bare_true, mut bare_false) = (false, false);
        let mut can_check: Option<bool> = None;
        for o in objs {
            for k in today_fields {
                match o.get(k).and_then(|b| b.as_bool()) {
                    Some(true) => today_true = true,
                    Some(false) => today_false = true,
                    None => {}
                }
            }
            for k in bare_fields {
                match o.get(k).and_then(|b| b.as_bool()) {
                    Some(true) => bare_true = true,
                    Some(false) => bare_false = true,
                    None => {}
                }
            }
            match o.get("can_check_in").and_then(|b| b.as_bool()) {
                Some(b) => can_check = Some(b),
                None => {}
            }
        }
        if today_true { return Some(true); }
        if today_false { return Some(false); }
        if can_check == Some(false) && !bare_true { return None; }
        if bare_true { return Some(true); }
        if bare_false || can_check == Some(true) { return Some(false); }
        None
    };
    if fam == "sub2" {
        let mut saw_absent = false;
        for path in ["/api/v1/user/checkin/status", "/api/checkin/status"] {
            let (code, txt, _d, err) = ctx.http(&format!("{}{}", api, path), "GET", hd.clone(), None).await;
            if !err.is_empty() || code == 0 { return "unknown"; }
            if code == 401 || code == 403 { return "unauth"; }
            if code == 404 || code == 405 { saw_absent = true; continue; }
            if (200..300).contains(&code) {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    match scan(&v) {
                        Some(true) => return "already",
                        Some(false) => return "unchecked",
                        None => return "unknown",
                    }
                }
                return "unknown";
            }
            return "unknown";
        }
        return if saw_absent { "absent" } else { "unknown" };
    }
    if fam == "voapi" {
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/info", site), "GET", hd.clone(), None).await;
        if !err.is_empty() || code == 0 { return "unknown"; }
        if code == 401 || code == 403 { return "unauth"; }
        if code == 404 || code == 405 { return "absent"; }
        if (200..300).contains(&code) {
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                match scan(&v) {
                    Some(true) => return "already",
                    Some(false) => return "unchecked",
                    None => return "absent", // stats field not exposed
                }
            }
            return "unknown";
        }
        return "unknown";
    }
    if ctx.req.veloera {
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/check_in", site), "GET", hd.clone(), None).await;
        if !err.is_empty() || code == 0 { return "unknown"; }
        if code == 401 || code == 403 { return "unauth"; }
        if code == 404 || code == 405 { return "absent"; }
        if (200..300).contains(&code) {
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                match scan(&v) {
                    Some(true) => return "already",
                    Some(false) => return "unchecked",
                    None => return "absent",
                }
            }
            return "unknown";
        }
        return "unknown";
    }
    "absent"
}

async fn try_checkin(ctx: &mut BgCtx) -> String {
    if ctx.site_orig.is_empty() && ctx.api_orig.is_empty() { return "manual".to_string(); }
    let fam = ctx.fam.clone();
    let site = ctx.eff_orig();
    let api = if ctx.api_orig.is_empty() { site.clone() } else { ctx.api_orig.clone() };

    if ctx.is_visit() && !site.is_empty() {
        let vp = if !ctx.req.ck_page.trim().is_empty() { ctx.req.ck_page.trim().to_string() }
            else if !ctx.req.checkin_path.trim().is_empty() { ctx.req.checkin_path.trim().to_string() }
            else { "/dashboard/overview".to_string() };
        // Same-origin URL parsing: the visit request carries session cookies,
        // so absolute URLs must match site/api origin; protocol-relative and
        // backslash forms are rejected outright.
        if vp.starts_with("//") || vp.starts_with("/\\") {
            ctx.diag("bg-ck", &vp, 0, "已拦截跨源签到页面");
            return "manual".to_string();
        }
        let vurl = if is_http_or_https_url(&vp) {
            let org = origin_of_url(&vp);
            if org != site && org != api {
                ctx.diag("bg-ck", &vp, 0, "已拦截跨源签到页面");
                return "manual".to_string();
            }
            vp.clone()
        } else { format!("{}/{}", site, vp.trim_start_matches('/')) };
        // 防假已签: only a real balance increase after the visit counts.
        let before = query_balance(ctx).await;
        if before.expired { return "expired".to_string(); }
        if before.waf_blocked || before.net_error { return "manual".to_string(); }
        let hd = ctx.base_headers();
        let (v_code, v_txt, _d, v_err) = ctx.http(&vurl, "GET", hd, None).await;
        if !v_err.is_empty() || v_code == 0 {
            ctx.diag("bg-ck", &vurl, v_code, "访问型签到页请求失败，未确认签到");
            return "manual".to_string();
        }
        if is_waf_challenge_html(v_code, &v_txt) {
            ctx.diag("bg-ck", &vurl, v_code, "访问型签到页命中人机盾，未确认签到");
            return "manual".to_string();
        }
        if v_code == 401 || v_code == 403 {
            let low = v_txt.to_ascii_lowercase();
            if v_txt.contains("未登录") || low.contains("unauth") || low.contains("login")
                || v_txt.contains("失效") || low.contains("expired") {
                return "expired".to_string();
            }
            ctx.diag("bg-ck", &vurl, v_code, &format!("访问型签到页 HTTP {}，未确认签到", v_code));
            return "manual".to_string();
        }
        if !(200..400).contains(&v_code) {
            ctx.diag("bg-ck", &vurl, v_code, &format!("访问型签到页请求失败 HTTP {}，未确认签到", v_code));
            return "manual".to_string();
        }
        let after = query_balance(ctx).await;
        if after.expired { return "expired".to_string(); }
        if after.waf_blocked || after.net_error { return "manual".to_string(); }
        if let (Some(b), Some(a)) = (before.balance, after.balance) {
            if a > b + 0.0001 {
                // 二次确认上涨持续，防瞬时错账/并发刷新误记
                let confirm = query_balance(ctx).await;
                if let Some(c) = confirm.balance {
                    if c > b + 0.0001 { return "done".to_string(); }
                }
            }
        }
        ctx.diag("bg-ck", &vurl, v_code, "访问型签到后台访问未见余额进账，留待前台首登触发");
        return "manual".to_string();
    }

    if fam == "generic" {
        if ctx.req.gen_style != "chatgpt2api" { return "manual".to_string(); }
        let mut hd = ctx.base_headers();
        if !ctx.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        }
        let url = format!("{}/api/user/check-in", site);
        let (s_code, s_txt, _d, s_err) = ctx.http(&url, "GET", hd.clone(), None).await;
        if s_code == 401 { return "expired".to_string(); }
        if s_err.is_empty() && (200..300).contains(&s_code) {
            // Status answered: only explicit checked_in=false may POST;
            // unclear state fails closed (duplicate-submit guard).
            let mut explicit_false = false;
            if let Ok(sj) = serde_json::from_str::<Value>(&s_txt) {
                if !envelope_failed(&sj) {
                    let sd = sj.get("data").filter(|v| v.is_object()).unwrap_or(&sj);
                    if sd.get("checked_in").and_then(|v| v.as_bool()) == Some(true) {
                        return "already".to_string();
                    }
                    explicit_false = sd.get("checked_in").and_then(|v| v.as_bool()) == Some(false);
                }
            }
            if !explicit_false {
                ctx.diag("bg-ck", &url, s_code, "签到状态不明，未提交，待补跑");
                return "retry".to_string();
            }
        } else if s_code != 404 && s_code != 405 {
            ctx.diag("bg-ck", &url, s_code, "签到状态查询失败，未提交，待补跑");
            return "retry".to_string();
        }
        hd.insert("Content-Type".to_string(), "application/json".to_string());
        let (c_code, c_txt, _d2, c_err) = ctx.http(&url, "POST", hd.clone(), Some("{}".to_string())).await;
        if !c_err.is_empty() || c_code == 0 { return "retry".to_string(); }
        if c_code == 401 { return "expired".to_string(); }
        if (200..300).contains(&c_code) {
            if let Ok(cj) = serde_json::from_str::<Value>(&c_txt) {
                if envelope_failed(&cj) {
                    let msg = cj.get("message").or_else(|| cj.get("msg")).and_then(|v| v.as_str()).unwrap_or("");
                    if is_already_checked_msg(msg) { return "already".to_string(); }
                    ctx.diag("bg-ck", &url, c_code, msg);
                    return "manual".to_string();
                }
                let cd = cj.get("data").filter(|v| v.is_object()).unwrap_or(&cj);
                // only explicit checked_in=true proves success
                if cd.get("checked_in").and_then(|v| v.as_bool()) == Some(true) {
                    return "done".to_string();
                }
            }
        }
        // Ambiguous POST outcome: re-check status only, never re-POST.
        let (r_code, r_txt, _d3, _e3) = ctx.http(&url, "GET", hd, None).await;
        if (200..300).contains(&r_code) {
            if let Ok(rj) = serde_json::from_str::<Value>(&r_txt) {
                let rd = rj.get("data").filter(|v| v.is_object()).unwrap_or(&rj);
                if rd.get("checked_in").and_then(|v| v.as_bool()) == Some(true) {
                    return "already".to_string();
                }
            }
        }
        if c_code >= 500 || c_code == 429 || c_code == 408 || (200..300).contains(&c_code) {
            return "retry".to_string();
        }
        return "manual".to_string();
    }

    let mut hd = ctx.auth_headers();
    // custom ckApi (same-origin only)
    let ck_cfg: Option<CkApiCfg> = match &ctx.req.ck_api {
        Some(c) if !c.url.trim().is_empty() => Some(CkApiCfg {
            url: c.url.clone(), method: c.method.clone(), body: c.body.clone(), ct: c.ct.clone() }),
        _ if !ctx.req.ck_api_url.trim().is_empty() => Some(CkApiCfg {
            url: ctx.req.ck_api_url.clone(), method: ctx.req.ck_api_method.clone(),
            body: ctx.req.ck_api_body.clone(), ct: String::new() }),
        _ => None,
    };
    let (mut url, method, body): (String, String, Option<String>) = if let Some(cfg) = &ck_cfg {
        let mut u = cfg.url.trim().to_string();
        if u.starts_with('/') && !site.is_empty() { u = format!("{}{}", site, u); }
        let rec_orig = origin_of_url(&u);
        if rec_orig.is_empty() || (rec_orig != site && rec_orig != api) {
            ctx.diag("bg-ck", &u, 0, "已拦截跨源自定义签到接口");
            return "manual".to_string();
        }
        if !cfg.ct.is_empty() { hd.insert("Content-Type".to_string(), cfg.ct.clone()); }
        let m = if cfg.method.trim().is_empty() { "POST".to_string() } else { cfg.method.trim().to_string() };
        let b = if cfg.body.is_empty() { None } else { Some(cfg.body.clone()) };
        (u, m, b)
    } else if fam == "sub2" {
        (format!("{}/api/v1/user/checkin", api), "POST".to_string(), None)
    } else if fam == "voapi" {
        (format!("{}/api/check_in", site), "POST".to_string(), None)
    } else if ctx.req.veloera {
        (format!("{}/api/user/check_in", site), "POST".to_string(), None)
    } else {
        (format!("{}/api/user/checkin", site), "POST".to_string(), None)
    };
    if body.is_some() && !hd.keys().any(|k| k.eq_ignore_ascii_case("content-type")) {
        hd.insert("Content-Type".to_string(), "application/json".to_string());
    }
    // 签前预检常态化 (anyrouter-check-in BSD-2 state machine): standard
    // New API stations are status-checked before any POST; already-checked
    // skips the POST entirely, unclear status fails closed to foreground.
    // Legacy forks without the status endpoint (404/405) keep direct POST.
    let is_std_newapi = fam == "newapi" && ck_cfg.is_none() && !ctx.req.veloera;
    if is_std_newapi {
        let mut pre = newapi_checkin_status(ctx, &url, &hd).await;
        if pre == "unauth" && ctx.req.api_token.is_empty() && refresh_newapi_token(ctx).await {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_access_token));
            pre = newapi_checkin_status(ctx, &url, &hd).await;
        }
        match pre {
            "unauth" => return "expired".to_string(),
            "checked" => return "already".to_string(),
            "disabled" => {
                ctx.diag("bg-ck", &url, 200, "该站签到未开启");
                return "manual".to_string();
            }
            "unknown" => {
                ctx.diag("bg-ck", &url, 0, "签前预检未确认状态，未发送签到请求，留待前台");
                return "manual".to_string();
            }
            _ => {}
        }
    }
    if fam == "sub2" || fam == "voapi" || ctx.req.veloera || ck_cfg.is_some() {
        // 自定义领取（含 GET）同样签前预检：已签不重复领，状态不明不提交；
        // 预检端点不存在（absent）才放行一次领取
        match family_precheck(ctx, &hd).await {
            "already" => return "already".to_string(),
            "unknown" => {
                if ck_cfg.is_some() && fam == "newapi" && !ctx.req.veloera {
                    // newapi 自定义模板的 family_precheck 无端点可查时为 absent，
                    // unknown 只来自 veloera 路径；此处保守不提交
                }
                ctx.diag("bg-ck", &url, 0, "签前预检未确认状态，未发送签到请求，待补跑");
                return "retry".to_string();
            }
            "unauth" => {
                // fall through: POST 401/403 path refreshes then rechecks
            }
            _ => {}
        }
    }
    let (mut code, mut txt, _d, mut err) = ctx.http(&url, &method, hd.clone(), body.clone()).await;
    if err.is_empty() && fam == "sub2" && ck_cfg.is_none() && (code == 404 || code == 405) {
        // Sub2API variant chain: POST 404/405 不证明未落账——每换一
        // 变体前先状态复核，已签收尾、明确未签才许下一 POST，
        // 状态不明/absent 一律停（retry，待下轮预检定案）
        for alt in ["/api/checkin", "/api/v1/check-in", "/api/v1/redeem/checkin"] {
            match family_precheck(ctx, &hd).await {
                "already" => return "already".to_string(),
                "unchecked" => {}
                _ => {
                    ctx.diag("bg-ck", &url, code, "变体提交 404/405 且状态未确认未签，未重复提交");
                    return "retry".to_string();
                }
            }
            url = format!("{}{}", api, alt);
            let r = ctx.http(&url, &method, hd.clone(), body.clone()).await;
            code = r.0; txt = r.1; err = r.3;
            if !err.is_empty() || (code != 404 && code != 405) { break; }
        }
    }
    // 结果不明确只查不重提 (anyrouter-check-in BSD-2): an ambiguous POST
    // outcome (network error / 5xx / 429) is never re-POSTed; recheck the
    // status endpoint once and only then decide.
    if !err.is_empty() || code == 0 || code >= 500 || code == 429 || code == 408 {
        let confirmed = if is_std_newapi {
            newapi_checkin_status(ctx, &url, &hd).await == "checked"
        } else if ck_cfg.is_none() && (fam == "sub2" || fam == "voapi" || ctx.req.veloera) {
            family_precheck(ctx, &hd).await == "already"
        } else { false };
        if confirmed {
            ctx.diag("bg-ck", &url, code, "签到提交结果不明确，复查确认今日已签（奖励以流水为准）");
            return "already".to_string();
        }
        ctx.diag("bg-ck", &url, code, "签到提交结果不明确且复查未确认，未重提，等待下轮补跑预检");
        return "retry".to_string();
    }
    if err.is_empty() && (code == 401 || code == 403) && !is_waf_shielded_java(code, &txt) {
        let refreshed = if fam == "sub2" {
            refresh_sub2_token(ctx).await
        } else if fam == "newapi" && ctx.req.api_token.is_empty() {
            refresh_newapi_token(ctx).await
        } else { false };
        if refreshed {
            let tok = if fam == "sub2" { ctx.req.web_token.clone() } else { ctx.req.web_access_token.clone() };
            hd.insert("Authorization".to_string(), format!("Bearer {}", tok));
            // The rejected POST may still have landed: status recheck first.
            if is_std_newapi {
                match newapi_checkin_status(ctx, &url, &hd).await {
                    "checked" => return "already".to_string(),
                    "unknown" => return "retry".to_string(),
                    _ => {}
                }
            } else if ck_cfg.is_none() && (fam == "sub2" || fam == "voapi" || ctx.req.veloera) {
                match family_precheck(ctx, &hd).await {
                    "already" => return "already".to_string(),
                    "unknown" => return "retry".to_string(),
                    _ => {}
                }
            }
            let r = ctx.http(&url, &method, hd, body).await;
            code = r.0; txt = r.1; err = r.3;
            if !err.is_empty() || code == 0 || code >= 500 || code == 429 || code == 408 {
                return "retry".to_string();
            }
        }
    }
    if !err.is_empty() || code == 0 {
        ctx.diag("bg-ck", &url, code, if err.is_empty() { "HTTP 0 空响应" } else { &err });
        return "retry".to_string();
    }
    if code < 500 {
        // 失败信封不许被解析成 done/already（自定义 okMatch 类误判同理）
        if let Ok(j0) = serde_json::from_str::<Value>(&txt) {
            if envelope_failed(&j0) {
                let msg0 = j0.get("message").or_else(|| j0.get("msg")).and_then(|v| v.as_str()).unwrap_or("");
                if is_already_checked_msg(msg0) { return "already".to_string(); }
                ctx.diag("bg-ck", &url, code, if msg0.is_empty() { "签到响应失败信封，未确认签到" } else { msg0 });
                return "manual".to_string();
            }
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(&parse_checkin_response_json(&fam, code as i32, &txt)) {
            match parsed.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
                "waf" => {
                    ctx.diag("bg-ck", &url, code, "HTML/人机盾页面拦截，保留登录态并降级页面签到");
                    return "manual".to_string();
                }
                "expired" => return "expired".to_string(),
                "already" => return "already".to_string(),
                "done" => return "done".to_string(),
                _ => {
                    if (200..300).contains(&code) {
                        let msg = parsed.get("message").and_then(|v| v.as_str()).unwrap_or("签到未确认，降级页面签到");
                        ctx.diag("bg-ck", &url, code, msg);
                        return "manual".to_string();
                    }
                }
            }
        }
    }
    if is_waf_shielded_java(code, &txt) {
        ctx.diag("bg-ck", &url, code, "HTML/人机盾页面拦截，保留登录态并降级页面签到");
        return "manual".to_string();
    }
    if code == 401 { return "expired".to_string(); }
    if code == 403 {
        let low = txt.to_ascii_lowercase();
        if txt.contains("未登录") || low.contains("unauth") || low.contains("login")
            || low.contains("token") || txt.contains("失效") || low.contains("expired") {
            return "expired".to_string();
        }
        ctx.diag("bg-ck", &url, code, "HTTP 403 签到受限/未开启，保留登录态");
        return "manual".to_string();
    }
    if (200..300).contains(&code) {
        match serde_json::from_str::<Value>(&txt) {
            Ok(j) => {
                if fam == "voapi" && j.get("code").and_then(|c| c.as_i64()) == Some(2) {
                    return "expired".to_string();
                }
                let msg = j.get("message").or_else(|| j.get("msg")).and_then(|v| v.as_str()).unwrap_or("");
                if is_already_checked_msg(msg) { return "already".to_string(); }
                if envelope_failed(&j) {
                    ctx.diag("bg-ck", &url, code, msg);
                    return "manual".to_string();
                }
                let data_obj = j.get("data").filter(|v| v.is_object());
                if let Some(d) = data_obj {
                    if d.get("checked_in").and_then(|v| v.as_bool()) == Some(false) {
                        ctx.diag("bg-ck", &url, code, "签到响应 checked_in=false，未确认签到");
                        return "manual".to_string();
                    }
                }
                // Arbitrary non-empty data is not success; explicit envelope only.
                let envelope_ok = j.get("success").and_then(|v| v.as_bool()) == Some(true)
                    || j.get("code").and_then(|c| c.as_i64()) == Some(0);
                if envelope_ok { return "done".to_string(); }
                ctx.diag("bg-ck", &url, code, "签到响应无成功信封/数据，未确认签到");
                return "manual".to_string();
            }
            Err(_) => {
                ctx.diag("bg-ck", &url, code, "非 JSON 响应，降级页面签到");
                return "manual".to_string();
            }
        }
    }
    let fail_msg = if !txt.trim().is_empty() { txt.clone() } else { format!("HTTP {} 空响应", code) };
    ctx.diag("bg-ck", &url, code, &fail_msg);
    if code >= 500 || code == 429 || code == 408 { "retry".to_string() } else { "manual".to_string() }
}

pub async fn run_bg_account_sync_json(req_json: &str) -> String {
    let req: BgAccountSyncReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string(),
    };
    let fam = if !req.family.trim().is_empty() { req.family.trim().to_string() } else { "newapi".to_string() };
    let site_orig = origin_of_url(&req.site_url);
    let api_orig = if !req.api_host.trim().is_empty() {
        let o = origin_of_url(&req.api_host);
        if !o.is_empty() { o } else { site_orig.clone() }
    } else if !req.api_base.trim().is_empty() {
        origin_of_url(&req.api_base)
    } else {
        site_orig.clone()
    };
    let mut ctx = BgCtx {
        fam, site_orig, api_orig,
        cred_patch: Map::new(), cred_removals: Vec::new(), diag: Vec::new(), last_date: String::new(),
        req,
    };
    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    out.insert("stId".to_string(), json!(ctx.req.st_id));
    out.insert("acctId".to_string(), json!(if ctx.req.acct_id.is_empty() { "default" } else { ctx.req.acct_id.as_str() }));

    let mut cur_bal = ctx.req.prev_balance;
    let mut fresh_bal: Option<f64> = None;
    let mut expired = false;
    let mut waf_blocked = false;
    let mut net_error = false;
    let mut ref_ok = false;
    let mut ref_status = 0u16;

    if ctx.req.do_refresh {
        let br = query_balance(&mut ctx).await;
        ref_status = br.status;
        if br.waf_blocked {
            waf_blocked = true;
        } else if br.expired {
            expired = true;
        } else if let Some(b) = br.balance {
            cur_bal = Some(b);
            fresh_bal = Some(b);
            ref_ok = true;
            if br.checked_in_hint { out.insert("checkedInHint".to_string(), json!(true)); }
        } else if br.net_error {
            net_error = true;
        }
    }

    if ctx.req.do_probe_key {
        let probe = probe_api_key(&mut ctx).await;
        out.insert("apiProbe".to_string(), json!(probe));
    }

    let mut ck_outcome = String::new();
    let mut delta_usd = 0.0f64;
    let mut delta_pts = 0.0f64;
    let mut delta_cny = 0.0f64;

    if ctx.req.do_checkin && !expired {
        let delay = ctx.req.ck_delay_sec;
        if delay.is_finite() && delay > 0.0 {
            tokio::time::sleep(std::time::Duration::from_secs_f64(delay.min(30.0))).await;
        }
        let bal_before_ck = fresh_bal; // 陈旧 prev_balance 不作进账基线
        ck_outcome = try_checkin(&mut ctx).await;
        if ck_outcome == "expired" {
            expired = true;
        } else if ck_outcome == "done" {
            let after = query_balance(&mut ctx).await;
            if let Some(nb) = after.balance.filter(|v| *v >= 0.0) {
                if let Some(prev) = bal_before_ck {
                    if nb > prev + 0.0001 {
                        let raw = nb - prev;
                        if ctx.req.is_points { delta_pts = raw; }
                        else if ctx.req.is_vo_cny { delta_cny = raw; }
                        else if !ctx.req.is_tokens { delta_usd = raw; }
                    }
                }
                cur_bal = Some(nb);
                ref_ok = true;
                net_error = false;
            }
        }
    }

    if let Some(b) = cur_bal { out.insert("balance".to_string(), json!(b)); }
    out.insert("refOk".to_string(), json!(ref_ok));
    out.insert("refStatus".to_string(), json!(ref_status));
    out.insert("expired".to_string(), json!(expired));
    out.insert("wafBlocked".to_string(), json!(waf_blocked));
    out.insert("netError".to_string(), json!(net_error));
    if !ck_outcome.is_empty() { out.insert("checkinOutcome".to_string(), json!(ck_outcome)); }
    if delta_usd > 0.0001 { out.insert("deltaUsd".to_string(), json!(delta_usd)); }
    if delta_pts > 0.0001 { out.insert("deltaPoints".to_string(), json!(delta_pts)); }
    if delta_cny > 0.0001 { out.insert("deltaCny".to_string(), json!(delta_cny)); }
    if !ctx.last_date.is_empty() { out.insert("date".to_string(), json!(ctx.last_date)); }
    if !ctx.cred_patch.is_empty() { out.insert("credPatch".to_string(), Value::Object(ctx.cred_patch)); }
    if !ctx.cred_removals.is_empty() { out.insert("credRemovals".to_string(), json!(ctx.cred_removals)); }
    if !ctx.diag.is_empty() { out.insert("diag".to_string(), json!(ctx.diag)); }
    Value::Object(out).to_string()
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_day_from_ms_civil_calendar_and_tz() {
        let ms_utc = 1_797_611_400_000i64;
        assert_eq!(format_day_from_ms(ms_utc, 0, 0), "2026-12-18");
        assert_eq!(format_day_from_ms(ms_utc, 8 * 3600 * 1000, 0), "2026-12-19");
    }

    #[test]
    fn test_format_widget_val_variants() {
        assert_eq!(format_widget_val(&json!({}), None), "—");
        assert_eq!(format_widget_val(&json!({"sym": "$", "rate": 1.0}), Some(12.345)), "$12.35");
        assert_eq!(format_widget_val(&json!({"points": true}), Some(88.6)), "89 积分");
        assert_eq!(format_widget_val(&json!({"tokens": true, "quotaPerUnit": 1000.0}), Some(2.5)), "2500 tok");
    }

    #[test]
    fn test_widget_snapshot_priority_and_cny_exclusion() {
        let req = json!({
            "today": "2026-12-18",
            "nowHm": "09:00",
            "addedDeltaUsd": 1.25,
            "prevSnap": {"todayIncomeDay": "2026-12-18", "todayIncomeUsd": 0.5},
            "stations": [
                {
                    "id": "s1", "name": "正常站", "sym": "$", "rate": 1.0,
                    "accounts": [{"id": "default", "balance": 10.0, "state": "ok", "checkin": "done", "checkinDay": "2026-12-18"}]
                },
                {
                    "id": "s2", "name": "异常站", "sym": "$", "rate": 1.0,
                    "accounts": [{"id": "default", "balance": 5.0, "state": "ok", "connState": "fail", "checkin": "todo"}]
                },
                {
                    "id": "s3", "name": "人民币站", "voCny": true, "sym": "¥", "rate": 1.0,
                    "accounts": [{"id": "default", "balance": 100.0, "state": "ok", "checkin": "todo"}]
                }
            ]
        })
        .to_string();
        let out: Value = serde_json::from_str(&build_widget_snapshot_json(&req)).unwrap();
        assert_eq!(out["ok"], true);
        assert_eq!(out["balOnly"], "$15.00");
        assert_eq!(out["ckText"], "今日已签 1/3");
        assert_eq!(out["rightV"], "今日进账 +$1.75");
        assert_eq!(out["items"][0]["name"], "异常站");
        assert_eq!(out["items"][1]["name"], "人民币站");
        assert_eq!(out["items"][2]["name"], "正常站");
    }

    #[test]
    fn test_widget_snapshot_all_done_and_day_rollover_resets_income() {
        let req = json!({
            "today": "2026-12-19",
            "nowHm": "00:05",
            "addedDeltaUsd": 0.0,
            "prevSnap": {"todayIncomeDay": "2026-12-18", "todayIncomeUsd": 9.9},
            "stations": [
                {"id": "s1", "name": "畅通站", "accounts": [{"id": "default", "balance": 2.0, "state": "ok", "checkin": "done", "checkinDay": "2026-12-19"}]}
            ]
        })
        .to_string();
        let out: Value = serde_json::from_str(&build_widget_snapshot_json(&req)).unwrap();
        assert_eq!(out["allCkDone"], true);
        assert_eq!(out["todayIncomeUsd"], 0.0);
        assert_eq!(out["rightV"], "正常 1 家 · 全畅通");

        let multi_req = json!({
            "today": "2026-12-19",
            "nowHm": "09:10",
            "stations": [
                {
                    "id": "m1", "name": "多号站", "sym": "$", "rate": 1.0,
                    "accounts": [
                        {"id": "default", "balance": 100.5, "state": "ok", "checkin": "done", "checkinDay": "2026-12-19"},
                        {"id": "a2", "balance": 25.25, "state": "ok", "usageDisabled": true, "connState": "fail", "checkin": "done", "checkinDay": "2026-12-19"}
                    ]
                }
            ]
        })
        .to_string();
        let multi_out: Value = serde_json::from_str(&build_widget_snapshot_json(&multi_req)).unwrap();
        assert_eq!(multi_out["items"][0]["val"], "$125.75");
        assert_eq!(multi_out["items"][0]["ok"], true);
    }

    #[test]
    fn test_waf_detection_and_bg_sync_validation() {
        assert!(is_waf_shielded(403, "<!DOCTYPE html><html>Just a moment...</html>"));
        assert!(!is_waf_shielded(200, r#"{"success":true}"#));
        let rt = crate::try_runtime().unwrap();
        let bad: Value = serde_json::from_str(&rt.block_on(run_bg_account_sync_json("bad-json"))).unwrap();
        assert_eq!(bad["ok"], false);
        let noop: Value = serde_json::from_str(&rt.block_on(run_bg_account_sync_json(
            &json!({"stId": "s1", "doRefresh": false, "doCheckin": false, "doProbeKey": false}).to_string()
        ))).unwrap();
        assert_eq!(noop["ok"], true);
        assert_eq!(noop["stId"], "s1");
    }
    // ---- mock-server equivalence simulations (Java bg parity) ----
    use std::collections::HashMap;
    use std::io::{Read as IoRead, Write as IoWrite};
    use std::sync::{Arc, Mutex};
    struct Mock { port: u16, reqs: Arc<Mutex<Vec<(String,String,String)>>> }
    fn mock(routes: Vec<(&str, Vec<(u16,&str)>)>) -> Mock {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let reqs: Arc<Mutex<Vec<(String,String,String)>>> = Arc::new(Mutex::new(Vec::new()));
        let table: Arc<Mutex<HashMap<String, Vec<(u16,String)>>>> = Arc::new(Mutex::new(
            routes.into_iter().map(|(k,v)| (k.to_string(), v.into_iter().map(|(c,b)|(c,b.to_string())).collect())).collect()));
        let reqs2 = reqs.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = match stream { Ok(s)=>s, Err(_)=>continue };
                let table = table.clone(); let reqs = reqs2.clone();
                std::thread::spawn(move || {
                    let mut buf = Vec::new(); let mut tmp=[0u8;4096];
                    let mut header_end = None; let mut content_len = 0usize;
                    loop {
                        match stream.read(&mut tmp) { Ok(0)=>break, Ok(n)=>{ buf.extend_from_slice(&tmp[..n]);
                            if header_end.is_none() {
                                if let Some(pos)=buf.windows(4).position(|w|w==b"\r\n\r\n") {
                                    header_end=Some(pos+4);
                                    let head=String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                                    for line in head.lines() { if let Some(v)=line.strip_prefix("content-length:") { content_len=v.trim().parse().unwrap_or(0); } }
                                }
                            }
                            if let Some(he)=header_end { if buf.len()>=he+content_len { break; } }
                        }, Err(_)=>break }
                    }
                    let text=String::from_utf8_lossy(&buf).to_string();
                    let mut parts=text.splitn(2,"\r\n\r\n");
                    let head=parts.next().unwrap_or("").to_string();
                    let body=parts.next().unwrap_or("").to_string();
                    let first=head.lines().next().unwrap_or("").to_string();
                    let mut it=first.split_whitespace();
                    let method=it.next().unwrap_or("").to_string();
                    let path=it.next().unwrap_or("").to_string();
                    reqs.lock().unwrap().push((method.clone(), path.clone(), head.clone()+"\n"+&body));
                    let key=format!("{} {}", method, path.split('?').next().unwrap_or(""));
                    let (code, resp_body) = {
                        let mut t=table.lock().unwrap();
                        match t.get_mut(&key) { Some(v) if !v.is_empty() => if v.len()>1 { v.remove(0) } else { v[0].clone() },
                            _ => (404, "{\"success\":false,\"message\":\"no route\"}".to_string()) }
                    };
                    let resp=format!("HTTP/1.1 {} X\r\nContent-Type: application/json\r\nDate: Tue, 22 Dec 2026 00:00:00 GMT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", code, resp_body.len(), resp_body);
                    let _=stream.write_all(resp.as_bytes());
                });
            }
        });
        Mock{port, reqs}
    }
    fn run_sync(req: Value) -> Value {
        let rt=crate::try_runtime().unwrap();
        serde_json::from_str(&rt.block_on(run_bg_account_sync_json(&req.to_string()))).unwrap()
    }
    fn base_req(port: u16) -> Value { json!({"stId":"s1","acctId":"a2","family":"newapi","siteUrl":format!("http://127.0.0.1:{}",port),
        "userId":"7","webAccessToken":"acc1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"doProbeKey":false}) }

    #[test]
    fn sim_visit_no_growth_not_done_and_growth_done() {
        let m=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#),(200,r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /dashboard/overview", vec![(200,"<html>ok</html>")]),
        ]);
        let mut r=base_req(m.port); r["visitCk"]=json!(true); r["prevBalance"]=json!(10.0);
        let out=run_sync(r);
        assert_eq!(out["checkinOutcome"],"manual", "visit no growth must not fake done: {}", out);
        assert!(out.get("deltaUsd").is_none());
        let m2=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#),(200,r#"{"success":true,"data":{"quota":5000000}}"#),(200,r#"{"success":true,"data":{"quota":7500000}}"#),(200,r#"{"success":true,"data":{"quota":7500000}}"#)]),
            ("GET /dashboard/overview", vec![(200,"<html>ok</html>")]),
        ]);
        let mut r2=base_req(m2.port); r2["visitCk"]=json!(true); r2["prevBalance"]=json!(10.0);
        let out2=run_sync(r2);
        assert_eq!(out2["checkinOutcome"],"done","{}",out2);
        assert_eq!(out2["deltaUsd"],5.0);
        assert_eq!(out2["acctId"],"a2");
    }
    #[test]
    fn sim_refresh_rise_without_checkin_no_delta() {
        let m=mock(vec![("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":10000000}}"#)])]);
        let mut r=base_req(m.port); r["doCheckin"]=json!(false); r["prevBalance"]=json!(10.0);
        let out=run_sync(r);
        assert_eq!(out["balance"],20.0);
        assert!(out.get("deltaUsd").is_none(), "refresh rise is not checkin income: {}", out);
    }
    #[test]
    fn sim_sub2_token_refresh_and_cred_patch() {
        let m=mock(vec![
            ("GET /api/v1/auth/me", vec![(401,r#"{"message":"expired"}"#),(200,r#"{"data":{"balance":12.5}}"#),(200,r#"{"data":{"balance":12.5}}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200,r#"{"data":{"access_token":"at2","refresh_token":"rt2"}}"#)]),
            ("POST /api/v1/user/checkin", vec![(200,r#"{"success":true,"data":{"amount":2.5}}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","acctId":"a2","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"at1","webRefresh":"rt1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out["expired"],false,"{}",out);
        assert_eq!(out["checkinOutcome"],"done","{}",out);
        assert_eq!(out["credPatch"]["webToken"],"at2","{}",out);
        assert_eq!(out["credPatch"]["webRefresh"],"rt2","{}",out);
    }
    #[test]
    fn sim_newapi_token_refresh_and_no_refresh_marker() {
        let m=mock(vec![
            ("GET /api/user/self", vec![(401,r#"{"success":false,"message":"unauthorized"}"#),(200,r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(200,r#"{"data":{"access_token":"acc2","access_expires_at":1893456000}}"#)]),
        ]);
        let mut r=base_req(m.port); r["doCheckin"]=json!(false); r["webSid"]=json!("sid1");
        let out=run_sync(r);
        assert_eq!(out["balance"],10.0,"{}",out);
        assert_eq!(out["credPatch"]["webAccessToken"],"acc2","{}",out);
        assert!(out["credPatch"]["webAccessExp"].as_i64().unwrap()>0);
        let m2=mock(vec![
            ("GET /api/user/self", vec![(401,r#"{"success":false,"message":"unauthorized"}"#)]),
            ("POST /api/user/auth/refresh", vec![(404,"{}")]),
        ]);
        let mut r2=base_req(m2.port); r2["doCheckin"]=json!(false);
        let out2=run_sync(r2);
        assert_eq!(out2["expired"],true,"{}",out2);
        assert_eq!(out2["credPatch"]["webNoRefresh"],true,"{}",out2);
    }
    #[test]
    fn sim_generic_precheck_and_explicit_checked_in() {
        let m=mock(vec![
            ("GET /auth/status", vec![(200,r#"{"authenticated":true}"#)]),
            ("GET /api/user/profile", vec![(200,r#"{"data":{"balance_points":100}}"#)]),
            ("GET /api/user/check-in", vec![(200,r#"{"data":{"checked_in":true}}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","family":"generic","genStyle":"chatgpt2api","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"t1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"isPoints":true,"prevBalance":100.0}));
        assert_eq!(out["checkinOutcome"],"already","{}",out);
        assert!(!m.reqs.lock().unwrap().iter().any(|(md,p,_)|md=="POST"&&p.contains("check-in")));
        let m2=mock(vec![
            ("GET /auth/status", vec![(200,r#"{"authenticated":true}"#)]),
            ("GET /api/user/profile", vec![(200,r#"{"data":{"balance_points":100}}"#)]),
            ("GET /api/user/check-in", vec![(200,r#"{"data":{"checked_in":false}}"#)]),
            ("POST /api/user/check-in", vec![(200,r#"{"data":{"checked_in":false,"balance_points":100}}"#)]),
        ]);
        let out2=run_sync(json!({"stId":"s1","family":"generic","genStyle":"chatgpt2api","siteUrl":format!("http://127.0.0.1:{}",m2.port),
            "webToken":"t1","cookie":"chatgpt2api_csrf=tok%20x; session=1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"isPoints":true,"prevBalance":100.0}));
        assert_eq!(out2["checkinOutcome"],"retry","checked_in=false must not fake done: {}",out2);
        let reqs=m2.reqs.lock().unwrap();
        let post=reqs.iter().find(|(md,p,_)|md=="POST"&&p.contains("check-in")).unwrap();
        assert!(post.2.to_ascii_lowercase().contains("x-csrf-token: tok x"), "csrf header missing: {}", post.2);
    }
    #[test]
    fn sim_ckapi_cross_origin_blocked_and_same_origin_ok() {
        let m=mock(vec![("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)])]);
        let mut r=base_req(m.port); r["ckApi"]=json!({"url":"http://127.0.0.1:9/evil","method":"POST","body":"{}","ct":"application/json"});
        let out=run_sync(r);
        assert_eq!(out["checkinOutcome"],"manual","cross-origin ckApi blocked: {}",out);
        let m2=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#),(200,r#"{"success":true,"data":{"quota":6000000}}"#)]),
            ("POST /custom/ck", vec![(200,r#"{"success":true,"data":{"amount":2}}"#)]),
        ]);
        let mut r2=base_req(m2.port); r2["prevBalance"]=json!(10.0);
        r2["ckApi"]=json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
        r2["customHeaders"]=json!({"X-Custom":"v1"});
        let out2=run_sync(r2);
        assert_eq!(out2["checkinOutcome"],"done","{}",out2);
        assert_eq!(out2["deltaUsd"],2.0);
        assert!(out2["date"].as_str().unwrap_or("").contains("2026"), "checkin date returned: {}", out2);
        let reqs=m2.reqs.lock().unwrap();
        assert!(reqs.iter().any(|(_,_,h)|h.to_ascii_lowercase().contains("x-custom: v1")));
    }
    #[test]
    fn sim_probe_semantics() {
        // client rejected for first UA, codex UA ok
        let m=mock(vec![("GET /v1/models", vec![(403,r#"{"error":"client_not_allowed"}"#),(200,r#"{"data":[{"id":"gpt-x"}]}"#)])]);
        let out=run_sync(json!({"stId":"s1","family":"newapi","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "primaryApiKey":"sk-1","allowPrivate":true,"doRefresh":false,"doCheckin":false,"doProbeKey":true}));
        assert_eq!(out["apiProbe"],"ok","{}",out);
        // invalid key: fail immediately, one request
        let m2=mock(vec![("GET /v1/models", vec![(401,r#"{"error":"invalid api key"}"#)])]);
        let out2=run_sync(json!({"stId":"s1","family":"newapi","siteUrl":format!("http://127.0.0.1:{}",m2.port),
            "primaryApiKey":"sk-bad","allowPrivate":true,"doRefresh":false,"doCheckin":false,"doProbeKey":true}));
        assert_eq!(out2["apiProbe"],"fail","{}",out2);
        assert_eq!(m2.reqs.lock().unwrap().len(),1);
        // WAF html
        let m3=mock(vec![("GET /v1/models", vec![(403,"<!DOCTYPE html><html>Just a moment...</html>")])]);
        let out3=run_sync(json!({"stId":"s1","family":"newapi","siteUrl":format!("http://127.0.0.1:{}",m3.port),
            "primaryApiKey":"sk-1","allowPrivate":true,"doRefresh":false,"doCheckin":false,"doProbeKey":true}));
        assert_eq!(out3["apiProbe"],"waf","{}",out3);
    }
    #[test]
    fn sim_lan_gate_and_currency_delta_and_delay() {
        let m=mock(vec![("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)])]);
        let mut r=base_req(m.port); r["allowPrivate"]=json!(false); r["doCheckin"]=json!(false);
        let out=run_sync(r);
        assert_eq!(out["netError"],true,"private host blocked without allowPrivate: {}",out);
        assert_eq!(m.reqs.lock().unwrap().len(),0);
        // CNY delta not USD
        let m2=mock(vec![
            ("GET /api/user/info", vec![(200,r#"{"code":0,"data":{"basicBalance":10,"bindBalance":0,"currency":"CNY"}}"#),(200,r#"{"code":0,"data":{"basicBalance":15,"bindBalance":0,"currency":"CNY"}}"#)]),
            ("POST /api/check_in", vec![(200,r#"{"code":0,"data":{"amount":5}}"#)]),
        ]);
        let out2=run_sync(json!({"stId":"s1","family":"voapi","siteUrl":format!("http://127.0.0.1:{}",m2.port),
            "webToken":"t1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"isVoCny":true,"prevBalance":10.0}));
        assert_eq!(out2["checkinOutcome"],"done","{}",out2);
        assert_eq!(out2["deltaCny"],5.0,"{}",out2);
        assert!(out2.get("deltaUsd").is_none());
    }

    #[test]
    fn sim_newapi_precheck_already_and_unknown_no_post() {
        // already checked: GET status only, zero POST
        let m=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200,r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":true}}}"#)]),
        ]);
        let out=run_sync(base_req(m.port));
        assert_eq!(out["checkinOutcome"],"already","{}",out);
        assert!(!m.reqs.lock().unwrap().iter().any(|(md,p,_)|md=="POST"&&p.contains("checkin")));
        // unclear status: fail-closed, zero POST
        let m2=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200,r#"{"success":true,"data":{}}"#)]),
        ]);
        let out2=run_sync(base_req(m2.port));
        assert_eq!(out2["checkinOutcome"],"manual","{}",out2);
        assert!(!m2.reqs.lock().unwrap().iter().any(|(md,p,_)|md=="POST"&&p.contains("checkin")));
    }
    #[test]
    fn sim_newapi_ambiguous_post_recheck_no_repost() {
        let m=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![
                (200,r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#),
                (200,r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":true}}}"#)]),
            ("POST /api/user/checkin", vec![(500,r#"{"success":false,"message":"boom"}"#)]),
        ]);
        let out=run_sync(base_req(m.port));
        assert_eq!(out["checkinOutcome"],"already","ambiguous POST recheck confirms: {}",out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md,p,_)|md=="POST"&&p.contains("checkin")).count(),1);
    }
    #[test]
    fn sim_sub2_variant_chain_fallback() {
        // 变体链新口径：POST 404 后状态明确未签才许下一变体
        let m=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#),(200,r#"{"data":{"balance":12}}"#)]),
            ("GET /api/checkin/status", vec![(200,r#"{"code":0,"data":{"checked_in_today":false}}"#)]),
            ("POST /api/v1/user/checkin", vec![(404,r#"{"message":"no route"}"#)]),
            ("POST /api/checkin", vec![(404,r#"{"message":"no route"}"#)]),
            ("POST /api/v1/check-in", vec![(200,r#"{"code":0,"data":{"amount":2}}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out["checkinOutcome"],"done","{}",out);
    }
    #[test]
    fn sim_visit_cross_origin_blocked_and_sub2_ambiguous_no_repost() {
        let m=mock(vec![("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#)])]);
        let mut r=base_req(m.port); r["visitCk"]=json!(true); r["ckPage"]=json!("https://example.com.evil.com/checkin");
        let out=run_sync(r);
        assert_eq!(out["checkinOutcome"],"manual","cross-origin visit blocked: {}",out);
        let m2=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#)]),
            ("POST /api/v1/user/checkin", vec![(500,r#"{"message":"boom"}"#)]),
        ]);
        let out2=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m2.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out2["checkinOutcome"],"retry","{}",out2);
        assert_eq!(m2.reqs.lock().unwrap().iter().filter(|(md,_,_)|md=="POST").count(),1);
        let m3=mock(vec![
            ("GET /api/user/info", vec![(200,r#"{"code":0,"data":{"basicBalance":10,"bindBalance":0}}"#)]),
            ("POST /api/check_in", vec![(200,r#"{"code":1}"#)]),
        ]);
        let out3=run_sync(json!({"stId":"s1","family":"voapi","siteUrl":format!("http://127.0.0.1:{}",m3.port),
            "webToken":"t1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_ne!(out3["checkinOutcome"],"already","voapi code=1 alone: {}",out3);
        assert_ne!(out3["checkinOutcome"],"done","voapi code=1 alone: {}",out3);
    }
    #[test]
    fn sim_ck_delay_applied_before_checkin() {
        let m=mock(vec![
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":5000000}}"#),(200,r#"{"success":true,"data":{"quota":6000000}}"#)]),
            ("POST /api/user/checkin", vec![(200,r#"{"success":true,"data":{"amount":2}}"#)]),
        ]);
        let mut r=base_req(m.port); r["ckDelaySec"]=json!(1); r["prevBalance"]=json!(10.0);
        let t0=std::time::Instant::now();
        let out=run_sync(r);
        assert_eq!(out["checkinOutcome"],"done","{}",out);
        assert!(t0.elapsed()>=std::time::Duration::from_millis(900), "ckDelaySec not applied: {:?}", t0.elapsed());
    }


    #[test]
    fn sim_p1a_can_check_in_false_and_today_veto_not_already() {
        // can_check_in=false alone: not already, no claim POST
        let m=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#)]),
            ("GET /api/checkin/status", vec![(200,r#"{"code":0,"data":{"can_check_in":false}}"#)]),
            ("POST /api/v1/user/checkin", vec![(200,r#"{"success":true,"data":{"amount":2}}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_ne!(out["checkinOutcome"],"already","can_check_in=false: {}",out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md,_,_)|md=="POST").count(),0,"no claim when can_check_in=false");
        // today=false vetoes bare history true: unchecked -> claim allowed
        let m2=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#),(200,r#"{"data":{"balance":12}}"#)]),
            ("GET /api/checkin/status", vec![(200,r#"{"code":0,"data":{"checked_in_today":false,"checked_in":true,"claimed":true}}"#)]),
            ("POST /api/v1/user/checkin", vec![(200,r#"{"success":true,"data":{"amount":2}}"#)]),
        ]);
        let out2=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m2.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out2["checkinOutcome"],"done","today-false veto: {}",out2);
        // success:false envelope with claimed_today=true: not already
        let m3=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#)]),
            ("GET /api/checkin/status", vec![(200,r#"{"success":false,"data":{"claimed_today":true}}"#)]),
        ]);
        let out3=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m3.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_ne!(out3["checkinOutcome"],"already","success:false: {}",out3);
    }
    #[test]
    fn sim_p1a_variant_404_status_unknown_no_repost() {
        let m=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#)]),
            ("POST /api/v1/user/checkin", vec![(404,r#"{"message":"no route"}"#)]),
            ("POST /api/checkin", vec![(200,r#"{"code":0,"data":{"amount":2}}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out["checkinOutcome"],"retry","{}",out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md,_,_)|md=="POST").count(),1,"404 variant must not re-POST w/o unchecked proof");
    }
    #[test]
    fn sim_p1a_custom_get_precheck_and_stale_balance_no_delta() {
        // custom GET claim: status already -> no GET claim issued
        let m=mock(vec![
            ("GET /api/v1/auth/me", vec![(200,r#"{"data":{"balance":10}}"#)]),
            ("GET /api/checkin/status", vec![(200,r#"{"code":0,"data":{"checked_in_today":true}}"#)]),
            ("GET /custom/claim", vec![(200,r#"{"code":0}"#)]),
        ]);
        let out=run_sync(json!({"stId":"s1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}",m.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0,
            "ckApi":{"url":format!("http://127.0.0.1:{}/custom/claim",m.port),"method":"GET"}}));
        assert_eq!(out["checkinOutcome"],"already","{}",out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(_,p,_)|p.contains("/custom/claim")).count(),0);
        // stale prevBalance (no refresh) must not become delta income
        let m2=mock(vec![
            ("GET /api/user/checkin", vec![(200,r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200,r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
            ("GET /api/user/self", vec![(200,r#"{"success":true,"data":{"quota":10000000}}"#)]),
        ]);
        let mut r=base_req(m2.port); r["doRefresh"]=json!(false); r["prevBalance"]=json!(1.0);
        let out2=run_sync(r);
        assert_eq!(out2["checkinOutcome"],"done","{}",out2);
        assert!(out2.get("deltaUsd").is_none(),"stale baseline delta: {}",out2);
    }
}
