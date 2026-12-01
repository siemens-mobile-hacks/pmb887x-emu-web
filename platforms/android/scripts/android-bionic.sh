#!/bin/bash
# Runs the Android app's qemu (platforms/android/scripts/build-android-qemu.sh) on this Linux
# host, on Android's own bionic: the linker and libraries of Android 10's
# system image (API 29, the app's minSdk). x86_64 runs directly, with its
# interpreter pointed at that linker; arm64 runs under qemu-aarch64 (user
# mode), the image's /system as its root.
#
#   platforms/android/scripts/android-bionic.sh [x86_64] [arm64-v8a]     (default: both)
#     -> $WEB_BUILD/android-bionic/<abi>/qemu, a wrapper taking qemu's arguments
#
#   node tools/platform/page-proto-check.mjs --qemu build/android-bionic/x86_64/qemu
#   node tools/platform/page-proto-check.mjs --qemu build/android-bionic/arm64-v8a/qemu --secs 600
#
#   platforms/android/scripts/android-bionic.sh --wrap BIN OUT
#     -> OUT, a wrapper running another x86_64 build BIN the same way (the PGO
#        training of platforms/android/scripts/build-android-qemu.sh)
#
# Not a phone: no SELinux app domain, no W^X rules for app files, and the
# kernel is this host's. It catches what bionic changes (libc, the linker,
# setjmp, the coroutines) before a device is at hand (doc/native/android.md § 7).
# Needs debugfs (e2fsprogs) and patchelf; arm64 needs qemu-aarch64.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/platforms/android/scripts/android-sdk.sh"

IMG_REPO=https://dl.google.com/android/repository/sys-img/android
# the default (AOSP) images; Google's sys-img2-3.xml lists their SHA-1, these
# SHA-256 sums were taken from downloads that matched it (2026-11-30)
declare -A IMG_ZIP=([x86_64]=x86_64-29_r08-linux.zip [arm64-v8a]=arm64-v8a-29_r08.zip)
declare -A IMG_SHA=(
  [x86_64]=b5c3fda1f4b4931c30518d342e4ad5f7464945e0cdced3538d4ff2e12f7bf201
  [arm64-v8a]=7fd1610e16a69ac2e202278e82077de134ce404fe099d872019f69f3a340acdd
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
    # a GPT disk whose "super" partition holds the dynamic partitions: the
    # offset and size of "system" (system-as-root ext4) in its metadata
    read -r off len < <(python3 -I -c '
import struct, sys
f = open(sys.argv[1], "rb")
f.seek(512)
gpt = f.read(92)
lba, n, size = struct.unpack_from("<QII", gpt, 72)
f.seek(lba * 512)
for _ in range(n):
    e = f.read(size)
    if e[56:128].decode("utf-16le").rstrip("\0") == "super":
        sup = struct.unpack_from("<Q", e, 32)[0] * 512
        break
else:
    sys.exit("no super partition")
f.seek(sup + 3 * 4096)        # past the reserved bytes and both geometries
h = f.read(256)
assert struct.unpack_from("<I", h)[0] == 0x414C5030, "no LP metadata"
tables = struct.unpack_from("<I", h, 8)[0]
(po, pn, ps), (eo, en, es) = struct.unpack_from("<III", h, 80), struct.unpack_from("<III", h, 92)
f.seek(sup + 3 * 4096 + tables)
t = f.read(eo + en * es)
for i in range(pn):
    p = t[po + i * ps : po + (i + 1) * ps]
    first, count = struct.unpack_from("<II", p, 40)
    if p[:36].rstrip(b"\0") == b"system" and count == 1:
        sectors, _, start = struct.unpack_from("<QIQ", t, eo + first * es)
        print(sup + start * 512, sectors * 512)
        break
else:
    sys.exit("no one-extent system partition")' "$d/system.img")
    dd if="$d/system.img" of="$d/system.ext4" iflag=skip_bytes,count_bytes skip="$off" count="$len" bs=1M status=none
    rm "$d/system.img"
    # ownership cannot be kept without root: debugfs says so per file
    debugfs -R "rdump /system/lib64 $d/root/system" "$d/system.ext4" 2>&1 | grep -v -e '^debugfs' -e 'changing ownership' || true
    # bionic itself (libc, libm, libdl, the linker) is in the runtime APEX,
    # flattened in these images; /system links into its mount point
    mkdir -p "$d/root/apex"
    debugfs -R "rdump /system/apex/com.android.runtime.debug $d/root/apex" "$d/system.ext4" 2>&1 | grep -v -e '^debugfs' -e 'changing ownership' || true
    rm "$d/system.ext4"
    mv "$d/root/apex/com.android.runtime.debug" "$d/root/apex/com.android.runtime"
    ln -s ../../apex/com.android.runtime/bin/linker64 "$d/root/system/bin/linker64"
    find "$d/root/system/lib64" -maxdepth 1 -type l -lname '/apex/com.android.runtime/*' | while read -r l; do
      ln -sfn "../..$(readlink "$l")" "$l"
    done
    [ -f "$d/root/system/lib64/libc.so" ] || die "$zip: no libc.so in its runtime APEX"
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
  [ -f "$bin" ] || die "no $bin: platforms/android/scripts/build-android-qemu.sh $abi"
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
