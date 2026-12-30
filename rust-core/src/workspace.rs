use crate::security::{is_binary_file_name, is_ignored_dir, resolve_safe_path};
use globset::{GlobBuilder, GlobMatcher};
use regex::RegexBuilder;
use serde_json::{json, Map, Value};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

const MAX_READ_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_WRITE_FILE_BYTES: usize = 4 * 1024 * 1024; // R27 same per-file cap as read
const MAX_WORKSPACE_TOTAL_BYTES: u64 = 256 * 1024 * 1024; // aligns zip_pack quota
static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn err_json(msg: impl Into<String>) -> String { json!({"ok": false, "error": msg.into()}).to_string() }

fn write_file_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or_else(|| "目标父目录无效".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".jz_tmp_{}_{}", std::process::id(), seq));
    if let Err(e) = fs::write(&tmp_path, bytes) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败: {}", e));
    }
    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("替换目标文件失败: {}", e));
    }
    Ok(())
}

fn list_files_vec(root_dir: &str, sub_path: &str, cap: usize) -> Result<(Vec<(String, u64, bool)>, bool), String> {
    let (canon_root, _) = resolve_safe_path(root_dir, "")?;
    let (start_dir, _) = resolve_safe_path(root_dir, sub_path)?;
    if !start_dir.exists() || !start_dir.is_dir() { return Err(format!("目录不存在: {}", sub_path)); }
    let mut files: Vec<(String, u64, bool)> = Vec::new();
    let mut truncated = false;
    let mut queue: VecDeque<PathBuf> = VecDeque::new();
    let mut visited: HashSet<PathBuf> = HashSet::new();
    queue.push_back(start_dir);
    while let Some(dir) = queue.pop_front() {
        let canon = match fs::canonicalize(&dir) { Ok(c) if c.starts_with(&canon_root) => c, _ => continue };
        if !visited.insert(canon) { continue; }
        let read_dir = match fs::read_dir(&dir) { Ok(rd) => rd, Err(_) => continue };
        let mut kids: Vec<(bool, String, PathBuf, u64)> = Vec::new();
        for entry in read_dir.flatten() {
            let ftype = match entry.file_type() { Ok(ft) => ft, Err(_) => continue };
            if ftype.is_symlink() { continue; }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            kids.push((ftype.is_dir(), name, path, size));
        }
        kids.sort_by(|a, b| if a.0 != b.0 { if a.0 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater } } else { a.1.to_ascii_lowercase().cmp(&b.1.to_ascii_lowercase()) });
        for (is_dir, name, path, size) in kids {
            if is_dir {
                if !is_ignored_dir(&name) { queue.push_back(path); }
            } else {
                if files.len() >= cap { truncated = true; break; }
                let canon_f = match fs::canonicalize(&path) { Ok(c) if c.starts_with(&canon_root) => c, _ => continue };
                let rel = match canon_f.strip_prefix(&canon_root) { Ok(p) => p.to_string_lossy().replace('\\', "/"), Err(_) => continue };
                files.push((rel, size, is_binary_file_name(&name)));
            }
        }
        if truncated { break; }
    }
    Ok((files, truncated))
}

pub fn ws_list_files(root_dir: &str, sub_path: &str, max_entries: i32) -> String {
    let cap = if max_entries <= 0 { 500 } else { (max_entries as usize).min(2000) };
    match list_files_vec(root_dir, sub_path, cap) {
        Ok((files, truncated)) => {
            let arr: Vec<Value> = files.into_iter().map(|(path, size, binary)| json!({"path": path, "size": size, "binary": binary})).collect();
            let count = arr.len();
            json!({"ok": true, "files": arr, "count": count, "truncated": truncated}).to_string()
        }
        Err(e) => err_json(e),
    }
}

pub fn ws_glob_files(root_dir: &str, pattern: &str, max_entries: i32) -> String {
    let cap = if max_entries <= 0 { 150 } else { (max_entries as usize).min(500) };
    let pat_str = { let t = pattern.trim(); if t.is_empty() { "*" } else { t } };
    if pat_str.len() > 256 { return err_json("Glob 模式过长（上限 256 字符）"); }
    if pat_str.contains("***") || pat_str.matches("**").count() > 2 { return err_json("安全拦截：Glob 含过多递归通配符"); }
    let has_wild = pat_str.contains('*') || pat_str.contains('?') || pat_str.contains('[') || pat_str.contains('{');
    let eff_pat = if !has_wild && !pat_str.contains('/') { format!("**/*{}*", pat_str) }
        else if !pat_str.contains('/') && pat_str.starts_with('*') && !pat_str.starts_with("**") { format!("**/{}", pat_str) }
        else { pat_str.to_string() };
    let matcher: GlobMatcher = match GlobBuilder::new(&eff_pat).case_insensitive(true).literal_separator(true).build() {
        Ok(g) => g.compile_matcher(),
        Err(e) => return err_json(format!("Glob 语法错误: {}", e)),
    };
    match list_files_vec(root_dir, "", 2000) {
        Ok((files, _)) => {
            let mut matched = Vec::new();
            for (path, size, binary) in files {
                if matched.len() >= cap { break; }
                if matcher.is_match(&path) { matched.push(json!({"path": path, "size": size, "binary": binary})); }
            }
            let count = matched.len();
            json!({"ok": true, "files": matched, "count": count}).to_string()
        }
        Err(e) => err_json(e),
    }
}

pub fn ws_search_text(root_dir: &str, query: &str, is_regex: bool, max_hits: i32) -> String {
    let cap = if max_hits <= 0 { 80 } else { (max_hits as usize).min(200) };
    if query.is_empty() { return err_json("搜索关键词不能为空"); }
    if is_regex && query.len() > 512 { return err_json("正则表达式过长（上限 512 字符）"); }
    let compiled_re = if is_regex {
        match RegexBuilder::new(query).case_insensitive(true).size_limit(4 * 1024 * 1024).build() {
            Ok(r) => Some(r),
            Err(e) => return err_json(format!("正则表达式无效: {}", e)),
        }
    } else { None };
    let q_low = query.to_ascii_lowercase();
    let deadline = Instant::now() + Duration::from_millis(4500);
    let mut timed_out = false;
    let (files, _) = match list_files_vec(root_dir, "", 1500) { Ok(x) => x, Err(e) => return err_json(e) };
    let mut hits: Vec<Value> = Vec::new();
    for (rel, size, binary) in files {
        if hits.len() >= cap { break; }
        if Instant::now() > deadline { timed_out = true; break; }
        if binary || size > 2 * 1024 * 1024 { continue; }
        let (target, _) = match resolve_safe_path(root_dir, &rel) { Ok(p) => p, Err(_) => continue };
        let bytes = match fs::read(&target) { Ok(b) => b, Err(_) => continue };
        let content = String::from_utf8_lossy(&bytes);
        for (idx, line) in content.lines().enumerate() {
            if hits.len() >= cap { break; }
            if (idx & 63) == 0 && Instant::now() > deadline { timed_out = true; break; }
            let matched = if let Some(ref re) = compiled_re { re.is_match(line) } else { line.to_ascii_lowercase().contains(&q_low) };
            if matched {
                let trimmed = line.trim();
                let preview = if trimmed.chars().count() > 180 { format!("{}...", trimmed.chars().take(180).collect::<String>()) } else { trimmed.to_string() };
                hits.push(json!({"path": rel, "line": idx + 1, "text": preview}));
            }
        }
    }
    let count = hits.len();
    json!({"ok": true, "hits": hits, "count": count, "truncated": count >= cap || timed_out}).to_string()
}

fn read_text_internal(root_dir: &str, rel_path: &str) -> Result<(String, String), String> {
    let (target, norm) = resolve_safe_path(root_dir, rel_path)?;
    if norm.is_empty() { return Err("文件路径不能为空".to_string()); }
    if !target.exists() || !target.is_file() { return Err(format!("文件不存在: {}", norm)); }
    let meta = fs::metadata(&target).map_err(|e| format!("读取文件信息失败: {}", e))?;
    if meta.len() > MAX_READ_FILE_BYTES { return Err(format!("文件超过 4MB 读取上限: {}", norm)); }
    let bytes = fs::read(&target).map_err(|e| format!("读取文件失败: {}", e))?;
    Ok((String::from_utf8_lossy(&bytes).into_owned(), norm))
}

fn read_strict_utf8_internal(root_dir: &str, rel_path: &str) -> Result<(String, String), String> {
    let (target, norm) = resolve_safe_path(root_dir, rel_path)?;
    if norm.is_empty() { return Err("文件路径不能为空".to_string()); }
    if !target.exists() || !target.is_file() { return Err(format!("文件不存在: {}", norm)); }
    let meta = fs::metadata(&target).map_err(|e| format!("读取文件信息失败: {}", e))?;
    if meta.len() > MAX_READ_FILE_BYTES { return Err(format!("文件超过 4MB 读取上限: {}", norm)); }
    let bytes = fs::read(&target).map_err(|e| format!("读取文件失败: {}", e))?;
    if bytes.contains(&0u8) {
        return Err(format!("目标文件为二进制文件（含 NUL 字节），不支持文本补丁: {}", norm));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| format!("目标文件非有效 UTF-8 文本编码，不支持文本补丁: {}", norm))?;
    Ok((text, norm))
}

pub fn ws_read_file_lines(root_dir: &str, rel_path: &str, start_line: i32, end_line: i32) -> String {
    match read_text_internal(root_dir, rel_path) {
        Ok((text, norm)) => {
            let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
            let total = lines.len();
            let s = if start_line <= 0 { 1 } else { start_line as usize }.min(total.max(1));
            let mut e = if end_line <= 0 { (s + 299).min(total) } else { (end_line as usize).min(total) };
            if e < s { e = s.min(total); }
            if e.saturating_sub(s) > 600 { e = s + 600; }
            let mut out = String::new();
            for i in s..=e {
                if i > s { out.push('\n'); }
                if let Some(line) = lines.get(i - 1) { out.push_str(&format!("{}: {}", i, line)); }
            }
            json!({"ok": true, "path": norm, "totalLines": total, "startLine": s, "endLine": e, "truncated": e < total, "content": out}).to_string()
        }
        Err(e) => err_json(e),
    }
}

pub fn ws_read_raw_file(root_dir: &str, rel_path: &str) -> String {
    match read_text_internal(root_dir, rel_path) {
        Ok((text, norm)) => json!({"ok": true, "path": norm, "content": text}).to_string(),
        Err(e) => err_json(e),
    }
}

pub fn ws_read_bundle(root_dir: &str, max_files: i32, max_total_chars: i32) -> String {
    let f_cap = if max_files <= 0 { 40 } else { (max_files as usize).min(80) };
    let c_cap = if max_total_chars <= 0 { 600_000 } else { (max_total_chars as usize).min(1_200_000) };
    let (files, _) = match list_files_vec(root_dir, "", f_cap * 2) { Ok(x) => x, Err(e) => return err_json(e) };
    let mut map = Map::new();
    let mut total_chars = 0usize;
    for (rel, size, binary) in files {
        if map.len() >= f_cap { break; }
        if binary || size > 256 * 1024 { continue; }
        if let Ok((txt, _)) = read_text_internal(root_dir, &rel) {
            if total_chars + txt.len() > c_cap { continue; }
            total_chars += txt.len();
            map.insert(rel, Value::String(txt));
        }
    }
    let count = map.len();
    json!({"ok": true, "files": map, "count": count}).to_string()
}

fn workspace_total_bytes(root_dir: &str) -> u64 {
    // Bounded walk that also counts files inside IGNORED_DIRS so writing into
    // `node_modules`/`dist`/`.git` cannot bypass the 256MB workspace quota.
    let canon_root = match fs::canonicalize(Path::new(root_dir)) {
        Ok(c) => c,
        Err(_) => return 0,
    };
    let mut stack = vec![canon_root];
    let mut total: u64 = 0;
    let mut seen: usize = 0;
    while let Some(dir) = stack.pop() {
        let rd = match fs::read_dir(&dir) { Ok(r) => r, Err(_) => continue };
        for ent in rd.flatten() {
            if seen >= 20_000 { return total; }
            let p = ent.path();
            let meta = match fs::symlink_metadata(&p) { Ok(m) => m, Err(_) => continue };
            if meta.file_type().is_symlink() { continue; }
            if meta.is_dir() {
                stack.push(p);
            } else if meta.is_file() {
                seen += 1;
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}
pub fn ws_write_file(root_dir: &str, rel_path: &str, content: &str) -> String {
    if content.len() > MAX_WRITE_FILE_BYTES {
        return err_json(format!("写入内容超过 4MB 上限 ({} bytes)", content.len()));
    }
    let (target, norm) = match resolve_safe_path(root_dir, rel_path) { Ok(p) => p, Err(e) => return err_json(e) };
    if norm.is_empty() { return err_json("文件路径不能为空"); }
    let old_len = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    let projected = workspace_total_bytes(root_dir).saturating_sub(old_len)
        .saturating_add(content.len() as u64);
    if projected > MAX_WORKSPACE_TOTAL_BYTES {
        return err_json("工作区总体积超过 256MB 配额，拒绝写入");
    }
    let existed = target.exists();
    if let Err(e) = write_file_atomic(&target, content.as_bytes()) { return err_json(e); }
    json!({"ok": true, "path": norm, "created": !existed}).to_string()
}

pub fn ws_patch_file(root_dir: &str, rel_path: &str, search_str: &str, replace_str: &str, replace_all: bool) -> String {
    if search_str.is_empty() { return err_json("SEARCH 匹配内容不能为空"); }
    let (old_text, norm) = match read_strict_utf8_internal(root_dir, rel_path) { Ok(v) => v, Err(e) => return err_json(e) };
    let updated = if old_text.contains(search_str) {
        let occ = old_text.matches(search_str).count();
        if occ > 1 && !replace_all { return err_json(format!("在 {} 中匹配到 {} 处相同片段，请补充更多上下文行以精确定位", norm, occ)); }
        let body = if replace_all { old_text.replace(search_str, replace_str) } else { old_text.replacen(search_str, replace_str, 1) };
        (body, if replace_all { occ } else { 1 })
    } else {
        let crlf_count = old_text.matches("\r\n").count();
        let lf_only = old_text.matches('\n').count().saturating_sub(crlf_count);
        let majority_crlf = crlf_count > lf_only;
        let norm_old = old_text.replace("\r\n", "\n");
        let norm_needle = search_str.replace("\r\n", "\n");
        let norm_rep = replace_str.replace("\r\n", "\n");
        let occurrences = norm_old.matches(&norm_needle).count();
        if occurrences == 0 { return err_json(format!("未在 {} 中找到精确匹配的 SEARCH 片段，请先 read_file 核对行内容", norm)); }
        if occurrences > 1 && !replace_all { return err_json(format!("在 {} 中匹配到 {} 处相同片段，请补充更多上下文行以精确定位", norm, occurrences)); }
        let updated_norm = if replace_all { norm_old.replace(&norm_needle, &norm_rep) } else { norm_old.replacen(&norm_needle, &norm_rep, 1) };
        let body = if majority_crlf { updated_norm.replace('\n', "\r\n") } else { updated_norm };
        (body, if replace_all { occurrences } else { 1 })
    };
    if updated.0.len() > MAX_WRITE_FILE_BYTES { return err_json("补丁结果超过 4MB 上限，拒绝写入"); }
    let (target, _) = match resolve_safe_path(root_dir, &norm) { Ok(p) => p, Err(e) => return err_json(e) };
    let old_len = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    let projected = workspace_total_bytes(root_dir).saturating_sub(old_len).saturating_add(updated.0.len() as u64);
    if projected > MAX_WORKSPACE_TOTAL_BYTES {
        return err_json("工作区总体积超过 256MB 配额，拒绝写入补丁");
    }
    if let Err(e) = write_file_atomic(&target, updated.0.as_bytes()) { return err_json(format!("写入补丁失败: {}", e)); }
    json!({"ok": true, "path": norm, "replacedCount": updated.1}).to_string()
}

pub fn ws_delete_file(root_dir: &str, rel_path: &str) -> String {
    let (target, norm) = match resolve_safe_path(root_dir, rel_path) { Ok(p) => p, Err(e) => return err_json(e) };
    if norm.is_empty() { return err_json("文件路径不能为空"); }
    if !target.exists() { return err_json(format!("文件不存在: {}", norm)); }
    if let Err(e) = fs::remove_file(&target) { return err_json(format!("删除文件失败: {}", e)); }
    json!({"ok": true, "path": norm}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_workspace_crud_patch_exact_glob_and_regex() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("jz_ws_test_{}", nanos));
        fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        let _ = ws_write_file(&root, "src/app.ts", "const b = 2;\n");
        let _ = ws_write_file(&root, "src/app.tsx", "export const x = 1;\n");
        let p: Value = serde_json::from_str(&ws_patch_file(&root, "src/app.ts", "const b = 2;", "const b = 42;", false)).unwrap();
        assert_eq!(p["ok"], true);
        let g: Value = serde_json::from_str(&ws_glob_files(&root, "*.ts", 10)).unwrap();
        assert_eq!(g["count"], 1);
        assert_eq!(g["files"][0]["path"], "src/app.ts");
        // R27: oversize write rejected, nothing created
        let big = "x".repeat(MAX_WRITE_FILE_BYTES + 1);
        let br: Value = serde_json::from_str(&ws_write_file(&root, "big.txt", &big)).unwrap();
        assert_eq!(br["ok"], false);
        assert!(!dir.join("big.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
