use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Component, Path, PathBuf};
use url::Url;

pub const SNAPSHOT_DIR_NAME: &str = ".jz_snapshots";

pub const IGNORED_DIRS: &[&str] = &[
    ".git", "node_modules", ".gradle", "build", "dist", ".next", "__pycache__",
    ".idea", ".vscode", ".jz_snapshots", "target", ".dart_tool", ".cache",
];

pub const BINARY_EXTS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
    ".mp4", ".webm", ".mp3", ".wav", ".ogg", ".zip", ".gz", ".tar", ".7z", ".rar",
    ".apk", ".dex", ".jar", ".class", ".so", ".dll", ".exe", ".pdf",
    ".ttf", ".otf", ".woff", ".woff2",
];

pub fn is_http_or_https_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if let Ok(u) = Url::parse(trimmed) {
        matches!(u.scheme(), "http" | "https") && u.host_str().is_some()
    } else {
        false
    }
}

pub fn origin_of_url(raw: &str) -> String {
    if let Ok(u) = Url::parse(raw.trim()) {
        let scheme = u.scheme().to_ascii_lowercase();
        if scheme != "http" && scheme != "https" {
            return String::new();
        }
        let host = match u.host_str() {
            Some(h) => h.to_ascii_lowercase(),
            None => return String::new(),
        };
        let port = u.port();
        let default_port = if scheme == "https" { 443 } else { 80 };
        match port {
            Some(p) if p != default_port => format!("{}://{}:{}", scheme, host, p),
            _ => format!("{}://{}", scheme, host),
        }
    } else {
        String::new()
    }
}

pub fn is_https_downgrade(from_url: &str, to_url: &str) -> bool {
    match (Url::parse(from_url.trim()).ok(), Url::parse(to_url.trim()).ok()) {
        (Some(fu), Some(tu)) => fu.scheme().eq_ignore_ascii_case("https") && !tu.scheme().eq_ignore_ascii_case("https"),
        _ => false,
    }
}

pub fn is_sensitive_header_name(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "host" | "cookie" | "authorization" | "proxy-authorization"
            | "x-auth-session" | "x-access-token" | "x-auth-token" | "x-api-token"
            | "x-api-key" | "x-goog-api-key" | "api-key"
            | "new-api-user" | "veloera-user" | "x-csrf-token" | "private-token"
            | "x-claude-code-session-id" | "openai-organization" | "openai-project"
    )
}

pub fn is_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let oct = v4.octets();
            oct[0] == 198 && (oct[1] == 18 || oct[1] == 19)
        }
        IpAddr::V6(v6) => {
            // 与 Java isFakeIpAddress 对齐并补 mihomo 默认段：此前 Rust
            // 只认 v4 假 IP，手机开 sing-box/mihomo 的 v6 假 IP 时
            // AAAA 被当 ULA 私网整单拦截（站点因 allowPrivate 放行能通，
            // 分享接口不在放行名单就全挂）。sing-box fakeip 默认
            // fc00::/18；mihomo fake-ip-range6 默认 fdfe:dcba:9876::/64。
            let seg = v6.segments();
            (seg[0] == 0xfc00 && seg[1] < 0x4000)
                || (seg[0] == 0xfdfe && seg[1] == 0xdcba && seg[2] == 0x9876 && seg[3] == 0x0000)
        }
    }
}

pub fn is_disallowed_ip(ip: IpAddr) -> bool {
    if is_fake_ip(ip) {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        IpAddr::V6(v6) => is_disallowed_ipv6(v6),
    }
}

fn is_disallowed_ipv4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_multicast()
        || v4.is_unspecified()
        || o[0] == 0
        || (o[0] == 100 && (o[1] & 0xC0) == 64)
        || (o[0] == 169 && o[1] == 254)
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 192 && o[1] == 0 && o[2] == 2)
        || (o[0] == 192 && o[1] == 88 && o[2] == 99)
        || (o[0] == 198 && o[1] == 51 && o[2] == 100)
        || (o[0] == 203 && o[1] == 0 && o[2] == 113)
        || o[0] >= 224
}

fn is_disallowed_ipv6(v6: Ipv6Addr) -> bool {
    let seg = v6.segments();
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0xffff {
        let mapped = Ipv4Addr::new((seg[6] >> 8) as u8, (seg[6] & 0xff) as u8, (seg[7] >> 8) as u8, (seg[7] & 0xff) as u8);
        return !is_fake_ip(IpAddr::V4(mapped)) && is_disallowed_ipv4(mapped);
    }
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0 && (seg[6] != 0 || seg[7] > 1) {
        let compat = Ipv4Addr::new((seg[6] >> 8) as u8, (seg[6] & 0xff) as u8, (seg[7] >> 8) as u8, (seg[7] & 0xff) as u8);
        return !is_fake_ip(IpAddr::V4(compat)) && is_disallowed_ipv4(compat);
    }
    if seg[0] == 0x0064 && seg[1] == 0xff9b {
        if seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0 {
            let embedded = Ipv4Addr::new((seg[6] >> 8) as u8, (seg[6] & 0xff) as u8, (seg[7] >> 8) as u8, (seg[7] & 0xff) as u8);
            if !is_fake_ip(IpAddr::V4(embedded)) && is_disallowed_ipv4(embedded) {
                return true;
            }
        } else if seg[2] == 1 {
            return true;
        }
    }
    v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || (seg[0] & 0xfe00) == 0xfc00
        || (seg[0] & 0xffc0) == 0xfe80
        || (seg[0] & 0xffc0) == 0xfec0
        || seg[0] == 0x2002
        || (seg[0] == 0x2001 && seg[1] == 0x0000)
        || (seg[0] == 0x2001 && seg[1] == 0x0db8)
        || (seg[0] == 0x0100 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0)
}

pub fn is_disallowed_host_literal(raw_host: &str) -> bool {
    let mut h = raw_host.trim().to_ascii_lowercase();
    if h.is_empty() { return true; }
    if h.starts_with('[') && h.ends_with(']') && h.len() > 2 {
        h = h[1..h.len() - 1].to_string();
    }
    if let Some(pct) = h.find('%') { h.truncate(pct); }
    while h.ends_with('.') { h.pop(); }
    if h.is_empty()
        || h == "localhost"
        || h == "ip6-localhost"
        || h == "ip6-loopback"
        || h == "metadata"
        || h == "instance-data"
        || h == "metadata.google.internal"
        || h.ends_with(".localhost")
        || h.ends_with(".local")
        || h.ends_with(".localdomain")
        || h.ends_with(".internal")
        || h.ends_with(".lan")
        || h.ends_with(".home.arpa")
    {
        return true;
    }
    if let Ok(ip) = h.parse::<IpAddr>() {
        // Literal IPs in fake-IP ranges (198.18.0.0/15, fc00::/18, fdfe:dcba:9876::/64)
        // must never be exempted; fake-IP exemption applies only to DNS-resolved domains.
        return is_fake_ip(ip) || is_disallowed_ip(ip);
    }
    false
}

pub fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|&d| d.eq_ignore_ascii_case(name))
}

pub fn is_binary_file_name(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low.rfind('.').map(|dot| BINARY_EXTS.contains(&&low[dot..])).unwrap_or(false)
}

pub fn normalize_rel_path(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        let s = seg.trim();
        if s.is_empty() || s == "." { continue; }
        if s == ".." { return Err("非法相对路径（禁止 .. 越权）".to_string()); }
        if s.eq_ignore_ascii_case(SNAPSHOT_DIR_NAME) { return Err("禁止访问内部快照目录".to_string()); }
        if s.contains('\0') { return Err("路径包含非法字符".to_string()); }
        parts.push(s);
    }
    Ok(parts.join("/"))
}

pub fn resolve_safe_path(root_dir: &str, rel_path: &str) -> Result<(PathBuf, String), String> {
    let root = Path::new(root_dir);
    if !root.exists() { return Err("工作区目录不存在".to_string()); }
    let canon_root = fs::canonicalize(root).map_err(|e| format!("无法解析工作区根目录: {}", e))?;
    let norm = normalize_rel_path(rel_path)?;
    if norm.is_empty() { return Ok((canon_root, String::new())); }
    let mut cur = canon_root.clone();
    for comp in Path::new(&norm).components() {
        match comp {
            Component::Normal(p) => {
                cur.push(p);
                if let Ok(meta) = fs::symlink_metadata(&cur) {
                    if meta.file_type().is_symlink() {
                        return Err("安全拦截：禁止访问符号链接路径".to_string());
                    }
                }
            }
            _ => return Err("非法路径组件".to_string()),
        }
    }
    if cur.exists() {
        let canon_target = fs::canonicalize(&cur).map_err(|e| format!("无法解析目标路径: {}", e))?;
        if !canon_target.starts_with(&canon_root) { return Err("路径越界，已拦截".to_string()); }
        Ok((canon_target, norm))
    } else {
        let mut anc = cur.parent();
        while let Some(p) = anc {
            if p.exists() {
                let canon_anc = fs::canonicalize(p).map_err(|e| format!("无法解析父目录: {}", e))?;
                if !canon_anc.starts_with(&canon_root) { return Err("路径越界，已拦截".to_string()); }
                break;
            }
            anc = p.parent();
        }
        Ok((cur, norm))
    }
}

/// 站型包域名白名单（Phase 1 铁律 1：原生/Rust 层强制，不信任 JS 自查）。
/// 通配只许最左侧子域标签一层，注册域与顶级域必须具体，禁 `*.com` 类；
/// 与 JS spDomainPatternOk/spHostMatchesDomains 同口径。
pub fn stationpack_pattern_ok(pat: &str) -> bool {
    let p = pat.trim().to_ascii_lowercase();
    if p.is_empty() || p.len() > 253 {
        return false;
    }
    if p.chars().any(|c| c.is_whitespace() || "/:@\\?#[]".contains(c)) {
        return false;
    }
    let mut labels: Vec<&str> = p.split('.').collect();
    if labels.first() == Some(&"*") {
        labels.remove(0);
    } else if p.contains('*') {
        return false;
    }
    if labels.len() < 2 {
        return false;
    }
    for lb in &labels {
        if lb.is_empty() || lb.len() > 63 || lb.starts_with('-') || lb.ends_with('-') {
            return false;
        }
        if !lb.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return false;
        }
    }
    let tld = labels[labels.len() - 1];
    if tld.len() < 2 || !tld.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    if labels.len() == 2 {
        let joined = labels.join(".");
        const SUFFIX2: &[&str] = &[
            "co.uk", "org.uk", "ac.uk", "com.cn", "net.cn", "org.cn", "gov.cn",
            "com.tw", "com.hk", "com.au", "co.jp", "co.kr", "com.br", "com.sg", "edu.kg",
            "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev",
            "herokuapp.com", "appspot.com", "azurewebsites.net", "cloudfront.net",
            "firebaseapp.com", "web.app", "r2.dev", "deno.dev", "fly.dev", "onrender.com",
            "railway.app",
        ];
        if SUFFIX2.contains(&joined.as_str()) {
            return false;
        }
    }
    true
}

/// Phase2 官方验签入口（实现 stationpack.rs，ring Ed25519 + 域分离规范化 JSON）。
pub fn stationpack_verify_envelope_json(env_json: &str) -> String {
    crate::stationpack::verify_pack_envelope_json(env_json)
}

pub fn stationpack_host_allowed(patterns: &[String], host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    for pat in patterns {
        let p = pat.trim().to_ascii_lowercase();
        if !stationpack_pattern_ok(&p) {
            continue; // 非法 pattern 永不放行
        }
        if let Some(suffix) = p.strip_prefix("*.") {
            if h.len() > suffix.len() + 1 && h.ends_with(&format!(".{}", suffix)) {
                let left = &h[..h.len() - suffix.len() - 1];
                if !left.is_empty() && !left.contains('.') {
                    return true;
                }
            }
        } else if h == p {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ssrf_blocks_loopback_private_reserved_and_allows_clash_fake_ip() {
        assert!(is_disallowed_host_literal("localhost"));
        assert!(is_disallowed_host_literal("ip6-localhost"));
        assert!(is_disallowed_host_literal("metadata"));
        assert!(is_disallowed_host_literal("foo.lan"));
        assert!(is_disallowed_host_literal("127.0.0.1"));
        assert!(is_disallowed_host_literal("192.0.2.1"));
        assert!(is_disallowed_host_literal("203.0.113.5"));
        assert!(is_disallowed_host_literal("[::127.0.0.1]"));
        assert!(is_disallowed_host_literal("[64:ff9b::127.0.0.1]"));
        assert!(is_disallowed_host_literal("[2001:db8::1]"));
        // Literal 198.18.0.1 is blocked on raw IP URLs; DNS-resolved Clash fake-IP is still allowed.
        assert!(is_disallowed_host_literal("198.18.0.1"));
        assert!(!is_disallowed_ip("198.18.0.1".parse().unwrap()));
        assert!(!is_disallowed_host_literal("api.openai.com"));
        // v6 假 IP（sing-box fc00::/18 / mihomo fdfe:dcba:9876::/64）放行，
        // 普通 ULA 仍拦截
        assert!(!is_disallowed_ip("fc00::1".parse().unwrap()));
        assert!(!is_disallowed_ip("fc00:3fff::1".parse().unwrap()));
        assert!(!is_disallowed_ip("fdfe:dcba:9876::1".parse().unwrap()));
        assert!(is_disallowed_ip("fd00::1".parse().unwrap()));
        assert!(is_disallowed_ip("fc00:4000::1".parse().unwrap()));
    }

    #[test]
    fn test_normalize_rel_path_blocks_traversal_and_snapshots() {
        assert_eq!(normalize_rel_path("src/main.rs").unwrap(), "src/main.rs");
        assert!(normalize_rel_path("../secret").is_err());
        assert!(normalize_rel_path("foo/.JZ_SNAPSHOTS/bar").is_err());
    }

    #[test]
    fn test_stationpack_allowlist() {
        assert!(stationpack_pattern_ok("*.example.com"));
        assert!(stationpack_pattern_ok("example.com"));
        assert!(!stationpack_pattern_ok("*.com"));
        assert!(!stationpack_pattern_ok("*"));
        assert!(!stationpack_pattern_ok("a.*.example.com"));
        assert!(!stationpack_pattern_ok("*.co.uk"));
        assert!(!stationpack_pattern_ok("127.0.0.1"));
        let pats = vec!["example.com".to_string(), "*.example.com".to_string()];
        assert!(stationpack_host_allowed(&pats, "example.com"));
        assert!(stationpack_host_allowed(&pats, "a.example.com"));
        assert!(!stationpack_host_allowed(&pats, "a.b.example.com"));
        assert!(!stationpack_host_allowed(&pats, "evil-example.com"));
        assert!(!stationpack_host_allowed(&pats, "example.com.evil.com"));
        assert!(!stationpack_host_allowed(&["*.com".to_string()], "evil.com"));
    }

    #[test]
    fn test_origin_downgrade_and_sensitive_headers() {
        assert!(is_https_downgrade("https://a.com/x", "http://a.com/y"));
        assert!(!is_https_downgrade("https://a.com/x", "https://a.com/y"));
        assert!(is_sensitive_header_name("x-access-token"));
        assert!(is_sensitive_header_name("host"));
    }
}
