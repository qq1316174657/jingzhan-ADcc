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

fn sanitize_model_aliases(mut aliases: Vec<ModelAliasRule>) -> Vec<ModelAliasRule> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for mut a in aliases.drain(..) {
        a.alias = a.alias.trim().to_string();
        a.target_model = a.target_model.trim().to_string();
        if a.alias.is_empty() || a.target_model.is_empty() { continue; }
        let key = a.alias.to_ascii_lowercase();
        if key == "auto" || !seen.insert(key) { continue; }
        if !a.strategy.trim().is_empty() {
            a.strategy = normalize_strategy(&a.strategy);
        }
        a.preferred_routes = a.preferred_routes.into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(16)
            .collect();
        out.push(a);
        if out.len() >= 64 { break; }
    }
    out
}

fn find_model_alias<'a>(cfg: &'a RuntimeConfig, requested_model: &str) -> Option<&'a ModelAliasRule> {
    let raw = requested_model.trim();
    if raw.is_empty() { return None; }
    cfg.model_aliases.iter().find(|a| a.alias.eq_ignore_ascii_case(raw))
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
    max_output_cap: Option<u64>,
    budget_requests: u64,
    budget_tokens: u64,
    upstream_dispatched: bool,
    settled: bool,
}

impl ClientBudgetGuard {
    fn try_reserve(rule: &GatewayClientRule) -> Result<Self, &'static str> {
        Self::try_reserve_for_request(rule, 0, None)
    }

    fn try_reserve_for_request(rule: &GatewayClientRule, est_input_tokens: u64, requested_max_out: Option<u64>) -> Result<Self, &'static str> {
        let cid = rule.id.trim();
        if cid.is_empty() {
            return Ok(Self {
                client_id: String::new(), res_reqs: 0, res_toks: 0, max_output_cap: None,
                budget_requests: 0, budget_tokens: 0, upstream_dispatched: false, settled: true,
            });
        }
        let has_limited_budget = rule.budget_requests > 0 || rule.budget_tokens > 0;
        if has_limited_budget && (STATE_FILE_CORRUPT.load(Ordering::Acquire) || STATE_PERSIST_FAILED.load(Ordering::Acquire)) {
            return Err("客户端预算账本损坏或持久化不可写，已安全拒绝有限预算请求");
        }
        let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
        let mut ent = CLIENT_USAGE_MAP.entry(cid.to_string()).or_insert_with(ClientUsageRecord::default);
        if rule.budget_requests > 0
            && ent.requests.saturating_add(ent.reserved_requests).saturating_add(1) > rule.budget_requests
        {
            return Err("客户端请求次数预算已耗尽");
        }
        let (res_toks, max_output_cap) = if rule.budget_tokens > 0 {
            let committed = ent.tokens.saturating_add(ent.reserved_tokens);
            let remaining = rule.budget_tokens.saturating_sub(committed);
            let base_res = rule.reserve_tokens_per_req.max(1).min(rule.budget_tokens);
            if est_input_tokens == 0 && requested_max_out.is_none() {
                if remaining < base_res {
                    return Err("客户端 Token 预算已耗尽（含并发在途预扣）");
                }
                (base_res, Some(base_res))
            } else {
                let min_need = est_input_tokens.saturating_add(1);
                if remaining < min_need {
                    return Err("客户端剩余 Token 预算不足以容纳本次请求输入与输出");
                }
                let avail_for_out = remaining.saturating_sub(est_input_tokens);
                let want_out = requested_max_out.unwrap_or(base_res).max(1);
                let eff_out_cap = want_out.min(avail_for_out).max(1);
                let reserve = est_input_tokens.saturating_add(eff_out_cap).min(remaining);
                (reserve, Some(eff_out_cap))
            }
        } else {
            (0, None)
        };
        ent.reserved_requests = ent.reserved_requests.saturating_add(1);
        ent.reserved_tokens = ent.reserved_tokens.saturating_add(res_toks);
        Ok(Self {
            client_id: cid.to_string(),
            res_reqs: 1,
            res_toks,
            max_output_cap,
            budget_requests: rule.budget_requests,
            budget_tokens: rule.budget_tokens,
            upstream_dispatched: false,
            settled: false,
        })
    }

    fn mark_upstream_sent(&mut self) {
        self.upstream_dispatched = true;
    }

    fn settle_inner(&mut self, actual_tokens: u64) {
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

    fn settle(mut self, actual_tokens: u64) {
        self.settle_inner(actual_tokens);
    }

    fn settle_on_client_abort(self) {
        let charge_toks = self.res_toks;
        self.settle(charge_toks);
    }
}

impl Drop for ClientBudgetGuard {
    fn drop(&mut self) {
        if self.settled || self.client_id.is_empty() { return; }
        if self.upstream_dispatched {
            let charge = self.res_toks;
            self.settle_inner(charge);
            return;
        }
        let _lk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
        if let Some(mut ent) = CLIENT_USAGE_MAP.get_mut(&self.client_id) {
            ent.reserved_requests = ent.reserved_requests.saturating_sub(self.res_reqs);
            ent.reserved_tokens = ent.reserved_tokens.saturating_sub(self.res_toks);
        }
        self.settled = true;
    }
}

fn cap_request_tokens_to_budget(body: &mut Value, up_shape: &str, max_out: u64) {
    if max_out == 0 { return; }
    let Some(obj) = body.as_object_mut() else { return; };
    let cap_u64 = |v: Option<&Value>| -> u64 {
        v.and_then(|x| x.as_u64()).map(|n| n.min(max_out)).unwrap_or(max_out).max(1)
    };
    if up_shape == "gemini" {
        let gc = obj.entry("generationConfig".to_string()).or_insert_with(|| json!({}));
        if let Some(gco) = gc.as_object_mut() {
            let eff = cap_u64(gco.get("maxOutputTokens"));
            gco.insert("maxOutputTokens".to_string(), json!(eff));
        }
    } else if up_shape == "responses" {
        let eff = cap_u64(obj.get("max_output_tokens"));
        obj.insert("max_output_tokens".to_string(), json!(eff));
    } else if up_shape == "messages" {
        let eff = cap_u64(obj.get("max_tokens"));
        obj.insert("max_tokens".to_string(), json!(eff));
    } else if obj.contains_key("max_completion_tokens") {
        let eff = cap_u64(obj.get("max_completion_tokens"));
        obj.insert("max_completion_tokens".to_string(), json!(eff));
    } else {
        let eff = cap_u64(obj.get("max_tokens"));
        obj.insert("max_tokens".to_string(), json!(eff));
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
static STATE_PERSIST_FAILED: AtomicBool = AtomicBool::new(false);
static STATE_PERSIST_SEQ: AtomicU64 = AtomicU64::new(0);
static STATE_PERSIST_LOCK: Lazy<std::sync::Mutex<()>> = Lazy::new(|| std::sync::Mutex::new(()));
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
    let raw = match fs::read_to_string(trimmed) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            STATE_FILE_CORRUPT.store(false, Ordering::Release);
            STATE_PERSIST_FAILED.store(false, Ordering::Release);
            return;
        }
        Err(_) => {
            STATE_FILE_CORRUPT.store(true, Ordering::Release);
            return;
        }
    };
    if raw.trim().is_empty() {
        STATE_FILE_CORRUPT.store(false, Ordering::Release);
        STATE_PERSIST_FAILED.store(false, Ordering::Release);
        return;
    }
    let parsed: PersistedGatewayState = match serde_json::from_str(&raw) {
        Ok(p) => {
            STATE_FILE_CORRUPT.store(false, Ordering::Release);
            STATE_PERSIST_FAILED.store(false, Ordering::Release);
            p
        }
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
    if STATE_FILE_CORRUPT.load(Ordering::Acquire) { return; }
    let _persist_lk = match STATE_PERSIST_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
    if STATE_FILE_CORRUPT.load(Ordering::Acquire) { return; }
    let path = match STATE_FILE_PATH.read() {
        Ok(g) if !g.is_empty() => g.clone(),
        _ => return,
    };
    let now = now_ms();
    if !force {
        let prev = LAST_STATE_SAVE_MS.load(Ordering::Relaxed);
        if now.saturating_sub(prev) < 2000 { return; }
    }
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
    {
        let _blk = match CLIENT_BUDGET_LOCK.lock() { Ok(g) => g, Err(p) => p.into_inner() };
        for ent in CLIENT_USAGE_MAP.iter() {
            if client_usage.len() >= 128 { break; }
            let mut rec = ent.value().clone();
            rec.reserved_requests = 0;
            rec.reserved_tokens = 0;
            if rec.requests > 0 || rec.tokens > 0 {
                client_usage.insert(ent.key().clone(), rec);
            }
        }
    }
    let payload = match serde_json::to_string(&PersistedGatewayState { learned_shapes, stream_only, breakers, client_usage }) {
        Ok(s) => s,
        Err(_) => { STATE_PERSIST_FAILED.store(true, Ordering::Release); return; }
    };
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        if fs::create_dir_all(parent).is_err() {
            STATE_PERSIST_FAILED.store(true, Ordering::Release);
            return;
        }
    }
    let seq = STATE_PERSIST_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = format!("{}.tmp.{}.{}", path, now, seq);
    let write_ok = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&tmp)
        .and_then(|mut f| {
            use std::io::Write;
            f.write_all(payload.as_bytes())?;
            f.sync_all()
        })
        .is_ok();
    if write_ok && fs::rename(&tmp, &path).is_ok() {
        STATE_PERSIST_FAILED.store(false, Ordering::Release);
        LAST_STATE_SAVE_MS.store(now, Ordering::Relaxed);
    } else {
        let _ = fs::remove_file(&tmp);
        STATE_PERSIST_FAILED.store(true, Ordering::Release);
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
    if route.is_probe_stream_only(actual_model) { return true; }
    if let Ok(u) = url::Url::parse(route.api_base.trim()) {
        if let Some(h) = u.host_str() {
            let hl = h.to_ascii_lowercase();
            if hl == "api.xingchiapi.com" || hl.ends_with(".xingchiapi.com") {
                return true;
            }
        }
    }
    false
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
    } else if !ok && SELF_TEST_ACTIVE.load(Ordering::Relaxed) == 0 && matches!(status, 401 | 404) && !model.trim().is_empty() {
        // G-P1-1: 真实请求遇 401/404 立刻淘汰 LIVE_VERIFIED_MAP 过期实况，防陈旧缓存覆盖新失败
        LIVE_VERIFIED_MAP.remove(&live_verified_key(st_id, acct_id, model));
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

