#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
RUST_DIR="${ROOT_DIR}/rust-core"
EXPECT_VERSION=""
STRICT_VERSION="false"
SKIP_MISSING_TOOLS="false"
SKIP_RUST_TEST="false"
SKIP_TS_CHECK="false"
SKIP_UI_AUDIT="false"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --expect-version) EXPECT_VERSION="${2:-}"; STRICT_VERSION="true"; shift 2 ;;
    --strict-version) STRICT_VERSION="true"; shift ;;
    --skip-missing-tools) SKIP_MISSING_TOOLS="true"; shift ;;
    --skip-rust-test) SKIP_RUST_TEST="true"; shift ;;
    --skip-ts-check) SKIP_TS_CHECK="true"; shift ;;
    --skip-ui-audit) SKIP_UI_AUDIT="true"; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
pass() { echo -e "${GREEN}[PASS]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
fail() { echo -e "${RED}[FAIL]${NC} $1" >&2; exit 1; }
step() { echo -e "\n${BLUE}==> $1${NC}"; }
cd "${ROOT_DIR}"

step "1/9 检查本地工具链"
command -v python3 >/dev/null 2>&1 || fail "缺少依赖命令: python3"
HAS_NODE="false"; HAS_NPM="false"; HAS_CARGO="false"
command -v node >/dev/null 2>&1 && HAS_NODE="true"
command -v npm >/dev/null 2>&1 && HAS_NPM="true"
command -v cargo >/dev/null 2>&1 && HAS_CARGO="true"
if [[ "${SKIP_MISSING_TOOLS}" != "true" ]]; then
  [[ "${HAS_NODE}" == "true" ]] || fail "缺少依赖命令: node"
  [[ "${HAS_NPM}" == "true" ]] || fail "缺少依赖命令: npm"
  [[ "${HAS_CARGO}" == "true" ]] || fail "缺少依赖命令: cargo"
fi
pass "工具链状态: python3=OK, node=${HAS_NODE}, npm=${HAS_NPM}, cargo=${HAS_CARGO}"

step "2/9 校验 web/manifest.json 与全部 JS 模块语法"
python3 - "${WEB_DIR}" "${HAS_NODE}" <<'PY'
import json, pathlib, subprocess, sys
web_dir = pathlib.Path(sys.argv[1]); has_node = sys.argv[2] == "true"
manifest = json.loads((web_dir / "manifest.json").read_text(encoding="utf-8"))
files_to_check = [manifest["head"], manifest["body"], *manifest["styles"], *manifest["modules"]]
missing = [f for f in files_to_check if not (web_dir / f).is_file()]
if missing: print("manifest.json 引用了不存在的文件:", missing, file=sys.stderr); sys.exit(1)
if has_node:
    for mod in manifest["modules"]:
        res = subprocess.run(["node", "--check", str(web_dir / mod)], capture_output=True, text=True)
        if res.returncode != 0: print(f"JS 语法错误 -> {mod}:\n{res.stderr}", file=sys.stderr); sys.exit(1)
    import tempfile
    bundled = "".join((web_dir / m).read_text(encoding="utf-8") for m in manifest["modules"])
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
        tf.write(bundled); tmp_b = tf.name
    try:
        res_b = subprocess.run(["node", "--check", tmp_b], capture_output=True, text=True)
        if res_b.returncode != 0: print(f"合并 JS 语法错误:\n{res_b.stderr}", file=sys.stderr); sys.exit(1)
    finally:
        pathlib.Path(tmp_b).unlink(missing_ok=True)
    cb_handlers = web_dir.parent / "cloudbase/community-cloud/lib/handlers.js"
    if cb_handlers.is_file():
        res_c = subprocess.run(["node", "--check", str(cb_handlers)], capture_output=True, text=True)
        if res_c.returncode != 0: print(f"CloudBase handlers.js 语法错误:\n{res_c.stderr}", file=sys.stderr); sys.exit(1)
    print(f"已验证 {len(manifest['styles'])} 个 CSS、{len(manifest['modules'])} 个 JS 模块及合并脚本（node --check 0 错误）")
else:
    print(f"已验证 {len(manifest['styles'])} 个 CSS 与 {len(manifest['modules'])} 个 JS 模块文件存在（未安装 node，跳过 --check）")
PY
pass "manifest 与模块校验完成"

step "3/9 检查多端版本号一致性"
python3 - "${ROOT_DIR}" "${EXPECT_VERSION}" "${STRICT_VERSION}" <<'PY'
import json, pathlib, re, sys
root = pathlib.Path(sys.argv[1]); expect_ver = sys.argv[2].strip().lstrip("vV"); strict = sys.argv[3] == "true"
def rx(rel, pat):
    m = re.search(pat, (root / rel).read_text(encoding="utf-8"), re.MULTILINE)
    return m.group(1) if m else ""
versions = {
    "native-patch/AndroidManifest.xml": rx("native-patch/AndroidManifest.xml", r'android:versionName="([^"]+)"'),
    "web/package.json": json.loads((root / "web/package.json").read_text(encoding="utf-8")).get("version", ""),
    "rust-core/Cargo.toml": rx("rust-core/Cargo.toml", r'^version\s*=\s*"([^"]+)"'),
    "rust-core/Cargo.lock(mirror_core)": rx("rust-core/Cargo.lock", r'\[\[package\]\]\s*\nname\s*=\s*"mirror_core"\s*\nversion\s*=\s*"([^"]+)"'),
    "web/src/core/engine.ts": rx("web/src/core/engine.ts", r"version:\s*'([^']+)'"),
    "web/src/modules/01-core-bridge-state.js": rx("web/src/modules/01-core-bridge-state.js", r"var\s+APP_VERSION\s*=\s*'v([^']+)'"),
    "native-patch/.../MirrorNativeKit.java": rx("native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java", r'o\.put\("versionName",\s*"([^"]+)"\)'),
    "native-patch/.../RustCoreBridge.java": rx("native-patch/src/com/adcc/relaypreview/RustCoreBridge.java", r'o\.put\("version",\s*"([^"]+)"\)'),
    "web/src/body.html": rx("web/src/body.html", r'id="updCurVer">当前 v([^<]+)<'),
    "web/src/modules/00-rust-core-runtime.js": rx("web/src/modules/00-rust-core-runtime.js", r"appVersion:\s*'v([^']+)'"),
}
ver_codes = {
    "native-patch/AndroidManifest.xml(versionCode)": rx("native-patch/AndroidManifest.xml", r'android:versionCode="(\d+)"'),
    "web/src/modules/01-core-bridge-state.js(APP_VERSION_CODE)": rx("web/src/modules/01-core-bridge-state.js", r"var\s+APP_VERSION_CODE\s*=\s*(\d+)"),
    "native-patch/.../MirrorNativeKit.java(versionCode)": rx("native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java", r'o\.put\("versionCode",\s*(\d+)\)'),
    "native-patch/.../MirrorNativeKit.java(apiLevel)": rx("native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java", r'o\.put\("apiLevel",\s*(\d+)\)'),
    "native-patch/.../MainActivity.java(getNativeApiLevel)": rx("native-patch/src/com/adcc/relaypreview/MainActivity.java", r'public int getNativeApiLevel\(\) \{\s*\n\s*return (\d+);'),
}
for k, v in versions.items(): print(f"  {k}: {v}")
for k, v in ver_codes.items(): print(f"  {k}: {v}")
vc_vals = set(ver_codes.values())
if len(vc_vals) > 1 or ("" in vc_vals):
    msg = f"versionCode 不一致: {ver_codes}"
    if strict: print(f"ERROR: {msg}", file=sys.stderr); sys.exit(1)
    else: print(f"WARN: {msg}")
# J-15: versionCode must correspond to versionName (bump calc_version_code rule)
def calc_code(ver):
    parts = ver.split(".")
    if len(parts) != 3 or not all(x.isdigit() for x in parts):
        return None
    major, minor, patch = (int(x) for x in parts)
    if minor < 10 and patch < 100:
        return major * 1000 + minor * 100 + patch
    return major * 10000 + minor * 100 + patch
manifest_ver = versions["native-patch/AndroidManifest.xml"]
manifest_code = ver_codes["native-patch/AndroidManifest.xml(versionCode)"]
expect_code = calc_code(manifest_ver)
if expect_code is None or not manifest_code.isdigit() or int(manifest_code) != expect_code:
    print(f"ERROR: versionCode/versionName 不对应: {manifest_ver} 应为 {expect_code}，实际 {manifest_code}", file=sys.stderr)
    sys.exit(1)
print(f"  versionCode<->versionName 对应 OK: {manifest_ver} <-> {manifest_code}")
vals = set(versions.values())
mismatch = len(vals) > 1 or ("" in vals) or (bool(expect_ver) and any(v != expect_ver for v in versions.values()))
if mismatch:
    msg = f"版本号不一致（期望: {expect_ver or '全部一致'}）"
    if strict: print(f"ERROR: {msg}", file=sys.stderr); sys.exit(1)
    else: print(f"WARN: {msg}")
PY
pass "版本号检查完成"

step "4/9 执行 TypeScript 严格类型检查与 core 构建"
if [[ "${SKIP_TS_CHECK}" == "true" ]]; then
  warn "已跳过 TS 检查（CI 前置步骤已执行）"
elif [[ "${HAS_NPM}" == "true" ]]; then
  (cd "${WEB_DIR}"; if [[ ! -d node_modules ]]; then if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi; fi; npm run typecheck; npm run build:core)
  pass "tsc --noEmit 与 vite build --mode core 通过"
else
  warn "未检测到 npm，跳过 TS 严格类型检查"
fi

step "5/9 校验 design-final.html 与 web/src 一致（只验不生成）"
# Verify-only gate: a stale/mismatched design-final.html FAILS here.
# Regenerating inside the gate would mask exactly the drift this step
# exists to catch (and silently overwrite a hand-synced html). To
# rebuild intentionally, run `python3 scripts/build-web.py` manually
# first, then re-run this gate. (build-rust-web-apk.sh still builds
# the html itself in its normal packaging flow.)
# design-final.html is a gitignored build artifact: on a fresh checkout
# (CI) it simply does not exist yet — generating it then is not masking
# drift, there is nothing to drift from. But an EXISTING html that no
# longer matches web/src is real drift and must fail, never be silently
# regenerated over.
if [[ ! -f "${ROOT_DIR}/design-final.html" ]]; then
  echo "design-final.html 不存在（全新检出），先生成再校验"
  python3 "${ROOT_DIR}/scripts/build-web.py"
fi
if ! python3 "${ROOT_DIR}/scripts/build-web.py" --verify; then
  fail "design-final.html 与 web/src 不一致：先手动 python3 scripts/build-web.py 重新生成并确认 diff，再重跑门禁（门禁不自动重生成掩盖漂移）"
fi
pass "scripts/build-web.py --verify 通过（design-final.html 与 web/src 一致）"

step "6/9 执行 UI 审计"
if [[ "${SKIP_UI_AUDIT}" == "true" ]]; then
  warn "已跳过 UI 审计（调用方已执行）"
else
  python3 "${ROOT_DIR}/scripts/impeccable-ui-audit.py"
  pass "scripts/impeccable-ui-audit.py 通过"
fi

step "7/9 执行 Rust Core 单元测试与 panic 守卫扫描"
if [[ "${SKIP_RUST_TEST}" == "true" ]]; then
  warn "已跳过 cargo test（CI 前置步骤已执行，仍执行 unwrap/expect 静态扫描）"
elif [[ "${HAS_CARGO}" == "true" ]]; then
  cargo test --locked --manifest-path "${RUST_DIR}/Cargo.toml"
else
  warn "未检测到 cargo，跳过 cargo test --locked（仍执行 unwrap/expect 静态扫描）"
fi
python3 - "${RUST_DIR}/src" <<'PY'
import pathlib, re, sys
src_dir = pathlib.Path(sys.argv[1]); violations = []; pat = re.compile(r'\.(unwrap|expect)\s*\(')
for rs in sorted(src_dir.rglob("*.rs")):
    in_cfg_test = False
    for idx, line in enumerate(rs.read_text(encoding="utf-8").splitlines(), 1):
        s = line.strip()
        if s.startswith("#[cfg(test)]"): in_cfg_test = True
        if in_cfg_test or s.startswith("//"): continue
        if pat.search(s): violations.append(f"{rs.relative_to(src_dir.parent)}:{idx}: {s}")
if violations:
    print("检测到 Rust 生产代码存在 unwrap()/expect():", file=sys.stderr)
    for v in violations: print("  ", v, file=sys.stderr)
    sys.exit(1)
print("Rust 生产代码 0 unwrap()/expect() 守卫通过")
PY
pass "Rust 守卫与测试步骤完成"

step "8/9 Java 编译检查（aapt2 真生成 R + javac bootclasspath）与桥登记表回归"
# J-10: no R stub. aapt2 compile+link produces the real R.java; javac runs
# with -bootclasspath <android.jar> -source/-target 8 (minSdk 24 bytecode).
# Missing javac/android.jar/aapt2 is an explicit failure unless the caller
# passed --skip-missing-tools.
python3 "${ROOT_DIR}/scripts/test-bridge-registry.py" || fail "桥登记表回归失败（J-03）"
python3 "${ROOT_DIR}/scripts/test-build-gates.py" || fail "构建门禁回归失败（J-11/J-12/J-14/J-15）"
ANDROID_JAR_CAND=""
for cand in "${ANDROID_JAR:-}" "${ANDROID_HOME:-}/platforms/android-36/android.jar" "${ANDROID_HOME:-}/platforms/android-34/android.jar" "${HOME:-}/sdk/android-sdk/platforms/android-36/android.jar" "${HOME:-}/sdk/android-sdk/platforms/android-34/android.jar" "/usr/local/lib/android/sdk/platforms/android-34/android.jar"; do
  if [[ -n "$cand" && -f "$cand" ]]; then ANDROID_JAR_CAND="$cand"; break; fi
done
AAPT2_CAND=""
for cand in "${AAPT2:-}" "${BUILD_TOOLS:-}/aapt2" "${ANDROID_HOME:-}/build-tools/36.0.0/aapt2" "${ANDROID_HOME:-}/build-tools/34.0.0/aapt2" "${HOME:-}/sdk/android-sdk/build-tools/36.0.0/aapt2" "${HOME:-}/sdk/android-sdk/build-tools/34.0.0/aapt2" "/usr/local/lib/android/sdk/build-tools/34.0.0/aapt2"; do
  if [[ -n "$cand" && -x "$cand" ]]; then AAPT2_CAND="$cand"; break; fi
done
if command -v javac >/dev/null 2>&1 && [[ -n "$ANDROID_JAR_CAND" && -n "$AAPT2_CAND" ]]; then
  JAVA_TMP="$(mktemp -d)"
  mkdir -p "$JAVA_TMP/gen" "$JAVA_TMP/classes" "$JAVA_TMP/assets"
  # aapt2 link needs the asset present; use a placeholder name only here
  # (real design-final.html freshness is gated in step 5 / build scripts).
  : > "$JAVA_TMP/assets/design-final.html"
  if ! "$AAPT2_CAND" compile --dir native-patch/res -o "$JAVA_TMP/res.zip" 2>"$JAVA_TMP/aapt2.log"; then
    cat "$JAVA_TMP/aapt2.log" >&2; rm -rf "$JAVA_TMP"; fail "aapt2 compile 失败"
  fi
  if ! "$AAPT2_CAND" link -I "$ANDROID_JAR_CAND" --manifest native-patch/AndroidManifest.xml \
        --java "$JAVA_TMP/gen" -A "$JAVA_TMP/assets" -o "$JAVA_TMP/unsigned.apk" \
        "$JAVA_TMP/res.zip" 2>>"$JAVA_TMP/aapt2.log"; then
    cat "$JAVA_TMP/aapt2.log" >&2; rm -rf "$JAVA_TMP"; fail "aapt2 link 失败"
  fi
  mapfile -t JAVA_FILES < <(find native-patch/src "$JAVA_TMP/gen" -name "*.java" | sort)
  if javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$ANDROID_JAR_CAND" \
        -d "$JAVA_TMP/classes" "${JAVA_FILES[@]}" 2>"$JAVA_TMP/javac.log"; then
    pass "aapt2 + javac 通过（${#JAVA_FILES[@]} 个 Java 文件含真 R.java，bootclasspath: $ANDROID_JAR_CAND）"
  else
    cat "$JAVA_TMP/javac.log" >&2
    rm -rf "$JAVA_TMP"
    fail "javac 编译检查失败"
  fi
  rm -rf "$JAVA_TMP"
elif [[ "${SKIP_MISSING_TOOLS}" == "true" ]]; then
  warn "未检测到 javac/android.jar/aapt2，跳过 Java 编译检查（--skip-missing-tools）"
else
  fail "缺少 javac、android.jar 或 aapt2（设 ANDROID_JAR/ANDROID_HOME/BUILD_TOOLS，或 --skip-missing-tools 明确跳过）"
fi
step "9/9 执行 JS 全套测试（web + scripts + 云函数，假检测全查接入门禁）"
if [[ "${HAS_NODE}" == "true" ]]; then
  LOG_TMP="$(mktemp -d)"
  trap 'rm -rf "$LOG_TMP"' EXIT
  (cd "${WEB_DIR}" && npm test --silent) || fail "web/test 全套失败"
  for t in scripts/test-bg-page-exec.mjs scripts/test-github-login.mjs scripts/test-j18-vpn-gate.mjs scripts/test-lizi-checkin.mjs scripts/test-residual-java.mjs; do
    node "$t" > "$LOG_TMP/test.log" 2>&1 || { cat "$LOG_TMP/test.log" >&2; fail "$t 失败"; }
    echo "  PASS $t"
  done
  (cd cloudbase/community-cloud && npm run check > "$LOG_TMP/cloud-chk.log" 2>&1) || { cat "$LOG_TMP/cloud-chk.log" >&2; fail "cloudbase/community-cloud check (_lib 同步/语法) 失败"; }
  echo "  PASS cloudbase/community-cloud npm run check"
  (cd cloudbase/community-cloud && node scripts/make-deploy-zips.js "$LOG_TMP/cb-zips" > "$LOG_TMP/cloud-zip.log" 2>&1) || { cat "$LOG_TMP/cloud-zip.log" >&2; fail "cloudbase/community-cloud deploy-zips 验收失败"; }
  echo "  PASS cloudbase/community-cloud deploy-zips (临时目录验收)"
  (cd cloudbase/community-cloud && npm test --silent > "$LOG_TMP/cloud.log" 2>&1) || { cat "$LOG_TMP/cloud.log" >&2; fail "cloudbase/community-cloud 测试失败"; }
  echo "  PASS cloudbase/community-cloud npm test"
  CHROME_BIN="${CHROME:-$(command -v chromium || command -v google-chrome || true)}"
  if [[ -n "${CHROME_BIN}" && -f "${ROOT_DIR}/scripts/test-login-autofill-real.mjs" ]]; then
    CHROME="${CHROME_BIN}" node "${ROOT_DIR}/scripts/test-login-autofill-real.mjs" > "$LOG_TMP/autofill.log" 2>&1 || { cat "$LOG_TMP/autofill.log" >&2; fail "真 Chrome 自动填入实测失败"; }
    echo "  PASS scripts/test-login-autofill-real.mjs (真 Chrome)"
  else
    warn "未检测到 Chromium/Chrome，跳过真 Chrome 自动填入实测（CI 安装浏览器后自动启用）"
  fi
  pass "JS 全套测试通过（web/test + scripts/test-*.mjs + 云函数全检）"
elif [[ "${SKIP_MISSING_TOOLS}" == "true" ]]; then
  warn "未检测到 node，跳过 JS 全套测试（--skip-missing-tools）"
else
  fail "缺少 node，JS 全套测试无法执行"
fi
echo -e "\n${GREEN}========================================${NC}"
echo -e "${GREEN}MirrorStation 发版前校验门禁全部通过！${NC}"
echo -e "${GREEN}========================================${NC}"
