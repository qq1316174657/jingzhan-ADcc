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
        let (p, c, _) = extract_gemini_usage_counts(u);
        if p > 0 || c > 0 { return (p, c); }
    }
    (0, 0)
}

fn extract_gemini_usage_counts(u: &Value) -> (u64, u64, u64) {
    let pt = u.get("promptTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
    let cand = u.get("candidatesTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
    let thoughts = u.get("thoughtsTokenCount").and_then(|x| x.as_u64()).unwrap_or(0);
    let mut out = cand.saturating_add(thoughts);
    if let Some(tot) = u.get("totalTokenCount").and_then(|x| x.as_u64()) {
        if tot > pt.saturating_add(out) {
            out = tot.saturating_sub(pt);
        }
    }
    (pt, out, thoughts)
}

fn extract_cached_tokens(v: &Value) -> u64 {
    let read_u = |u: &Value| -> u64 {
        u.get("prompt_tokens_details").and_then(|d| d.get("cached_tokens")).and_then(|x| x.as_u64())
            .or_else(|| u.get("input_tokens_details").and_then(|d| d.get("cached_tokens")).and_then(|x| x.as_u64()))
            .or_else(|| u.get("cache_read_input_tokens").and_then(|x| x.as_u64()))
            .or_else(|| u.get("prompt_cache_hit_tokens").and_then(|x| x.as_u64()))
            .or_else(|| u.get("cached_tokens").and_then(|x| x.as_u64()))
            .or_else(|| u.get("cachedContentTokenCount").and_then(|x| x.as_u64()))
            .unwrap_or(0)
    };
    if let Some(u) = v.get("usage") { let c = read_u(u); if c > 0 { return c; } }
    if let Some(u) = v.get("message").and_then(|m| m.get("usage")) { let c = read_u(u); if c > 0 { return c; } }
    if let Some(u) = v.get("response").and_then(|r| r.get("usage")) { let c = read_u(u); if c > 0 { return c; } }
    if let Some(u) = v.get("usageMetadata") { let c = read_u(u); if c > 0 { return c; } }
    0
}

fn scan_json_u64_key(txt: &str, key: &str) -> u64 {
    let needle = format!("\"{}\"", key);
    let mut best = 0u64;
    let mut pos = 0usize;
    while let Some(rel) = txt[pos..].find(&needle) {
        let after = pos + rel + needle.len();
        let rest = txt[after..].trim_start();
        if let Some(after_colon) = rest.strip_prefix(':') {
            let num_part = after_colon.trim_start();
            let digits_end = num_part.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digits_end > 0 {
                if let Ok(v) = num_part[..digits_end].parse::<u64>() {
                    best = best.max(v);
                }
            }
        }
        pos = after;
    }
    best
}

fn extract_sse_cached_tokens_from_bytes(head: &[u8], tail: &[u8]) -> u64 {
    let mut best = 0u64;
    for buf in [head, tail] {
        if buf.is_empty() { continue; }
        let txt = String::from_utf8_lossy(buf);
        for line in txt.lines() {
            let trimmed = line.trim();
            let payload = trimmed.strip_prefix("data:").map(|r| r.trim()).unwrap_or(trimmed);
            if !payload.starts_with('{') || !payload.contains("cache") { continue; }
            if let Ok(v) = serde_json::from_str::<Value>(payload) {
                best = best.max(extract_cached_tokens(&v));
            }
        }
        if best == 0 && txt.contains("cache") {
            for k in ["cached_tokens", "cache_read_input_tokens", "prompt_cache_hit_tokens", "cachedContentTokenCount"] {
                best = best.max(scan_json_u64_key(&txt, k));
            }
        }
    }
    best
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
            let jtyp = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let resp_failed = jtyp == "response.failed"
                || j.get("response").and_then(|r| r.get("status")).and_then(|v| v.as_str()) == Some("failed");
            if jtyp == "error" || resp_failed || is_soft_error_json(&j) {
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
struct TailTapStream<S> {
    inner: S,
    tail: Arc<std::sync::Mutex<Vec<u8>>>,
}

impl<S, B, E> futures_util::Stream for TailTapStream<S>
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    type Item = Result<B, E>;

    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        let res = std::pin::Pin::new(&mut self.inner).poll_next(cx);
        if let std::task::Poll::Ready(Some(Ok(ref chunk))) = res {
            let sl = chunk.as_ref();
            if !sl.is_empty() {
                if let Ok(mut buf) = self.tail.lock() {
                    buf.extend_from_slice(sl);
                    if buf.len() > 65536 {
                        let drop_n = buf.len() - 65536;
                        buf.drain(..drop_n);
                    }
                }
            }
        }
        res
    }
}

struct ClientWriteProbe<'a, W> {
    inner: &'a mut W,
    write_failed: Arc<std::sync::atomic::AtomicBool>,
}

impl<'a, W: AsyncWrite + Unpin> AsyncWrite for ClientWriteProbe<'a, W> {
    fn poll_write(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &[u8]) -> std::task::Poll<std::io::Result<usize>> {
        let res = std::pin::Pin::new(&mut *self.inner).poll_write(cx, buf);
        if matches!(res, std::task::Poll::Ready(Err(_))) {
            self.write_failed.store(true, Ordering::Relaxed);
        }
        res
    }
    fn poll_flush(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        let res = std::pin::Pin::new(&mut *self.inner).poll_flush(cx);
        if matches!(res, std::task::Poll::Ready(Err(_))) {
            self.write_failed.store(true, Ordering::Relaxed);
        }
        res
    }
    fn poll_shutdown(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut *self.inner).poll_shutdown(cx)
    }
}

impl SsePayloadReader {
    fn truncated(&self) -> bool { self.abnormal || self.errored || !self.terminal }

    /// G-P1-8: 跨协议 SSE 翻译等待期按 SSE_KEEPALIVE_INTERVAL_SECS 发送 `: keepalive\n\n` 心跳，
    /// 防止 60-120s 深度思考期间下游客户端因静默超时断连。
    async fn next_batch_with_keepalive<W, S, B, E>(&mut self, byte_stream: &mut S, stream: &mut W, idle_secs: u64) -> Option<Vec<Value>>
    where
        W: AsyncWrite + Unpin,
        S: futures_util::Stream<Item = Result<B, E>> + Unpin,
        B: AsRef<[u8]>,
    {
        if self.eof { return None; }
        if self.pending_first.is_some() {
            return self.next_batch(byte_stream, idle_secs).await;
        }
        if let Some(cap) = self.cap {
            if self.total_read >= cap { self.abnormal = true; return None; }
        }
        let idle_deadline = std::time::Instant::now() + Duration::from_secs(idle_secs);
        loop {
            let now_i = std::time::Instant::now();
            let remain = self.deadline.saturating_duration_since(now_i);
            let idle_remain = idle_deadline.saturating_duration_since(now_i);
            if remain.is_zero() || idle_remain.is_zero() {
                self.abnormal = true;
                return None;
            }
            let step = Duration::from_secs(SSE_KEEPALIVE_INTERVAL_SECS).min(idle_remain).min(remain);
            match timeout(step, byte_stream.next()).await {
                Ok(Some(Ok(b))) => {
                    self.total_read = self.total_read.saturating_add(b.as_ref().len());
                    self.carry.extend_from_slice(b.as_ref());
                    break;
                }
                Ok(None) => {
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
                Ok(Some(Err(_))) => {
                    self.abnormal = true;
                    return None;
                }
                Err(_) => {
                    let now_t = std::time::Instant::now();
                    if now_t >= idle_deadline || now_t >= self.deadline {
                        self.abnormal = true;
                        return None;
                    }
                    if !write_chunk(stream, b": keepalive\n\n").await {
                        self.abnormal = true;
                        return None;
                    }
                }
            }
        }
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
    let mut in_reasoning_block = false;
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
        let batch = match sse.next_batch_with_keepalive(&mut byte_stream, stream, idle_secs).await {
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
                                text_started = true; in_reasoning_block = true; text_idx = next_idx; next_idx += 1;
                                let ev = format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                            let ev = format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": rc}}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                    if let Some(txt) = delta.get("content").and_then(|v| v.as_str()) {
                        if !txt.is_empty() {
                            if text_started && in_reasoning_block {
                                // G-P1-9: 思考文本与正文文本分块隔离，避免无分隔粘连
                                let ev_stop = format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx}));
                                if !write_chunk(stream, ev_stop.as_bytes()).await { return (in_tok, out_tok, false); }
                                text_started = false;
                                in_reasoning_block = false;
                            }
                            if !text_started {
                                text_started = true; in_reasoning_block = false; text_idx = next_idx; next_idx += 1;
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
        let batch = match sse.next_batch_with_keepalive(&mut byte_stream, stream, idle_secs).await {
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
    // M04: 遵守调用方正整数上限，移除 .max(16) 静默扩大
    if let Some(mt) = req_body.get("max_completion_tokens").or_else(|| req_body.get("max_tokens")).and_then(|v| v.as_u64()) {
        if mt > 0 {
            out.insert("max_output_tokens".to_string(), json!(mt));
        }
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
                for field in ["summary", "content"] {
                    if let Some(sarr) = item.get(field).and_then(|v| v.as_array()) {
                        for s in sarr {
                            if let Some(t) = s.get("text").or_else(|| s.get("summary")).and_then(|v| v.as_str()) {
                                if !t.is_empty() { thinks.push(t.to_string()); }
                            }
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
    let mut had_delta_reasoning = false;
    let mut saw_tool_calls = false;
    let mut item_to_tidx: HashMap<String, usize> = HashMap::new();
    let mut tool_has_args: HashSet<usize> = HashSet::new();
    let mut next_tidx = 0usize;
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch_with_keepalive(&mut byte_stream, stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "error" || ev_type == "response.failed"
                || j.get("response").and_then(|r| r.get("status")).and_then(|v| v.as_str()) == Some("failed")
            {
                let err_msg = j.get("response").and_then(|r| r.get("error")).and_then(|e| e.get("message")).and_then(|v| v.as_str())
                    .or_else(|| j.get("error").and_then(|e| e.get("message")).and_then(|v| v.as_str()))
                    .or_else(|| j.get("message").and_then(|v| v.as_str()))
                    .unwrap_or("上游 Responses 流式返回失败 (response.failed)");
                let err_ev = format!("data: {}\n\n", json!({"error": {"message": err_msg, "type": "upstream_stream_error"}}));
                let _ = write_chunk(stream, err_ev.as_bytes()).await;
                return (in_tok, out_tok, false);
            }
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
            } else if ev_type == "response.output_text.done" || ev_type == "response.refusal.done" {
                if !had_delta_text {
                    if let Some(txt) = j.get("text").or_else(|| j.get("refusal")).and_then(|v| v.as_str()) {
                        if !txt.is_empty() {
                            had_delta_text = true;
                            let mut d = json!({"content": txt});
                            if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                if let Some(th) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) {
                    if !th.is_empty() {
                        had_delta_reasoning = true;
                        let mut d = json!({"reasoning_content": th});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".done") {
                if !had_delta_reasoning {
                    if let Some(th) = j.get("text").or_else(|| j.get("summary")).and_then(|v| v.as_str()) {
                        if !th.is_empty() {
                            had_delta_reasoning = true;
                            let mut d = json!({"reasoning_content": th});
                            if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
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
                        if let Some(oi) = j.get("output_index").and_then(|v| v.as_u64()) { item_to_tidx.insert(format!("output:{}", oi), tidx); }
                        let call_id = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("call_1");
                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        let init_args = item.get("arguments").and_then(|v| v.as_str()).unwrap_or("");
                        if !init_args.is_empty() { tool_has_args.insert(tidx); }
                        let mut d = json!({"tool_calls": [{"index": tidx, "id": call_id, "type": "function", "function": {"name": name, "arguments": init_args}}]});
                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(arg_d) = j.get("delta").and_then(|v| v.as_str()) {
                    if !arg_d.is_empty() {
                        saw_tool_calls = true;
                        let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_tidx.get(k).copied())
                            .or_else(|| j.get("output_index").and_then(|v| v.as_u64()).and_then(|oi| item_to_tidx.get(&format!("output:{}", oi)).copied()))
                            .unwrap_or(0);
                        tool_has_args.insert(tidx);
                        let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": tidx, "function": {"arguments": arg_d}}]}, "finish_reason": Value::Null}]}));
                        if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type == "response.function_call_arguments.done" {
                if let Some(full_args) = j.get("arguments").and_then(|v| v.as_str()) {
                    if !full_args.is_empty() {
                        saw_tool_calls = true;
                        let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_tidx.get(k).copied())
                            .or_else(|| j.get("output_index").and_then(|v| v.as_u64()).and_then(|oi| item_to_tidx.get(&format!("output:{}", oi)).copied()))
                            .unwrap_or(0);
                        if !tool_has_args.contains(&tidx) {
                            tool_has_args.insert(tidx);
                            let mut d = json!({"tool_calls": [{"index": tidx, "function": {"arguments": full_args}}]});
                            if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                }
            } else if ev_type == "response.output_item.done" {
                if let Some(item) = j.get("item") {
                    let it = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if it == "function_call" {
                        saw_tool_calls = true;
                        let id_opt = item.get("id").and_then(|v| v.as_str());
                        let cid_opt = item.get("call_id").and_then(|v| v.as_str());
                        let existing_tidx = id_opt.and_then(|k| item_to_tidx.get(k).copied())
                            .or_else(|| cid_opt.and_then(|k| item_to_tidx.get(k).copied()));
                        let full_args = item.get("arguments").and_then(|v| v.as_str()).unwrap_or("");
                        if let Some(tidx) = existing_tidx {
                            if !full_args.is_empty() && !tool_has_args.contains(&tidx) {
                                tool_has_args.insert(tidx);
                                let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {"tool_calls": [{"index": tidx, "function": {"arguments": full_args}}]}, "finish_reason": Value::Null}]}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                        } else {
                            let tidx = next_tidx;
                            next_tidx += 1;
                            if let Some(k) = id_opt { if !k.is_empty() { item_to_tidx.insert(k.to_string(), tidx); } }
                            if let Some(k) = cid_opt { if !k.is_empty() { item_to_tidx.insert(k.to_string(), tidx); } }
                            let call_id = cid_opt.or(id_opt).unwrap_or("call_1");
                            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            if !full_args.is_empty() { tool_has_args.insert(tidx); }
                            let mut d = json!({"tool_calls": [{"index": tidx, "id": call_id, "type": "function", "function": {"name": name, "arguments": full_args}}]});
                            if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                            let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                            if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    } else if it == "message" && !had_delta_text {
                        if let Some(carr) = item.get("content").and_then(|v| v.as_array()) {
                            let mut joined = String::new();
                            for c in carr {
                                let ct = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if ct == "output_text" || ct == "text" {
                                    if let Some(t) = c.get("text").and_then(|v| v.as_str()) { joined.push_str(t); }
                                } else if ct == "refusal" {
                                    if let Some(t) = c.get("refusal").or_else(|| c.get("text")).and_then(|v| v.as_str()) { joined.push_str(t); }
                                }
                            }
                            if !joined.is_empty() {
                                had_delta_text = true;
                                let mut d = json!({"content": joined});
                                if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                                let ev = format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]}));
                                if !write_chunk(stream, ev.as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                        }
                    }
                }
            } else if ev_type == "response.completed" || ev_type == "response.done" || ev_type == "response.incomplete" {
                if let Some(r_obj) = j.get("response") {
                    let (pt, ct2) = extract_usage_tokens(r_obj);
                    if pt > 0 { in_tok = pt; }
                    if ct2 > 0 { out_tok = ct2; }
                    if !had_delta_text || !saw_tool_calls || !had_delta_reasoning {
                        let (tr_v, _, _) = translate_responses_resp_to_openai(r_obj, requested_model);
                        if let Some(msg) = tr_v.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|c| c.get("message")) {
                            if !had_delta_reasoning {
                                if let Some(rc) = msg.get("reasoning_content").and_then(|v| v.as_str()) {
                                    if !rc.is_empty() {
                                        had_delta_reasoning = true;
                                        let mut d = json!({"reasoning_content": rc});
                                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                                        if !write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]})).as_bytes()).await { return (in_tok, out_tok, false); }
                                    }
                                }
                            }
                            if !had_delta_text {
                                let txt_opt = msg.get("content").and_then(|v| v.as_str()).filter(|s| !s.is_empty())
                                    .or_else(|| msg.get("refusal").and_then(|v| v.as_str()).filter(|s| !s.is_empty()));
                                if let Some(txt) = txt_opt {
                                    had_delta_text = true;
                                    let mut d = json!({"content": txt});
                                    if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                                    if !write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]})).as_bytes()).await { return (in_tok, out_tok, false); }
                                }
                            }
                            if !saw_tool_calls {
                                if let Some(tcs) = msg.get("tool_calls").and_then(|v| v.as_array()) {
                                    for tc in tcs {
                                        let tidx = next_tidx;
                                        next_tidx += 1;
                                        saw_tool_calls = true;
                                        let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_1");
                                        let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                                        let fargs = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
                                        let mut d = json!({"tool_calls": [{"index": tidx, "id": call_id, "type": "function", "function": {"name": fname, "arguments": fargs}}]});
                                        if !sent_role { sent_role = true; d["role"] = Value::String("assistant".to_string()); }
                                        if !write_chunk(stream, format!("data: {}\n\n", json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": d, "finish_reason": Value::Null}]})).as_bytes()).await { return (in_tok, out_tok, false); }
                                    }
                                }
                            }
                        }
                    }
                }
                if !sent_role && !had_delta_text && !saw_tool_calls && !had_delta_reasoning {
                    let err_ev = format!("data: {}\n\n", json!({"error": {"message": "上游 Responses 响应未包含有效文本或工具输出", "type": "upstream_empty_response"}}));
                    let _ = write_chunk(stream, err_ev.as_bytes()).await;
                    return (in_tok, out_tok, false);
                }
                let fr = if saw_tool_calls { "tool_calls" } else if ev_type == "response.incomplete" { "length" } else { "stop" };
                sent_finish = true;
                let mut fin = json!({"id": cid, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": {}, "finish_reason": fr}]});
                if in_tok > 0 || out_tok > 0 { fin["usage"] = json!({"prompt_tokens": in_tok, "completion_tokens": out_tok, "total_tokens": in_tok + out_tok}); }
                let _ = write_chunk(stream, format!("data: {}\n\n", fin).as_bytes()).await;
            }
        }
    }
    if sse.truncated() || (!sent_role && !had_delta_text && !saw_tool_calls && !had_delta_reasoning) {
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
                        if let Some(oi) = j.get("output_index").and_then(|v| v.as_u64()) { item_to_idx.insert(format!("output:{}", oi), tidx); }
                        tool_map.insert(tidx, (call_id, name, String::new()));
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(ad) = j.get("delta").and_then(|v| v.as_str()) {
                    let tidx = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_idx.get(k).copied())
                        .or_else(|| j.get("output_index").and_then(|v| v.as_u64()).and_then(|oi| item_to_idx.get(&format!("output:{}", oi)).copied()))
                        .unwrap_or(0);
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
    let mut in_reasoning_block = false;
    let mut text_idx = 0usize;
    let mut next_idx = 0usize;
    let mut item_to_bidx: HashMap<String, usize> = HashMap::new();
    let mut tool_has_args: HashSet<usize> = HashSet::new();
    let mut open_tool_bidxs: Vec<usize> = Vec::new();
    let mut saw_tool_calls = false;
    let mut had_delta_text = false;
    let mut stop_reason = "end_turn".to_string();
    let mut in_tok = 0u64;
    let mut out_tok = 0u64;
    let mut sse = SsePayloadReader::new(first_chunk, None);
    loop {
        let batch = match sse.next_batch_with_keepalive(&mut byte_stream, stream, idle_secs).await {
            Some(b) => b,
            None => break,
        };
        for j in batch {
            let ev_type = j.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if ev_type == "error" || ev_type == "response.failed"
                || j.get("response").and_then(|r| r.get("status")).and_then(|v| v.as_str()) == Some("failed")
            {
                let err_msg = j.get("response").and_then(|r| r.get("error")).and_then(|e| e.get("message")).and_then(|v| v.as_str())
                    .or_else(|| j.get("error").and_then(|e| e.get("message")).and_then(|v| v.as_str()))
                    .unwrap_or("上游 Responses 流式返回失败 (response.failed)");
                let err_ev = format!("event: error\ndata: {}\n\n", json!({"type": "error", "error": {"type": "upstream_stream_error", "message": err_msg}}));
                let _ = write_chunk(stream, err_ev.as_bytes()).await;
                return (in_tok, out_tok, false);
            }
            if ev_type == "response.output_text.delta" || ev_type == "response.refusal.delta" {
                if let Some(txt) = j.get("delta").and_then(|v| v.as_str()) {
                    if !txt.is_empty() {
                        had_delta_text = true;
                        if text_started && in_reasoning_block {
                            if !write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx})).as_bytes()).await { return (in_tok, out_tok, false); }
                            text_started = false;
                            in_reasoning_block = false;
                        }
                        if !text_started {
                            text_idx = next_idx; next_idx += 1; text_started = true; in_reasoning_block = false;
                            if !write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                        if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}})).as_bytes()).await { return (in_tok, out_tok, false); }
                    }
                }
            } else if ev_type.starts_with("response.reasoning") && ev_type.ends_with(".delta") {
                // 无签名 reasoning 不伪造 thinking 块，降普通 text（多轮合法）
                if let Some(th) = j.get("delta").or_else(|| j.get("text")).and_then(|v| v.as_str()) {
                    if !th.is_empty() {
                        if !text_started {
                            text_idx = next_idx; next_idx += 1; text_started = true; in_reasoning_block = true;
                            if !write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await { return (in_tok, out_tok, false); }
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
                        if let Some(oi) = j.get("output_index").and_then(|v| v.as_u64()) { item_to_bidx.insert(format!("output:{}", oi), bidx); }
                        open_tool_bidxs.push(bidx);
                        if !write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": bidx, "content_block": {"type": "tool_use", "id": call_id, "name": name, "input": {}}})).as_bytes()).await { return (in_tok, out_tok, false); }
                        if let Some(init_args) = item.get("arguments").and_then(|v| v.as_str()) {
                            if !init_args.is_empty() {
                                tool_has_args.insert(bidx);
                                if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": bidx, "delta": {"type": "input_json_delta", "partial_json": init_args}})).as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                        }
                    }
                }
            } else if ev_type == "response.function_call_arguments.delta" {
                if let Some(arg_d) = j.get("delta").and_then(|v| v.as_str()) {
                    if !arg_d.is_empty() {
                        saw_tool_calls = true;
                        let bidx_opt = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_bidx.get(k).copied())
                            .or_else(|| j.get("output_index").and_then(|v| v.as_u64()).and_then(|oi| item_to_bidx.get(&format!("output:{}", oi)).copied()));
                        if let Some(bidx) = bidx_opt {
                            tool_has_args.insert(bidx);
                            if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": bidx, "delta": {"type": "input_json_delta", "partial_json": arg_d}})).as_bytes()).await { return (in_tok, out_tok, false); }
                        }
                    }
                }
            } else if ev_type == "response.function_call_arguments.done" {
                if let Some(full_args) = j.get("arguments").and_then(|v| v.as_str()) {
                    if !full_args.is_empty() {
                        saw_tool_calls = true;
                        let bidx_opt = j.get("item_id").or_else(|| j.get("call_id")).and_then(|v| v.as_str()).and_then(|k| item_to_bidx.get(k).copied())
                            .or_else(|| j.get("output_index").and_then(|v| v.as_u64()).and_then(|oi| item_to_bidx.get(&format!("output:{}", oi)).copied()));
                        if let Some(bidx) = bidx_opt {
                            if !tool_has_args.contains(&bidx) {
                                tool_has_args.insert(bidx);
                                if !write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": bidx, "delta": {"type": "input_json_delta", "partial_json": full_args}})).as_bytes()).await { return (in_tok, out_tok, false); }
                            }
                        }
                    }
                }
            } else if ev_type == "response.completed" || ev_type == "response.done" || ev_type == "response.incomplete" {
                if ev_type == "response.incomplete" { stop_reason = "max_tokens".to_string(); }
                if let Some(r_obj) = j.get("response") {
                    let (pt, ct2) = extract_usage_tokens(r_obj);
                    if pt > 0 { in_tok = pt; }
                    if ct2 > 0 { out_tok = ct2; }
                    if !had_delta_text || !saw_tool_calls {
                        let (tr_v, _, _) = translate_responses_resp_to_openai(r_obj, requested_model);
                        if let Some(msg) = tr_v.get("choices").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|c| c.get("message")) {
                            if !had_delta_text {
                                if let Some(txt) = msg.get("content").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                                    had_delta_text = true;
                                    text_idx = next_idx; next_idx += 1; text_started = true;
                                    let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": text_idx, "content_block": {"type": "text", "text": ""}})).as_bytes()).await;
                                    let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": text_idx, "delta": {"type": "text_delta", "text": txt}})).as_bytes()).await;
                                }
                            }
                            if !saw_tool_calls {
                                if let Some(tcs) = msg.get("tool_calls").and_then(|v| v.as_array()) {
                                    for tc in tcs {
                                        if text_started {
                                            let _ = write_chunk(stream, format!("event: content_block_stop\ndata: {}\n\n", json!({"type": "content_block_stop", "index": text_idx})).as_bytes()).await;
                                            text_started = false;
                                        }
                                        saw_tool_calls = true;
                                        let bidx = next_idx; next_idx += 1;
                                        let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("toolu_1");
                                        let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
                                        let fargs = tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).unwrap_or("{}");
                                        open_tool_bidxs.push(bidx);
                                        let _ = write_chunk(stream, format!("event: content_block_start\ndata: {}\n\n", json!({"type": "content_block_start", "index": bidx, "content_block": {"type": "tool_use", "id": call_id, "name": fname, "input": {}}})).as_bytes()).await;
                                        let _ = write_chunk(stream, format!("event: content_block_delta\ndata: {}\n\n", json!({"type": "content_block_delta", "index": bidx, "delta": {"type": "input_json_delta", "partial_json": fargs}})).as_bytes()).await;
                                    }
                                }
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

/// 裸 `auto` 路由同协议亲和：在同一 (未冷却, 显式偏好站, 已验证) 档位内，
/// 优先将无需跨协议互译（如 chat->chat）的直通候选排在跨协议（如 chat->responses）之前，
/// 仅在无同协议健康候选时才回退跨协议，同时保留各路由策略的原有相对顺序。
fn prefer_same_protocol_for_bare_auto(
    cands: &mut Vec<ResolvedCandidate>,
    cfg: &RuntimeConfig,
    client_shape: &str,
    affinity_hit: bool,
) {
    if !cfg.cross_protocol || affinity_hit || cands.len() <= 1 {
        return;
    }
    let (_, pref_routes) = effective_policy_for_model(cfg, "auto");
    let is_pref_route = |r: &GatewayRouteEntry| -> bool {
        if pref_routes.is_empty() { return false; }
        let rk = r.route_key();
        let slug = r.effective_slug();
        pref_routes.iter().any(|p| {
            p.eq_ignore_ascii_case(&rk) || p.eq_ignore_ascii_case(&r.st_id) || p.eq_ignore_ascii_case(&slug)
        })
    };
    cands.sort_by_key(|c| {
        let pref = c.route.preferred_shape_for(&c.actual_model);
        let needs_xproto = decide_upstream_shape(c, client_shape, true) != client_shape
            || (!pref.is_empty() && pref != client_shape);
        (c.cooled_down, !is_pref_route(&c.route), !c.verified, needs_xproto)
    });
}

fn decide_upstream_shape(cand: &ResolvedCandidate, client_shape: &str, cross_protocol: bool) -> &'static str {
    if !cross_protocol {
        return match client_shape { "messages" => "messages", "responses" => "responses", "completions" => "completions", _ => "chat" };
    }
    let pref = cand.route.preferred_shape_for(&cand.actual_model);
    if client_shape == "messages" {
        if pref == "chat" { return "chat"; }
        if pref == "responses" { return "responses"; }
        if pref == "gemini" { return "gemini"; }
    }
    if client_shape == "chat" {
        if pref == "messages" { return "messages"; }
        if pref == "responses" { return "responses"; }
        if pref == "gemini" { return "gemini"; }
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
        } else if fk == "gemini" {
            push_uniq(&mut plan, "chat");
            push_uniq(&mut plan, "gemini");
            push_uniq(&mut plan, "responses");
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
        } else if fk == "gemini" {
            push_uniq(&mut plan, "gemini");
            push_uniq(&mut plan, "chat");
            push_uniq(&mut plan, "messages");
        } else {
            push_uniq(&mut plan, "messages");
            push_uniq(&mut plan, "chat");
            push_uniq(&mut plan, "responses");
        }
    }
    plan
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum GeminiTranslateError {
    InvalidRequest(String),
    UnsupportedByProtocol(String),
}

impl GeminiTranslateError {
    fn message(&self) -> &str {
        match self {
            GeminiTranslateError::InvalidRequest(m) | GeminiTranslateError::UnsupportedByProtocol(m) => m.as_str(),
        }
    }
    fn is_protocol_unsupported(&self) -> bool {
        matches!(self, GeminiTranslateError::UnsupportedByProtocol(_))
    }
}

// OpenAI / Anthropic <-> Gemini Native (/v1beta/models/{model}:generateContent)
fn translate_openai_req_to_gemini(req_body: &Value, _actual_model: &str) -> Result<Value, GeminiTranslateError> {
    let mut sys_parts: Vec<Value> = Vec::new();
    let mut contents: Vec<Value> = Vec::new();
    let mut tool_call_names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    if let Some(msgs) = req_body.get("messages").and_then(|v| v.as_array()) {
        // B05: 预扫描 assistant.tool_calls，建立 tool_call_id -> function.name 映射
        for m in msgs {
            if m.get("role").and_then(|v| v.as_str()) == Some("assistant") {
                if let Some(tcs) = m.get("tool_calls").and_then(|v| v.as_array()) {
                    for tc in tcs {
                        let tid = tc.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
                        let fname = tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).unwrap_or("").trim();
                        if !tid.is_empty() && !fname.is_empty() {
                            tool_call_names.insert(tid.to_string(), fname.to_string());
                        }
                    }
                }
            }
        }
        for m in msgs {
            let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
            if role == "system" || role == "developer" {
                let stxt = extract_text_for_fold(m.get("content").unwrap_or(&Value::Null));
                if !stxt.trim().is_empty() { sys_parts.push(json!({"text": stxt})); }
                continue;
            }
            let g_role = if role == "assistant" { "model" } else { "user" };
            let mut parts: Vec<Value> = Vec::new();
            if role == "tool" {
                // B05: 仅生成 functionResponse，不重复生成普通 text part；缺关联名显式报错
                let tid = m.get("tool_call_id").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
                let resolved_name = tid
                    .and_then(|id| tool_call_names.get(id).map(|s| s.as_str()))
                    .or_else(|| m.get("name").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()));
                let fn_name = match resolved_name {
                    Some(n) => n,
                    None => {
                        return Err(GeminiTranslateError::InvalidRequest("Gemini translation failed: tool message missing resolvable tool_call_id or function name".to_string()));
                    }
                };
                let txt = extract_text_for_fold(m.get("content").unwrap_or(&Value::Null));
                parts.push(json!({"functionResponse": {"name": fn_name, "response": {"content": txt}}}));
            } else {
                match m.get("content") {
                    Some(Value::String(s)) => { if !s.is_empty() { parts.push(json!({"text": s})); } }
                    Some(Value::Array(arr)) => {
                        for p in arr {
                            let pty = p.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            if pty == "text" || pty == "input_text" || pty == "output_text" {
                                if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                                    if !t.is_empty() { parts.push(json!({"text": t})); }
                                }
                            } else if pty == "image_url" {
                                let url_opt = p.get("image_url")
                                    .and_then(|v| v.get("url").or(Some(v)))
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.trim());
                                match url_opt {
                                    Some(u) if u.starts_with("data:") => {
                                        let rest = &u["data:".len()..];
                                        if let Some((meta, b64)) = rest.split_once(";base64,") {
                                            let mime = meta.split(';').next().unwrap_or(meta).trim();
                                            if !mime.is_empty() && !b64.is_empty() {
                                                parts.push(json!({"inlineData": {"mimeType": mime, "data": b64}}));
                                                continue;
                                            }
                                        }
                                        return Err(GeminiTranslateError::InvalidRequest("Gemini translation failed: invalid base64 data URI in image_url".to_string()));
                                    }
                                    // B06 + M03: 禁止静默丢弃远程 URL 图片；标记为当前协议不支持，允许网关回落到 chat/messages 等原生支持 URL 图片的候选协议
                                    _ => {
                                        return Err(GeminiTranslateError::UnsupportedByProtocol("Gemini translation failed: remote image_url is not supported; provide a base64 data URI".to_string()));
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            if let Some(tcs) = m.get("tool_calls").and_then(|v| v.as_array()) {
                for tc in tcs {
                    if let Some(fobj) = tc.get("function") {
                        let name = fobj.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                        // M04: 兼容 JSON String 与已解析的 JSON Object arguments
                        let args_v = match fobj.get("arguments") {
                            Some(Value::Object(m)) => Value::Object(m.clone()),
                            Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or_else(|_| json!({})),
                            _ => json!({}),
                        };
                        parts.push(json!({"functionCall": {"name": name, "args": args_v}}));
                    }
                }
            }
            if parts.is_empty() { parts.push(json!({"text": " "})); }
            let merge_prev = contents.last()
                .and_then(|c| c.get("role").and_then(|v| v.as_str()))
                .map(|r| r == g_role).unwrap_or(false);
            if merge_prev {
                if let Some(prev_parts) = contents.last_mut().and_then(|c| c.get_mut("parts")).and_then(|v| v.as_array_mut()) {
                    prev_parts.extend(parts);
                }
            } else {
                contents.push(json!({"role": g_role, "parts": parts}));
            }
        }
    }
    if contents.is_empty() {
        contents.push(json!({"role": "user", "parts": [{"text": "hello"}]}));
    }
    let mut out = Map::new();
    out.insert("contents".to_string(), Value::Array(contents));
    if !sys_parts.is_empty() {
        out.insert("systemInstruction".to_string(), json!({"parts": sys_parts}));
    }
    let mut gen_cfg = Map::new();
    if let Some(t) = req_body.get("temperature").and_then(|v| v.as_f64()) { gen_cfg.insert("temperature".to_string(), json!(t)); }
    if let Some(tp) = req_body.get("top_p").and_then(|v| v.as_f64()) { gen_cfg.insert("topP".to_string(), json!(tp)); }
    // B08: 遵守调用方正整数上限，移除 .max(16) 静默扩大
    if let Some(mt_val) = req_body.get("max_completion_tokens").or_else(|| req_body.get("max_tokens")) {
        if !mt_val.is_null() {
            match mt_val.as_u64() {
                Some(mt) if mt > 0 => {
                    gen_cfg.insert("maxOutputTokens".to_string(), json!(mt));
                }
                _ => {
                    return Err(GeminiTranslateError::InvalidRequest("Gemini translation failed: max_tokens/max_completion_tokens must be a positive integer".to_string()));
                }
            }
        }
    }
    if !gen_cfg.is_empty() {
        out.insert("generationConfig".to_string(), Value::Object(gen_cfg));
    }
    if let Some(tools) = req_body.get("tools").and_then(|v| v.as_array()) {
        let mut decls: Vec<Value> = Vec::new();
        for t in tools {
            if let Some(f) = t.get("function") {
                let mut d = Map::new();
                if let Some(n) = f.get("name") { d.insert("name".to_string(), n.clone()); }
                if let Some(desc) = f.get("description") { d.insert("description".to_string(), desc.clone()); }
                if let Some(params) = f.get("parameters") { d.insert("parameters".to_string(), params.clone()); }
                if d.contains_key("name") { decls.push(Value::Object(d)); }
            }
        }
        if !decls.is_empty() {
            out.insert("tools".to_string(), json!([{"functionDeclarations": decls}]));
        }
    }
    Ok(Value::Object(out))
}

fn translate_anthropic_req_to_gemini(req_body: &Value, actual_model: &str) -> Result<Value, GeminiTranslateError> {
    let oai = translate_anthropic_req_to_openai(req_body, actual_model);
    translate_openai_req_to_gemini(&oai, actual_model)
}

fn extract_gemini_parts_and_usage(resp_json: &Value) -> (String, String, Vec<Value>, &'static str, u64, u64, u64) {
    let mut text = String::new();
    let mut thought = String::new();
    let mut tool_calls: Vec<Value> = Vec::new();
    let mut finish = "stop";
    if let Some(cand) = resp_json.get("candidates").and_then(|v| v.as_array()).and_then(|a| a.first()) {
        if let Some(fr) = cand.get("finishReason").and_then(|v| v.as_str()) {
            finish = match fr {
                "MAX_TOKENS" => "length",
                "SAFETY" | "RECITATION" | "PROHIBITED_CONTENT" => "content_filter",
                _ => "stop",
            };
        }
        if let Some(parts) = cand.get("content").and_then(|c| c.get("parts")).and_then(|v| v.as_array()) {
            for (idx, p) in parts.iter().enumerate() {
                let is_th = p.get("thought").and_then(|v| v.as_bool()).unwrap_or(false);
                if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                    if is_th { thought.push_str(t); } else { text.push_str(t); }
                }
                if let Some(fc) = p.get("functionCall") {
                    let name = fc.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                    let args_s = fc.get("args").map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
                    tool_calls.push(json!({
                        "id": format!("call_gem_{}_{}", now_ms(), idx),
                        "type": "function",
                        "function": {"name": name, "arguments": args_s}
                    }));
                }
            }
        }
    }
    if !tool_calls.is_empty() && finish == "stop" { finish = "tool_calls"; }
    let (pt, ct, rt) = resp_json.get("usageMetadata")
        .map(extract_gemini_usage_counts)
        .unwrap_or((0, 0, 0));
    (text, thought, tool_calls, finish, pt, ct, rt)
}

fn translate_gemini_resp_to_openai(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let (text, thought, tool_calls, finish, pt, ct, rt) = extract_gemini_parts_and_usage(resp_json);
    let mut msg = Map::new();
    msg.insert("role".to_string(), Value::String("assistant".to_string()));
    msg.insert("content".to_string(), if text.is_empty() && !tool_calls.is_empty() { Value::Null } else { Value::String(text) });
    if !thought.is_empty() { msg.insert("reasoning_content".to_string(), Value::String(thought)); }
    if !tool_calls.is_empty() { msg.insert("tool_calls".to_string(), Value::Array(tool_calls)); }
    let mut usage = Map::new();
    usage.insert("prompt_tokens".to_string(), json!(pt));
    usage.insert("completion_tokens".to_string(), json!(ct));
    usage.insert("total_tokens".to_string(), json!(pt.saturating_add(ct)));
    if rt > 0 {
        usage.insert("completion_tokens_details".to_string(), json!({"reasoning_tokens": rt}));
    }
    let out = json!({
        "id": format!("chatcmpl_gem_{}", now_ms()),
        "object": "chat.completion",
        "created": now_ms() / 1000,
        "model": requested_model,
        "choices": [{"index": 0, "message": Value::Object(msg), "finish_reason": finish}],
        "usage": Value::Object(usage)
    });
    (out, pt, ct)
}

fn translate_gemini_resp_to_anthropic(resp_json: &Value, requested_model: &str) -> (Value, u64, u64) {
    let (oai, pt, ct) = translate_gemini_resp_to_openai(resp_json, requested_model);
    let (anth, _, _) = translate_openai_resp_to_anthropic(&oai, requested_model);
    (anth, pt, ct)
}

async fn collect_gemini_sse_to_json<S, B, E>(first_chunk: &[u8], mut byte_stream: S, _model: &str, idle_secs: u64) -> Value
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut text = String::new();
    let mut thought = String::new();
    let mut fcalls: Vec<Value> = Vec::new();
    let mut finish_reason = "STOP".to_string();
    let mut pt: u64 = 0;
    let mut ct: u64 = 0;
    let mut rt: u64 = 0;
    let mut buf: Vec<u8> = first_chunk.to_vec();
    let mut drain_lines = |b: &mut Vec<u8>| {
        while let Some(pos) = b.iter().position(|&c| c == b'\n') {
            let line = String::from_utf8_lossy(&b[..pos]).trim().to_string();
            b.drain(..=pos);
            let data = match line.strip_prefix("data:") { Some(s) => s.trim(), None => continue };
            if data.is_empty() || data == "[DONE]" { continue; }
            if let Ok(jv) = serde_json::from_str::<Value>(data) {
                let (t, th, tcs, _, p, c, r) = extract_gemini_parts_and_usage(&jv);
                if !t.is_empty() { text.push_str(&t); }
                if !th.is_empty() { thought.push_str(&th); }
                for tc in tcs {
                    if let Some(f) = tc.get("function") {
                        let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                        let args = f.get("arguments").and_then(|v| v.as_str()).and_then(|s| serde_json::from_str::<Value>(s).ok()).unwrap_or_else(|| json!({}));
                        fcalls.push(json!({"functionCall": {"name": name, "args": args}}));
                    }
                }
                if let Some(fr) = jv.get("candidates").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|c| c.get("finishReason")).and_then(|v| v.as_str()) {
                    if !fr.is_empty() { finish_reason = fr.to_string(); }
                }
                if p > 0 { pt = p; }
                if c > 0 { ct = c; }
                if r > 0 { rt = r; }
            }
        }
    };
    drain_lines(&mut buf);
    let total_deadline = std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS);
    while let Ok(Some(Ok(chunk))) = timeout(Duration::from_secs(idle_secs.min(90)), byte_stream.next()).await {
        if std::time::Instant::now() >= total_deadline { break; }
        buf.extend_from_slice(chunk.as_ref());
        drain_lines(&mut buf);
    }
    if !buf.is_empty() { buf.push(b'\n'); drain_lines(&mut buf); }
    let mut parts: Vec<Value> = Vec::new();
    if !thought.is_empty() { parts.push(json!({"thought": true, "text": thought})); }
    if !text.is_empty() { parts.push(json!({"text": text})); }
    parts.extend(fcalls);
    let mut um = Map::new();
    um.insert("promptTokenCount".to_string(), json!(pt));
    um.insert("candidatesTokenCount".to_string(), json!(ct.saturating_sub(rt)));
    if rt > 0 {
        um.insert("thoughtsTokenCount".to_string(), json!(rt));
    }
    um.insert("totalTokenCount".to_string(), json!(pt.saturating_add(ct)));
    json!({
        "candidates": [{"content": {"role": "model", "parts": parts}, "finishReason": finish_reason}],
        "usageMetadata": Value::Object(um)
    })
}

async fn stream_translate_gemini_to_openai<W, S, B, E>(stream: &mut W, first_chunk: &[u8], mut byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
where
    W: AsyncWrite + Unpin,
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let id = format!("chatcmpl_gem_{}", now_ms());
    let created = now_ms() / 1000;
    let mut buf: Vec<u8> = first_chunk.to_vec();
    let mut pt: u64 = 0;
    let mut ct: u64 = 0;
    let mut rt: u64 = 0;
    let mut sent_role = false;
    let mut saw_any = false;
    let mut finish = "stop";
    let mut tc_idx: usize = 0;
    let mut write_failed = false;
    let total_deadline = std::time::Instant::now() + Duration::from_secs(SSE_TOTAL_DEADLINE_SECS);
    let mut idle_deadline = std::time::Instant::now() + Duration::from_secs(idle_secs);
    let mut finished_stream = false;
    loop {
        while let Some(pos) = buf.iter().position(|&c| c == b'\n') {
            let line = String::from_utf8_lossy(&buf[..pos]).trim().to_string();
            buf.drain(..=pos);
            let data = match line.strip_prefix("data:") { Some(s) => s.trim(), None => continue };
            if data.is_empty() || data == "[DONE]" { continue; }
            if let Ok(jv) = serde_json::from_str::<Value>(data) {
                let (t, th, tcs, fr, p, c, r) = extract_gemini_parts_and_usage(&jv);
                if p > 0 { pt = p; }
                if c > 0 { ct = c; }
                if r > 0 { rt = r; }
                if fr != "stop" { finish = fr; }
                if !t.is_empty() || !th.is_empty() || !tcs.is_empty() {
                    saw_any = true;
                    let mut delta = Map::new();
                    if !sent_role {
                        delta.insert("role".to_string(), Value::String("assistant".to_string()));
                        sent_role = true;
                    }
                    if !th.is_empty() { delta.insert("reasoning_content".to_string(), Value::String(th)); }
                    if !t.is_empty() { delta.insert("content".to_string(), Value::String(t)); }
                    if !tcs.is_empty() {
                        let indexed: Vec<Value> = tcs.into_iter().map(|mut tc| {
                            if let Some(o) = tc.as_object_mut() { o.insert("index".to_string(), json!(tc_idx)); }
                            tc_idx += 1;
                            tc
                        }).collect();
                        delta.insert("tool_calls".to_string(), Value::Array(indexed));
                    }
                    let ev = json!({"id": &id, "object": "chat.completion.chunk", "created": created, "model": requested_model, "choices": [{"index": 0, "delta": Value::Object(delta), "finish_reason": Value::Null}]});
                    let chunk_s = format!("data: {}\n\n", ev);
                    if !write_chunk(stream, chunk_s.as_bytes()).await { write_failed = true; break; }
                }
            }
        }
        if write_failed || finished_stream { break; }
        let now_i = std::time::Instant::now();
        let pump_rem = total_deadline.saturating_duration_since(now_i);
        let idle_rem = idle_deadline.saturating_duration_since(now_i);
        if pump_rem.is_zero() || idle_rem.is_zero() { break; }
        let step = Duration::from_secs(SSE_KEEPALIVE_INTERVAL_SECS).min(idle_rem).min(pump_rem);
        match timeout(step, byte_stream.next()).await {
            Ok(Some(Ok(bytes))) if !bytes.as_ref().is_empty() => {
                idle_deadline = std::time::Instant::now() + Duration::from_secs(idle_secs);
                buf.extend_from_slice(bytes.as_ref());
            }
            Ok(Some(Ok(_))) => {}
            Ok(Some(Err(_))) => break,
            Ok(None) => {
                finished_stream = true;
                if !buf.is_empty() { buf.push(b'\n'); } else { break; }
            }
            Err(_) => {
                if std::time::Instant::now() >= idle_deadline || std::time::Instant::now() >= total_deadline { break; }
                if !write_chunk(stream, b": keepalive\n\n").await { write_failed = true; break; }
            }
        }
    }
    if !write_failed && saw_any {
        let mut usage = Map::new();
        usage.insert("prompt_tokens".to_string(), json!(pt));
        usage.insert("completion_tokens".to_string(), json!(ct));
        usage.insert("total_tokens".to_string(), json!(pt.saturating_add(ct)));
        if rt > 0 {
            usage.insert("completion_tokens_details".to_string(), json!({"reasoning_tokens": rt}));
        }
        let fin = json!({
            "id": &id, "object": "chat.completion.chunk", "created": created, "model": requested_model,
            "choices": [{"index": 0, "delta": {}, "finish_reason": finish}],
            "usage": Value::Object(usage)
        });
        let _ = write_chunk(stream, format!("data: {}\n\ndata: [DONE]\n\n", fin).as_bytes()).await;
    }
    (pt, ct, !write_failed && saw_any)
}

async fn stream_translate_gemini_to_anthropic<W, S, B, E>(stream: &mut W, first_chunk: &[u8], byte_stream: S, requested_model: &str, idle_secs: u64) -> (u64, u64, bool)
where
    W: AsyncWrite + Unpin,
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let agg = collect_gemini_sse_to_json(first_chunk, byte_stream, requested_model, idle_secs).await;
    let (anth, pt, ct) = translate_gemini_resp_to_anthropic(&agg, requested_model);
    emit_anthropic_json_as_sse(stream, &anth).await;
    let has_content = anth.get("content").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
    (pt, ct, has_content)
}
