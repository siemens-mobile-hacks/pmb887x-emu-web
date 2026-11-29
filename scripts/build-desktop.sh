#!/bin/bash
# The desktop app's Linux packages (doc/native-ui.md, section 10): a native
# qemu-system-arm with -display page, the page without its wasm engine, and
# electron-builder's .deb and AppImage around desktop/.
#
#   scripts/build-desktop.sh [qemu|site|pack|all]...    (default: all)
#
# qemu  QEMU_SRC (default the qemu/ submodule) configured as pmb887x-emu
#       configures its Linux qemu (CMakeLists.txt: --without-default-features,
#       release, tcg, pixman, slirp, pa) but without GTK: the page is the
#       window.  Built in $WEB_BUILD/desktop-qemu-build, then stripped and
#       staged in $WEB_BUILD/desktop-qemu with the libraries a desktop that
#       runs Electron may lack (lib/, through an $ORIGIN rpath).
# site  site/ without its build outputs, plus what the page loads from dist/
#       on the desktop: boards.tar (packed here from the bsp, as
#       scripts/pack-boards.sh packs it) and site/dist/siemens-recalc.{js,wasm}
#       (scripts/build-recalc-wasm.sh).  Staged in $WEB_BUILD/desktop-site.
# pack  electron-builder: build/desktop-dist/pmb887x-desktop-<version>-
#       <arch>.{deb,AppImage} and linux-unpacked/.  desktop/package.json names
#       build/desktop-*, so pack refuses a WEB_BUILD elsewhere.
#
# Check the result: xvfb-run -a node tools/desktop-smoke.mjs --app
#   build/desktop-dist/linux-unpacked/pmb887x-desktop   (or the AppImage)
#
# Only the host's architecture: the qemu is built natively.  The binary needs
# the glibc it was built against or newer, so a release builds on the oldest
# distribution it supports.
set -euo pipefail

WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$WEB_DIR/scripts/build-dirs.sh"
SRC="$QEMU_SRC_DIR"
QBUILD="$BUILD/desktop-qemu-build"
QSTAGE="$BUILD/desktop-qemu"
SSTAGE="$BUILD/desktop-site"

note() { echo "build-desktop: $*"; }
die() { echo "build-desktop: $*" >&2; exit 1; }

case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) die "no desktop package for $(uname -m)" ;;
esac

# The shared libraries a Linux desktop able to run Electron has anyway:
# glibc's, the compiler runtime, zlib, and glib and pixman (GTK, which
# Electron needs, pulls both in).  libpulse is dlopened by Chromium itself and
# is on any desktop with sound; the .deb depends on it.  Every other library
# the binary needs (libslirp, libfdt), and what those need in turn, is
# shipped in lib/.
SYSTEM_LIBS='^(ld-linux.*|libc|libm|libmvec|libdl|librt|libpthread|libresolv|libgcc_s|libstdc\+\+|libatomic|libz|libglib-2\.0|libgobject-2\.0|libgio-2\.0|libgmodule-2\.0|libpixman-1|libpulse|libpulse-simple)\.so'

# the libraries an ELF file needs that are not the system's, with what they
# need, as paths (resolved as ldd resolves them for the binary)
bundled_libs() {
  local bin="$1" todo seen=" " lib name path
  declare -A where
  while read -r name path; do where["$name"]="$path"; done \
    < <(ldd "$bin" | awk '$2 == "=>" && $3 ~ /^\// { print $1, $3 }')
  todo=("$bin")
  while [ ${#todo[@]} -gt 0 ]; do
    lib="${todo[0]}"
    todo=("${todo[@]:1}")
    for name in $(patchelf --print-needed "$lib"); do
      [[ "$name" =~ $SYSTEM_LIBS || "$seen" == *" $name "* ]] && continue
      path="${where[$name]:-}"
      [ -n "$path" ] || die "$bin needs $name, which ldd does not find"
      seen+="$name "
      echo "$path"
      todo+=("$path")
    done
  done
}

build_qemu() {
  [ -e "$SRC/.git" ] || git -C "$WEB_DIR" submodule update --init qemu
  mkdir -p "$BUILD"
  exec 8>"$QBUILD.lock"
  flock 8
  # meson cannot move a build directory to another source tree
  local info="$QBUILD/meson-info/meson-info.json" from
  if [ -f "$info" ]; then
    from="$(sed -nE 's/.*"source": *"([^"]*)".*/\1/p' "$info")"
    [ "$(realpath -m -- "$from")" = "$(realpath -- "$SRC")" ] || rm -rf "$QBUILD"
  fi
  mkdir -p "$QBUILD"
  (
    cd "$QBUILD"
    [ -f Makefile ] || "$SRC/configure" \
      --target-list=arm-softmmu \
      --without-default-features \
      -Dbuildtype=release \
      --disable-werror --disable-docs --disable-install-blobs --disable-tests \
      --disable-user --disable-qom-cast-debug --enable-trace-backends=nop \
      --enable-lto --enable-tcg --enable-pixman --enable-slirp --enable-pa
    for want in CONFIG_PAGE_DISPLAY CONFIG_SLIRP CONFIG_AUDIO_PA; do
      grep -q "^#define $want" config-host.h || die "$QBUILD is configured without $want"
    done
    # a generated-header race can fail the first pass (scripts/build-native.sh)
    ninja -j"$(nproc)" qemu-system-arm || ninja -j"$(nproc)" qemu-system-arm
  )

  rm -rf "$QSTAGE"
  mkdir -p "$QSTAGE/lib"
  local bin="$QSTAGE/qemu-system-arm"
  cp "$QBUILD/qemu-system-arm" "$bin"
  strip --strip-unneeded "$bin"
  local lib libs
  libs="$(bundled_libs "$bin")"
  for lib in $libs; do
    cp -L "$lib" "$QSTAGE/lib/"
    strip --strip-unneeded "$QSTAGE/lib/$(basename "$lib")"
    patchelf --set-rpath '$ORIGIN' "$QSTAGE/lib/$(basename "$lib")"
  done
  patchelf --set-rpath '$ORIGIN/lib' "$bin"
  bash "$WEB_DIR/scripts/qemu-source-id.sh" "$SRC" > "$QSTAGE/qemu-source.txt"

  # what the app needs of it: the display, the cell's slirp, the board
  "$bin" -display help | grep -qx page || die "$bin has no -display page"
  "$bin" -machine none -netdev help | grep -qx user || die "$bin has no -netdev user"
  "$bin" -machine help | grep -q '^pmb887x ' || die "$bin has no pmb887x machine"
  note "qemu: $bin ($(du -h "$bin" | cut -f1); lib/: $(ls "$QSTAGE/lib" | tr '\n' ' '))"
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
  note "site: $SSTAGE ($(du -sh "$SSTAGE" | cut -f1), $(tar tf "$SSTAGE/dist/boards.tar" | grep -c '\.toml$') board configs)"
}

pack() {
  # desktop/package.json names ../build/desktop-{site,qemu,dist}
  [ "$(realpath -m -- "$BUILD")" = "$(realpath -- "$WEB_DIR/build")" ] \
    || die "pack takes build/desktop-* (desktop/package.json): run it without WEB_BUILD"
  [ -x "$QSTAGE/qemu-system-arm" ] || die "no staged qemu: run $0 qemu first"
  [ -f "$SSTAGE/index.html" ] || die "no staged site: run $0 site first"
  cd "$WEB_DIR/desktop"
  [ -x node_modules/.bin/electron-builder ] || npm ci
  rm -rf "$BUILD/desktop-dist"
  node_modules/.bin/electron-builder --linux deb AppImage "--$ARCH" --publish never
  note "packages: $(cd "$BUILD/desktop-dist" && ls -1 ./*.deb ./*.AppImage | xargs du -h | tr '\n' ' ')"
}

[ $# -gt 0 ] || set -- all
for step in "$@"; do
  case "$step" in
    qemu) build_qemu ;;
    site) build_site ;;
    pack) pack ;;
    all) build_qemu; build_site; pack ;;
    *) die "usage: $0 [qemu|site|pack|all]..." ;;
  esac
done
