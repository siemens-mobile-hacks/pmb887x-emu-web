# The Android SDK pieces the app and its qemu build need, sourced by
# platforms/android/scripts/build-android-qemu.sh and platforms/android/scripts/build-android.sh: the NDK, one
# SDK platform, build-tools and platform-tools (adb), unpacked into
# $ANDROID_SDK in the layout the Android Gradle plugin reads.
#
# Each zip is pinned by URL and SHA-256 and fetched directly, without
# sdkmanager, as scripts/setup-android-emu.sh fetches its pieces; using them
# is still subject to the Android SDK licence. Google's manifest
# (repository2-3.xml) lists SHA-1 sums; these SHA-256 sums were taken from
# downloads that matched them (2026-11-29).
#
# Expects BUILD (scripts/build-dirs.sh). Sets ANDROID_SDK, ANDROID_NDK,
# ANDROID_HOME, ANDROID_SDK_ROOT and NDK_TC (the NDK's llvm toolchain).

ANDROID_SDK="${ANDROID_SDK:-$BUILD/android-sdk}"
ANDROID_REPO=https://dl.google.com/android/repository
NDK_VER=30.0.16248370
NDK_ZIP=android-ndk-r30-linux.zip
NDK_SHA=753611f410d002cfcd3f3dc2ef49aad532089d3180b436c060a90bf0fcb64df2
PLATFORM_API=37.0
PLATFORM_ZIP=platform-37.0_r02.zip
PLATFORM_SHA=840b23e827f96e64aea4c89a1194aac3dc5f6bad37edb231c5c795d890330e8d
BUILD_TOOLS_VER=37.0.0
BUILD_TOOLS_ZIP=build-tools_r37_linux.zip
BUILD_TOOLS_SHA=01af179347cbcd9c208b7f8171f7b21f6dd1d2f85bcd15e88caa51d5d7b86060
PLATFORM_TOOLS_ZIP=platform-tools_r37.0.3-linux.zip
PLATFORM_TOOLS_SHA=214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1

ANDROID_NDK="$ANDROID_SDK/ndk/$NDK_VER"
ANDROID_PLATFORM="$ANDROID_SDK/platforms/android-$PLATFORM_API"
NDK_TC="$ANDROID_NDK/toolchains/llvm/prebuilt/linux-x86_64"
export ANDROID_HOME="$ANDROID_SDK" ANDROID_SDK_ROOT="$ANDROID_SDK"

android_fetch() {  # android_fetch <url> <file> <sha256>
  local url=$1 out=$2 sha=$3
  if [ ! -f "$out" ] || ! echo "$sha  $out" | sha256sum -c --quiet 2>/dev/null; then
    echo "downloading $url"
    mkdir -p "$(dirname "$out")"
    curl -fL --retry 3 -o "$out.part" "$url"
    echo "$sha  $out.part" | sha256sum -c --quiet
    mv "$out.part" "$out"
  fi
}

# a zip's single top directory becomes <dest>; keyed by the zip's name, so a
# changed pin unpacks again
android_unpack() {  # android_unpack <zip> <dest>
  local zip=$1 dest=$2 tmp
  [ "$(cat "$dest/.from" 2>/dev/null)" = "$(basename "$zip")" ] && return 0
  echo "unpacking $(basename "$zip") into $dest"
  rm -rf "$dest" "$dest.tmp"
  mkdir -p "$dest.tmp"
  unzip -q "$zip" -d "$dest.tmp"
  tmp=$(find "$dest.tmp" -mindepth 1 -maxdepth 1)
  [ "$(echo "$tmp" | wc -l)" = 1 ] || { echo "$zip: not one top directory" >&2; return 1; }
  mv "$tmp" "$dest"
  rmdir "$dest.tmp"
  basename "$zip" > "$dest/.from"
}

# The platform zip, unlike build-tools', has no package.xml: without one the
# Android Gradle plugin takes the platform for missing and sets out to
# install it. This is the manifest's entry for it, as an install records it.
android_platform_xml() {
  local f="$ANDROID_PLATFORM/package.xml"
  [ -f "$f" ] && return 0
  cat > "$f" <<XML
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<ns2:repository xmlns:ns2="http://schemas.android.com/repository/android/common/02" xmlns:sdk="http://schemas.android.com/sdk/android/repo/repository2/03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><license id="android-sdk-license" type="text"/><localPackage path="platforms;android-$PLATFORM_API" obsolete="false"><type-details xsi:type="sdk:platformDetailsType"><api-level>$PLATFORM_API</api-level><codename></codename><extension-level>22</extension-level><base-extension>true</base-extension><layoutlib api="15"/></type-details><revision><major>2</major></revision><display-name>Android SDK Platform $PLATFORM_API</display-name><uses-license ref="android-sdk-license"/></localPackage></ns2:repository>
XML
}

android_sdk_install() {
  local dl="$ANDROID_SDK/downloads"
  android_fetch "$ANDROID_REPO/$NDK_ZIP" "$dl/$NDK_ZIP" "$NDK_SHA"
  android_fetch "$ANDROID_REPO/$PLATFORM_ZIP" "$dl/$PLATFORM_ZIP" "$PLATFORM_SHA"
  android_fetch "$ANDROID_REPO/$BUILD_TOOLS_ZIP" "$dl/$BUILD_TOOLS_ZIP" "$BUILD_TOOLS_SHA"
  android_fetch "$ANDROID_REPO/$PLATFORM_TOOLS_ZIP" "$dl/$PLATFORM_TOOLS_ZIP" "$PLATFORM_TOOLS_SHA"
  android_unpack "$dl/$NDK_ZIP" "$ANDROID_NDK"
  android_unpack "$dl/$PLATFORM_ZIP" "$ANDROID_PLATFORM"
  android_platform_xml
  android_unpack "$dl/$BUILD_TOOLS_ZIP" "$ANDROID_SDK/build-tools/$BUILD_TOOLS_VER"
  android_unpack "$dl/$PLATFORM_TOOLS_ZIP" "$ANDROID_SDK/platform-tools"
}
