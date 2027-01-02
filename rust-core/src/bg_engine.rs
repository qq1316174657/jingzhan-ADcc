use crate::http::{execute_http_fetch, next_req_id, HttpFetchRequest};
use crate::protocol::{
    build_client_headers_json, is_explicit_site_disabled_msg, parse_checkin_response_json,
    parse_station_snapshot_json, CLAUDE_CLI_UA, CODEX_CLI_UA, OPENCODE_UA,
};
use crate::security::{is_http_or_https_url, origin_of_url};
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const MAX_CLOCK_OFFSET_MS: i64 = 14 * 3600 * 1000;

fn parse_jwt_exp_ms(tok: &str) -> Option<i64> {
    let mut parts = tok.trim().split('.');
    let _hdr = parts.next()?;
    let payload = parts.next()?;
    let _sig = parts.next()?;
    if parts.next().is_some() || payload.is_empty() { return None; }
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let val: Value = serde_json::from_slice(&decoded).ok()?;
    let exp_s = val.get("exp").and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))?;
    if exp_s > 1_000_000_000 { Some(exp_s.saturating_mul(1000)) } else { None }
}

fn extract_generic_points_val(root: &Value) -> Option<f64> {
    const KEYS: &[&str] = &[
        "remaining_credits", "remaining_credit", "credit_balance", "available_credit", "available_credits",
        "usable_credits", "usable_points", "balance_points", "point_balance", "points_balance",
        "compute_points", "user_credits", "user_credit", "points", "credits", "credit", "balance",
    ];
    const SUBS: &[&str] = &["data", "user", "wallet", "account", "credit_info", "credits_info", "balance_info", "quota_info", "summary"];
    fn walk(v: &Value, depth: usize) -> Option<f64> {
        if depth > 3 { return None; }
        let obj = v.as_object()?;
        if obj.contains_key("delta") || obj.contains_key("change") || obj.contains_key("unit_price") || obj.contains_key("price") { return None; }
        for &k in KEYS {
            if let Some(fv) = obj.get(k).and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|s| s.trim().parse::<f64>().ok()))) {
                if fv.is_finite() && fv >= 0.0 && fv < 1e8 { return Some(fv); }
            }
        }
        for &sk in SUBS {
            if let Some(sv) = obj.get(sk) {
                if sv.is_object() { if let Some(found) = walk(sv, depth + 1) { return Some(found); } }
            }
        }
        None
    }
    walk(root, 0)
}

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
pub(crate) fn clamp_tz_offset_ms(ms: i64) -> i64 { ms.clamp(-MAX_CLOCK_OFFSET_MS, MAX_CLOCK_OFFSET_MS) } // R13 ±14h

pub(crate) fn format_day_from_ms(epoch_ms: i64, tz_offset_ms: i64, clock_offset_ms: i64) -> String {
    let local_ms = epoch_ms
        .saturating_add(clamp_tz_offset_ms(tz_offset_ms))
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
        let st_tz_min = st
            .get("tzOffsetMin")
            .and_then(|v| v.as_i64())
            .filter(|m| (-720..=840).contains(m));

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
                if let Some(tz_m) = st_tz_min {
                    format_day_from_ms(req.now_ms, tz_m * 60_000, 0)
                } else {
                    format_day_from_ms(req.now_ms, req.tz_offset_ms, w_clock_off)
                }
            } else {
                req.today.clone()
            };
            let a_banned = a.get("banned").and_then(|v| v.as_bool()) == Some(true)
                || a.get("acctStatus").and_then(|v| v.as_str()) == Some("banned")
                || a.get("reloginBlock").and_then(|v| v.as_str()) == Some("banned");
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

    let eff_today = if req.now_ms > 0 {
        format_day_from_ms(req.now_ms, req.tz_offset_ms, 0)
    } else { req.today.clone() };
    let prev_inc_usd = req
        .prev_snap
        .as_ref()
        .and_then(|ps| {
            let pday = ps.get("todayIncomeDay").and_then(|v| v.as_str()).unwrap_or("");
            if !eff_today.is_empty() && pday == eff_today {
                ps.get("todayIncomeUsd")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v >= 0.0 && *v < 1_000_000.0)
            } else {
                Some(0.0)
            }
        })
        .unwrap_or(0.0);
    let added = if req.added_delta_usd.is_finite() && req.added_delta_usd >= 0.0 && req.added_delta_usd < 1_000_000.0 { req.added_delta_usd } else { 0.0 };
    let accum_today_inc_usd = (prev_inc_usd + added).min(1_000_000.0);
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
        "todayIncomeDay": eff_today,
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

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CkApiCfg {
    #[serde(default)] pub url: String,
    #[serde(default)] pub method: String,
    #[serde(default)] pub body: String,
    #[serde(default)] pub ct: String,
    #[serde(default)] pub custom: bool,
    #[serde(default)] pub headers: BTreeMap<String, String>,
    #[serde(default, alias = "ok_match")] pub ok_match: String,
    #[serde(flatten)] pub unknown_fields: BTreeMap<String, Value>,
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
    #[serde(default)] pub api_cookie: String,
    #[serde(default)] pub web_token: String,
    #[serde(default)] pub web_token_exp: i64,
    #[serde(default)] pub web_access_token: String,
    #[serde(default)] pub web_access_exp: i64,
    #[serde(default)] pub web_refresh: String,
    #[serde(default)] pub web_refresh_pending: String,
    #[serde(default)] pub web_refresh_manual_required: bool,
    #[serde(default)] pub identity_mismatch_count: i64,
    #[serde(default)] pub identity_mismatch_since: i64,
    #[serde(default)] pub sub2_refresh_fail_count: i64,
    #[serde(default)] pub sub2_refresh_fail_at: i64,
    #[serde(default)] pub session_at: i64,
    #[serde(default)] pub ck_submitted_at_ms: i64,
    #[serde(default)] pub allow_no_persist_cb: bool,
    #[serde(default)] pub expired_cooldown_until_ms: i64,
    #[serde(default)] pub web_sid: String,
    #[serde(default)] pub web_no_refresh: bool,
    #[serde(default)] pub web_no_refresh_at: i64,
    #[serde(default)] pub ck_submitted_unconfirmed: bool,
    /// Durable precheck-unknown block for ckApi (epoch ms, 0 = none). Fed back
    /// by the orchestrator from cred `ckPrecheckUnknownBlockedAt`; unlike the
    /// same-day ambiguous guard it does not expire at day rollover — only
    /// strong status evidence (already / unchecked_strong) clears it.
    #[serde(default)] pub ck_precheck_unknown_blocked_at_ms: i64,
    #[serde(default)] pub sub2_no_refresh: bool,
    #[serde(default)] pub sub2_no_refresh_at: i64,
    #[serde(default)] pub cred_gen: i64,
    #[serde(default)] pub web_refresh_quarantined: String,
    #[serde(default)] pub identity_quarantine: Option<Value>,
    #[serde(default)] pub quarantine_action: String,
    #[serde(default)] pub manual: bool,
    #[serde(default)] pub ck_btn_anchor: Option<Value>,
    #[serde(default)] pub api_token: String,
    #[serde(default)] pub user_id: String,
    #[serde(default)] pub email: String,
    #[serde(default)] pub primary_api_key: String,
    #[serde(default)] pub probe_ua: String,
    #[serde(default)] pub veloera: bool,
    #[serde(default)] pub visit_ck: Option<bool>,
    #[serde(default)] pub ck_page: String,
    #[serde(default)] pub ck_found_url: String,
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
    #[serde(default)] pub native_currency: String,
    #[serde(default)] pub do_refresh: bool,
    #[serde(default)] pub do_probe_key: bool,
    #[serde(default)] pub do_checkin: bool,
    #[serde(default)] pub allow_private: bool,
    #[serde(default)] pub proxy_spec: String,
    #[serde(default)] pub default_ua: String,
    #[serde(default)] pub custom_headers: BTreeMap<String, String>,
    #[serde(default)] pub ck_steps: Vec<Value>,
    #[serde(default)] pub ck_btn_selector: String,
    #[serde(default)] pub ck_btn_text: String,
    #[serde(default)] pub ck_btn_kw: String,
    #[serde(default)] pub ck_need_visible: bool,
    /// Explicit user config: API-first for page+API stations (default
    /// page-first, foreground/background parity). Set only from the
    /// check-in settings switch; never inferred.
    #[serde(default)] pub ck_api_first: bool,
    /// Set by the Java orchestrator only after the off-screen page exec
    /// explicitly did not submit (guard cleared, not ambiguous): forces
    /// the API degrade path instead of re-emitting a page task.
    #[serde(default)] pub ck_suppress_page_exec: bool,
    #[serde(default)] pub deadline_ms: i64,
    #[serde(default)] pub tz_offset_ms: i64,
    #[serde(default)] pub run_id: String,
    #[serde(flatten)] pub unknown_fields: BTreeMap<String, Value>,
}

pub type TokenPersistCb = Box<dyn Fn(&str) -> bool + Send + Sync>;

static BG_CANCELLED_RUNS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, i64>>> =
    std::sync::OnceLock::new();

pub fn cancel_bg_run(run_id: &str) {
    let rid = run_id.trim();
    if rid.is_empty() { return; }
    // 真取消：bg http 请求以 batch_id="bg-run:<runId>" 注册，取消时
    // 直接 abort 在飞请求（丢弃 future 关连接），不再靠请求超时截断。
    crate::http::cancel_http_batch(&format!("bg-run:{}", rid));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let map = BG_CANCELLED_RUNS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(mut g) = map.lock() {
        g.retain(|_, ts| now - *ts < 30 * 60 * 1000);
        g.insert(rid.to_string(), now);
    }
}

fn is_bg_run_cancelled(run_id: &str) -> bool {
    let rid = run_id.trim();
    if rid.is_empty() { return false; }
    let map = BG_CANCELLED_RUNS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    map.lock().map(|g| g.contains_key(rid)).unwrap_or(false)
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
    ck_ambiguous_manual: bool,
    ck_submitted_now: bool,
    ck_guard_cleared: bool,
    identity_mismatched: bool,
    persist_failed: bool,
    manual_relogin_required: bool,
    banned: bool,
    ban_reason: String,
    expired_suppressed: bool,
    set_cookies: Vec<(String, String)>,
    /// Incremental write-ahead cursor: set_cookies[..upto] already handed to
    /// the persist callback, so a kill mid-round loses at most the in-flight
    /// response's rotation instead of the whole round's.
    set_cookies_persisted_upto: usize,
    /// While a token-refresh response is awaiting its identity check, its
    /// Set-Cookie must not be applied yet (mismatch = quarantine, not apply).
    defer_sc_persist: bool,
    bg_page_api_order: String,
    ck_api_reward: Option<f64>,
    persist_cb: Option<TokenPersistCb>,
    skip_reason: String,
    checkin_method: String,
    reason_code: String,
    page_pending: bool,
    cred_removal_guards: Vec<Value>,
}

impl BgCtx {
    fn diag(&mut self, cat: &str, target: &str, status: u16, msg: &str) {
        self.diag.push(json!({"cat": cat, "target": target, "status": status, "msg": msg}));
    }
    fn patch(&mut self, k: &str, v: Value) {
        self.cred_removals.retain(|x| x != k);
        self.cred_patch.insert(k.to_string(), v);
    }
    fn remove_cred(&mut self, k: &str) {
        self.cred_patch.remove(k);
        if !self.cred_removals.iter().any(|x| x == k) { self.cred_removals.push(k.to_string()); }
    }
    /// R02 CAS removal: only delete if stored value still equals the stale
    /// value we acted on (old rt 401 must not delete a newer token).
    fn remove_cred_guarded(&mut self, k: &str, expect_value: &str) {
        self.remove_cred(k);
        if !expect_value.is_empty() {
            self.cred_removal_guards.push(json!({"key": k, "expectValue": expect_value,
                "expectGen": self.req.cred_gen}));
        }
    }
    fn persist_write_ahead_ex(&mut self, patch_obj: Map<String, Value>, removals: Vec<String>, sc_slice: &[(String, String)]) -> bool {
        if patch_obj.is_empty() && removals.is_empty() && sc_slice.is_empty() { return true; }
        let ok = if let Some(ref cb) = self.persist_cb {
            let mut payload = Map::new();
            if !patch_obj.is_empty() { payload.insert("credPatch".to_string(), Value::Object(patch_obj)); }
            if !removals.is_empty() {
                payload.insert("credRemovals".to_string(), json!(removals));
                payload.insert("credRemovalsExpectGen".to_string(), json!(self.req.cred_gen));
                if !self.cred_removal_guards.is_empty() {
                    payload.insert("credRemovalGuards".to_string(), json!(self.cred_removal_guards));
                }
            }
            if !sc_slice.is_empty() {
                let sc_list: Vec<Value> = sc_slice.iter().map(|(o, c)| json!({"origin": o, "cookie": c})).collect();
                payload.insert("setCookies".to_string(), Value::Array(sc_list));
            }
            cb(&Value::Object(payload).to_string())
        } else if self.req.allow_no_persist_cb {
            true
        } else {
            // cb 缺失时轮换材料无处落盘，绝不假成功
            if self.skip_reason.is_empty() { self.skip_reason = "write_ahead_cb_missing".to_string(); }
            false
        };
        if !ok {
            self.persist_failed = true;
            if self.skip_reason.is_empty() {
                self.skip_reason = "write_ahead_persist_failed".to_string();
            }
            self.diag("bg-ref", "write-ahead", 0, "轮换令牌 write-ahead 持久化失败，已中止本轮后续请求并保留待核状态");
        }
        ok
    }
    fn persist_write_ahead(&mut self, patch_obj: Map<String, Value>, removals: Vec<String>) -> bool {
        self.persist_write_ahead_ex(patch_obj, removals, &[])
    }
    /// Flush not-yet-persisted Set-Cookie rotations through the write-ahead
    /// callback immediately (per response), instead of only in the final
    /// envelope. No-op without a callback (final envelope still carries
    /// them) or while a refresh identity check is pending.
    fn flush_set_cookies_write_ahead(&mut self) {
        if self.defer_sc_persist || self.persist_cb.is_none() { return; }
        if self.set_cookies_persisted_upto >= self.set_cookies.len() { return; }
        let slice: Vec<(String, String)> =
            self.set_cookies[self.set_cookies_persisted_upto..].to_vec();
        if self.persist_write_ahead_ex(Map::new(), Vec::new(), &slice) {
            self.set_cookies_persisted_upto = self.set_cookies.len();
        }
    }
    fn cancel_or_deadline_reason(&self) -> Option<&'static str> {
        if is_bg_run_cancelled(&self.req.run_id) { return Some("run_cancelled"); }
        if self.req.deadline_ms > 0 {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            if now_ms >= self.req.deadline_ms { return Some("deadline_exceeded"); }
        }
        None
    }
    fn cookie_for_origin(&self, orig: &str) -> String {
        if orig.is_empty() { return String::new(); }
        if !self.api_orig.is_empty() && orig == self.api_orig && self.api_orig != self.site_orig {
            if !self.req.api_cookie.trim().is_empty() {
                return self.req.api_cookie.trim().to_string();
            }
            return String::new();
        }
        if !self.site_orig.is_empty() && orig == self.site_orig {
            return self.req.cookie.trim().to_string();
        }
        if !self.api_orig.is_empty() && orig == self.api_orig {
            return self.req.cookie.trim().to_string();
        }
        String::new()
    }
    fn has_page_only_cfg(&self) -> bool {
        self.req.ck_btn_anchor.as_ref().map(|v| !v.is_null()
            && !(v.is_object() && v.as_object().map(|o| o.is_empty()).unwrap_or(false))).unwrap_or(false)
            || !self.req.ck_steps.is_empty()
            || !self.req.ck_btn_selector.trim().is_empty()
            || !self.req.ck_btn_text.trim().is_empty()
            || !self.req.ck_btn_kw.trim().is_empty()
    }
    fn has_page_cfg(&self) -> bool {
        if self.has_page_only_cfg() { return true; }
        let page = self.req.ck_page.trim();
        if page.is_empty() { return false; }
        !(self.req.st_id == "omniai" && page == "/checkin/")
    }
    fn has_generic_page_cfg(&self) -> bool {
        self.has_page_only_cfg()
            || !self.req.ck_page.trim().is_empty()
            || !self.req.ck_found_url.trim().is_empty()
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
        // 封禁终局：命中后不再发任何请求（不重登、不刷新、不签到、不探活）
        if self.banned {
            return (0, String::new(), String::new(), "aborted:banned".to_string());
        }
        if let Some(reason) = self.cancel_or_deadline_reason() {
            if self.skip_reason.is_empty() { self.skip_reason = reason.to_string(); }
            return (0, String::new(), String::new(), format!("aborted:{}", reason));
        }
        let m = if method.trim().is_empty() { "GET".to_string() } else { method.trim().to_ascii_uppercase() };
        if !headers.keys().any(|k| k.eq_ignore_ascii_case("user-agent")) && !self.req.default_ua.trim().is_empty() {
            headers.insert("User-Agent".to_string(), self.req.default_ua.trim().to_string());
        }
        let orig = origin_of_url(url);
        let req_same_orig = !orig.is_empty() && (orig == self.site_orig || orig == self.api_orig);
        if !req_same_orig {
            // R17 defence-in-depth for every rebuild path: sensitive headers
            // carrying station secret values never leave cross-origin
            // (explicit static ext-service auth with other values is kept).
            let secrets: Vec<&str> = [&self.req.web_token, &self.req.web_access_token,
                &self.req.api_token, &self.req.cookie, &self.req.api_cookie,
                &self.req.primary_api_key].iter().map(|x| x.trim()).filter(|x| x.len() >= 4).collect();
            let uid = self.req.user_id.trim().to_string();
            headers.retain(|k, v| {
                let kl = k.trim().to_ascii_lowercase();
                if matches!(kl.as_str(), "new-api-user" | "veloera-user") && !uid.is_empty() && v.trim() == uid {
                    return false;
                }
                if crate::security::is_sensitive_header_name(&kl) || kl == "cookie" {
                    return !secrets.iter().any(|sec| v.contains(sec));
                }
                true
            });
        }
        // P1-5: route per-origin cookies strictly (api_orig gets api_cookie, site_orig gets cookie, cross-origin gets none)
        let orig_ck = self.cookie_for_origin(&orig);
        // api_token 模式不双发过期 cookie 防毒化（Authorization 即 api_token 时剥离 Cookie）
        let using_api_tok = !self.req.api_token.is_empty()
            && headers.values().any(|v| v == &self.req.api_token);
        if using_api_tok {
            headers.retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
        } else if req_same_orig {
            let has_explicit_ck = headers.keys().any(|k| k.eq_ignore_ascii_case("cookie"));
            if !orig_ck.is_empty() {
                if !self.api_orig.is_empty() && orig == self.api_orig && self.api_orig != self.site_orig {
                    headers.retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
                    headers.insert("Cookie".to_string(), orig_ck);
                } else if !has_explicit_ck {
                    headers.insert("Cookie".to_string(), orig_ck);
                }
            } else if !self.api_orig.is_empty() && orig == self.api_orig && self.api_orig != self.site_orig {
                // Do not leak site_orig cookies onto a distinct api_orig when api_cookie is empty
                headers.retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
            }
        }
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
        let r_orig_req = orig;
        let eff_timeout_ms: u64 = if self.req.deadline_ms > 0 {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let rem = self.req.deadline_ms - now_ms;
            if rem <= 100 {
                if self.skip_reason.is_empty() { self.skip_reason = "deadline_exceeded".to_string(); }
                return (0, String::new(), String::new(), "aborted:deadline_exceeded".to_string());
            }
            (rem as u64).min(12000)
        } else {
            12000
        };
        let resp = execute_http_fetch(HttpFetchRequest {
            req_id: next_req_id("bg-sm"),
            url: url.to_string(),
            method: m,
            headers,
            body,
            timeout_ms: eff_timeout_ms,
            max_bytes: 512 * 1024,
            max_redirects: Some(4),
            with_session: req_same_orig,
            strict_same_origin_redirect: true,
            forbid_cross_origin_307_308: false,
            // LAN boundary: only user-configured stations (Java computes this)
            allow_private_first_hop: self.req.allow_private,
            proxy_spec: self.req.proxy_spec.clone(),
            batch_id: if self.req.run_id.trim().is_empty() { String::new() }
                else { format!("bg-run:{}", self.req.run_id.trim()) },
            default_ua: self.req.default_ua.clone(),
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
        }).await;
        if !resp.date.is_empty() { self.last_date = resp.date.clone(); }
        if !resp.set_cookies.is_empty() && req_same_orig {
            let is_distinct_api = !self.api_orig.is_empty() && r_orig_req == self.api_orig && self.api_orig != self.site_orig;
            let base_ck = if is_distinct_api { self.req.api_cookie.as_str() } else { self.req.cookie.as_str() };
            let mut jar: BTreeMap<String, String> = BTreeMap::new();
            for pair in base_ck.split(';') {
                let tr = pair.trim();
                if let Some(eq) = tr.find('=') {
                    let k = tr[..eq].trim();
                    let v = tr[eq + 1..].trim();
                    if !k.is_empty() { jar.insert(k.to_string(), v.to_string()); }
                }
            }
            let mut changed = false;
            for sc in &resp.set_cookies {
                let first = sc.split(';').next().unwrap_or("").trim();
                if let Some(eq) = first.find('=') {
                    let k = first[..eq].trim();
                    let v = first[eq + 1..].trim();
                    if !k.is_empty() {
                        if v.is_empty() || sc.to_ascii_lowercase().contains("max-age=0") {
                            jar.remove(k);
                        } else {
                            jar.insert(k.to_string(), v.to_string());
                        }
                        self.set_cookies.push((r_orig_req.clone(), sc.clone()));
                        changed = true;
                    }
                }
            }
            if changed {
                let merged: Vec<String> = jar.iter().map(|(k, v)| format!("{}={}", k, v)).collect();
                if is_distinct_api { self.req.api_cookie = merged.join("; "); }
                else { self.req.cookie = merged.join("; "); }
            }
        }
        // Incremental write-ahead: persist this response's rotation now
        // (refresh paths defer until their identity check has passed).
        self.flush_set_cookies_write_ahead();
        if account_banned_semantics(resp.status, &resp.text) {
            self.banned = true;
            self.ban_reason = extract_ban_reason(&resp.text);
            self.skip_reason = "banned".to_string();
            self.reason_code = "banned".to_string();
            self.diag("bg-acct", &r_orig_req.clone(), resp.status, "账号已被封禁，后台落 banned 终局，不重登不重试");
        }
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
    /// Cookie-session refresh is allowed even when an api_token is present,
    /// as long as there is session material to refresh with (the api_token
    /// path itself never sends the cookie; refresh keeps the session alive
    /// and provides the fallback when the token is rejected).
    fn cookie_refresh_allowed(&self) -> bool {
        self.req.api_token.is_empty()
            || !self.req.cookie.trim().is_empty()
            || !self.req.web_sid.is_empty()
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
    /// Web session headers without api_token (used for cookie/JWT fallback when api_token is rejected,
    /// and after cookie-only refresh so we never emit an empty `Authorization: Bearer ` header).
    fn web_session_headers(&self) -> BTreeMap<String, String> {
        let mut hd = self.base_headers();
        hd.retain(|k, _| !k.eq_ignore_ascii_case("authorization"));
        if !self.req.web_access_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_access_token));
        } else if !self.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", self.req.web_token));
        }
        if !self.req.user_id.is_empty() {
            hd.insert("New-Api-User".to_string(), self.req.user_id.clone());
            if self.req.veloera { hd.insert("Veloera-User".to_string(), self.req.user_id.clone()); }
        }
        hd
    }
}

fn now_ms_i64() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0)
}
/// R46: custom headers allowed on refresh requests (never credentials).
fn refresh_custom_headers(ctx: &BgCtx) -> BTreeMap<String, String> {
    let mut hd = BTreeMap::new();
    for (k, v) in &ctx.req.custom_headers {
        let kl = k.trim().to_ascii_lowercase();
        if kl.is_empty() || v.trim().is_empty() { continue; }
        if crate::security::is_sensitive_header_name(&kl)
            || matches!(kl.as_str(), "cookie" | "host" | "content-length" | "transfer-encoding" | "connection") { continue; }
        hd.insert(k.clone(), v.clone());
    }
    hd
}
/// R17: strip every station credential from a header map (cross-origin).
fn strip_station_credentials(hd: &mut BTreeMap<String, String>) {
    hd.retain(|k, _| {
        let kl = k.trim().to_ascii_lowercase();
        !crate::security::is_sensitive_header_name(&kl)
            && !matches!(kl.as_str(), "cookie" | "authorization" | "new-api-user" | "veloera-user")
    });
}
/// R06/R07 expiry aliases: camelCase + snake_case, numeric or string.
fn pick_i64_alias(obj: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            if let Some(n) = v.as_i64() { if n != 0 { return n; } }
            if let Some(f) = v.as_f64() { if f != 0.0 { return f as i64; } }
            if let Some(t) = v.as_str() { if let Ok(n) = t.trim().parse::<i64>() { if n != 0 { return n; } } }
        }
    }
    0
}
fn expiry_ms_from(bundle: &Value, now_ms: i64) -> i64 {
    let exp = pick_i64_alias(bundle, &["access_expires_at", "accessExpiresAt", "expires_at", "expiresAt", "expire_at", "expireAt", "exp"]);
    if exp > 1_000_000_000_000 { return exp; }
    if exp > 1_000_000_000 { return exp.saturating_mul(1000); }
    let exp_in = pick_i64_alias(bundle, &["expires_in", "expiresIn", "access_expires_in", "accessExpiresIn", "expire_in", "expireIn"]);
    if exp_in > 0 { return now_ms.saturating_add(exp_in.saturating_mul(1000)); }
    0
}
/// R12: normalize a user checkinPath to a same-origin relative path.
fn normalize_checkin_path(raw: &str, site: &str, api: &str) -> String {
    let t = raw.trim();
    if t.is_empty() || t.contains("\\") || t.chars().any(|c| c.is_control()) { return String::new(); }
    if t.starts_with("//") { return String::new(); }
    if is_http_or_https_url(t) {
        let org = origin_of_url(t);
        if org == site || org == api { return t[org.len()..].to_string(); }
        return String::new();
    }
    if t.contains("://") { return String::new(); }
    if t.starts_with('/') { return t.to_string(); }
    format!("/{}", t.trim_start_matches("./"))
}
/// R05 quarantine record (secrets stay in credPatch channel only).
fn quarantine_value(fam: &str, at_ms: i64, access: &str, refresh: &str, sid: &str,
                    set_cookies: &[(String, String)]) -> Value {
    json!({"family": fam, "atMs": at_ms, "reason": "identity_mismatch",
        "accessToken": access, "refreshToken": refresh, "sid": sid,
        "setCookies": set_cookies.iter().map(|(o, c)| json!({"origin": o, "cookie": c})).collect::<Vec<_>>()})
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
    for path in [&["session","user"][..],&["data","session","user"][..],&["profile"][..],&["data","profile"][..],&["data","session"][..]] {
        let mut cur = resp;
        let mut okp = true;
        for k in path { match cur.get(*k) { Some(v) => cur = v, None => { okp = false; break; } } }
        if okp && cur.is_object() { objs.push(cur); }
    }
    for o in objs {
        if !expected_id.is_empty() {
            for k in ["id", "user_id", "uid"] {
                if let Some(v) = o.get(k) {
                    let got = v.as_str().map(|x| x.to_string())
                        .or_else(|| v.as_i64().map(|x| x.to_string()))
                        .or_else(|| v.as_f64().filter(|f| f.fract()==0.0).map(|f| format!("{}", f as i64))).unwrap_or_default();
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

fn clear_mismatch_if_relogged(ctx: &mut BgCtx) {
    // 手动重登后 sessionAt 晚于首次不符时间：清计数/manual，防旧 since 立即再转人工
    if ctx.req.session_at > 0 && ctx.req.identity_mismatch_since > 0
        && ctx.req.session_at > ctx.req.identity_mismatch_since {
        ctx.req.identity_mismatch_count = 0;
        ctx.req.identity_mismatch_since = 0;
        ctx.req.web_refresh_manual_required = false;
        for rk in ["identityMismatchCount","identityMismatchSince","webRefreshManualRequired"] {
            ctx.remove_cred(rk);
        }
        let _ = ctx.persist_write_ahead(Map::new(), vec![
            "identityMismatchCount".to_string(),"identityMismatchSince".to_string(),
            "webRefreshManualRequired".to_string()]);
    }
}
static REFRESH_LOCKS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>> =
    std::sync::OnceLock::new();
/// R02/R24: one lock per account+origin covering every refresh entry
/// (foreground invoke, background, direct checkin all funnel here).
fn refresh_lock_for(ctx: &BgCtx) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    let acct = if !ctx.req.acct_id.trim().is_empty() { ctx.req.acct_id.trim().to_string() }
        else { ctx.eff_orig() };
    let key = format!("{}|{}|{}", ctx.req.st_id, acct, ctx.eff_orig());
    let map = REFRESH_LOCKS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
    g.retain(|_, w| w.strong_count() > 0); // lock table self-cleans
    if let Some(existing) = g.get(&key).and_then(|w| w.upgrade()) { return existing; }
    let m = std::sync::Arc::new(tokio::sync::Mutex::new(()));
    g.insert(key, std::sync::Arc::downgrade(&m));
    m
}
async fn refresh_newapi_token(ctx: &mut BgCtx) -> bool {
    let lock = refresh_lock_for(ctx);
    let _guard = lock.lock().await;
    refresh_newapi_token_inner(ctx).await
}
async fn refresh_newapi_token_inner(ctx: &mut BgCtx) -> bool {
    if ctx.banned { return false; }
    clear_mismatch_if_relogged(ctx);
    let now_chk = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    if ctx.req.web_no_refresh && ctx.req.web_no_refresh_at > 0 && (now_chk - ctx.req.web_no_refresh_at) < 86_400_000 {
        return false;
    }
    if ctx.req.web_refresh_manual_required {
        ctx.manual_relogin_required = true;
        if ctx.skip_reason.is_empty() { ctx.skip_reason = "identity_mismatch_manual".to_string(); }
        return false;
    }
    let site = ctx.site_orig.clone();
    if site.is_empty() { return false; }
    let mut hd = refresh_custom_headers(ctx); // R46
    hd.insert("Origin".to_string(), site.clone());
    hd.insert("Referer".to_string(), format!("{}/", site));
    if !ctx.req.cookie.trim().is_empty() { hd.insert("Cookie".to_string(), ctx.req.cookie.trim().to_string()); }
    if !ctx.req.user_id.is_empty() {
        hd.insert("New-Api-User".to_string(), ctx.req.user_id.clone());
        if ctx.req.veloera { hd.insert("Veloera-User".to_string(), ctx.req.user_id.clone()); }
    }
    if !ctx.req.web_sid.is_empty() { hd.insert("X-Auth-Session".to_string(), ctx.req.web_sid.clone()); }
    let sc_before_na = ctx.set_cookies.len();
    let cookie_before_na = ctx.req.cookie.clone();
    let api_cookie_before_na = ctx.req.api_cookie.clone();
    ctx.defer_sc_persist = true; // identity check first, then apply/quarantine
    let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/auth/refresh", site), "POST", hd, None).await;
    ctx.defer_sc_persist = false;
    if !err.is_empty() { ctx.flush_set_cookies_write_ahead(); return false; }
    if code == 404 || code == 405 {
        let now404 = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0);
        ctx.req.web_no_refresh = true;
        ctx.req.web_no_refresh_at = now404;
        ctx.patch("webNoRefresh", json!(true));
        ctx.patch("webNoRefreshAt", json!(now404));
        let mut wa404 = Map::new();
        wa404.insert("webNoRefresh".to_string(), json!(true));
        wa404.insert("webNoRefreshAt".to_string(), json!(now404));
        let _ = ctx.persist_write_ahead(wa404, Vec::new());
        ctx.flush_set_cookies_write_ahead();
        return false;
    }
    if !(200..300).contains(&code) { ctx.flush_set_cookies_write_ahead(); return false; }
    let j: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => { ctx.flush_set_cookies_write_ahead(); return false; } };
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    // Refresh identity check: never store another account's token; bound mismatch retries.
    if identity_mismatch(&j, &ctx.req.user_id, &ctx.req.email) {
        ctx.identity_mismatched = true;
        // R05: quarantine the new material instead of discarding it.
        let qb = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
        let q_tok = ["access_token","accessToken","token"].iter()
            .find_map(|k| qb.get(*k).and_then(|v| v.as_str()).filter(|x| !x.is_empty())).unwrap_or("");
        let q_sid = qb.get("session").and_then(|x| x.get("sid")).and_then(|v| v.as_str())
            .or_else(|| qb.get("sid").and_then(|v| v.as_str())).unwrap_or("");
        let q_rt = ["refresh_token","refreshToken"].iter()
            .find_map(|k| qb.get(*k).and_then(|v| v.as_str()).filter(|x| !x.is_empty())).unwrap_or("");
        let q_sc: Vec<(String, String)> = ctx.set_cookies.iter().skip(sc_before_na).cloned().collect();
        let qv = quarantine_value("newapi", now_ms, q_tok, q_rt, q_sid, &q_sc);
        ctx.req.cookie = cookie_before_na.clone();
        ctx.req.api_cookie = api_cookie_before_na.clone();
        ctx.set_cookies.truncate(sc_before_na);
        ctx.diag("bg-ref", &site, code, "NewAPI 刷新身份不符，新凭据已隔离待人工核查");
        let next_mc = ctx.req.identity_mismatch_count.saturating_add(1);
        let since_mc = if ctx.req.identity_mismatch_since > 0 { ctx.req.identity_mismatch_since } else { now_ms };
        ctx.req.identity_mismatch_count = next_mc;
        ctx.req.identity_mismatch_since = since_mc;
        let mut wa_m = Map::new();
        wa_m.insert("identityMismatchCount".to_string(), json!(next_mc));
        wa_m.insert("identityMismatchSince".to_string(), json!(since_mc));
        ctx.patch("identityMismatchCount", json!(next_mc));
        ctx.patch("identityMismatchSince", json!(since_mc));
        ctx.patch("identityQuarantine", qv.clone());
        wa_m.insert("identityQuarantine".to_string(), qv);
        if next_mc >= 2 || (now_ms - since_mc) >= 12 * 3600 * 1000 {
            ctx.manual_relogin_required = true;
            ctx.req.web_refresh_manual_required = true;
            ctx.skip_reason = "identity_mismatch_manual".to_string();
            ctx.patch("webRefreshManualRequired", json!(true));
            wa_m.insert("webRefreshManualRequired".to_string(), json!(true));
        }
        let _ = ctx.persist_write_ahead(wa_m, Vec::new());
        return false;
    }
    let bundle = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
    let tok = ["access_token","accessToken","token"].iter()
        .find_map(|k| bundle.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    let new_sid = bundle.get("session").and_then(|s| s.get("sid")).and_then(|v| v.as_str())
        .or_else(|| bundle.get("sid").and_then(|v| v.as_str()))
        .unwrap_or("");
    let new_sc: Vec<(String, String)> = ctx.set_cookies.iter().skip(sc_before_na).cloned().collect();
    if tok.is_empty() && new_sid.is_empty() && new_sc.is_empty() { return false; }
    // R06: camelCase/snake_case expiry aliases, nested session expiry.
    let mut exp_ms = expiry_ms_from(bundle, now_ms);
    if exp_ms == 0 {
        if let Some(sess) = bundle.get("session") { exp_ms = expiry_ms_from(sess, now_ms); }
    }
    if exp_ms == 0 { exp_ms = now_ms + 600_000; }
    let bundle_rt = ["refresh_token", "refreshToken"].iter()
        .find_map(|k| bundle.get(*k).and_then(|v| v.as_str()).filter(|x| !x.is_empty())).unwrap_or("");
    let mut wa = Map::new();
    let wa_rems = vec![
        "webNoRefresh".to_string(),
        "webNoRefreshAt".to_string(),
        "identityMismatchCount".to_string(),
        "identityMismatchSince".to_string(),
        "webRefreshManualRequired".to_string(),
    ];
    if !tok.is_empty() {
        ctx.req.web_access_token = tok.to_string();
        ctx.req.web_access_exp = exp_ms;
        ctx.patch("webAccessToken", json!(tok));
        ctx.patch("webAccessExp", json!(exp_ms));
        wa.insert("webAccessToken".to_string(), json!(tok));
        wa.insert("webAccessExp".to_string(), json!(exp_ms));
    }
    if !new_sid.is_empty() {
        ctx.req.web_sid = new_sid.to_string();
        ctx.patch("webSid", json!(new_sid));
        wa.insert("webSid".to_string(), json!(new_sid));
    }
    if !bundle_rt.is_empty() { // R06: bundle refresh_token must not be ignored
        ctx.req.web_refresh = bundle_rt.to_string();
        ctx.patch("webRefresh", json!(bundle_rt));
        wa.insert("webRefresh".to_string(), json!(bundle_rt));
    }
    ctx.req.web_no_refresh = false;
    ctx.req.web_no_refresh_at = 0;
    ctx.req.identity_mismatch_count = 0;
    ctx.req.identity_mismatch_since = 0;
    ctx.req.web_refresh_manual_required = false;
    for rk in &wa_rems { ctx.remove_cred(rk); }
    ctx.patch("sessionAt", json!(now_ms));
    wa.insert("sessionAt".to_string(), json!(now_ms));
    // P0-4: NewAPI 轮换材料（access_token/exp/sid/Set-Cookie）同步 write-ahead 持久化并检验回执
    if !ctx.persist_write_ahead_ex(wa, wa_rems, &new_sc) {
        return false;
    }
    ctx.set_cookies_persisted_upto = ctx.set_cookies.len();
    !tok.is_empty() || !new_sid.is_empty() || !new_sc.is_empty()
}

async fn refresh_sub2_token(ctx: &mut BgCtx) -> bool {
    let lock = refresh_lock_for(ctx);
    let _guard = lock.lock().await;
    refresh_sub2_token_inner(ctx).await
}
async fn refresh_sub2_token_inner(ctx: &mut BgCtx) -> bool {
    if ctx.banned { return false; }
    clear_mismatch_if_relogged(ctx);
    // R07: sub2NoRefresh carries a timestamp + 24h TTL; legacy flag without
    // timestamp is treated as expired so a mistaken 404 cannot disable forever.
    if ctx.req.sub2_no_refresh && ctx.req.sub2_no_refresh_at > 0
        && now_ms_i64() - ctx.req.sub2_no_refresh_at < 86_400_000 { return false; }
    if ctx.req.sub2_no_refresh {
        ctx.diag("bg-ref", &ctx.api_orig.clone(), 0, "sub2NoRefresh 已过 TTL，自动重试刷新端点");
    }
    if ctx.req.web_refresh_manual_required {
        ctx.manual_relogin_required = true;
        if ctx.skip_reason.is_empty() { ctx.skip_reason = "identity_mismatch_manual".to_string(); }
        return false;
    }
    if ctx.cancel_or_deadline_reason().is_some() { return false; }
    // P0-4: 优先消费上轮因身份待核暂存的轮换令牌，绝不重放已作废的旧 rt
    let using_pending = !ctx.req.web_refresh_pending.trim().is_empty();
    let rt = if using_pending { ctx.req.web_refresh_pending.trim().to_string() } else { ctx.req.web_refresh.trim().to_string() };
    if rt.is_empty() { return false; }
    let api = ctx.api_orig.clone();
    if api.is_empty() { return false; }
    let mut hd = refresh_custom_headers(ctx); // R46
    hd.insert("Content-Type".to_string(), "application/json".to_string());
    let api_ck = ctx.cookie_for_origin(&api);
    if !api_ck.is_empty() { hd.insert("Cookie".to_string(), api_ck); }
    let cookie_before_s2 = ctx.req.cookie.clone();
    let api_cookie_before_s2 = ctx.req.api_cookie.clone();
    let sc_before_s2 = ctx.set_cookies.len();
    let body = json!({"refresh_token": rt}).to_string();
    ctx.defer_sc_persist = true; // identity check first, then apply/quarantine
    let (code, txt, _d, err) = ctx.http(&format!("{}/api/v1/auth/refresh", api), "POST", hd, Some(body)).await;
    ctx.defer_sc_persist = false;
    if !err.is_empty() { ctx.flush_set_cookies_write_ahead(); return false; }
    if code == 404 || code == 405 {
        let now_nr = now_ms_i64();
        ctx.req.sub2_no_refresh = true;
        ctx.req.sub2_no_refresh_at = now_nr;
        ctx.patch("sub2NoRefresh", json!(true));
        ctx.patch("sub2NoRefreshAt", json!(now_nr));
        let mut wa_nr = Map::new();
        wa_nr.insert("sub2NoRefresh".to_string(), json!(true));
        wa_nr.insert("sub2NoRefreshAt".to_string(), json!(now_nr));
        let _ = ctx.persist_write_ahead(wa_nr, Vec::new());
        ctx.flush_set_cookies_write_ahead();
        ctx.diag("bg-ref", &api, code, "站点无 sub2 刷新端点，已标记不再直刷");
        return false;
    }
    if (code == 400 || code == 401 || code == 403) && !is_waf_shielded_java(code, &txt) {
        // Structured message fields only: auth words elsewhere in the body
        // (docs/HTML) never prove the refresh token is dead.
        let low = structured_msg(&txt).to_ascii_lowercase();
        let explicit_rt_dead = low.contains("invalid_grant")
            || (low.contains("refresh") && (low.contains("invalid") || low.contains("expired") || low.contains("revoked")));
        let now_fail = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0);
        let prev_fails = if ctx.req.sub2_refresh_fail_at > 0
            && now_fail - ctx.req.sub2_refresh_fail_at > 86_400_000 { 0 }
            else { ctx.req.sub2_refresh_fail_count };
        let next_fails = prev_fails.saturating_add(1);
        ctx.req.sub2_refresh_fail_at = now_fail;
        ctx.req.sub2_refresh_fail_count = next_fails;
        // P2: sub2 刷新失败宽限——明确失效语义或连续 2 次 401 才删 rt，避免瞬时网关 401 误杀令牌
        let should_drop = explicit_rt_dead || ((code == 401 || code == 400) && next_fails >= 2);
        if should_drop {
            if using_pending {
                ctx.req.web_refresh_pending.clear();
                ctx.remove_cred_guarded("webRefreshPending", &rt); // R02 CAS
                ctx.remove_cred("webRefreshPendingAt");
                ctx.remove_cred("webRefreshPendingReason");
                ctx.remove_cred("sub2RefreshFailCount");
                ctx.remove_cred("sub2RefreshFailAt");
                ctx.persist_write_ahead(Map::new(), vec![
                    "webRefreshPending".to_string(),
                    "webRefreshPendingAt".to_string(),
                    "webRefreshPendingReason".to_string(),
                    "sub2RefreshFailCount".to_string(),
                    "sub2RefreshFailAt".to_string(),
                ]);
            } else {
                ctx.req.web_refresh.clear();
                ctx.remove_cred_guarded("webRefresh", &rt); // R02 CAS
                ctx.remove_cred("sub2RefreshFailCount");
                ctx.remove_cred("sub2RefreshFailAt");
                ctx.persist_write_ahead(Map::new(), vec!["webRefresh".to_string(), "sub2RefreshFailCount".to_string(), "sub2RefreshFailAt".to_string()]);
            }
        } else {
            let mut wa_f = Map::new();
            wa_f.insert("sub2RefreshFailCount".to_string(), json!(next_fails));
            wa_f.insert("sub2RefreshFailAt".to_string(), json!(ctx.req.sub2_refresh_fail_at));
            ctx.patch("sub2RefreshFailCount", json!(next_fails));
            ctx.patch("sub2RefreshFailAt", json!(ctx.req.sub2_refresh_fail_at));
            ctx.persist_write_ahead(wa_f, Vec::new());
            ctx.diag("bg-ref", &api, code, "Sub2 刷新首次失败无明确失效语义，宽限保留 refresh_token");
        }
        ctx.flush_set_cookies_write_ahead();
        return false;
    }
    if !(200..300).contains(&code) || is_waf_shielded_java(code, &txt) {
        ctx.flush_set_cookies_write_ahead(); return false;
    }
    let j: Value = match serde_json::from_str(&txt) {
        Ok(v) => v, Err(_) => { ctx.flush_set_cookies_write_ahead(); return false; }
    };
    let d = j.get("data").filter(|v| v.is_object()).unwrap_or(&j);
    let nrt = ["refresh_token", "refreshToken"].iter()
        .find_map(|k| d.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    let at = ["access_token", "accessToken", "token"].iter()
        .find_map(|k| d.get(*k).and_then(|v| v.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    if identity_mismatch(&j, &ctx.req.user_id, &ctx.req.email) {
        // Collect the isolated rotation BEFORE truncating it out of the
        // apply-list (collect-after-truncate was always empty: cookie lost).
        let q_sc2: Vec<(String, String)> = ctx.set_cookies.iter().skip(sc_before_s2).cloned().collect();
        ctx.req.cookie = cookie_before_s2.clone();
        ctx.req.api_cookie = api_cookie_before_s2.clone();
        ctx.set_cookies.truncate(sc_before_s2);
        ctx.set_cookies_persisted_upto = ctx.set_cookies_persisted_upto.min(ctx.set_cookies.len());
        // P0-4: 身份校验不符——记录计数与首次时间；达到上限(2次或12小时)终局转人工重登，不再无限空转
        ctx.identity_mismatched = true;
        let next_mc = ctx.req.identity_mismatch_count.saturating_add(1);
        let since_mc = if ctx.req.identity_mismatch_since > 0 { ctx.req.identity_mismatch_since } else { now_ms };
        ctx.req.identity_mismatch_count = next_mc;
        ctx.req.identity_mismatch_since = since_mc;
        let reached_limit = next_mc >= 2 || (now_ms - since_mc) >= 12 * 3600 * 1000;
        let mut wa = Map::new();
        let mut rems = Vec::new();
        ctx.patch("identityMismatchCount", json!(next_mc));
        ctx.patch("identityMismatchSince", json!(since_mc));
        wa.insert("identityMismatchCount".to_string(), json!(next_mc));
        wa.insert("identityMismatchSince".to_string(), json!(since_mc));
        if !nrt.is_empty() {
            ctx.patch("webRefreshQuarantined", json!(nrt));
            wa.insert("webRefreshQuarantined".to_string(), json!(nrt));
        }
        // R05: full quarantine record (access token + sid/cookies too)
        let qv2 = quarantine_value("sub2", now_ms, at, nrt, "", &q_sc2);
        ctx.patch("identityQuarantine", qv2.clone());
        wa.insert("identityQuarantine".to_string(), qv2);
        if reached_limit {
            ctx.manual_relogin_required = true;
            ctx.req.web_refresh_manual_required = true;
            ctx.req.web_refresh_pending.clear();
            ctx.skip_reason = "identity_mismatch_manual".to_string();
            ctx.patch("webRefreshManualRequired", json!(true));
            wa.insert("webRefreshManualRequired".to_string(), json!(true));
            for rk in ["webRefreshPending", "webRefreshPendingAt", "webRefreshPendingReason"] {
                ctx.remove_cred(rk);
                rems.push(rk.to_string());
            }
            ctx.diag("bg-ref", &api, code, "令牌刷新持续身份不符已达上限，已停止自动续期并转人工重登");
        } else if !nrt.is_empty() {
            ctx.req.web_refresh_pending = nrt.to_string();
            ctx.patch("webRefreshPending", json!(nrt));
            ctx.patch("webRefreshPendingAt", json!(now_ms));
            ctx.patch("webRefreshPendingReason", json!("identity_mismatch"));
            wa.insert("webRefreshPending".to_string(), json!(nrt));
            wa.insert("webRefreshPendingAt".to_string(), json!(now_ms));
            wa.insert("webRefreshPendingReason".to_string(), json!("identity_mismatch"));
            ctx.diag("bg-ref", &api, code, "令牌刷新身份不符，已隔离待核令牌并停止重放旧 refresh_token");
        }
        if !ctx.req.web_refresh.is_empty() {
            ctx.req.web_refresh.clear();
            ctx.remove_cred("webRefresh");
            rems.push("webRefresh".to_string());
        }
        let _ = ctx.persist_write_ahead(wa, rems);
        return false;
    }
    // P0-4: 刷新成功立即 write-ahead 持久化新令牌对（即使 access_token 为空但新 rt 非空也必须立即落盘）
    let mut wa = Map::new();
    let mut wa_rems = Vec::new();
    if !nrt.is_empty() {
        ctx.req.web_refresh = nrt.to_string();
        ctx.patch("webRefresh", json!(nrt));
        wa.insert("webRefresh".to_string(), json!(nrt));
    }
    if using_pending && nrt.is_empty() && !at.is_empty() && !ctx.req.web_refresh_pending.is_empty() {
        // 服务端未轮换：待核 rt 即现行 rt，回填 webRefresh 防令牌丢失
        let keep = ctx.req.web_refresh_pending.clone();
        ctx.req.web_refresh = keep.clone();
        ctx.patch("webRefresh", json!(keep));
        wa.insert("webRefresh".to_string(), json!(keep));
    }
    if using_pending && (!nrt.is_empty() || !at.is_empty()) {
        ctx.req.web_refresh_pending.clear();
        ctx.remove_cred("webRefreshPending");
        ctx.remove_cred("webRefreshPendingAt");
        ctx.remove_cred("webRefreshPendingReason");
        wa_rems.push("webRefreshPending".to_string());
        wa_rems.push("webRefreshPendingAt".to_string());
        wa_rems.push("webRefreshPendingReason".to_string());
    }
    if at.is_empty() {
        if !wa.is_empty() || !wa_rems.is_empty() {
            wa.insert("sessionAt".to_string(), json!(now_ms));
            ctx.patch("sessionAt", json!(now_ms));
            let _ = ctx.persist_write_ahead(wa, wa_rems);
        }
        ctx.flush_set_cookies_write_ahead();
        return false;
    }
    // P2: sub2 消费 expires_in / access_expires_at 写出 webTokenExp，支持主动续期
    let tok_exp_ms = expiry_ms_from(d, now_ms); // R07 aliases
    ctx.req.web_token = at.to_string();
    ctx.req.sub2_refresh_fail_count = 0;
    ctx.req.identity_mismatch_count = 0;
    ctx.req.identity_mismatch_since = 0;
    ctx.req.web_refresh_manual_required = false;
    ctx.patch("webToken", json!(at));
    ctx.patch("sessionAt", json!(now_ms));
    ctx.req.sub2_refresh_fail_at = 0;
    ctx.req.sub2_no_refresh = false;
    ctx.req.sub2_no_refresh_at = 0;
    for rk in ["sub2RefreshFailCount", "sub2RefreshFailAt", "identityMismatchCount", "identityMismatchSince", "webRefreshManualRequired", "sub2NoRefresh", "sub2NoRefreshAt"] {
        ctx.remove_cred(rk);
        wa_rems.push(rk.to_string());
    }
    wa.insert("webToken".to_string(), json!(at));
    wa.insert("sessionAt".to_string(), json!(now_ms));
    if tok_exp_ms > 0 {
        ctx.req.web_token_exp = tok_exp_ms;
        ctx.patch("webTokenExp", json!(tok_exp_ms));
        wa.insert("webTokenExp".to_string(), json!(tok_exp_ms));
    }
    // P0-4: 落盘回调失败立即中止后续操作，绝不继续使用未持久化成功的轮换令牌
    let new_sc2: Vec<(String, String)> = ctx.set_cookies.iter().skip(sc_before_s2).cloned().collect();
    if !ctx.persist_write_ahead_ex(wa, wa_rems, &new_sc2) {
        return false;
    }
    ctx.set_cookies_persisted_upto = ctx.set_cookies.len();
    true
}

/// Structured message text only (message/msg/detail/error.* fields of a JSON
/// body). Arbitrary body substrings (HTML, docs, WAF pages) yield "".
fn structured_msg(txt: &str) -> String {
    let j: Value = match serde_json::from_str(txt.trim()) { Ok(v) => v, Err(_) => return String::new() };
    let mut parts: Vec<&str> = Vec::new();
    for k in ["message", "msg", "detail"] {
        if let Some(s) = j.get(k).and_then(|v| v.as_str()) { parts.push(s); }
    }
    if let Some(e) = j.get("error") {
        if let Some(s) = e.as_str() { parts.push(s); }
        for k in ["message", "msg", "code", "type"] {
            if let Some(s) = e.get(k).and_then(|v| v.as_str()) { parts.push(s); }
        }
    }
    if let Some(d) = j.get("detail") {
        for k in ["message", "msg", "code", "type"] {
            if let Some(s) = d.get(k).and_then(|v| v.as_str()) { parts.push(s); }
        }
    }
    parts.join(" ")
}

/// 前台 accountBannedSemantics 同口径（web 03-adapters-refresh.js:408）：
/// 状态只认 0/200/400/401/403；文本取 error.code/type/message + 顶层
/// code/message/msg（无则原文前 300 字）；密码错误复合句排除；
/// 中文 用户/账号/账户 + ≤4 字 + (已|被)? + 封禁类词，或封禁理由；
/// 英文 user/account + (is|has been)? + banned/disabled/suspended/blocked。
fn extract_reject_text(txt: &str) -> String {
    let mut t = String::new();
    if let Ok(j) = serde_json::from_str::<Value>(txt.trim()) {
        let mut parts: Vec<&str> = Vec::new();
        if let Some(e) = j.get("error").filter(|v| v.is_object()) {
            for k in ["code", "type", "message"] {
                if let Some(v) = e.get(k).and_then(|x| x.as_str()) { parts.push(v); }
            }
        }
        for k in ["code", "message", "msg"] {
            if let Some(v) = j.get(k).and_then(|x| x.as_str()) { parts.push(v); }
        }
        t = parts.join(" ");
    }
    if t.is_empty() {
        t = txt.chars().take(300).collect();
    }
    t.to_ascii_lowercase()
}

fn account_banned_semantics(status: u16, txt: &str) -> bool {
    if status != 0 && !matches!(status, 200 | 400 | 401 | 403) { return false; }
    let t = extract_reject_text(txt);
    if ["username or password", "password is incorrect", "invalid credentials",
        "wrong password", "用户名或密码", "账号或密码", "密码错误", "密码不正确"]
        .iter().any(|p| t.contains(p)) {
        return false;
    }
    if t.contains("封禁理由") { return true; }
    // 中文：主体 + .{0,4} + (已|被)? + 关键词
    let subjects: [(&str, &[&str]); 3] = [
        ("用户", &["封禁", "禁用", "拉黑", "冻结", "注销", "停用"]),
        ("账号", &["封禁", "禁用", "冻结", "注销", "停用"]),
        ("账户", &["封禁", "禁用", "冻结", "停用"]),
    ];
    for (subj, kws) in subjects {
        let mut start = 0usize;
        while let Some(pos) = t[start..].find(subj) {
            let rest = &t[start + pos + subj.len()..];
            let rest_chars: Vec<(usize, char)> = rest.char_indices().collect();
            for gap in 0..=4usize {
                if gap > rest_chars.len() { break; }
                if rest_chars[..gap].iter().any(|(_, c)| *c == '\n') { continue; }
                let at = if gap < rest_chars.len() { rest_chars[gap].0 } else { rest.len() };
                let tail = &rest[at..];
                if kws.iter().any(|k| tail.starts_with(k)) { return true; }
                if tail.starts_with('已') || tail.starts_with('被') {
                    let tail2 = &tail['已'.len_utf8()..];
                    if kws.iter().any(|k| tail2.starts_with(k)) { return true; }
                }
            }
            start += pos + subj.len();
        }
    }
    // 英文：user/account [_ ]? (is [_ ]? | has [_ ]? been [_ ]?)? 关键词
    for subj in ["user", "account"] {
        let mut start = 0usize;
        while let Some(pos) = t[start..].find(subj) {
            let rest = &t[start + pos + subj.len()..];
            fn strip_sep<'a>(x: &'a str) -> &'a str { x.strip_prefix('_').or_else(|| x.strip_prefix(' ')).unwrap_or(x) }
            let mut tails: Vec<&str> = vec![strip_sep(rest)];
            let r1 = strip_sep(rest);
            if let Some(x) = r1.strip_prefix("is") { tails.push(strip_sep(x)); }
            if let Some(x) = r1.strip_prefix("has") {
                let x = strip_sep(x);
                if let Some(y) = x.strip_prefix("been") { tails.push(strip_sep(y)); }
            }
            if tails.iter().any(|tail| ["banned", "disabled", "suspended", "blocked"]
                .iter().any(|k| tail.starts_with(k))) {
                return true;
            }
            start += pos + subj.len();
        }
    }
    false
}

fn extract_ban_reason(txt: &str) -> String {
    let mut raw = String::new();
    if let Ok(j) = serde_json::from_str::<Value>(txt.trim()) {
        raw = j.get("error").and_then(|e| e.get("message")).and_then(|v| v.as_str())
            .or_else(|| j.get("ban_reason").and_then(|v| v.as_str()))
            .or_else(|| j.get("banReason").and_then(|v| v.as_str()))
            .or_else(|| j.get("message").and_then(|v| v.as_str()))
            .or_else(|| j.get("msg").and_then(|v| v.as_str()))
            .unwrap_or("").to_string();
    }
    if raw.is_empty() { raw = txt.chars().take(240).collect(); }
    let raw = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    for key in ["封禁理由", "封禁原因", "禁用原因", "原因", "reason"] {
        if let Some(pos) = raw.to_ascii_lowercase().find(key) {
            let tail = raw[pos + key.len()..].trim_start();
            if let Some(v) = tail.strip_prefix(':').or_else(|| tail.strip_prefix('：')) {
                let v = v.trim();
                let end = v.find(['\n', '。', '!', '！', ';', '；']).unwrap_or(v.len());
                let reason: String = v[..end].chars().take(80).collect();
                if reason.chars().count() >= 2 { return reason.trim().to_string(); }
            }
        }
    }
    raw.chars().take(90).collect::<String>().trim().to_string()
}

fn is_auth_dead_403(txt: &str) -> bool {
    // R47: structured message only; bare 失效/expired/unauth substrings in an
    // arbitrary (often HTML/WAF) body never prove the session is dead.
    // "unauthorized_client" is a client rejection, not a dead session.
    let msg = structured_msg(txt);
    let low = msg.to_ascii_lowercase();
    msg.contains("未登录") || msg.contains("登录失效") || msg.contains("重新登录")
        || low.contains("unauthenticated") || low.contains("not logged in") || low.contains("login required")
        || low.contains("invalid token") || low.contains("token expired") || low.contains("session expired")
        || (low.contains("unauthorized") && !low.contains("client"))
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

/// Structured today-checked evidence in a JSON body (top/data/stats/checkin),
/// any family. Conflicting true/false or a failed envelope proves nothing.
fn checked_in_hint_from(txt: &str) -> bool {
    let j: Value = match serde_json::from_str(txt.trim()) { Ok(v) => v, Err(_) => return false };
    if envelope_failed(&j) { return false; }
    let mut objs: Vec<&Value> = vec![&j];
    if let Some(d) = j.get("data").filter(|v| v.is_object()) {
        objs.push(d);
        if let Some(s) = d.get("stats").filter(|v| v.is_object()) { objs.push(s); }
        if let Some(c) = d.get("checkin").filter(|v| v.is_object()) { objs.push(c); }
    }
    if let Some(s) = j.get("stats").filter(|v| v.is_object()) { objs.push(s); }
    let (mut t, mut f) = (false, false);
    for o in objs {
        for k in ["checked_in_today", "checkin_today", "today_checked", "claimed_today", "signed_today"] {
            match o.get(k).and_then(|v| v.as_bool()) {
                Some(true) => t = true,
                Some(false) => f = true,
                None => {}
            }
        }
    }
    t && !f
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
        let now_s2 = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0);
        if ctx.req.web_token_exp > 0 && now_s2 + 180_000 >= ctx.req.web_token_exp
            && (!ctx.req.web_refresh.is_empty() || !ctx.req.web_refresh_pending.is_empty()) {
            let _ = refresh_sub2_token(ctx).await;
            if ctx.persist_failed { out.net_error = true; return out; }
        }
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
        if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { out.expired = true; return out; }
        if code == 403 { out.net_error = true; return out; }
        if (200..300).contains(&code) {
            out.checked_in_hint = checked_in_hint_from(&txt);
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
                            if !auth {
                                ctx.diag("bg-ref", &site, a_code, "generic 无刷新端点且未登录，需手动重新登录");
                                out.status = a_code; out.expired = true; return out;
                            }
                            let (p_code, p_txt, _d2, _e2) = ctx.http(&format!("{}/api/user/profile", site), "GET", hd, None).await;
                            out.status = p_code;
                            if (200..300).contains(&p_code) {
                                if let Ok(pj) = serde_json::from_str::<Value>(&p_txt) {
                                    if let Some(b) = extract_generic_points_val(&pj) {
                                        out.balance = Some(b);
                                    }
                                }
                            }
                            return out;
                        }
                    }
                }
                if a_code == 401 || (a_code == 403 && is_auth_dead_403(&a_txt)) { out.status = a_code; out.expired = true; return out; }
                if a_code == 403 { out.status = a_code; out.net_error = true; return out; }
            }
        }
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/profile", site), "GET", hd, None).await;
        out.status = code;
        if !err.is_empty() || code == 0 { out.net_error = true; return out; }
        if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
        if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { out.expired = true; return out; }
        if code == 403 { out.net_error = true; return out; }
        if code >= 500 || !(200..300).contains(&code) { out.net_error = true; }
        if (200..300).contains(&code) {
            out.checked_in_hint = checked_in_hint_from(&txt);
            if let Some(b) = snap_balance("generic", &txt, qpu) { out.balance = Some(b); return out; }
            if let Ok(pj) = serde_json::from_str::<Value>(&txt) {
                out.balance = extract_generic_points_val(&pj);
            }
        }
        return out;
    }
    if fam == "voapi" {
        if ctx.req.web_token.is_empty() && ctx.req.cookie.trim().is_empty() {
            // R21: no invented refresh endpoint; explicit reasonCode for UI.
            ctx.reason_code = "voapi_no_refresh_endpoint".to_string();
            ctx.diag("bg-ref", &site, 401, "voapi 无刷新端点且无令牌/会话，需手动重新登录");
            out.expired = true; out.status = 401; return out;
        }
        let mut hd = ctx.base_headers();
        if !ctx.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        }
        let (code, txt, _d, err) = ctx.http(&format!("{}/api/user/info", site), "GET", hd, None).await;
        out.status = code;
        if !err.is_empty() || code == 0 { out.net_error = true; return out; }
        if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
        if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { out.expired = true; return out; }
        if code == 403 { out.net_error = true; return out; }
        if (200..300).contains(&code) {
            if let Ok(j) = serde_json::from_str::<Value>(&txt) {
                if j.get("code").and_then(|c| c.as_i64()) == Some(2) { out.expired = true; return out; }
            }
            out.checked_in_hint = checked_in_hint_from(&txt);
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
    // newapi (P2: 主动刷新临期 webAccessExp；api_token 模式不双发过期 Cookie 防毒化，且 api_token 401/403 时若仍有会话 Cookie 允许降级走 cookie 刷新)
    let using_api_tok = !ctx.req.api_token.is_empty() && !ctx.req.user_id.is_empty();
    let now_na = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    if !using_api_tok && ctx.req.web_access_exp > 0 && now_na + 60_000 >= ctx.req.web_access_exp {
        let _ = refresh_newapi_token(ctx).await;
        if ctx.persist_failed { out.net_error = true; return out; }
    }
    let mut hd = ctx.base_headers();
    if using_api_tok {
        hd.retain(|k, _| !k.eq_ignore_ascii_case("cookie"));
        hd.insert("Authorization".to_string(), ctx.req.api_token.clone());
    } else if !ctx.req.web_access_token.is_empty() {
        hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_access_token));
    }
    if !ctx.req.user_id.is_empty() {
        hd.insert("New-Api-User".to_string(), ctx.req.user_id.clone());
        if ctx.req.veloera { hd.insert("Veloera-User".to_string(), ctx.req.user_id.clone()); }
    }
    let url = format!("{}/api/user/self", site);
    let (mut code, mut txt, _d, mut err) = ctx.http(&url, "GET", hd.clone(), None).await;
    if err.is_empty() && (code == 401 || code == 403) && !is_waf_shielded_java(code, &txt) {
        let can_cookie_refresh = !using_api_tok || !ctx.req.cookie.trim().is_empty() || !ctx.req.web_sid.is_empty();
        let refreshed = if can_cookie_refresh { refresh_newapi_token(ctx).await } else { false };
        let fallback_web = !refreshed && using_api_tok
            && (!ctx.req.cookie.trim().is_empty() || !ctx.req.web_access_token.is_empty() || !ctx.req.web_token.is_empty());
        if refreshed || fallback_web {
            let hd2 = ctx.web_session_headers();
            let r = ctx.http(&url, "GET", hd2, None).await;
            code = r.0; txt = r.1; err = r.3;
        }
    }
    out.status = code;
    if !err.is_empty() || code == 0 { out.net_error = true; return out; }
    if is_waf_shielded_java(code, &txt) { out.waf_blocked = true; return out; }
    if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { out.expired = true; return out; }
        if code == 403 { out.net_error = true; return out; }
    if (200..300).contains(&code) {
        if let Ok(j) = serde_json::from_str::<Value>(&txt) {
            if j.get("success").and_then(|v| v.as_bool()) == Some(false) {
                if is_auth_dead_403(&txt) {
                    out.expired = true;
                } else {
                    out.net_error = true;
                }
                return out;
            }
            out.checked_in_hint = checked_in_hint_from(&txt);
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
    if ctx.banned { return "banned".to_string(); }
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
    else { uas.push(crate::protocol::OPENAI_JS_UA.to_string()); }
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
        for (k, v) in refresh_custom_headers(ctx) { hd.insert(k, v); } // R46-style: no auth poison
        let (c, t, _d, e) = ctx.http(&url, "GET", hd, None).await;
        code = c; txt = t; last_err = e;
        if is_waf_shielded_java(code, &txt) { return "waf".to_string(); }
        if (200..300).contains(&code) { return "ok".to_string(); }
        let low = txt.to_ascii_lowercase();
        // Client-rejection words anywhere only trigger a UA retry (harmless);
        // key-dead verdict requires structured message semantics.
        let is_client_rej = low.contains("client_not_allowed") || low.contains("unauthorized_client")
            || low.contains("user-agent") || low.contains("user_agent")
            || txt.contains("客户端") || txt.contains("仅支持");
        let sm = structured_msg(&txt);
        let sm_low = sm.to_ascii_lowercase();
        let is_key_dead = (sm_low.contains("invalid") && (sm_low.contains("key") || sm_low.contains("token")))
            || sm_low.contains("disabled") || sm_low.contains("revoked")
            || sm.contains("无效") || sm.contains("禁用") || sm.contains("令牌");
        // P2: 403 不再无条件连打四 UA，仅当响应含明确客户端/UA 限制语义才切换下一 UA
        if (code == 401 || code == 403) && !is_key_dead && is_client_rej { continue; }
        break;
    }
    if code == 401 || code == 403 {
        let sm = structured_msg(&txt);
        let low = sm.to_ascii_lowercase();
        if (low.contains("invalid") && (low.contains("key") || low.contains("token")))
            || low.contains("disabled") || low.contains("revoked")
            || sm.contains("无效") || sm.contains("禁用") || sm.contains("令牌") {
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
    // Proto parity (protocol::is_envelope_error): code 0 and code 200 are
    // both success envelopes; anything else numeric is a failure envelope.
    if j.get("success").and_then(|v| v.as_bool()) == Some(false) { return true; }
    if let Some(c) = j.get("code").and_then(|v| v.as_i64()) { if c != 0 && c != 200 { return true; } }
    false
}
/// Content-Type inference for a ckApi template whose learned ct was cleared:
/// never blindly send form-shaped bodies as JSON.
fn infer_content_type(body: &str) -> &'static str {
    let t = body.trim();
    if t.is_empty() { return "application/json"; }
    if (t.starts_with('{') || t.starts_with('['))
        && serde_json::from_str::<Value>(t).is_ok() {
        return "application/json";
    }
    if t.starts_with('<') { return "application/xml"; }
    let is_form = t.split('&').all(|seg| {
        let seg = seg.trim();
        match seg.find('=') {
            Some(eq) if eq > 0 => seg[..eq].chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '[' | ']')),
            _ => false,
        }
    });
    if is_form { return "application/x-www-form-urlencoded"; }
    "text/plain"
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
    if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { return "unauth"; }
    if code == 403 { return "unknown"; }
    if !(200..300).contains(&code) { return "unknown"; }
    let j: Value = match serde_json::from_str(&txt) { Ok(v) => v, Err(_) => return "unknown" };
    if envelope_failed(&j) { return "unknown"; }
    // Shape-tolerant: data may be null/non-object while today fields sit at
    // the top level (or in stats/checkin sub-objects of either level).
    let mut objs: Vec<&Value> = vec![&j];
    if let Some(d) = j.get("data").filter(|v| v.is_object()) { objs.push(d); }
    for parent in [&j, j.get("data").unwrap_or(&j)] {
        if let Some(s) = parent.get("stats").filter(|v| v.is_object()) { objs.push(s); }
        if let Some(c) = parent.get("checkin").filter(|v| v.is_object()) { objs.push(c); }
    }
    let today_keys = ["checked_in_today", "checkin_today", "today_checked", "claimed_today", "signed_today"];
    let (mut today_true, mut today_false) = (false, false);
    for o in &objs {
        for k in today_keys {
            match o.get(k).and_then(|v| v.as_bool()) {
                Some(true) => today_true = true,
                Some(false) => today_false = true,
                None => {}
            }
        }
    }
    if today_true && today_false { return "unknown"; } // conflicting evidence: fail closed
    if today_true { return "checked"; }
    let enabled_false = objs.iter()
        .any(|o| o.get("enabled").and_then(|v| v.as_bool()) == Some(false));
    if enabled_false { return "disabled"; }
    if today_false { return "unchecked"; }
    let can_vals: Vec<bool> = objs.iter()
        .filter_map(|o| o.get("can_check_in").and_then(|v| v.as_bool())).collect();
    if can_vals.iter().any(|b| *b) && can_vals.iter().any(|b| !*b) { return "unknown"; }
    if can_vals.iter().any(|b| *b) { return "unchecked_weak"; }
    if can_vals.iter().any(|b| !*b) { return "blocked"; }
    "unknown"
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
    let tz_off = ctx.req.tz_offset_ms;
    let fam_scan = fam.clone();
    let scan = move |v: &Value| -> Option<&'static str> {
        if v.get("success").and_then(|b| b.as_bool()) == Some(false) { return None; }
        if let Some(c) = v.get("code").and_then(|c| c.as_i64()) {
            // code:200 success envelope (proto parity); voapi code:1 tolerated.
            if c != 0 && c != 200 && !(fam_scan == "voapi" && c == 1) { return None; }
        }
        let mut objs: Vec<&Value> = vec![v];
        if let Some(d) = v.get("data") { objs.push(d); }
        if let Some(st) = v.get("data").and_then(|d| d.get("stats")) { objs.push(st); }
        if let Some(ck) = v.get("data").and_then(|d| d.get("checkin")) { objs.push(ck); }
        let (mut today_true, mut today_false) = (false, false);
        let (mut bare_true, mut bare_false) = (false, false);
        let mut can_check: Option<bool> = None;
        let mut can_conflict = false;
        for o in &objs {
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
                Some(b) => {
                    if let Some(prev) = can_check { if prev != b { can_conflict = true; } }
                    can_check = Some(b);
                }
                None => {}
            }
        }
        // P1-6 & P2: 严格区分强今日语义与弱裸字段；无今日字段且无今日日期语境时，孤立 bare_true 不误判已签
        let has_today_date = {
            let today_d = format_day_from_ms(
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0),
                tz_off, 0
            );
            objs.iter().any(|o| {
                ["last_checkin_date", "last_check_in_date", "checkin_date", "check_in_date"].iter().any(|dk| {
                    o.get(*dk).and_then(|x| x.as_str()).map(|s| s.starts_with(&today_d)).unwrap_or(false)
                })
            })
        };
        if today_true && today_false { return Some("unknown"); }
        if can_conflict && !today_true && !today_false { return Some("unknown"); }
        if today_true { return Some("already"); }
        if objs.iter().any(|o| o.get("enabled").and_then(|b| b.as_bool()) == Some(false)) {
            return Some("site_disabled");
        }
        if today_false { return Some("unchecked_strong"); }
        if can_check == Some(false) && !(bare_true && has_today_date) { return Some("blocked"); }
        if bare_true && has_today_date { return Some("already"); }
        if bare_true && !has_today_date { return Some("unknown"); }
        if bare_false || can_check == Some(true) { return Some("unchecked"); }
        None
    };
    if fam == "sub2" {
        let mut saw_absent = false;
        let mut saw_site_disabled = false;
        let mut saw_blocked = false;
        let mut saw_unauth = false;
        let mut probes: Vec<(&str, &str)> = vec![
            (api.as_str(), "/api/v1/user/checkin/status"),
            (api.as_str(), "/api/v1/user/checkin"),
            (api.as_str(), "/api/checkin/status"),
        ];
        if !site.is_empty() && site != api { probes.push((site.as_str(), "/api/checkin/status")); }
        for (base_orig, path) in probes {
            let (code, txt, _d, err) = ctx.http(&format!("{}{}", base_orig, path), "GET", hd.clone(), None).await;
            if !err.is_empty() || code == 0 { continue; }
            if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { saw_unauth = true; continue; }
            if code == 403 { continue; }
            if code == 404 || code == 405 { saw_absent = true; continue; }
            if (200..300).contains(&code) {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    match scan(&v) {
                        Some("already") => return "already",
                        Some("unchecked_strong") => return "unchecked_strong",
                        Some("unchecked") => return "unchecked",
                        Some("site_disabled") => { saw_site_disabled = true; continue; }
                        Some("blocked") => { saw_blocked = true; continue; }
                        _ => continue,
                    }
                }
            }
        }
        if saw_site_disabled { return "site_disabled"; }
        if saw_blocked { return "blocked"; }
        if saw_unauth && !saw_absent { return "unauth"; }
        if saw_absent { return "absent"; }
        return if saw_unauth { "unauth" } else { "unknown" };
    }
    if fam == "voapi" {
        let mut saw_absent = false;
        for ep in ["/api/check_in/stats", "/api/user/info"] {
            let (code, txt, _d, err) = ctx.http(&format!("{}{}", site, ep), "GET", hd.clone(), None).await;
            if !err.is_empty() || code == 0 { return "unknown"; }
            if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { return "unauth"; }
            if code == 403 { continue; }
            if code == 404 || code == 405 { saw_absent = true; continue; }
            if (200..300).contains(&code) {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    match scan(&v) {
                        Some("already") => return "already",
                        Some("unchecked_strong") => return "unchecked_strong",
                        Some("unchecked") => return "unchecked",
                        Some("site_disabled") => return "site_disabled",
                        Some("blocked") => return "blocked",
                        _ => { saw_absent = true; continue; }
                    }
                }
                return "unknown";
            }
            return "unknown";
        }
        return if saw_absent { "absent" } else { "unknown" };
    }
    if ctx.req.veloera {
        let mut saw_404 = false;
        for ep in ["/api/user/check_in_status", "/api/user/check_in"] {
            let (code, txt, _d, err) = ctx.http(&format!("{}{}", site, ep), "GET", hd.clone(), None).await;
            if !err.is_empty() || code == 0 { return "unknown"; }
            if code == 401 || (code == 403 && is_auth_dead_403(&txt)) { return "unauth"; }
            if code == 403 { return "unknown"; }
            if code == 404 || code == 405 { saw_404 = true; continue; }
            if (200..300).contains(&code) {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    match scan(&v) {
                        Some("already") => return "already",
                        Some("unchecked_strong") => return "unchecked_strong",
                        Some("unchecked") => return "unchecked",
                        Some("site_disabled") => return "site_disabled",
                        Some("blocked") => return "blocked",
                        _ => return "absent",
                    }
                }
                return "unknown";
            }
            return "unknown";
        }
        return if saw_404 { "absent" } else { "unknown" };
    }
    if fam == "newapi" {
        let url = format!("{}/api/user/checkin", site);
        return match newapi_checkin_status(ctx, &url, hd).await {
            "checked" => "already",
            "unchecked" => "unchecked_strong",
            "unchecked_weak" => "unchecked",
            "disabled" => "site_disabled",
            other => other,
        };
    }
    "absent"
}

fn explicit_not_accepted(code: u16, txt: &str) -> bool {
    // R10 aligned with JS ckIsExplicitlyUnaccepted: structured route-not-found
    // only (status_code/statusCode/detail.code/error.code variants);
    // success:false+code:0 alone is NOT proof the POST was unaccepted.
    if code != 404 && code != 405 { return false; }
    let t = txt.trim();
    if t == "404 page not found" || t.starts_with("Cannot POST ") || t.starts_with("Cannot GET ") {
        return true;
    }
    let j: Value = match serde_json::from_str(t) { Ok(v) => v, Err(_) => return false };
    if j.get("success").and_then(|v| v.as_bool()) == Some(true) { return false; }
    if j.get("code").and_then(|v| v.as_i64()) == Some(0) { return false; }
    let has_reward = ["checked_in_today","checked_in","reward","quota_awarded","amount"].iter()
        .any(|k| j.get(*k).is_some() || j.get("data").and_then(|d| d.get(*k)).is_some());
    if has_reward { return false; }
    if let Some(d) = j.get("data") {
        if d.is_object() && !d.as_object().map(|o| o.is_empty()).unwrap_or(false) { return false; }
    }
    let code_str = |v: Option<&Value>| -> String {
        match v {
            Some(Value::String(x)) => x.trim().to_ascii_lowercase(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        }
    };
    let err_obj = j.get("error").filter(|e| e.is_object());
    let detail_obj = j.get("detail").filter(|e| e.is_object());
    let mut candidates = vec![
        code_str(err_obj.and_then(|e| e.get("code"))),
        code_str(err_obj.and_then(|e| e.get("type"))),
        code_str(detail_obj.and_then(|e| e.get("code"))),
        code_str(detail_obj.and_then(|e| e.get("type"))),
        code_str(j.get("code")), code_str(j.get("statusCode")),
        code_str(j.get("status_code")), code_str(j.get("status")),
    ];
    if let Some(e) = j.get("error").and_then(|e| e.as_str()) { candidates.push(e.trim().to_ascii_lowercase()); }
    let want = if code == 404 { "404" } else { "405" };
    if candidates.iter().any(|c| c == want
        || matches!(c.as_str(), "not_found" | "route_not_found" | "endpoint_not_found" | "method_not_allowed")) {
        return true;
    }
    // success:false + explicit numeric status variant == HTTP code
    if j.get("success").and_then(|v| v.as_bool()) == Some(false) {
        let n = ["status", "status_code", "statusCode", "code"].iter()
            .find_map(|k| j.get(*k).and_then(|v| v.as_i64()
                .or_else(|| v.as_str().and_then(|x| x.trim().parse::<i64>().ok()))));
        if n == Some(code as i64) { return true; }
    }
    false
}

async fn try_checkin(ctx: &mut BgCtx) -> String {
    if ctx.banned { return "banned".to_string(); }
    if let Some(reason) = ctx.cancel_or_deadline_reason() {
        ctx.skip_reason = reason.to_string();
        ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "后台签到已超时/取消，停止提交");
        return "retry".to_string();
    }
    if ctx.site_orig.is_empty() && ctx.api_orig.is_empty() {
        ctx.skip_reason = "missing_origin".to_string();
        return "manual".to_string();
    }
    let has_ck_api = ctx.req.ck_api.as_ref().map(|c| !c.url.trim().is_empty()).unwrap_or(false)
        || !ctx.req.ck_api_url.trim().is_empty();
    let fam = ctx.fam.clone();
    let is_std_api_fam = fam == "newapi" || fam == "sub2" || fam == "voapi"
        || (fam == "generic" && ctx.req.gen_style == "chatgpt2api");
    // Page+API order unified with foreground: configured page goes
    // page-first in the background too (off-screen executor), with or
    // without needVisible; the API only degrades after the page exec
    // explicitly did not submit (Java re-runs with ckSuppressPageExec).
    // Sole exception: explicit user config ckApiFirst.
    if !ctx.is_visit() && !ctx.req.ck_suppress_page_exec && ctx.has_page_cfg()
        && (has_ck_api || is_std_api_fam) && ctx.req.ck_api_first {
        ctx.bg_page_api_order = "api_first_user_config".to_string();
        ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0,
            "后台页+接口：用户显式配置接口优先，本轮先直调接口；明确未受理时回落页面");
    }
    if !ctx.is_visit() && !ctx.req.ck_suppress_page_exec && !ctx.req.ck_api_first
        && (ctx.has_page_cfg()
            || (ctx.req.ck_need_visible && !has_ck_api && !is_std_api_fam)) {
        // R52/J-37: page mode -> Java background off-screen executor task;
        // pending stays set until Java merges a verified page-exec result.
        ctx.skip_reason = "page_mode_foreground_required".to_string();
        ctx.reason_code = "page_mode_foreground_required".to_string();
        ctx.page_pending = true;
        ctx.checkin_method = if ctx.req.ck_need_visible { "fg_visible_verify".to_string() }
            else if !has_ck_api && !is_std_api_fam { "fg_page_only".to_string() }
            else { "fg_page_first".to_string() };
        ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "页面签到交后台离屏执行器真执行（页+接口页面优先，与前台一致），明确未提交才降级接口");
        return "manual".to_string();
    }
    let site = ctx.eff_orig();
    let api = if ctx.api_orig.is_empty() { site.clone() } else { ctx.api_orig.clone() };

    if ctx.is_visit() && ctx.req.ck_submitted_unconfirmed {
        ctx.ck_ambiguous_manual = true;
        ctx.skip_reason = "ambiguous_guard_active".to_string();
        ctx.diag("bg-ck", &site, 0, "已有未确认提交守卫，访问型签到不重复访问领取");
        return "manual".to_string();
    }
    'visit_block: {
    if ctx.is_visit() && !site.is_empty() {
        ctx.checkin_method = "visit".to_string();
        let vp = if !ctx.req.ck_page.trim().is_empty() { ctx.req.ck_page.trim().to_string() }
            else if !ctx.req.checkin_path.trim().is_empty() { ctx.req.checkin_path.trim().to_string() }
            else { "/dashboard/overview".to_string() };
        // Same-origin URL parsing: the visit request carries session cookies,
        // so absolute URLs must match site/api origin; protocol-relative and
        // backslash forms are rejected outright.
        if vp.starts_with("//") || vp.starts_with("/\\") {
            ctx.diag("bg-ck", &vp, 0, "已拦截跨源签到页面");
            if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string();
        }
        let vurl = if is_http_or_https_url(&vp) {
            let org = origin_of_url(&vp);
            if org != site && org != api {
                ctx.diag("bg-ck", &vp, 0, "已拦截跨源签到页面");
                if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string();
            }
            vp.clone()
        } else { format!("{}/{}", site, vp.trim_start_matches('/')) };
        // Already-checked recognition is not balance-delta only: structured
        // status fields / explicit page wording also count (below).
        let before = query_balance(ctx).await;
        if before.expired { return "expired".to_string(); }
        if before.checked_in_hint { return "already".to_string(); }
        if before.waf_blocked || before.net_error { if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string(); }
        // auth_headers (not cookie-only): pure-token stations must be able
        // to trigger the visit; http() strips stale cookies for api_token.
        let hd = ctx.auth_headers();
        let (v_code, v_txt, _d, v_err) = ctx.http(&vurl, "GET", hd, None).await;
        if !v_err.is_empty() || v_code == 0 {
            // R11: request may have landed; suspected-claimed, never fall back.
            ctx.ck_ambiguous_manual = true;
            ctx.ck_submitted_now = true;
            ctx.skip_reason = "visit_unconfirmed_ambiguous".to_string();
            ctx.diag("bg-ck", &vurl, v_code, "访问型签到页请求结果不明确，已标待确认，不回落直调接口防双领");
            return "manual".to_string();
        }
        if is_waf_challenge_html(v_code, &v_txt) {
            ctx.diag("bg-ck", &vurl, v_code, "访问型签到页命中人机盾，未确认签到");
            if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string();
        }
        if v_code == 401 || v_code == 403 {
            // R48: 403 page containing "login" is not proof of expiry;
            // secondary-confirm via the identity/balance endpoint.
            let confirm = query_balance(ctx).await;
            if confirm.expired { return "expired".to_string(); }
            if v_code == 401 && is_auth_dead_403(&v_txt) { return "expired".to_string(); }
            ctx.diag("bg-ck", &vurl, v_code, &format!("访问型签到页 HTTP {}，身份复核未判失效，未确认签到", v_code));
            if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string();
        }
        if !(200..400).contains(&v_code) {
            ctx.diag("bg-ck", &vurl, v_code, &format!("访问型签到页请求失败 HTTP {}，未确认签到", v_code));
            if has_ck_api { ctx.diag("bg-ck", &site, 0, "访问型签到失败，回落直调接口"); break 'visit_block; } return "manual".to_string();
        }
        if checked_in_hint_from(&v_txt) || is_already_checked_msg(&v_txt) {
            return "already".to_string();
        }
        let after = query_balance(ctx).await;
        if after.expired { return "expired".to_string(); }
        if after.checked_in_hint { return "already".to_string(); }
        if after.waf_blocked || after.net_error {
            ctx.ck_ambiguous_manual = true; ctx.ck_submitted_now = true;
            ctx.skip_reason = "visit_unconfirmed_ambiguous".to_string();
            ctx.diag("bg-ck", &vurl, v_code, "visit 已访问但余额确认失败，标待确认，不回落防双领");
            return "manual".to_string();
        }
        if let (Some(b), Some(a)) = (before.balance, after.balance) {
            if a > b + 0.0001 {
                // 二次确认上涨持续，防瞬时错账/并发刷新误记
                let confirm = query_balance(ctx).await;
                if let Some(c) = confirm.balance {
                    if c > b + 0.0001 { return "done".to_string(); }
                }
            }
        }
        // Interface status recheck before declaring ambiguity.
        if family_precheck(ctx, &ctx.auth_headers()).await == "already" {
            return "already".to_string();
        }
        // R11: visit page was reached (may have claimed) but growth is
        // unconfirmed -> ambiguous pending, NEVER fall back to ckApi POST.
        ctx.ck_ambiguous_manual = true;
        ctx.ck_submitted_now = true;
        ctx.skip_reason = "visit_unconfirmed_ambiguous".to_string();
        ctx.diag("bg-ck", &vurl, v_code, "visit 已访问未见余额进账确认，标待确认，不回落直调接口防双领");
        return "manual".to_string();
    }
    }

    if fam == "generic" {
        if ctx.req.gen_style != "chatgpt2api" && !has_ck_api && !ctx.req.ck_suppress_page_exec {
            if ctx.has_generic_page_cfg() {
                ctx.skip_reason = "page_mode_foreground_required".to_string();
                ctx.reason_code = "page_mode_foreground_required".to_string();
                ctx.page_pending = true;
                ctx.checkin_method = "fg_page_only".to_string();
                ctx.diag("bg-ck", &site, 0, "页面按钮/前置步骤型签到交后台离屏执行器真执行，失败回落前台");
            } else {
                ctx.skip_reason = "unsupported_bg_generic".to_string();
                ctx.checkin_method = "fg_page_only".to_string();
            }
            return "manual".to_string();
        }
        if ctx.req.gen_style == "chatgpt2api" && !has_ck_api {
        let mut hd = ctx.base_headers();
        if !ctx.req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
        }
        let url = format!("{}/api/user/check-in", site);
        let (s_code, s_txt, _d, s_err) = ctx.http(&url, "GET", hd.clone(), None).await;
        if s_code == 401 { return "expired".to_string(); }
        if s_err.is_empty() && (200..300).contains(&s_code) {
            // Status answered: only explicit checked_in=false (and can_claim != false) may POST;
            // unclear state fails closed (duplicate-submit guard).
            let mut explicit_false = false;
            if let Ok(sj) = serde_json::from_str::<Value>(&s_txt) {
                if !envelope_failed(&sj) {
                    let sd = sj.get("data").filter(|v| v.is_object()).unwrap_or(&sj);
                    if sd.get("checked_in").and_then(|v| v.as_bool()) == Some(true) {
                        return "already".to_string();
                    }
                    if sd.get("can_claim").and_then(|v| v.as_bool()) == Some(false) {
                        ctx.skip_reason = "can_claim_false".to_string();
                        ctx.diag("bg-ck", &url, s_code, "chatgpt2api 返回 can_claim=false，当前不可领");
                        return "manual".to_string();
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
        if ctx.req.ck_submitted_unconfirmed {
            // generic: 仅显式 checked_in=false 可清守卫；404/405 absent 不得绕守卫 POST
            let explicit_false_g = s_err.is_empty() && (200..300).contains(&s_code)
                && serde_json::from_str::<Value>(&s_txt).ok()
                    .map(|sj| {
                        let sd = sj.get("data").filter(|v| v.is_object()).unwrap_or(&sj);
                        sd.get("checked_in").and_then(|v| v.as_bool()) == Some(false)
                    }).unwrap_or(false);
            if explicit_false_g {
                ctx.req.ck_submitted_unconfirmed = false;
                ctx.ck_guard_cleared = true;
            } else {
                ctx.ck_ambiguous_manual = true;
                ctx.skip_reason = "ambiguous_guard_active".to_string();
                return "manual".to_string();
            }
        }
        hd.insert("Content-Type".to_string(), "application/json".to_string());
        let (c_code, c_txt, _d2, c_err) = ctx.http(&url, "POST", hd.clone(), Some("{}".to_string())).await;
        if !c_err.is_empty() || c_code == 0 {
            // abort/取消/网络错：客户端放弃等待不证明服务端未处理，
            // ambiguous 标记传导（守卫+ckAmbiguousManual），绝不降级/重提。
            ctx.ck_ambiguous_manual = true;
            ctx.ck_submitted_now = true;
            ctx.skip_reason = "generic_post_ambiguous".to_string();
            ctx.diag("bg-ck", &url, c_code, "签到 POST 结果不明确（含 abort 取消），已标 ambiguous 防双提");
            return "retry".to_string();
        }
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
        ctx.ck_ambiguous_manual = true;
        ctx.ck_submitted_now = true;
        if c_code >= 500 || c_code == 429 || c_code == 408 || (200..300).contains(&c_code) {
            return "retry".to_string();
        }
        return "manual".to_string();
        }
    }

    fn render_ck_tpl(tpl: &str, ctx: &BgCtx, same_origin: bool) -> String {
        let tok = if same_origin {
            if !ctx.req.web_token.is_empty() { ctx.req.web_token.as_str() }
            else if !ctx.req.web_access_token.is_empty() { ctx.req.web_access_token.as_str() }
            else { ctx.req.api_token.as_str() }
        } else { "" };
        let uid = if same_origin { ctx.req.user_id.as_str() } else { "" };
        let api_key = if same_origin { ctx.req.primary_api_key.as_str() } else { "" };
        let orig = ctx.eff_orig();
        let mut out = String::with_capacity(tpl.len());
        let bytes = tpl.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'$' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                if let Some(end_rel) = tpl[i + 2..].find('}') {
                    let key = tpl[i + 2..i + 2 + end_rel].trim().to_ascii_lowercase();
                    let rep = match key.as_str() {
                        "access_token" | "token" => Some(tok),
                        "user_id" | "uid" => Some(uid),
                        "api_key" => Some(api_key),
                        "origin" => Some(orig.as_str()),
                        _ => None,
                    };
                    if let Some(val) = rep {
                        out.push_str(val);
                        i = i + 2 + end_rel + 1;
                        continue;
                    }
                }
            }
            match tpl[i..].chars().next() {
                Some(ch) => { out.push(ch); i += ch.len_utf8(); }
                None => break,
            }
        }
        out
    }
    fn custom_ok_explicit_path(rule: &str) -> bool {
        let r = rule.trim();
        r.find('=').map(|p| p > 0).unwrap_or(false) && !r.contains('|')
    }
    fn match_custom_ok_rule(rule: &str, j: Option<&Value>, raw: &str) -> Option<bool> {
        let r = rule.trim();
        if r.is_empty() { return None; }
        if let Some(eq_idx) = r.find('=') {
            if eq_idx > 0 && !r.contains('|') {
                if let Some(obj) = j {
                    let want = r[eq_idx + 1..].trim().to_ascii_lowercase();
                    let mut cur = Some(obj);
                    for part in r[..eq_idx].trim().split('.') {
                        cur = cur.and_then(|v| v.get(part));
                    }
                    let got = match cur {
                        Some(Value::String(s)) => Some(s.trim().to_ascii_lowercase()),
                        Some(Value::Bool(b)) => Some(b.to_string()),
                        Some(Value::Number(n)) => Some(n.to_string().to_ascii_lowercase()),
                        _ => None,
                    };
                    return Some(got.as_deref() == Some(want.as_str()));
                }
            }
        }
        let parts: Vec<String> = r.split('|').map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
        if parts.is_empty() { return None; }
        let hay = raw.to_ascii_lowercase();
        Some(parts.iter().any(|tok| hay.contains(tok.as_str())))
    }

    let mut hd = ctx.auth_headers();
    let ck_cfg: Option<CkApiCfg> = match &ctx.req.ck_api {
        Some(c) if !c.url.trim().is_empty() => Some(c.clone()),
        _ if !ctx.req.ck_api_url.trim().is_empty() => Some(CkApiCfg {
            url: ctx.req.ck_api_url.clone(), method: ctx.req.ck_api_method.clone(),
            body: ctx.req.ck_api_body.clone(), ct: String::new(),
            custom: false, headers: BTreeMap::new(), ok_match: String::new(), unknown_fields: BTreeMap::new() }),
        _ => None,
    };
    let mut ck_same_origin = true;
    if ck_cfg.is_some() && !ctx.req.checkin_path.trim().is_empty() {
        ctx.diag("bg-ck", &site, 0, "已配置 ckApi，checkinPath 被忽略"); // R12 明示
    }
    let (mut url, method, mut body): (String, String, Option<String>) = if let Some(cfg) = &ck_cfg {
        let mut raw_u = cfg.url.trim().to_string();
        // Expand ${origin} first so URLs like "${origin}/api/checkin" are not mangled into "https://site/${origin}/..."
        if raw_u.contains("${") {
            let orig_val = ctx.eff_orig();
            if !orig_val.is_empty() {
                raw_u = raw_u
                    .replace("${origin}", &orig_val)
                    .replace("${ORIGIN}", &orig_val);
            }
        }
        if raw_u.starts_with('/') && !site.is_empty() { raw_u = format!("{}{}", site, raw_u); }
        else if !is_http_or_https_url(&raw_u) && !raw_u.contains("://") && !site.is_empty() {
            raw_u = format!("{}{}", site, normalize_checkin_path(&raw_u, &site, &api));
        }
        let prelim_orig = origin_of_url(&raw_u);
        let prelim_same = !prelim_orig.is_empty() && (prelim_orig == site || prelim_orig == api);
        let u = render_ck_tpl(&raw_u, ctx, prelim_same).trim().to_string();
        let rec_orig = origin_of_url(&u);
        let same_orig = !rec_orig.is_empty() && (rec_orig == site || rec_orig == api);
        ck_same_origin = same_orig;
        if !same_orig && !cfg.custom {
            ctx.diag("bg-ck", &u, 0, "已拦截跨源自定义签到接口");
            return "manual".to_string();
        }
        if !same_orig {
            // 跨站手填模板：清空站内会话头与 Cookie，仅发送显式配置的请求头
            hd.clear();
        }
        for (hk, hv) in &cfg.headers {
            let k_clean: String = hk.chars().filter(|c| *c != '\r' && *c != '\n' && *c != ':').collect();
            let k_clean = k_clean.trim().to_string();
            let kl = k_clean.to_ascii_lowercase();
            if k_clean.is_empty() || matches!(kl.as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
                continue;
            }
            hd.retain(|ek, _| !ek.eq_ignore_ascii_case(&k_clean));
            hd.insert(k_clean, render_ck_tpl(hv, ctx, same_orig));
        }
        let m = if cfg.method.trim().is_empty() { "POST".to_string() } else { cfg.method.trim().to_ascii_uppercase() };
        let b = if m == "GET" || cfg.body.is_empty() { None } else { Some(render_ck_tpl(&cfg.body, ctx, same_orig)) };
        if !hd.keys().any(|k| k.eq_ignore_ascii_case("content-type")) {
            if !cfg.ct.trim().is_empty() {
                hd.insert("Content-Type".to_string(), cfg.ct.clone());
            } else if let Some(bd) = &b {
                // Learned ct cleared: infer from body shape, don't send wrong.
                hd.insert("Content-Type".to_string(), infer_content_type(bd).to_string());
            }
        }
        (u, m, b)
    } else {
        let base_p0 = if fam == "sub2" { &api } else { &site };
        // R12: relative path without leading slash is same-origin too.
        let rel_path: String = normalize_checkin_path(&ctx.req.checkin_path, &site, &api);
        if !ctx.req.checkin_path.trim().is_empty() && rel_path.is_empty() {
            ctx.diag("bg-ck", &site, 0, "checkinPath 非同源相对路径，已忽略并使用默认签到路径");
        }
        if !rel_path.is_empty() && rel_path != "/" {
            (format!("{}{}", base_p0, rel_path), "POST".to_string(), None)
        } else if fam == "sub2" {
            (format!("{}/api/v1/user/checkin", api), "POST".to_string(), None)
        } else if fam == "voapi" {
            (format!("{}/api/check_in", site), "POST".to_string(), None)
        } else if ctx.req.veloera {
            (format!("{}/api/user/check_in", site), "POST".to_string(), None)
        } else {
            (format!("{}/api/user/checkin", site), "POST".to_string(), None)
        }
    };
    if let Some(bd) = &body {
        if !hd.keys().any(|k| k.eq_ignore_ascii_case("content-type")) {
            hd.insert("Content-Type".to_string(), infer_content_type(bd).to_string());
        }
    }
    // 签前预检常态化 (anyrouter-check-in BSD-2 state machine): standard
    // New API stations are status-checked before any POST; already-checked
    // skips the POST entirely, unclear status fails closed to foreground.
    // Legacy forks without the status endpoint (404/405) keep direct POST.
    ctx.checkin_method = if ck_cfg.is_some() { "ck_api".to_string() } else { "api".to_string() };
    // 直签（do_refresh=false）也主动续临期令牌，不靠 401 兜底
    {
        let now_pr = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0);
        // R17: rebuild after refresh must re-apply cross-origin stripping
        // and keep ckApi custom headers / Content-Type. Cross-origin ckApi
        // never receives station Cookie/Bearer/New-Api-User/custom auth.
        let saved_hd = hd.clone();
        let mut refreshed_hd: Option<BTreeMap<String, String>> = None;
        let sub2_eff_exp = if ctx.req.web_token_exp > 0 { ctx.req.web_token_exp } else { parse_jwt_exp_ms(&ctx.req.web_token).unwrap_or(0) };
        if fam == "sub2"
            && (ctx.req.web_token.is_empty() || (sub2_eff_exp > 0 && now_pr + 180_000 >= sub2_eff_exp))
            && (!ctx.req.web_refresh.is_empty() || !ctx.req.web_refresh_pending.is_empty()) {
            let _ = refresh_sub2_token(ctx).await;
            refreshed_hd = Some(ctx.auth_headers());
        } else if fam == "newapi" && ctx.cookie_refresh_allowed()
            && ctx.req.web_access_exp > 0 && now_pr + 60_000 >= ctx.req.web_access_exp {
            let _ = refresh_newapi_token(ctx).await;
            refreshed_hd = Some(ctx.auth_headers());
        }
        if let Some(mut fresh) = refreshed_hd {
            if ck_same_origin {
                // Re-render ckApi explicit headers & body with the refreshed token,
                // replacing any existing header case-insensitively.
                if let Some(cfg) = &ck_cfg {
                    for (hk, hv) in &cfg.headers {
                        let k_clean: String = hk.chars().filter(|c| *c != '\r' && *c != '\n' && *c != ':').collect();
                        let k_clean = k_clean.trim().to_string();
                        let kl = k_clean.to_ascii_lowercase();
                        if k_clean.is_empty() || matches!(kl.as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
                            continue;
                        }
                        fresh.retain(|ek, _| !ek.eq_ignore_ascii_case(&k_clean));
                        fresh.insert(k_clean, render_ck_tpl(hv, ctx, true));
                    }
                    if method != "GET" && !cfg.body.is_empty() {
                        body = Some(render_ck_tpl(&cfg.body, ctx, true));
                    }
                }
                for (k, v) in &saved_hd {
                    if k.eq_ignore_ascii_case("content-type") && !fresh.keys().any(|ek| ek.eq_ignore_ascii_case("content-type")) {
                        fresh.insert(k.clone(), v.clone());
                    }
                }
                hd = fresh;
            } else {
                // cross-origin: start from the stripped saved map only
                hd = saved_hd;
                strip_station_credentials(&mut hd);
            }
        }
        if ctx.persist_failed { return "retry".to_string(); }
    }
    let is_std_newapi = fam == "newapi" && ck_cfg.is_none() && !ctx.req.veloera;
    let mut precheck_explicit_unchecked = false;
    if is_std_newapi {
        let mut pre = newapi_checkin_status(ctx, &url, &hd).await;
        if pre == "unauth" && ctx.cookie_refresh_allowed() {
            let using_api_tok_pre = !ctx.req.api_token.is_empty() && !ctx.req.user_id.is_empty()
                && hd.values().any(|v| v == &ctx.req.api_token);
            let refreshed = refresh_newapi_token(ctx).await;
            let fallback_web = !refreshed && using_api_tok_pre
                && (!ctx.req.cookie.trim().is_empty() || !ctx.req.web_access_token.is_empty() || !ctx.req.web_token.is_empty());
            if refreshed || fallback_web {
                hd = ctx.web_session_headers();
                pre = newapi_checkin_status(ctx, &url, &hd).await;
            }
        }
        match pre {
            "unauth" => return "expired".to_string(),
            "checked" => return "already".to_string(),
            "unchecked" => { precheck_explicit_unchecked = true; }
            "unchecked_weak" => {}
            "disabled" | "site_disabled" => {
                ctx.ck_guard_cleared = true;
                ctx.skip_reason = "checkin_disabled_by_site".to_string();
                ctx.diag("bg-ck", &url, 200, "站方已关闭签到（今日跳过）");
                return "site_disabled".to_string();
            }
            "blocked" => {
                ctx.skip_reason = "can_check_in_false".to_string();
                ctx.diag("bg-ck", &url, 200, "站点预检返回 can_check_in=false，当前不可签，停止循环重试");
                return "manual".to_string();
            }
            "unknown" => {
                // R39: read-only confirm (balance/identity) before deciding;
                // still never blind-POST on unknown.
                let ro = query_balance(ctx).await;
                if ro.expired { return "expired".to_string(); }
                if ro.checked_in_hint { return "already".to_string(); }
                ctx.skip_reason = "precheck_unknown".to_string();
                ctx.diag("bg-ck", &url, 0, "签前预检 unknown，只读复核未确认已签，未发送签到请求，留待前台");
                return "manual".to_string();
            }
            _ => {}
        }
    }
    if (fam == "sub2" || fam == "voapi" || ctx.req.veloera || ck_cfg.is_some()) && ck_same_origin {
        // 自定义领取（含 GET）同样签前预检：已签不重复领，状态不明不提交；
        // 预检端点不存在（absent）才放行一次领取
        // Durable ckApi precheck-unknown block: once set it survives day
        // rollover (not the same-day ambiguous marker); only strong status
        // evidence (already / unchecked_strong) clears it. absent/weak/
        // unauth evidence never re-authorizes a blind ckApi POST.
        let pre_blocked = ck_cfg.is_some() && ctx.req.ck_precheck_unknown_blocked_at_ms > 0;
        let clear_pre_block = |ctx: &mut BgCtx| {
            if ctx.req.ck_precheck_unknown_blocked_at_ms > 0 {
                ctx.req.ck_precheck_unknown_blocked_at_ms = 0;
                ctx.remove_cred("ckPrecheckUnknownBlockedAt");
                ctx.diag("bg-ck", "precheck", 0, "预检强证据已解除 ckApi unknown 跨轮阻断");
            }
        };
        let mut pre_fam = family_precheck(ctx, &hd).await;
        if pre_fam == "unauth" && fam == "sub2" && ck_same_origin && refresh_sub2_token(ctx).await {
            if !ctx.req.web_token.is_empty() {
                hd.retain(|k, _| !k.eq_ignore_ascii_case("authorization"));
                hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
            }
            pre_fam = family_precheck(ctx, &hd).await;
        }
        match pre_fam {
            "already" => { clear_pre_block(ctx); return "already".to_string(); }
            "unchecked_strong" => {
                precheck_explicit_unchecked = true;
                clear_pre_block(ctx);
            }
            "unchecked" => {
                // 弱证据（can_check_in/bare）只许无守卫首发，不清守卫（veloera 同口径）
                if pre_blocked {
                    ctx.ck_ambiguous_manual = true;
                    ctx.skip_reason = "precheck_unknown_blocked".to_string();
                    ctx.diag("bg-ck", &url, 0, "ckApi 预检 unknown 跨轮阻断中，弱证据不清阻断，未提交");
                    return "manual".to_string();
                }
            }
            "site_disabled" => {
                clear_pre_block(ctx);
                ctx.ck_guard_cleared = true;
                ctx.skip_reason = "checkin_disabled_by_site".to_string();
                ctx.diag("bg-ck", &url, 200, "站方已关闭签到（今日跳过）");
                return "site_disabled".to_string();
            }
            "blocked" => {
                ctx.skip_reason = "can_check_in_false".to_string();
                ctx.diag("bg-ck", &url, 200, "站点预检返回 can_check_in=false，当前不可签，停止循环重试");
                return "manual".to_string();
            }
            "unknown" => {
                // R39 read-only confirm first
                let ro = query_balance(ctx).await;
                if ro.expired { return "expired".to_string(); }
                if ro.checked_in_hint { clear_pre_block(ctx); return "already".to_string(); }
                ctx.skip_reason = "precheck_unknown".to_string();
                ctx.diag("bg-ck", &url, 0, "预检 unknown，只读复核（余额/身份）未确认已签，不盲目提交");
                if ck_cfg.is_some() {
                    // Persist the block durably (credPatch + write-ahead), not
                    // as a same-day submitted marker (nothing was submitted).
                    ctx.ck_ambiguous_manual = true;
                    if ctx.req.ck_precheck_unknown_blocked_at_ms <= 0 {
                        let at = now_ms_i64();
                        ctx.req.ck_precheck_unknown_blocked_at_ms = at;
                        ctx.patch("ckPrecheckUnknownBlockedAt", json!(at));
                        let mut wa = Map::new();
                        wa.insert("ckPrecheckUnknownBlockedAt".to_string(), json!(at));
                        let _ = ctx.persist_write_ahead(wa, Vec::new());
                    }
                    ctx.diag("bg-ck", &url, 0, "自定义签到接口预检状态不明，已设跨轮阻断（强证据才解除），留待人工核查");
                    return "manual".to_string();
                }
                ctx.diag("bg-ck", &url, 0, "签前预检未确认状态，未发送签到请求，待补跑");
                return "retry".to_string();
            }
            "unauth" => {
                if pre_blocked {
                    ctx.ck_ambiguous_manual = true;
                    ctx.skip_reason = "precheck_unknown_blocked".to_string();
                    ctx.diag("bg-ck", &url, 0, "ckApi 预检 unknown 跨轮阻断中，unauth 不清阻断，未提交");
                    return "manual".to_string();
                }
                // fall through: POST 401/403 path refreshes then rechecks
            }
            _ => {
                if pre_blocked {
                    ctx.ck_ambiguous_manual = true;
                    ctx.skip_reason = "precheck_unknown_blocked".to_string();
                    ctx.diag("bg-ck", &url, 0, "ckApi 预检 unknown 跨轮阻断中，预检端点 absent 不清阻断，未盲目提交");
                    return "manual".to_string();
                }
            }
        }
    }
    if precheck_explicit_unchecked && ctx.req.ck_submitted_unconfirmed {
        // P1-6: 状态端点明确未签时才解除当日 ambiguous 守卫
        ctx.req.ck_submitted_unconfirmed = false;
        ctx.ck_guard_cleared = true;
    }
    if ctx.req.ck_submitted_unconfirmed {
        // P1-6: 守卫命中不得刷新守卫时间（ck_submitted_now 必须保持 false）
        ctx.ck_ambiguous_manual = true;
        ctx.skip_reason = "ambiguous_guard_active".to_string();
        ctx.diag("bg-ck", &url, 0, "已有未确认提交守卫，跳过重复提交，留待核查");
        return "manual".to_string();
    }
    if let Some(reason) = ctx.cancel_or_deadline_reason() {
        ctx.skip_reason = reason.to_string();
        ctx.diag("bg-ck", &url, 0, "签到提交前检测到已超时/取消，已阻断迟到 POST");
        return "retry".to_string();
    }
    let (mut code, mut txt, _d, mut err) = ctx.http(&url, &method, hd.clone(), body.clone()).await;
    if err.is_empty() && fam == "sub2" && ck_cfg.is_none() && (code == 404 || code == 405) {
        // Sub2API variant chain: POST 404/405 不证明未落账——每换一
        // 变体前先状态复核，已签收尾、明确未签才许下一 POST，
        // 状态不明/absent 一律停（retry，待下轮预检定案）
        let mut alts: Vec<(&str, &str)> = vec![
            (api.as_str(), "/api/checkin"),
            (api.as_str(), "/api/v1/check-in"),
            (api.as_str(), "/api/v1/redeem/checkin"),
        ];
        if !site.is_empty() && site != api { alts.insert(1, (site.as_str(), "/api/checkin")); }
        for (alt_base, alt) in alts {
            match family_precheck(ctx, &hd).await {
                "already" => return "already".to_string(),
                // R09: weak evidence (can_check_in/bare) never authorizes the next POST
                "unchecked_strong" => {}
                "absent" if explicit_not_accepted(code, &txt) => {}
                _ => {
                    ctx.diag("bg-ck", &url, code, "变体提交 404/405 且状态未确认未签，未重复提交");
                    return "retry".to_string();
                }
            }
            url = format!("{}{}", alt_base, alt);
            let r = ctx.http(&url, &method, hd.clone(), body.clone()).await;
            code = r.0; txt = r.1; err = r.3;
            if !err.is_empty() || (code != 404 && code != 405) { break; }
        }
    }
    // 结果不明确只查不重提 (anyrouter-check-in BSD-2): an ambiguous POST
    // outcome (network error / 5xx / 429) is never re-POSTed; recheck the
    // status endpoint once and only then decide.
    let has_status_recheck = is_std_newapi || (ck_cfg.is_none() && (fam == "sub2" || fam == "voapi" || ctx.req.veloera));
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
        if !has_status_recheck {
            ctx.ck_ambiguous_manual = true;
            ctx.ck_submitted_now = true;
            ctx.diag("bg-ck", &url, code, "无状态复查端点的签到提交结果不明确，为防重复领取已停止自动重提，请手动核查");
            return "manual".to_string();
        }
        ctx.ck_ambiguous_manual = true;
        ctx.ck_submitted_now = true;
        ctx.diag("bg-ck", &url, code, "签到提交结果不明确且复查未确认，已设守卫防 absent 复发重提");
        return "retry".to_string();
    }
    if err.is_empty() && ck_same_origin && (code == 401 || (code == 403 && (fam != "sub2" || is_auth_dead_403(&txt)))) && !is_waf_shielded_java(code, &txt) {
        let using_api_tok_post = !ctx.req.api_token.is_empty() && !ctx.req.user_id.is_empty()
            && hd.values().any(|v| v == &ctx.req.api_token);
        let refreshed = if fam == "sub2" {
            refresh_sub2_token(ctx).await
        } else if fam == "newapi" && ctx.cookie_refresh_allowed() {
            refresh_newapi_token(ctx).await
        } else { false };
        let fallback_web = !refreshed && fam == "newapi" && using_api_tok_post
            && (!ctx.req.cookie.trim().is_empty() || !ctx.req.web_access_token.is_empty() || !ctx.req.web_token.is_empty());
        if (refreshed || fallback_web) && ck_same_origin {
            if fam == "sub2" {
                if !ctx.req.web_token.is_empty() {
                    hd.retain(|k, _| !k.eq_ignore_ascii_case("authorization"));
                    hd.insert("Authorization".to_string(), format!("Bearer {}", ctx.req.web_token));
                }
                if let Some(cfg) = &ck_cfg {
                    for (hk, hv) in &cfg.headers {
                        let k_clean: String = hk.chars().filter(|c| *c != '\r' && *c != '\n' && *c != ':').collect();
                        let k_clean = k_clean.trim().to_string();
                        let kl = k_clean.to_ascii_lowercase();
                        if k_clean.is_empty() || matches!(kl.as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
                            continue;
                        }
                        hd.retain(|ek, _| !ek.eq_ignore_ascii_case(&k_clean));
                        hd.insert(k_clean, render_ck_tpl(hv, ctx, true));
                    }
                    if method != "GET" && !cfg.body.is_empty() {
                        body = Some(render_ck_tpl(&cfg.body, ctx, true));
                    }
                }
            } else {
                let saved_post_hd = hd.clone();
                let mut fresh = ctx.web_session_headers();
                if let Some(cfg) = &ck_cfg {
                    for (hk, hv) in &cfg.headers {
                        let k_clean: String = hk.chars().filter(|c| *c != '\r' && *c != '\n' && *c != ':').collect();
                        let k_clean = k_clean.trim().to_string();
                        let kl = k_clean.to_ascii_lowercase();
                        if k_clean.is_empty() || matches!(kl.as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
                            continue;
                        }
                        fresh.retain(|ek, _| !ek.eq_ignore_ascii_case(&k_clean));
                        fresh.insert(k_clean, render_ck_tpl(hv, ctx, true));
                    }
                    if method != "GET" && !cfg.body.is_empty() {
                        body = Some(render_ck_tpl(&cfg.body, ctx, true));
                    }
                }
                for (k, v) in &saved_post_hd {
                    if k.eq_ignore_ascii_case("content-type") && !fresh.keys().any(|ek| ek.eq_ignore_ascii_case("content-type")) {
                        fresh.insert(k.clone(), v.clone());
                    }
                }
                hd = fresh;
            }
            // The rejected POST may still have landed: status recheck first.
            if is_std_newapi {
                match newapi_checkin_status(ctx, &url, &hd).await {
                    "checked" => return "already".to_string(),
                    "unchecked" => {}
                    _ => {
                        ctx.ck_ambiguous_manual = true;
                        ctx.ck_submitted_now = true;
                        return "retry".to_string();
                    }
                }
            } else if ck_cfg.is_none() && (fam == "sub2" || fam == "voapi" || ctx.req.veloera) {
                match family_precheck(ctx, &hd).await {
                    "already" => return "already".to_string(),
                    "unchecked_strong" => {}
                    _ => {
                        ctx.ck_ambiguous_manual = true;
                        ctx.ck_submitted_now = true;
                        return "retry".to_string();
                    }
                }
            }
            if !ck_same_origin { strip_station_credentials(&mut hd); } // R17
            let r = ctx.http(&url, &method, hd, body).await;
            code = r.0; txt = r.1; err = r.3;
            if err.starts_with("aborted:") {
                // aborted: 仅发送前截止/取消（http 未发出）才产生，
                // 不得设当日 ambiguous 守卫；在飞 abort 是 cancelled。
                return "retry".to_string();
            }
            if !err.is_empty() || code == 0 || code >= 500 || code == 429 || code == 408 {
                // 在飞 abort(cancelled)/5xx：服务端可能已处理，ambiguous
                // 标记传导守卫，有状态复查端点也不例外，绝不降级双提。
                ctx.ck_ambiguous_manual = true;
                ctx.ck_submitted_now = true;
                if !has_status_recheck {
                    return "manual".to_string();
                }
                return "retry".to_string();
            }
        }
    }
    if !err.is_empty() || code == 0 {
        ctx.diag("bg-ck", &url, code, if err.is_empty() { "HTTP 0 空响应" } else { &err });
        return "retry".to_string();
    }
    if code < 500 {
        let j0_opt = serde_json::from_str::<Value>(&txt).ok();
        let ok_rule = ck_cfg.as_ref().map(|c| c.ok_match.as_str()).unwrap_or("");
        let custom_ok = if !ok_rule.is_empty() { match_custom_ok_rule(ok_rule, j0_opt.as_ref(), &txt) } else { None };
        let explicit_path_ok = custom_ok == Some(true) && custom_ok_explicit_path(ok_rule);
        // 失败信封不许被解析成 done/already（仅用户显式 path=value 规则可例外）
        if let Some(j0) = &j0_opt {
            if envelope_failed(j0) && !explicit_path_ok {
                let msg0 = j0.get("message")
                    .or_else(|| j0.get("msg"))
                    .or_else(|| j0.get("detail"))
                    .and_then(|v| v.as_str())
                    .or_else(|| j0.get("error").and_then(|e| e.as_str().or_else(|| e.get("message").and_then(|s| s.as_str()))))
                    .unwrap_or("");
                let has_explicit_unchecked = {
                    let chk_f = |o: &Value| -> bool {
                        ["checked_in", "claimed_today", "checked_in_today", "signed_today",
                         "today_signed", "has_checked_in", "claimed"]
                            .iter().any(|k| o.get(*k).and_then(|b| b.as_bool()) == Some(false))
                    };
                    chk_f(j0)
                        || j0.get("data").map(chk_f).unwrap_or(false)
                        || j0.get("stats").map(chk_f).unwrap_or(false)
                        || j0.get("data").and_then(|d| d.get("stats")).map(chk_f).unwrap_or(false)
                };
                if has_explicit_unchecked {
                    ctx.ck_ambiguous_manual = true;
                    ctx.ck_submitted_now = true;
                    ctx.skip_reason = "post_conflict_explicit_unchecked".to_string();
                    ctx.diag("bg-ck", &url, code, "签到响应同时含明确未签字段，按待核验处理（不假标已签）");
                    return "manual".to_string();
                }
                if is_already_checked_msg(msg0) { return "already".to_string(); }
                if is_explicit_site_disabled_msg(msg0) {
                    ctx.ck_guard_cleared = true;
                    ctx.skip_reason = "checkin_disabled_by_site".to_string();
                    ctx.diag("bg-ck", &url, code, msg0);
                    return "site_disabled".to_string();
                }
                ctx.diag("bg-ck", &url, code, if msg0.is_empty() { "签到响应失败信封，未确认签到" } else { msg0 });
                let captcha_precheck = (code == 400 || code == 422) && {
                    let low = format!("{} {}", msg0, txt).to_ascii_lowercase();
                    low.contains("turnstile") || low.contains("captcha") || low.contains("cf-turnstile")
                        || msg0.contains("人机验证") || msg0.contains("安全验证")
                        || txt.contains("人机验证") || txt.contains("安全验证")
                };
                if explicit_not_accepted(code, &txt) {
                    ctx.skip_reason = "explicit_404_not_accepted".to_string();
                } else if captcha_precheck {
                    ctx.skip_reason = "post_captcha_precheck".to_string();
                } else if code == 400 || code == 409 || code == 422 {
                    ctx.ck_ambiguous_manual = true;
                    ctx.ck_submitted_now = true;
                    ctx.skip_reason = format!("post_http_{}_ambiguous", code);
                }
                return "manual".to_string();
            }
        }
        if (200..300).contains(&code) {
            if custom_ok == Some(false) {
                ctx.ck_ambiguous_manual = true;
                ctx.ck_submitted_now = true;
                ctx.diag("bg-ck", &url, code, "自定义成功判定未命中，保留守卫待核验");
                return "manual".to_string();
            }
            if custom_ok == Some(true) {
                let explicit_unchecked_200 = j0_opt.as_ref().map(|j0| {
                    let chk_f = |o: &Value| -> bool {
                        ["checked_in", "claimed_today", "checked_in_today", "signed_today",
                         "today_signed", "has_checked_in", "claimed"]
                            .iter().any(|k| o.get(*k).and_then(|b| b.as_bool()) == Some(false))
                    };
                    chk_f(j0) || j0.get("data").map(chk_f).unwrap_or(false)
                }).unwrap_or(false);
                let neg_txt = {
                    let low = txt.to_ascii_lowercase();
                    low.contains("not checked") || low.contains("failed") || low.contains("error")
                        || txt.contains("未签到") || txt.contains("签到失败") || txt.contains("失败")
                };
                if !explicit_path_ok && (explicit_unchecked_200 || neg_txt) {
                    ctx.ck_ambiguous_manual = true;
                    ctx.ck_submitted_now = true;
                    ctx.diag("bg-ck", &url, code, "自定义成功判定命中但含未签/失败文案，按待核验保留守卫");
                    return "manual".to_string();
                }
                return "done".to_string();
            }
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(&parse_checkin_response_json(&fam, code as i32, &txt)) {
            match parsed.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
                "waf" => {
                    ctx.ck_ambiguous_manual = true;
                    ctx.ck_submitted_now = true;
                    ctx.skip_reason = "post_waf_ambiguous".to_string();
                    ctx.diag("bg-ck", &url, code, "签到提交返回 HTML/人机盾，结果不明确，保留登录态且不重复提交");
                    return "manual".to_string();
                }
                "expired" => return "expired".to_string(),
                "site_disabled" => {
                    ctx.ck_guard_cleared = true;
                    ctx.skip_reason = "checkin_disabled_by_site".to_string();
                    let msg = parsed.get("message").and_then(|v| v.as_str()).unwrap_or("站方已关闭签到");
                    ctx.diag("bg-ck", &url, code, msg);
                    return "site_disabled".to_string();
                }
                "already" => return "already".to_string(),
                "done" => {
                    if let Some(rw) = parsed.get("reward").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v > 0.0001) {
                        ctx.ck_api_reward = Some(rw);
                    }
                    return "done".to_string();
                }
                _ => {
                    if (200..300).contains(&code) {
                        ctx.ck_ambiguous_manual = true;
                        ctx.ck_submitted_now = true;
                        let msg = parsed.get("message").and_then(|v| v.as_str()).unwrap_or("签到未确认，保留守卫待核验");
                        ctx.diag("bg-ck", &url, code, msg);
                        return "manual".to_string();
                    }
                }
            }
        }
    }
    if is_waf_shielded_java(code, &txt) {
        ctx.ck_ambiguous_manual = true;
        ctx.ck_submitted_now = true;
        ctx.skip_reason = "post_waf_ambiguous".to_string();
        ctx.diag("bg-ck", &url, code, "签到提交命中人机盾/HTML，结果不明确，保留登录态且不重复提交");
        return "manual".to_string();
    }
    if code == 401 {
        if fam == "voapi" { ctx.reason_code = "voapi_no_refresh_endpoint".to_string(); } // R21
        return "expired".to_string();
    }
    if code == 403 {
        // Structured auth semantics only: a bare 403 or auth words elsewhere
        // in the body never prove the session expired.
        if is_auth_dead_403(&txt) {
            return "expired".to_string();
        }
        ctx.diag("bg-ck", &url, code, "HTTP 403 签到受限/未开启，保留登录态");
        return "manual".to_string();
    }
    let fail_msg = if !txt.trim().is_empty() { txt.clone() } else { format!("HTTP {} 空响应", code) };
    ctx.diag("bg-ck", &url, code, &fail_msg);
    if explicit_not_accepted(code, &txt) {
        ctx.skip_reason = "explicit_404_not_accepted".to_string();
    } else if code == 400 || code == 409 || code == 422 || code == 404 || code == 405 {
        ctx.ck_ambiguous_manual = true;
        ctx.ck_submitted_now = true;
        ctx.skip_reason = format!("post_http_{}_ambiguous", code);
    }
    if code >= 500 || code == 429 || code == 408 { "retry".to_string() } else { "manual".to_string() }
}

pub(crate) fn acct_lock_key(st_id: &str, acct_id: &str, site_orig: &str, api_orig: &str) -> String {
    let acct = if !acct_id.trim().is_empty() { acct_id.trim().to_string() }
        else if !site_orig.is_empty() { site_orig.to_string() } else { api_orig.to_string() };
    let st = if !st_id.trim().is_empty() { st_id.trim().to_string() } else { acct.clone() };
    format!("{}|{}", st, acct)
}
pub async fn run_bg_account_sync_json(req_json: &str) -> String {
    run_bg_account_sync_json_with_cb(req_json, None).await
}

pub async fn run_bg_account_sync_json_with_cb(req_json: &str, persist_cb: Option<TokenPersistCb>) -> String {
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
        static BG_ACCT_LOCKS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>> = std::sync::OnceLock::new();
    // R24: empty acctId falls back to origin key (never a shared wrong key);
    // Weak entries self-clean so the lock table does not only grow.
    let _acct_lock_key = acct_lock_key(&req.st_id, &req.acct_id, &site_orig, &api_orig);
    let _acct_mtx = {
        let map = BG_ACCT_LOCKS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
        let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
        g.retain(|_, w| w.strong_count() > 0);
        if let Some(existing) = g.get(&_acct_lock_key).and_then(|w| w.upgrade()) { existing }
        else {
            let m = std::sync::Arc::new(tokio::sync::Mutex::new(()));
            g.insert(_acct_lock_key, std::sync::Arc::downgrade(&m));
            m
        }
    };
    let _lock_wait_ms: u64 = if req.deadline_ms > 0 {
        let now_l = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64).unwrap_or(0);
        (req.deadline_ms - now_l).clamp(0, 120_000) as u64
    } else { 120_000 };
    let _acct_guard = match tokio::time::timeout(
        std::time::Duration::from_millis(_lock_wait_ms.max(1)), _acct_mtx.lock()).await {
        Ok(g) => g,
        Err(_) => return json!({"ok": true, "skipReason": "deadline_exceeded",
            "checkinOutcome": if req.do_checkin { "skip" } else { "" }}).to_string(),
    };
    let mut ctx = BgCtx {
        fam, site_orig, api_orig,
        cred_patch: Map::new(), cred_removals: Vec::new(), diag: Vec::new(), last_date: String::new(),
        ck_ambiguous_manual: false, ck_submitted_now: false, ck_guard_cleared: false, identity_mismatched: false,
        persist_failed: false, manual_relogin_required: false, banned: false, ban_reason: String::new(),
        expired_suppressed: false, set_cookies: Vec::new(),
        set_cookies_persisted_upto: 0, defer_sc_persist: false, bg_page_api_order: String::new(), ck_api_reward: None,
        persist_cb, skip_reason: String::new(), checkin_method: String::new(),
        reason_code: String::new(), page_pending: false, cred_removal_guards: Vec::new(),
        req,
    };
    // P1-17 refined: benign unknown fields still warn-only (a newer
    // orchestrator must not break an older core), but unknown fields
    // whose names look like credentials are rejected outright — a typo'd
    // token/cookie field silently ignored would run check-in with stale
    // or missing auth and misreport the outcome.
    // 取舍特性 A1：未知字段兼容——良性只告警（新编排器不打挂旧核心），
    // 敏感形状（疑似凭据字段拼写错误）直接拒绝 unknown_sensitive_field，
    // 顶层与 ckApi 内层同口径，绝不静默忽略后拿旧/缺凭据跑出误报。
    fn sensitive_unknown_keys(map: &BTreeMap<String, Value>) -> Vec<String> {
        map.keys().filter(|k| {
            let lk = k.to_ascii_lowercase();
            ["token", "cookie", "secret", "password", "passwd", "credential", "apikey", "api_key", "authorization"]
                .iter().any(|w| lk.contains(w))
        }).cloned().collect()
    }
    if !ctx.req.unknown_fields.is_empty() {
        let keys: Vec<String> = ctx.req.unknown_fields.keys().cloned().collect();
        let sensitive = sensitive_unknown_keys(&ctx.req.unknown_fields);
        if !sensitive.is_empty() {
            return json!({"ok": false, "error": "unknown_sensitive_field",
                "skipReason": "unknown_sensitive_field",
                "diag": [{"cat": "bg-cfg", "target": "unknown_fields", "status": 0,
                    "msg": format!("未识别的敏感字段已拒绝（疑似拼写错误）: {}", sensitive.join(", "))}]}).to_string();
        }
        ctx.diag("bg-cfg", "unknown_fields", 0, &format!("检测到未识别后台请求字段: {}", keys.join(", ")));
    }
    if let Some(ref c) = ctx.req.ck_api {
        if !c.unknown_fields.is_empty() {
            let keys: Vec<String> = c.unknown_fields.keys().cloned().collect();
            let sensitive = sensitive_unknown_keys(&c.unknown_fields);
            if !sensitive.is_empty() {
                return json!({"ok": false, "error": "unknown_sensitive_field",
                    "skipReason": "unknown_sensitive_field",
                    "diag": [{"cat": "bg-cfg", "target": "ckApi.unknown_fields", "status": 0,
                        "msg": format!("未识别的 ckApi 敏感字段已拒绝（疑似拼写错误）: {}", sensitive.join(", "))}]}).to_string();
            }
            ctx.diag("bg-cfg", "ckApi.unknown_fields", 0, &format!("检测到未识别 ckApi 字段: {}", keys.join(", ")));
        }
    }
    // R16: guard expires cross-day / >26h; missing/zero/future timestamp is
    // treated as expired instead of locking forever.
    if ctx.req.ck_submitted_unconfirmed {
        let now_g = now_ms_i64();
        let at = ctx.req.ck_submitted_at_ms;
        let expired_guard = at <= 0 || at > now_g + 3600 * 1000
            || now_g - at > 26 * 3600 * 1000
            || format_day_from_ms(now_g, ctx.req.tz_offset_ms, 0)
                != format_day_from_ms(at, ctx.req.tz_offset_ms, 0);
        if expired_guard {
            ctx.req.ck_submitted_unconfirmed = false;
            ctx.ck_guard_cleared = true;
            ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "ambiguous 守卫已过期（跨日/超26h/无时间戳），自动解除");
        }
    }
    // R05 quarantine read/adopt/discard + 7d expiry (manual exit)
    let mut quarantine_summary: Option<Value> = None;
    if let Some(q) = ctx.req.identity_quarantine.clone() {
        let q_at = q.get("atMs").and_then(|v| v.as_i64()).unwrap_or(0);
        let action = ctx.req.quarantine_action.trim().to_ascii_lowercase();
        if q_at > 0 && now_ms_i64() - q_at > 7 * 86_400_000 && action != "adopt" {
            for rk in ["identityQuarantine", "webRefreshQuarantined"] { ctx.remove_cred(rk); }
            ctx.diag("bg-ref", &ctx.eff_orig(), 0, "身份隔离凭据超过7天未处理，已丢弃");
        } else if action == "discard" {
            for rk in ["identityQuarantine", "webRefreshQuarantined"] { ctx.remove_cred(rk); }
            ctx.diag("bg-ref", &ctx.eff_orig(), 0, "身份隔离凭据已按人工指令丢弃");
        } else if action == "adopt" {
            let at_tok = q.get("accessToken").and_then(|v| v.as_str()).unwrap_or("");
            let rt_tok = q.get("refreshToken").and_then(|v| v.as_str()).unwrap_or("");
            let sid_v = q.get("sid").and_then(|v| v.as_str()).unwrap_or("");
            if !at_tok.is_empty() {
                if ctx.fam == "sub2" || ctx.fam == "voapi" { ctx.req.web_token = at_tok.to_string(); ctx.patch("webToken", json!(at_tok)); }
                else { ctx.req.web_access_token = at_tok.to_string(); ctx.patch("webAccessToken", json!(at_tok)); }
            }
            if !rt_tok.is_empty() { ctx.req.web_refresh = rt_tok.to_string(); ctx.patch("webRefresh", json!(rt_tok)); }
            if !sid_v.is_empty() { ctx.req.web_sid = sid_v.to_string(); ctx.patch("webSid", json!(sid_v)); }
            if let Some(scs) = q.get("setCookies").and_then(|v| v.as_array()) {
                for sc in scs {
                    if let (Some(o), Some(c)) = (sc.get("origin").and_then(|v| v.as_str()), sc.get("cookie").and_then(|v| v.as_str())) {
                        ctx.set_cookies.push((o.to_string(), c.to_string()));
                    }
                }
            }
            ctx.req.identity_mismatch_count = 0;
            ctx.req.web_refresh_manual_required = false;
            for rk in ["identityQuarantine", "webRefreshQuarantined", "identityMismatchCount",
                       "identityMismatchSince", "webRefreshManualRequired", "webRefreshPending",
                       "webRefreshPendingAt", "webRefreshPendingReason"] { ctx.remove_cred(rk); }
            ctx.diag("bg-ref", &ctx.eff_orig(), 0, "身份隔离凭据已按人工指令采用");
        } else {
            quarantine_summary = Some(json!({
                "present": true, "family": q.get("family").cloned().unwrap_or(json!("")),
                "atMs": q_at, "reason": q.get("reason").cloned().unwrap_or(json!("identity_mismatch")),
                "hasAccessToken": q.get("accessToken").and_then(|v| v.as_str()).map(|x| !x.is_empty()).unwrap_or(false),
                "hasRefreshToken": q.get("refreshToken").and_then(|v| v.as_str()).map(|x| !x.is_empty()).unwrap_or(false),
                "hasSid": q.get("sid").and_then(|v| v.as_str()).map(|x| !x.is_empty()).unwrap_or(false),
            }));
        }
    } else if !ctx.req.web_refresh_quarantined.trim().is_empty() {
        quarantine_summary = Some(json!({"present": true, "family": ctx.fam.clone(),
            "reason": "identity_mismatch", "hasRefreshToken": true}));
    }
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
        if ctx.banned {
            expired = false;
        } else if br.waf_blocked {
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

    // P0-4: write-ahead 持久化失败时立即中止整轮，不继续 probe/签到
    if ctx.req.do_probe_key && !ctx.persist_failed && !ctx.banned {
        let probe = probe_api_key(&mut ctx).await;
        out.insert("apiProbe".to_string(), json!(probe));
    }

    let mut ck_outcome = String::new();
    let mut delta_usd = 0.0f64;
    let mut delta_pts = 0.0f64;
    let mut delta_cny = 0.0f64;
    let mut delta_native = 0.0f64;
    let native_cur_iso = ctx.req.native_currency.trim().to_ascii_uppercase();
    let is_other_fiat = !ctx.req.is_points && !ctx.req.is_tokens && !ctx.req.is_vo_cny
        && !native_cur_iso.is_empty()
        && native_cur_iso != "USD"
        && native_cur_iso != "CNY"
        && native_cur_iso != "PTS"
        && native_cur_iso != "POINTS"
        && native_cur_iso != "TOKENS";

    let in_expired_cooldown = ctx.req.expired_cooldown_until_ms > now_ms_i64();
    if ctx.req.do_checkin && ctx.banned {
        ck_outcome = "banned".to_string();
    }
    if ctx.req.do_checkin && in_expired_cooldown && !ctx.req.manual && !expired && !ref_ok && !ctx.banned {
        // R15: cooldown suppresses repeated checkin requests; balance
        // refresh above still runs so recovery is detected.
        expired = true;
        ctx.expired_suppressed = true;
        ck_outcome = "expired".to_string();
        if ctx.skip_reason.is_empty() { ctx.skip_reason = "expired_cooldown".to_string(); }
        ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "expired 冷却期内抑制重复签到请求");
    }
    if ctx.req.do_checkin && !expired && !ctx.persist_failed && !ctx.banned {
        let delay = ctx.req.ck_delay_sec;
        if delay.is_finite() && delay > 0.0 {
            if delay > 30.0 {
                ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0,
                    &format!("ckDelay {}s 超过30s上限，已截断为30s", delay)); // R41 diag
            }
            let mut sleep_s = delay.min(30.0);
            if ctx.req.deadline_ms > 0 {
                let now_d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64).unwrap_or(0);
                let rem_s = ((ctx.req.deadline_ms - now_d).max(0) as f64) / 1000.0;
                sleep_s = sleep_s.min(rem_s);
            }
            if sleep_s > 0.0 {
                // Interruptible capped sleep: 100ms chunks, cancel/deadline
                // checked between chunks (cap = min(30s, deadline remaining)
                // above), so a cancelled run never sleeps through its delay
                // and then POSTs late. Precheck still runs inside
                // try_checkin after the wait, with the balance recheck below.
                let mut remaining_s = sleep_s;
                let mut interrupted: Option<&'static str> = None;
                while remaining_s > 0.0 {
                    if let Some(reason) = ctx.cancel_or_deadline_reason() {
                        interrupted = Some(reason);
                        break;
                    }
                    let chunk = remaining_s.min(0.1);
                    tokio::time::sleep(std::time::Duration::from_secs_f64(chunk)).await;
                    remaining_s -= chunk;
                }
                if let Some(reason) = interrupted {
                    ck_outcome = "retry".to_string();
                    if ctx.skip_reason.is_empty() { ctx.skip_reason = reason.to_string(); }
                    ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "ckDelay 等待被取消/截止中断，未提交签到");
                } else if sleep_s >= 1.0 {
                    // R41: state may have changed during the wait; recheck first.
                    let ro = query_balance(&mut ctx).await;
                    if ro.expired {
                        ck_outcome = "expired".to_string();
                        expired = true;
                    } else if ro.checked_in_hint {
                        ck_outcome = "already".to_string();
                    } else if let Some(b) = ro.balance {
                        fresh_bal = Some(b); cur_bal = Some(b); ref_ok = true;
                    }
                }
            }
        }
        let bal_before_ck = fresh_bal; // 陈旧 prev_balance 不作进账基线
        if ck_outcome.is_empty() {
        ck_outcome = try_checkin(&mut ctx).await;
        }
        if ck_outcome == "expired" {
            expired = true;
        } else if ck_outcome == "done" {
            let after = query_balance(&mut ctx).await;
            if let Some(nb0) = after.balance.filter(|v| *v >= 0.0) {
                // 二次确认余额上涨持续，防瞬时错账记 delta
                let nb = if bal_before_ck.map(|p| nb0 > p + 0.0001).unwrap_or(false) {
                    let confirm = query_balance(&mut ctx).await;
                    match confirm.balance {
                        Some(c) if bal_before_ck.map(|p| c > p + 0.0001).unwrap_or(false) => c,
                        _ => bal_before_ck.unwrap_or(nb0),
                    }
                } else { nb0 };
                if let Some(prev) = bal_before_ck {
                    if nb > prev + 0.0001 {
                        let raw = nb - prev;
                        if ctx.req.is_points { delta_pts = raw; }
                        else if ctx.req.is_vo_cny || native_cur_iso == "CNY" { delta_cny = raw; }
                        else if is_other_fiat { delta_native = raw; }
                        else if !ctx.req.is_tokens { delta_usd = raw; }
                    }
                }
                cur_bal = Some(nb);
                ref_ok = true;
                net_error = false;
            }
            if delta_usd <= 0.0001 && delta_pts <= 0.0001 && delta_cny <= 0.0001 && delta_native <= 0.0001 {
                if let Some(rw) = ctx.ck_api_reward.filter(|v| v.is_finite() && *v > 0.0001) {
                    if ctx.req.is_points { delta_pts = rw; }
                    else if ctx.req.is_vo_cny || native_cur_iso == "CNY" { delta_cny = rw; }
                    else if is_other_fiat { delta_native = rw; }
                    else if !ctx.req.is_tokens { delta_usd = rw; }
                }
            }
            if bal_before_ck.is_none() {
                // R14: no baseline -> after-balance is display only, delta unconfirmed
                out.insert("checkinConfirmPending".to_string(), json!(true));
                ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "无签前余额基线，进账增量待确认，不直接采信签后余额");
            }
        } else if ck_outcome == "already" {
            // R14: already also verifies balance delta (second confirm).
            let after = query_balance(&mut ctx).await;
            if let Some(nb0) = after.balance.filter(|v| *v >= 0.0) {
                if let Some(prev) = bal_before_ck {
                    if nb0 > prev + 0.0001 {
                        let confirm = query_balance(&mut ctx).await;
                        if let Some(c) = confirm.balance.filter(|v| *v > prev + 0.0001) {
                            let raw = c - prev;
                            if ctx.req.is_points { delta_pts = raw; }
                            else if ctx.req.is_vo_cny || native_cur_iso == "CNY" { delta_cny = raw; }
                            else if is_other_fiat { delta_native = raw; }
                            else if !ctx.req.is_tokens { delta_usd = raw; }
                            cur_bal = Some(c);
                        } else { cur_bal = Some(nb0); }
                    } else { cur_bal = Some(nb0); }
                } else {
                    cur_bal = Some(nb0);
                    out.insert("checkinConfirmPending".to_string(), json!(true));
                    ctx.diag("bg-ck", &ctx.req.st_id.clone(), 0, "already 无签前基线，增量待确认");
                }
                ref_ok = true;
            }
        }
    }
    if ctx.banned {
        // banned 终局压过 expired/manual：不进重登、不进 expired 冷却
        if ctx.req.do_checkin { ck_outcome = "banned".to_string(); }
        expired = false;
        ctx.manual_relogin_required = false;
        ctx.expired_suppressed = false;
        ctx.skip_reason = "banned".to_string();
        ctx.reason_code = "banned".to_string();
    }
    // R15: manual/retry outcomes still surface expired state
    if expired && (ck_outcome == "manual" || ck_outcome == "retry") && ctx.skip_reason.is_empty() {
        ctx.skip_reason = "expired_need_relogin".to_string();
    }

    if let Some(b) = cur_bal { out.insert("balance".to_string(), json!(b)); }
    out.insert("refOk".to_string(), json!(ref_ok));
    out.insert("refStatus".to_string(), json!(ref_status));
    // P1-8: Rust 侧 expired 冷却判断与落盘（6 小时冷却，刷新恢复自动清零）
    let now_end_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64).unwrap_or(0);
    if expired {
        if ctx.req.expired_cooldown_until_ms > now_end_ms {
            ctx.expired_suppressed = true;
        } else {
            let next_cool = now_end_ms + 6 * 3600 * 1000;
            ctx.patch("bgExpiredAlertUntil", json!(next_cool));
            out.insert("expiredAlertAt".to_string(), json!(now_end_ms));
        }
    } else if ref_ok && ctx.req.expired_cooldown_until_ms > 0 {
        ctx.remove_cred("bgExpiredAlertUntil");
    }
    if ctx.manual_relogin_required {
        expired = true;
        out.insert("manualReloginRequired".to_string(), json!(true));
    }
    if ctx.persist_failed {
        out.insert("persistFailed".to_string(), json!(true));
    }
    if ctx.expired_suppressed {
        out.insert("expiredSuppressed".to_string(), json!(true));
    }
    if ctx.banned {
        out.insert("banned".to_string(), json!(true));
        out.insert("acctStatus".to_string(), json!("banned"));
        out.insert("reloginBlock".to_string(), json!("banned"));
        if !ctx.ban_reason.is_empty() {
            out.insert("banReason".to_string(), json!(ctx.ban_reason));
        }
    }
    out.insert("expired".to_string(), json!(expired));
    out.insert("wafBlocked".to_string(), json!(waf_blocked));
    out.insert("netError".to_string(), json!(net_error));
    if ck_outcome.is_empty() && expired && ctx.req.do_checkin {
        out.insert("checkinOutcome".to_string(), json!("expired"));
        if ctx.skip_reason.is_empty() { ctx.skip_reason = "expired_need_relogin".to_string(); }
    } else if !ck_outcome.is_empty() { out.insert("checkinOutcome".to_string(), json!(ck_outcome)); }
    if ctx.ck_guard_cleared {
        out.insert("ckGuardCleared".to_string(), json!(true));
    }
    if !ctx.skip_reason.is_empty() {
        out.insert("skipReason".to_string(), json!(ctx.skip_reason));
        out.insert("skipReasonAtMs".to_string(), json!(now_end_ms));
        out.insert("skipReasonDay".to_string(),
            json!(format_day_from_ms(now_end_ms, ctx.req.tz_offset_ms, 0)));
    }
    if ctx.persist_failed {
        out.insert("credPatchDeferred".to_string(), json!(true));
    }
    if !ctx.checkin_method.is_empty() {
        out.insert("checkinMethod".to_string(), json!(ctx.checkin_method));
    }
    if !ctx.bg_page_api_order.is_empty() {
        out.insert("bgPageApiOrder".to_string(), json!(ctx.bg_page_api_order));
    }
    if ctx.req.ck_precheck_unknown_blocked_at_ms > 0 {
        out.insert("ckPrecheckUnknownBlocked".to_string(), json!(true));
        out.insert("ckPrecheckUnknownBlockedAt".to_string(),
            json!(ctx.req.ck_precheck_unknown_blocked_at_ms));
    }
    if ctx.ck_ambiguous_manual {
        out.insert("ckAmbiguousManual".to_string(), json!(true));
        if ctx.ck_submitted_now {
            let submitted_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
            out.insert("ckSubmittedAt".to_string(), json!(submitted_ms));
        }
    }
    if delta_usd > 0.0001 { out.insert("deltaUsd".to_string(), json!(delta_usd)); }
    if delta_pts > 0.0001 { out.insert("deltaPoints".to_string(), json!(delta_pts)); }
    if delta_cny > 0.0001 { out.insert("deltaCny".to_string(), json!(delta_cny)); }
    if delta_native > 0.0001 && !native_cur_iso.is_empty() {
        out.insert("deltaNative".to_string(), json!(delta_native));
        out.insert("deltaCurrency".to_string(), json!(native_cur_iso));
    }
    // R43: upstream HTTP Date is untrusted (poisonable); never emit it as
    // the ledger day source. Day derives from local tz (skipReasonDay).
    if !ctx.last_date.is_empty() { out.insert("serverDateUntrusted".to_string(), json!(ctx.last_date)); }
    if !ctx.cred_patch.is_empty() { out.insert("credPatch".to_string(), Value::Object(ctx.cred_patch)); }
    if !ctx.set_cookies.is_empty() && !ctx.identity_mismatched {
        let sc_list: Vec<Value> = ctx.set_cookies.iter().map(|(o, c)| json!({"origin": o, "cookie": c})).collect();
        out.insert("setCookies".to_string(), Value::Array(sc_list));
    }
    if !ctx.cred_removals.is_empty() {
        out.insert("credRemovals".to_string(), json!(ctx.cred_removals));
        out.insert("credRemovalsExpectGen".to_string(), json!(ctx.req.cred_gen)); // R02
        if !ctx.cred_removal_guards.is_empty() {
            out.insert("credRemovalGuards".to_string(), json!(ctx.cred_removal_guards));
        }
    }
    if !ctx.reason_code.is_empty() { out.insert("reasonCode".to_string(), json!(ctx.reason_code)); }
    if ctx.page_pending {
        out.insert("pageModePending".to_string(), json!(true)); // R52
        out.insert("pending".to_string(), json!(true));
        // R52/J-37: explicit task marker; Java executes the page in a
        // background off-screen WebView and merges the verified result.
        out.insert("pageExecTask".to_string(), json!(true));
    }
    if let Some(qs) = quarantine_summary { out.insert("identityQuarantine".to_string(), qs); }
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
        mock_h(routes.into_iter().map(|(k, v)| (k, v.into_iter().map(|(c, b)| (c, b, "")).collect())).collect())
    }
    fn mock_h(routes: Vec<(&str, Vec<(u16,&str,&str)>)>) -> Mock {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let reqs: Arc<Mutex<Vec<(String,String,String)>>> = Arc::new(Mutex::new(Vec::new()));
        let table: Arc<Mutex<HashMap<String, Vec<(u16,String,String)>>>> = Arc::new(Mutex::new(
            routes.into_iter().map(|(k,v)| (k.to_string(), v.into_iter().map(|(c,b,h)|(c,b.to_string(),h.to_string())).collect())).collect()));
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
                    let (code, resp_body, extra_hdrs) = {
                        let mut t=table.lock().unwrap();
                        match t.get_mut(&key) { Some(v) if !v.is_empty() => if v.len()>1 { v.remove(0) } else { v[0].clone() },
                            _ => (404, "{\"success\":false,\"message\":\"no route\"}".to_string(), String::new()) }
                    };
                    let resp=format!("HTTP/1.1 {} X\r\nContent-Type: application/json\r\n{}Date: Tue, 22 Dec 2026 00:00:00 GMT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", code, extra_hdrs, resp_body.len(), resp_body);
                    let _=stream.write_all(resp.as_bytes());
                });
            }
        });
        Mock{port, reqs}
    }
    fn run_sync(mut req: Value) -> Value {
        if req.get("allowNoPersistCb").is_none() { req["allowNoPersistCb"]=json!(true); }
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
        // R43: upstream Date only as untrusted, never ledger "date"
        assert!(out2.get("date").is_none(), "{}", out2);
        assert!(out2["serverDateUntrusted"].as_str().unwrap_or("").contains("2026"), "{}", out2);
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
    fn sim_bg_set_cookie_merged_and_returned() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen_cookies: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen_cookies.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(6) {
                let mut stream = match stream { Ok(s) => s, Err(_) => continue };
                let seen = seen2.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req_txt = String::from_utf8_lossy(&buf[..n]).to_string();
                    let first = req_txt.lines().next().unwrap_or("");
                    let ck_line = req_txt.lines().find(|l| l.to_ascii_lowercase().starts_with("cookie:")).unwrap_or("").to_string();
                    seen.lock().unwrap().push(format!("{} | {}", first, ck_line));
                    let ck_gets = seen.lock().unwrap().iter().filter(|l| l.starts_with("GET /api/user/checkin")).count();
                    let resp = if first.starts_with("GET /api/user/self") {
                        let b = r#"{"success":true,"data":{"quota":5000000}}"#;
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: session=rotated_v2; Path=/; HttpOnly\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", b.len(), b)
                    } else if first.starts_with("GET /api/user/checkin") {
                        let b = if ck_gets <= 1 {
                            r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#
                        } else {
                            r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":true}}}"#
                        };
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", b.len(), b)
                    } else {
                        let b = r#"{"success":true,"message":"ok"}"#;
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", b.len(), b)
                    };
                    let _ = stream.write_all(resp.as_bytes());
                });
            }
        });
        let mut r = base_req(port);
        r["cookie"] = json!("session=old_v1");
        let out = run_sync(r);
        let scs = out.get("setCookies").and_then(|v| v.as_array()).expect("setCookies returned");
        assert!(!scs.is_empty(), "setCookies non-empty: {}", out);
        assert!(scs.iter().any(|x| x.get("cookie").and_then(|v| v.as_str()).unwrap_or("").contains("session=rotated_v2")),
            "rotated_v2 in setCookies: {}", out);
        let logs = seen_cookies.lock().unwrap();
        assert!(logs.iter().any(|l| l.contains("POST /api/user/checkin") && l.contains("session=rotated_v2")),
            "subsequent POST must carry rotated cookie: {:?}", *logs);
    }

    #[test]
    fn sim_custom_ck_api_template_headers_and_ok_match() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/custom/sign", vec![(200, r#"{"status":"claimed_ok","ret":0}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["webToken"] = json!("wt_secret_99");
        r["ckApi"] = json!({
            "url": "/api/custom/sign",
            "method": "POST",
            "custom": true,
            "headers": {"X-Custom-Auth": "Token ${access_token}", "X-Uid": "${user_id}"},
            "body": "{\"uid\":\"${user_id}\"}",
            "okMatch": "ret=0"
        });
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "done", "custom template + okMatch: {}", out);
        let reqs = m.reqs.lock().unwrap();
        let post_req = reqs.iter().find(|(md, p, _)| md == "POST" && p == "/api/custom/sign").expect("POST called");
        assert!(post_req.2.contains("x-custom-auth: Token wt_secret_99") || post_req.2.contains("X-Custom-Auth: Token wt_secret_99"),
            "template header rendered: {}", post_req.2);
    }

    #[test]
    fn sim_cross_origin_custom_ck_api_strips_station_creds() {
        let m_site = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
        ]);
        let m_ext = mock(vec![
            ("POST /ext/welfare", vec![(200, r#"{"ok":"yes"}"#)]),
        ]);
        let mut r = base_req(m_site.port);
        r["webToken"] = json!("site_secret_tok");
        r["cookie"] = json!("session=super_secret_cookie");
        r["ckApi"] = json!({
            "url": format!("http://127.0.0.1:{}/ext/welfare", m_ext.port),
            "method": "POST",
            "custom": true,
            "headers": {"X-Ext-Key": "static_ext_key", "X-Leak-Test": "${access_token}"},
            "body": "{}",
            "okMatch": "ok=yes"
        });
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "done", "cross-origin custom ok: {}", out);
        let reqs = m_ext.reqs.lock().unwrap();
        let post_req = reqs.iter().find(|(md, p, _)| md == "POST" && p == "/ext/welfare").expect("ext POST called");
        assert!(!post_req.2.contains("super_secret_cookie"), "must never leak site cookie: {}", post_req.2);
        assert!(!post_req.2.contains("site_secret_tok"), "must never leak access_token: {}", post_req.2);
        assert!(post_req.2.to_ascii_lowercase().contains("x-ext-key: static_ext_key"), "must send explicit header: {}", post_req.2);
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

    #[test]
    fn sim_p1_6_stateless_ckapi_ambiguous_sets_manual_and_flag() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /custom/ck", vec![(500, r#"{"error":"timeout"}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckApi"] = json!({"url": "/custom/ck", "method": "POST", "body": "{}", "ct": "application/json"});
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "manual", "stateless ambiguous must return manual: {}", out);
        assert_eq!(out["ckAmbiguousManual"], true, "stateless ambiguous must flag ckAmbiguousManual: {}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, p, _)| md == "POST" && p == "/custom/ck").count(), 1);
    }

    #[test]
    fn sim_p0_4_write_ahead_immediate_and_empty_at_persisted() {
        use std::sync::{Arc, Mutex};
        let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_cb = events.clone();
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#), (200, r#"{"data":{"balance":12.0}}"#), (200, r#"{"data":{"balance":14.0}}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_new","refresh_token":"rt_new"}}"#)]),
            ("POST /api/v1/user/checkin", vec![(500, r#"{"error":"boom"}"#)]),
        ]);
        let req = json!({
            "stId":"s_wa","acctId":"a1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at_old","webRefresh":"rt_old","allowPrivate":true,"doRefresh":true,"doCheckin":true
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let raw = rt.block_on(run_bg_account_sync_json_with_cb(&req.to_string(), Some(Box::new(move |s: &str| -> bool {
            if let Ok(v) = serde_json::from_str::<Value>(s) { ev_cb.lock().unwrap().push(v); }
            true
        }))));
        let out: Value = serde_json::from_str(&raw).unwrap();
        let evs = events.lock().unwrap();
        assert!(!evs.is_empty(), "write-ahead callback must fire immediately on rotation: {}", out);
        assert_eq!(evs[0]["credPatch"]["webRefresh"], "rt_new", "write-ahead must persist new rt before checkin");
        assert_eq!(evs[0]["credPatch"]["webToken"], "at_new");

        // access_token empty but new refresh_token present -> MUST still write-ahead persist new rt
        let ev2: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let ev2_cb = ev2.clone();
        let m2 = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"","refresh_token":"rt_only_new"}}"#)]),
        ]);
        let req2 = json!({
            "stId":"s_wa2","acctId":"a1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m2.port),
            "webToken":"at_old","webRefresh":"rt_old","allowPrivate":true,"doRefresh":true,"doCheckin":false
        });
        let _ = rt.block_on(run_bg_account_sync_json_with_cb(&req2.to_string(), Some(Box::new(move |s: &str| -> bool {
            if let Ok(v) = serde_json::from_str::<Value>(s) { ev2_cb.lock().unwrap().push(v); }
            true
        }))));
        let evs2 = ev2.lock().unwrap();
        assert!(!evs2.is_empty(), "empty access_token with rotated rt must still write-ahead");
        assert_eq!(evs2[0]["credPatch"]["webRefresh"], "rt_only_new");
    }

    #[test]
    fn sim_p0_4_identity_mismatch_saves_pending_and_stops_old_rt_replay() {
        use std::sync::{Arc, Mutex};
        let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_cb = events.clone();
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_other","refresh_token":"rt_other","user":{"id":"999","email":"other@x.com"}}}"#)]),
        ]);
        let req = json!({
            "stId":"s_id","acctId":"a1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "userId":"100","email":"me@x.com","webToken":"at1","webRefresh":"rt_old","allowPrivate":true,"doRefresh":true,"doCheckin":false
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let raw = rt.block_on(run_bg_account_sync_json_with_cb(&req.to_string(), Some(Box::new(move |s: &str| -> bool {
            if let Ok(v) = serde_json::from_str::<Value>(s) { ev_cb.lock().unwrap().push(v); }
            true
        }))));
        let out: Value = serde_json::from_str(&raw).unwrap();
        let evs = events.lock().unwrap();
        assert!(!evs.is_empty(), "mismatch must write-ahead quarantine & drop old rt: {}", out);
        assert_eq!(evs[0]["credPatch"]["webRefreshPending"], "rt_other");
        assert!(evs[0]["credRemovals"].as_array().unwrap().iter().any(|x| x == "webRefresh"), "old webRefresh must be removed to stop replay");
    }

    #[test]
    fn sim_p1_5_api_cookie_isolated_to_api_origin() {
        let m_api = mock(vec![
            ("GET /api/v1/auth/me", vec![(200, r#"{"data":{"balance":8.5}}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_api_ck","family":"sub2","siteUrl":"http://127.0.0.1:9",
            "apiHost":format!("http://127.0.0.1:{}", m_api.port),
            "cookie":"site_only=1","apiCookie":"api_sess=abc123",
            "webToken":"t1","allowPrivate":true,"doRefresh":true,"doCheckin":false
        }));
        assert_eq!(out["balance"], 8.5, "{}", out);
        let reqs = m_api.reqs.lock().unwrap();
        assert!(reqs[0].2.to_ascii_lowercase().contains("cookie: api_sess=abc123"), "api origin must receive apiCookie: {}", reqs[0].2);
        assert!(!reqs[0].2.contains("site_only=1"), "site cookie must not leak to distinct api origin: {}", reqs[0].2);
    }

    #[test]
    fn sim_p1_6_guard_hit_never_refreshes_and_explicit_unchecked_clears() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckSubmittedUnconfirmed"] = json!(true);
        r["ckSubmittedAtMs"] = json!(now_ms_i64()); // R16 fresh guard still blocks
        r["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}"});
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "manual", "{}", out);
        assert_eq!(out["skipReason"], "ambiguous_guard_active", "{}", out);
        assert!(out.get("ckSubmittedAt").is_none(), "guard hit must NOT refresh guard timestamp: {}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, _, _)| md == "POST").count(), 0);

        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["ckSubmittedUnconfirmed"] = json!(true);
        r2["ckSubmittedAtMs"] = json!(now_ms_i64());
        let out2 = run_sync(r2);
        assert_eq!(out2["checkinOutcome"], "done", "explicit unchecked must clear guard: {}", out2);
        assert_eq!(out2["ckGuardCleared"], true, "{}", out2);
    }

    #[test]
    fn sim_p1_8_deadline_and_cancel_block_late_post() {
        let m = mock(vec![
            ("POST /api/user/checkin", vec![(200, r#"{"success":true}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["doRefresh"] = json!(false);
        r["deadlineMs"] = json!(1); // already expired epoch ms
        let out = run_sync(r);
        assert_eq!(out["skipReason"], "deadline_exceeded", "{}", out);
        assert_eq!(m.reqs.lock().unwrap().len(), 0, "expired deadline must send zero requests");

        cancel_bg_run("run-cancel-test-1");
        let mut r2 = base_req(m.port);
        r2["doRefresh"] = json!(false);
        r2["runId"] = json!("run-cancel-test-1");
        let out2 = run_sync(r2);
        assert_eq!(out2["skipReason"], "run_cancelled", "{}", out2);
        assert_eq!(m.reqs.lock().unwrap().len(), 0, "cancelled run must send zero requests");
    }

    #[test]
    fn sim_p1_9_page_fields_and_visible_verify_reported() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
        ]);
        // Page-only station with ckNeedVisible -> fg_need_visible
        let mut r = base_req(m.port);
        r["ckNeedVisible"] = json!(true);
        r["ckBtnSelector"] = json!("#ck-vis");
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "manual", "{}", out);
        assert_eq!(out["skipReason"], "page_mode_foreground_required", "{}", out);
        assert_eq!(out["pageModePending"], true, "{}", out);
        assert_eq!(out["checkinMethod"], "fg_visible_verify", "{}", out);
        assert_eq!(out["pageExecTask"], true, "{}", out);

        let out2 = run_sync(json!({
            "stId":"s_pg","family":"generic","genStyle":"webdom","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "ckBtnSelector":"#ck-btn","ckSteps":[{"text":"福利中心"}],"allowPrivate":true,"doRefresh":false,"doCheckin":true
        }));
        assert_eq!(out2["checkinOutcome"], "manual", "{}", out2);
        assert_eq!(out2["skipReason"], "page_mode_foreground_required", "{}", out2);
        assert_eq!(out2["reasonCode"], "page_mode_foreground_required", "{}", out2);
        assert_eq!(out2["checkinMethod"], "fg_page_only", "{}", out2);
        assert_eq!(out2["pageExecTask"], true, "{}", out2);

        // ckPage-only generic station is page mode too (foreground teaches
        // a custom page with no button config): must reach the executor,
        // not unsupported_bg_generic.
        let out3 = run_sync(json!({
            "stId":"s_pg2","family":"generic","genStyle":"webdom","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "ckPage":"/welfare/checkin","allowPrivate":true,"doRefresh":false,"doCheckin":true
        }));
        assert_eq!(out3["checkinOutcome"], "manual", "{}", out3);
        assert_eq!(out3["pageExecTask"], true, "{}", out3);
        assert_eq!(out3["pageModePending"], true, "{}", out3);
    }

    #[test]
    fn sim_p2_unknown_fields_warn_and_probe_403_no_ua_spam() {
        let m = mock(vec![
            ("GET /v1/models", vec![(403, r#"{"error":{"message":"ip blocked"}}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_p2","family":"newapi","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "primaryApiKey":"sk-test","allowPrivate":true,"doRefresh":false,"doProbeKey":true,"doCheckin":false,
            "bogusSettingField":123
        }));
        let diag_str = out["diag"].to_string();
        assert!(diag_str.contains("bogusSettingField"), "unknown field must emit diag warning: {}", out);
        assert_eq!(m.reqs.lock().unwrap().len(), 1, "non-client-reject 403 must NOT spam 4 UAs: {:?}", m.reqs.lock().unwrap());
    }

    #[test]
    fn sim_p2_sub2_expires_in_and_grace_and_can_check_in_blocked() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#), (200, r#"{"data":{"balance":20.0}}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_exp","refresh_token":"rt_exp","expires_in":3600}}"#)]),
            ("GET /api/v1/user/checkin/status", vec![(404, "{}")]),
            ("GET /api/v1/user/checkin", vec![(200, r#"{"code":0,"data":{"can_check_in":false}}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_s2_p2","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at0","webRefresh":"rt0","allowPrivate":true,"doRefresh":true,"doCheckin":true
        }));
        assert!(out["credPatch"]["webTokenExp"].as_i64().unwrap_or(0) > 0, "sub2 expires_in must write webTokenExp: {}", out);
        assert_eq!(out["checkinOutcome"], "manual", "can_check_in=false must not endless retry: {}", out);
        assert_eq!(out["skipReason"], "can_check_in_false", "{}", out);

        let m2 = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(401, r#"{"message":"temporary gateway auth error"}"#)]),
        ]);
        let out2 = run_sync(json!({
            "stId":"s_s2_grace","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m2.port),
            "webToken":"at0","webRefresh":"rt_keep","allowPrivate":true,"doRefresh":true,"doCheckin":false
        }));
        let rems = out2.get("credRemovals").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        assert!(!rems.iter().any(|x| x == "webRefresh"), "first ambiguous 401 must grace-keep rt: {}", out2);
        assert_eq!(out2["credPatch"]["sub2RefreshFailCount"], 1, "{}", out2);
    }

    #[test]
    fn sim_p2_api_token_no_cookie_poison_and_visit_fallback_ckapi() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /dashboard/overview", vec![(200, "<html>ok</html>")]),
            ("POST /custom/fallback", vec![(200, r#"{"success":true}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_tok_p2","family":"newapi","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "apiToken":"tok-abc","userId":"42","cookie":"stale_sess=bad",
            "visitCk":true,"ckApi":{"url":"/custom/fallback","method":"POST","body":"{}"},
            "allowPrivate":true,"doRefresh":true,"doCheckin":true
        }));
        let reqs = m.reqs.lock().unwrap();
        assert!(!reqs[0].2.to_ascii_lowercase().contains("stale_sess=bad"), "api_token call must not send stale cookie: {}", reqs[0].2);
        // R11: visit reached but unconfirmed -> ambiguous, ckApi never POSTed
        assert_eq!(out["checkinOutcome"], "manual", "{}", out);
        assert_eq!(out["skipReason"], "visit_unconfirmed_ambiguous", "{}", out);
        assert_eq!(reqs.iter().filter(|(md, p, _)| md == "POST" && p == "/custom/fallback").count(), 0,
            "visit unconfirmed must not fall back (double-claim risk)");
    }

    #[test]
    fn sim_p0_4_write_ahead_failure_receipt_aborts_round_and_newapi_wa() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#), (200, r#"{"data":{"balance":10}}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_new","refresh_token":"rt_new"}}"#)]),
            ("POST /api/v1/user/checkin", vec![(200, r#"{"success":true}"#)]),
        ]);
        let req = json!({
            "stId":"s_wafail","acctId":"a1","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at_old","webRefresh":"rt_old","allowPrivate":true,"doRefresh":true,"doCheckin":true
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let raw = rt.block_on(run_bg_account_sync_json_with_cb(&req.to_string(), Some(Box::new(|_s: &str| -> bool { false }))));
        let out: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(out["persistFailed"], true, "failed write-ahead must set persistFailed: {}", out);
        assert_eq!(out["skipReason"], "write_ahead_persist_failed", "{}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, p, _)| md == "POST" && p.contains("checkin")).count(), 0, "must not checkin after write-ahead failure");

        // NewAPI write-ahead persists webAccessToken + webSid immediately
        use std::sync::{Arc, Mutex};
        let na_evs: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let na_cb = na_evs.clone();
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(401, r#"{"success":false,"message":"unauthorized"}"#), (200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"data":{"access_token":"na_at2","access_expires_at":1893456000,"session":{"sid":"sid_new"}}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["doCheckin"] = json!(false);
        let _ = rt.block_on(run_bg_account_sync_json_with_cb(&r2.to_string(), Some(Box::new(move |s: &str| -> bool {
            if let Ok(v) = serde_json::from_str::<Value>(s) { na_cb.lock().unwrap().push(v); }
            true
        }))));
        let evs = na_evs.lock().unwrap();
        assert!(!evs.is_empty(), "NewAPI refresh must fire write-ahead");
        assert_eq!(evs[0]["credPatch"]["webAccessToken"], "na_at2");
        assert_eq!(evs[0]["credPatch"]["webSid"], "sid_new");
    }

    #[test]
    fn sim_p0_4_identity_mismatch_limit_stops_loop_and_p1_8_expired_cooldown() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_bad","refresh_token":"rt_bad","user":{"id":"999"}}}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_mm_lim","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "userId":"100","webToken":"at1","webRefreshPending":"rt_p1","identityMismatchCount":1,
            "allowPrivate":true,"doRefresh":true,"doCheckin":false
        }));
        assert_eq!(out["manualReloginRequired"], true, "2nd mismatch must stop loop and require manual relogin: {}", out);
        assert_eq!(out["skipReason"], "identity_mismatch_manual", "{}", out);
        assert_eq!(out["credPatch"]["webRefreshManualRequired"], true, "{}", out);

        // P1-8: Rust expired cooldown suppresses duplicate alerts
        let m2 = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
        ]);
        let far_future = 4_102_444_800_000i64;
        let out2 = run_sync(json!({
            "stId":"s_exp_cool","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m2.port),
            "webToken":"at1","expiredCooldownUntilMs":far_future,"allowPrivate":true,"doRefresh":true,"doCheckin":false
        }));
        assert_eq!(out2["expired"], true, "{}", out2);
        assert_eq!(out2["expiredSuppressed"], true, "expired inside cooldown must be suppressed: {}", out2);
    }

    #[test]
    fn sim_p1_8_need_visible_does_not_block_std_api_station() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckNeedVisible"] = json!(true);
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "done", "std API station without page-only cfg must not be blocked by ckNeedVisible: {}", out);
    }

    #[test]
    fn sim_fixall_cb_missing_and_explicit404_and_guard_paths() {
        // explicit_not_accepted shapes
        assert!(explicit_not_accepted(404, "404 page not found"));
        assert!(explicit_not_accepted(404, r#"{"success":false,"code":404}"#));
        assert!(explicit_not_accepted(405, r#"{"error":{"code":"method_not_allowed"}}"#));
        assert!(!explicit_not_accepted(404, r#"{"success":false,"data":{"reward":5}}"#));
        assert!(!explicit_not_accepted(200, "404 page not found"));
        // cb missing: refresh rotation must persist-fail, not fake success
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at2","refresh_token":"rt2"}}"#)]),
        ]);
        let out = run_sync(json!({
            "stId":"s_cbmiss","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","webRefresh":"rt1","allowPrivate":true,"doRefresh":true,"doCheckin":true,
            "allowNoPersistCb":false
        }));
        assert_eq!(out["persistFailed"], true, "cb missing must fail: {}", out);
        assert_eq!(out["credPatchDeferred"], true, "{}", out);
        // guard + visit: zero visit GET
        let m2 = mock(vec![("GET /dashboard/overview", vec![(200, "ok")])]);
        let out2 = run_sync(json!({
            "stId":"freegg","family":"newapi","siteUrl":format!("http://127.0.0.1:{}", m2.port),
            "visitCk":true,"ckSubmittedUnconfirmed":true,"ckSubmittedAtMs":now_ms_i64(),"allowPrivate":true,"doRefresh":false,"doCheckin":true
        }));
        assert_eq!(out2["checkinOutcome"], "manual", "{}", out2);
        assert_eq!(m2.reqs.lock().unwrap().len(), 0, "guard visit must not GET");
        // guard + generic status 404: zero POST
        let m3 = mock(vec![("GET /api/user/check-in", vec![(404, "no")])]);
        let out3 = run_sync(json!({
            "stId":"s_gen","family":"generic","genStyle":"chatgpt2api","siteUrl":format!("http://127.0.0.1:{}", m3.port),
            "webToken":"t","ckSubmittedUnconfirmed":true,"ckSubmittedAtMs":now_ms_i64(),"allowPrivate":true,"doRefresh":false,"doCheckin":true
        }));
        assert_eq!(out3["checkinOutcome"], "manual", "{}", out3);
        assert_eq!(m3.reqs.lock().unwrap().iter().filter(|(md,_,_)|md=="POST").count(),0);
        // expired outcome explicit
        let m4 = mock(vec![("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)])]);
        let out4 = run_sync(json!({
            "stId":"s_exp_out","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m4.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true
        }));
        assert_eq!(out4["checkinOutcome"], "expired", "{}", out4);
        assert!(out4["skipReasonDay"].as_str().map(|x| x.len()==10).unwrap_or(false), "{}", out4);
        // nested data.stats.reward string (no success/code envelope) must reach done via protocol.rs
        let m5 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"data":{"stats":{"reward":"2.5"}}}"#)]),
        ]);
        let out5 = run_sync(base_req(m5.port));
        assert_eq!(out5["checkinOutcome"], "done", "nested stats.reward must be recognized as done: {}", out5);
    }
    #[test]
    fn r17_cross_origin_ckapi_near_expiry_no_cred_readd() {
        let m_site = mock(vec![
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_new_secret","refresh_token":"rt_new","expires_in":3600}}"#)]),
        ]);
        let m_ext = mock(vec![("POST /ext/ck", vec![(200, r#"{"ok":"yes"}"#)])]);
        let out = run_sync(json!({"stId":"r17a","acctId":"a1","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", m_site.port),
            "webToken":"at_old_secret","webTokenExp":1,"webRefresh":"rt_old","cookie":"sess=cookie_secret","userId":"42",
            "ckApi":{"url":format!("http://127.0.0.1:{}/ext/ck", m_ext.port),"method":"POST","custom":true,
                     "headers":{"X-Ext-Key":"ext_static"},"body":"{}","ct":"application/json","okMatch":"ok=yes"},
            "allowPrivate":true,"doRefresh":false,"doCheckin":true}));
        assert_eq!(out["checkinOutcome"], "done", "{}", out);
        let reqs = m_ext.reqs.lock().unwrap();
        assert_eq!(reqs.len(), 1);
        let head = reqs[0].2.to_ascii_lowercase();
        for leak in ["at_old_secret", "at_new_secret", "cookie_secret", "authorization:", "cookie:", "new-api-user"] {
            assert!(!head.contains(leak), "R17 leak {} in {}", leak, reqs[0].2);
        }
        assert!(head.contains("x-ext-key: ext_static"), "ckApi custom header kept: {}", reqs[0].2);
        assert!(head.contains("content-type: application/json"), "ct kept: {}", reqs[0].2);
    }
    #[test]
    fn r17_cross_origin_401_no_refresh_no_repost_no_creds() {
        let m_site = mock(vec![
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_new_secret","refresh_token":"rt_new"}}"#)]),
        ]);
        let m_ext = mock(vec![("POST /ext/ck", vec![(401, r#"{"message":"unauthorized"}"#)])]);
        let out = run_sync(json!({"stId":"r17b","acctId":"a1","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", m_site.port),
            "webToken":"at_secret","webRefresh":"rt_old","cookie":"sess=cookie_secret","userId":"42",
            "ckApi":{"url":format!("http://127.0.0.1:{}/ext/ck", m_ext.port),"method":"POST","custom":true,
                     "headers":{"X-Ext-Key":"ext_static"},"body":"{}"},
            "allowPrivate":true,"doRefresh":false,"doCheckin":true}));
        assert_ne!(out["checkinOutcome"], "done", "{}", out);
        assert_eq!(m_ext.reqs.lock().unwrap().len(), 1, "cross 401 must not re-POST");
        assert_eq!(m_site.reqs.lock().unwrap().len(), 0, "cross 401 must not trigger station refresh");
        let head = m_ext.reqs.lock().unwrap()[0].2.to_ascii_lowercase();
        assert!(!head.contains("at_secret") && !head.contains("cookie_secret") && !head.contains("authorization:"));
    }
    #[test]
    fn r17_same_origin_refresh_keeps_ckapi_headers() {
        let m = mock(vec![
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at_new","refresh_token":"rt_new","expires_in":3600}}"#)]),
            ("GET /api/v1/user/checkin/status", vec![(200, r#"{"code":0,"data":{"checked_in_today":false}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true}"#)]),
        ]);
        let out = run_sync(json!({"stId":"r17c","acctId":"a1","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at_old","webTokenExp":1,"webRefresh":"rt_old",
            "ckApi":{"url":"/custom/ck","method":"POST","custom":true,"headers":{"X-Custom":"keepme"},"body":"{}","ct":"text/plain"},
            "allowPrivate":true,"doRefresh":false,"doCheckin":true}));
        assert_eq!(out["checkinOutcome"], "done", "{}", out);
        let reqs = m.reqs.lock().unwrap();
        let post = reqs.iter().find(|(md, p, _)| md == "POST" && p == "/custom/ck").unwrap();
        let head = post.2.to_ascii_lowercase();
        assert!(head.contains("authorization: bearer at_new"), "{}", post.2);
        assert!(head.contains("x-custom: keepme"), "{}", post.2);
        assert!(head.contains("content-type: text/plain"), "{}", post.2);
    }
    #[test]
    fn r05_quarantine_adopt_discard_summary_and_newapi_mismatch() {
        // summary (read path)
        let m = mock(vec![("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)])]);
        let mut r = base_req(m.port); r["doCheckin"] = json!(false);
        r["identityQuarantine"] = json!({"family":"newapi","atMs":now_ms_i64(),"reason":"identity_mismatch",
            "accessToken":"q_at","refreshToken":"q_rt","sid":"q_sid","setCookies":[]});
        let out = run_sync(r.clone());
        assert_eq!(out["identityQuarantine"]["present"], true, "{}", out);
        assert_eq!(out["identityQuarantine"]["hasAccessToken"], true);
        assert!(!out.to_string().contains("q_at"), "summary must not echo secrets");
        // adopt
        r["quarantineAction"] = json!("adopt");
        let out2 = run_sync(r.clone());
        assert_eq!(out2["credPatch"]["webAccessToken"], "q_at", "{}", out2);
        assert_eq!(out2["credPatch"]["webRefresh"], "q_rt");
        assert!(out2["credRemovals"].as_array().unwrap().iter().any(|x| x == "identityQuarantine"));
        // discard
        r["quarantineAction"] = json!("discard");
        let out3 = run_sync(r);
        assert!(out3.get("credPatch").map(|c| c.get("webAccessToken").is_none()).unwrap_or(true), "{}", out3);
        assert!(out3["credRemovals"].as_array().unwrap().iter().any(|x| x == "identityQuarantine"));
        // NewAPI mismatch quarantines instead of discarding
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(401, r#"{"success":false,"message":"unauthorized"}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"data":{"access_token":"other_at","session":{"sid":"other_sid"},"user":{"id":"999"}}}"#)]),
        ]);
        let mut r2 = base_req(m2.port); r2["doCheckin"] = json!(false); r2["userId"] = json!("100");
        let out4 = run_sync(r2);
        assert_eq!(out4["credPatch"]["identityQuarantine"]["accessToken"], "other_at", "{}", out4);
        assert_eq!(out4["credPatch"]["identityQuarantine"]["sid"], "other_sid");
    }
    #[test]
    fn r06_r07_aliases_and_no_refresh_ttl() {
        // NewAPI camelCase expiry + bundle refreshToken
        let m = mock(vec![
            ("GET /api/user/self", vec![(401, r#"{"success":false,"message":"unauthorized"}"#),
                                        (200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"data":{"accessToken":"acc2","accessExpiresAt":1893456000,"refreshToken":"rt_bundle"}}"#)]),
        ]);
        let mut r = base_req(m.port); r["doCheckin"] = json!(false);
        let out = run_sync(r);
        assert_eq!(out["credPatch"]["webAccessExp"], 1893456000000i64, "{}", out);
        assert_eq!(out["credPatch"]["webRefresh"], "rt_bundle", "{}", out);
        // sub2NoRefresh fresh blocks, legacy/expired retries
        for (at, expect_refresh) in [(now_ms_i64(), 0usize), (0i64, 1), (now_ms_i64() - 90_000_000, 1)] {
            let mm = mock(vec![
                ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#), (200, r#"{"data":{"balance":9}}"#)]),
                ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at2","refresh_token":"rt2","expiresAt":1893456000}}"#)]),
            ]);
            let out = run_sync(json!({"stId":"r07","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", mm.port),
                "webToken":"at1","webRefresh":"rt1","sub2NoRefresh":true,"sub2NoRefreshAt":at,
                "allowPrivate":true,"doRefresh":true,"doCheckin":false}));
            assert_eq!(mm.reqs.lock().unwrap().iter().filter(|(_, p, _)| p.contains("refresh")).count(),
                expect_refresh, "at={} out={}", at, out);
            if expect_refresh == 1 {
                assert_eq!(out["credPatch"]["webTokenExp"], 1893456000000i64, "camel expiresAt: {}", out);
            }
        }
    }
    #[test]
    fn r09_variant_weak_evidence_no_next_post() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(200, r#"{"data":{"balance":10}}"#)]),
            ("POST /api/v1/user/checkin", vec![(404, r#"{"message":"no route"}"#)]),
            ("GET /api/checkin/status", vec![(200, r#"{"code":0,"data":{"can_check_in":true}}"#)]),
            ("POST /api/checkin", vec![(200, r#"{"code":0,"data":{"amount":2}}"#)]),
        ]);
        let out = run_sync(json!({"stId":"r09","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true,"prevBalance":10.0}));
        assert_eq!(out["checkinOutcome"], "retry", "{}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, _, _)| md == "POST").count(), 1,
            "weak can_check_in must not authorize variant POST");
    }
    #[test]
    fn r10_r13_r47_units() {
        assert!(explicit_not_accepted(404, r#"{"success":false,"status_code":404}"#));
        assert!(explicit_not_accepted(404, r#"{"detail":{"code":"not_found"}}"#));
        assert!(explicit_not_accepted(405, r#"{"error":{"type":"method_not_allowed"}}"#));
        assert!(!explicit_not_accepted(404, r#"{"success":false,"code":0,"data":null}"#));
        assert!(!explicit_not_accepted(404, r#"{"success":false,"code":0,"message":"x"}"#));
        assert_eq!(clamp_tz_offset_ms(999_999_999), 14 * 3600 * 1000);
        assert_eq!(format_day_from_ms(0, 999_999_999, 0), format_day_from_ms(0, 14 * 3600 * 1000, 0));
        assert!(!is_auth_dead_403("<html>login expired 失效</html>"));
        assert!(!is_auth_dead_403(r#"{"message":"token 失效了"}"#));
        assert!(is_auth_dead_403(r#"{"message":"未登录"}"#));
        assert_eq!(normalize_checkin_path("api/user/checkin", "http://a", "http://a"), "/api/user/checkin");
        assert_eq!(normalize_checkin_path("//evil.com/x", "http://a", "http://a"), "");
        assert_eq!(acct_lock_key("s1", "", "http://a", "http://b"), "s1|http://a");
        assert_ne!(acct_lock_key("s1", "", "http://a", ""), acct_lock_key("s1", "", "http://b", ""));
    }
    #[test]
    fn r12_relative_checkin_path_and_ckapi_diag() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r = base_req(m.port); r["checkinPath"] = json!("api/user/checkin");
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "done", "relative path: {}", out);
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["checkinPath"] = json!("/api/user/checkin");
        r2["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}"});
        let out2 = run_sync(r2);
        assert!(out2["diag"].to_string().contains("checkinPath 被忽略"), "{}", out2);
    }
    #[test]
    fn r14_already_delta_and_no_baseline_pending() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#),
                                        (200, r#"{"success":true,"data":{"quota":6000000}}"#),
                                        (200, r#"{"success":true,"data":{"quota":6000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":true}}}"#)]),
        ]);
        let mut r = base_req(m.port); r["prevBalance"] = json!(10.0);
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "already", "{}", out);
        assert_eq!(out["deltaUsd"], 2.0, "already delta verified: {}", out);
        let m2 = mock(vec![
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":true}}}"#)]),
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":6000000}}"#)]),
        ]);
        let mut r2 = base_req(m2.port); r2["doRefresh"] = json!(false);
        let out2 = run_sync(r2);
        assert_eq!(out2["checkinOutcome"], "already", "{}", out2);
        assert!(out2.get("deltaUsd").is_none(), "no baseline no delta: {}", out2);
        assert_eq!(out2["checkinConfirmPending"], true, "{}", out2);
    }
    #[test]
    fn r15_cooldown_suppresses_and_manual_overrides() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/user/checkin", vec![(200, r#"{"success":true}"#)]),
        ]);
        let out = run_sync(json!({"stId":"r15","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","expiredCooldownUntilMs":now_ms_i64() + 3600_000,
            "allowPrivate":true,"doRefresh":true,"doCheckin":true}));
        assert_eq!(out["checkinOutcome"], "expired", "{}", out);
        assert_eq!(out["expiredSuppressed"], true, "{}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, _, _)| md == "POST").count(), 0);
    }
    #[test]
    fn r16_guard_zero_timestamp_expires() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#), (200, r#"{"success":true,"data":{"quota":5500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckSubmittedUnconfirmed"] = json!(true); // no timestamp
        let out = run_sync(r);
        assert_eq!(out["ckGuardCleared"], true, "{}", out);
        assert_eq!(out["checkinOutcome"], "done", "{}", out);
    }
    #[test]
    fn r21_voapi_cookie_session_and_reason_code() {
        let m = mock(vec![("GET /api/user/info", vec![(200, r#"{"code":0,"data":{"basicBalance":3,"bindBalance":2}}"#)])]);
        let out = run_sync(json!({"stId":"r21","family":"voapi","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "cookie":"sess=abc","allowPrivate":true,"doRefresh":true,"doCheckin":false}));
        assert_eq!(out["balance"], 5.0, "cookie-only voapi session: {}", out);
        assert!(m.reqs.lock().unwrap()[0].2.to_ascii_lowercase().contains("cookie: sess=abc"));
        let out2 = run_sync(json!({"stId":"r21b","family":"voapi","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "allowPrivate":true,"doRefresh":true,"doCheckin":false}));
        assert_eq!(out2["expired"], true, "{}", out2);
        assert_eq!(out2["reasonCode"], "voapi_no_refresh_endpoint", "{}", out2);
    }
    #[test]
    fn r39_unknown_readonly_confirm() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000,"checked_in_today":true}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"weird":true}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true}"#)]),
        ]);
        let out = run_sync(base_req(m.port));
        assert_eq!(out["checkinOutcome"], "already", "readonly hint: {}", out);
        assert_eq!(m.reqs.lock().unwrap().iter().filter(|(md, _, _)| md == "POST").count(), 0);
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"weird":true}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true}"#)]),
        ]);
        let out2 = run_sync(base_req(m2.port));
        assert_eq!(out2["checkinOutcome"], "manual", "{}", out2);
        assert_eq!(m2.reqs.lock().unwrap().iter().filter(|(md, _, _)| md == "POST").count(), 0,
            "unknown must not blind-POST");
        assert!(out2["diag"].to_string().contains("只读复核"), "{}", out2);
    }
    #[test]
    fn r41_delay_truncation_diag() {
        let m = mock(vec![("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)])]);
        let mut r = base_req(m.port);
        r["ckDelaySec"] = json!(31);
        r["deadlineMs"] = json!(now_ms_i64() + 1500);
        let out = run_sync(r);
        assert!(out["diag"].to_string().contains("截断为30s"), "{}", out);
    }
    #[test]
    fn r46_refresh_custom_authorization_stripped() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#), (200, r#"{"data":{"balance":9}}"#)]),
            ("POST /api/v1/auth/refresh", vec![(200, r#"{"data":{"access_token":"at2","refresh_token":"rt2"}}"#)]),
        ]);
        let out = run_sync(json!({"stId":"r46","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","webRefresh":"rt1","allowPrivate":true,"doRefresh":true,"doCheckin":false,
            "customHeaders":{"Authorization":"Bearer evil_poison","X-Ok":"yes1","Cookie":"evil=1"}}));
        assert_eq!(out["balance"], 9.0, "{}", out);
        let reqs = m.reqs.lock().unwrap();
        let refr = reqs.iter().find(|(_, p, _)| p.contains("refresh")).unwrap();
        assert!(!refr.2.contains("evil_poison") && !refr.2.contains("evil=1"), "{}", refr.2);
        assert!(refr.2.to_ascii_lowercase().contains("x-ok: yes1"), "whitelisted header kept: {}", refr.2);
    }
    #[test]
    fn r48_visit_403_login_page_not_expired() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /dashboard/overview", vec![(403, "<html>please login, session expired</html>")]),
            ("POST /custom/fallback", vec![(200, r#"{"success":true}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["visitCk"] = json!(true);
        r["ckApi"] = json!({"url":"/custom/fallback","method":"POST","body":"{}"});
        let out = run_sync(r);
        assert_ne!(out["checkinOutcome"], "expired", "403 login page + identity ok: {}", out);
        assert_eq!(out["expired"], false, "{}", out);
    }
    #[test]
    fn r02_dead_rt_removal_cas_guard() {
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(401, r#"{"error":"invalid_grant","message":"refresh token revoked"}"#)]),
        ]);
        let out = run_sync(json!({"stId":"r02","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","webRefresh":"rt_old_dead","credGen":7,
            "allowPrivate":true,"doRefresh":true,"doCheckin":false}));
        assert!(out["credRemovals"].as_array().unwrap().iter().any(|x| x == "webRefresh"), "{}", out);
        assert_eq!(out["credRemovalsExpectGen"], 7, "{}", out);
        let guards = out["credRemovalGuards"].as_array().unwrap();
        assert!(guards.iter().any(|g| g["key"] == "webRefresh" && g["expectValue"] == "rt_old_dead"),
            "CAS guard must pin stale value: {}", out);
    }


    #[test]
    fn r02_concurrent_refresh_serialized() {
        use std::io::{Read as IoRead, Write as IoWrite};
        use std::sync::atomic::{AtomicUsize, Ordering as AOrd};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let cur = Arc::new(AtomicUsize::new(0));
        let max_cur = Arc::new(AtomicUsize::new(0));
        let (cur2, max2) = (cur.clone(), max_cur.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming().take(8) {
                let mut stream = match stream { Ok(s) => s, Err(_) => continue };
                let (cur, max_cur) = (cur2.clone(), max2.clone());
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let body = if req.contains("/auth/refresh") {
                        let c = cur.fetch_add(1, AOrd::SeqCst) + 1;
                        max_cur.fetch_max(c, AOrd::SeqCst);
                        std::thread::sleep(std::time::Duration::from_millis(250));
                        cur.fetch_sub(1, AOrd::SeqCst);
                        r#"{"data":{"access_token":"at2","refresh_token":"rt2","expires_in":3600}}"#
                    } else { r#"{"data":{"balance":9}}"# };
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                    let _ = stream.write_all(resp.as_bytes());
                });
            }
        });
        let mk = || json!({"stId":"r02conc","acctId":"a1","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", port),
            "webToken":"at1","webTokenExp":1,"webRefresh":"rt1",
            "allowPrivate":true,"doRefresh":true,"doCheckin":false,"allowNoPersistCb":true});
        let (r1, r2) = (mk(), mk());
        let h1 = std::thread::spawn(move || run_sync(r1));
        let h2 = std::thread::spawn(move || run_sync(r2));
        let _ = h1.join().unwrap(); let _ = h2.join().unwrap();
        assert_eq!(max_cur.load(AOrd::SeqCst), 1, "refresh entries must serialize per account");
    }

    // ---- residual-fix-4116 Rust slice (red first) ----
    fn run_sync_cb(req: Value, payloads: Arc<Mutex<Vec<String>>>) -> Value {
        let cb: TokenPersistCb = Box::new(move |s: &str| { payloads.lock().unwrap().push(s.to_string()); true });
        let rt = crate::try_runtime().unwrap();
        serde_json::from_str(&rt.block_on(run_bg_account_sync_json_with_cb(&req.to_string(), Some(cb)))).unwrap()
    }

    #[test]
    fn resid_visit_token_auth_and_already_text_no_delta() {
        // Pure api_token station: visit GET must carry Authorization (auth_headers),
        // stale cookie must not ride along; page already-text counts without delta.
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /dashboard/overview", vec![(200, "<html><body>今日已签到</body></html>")]),
        ]);
        let mut r = base_req(m.port);
        r["visitCk"] = json!(true); r["apiToken"] = json!("api_tok_1");
        r["webAccessToken"] = json!(""); r["cookie"] = json!("sess=stale_old");
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "already", "page already-text must count: {}", out);
        let reqs = m.reqs.lock().unwrap();
        let visit = reqs.iter().find(|(_, p, _)| p.contains("/dashboard/overview")).expect("visit GET sent");
        let head = visit.2.to_ascii_lowercase();
        assert!(head.contains("authorization: api_tok_1"), "visit must send token: {}", visit.2);
        assert!(!head.contains("sess=stale_old"), "api_token visit must not send stale cookie: {}", visit.2);
        drop(reqs);
        // Interface status field after visit counts even with zero balance delta.
        let m2 = mock(vec![
            ("GET /api/user/self", vec![
                (200, r#"{"success":true,"data":{"quota":5000000}}"#),
                (200, r#"{"success":true,"data":{"quota":5000000}}"#),
                (200, r#"{"success":true,"data":{"quota":5000000,"checked_in_today":true}}"#)]),
            ("GET /dashboard/overview", vec![(200, "<html>ok</html>")]),
        ]);
        let mut r2 = base_req(m2.port); r2["visitCk"] = json!(true);
        let out2 = run_sync(r2);
        assert_eq!(out2["checkinOutcome"], "already", "status field must count: {}", out2);
    }

    #[test]
    fn resid_sub2_identity_mismatch_quarantine_keeps_set_cookies() {
        let m = mock_h(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#, "")]),
            ("POST /api/v1/auth/refresh", vec![(200,
                r#"{"data":{"access_token":"at_other","refresh_token":"rt_other","user":{"id":999}}}"#,
                "Set-Cookie: sess=rotated_other; Path=/\r\n")]),
        ]);
        let payloads = Arc::new(Mutex::new(Vec::new()));
        let out = run_sync_cb(json!({"stId":"s1","acctId":"a2","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", m.port), "userId":"7",
            "webToken":"at1","webRefresh":"rt1","allowPrivate":true,
            "doRefresh":true,"doCheckin":false}), payloads.clone());
        let qsc = out["credPatch"]["identityQuarantine"]["setCookies"].as_array()
            .expect("quarantine setCookies array");
        assert!(qsc.iter().any(|c| c["cookie"].as_str().unwrap_or("").contains("sess=rotated_other")),
            "isolated cookie must be quarantined, not dropped: {}", out);
        // ...but never write-ahead applied as the account's own cookie.
        for p in payloads.lock().unwrap().iter() {
            let pv: Value = serde_json::from_str(p).unwrap();
            if let Some(scs) = pv.get("setCookies").and_then(|v| v.as_array()) {
                assert!(!scs.iter().any(|c| c["cookie"].as_str().unwrap_or("").contains("rotated_other")),
                    "mismatched cookie must not write-ahead apply: {}", p);
            }
        }
    }

    #[test]
    fn resid_checkin_post_403_body_words_not_expired_structured_is() {
        let mk = |post_body: &'static str| {
            let m = mock(vec![
                ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
                ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
                ("POST /api/user/checkin", vec![(403, post_body)]),
                ("POST /api/user/auth/refresh", vec![(404, "{}")]),
            ]);
            let out = run_sync(base_req(m.port));
            (m, out)
        };
        // Bare 403 whose body merely mentions auth words: not expired.
        let (_m, out) = mk("forbidden: docs mention unauth, token expired, login required, 未登录");
        assert_eq!(out["checkinOutcome"], "manual", "body words must not prove expiry: {}", out);
        assert_eq!(out["expired"], false, "{}", out);
        // Structured auth message: expired.
        let (_m2, out2) = mk(r#"{"message":"未登录"}"#);
        assert_eq!(out2["checkinOutcome"], "expired", "{}", out2);
        // Bare 403 empty-ish: manual, keep session.
        let (_m3, out3) = mk("{}");
        assert_eq!(out3["checkinOutcome"], "manual", "{}", out3);
        assert_eq!(out3["expired"], false, "{}", out3);
    }

    #[test]
    fn resid_api_token_present_cookie_refresh_on_checkin_paths() {
        // Proactive: expiring web session refreshes via cookie even with api_token.
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"data":{"access_token":"acc2","access_expires_at":1893456000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["apiToken"] = json!("api_tok_1"); r["cookie"] = json!("sess=live1");
        r["webAccessExp"] = json!(1);
        let out = run_sync(r);
        assert_eq!(out["checkinOutcome"], "done", "{}", out);
        let refresh_hits = m.reqs.lock().unwrap().iter()
            .filter(|(md, p, _)| md == "POST" && p.contains("/auth/refresh")).count();
        assert_eq!(refresh_hits, 1, "cookie refresh must run despite api_token");
        // Precheck unauth: cookie refresh, then re-precheck, then POST.
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"data":{"access_token":"acc2","access_expires_at":1893456000}}"#)]),
            ("GET /api/user/checkin", vec![
                (401, r#"{"success":false,"message":"unauthorized"}"#),
                (200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["apiToken"] = json!("api_tok_1"); r2["cookie"] = json!("sess=live1");
        r2["webAccessExp"] = json!(1893456000000i64);
        let out2 = run_sync(r2);
        assert_eq!(out2["checkinOutcome"], "done", "precheck unauth must cookie-refresh despite api_token: {}", out2);
    }

    #[test]
    fn resid_ckapi_empty_ct_infers_form_and_json() {
        let mk = |body: &str| {
            let m = mock(vec![
                ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
                ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
                ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
            ]);
            let mut r = base_req(m.port);
            r["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":body,"ct":""});
            let out = run_sync(r);
            assert_eq!(out["checkinOutcome"], "done", "{}", out);
            let reqs = m.reqs.lock().unwrap();
            reqs.iter().find(|(md, p, _)| md == "POST" && p.contains("/custom/ck")).unwrap().2.to_ascii_lowercase()
        };
        assert!(mk("a=1&b=two%20words").contains("content-type: application/x-www-form-urlencoded"),
            "form-shaped body with cleared ct must not go out as json");
        assert!(mk(r#"{"a":1}"#).contains("content-type: application/json"));
    }

    #[test]
    fn resid_code200_envelope_done_and_precheck() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"code":200,"data":{"enabled":true,"checked_in_today":false}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"code":200,"data":{"amount":2}}"#)]),
        ]);
        let out = run_sync(base_req(m.port));
        assert_eq!(out["checkinOutcome"], "done", "code:200 is a success envelope (proto parity): {}", out);
    }

    #[test]
    fn resid_ordinary_set_cookie_incremental_write_ahead() {
        let m = mock_h(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#, "Set-Cookie: sess=v2; Path=/\r\n")]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#, "Set-Cookie: sess=v3; Path=/\r\n")]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#, "")]),
        ]);
        let payloads = Arc::new(Mutex::new(Vec::new()));
        let out = run_sync_cb(base_req(m.port), payloads.clone());
        assert_eq!(out["checkinOutcome"], "done", "{}", out);
        let sc_payloads: Vec<String> = payloads.lock().unwrap().iter()
            .filter(|p| p.contains("\"setCookies\"")).cloned().collect();
        assert!(sc_payloads.len() >= 2,
            "ordinary rotation must write-ahead per response, not only at round end: {:?}", sc_payloads);
        assert!(sc_payloads[0].contains("sess=v2"), "first flush carries v2: {:?}", sc_payloads);
        assert!(sc_payloads.iter().skip(1).any(|p| p.contains("sess=v3")), "later flush carries v3: {:?}", sc_payloads);
    }

    #[test]
    fn resid_newapi_precheck_top_level_today_and_data_shape() {
        let mk = |status_body: &'static str| {
            let m = mock(vec![
                ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
                ("GET /api/user/checkin", vec![(200, status_body)]),
                ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
            ]);
            let out = run_sync(base_req(m.port));
            let posts = m.reqs.lock().unwrap().iter().filter(|(md, p, _)| md == "POST" && p.contains("checkin")).count();
            (out, posts)
        };
        let (out, posts) = mk(r#"{"success":true,"checked_in_today":true,"data":null}"#);
        assert_eq!(out["checkinOutcome"], "already", "top-level today + data:null: {}", out);
        assert_eq!(posts, 0);
        let (out2, posts2) = mk(r#"{"success":true,"data":"ok","checked_in_today":false}"#);
        assert_eq!(out2["checkinOutcome"], "done", "data non-object + top today=false: {}", out2);
        assert_eq!(posts2, 1);
        let (out3, posts3) = mk(r#"{"success":true,"checked_in_today":true,"data":{"checked_in_today":false}}"#);
        assert_eq!(out3["checkinOutcome"], "manual", "conflicting today fields fail closed: {}", out3);
        assert_eq!(posts3, 0);
    }

    #[test]
    fn resid_precheck_unknown_ckapi_block_persists_cross_round() {
        let mk = |status: (u16, &'static str), blocked_at: Option<i64>| {
            let m = mock(vec![
                ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
                ("GET /api/user/checkin", vec![status]),
                ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
            ]);
            let mut r = base_req(m.port);
            r["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
            if let Some(at) = blocked_at { r["ckPrecheckUnknownBlockedAtMs"] = json!(at); }
            let out = run_sync(r);
            let posts = m.reqs.lock().unwrap().iter().filter(|(md, p, _)| md == "POST" && p.contains("/custom/ck")).count();
            (out, posts)
        };
        // Round 1: precheck unknown -> no POST + durable block marker (not same-day only).
        let (out, posts) = mk((200, r#"{"success":true,"data":{}}"#), None);
        assert_eq!(out["checkinOutcome"], "manual", "{}", out);
        assert_eq!(posts, 0);
        let blocked_at = out["credPatch"]["ckPrecheckUnknownBlockedAt"].as_i64()
            .expect("durable precheck-unknown block in credPatch");
        assert!(blocked_at > 0);
        assert_eq!(out["ckPrecheckUnknownBlocked"], true, "{}", out);
        // Round 2 (later day, marker fed back): precheck endpoint now absent ->
        // still no blind POST; block does not expire with the day marker.
        let (out2, posts2) = mk((404, r#"{"success":false,"message":"no route"}"#), Some(blocked_at));
        assert_eq!(out2["checkinOutcome"], "manual", "absent must not clear unknown block: {}", out2);
        assert_eq!(posts2, 0);
        // Round 3: strong unchecked evidence clears the block and POST proceeds.
        let (out3, posts3) = mk((200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#), Some(blocked_at));
        assert_eq!(out3["checkinOutcome"], "done", "{}", out3);
        assert_eq!(posts3, 1);
        assert!(out3["credRemovals"].as_array().map(|a| a.iter().any(|x| x == "ckPrecheckUnknownBlockedAt")).unwrap_or(false),
            "strong evidence clears durable block: {}", out3);
    }

    #[test]
    fn resid_ckdelay_interruptible_by_cancel() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckDelaySec"] = json!(5);
        r["runId"] = json!("resid-delay-cancel-1");
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(250));
            cancel_bg_run("resid-delay-cancel-1");
        });
        let t0 = std::time::Instant::now();
        let out = run_sync(r);
        assert!(t0.elapsed() < std::time::Duration::from_secs(3),
            "ckDelay sleep must be interruptible, took {:?}", t0.elapsed());
        assert_eq!(out["checkinOutcome"], "retry", "{}", out);
        assert_eq!(out["skipReason"], "run_cancelled", "{}", out);
        assert!(!m.reqs.lock().unwrap().iter().any(|(md, _, _)| md == "POST"), "cancelled delay must not POST");
    }

    #[test]
    fn resid_page_plus_api_order_explicit() {
        // needVisible + page button + ckApi: page first (foreground parity) via pageExecTask.
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["ckNeedVisible"] = json!(true);
        r["ckBtnSelector"] = json!("#ck-btn");
        r["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
        let out = run_sync(r);
        assert_eq!(out["pageExecTask"], true, "needVisible page+api must go page first: {}", out);
        assert!(!m.reqs.lock().unwrap().iter().any(|(md, _, _)| md == "POST"), "page-first must not POST ckApi");
        // Page cfg + ckApi without needVisible: page-first too (unified).
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["ckBtnSelector"] = json!("#ck-btn");
        r2["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
        let out2 = run_sync(r2);
        assert_eq!(out2["pageExecTask"], true, "page+api without needVisible must go page first: {}", out2);
        assert!(!m2.reqs.lock().unwrap().iter().any(|(md, _, _)| md == "POST"), "page-first must not POST ckApi");
        // Explicit user config ckApiFirst: api first, recorded.
        let m3 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
        ]);
        let mut r3 = base_req(m3.port);
        r3["ckBtnSelector"] = json!("#ck-btn");
        r3["ckApiFirst"] = json!(true);
        r3["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
        let out3 = run_sync(r3);
        assert_eq!(out3["checkinOutcome"], "done", "{}", out3);
        assert_eq!(out3["bgPageApiOrder"], "api_first_user_config", "{}", out3);
        // Suppress (page explicitly not submitted): api degrade, no page task.
        let m4 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /custom/ck", vec![(200, r#"{"success":true,"data":{"amount":1}}"#)]),
        ]);
        let mut r4 = base_req(m4.port);
        r4["ckBtnSelector"] = json!("#ck-btn");
        r4["ckSuppressPageExec"] = json!(true);
        r4["ckApi"] = json!({"url":"/custom/ck","method":"POST","body":"{}","ct":"application/json"});
        let out4 = run_sync(r4);
        assert_eq!(out4["checkinOutcome"], "done", "api degrade after explicit non-submit: {}", out4);
        assert!(out4.get("pageExecTask").is_none(), "{}", out4);
    }

    #[test]
    fn unfixed_cancel_aborts_inflight_http() {
        // Hanging server: refresh request stays in flight; cancel must
        // abort it (batch registry), not wait out the 12s timeout.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if let Ok(mut st) = stream {
                    std::thread::spawn(move || {
                        let mut buf = [0u8; 4096];
                        let _ = st.read(&mut buf);
                        std::thread::sleep(std::time::Duration::from_secs(30));
                    });
                }
            }
        });
        let mut r = base_req(port);
        r["runId"] = json!("unfixed-cancel-inflight-1");
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(600));
            cancel_bg_run("unfixed-cancel-inflight-1");
        });
        let t0 = std::time::Instant::now();
        let out = run_sync(r);
        assert!(t0.elapsed() < std::time::Duration::from_secs(6),
            "in-flight abort must return promptly, took {:?}: {}", t0.elapsed(), out);
    }

    #[test]
    fn unfixed_abort_submit_marks_ambiguous_never_reposts() {
        // Q P0: in-flight checkin POST aborted by cancel -> ambiguous
        // marker propagates (ckAmbiguousManual + submitted guard); a
        // follow-up run carrying the guard must send zero POSTs (no
        // degrade/retry double-submit). Client giving up waiting does
        // not prove the server did not process it.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let posts = std::sync::Arc::new(std::sync::Mutex::new(0usize));
        let posts2 = posts.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if let Ok(mut st) = stream {
                    let posts3 = posts2.clone();
                    std::thread::spawn(move || {
                        use std::io::{Read, Write};
                        let mut buf = [0u8; 8192];
                        let n = st.read(&mut buf).unwrap_or(0);
                        let head = String::from_utf8_lossy(&buf[..n]).to_string();
                        if head.starts_with("POST /api/user/checkin") {
                            *posts3.lock().unwrap() += 1;
                            std::thread::sleep(std::time::Duration::from_secs(30));
                            return;
                        }
                        let body = if head.contains("/api/user/checkin") {
                            r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#
                        } else {
                            r#"{"success":true,"data":{"quota":5000000}}"#
                        };
                        let resp = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                            body.len(), body);
                        let _ = st.write_all(resp.as_bytes());
                    });
                }
            }
        });
        let mut r = base_req(port);
        r["runId"] = json!("unfixed-abort-submit-1");
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(900));
            cancel_bg_run("unfixed-abort-submit-1");
        });
        let out = run_sync(r);
        assert_eq!(out["ckAmbiguousManual"], true,
            "aborted in-flight POST must mark ambiguous: {}", out);
        assert!(out.get("ckSubmittedAt").is_some(),
            "aborted in-flight POST must stamp submitted guard: {}", out);
        assert_ne!(out["checkinOutcome"], "done", "{}", out);
        assert_eq!(*posts.lock().unwrap(), 1,
            "exactly one POST; abort must not degrade/retry into a second submit");
    }

    #[test]
    fn unfixed_unknown_sensitive_field_rejected() {
        let m = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":5000000}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["webTokn"] = json!("typo-token");
        r["futureBenignField"] = json!(1);
        let out = run_sync(r);
        // webTokn contains no sensitive word; use a credential-shaped typo:
        let mut r2 = base_req(m.port);
        r2["webTokenn"] = json!("typo");
        let out2 = run_sync(r2);
        assert_eq!(out2["error"], "unknown_sensitive_field", "{}", out2);
        assert!(out.get("error").is_none() || out["error"] != "unknown_sensitive_field", "benign unknown must not reject: {}", out);
        // A1 ckApi 内层同口径：敏感拼写拒绝、良性只告警
        let mut r3 = base_req(m.port);
        r3["ckApi"] = json!({"url": "/api/user/checkin", "method": "POST", "apiTokenn": "typo"});
        let out3 = run_sync(r3);
        assert_eq!(out3["error"], "unknown_sensitive_field", "ckApi sensitive typo must reject: {}", out3);
        let mut r4 = base_req(m.port);
        r4["ckApi"] = json!({"url": "/api/user/checkin", "method": "POST", "futureBenign": 1});
        let out4 = run_sync(r4);
        assert!(out4.get("error").is_none() || out4["error"] != "unknown_sensitive_field", "benign ckApi unknown must not reject: {}", out4);
    }

    #[test]
    fn resid_401_403_merged_branches_structured() {
        assert!(is_auth_dead_403(r#"{"message":"unauthorized"}"#));
        assert!(!is_auth_dead_403(r#"{"message":"unauthorized_client"}"#));
        assert!(!is_auth_dead_403("unauth token expired 未登录"));
        // Sub2 refresh: plain-text body mentioning refresh/invalid must not drop rt.
        let m = mock(vec![
            ("GET /api/v1/auth/me", vec![(401, r#"{"message":"expired"}"#)]),
            ("POST /api/v1/auth/refresh", vec![(403, "forbidden: refresh invalid token docs")]),
        ]);
        let out = run_sync(json!({"stId":"s1","acctId":"a2","family":"sub2",
            "siteUrl":format!("http://127.0.0.1:{}", m.port),
            "webToken":"at1","webRefresh":"rt1","allowPrivate":true,
            "doRefresh":true,"doCheckin":false}));
        assert!(!out["credRemovals"].as_array().map(|a| a.iter().any(|x| x == "webRefresh")).unwrap_or(false),
            "unstructured 403 body must not drop rt: {}", out);
        // Probe: unstructured invalid-key words -> skip, not key-dead fail.
        let m2 = mock(vec![("GET /v1/models", vec![(403, "forbidden: invalid key disabled revoked docs")])]);
        let out2 = run_sync(json!({"stId":"s1","family":"newapi","siteUrl":format!("http://127.0.0.1:{}", m2.port),
            "primaryApiKey":"sk-1","allowPrivate":true,"doRefresh":false,"doCheckin":false,"doProbeKey":true}));
        assert_eq!(out2["apiProbe"], "skip", "unstructured probe body must not prove key dead: {}", out2);
    }

    #[test]
    fn test_group_a_banned_semantics_and_terminal_no_relogin() {
        // 与前台 accountBannedSemantics 同口径
        assert!(account_banned_semantics(403, r#"{"success":false,"message":"账号已被封禁"}"#));
        assert!(account_banned_semantics(200, r#"{"success":false,"message":"用户已禁用，封禁理由：违规"}"#));
        assert!(account_banned_semantics(401, r#"{"error":{"message":"user has been suspended"}}"#));
        assert!(account_banned_semantics(403, r#"{"error":{"code":"account_disabled"}}"#));
        assert!(account_banned_semantics(400, r#"{"msg":"账户被冻结"}"#));
        assert!(!account_banned_semantics(401, r#"{"message":"Username or password is incorrect, or user has been banned"}"#));
        assert!(!account_banned_semantics(401, r#"{"message":"密码错误"}"#));
        assert!(!account_banned_semantics(500, r#"{"message":"账号已被封禁"}"#));
        assert!(!account_banned_semantics(403, r#"{"error":{"message":"invalid token disabled"}}"#));
        assert!(!account_banned_semantics(403, "<html>login expired</html>"));
        assert_eq!(extract_ban_reason(r#"{"message":"账号已被封禁，封禁理由：刷量违规"}"#), "刷量违规");

        // 终局：余额查询命中封禁后不刷新、不签到、不重登，只发 1 个请求
        let m = mock(vec![
            ("GET /api/user/self", vec![(403, r#"{"success":false,"message":"账号已被封禁，封禁理由：刷量违规"}"#)]),
            ("POST /api/user/auth/refresh", vec![(200, r#"{"success":true,"data":{"access_token":"x"}}"#)]),
        ]);
        let mut r = base_req(m.port);
        r["cookie"] = json!("session=abc");
        let out = run_sync(r);
        assert_eq!(out["banned"], true, "{}", out);
        assert_eq!(out["acctStatus"], "banned", "{}", out);
        assert_eq!(out["reloginBlock"], "banned", "{}", out);
        assert_eq!(out["banReason"], "刷量违规", "{}", out);
        assert_eq!(out["checkinOutcome"], "banned", "{}", out);
        assert_eq!(out["expired"], false, "banned must not enter relogin/expired: {}", out);
        assert!(out.get("manualReloginRequired").is_none(), "{}", out);
        assert_eq!(out["skipReason"], "banned", "{}", out);
        let reqs = m.reqs.lock().unwrap();
        assert_eq!(reqs.len(), 1, "banned terminal sent extra requests: {:?}", reqs.iter().map(|x| &x.1).collect::<Vec<_>>());
    }

    #[test]
    fn sim_421_site_disabled_vs_can_check_in_false() {
        // 1. NewAPI enabled:false -> site_disabled, 0 POSTs
        let m1 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":false}}"#)]),
        ]);
        let mut r1 = base_req(m1.port);
        r1["cookie"] = json!("session=abc");
        let o1 = run_sync(r1);
        assert_eq!(o1["checkinOutcome"], "site_disabled", "{}", o1);
        assert_eq!(o1["skipReason"], "checkin_disabled_by_site", "{}", o1);
        assert_eq!(o1["ckGuardCleared"], true, "{}", o1);
        assert_eq!(m1.reqs.lock().unwrap().iter().filter(|(md,_,_)| md=="POST").count(), 0);

        // 2. NewAPI can_check_in:false -> NOT site_disabled (must be can_check_in_false / manual)
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"can_check_in":false}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["cookie"] = json!("session=abc");
        let o2 = run_sync(r2);
        assert_eq!(o2["checkinOutcome"], "manual", "{}", o2);
        assert_eq!(o2["skipReason"], "can_check_in_false", "{}", o2);
        assert_eq!(m2.reqs.lock().unwrap().iter().filter(|(md,_,_)| md=="POST").count(), 0);

        // 3. Sub2 enabled:false -> site_disabled, 0 POSTs
        let m3 = mock(vec![
            ("GET /api/v1/auth/me", vec![(200, r#"{"data":{"balance":10.0}}"#)]),
            ("GET /api/v1/user/checkin/status", vec![(404, "{}")]),
            ("GET /api/v1/user/checkin", vec![(200, r#"{"code":0,"data":{"enabled":false}}"#)]),
            ("GET /api/checkin/status", vec![(404, "{}")]),
        ]);
        let o3 = run_sync(json!({
            "stId":"s_sub2_off","family":"sub2","siteUrl":format!("http://127.0.0.1:{}", m3.port),
            "webToken":"at1","allowPrivate":true,"doRefresh":true,"doCheckin":true
        }));
        assert_eq!(o3["checkinOutcome"], "site_disabled", "{}", o3);
        assert_eq!(o3["skipReason"], "checkin_disabled_by_site", "{}", o3);
        assert_eq!(m3.reqs.lock().unwrap().iter().filter(|(md,_,_)| md=="POST").count(), 0);

        // 4. POST returns 400 explicit site-disabled -> site_disabled via envelope_failed early return, guard cleared
        let m4 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(400, r#"{"success":false,"message":"签到功能未开启"}"#)]),
        ]);
        let mut r4 = base_req(m4.port);
        r4["cookie"] = json!("session=abc");
        let o4 = run_sync(r4);
        assert_eq!(o4["checkinOutcome"], "site_disabled", "{}", o4);
        assert_eq!(o4["skipReason"], "checkin_disabled_by_site", "{}", o4);
        assert_eq!(o4["ckGuardCleared"], true, "{}", o4);
        assert_eq!(o4["ckAmbiguousManual"].as_bool().unwrap_or(false), false, "{}", o4);

        // 5. POST returns 403 account group restriction -> NOT site_disabled
        let m5 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(403, r#"{"success":false,"message":"当前用户组不支持签到"}"#)]),
        ]);
        let mut r5 = base_req(m5.port);
        r5["cookie"] = json!("session=abc");
        let o5 = run_sync(r5);
        assert_ne!(o5["checkinOutcome"], "site_disabled", "{}", o5);

        // 6. C fix: 409 + success:false + message:"今日已签到" + data.checked_in_today:false must NOT mark already
        let m6 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(409, r#"{"success":false,"message":"今日已签到","data":{"checked_in_today":false}}"#)]),
        ]);
        let mut r6 = base_req(m6.port);
        r6["cookie"] = json!("session=abc");
        let o6 = run_sync(r6);
        assert_ne!(o6["checkinOutcome"], "already", "contradictory 409 unchecked must not mark already: {}", o6);
        assert_eq!(o6["skipReason"], "post_conflict_explicit_unchecked", "{}", o6);
    }

    #[test]
    fn sim_checkin_deep_fixes_20261229() {
        // 1. Overlaid api_token 401 -> fallback to valid cookie even when /api/user/auth/refresh is 404 (no empty "Bearer ")
        let m1 = mock(vec![
            ("GET /api/user/self", vec![(401, r#"{"success":false,"message":"invalid token"}"#), (200, r#"{"success":true,"data":{"quota":1000000}}"#)]),
            ("POST /api/user/auth/refresh", vec![(404, "404 page not found")]),
            ("GET /api/user/checkin", vec![(401, r#"{"success":false,"message":"invalid token"}"#), (200, r#"{"success":true,"data":{"enabled":true,"stats":{"checked_in_today":false}}}"#)]),
            ("POST /api/user/checkin", vec![(200, r#"{"success":true,"data":{"quota_awarded":500000}}"#)]),
        ]);
        let mut r1 = base_req(m1.port);
        r1["apiToken"] = json!("expired-api-tok");
        r1["userId"] = json!("42");
        r1["cookie"] = json!("session=good-cookie");
        let o1 = run_sync(r1);
        assert_eq!(o1["checkinOutcome"], "done", "api_token 401 should fall back to cookie session: {}", o1);
        // Verify no request ever sent an empty "Bearer " Authorization header
        for (_m, _p, raw_hdr) in m1.reqs.lock().unwrap().iter() {
            assert!(!raw_hdr.to_ascii_lowercase().contains("authorization: bearer \r\n"), "empty Bearer header leaked: {}", raw_hdr);
        }

        // 2. Veloera precheck queries GET /api/user/check_in_status first (skips POST when already checked in)
        let m2 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/check_in_status", vec![(200, r#"{"success":true,"data":{"checked_in_today":true}}"#)]),
        ]);
        let mut r2 = base_req(m2.port);
        r2["veloera"] = json!(true);
        r2["cookie"] = json!("session=v1");
        let o2 = run_sync(r2);
        assert_eq!(o2["checkinOutcome"], "already", "veloera check_in_status already: {}", o2);
        assert_eq!(m2.reqs.lock().unwrap().iter().filter(|(md,_,_)| md == "POST").count(), 0);

        // 3. Custom ckApi.url starting with ${origin}/... expands cleanly without double-prefixing,
        //    and case-insensitive header override replaces default Authorization without duplicate headers.
        let m3 = mock(vec![
            ("GET /api/user/self", vec![(200, r#"{"success":true,"data":{"quota":500000}}"#)]),
            ("GET /api/user/checkin", vec![(404, "{}")]),
            ("POST /api/custom/claim", vec![(200, r#"{"success":true,"message":"签到成功"}"#)]),
        ]);
        let mut r3 = base_req(m3.port);
        r3["webAccessToken"] = json!("orig-tok");
        r3["ckApi"] = json!({
            "url": "${origin}/api/custom/claim",
            "method": "POST",
            "custom": true,
            "headers": { "authorization": "Custom ${token}" },
            "body": "{\"u\":\"${uid}\"}"
        });
        let o3 = run_sync(r3);
        assert_eq!(o3["checkinOutcome"], "done", "ckApi ${{origin}} url should work: {}", o3);
        let post_reqs: Vec<_> = m3.reqs.lock().unwrap().iter().filter(|(md, p, _)| md == "POST" && p == "/api/custom/claim").cloned().collect();
        assert_eq!(post_reqs.len(), 1, "expected exactly 1 POST /api/custom/claim: {:?}", m3.reqs.lock().unwrap());
        let auth_lines = post_reqs[0].2.lines().filter(|l| l.to_ascii_lowercase().starts_with("authorization:")).count();
        assert_eq!(auth_lines, 1, "duplicate Authorization headers: {}", post_reqs[0].2);
    }

}
