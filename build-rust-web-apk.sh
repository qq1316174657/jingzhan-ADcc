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

echo "=== [Stage 1/4] Building modular Web frontend ==="
if command -v python3 >/dev/null 2>&1; then
  python3 scripts/build-web.py
else
  echo "ERROR: python3 is required to assemble web/src -> design-final.html" >&2
  exit 1
fi

echo "=== [Stage 2/4] Running Impeccable + Rust+Web Audit Gate ==="
python3 scripts/impeccable-ui-audit.py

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
    case "$abi" in
      arm64-v8a)   rustup target add aarch64-linux-android >/dev/null 2>&1 || true ;;
      armeabi-v7a) rustup target add armv7-linux-androideabi >/dev/null 2>&1 || true ;;
      x86_64)      rustup target add x86_64-linux-android >/dev/null 2>&1 || true ;;
    esac
  done
  rm -rf native-patch/jniLibs
  mkdir -p native-patch/jniLibs
  (
    cd rust-core
    cargo ndk "${NDK_ARGS[@]}" --platform "$ANDROID_MIN_API" -o ../native-patch/jniLibs build --release
  )
  echo "Rust native libraries built:"
  find native-patch/jniLibs -name "*.so" -exec ls -lh {} +
else
  echo "Skipping Rust build (SKIP_RUST_BUILD=1); reusing native-patch/jniLibs if present."
fi

echo "=== [Stage 4/4] Packaging & Signing Android APK ==="
VNAME="$(grep -oE 'android:versionName="[^"]+"' native-patch/AndroidManifest.xml | head -n1 | cut -d'"' -f2)"
DEFAULT_OUT="$PWD/jingzhan-v${VNAME}-rust-web-mobile.apk"
exec ./build-native-apk.sh "${1:-}" "${2:-}" "${3:-$DEFAULT_OUT}"
