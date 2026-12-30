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

fn balanced_tag_text(html: &str, tag: &str) -> Option<String> {
    // Use ASCII-only lowercasing so UTF-8 byte offsets stay 1:1 with `html`
    // (full Unicode `to_lowercase()` expands chars like 'İ' and would panic on slice).
    let low = html.to_ascii_lowercase();
    let open_pat = format!("<{}", tag);
    let close_pat = format!("</{}>", tag);
    let start = low.find(&open_pat)?;
    let content_start = low[start..].find('>')? + start + 1;
    let mut depth = 1usize;
    let mut pos = content_start;
    loop {
        let next_open = low[pos..].find(&open_pat).map(|i| i + pos);
        let next_close = low[pos..].find(&close_pat).map(|i| i + pos);
        match (next_open, next_close) {
            (_, None) => return None,
            (Some(o), Some(c)) if o < c => { depth += 1; pos = o + open_pat.len(); }
            (_, Some(c)) => {
                depth -= 1;
                if depth == 0 { return Some(html[content_start..c].to_string()); }
                pos = c + close_pat.len();
            }
        }
    }
}

fn extract_main_text(html: &str) -> String {
    let cleaned_base = re_replace_all(&RE_NOISE, html, " ");
    for tag in ["article", "main"] {
        if let Some(inner) = balanced_tag_text(&cleaned_base, tag) {
            let t = strip_tags_clean(&inner, false);
            if t.chars().count() >= 160 {
                return t;
            }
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
    let cap = if req.max_chars == 0 { 10000 } else { req.max_chars.min(24000) };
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
    })
    .await;

    if !resp.error.is_empty() {
        return json!({"ok": false, "url": target_url, "error": resp.error}).to_string();
    }
    if !(200..300).contains(&resp.status) {
        return json!({"ok": false, "url": target_url, "error": format!("HTTP {}", resp.status)}).to_string();
    }

    let final_url = if resp.url.is_empty() { target_url.clone() } else { resp.url.clone() };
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

    if text.trim().chars().count() < 20 {
        return json!({"ok": false, "url": target_url, "final_url": final_url,
            "title": title, "error": "no_readable_body: 页面无可读正文"}).to_string();
    }
    json!({
        "ok": true,
        "url": target_url,
        "final_url": final_url,
        "redirected": final_url != target_url,
        "title": title,
        "text": text,
        "truncated": truncated
    })
    .to_string()
}


/* P1 搜图相关性门控：此前 Bing/Wikimedia 结果零过滤，标题缺失时还拿
   查询词本身冒充标题，任何广告/无关图都能进卡片。现按查询实体词
   （英文词边界 + 中文二字块）核对标题与来源 URL，命中不足整条丢弃。 */
fn image_query_tokens(q: &str) -> Vec<String> {
    let low = q.to_lowercase();
    let mut toks: Vec<String> = Vec::new();
    let mut push = |t: &str, toks: &mut Vec<String>| {
        let t = t.trim().to_string();
        if t.chars().count() >= 2 && !toks.contains(&t) && toks.len() < 12 {
            toks.push(t);
        }
    };
    // 英文/数字词
    let mut cur = String::new();
    for c in low.chars() {
        if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
            cur.push(c);
        } else {
            let w = cur.trim_matches(|x| x == '.' || x == '-' || x == '_');
            if w.len() >= 2 && !matches!(w, "the" | "and" | "for" | "with" | "image" | "images" | "photo" | "picture" | "pic") {
                push(w, &mut toks);
            }
            cur.clear();
        }
    }
    let w = cur.trim_matches(|x| x == '.' || x == '-' || x == '_');
    if w.len() >= 2 && !matches!(w, "the" | "and" | "for" | "with" | "image" | "images" | "photo" | "picture" | "pic") {
        push(w, &mut toks);
    }
    // 中文连续串：去通用词后按二字块（奇数长保留尾块重叠）
    let cleaned = low
        .replace("图片", " ").replace("照片", " ").replace("壁纸", " ")
        .replace("头像", " ").replace("搜图", " ").replace("找图", " ");
    let mut cjk: Vec<char> = Vec::new();
    let flush = |cjk: &Vec<char>, toks: &mut Vec<String>| {
        if cjk.len() == 1 {
            return;
        }
        if cjk.len() <= 3 {
            let t: String = cjk.iter().collect();
            if t.chars().count() >= 2 && !toks.contains(&t) && toks.len() < 12 { toks.push(t); }
            return;
        }
        let mut i = 0;
        while i + 1 < cjk.len() {
            let t: String = cjk[i..i + 2].iter().collect();
            if !toks.contains(&t) && toks.len() < 12 { toks.push(t); }
            i += 2;
        }
        if cjk.len() % 2 == 1 {
            let t: String = cjk[cjk.len() - 2..].iter().collect();
            if !toks.contains(&t) && toks.len() < 12 { toks.push(t); }
        }
    };
    for c in cleaned.chars() {
        if ('\u{4e00}'..='\u{9fff}').contains(&c) {
            cjk.push(c);
        } else if !cjk.is_empty() {
            flush(&cjk, &mut toks);
            cjk.clear();
        }
    }
    if !cjk.is_empty() {
        flush(&cjk, &mut toks);
    }
    toks
}

fn image_token_hit(hay_low: &str, tok: &str) -> bool {
    if tok.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
        return hay_low.contains(tok);
    }
    // 英文词边界：ai 不得命中 said/openai，cat 不得命中 category
    let bytes = hay_low.as_bytes();
    let mut start = 0usize;
    while let Some(pos) = hay_low[start..].find(tok) {
        let i = start + pos;
        let j = i + tok.len();
        let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        let next_ok = j >= bytes.len() || !bytes[j].is_ascii_alphanumeric();
        if prev_ok && next_ok {
            return true;
        }
        start = i + 1;
        if start >= hay_low.len() {
            break;
        }
    }
    false
}

fn image_relevant(tokens: &[String], title: &str, source_url: &str, image_url: &str) -> bool {
    if tokens.is_empty() {
        return false;
    }
    let hay = format!("{} {} {}", title, source_url, image_url).to_lowercase();
    // 广告/追踪跳转一律不是搜图结果
    if hay.contains("bing.com/aclick") || hay.contains("doubleclick.") || hay.contains("googleadservices.") {
        return false;
    }
    let hits = tokens.iter().filter(|t| image_token_hit(&hay, t)).count();
    let required = if tokens.len() <= 2 { 1 } else { (tokens.len() + 1) / 2 };
    hits >= required
}

fn image_url_ext_ok(u: &str) -> bool {
    let low = u.to_lowercase();
    let path = low.split(['?', '#']).next().unwrap_or("");
    // 无扩展名的 CDN 图放行；明确非图片文档（pdf/svg/tiff 等）拒绝
    !matches!(
        path.rsplit('.').next().unwrap_or(""),
        "pdf" | "svg" | "tif" | "tiff" | "eps" | "ai" | "psd" | "zip" | "mp4" | "webm"
    ) || !path.contains('.')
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
    let tokens = image_query_tokens(&q);
    if tokens.is_empty() {
        return json!({"ok": false, "error": "搜图词缺少可核对的实体词，请补充具体名称后重试", "query": q, "count": 0, "images": []}).to_string();
    }
    let encoded_q: String = form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let mut images: Vec<Value> = Vec::new();
    let mut seen_img: HashSet<String> = HashSet::new();
    let mut filtered_out: usize = 0;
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
        (cap * 4).max(24).min(48)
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
    })
    .await;

    if bing_resp.error.is_empty() && (200..300).contains(&bing_resp.status) {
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
                // 标题缺失不得拿查询词冒充（假相关），无标题只能靠来源 URL 核对
                let title = j.get("t").and_then(|v| v.as_str()).unwrap_or("").trim();
                if !is_http_or_https_url(murl) && !is_http_or_https_url(turl) {
                    continue;
                }
                let primary = if is_http_or_https_url(murl) { murl } else { turl };
                if !image_url_ext_ok(primary) {
                    filtered_out += 1;
                    continue;
                }
                let src0 = if is_http_or_https_url(purl) { purl } else { primary };
                if !image_relevant(&tokens, title, src0, primary) {
                    filtered_out += 1;
                    continue;
                }
                if !seen_img.insert(primary.to_string()) {
                    continue;
                }
                let thumb = if is_http_or_https_url(turl) { turl } else { primary };
                let src = src0;
                images.push(json!({
                    "title": if title.is_empty() { "相关图片" } else { title },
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

    // 2) Wikimedia Commons API fallback（Bing 无结果或弱结果不足 3 张时补充合并）
    if images.len() < cap.min(3) {
        let wiki_url = format!(
            "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch={}&gsrnamespace=6&gsrlimit={}&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json",
            encoded_q, (cap * 3).max(12).min(36)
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
        })
        .await;

        if wiki_resp.error.is_empty() && (200..300).contains(&wiki_resp.status) {
            if let Ok(j) = serde_json::from_str::<Value>(&wiki_resp.text) {
                if let Some(pages) = j
                    .get("query")
                    .and_then(|v| v.get("pages"))
                    .and_then(|v| v.as_object())
                {
                    // pages 是对象，按搜索 index 排序恢复相关性顺序（此前迭代序随机）
                    let mut page_list: Vec<&Value> = pages.values().collect();
                    page_list.sort_by_key(|p| p.get("index").and_then(|v| v.as_i64()).unwrap_or(i64::MAX));
                    for p in page_list {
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
                        let mime = info.get("mime").and_then(|v| v.as_str()).unwrap_or("");
                        if !mime.is_empty() && !mime.starts_with("image/") {
                            filtered_out += 1;
                            continue;
                        }
                        if mime == "image/svg+xml" || mime == "image/tiff" {
                            filtered_out += 1;
                            continue;
                        }
                        let t = p
                            .get("title")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .replace("File:", "");
                        let safe_full = if is_http_or_https_url(full_u) { full_u } else { thumb_u };
                        let safe_desc = if is_http_or_https_url(desc_u) { desc_u } else { safe_full };
                        if !image_url_ext_ok(safe_full) || !image_relevant(&tokens, &t, safe_desc, safe_full) {
                            filtered_out += 1;
                            continue;
                        }
                        if !seen_img.insert(safe_full.to_string()) {
                            continue;
                        }
                        images.push(json!({
                            "title": t,
                            "imageUrl": safe_full,
                            "thumbUrl": thumb_u,
                            "sourceUrl": safe_desc
                        }));
                    }
                    if !images.is_empty() && engine.is_empty() {
                        engine = "wikimedia".to_string();
                    } else if !images.is_empty() && engine == "bing" {
                        engine = "bing+wikimedia".to_string();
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
        "filteredOut": filtered_out,
        "images": images
    });
    if filtered_out > 0 {
        out["sourceNote"] = json!(format!("已过滤 {} 张与查询实体不相关的图片", filtered_out));
    }
    if !ok {
        out["error"] = json!(if filtered_out > 0 {
            "未检索到与查询实体相关的图片（无关结果已过滤），请换更具体的名称重试"
        } else {
            "未检索到匹配图片"
        });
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
            stationpack: None,
            stationpack_auth: std::collections::BTreeMap::new(),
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
    fn test_image_relevance_gate() {
        let toks = image_query_tokens("浠水 风景");
        assert!(image_relevant(&toks, "湖北浠水风景照片", "https://example.com/xishui", "https://example.com/a.jpg"));
        assert!(!image_relevant(&toks, "北京夜景", "https://example.com/beijing", "https://example.com/b.jpg"));
        let en = image_query_tokens("ai cat");
        assert!(image_relevant(&en, "AI cat portrait", "https://example.com/ai-cat", "https://example.com/c.jpg"));
        // 子串无词边界：said/category 不得命中 ai/cat
        assert!(!image_relevant(&en, "He said category theory", "https://example.com/said", "https://example.com/d.jpg"));
        assert!(image_query_tokens("图片").is_empty());
        assert!(!image_url_ext_ok("https://example.com/doc.pdf"));
        assert!(image_url_ext_ok("https://cdn.example.com/img/abc123"));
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
