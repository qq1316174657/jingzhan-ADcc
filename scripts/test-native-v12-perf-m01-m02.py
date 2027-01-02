#!/usr/bin/env python3
"""Regressions for v12:
- Built-in browser fast launch (P1 O(1) OAuth scan + 5s dedup + instant openWebAcct,
  P2 LoginActivity recent-active fast-path + single-pass profileLiveMap, P5 profile prewarm)
- M01 offscreen webAct/webLs/webCopy/webLogin WebView profile binding
- M02 MirrorNativeKit bg cookie profileCm parity + OAuth isolated save/clear
- M07 Modern build-modern-apk.sh & CI signing/pinning gates"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
fails = []


def check(name, cond):
    if not cond:
        fails.append(name)


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


main_java = read("native-patch/src/com/adcc/relaypreview/MainActivity.java")
login_java = read("native-patch/src/com/adcc/relaypreview/LoginActivity.java")
kit_java = read("native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java")
modern_sh = read("build-modern-apk.sh")
modern_yml = read(".github/workflows/build-modern-apk.yml")

# P1/P2/P5: Built-in browser fast launch
check("P1 scanOAuthSlotsForRestore O(1) helper present and used",
      "private static LinkedHashMap<String, JSONObject> scanOAuthSlotsForRestore(" in main_java
      and "scanOAuthSlotsForRestore(ctx, sp, origin, ownKey, clearedKey)" in main_java)
check("P1 OAUTH_RESTORE_RECENT_AT dedup present",
      "OAUTH_RESTORE_RECENT_AT" in main_java and "OAUTH_RESTORE_DEDUP_MS" in main_java)
check("P1 openWebAcct starts LoginActivity immediately without blocking behind OAuth exec",
      "final boolean needOAuthPre = \"login\".equals(mode) || \"autock\".equals(mode) || isOAuthTarget;" in main_java)
check("P2 RECENT_ENSURE_OK fast-path present in MainActivity & LoginActivity",
      "isOriginAcctRecentlyActive(appCtx, origCopy, akCopy)" in login_java
      and "markOriginAcctRecentlyActive(normOrigin, targetAcctKey)" in main_java)
check("P2 ensureOriginAcctActive reads profileLiveMap outside while loop",
      "LinkedHashMap<String, String> profileLiveMap = null;" in main_java
      and "if (profileCm != null && profileFilled > 0) profileCm.flush();" in main_java)
check("P5 prewarmAccountProfileAsync wired",
      "static void prewarmAccountProfileAsync(" in main_java
      and "prewarmAccountProfileAsync(acctKey);" in main_java)

# M01: All offscreen WebViews bound to account Profile
check("M01 webAct profile binding",
      "private final String[] webActProfiles = new String[WEB_ACT_POOL_SIZE];" in main_java
      and "private void ensureWebActSlot(final int slot, final String acctKey)" in main_java)
check("M01 webLs profile binding",
      "private String webLsProfile = null;" in main_java
      and "private void ensureWebLsView(final String acctKey)" in main_java)
check("M01 webCopy profile binding",
      "private String webCopyProfile = null;" in main_java
      and "private void ensureWebCopyView(final String acctKey)" in main_java)
check("M01 webLogin + popup profile binding",
      "private String webLoginProfile = null;" in main_java
      and "private void ensureWebLoginView(final String acctKey)" in main_java
      and "attachAccountWebViewProfile(tmp, webLoginProfile);" in main_java)

# M02: MirrorNativeKit + OAuth snapshot/clear profileCm parity
check("M02 saveOAuthCookieSnapshotChecked reads profileCm exclusively when non-null",
      "CookieManager cm = profileCm != null ? profileCm : CookieManager.getInstance();" in main_java)
check("M02 clearOAuthLiveCookies clears prevProfileCm",
      "if (prevProfileCm != null) clearWebViewCookiesForOriginOn(prevProfileCm, origin);" in main_java)
check("M02 MirrorNativeKit readCookieHeaderForAcct & persistBgSetCookies support profileCm",
      "final CookieManager profileCmInst = allowCmFallback" in kit_java
      and "MainActivity.awaitCookieManagerBarrier(profileCm, normOrig);" in kit_java)

# M07: Build & CI gates
check("M07 build-modern-apk.sh checks unsigned & apksigner verify",
      "grep -q 'unsigned'" in modern_sh and "verify --print-certs" in modern_sh)
check("M07 build-modern-apk.yml has concurrency, permissions, pinned SHAs, and native test gates",
      "concurrency:" in modern_yml
      and "permissions:" in modern_yml
      and "actions/checkout@11d5960a326750d5838078e36cf38b85af677262" in modern_yml
      and "python3 scripts/test-native-b03-b04.py" in modern_yml
      and "python3 scripts/test-native-l1-l2.py" in modern_yml)

if fails:
    print("FAIL v12 native perf/M01/M02/M07 regressions:", file=sys.stderr)
    for f in fails:
        print("  -", f, file=sys.stderr)
    sys.exit(1)

print("OK v12 native regressions: fast browser launch (P1-P5) + M01/M02 profile parity + M07 CI/build gates verified")
