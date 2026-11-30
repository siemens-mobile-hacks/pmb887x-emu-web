#!/bin/bash
# The Android app (doc/android.md, android/): the page and the native qemu,
# one APK per ABI.
#
#   scripts/build-android.sh [qemu|site|apk|release|test]...   (default: qemu site apk)
#     qemu     scripts/build-android-qemu.sh, both ABIs -> $WEB_BUILD/android-qemu
#     site     the page without its wasm engine -> $WEB_BUILD/android-site/site
#     apk      debug APKs -> $WEB_BUILD/android-apk
#     release  release APKs -> $WEB_BUILD/android-apk, signed when PMB_KEYSTORE,
#              PMB_KEYSTORE_PASSWORD, PMB_KEY_ALIAS and PMB_KEY_PASSWORD are set
#     test     the JVM tests: Bridge.kt against tests/fixtures/native-args.json
#
# PMB_VERSION and PMB_VERSION_CODE set the app's version (default 0.1.0, 1).
#
# Gradle is pinned by URL and SHA-256 and kept in $WEB_BUILD/android-gradle,
# with its caches; it fetches the Android Gradle plugin and the app's
# libraries from Google's Maven and Maven Central. It needs JDK 17 or newer.
# The SDK pieces come from scripts/android-sdk.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/scripts/android-sdk.sh"

GRADLE_VER=9.9.3
GRADLE_SHA=4f2135b741f272acc88c168a52202a0a63fceee0cd61ee753da79694cd2b1e4b
GDIR="$BUILD/android-gradle"
SITE_STAGE="$BUILD/android-site"
QEMU_OUT="$BUILD/android-qemu"
APK_OUT="$BUILD/android-apk"
VERSION="${PMB_VERSION:-0.1.0}"
VERSION_CODE="${PMB_VERSION_CODE:-1}"

note() { echo "=== $* ==="; }
die() { echo "$(basename "$0"): $*" >&2; exit 1; }

gradle() {
  android_sdk_install
  android_fetch "https://services.gradle.org/distributions/gradle-$GRADLE_VER-bin.zip" \
    "$GDIR/downloads/gradle-$GRADLE_VER-bin.zip" "$GRADLE_SHA"
  android_unpack "$GDIR/downloads/gradle-$GRADLE_VER-bin.zip" "$GDIR/gradle-$GRADLE_VER"
  GRADLE_USER_HOME="${GRADLE_USER_HOME:-$GDIR/home}" "$GDIR/gradle-$GRADLE_VER/bin/gradle" \
    -p "$WEB_DIR/android" --no-daemon --console=plain \
    -Ppmb.assets="$SITE_STAGE" -Ppmb.jniLibs="$QEMU_OUT" \
    -Ppmb.version="$VERSION" -Ppmb.versionCode="$VERSION_CODE" "$@"
}

# As the desktop's (scripts/build-desktop.sh site): site/ without its build
# outputs, the boards packed from the bsp, and the key calculator. The wasm
# engine stays out: the app runs the native qemu only.
build_site() {
  local recalc="$WEB_DIR/site/dist" boards="$BSP_DIR/lib/data/board" f
  [ -d "$boards" ] || die "no bsp checkout at $boards (scripts/sync-bsp.sh)"
  for f in siemens-recalc.js siemens-recalc.wasm; do
    [ -f "$recalc/$f" ] || die "no site/dist/$f (scripts/build-recalc-wasm.sh)"
  done
  rm -rf "$SITE_STAGE"
  mkdir -p "$SITE_STAGE/site/dist"
  find "$WEB_DIR/site" -mindepth 1 -maxdepth 1 ! -name 'dist*' -exec cp -a {} "$SITE_STAGE/site/" \;
  tar -cf "$SITE_STAGE/site/dist/boards.tar" -C "$boards" .
  cp "$recalc/siemens-recalc.js" "$recalc/siemens-recalc.wasm" "$SITE_STAGE/site/dist/"
  note "site: $SITE_STAGE/site ($(du -sh "$SITE_STAGE/site" | cut -f1))"
}

# the APKs Gradle made, named for the release page
collect() {  # collect <debug|release>
  local type=$1 abi src
  mkdir -p "$APK_OUT"
  for abi in arm64-v8a x86_64; do
    src=$(ls "$WEB_DIR/android/app/build/outputs/apk/$type/"app-"$abi"-"$type"*.apk 2>/dev/null | head -1)
    [ -n "$src" ] || die "no $type APK for $abi"
    cp "$src" "$APK_OUT/pmb887x-$VERSION-$abi-$type$( [[ $src == *unsigned* ]] && echo -unsigned || true).apk"
  done
  note "APKs: $(ls "$APK_OUT"/pmb887x-"$VERSION"-*-"$type"*.apk | tr '\n' ' ')"
}

need_inputs() {
  [ -f "$SITE_STAGE/site/index.html" ] || die "no staged site: run $0 site first"
  local abi
  for abi in arm64-v8a x86_64; do
    [ -f "$QEMU_OUT/$abi/libqemu-system-arm.so" ] || die "no $abi qemu: run $0 qemu first"
  done
}

STEPS=("$@")
[ ${#STEPS[@]} -gt 0 ] || STEPS=(qemu site apk)
for step in "${STEPS[@]}"; do
  case "$step" in
    qemu) "$ROOT/scripts/build-android-qemu.sh" ;;
    site) build_site ;;
    apk) need_inputs; gradle assembleDebug; collect debug ;;
    release) need_inputs; gradle assembleRelease; collect release ;;
    test) gradle testDebugUnitTest ;;
    *) die "usage: $0 [qemu|site|apk|release|test]..." ;;
  esac
done
