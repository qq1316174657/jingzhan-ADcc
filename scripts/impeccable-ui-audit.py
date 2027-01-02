#!/usr/bin/env python3
"""
MirrorStation Deterministic UI & Engineering Audit Gate (Impeccable + Motion)
Zero third-party dependencies — runs locally and in GitHub Actions before APK build.
"""
import os
import re
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML_PATH = os.path.join(ROOT, "design-final.html")
COLORS_DAY = os.path.join(ROOT, "native-patch/res/values/colors.xml")
COLORS_NIGHT = os.path.join(ROOT, "native-patch/res/values-night/colors.xml")
MANIFEST_PATH = os.path.join(ROOT, "native-patch/AndroidManifest.xml")

errors = []
warnings = []

def check(cond, msg, fatal=True):
    if not cond:
        if fatal:
            errors.append(msg)
        else:
            warnings.append(msg)

if not os.path.isfile(HTML_PATH):
    # design-final.html is a build artifact (not in repo); generate it.
    import subprocess
    subprocess.check_call([sys.executable, os.path.join(ROOT, "scripts/build-web.py")])
with open(HTML_PATH, "r", encoding="utf-8") as f:
    html = f.read()

style_m = re.search(r"<style>(.*?)</style>", html, re.S)
css = style_m.group(1) if style_m else ""
body_m = re.search(r"</style>\s*</head>\s*<body>(.*?)<script>", html, re.S)
body = body_m.group(1) if body_m else ""
script_m = re.search(r"<script>\s*/\* ====(.*)</script>", html, re.S)
script = script_m.group(1) if script_m else ""

# 1. Context files
check(os.path.isfile(os.path.join(ROOT, "PRODUCT.md")), "Missing PRODUCT.md (Impeccable product constraints)")
check(os.path.isfile(os.path.join(ROOT, "DESIGN.md")), "Missing DESIGN.md (Impeccable design system)")

# 2. Offline-only & viewport accessibility
head = html[:style_m.start()] if style_m else html[:2000]
check("user-scalable=no" not in head, "P0 A11y: viewport must not lock zoom (user-scalable=no)")
check("maximum-scale=1.0" not in head, "P0 A11y: viewport must not lock zoom (maximum-scale=1.0)")
cdn_refs = re.findall(r'<(?:script|link)\b[^>]*(?:src|href)=["\']https?://[^"\']+["\']', head, re.I)
check(len(cdn_refs) == 0, f"P0 Offline: external CDN tags forbidden in design-final.html head: {cdn_refs}")

# 3. Contrast & anti-slop regressions
check("#e88900" not in css.lower(), "P1 Contrast: low-contrast hardcoded #e88900 found in CSS")
css_no_amber_tok = re.sub(r"--amber\s*:\s*#ff9f0a\b", "", css, flags=re.I)
check("#ff9f0a" not in css_no_amber_tok.lower(), "P1 Token: hardcoded #ff9f0a found in CSS (use var(--amber))")
check("--accent:" in css, "P1 Token: semantic --accent alias missing in CSS")

# 4. Hover rules must be guarded by (hover: hover)
unwrapped_hover = []
in_hover_media = False
brace_depth = 0
for idx, line in enumerate(css.splitlines(), 1):
    s = line.strip()
    if "@media" in s and "hover: hover" in s:
        in_hover_media = True
        brace_depth = s.count("{") - s.count("}")
        continue
    if in_hover_media:
        brace_depth += s.count("{") - s.count("}")
        if brace_depth <= 0:
            in_hover_media = False
        continue
    if ":hover" in s and not s.startswith("/*") and not s.startswith("*"):
        unwrapped_hover.append(f"L{idx}: {s[:80]}")
check(len(unwrapped_hover) == 0, f"P1 Touch UX: unwrapped :hover rules cause sticky hover on Android: {unwrapped_hover}")

# 5. Form accessibility: all visible text/url/password/number/search/time inputs & textareas must have aria-label
unlabeled = []
for m in re.finditer(r"<(input|textarea)\b[^>]*>", body):
    tag = m.group(0)
    if 'aria-label=' in tag or 'type="hidden"' in tag or 'display:none' in tag or 'type="checkbox"' in tag or 'type="radio"' in tag:
        continue
    id_m = re.search(r'id="([^"]+)"', tag)
    unlabeled.append(id_m.group(1) if id_m else tag[:40])
check(len(unlabeled) == 0, f"P1 A11y: {len(unlabeled)} form inputs missing aria-label: {unlabeled[:8]}")

# 6. Only folding and list reorder may use WAAPI. Retain drag geometry and layout checks.
check("var MirrorSpringFold" in script and "target.animate(frames" in script and "old.cancel()" in script,
      "P1 Motion: cancellable fold spring missing")
check("--ui-spring" in css and "mirrorPop" in css and "prefers-reduced-motion" in css,
      "P1 Motion: missing spring or accessibility policy")
check("bubblePauseAdd('batch')" in script and "scheduleBubbleWake" in script and "window.JZSpringBurst = spawnBurst" in script,
      "P1 Motion: missing gated background effects")
check(not any(x in script for x in ("runRollLoop(", "MirrorMotion.flipY", "function queueRoll(")),
      "P1 Motion: duplicate number or FLIP engine restored")
check("activeTab === 'tools' ? -50 : 0" not in script, "P0 Gesture Bug: legacy 2-tab edgeDrag formula (-50%) detected")
check(".md-tbl-wrap" in script, "P1 Gesture Bug: bindTabSwipe must guard .md-tbl-wrap horizontal scrolling")
check("void targetRow.offsetHeight" not in script and "void settledRow.offsetHeight" not in script,
      "P1 Reflow: drag sort FLIP still uses synchronous void offsetHeight")
check(len(re.findall(r"\bvoid\s+[A-Za-z0-9_$.]+\.offset(?:Width|Height)\b", script)) == 0,
      "P1 Reflow: synchronous void *.offsetWidth/offsetHeight forced reflow detected in JS")
css_nocomment = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
check("cubic-bezier(.4, 0, 1, 1)" not in css_nocomment and not re.search(r"\bease-in\b(?!-out)", css_nocomment),
      "P1 Motion (emilkowalski/skills): ease-in easing forbidden for UI transitions")
check(not re.search(r"transition\s*:[^;]*(?:\bwidth\b|\bfilter\b|\bbox-shadow\b)", css_nocomment),
      "P1 Motion GPU: non-GPU property (width/filter/box-shadow) animated in CSS transition")
# 6b. Layout-property transitions (height/grid-template-rows/padding*/margin*):
# existing stock is an explicit exception list reported as WARNING every run
# (not silently green); any occurrence beyond the baseline counts FAILS.
_LAYOUT_TRANSITION_BASELINE = {
    (".live-prog-bar", "grid-template-rows"): 2,
    (".live-prog-bar.show", "grid-template-rows"): 2,
    ("html:not(.fx-simple) .cm-share-drawer", "grid-template-rows"): 1,
    ("html:not(.fx-simple) .cm-share-drawer.open", "grid-template-rows"): 1,
    (".cm-share-fields", "grid-template-rows"): 1,
    ("#communityHost .cm-mine-row.cm-mine-leaving", "height"): 1,
    ("#communityHost .cm-mine-row.cm-mine-leaving", "padding-top"): 1,
    ("#communityHost .cm-mine-row.cm-mine-leaving", "padding-bottom"): 1,
    (".morph-leaving", "height"): 1,
    (".morph-leaving", "padding-top"): 1,
    (".morph-leaving", "padding-bottom"): 1,
    (".morph-leaving", "margin-top"): 1,
    (".morph-leaving", "margin-bottom"): 1,
}
_layout_props = r"(?:height|grid-template-rows|padding(?:-(?:top|bottom|left|right))?|margin(?:-(?:top|bottom|left|right))?)"
_layout_found = {}
for _rm in re.finditer(r"([^{}]+)\{([^{}]*)\}", css_nocomment):
    _sel = " ".join(_rm.group(1).split()).split(";")[-1].strip()
    for _dm in re.finditer(r"transition(?:-property)?\s*:\s*([^;]+);", _rm.group(2)):
        for _pm in re.finditer(r"(?<![\w-])(" + _layout_props + r")(?![\w-])", _dm.group(1)):
            _k = (_sel, _pm.group(1))
            _layout_found[_k] = _layout_found.get(_k, 0) + 1
for _k in sorted(_layout_found):
    _base = _LAYOUT_TRANSITION_BASELINE.get(_k, 0)
    if _layout_found[_k] > _base:
        check(False, f"P1 Motion Layout: transition animates layout property {_k[1]} in '{_k[0]}' "
                     f"({_layout_found[_k]}x, baseline {_base}x) — use transform/opacity or extend the audited exception list")
    else:
        warnings.append(f"Layout transition stock (audited exception, not GPU): '{_k[0]}' animates {_k[1]} x{_layout_found[_k]}")
for _k in sorted(_LAYOUT_TRANSITION_BASELINE):
    if _k not in _layout_found:
        warnings.append(f"Layout transition baseline stale (prune exception): '{_k[0]}' {_k[1]} no longer present")
check(not re.search(r"@keyframes[^{]*\{[^}]*filter\s*:", css_nocomment, re.S),
      "P1 Motion GPU: filter animated inside @keyframes")
check(len(re.findall(r"@supports\s*\(transition-timing-function:\s*linear\(0,\s*1\)\)", css_nocomment)) <= 1,
      "P1 CSS Cascade: duplicate @supports linear() spring override block detected")
check("0.6563rem" not in css_nocomment,
      "P1 Typography: sub-11px font-size (0.6563rem) violates DESIGN.md 0.6875rem floor")

# 7. Native/Web color & version alignment
def parse_colors(path):
    tree = ET.parse(path)
    return {el.attrib["name"]: el.text.strip().lower() for el in tree.getroot().findall("color")}

day_xml = parse_colors(COLORS_DAY)
night_xml = parse_colors(COLORS_NIGHT)
check(day_xml.get("w_accent") == "#0071e3", f"Native/Web color drift: day w_accent={day_xml.get('w_accent')} != #0071e3")
check(night_xml.get("w_accent") == "#0a84ff", f"Native/Web color drift: night w_accent={night_xml.get('w_accent')} != #0a84ff")
check(day_xml.get("w_dim") == "#4c5667", f"Native/Web color drift: day w_dim={day_xml.get('w_dim')} != #4c5667")
check(night_xml.get("w_dim") == "#98989d", f"Native/Web color drift: night w_dim={night_xml.get('w_dim')} != #98989d")

man_txt = open(MANIFEST_PATH, "r", encoding="utf-8").read()
vname_m = re.search(r'android:versionName="([^"]+)"', man_txt)
vcode_m = re.search(r'android:versionCode="(\d+)"', man_txt)
if vname_m and vcode_m:
    vname, vcode = vname_m.group(1), vcode_m.group(1)
    check(f"var APP_VERSION = 'v{vname}';" in script, f"Version mismatch: HTML APP_VERSION != v{vname}")
    check(f"var APP_VERSION_CODE = {vcode};" in script, f"Version mismatch: HTML APP_VERSION_CODE != {vcode}")

check("</html>" in html.strip()[-32:], "HTML integrity: missing closing </html>")

# 8. Permanent regression gate: VPN/Proxy connectivity test exemption MUST NOT be removed
wk_java = open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/WorkspaceKit.java"), "r", encoding="utf-8").read()
ns_java_p = os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/NetSafetyKit.java")
if os.path.isfile(ns_java_p):
    wk_java = wk_java + "\n" + open(ns_java_p, "r", encoding="utf-8").read()
ma_java = open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/MainActivity.java"), "r", encoding="utf-8").read()
hp_m = re.search(r"boolean hasEffectiveProxy\(Context ctx, URL u\)\s*\{(.*?)\n    \}", wk_java, re.S)
check(bool(hp_m and "TRANSPORT_VPN" in hp_m.group(1)),
      "P0 Proxy/VPN Connectivity: WorkspaceKit.hasEffectiveProxy MUST check TRANSPORT_VPN so Clash/V2Ray/Sing-box connectivity tests do not fail")
check("RustCoreBridge.httpFetch(" in ma_java and "isUserConfiguredStationUrl(MainActivity.this, curUrl)" in ma_java,
      "P0 Proxy/VPN Connectivity: MainActivity.fetchInternal MUST route through RustCoreBridge.httpFetch with user-configured station allowlist")
for _jf_chk in sorted(os.listdir(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview"))):
    if _jf_chk.endswith(".java"):
        _jt_chk = open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview", _jf_chk), "r", encoding="utf-8").read()
        check("HttpURLConnection" not in _jt_chk, f"P0 Pure-Rust Network Gate: leftover HttpURLConnection in {_jf_chk}")

# 9. Permanent regression gate: Anti-false-offline (WebView navigator.onLine MUST NOT veto native MuseBridge)
mk_java = open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java"), "r", encoding="utf-8").read()
ico_m = re.search(r"function isChatOfflineNow\(\)\s*\{(.*?)\n  \}", script, re.S)
check(bool(ico_m), "P0 Offline Gate: isChatOfflineNow() not found in design-final.html")
if ico_m:
    ico_body = re.sub(r"/\*.*?\*/", "", ico_m.group(1), flags=re.S)
    pos_bridge = ico_body.find("window.MuseBridge")
    pos_nav = ico_body.find("navigator.onLine")
    check(pos_bridge != -1 and (pos_nav == -1 or pos_bridge < pos_nav),
          "P0 Offline Gate: isChatOfflineNow() MUST check window.MuseBridge BEFORE navigator.onLine (never let stuck WebView navigator.onLine veto native online state)")
    check("b.isOnline" in ico_body and "b.netEnvSig" in ico_body,
          "P0 Offline Gate: isChatOfflineNow() MUST support both MuseBridge.isOnline() and MuseBridge.netEnvSig()")
check("public boolean isOnline()" in ma_java,
      "P0 Offline Gate: MainActivity.MuseBridge MUST expose @JavascriptInterface public boolean isOnline()")
check("setNetworkAvailable(" in ma_java,
      "P0 Offline Gate: MainActivity MUST sync WebView state via setNetworkAvailable(...)")
mk_java_nocmt = re.sub(r"//.*", "", re.sub(r"/\*.*?\*/", "", mk_java, flags=re.S))
dna_m = re.search(r"boolean isDeviceNetworkAvailable\(Context ctx\)\s*\{(.*?)\n    \}", mk_java_nocmt, re.S)
check(bool(dna_m and "getAllNetworks()" in dna_m.group(1)),
      "P0 Offline Gate: MirrorNativeKit.isDeviceNetworkAvailable MUST include getAllNetworks() handover fallback")
check("NET_CAPABILITY_VALIDATED" not in mk_java_nocmt,
      "P0 Offline Gate: MirrorNativeKit MUST NOT require NET_CAPABILITY_VALIDATED (breaks under Clash/VPN and China networks)")

# 10. Permanent v4.1.6 regression gates
if vname_m and vcode_m:
    vname, vcode = vname_m.group(1), vcode_m.group(1)
    check(f'o.put("versionName", "{vname}")' in mk_java, f"P1 Version Sync: MirrorNativeKit fallback versionName != {vname}")
    check(f'o.put("versionCode", {vcode})' in mk_java, f"P1 Version Sync: MirrorNativeKit fallback versionCode != {vcode}")
    cargo_txt = open(os.path.join(ROOT, "rust-core/Cargo.toml"), "r", encoding="utf-8").read()
    check(f'version = "{vname}"' in cargo_txt, f"P1 Version Sync: rust-core/Cargo.toml version != {vname}")
check(bool(re.search(r"public (?:void|boolean) oauthCookieClear\(", ma_java)) and "MuseBridge.oauthCookieClear" in script,
      "P0 OAuth Gate: MainActivity MUST expose oauthCookieClear and clearOAuthCookies() MUST call it")
check("webActPromoted[slot]" in ma_java and "dispatchTouchEvent(" in ma_java,
      "P0 Turnstile Touch Gate: promoted offscreen webAct WebView MUST pass through touches via dispatchTouchEvent")
check("syncToolsInPlace" not in script and "syncCkOverlay" not in script,
      "P0 Sync Gate: dead undefined helpers syncToolsInPlace/syncCkOverlay must not be referenced")
check("if (tip) tipMsg(tip, 3600, 'warn');" not in script,
      "P1 Toast Tone Gate: checkStationLoginStatus must not hardcode 'warn' for valid login status")
check("if (glyphHint === 'ok'" in script,
      "P1 Toast Tone Gate: tipMsg must prioritize explicit ✓/✔ success glyph over heuristic warn/err keywords")

# 11. Rust+Web architecture integrity gates
check(os.path.isfile(os.path.join(ROOT, "rust-core/Cargo.toml")), "P1 Rust+Web: missing rust-core/Cargo.toml")
check(os.path.isfile(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/RustCoreBridge.java")),
      "P1 Rust+Web: missing RustCoreBridge.java")
check(os.path.isfile(os.path.join(ROOT, "web/manifest.json")), "P1 Rust+Web: missing web/manifest.json")
check('android:extractNativeLibs="true"' in man_txt,
      "P0 Rust+Web: AndroidManifest.xml must set android:extractNativeLibs=\"true\" for zip-packed libmirror_core.so")
check(os.path.isfile(os.path.join(ROOT, "rust-core/src/webdav.rs")), "P1 Rust+Web Phase 2: missing rust-core/src/webdav.rs")
check(os.path.isfile(os.path.join(ROOT, "rust-core/src/zip_ops.rs")), "P1 Rust+Web Phase 2: missing rust-core/src/zip_ops.rs")
check(os.path.isfile(os.path.join(ROOT, "rust-core/src/search.rs")), "P1 Rust+Web Phase 3: missing rust-core/src/search.rs")
check(os.path.isfile(os.path.join(ROOT, "rust-core/src/protocol.rs")), "P1 Rust+Web Phase 3: missing rust-core/src/protocol.rs")
check(os.path.isfile(os.path.join(ROOT, "web/src/core/index.ts")), "P1 Rust+Web Phase 4: missing web/src/core/index.ts")
check("MuseBridge.rustBuildClientHeadersEx" in script, "P1 Rust+Web Phase 4: frontend must wire buildClientIdentityHeaders to Rust")
check("MuseBridge.rustParseModelsCatalog" in script, "P1 Rust+Web Phase 4: frontend must wire fetchModels to Rust")
check("MuseBridge.rustParseStationSnapshot" in script, "P1 Rust+Web Phase 5: frontend must wire station snapshot parsing to Rust")
cargo_toml = open(os.path.join(ROOT, "rust-core/Cargo.toml"), "r", encoding="utf-8").read()
check('panic = "abort"' not in cargo_toml and 'panic = "unwind"' in cargo_toml,
      'P0 Rust Panic Safety: Cargo.toml MUST use panic = "unwind" so JNI catch_unwind prevents app aborts')
rcb_path = os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/RustCoreBridge.java")
jni_path = os.path.join(ROOT, "rust-core/src/jni_bridge.rs")
if os.path.isfile(rcb_path) and os.path.isfile(jni_path):
    rcb_txt = open(rcb_path, "r", encoding="utf-8").read()
    jni_txt = open(jni_path, "r", encoding="utf-8").read()
    check("catch_unwind(" in jni_txt and "jni_guard_str(" in jni_txt,
          "P0 Rust Panic Safety: jni_bridge.rs MUST guard JNI exports with catch_unwind")
    j_nats = set(re.findall(r"private static native [A-Za-z0-9_<>]+\s+([A-Za-z0-9_]+)\s*\(", rcb_txt))
    r_exps = set(re.findall(r'pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_([A-Za-z0-9_]+)\s*\(', jni_txt))
    check(j_nats == r_exps and len(j_nats) >= 36,
          f"P0 Rust+Web JNI Contract: RustCoreBridge ({len(j_nats)}) != jni_bridge.rs ({len(r_exps)})")
rs_dir = os.path.join(ROOT, "rust-core/src")
rs_test_cnt = 0
rs_prod_panics = []
for rf in sorted(os.listdir(rs_dir)):
    if not rf.endswith(".rs"):
        continue
    rtxt = open(os.path.join(rs_dir, rf), "r", encoding="utf-8").read()
    rs_test_cnt += rtxt.count("#[test]")
    prod_part = rtxt.split("#[cfg(test)]", 1)[0]
    for lno, rline in enumerate(prod_part.splitlines(), 1):
        if ".unwrap()" in rline or ".expect(" in rline:
            rs_prod_panics.append(f"{rf}:L{lno}")
check(len(rs_prod_panics) == 0, f"P0 Rust Panic Safety: production unwrap/expect forbidden: {rs_prod_panics}")
check(rs_test_cnt >= 25, f"P0 Rust Tests: expected >=25 #[test] cases, found {rs_test_cnt}")
check(os.path.isfile(os.path.join(ROOT, "rust-core/src/bg_engine.rs")), "P1 Rust+Web Phase 7: missing rust-core/src/bg_engine.rs")
check(os.path.isfile(os.path.join(ROOT, "web/src/core/db.ts")), "P1 Web TS Phase 7: missing web/src/core/db.ts")

# 12. Phase 6 security, wiring & regression permanent gates
check(os.path.isfile(os.path.join(ROOT, ".gitignore")), "P0 Repo Hygiene: missing .gitignore")
check(os.path.isfile(os.path.join(ROOT, "web/src/modules/00-rust-core-runtime.js")),
      "P1 Rust+Web Phase 6: missing 00-rust-core-runtime.js in web/src/modules")
check("_chatImgRegistry" not in script, "P0 Chat Bug: undefined _chatImgRegistry must not be referenced (use _chatImgBuf)")
check("MuseBridge.rustParseCheckinResponse" in script, "P1 Rust+Web Phase 6: frontend must wire checkin_parser to Rust")
check("MuseBridge.invokeRust" in script, "P1 Rust+Web Phase 6: frontend runtime must wire unified invokeRust RPC")
http_rs = open(os.path.join(ROOT, "rust-core/src/http.rs"), "r", encoding="utf-8").read()
check("struct SafeDnsResolver" in http_rs, "P0 Rust SSRF Gate: http.rs MUST use SafeDnsResolver for post-DNS IP validation")
check("html.dark[data-palette=\"viridian\"]" in css and "--bg: #04100E" in css,
      "P1 Dark Theme Gate: html.dark[data-palette=viridian] MUST override --bg to prevent white-on-white")
db_helper_p = os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java")
check(os.path.isfile(db_helper_p), "P1 SQLite Gate: missing MirrorDbHelper.java")
if os.path.isfile(db_helper_p):
    dbh = open(db_helper_p, "r", encoding="utf-8").read()
    check("enableWriteAheadLogging()" in dbh and "setForeignKeyConstraintsEnabled(true)" in dbh,
          "P1 SQLite Gate: MirrorDbHelper MUST enable WAL + Foreign Keys")
    check("MuseBridge.dbInvokeSync" in script and "MuseBridge.dbInvokeAsync" in script,
          "P1 SQLite Gate: frontend must wire semantic dbInvokeSync/dbInvokeAsync")
    check("handlePutDraft(" in dbh and "listAllWorkspaceArchivesForMigration(" in dbh,
          "P1 SQLite Gate: MirrorDbHelper MUST support draft writes & native workspace archive migration")
    check("installKvAutoWriteThrough()" in script and "MirrorDb.syncAfterRestore" in script and "MirrorDb.checkpointAsync" in script,
          "P1 SQLite Gate: frontend MUST wire KV write-through, backup restore sync & checkpoint")
    check("dbExecPool.shutdown()" in open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/MainActivity.java"), "r", encoding="utf-8").read(),
          "P1 SQLite Gate: MainActivity MUST checkpoint & shutdown dbExecPool on destroy")
    for fam_ck in ("'newapi'", "'sub2'", "'voapi'", "'veloera'"):
        check(f"parseCheckinResponse({fam_ck}" in script,
              f"P1 Rust Checkin Gate: 04-checkin-engine.js must wire {fam_ck} to Rust parseCheckinResponse")
    check("id=\"gatewayView\"" in body and "id=\"navGateway\"" in body and "id=\"gwQuickChatOverlay\"" in body,
          "P1 Architecture Gate: 3-Tab gatewayView, navGateway & lightweight gwQuickChatOverlay wired")
    check("sqliteEngineRow" not in body,
          "P1 Clean UI Gate: #sqliteEngineRow must be hidden/removed from #dataAdvSheet")
    check("backupExportCbs" not in script,
          "P0 JS Bug Gate: undefined backupExportCbs must not be referenced")
    check("applyBackgroundUpdates(" in mk_java and "bgBuildWidgetSnapshot(" in mk_java and "bgSyncAccountViaRust(" in mk_java,
          "P1 Rust+SQLite Phase 8: MirrorNativeKit must wire Rust bg_engine widget snapshot, bgSyncAccountViaRust & SQLite background writes")
    check("handleExportEncryptedDb(" in dbh and "handleRestoreEncryptedDb(" in dbh and "loadStationsMetaForBg(" in dbh,
          "P1 SQLite Phase 8: MirrorDbHelper MUST support pure sqlite_only mode, encrypted full-DB & bg meta read")
    check('sMode = "sqlite_only"' in dbh and "autoPurgeLegacyShadowsIfSafe(" in script,
          "P1 Pure SQLite Gate: SQLite must default to sqlite_only and auto-purge verified legacy shadow keys")
    check(os.path.isfile(os.path.join(ROOT, "web/src/core/runtime.ts")),
          "P1 Web TS Phase 8: missing web/src/core/runtime.ts")

if warnings:
    print("UI AUDIT WARNINGS:")
    for w in warnings:
        print("  [WARN]", w)

if errors:
    print("UI AUDIT FAILED:")
    for e in errors:
        print("  [FAIL]", e)
    sys.exit(1)

print("UI AUDIT PASSED (Impeccable + Motion + Native Token Sync + A11y: 0 errors)")
