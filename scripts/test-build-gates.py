#!/usr/bin/env python3
"""Build-gate regressions: J-11 stamp, J-12 ABI packing, J-14 action pins,
J-15 version correspondence + bump missing-file, J-42 exact keep list."""
import pathlib
import re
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


# J-11: stamp verify rejects missing / stale / swapped .so, accepts fresh.
with tempfile.TemporaryDirectory() as td:
    jni = pathlib.Path(td) / "jniLibs"
    (jni / "arm64-v8a").mkdir(parents=True)
    (jni / "arm64-v8a/libmirror_core.so").write_bytes(b"fake-so-v1")
    ver = re.search(r"^version\s*=\s*\"([^\"]+)\"",
                    read("rust-core/Cargo.toml"), re.M).group(1)
    def stamp(mode):
        return subprocess.run(
            [sys.executable, str(ROOT / "scripts/rust-stamp.py"), mode,
             str(jni), ver, "24", "arm64-v8a"],
            capture_output=True, text=True).returncode
    check("J-11 unstamped .so rejected", stamp("verify") != 0)
    check("J-11 stamp write ok", stamp("write") == 0)
    check("J-11 fresh stamp verifies", stamp("verify") == 0)
    (jni / "arm64-v8a/libmirror_core.so").write_bytes(b"swapped-so")
    check("J-11 swapped .so rejected", stamp("verify") != 0)
for sh in ("build-rust-web-apk.sh", "build-native-apk.sh"):
    txt = read(sh)
    check(f"J-11 {sh} no stale escape", "ALLOW_STALE_SO:-" not in txt
          and "ALLOW_STALE_SO}" not in txt)
    check(f"J-11 {sh} web SKIP verifies freshness",
          "build-web.py --verify" in txt)
    check(f"J-11 {sh} stamp helper used", "rust-stamp.py verify" in txt
          or "rust-stamp.py write" in txt)

# J-12: only target ABI packed + exact lib list check.
native = read("build-native-apk.sh")
check("J-12 no wholesale jniLibs copy", "cp -R native-patch/jniLibs" not in native)
check("J-12 exact APK lib check", "APK lib list exact-match" in native)

# J-14: every action pinned to a full SHA; concurrency present.
wf = read(".github/workflows/build-rust-web-apk.yml")
uses = re.findall(r"uses:\s*(\S+)", wf)
check("J-14 actions present", len(uses) >= 8)
for u in uses:
    check(f"J-14 pinned {u}", re.search(r"@[0-9a-f]{40}$", u) is not None)
check("J-14 concurrency", "concurrency:" in wf)

# J-15: correspondence rule + bump missing core file errors.
mf = read("native-patch/AndroidManifest.xml")
vname = re.search(r'android:versionName="([^"]+)"', mf).group(1)
vcode = int(re.search(r'android:versionCode="(\d+)"', mf).group(1))
major, minor, patch = (int(x) for x in vname.split("."))
expect = major * 1000 + minor * 100 + patch if minor < 10 and patch < 100 \
    else major * 10000 + minor * 100 + patch
check("J-15 versionCode<->name", vcode == expect)
check("J-15 prebuild checks correspondence",
      "versionCode<->versionName" in read("scripts/prebuild-verify.sh"))
bump = read("scripts/bump-version.py")
check("J-15 bump missing core = MISS", "[MISS] {path.name} 不存在" in bump)
check("J-15 bump no silent SKIP", '"[SKIP] {path.name}' not in bump)

# J-42: exact keep list, no substring regex, SS preserved too.
main = read("native-patch/src/com/adcc/relaypreview/MainActivity.java")
for key in ("refresh_token", "access_token", "auth_token", "bearer_token",
            "auth_user", "session_id", "user_session", "refreshToken",
            "accessToken", "authToken", "id_token"):
    check(f"J-42 keep {key}", f"'{key}':1" in main)
check("J-42 no keep regex", "_KEEP_RE" not in main)
check("J-42 sessionStorage preserved", "_clr(sessionStorage)" in main)

# J-10: prebuild really runs aapt2 + javac bootclasspath, no R stub.
pre = read("scripts/prebuild-verify.sh")
check("J-10 aapt2 compile+link", "aapt2\" compile" in pre or "AAPT2_CAND\" compile" in pre)
check("J-10 javac bootclasspath", "-bootclasspath" in pre)
check("J-10 no R stub", "R.java\" \"${JAVA_FILES" not in pre and "最小桩" not in pre)

if fails:
    print("FAIL build gates:")
    for f in fails:
        print(" -", f)
    sys.exit(1)
print("OK build gates: stamp/ABI/pins/version/keep-list/aapt2 all enforced")
