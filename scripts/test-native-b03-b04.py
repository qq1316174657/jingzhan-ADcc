#!/usr/bin/env python3
"""Regressions for B03 (isolated account Profile cookie snapshot) and
B04 (Modern CI / Gradle release signing path & fail-fast verification)."""
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
fails = []


def check(name, cond):
    if not cond:
        fails.append(name)


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


# ----------------------------------------------------------------------
# B03: Isolated Profile cookie snapshot (static + JVM dynamic if javac exists)
# ----------------------------------------------------------------------
main_java = read("native-patch/src/com/adcc/relaypreview/MainActivity.java")
start = main_java.index("    static boolean saveOriginCookieSnapshotChecked(")
end = main_java.index("\n    /* v4.0.87: OAuth", start)
method = main_java[start:end]

check("B03 uses profileCm exclusively when non-null",
      "CookieManager cm = profileCm != null ? profileCm : CookieManager.getInstance();" in method)
check("B03 no default+profile union merge",
      "profileCm.getCookie(" not in method)

pstart = main_java.index("    private static String acctCookieKey(")
pend = main_java.index("\n    // J-30: cookie attribute", pstart)
helpers = main_java[pstart:pend]

jvm_verified = False
if shutil.which("javac") and shutil.which("java"):
    prefix = """
import java.util.*;
import org.json.*;
public class SnapshotRegressionHarness {
    static final int MODE_PRIVATE = 0;
    static final String ACCT_COOKIE_PREFS = "synthetic-test-prefs";
    static CookieManager activeProfile = new CookieManager();
    static CookieManager resolveAccountProfileCookieManager(String key, boolean create) { return activeProfile; }
    static long originSessionGeneration(String origin) { return 0L; }
    static JSONObject loadCookieAttrs(Context c, SharedPreferences p, String o, String a) { return new JSONObject(); }
    static class Context {
        final SharedPreferences prefs = new SharedPreferences();
        Context getApplicationContext() { return this; }
        SharedPreferences getSharedPreferences(String n, int m) { return prefs; }
    }
    static class SharedPreferences {
        final Map<String, String> data = new HashMap<>();
        String getString(String k, String d) { return data.containsKey(k) ? data.get(k) : d; }
        Editor edit() { return new Editor(); }
        class Editor {
            final Map<String, String> pending = new HashMap<>();
            Editor remove(String k) { pending.put(k, null); return this; }
            Editor putString(String k, String v) { pending.put(k, v); return this; }
            boolean commit() {
                for (Map.Entry<String, String> e : pending.entrySet()) {
                    if (e.getValue() == null) data.remove(e.getKey());
                    else data.put(e.getKey(), e.getValue());
                }
                return true;
            }
        }
    }
    static class CookieManager {
        static final CookieManager DEFAULT = new CookieManager();
        String syntheticCookies = "";
        static CookieManager getInstance() { return DEFAULT; }
        void flush() {}
        String getCookie(String u) { return syntheticCookies; }
    }
    static class MirrorNativeKit {
        static final Object COOKIE_VAULT_LOCK = new Object();
        static boolean isValidAcctKey(String k) { return k != null && !k.isEmpty(); }
        static String originOfUrl(String u) { return u; }
        static String encryptPrefValue(Context c, String v) { return v; }
    }
"""
    suffix = """
    public static void main(String[] args) {
        String origin = "https://station.example.test", acct = "synthetic-account";
        Context c = new Context();
        c.prefs.data.put(activeOriginAcctKey(origin), acct);
        CookieManager.DEFAULT.syntheticCookies = "session=DEFAULT_OLD; refresh_token=DEFAULT_REMOVED_REFRESH";

        // Case 1: Profile deleted refresh_token and updated session -> snapshot must NOT re-import refresh_token
        activeProfile.syntheticCookies = "session=PROFILE_NEW";
        if (!saveOriginCookieSnapshotChecked(c, origin, acct, -1)) {
            throw new AssertionError("B03 profile save unexpectedly returned false");
        }
        String saved = c.prefs.data.get(acctCookieKey(origin, acct));
        if (saved == null || !saved.contains("session=PROFILE_NEW")) {
            throw new AssertionError("B03 profile session missing: " + saved);
        }
        if (saved.contains("refresh_token") || saved.contains("DEFAULT_REMOVED_REFRESH") || saved.contains("DEFAULT_OLD")) {
            throw new AssertionError("B03 leaked default container cookie into profile snapshot: " + saved);
        }

        // Case 2: Profile completely empty -> must return false and preserve previous snapshot
        activeProfile.syntheticCookies = "";
        if (saveOriginCookieSnapshotChecked(c, origin, acct, -1)) {
            throw new AssertionError("B03 empty profile save should return false");
        }
        String afterEmpty = c.prefs.data.get(acctCookieKey(origin, acct));
        if (!saved.equals(afterEmpty)) {
            throw new AssertionError("B03 empty profile overwrote snapshot with default container: " + afterEmpty);
        }

        // Case 3: No profile (legacy fallback) -> reads default container normally
        activeProfile = null;
        if (!saveOriginCookieSnapshotChecked(c, origin, acct, -1)) {
            throw new AssertionError("B03 legacy default fallback save failed");
        }
        String fallbackSaved = c.prefs.data.get(acctCookieKey(origin, acct));
        if (fallbackSaved == null || !fallbackSaved.contains("session=DEFAULT_OLD")) {
            throw new AssertionError("B03 legacy fallback did not read default container: " + fallbackSaved);
        }
        System.out.println("JVM B03 PASS: isolated profile, empty profile, and legacy fallback verified");
    }
}
"""
    stub = """package org.json;
import java.util.*;
public class JSONObject {
    final Map<String, Object> map = new LinkedHashMap<>();
    public JSONObject put(String k, Object v) { map.put(k, v); return this; }
    public JSONObject optJSONObject(String k) { Object v = map.get(k); return v instanceof JSONObject ? (JSONObject) v : null; }
    public boolean optBoolean(String k, boolean d) { Object v = map.get(k); return v instanceof Boolean ? (Boolean) v : d; }
    public int length() { return map.size(); }
    public String toString() { return map.toString(); }
}
"""
    with tempfile.TemporaryDirectory() as td:
        tdir = pathlib.Path(td)
        (tdir / "org/json").mkdir(parents=True)
        (tdir / "org/json/JSONObject.java").write_text(stub, encoding="utf-8")
        (tdir / "SnapshotRegressionHarness.java").write_text(prefix + helpers + "\n" + method + suffix, encoding="utf-8")
        r_c = subprocess.run(
            ["javac", "-encoding", "UTF-8", "-d", str(tdir),
             str(tdir / "org/json/JSONObject.java"), str(tdir / "SnapshotRegressionHarness.java")],
            capture_output=True, text=True, timeout=30
        )
        check("B03 JVM compile", r_c.returncode == 0)
        if r_c.returncode == 0:
            r_r = subprocess.run(["java", "-cp", str(tdir), "SnapshotRegressionHarness"],
                                 capture_output=True, text=True, timeout=30)
            check("B03 JVM runtime assertions", r_r.returncode == 0)
            if r_r.returncode == 0:
                jvm_verified = True
            else:
                print(r_r.stdout + r_r.stderr, file=sys.stderr)
        else:
            print(r_c.stdout + r_c.stderr, file=sys.stderr)

# ----------------------------------------------------------------------
# B04: Modern CI signing path & Gradle fail-fast contract
# ----------------------------------------------------------------------
workflow = read(".github/workflows/build-modern-apk.yml")
gradle = read("app/build.gradle.kts")

check("B04 workflow uses absolute github.workspace KEYSTORE_PATH",
      "KEYSTORE_PATH: ${{ github.workspace }}/signing/release.keystore" in workflow)
check("B04 workflow no relative signing/release.keystore env",
      "KEYSTORE_PATH: signing/release.keystore" not in workflow)
check("B04 workflow rejects unsigned release APK",
      "grep -q 'unsigned'" in workflow)
check("B04 workflow verifies release APK with apksigner",
      "apksigner" in workflow and "verify --print-certs" in workflow)
check("B04 workflow cleans up signing directory",
      "rm -rf signing" in workflow)

check("B04 gradle supports absolute + rootProject.file fallback",
      "direct.isAbsolute" in gradle and "rootProject.file(envKsPath)" in gradle)
check("B04 gradle fails fast on release build without keystore",
      "GradleException" in gradle and "releaseTaskRequested" in gradle)

if fails:
    print("FAIL native B03/B04 regressions:", file=sys.stderr)
    for f in fails:
        print("  -", f, file=sys.stderr)
    sys.exit(1)

mode = "static+JVM" if jvm_verified else "static (javac not installed)"
print(f"OK native B03/B04 regressions [{mode}]: isolated profile snapshot + CI/Gradle signing gates verified")
