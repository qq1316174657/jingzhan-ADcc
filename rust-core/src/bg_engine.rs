use crate::http::{execute_http_fetch, next_req_id, HttpFetchRequest};
use crate::protocol::{
    build_client_headers_json, parse_checkin_response_json, parse_models_catalog_json,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BgAccountSyncReq {
    pub st_id: String,
    #[serde(default)]
    pub acct_id: String,
    #[serde(default)]
    pub family: String,
    #[serde(default)]
    pub gen_style: String,
    #[serde(default)]
    pub site_url: String,
    #[serde(default)]
    pub api_base: String,
    #[serde(default)]
    pub cookie: String,
    #[serde(default)]
    pub web_token: String,
    #[serde(default)]
    pub web_access_token: String,
    #[serde(default)]
    pub api_token: String,
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub primary_api_key: String,
    #[serde(default)]
    pub probe_ua: String,
    #[serde(default)]
    pub veloera: bool,
    #[serde(default)]
    pub visit_ck: bool,
    #[serde(default)]
    pub ck_page: String,
    #[serde(default)]
    pub ck_api_url: String,
    #[serde(default)]
    pub ck_api_method: String,
    #[serde(default)]
    pub ck_api_body: String,
    #[serde(default)]
    pub quota_per_unit: f64,
    #[serde(default)]
    pub prev_balance: Option<f64>,
    #[serde(default)]
    pub is_points: bool,
    #[serde(default)]
    pub is_tokens: bool,
    #[serde(default)]
    pub is_vo_cny: bool,
    #[serde(default)]
    pub do_refresh: bool,
    #[serde(default)]
    pub do_probe_key: bool,
    #[serde(default)]
    pub do_checkin: bool,
    #[serde(default)]
    pub proxy_spec: String,
    #[serde(default)]
    pub default_ua: String,
    #[serde(default)]
    pub custom_headers: BTreeMap<String, String>,
}

async fn bg_http_call(
    url: &str,
    method: &str,
    headers: BTreeMap<String, String>,
    body: Option<String>,
    proxy_spec: &str,
    default_ua: &str,
) -> (u16, String, String, String) {
    let resp = execute_http_fetch(HttpFetchRequest {
        req_id: next_req_id("bg-sm"),
        url: url.to_string(),
        method: method.to_string(),
        headers,
        body,
        timeout_ms: 12000,
        max_bytes: 512 * 1024,
        max_redirects: Some(4),
        with_session: false,
        strict_same_origin_redirect: true,
        forbid_cross_origin_307_308: false,
        allow_private_first_hop: true,
        proxy_spec: proxy_spec.to_string(),
        batch_id: String::new(),
        default_ua: default_ua.to_string(),
    })
    .await;
    (resp.status, resp.text, resp.date, resp.error)
}

fn base_auth_headers(req: &BgAccountSyncReq) -> BTreeMap<String, String> {
    let mut h = BTreeMap::new();
    if !req.default_ua.trim().is_empty() {
        h.insert("User-Agent".to_string(), req.default_ua.trim().to_string());
    }
    if !req.cookie.trim().is_empty() {
        h.insert("Cookie".to_string(), req.cookie.trim().to_string());
    }
    for (k, v) in &req.custom_headers {
        if !k.trim().is_empty() && !v.trim().is_empty() {
            h.insert(k.clone(), v.clone());
        }
    }
    h
}

async fn query_balance_rust(req: &BgAccountSyncReq) -> Value {
    let site_orig = origin_of_url(&req.site_url);
    let api_orig = if !req.api_base.trim().is_empty() {
        origin_of_url(&req.api_base)
    } else {
        site_orig.clone()
    };
    let eff_site_orig = if !site_orig.is_empty() { site_orig.clone() } else { api_orig.clone() };
    if eff_site_orig.is_empty() && api_orig.is_empty() {
        return json!({"ok": false, "netError": false});
    }
    let fam = if req.family.trim().is_empty() {
        "newapi"
    } else {
        req.family.trim()
    };
    let qpu = if req.quota_per_unit.is_finite() && req.quota_per_unit > 0.0 {
        req.quota_per_unit
    } else {
        500_000.0
    };
    let mut hd = base_auth_headers(req);

    let (target_url, parse_fam) = if fam == "sub2" {
        if !req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", req.web_token));
        }
        (format!("{}/api/v1/auth/me", api_orig), "sub2")
    } else if fam == "voapi" {
        if req.web_token.is_empty() {
            return json!({"ok": false, "expired": true, "status": 401});
        }
        hd.insert("Authorization".to_string(), format!("Bearer {}", req.web_token));
        (format!("{}/api/user/info", eff_site_orig), "voapi")
    } else if fam == "generic" {
        if !req.web_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", req.web_token));
        }
        (format!("{}/api/user/profile", eff_site_orig), "generic")
    } else {
        if !req.api_token.is_empty() && !req.user_id.is_empty() {
            hd.insert("Authorization".to_string(), req.api_token.clone());
        } else if !req.web_access_token.is_empty() {
            hd.insert("Authorization".to_string(), format!("Bearer {}", req.web_access_token));
        }
        if !req.user_id.is_empty() {
            hd.insert("New-Api-User".to_string(), req.user_id.clone());
            if req.veloera {
                hd.insert("Veloera-User".to_string(), req.user_id.clone());
            }
        }
        (format!("{}/api/user/self", eff_site_orig), "newapi")
    };

    let (status, text, date, err) =
        bg_http_call(&target_url, "GET", hd, None, &req.proxy_spec, &req.default_ua).await;
    if !err.is_empty() || status == 0 {
        return json!({"ok": false, "status": 0, "netError": true, "error": err});
    }
    if is_waf_shielded(status, &text) {
        return json!({"ok": false, "status": status, "wafBlocked": true, "date": date});
    }
    if status == 401 || status == 403 {
        return json!({"ok": false, "status": status, "expired": true, "date": date});
    }
    if (200..300).contains(&status) {
        if let Ok(snap) = serde_json::from_str::<Value>(&parse_station_snapshot_json(parse_fam, &text, qpu)) {
            if snap.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                return json!({
                    "ok": true,
                    "status": status,
                    "balance": snap.get("balance"),
                    "checkedIn": snap.get("checkedIn"),
                    "voCurrency": snap.get("voCurrency"),
                    "date": date
                });
            }
        }
        if let Ok(j) = serde_json::from_str::<Value>(&text) {
            if fam == "voapi" && j.get("code").and_then(|c| c.as_i64()) == Some(2) {
                return json!({"ok": false, "status": status, "expired": true, "date": date});
            }
            if j.get("success").and_then(|v| v.as_bool()) == Some(false) {
                let em = j
                    .get("message")
                    .or_else(|| j.get("msg"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if em.contains("unauth") || em.contains("login") || em.contains("token") || em.contains("未登录") {
                    return json!({"ok": false, "status": status, "expired": true, "date": date});
                }
            }
        }
    }
    json!({"ok": false, "status": status, "netError": status >= 500 || !(200..300).contains(&status), "date": date})
}

async fn probe_api_key_rust(req: &BgAccountSyncReq) -> String {
    let key = req.primary_api_key.trim();
    if key.is_empty() {
        return "nokey".to_string();
    }
    let mut api_base = req.api_base.trim().trim_end_matches('/').to_string();
    if api_base.is_empty() {
        let orig = origin_of_url(&req.site_url);
        if orig.is_empty() {
            return "skip".to_string();
        }
        api_base = format!("{}/v1", orig);
    }
    let url = format!("{}/models", api_base);
    let mut uas: Vec<String> = Vec::new();
    if !req.probe_ua.trim().is_empty() {
        uas.push(req.probe_ua.trim().to_string());
    } else {
        uas.push("OpenAI/JS 4.77.0".to_string());
    }
    for fb in [CODEX_CLI_UA, CLAUDE_CLI_UA, OPENCODE_UA] {
        if !uas.iter().any(|x| x == fb) {
            uas.push(fb.to_string());
        }
    }

    let mut last_status = 0u16;
    for ua in &uas {
        let shape = if ua.starts_with("claude-cli") { "messages" } else { "chat" };
        let hdr_req = json!({
            "ua": ua,
            "shape": shape,
            "stripBeta": false,
            "uid": if req.family == "newapi" || req.family.is_empty() { req.user_id.as_str() } else { "" },
            "veloera": req.veloera
        })
        .to_string();
        let mut hd = BTreeMap::new();
        hd.insert("Authorization".to_string(), format!("Bearer {}", key));
        if let Ok(built) = serde_json::from_str::<Value>(&build_client_headers_json(&hdr_req)) {
            if let Some(obj) = built.get("headers").and_then(|v| v.as_object()) {
                for (k, v) in obj {
                    if let Some(sv) = v.as_str() {
                        hd.insert(k.clone(), sv.to_string());
                    }
                }
            }
        }
        for (k, v) in &req.custom_headers {
            if !k.trim().is_empty() && !v.trim().is_empty() {
                hd.insert(k.clone(), v.clone());
            }
        }
        let (st, txt, _d, err) =
            bg_http_call(&url, "GET", hd, None, &req.proxy_spec, &req.default_ua).await;
        if !err.is_empty() || st == 0 {
            return "net_err".to_string();
        }
        last_status = st;
        if (200..300).contains(&st) {
            if let Ok(cat) = serde_json::from_str::<Value>(&parse_models_catalog_json(&txt)) {
                if cat.get("hasStruct").and_then(|v| v.as_bool()) == Some(true) {
                    return "ok".to_string();
                }
            }
            if let Ok(jv) = serde_json::from_str::<Value>(&txt) {
                let has_err = jv.get("error").map(|v| !v.is_null() && v != &Value::Bool(false)).unwrap_or(false)
                    || jv.get("success").and_then(|v| v.as_bool()) == Some(false);
                if has_err {
                    return "fail".to_string();
                }
            }
            continue;
        }
        if st == 401 {
            return "fail".to_string();
        }
    }
    if last_status == 403 { "fail".to_string() } else { "skip".to_string() }
}

async fn try_checkin_rust(req: &BgAccountSyncReq) -> String {
    let site_orig = origin_of_url(&req.site_url);
    let api_orig = if !req.api_base.trim().is_empty() {
        origin_of_url(&req.api_base)
    } else {
        site_orig.clone()
    };
    let eff_site_orig = if !site_orig.is_empty() { site_orig.clone() } else { api_orig.clone() };
    if eff_site_orig.is_empty() && api_orig.is_empty() {
        return "manual".to_string();
    }
    let fam = if req.family.trim().is_empty() {
        "newapi"
    } else {
        req.family.trim()
    };
    let mut hd = base_auth_headers(req);
    if !eff_site_orig.is_empty() {
        hd.entry("Origin".to_string()).or_insert_with(|| eff_site_orig.clone());
        hd.entry("Referer".to_string()).or_insert_with(|| format!("{}/", eff_site_orig));
    }

    if req.visit_ck && !eff_site_orig.is_empty() {
        let vp = if req.ck_page.trim().is_empty() {
            "/dashboard/overview"
        } else {
            req.ck_page.trim()
        };
        let vurl = if is_http_or_https_url(vp) {
            vp.to_string()
        } else {
            format!("{}/{}", eff_site_orig, vp.trim_start_matches('/'))
        };
        let (st, txt, _d, err) =
            bg_http_call(&vurl, "GET", hd, None, &req.proxy_spec, &req.default_ua).await;
        if !err.is_empty() || st == 0 || is_waf_shielded(st, &txt) {
            return "manual".to_string();
        }
        if st == 401 {
            return "expired".to_string();
        }
        if (200..400).contains(&st) {
            return "done".to_string();
        }
        return "manual".to_string();
    }

    // Inject family auth headers before URL resolution so custom ckApiUrl also receives them
    if fam == "sub2" {
        if !req.web_token.is_empty() {
            hd.entry("Authorization".to_string()).or_insert_with(|| format!("Bearer {}", req.web_token));
        }
    } else if fam == "voapi" {
        if req.web_token.is_empty() && !is_http_or_https_url(&req.ck_api_url) {
            return "expired".to_string();
        }
        if !req.web_token.is_empty() {
            hd.entry("Authorization".to_string()).or_insert_with(|| format!("Bearer {}", req.web_token));
        }
    } else if fam == "generic" {
        if !req.web_token.is_empty() {
            hd.entry("Authorization".to_string()).or_insert_with(|| format!("Bearer {}", req.web_token));
        }
    } else {
        if !req.api_token.is_empty() && !req.user_id.is_empty() {
            hd.entry("Authorization".to_string()).or_insert_with(|| req.api_token.clone());
        } else if !req.web_access_token.is_empty() {
            hd.entry("Authorization".to_string()).or_insert_with(|| format!("Bearer {}", req.web_access_token));
        }
        if !req.user_id.is_empty() {
            hd.entry("New-Api-User".to_string()).or_insert_with(|| req.user_id.clone());
            if req.veloera {
                hd.entry("Veloera-User".to_string()).or_insert_with(|| req.user_id.clone());
            }
        }
    }

    let (url, method, body_opt) = if is_http_or_https_url(&req.ck_api_url) {
        let m = if req.ck_api_method.trim().is_empty() {
            "POST"
        } else {
            req.ck_api_method.trim()
        };
        let b = if req.ck_api_body.is_empty() { None } else { Some(req.ck_api_body.clone()) };
        if b.is_some() && !hd.keys().any(|k| k.eq_ignore_ascii_case("content-type")) {
            hd.insert("Content-Type".to_string(), "application/json".to_string());
        }
        (req.ck_api_url.trim().to_string(), m.to_string(), b)
    } else if fam == "sub2" {
        (format!("{}/api/v1/user/checkin", api_orig), "POST".to_string(), None)
    } else if fam == "voapi" {
        (format!("{}/api/check_in", eff_site_orig), "POST".to_string(), None)
    } else if fam == "generic" && req.gen_style == "chatgpt2api" {
        (format!("{}/api/user/check-in", eff_site_orig), "POST".to_string(), None)
    } else {
        let path = if req.veloera { "/api/user/check_in" } else { "/api/user/checkin" };
        (format!("{}{}", eff_site_orig, path), "POST".to_string(), None)
    };

    let (mut st, mut txt, _d, err) =
        bg_http_call(&url, &method, hd.clone(), body_opt.clone(), &req.proxy_spec, &req.default_ua).await;
    if err.is_empty() && fam == "sub2" && req.ck_api_url.is_empty() && (st == 404 || st == 405) {
        let fb_url = format!("{}/api/checkin", api_orig);
        let (st2, txt2, _d2, err2) =
            bg_http_call(&fb_url, &method, hd, body_opt, &req.proxy_spec, &req.default_ua).await;
        if err2.is_empty() {
            st = st2;
            txt = txt2;
        }
    }
    if !err.is_empty() || st == 0 {
        return "retry".to_string();
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(&parse_checkin_response_json(fam, st as i32, &txt)) {
        match parsed.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
            "done" => return "done".to_string(),
            "already" => return "already".to_string(),
            "expired" => return "expired".to_string(),
            "waf" => return "manual".to_string(),
            _ => {}
        }
    }
    if st >= 500 || st == 429 { "retry".to_string() } else { "manual".to_string() }
}

pub async fn run_bg_account_sync_json(req_json: &str) -> String {
    let req: BgAccountSyncReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": format!("参数错误: {}", e)}).to_string(),
    };

    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    out.insert("stId".to_string(), json!(req.st_id));
    out.insert("acctId".to_string(), json!(if req.acct_id.is_empty() { "default" } else { req.acct_id.as_str() }));

    let mut cur_bal = req.prev_balance;
    let mut expired = false;
    let mut waf_blocked = false;
    let mut net_error = false;
    let mut ref_ok = false;

    if req.do_refresh {
        let br = query_balance_rust(&req).await;
        if let Some(d) = br.get("date").and_then(|v| v.as_str()) {
            if !d.is_empty() {
                out.insert("date".to_string(), json!(d));
            }
        }
        if br.get("wafBlocked").and_then(|v| v.as_bool()) == Some(true) {
            waf_blocked = true;
        } else if br.get("expired").and_then(|v| v.as_bool()) == Some(true) {
            expired = true;
        } else if br.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            if let Some(b) = br.get("balance").and_then(|v| v.as_f64()).filter(|v| v.is_finite()) {
                cur_bal = Some(b);
                ref_ok = true;
            }
            if br.get("checkedIn").and_then(|v| v.as_bool()) == Some(true) {
                out.insert("checkedInHint".to_string(), json!(true));
            }
        } else if br.get("netError").and_then(|v| v.as_bool()) == Some(true) {
            net_error = true;
        }
    }

    if req.do_probe_key && !req.primary_api_key.trim().is_empty() {
        let probe = probe_api_key_rust(&req).await;
        out.insert("apiProbe".to_string(), json!(probe));
    }

    let mut ck_outcome = String::new();
    let mut delta_usd = 0.0f64;
    let mut delta_pts = 0.0f64;
    let mut delta_cny = 0.0f64;

    if req.do_checkin && !expired {
        ck_outcome = try_checkin_rust(&req).await;
        if ck_outcome == "expired" {
            expired = true;
        } else if ck_outcome == "done" {
            let after = query_balance_rust(&req).await;
            if let Some(nb) = after.get("balance").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v >= 0.0) {
                if let Some(prev) = cur_bal {
                    if nb > prev + 0.0001 {
                        let raw_delta = nb - prev;
                        if req.is_points {
                            delta_pts = raw_delta;
                        } else if req.is_vo_cny {
                            delta_cny = raw_delta;
                        } else if !req.is_tokens {
                            delta_usd = raw_delta;
                        }
                    }
                }
                cur_bal = Some(nb);
                ref_ok = true;
                net_error = false;
            }
        }
    }

    if let Some(b) = cur_bal {
        out.insert("balance".to_string(), json!(b));
    }
    out.insert("refOk".to_string(), json!(ref_ok));
    out.insert("expired".to_string(), json!(expired));
    out.insert("wafBlocked".to_string(), json!(waf_blocked));
    out.insert("netError".to_string(), json!(net_error));
    if !ck_outcome.is_empty() {
        out.insert("checkinOutcome".to_string(), json!(ck_outcome));
    }
    if delta_usd > 0.0001 { out.insert("deltaUsd".to_string(), json!(delta_usd)); }
    if delta_pts > 0.0001 { out.insert("deltaPoints".to_string(), json!(delta_pts)); }
    if delta_cny > 0.0001 { out.insert("deltaCny".to_string(), json!(delta_cny)); }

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
}
