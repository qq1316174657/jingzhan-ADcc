#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
RUST_DIR="${ROOT_DIR}/rust-core"
EXPECT_VERSION=""
STRICT_VERSION="false"
SKIP_MISSING_TOOLS="false"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --expect-version) EXPECT_VERSION="${2:-}"; STRICT_VERSION="true"; shift 2 ;;
    --strict-version) STRICT_VERSION="true"; shift ;;
    --skip-missing-tools) SKIP_MISSING_TOOLS="true"; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
pass() { echo -e "${GREEN}[PASS]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
fail() { echo -e "${RED}[FAIL]${NC} $1" >&2; exit 1; }
step() { echo -e "\n${BLUE}==> $1${NC}"; }
cd "${ROOT_DIR}"

step "1/7 检查本地工具链"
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

step "2/7 校验 web/manifest.json 与全部 JS 模块语法"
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
    print(f"已验证 {len(manifest['styles'])} 个 CSS 与 {len(manifest['modules'])} 个 JS 模块（node --check 0 错误）")
else:
    print(f"已验证 {len(manifest['styles'])} 个 CSS 与 {len(manifest['modules'])} 个 JS 模块文件存在（未安装 node，跳过 --check）")
PY
pass "manifest 与模块校验完成"

step "3/7 检查多端版本号一致性"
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
}
for k, v in versions.items(): print(f"  {k}: {v}")
vals = set(versions.values())
mismatch = len(vals) > 1 or ("" in vals) or (bool(expect_ver) and any(v != expect_ver for v in versions.values()))
if mismatch:
    msg = f"版本号不一致（期望: {expect_ver or '全部一致'}）"
    if strict: print(f"ERROR: {msg}", file=sys.stderr); sys.exit(1)
    else: print(f"WARN: {msg}")
PY
pass "版本号检查完成"

step "4/7 执行 TypeScript 严格类型检查与 core 构建"
if [[ "${HAS_NPM}" == "true" ]]; then
  (cd "${WEB_DIR}"; if [[ ! -d node_modules ]]; then if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi; fi; npm run typecheck; npm run build:core)
  pass "tsc --noEmit 与 vite build --mode core 通过"
else
  warn "未检测到 npm，跳过 TS 严格类型检查"
fi

step "5/7 校验 design-final.html 与 web/src 同步状态"
python3 "${ROOT_DIR}/scripts/build-web.py" --verify
pass "scripts/build-web.py --verify 通过"

step "6/7 执行 UI 审计"
python3 "${ROOT_DIR}/scripts/impeccable-ui-audit.py"
pass "scripts/impeccable-ui-audit.py 通过"

step "7/7 执行 Rust Core 单元测试与 panic 守卫扫描"
if [[ "${HAS_CARGO}" == "true" ]]; then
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
echo -e "\n${GREEN}========================================${NC}"
echo -e "${GREEN}MirrorStation 发版前校验门禁全部通过！${NC}"
echo -e "${GREEN}========================================${NC}"
