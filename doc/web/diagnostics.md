# Diagnostics toolkit

Everything here lives in `tools/` and drives the page with playwright-core.
It is sorted into `checks/` (the gate's and other end-to-end checks),
`bench/` (benchmarks and profilers), `probes/` (cost studies and one-off
probes), `dev/` (the session daemon, tracers, the dev server), `build/`
(what the build and the bundle run), `platform/` (the desktop and Android
app checks) and `lib/` (the shared modules); `perf/` holds the perf-run
scripts and `test_targets/` the reference pictures.
`npm ci` at the repository root installs the package (pinned in the root
`package-lock.json`, which `tools/` shares with the desktop app as an npm
workspace; `npm ci -w tools` installs the tools' packages alone, but empties
the root `node_modules` first, the desktop's Electron with it), not the
browsers; they live in `tools/chrome`, put there
once with `PLAYWRIGHT_BROWSERS_PATH=$PWD/chrome npx playwright-core install
chromium-headless-shell firefox` (run in `tools/`), and every tool needs
`PLAYWRIGHT_BROWSERS_PATH` pointing there. `scripts/gate.sh`,
`scripts/run-tcg-isa.sh` and `tools/bench/parbench.sh` set it themselves; for
any other tool, `export PLAYWRIGHT_BROWSERS_PATH=$PWD/tools/chrome` from
the repo root. Most tools
take the test fullflash from `tools/testflash.local.json` (copy the
`.example`) and the server port from `PORT` (default 8080). Four take the
port as an argument instead: `costack-suite.mjs [port] [dist]`,
`tcgisa.mjs [port] [dist] …` and `verify-boot.mjs <tag> <secs> [port]`
(default 8080), and `uidiff.mjs <portA> <portB>`, which compares two
servers. `bootcheck.mjs`, `earlykey.mjs`, `gsmcheck.mjs` and
`lockstep-wasm.mjs` take `--port`, defaulting to `PORT`; they refuse an
option they do not know (exit 2).

Headless Firefox needs an audio output to play or record sound: on a host
with none (a container) its `AudioContext` stays suspended, and the page's
recordings come out silent (Copy diagnostics: `audio.state` "suspended").
A PulseAudio null sink is enough (`pulseaudio --load="module-null-sink
sink_name=nul" --load=module-native-protocol-unix`, with `XDG_RUNTIME_DIR`
at its socket's folder). Chromium has a fake output of its own.

## Page URL parameters

| Param | Effect |
|---|---|
| `?dist=<dir>` | build output under `site/` to run: default `dist` (wasm64 TCG backend); any `dist-*` A/B snapshot. Only a bare directory name (letters, digits, `_`, `.`, `-`; not `.` or `..`) is taken; anything else blocks Start with a message |
| `?bank=<s>` | `vcpu-timers-bank`: for the guest's first `<s>` seconds of its own clock (default 30, the boot) time lost to a slow host is caught up — whenever the guest idles — instead of dropped; `0` = upstream (lag over 100 ms is dropped). The clock never runs ahead of wall time. While banked the `· slow` warning stays off (see below) |
| `?idlelead=<us>` | `vcpu-timers-idle-lead`: while the guest waits for an interrupt, its virtual timers run in batches up to `<us>` ahead of wall time, so the vCPU thread sleeps once per batch instead of once per timer (the DSP sync timer fires every 100 us). Default 2000; `0` = the idle clock follows wall time exactly. A build older than the option needs `?qargs=` with its own `-accel` |
| `?trace=<channels>` | `-debug-channels log=<channels>,io=<channels>` (e.g. `trace=dsp,scu`): log lines and register accesses of the matching devices. A channel is a pattern matched against device ids, QOM types and their parents, and subchannels (`dsp.*`); the flash is `cfi-flash`. qemu exits on a pattern that matches nothing (`qemu-wasm/qemu-options.hx`) |
| `?tracebuf=1` | buffer raw stderr in `window.__qemulog` (no console flood) |
| `?debug=1` | print every stderr line to console (no dedup) |
| `?qargs=<args>` | append raw qemu arguments (e.g. `qargs=-d exec -D /exec.log`). One that carries its own `-accel` replaces the default `-accel tcg,thread=multi,vcpu-timers=on,vcpu-timers-bank=30,vcpu-timers-idle-lead=2000,cross-page-links=on`: lockstep-wasm passes its `-accel` with `vcpu-timers-deterministic=on` (the clock without real time, unpaced) this way |
| `?env=NAME=VAL` | extra environment for the build (repeatable) — what qemu still reads is its own section below |
| `?suite=<url>` | boot a bare-metal versatilepb image instead of a phone (`dist/tcgisa.bin`, `dist/tcgbench.bin`) |
| `?lockstep=1` (+ `ls-*`) | built-in guest-state fold on the wasm64 backend — the b-side of `tools/checks/lockstep-wasm.mjs`; `ls-*` params (`insns`, `period`, `epoch`, `meminsns`, `mem`, `from`, `to`) set the insn budget and grid |
| `?sound=off` | no audiodev at all. lockstep-wasm uses it, because the native leg it is compared with boots without one. The benchmarks keep sound on: bootbench and scenebench measure the audio |
| `?serialpoll=1` | don't tap the serial log's MEMFS ops — read the file on a 1 Hz timer instead (the page's fallback path; `SERIAL_POLL=1 tools/checks/exitcheck.mjs` takes it through the EXIT checks) |

Fullflash, device, IMEI/ESN, SIM, operator, startup, the clock's start
(`-rtc base=`; a `?qargs=` with its own `-rtc` replaces it) and the Siemens
key mode are set on the start screen and the screens it opens (Own fullflash,
Device, SIM & network, Advanced), not params. **Copy diagnostics**
carries the last of those as `siemensMode`, and what it did to this run's
image as `siemensKeys` (`changed`/`complete` for a recalculation, the
recovered `esn` and whether it came from the cache for a sweep).
The pflash drive is always writable — the image only lives in this run's
MEMFS, and **Flash** (under Export while the phone runs, and on Phone
stopped) hands that copy back. The stats HUD is a control too:
a two-line strip sampled at 2 Hz. Line 1 is this second's guest: speed
(`1.00×` — virtual seconds per wall second, 1.0 = real time, below it the
guest is compute-bound; green ≥ 0.95, amber ≥ 0.80, red under), `MIPS`
(guest insns/s), `fps`, the
page's own paint cost in `ms`, `lag` (wall − virtual: time the guest has
lost to a slow host) and `halt/s`. `lag` counts from the run start, or
from the end of the bank (`?bank=`) once that has happened — after the
bank the clock *drops* lag over 100 ms rather than paying it back, so
carrying the boot's lag past that point would show an amber token for a
debt that no longer exists. Line 2 is the machine:
a short user agent (`Android 8 · Chrome 147 · SM-G955U`), cores, memory and
`isolated`. Narrow screens drop whole tokens off the line rather than wrap
or shrink, paint first.

**Performance HUD** (Controls ▸ Diagnostics in the phone layout, the
Setup panel on desktop) draws it over the top edge of the phone's screen,
at every width, shown only while a guest is booting or running. It starts
off and the choice is remembered. Either way the run's title ("Running
3:12", on the Controls screen, and on desktop the left panel) gains `· slow` after
three seconds under 0.80× — except while the clock is still banked
(`?bank=` above), where below 1.00× is a guest that is behind and will
catch up, not a slow one. The three-second
hysteresis restarts when the bank ends. The HUD's own `×` and `lag` tokens keep
their colours throughout: the strip is a raw instrument, `· slow` is a
judgement about whether the user should care.

**Copy diagnostics**, under the toggle (and in Help, under About in the
phone layout, and on Phone stopped), puts the last 60 s of samples,
the 10 s averages, the environment and the full unmodified user agent on the
clipboard as JSON — which is how a phone without a debugger reports its own
number. `window.__hud.diagnostics()` returns the same object.

## Environment (`?env=NAME=VAL`, repeatable)

The port has no tuning or measurement knobs: an A/B of a mechanism is a
build (`tools/perf/swab.sh`), and a census is a temporary patch
(performance.md, Counters and censuses). What qemu reads
(`git grep getenv` in the submodule):

| Variable | Effect |
|---|---|
| `W64_LOCKSTEP`, `W64_LOCKSTEP_*` | the page's built-in guest-state fold; set by `?lockstep=1` + `ls-*` and driven by `tools/checks/lockstep-wasm.mjs`, not set by hand |
| `QEMU_COSTACK=1` | logs every distinct stack at a coroutine switch, for `tools/probes/asyncify-audit.mjs` ([lessons.md](../lessons.md), Emscripten runtime) |
| `PMB887X_BOARD`, `PMB887X_STARTUP`, `PMB887X_FLASH0_OTP0/1`, `PMB887X_FLASH0_EFA_FILE` | set by the page (and `run-native.sh`) from the device, the startup mode, IMEI and ESN (Advanced) and the EFA sidecar (`hw/arm/pmb887x/board.c`, `board/startup.c`, `board/memory.c`) |
| `PMB887X_MEMORY_TIMING=1`, `PMB887X_WAIT_FOR_SERIAL=1`, `QEMU_ARM_STOP_ON_EXCP` | upstream board options (`hw/arm/pmb887x/board.c`) |

Device tracing and the SIM are qemu options, not environment:
`-debug-channels` (page `?trace=`) and `-device gsm-sim`.

## The engine on `window.__emu`, exports on `window.__qemu` (the emscripten module)

`window.__emu` is the last run's engine, on wasm and natively: the members
[architecture.md](../architecture.md) lists under The engine, such as
`__emu.vclock()`, `__emu.keysQueued()` or `__emu.cardState()`. Natively it
is `engine-native.js`'s `NativeEngine`, whose `st` holds the last `STATUS`.
On wasm, `window.__qemu` is the emscripten module the engine is made of,
and the tools that drive the wasm build read its exports; natively it is
null.

`_wasm_fb_ptr/_width/_height/_stride/_take_dirty/_updates`,
`_wasm_vclock` (guest ns), `_wasm_insns` (guest instructions executed),
`_wasm_halts` (vCPU idle entries — the HUD's `halt/s` and the stall
detector), `_wasm_clock_banked()` (1 while the `vcpu-timers-bank` window
is open), `_wasm_audio_ring_ptr()` (the ring `audio-worklet.js` reads),
`_wasm_send_key(lnx, down)`, `_wasm_quit()`, `_wasm_pause(on)` (1 stops
the guest and its clock, 0 starts one it stopped; it acts from a bottom
half, and returns 0 before the machine exists and after `_wasm_quit()`) +
`_wasm_paused()` (1 once it holds the guest), `_wasm_accessory_buf()` +
`_wasm_accessory_plug()` (write a NUL-terminated profile name such as
`headset-stereo` or `none` at the buffer, then plug it), `_wasm_net_attach()`,
`_wasm_net_buf()`, `_wasm_net_take()`, `_wasm_net_put(len)` (the GSM cell's
IP side; the page's relay is `window.__gprsNet`, with `frames` and `bytes`
counted both ways, its `state` and the last close's `reason`),
`_wasm_gsm_state()` (the cell's view of the phone: 1 registered, 2 GPRS
attached, 4 PDP context active, as of the last call, which asks for the
next; `window.__gprsNet.ms`; `window.__ui.gprs.badge` sums up the GPRS
link, or without one the cell's view of the phone, in one word
(`site/features/gsm-badge.js`), the phone's state is `window.__ui.gsm`), and the runtime's `FS`,
`ENV`, `HEAPU8`, `TTY`, `addFunction`/`removeFunction`. A dist built with
`tools/perf/freerun.diff` also has `_wasm_free_run`.

There are no counter exports: the September ones (`_wasm_memstat`,
`_wasm_tbs`, `_wasm_reg/_pc/_peek`) are gone, and no tool reads them.

## When the guest stops dead (`trackStall` in `site/app.js`)

The vCPU is a worker thread and the page's state machine never hears
about one that dies or wedges. Without a detector a dead guest reads
"Running 0:21" behind a frozen splash screen, and a phone has no console
to read a log from.

The page watches three counters and calls a stall when instructions
(`_wasm_insns`), halts (`_wasm_halts`) and display reads
(`_wasm_fb_updates`) are frozen **together** for 15 s. All three,
because a guest asleep in WFI stops retiring instructions while its halt
count keeps moving and the display keeps being read — one counter alone
cannot tell idle from dead. Fifteen seconds because a GC pause, a
compile burst or a merely slow phone must never be called dead, and it
still lands while the user is still looking at the splash.

What you get: a popup over the running phone, "The phone isn't
responding.", says how long it has done nothing plus the worker's fatal
message when there is one, with **Force stop** and **Wait** (Wait hides it
for 15 s; Force stop ends on Phone stopped, "Force stopped"), and **Copy
diagnostics** carries
`stalled`, `fatal` and a 40-line `log` tail (also on `window.__qemutail`).
The fatal message needs its own hook — a pthread that aborts, traps or
fails an allocation surfaces on the main thread as an `error` event and
nowhere else, so without the listener and `onAbort` the vCPU dying is
completely silent. The detector clears itself if any of the three
counters moves again, so a guest that recovers un-stalls. A paused guest
(Pause, or the web's own on a hidden tab) is not watched; Copy
diagnostics' `paused` is then `{ user, auto, held }`, `held` being
`_wasm_paused()` on wasm and null on a native engine.

## Scripts that matter

Shared code for the tools is in `tools/lib/`: `root.mjs` (`ROOT` and
`TOOLS`, the repository and `tools/` as absolute paths: the tools find
flashes, builds and references from them, from any directory), `boards.mjs`
(the test fullflashes by short id, and `expectedBoard()`, the board the
page's own filename rules give a file name), `page.mjs` (loading an
own-file fullflash the way a user does; `bounded()` for a page that may be
frozen), `argv.mjs` (`--name value` options, from a list of the tool's
own; any other exits 2), `build-dirs.mjs` (the native build directories
and test plugins, with `scripts/build-dirs.sh`'s defaults and overrides:
`WEB_BUILD`, `QEMU_NATIVE_BUILD`, `QEMU_NATIVE_TCI_BUILD`,
`TEST_PLUGINS_DIR`), `testflash.mjs` (the test fullflash, from `TESTFLASH`
or the gitignored `tools/testflash.local.json`; importing it throws when
neither names an existing file), `ppm2png.mjs` (qemu's `screendump` PPM
to the PNGs in `tests/results`) and `gprs-gateway.mjs` (`startGateway()`:
bts-emulator's `gprs-gw` on loopback for a test, from the pinned
submodule or `BTS_EMULATOR_DIR`, or the one already listening there; used by `gprscheck.mjs --web` and `ffboot.mjs`; `await
close()` returns once the gateway has exited, which writes its state into
the run directory as it stops).

**Gates** (correctness — parallel-safe, run them through
`scripts/gate.sh`) and **benchmarks** (measurement — one at a time on a
quiet host) are different things. `scripts/gate.sh quick|keep|close`
builds the native references (`build-native.sh`, `build-native-tci.sh`,
into the directories `scripts/build-dirs.sh` names) first, then runs the
whole gate set concurrently and prints one verdict table; the benchmarks
are never in it. How to measure and how to read the numbers:
[performance.md](performance.md).

Benchmarks:

| Script | Purpose |
|---|---|
| `tools/bench/scenebench.mjs` | scenario benchmark, one fresh browser per run: `stopwatch`, `music`, `idle` (EL71), `midi`, `video` (SL65), `bobby`, `towerblox` (S75). Navigation is checked against `tools/test_targets/<phone>_*.png` and redone on a dropped key. Scenes, metrics and options are in performance.md, Benchmarks |
| `tools/perf/swab.sh` | **the A/B meter for a mechanism change**: `swab.sh <scene> <distA> <distB> [pairs 1-4] [measure s]` runs both legs of a scene at once on pinned physical cores, sides alternating, with V8's bounds checks forced and the guest clock free-running. Both dists must be built with `tools/perf/freerun.diff` |
| `tools/perf/bootab.sh`, `tools/bench/bootbench.mjs` | paired boot A/B, paced as on the page: burst wall time, stretched and silent audio, lag |
| `tools/bench/parbench.sh` | `parbench.sh bobby dist-a,dist-b 4 30` runs every run of every dist as a concurrent single-run scenebench. The guest falls behind real time under the contention, which hides costs of the real-time regime; keep runs × dists ≤ ~8 |
| `tools/bench/slowhost.sh`, `tools/bench/dutyhost.sh` | slow-host models for big effects: pinned cores shared with spinners, or the whole process tree stopped and resumed |
| `tools/bench/tcgbench.mjs` | per-phase backend bench on versatilepb (`tests/tcgbench`), with the `mmiopoll`/`rampoll`/`mmiow` device-tax mirrors |
| `tools/bench/idlebench.mjs` | boot to the idle screen in a fresh browser per run, with guest-work milestones and A/B ratios between dists (`BANK=<s>` sets `?bank=`, a dist may be `<dir>@<query>`) |
| `tools/bench/uibench.mjs`, `tools/bench/keylag.mjs` | per-board steady state (MIPS, v/wall, fps); key-press response latency per board |
| `tools/bench/loadbench.mjs` | startup path (download, compile, instantiate) |
| `tools/bench/ab.mjs` | parallel boot-survival A/B of query variants against the deployed dist (`platforms/web/scripts/iterate.sh` uses it) |

Gates — `scripts/gate.sh` runs these; the individual commands are worth
knowing only for reproducing one failure:

| Script | Purpose |
|---|---|
| `bootcheck.mjs` | the five-fullflash browser gate: boots s75/el71/ke800/ke970/cx70 on one dist and judges progress in executed instructions; on a firmware EXIT dump (`>>EXIT<<` on x75/x85, the bare `EXIT: <code>` line on the x65 CX70) or a page that went back to idle it fails the board, waits for the panic text and saves the serial tail (`tests/results/bootcheck-<dist>-<board>-serial.txt`); `--query "trace=dsp,scu&tracebuf=1"` adds page parameters to every board and saves the buffered stderr/device trace per board (`…-trace.txt`); `--flash s75,el71` boots just those boards as consecutive pages of one browser, always in the tool's own order (s75, el71, ke800, ke970, cx70, whatever order `--flash` lists them in), and no `--flash` boots all five that way: consecutive pages are their own test condition (the second page starts from cache at full speed) |
| `earlykey.mjs` | a key event delivered at the earliest instant the export exists must not take the module down. One board per invocation |
| `tcgisa.mjs` | drives the guest op-suite on one page leg: `node tools/checks/tcgisa.mjs [port] [dist] [out] [ENV=VAL…]`. `scripts/run-tcg-isa.sh` is the gate and compares each built dist against the native JIT serial log |
| `lockstep.mjs`, `lockstep-wasm.mjs` | cross-backend value-equality drivers — native JIT vs native TCI (plugin) / native JIT vs the wasm page (built-in fold); `scripts/run-lockstep.sh` is the native gate. `lockstep-wasm.mjs` refuses a reference whose `qemu-source.txt` is missing or names other qemu sources than the dist's (`--no-ref-check` skips that, `--a-bin` picks another native build). Both remove their `/tmp/lockstep-<label>-<stamp>` run dirs when every run was clean (`--keep` keeps them). The wasm leg's register and SDRAM digests are sampled at other instructions than the native leg's, so they hardly ever match; why, and what the gate checks meanwhile: performance.md, What lockstep-wasm compares |
| `ffboot.mjs` | boot a dist in Playwright's Firefox (`BROWSER=chromium` too) — `errors=0` and `progress=ok` (guest clock ≥ 20 s, the screen drew, insns still rising over the last 20 s) |
| `gprscheck.mjs` | `--phone el71` (default), `s75`, `cx70`, `sl65`: boot with the built-in cell, open an 8 KB page served on this host (`gprs-host.mjs`) in the phone's browser, and check that the host gets the GET and the page shows on the LCD. EL71 and S75 pass; CX70 and SL65 are a SKIP (exit 2) that says where they stop, `--try` runs them anyway. Native: a slirp netdev (needs qemu with slirp); `--web`: the page's GPRS relay through `serve.mjs` to bts-emulator's `gprs-gw`, started from the `platforms/web/deploy/gprs-gw/bts-emulator` submodule (checked out on first use), or from `BTS_EMULATOR_DIR` when set ([gsm-network.md](gsm-network.md)) |
| `gsmcheck.mjs` | boot a phone with the GSM option and check that it registers on the built-in cell (status icons against a reference picture; EL71), that the page opened no socket but its GPRS relay and that keys are answered a minute later; `--gsm 0` unticks the option, the negative control ([gsm-network.md](gsm-network.md)) |
| `desktop-smoke.mjs` | the desktop app end to end ([native-ui.md](../native/native-ui.md)): Electron with the page over a native qemu with `-display page` (`--qemu`, default `build/qemu-ref-build`), under `xvfb-run -a`. Boots an own fullflash (`--flash`, default `testflash.local.json`'s) and checks the caps probe (`--caps`: the HELLO caps it must report, such as 0x703 for ui's qemu; `gate.sh apps` passes `APP_CAPS`), a drawn LCD, the guest clock, timed keys, that a recording over the power-on jingle has its sound (qemu's `REC_AUDIO` in the page's capture, read back with ffmpeg), the serial log, Export ▸ Flash, Stop with exit code 0, Restart, and that the wasm engine was never fetched. Needs `npm ci` at the repository root (Electron with the tools' packages: `npm ci` empties the root `node_modules`, so `-w tools` alone leaves Electron out) |
| `page-proto-check.mjs` | `-display page` without Electron: a node driver of the protocol ([page-protocol.md](../page-protocol.md)) against a native qemu (`--qemu`, default `build/qemu-ref-build`), the S75 read-only: HELLO and caps (`--caps`, default 0x77f), also from `-machine none`; FB credits and the first frame; STATUS; timed keys; the accessory (checked over QMP); the relay's CHAN 1; PAUSE holding the guest clock, on and off each reporting at once; REC_AUDIO and its END; QUIT and a closed socket exiting 0; the broken S66's Firmware EXIT dump on CHAN 0. A qemu that dies during the run is a FAIL naming its exit code or signal. `--mute` adds two `-audio wav` boots for MUTE. The Android build runs it on Android's bionic through `platforms/android/scripts/android-bionic.sh`'s wrappers ([android.md](../native/android.md) § 7), and on a phone with `--adb` (`--device` picks one): the build for the phone's ABI pushed to `/data/local/tmp/pmb-proto`, started over `adb shell` with TCP chardevs reached through the adb server, and removed after |
| `android-smoke.mjs` | the Android app on a phone over adb ([android.md](../native/android.md) § 7): the page in the app's WebView, driven over its DevTools socket tunnelled through the adb server (`tools/lib/adb.mjs`; `ADB_SERVER_SOCKET=tcp:<host>:<port>` for another machine's, nothing forwarded), and Android's own dialogs tapped from uiautomator dumps. `--apk` installs a build over the app first (its data kept), `--device` picks a phone, `--only`/`--skip` take check names (`--list`). Install, launch and the caps probe, the document picker, a run (LCD, clock, timed keys, the UI by the caps), taps on the keypad and typed text, the accessory, the cell, sound and its latency, Home and recents pausing the run (and the power-on jingle across a pause), each save dialog, the mic's prompt denied and allowed, rotation, fullscreen, Back, trim-memory, a reload, a renderer crash, a kill in the background, a force-stop, a preset's Cancel, download and cache, a Firmware EXIT, a card image; opt-in: an LG image with its `.cfi-efa`, more boards, GPRS end to end, a release build by taps. It ends with the app force-stopped, and puts back the rotation, the mic grant and every file it pushed or had saved |
| `tests/run.mjs` | the native suite: five fullflashes (s75/el71/c81/ke800/ke970) booted with `run-native.sh`'s recipe, plus an insncount MIPS benchmark. Blind to every wasm-only path, which is why the browser gates exist |
| `detect-check.mjs`, `detect-web.mjs`, `efa-web.mjs`, `preset-web.mjs`, `engine-prefetch-web.mjs`, `ui-acceptance.mjs` | page tests: device detection (headless and through the page: each file, under an opaque name, must land on the board the page's own filename rules give its real name, and a name with no model is skipped; detect-web also checks that a board without a display is refused with a note), LG fullflash + EFA sidecar, preset download → cache → boot, the engine's background download, the layout |
| `doclinks.mjs` | `gate.sh lint`'s link check: every relative link in the tracked Markdown files reaches a tracked file or folder, and an `#anchor` a heading (GitHub's ids) or an element's `id` in that file. `--root DIR` checks another git tree |
| `boundaries.mjs` | `gate.sh lint`'s layer check: `site/` loads nothing from outside it, `site/engine/` and `site/features/` never load `site/ui/`, a platform's code never names another platform's folder, and a platform takes the page from its staged bundle; the few places that read `site/` directly (the stagers, desktop's development fallback, LAN mode's default webroot) are listed in the file with their reasons. `--root DIR` checks another git tree |

Profiling:

| Script | Purpose |
|---|---|
| `tools/perf/v8tick.py` | resolves a V8 `--prof` log of the vCPU isolate into self-time buckets; the precise sampler (performance.md, Profiling) |
| `wprof2.mjs` | per-worker CDP profiler with `wasm-function[N]` → symbol resolution via the `.symbols` sidecar; `PROF_ATTACH=` profiles a page another tool drove, `PROF_DELAY=<s>` picks the boot phase, `PROF_FN=<substr>` prints caller stacks, `PROF_SAVE=<json>` keeps the raw profile. **Self time names a neighbourhood, not a function** |
| `profcat.mjs`, `profjit.mjs` | categorize a saved profile by cost class; distribution of JIT-guest self time over TB functions |
| `tools/perf/wasmgrab.mjs`, `tools/perf/wasm-bhint.mjs` | save a running page's hottest TB modules to read their TurboFan code; add a branch-hint section to a captured module |
| `threadmap.mjs`, `syscallprobe.mjs` | thread census / syscall CPU attribution |
| `asyncify-audit.mjs`, `costack-suite.mjs` | which frames the Asyncify onlylist still needs (`QEMU_COSTACK=1` is the evidence half); `costack-suite.mjs [port] [dist]` collects that evidence from the op-suite page, every distinct `[qemu] COSTACK` stack |
| `modfloor.mjs`, `modgrow.mjs`, `modshape-probe.mjs`, `dispatch-probe.mjs`, `dispsize-probe.mjs`, `callref-probe.mjs`, `locals-probe.mjs`, `tierup-probe.mjs`, `import-probe.mjs`, `merge-probe.mjs`, `bcprobe.mjs`, `tests/wasm/dispatchbench.mjs` | synthetic V8 probes that build their own wasm modules in a page: module creation cost, dispatch mechanisms and locality, declared locals by tier, tier-up, cross-instance calls, the memory bound check by memory type (`bcprobe.mjs --chrome`). Their September results are in performance.md (Closed ideas) and [lessons.md](../lessons.md) (wasm and V8) |
| `wasmclone-probe.mjs`, `wasmcache-probe.mjs` | the AOT-cache question in two parts, `PORT=<p> node tools/probes/<probe> [--count N] [--browsers chromium,firefox]`: whether a `WebAssembly.Module` restored from IndexedDB skips compilation and what persisting it costs, then whether Chromium's wasm code cache serves `compileStreaming` of Cache API responses. Both answered no (performance.md, Closed ideas, AOT cache). Until 2026-11-14 they compiled one module's bytes throughout; re-measured with distinct modules and a browser restart, both answered no again |
| `interp-probe.c` | the same TCI-shaped interpreter loop built native (`gcc -O2`) and to wasm (`emcc -O3 … -sENVIRONMENT=node`), to price an interpreted guest instruction in wasm against native ([lessons.md](../lessons.md); 7.3 ns per op both ways) |

Probes and traces:

| Script | Purpose |
|---|---|
| `smoke.mjs`, `verify-boot.mjs`, `wshot.mjs` | boot once / verify + insn rate / screenshot after the splash. `verify-boot.mjs <tag> <secs> [port]` fails on a firmware EXIT, a page error or qemu exiting; `SIEMENS_MODE=as-is` (or `recalc`, `recover-esn`) picks the Siemens keys mode, and with `TESTFLASH` set to the broken S66 image that boots it into its EXIT |
| `compare-lcd.mjs <secs> <reference.png>` | boot the test flash to its idle screen and compare the LCD with a reference picture (`tools/test_targets/`); fails over `MAX_DIFF` percent (5) of the pixels, on a size mismatch or an EXIT |
| `uidiff.mjs <portA> <portB>` | the keypad and side-key boxes, relative to the LCD, of two served copies of the page; prints every key that moved |
| `serialwatch.mjs [s] [query]` | push vclock/serial/fb/insns via console every 10 s — the general-purpose probe |
| `conlog.mjs` | capture qemu console lines matching a prefix (`MATCH=`, `SAVE_FS=` pulls MEMFS files out) |
| `iotrace.mjs`, `tracebuf.mjs`, `tracedump.mjs`, `dsplive.mjs` | `?trace=` (`-debug-channels`) captures (buffered / live-filtered) |
| `iotrace2.mjs` | `TRACE=<channels> iotrace2.mjs --board <s75\|el71\|ke800\|cx70>`: the same trace summarised as a ranked table of the MMIO registers the firmware touches, for "what is it spinning on" |
| `execdump.mjs`, `iorec.mjs` | `-d exec` log dump / io_recompile frequency |
| `exitcheck.mjs` | the Siemens EXIT path end to end: boots an image that panics (default `fullflashes/BROKEN)S66_no_recalc.bin` as `siemens-s65`, picked once detection lands, with the Siemens keys run as is, ~5 s to the dump; the default recalculation would repair that image's keys, and it would never panic) and checks the page received the dump (pushed by the serial tap, or read by the `?serialpoll=1` fallback), parsed it, stopped the guest and beeped once; that Phone stopped shows the parsed dump (headline and a row per field) over the last screen, which it fits on the desktop and phone layouts, with the raw dump still in the serial log; and that the dump stays until the next Start clears it. Screenshots in `tests/results/exitcheck*.png`. `--inject` writes the recorded EL71 (x75-shaped) dump into a healthy guest's log instead, once its screen is lit, so the last screen under the dump is a real one |
| `audioprobe.mjs`, `recprobe.mjs` | the sound path and the video capture ([architecture.md](../architecture.md#sound), Sound) |
| `recalc-check.mjs`, `keysboot.mjs` | the Siemens key module without a browser; a boot through every key mode |
| `session.mjs` + `ctl.mjs` | persistent headless-browser session and its client; a command that reads the page (`status`, `wait`, `rate`, `serial`) fails after 20 s on a page whose main thread is frozen |
| `vclock.mjs`, `bootmatrix.mjs` | virtual-clock progression per page query variant (`bank=0`, `idlelead=0`, ...); parallel boot matrix over query variants |

## Native reference runs

```
env PMB887X_BOARD=bsp/lib/data/board/siemens-s75.toml \
    PMB887X_STARTUP=ONLINE \
    PMB887X_FLASH0_OTP0=02004AB3C31100000000 PMB887X_FLASH0_OTP1=000094104502237315FF \
  build/qemu-ref-build/qemu-system-arm -display none -accel tcg,thread=multi,vcpu-timers=on -machine pmb887x \
    -drive if=pflash,format=raw,file=<fullflash>,readonly=on \
    -device gsm-sim,operator=00101 \
    -debug-channels log=dsp,scu,io=dsp,scu -serial file:serial.log -D trace.log
```

(`build/qemu-ref-build` is the JIT build's default directory; it is
`$QEMU_NATIVE_BUILD` when that is set, else `$WEB_BUILD/qemu-ref-build`
when `WEB_BUILD` is.
`scripts/run-native.sh` builds this command line from the fullflash
name; pass `-debug-channels …` after the fullflash, as an extra
argument. `-device gsm-sim` plugs into the board's empty
`iso7816-slot`.) Under the lockstep tools' `-accel` (`LOCKSTEP_ACCEL` in
`tools/checks/lockstep.mjs`, with `vcpu-timers-deterministic=on`; on the page
through `?qargs=`, natively as an extra argument) a wasm run replays the
native run's instruction stream: diff the trace sequences (`COM_SET` →
`DSP_CFR cleared` → `SCU_DSP_INT` → …) between the native build and
`dist` to find where they diverge and bisect a wasm-only failure.
Remember: `>>EXIT<<` on serial = phone crashed; stop there.
