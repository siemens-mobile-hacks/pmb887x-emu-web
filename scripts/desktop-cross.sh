# The cross toolchains and libraries the desktop app's Windows and macOS
# qemu builds take (doc/native-ui.md, section 10), sourced by
# scripts/build-desktop.sh.  Each download is pinned by URL and SHA-256 and
# unpacked into $CROSS (default $BUILD/desktop-deps) once.
#
# Windows: llvm-mingw (the toolchain upstream's Docker image uses,
# pmb887x-emu/docker/Dockerfile.windows) and MSYS2's CLANG64/CLANGARM64
# builds of qemu's libraries, the packages that Dockerfile installs minus
# GTK and SDL.  The sums are those of MSYS2's clang64.db/clangarm64.db
# (2026-11-29) and of GitHub's release digest for llvm-mingw.
#
# macOS: zig, whose cc carries macOS's libc headers and a libSystem stub,
# so no Apple SDK is downloaded or needed.  What zig lacks is written here
# as stubs naming the system's own libraries: the one CoreFoundation
# function qemu's darwin main calls (CFRunLoopRun), and what glib calls in
# /usr/lib/libiconv.2.dylib.  zlib, libffi, glib (pcre2 and proxy-libintl
# from its own pinned wraps), pixman and slirp are built static from
# release tarballs: glib and zlib at the pins of scripts/build-deps.sh,
# pixman checked against cairographics.org's sha512, libffi against
# GitHub's release digest, slirp at the sum of GitLab's v4.9.7 archive
# (2026-11-29).
#
# Expects BUILD (scripts/build-dirs.sh).

CROSS="${DESKTOP_CROSS:-$BUILD/desktop-deps}"
CROSS_DL="$CROSS/downloads"

LLVM_MINGW_VER=20261020
LLVM_MINGW_TAR="llvm-mingw-$LLVM_MINGW_VER-ucrt-ubuntu-22.04-x86_64.tar.xz"
LLVM_MINGW_SHA=55064b60b991a1e1e8090b8c2f84e82b22cfe5903d12c159d65064cf5e8ae335

MSYS2_MIRRORS=(https://repo.msys2.org/mingw https://mirror.msys2.org/mingw)
# glib and what it needs, pixman and slirp (qemu builds libfdt from its own
# subproject)
MSYS2_X64=(
  "mingw-w64-clang-x86_64-gettext-runtime-1.0-1-any.pkg.tar.zst 6f22a64727816c9d9c8289bac9493a3c50691da678de22489d0545114568bb90"
  "mingw-w64-clang-x86_64-glib2-2.90.2-1-any.pkg.tar.zst 02b358529e745d5c6d72aa391f91b0a135da5438825e9fb4c4e5fc2256038cfa"
  "mingw-w64-clang-x86_64-libffi-3.8.2-1-any.pkg.tar.zst e401c8efee63e5ce76b977545f7e2ff4cc35c706a69b9c11d8888c611291d52f"
  "mingw-w64-clang-x86_64-libiconv-1.19.1-1-any.pkg.tar.zst 8d16ca846553838f36ea4098dc543e0261bc248f77228d6765f3419a2dfd48da"
  "mingw-w64-clang-x86_64-libslirp-4.9.7-2-any.pkg.tar.zst 7ead1e02a57b53e95ec9c98b8d98d5ff8c22ffa5c735144a531766cd1843e39b"
  "mingw-w64-clang-x86_64-libwinpthread-14.0.0.r598.ge3d18511f-1-any.pkg.tar.zst 117d14b88ae27e1de1374ca49f32c37cb6c3d7631507220f4396a000c4c8c48c"
  "mingw-w64-clang-x86_64-pcre2-10.49-2-any.pkg.tar.zst e85d1a750adace50e929b9fcd99f41b7bf6850b50f3a2eed52684233329c9826"
  "mingw-w64-clang-x86_64-pixman-0.46.4-3-any.pkg.tar.zst 1104bac77fb10bba4ddfd83c6220149e0a7e56127f9f57c7946c2d0299c9b8a3"
  "mingw-w64-clang-x86_64-zlib-1.4-2-any.pkg.tar.zst 346b9f1fec4339ed3a7ca0280de060bdfe8e52294193331c40629ca741a9b109"
)
MSYS2_ARM64=(
  "mingw-w64-clang-aarch64-gettext-runtime-1.0-1-any.pkg.tar.zst b5364a7c78cc4b73273a4a28e07e3c6d9cc8ec0ce269527409d944ab1c8f5a70"
  "mingw-w64-clang-aarch64-glib2-2.90.2-1-any.pkg.tar.zst f702b15f318221cb42dfebd0510155fd9a6b64056cc9ae875f00bdf08b54c6f6"
  "mingw-w64-clang-aarch64-libffi-3.8.2-1-any.pkg.tar.zst cfceedef2be02749d1a0221a10543b7080b58c347a01522d854f6df28c008349"
  "mingw-w64-clang-aarch64-libiconv-1.19.1-1-any.pkg.tar.zst 71091b7681d3e94820422793a8c23b612d52b1a858615d95acbb389cd3dd7206"
  "mingw-w64-clang-aarch64-libslirp-4.9.7-2-any.pkg.tar.zst e1fd34bd8f33195fb6c385e368ff2469c3f9e87b5b196c5cbaae8a5b286ff8ed"
  "mingw-w64-clang-aarch64-libwinpthread-14.0.0.r598.ge3d18511f-1-any.pkg.tar.zst fc3af1aaa693a3c63d2b3e02709c5644070e5525b5ec48814d01d9ef9333f44c"
  "mingw-w64-clang-aarch64-pcre2-10.49-2-any.pkg.tar.zst aaf8c4ade10e86f702cf3e5844363826ebb4c548bef83529b40053cbc119c6c1"
  "mingw-w64-clang-aarch64-pixman-0.46.4-3-any.pkg.tar.zst c9bf9c5ab01e23a3bf775703be86fc70142431433ce286b06b50956a2b1af9b8"
  "mingw-w64-clang-aarch64-zlib-1.4-2-any.pkg.tar.zst ff28742649461c300f8817cc106252ad817aab9611f391c8112ba73f30dafa70"
)

# cross_fetch <file> <sha256> <url>...: the first URL that answers, checked
# against its pinned sha256 before anything unpacks it; prints the path
cross_fetch() {
  local file=$1 sum=$2 url
  shift 2
  local out="$CROSS_DL/$file"
  mkdir -p "$CROSS_DL"
  if [ -f "$out" ] && echo "$sum  $out" | sha256sum -c --quiet - >/dev/null 2>&1; then
    echo "$out"
    return
  fi
  for url in "$@"; do
    echo "desktop-cross: fetching $url" >&2
    curl -fsSL --retry 3 -o "$out.part" "$url" && break
  done
  if ! echo "$sum  $out.part" | sha256sum -c --quiet - >/dev/null 2>&1; then
    echo "desktop-cross: $file does not match its pinned sha256" >&2
    rm -f "$out.part"
    return 1
  fi
  mv "$out.part" "$out"
  echo "$out"
}

# llvm-mingw, unpacked; sets MINGW_TC (its root, bin/ holds <triple>-clang)
cross_llvm_mingw() {
  MINGW_TC="$CROSS/llvm-mingw-$LLVM_MINGW_VER"
  [ -x "$MINGW_TC/bin/x86_64-w64-mingw32-clang" ] && return
  local tar
  tar="$(cross_fetch "$LLVM_MINGW_TAR" "$LLVM_MINGW_SHA" \
    "https://github.com/mstorsjo/llvm-mingw/releases/download/$LLVM_MINGW_VER/$LLVM_MINGW_TAR")" || return 1
  rm -rf "$MINGW_TC.part"
  mkdir -p "$MINGW_TC.part"
  tar -xJf "$tar" -C "$MINGW_TC.part" --strip-components=1
  mv "$MINGW_TC.part" "$MINGW_TC"
}

# cross_msys2 x64|arm64: MSYS2's packages unpacked into one prefix; sets
# MSYS2_PREFIX (its clang64/ or clangarm64/, what the .pc files call
# /clang64) and MSYS2_SYSROOT (its parent)
cross_msys2() {
  local arch=$1 repo pkgs entry file sum m urls
  case "$arch" in
    x64) repo=clang64; pkgs=("${MSYS2_X64[@]}") ;;
    arm64) repo=clangarm64; pkgs=("${MSYS2_ARM64[@]}") ;;
    *) echo "desktop-cross: no MSYS2 set for $arch" >&2; return 1 ;;
  esac
  MSYS2_SYSROOT="$CROSS/msys2-$arch"
  MSYS2_PREFIX="$MSYS2_SYSROOT/$repo"
  local stamp="$MSYS2_SYSROOT/.pkgs" want
  want="$(printf '%s\n' "${pkgs[@]}")"
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] && return
  rm -rf "$MSYS2_SYSROOT"
  mkdir -p "$MSYS2_SYSROOT"
  for entry in "${pkgs[@]}"; do
    read -r file sum <<<"$entry"
    urls=()
    for m in "${MSYS2_MIRRORS[@]}"; do urls+=("$m/$repo/$file"); done
    file="$(cross_fetch "$file" "$sum" "${urls[@]}")" || return 1
    tar --zstd -xf "$file" -C "$MSYS2_SYSROOT" "$repo"
  done
  echo "$want" > "$stamp"
}

ZIG_VER=0.17.1
ZIG_TAR="zig-x86_64-linux-$ZIG_VER.tar.xz"
ZIG_SHA=3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a
# the app's floor: Electron 45's binaries and Info.plist ask for macOS 13
MAC_MIN=13.0
MAC_ZLIB="zlib-1.3.2.tar.xz d7a0654783a4da529d1bb793b7ad9c3318020af77667bcae35f95d0e42a792f3 https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.xz"
MAC_FFI="libffi-3.5.2.tar.gz f3a3082a23b37c293a4fcd1053147b371f2ff91fa7ea1b2a52e335676bac82dc https://github.com/libffi/libffi/releases/download/v3.5.2/libffi-3.5.2.tar.gz"
MAC_GLIB="glib-2.84.0.tar.xz f8823600cb85425e2815cfad82ea20fdaa538482ab74e7293d58b3f64a5aff6a https://download.gnome.org/sources/glib/2.84/glib-2.84.0.tar.xz"
MAC_PIXMAN="pixman-0.46.4.tar.xz a098c33924754ad43f981b740f6d576c70f9ed1006e12221b1845431ebce1239 https://www.cairographics.org/releases/pixman-0.46.4.tar.xz"
MAC_SLIRP="libslirp-v4.9.7.tar.gz d2567fa06a6357c7755d61c67293b2c0bf069b3f2173bde6b76cf768529a1938 https://gitlab.freedesktop.org/slirp/libslirp/-/archive/v4.9.7/libslirp-v4.9.7.tar.gz"

# zig, unpacked; sets ZIG
cross_zig() {
  local dir="$CROSS/zig-$ZIG_VER" tar
  ZIG="$dir/zig"
  export ZIG_GLOBAL_CACHE_DIR="$CROSS/zig-cache"
  [ -x "$ZIG" ] && return
  tar="$(cross_fetch "$ZIG_TAR" "$ZIG_SHA" "https://ziglang.org/download/$ZIG_VER/$ZIG_TAR")" || return 1
  rm -rf "$dir.part"
  mkdir -p "$dir.part"
  tar -xJf "$tar" -C "$dir.part" --strip-components=1
  mv "$dir.part" "$dir"
}

# mac_src <pin>: a pinned source tarball unpacked afresh under $MAC/src;
# prints its directory
mac_src() {
  local file sum url tar top
  read -r file sum url <<<"$1"
  tar="$(cross_fetch "$file" "$sum" "$url")" || return 1
  mkdir -p "$MAC/src"
  top="$(tar -tf "$tar" | head -1 | cut -d/ -f1)"
  rm -rf "${MAC:?}/src/$top"
  tar -xf "$tar" -C "$MAC/src"
  echo "$MAC/src/$top"
}

# the system libraries zig has no stub for: text stubs of what is called
mac_stub() {  # <file> <install name> <compatibility version> <symbols>
  local targets="[ x86_64-macos, arm64-macos, arm64e-macos ]"
  printf '%s\n' '--- !tapi-tbd' 'tbd-version:     4' "targets:         $targets" \
    "install-name:    '$2'" 'current-version: 1.0' "compatibility-version: $3" 'exports:' \
    "  - targets:         $targets" "    symbols:         [ $4 ]" '...' > "$1"
}
mac_stubs() {
  local sdk="$MAC/sdk"
  mkdir -p "$sdk/Frameworks/CoreFoundation.framework/Headers" "$sdk/lib"
  mac_stub "$sdk/Frameworks/CoreFoundation.framework/CoreFoundation.tbd" \
    /System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation 150 _CFRunLoopRun
  echo 'void CFRunLoopRun(void);' > "$sdk/Frameworks/CoreFoundation.framework/Headers/CoreFoundation.h"
  mac_stub "$sdk/lib/libiconv.tbd" /usr/lib/libiconv.2.dylib 7 \
    "_iconv, _iconv_open, _iconv_close, _iconvctl"
  # BSD's pty functions, in zig's libSystem stub, declared where macOS does
  mkdir -p "$sdk/include"
  printf '%s\n' '#include <termios.h>' '#include <sys/ioctl.h>' \
    'int openpty(int *, int *, char *, struct termios *, struct winsize *);' \
    'int forkpty(int *, char *, struct termios *, struct winsize *);' 'int login_tty(int);' \
    > "$sdk/include/util.h"
}

# the compiler and binutils as <triple>-<tool> commands, for configure
# scripts and meson alike.  zig's libSystem stub has the newest macOS's
# functions; a call to one newer than MAC_MIN, unless behind an availability
# check, stops the build here instead of the binary on an older macOS.
mac_tools() {
  local triple=$1 target=$2 bin="$MAC/bin" t
  mkdir -p "$bin"
  for t in cc c++; do
    printf '#!/bin/sh\nexec %q %s -target %s -F%q -L%q -idirafter %q -Werror=unguarded-availability-new "$@"\n' \
      "$ZIG" "$t" "$target" "$MAC/sdk/Frameworks" "$MAC/sdk/lib" "$MAC/sdk/include" > "$bin/$triple-$t"
  done
  printf '#!/bin/sh\nexec %q ar "$@"\n' "$ZIG" > "$bin/$triple-ar"
  printf '#!/bin/sh\nexec %q ranlib "$@"\n' "$ZIG" > "$bin/$triple-ranlib"
  for t in nm strip objcopy objdump; do
    printf '#!/bin/sh\nexec llvm-%s "$@"\n' "$t" > "$bin/$triple-$t"
  done
  printf '#!/bin/sh\nPKG_CONFIG_LIBDIR=%q exec pkg-config --static "$@"\n' "$MAC_PREFIX/lib/pkgconfig" \
    > "$bin/$triple-pkg-config"
  chmod +x "$bin"/*
  printf '%s\n' '[host_machine]' "system = 'darwin'" "cpu_family = '${triple%%-*}'" "cpu = '${triple%%-*}'" \
    "endian = 'little'" '' '[binaries]' "c = '$bin/$triple-cc'" "cpp = '$bin/$triple-c++'" \
    "objc = '$bin/$triple-cc'" "ar = '$bin/$triple-ar'" "ranlib = '$bin/$triple-ranlib'" \
    "strip = '$bin/$triple-strip'" "pkg-config = '$bin/$triple-pkg-config'" > "$MAC/cross.meson"
}

mac_zlib() {
  local src o
  src="$(mac_src "$MAC_ZLIB")" || return 1
  mkdir -p "$src/o" "$MAC_PREFIX/include" "$MAC_PREFIX/lib/pkgconfig"
  for o in adler32 crc32 deflate infback inffast inflate inftrees trees zutil compress uncompr \
      gzclose gzlib gzread gzwrite; do
    "$MAC_CC" -O2 -DHAVE_UNISTD_H -DHAVE_STDARG_H -c "$src/$o.c" -o "$src/o/$o.o" || return 1
  done
  rm -f "$MAC_PREFIX/lib/libz.a"
  "$MAC/bin/$MAC_TRIPLE-ar" rcs "$MAC_PREFIX/lib/libz.a" "$src"/o/*.o
  cp "$src/zlib.h" "$src/zconf.h" "$MAC_PREFIX/include/"
  printf '%s\n' "prefix=$MAC_PREFIX" 'libdir=${prefix}/lib' 'includedir=${prefix}/include' '' \
    'Name: zlib' 'Description: zlib compression library' 'Version: 1.3.2' \
    'Libs: -L${libdir} -lz' 'Cflags: -I${includedir}' > "$MAC_PREFIX/lib/pkgconfig/zlib.pc"
}

mac_ffi() {
  local src
  src="$(mac_src "$MAC_FFI")" || return 1
  (cd "$src" && CC="$MAC_CC" AR="$MAC/bin/$MAC_TRIPLE-ar" RANLIB="$MAC/bin/$MAC_TRIPLE-ranlib" \
    ./configure --host="$MAC_TRIPLE" --prefix="$MAC_PREFIX" --enable-static --disable-shared \
      --disable-docs --disable-multi-os-directory --disable-dependency-tracking >configure.log 2>&1 &&
    make -j"$(nproc)" install >make.log 2>&1) || { echo "desktop-cross: libffi failed, see $src" >&2; return 1; }
}

# mac_meson <src> <option>...: a static meson build, installed into the
# prefix, without the config.h macros MAC_UNSET names
mac_meson() {
  local src=$1 m
  shift
  (cd "$src" && meson setup _build --cross-file="$MAC/cross.meson" --prefix="$MAC_PREFIX" \
      --libdir=lib --default-library=static --buildtype=release "$@" >setup.log 2>&1) ||
    { echo "desktop-cross: $(basename "$src") failed, see $src/setup.log" >&2; return 1; }
  for m in ${MAC_UNSET:-}; do
    grep -q "^#define $m 1$" "$src/_build/config.h" || { echo "desktop-cross: no $m in $src" >&2; return 1; }
    sed -i "/^#define $m 1$/d" "$src/_build/config.h"
  done
  meson install -C "$src/_build" >"$src/install.log" 2>&1 ||
    { echo "desktop-cross: $(basename "$src") failed, see $src/install.log" >&2; return 1; }
}

# cross_macos arm64|x64: the libraries qemu's macOS build links, static, in
# MAC_PREFIX; sets MAC (the tree), MAC_TRIPLE, MAC_CC and MAC_PREFIX
cross_macos() {
  local arch=$1 target
  case "$arch" in
    arm64) MAC_TRIPLE=aarch64-apple-darwin; target="aarch64-macos.$MAC_MIN" ;;
    x64) MAC_TRIPLE=x86_64-apple-darwin; target="x86_64-macos.$MAC_MIN" ;;
    *) echo "desktop-cross: no macOS build for $arch" >&2; return 1 ;;
  esac
  cross_zig || return 1
  MAC="$CROSS/macos-$arch"
  MAC_PREFIX="$MAC/prefix"
  MAC_CC="$MAC/bin/$MAC_TRIPLE-cc"
  local want
  want="zig $ZIG_VER $MAC_MIN | $MAC_ZLIB | $MAC_FFI | $MAC_GLIB | $MAC_PIXMAN | $MAC_SLIRP | $(declare -f \
    mac_stub mac_stubs mac_tools mac_zlib mac_ffi mac_meson cross_macos | sha256sum | cut -c1-16)"
  [ "$(cat "$MAC/.built" 2>/dev/null)" = "$want" ] && return
  rm -rf "$MAC"
  mkdir -p "$MAC_PREFIX"
  mac_stubs
  mac_tools "$MAC_TRIPLE" "$target"
  mac_zlib || return 1
  mac_ffi || return 1
  local glib pixman slirp
  glib="$(mac_src "$MAC_GLIB")" || return 1
  # gio wants arpa/nameser.h, which zig's headers lack, and neither qemu
  # nor slirp links gio (nor what is built on it)
  sed -i -E "/^subdir\('(gio|girepository|fuzzing)'\)$/d" "$glib/meson.build"
  # meson finds pipe2 in the stub, which has macOS 27's; glib then calls it
  MAC_UNSET=HAVE_PIPE2 mac_meson "$glib" --force-fallback-for=pcre2 -Dnls=disabled -Dtests=false -Dintrospection=disabled \
    -Dselinux=disabled -Dxattr=false -Dlibmount=disabled -Dlibelf=disabled -Dsysprof=disabled \
    -Ddtrace=disabled -Dsystemtap=disabled -Dman-pages=disabled -Ddocumentation=false || return 1
  pixman="$(mac_src "$MAC_PIXMAN")" || return 1
  mac_meson "$pixman" -Dtests=disabled -Ddemos=disabled -Dopenmp=disabled -Dgtk=disabled \
    -Dlibpng=disabled || return 1
  slirp="$(mac_src "$MAC_SLIRP")" || return 1
  # zig has no resolv.h either: slirp finds the host's DNS servers in
  # /etc/resolv.conf, which macOS's configd keeps, instead of libresolv
  sed -i 's|^#elif defined(__APPLE__)$|#elif 0|' "$slirp/src/slirp.c"
  sed -i "/cc.find_library('resolv')/d" "$slirp/meson.build"
  mac_meson "$slirp" || return 1
  echo "$want" > "$MAC/.built"
}

# The macOS app's signing and disk image, on Linux: rcodesign (ad hoc
# signatures), and libdmg-hfsplus's hfsplus and dmg (Mozilla's, built here)
# around hfsprogs' mkfs.hfsplus (the distribution's).
RCODESIGN_VER=0.29.0
RCODESIGN_TAR="apple-codesign-$RCODESIGN_VER-x86_64-unknown-linux-musl.tar.gz"
RCODESIGN_SHA=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002
LIBDMG_REV=e18579b391950589b9ed16ee630c54ce4319bb29
LIBDMG_SHA=f86ff29e206b1ebe68cd30bb88c2e32aeabd28eb2c0cd18aa09045c5ae3d879c

# sets RCODESIGN
cross_rcodesign() {
  local dir="$CROSS/rcodesign-$RCODESIGN_VER" tar
  RCODESIGN="$dir/rcodesign"
  [ -x "$RCODESIGN" ] && return
  tar="$(cross_fetch "$RCODESIGN_TAR" "$RCODESIGN_SHA" \
    "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/$RCODESIGN_VER/$RCODESIGN_TAR")" || return 1
  rm -rf "$dir.part"
  mkdir -p "$dir.part"
  tar -xzf "$tar" -C "$dir.part" --strip-components=1
  mv "$dir.part" "$dir"
}

# sets HFSPLUS, DMG_TOOL and MKFS_HFSPLUS
cross_dmg() {
  local dir="$CROSS/libdmg-hfsplus-${LIBDMG_REV:0:12}" tar
  MKFS_HFSPLUS="$(command -v mkfs.hfsplus || echo /usr/sbin/mkfs.hfsplus)"
  [ -x "$MKFS_HFSPLUS" ] || { echo "desktop-cross: no mkfs.hfsplus (Debian/Ubuntu: apt install hfsprogs)" >&2; return 1; }
  HFSPLUS="$dir/build/hfs/hfsplus"
  DMG_TOOL="$dir/build/dmg/dmg"
  [ -x "$HFSPLUS" ] && [ -x "$DMG_TOOL" ] && return
  tar="$(cross_fetch "libdmg-hfsplus-$LIBDMG_REV.tar.gz" "$LIBDMG_SHA" \
    "https://github.com/mozilla/libdmg-hfsplus/archive/$LIBDMG_REV.tar.gz")" || return 1
  rm -rf "$dir"
  mkdir -p "$dir"
  tar -xzf "$tar" -C "$dir" --strip-components=1
  (cmake -S "$dir" -B "$dir/build" -DCMAKE_BUILD_TYPE=Release >"$dir/cmake.log" 2>&1 &&
    cmake --build "$dir/build" -j"$(nproc)" >"$dir/build.log" 2>&1) ||
    { echo "desktop-cross: libdmg-hfsplus failed, see $dir/*.log" >&2; return 1; }
}
