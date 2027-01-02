use crate::crypto::{decrypt_backup_with_password, encrypt_backup_with_password};
use crate::http::{check_proxy_dns_ssrf, get_or_build_client};
use crate::security::{
    is_disallowed_host_literal, is_http_or_https_url, is_https_downgrade, origin_of_url,
};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use url::Url;

const MAX_WEBDAV_BYTES: usize = 12 * 1024 * 1024;

fn check_webdav_upload_size(len: usize) -> Result<(), String> {
    if len > MAX_WEBDAV_BYTES {
        let mb = (len as f64) / (1024.0 * 1024.0);
        return Err(format!("备份体积 {:.2}MB 超过 12MB 同步上限（下载恢复上限同为 12MB），已取消上传以防覆盖可用备份", mb));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavRequest {
    pub url: String,
    #[serde(default)]
    pub remote_file: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub pass: String,
    #[serde(default)]
    pub enc_pass: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub proxy_spec: String,
    #[serde(default)]
    pub allow_private_host: bool,
}

pub(crate) fn validate_webdav_url(raw: &str, allow_private: bool) -> Result<Url, String> {
    if !is_http_or_https_url(raw) { return Err("仅允许 http:// 或 https:// WebDAV 地址".to_string()); }
    let u = Url::parse(raw.trim()).map_err(|e| format!("WebDAV 地址无效: {}", e))?;
    if !u.username().is_empty() || u.password().is_some() { return Err("安全拦截：WebDAV 地址禁止内嵌账号密码".to_string()); }
    let host = u.host_str().unwrap_or("");
    if !allow_private && is_disallowed_host_literal(host) { return Err(format!("安全拦截：禁止访问保留地址 ({})", host)); }
    Ok(u)
}

pub(crate) fn join_webdav_url(base: &str, remote_file: &str) -> String {
    let b = base.trim().trim_end_matches('/');
    let rf_raw = remote_file.trim().replace('\\', "/");
    let safe_segs: Vec<&str> = rf_raw
        .split('/')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .collect();
    if safe_segs.is_empty() { b.to_string() } else { format!("{}/{}", b, safe_segs.join("/")) }
}

pub(crate) fn parent_webdav_dir(target_url: &str) -> Option<String> {
    let u = Url::parse(target_url).ok()?;
    let trimmed = u.path().trim_end_matches('/');
    let slash = trimmed.rfind('/')?;
    if slash == 0 { return None; }
    let parent_path = &trimmed[..slash];
    let origin = origin_of_url(target_url);
    if origin.is_empty() || parent_path.is_empty() { None } else { Some(format!("{}{}", origin, parent_path)) }
}

fn build_dav_headers(user: &str, pass: &str, content_type: Option<&str>) -> HeaderMap {
    let mut h = HeaderMap::new();
    let ua = format!("MirrorStation/{}", env!("CARGO_PKG_VERSION"));
    if let Ok(hv) = HeaderValue::from_str(&ua) { h.insert(HeaderName::from_static("user-agent"), hv); }
    if !user.is_empty() {
        let token = B64.encode(format!("{}:{}", user, pass).as_bytes());
        if let Ok(hv) = HeaderValue::from_str(&format!("Basic {}", token)) { h.insert(HeaderName::from_static("authorization"), hv); }
    }
    if let Some(ct) = content_type {
        if let Ok(hv) = HeaderValue::from_str(ct) { h.insert(HeaderName::from_static("content-type"), hv); }
    }
    h
}

/* 批二·WebDAV 超时脱节：旧每跳 25s×3 跳 + PUT→MKCOL→PUT 三段,
   总时长可达 75s+, JS 45s 先超时清 busy, 用户重试与迟到上传并发。
   现全操作共享总 deadline(test 25s / 上传下载 80s), 每跳只拿
   剩余预算; JS 计时对齐 35s/95s。 */
async fn send_dav_with_redirects(
    proxy_spec: &str, start_url: &str, method: Method, user: &str, pass: &str,
    body: Option<Vec<u8>>, content_type: Option<&str>, allow_private_first_hop: bool,
    deadline: Instant,
) -> Result<reqwest::Response, String> {
    let mut cur_url = start_url.trim().to_string();
    let orig_origin = origin_of_url(&cur_url);
    for hop in 0..3 {
        let same_orig = !orig_origin.is_empty() && orig_origin == origin_of_url(&cur_url);
        let hop_allow_private = allow_private_first_hop && (hop == 0 || same_orig);
        let parsed = validate_webdav_url(&cur_url, hop_allow_private)?;
        check_proxy_dns_ssrf(proxy_spec, &parsed, hop_allow_private).await?;
        let client = get_or_build_client(proxy_spec, hop_allow_private)?;
        let hmap = if same_orig { build_dav_headers(user, pass, content_type) } else { build_dav_headers("", "", content_type) };
        let remain = deadline.saturating_duration_since(Instant::now());
        if remain < Duration::from_millis(1500) { return Err("WebDAV 操作总超时（结果未确认）".to_string()); }
        let mut req = client.request(method.clone(), &cur_url).headers(hmap).timeout(remain.min(Duration::from_secs(25)));
        if let Some(ref b) = body { req = req.body(b.clone()); }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        let code = resp.status().as_u16();
        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(|s| s.to_string()) {
                if !loc.is_empty() {
                    let next = parsed.join(&loc).map_err(|e| format!("重定向地址无效: {}", e))?.to_string();
                    if !is_http_or_https_url(&next) { return Err("已拦截非法重定向协议".to_string()); }
                    if is_https_downgrade(&cur_url, &next) { return Err("安全拦截：WebDAV 禁止 HTTPS 降级重定向至 HTTP".to_string()); }
                    let next_same = !orig_origin.is_empty() && orig_origin == origin_of_url(&next);
                    if !next_same && (body.is_some() || !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS)) {
                        return Err(format!("安全拦截：WebDAV 禁止跨源重定向写入或转发备份体 ({})", origin_of_url(&next)));
                    }
                    cur_url = next;
                    continue;
                }
            }
        }
        return Ok(resp);
    }
    Err("WebDAV 重定向次数过多".to_string())
}

pub async fn webdav_test(req: WebDavRequest) -> String {
    let resp = match send_dav_with_redirects(&req.proxy_spec, &req.url, Method::OPTIONS, &req.user, &req.pass, None, None, req.allow_private_host, Instant::now() + Duration::from_secs(25)).await {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "status": 0, "message": e}).to_string(),
    };
    let code = resp.status().as_u16();
    let ok = (200..300).contains(&code) || code == 405;
    let msg = if ok { format!("连接成功 (HTTP {})", code) } else { format!("认证或路径错误 (HTTP {})", code) };
    json!({"ok": ok, "status": code, "message": msg}).to_string()
}

pub async fn webdav_upload(req: WebDavRequest) -> String {
    let deadline = Instant::now() + Duration::from_secs(80);
    if req.url.trim().is_empty() { return json!({"ok": false, "status": 0, "message": "请先配置 WebDAV 地址"}).to_string(); }
    let rfile = if req.remote_file.trim().is_empty() { "jingzhan-backup.json".to_string() } else { req.remote_file.trim().to_string() };
    let encrypted = !req.enc_pass.is_empty();
    let payload = if encrypted {
        match encrypt_backup_with_password(&req.content, &req.enc_pass) {
            Ok(s) => s,
            Err(e) => return json!({"ok": false, "status": 0, "message": e}).to_string(),
        }
    } else { req.content.clone() };
    let target_url = join_webdav_url(&req.url, &rfile);
    let bytes = payload.into_bytes();
    if let Err(size_err) = check_webdav_upload_size(bytes.len()) {
        return json!({"ok": false, "status": 0, "encrypted": encrypted, "message": size_err}).to_string();
    }
    let mut resp = match send_dav_with_redirects(&req.proxy_spec, &target_url, Method::PUT, &req.user, &req.pass, Some(bytes.clone()), Some("application/json; charset=utf-8"), req.allow_private_host, deadline).await {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "status": 0, "message": e}).to_string(),
    };
    let mut code = resp.status().as_u16();
    if code == 404 || code == 409 {
        if let Some(parent) = parent_webdav_dir(&target_url) {
            if let Ok(mkcol) = Method::from_bytes(b"MKCOL") {
                let _ = send_dav_with_redirects(&req.proxy_spec, &parent, mkcol, &req.user, &req.pass, None, None, req.allow_private_host, deadline).await;
            }
        }
        if let Ok(r2) = send_dav_with_redirects(&req.proxy_spec, &target_url, Method::PUT, &req.user, &req.pass, Some(bytes), Some("application/json; charset=utf-8"), req.allow_private_host, deadline).await {
            resp = r2;
            code = resp.status().as_u16();
        }
    }
    let ok = (200..300).contains(&code);
    let msg = if ok { format!("上传成功 ({})", rfile) } else { format!("上传失败 HTTP {}", code) };
    json!({"ok": ok, "status": code, "encrypted": encrypted, "message": msg}).to_string()
}

pub async fn webdav_download(req: WebDavRequest) -> String {
    let deadline = Instant::now() + Duration::from_secs(80);
    if req.url.trim().is_empty() { return json!({"ok": false, "status": 0, "message": "请先配置 WebDAV 地址"}).to_string(); }
    let rfile = if req.remote_file.trim().is_empty() { "jingzhan-backup.json".to_string() } else { req.remote_file.trim().to_string() };
    let target_url = join_webdav_url(&req.url, &rfile);
    let resp = match send_dav_with_redirects(&req.proxy_spec, &target_url, Method::GET, &req.user, &req.pass, None, None, req.allow_private_host, deadline).await {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "status": 0, "message": e}).to_string(),
    };
    let code = resp.status().as_u16();
    if !(200..300).contains(&code) {
        let msg = if code == 404 { "云端暂无备份文件 (404)".to_string() } else { format!("拉取失败 HTTP {}", code) };
        return json!({"ok": false, "status": code, "message": msg}).to_string();
    }
    let mut buf: Vec<u8> = Vec::with_capacity(16384);
    let mut stream = resp.bytes_stream();
    loop {
        let remain = deadline.saturating_duration_since(Instant::now());
        if remain < Duration::from_millis(500) {
            return json!({"ok": false, "status": 0, "message": "WebDAV 拉取总超时（结果未确认）"}).to_string();
        }
        let chunk_res = match tokio::time::timeout(remain, stream.next()).await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(_) => return json!({"ok": false, "status": 0, "message": "WebDAV 拉取总超时（结果未确认）"}).to_string(),
        };
        match chunk_res {
            Ok(chunk) => {
                if buf.len() + chunk.len() > MAX_WEBDAV_BYTES { return json!({"ok": false, "status": code, "message": "云端文件超过 12MB 上限"}).to_string(); }
                buf.extend_from_slice(&chunk);
            }
            Err(e) => return json!({"ok": false, "status": 0, "message": e.to_string()}).to_string(),
        }
    }
    let mut raw = String::from_utf8_lossy(&buf).trim().to_string();
    let probe: Value = match serde_json::from_str::<Value>(&raw) {
        Ok(v) if v.is_object() => v,
        _ => return json!({"ok": false, "status": code, "message": "云端返回非 JSON 内容，请检查 WebDAV 地址或文件名"}).to_string(),
    };
    let mut was_encrypted = false;
    if probe.get("schema").and_then(|v| v.as_str()) == Some("jingzhan-encrypted-v1") {
        if req.enc_pass.is_empty() { return json!({"ok": false, "needPassword": true, "message": "云端备份已加密，请在上方填入加密口令后重试"}).to_string(); }
        match decrypt_backup_with_password(&raw, &req.enc_pass) {
            Ok(plain) => { raw = plain; was_encrypted = true; },
            Err(_) => return json!({"ok": false, "needPassword": true, "message": "解密失败，请核对云端加密口令是否正确"}).to_string(),
        }
    }
    json!({"ok": true, "status": code, "name": rfile, "content": raw, "encrypted": was_encrypted}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_webdav_helpers_and_validation() {
        assert_eq!(join_webdav_url("https://dav.example.com/dav/", "/b.json"), "https://dav.example.com/dav/b.json");
        assert_eq!(parent_webdav_dir("https://dav.example.com/dav/sub/b.json").as_deref(), Some("https://dav.example.com/dav/sub"));
        assert_eq!(parent_webdav_dir("https://dav.example.com/b.json"), None);
        assert!(validate_webdav_url("https://u:p@dav.example.com/dav", true).is_err());
        assert!(validate_webdav_url("http://127.0.0.1:8080/dav", false).is_err());
        assert!(check_webdav_upload_size(MAX_WEBDAV_BYTES).is_ok());
        assert!(check_webdav_upload_size(MAX_WEBDAV_BYTES + 1).is_err());
    }
}
