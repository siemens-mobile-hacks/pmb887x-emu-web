#!/bin/bash
# The Android app's qemu (doc/android.md § 3): this fork's qemu-system-arm
# with -display page, cross-built with the NDK for each ABI and linked
# statically against glib, pixman and libslirp, so the one file the app runs
# needs nothing but the system's libc.
#
#   scripts/build-android-qemu.sh [arm64-v8a] [x86_64]     (default: both)
#     -> $WEB_BUILD/android-qemu/<abi>/libqemu-system-arm.so
#
# The app ships that file in jniLibs: Android extracts it into the app's
# native library directory, the one place an app may execute a file from
# (android/app/build.gradle.kts). QEMU_SRC builds another qemu tree, as for
# the native builds (scripts/build-dirs.sh).
#
# What Android needs beyond a Linux build:
# - libslirp reads the host's DNS servers from /etc/resolv.conf, which
#   Android lacks: scripts/android/libslirp-resolv-conf.patch takes the file
#   from SLIRP_RESOLV_CONF, which the app writes.
# - On arm64, bionic's longjmp checks a cookie that qemu's sigaltstack
#   coroutines (bionic has no ucontext) trip over: qemu links the checks-free
#   setjmp in scripts/android/setjmp-aarch64, as Termux's qemu does.
# - The bionic fixes in qemu's own sources are commits on the fork's branch.
#
# PGO=1 (the default) builds both ABIs with a profile and ThinLTO: an
# instrumented x86_64 build boots the page's presets on Android's bionic on
# this host (scripts/android-bionic.sh --wrap, tools/android-pgo-train.mjs),
# each for PGO_GUEST seconds of guest time, so a loaded host trains on as
# much of each boot as a quiet one, and the profile it writes serves arm64 as
# well, whose hot files match it but for the TCG backend. On the Motorola One 5G Ace it ran stopwatch 6 % and
# the KE970's boot 14 % faster (doc/android.md section 7). The profile is
# kept until qemu's tree, this script or the training changes; it needs node,
# debugfs, patchelf and the presets' 470 MB. PGO=0 builds without it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/scripts/android-sdk.sh"
SRC="$QEMU_SRC_DIR"

API=29   # minSdk (android/app/build.gradle.kts). From 29 on the NDK makes
         # ELF TLS, not emulated TLS, and crtbegin aligns it as bionic wants
GLIB_VER=2.90.2
GLIB_SHA=edf473b4f5ee70a31d2410622ee605dc4a2c8c46dbc0ec53c9abbaf3960232fd
PIXMAN_VER=0.46.4
PIXMAN_SHA=a098c33924754ad43f981b740f6d576c70f9ed1006e12221b1845431ebce1239
SLIRP_VER=4.9.7
SLIRP_SHA=d2567fa06a6357c7755d61c67293b2c0bf069b3f2173bde6b76cf768529a1938

DEPS="$BUILD/android-deps"
OUT="$BUILD/android-qemu"
ABIS=("$@")
[ ${#ABIS[@]} -gt 0 ] || ABIS=(arm64-v8a x86_64)

[ -e "$SRC/.git" ] || git -C "$ROOT" submodule update --init qemu
android_sdk_install

DL="$DEPS/downloads"
android_fetch "https://download.gnome.org/sources/glib/${GLIB_VER%.*}/glib-$GLIB_VER.tar.xz" \
  "$DL/glib-$GLIB_VER.tar.xz" "$GLIB_SHA"
android_fetch "https://www.cairographics.org/releases/pixman-$PIXMAN_VER.tar.xz" \
  "$DL/pixman-$PIXMAN_VER.tar.xz" "$PIXMAN_SHA"
android_fetch "https://gitlab.freedesktop.org/slirp/libslirp/-/archive/v$SLIRP_VER/libslirp-v$SLIRP_VER.tar.gz" \
  "$DL/libslirp-v$SLIRP_VER.tar.gz" "$SLIRP_SHA"

# a source tree per tarball, patched once
unpack_src() {  # unpack_src <tarball> <dir it creates> [patch]
  local tar=$1 dir=$2 patch=${3:-} stamp
  stamp="$(basename "$tar")"
  [ -z "$patch" ] || stamp+=" $(basename "$patch") $(sha256sum "$patch" | cut -c1-16)"
  if [ "$(cat "$DEPS/src/$dir/.from" 2>/dev/null)" != "$stamp" ]; then
    rm -rf "${DEPS:?}/src/$dir"
    mkdir -p "$DEPS/src"
    tar -xf "$tar" -C "$DEPS/src"
    [ -z "$patch" ] || patch -d "$DEPS/src/$dir" -p1 -s < "$patch"
    echo "$stamp" > "$DEPS/src/$dir/.from"
  fi
}
unpack_src "$DL/glib-$GLIB_VER.tar.xz" "glib-$GLIB_VER"
unpack_src "$DL/pixman-$PIXMAN_VER.tar.xz" "pixman-$PIXMAN_VER"
unpack_src "$DL/libslirp-v$SLIRP_VER.tar.gz" "libslirp-v$SLIRP_VER" "$ROOT/scripts/android/libslirp-resolv-conf.patch"

LDFLAGS_ANDROID="-Wl,-z,max-page-size=16384"   # devices with 16 KB pages
# what every build here is made with besides its sources: the NDK (its pins
# are in android-sdk.sh) and scripts/android/, whose setjmp archive the link
# reaches only through a flag ninja does not track
TOOLCHAIN="NDK $NDK_VER $(cat "$ROOT/scripts/android-sdk.sh" "$ROOT"/scripts/android/*.patch \
  "$ROOT"/scripts/android/setjmp-aarch64/* | sha256sum | cut -c1-16)"
PGO=${PGO:-1}
PGO_DIR="$DEPS/pgo"
# the page's presets (site/fullflashes.js): board, then each file and its SHA-256
PRESETS_URL=https://git.siepatch.dev/api/v1/repos/siepatch/fullflashes/raw
# every preset's boot to its idle home screen, and 15 s or more there
PGO_GUEST=40
PGO_TRAIN=(
  "siemens-cx70 CX70v56lg3.bin c09757db1e7ee6c47bfc09bd8e1aa7a8264d71da0969921e7fa92271b57612ff"
  "siemens-el71 EL71v41lg91.bin edd28e68f70071bbed4d25ee396a8d83cb54ee8f5cc2561a394695a68748abe0"
  "siemens-sl65 SL65v49lg1_TIM.bin f12958e9500d0e2eb6c7d20750d956037f8022c72b8930e7191f5ae2bdf8a6ee"
  "siemens-s75 S75v40lg1.bin ac28e7b1744c4413702f8be815f9d3fb0de51abb1ceb10b04b3f77530cd177d9"
  "lg-ke800 KE800v11b.bin 8393d82336bb380efcba2037844633682af0d3fc88af44c5ced05421dbd16137 KE800v11b.bin.cfi-efa c1c79e8f006ad6ceb119ef28e703ca643e5d9ba76fa3c1fc067fcea0935aeb6f"
  "lg-ke970 KE970v10d.bin 87ea47f6b1cf9dde68d34ad3567840fa53f4a06bf747ad5b77eb907b4e652e55 KE970v10d.bin.cfi-efa 55ba7207e818b6c30b2b3cdcc2d726a3baee76554fe98e56a88e5e85007df43f"
)

# deps_abi <abi>: glib, pixman and libslirp for it; sets cc, cxx, dir and
# extra_ld for qemu_abi
deps_abi() {
  local abi=$1 triple cpu
  case "$abi" in
    arm64-v8a) triple=aarch64-linux-android; cpu=aarch64 ;;
    x86_64) triple=x86_64-linux-android; cpu=x86_64 ;;
    *) echo "$(basename "$0"): no ABI $abi (arm64-v8a, x86_64)" >&2; exit 2 ;;
  esac
  dir="$DEPS/$abi" cc="$NDK_TC/bin/$triple$API-clang" cxx="$NDK_TC/bin/$triple$API-clang++"
  local prefix="$DEPS/$abi/prefix"
  mkdir -p "$dir" "$prefix"
  # The prefix holds static libraries only, and their private dependencies
  # must be on qemu's link line: pkg-config answers --static always. (qemu's
  # own prefer_static links bionic's libc statically too, which it must not.)
  printf '#!/bin/sh\nexec pkg-config --static "$@"\n' > "$dir/pkg-config"
  chmod +x "$dir/pkg-config"
  export PKG_CONFIG="$dir/pkg-config" PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=

  local cross="$dir/cross.ini"
  cat > "$cross" <<EOF
[binaries]
c = '$cc'
cpp = '$cxx'
ar = '$NDK_TC/bin/llvm-ar'
nm = '$NDK_TC/bin/llvm-nm'
ranlib = '$NDK_TC/bin/llvm-ranlib'
strip = '$NDK_TC/bin/llvm-strip'
pkg-config = 'pkg-config'

[built-in options]
c_args = ['-fPIC']
cpp_args = ['-fPIC']
c_link_args = ['$LDFLAGS_ANDROID']
cpp_link_args = ['$LDFLAGS_ANDROID']

[properties]
pkg_config_libdir = '$prefix/lib/pkgconfig'

[host_machine]
system = 'android'
cpu_family = '$cpu'
cpu = '$cpu'
endian = 'little'
EOF

  # meson_dep <name> <source dir> <options...>: built once per pin and ABI
  meson_dep() {
    local name=$1 src=$2
    shift 2
    local b="$dir/build-$name" stamp="$(cat "$src/.from") API $API $TOOLCHAIN $*"
    if [ "$(cat "$b/.done" 2>/dev/null)" != "$stamp" ]; then
      rm -rf "$b"
      meson setup "$b" "$src" --cross-file "$cross" --prefix "$prefix" --libdir lib \
        -Dbuildtype=release -Ddefault_library=static --wrap-mode=default "$@"
      meson install -C "$b" --quiet
      echo "$stamp" > "$b/.done"
    fi
  }
  meson_dep glib "$DEPS/src/glib-$GLIB_VER" \
    -Dtests=false -Dintrospection=disabled -Dnls=disabled -Dselinux=disabled \
    -Dxattr=false -Dlibmount=disabled -Dman-pages=disabled -Ddocumentation=false \
    -Dsysprof=disabled -Dlibelf=disabled -Dglib_debug=disabled \
    --force-fallback-for=libffi,libpcre2-8,zlib
  meson_dep pixman "$DEPS/src/pixman-$PIXMAN_VER" \
    -Dtests=disabled -Ddemos=disabled -Dgtk=disabled -Dlibpng=disabled -Dopenmp=disabled
  meson_dep slirp "$DEPS/src/libslirp-v$SLIRP_VER"

  extra_ld="$LDFLAGS_ANDROID"
  if [ "$abi" = arm64-v8a ]; then
    local sj="$dir/setjmp"
    mkdir -p "$sj/private"
    for f in "$ROOT"/scripts/android/setjmp-aarch64/private-*.h; do
      cp "$f" "$sj/private/$(basename "${f#*/private-}")"
    done
    "$cc" -fPIC -I"$sj" -c "$ROOT/scripts/android/setjmp-aarch64/setjmp.S" -o "$sj/setjmp.o"
    "$NDK_TC/bin/llvm-ar" rcs "$sj/libandroid-setjmp.a" "$sj/setjmp.o"
    extra_ld+=" -L$sj -l:libandroid-setjmp.a"
  fi
}

# qemu_abi <build dir> <cflags> <ldflags> <stamp> [configure options...]:
# qemu-system-arm for the ABI deps_abi set up
qemu_abi() {
  local qb=$1 cflags=$2 ldflags=$3 conf
  shift 3
  mkdir -p "$qb"
  # one configure per tree, ABI and option set, as build-native.sh keeps its dir
  conf="$(realpath "$SRC") $(sha256sum "$0" | cut -c1-16) API $API $TOOLCHAIN $*"
  shift
  if [ ! -f "$qb/build.ninja" ] || [ "$(cat "$qb/.src" 2>/dev/null)" != "$conf" ]; then
    rm -rf "$qb"
    mkdir -p "$qb"
    (cd "$qb" && "$SRC/configure" \
      --cross-prefix="$NDK_TC/bin/llvm-" --cc="$cc" --cxx="$cxx" --objcc="$cc" --host-cc=cc \
      --target-list=arm-softmmu --without-default-features -Dbuildtype=release \
      --disable-werror --disable-docs --disable-install-blobs --disable-qom-cast-debug \
      --disable-tools --enable-trace-backends=nop --audio-drv-list= \
      --enable-tcg --enable-pixman --enable-slirp \
      --extra-cflags="$cflags" --extra-ldflags="$extra_ld $ldflags" "$@")
    echo "$conf" > "$qb/.src"
  fi
  ninja -C "$qb" qemu-system-arm
}

# the profile in $PGO_DIR/qemu.profdata, trained again when its key changes
pgo_profile() {
  local key
  key="$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo "$SRC") $(git -C "$SRC" diff HEAD 2>/dev/null | sha256sum | cut -c1-12)"
  key+=" $(cat "$0" "$ROOT/tools/android-pgo-train.mjs" | sha256sum | cut -c1-16) $TOOLCHAIN"
  [ "$(cat "$PGO_DIR/qemu.profdata.key" 2>/dev/null)" = "$key" ] && return 0
  local train=() t
  for t in "${PGO_TRAIN[@]}"; do
    set -- $t
    train+=("$1=$PGO_DIR/flashes/$2")
    shift
    while [ $# -gt 0 ]; do
      android_fetch "$PRESETS_URL/$1" "$PGO_DIR/flashes/$1" "$2"
      shift 2
    done
  done
  deps_abi x86_64
  rm -rf "$PGO_DIR/raw"
  mkdir -p "$PGO_DIR/raw"
  qemu_abi "$dir/qemu-build-pgo-gen" "-fprofile-generate=$PGO_DIR/raw" "-fprofile-generate" gen
  "$ROOT/scripts/android-bionic.sh" --wrap "$dir/qemu-build-pgo-gen/qemu-system-arm" "$PGO_DIR/qemu-gen"
  node "$ROOT/tools/android-pgo-train.mjs" --qemu "$PGO_DIR/qemu-gen" --guest "$PGO_GUEST" "${train[@]}"
  "$NDK_TC/bin/llvm-profdata" merge -o "$PGO_DIR/qemu.profdata" "$PGO_DIR"/raw/*.profraw
  echo "$key" > "$PGO_DIR/qemu.profdata.key"
}

build_abi() {
  local abi=$1
  deps_abi "$abi"
  if [ "$PGO" = 1 ]; then
    qemu_abi "$dir/qemu-build" "-fprofile-use=$PGO_DIR/qemu.profdata -Wno-profile-instr-unprofiled -Wno-profile-instr-out-of-date -Wno-backend-plugin" "" \
      "pgo $(cat "$PGO_DIR/qemu.profdata.key")" -Db_lto=true -Db_lto_mode=thin
  else
    qemu_abi "$dir/qemu-build" "" "" plain
  fi
  mkdir -p "$OUT/$abi"
  "$NDK_TC/bin/llvm-strip" -o "$OUT/$abi/libqemu-system-arm.so" "$dir/qemu-build/qemu-system-arm"
  echo "$abi: $OUT/$abi/libqemu-system-arm.so ($(stat -c %s "$OUT/$abi/libqemu-system-arm.so") bytes)"
}

[ "$PGO" = 1 ] && pgo_profile
for abi in "${ABIS[@]}"; do
  build_abi "$abi"
done
