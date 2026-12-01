# The cross toolchains and libraries the desktop app's qemu builds take
# (doc/native/native-ui.md, section 10), sourced by platforms/desktop/scripts/build-desktop.sh.  Each
# download is pinned by URL and SHA-256 and unpacked into $CROSS (default
# $BUILD/desktop-deps) once.
#
# Linux: an Ubuntu 24.04 (noble) root made of noble's own .debs, the glibc
# and libraries upstream's packages are built against (its release workflow
# builds on GitHub's ubuntu-24.04 and ubuntu-24.04-arm runners): the -dev
# packages qemu builds with and what its libraries need at run time.  The
# host's clang and lld build against it.  The sums are those of the noble
# release pocket's Packages indices (InRelease of 2024-04-25), whose files
# stay in the pool for noble's life.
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
# release tarballs: glib and zlib at the pins of platforms/web/scripts/build-deps.sh,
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

NOBLE_GLIBC=2.39
NOBLE_MIRRORS_X64=(http://archive.ubuntu.com/ubuntu https://mirrors.edge.kernel.org/ubuntu)
NOBLE_MIRRORS_ARM64=(http://ports.ubuntu.com/ubuntu-ports)
# "<pool path, @ for the architecture> <amd64 sha256> <arm64 sha256>": the
# run-time closure of libc6, libgcc-s1, zlib1g, libglib2.0-0t64,
# libpixman-1-0, libpulse0, libslirp0 and libfdt1, and the -dev packages
NOBLE_PKGS=(
  "pool/main/a/apparmor/libapparmor1_4.0.0-beta3-0ubuntu3_@.deb 2adee8d676a430ca2435461b5d536140f70dbf4268d8bb7bd21db15d4deb51b2 8c29035a9153c5087a4853dae51db5b804d52be90ca5b6f08e9d9684e6d64448"
  "pool/main/d/dbus/libdbus-1-3_1.14.10-4ubuntu4_@.deb bbb55111182a44d0fe97a84120407e17bb6e23d41e2670d73aa78f619e29efa2 c269be28a2ed45d08f85ca2e7eb8a333f7ef5b01a052f4ad561e6834fe4c8964"
  "pool/main/d/device-tree-compiler/libfdt-dev_1.7.0-2build1_@.deb df6cf1365c0bee7ee23433ef471be55c6b3a400fb980c655fbe78773593d9102 2a90c684c02cf29d032f725e0af14ff3b1631f0ac175c71d9c102a6ef1428d26"
  "pool/main/d/device-tree-compiler/libfdt1_1.7.0-2build1_@.deb 274d20dfab9d6b216b5de85446a93f6ce5b2cd82c847b8dfdc508577f76eb96a 78298b0eb4db45435ef5122b66583d0fe0c9fc5b4ee9dd5b32cd04510019bd6c"
  "pool/main/f/flac/libflac12t64_1.4.3+ds-2.1ubuntu2_@.deb f2396692573407b2fbc92cd83148342d4aec717d42d5e24ac64c471204a0b7a9 9738c071c167b2baa8dd1a509d85076150108953a1429de839280f87b0b01b83"
  "pool/main/g/gcc-13/libgcc-13-dev_13.2.0-23ubuntu4_@.deb d36c9acb969dd37fdc0496120715d8bba67a5cc43a0c2569717314e6ad80020c f8faa5fee7174ec5fdd3eecbc27f38d530f7b500ad6763e2b57a9ac88622dc37"
  "pool/main/g/gcc-14/gcc-14-base_14-20240412-0ubuntu1_@.deb bc5a682c694a1ce5af50772b7c737a21e9a74f0f0edaae98e97bc9c4af583fef a473987e9704cbfa2c795b7c94b57f38ed2b27f7068c8338e1deed9bbf279877"
  "pool/main/g/gcc-14/libgcc-s1_14-20240412-0ubuntu1_@.deb a39efdcaa2245f026dc3254ce14fcff255fc430a17064632b6ba7c5da974a912 bb1c262f2ac9aeb357d3344a06f22f1057306694f6200896775a03ecced08b13"
  "pool/main/g/glib2.0/libglib2.0-0t64_2.80.0-6ubuntu1_@.deb 629359e915f4466cf9cb0fa6c38270d9af1e03e28fab557ce31977d5ab34f13d 752ba1420f11452a2c3c9c8b8a68988defc4ea39d2d26a0372676722a27ebe0c"
  "pool/main/g/glib2.0/libglib2.0-dev_2.80.0-6ubuntu1_@.deb da39bdb0af311c93b8033a5d1027ac6201e1af791541c62022ec020f6c507fba 232ce9efbecefbf80f464ae352f89f3b75f867ff6bfc38ea834b1ade9a50b580"
  "pool/main/g/glibc/libc6-dev_2.39-0ubuntu8_@.deb 1f03b79223d9cf1a6ed3a648f6942619dcb97b2884dba8fd12e262b6771e247a cf8d2af040044ea5f9205a7a7a3eceabe9bc182fd780a1dac8e849f8eccee1f1"
  "pool/main/g/glibc/libc6_2.39-0ubuntu8_@.deb af36c7ac770770fe3d3c10e85d6bc538e76e57570ba7db7d397fb9f654783ef3 04d7cb73e608b41713b63ef915577f7f5d75e95b1b33174e82e05687fdb6cfaf"
  "pool/main/l/lame/libmp3lame0_3.100-6build1_@.deb d739e9a3565f98b8b72a9e203a9a537bd1090af6cafb94c98adf8e27f9d3fb94 a12e5e953294f424fba8a9fa0c47e081a0216150b277c4b02da1468d4b78507f"
  "pool/main/l/linux/linux-libc-dev_6.8.0-31.31_@.deb 21c631ba4da3d38d92a133e28a8a14278e1e00174ed135a20661d1e532e05ca5 7fd438efa44a794b438e7dde7ac280166fb8d4b1cf7846393ce019714d8bb3e3"
  "pool/main/l/lz4/liblz4-1_1.9.4-1build1_@.deb b9b69dedb126755f063396a6d3a3361066f9661f1c21cf5635cdd5ff6605796a ca49b1a29c5fc04533248d9bbe1b7fca75e38f6b9e808683a62b569541ef9d98"
  "pool/main/liba/libasyncns/libasyncns0_0.8-6build4_@.deb f8483917fd216e248143eba1c80dfc9384b94fb4dac402194a98c11505674269 acda11529a3bdc32961cec888060417d835be9626b00ab8f34607f7935cda11f"
  "pool/main/libb/libbsd/libbsd0_0.12.1-1build1_@.deb 8e97b7d541416512a81e7845c5f21910344c9c5c610893cf265d3298e0caad6b 6200ae28cdd976f9bf98571e4f7d49f9c632cfbc7eba241a3fed0f21ec8fe3ca"
  "pool/main/libc/libcap2/libcap2_2.66-5ubuntu2_@.deb a6cce0b5f149707a6359e4f03a05fb7417c5e1d3fde9e12c651e804b4c479bbb 88c75467ee09a14981661782bf62f4a0029458922245d7f22225c2ca4441eeee"
  "pool/main/libf/libffi/libffi-dev_3.4.6-1build1_@.deb 7009959b8a3b77206325026917fb45150ac81bf6139468abc0841d5a29c8619d 887755d6aa91c12ee0eb3404b61f6dc138c4c59234aa2add0264baf270337708"
  "pool/main/libf/libffi/libffi8_3.4.6-1build1_@.deb 637e6a7744de08cd331a41f4efd0d24e6ea9064843dea9d1c6ca87bdb5f038a2 a4d4607144bc599328a913d7312761fd8f4a650d67c7d5058f1f3667d771d37c"
  "pool/main/libg/libgcrypt20/libgcrypt20_1.10.3-2build1_@.deb ff32bae487706ba6ca646b5b72d89b935e3b8b2811d02e4ad7360cb97d90e2d0 ef72eafe2393bdc23d37750a2c8ee025b0d61f8158397bd8bca21b5319b5e2c6"
  "pool/main/libg/libgpg-error/libgpg-error0_1.47-3build2_@.deb 81a30b5888e0af43b72bfdbdb44209b82e521eadf8848ff201542e6d258f6a1f 0dd8e2b5abba5ebbdc33cbb403367cebc29db9ea0a68970689f433fcc2255c0a"
  "pool/main/libm/libmd/libmd0_1.1.0-2build1_@.deb 77f8cdbf03a43656bbf6604e18bd16834fc8bf2c949d4fbdf24ac297869b667a 9d957330c83693dfd870a56794317395b9519b385a69933828ff8e8e14829aa0"
  "pool/main/libo/libogg/libogg0_1.3.5-3build1_@.deb fbdb2fedbafb02c3f07f2c2ddeb4018b5e94e13462f93fbececdcefc06fe2ac1 ed92eb736754ccdea645db7a12734961d2e686369f4fb4c070126b70462b02e1"
  "pool/main/libs/libselinux/libselinux1_3.5-2ubuntu2_@.deb c0fe6dfac61d458f3e65c4a2bf6a920030a97d2429e33d0b405a8c4a63ef2864 07a4937bc8eb5a30373a6dcbd54f72761981d4dc342cd62b2e5fb5efe7f0b9b7"
  "pool/main/libs/libslirp/libslirp-dev_4.7.0-1ubuntu3_@.deb e38c71236259d553c71124bd37aac366e3d508115e7d4788bf80cff58d7d3624 db938ee77776a93dbdcc082ccdaf4b4c59f74f731bd82b24b413e8f9109154b2"
  "pool/main/libs/libslirp/libslirp0_4.7.0-1ubuntu3_@.deb 1da5239a2829ad5e91da02e8a56fd3cb8cff116e7adafeb07f9c9d6e7804f0f3 cb0a0edb10e123432987cc57c7728dd3cb934d56d7050310ebccf904837c876d"
  "pool/main/libs/libsndfile/libsndfile1_1.2.2-1ubuntu5_@.deb d1c0111d685548ed0ea7d30eca963ef3fcccaad2083843d5bcc9a42e7bf79c49 99917aec7c96b056ff237b752c708fd922e3f15beeb3f99a0203c97943d04bb4"
  "pool/main/libv/libvorbis/libvorbis0a_1.3.7-1build3_@.deb d704ac0a5dd7a9797a2f2dc86fc8333c9973023b98b3510dcd2f1cc00da3624d e21bd74f3bf593b4697f77c6b52bfbd34cb5dfc5ed5f115545d31e43599c1ef8"
  "pool/main/libv/libvorbis/libvorbisenc2_1.3.7-1build3_@.deb 866c561fe81d4430a48c820f4e62f3cd138f4c8c7664f9203f02c1ced2eb55d4 a6ab660d303d44fbf040c07816a7072a40240d1639c37f6246624dba8d28407a"
  "pool/main/libx/libx11/libx11-6_1.8.7-1build1_@.deb 397f84347476a3c5786b39f3ff6f0f82866eb3d8be6d2ad3efeadf019efe5b80 16d10ae5d27f1a0feb054001ff2b213b51acd29894f86ff088c31eebeba65fe3"
  "pool/main/libx/libx11/libx11-data_1.8.7-1build1_all.deb 9ae01f7747e7f479394c697c55acf11d3baf139e8e54b7c4adfb55ef9c50de08 9ae01f7747e7f479394c697c55acf11d3baf139e8e54b7c4adfb55ef9c50de08"
  "pool/main/libx/libx11/libx11-xcb1_1.8.7-1build1_@.deb 7d0d357e47cd6e1042be34da1d37cea313420b000035e71e855087c8268ab127 3e900fac4bb54a117dd80f2a01ac9a2ab9519b4af1ec3607e1b6258e4b23f9ea"
  "pool/main/libx/libxau/libxau6_1.0.9-1build6_@.deb e40d29f1d1a62393bacaedebe0da3d9006084152a9f7e5e029293f08ce1c5c80 348d0732ff9571f95d6ff18373a93e827bfe00474d792ef5e9071e6dd618605c"
  "pool/main/libx/libxcb/libxcb1_1.15-1ubuntu2_@.deb e1c6611d11ad7398326f1bf028afc34c3b14c51d917a3426b966ed4b9687fa58 5483e5d19bbfa28e961d951645944e7763e943262ac17e216b2870d83597f319"
  "pool/main/libx/libxdmcp/libxdmcp6_1.1.3-0ubuntu6_@.deb bcd336fce11ce2a45f34d0f95e6980af22529f22147e8f98c156e5cee8ee42bb 6b96dbbae4e515ac8f32d6dacfcb6afd1266118400a85ae7cb3f887895017f53"
  "pool/main/libz/libzstd/libzstd1_1.5.5+dfsg2-2build1_@.deb 4dcc3ba9606a5837a55248d08162a5b426dd621f75c0eb24d86409e0d0e71d52 98568129024af1a71702d5a13f2e01c53afd5e2c3f71b2ee97fdd9a19cd97eda"
  "pool/main/m/mpg123/libmpg123-0t64_1.32.5-1ubuntu1_@.deb 5c297ac68cecdab93a7bcf694d769e553234999c446e019257d7df0d4be4bbc2 407c5b065540e57bb7f50633f6b5defad52aa5033f131e06e05a4a5ef5f69d51"
  "pool/main/o/opus/libopus0_1.4-1build1_@.deb 6d8da32a832e655c9603543b47a0bc90c6f60bdee0c00fe7499bd50acad566cf 9e0b07689ce79772e62f8d4d1849bde1b1fc5b041bef85b791b61d7e3fee0ff7"
  "pool/main/p/pcre2/libpcre2-8-0_10.42-4ubuntu2_@.deb bb38c38adb4ef548f2851b5cf7f70bbdbcb27d582c17550aa053edb9e4098d84 9ebb6ce8788d75beeb127ee13ebd28746511cf6f2d0499cab5f8f031858152ee"
  "pool/main/p/pcre2/libpcre2-dev_10.42-4ubuntu2_@.deb 9234c74659a0c67da18b92b6dbb25e04225ff3f383277975f868b14019850c83 e79fd5827b83a713236a6c99b94496276cdce8e2dc01d66e67b2a43ed9862b01"
  "pool/main/p/pixman/libpixman-1-0_0.42.2-1build1_@.deb d9c2931c4c424615eeab9dd5ae08bfc608b84e803c1d3ccddf319270db213421 81065c180e30302950a1bd39428d335797126ef89dc2922f89216678720d4eca"
  "pool/main/p/pixman/libpixman-1-dev_0.42.2-1build1_@.deb e2e8dca700dfa69f8b5f80df5ba5db2090b0cd5cd497a4351e82f5ada5dc94e8 019acc35083e9e3fde9fe69710bdebbec8927dc2c4870b812ec5194550da7634"
  "pool/main/p/pulseaudio/libpulse0_16.1+dfsg1-2ubuntu10_@.deb 9f19b90d61a4a2e46a422382e4ea1d6a1083bbb2afeac896ea00b7d309a240cf 2c69979a7089c090977def3157eef72129ee9f509d9330c51365cd43ae63849e"
  "pool/main/s/systemd/libsystemd0_255.4-1ubuntu8_@.deb 64ba97fddff491b86597e93b078e2fe3256cb80f9a113ae9d8dd1361f01b84ed f608afcee73fd60999388deaa2a88e399601f5e55f6ff301f737602e0e76977e"
  "pool/main/u/util-linux/libblkid1_2.39.3-9ubuntu6_@.deb 47433bcaf43d1c6ed2e2acbc7dc70f6d6ed149e64f12d25b2ddb714a56c4e8dd 274fa3f3fce678479ad85e834ef99247c0874fe56c6c4a76f086a1110614ffef"
  "pool/main/u/util-linux/libmount1_2.39.3-9ubuntu6_@.deb ccf07f3dfdda05311e66882d420140e32aeceaaa17725a0956214d81f5944995 c25e54d256ad15e8b183165bf47021bc97f4604372b3264c63904d56955c9098"
  "pool/main/x/xz-utils/liblzma5_5.6.1+really5.4.5-1_@.deb 28851b3997e4ba74bb3197bd58796bd3041c204c21df85fe0ddafdcaced647f0 649856baf5e43a011c46b0fd3a2a1bad574f4663e0b90c39a3ac609f297d60b7"
  "pool/main/z/zlib/zlib1g-dev_1.3.dfsg-3.1ubuntu2_@.deb 7360405fbf49e35dca2f7a4ebeac7d4fe5fe3b2db99adac70e11e104f53b2642 3ca97d064a8f3dbe3fed05b6132ba0890237d26fae16060c1fb8ea22c2a846e9"
  "pool/main/z/zlib/zlib1g_1.3.dfsg-3.1ubuntu2_@.deb 0b93d16d7498f092fa3070fbbad28cdbc6b3d640f1a7681b96fc37f20d1219f1 66aaebb68401a88b4f70a5f48e1a516b611fdcaae15208d8aee677c556d2cf01"
  "pool/universe/p/pulseaudio/libpulse-dev_16.1+dfsg1-2ubuntu10_@.deb 8e3d84413d2a6dbb855aa02e1e37692dc0df847905bf7d8e0486e0434c0a4338 1113ada1190151042d556e041fb3b40dd362403c17ddb8a214b92ccfc46d4c5c"
)

# cross_noble x64|arm64: noble's packages unpacked into one root, with a dpkg
# database of them (for dpkg-shlibdeps), and clang, lld, LLVM's binutils and
# pkg-config as <triple>-<tool> commands aimed at that root; sets NOBLE (the
# tree), NOBLE_ROOT, NOBLE_TRIPLE, NOBLE_DEB (dpkg's name of the architecture)
# and NOBLE_LDSO (the dynamic linker, inside the root)
cross_noble() {
  local arch=$1 col mirrors entry path sx sa file m urls pkg ma l t
  case "$arch" in
    x64) NOBLE_DEB=amd64; NOBLE_TRIPLE=x86_64-linux-gnu; NOBLE_LDSO=usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2
      mirrors=("${NOBLE_MIRRORS_X64[@]}") ;;
    arm64) NOBLE_DEB=arm64; NOBLE_TRIPLE=aarch64-linux-gnu; NOBLE_LDSO=usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1
      mirrors=("${NOBLE_MIRRORS_ARM64[@]}") ;;
    *) echo "desktop-cross: no Ubuntu 24.04 root for $arch" >&2; return 1 ;;
  esac
  NOBLE="$CROSS/noble-$arch"
  NOBLE_ROOT="$NOBLE/root"
  local want
  want="noble $NOBLE_GLIBC $arch | $(printf '%s\n' "${NOBLE_PKGS[@]}" | sha256sum | cut -c1-16) | $(declare -f \
    cross_noble | sha256sum | cut -c1-16)"
  [ "$(cat "$NOBLE/.built" 2>/dev/null)" = "$want" ] && return
  rm -rf "$NOBLE"
  mkdir -p "$NOBLE_ROOT" "$NOBLE/dpkg/info" "$NOBLE/dpkg/updates" "$NOBLE/bin"
  : > "$NOBLE/dpkg/status"
  echo "$NOBLE_DEB" > "$NOBLE/dpkg/arch"
  # info/<package>:<arch>.list names
  echo 1 > "$NOBLE/dpkg/info/format"
  for entry in "${NOBLE_PKGS[@]}"; do
    read -r path sx sa <<<"$entry"
    path="${path/@/$NOBLE_DEB}"
    urls=()
    for m in "${mirrors[@]}"; do urls+=("$m/$path"); done
    file="$(cross_fetch "$(basename "$path")" "$([ "$arch" = x64 ] && echo "$sx" || echo "$sa")" "${urls[@]}")" || return 1
    dpkg-deb -x "$file" "$NOBLE_ROOT"
    # the database names a file by where it is here, so dpkg-query --search
    # finds the root's libraries
    pkg="$(dpkg-deb -f "$file" Package)"
    ma="$(dpkg-deb -f "$file" Multi-Arch)"
    [ "$ma" = same ] && pkg+=":$NOBLE_DEB"
    { dpkg-deb -f "$file"; echo 'Status: install ok installed'; echo; } >> "$NOBLE/dpkg/status"
    dpkg-deb -c "$file" | awk '{ print $6 }' | sed "s|^\./|$NOBLE_ROOT/|; s|/$||" > "$NOBLE/dpkg/info/$pkg.list"
    for t in symbols shlibs; do
      dpkg-deb --ctrl-tarfile "$file" | tar -xOf - "./$t" > "$NOBLE/dpkg/info/$pkg.$t" 2>/dev/null ||
        rm -f "$NOBLE/dpkg/info/$pkg.$t"
    done
  done
  # merged /usr, as base-files makes it; absolute links lead into the root
  ln -s usr/lib "$NOBLE_ROOT/lib"
  [ ! -d "$NOBLE_ROOT/usr/lib64" ] || ln -s usr/lib64 "$NOBLE_ROOT/lib64"
  find "$NOBLE_ROOT" -type l -lname '/*' -print0 | while IFS= read -r -d '' l; do
    t="$(readlink "$l")"
    ln -sfn "$(realpath -m --relative-to="$(dirname "$l")" "$NOBLE_ROOT$t")" "$l"
  done
  # lld only where it links: meson's checks fail on an unused argument
  for t in cc c++; do
    printf '#!/bin/sh\nld=-fuse-ld=lld\nfor a; do case $a in -c|-E|-S) ld= ;; esac; done\nexec %s --target=%s --sysroot=%q $ld "$@"\n' \
      "$([ $t = cc ] && echo clang || echo clang++)" "$NOBLE_TRIPLE" "$NOBLE_ROOT" > "$NOBLE/bin/$NOBLE_TRIPLE-$t"
  done
  for t in ar ranlib nm strip objcopy objdump readelf; do
    printf '#!/bin/sh\nexec llvm-%s "$@"\n' "$t" > "$NOBLE/bin/$NOBLE_TRIPLE-$t"
  done
  printf '#!/bin/sh\nPKG_CONFIG_LIBDIR=%q PKG_CONFIG_SYSROOT_DIR=%q exec pkg-config "$@"\n' \
    "$NOBLE_ROOT/usr/lib/$NOBLE_TRIPLE/pkgconfig:$NOBLE_ROOT/usr/share/pkgconfig" "$NOBLE_ROOT" \
    > "$NOBLE/bin/$NOBLE_TRIPLE-pkg-config"
  chmod +x "$NOBLE/bin"/*
  echo "$want" > "$NOBLE/.built"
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
