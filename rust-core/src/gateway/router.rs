#[derive(Clone, Debug)]
struct ResolvedCandidate { route: GatewayRouteEntry, actual_model: String, verified: bool, cooled_down: bool, score_ms: u64, orig_idx: usize }

fn compute_session_fingerprint(req: &ParsedHttpReq, requested_model: &str, body_json: &Value) -> String {
    for hk in ["x-session-id", "x-claude-code-session-id", "session_id", "session-id"] {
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
    let inflight_pen = (in_flight_count(&rk) as u64).saturating_mul(2_200).min(18_000);
    let fair_pen = fairness_use_count(&ck).saturating_mul(120).min(1_200);
    let ewma = LATENCY_MAP.get(&ck).map(|v| *v).unwrap_or_else(|| if r.latency_ms > 0 { r.latency_ms } else { 1800 })
        .saturating_add(rpm_pen)
        .saturating_add(inflight_pen)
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
    let mut eff_raw = raw;
    if let Some(al) = find_model_alias(cfg, raw) {
        if !al.preferred_routes.is_empty() || !al.strategy.trim().is_empty() {
            let st = if al.strategy.trim().is_empty() { cfg.strategy.clone() } else { normalize_strategy(&al.strategy) };
            return (st, al.preferred_routes.clone());
        }
        eff_raw = al.target_model.trim();
    }
    let stripped = strip_route_prefix_for_match(eff_raw);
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
        } else if pat.eq_ignore_ascii_case(inner) || pat.eq_ignore_ascii_case(&stripped) || pat.eq_ignore_ascii_case(eff_raw) {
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

fn resolve_candidates_readonly(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str) -> (Vec<ResolvedCandidate>, bool) {
    resolve_candidates_for_client_inner(cfg, requested_model, session_fp, ResolvePurpose::Chat, None, true)
}

fn resolve_candidates_for(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str, purpose: ResolvePurpose) -> (Vec<ResolvedCandidate>, bool) {
    resolve_candidates_for_client(cfg, requested_model, session_fp, purpose, None)
}

fn resolve_candidates_for_client(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str, purpose: ResolvePurpose, client: Option<&GatewayClientRule>) -> (Vec<ResolvedCandidate>, bool) {
    resolve_candidates_for_client_inner(cfg, requested_model, session_fp, purpose, client, false)
}

fn resolve_candidates_for_client_inner(cfg: &RuntimeConfig, requested_model: &str, session_fp: &str, purpose: ResolvePurpose, client: Option<&GatewayClientRule>, dry_run: bool) -> (Vec<ResolvedCandidate>, bool) {
    let orig_m = requested_model.trim();
    let alias_hit = find_model_alias(cfg, orig_m);
    let req_m = alias_hit.map(|a| a.target_model.as_str()).unwrap_or(orig_m);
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
    let (eff_strategy, pref_routes) = effective_policy_for_model(cfg, orig_m);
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
                let key_low = req_m.to_ascii_lowercase();
                let step = if dry_run {
                    RR_MAP.get(&key_low).map(|v| v.load(Ordering::Relaxed) as usize).unwrap_or(0) % healthy_n
                } else {
                    let counter = RR_MAP.entry(key_low).or_insert_with(|| AtomicU64::new(0));
                    (counter.fetch_add(1, Ordering::Relaxed) as usize) % healthy_n
                };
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

