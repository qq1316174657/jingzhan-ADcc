//! 站型包 Phase2 Rust 层：代注（铁律2）、DSL、api pipeline 解释器（TierB）、
//! 官方信封/索引验签。JS 只发 ${auth.*} 占位符 + 规格；真值由 Java 按
//! acctKey 读 vault 后经 JNI 传入本层，永不回 JS。隔离原生强制、证据
//! App 独立裁定（本层只汇报 evidence）、未审不可见（云侧）为 Q 红线。

use crate::security::{origin_of_url, stationpack_host_allowed, stationpack_pattern_ok};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub const SP_ENVELOPE_DOMAIN: &str = "jingzhan-stationpack-v1\n";
pub const SP_INDEX_DOMAIN: &str = "jingzhan-stationpack-index-v1\n";

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpAuthDecl {
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StationpackSpec {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub pack_id: String,
    #[serde(default)]
    pub allow: Vec<String>,
    #[serde(default)]
    pub station_origins: Vec<String>,
    #[serde(default)]
    pub auth: BTreeMap<String, SpAuthDecl>,
    #[serde(default)]
    pub anonymous: bool,
    #[serde(default)]
    pub carries_auth: bool,
    #[serde(default)]
    pub downgraded: bool,
    #[serde(default)]
    pub native_auth: Vec<Value>,
}

pub fn placeholders_in(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'$' && bytes[i + 1] == b'{' {
            if let Some(end) = text[i + 2..].find('}') {
                out.push(text[i + 2..i + 2 + end].to_string());
                i = i + 2 + end + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn valid_auth_name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 32
        && n.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false)
        && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// 规格校验：白名单 pattern 合法、本机源 https、未签名禁三来源、
/// 匿名禁带凭据。任一不过 fail-closed。
pub fn validate_spec(spec: &StationpackSpec, url: &str) -> Result<(), String> {
    if spec.allow.is_empty() || spec.allow.len() > 8 {
        return Err("SP_WHITELIST_BLOCKED: 站型包白名单声明非法".into());
    }
    if spec.allow.iter().any(|p| !stationpack_pattern_ok(p)) {
        return Err("SP_WHITELIST_BLOCKED: 站型包白名单声明非法".into());
    }
    let parsed = url::Url::parse(url).map_err(|_| "SP_WHITELIST_BLOCKED: URL 无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("SP_WHITELIST_BLOCKED: 站型包只许 https".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("SP_WHITELIST_BLOCKED: URL 禁止凭据片段".into());
    }
    let host = parsed.host_str().unwrap_or("");
    if !stationpack_host_allowed(&spec.allow, host) {
        return Err(format!("SP_WHITELIST_BLOCKED: 站型包请求越出域名白名单 ({})", host));
    }
    // spec 信任复核（Java 已按同步包派生，Rust 再独立核一层）：
    // stationOrigins 必须 https 且 host 在 allow 白名单内，防 JS 自报
    // 本站源把代注凭据发往包外域名。
    for origin in &spec.station_origins {
        let parsed_origin = url::Url::parse(origin)
            .map_err(|_| "SP_CRED_HOST: stationOrigins 非法".to_string())?;
        if parsed_origin.scheme() != "https"
            || !stationpack_host_allowed(&spec.allow, parsed_origin.host_str().unwrap_or(""))
        {
            return Err(format!("SP_CRED_HOST: stationOrigins 越出白名单 ({})", origin));
        }
    }
    if spec.downgraded {
        for (name, decl) in &spec.auth {
            if matches!(decl.source.as_str(), "cookie" | "localStorage" | "userInput" | "apiKey" | "token") {
                return Err(format!("SP_UNSIGNED_NATIVE_AUTH: 未签名包禁声明 {} 来源 ({})", decl.source, name));
            }
        }
    }
    for (name, decl) in &spec.auth {
        if !valid_auth_name(name) {
            return Err("SP_AUTH_SPEC: auth 变量名非法".into());
        }
        if !matches!(decl.source.as_str(), "session" | "token" | "userId" | "apiKey" | "cookie" | "localStorage" | "userInput") {
            return Err(format!("SP_AUTH_SPEC: auth 来源非法 ({})", decl.source));
        }
        if matches!(decl.source.as_str(), "cookie" | "localStorage" | "userInput")
            && (decl.key.is_empty() || decl.key.contains(['\r', '\n', '*', ';', '=']))
        {
            return Err("SP_AUTH_SPEC: nativeAuth 必须声明精确 key".into());
        }
    }
    Ok(())
}

pub struct PreparedRequest {
    pub headers: BTreeMap<String, String>,
    pub body: Option<String>,
    /// 代注产生的头名（小写），跨源重定向必须剥离。
    pub injected_headers: Vec<String>,
    pub carries_auth: bool,
}

fn substitute_auth(
    template: &str,
    spec: &StationpackSpec,
    values: &BTreeMap<String, String>,
) -> Result<Option<String>, String> {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    loop {
        match rest.find("${auth.") {
            None => {
                out.push_str(rest);
                break;
            }
            Some(idx) => {
                out.push_str(&rest[..idx]);
                let after = &rest[idx + 7..];
                let end = after.find('}').ok_or("SP_AUTH_SPEC: 占位符未闭合")?;
                let name = &after[..end];
                if !valid_auth_name(name) {
                    return Err("SP_AUTH_SPEC: 占位符名非法".into());
                }
                let decl = spec.auth.get(name).ok_or_else(|| {
                    format!("SP_AUTH_MISSING: 未声明占位符 auth.{}", name)
                })?;
                match values.get(name) {
                    Some(v) if !v.is_empty() => {
                        if v.contains(['\r', '\n']) {
                            return Err("SP_CRLF: 凭据值含 CRLF，拒绝发请求".into());
                        }
                        out.push_str(v);
                    }
                    _ => {
                        if decl.optional {
                            return Ok(None); // 整头丢弃（session cookie 携带）
                        }
                        return Err(format!("SP_AUTH_MISSING: 占位符无值 auth.{}，不发请求", name));
                    }
                }
                rest = &after[end + 1..];
            }
        }
    }
    Ok(Some(out))
}

/// 代注准备：校验 + 占位符替换。带凭据只许本站源；匿名禁占位符；
/// 缺值 fail-closed；CRLF 拒。合成头剥离不外发。
pub fn prepare_request(
    spec: &StationpackSpec,
    url: &str,
    headers: &BTreeMap<String, String>,
    body: &Option<String>,
    values: &BTreeMap<String, String>,
) -> Result<PreparedRequest, String> {
    validate_spec(spec, url)?;
    let mut carries = false;
    for v in headers.values() {
        if v.contains("${auth.") { carries = true; }
    }
    if let Some(b) = body {
        if b.contains("${auth.") { carries = true; }
    }
    if spec.anonymous && carries {
        return Err("SP_ANON_AUTH: 匿名请求禁止凭据占位符".into());
    }
    if spec.anonymous {
        // 真匿名：Cookie/Authorization 等凭据头一律拒绝，不静默透传。
        for k in headers.keys() {
            let kl = k.to_ascii_lowercase();
            if matches!(kl.as_str(), "cookie" | "authorization" | "x-api-key"
                | "api-key" | "x-auth-token" | "x-access-token")
            {
                return Err(format!("SP_ANON_AUTH: 匿名请求禁止凭据头 {}", k));
            }
        }
    }
    if carries {
        let origin = origin_of_url(url);
        if spec.station_origins.is_empty() || !spec.station_origins.iter().any(|o| o == &origin) {
            return Err(format!(
                "SP_CRED_HOST: 带凭据请求只许本站源，拒绝发往 {}",
                origin
            ));
        }
    }
    let mut out_headers = BTreeMap::new();
    let mut injected = Vec::new();
    for (k, v) in headers {
        let kl = k.to_ascii_lowercase();
        if kl == "x-mirror-stationpack-allow" || kl == "x-muse-batch-id" {
            continue;
        }
        if kl.starts_with("x-mirror-") || kl.starts_with("x-muse-") {
            return Err(format!("SP_FORGED_HEADER: 禁止合成头 {}", k));
        }
        if v.contains(['\r', '\n']) {
            return Err("SP_CRLF: 头含 CRLF".into());
        }
        match substitute_auth(v, spec, values)? {
            Some(sub) => {
                if v.contains("${auth.") {
                    injected.push(kl);
                }
                out_headers.insert(k.clone(), sub);
            }
            None => { /* optional 缺值整头丢弃 */ }
        }
    }
    let out_body = match body {
        Some(b) => match substitute_auth(b, spec, values)? {
            Some(sub) => Some(sub),
            None => return Err("SP_AUTH_MISSING: body 占位符无值，不发请求".into()),
        },
        None => None,
    };
    Ok(PreparedRequest { headers: out_headers, body: out_body, injected_headers: injected, carries_auth: carries })
}

/// 跨源跳剥代注头（+敏感头由 http 层既有逻辑再剥一层）。
pub fn strip_injected(headers: &BTreeMap<String, String>, injected: &[String]) -> BTreeMap<String, String> {
    headers
        .iter()
        .filter(|(k, _)| !injected.contains(&k.to_ascii_lowercase()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// 响应脱敏：真值出现在响应/错误文本里一律抹掉。
pub fn redact_text(text: &str, values: &BTreeMap<String, String>) -> String {
    let mut out = text.to_string();
    for v in values.values() {
        if v.len() >= 4 {
            out = out.replace(v.as_str(), "[redacted]");
        }
    }
    out
}

// ---------- DSL（与 JS spParseExpr/spEvalExpr 同文法同口径） ----------
#[derive(Debug, Clone)]
enum Ast {
    Or(Box<Ast>, Box<Ast>),
    And(Box<Ast>, Box<Ast>),
    Not(Box<Ast>),
    Truthy(Operand),
    Exists(Vec<String>),
    Empty(Vec<String>),
    Cmp(String, Operand, Operand),
}
#[derive(Debug, Clone)]
enum Operand {
    Lit(Value),
    Path(Vec<String>),
    Exists(Vec<String>),
    Empty(Vec<String>),
}

const SENSITIVE_RE_PARTS: &[&str] = &["token", "secret", "session", "cookie", "auth", "csrf", "password", "passwd", "credential"];
fn sensitive_part(p: &str) -> bool {
    let low = p.to_ascii_lowercase();
    SENSITIVE_RE_PARTS.iter().any(|k| low.contains(k))
}

struct Parser<'a> {
    s: &'a [u8],
    pos: usize,
    nodes: usize,
}
impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.s.len() && (self.s[self.pos] as char).is_whitespace() {
            self.pos += 1;
        }
    }
    fn peek(&self) -> &'a str {
        std::str::from_utf8(&self.s[self.pos..]).unwrap_or("")
    }
    fn node(&mut self) -> Result<(), String> {
        self.nodes += 1;
        if self.nodes > 100 { Err("SP_DSL: 节点超限".into()) } else { Ok(()) }
    }
    fn parse_or(&mut self, depth: usize) -> Result<Ast, String> {
        let mut left = self.parse_and(depth)?;
        loop {
            self.skip_ws();
            if self.peek().starts_with("||") {
                self.pos += 2;
                self.node()?;
                let right = self.parse_and(depth)?;
                left = Ast::Or(Box::new(left), Box::new(right));
            } else {
                return Ok(left);
            }
        }
    }
    fn parse_and(&mut self, depth: usize) -> Result<Ast, String> {
        let mut left = self.parse_unary(depth)?;
        loop {
            self.skip_ws();
            if self.peek().starts_with("&&") {
                self.pos += 2;
                self.node()?;
                let right = self.parse_unary(depth)?;
                left = Ast::And(Box::new(left), Box::new(right));
            } else {
                return Ok(left);
            }
        }
    }
    fn parse_unary(&mut self, depth: usize) -> Result<Ast, String> {
        if depth > 12 {
            return Err("SP_DSL: 嵌套过深".into());
        }
        self.skip_ws();
        if self.peek().starts_with('!') && !self.peek().starts_with("!=") {
            self.pos += 1;
            self.node()?;
            return Ok(Ast::Not(Box::new(self.parse_unary(depth + 1)?)));
        }
        if self.peek().starts_with('(') {
            self.pos += 1;
            let inner = self.parse_or(depth + 1)?;
            self.skip_ws();
            if !self.peek().starts_with(')') {
                return Err("SP_DSL: 缺 )".into());
            }
            self.pos += 1;
            return Ok(inner);
        }
        self.parse_comparison(depth)
    }
    fn parse_comparison(&mut self, depth: usize) -> Result<Ast, String> {
        let left = self.parse_operand(depth)?;
        self.skip_ws();
        for op in ["==", "!=", ">=", "<=", ">", "<"] {
            if self.peek().starts_with(op) {
                self.pos += op.len();
                self.node()?;
                let right = self.parse_operand(depth)?;
                return Ok(Ast::Cmp(op.to_string(), left, right));
            }
        }
        self.node()?;
        Ok(Ast::Truthy(left))
    }
    fn parse_path(&mut self) -> Result<Vec<String>, String> {
        self.skip_ws();
        let rest = self.peek();
        let mut end = 0;
        for (i, c) in rest.char_indices() {
            if c.is_ascii_alphanumeric() || c == '_' || c == '$' || c == '.' {
                end = i + c.len_utf8();
            } else {
                break;
            }
        }
        if end == 0 {
            return Err("SP_DSL: 非法操作数".into());
        }
        let raw = &rest[..end];
        let parts: Vec<String> = raw.split('.').map(|x| x.to_string()).collect();
        if !matches!(parts[0].as_str(), "resp" | "vars" | "status") {
            return Err("SP_DSL: 非法操作数".into());
        }
        for p in &parts {
            if matches!(p.as_str(), "__proto__" | "constructor" | "prototype") || p.is_empty() {
                return Err("SP_DSL: 禁止的路径段".into());
            }
        }
        if parts[0] == "vars" {
            if parts.len() != 2 {
                return Err("SP_DSL: vars 只许一层".into());
            }
            if sensitive_part(&parts[1]) {
                return Err("SP_DSL: 敏感变量不进表达式".into());
            }
        }
        if parts[0] == "status" && parts.len() != 1 {
            return Err("SP_DSL: status 无子路径".into());
        }
        if parts[0] == "resp" && parts[1..].iter().any(|x| sensitive_part(x)) {
            return Err("SP_DSL: 敏感响应字段不进表达式".into());
        }
        if parts.len() > 8 {
            return Err("SP_DSL: 路径过深".into());
        }
        self.pos += end;
        Ok(parts)
    }
    fn parse_operand(&mut self, _depth: usize) -> Result<Operand, String> {
        self.skip_ws();
        let rest = self.peek().to_string();
        for kw in ["exists", "empty"] {
            if rest.starts_with(kw) {
                let after = rest[kw.len()..].trim_start();
                if after.starts_with('(') {
                    self.pos += rest.len() - after.len() + 1;
                    let path = self.parse_path()?;
                    self.skip_ws();
                    if !self.peek().starts_with(')') {
                        return Err("SP_DSL: 缺 )".into());
                    }
                    self.pos += 1;
                    self.node()?;
                    return Ok(if kw == "exists" { Operand::Exists(path) } else { Operand::Empty(path) });
                }
            }
        }
        for (kw, val) in [("true", json!(true)), ("false", json!(false)), ("null", Value::Null)] {
            if rest.starts_with(kw) {
                let next = rest[kw.len()..].chars().next();
                if next.map(|c| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(true) {
                    self.pos += kw.len();
                    self.node()?;
                    return Ok(Operand::Lit(val));
                }
            }
        }
        // number
        let num_end = {
            let mut e = 0;
            let b = rest.as_bytes();
            if e < b.len() && b[e] == b'-' { e += 1; }
            let start_digits = e;
            while e < b.len() && b[e].is_ascii_digit() { e += 1; }
            if e > start_digits {
                if e < b.len() && b[e] == b'.' {
                    let mut e2 = e + 1;
                    while e2 < b.len() && b[e2].is_ascii_digit() { e2 += 1; }
                    if e2 > e + 1 { e = e2; }
                }
                e
            } else {
                0
            }
        };
        if num_end > 0 {
            let n: f64 = rest[..num_end].parse().map_err(|_| "SP_DSL: 数字非法")?;
            self.pos += num_end;
            self.node()?;
            return Ok(Operand::Lit(json!(n)));
        }
        if rest.starts_with('"') || rest.starts_with('\'') {
            let q = rest.as_bytes()[0];
            let mut out = String::new();
            let mut i = 1;
            let b = rest.as_bytes();
            while i < b.len() && b[i] != q {
                if b[i] == b'\\' && i + 1 < b.len() {
                    out.push(b[i + 1] as char);
                    i += 2;
                } else {
                    // UTF-8 安全：按 char 推进
                    let ch_len = rest[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
                    out.push_str(&rest[i..i + ch_len]);
                    i += ch_len;
                }
            }
            if i >= b.len() {
                return Err("SP_DSL: 字符串未闭合".into());
            }
            if out.len() > 200 {
                return Err("SP_DSL: 字符串过长".into());
            }
            self.pos += i + 1;
            self.node()?;
            return Ok(Operand::Lit(json!(out)));
        }
        let path = self.parse_path()?;
        self.node()?;
        Ok(Operand::Path(path))
    }
}

fn path_value(parts: &[String], resp: &Value, status: u16, vars: &Map<String, Value>) -> Option<Value> {
    let mut cur: Value = match parts[0].as_str() {
        "resp" => resp.clone(),
        "vars" => Value::Object(vars.clone()),
        _ => json!(status),
    };
    for p in &parts[1..] {
        cur = cur.get(p)?.clone();
    }
    Some(cur)
}
fn truthy(v: &Option<Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}
fn operand_value(o: &Operand, resp: &Value, status: u16, vars: &Map<String, Value>) -> Option<Value> {
    match o {
        Operand::Lit(v) => Some(v.clone()),
        Operand::Path(p) => path_value(p, resp, status, vars),
        Operand::Exists(p) => Some(json!(path_value(p, resp, status, vars).is_some())),
        Operand::Empty(p) => {
            let v = path_value(p, resp, status, vars);
            Some(json!(matches!(v, None | Some(Value::Null))
                || v.as_ref().map(|x| x.as_str() == Some("") || x.as_array().map(|a| a.is_empty()).unwrap_or(false)).unwrap_or(false)))
        }
    }
}
fn eval_ast(ast: &Ast, resp: &Value, status: u16, vars: &Map<String, Value>, steps: &mut usize) -> Result<bool, String> {
    *steps += 1;
    if *steps > 200 {
        return Err("SP_DSL: 求值步数超限".into());
    }
    Ok(match ast {
        Ast::Or(a, b) => eval_ast(a, resp, status, vars, steps)? || eval_ast(b, resp, status, vars, steps)?,
        Ast::And(a, b) => eval_ast(a, resp, status, vars, steps)? && eval_ast(b, resp, status, vars, steps)?,
        Ast::Not(a) => !eval_ast(a, resp, status, vars, steps)?,
        Ast::Truthy(o) => truthy(&operand_value(o, resp, status, vars)),
        Ast::Exists(p) => path_value(p, resp, status, vars).is_some(),
        Ast::Empty(p) => truthy(&operand_value(&Operand::Empty(p.clone()), resp, status, vars)),
        Ast::Cmp(op, a, b) => {
            let va = operand_value(a, resp, status, vars);
            let vb = operand_value(b, resp, status, vars);
            match op.as_str() {
                "==" => {
                    let num_eq = match (va.as_ref().and_then(|v| v.as_f64()), vb.as_ref().and_then(|v| v.as_f64())) {
                        (Some(x), Some(y)) => x == y,
                        _ => false,
                    };
                    num_eq || va == vb || (va.is_none() && vb == Some(Value::Null)) || (vb.is_none() && va == Some(Value::Null))
                }
                "!=" => {
                    let num_eq = match (va.as_ref().and_then(|v| v.as_f64()), vb.as_ref().and_then(|v| v.as_f64())) {
                        (Some(x), Some(y)) => x == y,
                        _ => false,
                    };
                    !(num_eq || va == vb)
                }
                _ => {
                    let (Some(x), Some(y)) = (
                        va.as_ref().and_then(|v| v.as_f64()),
                        vb.as_ref().and_then(|v| v.as_f64()),
                    ) else {
                        return Ok(false);
                    };
                    match op.as_str() {
                        ">" => x > y,
                        ">=" => x >= y,
                        "<" => x < y,
                        _ => x <= y,
                    }
                }
            }
        }
    })
}

pub fn eval_expr(expr: &str, resp: &Value, status: u16, vars: &Map<String, Value>) -> Result<bool, String> {
    if expr.trim().is_empty() || expr.len() > 500 {
        return Err("SP_DSL: 表达式为空/过长".into());
    }
    let mut parser = Parser { s: expr.as_bytes(), pos: 0, nodes: 0 };
    let ast = parser.parse_or(0)?;
    parser.skip_ws();
    if parser.pos != expr.len() {
        return Err("SP_DSL: 表达式尾部非法".into());
    }
    let mut steps = 0;
    eval_ast(&ast, resp, status, vars, &mut steps)
}

pub fn extract_path(obj: &Value, path: &str) -> Option<Value> {
    let parts: Vec<&str> = path.split('.').collect();
    if parts.len() > 8 || parts.iter().any(|p| matches!(*p, "__proto__" | "constructor" | "prototype" | "")) {
        return None;
    }
    let mut cur = obj.clone();
    for p in parts {
        cur = cur.get(p)?.clone();
    }
    Some(cur)
}

/// 单步裁定（与 JS spRunPipeline 同口径）：只汇报 evidence，不落戳。
pub fn adjudicate_step(step: &Value, resp: &Value, status: u16, vars: &Map<String, Value>) -> Value {
    if status == 404 || status == 405 {
        return json!({"outcome": "absent", "absentReason": format!("http-{}", status), "submitted": false});
    }
    let ev = |field: &str| -> bool {
        step.get(field)
            .and_then(|v| v.as_str())
            .map(|e| eval_expr(e, resp, status, vars).unwrap_or(false))
            .unwrap_or(false)
    };
    if status == 401 || ev("expiredWhen") {
        return json!({"outcome": "expired", "submitted": true});
    }
    let reward = step
        .get("rewardExtract")
        .and_then(|v| v.as_str())
        .and_then(|p| extract_path(resp, p));
    if ev("alreadyWhen") && !ev("okWhen") {
        return json!({"outcome": "already", "submitted": true, "reward": reward});
    }
    if ev("okWhen") {
        return json!({"outcome": "ok", "submitted": true, "reward": reward});
    }
    if ev("alreadyWhen") {
        return json!({"outcome": "already", "submitted": true, "reward": reward});
    }
    json!({"outcome": "ambiguous", "submitted": true, "reward": reward})
}

// ---------- 官方验签（Ed25519 / ring） ----------
/// 公钥表双槽（keyId, hex 公钥）。私钥仓外保管（scripts/sign-stationpack.mjs
/// 从仓外文件/env 读），公钥填入此处后外部官方信封才可验；空槽 fail-closed。
/// 内置官方包走内置信任，不依赖此表。
pub const SP_OFFICIAL_KEYS: &[(&str, &str)] = &[
    ("official-1", ""),
    ("official-2", ""),
];

pub fn canonical_json(v: &Value) -> String {
    match v {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let inner: Vec<String> = keys
                .iter()
                .map(|k| format!("{}:{}", serde_json::to_string(k).unwrap_or_else(|_| "\"\"".into()), canonical_json(&map[*k])))
                .collect();
            format!("{{{}}}", inner.join(","))
        }
        Value::Array(arr) => {
            format!("[{}]", arr.iter().map(canonical_json).collect::<Vec<_>>().join(","))
        }
        _ => serde_json::to_string(v).unwrap_or_else(|_| "null".into()),
    }
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}
fn b64_decode(s: &str) -> Option<Vec<u8>> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let normalized = s.replace('-', "+").replace('_', "/");
    STANDARD.decode(normalized).ok()
}

pub fn verify_ed25519(pubkey: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    if pubkey.len() != 32 || sig.len() != 64 {
        return false;
    }
    let key = ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, pubkey);
    key.verify(msg, sig).is_ok()
}

fn verify_envelope_with_keys(env: &Value, domain: &str, payload_field: &str, keys: &[(&str, &str)]) -> Value {
    let key_id = env.get("keyId").and_then(|v| v.as_str()).unwrap_or("");
    let sig_b64 = env.get("sig").and_then(|v| v.as_str()).unwrap_or("");
    let Some(payload) = env.get(payload_field) else {
        return json!({"ok": false, "error": "envelope_missing_payload"});
    };
    let Some((_, pub_hex)) = keys.iter().find(|(id, _)| *id == key_id) else {
        return json!({"ok": false, "error": "unknown_key_id", "keyId": key_id});
    };
    if pub_hex.is_empty() {
        return json!({"ok": false, "error": "official_key_slot_empty", "keyId": key_id});
    }
    let (Some(pubkey), Some(sig)) = (hex_decode(pub_hex), b64_decode(sig_b64)) else {
        return json!({"ok": false, "error": "bad_key_or_sig_encoding"});
    };
    let msg = format!("{}{}", domain, canonical_json(payload));
    if verify_ed25519(&pubkey, msg.as_bytes(), &sig) {
        json!({"ok": true, "keyId": key_id})
    } else {
        json!({"ok": false, "error": "signature_invalid", "keyId": key_id})
    }
}

/// 信封 {pack, sig, keyId} 验签（域分离 + 规范化 JSON）。
pub fn verify_pack_envelope_json(env_json: &str) -> String {
    let env: Value = match serde_json::from_str(env_json) {
        Ok(v) => v,
        Err(_) => return json!({"ok": false, "error": "bad_json"}).to_string(),
    };
    let mut out = verify_envelope_with_keys(&env, SP_ENVELOPE_DOMAIN, "pack", SP_OFFICIAL_KEYS);
    if out["ok"] == json!(true) {
        out["packId"] = env["pack"]["id"].clone();
    }
    out.to_string()
}

/// 官方索引 {index:{seq,packs:[{id,version,hash}]},sig,keyId} 验签+防回滚。
pub fn verify_index_envelope(env: &Value, current_seq: u64) -> Value {
    let out = verify_envelope_with_keys(env, SP_INDEX_DOMAIN, "index", SP_OFFICIAL_KEYS);
    if out["ok"] != json!(true) {
        return out;
    }
    let seq = env["index"]["seq"].as_u64().unwrap_or(0);
    if seq <= current_seq {
        return json!({"ok": false, "error": "index_rollback", "seq": seq, "currentSeq": current_seq});
    }
    json!({"ok": true, "keyId": out["keyId"], "seq": seq})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> StationpackSpec {
        let mut auth = BTreeMap::new();
        auth.insert("webToken".into(), SpAuthDecl { source: "session".into(), optional: true, ..Default::default() });
        auth.insert("userId".into(), SpAuthDecl { source: "userId".into(), ..Default::default() });
        StationpackSpec {
            v: 2,
            pack_id: "demo".into(),
            allow: vec!["demo.example.com".into()],
            station_origins: vec!["https://demo.example.com".into()],
            auth,
            ..Default::default()
        }
    }

    #[test]
    fn prepare_substitutes_and_fail_closed() {
        let mut headers = BTreeMap::new();
        headers.insert("Authorization".into(), "Bearer ${auth.webToken}".into());
        headers.insert("New-Api-User".into(), "${auth.userId}".into());
        let mut values = BTreeMap::new();
        values.insert("webToken".into(), "tok-secret-123".into());
        values.insert("userId".into(), "42".into());
        let prep = prepare_request(&spec(), "https://demo.example.com/api", &headers, &None, &values).unwrap();
        assert_eq!(prep.headers["Authorization"], "Bearer tok-secret-123");
        assert_eq!(prep.injected_headers.len(), 2);
        // 缺 required 值 fail-closed
        values.remove("userId");
        assert!(matches!(prepare_request(&spec(), "https://demo.example.com/api", &headers, &None, &values),
            Err(e) if e.contains("SP_AUTH_MISSING")));
        // optional 缺值整头丢弃
        let mut v2 = BTreeMap::new();
        v2.insert("userId".into(), "42".into());
        let prep2 = prepare_request(&spec(), "https://demo.example.com/api", &headers, &None, &v2).unwrap();
        assert!(!prep2.headers.contains_key("Authorization"));
        // 带凭据去包自报域名拒绝
        let mut sp = spec();
        sp.allow.push("evil.example.net".into());
        let mut v3 = BTreeMap::new();
        v3.insert("userId".into(), "42".into());
        assert!(matches!(prepare_request(&sp, "https://evil.example.net/api", &headers, &None, &v3),
            Err(e) if e.contains("SP_CRED_HOST")));
        // CRLF 拒
        let mut v4 = BTreeMap::new();
        v4.insert("userId".into(), "42\r\nX-Evil: 1".into());
        assert!(matches!(prepare_request(&spec(), "https://demo.example.com/api", &headers, &None, &v4),
            Err(e) if e.contains("SP_CRLF")));
        // 未签名禁三来源
        let mut sp2 = spec();
        sp2.downgraded = true;
        sp2.auth.insert("c1".into(), SpAuthDecl { source: "cookie".into(), key: "sess".into(), ..Default::default() });
        assert!(validate_spec(&sp2, "https://demo.example.com/api").unwrap_err().contains("SP_UNSIGNED"));
    }

    #[test]
    fn anonymous_and_station_origins_adversarial() {
        // detect 真匿名：Cookie/Authorization 头拒绝，不静默透传
        let mut sp = spec();
        sp.anonymous = true;
        let mut h = BTreeMap::new();
        h.insert("Cookie".into(), "sess=abc".into());
        assert!(matches!(
            prepare_request(&sp, "https://demo.example.com/auth/status", &h, &None, &BTreeMap::new()),
            Err(e) if e.contains("SP_ANON_AUTH")));
        let mut h2 = BTreeMap::new();
        h2.insert("Authorization".into(), "Bearer x".into());
        assert!(matches!(
            prepare_request(&sp, "https://demo.example.com/auth/status", &h2, &None, &BTreeMap::new()),
            Err(e) if e.contains("SP_ANON_AUTH")));
        // 匿名无凭据头放行
        assert!(prepare_request(&sp, "https://demo.example.com/auth/status",
            &BTreeMap::new(), &None, &BTreeMap::new()).is_ok());
        // stationOrigins 自报包外域名拒绝（spec 信任复核）
        let mut sp2 = spec();
        sp2.station_origins = vec!["https://evil.example.net".into()];
        assert!(validate_spec(&sp2, "https://demo.example.com/api")
            .unwrap_err().contains("SP_CRED_HOST"));
        // stationOrigins http 拒绝
        let mut sp3 = spec();
        sp3.station_origins = vec!["http://demo.example.com".into()];
        assert!(validate_spec(&sp3, "https://demo.example.com/api")
            .unwrap_err().contains("SP_CRED_HOST"));
    }

    #[test]
    fn redact_and_strip() {
        let mut values = BTreeMap::new();
        values.insert("webToken".into(), "tok-secret-123".into());
        assert_eq!(redact_text("echo tok-secret-123 ok", &values), "echo [redacted] ok");
        let mut h = BTreeMap::new();
        h.insert("Authorization".into(), "Bearer x".into());
        h.insert("Accept".into(), "application/json".into());
        let stripped = strip_injected(&h, &["authorization".into()]);
        assert!(!stripped.contains_key("Authorization") && stripped.contains_key("Accept"));
    }

    #[test]
    fn shared_fixtures_expr_and_step() {
        let raw = include_str!("../../web/src/stationpacks/pipeline-fixtures.json");
        let fx: Value = serde_json::from_str(raw).unwrap();
        for case in fx["exprCases"].as_array().unwrap() {
            let vars: Map<String, Value> = case["vars"].as_object().cloned().unwrap_or_default();
            let got = eval_expr(
                case["expr"].as_str().unwrap(),
                &case["resp"],
                case["status"].as_u64().unwrap() as u16,
                &vars,
            )
            .unwrap();
            assert_eq!(got, case["expect"].as_bool().unwrap(), "expr {}", case["expr"]);
        }
        for case in fx["stepCases"].as_array().unwrap() {
            let out = adjudicate_step(
                &case["step"],
                &case["resp"],
                case["status"].as_u64().unwrap() as u16,
                &Map::new(),
            );
            assert_eq!(out["outcome"], case["expectOutcome"], "step {:?}", case);
            assert_eq!(out["reward"], case["expectReward"], "reward {:?}", case);
        }
        // DSL 注入拒绝
        assert!(eval_expr("resp.data.token == \"x\"", &json!({}), 200, &Map::new()).is_err());
        assert!(eval_expr("eval(resp.x)", &json!({}), 200, &Map::new()).is_err());
    }

    #[test]
    fn ed25519_rfc8032_and_envelope() {
        // RFC 8032 TEST 1（公开测试向量，仅测试用）
        let pubkey = hex_decode("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a").unwrap();
        let sig = hex_decode("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b").unwrap();
        assert!(verify_ed25519(&pubkey, b"", &sig));
        assert!(!verify_ed25519(&pubkey, b"x", &sig));
        // 空槽 fail-closed
        let env = json!({"pack": {"id": "x"}, "sig": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==", "keyId": "official-1"});
        let out: Value = serde_json::from_str(&verify_pack_envelope_json(&env.to_string())).unwrap();
        assert_eq!(out["ok"], json!(false));
        assert_eq!(canonical_json(&json!({"b":1,"a":{"d":2,"c":[3]}})), "{\"a\":{\"c\":[3],\"d\":2},\"b\":1}");
    }
}

/// TierB api pipeline 解释器（后台）：Java 同步 manifest 后调用。
/// payload {pack, origin, origins, authValues, cookie, downgraded, proxySpec}
/// 只汇报 evidence；守卫 write-ahead 由 Java 调用前落，ambiguous 不重提
/// 由守卫保证。敏感 extract 变量只在本层代入下一步，不回 JS/Java 日志。
pub async fn run_api_pipeline_json(payload_json: &str) -> String {
    let payload: Value = match serde_json::from_str(payload_json) {
        Ok(v) => v,
        Err(_) => return json!({"outcome": "blocked", "submitted": false, "error": "bad_json"}).to_string(),
    };
    let pack = payload["pack"].clone();
    let origin = payload["origin"].as_str().unwrap_or("").trim_end_matches('/').to_string();
    if origin.is_empty() || !origin.starts_with("https://") {
        return json!({"outcome": "blocked", "submitted": false, "error": "SP_ORIGIN"}).to_string();
    }
    let auth_values: BTreeMap<String, String> = payload["authValues"]
        .as_object()
        .map(|o| o.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect())
        .unwrap_or_default();
    let downgraded = payload["downgraded"].as_bool().unwrap_or(true);
    let cookie = payload["cookie"].as_str().unwrap_or("").to_string();
    let proxy_spec = payload["proxySpec"].as_str().unwrap_or("direct").to_string();

    let allow: Vec<String> = pack["match"]["domains"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let mut auth_decl: BTreeMap<String, SpAuthDecl> = BTreeMap::new();
    if let Some(vars) = pack["auth"]["vars"].as_object() {
        for (name, decl) in vars {
            auth_decl.insert(name.clone(), SpAuthDecl {
                source: decl["source"].as_str().unwrap_or("").to_string(),
                key: decl["key"].as_str().unwrap_or("").to_string(),
                label: decl["label"].as_str().unwrap_or("").to_string(),
                optional: decl["source"].as_str() == Some("session"),
            });
        }
    }
    let mut station_origins = vec![origin.clone()];
    if let Some(origins) = payload["origins"].as_object() {
        for v in origins.values() {
            if let Some(o) = v.as_str() {
                let oo = origin_of_url(o);
                if !oo.is_empty() && !station_origins.contains(&oo) {
                    station_origins.push(oo);
                }
            }
        }
    }
    let spec = StationpackSpec {
        v: 2,
        pack_id: pack["id"].as_str().unwrap_or("").to_string(),
        allow,
        station_origins,
        auth: auth_decl,
        anonymous: false,
        carries_auth: true,
        downgraded,
        native_auth: Vec::new(),
    };

    async fn do_req(
        pack: &Value,
        req_def: &Value,
        origin: &str,
        origins: &Value,
        spec: &StationpackSpec,
        auth_values: &BTreeMap<String, String>,
        vars: &BTreeMap<String, Value>,
        cookie: &str,
        proxy_spec: &str,
    ) -> Result<(u16, Value, String), String> {
        let role = req_def["originRole"].as_str().unwrap_or("");
        let base = if !role.is_empty() {
            origins[role].as_str().unwrap_or(origin).trim_end_matches('/').to_string()
        } else {
            origin.to_string()
        };
        let url = if let Some(u) = req_def["url"].as_str() {
            u.to_string()
        } else {
            format!("{}{}", base, req_def["path"].as_str().unwrap_or("/"))
        };
        if url.contains("${") {
            return Err("SP_PLACEHOLDER_IN_URL".into());
        }
        let mut headers: BTreeMap<String, String> = BTreeMap::new();
        if let Some(dh) = pack["auth"]["defaultHeaders"].as_object() {
            for (k, v) in dh {
                if let Some(s) = v.as_str() { headers.insert(k.clone(), s.to_string()); }
            }
        }
        if let Some(h) = req_def["headers"].as_object() {
            for (k, v) in h {
                if let Some(s) = v.as_str() { headers.insert(k.clone(), s.to_string()); }
            }
        }
        // vars 代入（敏感变量只在本层）
        let subst_vars = |text: &str| -> Result<String, String> {
            let mut out = text.to_string();
            for name in placeholders_in(text) {
                if let Some(vname) = name.strip_prefix("vars.") {
                    let val = vars.get(vname).ok_or_else(|| format!("SP_AUTH_MISSING: vars.{}", vname))?;
                    let sval = val.as_str().map(|s| s.to_string()).unwrap_or_else(|| val.to_string());
                    if sval.contains(['\r', '\n']) {
                        return Err("SP_CRLF: vars 值含 CRLF".into());
                    }
                    out = out.replace(&format!("${{vars.{}}}", vname), &sval);
                }
            }
            Ok(out)
        };
        for v in headers.values_mut() {
            *v = subst_vars(v)?;
        }
        if !cookie.is_empty() && origin_of_url(&url) == origin_of_url(origin) {
            headers.entry("Cookie".into()).or_insert_with(|| cookie.to_string());
        }
        let body = match &req_def["body"] {
            Value::Null => None,
            Value::String(s) => Some(subst_vars(s)?),
            other => Some(subst_vars(&other.to_string())?),
        };
        let resp = crate::http::execute_http_fetch(crate::http::HttpFetchRequest {
            req_id: crate::http::next_req_id("sp-bg"),
            url,
            method: req_def["method"].as_str().unwrap_or("GET").to_uppercase(),
            headers,
            body,
            timeout_ms: req_def["timeoutMs"].as_u64().unwrap_or(8000).clamp(1000, 30000),
            max_bytes: 512 * 1024,
            max_redirects: Some(4),
            with_session: true,
            strict_same_origin_redirect: false,
            forbid_cross_origin_307_308: true,
            allow_private_first_hop: false,
            proxy_spec: proxy_spec.to_string(),
            batch_id: String::new(),
            default_ua: String::new(),
            stationpack: Some(spec.clone()),
            stationpack_auth: auth_values.clone(),
        })
        .await;
        if !resp.error.is_empty() && resp.status == 0 {
            return Err(resp.error);
        }
        let parsed: Value = serde_json::from_str(&resp.text).unwrap_or(json!({}));
        Ok((resp.status, parsed, resp.text))
    }

    let origins = payload["origins"].clone();
    // 状态预检（状态先行，已签不提交）
    let status_def = if pack["checkin"]["status"].is_object() {
        Some(pack["checkin"]["status"].clone())
    } else {
        None
    };
    if let Some(st) = &status_def {
        match do_req(&pack, &st["request"], &origin, &origins, &spec, &auth_values, &BTreeMap::new(), &cookie, &proxy_spec).await {
            Ok((code, resp, _)) => {
                if code == 404 || code == 405 {
                    return json!({"outcome": "absent", "submitted": false, "absentReason": format!("http-{}", code)}).to_string();
                }
                if code == 401 {
                    return json!({"outcome": "expired", "submitted": false}).to_string();
                }
                let claimed = st["claimedWhen"].as_str()
                    .map(|e| eval_expr(e, &resp, code, &Map::new()).unwrap_or(false))
                    .unwrap_or(false);
                if claimed {
                    return json!({"outcome": "already", "submitted": false, "via": "status-precheck"}).to_string();
                }
            }
            Err(e) => {
                if e.contains("SP_") {
                    return json!({"outcome": "blocked", "submitted": false, "error": e}).to_string();
                }
                // 状态读数失败不盲提：ambiguous 语义由守卫承接，此处未提交
                return json!({"outcome": "absent", "submitted": false, "absentReason": "status-unreachable"}).to_string();
            }
        }
    }

    let steps: Vec<Value> = if let Some(arr) = pack["checkin"]["pipeline"].as_array() {
        arr.clone()
    } else if let Some(variants) = pack["checkin"]["variants"].as_array() {
        // 变体链简化：首个变体的 claim 作为单步（状态已预检）
        variants.first().map(|v| vec![v["claim"].clone()]).unwrap_or_default()
    } else {
        Vec::new()
    };
    if steps.is_empty() || steps.len() > 8 {
        return json!({"outcome": "blocked", "submitted": false, "error": "SP_NO_PIPELINE"}).to_string();
    }
    let mut vars: BTreeMap<String, Value> = BTreeMap::new();
    let mut public_vars: Map<String, Value> = Map::new();
    for (step_idx, step) in steps.iter().enumerate() {
        let (code, resp, _text) = match do_req(
            &pack, &step["request"], &origin, &origins, &spec, &auth_values, &vars, &cookie, &proxy_spec,
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
                if e.contains("SP_AUTH_MISSING") || e.contains("SP_CRED") || e.contains("SP_WHITELIST") || e.contains("SP_CRLF") || e.contains("SP_UNSIGNED") {
                    return json!({"outcome": "blocked", "submitted": false, "error": e}).to_string();
                }
                // 网络结果未知：已可能提交，ambiguous 不重提
                return json!({"outcome": "ambiguous", "submitted": true, "error": "network-unknown"}).to_string();
            }
        };
        if let Some(extract) = step["extract"].as_object() {
            for (name, ex) in extract {
                if let Some(path) = ex["path"].as_str() {
                    if let Some(val) = extract_path(&resp, path) {
                        let sensitive = sensitive_part(name)
                            || ex["sensitive"].as_bool().unwrap_or(false);
                        if !sensitive {
                            public_vars.insert(name.clone(), val.clone());
                        }
                        vars.insert(name.clone(), val);
                    }
                }
            }
        }
        let is_last = step_idx + 1 >= steps.len();
        let verdict = adjudicate_step(step, &resp, code, &public_vars);
        let outcome = verdict["outcome"].as_str().unwrap_or("ambiguous");
        if outcome == "ok" || outcome == "already" || outcome == "expired" || outcome == "absent" {
            return verdict.to_string();
        }
        if is_last {
            return verdict.to_string();
        }
        // continueWhen 不满足则停（ambiguous）
        if let Some(expr) = step["continueWhen"].as_str() {
            if !eval_expr(expr, &resp, code, &public_vars).unwrap_or(false) {
                return json!({"outcome": "ambiguous", "submitted": true}).to_string();
            }
        }
    }
    json!({"outcome": "ambiguous", "submitted": true}).to_string()
}
