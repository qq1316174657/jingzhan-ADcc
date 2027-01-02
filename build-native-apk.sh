#!/usr/bin/env bash
set -euo pipefail

# MirrorStation Full Native APK Builder (aapt2 + javac + d8 + zipalign + apksigner)
# Usage: ./build-native-apk.sh [keystore_path] [key_alias] [output_apk]
# Signing passwords are read from environment only (never argv):
#   KEYSTORE_PASS / KEY_PASS   (KEY_ALIAS env also supported)
# With no arguments it uses the bundled signing/release.keystore and its
# default credentials (maintainer private flow). WARNING: a tree containing
# signing/ must never be pushed to a public repo.

# Resolve output path against the caller's cwd before cd-ing to the script dir.
OUT_APK_ARG="${3:-}"
if [ -n "$OUT_APK_ARG" ]; then
  case "$OUT_APK_ARG" in
    /*) OUT_APK="$OUT_APK_ARG" ;;
    *)  OUT_APK="$PWD/$OUT_APK_ARG" ;;
  esac
fi

cd "$(dirname "$0")"

KEYSTORE="${1:-${KEYSTORE_PATH:-signing/release.keystore}}"
KEY_ALIAS="${2:-${KEY_ALIAS:-}}"
STORE_PASS="${KEYSTORE_PASS:-}"
KEY_PASS="${KEY_PASS:-}"

# Default output name derives from the manifest versionName; no hardcoded fallback.
if [ -z "${OUT_APK:-}" ]; then
  VNAME="$(grep -oE 'android:versionName="[^"]+"' native-patch/AndroidManifest.xml | head -n1 | cut -d'"' -f2)"
  if [ -z "$VNAME" ]; then
    echo "ERROR: Failed to extract android:versionName from native-patch/AndroidManifest.xml" >&2
    exit 1
  fi
  OUT_APK="$PWD/jingzhan-v$VNAME-full-native.apk"
fi

if [ -z "$KEYSTORE" ] || [ ! -f "$KEYSTORE" ]; then
  echo "ERROR: Keystore file missing. Pass path as arg 1 or set KEYSTORE_PATH." >&2
  exit 1
fi
if [ -z "$STORE_PASS" ] || [ -z "$KEY_ALIAS" ] || [ -z "$KEY_PASS" ]; then
  echo "ERROR: Signing credentials missing. Set KEYSTORE_PASS, KEY_ALIAS, KEY_PASS." >&2
  exit 1
fi
if [ -d "$OUT_APK" ]; then
  echo "ERROR: Output path is a directory: $OUT_APK" >&2
  exit 1
fi
if [ "$OUT_APK" = "$(cd "$(dirname "$KEYSTORE")" && pwd)/$(basename "$KEYSTORE")" ]; then
  echo "ERROR: Output path must not overwrite the keystore." >&2
  exit 1
fi

# Toolchain pinned: android-34 platform + build-tools 34.0.0 (matches targetSdk 34).
# Override only explicitly via ANDROID_JAR / BUILD_TOOLS; never auto-pick "latest".
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
ANDROID_JAR="${ANDROID_JAR:-$SDK_ROOT/platforms/android-34/android.jar}"
BUILD_TOOLS="${BUILD_TOOLS:-$SDK_ROOT/build-tools/34.0.0}"

if [ ! -f "$ANDROID_JAR" ]; then
  echo "ERROR: Pinned android.jar not found: $ANDROID_JAR" >&2
  echo "Install it with: sdkmanager \"platforms;android-34\" (or set ANDROID_JAR explicitly)" >&2
  exit 1
fi
if [ ! -d "$BUILD_TOOLS" ]; then
  echo "ERROR: Pinned build-tools not found: $BUILD_TOOLS" >&2
  echo "Install it with: sdkmanager \"build-tools;34.0.0\" (or set BUILD_TOOLS explicitly)" >&2
  exit 1
fi

AAPT2_BIN="$BUILD_TOOLS/aapt2"
D8_BIN="$BUILD_TOOLS/d8"
ZIPALIGN_BIN="$BUILD_TOOLS/zipalign"
APKSIGNER_BIN="$BUILD_TOOLS/apksigner"

for tool in "$AAPT2_BIN" "$D8_BIN" "$ZIPALIGN_BIN" "$APKSIGNER_BIN"; do
  if [ ! -x "$tool" ]; then
    echo "ERROR: Required build tool missing or not executable: $tool" >&2
    exit 1
  fi
done
if ! command -v zip >/dev/null 2>&1; then
  echo "ERROR: Required tool 'zip' not found in PATH." >&2
  exit 1
fi
if ! command -v javac >/dev/null 2>&1; then
  echo "ERROR: Required tool 'javac' not found in PATH (JDK 17 required)." >&2
  exit 1
fi

ANDROID_MIN_API="${ANDROID_MIN_API:-24}"
REQUIRE_RUST_CORE="${REQUIRE_RUST_CORE:-1}"
RUST_ABIS="${RUST_ABIS:-arm64-v8a}"
if ! [[ "$ANDROID_MIN_API" =~ ^[0-9]+$ ]] || [ "$ANDROID_MIN_API" -lt 21 ]; then
  echo "ERROR: ANDROID_MIN_API must be a valid integer >= 21 (got: $ANDROID_MIN_API)" >&2
  exit 1
fi
MANIFEST_MIN_SDK="$(grep -oE 'android:minSdkVersion="[0-9]+"' native-patch/AndroidManifest.xml | head -n1 | grep -oE '[0-9]+')"
if [ -n "$MANIFEST_MIN_SDK" ] && [ "$MANIFEST_MIN_SDK" != "$ANDROID_MIN_API" ]; then
  echo "ERROR: ANDROID_MIN_API ($ANDROID_MIN_API) does not match AndroidManifest.xml minSdkVersion ($MANIFEST_MIN_SDK)" >&2
  exit 1
fi
echo "Using ANDROID_JAR     : $ANDROID_JAR"
echo "Using BUILD_TOOLS     : $BUILD_TOOLS"
echo "Using ANDROID_MIN_API : $ANDROID_MIN_API"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
mkdir -p "$WORK_DIR/gen" "$WORK_DIR/classes" "$WORK_DIR/dex" "$WORK_DIR/assets"
if [ "${MIRROR_SKIP_WEB_REBUILD:-0}" = "1" ] && [ -f "design-final.html" ]; then
  echo "[0/5] Verifying design-final.html freshness (MIRROR_SKIP_WEB_REBUILD=1)..."
  python3 scripts/build-web.py --verify
elif [ -f "scripts/build-web.py" ] && [ -f "web/manifest.json" ]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "ERROR: Modular web sources exist (web/manifest.json) but python3 is not in PATH. Refusing to pack stale design-final.html." >&2
    exit 1
  fi
  echo "[0/5] Assembling modular Web frontend (web/src -> design-final.html)..."
  python3 scripts/build-web.py
fi
cp design-final.html "$WORK_DIR/assets/design-final.html"
echo "[1/5] Compiling resources with aapt2..."
"$AAPT2_BIN" compile --dir native-patch/res -o "$WORK_DIR/res.zip"

echo "[2/5] Linking AndroidManifest.xml + resources + assets -> R.java & APK..."
"$AAPT2_BIN" link \
  -I "$ANDROID_JAR" \
  --manifest native-patch/AndroidManifest.xml \
  --java "$WORK_DIR/gen" \
  -A "$WORK_DIR/assets" \
  -o "$WORK_DIR/unsigned.apk" \
  "$WORK_DIR/res.zip"

echo "[3/5] Compiling Java sources..."
mapfile -t JAVA_FILES < <(find native-patch/src "$WORK_DIR/gen" -name "*.java" | sort)
javac -source 1.8 -target 1.8 -encoding UTF-8 \
  -bootclasspath "$ANDROID_JAR" \
  -Xlint:all \
  -d "$WORK_DIR/classes" \
  "${JAVA_FILES[@]}"

echo "[4/5] Converting .class -> classes.dex via d8 (--min-api $ANDROID_MIN_API) & packing..."
mapfile -t CLASS_FILES < <(find "$WORK_DIR/classes" -name "*.class" | sort)
"$D8_BIN" --min-api "$ANDROID_MIN_API" --lib "$ANDROID_JAR" --output "$WORK_DIR/dex" "${CLASS_FILES[@]}"
zip -q -j "$WORK_DIR/unsigned.apk" "$WORK_DIR/dex/classes.dex"
# Validate RUST_ABIS tokens against explicit allowlist before iteration.
for _abi_chk in $RUST_ABIS; do
  case "$_abi_chk" in
    arm64-v8a|armeabi-v7a|x86_64) ;;
    *) echo "ERROR: Invalid ABI in RUST_ABIS: $_abi_chk (allowed: arm64-v8a armeabi-v7a x86_64)" >&2; exit 1 ;;
  esac
done
if [ "$REQUIRE_RUST_CORE" = "1" ]; then
  for abi in $RUST_ABIS; do
    if [ ! -s "native-patch/jniLibs/$abi/libmirror_core.so" ]; then
      echo "ERROR: Missing Rust native library native-patch/jniLibs/$abi/libmirror_core.so (set REQUIRE_RUST_CORE=0 only for non-Rust builds)." >&2
      exit 1
    fi
  done
  if [ -f rust-core/Cargo.toml ]; then
    command -v python3 >/dev/null 2>&1 || { echo "ERROR: python3 required to verify .so stamp" >&2; exit 1; }
    CUR_RUST_VER="$(grep -m1 '^version' rust-core/Cargo.toml | cut -d'"' -f2)"
    # J-11: unstamped/stale/swapped .so is a hard error, no escape hatch.
    python3 scripts/rust-stamp.py verify native-patch/jniLibs "${CUR_RUST_VER:-unknown}" "$ANDROID_MIN_API" "$RUST_ABIS"
  fi
fi
# J-12: pack ONLY the target ABIs' libmirror_core.so; leftover old-ABI
# directories in jniLibs never enter the APK.
SO_PACKED=0
mkdir -p "$WORK_DIR/so_stage/lib"
for abi in $RUST_ABIS; do
  if [ -s "native-patch/jniLibs/$abi/libmirror_core.so" ]; then
    mkdir -p "$WORK_DIR/so_stage/lib/$abi"
    cp "native-patch/jniLibs/$abi/libmirror_core.so" "$WORK_DIR/so_stage/lib/$abi/libmirror_core.so"
    SO_PACKED=1
  elif [ "$REQUIRE_RUST_CORE" = "1" ]; then
    echo "ERROR: Missing Rust native library native-patch/jniLibs/$abi/libmirror_core.so" >&2
    exit 1
  fi
done
if [ "$SO_PACKED" = "1" ]; then
  echo "[4b/5] Packing Rust native libraries for ABIs: $RUST_ABIS"
  (cd "$WORK_DIR/so_stage" && zip -q -r "$WORK_DIR/unsigned.apk" lib)
  if command -v unzip >/dev/null 2>&1; then
    APK_LIBS="$(unzip -l "$WORK_DIR/unsigned.apk" | grep -oE 'lib/[^ ]+\.so' | sort || true)"
    EXPECT_LIBS=""
    for abi in $RUST_ABIS; do
      if [ -s "native-patch/jniLibs/$abi/libmirror_core.so" ]; then
        EXPECT_LIBS="${EXPECT_LIBS}lib/$abi/libmirror_core.so
"
      fi
    done
    EXPECT_LIBS="$(printf '%s' "$EXPECT_LIBS" | sort)"
    if [ "$APK_LIBS" != "$EXPECT_LIBS" ]; then
      echo "ERROR: APK lib list mismatch. got: $APK_LIBS expect: $EXPECT_LIBS" >&2
      exit 1
    fi
    echo "APK lib list exact-match OK: $(printf '%s' "$APK_LIBS" | tr '\n' ' ')"
  fi
fi
"$ZIPALIGN_BIN" -f -p 4 "$WORK_DIR/unsigned.apk" "$WORK_DIR/aligned.apk"

echo "[5/5] Signing & verifying APK (v2 + v3; minSdk=24, v1 disabled)..."
export STORE_PASS KEY_PASS
"$APKSIGNER_BIN" sign \
  --ks "$KEYSTORE" \
  --ks-pass "env:STORE_PASS" \
  --ks-key-alias "$KEY_ALIAS" \
  --key-pass "env:KEY_PASS" \
  --v1-signing-enabled false \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$WORK_DIR/aligned.apk"

"$APKSIGNER_BIN" verify --verbose "$OUT_APK"
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$(dirname "$OUT_APK")" && sha256sum "$(basename "$OUT_APK")" > "$(basename "$OUT_APK").sha256")
elif command -v shasum >/dev/null 2>&1; then
  (cd "$(dirname "$OUT_APK")" && shasum -a 256 "$(basename "$OUT_APK")" > "$(basename "$OUT_APK").sha256")
fi
echo "DONE! Full native APK ready: $OUT_APK"
