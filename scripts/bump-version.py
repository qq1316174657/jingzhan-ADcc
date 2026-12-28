#!/usr/bin/env python3
"""MirrorStation (镜站) 多端版本号一键同步脚本"""

import argparse, json, pathlib, re, subprocess, sys
from typing import List, Tuple

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")

def calc_version_code(ver: str) -> int:
    m = SEMVER_RE.match(ver)
    if not m:
        raise ValueError(f"版本号必须符合 X.Y.Z 格式，收到: {ver}")
    major, minor, patch = (int(x) for x in m.groups())
    if minor < 10 and patch < 100:
        return major * 1000 + minor * 100 + patch
    return major * 10000 + minor * 100 + patch

_PENDING_WRITES = {}

def replace_with_pattern(path: pathlib.Path, pattern: str, replacement: str, dry_run: bool, desc: str, count_limit: int = 0, optional: bool = False) -> Tuple[bool, str]:
    if not path.is_file():
        # J-15: a missing core file is an error, never a silent SKIP.
        # Only explicitly optional files (docs) may skip, and say so.
        if optional:
            return True, f"[SKIP-OPTIONAL] {path.name} 不存在（可选文件）"
        return False, f"[MISS] {path.name} 不存在（{desc}）"
    original = _PENDING_WRITES.get(path, path.read_text(encoding="utf-8"))
    updated, count = re.subn(pattern, replacement, original, count=count_limit, flags=re.MULTILINE)
    if count == 0:
        return False, f"[MISS] {path.name} 未匹配到 {desc}"
    if updated == original:
        return True, f"[SAME] {path.name} ({desc}) 已是目标版本"
    if not dry_run:
        _PENDING_WRITES[path] = updated
    prefix = "[DRY] " if dry_run else "[OK]  "
    return True, f"{prefix}{path.name} ({desc}) 更新 {count} 处"

def update_package_json(path: pathlib.Path, ver: str, dry_run: bool) -> str:
    if not path.is_file():
        return f"[MISS] {path.name} 不存在（web/package.json 是核心文件）"
    data = json.loads(_PENDING_WRITES.get(path, path.read_text(encoding="utf-8")))
    old = data.get("version")
    if old == ver:
        return f"[SAME] web/package.json 已是 {ver}"
    data["version"] = ver
    if not dry_run:
        _PENDING_WRITES[path] = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    prefix = "[DRY] " if dry_run else "[OK]  "
    return f"{prefix}web/package.json {old} -> {ver}"

def main() -> int:
    parser = argparse.ArgumentParser(description="统一同步镜站多端版本号")
    parser.add_argument("version", help="目标版本号，例如 4.1.20")
    parser.add_argument("--version-code", type=int, default=None, help="自定义 Android versionCode")
    parser.add_argument("--dry-run", action="store_true", help="仅预览变更，不写入文件")
    parser.add_argument("--rebuild-web", action="store_true", help="同步后重建 design-final.html")
    parser.add_argument("--verify", action="store_true", help="同步后自动执行 prebuild-verify.sh 强校验")
    args = parser.parse_args()

    ver = args.version.strip().lstrip("vV")
    try:
        ver_code = args.version_code if args.version_code is not None else calc_version_code(ver)
    except ValueError as e:
        print(f"错误: {e}", file=sys.stderr)
        return 2

    root = pathlib.Path(__file__).resolve().parent.parent
    logs: List[str] = []
    logs.append(update_package_json(root / "web/package.json", ver, args.dry_run))
    _, msg = replace_with_pattern(root / "rust-core/Cargo.toml", r'(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")', rf"\g<1>{ver}\g<2>", args.dry_run, "Cargo.toml [package].version", count_limit=1); logs.append(msg)
    _, msg = replace_with_pattern(root / "rust-core/Cargo.lock", r'(\[\[package\]\]\s*\nname\s*=\s*"mirror_core"\s*\nversion\s*=\s*")[^"]+(")', rf"\g<1>{ver}\g<2>", args.dry_run, "Cargo.lock mirror_core version", count_limit=1); logs.append(msg)
    mf = root / "native-patch/AndroidManifest.xml"
    _, m1 = replace_with_pattern(mf, r'(android:versionName=")[^"]+(")', rf"\g<1>{ver}\g<2>", args.dry_run, "versionName")
    _, m2 = replace_with_pattern(mf, r'(android:versionCode=")\d+(")', rf"\g<1>{ver_code}\g<2>", args.dry_run, f"versionCode={ver_code}")
    logs.extend([m1, m2])
    _, msg = replace_with_pattern(root / "web/src/core/engine.ts", r"(version:\s*')[^']+(')", rf"\g<1>{ver}\g<2>", args.dry_run, "engine.ts fallback version"); logs.append(msg)
    _, msg = replace_with_pattern(root / "web/src/modules/00-rust-core-runtime.js", r"(version:\s*')[^']+(')", rf"\g<1>{ver}\g<2>", args.dry_run, "00-rust-core-runtime fallback version"); logs.append(msg)
    _, msg = replace_with_pattern(root / "web/src/modules/00-rust-core-runtime.js", r"(appVersion:\s*'v)[^']+(')", rf"\g<1>{ver}\g<2>", args.dry_run, "00-rust-core-runtime appVersion"); logs.append(msg)
    _, msg = replace_with_pattern(root / "web/src/modules/01-core-bridge-state.js", r"(var\s+APP_VERSION\s*=\s*'v)[^']+(';)", rf"\g<1>{ver}\g<2>", args.dry_run, "APP_VERSION"); logs.append(msg)
    _, msg = replace_with_pattern(root / "web/src/modules/01-core-bridge-state.js", r"(var\s+APP_VERSION_CODE\s*=\s*)\d+(;)", rf"\g<1>{ver_code}\g<2>", args.dry_run, f"APP_VERSION_CODE={ver_code}"); logs.append(msg)
    _, msg = replace_with_pattern(root / "web/src/body.html", r'(<div class="upd-ver" id="updCurVer">当前 v)[^<]+(</div>)', rf"\g<1>{ver}\g<2>", args.dry_run, "body.html updCurVer"); logs.append(msg)
    mnk = root / "native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java"
    _, msg = replace_with_pattern(mnk, r'(catch \(Throwable ignored\) \{\}\s*\n\s*\}\s*\n\s*return ")[^"]+(";)', rf"\g<1>{ver}\g<2>", args.dry_run, "MirrorNativeKit fallback versionName"); logs.append(msg)
    _, msg = replace_with_pattern(mnk, r'(o\.put\("versionName",\s*")[^"]+("\);)', rf"\g<1>{ver}\g<2>", args.dry_run, "diag versionName"); logs.append(msg)
    _, msg = replace_with_pattern(mnk, r'(o\.put\("versionCode",\s*)\d+(\);)', rf"\g<1>{ver_code}\g<2>", args.dry_run, "diag versionCode"); logs.append(msg)
    _, msg = replace_with_pattern(mnk, r'(o\.put\("apiLevel",\s*)\d+(\);)', rf"\g<1>{ver_code}\g<2>", args.dry_run, "diag apiLevel"); logs.append(msg)
    ma = root / "native-patch/src/com/adcc/relaypreview/MainActivity.java"
    _, msg = replace_with_pattern(ma, r'(public int getNativeApiLevel\(\) \{\s*\n\s*return )\d+(;)', rf"\g<1>{ver_code}\g<2>", args.dry_run, f"MainActivity getNativeApiLevel={ver_code}"); logs.append(msg)
    plock = root / "web/package-lock.json"
    if not plock.is_file():
        logs.append("[SKIP-OPTIONAL] web/package-lock.json 不存在（可选文件）")
    if plock.is_file():
        dlock = json.loads(plock.read_text(encoding="utf-8"))
        changed = False
        if dlock.get("version") != ver:
            dlock["version"] = ver; changed = True
        if isinstance(dlock.get("packages"), dict) and "" in dlock["packages"] and dlock["packages"][""].get("version") != ver:
            dlock["packages"][""]["version"] = ver; changed = True
        if not changed:
            logs.append(f"[SAME] web/package-lock.json 已是 {ver}")
        else:
            if not args.dry_run:
                _PENDING_WRITES[plock] = json.dumps(dlock, ensure_ascii=False, indent=2) + "\n"
            logs.append(f"{'[DRY] ' if args.dry_run else '[OK]  '}web/package-lock.json -> {ver}")
    rcb = root / "native-patch/src/com/adcc/relaypreview/RustCoreBridge.java"
    _, msg = replace_with_pattern(rcb, r'(o\.put\("version",\s*")[^"]+("\);)', rf"\g<1>{ver}\g<2>", args.dry_run, "RustCoreBridge fallback version"); logs.append(msg)
    _, msg = replace_with_pattern(rcb, r'("version\\":\\")[^\\]+(\\"})', rf"\g<1>{ver}\g<2>", args.dry_run, "RustCoreBridge catch JSON"); logs.append(msg)
    mdh = root / "native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java"
    _, msg = replace_with_pattern(mdh, r'(p\.optString\("appVersion",\s*"v)[^"]+("\))', rf"\g<1>{ver}\g<2>", args.dry_run, "MirrorDbHelper source_version"); logs.append(msg)
    for doc_name in ("README.md", "README_EN.md"):
        _, msg = replace_with_pattern(root / doc_name, r"(Version-v)\d+\.\d+\.\d+(-)", rf"\g<1>{ver}\g<2>", args.dry_run, f"{doc_name} version badge", optional=True); logs.append(msg)
    _, msg = replace_with_pattern(root / "RUST_WEB_ARCH.md", r"(# 镜站（v)\d+\.\d+\.\d+(）)", rf"\g<1>{ver}\g<2>", args.dry_run, "RUST_WEB_ARCH.md header", optional=True); logs.append(msg)

    print(f"=== 镜站版本同步 -> v{ver} (versionCode={ver_code}) ===")
    has_miss = False
    for line in logs:
        print(" ", line)
        if "[MISS]" in line:
            has_miss = True
    if has_miss:
        print("ERROR: 存在未匹配的版本号替换项 ([MISS])，已中止且未写入任何文件，请检查 bump-version.py 正则", file=sys.stderr)
        return 1
    if args.dry_run:
        return 0
    for p_out, content_out in _PENDING_WRITES.items():
        p_out.write_text(content_out, encoding="utf-8")
    if args.rebuild_web or args.verify:
        rc = subprocess.call(["python3", str(root / "scripts/build-web.py")])
        if rc != 0:
            return rc
    if args.verify:
        verify_sh = root / "scripts/prebuild-verify.sh"
        if verify_sh.is_file():
            return subprocess.call(["bash", str(verify_sh), "--expect-version", ver])
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
