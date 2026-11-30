#!/bin/bash
# Runs the Android app's qemu (scripts/build-android-qemu.sh) on this Linux
# host, on Android's own bionic: the linker and libraries of Android 9's
# system image (API 28, the app's minSdk). x86_64 runs directly, with its
# interpreter pointed at that linker; arm64 runs under qemu-aarch64 (user
# mode), the image's /system as its root.
#
#   scripts/android-bionic.sh [x86_64] [arm64-v8a]     (default: both)
#     -> $WEB_BUILD/android-bionic/<abi>/qemu, a wrapper taking qemu's arguments
#
#   node tools/page-proto-check.mjs --qemu build/android-bionic/x86_64/qemu
#   node tools/page-proto-check.mjs --qemu build/android-bionic/arm64-v8a/qemu --secs 600
#
#   scripts/android-bionic.sh --wrap BIN OUT
#     -> OUT, a wrapper running another x86_64 build BIN the same way (the PGO
#        training of scripts/build-android-qemu.sh)
#
# Not a phone: no SELinux app domain, no W^X rules for app files, and the
# kernel is this host's. It catches what bionic changes (libc, the linker,
# setjmp, the coroutines) before a device is at hand (doc/android.md § 7).
# Needs debugfs (e2fsprogs) and patchelf; arm64 needs qemu-aarch64.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/scripts/android-sdk.sh"

IMG_REPO=https://dl.google.com/android/repository/sys-img/android
# the default (AOSP) images; Google's sys-img2-3.xml lists their SHA-1, these
# SHA-256 sums were taken from downloads that matched it (2026-11-29)
declare -A IMG_ZIP=([x86_64]=x86_64-28_r04.zip [arm64-v8a]=arm64-v8a-28_r02.zip)
declare -A IMG_SHA=(
  [x86_64]=ff6ce81aa1424951a214da5f392f8e12382de46d33c08aeaa5d21caba6a39b62
  [arm64-v8a]=86844d2edf6ba7c7f11261f6be3fb37788c985cfcf3b8924cfe9f57a1ccbc0a9
)
DIR="$BUILD/android-bionic"
QEMU_OUT="$BUILD/android-qemu"

die() { echo "$(basename "$0"): $*" >&2; exit 1; }
command -v debugfs >/dev/null || die "no debugfs (e2fsprogs)"

# the image's linker and libraries under $DIR/<abi>/root
root() {
  local abi=$1 zip=${IMG_ZIP[$1]} d="$DIR/$1" off
  [ -n "$zip" ] || die "no ABI $abi (x86_64, arm64-v8a)"
  android_fetch "$IMG_REPO/$zip" "$DIR/downloads/$zip" "${IMG_SHA[$abi]}"
  if [ "$(cat "$d/root/.from" 2>/dev/null)" != "$zip" ]; then
    rm -rf "$d"
    mkdir -p "$d/root/system/bin"
    unzip -q -j "$DIR/downloads/$zip" "$abi/system.img" -d "$d"
    # a GPT disk whose one partition (system-as-root ext4) starts at 1 MiB
    off=$(python3 -I -c '
import sys
f = open(sys.argv[1], "rb")
f.seek(0x100000 + 1024 + 0x38)
print(0x100000 if f.read(2) == b"\x53\xef" else 0)' "$d/system.img")
    [ "$off" != 0 ] || die "$zip: no ext4 at 1 MiB"
    dd if="$d/system.img" of="$d/system.ext4" bs=1M skip=1 status=none
    rm "$d/system.img"
    # ownership cannot be kept without root: debugfs says so per file
    debugfs -R "rdump /system/lib64 $d/root/system" "$d/system.ext4" 2>&1 | grep -v -e '^debugfs' -e 'changing ownership' || true
    debugfs -R "dump /system/bin/linker64 $d/root/system/bin/linker64" "$d/system.ext4" 2>&1 | grep -v '^debugfs' || true
    rm "$d/system.ext4"
    chmod +x "$d/root/system/bin/linker64"
    [ -f "$d/root/system/lib64/libc.so" ] || die "$zip: no libc.so in its /system/lib64"
    echo "$zip" > "$d/root/.from"
  fi
}

# wrap_x86_64 <bin> <wrapper>: a copy of bin beside the wrapper, its
# interpreter the image's linker
wrap_x86_64() {
  local d="$DIR/x86_64" out=$2
  command -v patchelf >/dev/null || die "no patchelf"
  cp "$1" "$out.bin"
  patchelf --set-interpreter "$d/root/system/bin/linker64" "$out.bin"
  printf '#!/bin/sh\nLD_LIBRARY_PATH=%s/root/system/lib64 exec %s "$@"\n' "$d" "$(realpath "$out.bin")" > "$out"
  chmod +x "$out"
}

setup() {
  local abi=$1 d="$DIR/$1"
  local bin="$QEMU_OUT/$abi/libqemu-system-arm.so"
  [ -f "$bin" ] || die "no $bin: scripts/build-android-qemu.sh $abi"
  root "$abi"
  if [ "$abi" = x86_64 ]; then
    wrap_x86_64 "$bin" "$d/qemu"
  else
    command -v qemu-aarch64 >/dev/null || die "no qemu-aarch64 (qemu-user)"
    printf '#!/bin/sh\nexec qemu-aarch64 -L %s/root %s "$@"\n' "$d" "$bin" > "$d/qemu"
  fi
  chmod +x "$d/qemu"
  echo "$abi: $d/qemu ($("$d/qemu" -version | head -1))"
}

if [ "${1:-}" = --wrap ]; then
  [ $# -eq 3 ] || die "usage: --wrap BIN OUT"
  root x86_64
  wrap_x86_64 "$2" "$3"
  exit 0
fi

ABIS=("$@")
[ ${#ABIS[@]} -gt 0 ] || ABIS=(x86_64 arm64-v8a)
for abi in "${ABIS[@]}"; do
  setup "$abi"
done
