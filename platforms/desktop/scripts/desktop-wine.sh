#!/bin/bash
# The desktop app's Windows x64 build under wine on this Linux host
# (doc/native/native-ui.md, section 10): the packaged app with its window on Xvfb,
# the page and a booted phone, checked by tools/platform/desktop-smoke.mjs; and its
# NSIS installer, installed, run and uninstalled silently.
#
#   platforms/desktop/scripts/desktop-wine.sh [setup|smoke|bridge|installer]... [-- desktop-smoke options]
#
# setup      WineHQ's wine-stable $WINE_VER into /opt/wine-stable (apt, sudo),
#            next to the distribution's wine.  Ubuntu 26.04's wine 10.0 cannot
#            run Electron 45: its user32 lacks IsWindowArranged, which
#            Chromium 156 delay-loads, and Chromium's delay-load failure hook
#            ends the browser process (exit 3).  Wine has it since 10.10.
#            The repository's key is checked by fingerprint first.
# smoke      desktop-smoke.mjs --app build/desktop-dist/win-unpacked/<exe> --wine
# bridge     Windows' Node (nodejs.org's win-x64 zip, pinned by SHA-256 as the
#            cross builds' downloads are) runs desktop-bridge-check.mjs and
#            page-proto-check.mjs --mute against the packaged qemu: the
#            bridge's Windows link and paths without Electron, whose fuses
#            keep the app's exe from running as Node
# installer  pmb887x-desktop-<version>-win-x64.exe /S into a new prefix; the
#            smoke on the installed app; the installer again over a running
#            app, which must close it; the uninstaller, which must leave no
#            app behind, nor a run directory a terminated app left
#
# Default: smoke.  Without a DISPLAY it runs itself under xvfb-run.
# Env: WINE (default /opt/wine-stable/bin/wine), WINE_PREFIXES (default
# $WEB_BUILD/desktop-wine), APP_CAPS (the HELLO caps bridge's protocol check
# expects; default 0x703, ui's qemu, which the app ships: the qemu-native/
# submodule.  0x77f for one built from qemu-wasm/, with the fork's relay).
# platforms/desktop/scripts/build-desktop.sh --target win-x64 makes what this runs.
set -euo pipefail

WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
source "$WEB_DIR/scripts/build-dirs.sh"

WINE_VER=11.0
WINE_DEB="11.0.0.0"
# WineHQ packages <wine-devel@winehq.org>
WINEHQ_FPR=D43F640145369C51D786DDEA76F1A20FF987672F

WINE="${WINE:-/opt/wine-stable/bin/wine}"
WINESERVER="$(dirname "$WINE")/wineserver"
WINE_PREFIXES="${WINE_PREFIXES:-$BUILD/desktop-wine}"
APP_CAPS="${APP_CAPS:-0x703}"
export WINEDEBUG="${WINEDEBUG:--all}"
# no Mono or Gecko install dialogs in a new prefix
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml=}"

OUT="$BUILD/desktop-dist"
NODE_WIN_VER=22.22.1
NODE_WIN_SHA=877cb93829e14fffbbc7903e7d8037336c9a79f3ea43c5d0b8c2379b79da56de
PRODUCT="$(node -p 'require(process.argv[1]).build.productName' "$WEB_DIR/platforms/desktop/package.json")"
VERSION="$(tr -d '[:space:]' < "$WEB_DIR/VERSION")"

die() { echo "desktop-wine: $*" >&2; exit 1; }
say() { echo "desktop-wine: $*"; }

steps=() smoke_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    setup|smoke|bridge|installer) steps+=("$1"); shift ;;
    --) shift; smoke_args=("$@"); break ;;
    *) die "unknown step '$1' (setup, smoke, bridge, installer)" ;;
  esac
done
[ ${#steps[@]} -gt 0 ] || steps=(smoke)

if [ -z "${DISPLAY:-}" ] && [[ " ${steps[*]} " != " setup " ]]; then
  exec xvfb-run -a -s "-screen 0 1280x1024x24" "$0" "${steps[@]}" ${smoke_args[@]+-- "${smoke_args[@]}"}
fi

setup() {
  if [ -x "$WINE" ] && [ "$("$WINE" --version)" = "wine-$WINE_VER" ]; then
    say "$("$WINE" --version) is there"
    return
  fi
  [ "$WINE" = /opt/wine-stable/bin/wine ] || die "WINE=$WINE is not wine-$WINE_VER, and setup installs only /opt/wine-stable"
  . /etc/os-release
  local tmp
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/winehq.key" https://dl.winehq.org/wine-builds/winehq.key
  local fpr
  fpr="$(gpg --show-keys --with-colons "$tmp/winehq.key" | awk -F: '/^fpr:/ { print $10; exit }')"
  [ "$fpr" = "$WINEHQ_FPR" ] || die "WineHQ's key is $fpr, not $WINEHQ_FPR"
  gpg --dearmor < "$tmp/winehq.key" > "$tmp/winehq-archive.key"
  curl -fsSL -o "$tmp/winehq.sources" \
    "https://dl.winehq.org/wine-builds/ubuntu/dists/$VERSION_CODENAME/winehq-$VERSION_CODENAME.sources"
  grep -q "^Signed-By: /etc/apt/keyrings/winehq-archive.key$" "$tmp/winehq.sources" ||
    die "winehq-$VERSION_CODENAME.sources names another key"
  sudo install -d -m 0755 /etc/apt/keyrings
  sudo install -m 0644 "$tmp/winehq-archive.key" /etc/apt/keyrings/winehq-archive.key
  sudo install -m 0644 "$tmp/winehq.sources" "/etc/apt/sources.list.d/winehq-$VERSION_CODENAME.sources"
  rm -rf "$tmp"
  sudo apt-get update -q
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
    "wine-stable=$WINE_DEB~$VERSION_CODENAME-1"
  say "$("$WINE" --version) installed"
}

# use_prefix NAME [new]: WINEPREFIX=$WINE_PREFIXES/NAME, made (afresh with
# new) and settled: the first window of a prefix still being set up failed
# to be created once (Chromium's CheckWindowCreated, error 1400).  A crash
# writes winedbg's backtrace to the log and ends the process instead of
# waiting on wine's "Program Error" dialog
use_prefix() {
  export WINEPREFIX="$WINE_PREFIXES/$1"
  if [ "${2:-}" = new ]; then
    [ -d "$WINEPREFIX" ] && { "$WINESERVER" -k 2>/dev/null || true; rm -rf "$WINEPREFIX"; }
  fi
  if [ ! -f "$WINEPREFIX/system.reg" ]; then
    mkdir -p "$WINE_PREFIXES"
    "$WINE" wineboot -i >/dev/null 2>&1 || die "wineboot failed in $WINEPREFIX"
    "$WINE" reg add 'HKCU\Software\Wine\WineDbg' /v ShowCrashDialog /t REG_DWORD /d 0 /f >/dev/null
  fi
  "$WINESERVER" -w
}

need_wine() {
  [ -x "$WINE" ] || die "no $WINE: run platforms/desktop/scripts/desktop-wine.sh setup"
  local v
  v="$("$WINE" --version)"
  [ "$v" = "wine-$WINE_VER" ] || say "warning: $v, checked with wine-$WINE_VER"
}

smoke_app() {
  node "$WEB_DIR/tools/platform/desktop-smoke.mjs" --app "$1" --wine "$WINE" ${smoke_args[@]+"${smoke_args[@]}"}
}

smoke() {
  need_wine
  local exe="$OUT/win-unpacked/$PRODUCT.exe"
  [ -f "$exe" ] || die "no $exe: platforms/desktop/scripts/build-desktop.sh --target win-x64 pack"
  use_prefix wine-11
  smoke_app "$exe"
}

bridge() {
  need_wine
  local qemu="$OUT/win-unpacked/resources/qemu/qemu-system-arm.exe" zip dir
  [ -f "$qemu" ] || die "no $qemu: platforms/desktop/scripts/build-desktop.sh --target win-x64 pack"
  # shellcheck source=desktop-cross.sh
  . "$WEB_DIR/platforms/desktop/scripts/desktop-cross.sh"
  zip="$(cross_fetch "node-v$NODE_WIN_VER-win-x64.zip" "$NODE_WIN_SHA" \
    "https://nodejs.org/dist/v$NODE_WIN_VER/node-v$NODE_WIN_VER-win-x64.zip")" || die "no Windows Node"
  dir="$CROSS/node-win-x64"
  if [ ! -f "$dir/node-v$NODE_WIN_VER-win-x64/node.exe" ]; then
    rm -rf "$dir"
    mkdir -p "$dir"
    unzip -q "$zip" -d "$dir" || die "could not unpack $zip"
  fi
  # wine names Unix files in the locale's charset: in C or POSIX it cannot
  # make the check's Cyrillic folder, and Node's recursive mkdir then spins
  [[ "$(locale charmap 2>/dev/null)" == UTF-8 ]] || export LC_ALL=C.UTF-8
  use_prefix wine-11
  local node="$dir/node-v$NODE_WIN_VER-win-x64/node.exe" wq rc=0 out t
  wq="$("$WINE" winepath.exe -w "$qemu" | tr -d '\r')"
  # Windows' Node under wine fails to open a pipe as its stdout (EBADF): a file
  out="$(mktemp)"
  # Without --caps the protocol check expects the fork's features and runs
  # the relay, which ui's qemu has no gsm-bts option for
  for t in "desktop-bridge-check.mjs --qemu $wq" "page-proto-check.mjs --qemu $wq --mute --caps $APP_CAPS"; do
    # shellcheck disable=SC2086
    (cd "$WEB_DIR" && "$WINE" "$node" tools\\platform\\$t > "$out" 2>&1) || rc=1
    grep -v "XDG_RUNTIME_DIR" "$out" || true
  done
  rm -f "$out"
  "$WINESERVER" -w
  [ "$rc" = 0 ] || die "a bridge check failed under Windows' Node"
}

# the processes of this prefix whose Windows exe is under the folder ($1, a
# Windows path), by argv[0] (every wine process's exe is wine's loader)
running_under() {
  local dir="${1,,}" n=0 pid argv0 env
  for pid in $(ls /proc | grep -E '^[0-9]+$'); do
    argv0="$( { tr '\0' '\n' < "/proc/$pid/cmdline"; } 2>/dev/null | head -1)" || continue
    [[ "${argv0,,}" == "$dir\\"* ]] || continue
    env="$( { tr '\0' '\n' < "/proc/$pid/environ"; } 2>/dev/null)" || continue
    grep -qxF "WINEPREFIX=$WINEPREFIX" <<< "$env" && n=$((n + 1))
  done
  echo "$n"
}

installer() {
  need_wine
  local setup_exe="$OUT/pmb887x-desktop-$VERSION-win-x64.exe"
  [ -f "$setup_exe" ] || die "no $setup_exe: platforms/desktop/scripts/build-desktop.sh --target win-x64 pack"
  use_prefix nsis new

  local appdata inst_w inst
  appdata="$("$WINE" cmd.exe /c echo %LOCALAPPDATA% | tr -d '\r')"
  # electron-builder's per-user one-click target: %LOCALAPPDATA%\Programs\<name>
  inst_w="$appdata\\Programs\\$(node -p 'require(process.argv[1]).name' "$WEB_DIR/platforms/desktop/package.json")"
  inst="$("$WINE" winepath.exe -u "$inst_w" | tr -d '\r')"

  say "installing $(basename "$setup_exe") /S"
  local rc=0
  "$WINE" "$setup_exe" /S || rc=$?
  "$WINESERVER" -w
  [ "$rc" = 0 ] || die "the installer exited $rc"
  for f in "$PRODUCT.exe" "Uninstall $PRODUCT.exe" resources/app.asar resources/qemu/qemu-system-arm.exe resources/site/index.html; do
    [ -e "$inst/$f" ] || die "the install has no $f ($inst)"
  done
  cmp -s "$OUT/win-unpacked/resources/app.asar" "$inst/resources/app.asar" || die "the installed app.asar differs from win-unpacked's"
  say "installed in $inst_w"

  smoke_app "$inst/$PRODUCT.exe"
  "$WINESERVER" -w

  say "installing again over a running app"
  "$WINE" "$inst/$PRODUCT.exe" > "$WINE_PREFIXES/nsis-app.log" 2>&1 &
  local app=$! t
  for t in $(seq 60); do
    [ "$(running_under "$inst_w")" -ge 2 ] && break
    sleep 1
  done
  [ "$(running_under "$inst_w")" -ge 2 ] || die "the installed app did not start"
  rc=0
  "$WINE" "$setup_exe" /S || rc=$?
  [ "$rc" = 0 ] || die "the installer over a running app exited $rc"
  # 0: it quit through its window's WM_CLOSE; 1: it was terminated
  local app_rc=0
  wait "$app" || app_rc=$?
  "$WINESERVER" -w
  [ "$(running_under "$inst_w")" = 0 ] || die "the app still runs after the installer"
  [ "$app_rc" = 0 ] || die "the installer ended the app (exit $app_rc) instead of closing it"
  [ -f "$inst/$PRODUCT.exe" ] || die "the reinstall left no $PRODUCT.exe"
  say "the installer closed the running app (exit 0) and installed"

  # a run a terminated app left: the uninstaller removes it, and only it
  local temp
  temp="$("$WINE" winepath.exe -u "$("$WINE" cmd.exe /c echo %TEMP% | tr -d '\r')" | tr -d '\r')"
  mkdir -p "$temp/pmb887x-run-left" "$temp/pmb887x-run-other"
  echo 999999 > "$temp/pmb887x-run-left/.owner"
  : > "$temp/pmb887x-run-left/fullflash.bin"

  say "uninstalling /S"
  rc=0
  "$WINE" "$inst/Uninstall $PRODUCT.exe" /S || rc=$?
  "$WINESERVER" -w
  [ "$rc" = 0 ] || die "the uninstaller exited $rc"
  [ ! -e "$inst/$PRODUCT.exe" ] || die "the uninstaller left $PRODUCT.exe"
  [ ! -e "$temp/pmb887x-run-left" ] || die "the uninstaller left a run directory in %TEMP%"
  [ -d "$temp/pmb887x-run-other" ] || die "the uninstaller removed a directory with no .owner"
  rm -rf "$temp/pmb887x-run-other"
  say "uninstalled, the left run directory with it"
}

for s in "${steps[@]}"; do "$s"; done
