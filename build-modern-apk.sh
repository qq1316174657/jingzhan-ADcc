#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

ANDROID_MIN_API="${ANDROID_MIN_API:-24}"
GRADLE_VER="${GRADLE_VER:-8.11.1}"
BUILD_TYPE="${BUILD_TYPE:-release}"

echo "=== [1/4] Verify Web bundle (design-final.html) ==="
python3 scripts/build-web.py --verify

echo "=== [2/4] Detect Rust targets & compile libmirror_core.so ==="
if [ -z "${RUST_ABIS:-}" ]; then
  INSTALLED="$(rustup target list --installed 2>/dev/null || true)"
  ABIS=()
  echo "$INSTALLED" | grep -qx "aarch64-linux-android" && ABIS+=("arm64-v8a")
  echo "$INSTALLED" | grep -qx "armv7-linux-androideabi" && ABIS+=("armeabi-v7a")
  if [ "${#ABIS[@]}" -eq 0 ]; then ABIS=("arm64-v8a"); fi
  RUST_ABIS="${ABIS[*]}"
fi
export RUST_ABIS
echo "Using RUST_ABIS=${RUST_ABIS}"

if [ "${SKIP_RUST_TEST:-0}" != "1" ]; then
  cargo test --locked --manifest-path rust-core/Cargo.toml
fi

if [ "${SKIP_RUST_BUILD:-0}" != "1" ]; then
  NDK_ARGS=()
  for abi in $RUST_ABIS; do NDK_ARGS+=(-t "$abi"); done
  JNI_STAGE="native-patch/.jniLibs-staging-$$"
  rm -rf "$JNI_STAGE" && mkdir -p "$JNI_STAGE"
  trap 'rm -rf "$JNI_STAGE"' EXIT
  (cd rust-core && RUSTFLAGS="${RUSTFLAGS:+${RUSTFLAGS} }-C link-arg=-Wl,-z,max-page-size=16384" cargo ndk "${NDK_ARGS[@]}" --platform "$ANDROID_MIN_API" -o "../$JNI_STAGE" build --release --locked)
  RUST_VER="$(grep -m1 '^version' rust-core/Cargo.toml | cut -d'"' -f2)"
  python3 scripts/rust-stamp.py write "$JNI_STAGE" "${RUST_VER:-4.2.1}" "$ANDROID_MIN_API" "$RUST_ABIS"
  rm -rf native-patch/jniLibs && mv "$JNI_STAGE" native-patch/jniLibs
  trap - EXIT
fi

echo "=== [3/4] Locate or bootstrap Gradle ${GRADLE_VER} ==="
GRADLE_BIN=""
if command -v gradle >/dev/null 2>&1; then
  GRADLE_BIN="$(command -v gradle)"
elif [ -x ".gradle-dist/gradle-${GRADLE_VER}/bin/gradle" ]; then
  GRADLE_BIN="$PWD/.gradle-dist/gradle-${GRADLE_VER}/bin/gradle"
else
  FOUND_DIST="$(find "${GRADLE_USER_HOME:-$HOME/.gradle}/wrapper/dists" -name gradle -type f -perm -u+x 2>/dev/null | head -n1 || true)"
  if [ -n "$FOUND_DIST" ]; then
    GRADLE_BIN="$FOUND_DIST"
  else
    mkdir -p .gradle-dist
    ZIP_PATH=".gradle-dist/gradle-${GRADLE_VER}-bin.zip"
    URL="https://services.gradle.org/distributions/gradle-${GRADLE_VER}-bin.zip"
    if command -v curl >/dev/null 2>&1; then
      curl -fL --retry 3 -o "$ZIP_PATH" "$URL"
    else
      python3 -c "import urllib.request; urllib.request.urlretrieve('$URL', '$ZIP_PATH')"
    fi
    python3 -m zipfile -e "$ZIP_PATH" .gradle-dist
    chmod +x ".gradle-dist/gradle-${GRADLE_VER}/bin/gradle"
    GRADLE_BIN="$PWD/.gradle-dist/gradle-${GRADLE_VER}/bin/gradle"
  fi
fi

echo "=== [4/4] Assemble MirrorStation Modern Slim APK ==="
TASK=":app:assembleRelease"
OUT_DIR="app/build/outputs/apk/release"
if [ "$BUILD_TYPE" = "debug" ]; then
  TASK=":app:assembleDebug"
  OUT_DIR="app/build/outputs/apk/debug"
fi
"$GRADLE_BIN" "$TASK" --no-daemon --stacktrace
SRC_APK="$(find "$OUT_DIR" -name '*.apk' | head -n1)"
if [ -z "$SRC_APK" ] || [ ! -f "$SRC_APK" ]; then
  echo "ERROR: APK not found under $OUT_DIR" >&2
  exit 1
fi
if [ "$BUILD_TYPE" = "release" ]; then
  if echo "$SRC_APK" | grep -q 'unsigned'; then
    echo "ERROR: release APK is unsigned ($SRC_APK)" >&2
    exit 1
  fi
  APKSIGNER="$(find "${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/usr/local/lib/android/sdk}}/build-tools" -name apksigner 2>/dev/null | sort -V | tail -n1 || true)"
  if [ -n "$APKSIGNER" ] && [ -x "$APKSIGNER" ]; then
    "$APKSIGNER" verify --print-certs "$SRC_APK"
  else
    echo "ERROR: apksigner not found; refusing to package unverified release APK" >&2
    exit 1
  fi
fi
OUT_APK="jingzhan-v4.2.1-modern-slim.apk"
cp "$SRC_APK" "$OUT_APK"
sha256sum "$OUT_APK" > "${OUT_APK}.sha256"
ls -lh "$OUT_APK"
cat "${OUT_APK}.sha256"
