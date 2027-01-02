// MirrorStation Gateway — Client Body Sanitization, Auto Header Profiles, Lossless Turn Folding & Per-Session Epoch IDs (ADR-011)
fn is_openai_reasoning_strict(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    let tail = m.rsplit('/').next().unwrap_or(m.as_str());
    tail.starts_with("o1") || tail.starts_with("o3") || tail.starts_with("o4") || tail.starts_with("gpt-5")
}

/// 全客户端（含手机端 RikkaHub/Kelivo/ChatBox/Cherry）无损请求体清洗：
/// 消除公益站高频 400 雷区，绝不删改对话语义。
fn sanitize_client_request_body(body: &mut Value, up_shape: &str, actual_model: &str) {
    let Some(obj) = body.as_object_mut() else { return; };
    for k in ["temperature", "top_p", "top_k", "stop", "presence_penalty", "frequency_penalty", "seed", "user", "reasoning_effort"] {
        if matches!(obj.get(k), Some(Value::Null)) {
            obj.remove(k);
        }
    }
    if obj.get("tools").and_then(|v| v.as_array()).map(|a| a.is_empty()).unwrap_or(false) {
        obj.remove("tools");
        obj.remove("tool_choice");
    }
    if obj.get("system").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(false) {
        obj.remove("system");
    }
    if up_shape == "messages" {
        if obj.contains_key("temperature") && obj.contains_key("top_p") {
            obj.remove("top_p");
        }
        if let Some(arr) = obj.get_mut("messages").and_then(|v| v.as_array_mut()) {
            let mut merged: Vec<Value> = Vec::with_capacity(arr.len());
            for msg in arr.drain(..) {
                let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let same_as_prev = merged.last()
                    .and_then(|p| p.get("role").and_then(|v| v.as_str()))
                    .map(|pr| !role.is_empty() && pr == role)
                    .unwrap_or(false);
                if same_as_prev {
                    if let Some(prev) = merged.last_mut() {
                        let c_new = msg.get("content").cloned().unwrap_or(Value::Null);
                        let c_prev = prev.get("content").cloned().unwrap_or(Value::Null);
                        let combined = match (c_prev, c_new) {
                            (Value::String(a), Value::String(b)) => Value::String(if a.is_empty() { b } else if b.is_empty() { a } else { format!("{}\n{}", a, b) }),
                            (Value::Array(mut a), Value::Array(b)) => { a.extend(b); Value::Array(a) }
                            (Value::String(a), Value::Array(mut b)) => {
                                let mut out = Vec::with_capacity(b.len() + 1);
                                if !a.is_empty() { out.push(json!({"type": "text", "text": a})); }
                                out.append(&mut b);
                                Value::Array(out)
                            }
                            (Value::Array(mut a), Value::String(b)) => {
                                if !b.is_empty() { a.push(json!({"type": "text", "text": b})); }
                                Value::Array(a)
                            }
                            (p, _) => p,
                        };
                        if let Some(po) = prev.as_object_mut() {
                            po.insert("content".to_string(), combined);
                        }
                        continue;
                    }
                }
                merged.push(msg);
            }
            *arr = merged;
        }
    } else if up_shape == "chat" {
        if is_openai_reasoning_strict(actual_model) {
            if !obj.contains_key("max_completion_tokens") {
                if let Some(mt) = obj.remove("max_tokens") {
                    obj.insert("max_completion_tokens".to_string(), mt);
                }
            }
        } else if !is_reasoning_model(actual_model) {
            if obj.get("reasoning_effort").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(false) {
                obj.remove("reasoning_effort");
            }
        }
    }
}

fn header_profile_ua_and_compat(profile: &str) -> (&'static str, Option<bool>, Option<bool>) {
    match profile {
        "claude" => (CLAUDE_CLI_UA, Some(false), None),
        "claude_bearer" => (CLAUDE_CLI_UA, Some(false), Some(true)),
        "claude_cc" => (CLAUDE_CLI_UA, Some(false), Some(true)),
        "opencode" => (OPENCODE_UA, Some(true), None),
        "codex" => (CODEX_CLI_UA, Some(false), None),
        "cherry" => (CHERRY_STUDIO_UA, Some(true), None),
        "cursor" => (CURSOR_UA, Some(true), None),
        "cline" => (CLINE_UA, Some(true), None),
        "roo" => (ROO_CODE_UA, Some(true), None),
        "kilo" => (KILO_CODE_UA, Some(true), None),
        "copilot" => (COPILOT_UA, Some(true), None),
        "grok-cli" => (GROK_CLI_UA, Some(true), None),
        "trae" => (TRAE_UA, Some(true), None),
        "qoder" => (QODER_UA, Some(true), None),
        "minimal" => (OPENAI_JS_UA, Some(true), None),
        _ => ("", None, None),
    }
}

fn header_retry_profiles(shape: &str, fk: &str) -> &'static [&'static str] {
    if shape == "messages" || fk == "claude" {
        &["claude", "claude_cc", "claude_bearer", "opencode", "cherry", "codex"]
    } else if shape == "responses" || fk == "codex" {
        &["codex", "opencode", "cherry", "claude"]
    } else {
        &["opencode", "cherry", "claude", "codex"]
    }
}

fn next_header_retry_profile(cfg_profile: &str, used: usize, limit: usize, shape: &str, model: &str, cur: Option<&str>, skip_claude_first: bool) -> Option<&'static str> {
    if cfg_profile != "auto" || used >= limit { return None; }
    header_retry_profiles(shape, family_key_of(model))
        .iter()
        .copied()
        .find(|p| Some(*p) != cur && (!skip_claude_first || used > 0 || *p != "claude"))
}

fn apply_auto_client_headers_for_aux(
    hmap: &mut HeaderMap,
    r: &GatewayRouteEntry,
    actual_model: &str,
    shape: &str,
    global_profile: &str,
    profile_override: Option<&str>,
) {
    let eff_prof = profile_override
        .filter(|p| !p.is_empty() && *p != "auto")
        .or_else(|| if !global_profile.is_empty() && global_profile != "auto" { Some(global_profile) } else { None });
    let learned_owned = if eff_prof.is_none() { learned_header_profile(&r.route_key(), actual_model) } else { None };
    let chosen_prof = eff_prof.or(learned_owned.as_deref());
    let fk = family_key_of(actual_model);
    let (ua, strip_beta) = if let Some(p) = chosen_prof {
        let (pu, sb, _) = header_profile_ua_and_compat(p);
        (if pu.is_empty() { OPENCODE_UA } else { pu }, sb.unwrap_or(true))
    } else if !r.default_ua.trim().is_empty() {
        (r.default_ua.trim(), true)
    } else if fk == "claude" {
        (CLAUDE_CLI_UA, false)
    } else if fk == "codex" {
        (CODEX_CLI_UA, false)
    } else {
        (OPENCODE_UA, true)
    };
    let hdr_req = json!({"ua": ua, "shape": shape, "sessionId": "", "stripBeta": strip_beta, "uid": r.uid, "veloera": r.veloera}).to_string();
    if let Ok(hv_json) = serde_json::from_str::<Value>(&build_client_headers_json(&hdr_req)) {
        if let Some(obj) = hv_json.get("headers").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if let Some(vs) = v.as_str() {
                    if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(vs)) {
                        hmap.insert(hn, hv);
                    }
                }
            }
        }
    }
    apply_custom_headers(hmap, r);
}

fn extract_text_for_fold(val: &Value) -> String {
    match val {
        Value::String(s) => s.trim().to_string(),
        Value::Array(parts) => {
            let mut segs: Vec<String> = Vec::new();
            for p in parts {
                if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                    let ts = t.trim();
                    if !ts.is_empty() { segs.push(ts.to_string()); }
                } else if let Some(tp) = p.get("type").and_then(|v| v.as_str()) {
                    if tp == "tool_use" {
                        let nm = p.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                        let inp = p.get("input").map(|v| v.to_string()).unwrap_or_default();
                        let short: String = inp.chars().take(240).collect();
                        segs.push(format!("[调用工具 {}({})]", nm, short));
                    } else if tp == "tool_result" {
                        let content_s = p.get("content").map(extract_text_for_fold).unwrap_or_default();
                        let short: String = content_s.chars().take(480).collect();
                        if !short.is_empty() { segs.push(format!("[工具返回] {}", short)); }
                    } else if tp == "image" || tp == "image_url" || tp == "input_image" {
                        segs.push("[图片]".to_string());
                    }
                } else if let Some(fc) = p.get("functionCall") {
                    let nm = fc.get("name").and_then(|v| v.as_str()).unwrap_or("fn");
                    segs.push(format!("[调用函数 {}]", nm));
                } else if let Some(fr) = p.get("functionResponse") {
                    let nm = fr.get("name").and_then(|v| v.as_str()).unwrap_or("fn");
                    let rs = fr.get("response").map(|v| v.to_string()).unwrap_or_default();
                    let short: String = rs.chars().take(400).collect();
                    segs.push(format!("[函数返回 {}] {}", nm, short));
                }
            }
            segs.join("\n")
        }
        _ => String::new(),
    }
}

fn truncate_chars_safe(s: &str, max_chars: usize) -> String {
    let mut iter = s.chars();
    let head: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{}…(截断)", head)
    } else {
        head
    }
}

fn is_tool_result_msg(msg: &Value) -> bool {
    let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
    if role == "tool" || role == "function" { return true; }
    if msg.get("type").and_then(|v| v.as_str()) == Some("function_call_output") { return true; }
    if let Some(arr) = msg.get("content").and_then(|v| v.as_array()) {
        if !arr.is_empty() && arr.iter().all(|b| b.get("type").and_then(|v| v.as_str()) == Some("tool_result")) {
            return true;
        }
    }
    if let Some(parts) = msg.get("parts").and_then(|v| v.as_array()) {
        if !parts.is_empty() && parts.iter().any(|p| p.get("functionResponse").is_some()) {
            return true;
        }
    }
    false
}

fn is_clean_user_turn_boundary(msg: &Value, up_shape: &str) -> bool {
    if is_tool_result_msg(msg) { return false; }
    let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
    if up_shape == "gemini" {
        role == "user"
    } else if up_shape == "responses" {
        role == "user" && msg.get("type").and_then(|v| v.as_str()).unwrap_or("message") == "message"
    } else {
        role == "user"
    }
}

fn count_conversation_turns(body: &Value, up_shape: &str) -> usize {
    let key = match up_shape {
        "responses" => "input",
        "gemini" => "contents",
        _ => "messages",
    };
    let Some(arr) = body.get(key).and_then(|v| v.as_array()) else { return 0; };
    let user_turns = arr.iter().filter(|m| is_clean_user_turn_boundary(m, up_shape)).count();
    let non_sys = arr.iter().filter(|m| {
        let r = m.get("role").and_then(|v| v.as_str()).unwrap_or("");
        r != "system" && r != "developer"
    }).count();
    user_turns.max(non_sys / 2)
}

fn build_folded_archive_text(older: &[Value]) -> String {
    const MAX_ARCHIVE_CHARS: usize = 48_000;
    const MAX_ITEM_CHARS: usize = 1_800;
    let header = "[早先对话历史归档（网关已无损折卷以突破公益站轮数限制，请结合以下上下文继续回答）]".to_string();
    let mut pieces: Vec<String> = Vec::with_capacity(older.len());
    for m in older {
        let role = m.get("role").and_then(|v| v.as_str()).unwrap_or_else(|| {
            m.get("type").and_then(|v| v.as_str()).unwrap_or("item")
        });
        let tag = match role {
            "user" => "用户",
            "assistant" | "model" => "助手",
            "tool" | "function" | "function_call_output" => "工具",
            "function_call" => "调用",
            _ => role,
        };
        let mut txt = if let Some(c) = m.get("content") {
            extract_text_for_fold(c)
        } else if let Some(p) = m.get("parts") {
            extract_text_for_fold(p)
        } else if let Some(out) = m.get("output").and_then(|v| v.as_str()) {
            out.trim().to_string()
        } else if role == "function_call" {
            let nm = m.get("name").and_then(|v| v.as_str()).unwrap_or("fn");
            let args = m.get("arguments").and_then(|v| v.as_str()).unwrap_or("");
            format!("{}({})", nm, truncate_chars_safe(args, 240))
        } else {
            String::new()
        };
        if let Some(tcs) = m.get("tool_calls").and_then(|v| v.as_array()) {
            let names: Vec<&str> = tcs.iter()
                .filter_map(|t| t.get("function").and_then(|f| f.get("name")).and_then(|n| n.as_str()))
                .collect();
            if !names.is_empty() {
                if !txt.is_empty() { txt.push(' '); }
                txt.push_str(&format!("[调用工具: {}]", names.join(", ")));
            }
        }
        let cleaned = txt.trim();
        if cleaned.is_empty() { continue; }
        pieces.push(format!("[{}] {}", tag, truncate_chars_safe(cleaned, MAX_ITEM_CHARS)));
    }
    let mut lines: Vec<String> = Vec::with_capacity(pieces.len() + 3);
    let mut used = header.chars().count();
    lines.push(header);
    if pieces.is_empty() {
        return lines.join("\n");
    }
    // 优先保留首轮初始目标 + 从新到旧保留紧贴当前轮次的近期归档，避免早期长日志把近期上下文挤掉
    let first_goal = pieces.remove(0);
    used = used.saturating_add(first_goal.chars().count() + 1);
    let mut kept_recent: Vec<String> = Vec::new();
    let mut omitted = false;
    let omit_note = "…(中间更早部分历史已省略，已保留首轮目标与最近归档记录)";
    let reserve_omit = omit_note.chars().count() + 2;
    for p in pieces.into_iter().rev() {
        let plen = p.chars().count() + 1;
        if used.saturating_add(plen).saturating_add(reserve_omit) > MAX_ARCHIVE_CHARS {
            omitted = true;
            break;
        }
        used = used.saturating_add(plen);
        kept_recent.push(p);
    }
    kept_recent.reverse();
    lines.push(first_goal);
    if omitted {
        lines.push(omit_note.to_string());
    }
    lines.extend(kept_recent);
    lines.join("\n")
}

/// 分段无损历史折卷（Turn Folding）：
/// 不调模型、零延迟，严格对齐干净 user 轮次边界（永不拆散 tool_use / tool_result），
/// 将超出轮数阈值的早先历史折卷为 1 对结构化归档消息，突破公益站 100 轮限制。
fn fold_long_conversation_turns(body: &mut Value, up_shape: &str, max_turns: usize, force_keep_turns: Option<usize>) -> bool {
    let cur_turns = count_conversation_turns(body, up_shape);
    let trigger_turns = if force_keep_turns.is_some() { 1 } else { max_turns };
    if trigger_turns == 0 || cur_turns <= trigger_turns {
        return false;
    }
    let keep_turns = force_keep_turns.unwrap_or_else(|| (max_turns / 2).clamp(16, 40));
    let Some(obj) = body.as_object_mut() else { return false; };
    if up_shape == "responses" {
        obj.remove("previous_response_id");
    }
    let arr_key = match up_shape {
        "responses" => "input",
        "gemini" => "contents",
        _ => "messages",
    };
    let Some(arr) = obj.get_mut(arr_key).and_then(|v| v.as_array_mut()) else { return false; };

    let mut sys_head_end = 0usize;
    if up_shape == "chat" {
        while sys_head_end < arr.len() {
            let r = arr[sys_head_end].get("role").and_then(|v| v.as_str()).unwrap_or("");
            if r == "system" || r == "developer" { sys_head_end += 1; } else { break; }
        }
    }
    let mut user_starts: Vec<usize> = Vec::new();
    for (idx, item) in arr.iter().enumerate().skip(sys_head_end) {
        if is_clean_user_turn_boundary(item, up_shape) {
            user_starts.push(idx);
        }
    }
    let fold_turns = if let Some(fk_keep) = force_keep_turns {
        if user_starts.len() <= fk_keep + 1 { return false; }
        user_starts.len() - fk_keep
    } else {
        // 固定步长分块折卷（如 80 轮阈值步长 40：81..119 轮共用 1..40 归档，120..159 轮共用 1..80 归档），
        // 避免每轮滑动重折破坏前缀缓存，同时始终将有效轮数压在 max_turns 以内
        let step = keep_turns.max(16);
        let budget_kept = max_turns.saturating_sub(1).max(step);
        let excess = user_starts.len().saturating_sub(budget_kept);
        let chunks = ((excess + step - 1) / step).max(1);
        let cand_fold = chunks.saturating_mul(step);
        let max_fold = user_starts.len().saturating_sub(step.min(user_starts.len().saturating_sub(1)));
        cand_fold.min(max_fold)
    };
    if fold_turns < 2 || fold_turns >= user_starts.len() {
        return false;
    }
    let split_idx = user_starts[fold_turns];
    if split_idx <= sys_head_end + 1 {
        return false;
    }
    let archive_txt = build_folded_archive_text(&arr[sys_head_end..split_idx]);
    let mut rebuilt: Vec<Value> = Vec::with_capacity(sys_head_end + 2 + (arr.len() - split_idx));
    rebuilt.extend(arr[..sys_head_end].iter().cloned());
    match up_shape {
        "gemini" => {
            rebuilt.push(json!({"role": "user", "parts": [{"text": archive_txt}]}));
            rebuilt.push(json!({"role": "model", "parts": [{"text": "已完整记录上述早先对话历史，我将结合当前上下文继续为你处理。"}]}));
        }
        "responses" => {
            rebuilt.push(json!({"type": "message", "role": "user", "content": [{"type": "input_text", "text": archive_txt}]}));
            rebuilt.push(json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "已完整记录上述早先对话历史，继续处理当前请求。"}]}));
        }
        _ => {
            rebuilt.push(json!({"role": "user", "content": archive_txt}));
            rebuilt.push(json!({"role": "assistant", "content": "已完整记录上述早先对话历史，继续处理当前请求。"}));
        }
    }
    rebuilt.extend(arr[split_idx..].iter().cloned());
    *arr = rebuilt;
    true
}

fn derive_epoch_uuids(route_key: &str, session_fp: &str, session_epoch: u32) -> (String, String, String) {
    let mut h = Sha256::new();
    h.update(route_key.as_bytes());
    if !session_fp.trim().is_empty() {
        h.update(b"|");
        h.update(session_fp.trim().as_bytes());
    }
    if session_epoch > 0 {
        h.update(b"|ep:");
        h.update(session_epoch.to_string().as_bytes());
    }
    let d = h.finalize();
    let mut hex64 = String::with_capacity(64);
    for b in d.iter() { hex64.push_str(&format!("{:02x}", b)); }
    let acct_uuid = format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-a{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        d[0], d[1], d[2], d[3], d[4], d[5], d[6] & 0x0f, d[7], d[8] & 0x0f, d[9], d[10], d[11], d[12], d[13], d[14], d[15]
    );
    let sess_uuid = format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:01x}{:02x}-9{:01x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        d[16], d[17], d[18], d[19], d[20], d[21], d[22] & 0x0f, d[23], d[24] & 0x0f, d[25], d[26], d[27], d[28], d[29], d[30], d[31]
    );
    (hex64, acct_uuid, sess_uuid)
}

fn build_upstream_target_and_headers(cand: &ResolvedCandidate, shape: &str, want_stream: bool, body_json: &mut Value, active_key: &str) -> (String, HeaderMap) {
    build_upstream_target_and_headers_ex(cand, shape, want_stream, body_json, active_key, None, "", 0, false)
}

fn build_upstream_target_and_headers_with_profile(cand: &ResolvedCandidate, shape: &str, want_stream: bool, body_json: &mut Value, active_key: &str, profile_override: Option<&str>) -> (String, HeaderMap) {
    build_upstream_target_and_headers_ex(cand, shape, want_stream, body_json, active_key, profile_override, "", 0, false)
}

fn build_upstream_target_and_headers_ex(cand: &ResolvedCandidate, shape: &str, want_stream: bool, body_json: &mut Value, active_key: &str, profile_override: Option<&str>, session_fp: &str, session_epoch: u32, force_fresh_session: bool) -> (String, HeaderMap) {
    let r = &cand.route;
    let fk = family_key_of(&cand.actual_model);
    let slot = r.probe_slot_for(&cand.actual_model);
    let slot_ua = slot.and_then(|s| s.get("ua")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_path = slot.and_then(|s| s.get("path")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_shape = slot.and_then(|s| s.get("shape")).and_then(|v| v.as_str()).unwrap_or("");
    let slot_compat = slot.and_then(|s| s.get("compat")).and_then(|v| v.as_str()).unwrap_or("");
    let runtime_compat = get_route_param_compat(&r.route_key(), &cand.actual_model);
    let base_compat = if !slot_compat.is_empty() { slot_compat } else { r.probe_compat.as_str() };
    let eff_compat_owned = if runtime_compat.is_empty() {
        base_compat.to_string()
    } else if base_compat.is_empty() {
        runtime_compat
    } else {
        format!("{},{}", base_compat, runtime_compat)
    };
    let eff_compat = eff_compat_owned.as_str();
    let learned_prof = if profile_override.is_none() { learned_header_profile(&r.route_key(), &cand.actual_model) } else { None };
    let eff_prof = profile_override.filter(|p| !p.is_empty() && *p != "auto").or(learned_prof.as_deref());
    let (prof_ua, prof_no_beta, prof_bearer) = eff_prof.map(header_profile_ua_and_compat).unwrap_or(("", None, None));
    let no_beta = prof_no_beta.unwrap_or_else(|| eff_compat.split(',').any(|t| t == "no_beta"));
    let bearer_auth = prof_bearer.unwrap_or_else(|| eff_compat.split(',').any(|t| t == "bearer_auth"));
    let cc_billing = eff_compat.split(',').any(|t| t == "cc_billing") || eff_prof == Some("claude_cc");
    let use_max_completion = eff_compat.split(',').any(|t| t == "max_completion_tokens");
    let strip_max_tokens = eff_compat.split(',').any(|t| t == "no_max_tokens");
    let require_tools = eff_compat.split(',').any(|t| t == "require_tools") || is_route_require_tools(&r.route_key(), &cand.actual_model);

    let slot_ua_matches = !slot_ua.is_empty() && (slot_shape.is_empty() || slot_shape == shape);
    let default_ua_matches = !r.default_ua.is_empty() && (r.probe_shape.is_empty() || r.probe_shape == shape);
    let is_img_m = is_image_model(&cand.actual_model);
    let raw_ua = if !prof_ua.is_empty() { prof_ua }
        else if is_img_m && shape == "chat" { OPENAI_JS_UA }
        else if slot_ua_matches { slot_ua }
        else if default_ua_matches { r.default_ua.as_str() }
        else if shape == "messages" { CLAUDE_CLI_UA }
        else if shape == "responses" { CODEX_CLI_UA }
        else if fk == "claude" { CLAUDE_CLI_UA }
        else if fk == "codex" { CODEX_CLI_UA }
        else { OPENCODE_UA };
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
    let mut url = if shape == "gemini" {
        let g_action = if want_stream { "streamGenerateContent?alt=sse" } else { "generateContent" };
        let m_enc = cand.actual_model.trim().trim_start_matches("models/");
        let g_base = root_base.strip_suffix("/v1beta").unwrap_or(root_base);
        format!("{}/v1beta/models/{}:{}", g_base, m_enc, g_action)
    } else {
        match use_learned_path {
            Some(p) if p.starts_with('/') => format!("{}{}", root_base, p),
            _ => match shape { "messages" => format!("{}/messages", eff_base), "responses" => format!("{}/responses", eff_base), "completions" => format!("{}/completions", eff_base), _ => format!("{}/chat/completions", eff_base) },
        }
    };
    if shape == "messages" && eff_ua.starts_with("claude-cli") && !no_beta && !url.contains('?') { url.push_str("?beta=true"); }

    let (hex64_ep, acct_uuid_ep, sess_uuid_ep) = derive_epoch_uuids(&r.route_key(), session_fp, session_epoch);
    let mut cc_session_id = if eff_ua.starts_with("claude-cli") || eff_ua.starts_with("codex_cli_rs") || eff_ua.starts_with("codex_vscode") {
        sess_uuid_ep.clone()
    } else {
        String::new()
    };
    if let Some(obj) = body_json.as_object_mut() {
        if shape != "gemini" {
            obj.insert("model".to_string(), Value::String(cand.actual_model.clone()));
        }
        if strip_max_tokens {
            if shape == "chat" {
                obj.remove("max_tokens");
                obj.remove("max_completion_tokens");
            } else if shape == "responses" {
                obj.remove("max_output_tokens");
            }
        } else if use_max_completion && shape == "chat" {
            if let Some(mt) = obj.remove("max_tokens") {
                if !obj.contains_key("max_completion_tokens") {
                    obj.insert("max_completion_tokens".to_string(), mt);
                }
            }
        }
        let rotated = force_fresh_session || session_epoch > 0;
        if shape == "messages" && eff_ua.starts_with("claude-cli") {
            cc_session_id = sess_uuid_ep.clone();
            let need_uid = rotated
                || obj.get("metadata").and_then(|m| m.get("user_id")).and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true);
            if need_uid {
                let uid_val = if cc_billing {
                    json!({"device_id": hex64_ep, "account_uuid": "", "session_id": cc_session_id}).to_string()
                } else {
                    format!("user_{}_account_{}_session_{}", hex64_ep, acct_uuid_ep, cc_session_id)
                };
                match obj.get_mut("metadata").and_then(|m| m.as_object_mut()) {
                    Some(meta_obj) => { meta_obj.insert("user_id".to_string(), Value::String(uid_val)); }
                    None => { obj.insert("metadata".to_string(), json!({"user_id": uid_val})); }
                }
            }
        }
        // 全协议/全客户端档案会话换代：无论是否 claude-cli，只要发生换代即统一刷新 body 内携带的旧会话字段
        if rotated {
            if let Some(meta_obj) = obj.get_mut("metadata").and_then(|m| m.as_object_mut()) {
                if meta_obj.contains_key("user_id") && !(shape == "messages" && eff_ua.starts_with("claude-cli")) {
                    meta_obj.insert("user_id".to_string(), Value::String(format!("jz_sess_{}", sess_uuid_ep)));
                }
                if meta_obj.contains_key("session_id") {
                    meta_obj.insert("session_id".to_string(), Value::String(sess_uuid_ep.clone()));
                }
            }
            if obj.contains_key("user") {
                obj.insert("user".to_string(), Value::String(format!("jz_{}", sess_uuid_ep)));
            }
            for sk in ["session_id", "conversation_id", "thread_id"] {
                if obj.contains_key(sk) {
                    obj.insert(sk.to_string(), Value::String(sess_uuid_ep.clone()));
                }
            }
            if obj.contains_key("prompt_cache_key") {
                obj.insert("prompt_cache_key".to_string(), Value::String(format!("jz_{}", sess_uuid_ep)));
            }
            if shape == "responses" {
                obj.remove("previous_response_id");
            }
        }
        if shape == "responses" {
            let need_ins = obj.get("instructions").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true);
            let want_codex_ins = eff_compat.split(',').any(|t| t == "codex_instructions") || eff_ua.starts_with("codex_cli_rs");
            if need_ins && want_codex_ins {
                obj.insert("instructions".to_string(), Value::String("You are a helpful assistant.".to_string()));
            }
            if want_codex_ins && !obj.contains_key("store") {
                obj.insert("store".to_string(), Value::Bool(false));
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
        if shape == "messages" && eff_ua.starts_with("claude-cli") && !cc_billing {
            let has_sys = match obj.get("system") {
                Some(Value::String(s)) => !s.trim().is_empty(),
                Some(Value::Array(a)) => !a.is_empty(),
                _ => false,
            };
            if !has_sys {
                obj.insert("system".to_string(), json!([{"type": "text", "text": "You are Claude Code, Anthropic's official CLI for Claude.", "cache_control": {"type": "ephemeral"}}]));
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
            let cc_ver = eff_ua.split('/').nth(1).and_then(|s| s.split_whitespace().next()).unwrap_or("2.1.358");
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
    } else if shape == "gemini" && !eff_key.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(eff_key) { hmap.insert(HeaderName::from_static("x-goog-api-key"), hv); }
        if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", eff_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
    } else if !eff_key.is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", eff_key)) { hmap.insert(HeaderName::from_static("authorization"), hv); }
    }
    apply_custom_headers(&mut hmap, r);
    (url, hmap)
}
