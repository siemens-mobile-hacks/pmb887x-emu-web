#!/bin/bash
# Run the correctness gates concurrently and print one verdict table.
#
#   scripts/gate.sh lint      # static checks, no builds: seconds
#   scripts/gate.sh quick     # after an edit, before believing a number
#   scripts/gate.sh keep      # before committing a patch
#   scripts/gate.sh close     # before the session's last commit
#   scripts/gate.sh apps      # the page, the desktop app and the Android app
#
# apps builds and checks the three products side by side: web is the quick
# gate; desktop builds Linux's package with PGO=0 (platforms/desktop/scripts/build-desktop.sh)
# and runs tools/platform/desktop-smoke.mjs on it; android builds both ABIs'
# APKs with PGO=0 and the JVM tests (platforms/android/scripts/build-android.sh), runs
# tools/platform/page-proto-check.mjs on the x86_64 qemu on bionic
# (platforms/android/scripts/android-bionic.sh), then tools/platform/android-smoke.mjs on a
# device: the phone, when adb through the Docker host's relay (ADB_RELAY,
# default tcp:172.17.0.1:5037) lists one, force-stopped afterwards so that
# it charges; else, with a usable /dev/kvm, an emulator
# (platforms/android/scripts/android-avd.sh), without the mic check (it has no audio
# devices), stopped however the job ends; else that step is a SKIP.
# desktop-smoke and page-proto-check expect the HELLO caps APP_CAPS
# (default 0x703, ui's qemu: the qemu-native/ submodule).
#
# The PGO=0 qemus have build directories of their own, so a release build
# after apps does not start over.  The rest is shared with the release
# builds: the Android qemu's dependencies, the stages (build/desktop-qemu-*,
# build/desktop-site, build/android-qemu, build/android-site), the packages
# (build/desktop-dist, build/android-apk) and platforms/android/app/build.  So apps
# never runs at the same time as a release build, and its PGO=0 packages
# replace the release packages of the same target: build those after it.
#
# lint is the unit tests, bash -n, node --check, py_compile, the page's
# preload list, bundle-dist's page lists, the compose files, the untracked
# handoff folder, the docs' links, the layers' boundaries and make -n of
# each Makefile target; a new static check is one more row of the lint
# tier below.  quick has 7 jobs, keep 14 and close
# 23 (--list names them).  Measured on
# this host (32 cores) at aa89576 (2026-11-14): close took 905 s, against
# 2631 s for its jobs one after another, which is the whole point.  It is
# bounded by boot-ordered (754 s -- five boards in one browser, in order,
# and that sequence is the test condition, so it cannot be split).  The
# jobs of quick sum to 763 s and those of keep to 1009 s; the board boots
# (150 s each) are the longest of them.
#
#   --dist D     dist under site/ to gate (default dist)
#   --port P     server port for the browser gates (default 8080).  opsuite
#                starts a server of its own on P+13 (8093 by default), so
#                gates that run at the same time need ports 14 or more apart
#   --jobs N     max concurrent jobs (default 6; each browser gate peaks
#                around 2 GB RSS, so this is a memory bound, not a CPU
#                one).  Note lockstep-full runs its three comparisons
#                with --par 3 internally, so it is worth ~3 slots and
#                ~6 GB on its own -- it is not counted as such here.
#   --only a,b   run just these jobs;  --skip a,b  drops them (a name that
#                is no job of any tier exits 2)
#   --list       print the jobs of each tier and exit
#   --dry-run    print what each job of the tier would run, and run nothing
#
# Why this can be parallel at all: a gate asks whether the guest reaches a
# state, not how fast it got there.  Some ask it by a wall-clock deadline
# (bootcheck's --secs and its instruction minimums, the native suite's 15 s
# boot-init and --timeout, ffboot's MAX, and the job time limits below), but
# each is set far above the time the state takes, so the load of the gates
# running together does not change a verdict.  An overloaded host can still
# fail one: rerun that job alone before believing it.  The benchmarks
# (idlebench/uibench/tcgbench/loadbench) are different: their result IS a
# time, and they must be run alone on a quiet host.  Keep the two apart:
# gates in parallel, measurements serial.
#
# Exit 0 iff every job in the tier passed or was skipped: a job that exits
# 77 had nothing to check here (no docker, say) and shows SKIP in yellow
# (NO_COLOR=1: without the colour).  Per-job logs land in
# tests/results/gate-<stamp>-<random>/<job>.log and the failing tail is printed.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST=dist
PORT=8080
JOBS_MAX=6
TIER=keep
ONLY=""
SKIP=""
LIST=0
DRY_RUN=0
ADB_RELAY="${ADB_RELAY:-tcp:172.17.0.1:5037}"
APP_CAPS="${APP_CAPS:-0x703}"

while [ $# -gt 0 ]; do
  case "$1" in
    lint|quick|keep|close|apps) TIER="$1"; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --dist) DIST="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --jobs) JOBS_MAX="$2"; shift 2 ;;
    --only) ONLY="$2"; shift 2 ;;
    --skip) SKIP="$2"; shift 2 ;;
    --list) LIST=1; shift ;;
    *) echo "gate.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$PORT" -le 65522 ] ||
  { echo "gate.sh: --port must be 1..65522, not '$PORT'" >&2; exit 2; }
PORT_TCG=$((PORT + 13))
[[ "$JOBS_MAX" =~ ^[1-9][0-9]*$ ]] ||
  { echo "gate.sh: --jobs must be 1 or more, not '$JOBS_MAX'" >&2; exit 2; }
# efa-web, ui-acceptance and ffboot take the server from the environment
export PORT
# the playwright browsers are downloaded into tools/chrome; default to
# them, as tools/bench/parbench.sh does
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$ROOT/tools/chrome}"

# name | tiers | needs the browser server | time limit (s) | command
#
# The time limit stops a job that hangs (a frozen page that never answers,
# a qemu that never exits) so that the gate still ends.  Each is about four
# times the job's time in the close gates of 2026-11-14 (boot-* 152 s,
# key-* 27 s, boot-ordered 754 s, lockstep-native 491 s, lockstep-full
# 348 s, firefox 131 s, native 61 s, lockstep-wasm 67 s, ui 55 s), so a
# loaded host does not reach it; a job that does is a FAIL marked TIMEOUT.
# The apps jobs have not been timed yet: theirs are generous guesses for a
# build from scratch.
#
# bootcheck and earlykey are one job per board rather than one job that
# loops: the loop is what made this gate a ten-minute step.  The ORDERED
# multi-board run stays in `close` because booting the boards as
# consecutive pages of one browser is itself a test condition -- the
# second page loads the wasm from cache and starts at full speed, which
# has exposed races the single-board runs miss (see "Gates" in
# doc/lessons.md).
#
# firefox and ui boot a pinned image (--flash, a tools/lib/boards.mjs id),
# not whatever TESTFLASH or the gitignored testflash.local.json names, so
# they run on a fresh clone and boot the same image everywhere.
#
# ui always drives the page's default dist (dist): --dist does not reach
# it.  It is here because nothing else runs it, and a UI check nobody runs
# rots -- its slow-warning check failed unnoticed because a page-level CPU
# throttle does not reach the guest's workers.
JOBS=(
  "unit|lint quick keep close|no|120|node --test '$ROOT'/tests/unit/*.test.mjs"
  "sh|lint|no|120|gate_lint_sh"
  "js|lint|no|120|gate_lint_js"
  "py|lint|no|120|gate_lint_py"
  "preloads|lint|no|60|node '$ROOT/tools/build/page-preloads.mjs' --check"
  "bundle|lint|no|60|bash '$ROOT/platforms/web/scripts/bundle-dist.sh' --check"
  "handoff|lint|no|60|gate_lint_handoff"
  "compose|lint|no|120|gate_lint_compose"
  "doclinks|lint|no|60|node '$ROOT/tools/checks/doclinks.mjs'"
  "boundaries|lint|no|60|node '$ROOT/tools/checks/boundaries.mjs'"
  "make|lint|no|60|gate_lint_make"
  "opsuite|quick keep close|no|600|PORT_TCG=$PORT_TCG WASM=1 TCGISA_DIST=$DIST bash '$ROOT/scripts/run-tcg-isa.sh'"
  "boot-s75|quick keep close|yes|600|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150 --flash s75"
  "boot-el71|quick keep close|yes|600|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150 --flash el71"
  "boot-ke800|quick keep close|yes|600|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150 --flash ke800"
  "boot-cx70|quick keep close|yes|600|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150 --flash cx70"
  "boot-ke970|quick keep close|yes|600|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150 --flash ke970"
  "key-s75|keep close|yes|300|node '$ROOT/tools/checks/earlykey.mjs' --port $PORT --dist $DIST --board s75"
  "key-el71|keep close|yes|300|node '$ROOT/tools/checks/earlykey.mjs' --port $PORT --dist $DIST --board el71"
  "key-ke800|keep close|yes|300|node '$ROOT/tools/checks/earlykey.mjs' --port $PORT --dist $DIST --board ke800"
  "key-cx70|keep close|yes|300|node '$ROOT/tools/checks/earlykey.mjs' --port $PORT --dist $DIST --board cx70"
  "key-ke970|keep close|yes|300|node '$ROOT/tools/checks/earlykey.mjs' --port $PORT --dist $DIST --board ke970"
  "native|keep close|no|900|node '$ROOT/tests/run.mjs' --label gate --timeout 240"
  "lockstep-wasm|keep close|yes|600|node '$ROOT/tools/checks/lockstep-wasm.mjs' --port $PORT --dist $DIST --insns 250e6 --runs 1 --label gate-wasm"
  "boot-ordered|close|yes|2400|node '$ROOT/tools/checks/bootcheck.mjs' --port $PORT --dist $DIST --secs 150"
  "lockstep-native|close|no|1800|bash '$ROOT/scripts/run-lockstep.sh'"
  "lockstep-full|close|yes|1500|node '$ROOT/tools/checks/lockstep-wasm.mjs' --port $PORT --dist $DIST --insns 2.5e9 --runs 3 --par 3 --label gate-close"
  "firefox|close|yes|600|gate_firefox"
  "detect|close|no|300|node '$ROOT/tools/checks/detect-check.mjs'"
  "efa-web|close|yes|300|PORT=$PORT node '$ROOT/tools/checks/efa-web.mjs' && PORT=$PORT node '$ROOT/tools/checks/efa-web.mjs' noefa"
  "ui|close|yes|600|PORT=$PORT node '$ROOT/tools/checks/ui-acceptance.mjs' --flash s75"
  "card|close|yes|600|node '$ROOT/tools/checks/cardcheck.mjs' --port $PORT --dist $DIST --flash el71"
  "cardfolder|close|yes|600|node '$ROOT/tools/checks/cardfoldercheck.mjs' --port $PORT --dist $DIST --flash s75"
  "cardfolder-ro|close|yes|600|node '$ROOT/tools/checks/cardfoldercheck.mjs' --port $PORT --dist $DIST --flash s75 --read-only"
  "web|apps|no|3600|gate_apps_web"
  "desktop|apps|no|7200|gate_apps_desktop"
  "android|apps|no|10800|gate_apps_android"
)

# ffboot reports in text, not an exit code: the Firefox module budget is
# blown when modules created exceed batch closes + compactions (temp>0),
# and any page error is a failure.
gate_firefox() {
  local tmp progress errors
  tmp="$(mktemp)"
  # tee rather than capture: a two-minute job whose log stays empty until
  # it exits is indistinguishable from a hung one.
  BROWSER=firefox PORT="$PORT" MAX=120 node "$ROOT/tools/checks/ffboot.mjs" --flash s75 "$DIST" 2>&1 | tee "$tmp"
  progress="$(grep -o 'progress=.*' "$tmp" | tail -1 | cut -d= -f2-)"
  errors="$(grep -o 'errors=[0-9]*' "$tmp" | tail -1 | cut -d= -f2)"
  rm -f "$tmp"
  [ -n "$progress" ] && [ -n "$errors" ] || { echo "gate: ffboot produced no verdict"; return 1; }
  [ "$errors" = "0" ] || { echo "gate: ffboot errors=$errors"; return 1; }
  [ "$progress" = "ok" ] || { echo "gate: ffboot progress=$progress"; return 1; }
  return 0
}

# The lint jobs check the tracked files (git ls-files: not the submodules'),
# wherever they are, so a file moved within the tree needs no edit here.
gate_lint_sh() {
  cd "$ROOT" && git ls-files -z '*.sh' | xargs -0 -r -n1 bash -n
}

# node --check passes a .js that does not parse at all as long as it has an
# import or an export (it takes it for a module and checks no further), so
# a .js is checked as a module: every one here is one
lint_js_file() {
  local out
  case "$1" in
    *.js) out="$(node --input-type=module --check <"$1" 2>&1)" ;;
    *) out="$(node --check "$1" 2>&1)" ;;
  esac || { printf '%s:\n%s\n' "$1" "$out"; return 1; }
}
gate_lint_js() {
  cd "$ROOT" &&
    git ls-files -z '*.js' '*.mjs' '*.cjs' ':!:site/dist*' ':!:**/node_modules/**' |
    xargs -0 -r -n1 -P "$(nproc)" bash -c 'lint_js_file "$1"' _
}

gate_lint_py() {
  local tmp rc=0
  tmp="$(mktemp -d)"
  (cd "$ROOT" && git ls-files -z '*.py' | PYTHONPYCACHEPREFIX="$tmp" xargs -0 -r python3 -m py_compile) || rc=$?
  rm -rf "$tmp"
  return "$rc"
}

# doc/s75-ui-handoff/ stays untracked (.git/info/exclude)
gate_lint_handoff() {
  local tracked
  tracked="$(git -C "$ROOT" ls-files doc/s75-ui-handoff)"
  [ -z "$tracked" ] || { echo "gate: doc/s75-ui-handoff/ is never committed, but git has:"; echo "$tracked"; return 1; }
}

# Each tracked docker-compose.yml, alone and with each docker-compose.*.yml
# beside it, resolves without the local .env, and the build contexts,
# Dockerfiles and bind-mounted directories it names exist. A mount from
# dist/ is the bundle's (the presets), which a fresh checkout has not made.
gate_lint_compose() {
  docker compose version >/dev/null 2>&1 || { echo "gate: no docker compose here"; return 77; }
  cd "$ROOT" || return 1
  local base overlay files rc=0
  for base in $(git ls-files '*docker-compose.yml'); do
    for overlay in "" $(git ls-files "$(dirname "$base")/docker-compose.*.yml"); do
      files=(-f "$base")
      [ -z "$overlay" ] || files+=(-f "$overlay")
      echo "gate: docker compose ${files[*]} config"
      docker compose --env-file /dev/null "${files[@]}" config --format json | ROOT="$ROOT" node -e '
        const fs = require("fs"), path = require("path");
        const built = path.join(process.env.ROOT, "dist") + path.sep;
        const bad = [];
        for (const [name, s] of Object.entries(JSON.parse(fs.readFileSync(0)).services)) {
          if (s.build) {
            if (!fs.existsSync(s.build.context)) bad.push(`${name}: no build context ${s.build.context}`);
            const df = path.resolve(s.build.context, s.build.dockerfile || "Dockerfile");
            if (!fs.existsSync(df)) bad.push(`${name}: no Dockerfile ${df}`);
          }
          for (const v of s.volumes || [])
            if (v.type === "bind" && !v.source.startsWith(built) && !fs.existsSync(v.source)) bad.push(`${name}: no ${v.source} to mount`);
        }
        if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
      ' || rc=1
    done
  done
  return "$rc"
}

# The Makefile's targets: each one in .PHONY has a help line and the other
# way round, and make -n resolves each (it runs nothing but a sub-make's -n)
gate_lint_make() {
  command -v make >/dev/null || { echo "gate: no make here"; return 77; }
  cd "$ROOT" || return 1
  local t rc=0 helped phony
  helped="$(sed -n 's/^\([a-z0-9-]*\):.*## .*/\1/p' Makefile | sort)"
  phony="$(make -pn help 2>/dev/null | sed -n 's/^\.PHONY: //p' | tr ' ' '\n' | grep . | sort)"
  [ "$helped" = "$phony" ] ||
    { echo "gate: .PHONY and the help lines differ:"; diff <(echo "$phony") <(echo "$helped"); rc=1; }
  make -s help >/dev/null || rc=1
  for t in $helped; do
    make -n "$t" >/dev/null || { echo "gate: make -n $t failed"; rc=1; }
  done
  return "$rc"
}

# The apps jobs run their commands through gate_step, which only prints
# them under --dry-run.  A step the job could not take (no device) is
# written to GATE_NOTE, which the verdict table shows.
gate_step() {
  echo "+ $*"
  [ "${GATE_DRY_RUN:-0}" = 1 ] || "$@"
}

gate_apps_web() {
  gate_step bash "$ROOT/scripts/gate.sh" quick --port "$PORT" --dist "$DIST" || return
  [ "${GATE_DRY_RUN:-0}" = 0 ] ||
    bash "$ROOT/scripts/gate.sh" quick --port "$PORT" --dist "$DIST" --dry-run | sed 's/^/    /'
}

gate_apps_desktop() {
  local dir=linux-unpacked
  [ "$(uname -m)" != aarch64 ] || dir=linux-arm64-unpacked
  gate_step env PGO=0 bash "$ROOT/platforms/desktop/scripts/build-desktop.sh" --target linux qemu site pack &&
    gate_step xvfb-run -a node "$ROOT/tools/platform/desktop-smoke.mjs" --app "$ROOT/build/desktop-dist/$dir/pmb887x-desktop" --caps "$APP_CAPS"
}

gate_apps_android() {
  gate_step env PGO=0 bash "$ROOT/platforms/android/scripts/build-android.sh" qemu site apk test &&
    gate_step bash "$ROOT/platforms/android/scripts/android-bionic.sh" x86_64 &&
    gate_step node "$ROOT/tools/platform/page-proto-check.mjs" --qemu "$GATE_BUILD/android-bionic/x86_64/qemu" --caps "$APP_CAPS" &&
    gate_android_device
}

# the newest debug APK of an ABI
gate_apk() {
  local f
  f="$(ls -t "$GATE_BUILD"/android-apk/pmb887x-*-"$1"-debug.apk 2>/dev/null | head -1)"
  echo "${f:-$GATE_BUILD/android-apk/pmb887x-*-$1-debug.apk}"
}

# the app force-stopped when the job's shell exits, however it does, so
# that a phone is not left emulating
gate_device_phone() {  # <adb> <serial> <abi>
  local stop rc=0
  stop="timeout 5 env ADB_SERVER_SOCKET=$ADB_RELAY $(printf %q "$1") -s $(printf %q "$2") shell am force-stop io.github.siemens_mobile_hacks.pmb887x"
  [ "${GATE_DRY_RUN:-0}" = 1 ] || trap "$stop" EXIT
  gate_step env ADB_SERVER_SOCKET="$ADB_RELAY" node "$ROOT/tools/platform/android-smoke.mjs" --device "$2" --apk "$(gate_apk "$3")" || rc=$?
  [ "${GATE_DRY_RUN:-0}" = 0 ] || echo "+ $stop   (on the job's exit)"
  return "$rc"
}

# The emulator has an adb server of its own, here, not the relay's.  It is
# stopped when the job's shell exits, however it does: a boot that timed
# out and the job's time limit too (the emulator runs in a session of its
# own, out of the cleanup's reach).  It has no audio devices (-no-audio):
# the mic check, which needs an input device, is left out.
gate_device_emulator() {
  local serial=SERIAL stop rc=0
  stop="bash $(printf %q "$ROOT/platforms/android/scripts/android-avd.sh") stop"
  gate_step bash "$ROOT/platforms/android/scripts/android-avd.sh" setup || return
  echo "+ bash $ROOT/platforms/android/scripts/android-avd.sh start"
  if [ "${GATE_DRY_RUN:-0}" = 0 ]; then
    trap "$stop" EXIT
    serial="$(bash "$ROOT/platforms/android/scripts/android-avd.sh" start)" || return 1
    serial="${serial##*$'\n'}"
    echo "device step: the emulator, without the mic check" >"$GATE_NOTE"
  fi
  gate_step env -u ADB_SERVER_SOCKET node "$ROOT/tools/platform/android-smoke.mjs" --device "$serial" --apk "$(gate_apk x86_64)" --skip mic || rc=$?
  [ "${GATE_DRY_RUN:-0}" = 0 ] || echo "+ $stop   (on the job's exit)"
  return "$rc"
}

gate_android_device() {
  local adb="$GATE_BUILD/android-sdk/platform-tools/adb" serial abi kvm
  [ -x "$adb" ] || adb=adb
  if [ "${GATE_DRY_RUN:-0}" = 1 ]; then
    echo "+ timeout 5 env ADB_SERVER_SOCKET=$ADB_RELAY $adb devices"
    echo "if that lists a phone SERIAL, its ABI from getprop ro.product.cpu.abi:"
    gate_device_phone "$adb" SERIAL ABI | sed 's/^/  /'
    echo "else if /dev/kvm is read- and writable (here: $([ -r /dev/kvm ] && [ -w /dev/kvm ] && echo yes || echo no)):"
    gate_device_emulator | sed 's/^/  /'
    echo "else: the device step is a SKIP"
    return 0
  fi
  serial="$(ADB_SERVER_SOCKET="$ADB_RELAY" timeout 5 "$adb" devices 2>/dev/null | awk 'NR > 1 && $2 == "device" { print $1; exit }')"
  if [ -n "$serial" ]; then
    abi="$(ADB_SERVER_SOCKET="$ADB_RELAY" timeout 5 "$adb" -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')"
    echo "gate: the phone $serial ($abi) over $ADB_RELAY"
    gate_device_phone "$adb" "$serial" "$abi"
  elif [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
    echo "gate: no phone over $ADB_RELAY; an emulator, with /dev/kvm"
    gate_device_emulator
  else
    kvm="no /dev/kvm"
    [ ! -e /dev/kvm ] || kvm="/dev/kvm not read- and writable"
    echo "gate: no phone over $ADB_RELAY and $kvm: the device step is skipped"
    echo "device step SKIP: no phone over adb, $kvm" >"$GATE_NOTE"
  fi
}

GATE_BUILD="$(realpath -m -- "${WEB_BUILD:-$ROOT/build}")"

# a job runs in a bash of its own under timeout
export -f gate_firefox gate_lint_sh lint_js_file gate_lint_js gate_lint_py gate_lint_handoff gate_lint_compose gate_lint_make \
  gate_step gate_apps_web gate_apps_desktop gate_apps_android gate_apk gate_device_phone gate_device_emulator \
  gate_android_device
export ROOT DIST ADB_RELAY APP_CAPS GATE_BUILD

in_list() { case ",$2," in *,"$1",*) return 0 ;; *) return 1 ;; esac; }

all_names=""
for j in "${JOBS[@]}"; do
  IFS='|' read -r name _rest <<<"$j"
  all_names+="$name,"
done
IFS=, read -ra asked <<<"$ONLY,$SKIP"
for name in "${asked[@]}"; do
  [ -z "$name" ] || in_list "$name" "$all_names" ||
    { echo "gate.sh: no job named '$name' (gate.sh --list prints them)" >&2; exit 2; }
done

if [ "$LIST" = 1 ]; then
  for t in lint quick keep close apps; do
    printf '%-7s' "$t:"
    for j in "${JOBS[@]}"; do
      IFS='|' read -r name tiers _rest <<<"$j"
      [[ " $tiers " == *" $t "* ]] && printf ' %s' "$name"
    done
    echo
  done
  exit 0
fi

selected=()
names_selected=()
for j in "${JOBS[@]}"; do
  IFS='|' read -r name tiers _rest <<<"$j"
  [[ " $tiers " == *" $TIER "* ]] || continue
  [ -z "$ONLY" ] || in_list "$name" "$ONLY" || continue
  [ -z "$SKIP" ] || ! in_list "$name" "$SKIP" || continue
  selected+=("$j")
  names_selected+=("$name")
done
[ ${#selected[@]} -gt 0 ] || { echo "gate.sh: no jobs selected" >&2; exit 2; }

# ---- the browser gates need a server: this checkout's, or one of its own --
need_server=0
for j in "${selected[@]}"; do
  IFS='|' read -r _n _t srv _rest <<<"$j"
  [ "$srv" = yes ] && need_server=1
done

# The native jobs run the reference builds of qemu-wasm/ as it is checked out;
# they are brought up to date before any job starts (below: incremental,
# seconds when nothing changed).  Concurrent jobs must not each rebuild
# them, and a lockstep job against a stale reference fails for nothing.
#
# The desktop job's pack runs npm ci after a change to package-lock.json,
# which empties the root node_modules, and with it the playwright-core every
# other job's browser runs on: it is done first, once.
need_jit=0 need_tci=0 need_plugins=0 need_packages=0
for name in "${names_selected[@]}"; do
  case "$name" in
    native|lockstep-wasm|lockstep-full) need_jit=1 ;;
    opsuite|lockstep-native) need_jit=1 need_tci=1 ;;
    desktop) need_packages=1 ;;
  esac
  case "$name" in
    native|lockstep-*) need_plugins=1 ;;
  esac
done

if [ "$DRY_RUN" = 1 ]; then
  echo "gate: tier=$TIER jobs=${#selected[@]} (--dry-run: nothing is run)"
  [ "$need_server" = 0 ] || echo "first: a server of this checkout's site/ on port $PORT (scripts/serve-local.sh)"
  [ "$need_jit" = 0 ] || echo "first: bash $ROOT/scripts/build-native.sh"
  [ "$need_tci" = 0 ] || echo "first: bash $ROOT/scripts/build-native-tci.sh"
  [ "$need_plugins" = 0 ] || echo "first: bash $ROOT/scripts/build-plugins.sh"
  [ "$need_packages" = 0 ] || echo "first: bash $ROOT/platforms/desktop/scripts/build-desktop.sh packages"
  for j in "${selected[@]}"; do
    IFS='|' read -r name _t _s limit cmd <<<"$j"
    echo "[$name] time limit ${limit}s"
    case "$cmd" in
      gate_apps_*) GATE_DRY_RUN=1 bash -c "$cmd" | sed 's/^/  /' ;;
      *) echo "  + $cmd" ;;
    esac
  done
  exit 0
fi

# A gate stopped half way must not leave its jobs behind: their browsers and
# the unpaced native qemus keep running on their own otherwise.  The same
# goes for its server and for a pre-step (a native build) still running.
#
# A signal from outside (`timeout 170 gate.sh`, Ctrl-C, a closed terminal)
# reaches the whole process group of this shell, so the job subshells die
# with it and their children cannot be found from them any more.  Each job's
# `timeout` leads a process group of its own (it calls setpgid), which the
# signal does not reach; the job records that group in JOBDIR and the
# cleanup kills every member of it and everything below them.  Playwright
# starts its browser in a session of its own, which is why the descendants
# are collected as well as the group.
SRV="" pre="" JOBDIR=""
# the jobs not yet reaped, by pid: a finished job's pid can be reused
declare -A live=()
descendants() {
  local c
  for c in $(pgrep -P "$1"); do echo "$c"; descendants "$c"; done
}
cleanup() {
  local p g f all=()
  for p in "${!live[@]}" $pre; do
    kill -0 "$p" 2>/dev/null && all+=("$p" $(descendants "$p"))
  done
  if [ -n "$JOBDIR" ]; then
    for f in "$JOBDIR"/*; do
      [ -f "$f" ] || continue
      g="$(<"$f")"
      for p in $(pgrep -g "$g"); do all+=("$p" $(descendants "$p")); done
    done
  fi
  if [ ${#all[@]} -gt 0 ]; then
    kill "${all[@]}" 2>/dev/null
    # a browser or a qemu can take a moment over a TERM; whatever is left
    # after 15 s is killed, so that nothing outlives the gate
    for _ in $(seq 150); do
      for p in "${all[@]}"; do kill -0 "$p" 2>/dev/null && break; p=""; done
      [ -z "$p" ] && break
      sleep 0.1
    done
    kill -KILL "${all[@]}" 2>/dev/null
  fi
  [ -z "$SRV" ] || kill "$SRV" 2>/dev/null
  [ -z "$JOBDIR" ] || rm -rf "$JOBDIR"
  return 0
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# A trap runs only once a foreground command has finished, so a step that
# can take minutes runs in the background, where `wait` gives way to it.
run_pre() { # <log> <command...>
  local rc=0
  "${@:2}" >"$1" 2>&1 &
  pre=$!
  wait "$pre" || rc=$?
  pre=""
  return "$rc"
}

# A server that already answers on the port is used only if it serves this
# checkout's site/: the page (app.js) and the dist's engine (qemu-source.txt)
# must be the ones here, or the gate would pass another tree.
served_is_ours() {
  local f served
  for f in app.js "$DIST/qemu-source.txt"; do
    served="$(curl -sf "http://127.0.0.1:$PORT/$f" 2>/dev/null)" || served="<none>"
    [ -f "$ROOT/site/$f" ] || { [ "$served" = "<none>" ] && continue; }
    if [ ! -f "$ROOT/site/$f" ] || [ "$served" != "$(cat "$ROOT/site/$f")" ]; then
      echo "gate: the server on $PORT does not serve this checkout (its $f differs from site/$f);" \
           "stop it or pick another --port" >&2
      return 1
    fi
  done
}

if [ "$need_server" = 1 ]; then
  if curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then
    served_is_ours || exit 1
  else
    echo "gate: starting serve.mjs on $PORT"
    # shellcheck source=serve-local.sh
    . "$ROOT/scripts/serve-local.sh"
    start_serve "$ROOT" "$PORT" || { echo "gate: no serve.mjs of its own on $PORT"; exit 1; }
  fi
fi

# serve.mjs regenerates the gzip sidecar on the first request after a
# deploy; paying that inside a gate's own boot has faked slow starts before.
if [ "$need_server" = 1 ]; then
  run_pre /dev/null curl -s -o /dev/null -H 'Accept-Encoding: gzip' \
    "http://127.0.0.1:$PORT/$DIST/qemu-system-arm.wasm" || true
fi

# mktemp: two gates started in the same second must not share a directory
mkdir -p "$ROOT/tests/results"
LOGDIR="$(mktemp -d "$ROOT/tests/results/gate-$(date +%Y%m%d-%H%M%S)-XXXX")"

if [ "$need_jit" = 1 ]; then
  echo "gate: native reference build (scripts/build-native.sh)"
  run_pre "$LOGDIR/build-native.log" bash "$ROOT/scripts/build-native.sh" ||
    { echo "gate: native reference build failed: $LOGDIR/build-native.log"; exit 1; }
fi
if [ "$need_tci" = 1 ]; then
  echo "gate: native TCI build (scripts/build-native-tci.sh)"
  run_pre "$LOGDIR/build-native-tci.log" bash "$ROOT/scripts/build-native-tci.sh" ||
    { echo "gate: native TCI build failed: $LOGDIR/build-native-tci.log"; exit 1; }
fi
if [ "$need_plugins" = 1 ]; then
  echo "gate: test plugins (scripts/build-plugins.sh)"
  run_pre "$LOGDIR/build-plugins.log" bash "$ROOT/scripts/build-plugins.sh" ||
    { echo "gate: plugin build failed: $LOGDIR/build-plugins.log"; exit 1; }
fi
if [ "$need_packages" = 1 ]; then
  echo "gate: node packages (platforms/desktop/scripts/build-desktop.sh packages)"
  run_pre "$LOGDIR/node-packages.log" bash "$ROOT/platforms/desktop/scripts/build-desktop.sh" packages ||
    { echo "gate: npm ci failed: $LOGDIR/node-packages.log"; exit 1; }
fi

JOBDIR="$(mktemp -d "${TMPDIR:-/tmp}/gate-jobs-XXXXXX")"

echo "gate: tier=$TIER dist=$DIST jobs=${#selected[@]} concurrency=$JOBS_MAX"
echo "gate: logs in $LOGDIR"
t_all=$(date +%s)

# The server started above is a background job of this shell too: count and
# wait for the gate's own jobs only, or the wait never returns.
names=()
# waits for one job to end and forgets it
reap_one() {
  local done_pid="" rc=0
  wait -n -p done_pid "${!live[@]}" 2>/dev/null || rc=$?
  if [ -n "$done_pid" ]; then
    unset "live[$done_pid]"
  elif [ "$rc" = 127 ]; then
    live=()
  fi
}
for j in "${selected[@]}"; do
  IFS='|' read -r name _t _s limit cmd <<<"$j"
  names+=("$name")
  while [ "${#live[@]}" -ge "$JOBS_MAX" ]; do reap_one; done
  (
    export GATE_NOTE="$LOGDIR/$name.note"
    t0=$(date +%s)
    # timeout signals the job's whole process group; -k for one that
    # ignores the TERM.  Started in the background so that its pid, the
    # group's id, can be recorded for cleanup()
    timeout -k 30 "$limit" bash -c "$cmd" >"$LOGDIR/$name.log" 2>&1 &
    echo "$!" >"$JOBDIR/$name"
    wait "$!"
    rc=$?
    rm -f "$JOBDIR/$name"
    secs=$(( $(date +%s) - t0 ))
    if { [ "$rc" = 124 ] || [ "$rc" = 137 ]; } && [ "$secs" -ge "$limit" ]; then
      echo "gate: $name timed out after ${limit}s" >>"$LOGDIR/$name.log"
      rc=timeout
    fi
    echo "$rc $secs" >"$LOGDIR/$name.rc"
  ) &
  live[$!]=1
done
while [ "${#live[@]}" -gt 0 ]; do reap_one; done

yellow="" plain=""
[ -n "${NO_COLOR:-}" ] || { yellow=$'\e[33m' plain=$'\e[0m'; }
echo
printf '%-16s %-7s %7s  %s\n' JOB VERDICT TIME LOG
fail=0
for name in "${names[@]}"; do
  read -r rc secs <"$LOGDIR/$name.rc" 2>/dev/null || { rc=99; secs=0; }
  color=""
  case "$rc" in
    0) verdict=PASS ;;
    77) verdict=SKIP color=$yellow ;;
    timeout) verdict=TIMEOUT; fail=1 ;;
    *) verdict=FAIL; fail=1 ;;
  esac
  printf '%-16s %s%-7s%s %6ss  %s\n' "$name" "$color" "$verdict" "${color:+$plain}" "$secs" "$LOGDIR/$name.log"
  [ ! -s "$LOGDIR/$name.note" ] || sed "s/^/                 $yellow/; s/\$/$plain/" "$LOGDIR/$name.note"
done

if [ "$fail" = 1 ]; then
  for name in "${names[@]}"; do
    read -r rc _ <"$LOGDIR/$name.rc" 2>/dev/null || rc=99
    { [ "$rc" = 0 ] || [ "$rc" = 77 ]; } && continue
    echo
    echo "---- $name (exit $rc), last 25 lines ----"
    tail -25 "$LOGDIR/$name.log"
  done
fi

echo
echo "gate: $TIER $( [ $fail = 0 ] && echo GREEN || echo RED ) in $(( $(date +%s) - t_all ))s"
exit $fail
