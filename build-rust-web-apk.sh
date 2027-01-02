#!/usr/bin/env bash
set -euo pipefail

# MirrorStation (镜站) Mobile Rust + Web Full Builder
# Pipeline:
#   1. Assemble modular Web frontend (web/src -> design-final.html)
#   2. Run deterministic UI & engineering audit gate (scripts/impeccable-ui-audit.py)
#   3. Cross-compile Rust core (rust-core -> native-patch/jniLibs/<abi>/libmirror_core.so)
#   4. Build, pack libmirror_core.so, zipalign, sign & verify Android APK + .sha256
#
# Usage:
#   ./build-rust-web-apk.sh [keystore_path] [key_alias] [output_apk]
# Environment options:
#   RUST_ABIS="arm64-v8a"                 (default: arm64-v8a; set "arm64-v8a armeabi-v7a" for 32-bit too)
#   ANDROID_MIN_API="24"                  (default: 24)
#   SKIP_RUST_BUILD="1"                   (reuse existing native-patch/jniLibs/**/*.so)

cd "$(dirname "$0")"

RUST_ABIS="${RUST_ABIS:-arm64-v8a}"
ANDROID_MIN_API="${ANDROID_MIN_API:-24}"
SKIP_RUST_BUILD="${SKIP_RUST_BUILD:-0}"
export RUST_ABIS ANDROID_MIN_API

if ! [[ "$ANDROID_MIN_API" =~ ^[0-9]+$ ]] || [ "$ANDROID_MIN_API" -lt 21 ]; then
  echo "ERROR: ANDROID_MIN_API must be a valid integer >= 21 (got: $ANDROID_MIN_API)" >&2
  exit 1
fi
MANIFEST_MIN_SDK="$(grep -oE 'android:minSdkVersion="[0-9]+"' native-patch/AndroidManifest.xml | head -n1 | grep -oE '[0-9]+')"
if [ -n "$MANIFEST_MIN_SDK" ] && [ "$MANIFEST_MIN_SDK" != "$ANDROID_MIN_API" ]; then
  echo "ERROR: ANDROID_MIN_API ($ANDROID_MIN_API) does not match AndroidManifest.xml minSdkVersion ($MANIFEST_MIN_SDK)" >&2
  exit 1
fi
echo "Using ANDROID_MIN_API=$ANDROID_MIN_API | RUST_ABIS=$RUST_ABIS"

echo "=== [Stage 1/4] Building & verifying modular Web frontend ==="
if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required to assemble web/src -> design-final.html" >&2
  exit 1
fi
if [ "${MIRROR_SKIP_WEB_REBUILD:-0}" = "1" ] && [ -f design-final.html ]; then
  # J-11: SKIP still proves freshness against web/src; stale html fails.
  echo "Verifying design-final.html freshness (MIRROR_SKIP_WEB_REBUILD=1)..."
  python3 scripts/build-web.py --verify
else
  python3 scripts/build-web.py
  echo "=== [Stage 2/4] Running Impeccable + Rust+Web Audit Gate ==="
  python3 scripts/impeccable-ui-audit.py
fi

echo "=== [Stage 3/4] Compiling Rust Core (libmirror_core.so) ==="
if [ "$SKIP_RUST_BUILD" != "1" ]; then
  if ! command -v cargo >/dev/null 2>&1; then
    echo "ERROR: cargo not found. Install Rust via https://rustup.rs" >&2
    exit 1
  fi
  if ! command -v cargo-ndk >/dev/null 2>&1; then
    echo "ERROR: cargo-ndk not found. Install via: cargo install cargo-ndk" >&2
    exit 1
  fi
  NDK_ARGS=()
  for abi in $RUST_ABIS; do
    NDK_ARGS+=(-t "$abi")
    # rustup failures are fatal (set -e): a missing target must stop
    # here with rustup's own error, not surface later as a cryptic
    # cargo-ndk linker failure. Unknown ABI is likewise explicit.
    case "$abi" in
      arm64-v8a)   rustup target add aarch64-linux-android ;;
      armeabi-v7a) rustup target add armv7-linux-androideabi ;;
      x86_64)      rustup target add x86_64-linux-android ;;
      *) echo "ERROR: unsupported RUST_ABIS entry: $abi" >&2; exit 1 ;;
    esac
  done
  JNI_STAGE="native-patch/.jniLibs-staging-$$"
  rm -rf "$JNI_STAGE"
  mkdir -p "$JNI_STAGE"
  trap 'rm -rf "$JNI_STAGE"' EXIT
  (
    cd rust-core
    # --locked: build exactly the committed Cargo.lock; a stale lock
    # fails loudly instead of silently resolving different deps.
    RUSTFLAGS="${RUSTFLAGS:+${RUSTFLAGS} }-C link-arg=-Wl,-z,max-page-size=16384" cargo ndk "${NDK_ARGS[@]}" --platform "$ANDROID_MIN_API" -o "../$JNI_STAGE" build --release --locked
  )
  for abi in $RUST_ABIS; do
    if [ ! -s "$JNI_STAGE/$abi/libmirror_core.so" ]; then
      echo "ERROR: Rust build did not produce $JNI_STAGE/$abi/libmirror_core.so; keeping existing jniLibs intact." >&2
      exit 1
    fi
  done
  RUST_VER="$(grep -m1 '^version' rust-core/Cargo.toml | cut -d'"' -f2)"
  python3 scripts/rust-stamp.py write "$JNI_STAGE" "${RUST_VER:-unknown}" "$ANDROID_MIN_API" "$RUST_ABIS"
  rm -rf native-patch/jniLibs
  mv "$JNI_STAGE" native-patch/jniLibs
  trap - EXIT
  echo "Rust native libraries built & atomically staged (version=${RUST_VER}):"
  find native-patch/jniLibs -name "*.so" -exec ls -lh {} +
else
  echo "Skipping Rust build (SKIP_RUST_BUILD=1); verifying existing native-patch/jniLibs..."
  # J-11: no ALLOW_STALE_SO escape; missing/mismatched stamp = hard error.
  CUR_RUST_VER="$(grep -m1 '^version' rust-core/Cargo.toml | cut -d'"' -f2)"
  python3 scripts/rust-stamp.py verify native-patch/jniLibs "${CUR_RUST_VER:-unknown}" "$ANDROID_MIN_API" "$RUST_ABIS"
fi
for abi in $RUST_ABIS; do
  if [ ! -s "native-patch/jniLibs/$abi/libmirror_core.so" ]; then
    echo "ERROR: Missing required Rust library: native-patch/jniLibs/$abi/libmirror_core.so" >&2
    exit 1
  fi
done

echo "=== [Stage 4/4] Packaging & Signing Android APK ==="
VNAME="$(grep -oE 'android:versionName="[^"]+"' native-patch/AndroidManifest.xml | head -n1 | cut -d'"' -f2)"
DEFAULT_OUT="$PWD/jingzhan-v${VNAME}-rust-web-mobile.apk"
REQUIRE_RUST_CORE=1 exec ./build-native-apk.sh "${1:-}" "${2:-}" "${3:-$DEFAULT_OUT}"
