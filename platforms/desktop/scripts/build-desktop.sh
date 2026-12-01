#!/bin/bash
# The desktop app's packages (doc/native/native-ui.md, section 10): a native
# qemu-system-arm with -display page, the page without its wasm engine, and
# electron-builder around platforms/desktop/.  Each qemu is built on Linux with
# platforms/desktop/scripts/desktop-cross.sh's toolchains and libraries: Linux's against
# Ubuntu 24.04's, Windows' and macOS's cross-built.
#
#   platforms/desktop/scripts/build-desktop.sh [--target T] [qemu|site|packages|pack|all]...    (default: all)
#
# T: linux-x64, linux-arm64, linux (the default: the host's architecture),
# win-x64, win-arm64, mac-arm64 or mac-x64.
#
# qemu  QEMU_SRC (default the qemu-native/ submodule, ui) configured as pmb887x-emu
#       configures its qemu (CMakeLists.txt: --without-default-features,
#       release, tcg, pixman, slirp) but without GTK or SDL: the page is the
#       window.  Built in $WEB_BUILD/desktop-qemu-build-T, staged stripped
#       in $WEB_BUILD/desktop-qemu-T:
#       linux-*  clang and lld against an Ubuntu 24.04 root of noble's
#              packages, as upstream's packages are built on 24.04: glibc
#              2.39.  pa, LTO, and the libraries a desktop that runs
#              Electron may lack (lib/, through an $ORIGIN rpath).  Checked
#              on that root's own dynamic linker and libraries (the other
#              architecture's under qemu-user), and refused if it needs a
#              glibc newer than 2.39.
#              $WEB_BUILD/desktop-qemu-build-T/qemu-on-noble runs the
#              staged qemu that way (tools/platform/page-proto-check.mjs --qemu)
#       win-*  llvm-mingw with MSYS2's libraries: dsound, LTO, and beside the
#              exe the DLLs it loads that Windows lacks.  win-x64's runs its
#              checks under wine when there is one
#       mac-*  zig cc, no Apple SDK: no Cocoa, CoreAudio (the page plays the
#              sound), HVF or host block devices, no LTO.  Signed ad hoc
#              with platforms/desktop/entitlements.mac.plist (allow-jit) by rcodesign,
#              and checked as Mach-O: its minimum macOS, the libraries it
#              loads, no weak imports (a function newer than that macOS)
#       PGO=1 (the default) builds linux-* with a profile and ThinLTO
#       instead of full LTO: an instrumented Linux x64 build in
#       $WEB_BUILD/desktop-qemu-build-pgo-gen boots the page's presets on
#       this host, on the 24.04 root's libraries (scripts/pgo-train.sh), into
#       $WEB_BUILD/desktop-pgo/qemu.profdata, which arm64 takes as well.  The
#       profile is kept until qemu's tree, the functions here that build and
#       train it, the training or the host's clang changes; training takes an
#       x86_64 host, node and the presets' 470 MB.  Windows and macOS build
#       without it (why: below the target's setup).  PGO=0 builds Linux
#       without it too, with full LTO, in $WEB_BUILD/desktop-qemu-build-T-nopgo
#       (its qemu-on-noble too), so that a build of each kind stays built;
#       both stage in $WEB_BUILD/desktop-qemu-T.
# site  site/ without its build outputs, plus what the page loads from dist/
#       on the desktop: boards.tar (packed here from the bsp, as
#       scripts/pack-boards.sh packs it) and site/dist/siemens-recalc.{js,wasm}
#       (scripts/build-recalc-wasm.sh).  Staged in $WEB_BUILD/desktop-site.
# packages  the root node_modules as package-lock.json has it, every
#       workspace's (npm ci), after any change to the lock; pack does it first.
#       npm ci empties the whole root node_modules, so scripts/gate.sh apps
#       runs this before its jobs rather than under their browsers
# pack  electron-builder into build/desktop-dist, replacing that target's
#       outputs only:
#       linux-*  pmb887x-desktop-<version>-<arch>.{deb,AppImage},
#              linux-unpacked/ or linux-arm64-unpacked/.  The .deb depends
#              on what electron-builder names for Electron, on the glibc the
#              qemu and Electron need, and on the packages dpkg-shlibdeps
#              finds for the qemu's libraries in the 24.04 root
#       win-*  pmb887x-desktop-<version>-win-<arch>.{exe,zip} (the exe is the
#              NSIS installer), win-unpacked/ or win-arm64-unpacked/; unsigned.
#              electron-builder edits the exe's resources with rcedit under
#              wine
#       mac-*  mac-arm64/ or mac/ (x64) with the .app, signed ad hoc by
#              rcodesign, and pmb887x-desktop-<version>-mac-<arch>.{zip,dmg}
#              (the dmg made with libdmg-hfsplus)
#       platforms/desktop/package.json names build/desktop-*, so pack refuses a
#       WEB_BUILD elsewhere.  It refuses a staged qemu built from another
#       source than its submodule's gitlink (or QEMU_SRC as it is) and a
#       staged site that is not site/ and the bsp as they are now, and
#       checks each package's Electron fuses.
#
# Check the result: xvfb-run -a node tools/platform/desktop-smoke.mjs --app
#   build/desktop-dist/linux-unpacked/pmb887x-desktop   (or the AppImage)
set -euo pipefail

WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$WEB_DIR/scripts/build-dirs.sh"
source "$WEB_DIR/platforms/desktop/scripts/desktop-cross.sh"
source "$WEB_DIR/scripts/pgo-train.sh"
source "$WEB_DIR/scripts/submodules.sh"
SRC="$NATIVE_QEMU_SRC_DIR"
# 1, 0, or gen: the instrumented build desktop_pgo runs this script for
PGO="${PGO:-1}"
PGO_DIR="$BUILD/desktop-pgo"
SSTAGE="$BUILD/desktop-site"
ENTITLEMENTS="$WEB_DIR/platforms/desktop/entitlements.mac.plist"
export WINEPREFIX="${WINEPREFIX:-$BUILD/desktop-wine/prefix}" WINEDEBUG="${WINEDEBUG:--all}"
# no Mono or Gecko install dialogs in a fresh prefix
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml=}"

note() { echo "build-desktop: $*"; }
die() { echo "build-desktop: $*" >&2; exit 1; }

TARGET=linux
if [ "${1:-}" = --target ]; then
  TARGET="${2:?--target takes linux, linux-x64, linux-arm64, win-x64, win-arm64, mac-arm64 or mac-x64}"
  shift 2
fi
if [ "$TARGET" = linux ]; then
  case "$(uname -m)" in
    x86_64) TARGET=linux-x64 ;;
    aarch64) TARGET=linux-arm64 ;;
    *) die "no desktop package for $(uname -m)" ;;
  esac
fi
case "$TARGET" in
  linux-x64 | linux-arm64 | win-x64 | win-arm64 | mac-arm64 | mac-x64)
    OS="${TARGET%-*}"
    ARCH="${TARGET#*-}"
    QBUILD="$BUILD/desktop-qemu-build-$TARGET"
    QSTAGE="$BUILD/desktop-qemu-$TARGET"
    ;;
  *) die "no target $TARGET (linux, linux-x64, linux-arm64, win-x64, win-arm64, mac-arm64, mac-x64)" ;;
esac
case "$PGO" in
  0 | 1) ;;
  gen)
    [ "$TARGET" = linux-x64 ] || die "PGO=gen builds linux-x64 only"
    QBUILD="$BUILD/desktop-qemu-build-pgo-gen"
    ;;
  *) die "PGO is 1, 0 or gen, not $PGO" ;;
esac
# The profile is clang 21's, the host's, which builds Linux.  llvm-mingw's
# clang 23 and zig's clang 22 shape the IR of the hot TCG files otherwise
# (tcg.c, cputlb.c, cpu-exec.c, optimize.c), so its hashes miss them there,
# and Windows' ThinLTO with it left qemu_build_not_reached() calls in tcg/
# that the link refused: Windows and macOS build without it
[ "$PGO" != 1 ] || [ "$OS" = linux ] || PGO=0
[ "$PGO" != 0 ] || [ "$OS" != linux ] || QBUILD+=-nopgo
EXE=qemu-system-arm
[ "$OS" = win ] && EXE=qemu-system-arm.exe

# The shared libraries a Linux desktop able to run Electron has anyway:
# glibc's, the compiler runtime, zlib, and glib and pixman (GTK, which
# Electron needs, pulls both in).  libpulse is dlopened by Chromium itself and
# is on any desktop with sound.  The .deb depends on each.  Every other
# library the binary needs (libslirp, libfdt), and what those need in turn,
# is shipped in lib/.
SYSTEM_LIBS='^(ld-linux.*|libc|libm|libmvec|libdl|librt|libpthread|libresolv|libgcc_s|libstdc\+\+|libatomic|libz|libglib-2\.0|libgobject-2\.0|libgio-2\.0|libgmodule-2\.0|libpixman-1|libpulse|libpulse-simple)\.so'

# the libraries an ELF file needs that are not the system's, with what they
# need, as paths in the 24.04 root
bundled_libs() {
  local bin="$1" todo seen=" " lib name path
  todo=("$bin")
  while [ ${#todo[@]} -gt 0 ]; do
    lib="${todo[0]}"
    todo=("${todo[@]:1}")
    for name in $(patchelf --print-needed "$lib"); do
      [[ "$name" =~ $SYSTEM_LIBS || "$seen" == *" $name "* ]] && continue
      path="$NOBLE_ROOT/usr/lib/$NOBLE_TRIPLE/$name"
      [ -f "$path" ] || die "$bin needs $name, which the 24.04 root lacks"
      seen+="$name "
      echo "$path"
      todo+=("$path")
    done
  done
}

# noble_run <stage>: NOBLE_RUN, the command that runs an ELF file of the
# stage on the 24.04 root's dynamic linker and libraries alone (stage_linux
# checks that nothing comes from the host's directories), every symbol bound
# at start
noble_run() {
  local libs="$1/lib:$NOBLE_ROOT/usr/lib/$NOBLE_TRIPLE:$NOBLE_ROOT/usr/lib/$NOBLE_TRIPLE/pulseaudio"
  local cpu=x86_64
  [ "$ARCH" = arm64 ] && cpu=aarch64
  NOBLE_RUN=(env LD_BIND_NOW=1)
  if [ "$(uname -m)" != "$cpu" ]; then
    command -v "qemu-$cpu" >/dev/null || die "no qemu-$cpu to run Linux $ARCH's qemu (Debian/Ubuntu: apt install qemu-user)"
    NOBLE_RUN+=("qemu-$cpu")
  fi
  NOBLE_RUN+=("$NOBLE_ROOT/$NOBLE_LDSO" --inhibit-cache --library-path "$libs")
}

# the newest glibc symbol version ELF files need
glibc_floor() {
  llvm-readelf -V "$@" | grep -o 'GLIBC_[0-9.]*' | sed 's/^GLIBC_//' | sort -uV | tail -1
}

# what the app needs of a qemu: the display, the cell's slirp, the board;
# run as "$@"
run_checks() {
  local bin="${*: -1}" out
  out="$("$@" -display help | tr -d '\r')"
  grep -qx page <<<"$out" || die "$bin has no -display page"
  out="$("$@" -machine none -netdev help | tr -d '\r')"
  grep -qx user <<<"$out" || die "$bin has no -netdev user"
  out="$("$@" -machine help | tr -d '\r')"
  grep -q '^pmb887x ' <<<"$out" || die "$bin has no pmb887x machine"
}

build_qemu() {
  [ -e "$SRC/.git" ] || submodule_init qemu-native
  mkdir -p "$BUILD"
  [ "$PGO" != 1 ] || desktop_pgo
  exec 8>"$QBUILD.lock"
  flock 8

  local args=() want=(CONFIG_PAGE_DISPLAY CONFIG_SLIRP) target=qemu-system-arm env=() triple deps="" tc=""
  local lto=(--enable-lto) pgo=()
  case "$PGO" in
    1)
      lto+=(-Db_lto_mode=thin)
      pgo=("--extra-cflags=-fprofile-use=$PGO_DIR/qemu.profdata -Wno-profile-instr-unprofiled -Wno-profile-instr-out-of-date -Wno-backend-plugin")
      ;;
    gen)
      lto=()
      pgo=("--extra-cflags=-fprofile-generate=$PGO_DIR/raw" --extra-ldflags=-fprofile-generate)
      ;;
  esac
  case "$OS" in
    linux)
      cross_noble "$ARCH"
      tc="$NOBLE/bin"
      # by name: configure would take the host's x86_64-linux-gnu-gcc
      args=(--cross-prefix="$NOBLE_TRIPLE-" --cc="$NOBLE_TRIPLE-cc" --cxx="$NOBLE_TRIPLE-c++"
        --objcc="$NOBLE_TRIPLE-cc" "${lto[@]}" --enable-pa)
      want+=(CONFIG_AUDIO_PA)
      deps="$(cat "$NOBLE/.built") | $(clang --version | head -1)"
      ;;
    win)
      cross_llvm_mingw
      cross_msys2 "$ARCH"
      triple=x86_64-w64-mingw32
      [ "$ARCH" = arm64 ] && triple=aarch64-w64-mingw32
      tc="$MINGW_TC/bin"
      env=(PKG_CONFIG=pkg-config PKG_CONFIG_LIBDIR="$MSYS2_PREFIX/lib/pkgconfig" PKG_CONFIG_SYSROOT_DIR="$MSYS2_SYSROOT")
      args=(--cross-prefix="$triple-" "${lto[@]}" --enable-dsound)
      want+=(CONFIG_AUDIO_DSOUND)
      target=qemu-system-arm.exe
      deps="llvm-mingw $LLVM_MINGW_VER $(cat "$MSYS2_SYSROOT/.pkgs")"
      ;;
    mac)
      cross_macos "$ARCH"
      tc="$MAC/bin"
      # zig cc defines NDEBUG when optimizing, and qemu wants its assertions
      args=(--cross-prefix="$MAC_TRIPLE-" --cc="$MAC_TRIPLE-cc" --cxx="$MAC_TRIPLE-c++"
        --objcc="$MAC_TRIPLE-cc" --extra-cflags=-UNDEBUG --extra-objcflags=-UNDEBUG)
      # meson's entitlement step wants Apple's codesign: the unsigned binary
      # is built, and signed below
      target=qemu-system-arm-unsigned
      deps="$(cat "$MAC/.built")"
      ;;
  esac
  args=(--target-list=arm-softmmu --without-default-features -Dbuildtype=release
    --disable-werror --disable-docs --disable-install-blobs --disable-tests
    --disable-user --disable-qom-cast-debug --enable-trace-backends=nop
    --enable-tcg --enable-pixman --enable-slirp "${args[@]}" "${pgo[@]}")
  # ninja does not see the profile: a new one is a new configuration
  [ "$PGO" != 1 ] || deps+=" | pgo $(cat "$PGO_DIR/qemu.profdata.key")"
  # A build directory is configured once, for one source tree, these options
  # and these cross libraries and toolchain (meson cannot move one to another
  # tree): one configured otherwise is made afresh.  The rest of PATH (another
  # shell's, a venv's) does not count
  local stamp
  stamp="$(printf '%s\n' "$(realpath -- "$SRC")" "${args[@]}" "${env[@]}" "$tc" "$deps")"
  [ "$(cat "$QBUILD/.configured" 2>/dev/null)" = "$stamp" ] || rm -rf "$QBUILD"
  mkdir -p "$QBUILD"
  (
    cd "$QBUILD"
    [ ${#env[@]} -eq 0 ] || export "${env[@]}"
    [ -z "$tc" ] || export PATH="$tc:$PATH"
    if [ ! -f .configured ]; then
      "$SRC/configure" "${args[@]}"
      echo "$stamp" > .configured
    fi
    for m in "${want[@]}"; do
      grep -q "^#define $m" config-host.h || die "$QBUILD is configured without $m"
    done
    grep -q '^#define CONFIG_PMB887X 1' arm-softmmu-config-devices.h || die "$QBUILD has no pmb887x machine"
    # a generated-header race can fail the first pass (scripts/build-native.sh)
    ninja -j"$(nproc)" "$target" || ninja -j"$(nproc)" "$target"
  )
  if [ "$PGO" = gen ]; then
    noble_wrapper "$QBUILD" "$QBUILD/qemu-system-arm"
    return
  fi

  # staged beside the last good stage, which it replaces once its checks
  # pass; the PGO=0 and PGO=1 builds have a stage and a lock in common
  exec 9>"$QSTAGE.lock"
  flock 9
  local final="$QSTAGE"
  QSTAGE="$final.new"
  rm -rf "$QSTAGE"
  mkdir -p "$QSTAGE"
  "stage_$OS"
  bash "$WEB_DIR/scripts/qemu-source-id.sh" "$SRC" > "$QSTAGE/qemu-source.txt"
  rm -rf "$final"
  mv "$QSTAGE" "$final"
  QSTAGE="$final"
  [ "$OS" != linux ] || noble_wrapper "$QSTAGE" "$QSTAGE/qemu-system-arm"
}

# The profile every Linux target's qemu is built with (PGO=1), trained again
# when its key changes.  The instrumented build is linux-x64's without LTO,
# made by this script with PGO=gen in a directory as deep as each target's,
# so that the source paths in the profile's names are those every build
# compiles.
desktop_pgo() {
  [ "$(uname -m)" = x86_64 ] || die "PGO trains on an x86_64 host (clang's profile runtime): PGO=0 builds without it"
  local key gen="$BUILD/desktop-qemu-build-pgo-gen"
  key="$(realpath -- "$SRC") $(git -C "$SRC" rev-parse HEAD 2>/dev/null) $(git -C "$SRC" diff HEAD 2>/dev/null | sha256sum | cut -c1-12)"
  key+=" $(declare -f build_qemu noble_run noble_wrapper desktop_pgo cross_noble | sha256sum | cut -c1-16)"
  key+=" $(pgo_train_id) $(clang --version | head -1)"
  mkdir -p "$PGO_DIR"
  exec 7>"$PGO_DIR.lock"
  flock 7
  if [ "$(cat "$PGO_DIR/qemu.profdata.key" 2>/dev/null)" != "$key" ]; then
    rm -f "$PGO_DIR/qemu.profdata.key"
    PGO=gen "$0" --target linux-x64 qemu
    rm -rf "$PGO_DIR/raw"
    mkdir -p "$PGO_DIR/raw"
    pgo_train "$gen/qemu-on-noble"
    llvm-profdata merge -o "$PGO_DIR/qemu.profdata" "$PGO_DIR"/raw/*.profraw
    echo "$key" > "$PGO_DIR/qemu.profdata.key"
    note "PGO: $PGO_DIR/qemu.profdata ($(du -h "$PGO_DIR/qemu.profdata" | cut -f1))"
  fi
  exec 7>&-
}

stage_linux() {
  local bin="$QSTAGE/qemu-system-arm" lib libs floor out
  mkdir -p "$QSTAGE/lib"
  llvm-strip --strip-unneeded -o "$bin" "$QBUILD/qemu-system-arm"
  libs="$(bundled_libs "$bin")"
  for lib in $libs; do
    llvm-strip --strip-unneeded -o "$QSTAGE/lib/$(basename "$lib")" "$lib"
    patchelf --set-rpath '$ORIGIN' "$QSTAGE/lib/$(basename "$lib")"
  done
  patchelf --set-rpath '$ORIGIN/lib' "$bin"
  floor="$(glibc_floor "$bin" "$QSTAGE"/lib/*.so*)"
  [ -n "$floor" ] || die "no glibc version found in $bin"
  [ "$(printf '%s\n' "$floor" "$NOBLE_GLIBC" | sort -V | tail -1)" = "$NOBLE_GLIBC" ] ||
    die "$bin needs glibc $floor, newer than Ubuntu 24.04's $NOBLE_GLIBC: something of the host's got in"
  noble_run "$QSTAGE"
  out="$("${NOBLE_RUN[@]}" --list "$bin")" || die "the 24.04 root's dynamic linker cannot load $bin"
  # under qemu-aarch64 the list now and then starts with an object of no
  # name, " (0x...)": no file, so nothing from outside
  ! grep -v -e "=> $NOBLE_ROOT/" -e "=> $QSTAGE/lib/" -e linux-vdso -e '^[[:space:]]*(0x[0-9a-f]*)$' <<<"$out" ||
    die "$bin loads libraries from outside the 24.04 root and lib/"
  run_checks "${NOBLE_RUN[@]}" "$bin"
  note "qemu: $bin ($(du -h "$bin" | cut -f1); glibc $floor; lib/: $(ls "$QSTAGE/lib" | tr '\n' ' '))"
}

# noble_wrapper <dir> <bin>: $QBUILD/qemu-on-noble, running bin as
# stage_linux checks the staged qemu (with dir/lib), for tools that take a
# qemu (tools/platform/page-proto-check.mjs --qemu, the PGO training)
noble_wrapper() {
  noble_run "$1"
  printf '#!/bin/sh\nexec %s%q "$@"\n' "$(printf '%q ' "${NOBLE_RUN[@]}")" "$2" > "$QBUILD/qemu-on-noble"
  chmod +x "$QBUILD/qemu-on-noble"
}

stage_win() {
  local bin="$QSTAGE/qemu-system-arm.exe" todo name dll seen=" "
  "$MINGW_TC/bin/llvm-strip" -o "$bin" "$QBUILD/qemu-system-arm.exe"
  # the DLLs it loads that are MSYS2's, with theirs (the rest are Windows')
  todo=("$bin")
  while [ ${#todo[@]} -gt 0 ]; do
    for name in $("$MINGW_TC/bin/llvm-objdump" -p "${todo[0]}" | sed -n 's/^ *DLL Name: //p'); do
      dll="$MSYS2_PREFIX/bin/$name"
      [[ -f "$dll" && "$seen" != *" $name "* ]] || continue
      seen+="$name "
      cp "$dll" "$QSTAGE/"
      todo+=("$dll")
    done
    todo=("${todo[@]:1}")
  done
  if [ "$ARCH" = x64 ] && command -v wine >/dev/null; then
    run_checks wine "$bin"
  else
    note "qemu: $bin not run here (no wine for Windows $ARCH)"
  fi
  note "qemu: $bin ($(du -h "$bin" | cut -f1); DLLs:$seen)"
}

# a Mach-O as the app needs it: the target's architecture and minimum macOS,
# only libraries every macOS has, no weak imports, an intact signature with
# allow-jit (platforms/desktop/scripts/mac-sign-check.py: rcodesign's verify wants a CMS
# signature, which an ad hoc one lacks)
mac_check() {
  local bin=$1 cpu=ARM64 libs hdr
  [ "$ARCH" = x64 ] && cpu=X86_64
  # read whole: a grep -q that stops early would end llvm-objdump by SIGPIPE,
  # which pipefail counts as the check failing
  hdr="$(llvm-objdump --macho --private-headers "$bin")"
  grep -A4 LC_BUILD_VERSION <<<"$hdr" | grep -qx " *minos $MAC_MIN" ||
    die "$bin is not for macOS $MAC_MIN"
  grep -qE "^MH_MAGIC_64 +$cpu " <<<"$hdr" || die "$bin is not $cpu"
  libs="$(llvm-objdump --macho --dylibs-used "$bin" | tail -n +2 | sed -E 's/^\s+//; s/ \(compat.*//')"
  grep -vxE '/usr/lib/libSystem\.B\.dylib|/usr/lib/libiconv\.2\.dylib|/System/Library/Frameworks/CoreFoundation\.framework/Versions/A/CoreFoundation' \
    <<<"$libs" && die "$bin loads more than libSystem, libiconv and CoreFoundation"
  local syms
  syms="$(llvm-nm -m -u "$bin")" || die "llvm-nm could not read $bin"
  ! grep -w weak <<<"$syms" || die "$bin has weak imports: functions macOS $MAC_MIN may lack"
  python3 -I "$WEB_DIR/platforms/desktop/scripts/mac-sign-check.py" "$bin" --entitlement com.apple.security.cs.allow-jit ||
    die "$bin: its signature does not check out"
}

stage_mac() {
  local bin="$QSTAGE/qemu-system-arm"
  cross_rcodesign
  "$MAC/bin/$MAC_TRIPLE-strip" -o "$bin" "$QBUILD/qemu-system-arm-unsigned"
  "$RCODESIGN" sign --entitlements-xml-file "$ENTITLEMENTS" "$bin" >/dev/null 2>&1 ||
    die "rcodesign could not sign $bin"
  mac_check "$bin"
  note "qemu: $bin ($(du -h "$bin" | cut -f1); not run here: Mach-O $ARCH, macOS $MAC_MIN)"
}

# {"version", "commit"}: VERSION, which pack gives the app, and the commit
# the page was staged at
version_json() {
  local commit
  commit="$(git -C "$WEB_DIR" rev-parse --short HEAD 2>/dev/null)" || commit=unknown
  printf '{"version": "%s", "commit": "%s"}\n' "$(tr -d '[:space:]' < "$WEB_DIR/VERSION")" "$commit"
}

build_site() {
  local recalc="$WEB_DIR/site/dist" boards="$BSP_DIR/lib/data/board" f
  [ -d "$boards" ] || die "no bsp checkout at $boards (scripts/sync-bsp.sh)"
  for f in siemens-recalc.js siemens-recalc.wasm; do
    [ -f "$recalc/$f" ] || die "no site/dist/$f (scripts/build-recalc-wasm.sh)"
  done
  rm -rf "$SSTAGE"
  mkdir -p "$SSTAGE/dist"
  # site/dist* are build outputs: the wasm engine, test binaries, A/B dists
  find "$WEB_DIR/site" -mindepth 1 -maxdepth 1 ! -name 'dist*' -exec cp -a {} "$SSTAGE/" \;
  tar -cf "$SSTAGE/dist/boards.tar" -C "$boards" .
  cp "$recalc/siemens-recalc.js" "$recalc/siemens-recalc.wasm" "$SSTAGE/dist/"
  # Help ▸ About and Copy diagnostics read it, as bundle-dist.sh writes it for the web
  version_json > "$SSTAGE/version.json"
  note "site: $SSTAGE ($(du -sh "$SSTAGE" | cut -f1), $(tar tf "$SSTAGE/dist/boards.tar" | grep -c '\.toml$') board configs)"
}

# The staged site is site/ and the bsp's boards as they are now: a page or a
# board config changed since `site` ran would otherwise ship as it was.
site_check() {
  local boards="$BSP_DIR/lib/data/board" tmp f stale
  stale="$(diff -rq -x 'dist*' -x version.json "$WEB_DIR/site" "$SSTAGE" 2>&1 || true)"
  grep -q "\"version\": \"$(tr -d '[:space:]' < "$WEB_DIR/VERSION")\"" "$SSTAGE/version.json" 2>/dev/null ||
    stale+="version.json is not VERSION's"
  tmp="$(mktemp -d)"
  tar -xf "$SSTAGE/dist/boards.tar" -C "$tmp" 2>/dev/null &&
    stale+="$(diff -rq "$boards" "$tmp" 2>&1 || true)" || stale+="no boards.tar"
  rm -rf "$tmp"
  for f in siemens-recalc.js siemens-recalc.wasm; do
    cmp -s "$WEB_DIR/site/dist/$f" "$SSTAGE/dist/$f" || stale+="$f differs"
  done
  [ -z "$stale" ] || die "the staged site is not site/ and the bsp as they are now: run $0 site first"
}

# the signed .app in a zip and a dmg: an HFS+ image with the app and a link
# to /Applications, made without mounting anything
mac_package() {
  local app=$1 base=$2 work="$BUILD/desktop-dmg-$TARGET" mb helper ent
  cross_rcodesign
  cross_dmg
  # entitlements without a scope are the app executable's: the helpers (each
  # runs V8) and qemu are named
  ent=(-e "$ENTITLEMENTS" -e "Contents/Resources/qemu/qemu-system-arm:$ENTITLEMENTS")
  for helper in "$app"/Contents/Frameworks/*.app; do
    ent+=(-e "Contents/Frameworks/$(basename "$helper"):$ENTITLEMENTS")
  done
  "$RCODESIGN" sign "${ent[@]}" "$app" >"$work.sign.log" 2>&1 ||
    die "rcodesign could not sign $app (see $work.sign.log)"
  python3 -I "$WEB_DIR/platforms/desktop/scripts/mac-sign-check.py" "$app" --entitlement com.apple.security.cs.allow-jit ||
    die "$app: its signature does not check out"
  mac_check "$app/Contents/Resources/qemu/qemu-system-arm"
  (cd "$(dirname "$app")" && rm -f "$base.zip" && zip -qry -X "$base.zip" "$(basename "$app")")
  rm -rf "$work"
  mkdir -p "$work"
  # room for the catalog and the volume's own files
  mb=$(($(du -sm "$app" | cut -f1) * 11 / 10 + 16))
  truncate -s "${mb}M" "$work/app.hfs"
  "$MKFS_HFSPLUS" -v "$PRODUCT" "$work/app.hfs" >/dev/null
  "$HFSPLUS" "$work/app.hfs" --symlinks clone_link --special-modes no addall "$(dirname "$app")" >/dev/null ||
    die "hfsplus could not add $app"
  "$HFSPLUS" "$work/app.hfs" symlink /Applications /Applications >/dev/null
  rm -f "$base.dmg"
  "$DMG_TOOL" build "$work/app.hfs" "$base.dmg" >/dev/null || die "dmg could not make $base.dmg"
  rm -rf "$work"
}

# the Electron of a packed app has the fuses platforms/desktop/package.json sets
fuses_check() {
  node -e '
    const { getCurrentFuseWire, FuseV1Options } = require("@electron/fuses");
    const { FuseState } = require("@electron/fuses/dist/constants");
    const want = require("./package.json").build.electronFuses;
    getCurrentFuseWire(process.argv[1]).then((wire) => {
      const bad = Object.entries(want).filter(([k, on]) =>
        wire[FuseV1Options[k[0].toUpperCase() + k.slice(1)]] !== (on ? FuseState.ENABLE : FuseState.DISABLE));
      if (bad.length) throw new Error("fuses not as package.json sets them: " + bad.map(([k]) => k).join(", "));
    }).catch((e) => { console.error(process.argv[1] + ": " + e.message); process.exit(1); });
  ' "$1" || die "$1: its Electron fuses are not set"
}

# node_modules as the root package-lock.json has it, after any change to it
# (an Electron bump): pack runs its electron-builder, which packs its
# Electron.  Every workspace, since npm ci empties the root node_modules: the
# desktop's alone would take the tools' packages away.  A workspace's own
# node_modules, left from before the workspaces, would shadow the root's
# (electron-builder reads Electron's version there first), so it goes too.
node_packages() {
  local lock nm="$WEB_DIR/node_modules"
  lock="$(sha256sum "$WEB_DIR/package-lock.json" | cut -d' ' -f1)"
  if [ "$(cat "$nm/.pmb-lock" 2>/dev/null)" != "$lock" ] || [ ! -x "$nm/.bin/electron-builder" ]; then
    rm -rf "$WEB_DIR/platforms/desktop/node_modules" "$WEB_DIR/tools/node_modules"
    (cd "$WEB_DIR" && npm ci)
    echo "$lock" > "$nm/.pmb-lock"
  fi
}

pack() {
  # platforms/desktop/package.json names ../../build/desktop-{site,qemu*,dist}
  [ "$(realpath -m -- "$BUILD")" = "$(realpath -- "$WEB_DIR/build")" ] \
    || die "pack takes build/desktop-* (platforms/desktop/package.json): run it without WEB_BUILD"
  [ -x "$QSTAGE/$EXE" ] || die "no staged qemu: run $0 --target $TARGET qemu first"
  [ -f "$SSTAGE/index.html" ] || die "no staged site: run $0 site first"
  # the qemu this tree pins (its submodule's gitlink), or QEMU_SRC as it is now
  local want have
  want="$(qemu_source_want "$SRC")"
  have="$(cat "$QSTAGE/qemu-source.txt" 2>/dev/null || true)"
  [ "$have" = "$want" ] ||
    die "the staged qemu is built from ${have:-an unknown source}, not $want: run $0 --target $TARGET qemu first"
  site_check
  node_packages
  cd "$WEB_DIR/platforms/desktop"
  # the version is VERSION's, not package.json's: electron-builder writes it
  # into the packed package.json and the artifacts' names
  local out="$BUILD/desktop-dist" version eb dir app
  version="$(tr -d '[:space:]' < "$WEB_DIR/VERSION")"
  eb=("$WEB_DIR/node_modules/.bin/electron-builder" "-c.extraMetadata.version=$version")
  PRODUCT="$(node -p 'require("./package.json").build.productName')"
  mkdir -p "$out"
  case "$OS" in
    linux)
      cross_noble "$ARCH"
      local appimage=x86_64 floor deps=() shl tmp d libdeps=() elves=() log
      [ "$ARCH" = arm64 ] && appimage=arm64
      dir=linux-unpacked
      [ "$ARCH" = arm64 ] && dir=linux-arm64-unpacked
      rm -rf "${out:?}/$dir" "$out"/*-"$NOBLE_DEB".deb "$out"/*-"$appimage".AppImage
      # unpacked first, so that the .deb's glibc is the one this Electron
      # and this qemu need
      "${eb[@]}" --linux dir "--$ARCH" --publish never
      fuses_check "$out/$dir/pmb887x-desktop"
      mapfile -t elves < <(find "$out/$dir" -type f -exec sh -c 'head -c4 "$1" | grep -q ELF' _ {} \; -print)
      floor="$(glibc_floor "${elves[@]}")"
      [ -n "$floor" ] || die "no glibc version found in $out/$dir"
      # qemu's libraries as noble's packages name them, at the versions its
      # symbols need (glibc is the floor above; lib/ ships libslirp and libfdt)
      tmp="$(mktemp -d)"
      mkdir "$tmp/debian"
      printf 'Source: pmb887x-desktop\n\nPackage: pmb887x-desktop\nArchitecture: any\n' > "$tmp/debian/control"
      shl="$(cd "$tmp" && DEB_HOST_ARCH="$NOBLE_DEB" PATH="$NOBLE/bin:$PATH" dpkg-shlibdeps --admindir="$NOBLE/dpkg" \
        -l"$NOBLE_ROOT/usr/lib/$NOBLE_TRIPLE" -xlibc6 -xlibslirp0 -xlibfdt1 -O \
        -e"$QSTAGE/qemu-system-arm" "$QSTAGE"/lib/*.so* 2>"$tmp/err")" ||
        { cat "$tmp/err" >&2; rm -rf "$tmp"; die "dpkg-shlibdeps failed on $QSTAGE"; }
      rm -rf "$tmp"
      mapfile -t deps < <(node -p 'require("./package.json").build.deb.depends.join("\n")')
      deps+=("libc6 (>= $floor)")
      IFS=, read -ra libdeps <<<"${shl#shlibs:Depends=}"
      for d in "${libdeps[@]}"; do deps+=("${d# }"); done
      "${eb[@]}" --prepackaged "$out/$dir" --linux deb AppImage "--$ARCH" --publish never "${deps[@]/#/-c.deb.depends=}"
      shl="$(dpkg-deb -f "$out"/*-"$NOBLE_DEB".deb Depends)"
      for d in "${deps[@]}"; do
        [[ ", $shl, " == *", $d, "* ]] || die "the .deb does not depend on $d"
      done
      note "Depends: $shl"
      # package.json's deb.fpm adds it, by a path fpm reads from this folder
      # the listing read whole, as in mac_check
      grep -q '/usr/share/doc/pmb887x-desktop/copyright$' <<<"$(dpkg-deb -c "$out"/*-"$NOBLE_DEB".deb)" ||
        die "the .deb has no copyright file"
      # deb.fpm's debian-changelog too (fpm's own says only "Package created
      # with FPM."), and its top entry is this version's: VERSION's, as
      # electron-builder writes it for a deb ("-" as "~")
      log="$(dpkg-deb --fsys-tarfile "$out"/*-"$NOBLE_DEB".deb | tar -xO ./usr/share/doc/pmb887x-desktop/changelog.gz | gzip -dc)" || log=""
      [[ "$log" == "$(cat debian-changelog)" ]] || die "the .deb's changelog isn't debian-changelog"
      [[ "$log" == "pmb887x-desktop ($(tr - '~' <<<"$version")) "* ]] ||
        die "debian-changelog has no entry for $version on top"
      note "packages: $(cd "$out" && ls -1 ./*-"$NOBLE_DEB".deb ./*-"$appimage".AppImage | xargs du -h | tr '\n' ' ')"
      ;;
    win)
      dir=win-unpacked
      [ "$ARCH" = arm64 ] && dir=win-arm64-unpacked
      rm -rf "${out:?}/$dir" "$out"/*-win-"$ARCH".*
      "${eb[@]}" --win nsis zip "--$ARCH" --publish never
      fuses_check "$out/$dir/$PRODUCT.exe"
      note "packages: $(cd "$out" && ls -1 ./*-win-"$ARCH".exe ./*-win-"$ARCH".zip | xargs du -h | tr '\n' ' ')"
      ;;
    mac)
      dir=mac
      [ "$ARCH" = arm64 ] && dir=mac-arm64
      rm -rf "${out:?}/$dir" "$out"/*-mac-"$ARCH".*
      "${eb[@]}" --mac dir "--$ARCH" --publish never
      app="$out/$dir/$PRODUCT.app"
      [ -d "$app" ] || die "electron-builder made no $app"
      fuses_check "$app"
      mac_package "$app" "$out/pmb887x-desktop-$version-mac-$ARCH"
      note "packages: $(cd "$out" && ls -1 ./*-mac-"$ARCH".zip ./*-mac-"$ARCH".dmg | xargs du -h | tr '\n' ' ')"
      ;;
  esac
}

[ $# -gt 0 ] || set -- all
for step in "$@"; do
  case "$step" in
    qemu) build_qemu ;;
    site) build_site ;;
    packages) node_packages ;;
    pack) pack ;;
    all) build_qemu; build_site; pack ;;
    *) die "usage: $0 [--target T] [qemu|site|packages|pack|all]..." ;;
  esac
done
