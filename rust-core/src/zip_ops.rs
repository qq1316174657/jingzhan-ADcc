use crate::security::{resolve_safe_path, SNAPSHOT_DIR_NAME};
use serde_json::json;
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[cfg(unix)]
const O_NOFOLLOW_FLAG: i32 = {
    // Linux/Android ARM & AArch64 define O_NOFOLLOW as 0o100000 (0o400000 is O_LARGEFILE!).
    // x86/x86_64/riscv define O_NOFOLLOW as 0o400000.
    #[cfg(any(target_arch = "arm", target_arch = "aarch64"))]
    { 0o100000 }
    #[cfg(not(any(target_arch = "arm", target_arch = "aarch64")))]
    { 0o400000 }
};

const MAX_PACK_TOTAL_BYTES: u64 = 256 * 1024 * 1024;
const MAX_PACK_FILES: usize = 10_000;

fn err_json(msg: impl Into<String>) -> String { json!({"ok": false, "error": msg.into()}).to_string() }

pub fn zip_extract_to_dir(zip_path: &str, target_dir: &str, max_files: i32, max_bytes: i64) -> String {
    let f_cap = if max_files <= 0 { 5000usize } else { (max_files as usize).min(20_000) };
    let b_cap = if max_bytes <= 0 { 256 * 1024 * 1024u64 } else { (max_bytes as u64).min(512 * 1024 * 1024) };
    let dst_root = Path::new(target_dir);
    if let Err(e) = fs::create_dir_all(dst_root) { return err_json(format!("创建解压目录失败: {}", e)); }
    let canon_root = match fs::canonicalize(dst_root) { Ok(c) => c, Err(e) => return err_json(format!("无法解析解压根目录: {}", e)) };
    let canon_root_str = canon_root.to_string_lossy().to_string();
    let file = match File::open(zip_path) { Ok(f) => f, Err(e) => return err_json(format!("无法打开 ZIP 文件: {}", e)) };
    let mut archive = match ZipArchive::new(file) { Ok(a) => a, Err(e) => return err_json(format!("ZIP 格式损坏或无效: {}", e)) };
    if archive.len() > f_cap.saturating_mul(4).max(20_000) {
        return err_json(format!("安全拦截：ZIP 总条目数超过上限 ({})", archive.len()));
    }
    let mut file_count: usize = 0;
    let mut total_bytes: u64 = 0;
    let mut buf = [0u8; 8192];
    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) { Ok(e) => e, Err(e) => return err_json(format!("读取 ZIP 条目失败: {}", e)) };
        let raw_name = entry.name().to_string();
        if raw_name.is_empty() || raw_name.contains("__MACOSX/") || raw_name.ends_with("/.DS_Store") || raw_name == ".DS_Store" { continue; }
        let norm_name = raw_name.replace('\\', "/");
        let segs: Vec<&str> = norm_name.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() > 32 { return err_json("安全拦截：ZIP 目录嵌套深度超限 (>32)"); }
        let mut skip_entry = false;
        let mut clean_parts: Vec<&str> = Vec::new();
        for seg in &segs {
            if *seg == ".." { return err_json(format!("安全拦截：ZIP 含上级路径片段 {}", raw_name)); }
            if *seg == "." { continue; }
            if seg.eq_ignore_ascii_case(SNAPSHOT_DIR_NAME) || seg.eq_ignore_ascii_case(".git") || seg.eq_ignore_ascii_case(".hg") || seg.eq_ignore_ascii_case(".svn") {
                skip_entry = true; break;
            }
            clean_parts.push(*seg);
        }
        if skip_entry || clean_parts.is_empty() { continue; }
        let (dst_path, _) = match resolve_safe_path(&canon_root_str, &clean_parts.join("/")) {
            Ok(p) => p,
            Err(e) => return err_json(format!("安全拦截 ({}): {}", raw_name, e)),
        };
        file_count += 1;
        if file_count > f_cap { return err_json(format!("ZIP 内条目数量超过上限 ({})", f_cap)); }
        if entry.is_dir() {
            if let Err(e) = fs::create_dir_all(&dst_path) { return err_json(format!("创建子目录失败: {}", e)); }
        } else {
            if let Some(parent) = dst_path.parent() {
                if let Err(e) = fs::create_dir_all(parent) { return err_json(format!("创建父目录失败: {}", e)); }
            }
            if let Ok(sm) = fs::symlink_metadata(&dst_path) {
                if sm.file_type().is_symlink() { return err_json(format!("安全拦截：目标为符号链接 {}", raw_name)); }
            }
            let mut out_f = {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    match fs::OpenOptions::new().write(true).create(true).truncate(true)
                        .custom_flags(O_NOFOLLOW_FLAG).open(&dst_path) {
                        Ok(f) => f, Err(e) => return err_json(format!("写入解压文件失败: {}", e)) }
                }
                #[cfg(not(unix))]
                { match File::create(&dst_path) { Ok(f) => f, Err(e) => return err_json(format!("写入解压文件失败: {}", e)) } }
            };
            loop {
                match entry.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        total_bytes += n as u64;
                        if total_bytes > b_cap { return err_json("ZIP 解压体积超过安全上限 (256MB)"); }
                        if let Err(e) = out_f.write_all(&buf[..n]) { return err_json(format!("写入解压内容失败: {}", e)); }
                    }
                    Err(e) => return err_json(format!("解压数据流异常: {}", e)),
                }
            }
        }
    }
    json!({"ok": true, "fileCount": file_count, "totalBytes": total_bytes}).to_string()
}

pub fn zip_pack_dir(root_dir: &str, out_zip_path: &str) -> String {
    let root = Path::new(root_dir);
    if !root.exists() || !root.is_dir() { return err_json("工作区目录不存在"); }
    let canon_root = match fs::canonicalize(root) { Ok(c) => c, Err(e) => return err_json(format!("无法解析工作区根目录: {}", e)) };
    if let Some(out_parent) = Path::new(out_zip_path).parent() {
        if let Ok(canon_out_parent) = fs::canonicalize(out_parent) {
            if canon_out_parent.starts_with(&canon_root) { return err_json("安全拦截：输出 ZIP 文件不得位于被打包目录内部"); }
        }
    }
    let out_file = match File::create(out_zip_path) { Ok(f) => f, Err(e) => return err_json(format!("无法创建目标 ZIP 文件: {}", e)) };
    // R26: any failure after create removes the half成品.
    let res = zip_pack_inner(&canon_root, out_file);
    if res.is_err() { let _ = fs::remove_file(out_zip_path); }
    match res {
        Ok((file_count, total_bytes)) => json!({"ok": true, "fileCount": file_count, "totalBytes": total_bytes}).to_string(),
        Err(e) => err_json(e),
    }
}

fn open_no_follow(path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Architecture-aware O_NOFOLLOW (ARM/ARM64: 0o100000; x86/x86_64: 0o400000).
        return fs::OpenOptions::new().read(true).custom_flags(O_NOFOLLOW_FLAG).open(path);
    }
    #[cfg(not(unix))]
    { File::open(path) }
}

fn zip_pack_inner(canon_root: &Path, out_file: File) -> Result<(usize, u64), String> {
    let canon_root = canon_root.to_path_buf();
    let mut writer = ZipWriter::new(out_file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut queue: VecDeque<PathBuf> = VecDeque::new();
    let mut visited: HashSet<PathBuf> = HashSet::new();
    queue.push_back(canon_root.clone());
    let mut file_count: usize = 0;
    let mut total_bytes: u64 = 0;
    while let Some(dir) = queue.pop_front() {
        let canon_dir = match fs::canonicalize(&dir) { Ok(c) if c.starts_with(&canon_root) => c, _ => continue };
        if !visited.insert(canon_dir) { continue; }
        let read_dir = match fs::read_dir(&dir) { Ok(rd) => rd, Err(_) => continue };
        let mut entries: Vec<(bool, String, PathBuf)> = Vec::new();
        for ent in read_dir.flatten() {
            let ftype = match ent.file_type() { Ok(ft) => ft, Err(_) => continue };
            if ftype.is_symlink() { continue; }
            entries.push((ftype.is_dir(), ent.file_name().to_string_lossy().into_owned(), ent.path()));
        }
        entries.sort_by(|a, b| a.1.cmp(&b.1));
        for (is_dir, name, path) in entries {
            if is_dir {
                if !name.eq_ignore_ascii_case(SNAPSHOT_DIR_NAME) && !name.eq_ignore_ascii_case(".git") { queue.push_back(path); }
            } else {
                file_count += 1;
                if file_count > MAX_PACK_FILES { return Err(format!("打包文件数量超过上限 ({})", MAX_PACK_FILES)); }
                let canon_f = match fs::canonicalize(&path) { Ok(c) if c.starts_with(&canon_root) => c, _ => continue };
                let fsize = fs::metadata(&canon_f).map(|m| m.len()).unwrap_or(0);
                total_bytes = total_bytes.saturating_add(fsize);
                if total_bytes > MAX_PACK_TOTAL_BYTES { return Err("打包总体积超过安全上限 (256MB)".to_string()); }
                let rel = match canon_f.strip_prefix(&canon_root) { Ok(r) => r.to_string_lossy().replace('\\', "/"), Err(_) => continue };
                if let Err(e) = writer.start_file(&rel, opts) { return Err(format!("写入 ZIP 条目头失败: {}", e)); }
                let mut src = match open_no_follow(&path) { Ok(f) => f, Err(e) => return Err(format!("读取源文件失败: {}", e)) };
                let meta = match src.metadata() { Ok(m) if m.is_file() => m, _ => continue };
                // Re-account from the opened handle; pre-stat size may be stale (file grew).
                total_bytes = total_bytes.saturating_sub(fsize).saturating_add(meta.len());
                if total_bytes > MAX_PACK_TOTAL_BYTES { return Err("打包总体积超过安全上限 (256MB)".to_string()); }
                // Capped copy: hard 256MB ceiling on actual bytes copied, abort mid-stream.
                let mut buf = [0u8; 8192];
                let mut copied: u64 = 0;
                loop {
                    match src.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            copied += n as u64;
                            if total_bytes.saturating_sub(meta.len()).saturating_add(copied) > MAX_PACK_TOTAL_BYTES {
                                return Err("打包总体积超过安全上限 (256MB)".to_string());
                            }
                            if let Err(e) = writer.write_all(&buf[..n]) { return Err(format!("压缩文件内容失败: {}", e)); }
                        }
                        Err(e) => return Err(format!("压缩文件内容失败: {}", e)),
                    }
                }
            }
        }
    }
    writer.finish().map_err(|e| format!("完成 ZIP 归档失败: {}", e))?;
    Ok((file_count, total_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_zip_pack_extract_and_self_pack_blocked() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("jz_zip_test_{}", nanos));
        let src = base.join("src");
        let dst = base.join("dst");
        let zfile = base.join("out.zip");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("hello.txt"), "mirror-rust-zip").unwrap();
        let bad: Value = serde_json::from_str(&zip_pack_dir(&src.to_string_lossy(), &src.join("s.zip").to_string_lossy())).unwrap();
        assert_eq!(bad["ok"], false);
        let pr: Value = serde_json::from_str(&zip_pack_dir(&src.to_string_lossy(), &zfile.to_string_lossy())).unwrap();
        assert_eq!(pr["ok"], true);
        let er: Value = serde_json::from_str(&zip_extract_to_dir(&zfile.to_string_lossy(), &dst.to_string_lossy(), 100, 1024 * 1024)).unwrap();
        assert_eq!(er["ok"], true);
        assert_eq!(fs::read_to_string(dst.join("hello.txt")).unwrap(), "mirror-rust-zip");
        // R26: symlink inside tree is not followed into the pack
        #[cfg(unix)]
        {
            let outside = base.join("outside.txt");
            fs::write(&outside, "outside-secret").unwrap();
            std::os::unix::fs::symlink(&outside, src.join("link.txt")).unwrap();
            let z2 = base.join("out2.zip");
            let pr2: Value = serde_json::from_str(&zip_pack_dir(&src.to_string_lossy(), &z2.to_string_lossy())).unwrap();
            assert_eq!(pr2["ok"], true);
            let dst2 = base.join("dst2");
            let er2: Value = serde_json::from_str(&zip_extract_to_dir(&z2.to_string_lossy(), &dst2.to_string_lossy(), 100, 1024 * 1024)).unwrap();
            assert_eq!(er2["ok"], true);
            assert!(!dst2.join("link.txt").exists(), "symlink target must not be packed");
        }
        // R26: >256MB actual copy aborts and deletes half成品
        let big_src = base.join("bigsrc");
        fs::create_dir_all(&big_src).unwrap();
        let bf = File::create(big_src.join("big.bin")).unwrap();
        bf.set_len(MAX_PACK_TOTAL_BYTES + 1).unwrap();
        drop(bf);
        let zbig = base.join("big.zip");
        let br: Value = serde_json::from_str(&zip_pack_dir(&big_src.to_string_lossy(), &zbig.to_string_lossy())).unwrap();
        assert_eq!(br["ok"], false, "{}", br);
        assert!(!zbig.exists(), "half成品 zip must be deleted");
        let _ = fs::remove_dir_all(&base);
    }
}
