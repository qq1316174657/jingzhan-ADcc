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

with open(HTML_PATH, "r", encoding="utf-8") as f:
    html = f.read()

style_m = re.search(r"<style>(.*?)</style>", html, re.S)
css = style_m.group(1) if style_m else ""
body_m = re.search(r"</style>\s*</head>\s*<body>(.*?)<!-- MIRROR_MOTION_CORE -->", html, re.S)
if not body_m:
    body_m = re.search(r"</style>\s*</head>\s*<body>(.*?)<script>", html, re.S)
body = body_m.group(1) if body_m else ""
script_m = re.search(r"<script>\s*/\* ====(.*)</script>", html, re.S)
script = script_m.group(1) if script_m else ""

# 1. Context files
check(os.path.isfile(os.path.join(ROOT, "PRODUCT.md")), "Missing PRODUCT.md (Impeccable product constraints)")
check(os.path.isfile(os.path.join(ROOT, "DESIGN.md")), "Missing DESIGN.md (Impeccable design system)")
check(os.path.isfile(os.path.join(ROOT, "scripts/motion-entry.js")), "Missing scripts/motion-entry.js")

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

# 6. MirrorMotion engine, zero forced reflow in FLIP/stagger & 3-tab edgeDrag geometry integrity
check("var MirrorMotion" in script, "P1 Motion: MirrorMotion physics spring engine missing")
check("<!-- MIRROR_MOTION_CORE -->" in html, "P1 Motion: MIRROR_MOTION_CORE inline slot missing")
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
check(day_xml.get("w_dim") == "#515154", f"Native/Web color drift: day w_dim={day_xml.get('w_dim')} != #515154")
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
ma_java = open(os.path.join(ROOT, "native-patch/src/com/adcc/relaypreview/MainActivity.java"), "r", encoding="utf-8").read()
hp_m = re.search(r"boolean hasEffectiveProxy\(Context ctx, URL u\)\s*\{(.*?)\n    \}", wk_java, re.S)
check(bool(hp_m and "TRANSPORT_VPN" in hp_m.group(1)),
      "P0 Proxy/VPN Connectivity: WorkspaceKit.hasEffectiveProxy MUST check TRANSPORT_VPN so Clash/V2Ray/Sing-box connectivity tests do not fail")
check("openHttpConnectionWithPolicy(MainActivity.this, curUrl" in ma_java,
      "P0 Proxy/VPN Connectivity: MainActivity.fetchInternal MUST use openHttpConnectionWithPolicy with user-configured station allowlist")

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
    check(f"MirrorStation/{vname}" in mk_java, f"P1 Version Sync: MirrorNativeKit User-Agent != MirrorStation/{vname}")
check("public void oauthCookieClear(" in ma_java and "MuseBridge.oauthCookieClear" in script,
      "P0 OAuth Gate: MainActivity MUST expose oauthCookieClear and clearOAuthCookies() MUST call it")
check("webActPromoted[slot]" in ma_java and "dispatchTouchEvent(" in ma_java,
      "P0 Turnstile Touch Gate: promoted offscreen webAct WebView MUST pass through touches via dispatchTouchEvent")
check("syncToolsInPlace" not in script and "syncCkOverlay" not in script,
      "P0 Sync Gate: dead undefined helpers syncToolsInPlace/syncCkOverlay must not be referenced")
check("if (tip) tipMsg(tip, 3600, 'warn');" not in script,
      "P1 Toast Tone Gate: checkStationLoginStatus must not hardcode 'warn' for valid login status")
check("if (glyphHint === 'ok'" in script,
      "P1 Toast Tone Gate: tipMsg must prioritize explicit ✓/✔ success glyph over heuristic warn/err keywords")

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
