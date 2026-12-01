#!/bin/bash
# The Android app (doc/native/android.md, platforms/android/): the page and the native qemu,
# one APK per ABI.
#
#   platforms/android/scripts/build-android.sh [qemu|site|apk|release|test]...   (default: qemu site apk)
#     qemu     platforms/android/scripts/build-android-qemu.sh, both ABIs -> $WEB_BUILD/android-qemu
#     site     the page without its wasm engine -> $WEB_BUILD/android-site/site
#     apk      debug APKs -> $WEB_BUILD/android-apk
#     release  release APKs -> $WEB_BUILD/android-apk, signed when PMB_KEYSTORE,
#              PMB_KEYSTORE_PASSWORD, PMB_KEY_ALIAS and PMB_KEY_PASSWORD are set
#     test     the JVM tests: Bridge.kt against tests/fixtures/native-args.json
#
# PMB_VERSION and PMB_VERSION_CODE set the app's version (default: VERSION's
# X.Y.Z, and X*10000 + Y*100 + Z, which grows with every release).
#
# Gradle is pinned by URL and SHA-256 and kept in $WEB_BUILD/android-gradle,
# with its caches; it fetches the Android Gradle plugin and the app's
# libraries from Google's Maven and Maven Central, and checks each against
# its SHA-256 in platforms/android/gradle/verification-metadata.xml. After a change of
# a plugin or library, that file is made again by Gradle with
# --write-verification-metadata sha256 over assembleDebug, assembleRelease,
# testDebugUnitTest and lintVitalAnalyzeRelease. It needs JDK 17 or newer.
# The SDK pieces come from platforms/android/scripts/android-sdk.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/platforms/android/scripts/android-sdk.sh"
source "$ROOT/scripts/submodules.sh"

GRADLE_VER=9.9.3
GRADLE_SHA=4f2135b741f272acc88c168a52202a0a63fceee0cd61ee753da79694cd2b1e4b
GDIR="$BUILD/android-gradle"
SITE_STAGE="$BUILD/android-site"
QEMU_OUT="$BUILD/android-qemu"
APK_OUT="$BUILD/android-apk"
VERSION="${PMB_VERSION:-$(tr -d '[:space:]' < "$ROOT/VERSION")}"
if [ -n "${PMB_VERSION_CODE:-}" ]; then
  VERSION_CODE="$PMB_VERSION_CODE"
elif [[ "$VERSION" =~ ^([0-9]+)\.([0-9]{1,2})\.([0-9]{1,2})$ ]]; then
  VERSION_CODE=$((10#${BASH_REMATCH[1]} * 10000 + 10#${BASH_REMATCH[2]} * 100 + 10#${BASH_REMATCH[3]}))
else
  echo "$(basename "$0"): no version code for $VERSION (not X.Y.Z with Y and Z below 100): set PMB_VERSION_CODE" >&2
  exit 1
fi

note() { echo "=== $* ==="; }
die() { echo "$(basename "$0"): $*" >&2; exit 1; }

gradle() {
  android_sdk_install
  android_fetch "https://services.gradle.org/distributions/gradle-$GRADLE_VER-bin.zip" \
    "$GDIR/downloads/gradle-$GRADLE_VER-bin.zip" "$GRADLE_SHA"
  android_unpack "$GDIR/downloads/gradle-$GRADLE_VER-bin.zip" "$GDIR/gradle-$GRADLE_VER"
  GRADLE_USER_HOME="${GRADLE_USER_HOME:-$GDIR/home}" "$GDIR/gradle-$GRADLE_VER/bin/gradle" \
    -p "$WEB_DIR/platforms/android" --no-daemon --console=plain \
    -Ppmb.assets="$SITE_STAGE" -Ppmb.jniLibs="$QEMU_OUT" \
    -Ppmb.version="$VERSION" -Ppmb.versionCode="$VERSION_CODE" "$@"
}

# As the desktop's (platforms/desktop/scripts/build-desktop.sh site): site/ without its build
# outputs, the boards packed from the bsp, and the key calculator. The wasm
# engine stays out: the app runs the native qemu only.
build_site() {
  local recalc="$WEB_DIR/site/dist" boards="$BSP_DIR/lib/data/board" f commit
  [ -d "$boards" ] || die "no bsp checkout at $boards (scripts/sync-bsp.sh)"
  for f in siemens-recalc.js siemens-recalc.wasm; do
    [ -f "$recalc/$f" ] || die "no site/dist/$f (scripts/build-recalc-wasm.sh)"
  done
  rm -rf "$SITE_STAGE"
  mkdir -p "$SITE_STAGE/site/dist"
  find "$WEB_DIR/site" -mindepth 1 -maxdepth 1 ! -name 'dist*' -exec cp -a {} "$SITE_STAGE/site/" \;
  tar -cf "$SITE_STAGE/site/dist/boards.tar" -C "$boards" .
  cp "$recalc/siemens-recalc.js" "$recalc/siemens-recalc.wasm" "$SITE_STAGE/site/dist/"
  # Help ▸ About and Copy diagnostics read it, as bundle-dist.sh writes it
  # for the web: the app's version and the commit the page was staged at
  commit="$(git -C "$WEB_DIR" rev-parse --short HEAD 2>/dev/null)" || commit=unknown
  printf '{"version": "%s", "commit": "%s"}\n' "$VERSION" "$commit" > "$SITE_STAGE/site/version.json"
  note "site: $SITE_STAGE/site ($(du -sh "$SITE_STAGE/site" | cut -f1))"
}

# Gradle's APKs of one type: emptied before each build, so that what
# collect finds is this build's (a signed and an unsigned APK have different
# names, and Gradle leaves the other one)
apk_dir() { echo "$WEB_DIR/platforms/android/app/build/outputs/apk/$1"; }

# the APKs Gradle made, named for the release page
collect() {  # collect <debug|release>
  local type=$1 abi src
  mkdir -p "$APK_OUT"
  rm -f "$APK_OUT"/pmb887x-"$VERSION"-*-"$type".apk "$APK_OUT"/pmb887x-"$VERSION"-*-"$type"-unsigned.apk
  for abi in arm64-v8a x86_64; do
    src=("$(apk_dir "$type")"/app-"$abi"-"$type"*.apk)
    [ -f "${src[0]}" ] || die "no $type APK for $abi"
    [ ${#src[@]} = 1 ] || die "more than one $type APK for $abi: ${src[*]}"
    cp "${src[0]}" "$APK_OUT/pmb887x-$VERSION-$abi-$type$( [[ ${src[0]} == *unsigned* ]] && echo -unsigned || true).apk"
  done
  note "APKs: $(ls "$APK_OUT"/pmb887x-"$VERSION"-*-"$type"*.apk | tr '\n' ' ')"
}

# the staged qemus are built from the qemu this tree pins (its submodule's
# gitlink), or from QEMU_SRC as it is now
need_inputs() {
  [ -f "$SITE_STAGE/site/index.html" ] || die "no staged site: run $0 site first"
  local abi want have
  want="$(qemu_source_want "$NATIVE_QEMU_SRC_DIR")"
  for abi in arm64-v8a x86_64; do
    [ -f "$QEMU_OUT/$abi/libqemu-system-arm.so" ] || die "no $abi qemu: run $0 qemu first"
    have="$(cat "$BUILD/android-qemu-source/$abi.txt" 2>/dev/null || true)"
    [ "$have" = "$want" ] ||
      die "the $abi qemu is built from ${have:-an unknown source}, not $want: run $0 qemu first"
  done
}

STEPS=("$@")
[ ${#STEPS[@]} -gt 0 ] || STEPS=(qemu site apk)
for step in "${STEPS[@]}"; do
  case "$step" in
    qemu) "$ROOT/platforms/android/scripts/build-android-qemu.sh" ;;
    site) build_site ;;
    apk) need_inputs; rm -rf "$(apk_dir debug)"; gradle assembleDebug; collect debug ;;
    release) need_inputs; rm -rf "$(apk_dir release)"; gradle assembleRelease; collect release ;;
    test) gradle testDebugUnitTest ;;
    *) die "usage: $0 [qemu|site|apk|release|test]..." ;;
  esac
done
