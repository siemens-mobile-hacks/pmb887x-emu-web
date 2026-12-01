#!/bin/bash
# Fast incremental rebuild + deploy of the default wasm build
# (build/qemu-wasm64, the wasm64 TCG backend -> site/dist).
# Skips the submodule, bsp and meson configure steps of
# platforms/web/scripts/build-qemu.sh, and builds qemu-wasm/ as it is, uncommitted edits
# included: the iteration loop.
#
# With no arguments: builds qemu-system-arm.js and DEPLOYS the emscripten
# artifacts to $WEB_DIST (default site/dist/) so the
# next page load runs the
# new build — no manual cp, no stale-wasm traps (also drops stale .gz
# sidecars, which serve.mjs would otherwise prefer over the fresh file).
# With arguments they are passed to ninja verbatim and no deploy happens.
#
# Env:
#   VERBOSE=1   full ninja output (default: warnings + last lines + summary)
#   NO_DEPLOY=1 skip the dist/ deploy
#   GZ=1        also refresh the wasm .gz sidecar (slower deploy;
#               only worth it when serving to a phone over the LAN)
set -euo pipefail
WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$WEB_DIR/scripts/build-dirs.sh"
TARGET="$DEPS_ROOT/target"
BUILD_DIR="$BUILD/qemu-wasm64"
# absolute: the build below runs in the build dir
DIST="$(realpath -m -- "${WEB_DIST:-$WEB_DIR/site/dist}")"

use_emsdk
export PATH="$HOME/.local/bin:$PATH"
export CPATH="$TARGET/include"
export PKG_CONFIG_PATH="$TARGET/lib/pkgconfig"
export EM_PKG_CONFIG_PATH="$PKG_CONFIG_PATH"

cd "$BUILD_DIR"

# The link flags (-O3, Asyncify, ...) are set by build-qemu-wasm64.sh's
# `meson configure -Dc_link_args=...`, and a meson regeneration that ninja
# triggers on its own (seen after a container restart, 2026-09-24) drops
# them: the link falls back to -O0 with ASSERTIONS, a 45 MB wasm that
# still passes every gate.  Checked before the build and again after it,
# because the regeneration happens inside the ninja run.
check_link_args() {
  if ! awk '/^build qemu-system-arm.js: /{f=1} f&&/LINK_ARGS/{print; exit}' build.ninja |
       grep -q -- "-O3"; then
    echo "ninja-fast: build.ninja lost the -O3 link args (meson regenerated);" \
         "run platforms/web/scripts/build-qemu-wasm64.sh to reapply them" >&2
    exit 1
  fi
  # a link without it works, with the CPU state in the heap: slower on arm64 only
  if ! awk '/^build qemu-system-arm.js: /{f=1} f&&/LINK_ARGS/{print; exit}' build.ninja |
       grep -q -- "-sGLOBAL_BASE="; then
    echo "ninja-fast: build.ninja has no -sGLOBAL_BASE link arg (qemu-wasm/include/qemu/w64-low.h);" \
         "run platforms/web/scripts/build-qemu-wasm64.sh to apply it" >&2
    exit 1
  fi
}
check_link_args

bash "$WEB_DIR/platforms/web/scripts/check-wasm-eh.sh" "$BUILD_DIR"

# taken before the build, so an edit made while it runs cannot be claimed
SRC_ID="$(bash "$WEB_DIR/scripts/qemu-source-id.sh" "$BUILD_DIR")"
T0=$SECONDS
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT

if [ "${VERBOSE:-0}" = "1" ]; then
  ninja -j"$(nproc)" "$@" 
else
  if ! ninja -j"$(nproc)" "$@" >"$LOG" 2>&1; then
    cat "$LOG"
    echo "ninja-fast: BUILD FAILED" >&2
    exit 1
  fi
  grep -i "warning" "$LOG" | head -20 || true
  tail -2 "$LOG"
fi
BT=$((SECONDS - T0))
check_link_args

if [ $# -gt 0 ]; then
  echo "ninja-fast: ok (${BT}s, explicit targets — no deploy)"
  exit 0
fi
if [ "${NO_DEPLOY:-0}" = "1" ]; then
  echo "ninja-fast: ok (${BT}s, NO_DEPLOY=1)"
  exit 0
fi

bash "$WEB_DIR/platforms/web/scripts/deploy-dist.sh" "$BUILD_DIR" "$DIST" "$SRC_ID"
if [ "${GZ:-0}" = "1" ] && command -v gzip >/dev/null; then
  # by rename, so serve.mjs never hands out a half-written sidecar; the
  # wasm's mtime marks it as made from that wasm
  gzip -9 -c "$DIST/qemu-system-arm.wasm" > "$DIST/.qemu-system-arm.wasm.gz.tmp"
  touch -r "$DIST/qemu-system-arm.wasm" "$DIST/.qemu-system-arm.wasm.gz.tmp"
  mv -f "$DIST/.qemu-system-arm.wasm.gz.tmp" "$DIST/qemu-system-arm.wasm.gz"
fi

WASM_MB="$(du -m "$DIST/qemu-system-arm.wasm" | cut -f1)"
echo "ninja-fast: ok + deployed to ${DIST#$(dirname "$DIST")/} (${BT}s, wasm ${WASM_MB} MB) — reload the page to pick it up"
