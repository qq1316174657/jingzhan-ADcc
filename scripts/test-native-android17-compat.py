#!/usr/bin/env python3
"""Regressions for v15 Android 17 / iQOO stability & layout fixes:
- Manifest configChanges includes keyboard|fontScale|density
- MainActivity rootContainer fitsSystemWindows, onConfigurationChanged JS hook,
  and onRenderProcessGone safe detach/destroy before recreate
- Rust Android 16KB ELF page-size alignment in build.rs + build scripts + CI"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
fails = []


def check(name, cond):
    if not cond:
        fails.append(name)


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


for mf in ("app/src/main/AndroidManifest.xml", "native-patch/AndroidManifest.xml"):
    txt = read(mf)
    check(f"{mf} configChanges includes keyboard|fontScale|density (2 activities)",
          txt.count('android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|uiMode|fontScale|density"') == 2)

main_java = read("native-patch/src/com/adcc/relaypreview/MainActivity.java")
check("MainActivity rootContainer.setFitsSystemWindows(true)",
      "rootContainer.setFitsSystemWindows(true);" in main_java)
check("MainActivity onConfigurationChanged notifies __jzOnNativeConfigChanged",
      "window.__jzOnNativeConfigChanged && window.__jzOnNativeConfigChanged()" in main_java)

rpg_idx = main_java.rindex("public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail)")
rpg_body = main_java[rpg_idx:rpg_idx + 1600]
check("MainActivity onRenderProcessGone logs rendererPriorityAtExit",
      "detail.rendererPriorityAtExit()" in rpg_body)
check("MainActivity onRenderProcessGone detaches & destroys dead WebView before recreate",
      "removeView(dead)" in rpg_body and "dead.destroy()" in rpg_body and "webView = null;" in rpg_body)

build_rs = read("rust-core/build.rs")
check("rust-core/build.rs enables 16KB ELF page alignment for Android targets",
      'CARGO_CFG_TARGET_OS' in build_rs
      and 'Ok("android")' in build_rs
      and 'cargo:rustc-link-arg=-Wl,-z,max-page-size=16384' in build_rs)

for f in ("build-modern-apk.sh", "build-rust-web-apk.sh", ".github/workflows/build-modern-apk.yml"):
    check(f"{f} passes max-page-size=16384 RUSTFLAGS for cargo ndk",
          "max-page-size=16384" in read(f))

if fails:
    print("FAIL v15 Android 17 / iQOO compat regressions:", file=sys.stderr)
    for f in fails:
        print("  -", f, file=sys.stderr)
    sys.exit(1)

print("OK v15 Android 17 / iQOO compat regressions: configChanges + fitsSystemWindows + safe render-crash recovery + 16KB ELF page alignment verified")
