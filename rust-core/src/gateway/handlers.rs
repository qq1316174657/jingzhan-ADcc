async fn handle_embeddings_proxy(stream: &mut GwStream, peer: SocketAddr, req: &ParsedHttpReq, cfg: &RuntimeConfig, auth_ctx: &ClientAuthContext) {
    let t0 = now_ms();
    let (mut rd, mut wr) = tokio::io::split(&mut *stream);
    let body_json: Value = match serde_json::from_slice(&req.body) {
        Ok(v) => v,
        Err(e) => { write_json_error(&mut wr, 400, "invalid_request_error", &format!("请求体 JSON 格式错误: {}", e)).await; return; }
    };
    let requested_model_raw = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model_raw.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    let requested_model = requested_model_raw.strip_prefix("models/").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(requested_model_raw);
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
    let _active_emb_guard = ActiveRequestGuard::begin(&req.path, &requested_model, false, &auth_ctx.client_name);
    for cand in candidates.iter().take(if cfg.failover { candidates.len() } else { 1 }) {
        _active_emb_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &trail.join(" -> "));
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
                    .header(reqwest::header::USER_AGENT, if cand.route.default_ua.is_empty() { OPENAI_JS_UA } else { cand.route.default_ua.as_str() })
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
                        if (200..300).contains(&status) {
                            if let Some(ref mut g) = budget_guard { g.mark_upstream_sent(); }
                        }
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
                                if let Some(g) = budget_guard.take() {
                                    let settle_toks = if emb_toks > 0 { emb_toks } else { g.res_toks };
                                    g.settle(settle_toks);
                                }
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
    let requested_model_raw = body_json.get("model").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if requested_model_raw.is_empty() { write_json_error(&mut wr, 400, "invalid_request_error", "请求体缺少 model 字段").await; return; }
    let requested_model = requested_model_raw.strip_prefix("models/").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(requested_model_raw);
    if let Some(ref c) = auth_ctx.client {
        if !client_allows_model(c, &requested_model) {
            write_json_error(&mut wr, 403, "client_model_forbidden", &format!("当前客户端密钥无权访问模型「{}」", requested_model)).await;
            return;
        }
    }
    let est_in_toks = ((req.body.len() / 3) as u64).max(1);
    let req_max_out = body_json.get("max_completion_tokens")
        .or_else(|| body_json.get("max_tokens"))
        .or_else(|| body_json.get("max_output_tokens"))
        .and_then(|v| v.as_u64());
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve_for_request(c, est_in_toks, req_max_out) {
            Ok(g) => Some(g),
            Err(msg) => { write_json_error(&mut wr, 429, "client_budget_exceeded", msg).await; return; }
        }
    } else { None };
    let want_stream = body_json.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
    let session_fp = compute_session_fingerprint(req, &requested_model, &body_json);
    let (policy_used, _) = effective_policy_for_model(cfg, &requested_model);
    let (mut candidates, affinity_hit) = resolve_candidates_for_client(cfg, &requested_model, &session_fp, ResolvePurpose::Chat, auth_ctx.client.as_ref());
    filter_candidates_for_client(&mut candidates, auth_ctx.client.as_ref());
    let alias_same_proto = find_model_alias(cfg, &requested_model).map(|a| a.prefer_same_protocol || a.target_model.eq_ignore_ascii_case("auto")).unwrap_or(false);
    if requested_model.eq_ignore_ascii_case("auto") || alias_same_proto {
        prefer_same_protocol_for_bare_auto(&mut candidates, cfg, client_shape, affinity_hit);
    }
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

    let _active_req_guard = ActiveRequestGuard::begin(&req.path, &requested_model, want_stream, &auth_ctx.client_name);
    'cand_loop: for (idx, cand_ref) in candidates.iter().take(max_tries).enumerate() {
        let mut cand = cand_ref.clone();
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let has_backup = cfg.failover && idx + 1 < max_tries;
        let shape_plan = build_shape_plan(&cand, client_shape, cfg.cross_protocol);
        let rk = cand.route.route_key();
        let _in_flight_guard = RouteInFlightGuard::acquire(&rk);
        let mut ck = format!("{}|{}", rk, cand.actual_model);
        _active_req_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &attempt_trail.join(" -> "));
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
            let mut single_model_retried = false;
            let mut tools_retried = false;
            let mut param_fixes_used: usize = 0;
            let mut redirect_override: Option<String> = None;
            let mut redirects_used: usize = 0;
            let mut stale_conn_retried = false;
            let mut hdr_profile_override: Option<String> = if cfg.client_header_profile != "auto" && !cfg.client_header_profile.is_empty() {
                Some(cfg.client_header_profile.clone())
            } else { None };
            let mut hdr_rotations_used: usize = 0;
            let mut turn_limit_retried = false;
            let mut force_fresh_session = false;
            let mut force_turn_fold = false;

            for _inner_try in 0..(10 + max_key_tries) {
                let active_key = key_pool.get(key_idx).map(|s| s.as_str()).unwrap_or(cand.route.api_key.as_str());
                let eff_up_stream = want_stream || force_up_stream;
                let mut out_body = if client_shape == "messages" && up_shape == "chat" {
                    translate_anthropic_req_to_openai(&body_json, &cand.actual_model)
                } else if client_shape == "messages" && up_shape == "responses" {
                    translate_anthropic_req_to_responses(&body_json, &cand.actual_model, eff_up_stream)
                } else if client_shape == "messages" && up_shape == "gemini" {
                    match translate_anthropic_req_to_gemini(&body_json, &cand.actual_model) {
                        Ok(v) => v,
                        Err(err) => {
                            let err_msg = err.message().to_string();
                            let err_body = json!({"error": {"type": "invalid_request_error", "message": err_msg}}).to_string().into_bytes();
                            last_err_status = 400;
                            last_err_body = err_body;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            if err.is_protocol_unsupported() {
                                attempt_trail.push(format!("{}(gemini-unsupported)", cand.route.st_name));
                                switch_next_shape = true;
                                break;
                            }
                            if !budget_guard.as_ref().map(|g| g.upstream_dispatched).unwrap_or(false) {
                                write_json_error(&mut wr, 400, "invalid_request_error", &err_msg).await;
                                return;
                            }
                            break 'cand_loop;
                        }
                    }
                } else if client_shape == "chat" && up_shape == "messages" {
                    translate_openai_req_to_anthropic(&body_json, &cand.actual_model)
                } else if client_shape == "chat" && up_shape == "responses" {
                    translate_openai_chat_req_to_responses(&body_json, &cand.actual_model, eff_up_stream)
                } else if client_shape == "chat" && up_shape == "gemini" {
                    match translate_openai_req_to_gemini(&body_json, &cand.actual_model) {
                        Ok(v) => v,
                        Err(err) => {
                            let err_msg = err.message().to_string();
                            let err_body = json!({"error": {"type": "invalid_request_error", "message": err_msg}}).to_string().into_bytes();
                            last_err_status = 400;
                            last_err_body = err_body;
                            last_err_ct = "application/json; charset=utf-8".to_string();
                            if err.is_protocol_unsupported() {
                                attempt_trail.push(format!("{}(gemini-unsupported)", cand.route.st_name));
                                switch_next_shape = true;
                                break;
                            }
                            if !budget_guard.as_ref().map(|g| g.upstream_dispatched).unwrap_or(false) {
                                write_json_error(&mut wr, 400, "invalid_request_error", &err_msg).await;
                                return;
                            }
                            break 'cand_loop;
                        }
                    }
                } else {
                    let mut cloned = body_json.clone();
                    if up_shape == "chat" {
                        normalize_chat_messages_developer_role(&mut cloned);
                    }
                    cloned
                };
                if eff_up_stream && up_shape != "gemini" {
                    if let Some(obj) = out_body.as_object_mut() {
                        obj.insert("stream".to_string(), Value::Bool(true));
                    }
                }
                sanitize_client_request_body(&mut out_body, up_shape, &cand.actual_model);
                if let Some(cap_out) = budget_guard.as_ref().and_then(|g| g.max_output_cap) {
                    cap_request_tokens_to_budget(&mut out_body, up_shape, cap_out);
                }
                if cfg.turn_limit_guard {
                    if force_turn_fold {
                        let _ = fold_long_conversation_turns(&mut out_body, up_shape, 24, Some(24));
                    } else if cfg.turn_fold_threshold > 0 {
                        let _ = fold_long_conversation_turns(&mut out_body, up_shape, cfg.turn_fold_threshold as usize, None);
                    }
                }
                let eff_epoch = if cfg.turn_limit_guard { current_session_epoch(&rk, &session_fp) } else { 0 };
                let (built_url, mut hmap) = build_upstream_target_and_headers_ex(&cand, up_shape, eff_up_stream, &mut out_body, active_key, hdr_profile_override.as_deref(), &session_fp, eff_epoch, force_fresh_session);
                _active_req_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &attempt_trail.join(" -> "));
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
                    if param_fixes_used < 2 {
                        if let Some(pfix) = detect_param_compat_fix(status, &err_bytes, up_shape) {
                            let cur_pc = get_route_param_compat(&rk, &cand.actual_model);
                            if !cur_pc.split(',').any(|t| t == pfix) {
                                record_route_param_compat(&rk, &cand.actual_model, pfix);
                                param_fixes_used += 1;
                                attempt_trail.push(format!("{}({}->fix:{})", cand.route.st_name, status, pfix));
                                continue;
                            }
                        }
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
                            if let Some(next_p) = next_header_retry_profile(&cfg.client_header_profile, hdr_rotations_used, 2, up_shape, &cand.actual_model, hdr_profile_override.as_deref(), true) {
                                hdr_rotations_used += 1; hdr_profile_override = Some(next_p.to_string());
                                attempt_trail.push(format!("{}({}->hdr:{})", cand.route.st_name, status, next_p));
                                continue;
                            }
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
                            if let Some(next_p) = next_header_retry_profile(&cfg.client_header_profile, hdr_rotations_used, 1, up_shape, &cand.actual_model, hdr_profile_override.as_deref(), false) {
                                hdr_rotations_used += 1; hdr_profile_override = Some(next_p.to_string());
                                attempt_trail.push(format!("{}({}->hdr:{})", cand.route.st_name, status, next_p));
                                continue;
                            }
                            record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS / 3, retry_after_ms, false);
                            attempt_trail.push(format!("{}(403-env)", cand.route.st_name));
                            last_err_status = status;
                            last_failover_ok = true;
                        }
                        UpstreamErrClass::ModelGone => {
                            let is_single_follow_candidate = status == 404
                                && !single_model_retried
                                && (cand.route.models.len() <= 2
                                    || cand.route.api_base.to_ascii_lowercase().contains("xingchiapi.com"));
                            if is_single_follow_candidate {
                                single_model_retried = true;
                                if let Some(followed) = probe_single_upstream_chat_model(
                                    &client,
                                    &cand.route,
                                    active_key,
                                    hdr_profile_override.as_deref(),
                                    &cand.actual_model,
                                ).await {
                                    cand.actual_model = followed.clone();
                                    last_actual = followed.clone();
                                    ck = format!("{}|{}", rk, cand.actual_model);
                                    attempt_trail.push(format!("{}(404->follow:{})", cand.route.st_name, cand.actual_model));
                                    _active_req_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &attempt_trail.join(" -> "));
                                    continue;
                                }
                            }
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
                        UpstreamErrClass::SessionTurnLimit => {
                            if cfg.turn_limit_guard && !turn_limit_retried {
                                turn_limit_retried = true;
                                force_fresh_session = true;
                                force_turn_fold = true;
                                let next_ep = bump_session_epoch(&rk, &session_fp);
                                attempt_trail.push(format!("{}({}->sess#{}+fold)", cand.route.st_name, status, next_ep));
                                continue;
                            }
                            clear_affinity_for_route(&session_fp, &rk);
                            attempt_trail.push(format!("{}(turn-limit)", cand.route.st_name));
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

                if let Some(ref mut g) = budget_guard { g.mark_upstream_sent(); }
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
                    let mut first_sse_chunk_at: Option<u64> = None;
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
                                if first_sse_chunk_at.is_none() { first_sse_chunk_at = Some(now_ms()); }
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
                    let ttft_ms = first_sse_chunk_at.unwrap_or_else(now_ms).saturating_sub(req_t0);
                    _active_req_guard.mark_streaming(ttft_ms, "streaming");
                    let is_internal_self_test = peer.ip().is_loopback()
                        && SELF_TEST_ACTIVE.load(Ordering::Relaxed) > 0
                        && req.headers.get("x-mirror-self-test").map(|v| v.trim() == "1").unwrap_or(false);
                    // P1 健康误记：流式健康与 ok_requests 均延迟到终局完整（或自检首字达标主动停流）后再记
                    attempt_trail.push(if translated_tag.is_empty() { format!("{}(200)", cand.route.st_name) } else { format!("{}(200,{})", cand.route.st_name, translated_tag) });
                    let trail_str = attempt_trail.join(" -> ");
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
                    for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&sanitize_http_header_value(v)); head.push_str("\r\n"); }
                    head.push_str("\r\n");
                    let stream_tail_tap = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
                    let mut byte_stream = TailTapStream { inner: byte_stream, tail: stream_tail_tap.clone() };
                    if write_all_bounded(&mut wr, head.as_bytes()).await {
                        let _ = flush_bounded(&mut wr).await;
                        let client_write_failed = Arc::new(std::sync::atomic::AtomicBool::new(false));
                        let mut probe_wr = ClientWriteProbe { inner: &mut wr, write_failed: client_write_failed.clone() };
                        let pump_res = tokio::select! {
                            _ = wait_client_closed(&mut rd) => None,
                            toks = async {
                                if client_shape == "messages" && up_shape == "chat" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_openai_to_anthropic(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_openai_to_anthropic(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else if client_shape == "messages" && up_shape == "responses" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_responses_to_anthropic(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_responses_to_anthropic(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else if client_shape == "chat" && up_shape == "messages" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_anthropic_to_openai(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_anthropic_to_openai(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else if client_shape == "chat" && up_shape == "responses" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_responses_to_openai(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_responses_to_openai(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else if client_shape == "chat" && up_shape == "gemini" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_gemini_to_openai(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_gemini_to_openai(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else if client_shape == "messages" && up_shape == "gemini" {
                                    if sniff_eof {
                                        let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                        stream_translate_gemini_to_anthropic(&mut probe_wr, &first_bytes, empty_s, &requested_model, eff_idle_secs).await
                                    } else {
                                        stream_translate_gemini_to_anthropic(&mut probe_wr, &first_bytes, byte_stream, &requested_model, eff_idle_secs).await
                                    }
                                } else {
                                    let mut tail: Vec<u8> = first_bytes.clone();
                                    let mut abnormal = false;
                                    // P1 滴灌总截止：透传泵总时长封顶
                                    let pump_deadline = std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS);
                                    if first_bytes.is_empty() || write_chunk(&mut probe_wr, &first_bytes).await {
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
                                                        if !write_chunk(&mut probe_wr, &bytes).await { client_write_failed.store(true, Ordering::Relaxed); abnormal = true; break; }
                                                    }
                                                    Ok(Some(Ok(_))) => {}
                                                    Ok(Some(Err(_))) => { abnormal = true; break; }
                                                    Ok(None) => break,
                                                    Err(_) => {
                                                        if std::time::Instant::now() >= idle_deadline || std::time::Instant::now() >= pump_deadline {
                                                            abnormal = true; break;
                                                        }
                                                        if !write_chunk(&mut probe_wr, b": keepalive\n\n").await { client_write_failed.store(true, Ordering::Relaxed); abnormal = true; break; }
                                                    }
                                                }
                                            }
                                        }
                                    } else {
                                        client_write_failed.store(true, Ordering::Relaxed);
                                        abnormal = true;
                                    }
                                    let stream_complete = !abnormal && sse_bytes_has_terminal(&tail);
                                    if !stream_complete && !client_write_failed.load(Ordering::Relaxed) {
                                        let err_ev = if client_shape == "messages" { sse_trunc_error_anthropic() } else { sse_trunc_error_openai() };
                                        let _ = write_chunk(&mut probe_wr, &err_ev).await;
                                    }
                                    let (pt_pass, ct_pass) = extract_sse_usage_from_bytes(&first_bytes, &tail);
                                    (pt_pass, ct_pass, stream_complete)
                                }
                            } => Some(toks),
                        };
                        drop(probe_wr);
                        if let Some((pt, ct2, stream_complete)) = pump_res {
                            prompt_toks = pt; comp_toks = ct2;
                            let client_write_err = client_write_failed.load(Ordering::Relaxed);
                            if client_write_err && !stream_complete {
                                // G-P0-1: 客户端写入失败/提前断连绝不误熔断健康上游，且按客户端中止扣费防白嫖
                                client_aborted_after_head = true;
                                stream_ok = false;
                            } else if stream_complete {
                                record_success_health(&rk, &ck, ttft_ms);
                                record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                                if hdr_rotations_used > 0 { if let Some(ref p) = hdr_profile_override { record_learned_header_profile(&rk, &cand.actual_model, p); } }
                                if cfg.turn_limit_guard {
                                    let rot_at = if cfg.turn_fold_threshold > 0 { cfg.turn_fold_threshold } else { 85 };
                                    record_session_epoch_turn(&rk, &session_fp, rot_at);
                                }
                                record_fairness_hit(&ck);
                                if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
                                if cfg.affinity && !session_fp.is_empty() {
                                    AFFINITY_MAP.insert(session_fp.clone(), (rk.clone(), now_ms() + AFFINITY_TTL_MS));
                                    if AFFINITY_MAP.len() > 256 { let now_c = now_ms(); AFFINITY_MAP.retain(|_, (_, exp)| *exp > now_c); }
                                }
                                stream_ok = true;
                                let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                                let _ = flush_bounded(&mut wr).await;
                            } else {
                                breaker_record_fail(&ck, "sse-truncated", BREAKER_OPEN_MS, false);
                                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
                                stream_ok = false;
                                let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                                let _ = flush_bounded(&mut wr).await;
                            }
                        } else {
                            client_aborted_after_head = true;
                        }
                    } else {
                        client_aborted_after_head = true;
                    }
                    // 内部连通自检在收到首个可见 SSE 增量后即主动关流以秒级出结论，
                    // 此时并非客户端异常中断，而是自检首字达标成功；避免总控显示「自检通过」而日志却报 499 红色异常。
                    let self_test_early_ok = is_internal_self_test
                        && client_aborted_after_head
                        && !stream_ok
                        && !SELF_TEST_CANCEL.load(Ordering::SeqCst);
                    if self_test_early_ok {
                        client_aborted_after_head = false;
                        stream_ok = true;
                        record_success_health(&rk, &ck, ttft_ms);
                        record_learned_shape(&rk, &ck, &cand.actual_model, up_shape);
                        record_fairness_hit(&ck);
                        if !active_key.is_empty() { KEY_COOLDOWN_MAP.remove(&key_cooldown_id(&rk, active_key)); }
                    }
                    if stream_ok {
                        let st_r = GW_STATE.read().await;
                        st_r.ok_requests.fetch_add(1, Ordering::Relaxed);
                        if failover_used { st_r.failover_count.fetch_add(1, Ordering::Relaxed); }
                        if used_affinity { st_r.affinity_hits.fetch_add(1, Ordering::Relaxed); }
                        if is_translated { st_r.translated_count.fetch_add(1, Ordering::Relaxed); }
                    }
                    let total_ms = now_ms().saturating_sub(t0);
                    let total_toks = prompt_toks.saturating_add(comp_toks);
                    if stream_ok {
                        if let Some(g) = budget_guard.take() {
                            let settle_toks = if total_toks > 0 { total_toks } else { g.res_toks };
                            g.settle(settle_toks);
                        }
                    } else if let Some(g) = budget_guard.take() {
                        let charge_toks = total_toks.max(g.res_toks);
                        g.settle(charge_toks);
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
                    let final_stream_status = if stream_ok { status } else if client_aborted_after_head { 499 } else { 502 };
                    let log_client_name = if is_internal_self_test && auth_ctx.client_name == "master" {
                        "网关自检".to_string()
                    } else {
                        auth_ctx.client_name.clone()
                    };
                    record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, final_stream_status, total_ms, is_translated, prompt_toks, comp_toks);
                    let tapped_tail = stream_tail_tap.lock().map(|g| g.clone()).unwrap_or_default();
                    let stream_cached_toks = extract_sse_cached_tokens_from_bytes(&first_bytes, &tapped_tail);
                    let stream_route_mode = if is_translated { format!("跨协议 {}", translated_tag) } else { format!("同协议直通 ({})", up_shape) };
                    let stream_fin = if stream_ok { "stop".to_string() } else if client_aborted_after_head { "client_abort".to_string() } else { "truncated".to_string() };
                    push_log(GatewayLogItem {
                        at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                        station_name: cand.route.st_name.clone(), status: final_stream_status, ms: total_ms, attempts: log_trail_str,
                        failover_used, affinity_hit: used_affinity, stream: true, translated: translated_tag, client_ip: peer.ip().to_string(),
                        ttft_ms, prompt_tokens: prompt_toks, completion_tokens: comp_toks, total_tokens: total_toks,
                        failover_reason: fo_reason, client_name: log_client_name, policy_used: policy_used.clone(),
                        error_summary: if stream_ok { String::new() } else if client_aborted_after_head { "客户端主动中断流式连接".to_string() } else { "上游流式响应中途截断（未收到终局事件）".to_string() },
                        cached_tokens: stream_cached_toks, finish_reason: stream_fin, route_mode: stream_route_mode,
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
                    let mut first_sse_chunk_at: Option<u64> = None;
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
                                if first_sse_chunk_at.is_none() { first_sse_chunk_at = Some(now_ms()); }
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
                    _active_req_guard.mark_streaming(first_sse_chunk_at.unwrap_or_else(now_ms).saturating_sub(req_t0), "aggregating");
                    let agg_opt = tokio::select! {
                        _ = wait_client_closed(&mut rd) => None,
                        v = async {
                            if sniff_eof {
                                let empty_s = futures_util::stream::empty::<Result<Vec<u8>, std::io::Error>>();
                                if up_shape == "messages" {
                                    collect_anthropic_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                } else if up_shape == "responses" {
                                    collect_responses_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                } else if up_shape == "gemini" {
                                    collect_gemini_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                } else {
                                    collect_openai_sse_to_json(&first_bytes, empty_s, &cand.actual_model, eff_idle_secs).await
                                }
                            } else if up_shape == "messages" {
                                collect_anthropic_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
                            } else if up_shape == "responses" {
                                collect_responses_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
                            } else if up_shape == "gemini" {
                                collect_gemini_sse_to_json(&first_bytes, byte_stream, &cand.actual_model, eff_idle_secs).await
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
                let is_tiny_probe_cap = req_max_out.map(|n| n <= 32).unwrap_or(false);
                if cfg.auto_continue && !want_stream && !is_tiny_probe_cap && client_shape == "chat" && up_shape != "gemini" {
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
                                let (c_url, c_hdr) = build_upstream_target_and_headers_ex(&cand, up_shape, eff_up_stream, &mut cont_body, active_key, hdr_profile_override.as_deref(), &session_fp, eff_epoch, force_fresh_session);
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
                if hdr_rotations_used > 0 { if let Some(ref p) = hdr_profile_override { record_learned_header_profile(&rk, &cand.actual_model, p); } }
                if cfg.turn_limit_guard {
                    let rot_at = if cfg.turn_fold_threshold > 0 { cfg.turn_fold_threshold } else { 85 };
                    record_session_epoch_turn(&rk, &session_fp, rot_at);
                }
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
                            for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&sanitize_http_header_value(v)); head.push_str("\r\n"); }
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
                                    } else if up_shape == "gemini" {
                                        let (tr_v, pt, ct2) = translate_gemini_resp_to_anthropic(&jv, &requested_model);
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
                                    } else if up_shape == "gemini" {
                                        let (tr_v, pt, ct2) = translate_gemini_resp_to_openai(&jv, &requested_model);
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
                    } else if client_shape == "messages" && up_shape == "gemini" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (tr_v, pt, ct2) = translate_gemini_resp_to_anthropic(&jv, &requested_model);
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
                    } else if client_shape == "chat" && up_shape == "gemini" {
                        if let Ok(jv) = serde_json::from_slice::<Value>(&resp_bytes) {
                            let (mut tr_v, pt, ct2) = translate_gemini_resp_to_openai(&jv, &requested_model);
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
                    if let Some(g) = budget_guard.take() {
                        let settle_toks = if total_toks > 0 { total_toks } else { g.res_toks };
                        g.settle(settle_toks);
                    }
                }
                let fo_reason = failover_reason_from_trail(&attempt_trail, (200..300).contains(&status));
                record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, total_ms, is_translated, prompt_toks, comp_toks);
                let nonstream_cached_toks = serde_json::from_slice::<Value>(&resp_bytes).ok().map(|v| extract_cached_tokens(&v)).unwrap_or(0);
                let nonstream_route_mode = if is_translated { format!("跨协议 {}", translated_tag) } else { format!("同协议直通 ({})", up_shape) };
                push_log(GatewayLogItem {
                    at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                    station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                    failover_used, affinity_hit: used_affinity, stream: want_stream, translated: translated_tag, client_ip: peer.ip().to_string(),
                    ttft_ms: elapsed_first, prompt_tokens: prompt_toks, completion_tokens: comp_toks, total_tokens: total_toks,
                    failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                    error_summary: String::new(),
                    cached_tokens: nonstream_cached_toks, finish_reason: "stop".to_string(), route_mode: nonstream_route_mode,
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
        cached_tokens: 0, finish_reason: "error".to_string(), route_mode: "失败".to_string(),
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
fn resolve_image_candidates(cfg: &RuntimeConfig, requested_model: &str, client: Option<&GatewayClientRule>) -> Vec<ResolvedCandidate> {
    let req_m = requested_model.trim();
    if req_m.eq_ignore_ascii_case("auto") {
        let now = now_ms();
        let mut cands: Vec<ResolvedCandidate> = Vec::new();
        for (idx, r) in cfg.routes.iter().enumerate() {
            let mut best_m: Option<(String, bool, bool, u64)> = None;
            let slug = r.effective_slug();
            for m in &r.models {
                if !is_image_model(m) || r.is_deleted_model(m) { continue; }
                // G-P1-6: auto 画图在选最佳模型前即过滤子密钥白名单，避免误选受限模型后整站 404
                if let Some(c) = client {
                    let full_id = format!("{}/{}", slug, m);
                    if !client_allows_model(c, m) && !client_allows_model(c, &full_id) { continue; }
                }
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
    let (mut cands, _) = resolve_candidates_for(cfg, requested_model, "", ResolvePurpose::Image);
    cands.retain(|c| is_image_model(&c.actual_model));
    filter_candidates_for_client(&mut cands, client);
    cands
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
    let mut candidates = resolve_image_candidates(cfg, &requested_model, auth_ctx.client.as_ref());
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

    let _active_img_guard = ActiveRequestGuard::begin(&req.path, &requested_model, false, &auth_ctx.client_name);
    'cand_loop: for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let rk = cand.route.route_key();
        let _in_flight_guard = RouteInFlightGuard::acquire(&rk);
        _active_img_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &attempt_trail.join(" -> "));
        let ck = format!("{}|{}", rk, cand.actual_model);
        let base_raw = cand.route.api_base.trim_end_matches('/');
        let base_norm = if base_raw.ends_with("/v1") || base_raw.ends_with("/v1beta") {
            base_raw.to_string()
        } else {
            format!("{}/v1", base_raw)
        };
        let target_url = if op == "edits" { format!("{}/images/edits", base_norm) } else { format!("{}/images/generations", base_norm) };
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
            apply_auto_client_headers_for_aux(&mut hmap, &cand.route, &cand.actual_model, "image", &cfg.client_header_profile, None);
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
            if (200..300).contains(&status) {
                if let Some(ref mut g) = budget_guard { g.mark_upstream_sent(); }
            }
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
            if let Some(g) = budget_guard.take() {
                let img_toks = g.res_toks;
                g.settle(img_toks);
            }
            let fo_reason = failover_reason_from_trail(&attempt_trail, true);
            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, status, total_ms, false, 0, 0);
            push_log(GatewayLogItem {
                at: now_ms(), path: req.path.clone(), requested_model, actual_model: cand.actual_model.clone(),
                station_name: cand.route.st_name.clone(), status, ms: total_ms, attempts: trail_str,
                failover_used, affinity_hit: false, stream: false, translated: String::new(), client_ip: peer.ip().to_string(),
                ttft_ms: elapsed, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0,
                failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                error_summary: String::new(),
                cached_tokens: 0, finish_reason: "stop".to_string(), route_mode: "原生直通".to_string(),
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
        cached_tokens: 0, finish_reason: "error".to_string(), route_mode: "失败".to_string(),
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
    let gem_est_in = ((req.body.len() / 3) as u64).max(1);
    let gem_req_max_out = serde_json::from_slice::<Value>(&req.body).ok()
        .and_then(|v| v.get("generationConfig").and_then(|g| g.get("maxOutputTokens")).and_then(|x| x.as_u64()));
    let mut budget_guard = if let Some(ref c) = auth_ctx.client {
        match ClientBudgetGuard::try_reserve_for_request(c, gem_est_in, gem_req_max_out) {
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

    let _active_gem_guard = ActiveRequestGuard::begin(&req.path, requested_model, is_stream, &auth_ctx.client_name);
    'cand_loop: for (idx, cand) in candidates.iter().take(max_tries).enumerate() {
        last_station = cand.route.st_name.clone();
        last_actual = cand.actual_model.clone();
        let rk = cand.route.route_key();
        let _in_flight_guard = RouteInFlightGuard::acquire(&rk);
        _active_gem_guard.update_attempt(&cand.route.st_name, &cand.actual_model, "connecting", &attempt_trail.join(" -> "));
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

        let mut gem_body_bytes = req.body.clone();
        if let Some(cap_out) = budget_guard.as_ref().and_then(|g| g.max_output_cap) {
            if let Ok(mut gj_cap) = serde_json::from_slice::<Value>(&gem_body_bytes) {
                cap_request_tokens_to_budget(&mut gj_cap, "gemini", cap_out);
                if let Ok(v) = serde_json::to_vec(&gj_cap) { gem_body_bytes = v; }
            }
        }
        if cfg.turn_limit_guard && cfg.turn_fold_threshold > 0 {
            if let Ok(mut gj) = serde_json::from_slice::<Value>(&req.body) {
                if fold_long_conversation_turns(&mut gj, "gemini", cfg.turn_fold_threshold as usize, None) {
                    if let Ok(v) = serde_json::to_vec(&gj) { gem_body_bytes = v; }
                }
            }
        }
        let mut gem_turn_retried = false;
        let key_pool = cand.route.ordered_active_keys(now_ms());
        let max_key_tries = key_pool.len().max(1); // 最终包C：逐钥换可用
        let mut key_idx: usize = 0;
        for _gem_try in 0..(max_key_tries + 1) {
            let active_key = key_pool.get(key_idx).map(|s| s.as_str()).unwrap_or(cand.route.api_key.as_str());
            let mut hmap = HeaderMap::new();
            hmap.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("application/json"));
            hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static(if is_stream { "text/event-stream, application/json" } else { "application/json" }));
            apply_auto_client_headers_for_aux(&mut hmap, &cand.route, &cand.actual_model, "gemini", &cfg.client_header_profile, None);
            if !active_key.trim().is_empty() {
                if let Ok(hv) = HeaderValue::from_str(active_key.trim()) { hmap.insert(HeaderName::from_static("x-goog-api-key"), hv); }
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", active_key.trim())) { hmap.insert(HeaderName::from_static("authorization"), hv); }
            }
            apply_idempotency_key(&mut hmap, req, &crate::security::origin_of_url(&target_url));

            let req_t0 = now_ms();
            record_rpm_hit(&ck);
            let mut send_res = tokio::select! {
                _ = wait_client_closed(&mut rd) => { return; }
                r = timeout(
                    Duration::from_secs(req_timeout_secs),
                    client.request(Method::POST, &target_url).headers(hmap.clone()).body(gem_body_bytes.clone()).send(),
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
                            retry_client.request(Method::POST, &target_url).headers(hmap_retry).body(gem_body_bytes.clone()).send(),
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
                if matches!(err_cls, UpstreamErrClass::SessionTurnLimit) && cfg.turn_limit_guard && !gem_turn_retried {
                    gem_turn_retried = true;
                    if let Ok(mut gj) = serde_json::from_slice::<Value>(&req.body) {
                        if fold_long_conversation_turns(&mut gj, "gemini", 24, Some(24)) {
                            if let Ok(v) = serde_json::to_vec(&gj) { gem_body_bytes = v; }
                            attempt_trail.push(format!("{}({}->fold)", cand.route.st_name, status));
                            continue;
                        }
                    }
                }
                if matches!(err_cls, UpstreamErrClass::HardCredit | UpstreamErrClass::AuthDead | UpstreamErrClass::SoftRate) {
                    let cd = match err_cls {
                        UpstreamErrClass::HardCredit => COOLDOWN_QUOTA_MS,
                        UpstreamErrClass::AuthDead => COOLDOWN_AUTH_MS,
                        _ => COOLDOWN_RATE_LIMIT_MS,
                    };
                    if !active_key.is_empty() { KEY_COOLDOWN_MAP.insert(key_cooldown_id(&rk, active_key), now_ms() + cd); }
                    if key_idx + 1 < max_key_tries {
                        key_idx += 1;
                        attempt_trail.push(format!("{}({}->key#{})", cand.route.st_name, status, key_idx + 1));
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

            if let Some(ref mut g) = budget_guard { g.mark_upstream_sent(); }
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
            let mut gem_cached_toks: u64 = 0;
            if is_stream && ct.to_ascii_lowercase().contains("text/event-stream") {
                let mut byte_stream = resp.bytes_stream();
                let mut head = format!(
                    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nTransfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\n{}",
                    status, reason_phrase(status), ct, cors_header_lines()
                );
                for (k, v) in &extra { head.push_str(k); head.push_str(": "); head.push_str(&sanitize_http_header_value(v)); head.push_str("\r\n"); }
                head.push_str("\r\n");
                if write_all_bounded(&mut wr, head.as_bytes()).await {
                    let _ = flush_bounded(&mut wr).await;
                    let completed = tokio::select! {
                        _ = wait_client_closed(&mut rd) => None,
                        v = async {
                            let mut head_bytes: Vec<u8> = Vec::new();
                            let mut tail: Vec<u8> = Vec::new();
                            let mut abnormal = false;
                            let mut client_write_err_g = false;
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
                                        if head_bytes.is_empty() {
                                            _active_gem_guard.mark_streaming(now_ms().saturating_sub(t0), "streaming");
                                        }
                                        idle_deadline = std::time::Instant::now() + Duration::from_secs(eff_idle_secs);
                                        if head_bytes.len() < 4096 {
                                            let take = (4096 - head_bytes.len()).min(bytes.len());
                                            head_bytes.extend_from_slice(&bytes[..take]);
                                        }
                                        tail.extend_from_slice(&bytes);
                                        if tail.len() > 16384 { tail.drain(..tail.len() - 16384); }
                                        if !write_chunk(&mut wr, &bytes).await { client_write_err_g = true; abnormal = true; break; }
                                    }
                                    Ok(Some(Ok(_))) => {}
                                    Ok(Some(Err(_))) => { abnormal = true; break; }
                                    Ok(None) => break,
                                    Err(_) => {
                                        if std::time::Instant::now() >= idle_deadline || std::time::Instant::now() >= pump_deadline {
                                            abnormal = true; break;
                                        }
                                        if !write_chunk(&mut wr, b": keepalive\n\n").await { client_write_err_g = true; abnormal = true; break; }
                                    }
                                }
                            }
                            let complete = !abnormal && sse_bytes_has_terminal(&tail) && !gemini_sse_tail_soft(&tail);
                            if !complete && !client_write_err_g {
                                let _ = write_chunk(&mut wr, &sse_trunc_error_gemini()).await;
                            }
                            let (pt, ct_u) = extract_sse_usage_from_bytes(&head_bytes, &tail);
                            let gc_u = extract_sse_cached_tokens_from_bytes(&head_bytes, &tail);
                            (complete, pt, ct_u, gc_u, client_write_err_g)
                        } => Some(v),
                    };
                    if let Some((complete, pt, ct_u, gc_u, client_write_err_g)) = completed {
                        if client_write_err_g && !complete {
                            client_aborted_after_head = true;
                            gemini_ok = false;
                        } else {
                            gemini_ok = complete;
                            gem_prompt_toks = pt;
                            gem_comp_toks = ct_u;
                            gem_cached_toks = gc_u;
                            let _ = write_all_bounded(&mut wr, b"0\r\n\r\n").await;
                            let _ = flush_bounded(&mut wr).await;
                        }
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
                            gem_cached_toks = extract_cached_tokens(pv);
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
            } else if !client_aborted_after_head {
                breaker_record_fail(&ck, "gemini-incomplete", BREAKER_OPEN_MS, false);
                record_failure_cooldown(&rk, &ck, COOLDOWN_NET_MS, None, false);
            }
            attempt_trail.push(format!("{}({})", cand.route.st_name, if gemini_ok { "200,gemini" } else if client_aborted_after_head { "client-abort" } else { "gemini-incomplete" }));
            let trail_str = attempt_trail.join(" -> ");
            let total_ms = now_ms().saturating_sub(t0);
            let gem_total_toks = gem_prompt_toks.saturating_add(gem_comp_toks);
            if gemini_ok {
                if let Some(g) = budget_guard.take() {
                    let settle_toks = if gem_total_toks > 0 { gem_total_toks } else { g.res_toks };
                    g.settle(settle_toks);
                }
            } else if let Some(g) = budget_guard.take() {
                let charge_toks = gem_total_toks.max(g.res_toks);
                g.settle(charge_toks);
            }
            let fo_reason = failover_reason_from_trail(&attempt_trail, gemini_ok);
            let gem_final_status = if gemini_ok { status } else if client_aborted_after_head { 499 } else { 502 };
            record_station_stat(&cand.route.st_id, &cand.route.acct_id, &cand.route.st_name, &cand.actual_model, gem_final_status, total_ms, false, gem_prompt_toks, gem_comp_toks);
            push_log(GatewayLogItem {
                at: now_ms(), path: req.path.clone(), requested_model: requested_model.to_string(), actual_model: cand.actual_model.clone(),
                station_name: cand.route.st_name.clone(), status: gem_final_status, ms: total_ms, attempts: trail_str,
                failover_used, affinity_hit: false, stream: is_stream, translated: String::new(), client_ip: peer.ip().to_string(),
                ttft_ms: elapsed, prompt_tokens: gem_prompt_toks, completion_tokens: gem_comp_toks, total_tokens: gem_total_toks,
                failover_reason: fo_reason, client_name: auth_ctx.client_name.clone(), policy_used: policy_used.clone(),
                error_summary: String::new(),
                cached_tokens: gem_cached_toks, finish_reason: "stop".to_string(), route_mode: "原生直通".to_string(),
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
        cached_tokens: 0, finish_reason: "error".to_string(), route_mode: "失败".to_string(),
    }).await;
}


fn derive_models_url_from_api_base(api_base: &str) -> Option<String> {
    let raw = api_base.trim().trim_end_matches('/');
    if raw.is_empty() { return None; }
    let mut parsed = url::Url::parse(raw).ok()?;
    let mut path = parsed.path().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/responses", "/messages", "/completions"] {
        if path.to_ascii_lowercase().ends_with(suffix) {
            let new_len = path.len().saturating_sub(suffix.len());
            path.truncate(new_len);
            path = path.trim_end_matches('/').to_string();
            break;
        }
    }
    let models_path = if path.is_empty() {
        "/v1/models".to_string()
    } else if path.to_ascii_lowercase().ends_with("/models") {
        path
    } else {
        format!("{}/models", path)
    };
    parsed.set_path(&models_path);
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.to_string())
}

fn is_safe_followed_model_id(id: &str, route: &GatewayRouteEntry, active_key: &str) -> bool {
    let s = id.trim();
    if s.is_empty() || s.len() > 200 { return false; }
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '_' | '@' | '/' | '+' | '~' | '-')) {
        return false;
    }
    if is_image_model(s) || is_embedding_model(s) { return false; }
    let mut secrets: Vec<&str> = Vec::new();
    if active_key.trim().len() > 3 { secrets.push(active_key.trim()); }
    if route.api_key.trim().len() > 3 { secrets.push(route.api_key.trim()); }
    for v in route.custom_headers.values() {
        if v.trim().len() > 3 { secrets.push(v.trim()); }
    }
    !secrets.iter().any(|sec| s.contains(sec))
}

async fn probe_single_upstream_chat_model(
    client: &reqwest::Client,
    route: &GatewayRouteEntry,
    active_key: &str,
    profile_override: Option<&str>,
    old_model: &str,
) -> Option<String> {
    let models_url = derive_models_url_from_api_base(&route.api_base)?;
    let parsed = url::Url::parse(&models_url).ok()?;
    let host = parsed.host_str().unwrap_or("");
    if (!route.allow_private && is_disallowed_host_literal(host))
        || check_proxy_dns_ssrf(&route.proxy_spec, &parsed, route.allow_private).await.is_err()
    {
        return None;
    }
    let mut hmap = HeaderMap::new();
    hmap.insert(HeaderName::from_static("accept"), HeaderValue::from_static("application/json"));
    if !active_key.trim().is_empty() {
        if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", active_key.trim())) {
            hmap.insert(HeaderName::from_static("authorization"), hv);
        }
    }
    let ua = profile_override
        .map(header_profile_ua_and_compat)
        .map(|(u, _, _)| u)
        .filter(|u| !u.is_empty())
        .or_else(|| if !route.default_ua.trim().is_empty() { Some(route.default_ua.trim()) } else { None })
        .unwrap_or(CODEX_CLI_UA);
    if let Ok(hv) = HeaderValue::from_str(ua) {
        hmap.insert(HeaderName::from_static("user-agent"), hv);
    }
    apply_custom_headers(&mut hmap, route);
    let resp = timeout(Duration::from_secs(5), client.request(Method::GET, &models_url).headers(hmap).send()).await.ok()?.ok()?;
    if !resp.status().is_success() { return None; }
    let body = read_resp_bytes_capped(resp, 512 * 1024, Duration::from_secs(5)).await?;
    let val: Value = serde_json::from_slice(&body).ok()?;
    let arr = val.get("data").and_then(|v| v.as_array())?;
    let mut unique: Vec<String> = Vec::new();
    for item in arr {
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
            let clean = id.trim();
            if is_safe_followed_model_id(clean, route, active_key) && !unique.iter().any(|x| x == clean) {
                unique.push(clean.to_string());
                if unique.len() > 1 { return None; }
            }
        }
    }
    if unique.len() == 1 && !unique[0].eq_ignore_ascii_case(old_model.trim()) {
        Some(unique.remove(0))
    } else {
        None
    }
}
