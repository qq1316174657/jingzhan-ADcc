use crate::http::{execute_http_fetch, next_req_id, HttpFetchRequest};
use crate::security::is_http_or_https_url;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use url::form_urlencoded;

const DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static RE_TITLE: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title>").ok());
static RE_NOISE: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(r"(?is)<!--.*?-->|<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<noscript\b[^>]*>.*?</noscript>|<svg\b[^>]*>.*?</svg>|<iframe\b[^>]*>.*?</iframe>").ok()
});
static RE_CHROME: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(r"(?is)<(?:nav|header|footer|aside|form)\b[^>]*>.*?</(?:nav|header|footer|aside|form)>").ok()
});
static RE_ARTICLE: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<article\b[^>]*>(.*?)</article>").ok());
static RE_MAIN: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<main\b[^>]*>(.*?)</main>").ok());
static RE_BLOCK: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(r"(?is)</?(?:p|div|br|li|tr|h[1-6]|section|article|main|blockquote|pre|hr)\b[^>]*>").ok()
});
static RE_TAGS: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<[^>]+>").ok());
static RE_NUM_ENTITY: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"&#(x?[0-9a-fA-F]+);").ok());
static RE_MULTI_SPACE: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"[ \t\x0B\f\r]+").ok());
static RE_MULTI_NL: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"\n{3,}").ok());
static RE_BING_IMG: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r#"(?is)\bm="(\{&quot;.*?\})""#).ok());

fn re_replace_all(re: &Option<Regex>, text: &str, rep: &str) -> String {
    match re {
        Some(r) => r.replace_all(text, rep).into_owned(),
        None => text.to_string(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchPageRequest {
    pub url: String,
    #[serde(default)]
    pub max_chars: usize,
    #[serde(default)]
    pub ua: String,
    #[serde(default)]
    pub proxy_spec: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchImagesRequest {
    pub query: String,
    #[serde(default)]
    pub count: usize,
    #[serde(default)]
    pub intl: bool,
    #[serde(default)]
    pub proxy_spec: String,
}

pub fn decode_html_entities(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let num_decoded = match &*RE_NUM_ENTITY {
        Some(re) => re
            .replace_all(input, |caps: &regex::Captures| {
                let raw = &caps[1];
                let code_opt = if let Some(hex) = raw.strip_prefix('x').or_else(|| raw.strip_prefix('X')) {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    raw.parse::<u32>().ok()
                };
                code_opt
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned(),
        None => input.to_string(),
    };
    num_decoded
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&ensp;", " ")
        .replace("&emsp;", " ")
        .replace("&thinsp;", " ")
        .replace("&middot;", "·")
        .replace("&bull;", "•")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&lsquo;", "‘")
        .replace("&rsquo;", "’")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&amp;", "&")
}

pub fn strip_tags_clean(html: &str, single_line: bool) -> String {
    if html.is_empty() {
        return String::new();
    }
    let no_noise = re_replace_all(&RE_NOISE, html, " ");
    let with_breaks = if single_line {
        no_noise
    } else {
        re_replace_all(&RE_BLOCK, &no_noise, "\n")
    };
    let no_tags = re_replace_all(&RE_TAGS, &with_breaks, " ");
    let decoded = decode_html_entities(&no_tags);
    if single_line {
        re_replace_all(&RE_MULTI_SPACE, &decoded.replace('\n', " "), " ")
            .trim()
            .to_string()
    } else {
        let mut lines_out = Vec::new();
        for line in decoded.lines() {
            let cleaned = re_replace_all(&RE_MULTI_SPACE, line, " ").trim().to_string();
            if !cleaned.is_empty() {
                lines_out.push(cleaned);
            }
        }
        re_replace_all(&RE_MULTI_NL, &lines_out.join("\n"), "\n\n")
    }
}

fn extract_main_text(html: &str) -> String {
    let cleaned_base = re_replace_all(&RE_NOISE, html, " ");
    if let Some(cap) = RE_ARTICLE.as_ref().and_then(|r| r.captures(&cleaned_base)) {
        let t = strip_tags_clean(&cap[1], false);
        if t.chars().count() >= 160 {
            return t;
        }
    }
    if let Some(cap) = RE_MAIN.as_ref().and_then(|r| r.captures(&cleaned_base)) {
        let t = strip_tags_clean(&cap[1], false);
        if t.chars().count() >= 160 {
            return t;
        }
    }
    let no_chrome = re_replace_all(&RE_CHROME, &cleaned_base, " ");
    let t = strip_tags_clean(&no_chrome, false);
    if t.chars().count() >= 120 {
        t
    } else {
        strip_tags_clean(&cleaned_base, false)
    }
}

pub async fn fetch_web_page(req: FetchPageRequest) -> String {
    let cap = if req.max_chars == 0 || req.max_chars > 24000 {
        10000
    } else {
        req.max_chars
    };
    let target_url = req.url.trim().to_string();
    if !is_http_or_https_url(&target_url) {
        return json!({"ok": false, "url": target_url, "error": "无效的网页地址"}).to_string();
    }

    let mut headers = BTreeMap::new();
    headers.insert(
        "User-Agent".to_string(),
        if req.ua.trim().is_empty() {
            DESKTOP_UA.to_string()
        } else {
            req.ua.trim().to_string()
        },
    );
    headers.insert(
        "Accept".to_string(),
        "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8".to_string(),
    );
    headers.insert("Accept-Language".to_string(), "zh-CN,zh;q=0.9,en;q=0.8".to_string());

    let resp = execute_http_fetch(HttpFetchRequest {
        req_id: next_req_id("page"),
        url: target_url.clone(),
        method: "GET".to_string(),
        headers,
        body: None,
        timeout_ms: 16000,
        max_bytes: 2 * 1024 * 1024,
        max_redirects: Some(5),
        with_session: false,
        strict_same_origin_redirect: false,
        forbid_cross_origin_307_308: false,
        allow_private_first_hop: false,
        proxy_spec: req.proxy_spec,
        batch_id: String::new(),
        default_ua: DESKTOP_UA.to_string(),
    })
    .await;

    if !resp.error.is_empty() {
        return json!({"ok": false, "url": target_url, "error": resp.error}).to_string();
    }
    if !(200..300).contains(&resp.status) {
        return json!({"ok": false, "url": target_url, "error": format!("HTTP {}", resp.status)}).to_string();
    }

    let html = resp.text;
    let title = RE_TITLE
        .as_ref()
        .and_then(|r| r.captures(&html))
        .map(|c| strip_tags_clean(&c[1], true))
        .unwrap_or_default();

    let full_text = extract_main_text(&html);
    let char_count = full_text.chars().count();
    let truncated = char_count > cap;
    let text = if truncated {
        full_text.chars().take(cap).collect::<String>()
    } else {
        full_text
    };

    json!({
        "ok": true,
        "url": target_url,
        "title": title,
        "text": text,
        "truncated": truncated
    })
    .to_string()
}

pub async fn search_images(req: SearchImagesRequest) -> String {
    let q = req.query.trim().to_string();
    if q.is_empty() {
        return json!({"ok": false, "error": "搜图关键词不能为空"}).to_string();
    }
    let cap = if req.count == 0 || req.count > 12 {
        6
    } else {
        req.count
    };
    let encoded_q: String = form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let mut images: Vec<Value> = Vec::new();
    let mut engine = String::new();

    // 1) Bing Images Async HTML
    let img_host = if req.intl {
        "https://www.bing.com/images/async?q="
    } else {
        "https://cn.bing.com/images/async?q="
    };
    let bing_url = format!(
        "{}{}&first=1&count={}&mmasync=1",
        img_host,
        encoded_q,
        (cap * 2).max(12)
    );
    let mut bing_hdrs = BTreeMap::new();
    bing_hdrs.insert("User-Agent".to_string(), DESKTOP_UA.to_string());
    bing_hdrs.insert(
        "Accept-Language".to_string(),
        if req.intl {
            "en-US,en;q=0.9,zh-CN;q=0.6".to_string()
        } else {
            "zh-CN,zh;q=0.9,en;q=0.8".to_string()
        },
    );
    let bing_resp = execute_http_fetch(HttpFetchRequest {
        req_id: next_req_id("img-bing"),
        url: bing_url,
        method: "GET".to_string(),
        headers: bing_hdrs,
        body: None,
        timeout_ms: 14000,
        max_bytes: 2 * 1024 * 1024,
        max_redirects: Some(5),
        with_session: false,
        strict_same_origin_redirect: false,
        forbid_cross_origin_307_308: false,
        allow_private_first_hop: false,
        proxy_spec: req.proxy_spec.clone(),
        batch_id: String::new(),
        default_ua: DESKTOP_UA.to_string(),
    })
    .await;

    if bing_resp.error.is_empty() && (200..300).contains(&bing_resp.status) {
        let mut seen: HashSet<String> = HashSet::new();
        if let Some(re_bing) = RE_BING_IMG.as_ref() {
        for caps in re_bing.captures_iter(&bing_resp.text) {
            if images.len() >= cap {
                break;
            }
            let raw_json = decode_html_entities(&caps[1]);
            if let Ok(j) = serde_json::from_str::<Value>(&raw_json) {
                let murl = j.get("murl").and_then(|v| v.as_str()).unwrap_or("").trim();
                let turl = j.get("turl").and_then(|v| v.as_str()).unwrap_or("").trim();
                let purl = j.get("purl").and_then(|v| v.as_str()).unwrap_or("").trim();
                let title = j.get("t").and_then(|v| v.as_str()).unwrap_or(&q).trim();
                if !is_http_or_https_url(murl) && !is_http_or_https_url(turl) {
                    continue;
                }
                let primary = if is_http_or_https_url(murl) { murl } else { turl };
                if !seen.insert(primary.to_string()) {
                    continue;
                }
                let thumb = if is_http_or_https_url(turl) { turl } else { primary };
                let src = if is_http_or_https_url(purl) { purl } else { primary };
                images.push(json!({
                    "title": if title.is_empty() { q.as_str() } else { title },
                    "imageUrl": primary,
                    "thumbUrl": thumb,
                    "sourceUrl": src
                }));
            }
        }
        }
        if !images.is_empty() {
            engine = "bing".to_string();
        }
    }

    // 2) Wikimedia Commons API fallback
    if images.is_empty() {
        let wiki_url = format!(
            "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch={}&gsrnamespace=6&gsrlimit={}&prop=imageinfo&iiprop=url&iiurlwidth=640&format=json",
            encoded_q, cap
        );
        let mut wiki_hdrs = BTreeMap::new();
        wiki_hdrs.insert("User-Agent".to_string(), DESKTOP_UA.to_string());
        let wiki_resp = execute_http_fetch(HttpFetchRequest {
            req_id: next_req_id("img-wiki"),
            url: wiki_url,
            method: "GET".to_string(),
            headers: wiki_hdrs,
            body: None,
            timeout_ms: 14000,
            max_bytes: 2 * 1024 * 1024,
            max_redirects: Some(5),
            with_session: false,
            strict_same_origin_redirect: false,
            forbid_cross_origin_307_308: false,
            allow_private_first_hop: false,
            proxy_spec: req.proxy_spec,
            batch_id: String::new(),
            default_ua: DESKTOP_UA.to_string(),
        })
        .await;

        if wiki_resp.error.is_empty() && (200..300).contains(&wiki_resp.status) {
            if let Ok(j) = serde_json::from_str::<Value>(&wiki_resp.text) {
                if let Some(pages) = j
                    .get("query")
                    .and_then(|v| v.get("pages"))
                    .and_then(|v| v.as_object())
                {
                    for (_k, p) in pages {
                        if images.len() >= cap {
                            break;
                        }
                        let info = match p
                            .get("imageinfo")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first())
                        {
                            Some(x) => x,
                            None => continue,
                        };
                        let full_u = info.get("url").and_then(|v| v.as_str()).unwrap_or("");
                        let thumb_u = info
                            .get("thumburl")
                            .and_then(|v| v.as_str())
                            .unwrap_or(full_u);
                        let desc_u = info
                            .get("descriptionurl")
                            .and_then(|v| v.as_str())
                            .unwrap_or(full_u);
                        if !is_http_or_https_url(thumb_u) {
                            continue;
                        }
                        let t = p
                            .get("title")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&q)
                            .replace("File:", "");
                        let safe_full = if is_http_or_https_url(full_u) { full_u } else { thumb_u };
                        let safe_desc = if is_http_or_https_url(desc_u) { desc_u } else { safe_full };
                        images.push(json!({
                            "title": t,
                            "imageUrl": safe_full,
                            "thumbUrl": thumb_u,
                            "sourceUrl": safe_desc
                        }));
                    }
                    if !images.is_empty() {
                        engine = "wikimedia".to_string();
                    }
                }
            }
        }
    }

    let count = images.len();
    let ok = count > 0;
    let mut out = json!({
        "ok": ok,
        "engine": engine,
        "query": q,
        "count": count,
        "images": images
    });
    if !ok {
        out["error"] = json!("未检索到匹配图片");
    }
    out.to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TavilySearchRequest {
    pub api_key: String,
    pub query: String,
    #[serde(default)]
    pub max_results: usize,
    #[serde(default)]
    pub freshness: String,
    #[serde(default)]
    pub proxy_spec: String,
}

pub async fn tavily_search(req: TavilySearchRequest) -> String {
    if req.api_key.trim().is_empty() || req.query.trim().is_empty() {
        return json!({"ok": false, "status": 0, "error": "Tavily 参数缺失"}).to_string();
    }
    let cap = if req.max_results == 0 || req.max_results > 20 {
        6
    } else {
        req.max_results
    };
    let mut payload = json!({
        "api_key": req.api_key.trim(),
        "query": req.query.trim(),
        "max_results": cap,
        "search_depth": "basic"
    });
    let fl = req.freshness.trim().to_ascii_lowercase();
    if matches!(fl.as_str(), "day" | "week" | "month") {
        payload["time_range"] = json!(fl);
    }

    let mut hdrs = BTreeMap::new();
    hdrs.insert("Content-Type".to_string(), "application/json; charset=utf-8".to_string());
    hdrs.insert("User-Agent".to_string(), DESKTOP_UA.to_string());

    let resp = execute_http_fetch(HttpFetchRequest {
        req_id: next_req_id("tavily"),
        url: "https://api.tavily.com/search".to_string(),
        method: "POST".to_string(),
        headers: hdrs,
        body: Some(payload.to_string()),
        timeout_ms: 15000,
        max_bytes: 2 * 1024 * 1024,
        max_redirects: Some(3),
        with_session: false,
        strict_same_origin_redirect: true,
        forbid_cross_origin_307_308: true,
        allow_private_first_hop: false,
        proxy_spec: req.proxy_spec,
        batch_id: String::new(),
        default_ua: DESKTOP_UA.to_string(),
    })
    .await;

    if !resp.error.is_empty() {
        return json!({"ok": false, "status": 0, "error": resp.error}).to_string();
    }
    if !(200..300).contains(&resp.status) {
        return json!({"ok": false, "status": resp.status, "error": format!("HTTP {}", resp.status)}).to_string();
    }
    json!({
        "ok": true,
        "status": resp.status,
        "text": resp.text
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_decode_html_entities_named_and_numeric() {
        assert_eq!(decode_html_entities("A &amp; B &lt;tag&gt; &#65; &#x42;"), "A & B <tag> A B");
        assert_eq!(decode_html_entities("&quot;hello&quot;"), "\"hello\"");
    }

    #[test]
    fn test_strip_tags_clean_removes_script_and_style() {
        let html = "<html><head><style>body{color:red}</style></head><body><script>alert(1)</script><p>镜站</p><p>Rust Core</p></body></html>";
        let out = strip_tags_clean(html, false);
        assert!(out.contains("镜站"));
        assert!(out.contains("Rust Core"));
        assert!(!out.contains("alert"));
        assert!(!out.contains("color:red"));
    }

    #[test]
    fn test_extract_main_text_prefers_article() {
        let body_text = "这是一段足够长的正文内容，用于验证 Rust 网页阅读器优先提取 article 节点而过滤 nav 导航条和页脚噪声。".repeat(4);
        let html = format!("<nav>导航菜单</nav><article><p>{}</p></article><footer>版权</footer>", body_text);
        let extracted = extract_main_text(&html);
        assert!(extracted.contains("Rust 网页阅读器"));
        assert!(!extracted.contains("导航菜单"));
    }
}
