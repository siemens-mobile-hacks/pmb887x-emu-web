#!/bin/bash
# An x86_64 Android emulator for tools/platform/android-smoke.mjs when no phone is at
# hand (doc/native/android.md section 7, "Testing without the phone"): Android 15
# (API 35) with Google APIs, headless, on KVM, its GPU SwiftShader.  The app's
# x86_64 APK runs on it; scripts/gate.sh apps takes it when adb lists no
# phone and /dev/kvm exists.
#
#   platforms/android/scripts/android-avd.sh setup    fetch the emulator and the system image,
#                                   write the AVD
#   platforms/android/scripts/android-avd.sh start    boot it, wait for Android, print its serial;
#                                   a boot that fails is stopped
#   platforms/android/scripts/android-avd.sh stop     shut it down, with its helper processes and
#                                   this host's adb server
#
# The emulator, the image and platform-tools go into platforms/android/scripts/android-sdk.sh's
# $WEB_BUILD/android-sdk, pinned by URL and SHA-256 as its pieces are (Google's
# repository2-3.xml and sys-img/google_apis/sys-img2-3.xml list SHA-1 sums;
# these SHA-256 sums were taken from downloads that matched them,
# 2026-11-30), and subject to the Android SDK licence.  The AVD, the
# emulator's home and its log are in $WEB_BUILD/android-avd.  The emulator
# registers with an adb server of this host's (ADB_SERVER_SOCKET is ignored:
# the Docker host's relay cannot reach it), so its tools run without
# ADB_SERVER_SOCKET:
#   node tools/platform/android-smoke.mjs --device emulator-5580 --apk build/android-apk/pmb887x-<version>-x86_64-debug.apk
#
# start needs /dev/kvm, read- and writable: a container is started with
# --device /dev/kvm.  BOOT_TIMEOUT (default 600) is how long start waits.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WEB_DIR="$ROOT"
source "$ROOT/scripts/build-dirs.sh"
source "$ROOT/platforms/android/scripts/android-sdk.sh"

EMU_ZIP=emulator-linux_x64-16970787.zip     # Android Emulator 37.3.10, stable
EMU_SHA=a4405349d8a9c52136ab7861e5331dc40e85574bd91cb8889a298a2ff4c52e26
IMG_ZIP=x86_64-35_r09.zip                   # system-images;android-35;google_apis;x86_64
IMG_SHA=c67b9ba0ff5bc0eb6d046871bfa228af14d4d47b02f0cdae94f048e511b7566e
IMG_DIR=system-images/android-35/google_apis/x86_64
AVD=pmb-x86_64
# not 5554, the default, which scripts/setup-android-emu.sh's emulator takes
PORT=5580
SERIAL="emulator-$PORT"

BASE="$BUILD/android-avd"
LOG="$BASE/emulator.log"
ADB="$ANDROID_SDK/platform-tools/adb"
export ANDROID_AVD_HOME="$BASE/avd" ANDROID_EMULATOR_HOME="$BASE/home"
unset ADB_SERVER_SOCKET

die() { echo "$(basename "$0"): $*" >&2; exit 1; }
say() { echo "$(basename "$0"): $*" >&2; }

# this AVD's emulator processes, of this SDK's emulator only
emu_pids() {
  local p sdk
  sdk="$(realpath -m -- "$ANDROID_SDK/emulator")"
  for p in $(pgrep -f -- "-avd $AVD( |\$)"); do
    case "$(readlink "/proc/$p/exe" 2>/dev/null)" in "$sdk"/*) echo "$p" ;; esac
  done
}

# every process of this SDK's emulator, its helpers (netsimd, crashpad) too
sdk_pids() {
  local e sdk
  sdk="$(realpath -m -- "$ANDROID_SDK/emulator")"
  for e in /proc/[0-9]*/exe; do
    case "$(readlink "$e" 2>/dev/null)" in "$sdk"/*) e="${e#/proc/}"; echo "${e%/exe}" ;; esac
  done
}

cmd_setup() {
  local dl="$ANDROID_SDK/downloads"
  android_fetch "$ANDROID_REPO/$EMU_ZIP" "$dl/$EMU_ZIP" "$EMU_SHA"
  android_fetch "$ANDROID_REPO/sys-img/google_apis/$IMG_ZIP" "$dl/$IMG_ZIP" "$IMG_SHA"
  android_fetch "$ANDROID_REPO/$PLATFORM_TOOLS_ZIP" "$dl/$PLATFORM_TOOLS_ZIP" "$PLATFORM_TOOLS_SHA"
  android_unpack "$dl/$EMU_ZIP" "$ANDROID_SDK/emulator"
  android_unpack "$dl/$IMG_ZIP" "$ANDROID_SDK/$IMG_DIR"
  android_unpack "$dl/$PLATFORM_TOOLS_ZIP" "$ANDROID_SDK/platform-tools"
  # the emulator takes a directory without these for no SDK
  mkdir -p "$ANDROID_SDK/platforms" "$ANDROID_EMULATOR_HOME"

  # written by hand: avdmanager would need the SDK's command-line tools
  local avd="$ANDROID_AVD_HOME/$AVD.avd"
  mkdir -p "$avd"
  printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-35\n' "$avd" > "$ANDROID_AVD_HOME/$AVD.ini"
  cat > "$avd/config.ini" <<EOF
AvdId=$AVD
PlayStore.enabled=false
abi.type=x86_64
avd.ini.encoding=UTF-8
hw.cpu.arch=x86_64
hw.cpu.ncore=4
hw.ramSize=4096
vm.heapSize=512
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
hw.keyboard=yes
hw.sdCard=no
hw.camera.back=none
hw.camera.front=none
disk.dataPartition.size=6G
fastboot.forceColdBoot=yes
image.sysdir.1=$IMG_DIR/
tag.id=google_apis
tag.display=Google APIs
EOF
  say "AVD $AVD in $ANDROID_AVD_HOME ($(timeout 30 "$ANDROID_SDK/emulator/emulator" -version 2>/dev/null | head -1))"
}

cmd_start() {
  [ -x "$ANDROID_SDK/emulator/emulator" ] && [ -f "$ANDROID_AVD_HOME/$AVD.ini" ] || die "no AVD: run $0 setup"
  [ -r /dev/kvm ] && [ -w /dev/kvm ] ||
    die "the emulator needs /dev/kvm, read- and writable (a container: docker run --device /dev/kvm)"
  timeout 20 "$ADB" start-server >/dev/null 2>&1 || die "adb start-server failed"
  if [ -n "$(emu_pids)" ]; then
    say "already running"
  else
    mkdir -p "$BASE"
    setsid nohup "$ANDROID_SDK/emulator/emulator" -avd "$AVD" -port "$PORT" -no-window -no-audio \
      -no-boot-anim -no-snapshot -gpu swiftshader_indirect -accel on >"$LOG" 2>&1 </dev/null &
    say "starting, log: $LOG"
  fi
  local t0 deadline r=""
  t0=$(date +%s)
  deadline=$((t0 + ${BOOT_TIMEOUT:-600}))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    [ -n "$(emu_pids)" ] || { tail -5 "$LOG" >&2; cmd_stop; die "the emulator exited (log: $LOG)"; }
    r="$(timeout 10 "$ADB" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
    [ "$r" = 1 ] && break
    sleep 2
  done
  [ "$r" = 1 ] || { cmd_stop; die "Android did not boot within ${BOOT_TIMEOUT:-600} s (log: $LOG)"; }
  say "Android booted in $(($(date +%s) - t0)) s"
  echo "$SERIAL"
}

# also after a start that failed: what is left of the emulator and the adb
# server go, whether or not it still runs
cmd_stop() {
  local left
  if [ -n "$(emu_pids)" ] && timeout 20 "$ADB" -s "$SERIAL" emu kill >/dev/null 2>&1; then
    for _ in $(seq 30); do [ -z "$(emu_pids)" ] && break; sleep 1; done
  fi
  left="$(sdk_pids)"
  if [ -n "$left" ]; then
    # shellcheck disable=SC2086
    kill $left 2>/dev/null || true
    for _ in $(seq 10); do [ -z "$(sdk_pids)" ] && break; sleep 1; done
    left="$(sdk_pids)"
    # shellcheck disable=SC2086
    [ -z "$left" ] || kill -9 $left 2>/dev/null || true
  fi
  [ ! -x "$ADB" ] || timeout 5 "$ADB" kill-server >/dev/null 2>&1 || true
  say "stopped"
}

case "${1:-}" in
  setup) cmd_setup ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 2 ;;
esac
