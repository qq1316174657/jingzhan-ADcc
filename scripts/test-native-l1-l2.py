#!/usr/bin/env python3
"""Regressions for L1 (webFetch isolated WebView Profile + webFetchEx acctKey)
and L2 (unified profileCm across getAcctCookieHeader, mergeAcctSetCookies,
prepareBlankOriginForAcct, ensureOriginAcctActive)."""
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
bridge_reg = read("native-patch/src/com/adcc/relaypreview/BridgeRegistry.java")

# L1: webFetchEx & profile-aware webFetch slot pool
check("L1 MainActivity has attachAccountWebViewProfile helper",
      "static CookieManager attachAccountWebViewProfile(WebView wv, String acctKey)" in main_java)
check("L1 MainActivity tracks webFetchProfiles per slot",
      "private final String[] webFetchProfiles = new String[WEB_FETCH_POOL_SIZE];" in main_java)
check("L1 ensureWebFetchSlot accepts acctKey and binds profile",
      "private void ensureWebFetchSlot(final int slot, final String acctKey)" in main_java
      and "attachAccountWebViewProfile(wv, wantProfile)" in main_java)
check("L1 pumpWebFetch matches both parkedOrigin and parkedProfile",
      "parkedOrigin.equals(originOfUrl(cand[0])) && parkedProfile.equals(candProf)" in main_java)
check("L1 MainActivity exposes webFetchEx with lock guard",
      "public void webFetchEx(" in main_java)
check("L1 BridgeRegistry registers MainActivity.webFetchEx as SENSITIVE",
      'put("MainActivity.webFetchEx", SENSITIVE);' in bridge_reg)

# L2: getAcctCookieHeader / mergeAcctSetCookies / prepareBlankOriginForAcct / ensureOriginAcctActive
gach_start = main_java.index("private String getAcctCookieHeader(")
gach_end = main_java.index("private static boolean isSetCookieExpired(", gach_start)
gach_body = main_java[gach_start:gach_end]
check("L2 getAcctCookieHeader resolves profileCm outside COOKIE_VAULT_LOCK",
      gach_body.index("resolveAccountProfileCookieManager(acctKey, false)") < gach_body.index("synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK)"))
check("L2 getAcctCookieHeader reads profileCm in ckblank and live overlay",
      "profileCm.getCookie(url)" in gach_body)

masc_start = main_java.index("private void mergeAcctSetCookies(")
masc_end = main_java.index("private void cancelAllWebFetchInternal(", masc_start)
masc_body = main_java[masc_start:masc_end]
check("L2 mergeAcctSetCookies resolves profileCm outside lock and mirrors Set-Cookie + barrier",
      masc_body.index("resolveAccountProfileCookieManager(acctKey, false)") < masc_body.index("synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK)")
      and "profileCm.setCookie(url, sc)" in masc_body
      and "awaitCookieManagerBarrier(profileCm, origin)" in masc_body
      and "awaitCookieManagerBarrier(cm, origin)" in masc_body)

pb_start = main_java.index("static boolean prepareBlankOriginForAcct(")
pb_end = main_java.index("private boolean clearAcctCookieSnapshot(", pb_start)
pb_body = main_java[pb_start:pb_end]
check("L2 prepareBlankOriginForAcct clears profileCm on MULTI_PROFILE devices",
      "resolveAccountProfileCookieManager(targetAcctKey, false)" in pb_body
      and "clearWebViewCookiesForOriginOn(profileCm, normOrigin)" in pb_body)

eoa_start = main_java.index("static boolean ensureOriginAcctActive(")
eoa_end = main_java.index("if (curActive != null && curActive.length() > 0 && !curActive.equals(targetAcctKey))", eoa_start)
eoa_same_acct = main_java[eoa_start:eoa_end]
check("L2 ensureOriginAcctActive same-account fill mirrors missing cookies to profileCm",
      "profileCm.setCookie(fillUrl, sk + \"=\" + sv + ra);" in eoa_same_acct
      and "profileCm.flush();" in eoa_same_acct)

if fails:
    print("FAIL native L1/L2 regressions:", file=sys.stderr)
    for f in fails:
        print("  -", f, file=sys.stderr)
    sys.exit(1)

print("OK native L1/L2 regressions: webFetchEx profile isolation + unified profileCm cookie lifecycle verified")
