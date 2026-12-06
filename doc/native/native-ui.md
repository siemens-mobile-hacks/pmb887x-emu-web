# The page as the native emulator's UI

Status: working on Linux, packaged as a .deb and an AppImage; Windows and
macOS packages built from Linux, not yet run on either (2026-11-29).
In this repo: the page's native engine (`site/engine/engine-native.js`), the
desktop shell (`platforms/desktop/`), its packaging (`platforms/desktop/scripts/build-desktop.sh`,
section 10) and the protocol both sides speak
([page-protocol.md](../page-protocol.md)). In this fork's qemu: `-display page`
and the output mute (section 4). The same ported onto upstream master, the
qemu branch `ui` (the `qemu-native/` submodule), is the qemu the desktop and
Android apps ship, without the fork's features.
Recordings keep the sound qemu plays (section 6). The relay on the desktop,
runs on real Windows and Macs, signing, CI and upstreaming are still ahead
(section 12). Android, with the
same page and qemu: [android.md](android.md) (built, working on two phones,
its speed in its section 7).

## 1. The request

Upstream (siemens-mobile-hacks/pmb887x-emu) asked whether the page's UI
could also be the native build's UI, in Electron or something like it.

**Today's native build is `pmb887x-emu`, a C++ launcher.**
- **What it does.** It reads the fullflash and works out the board, the OTP
  (ESN and IMEI, with key recalculation or ESN recovery through the
  siemensfw library), the SIM, the accessory and the GSM cell. Then it spawns
  `qemu-system-arm` and waits for it (`pmb887x-emu/src/utils/process.cpp:77-96`).
- **The window is qemu's own.** GTK on Linux and Windows, Cocoa on macOS; the
  launcher passes `-display none` only for `--headless`
  (`src/main.cpp:556-558`).
- **Sound goes through qemu's own audio backend.** pa on Linux, dsound on
  Windows, coreaudio on macOS (`CMakeLists.txt:85-96, 159-187`).
- **There is no other GUI.** Every choice is a command-line flag.
- **How it ships:**
  - Windows x64/arm64 zips, cross-built with llvm-mingw in Docker
  - Ubuntu .debs (CPack)
  - a macOS prefix zip
  - a Homebrew formula that builds from source
  - an AUR package

**The page already has the UI a desktop user needs around a phone.**
- presets and own fullflashes, with the LG EFA sidecar
- device detection and Siemens keys
- SIM & network, accessory, the memory card with folder sync
- the keypad with Type letters
- screenshots and recordings, the serial log, Firmware EXIT reports, exports

Running that UI over a native qemu gives desktop users the native JIT's speed
and leaves one UI to maintain for the web and the desktop.

**Speed on Linux** (2026-11-30, the Linux x64 build as `build-desktop.sh`
made it then, gcc 15 with LTO, on a Ryzen 9 5950X, two whole cores a leg).
Every scene below keeps real time, so the measure is CPU seconds per guest
second:

| Scene | qemu's vCPU thread | qemu | qemu and Electron |
|---|---|---|---|
| stopwatch (EL71), in the app | 0.41–0.47 | 0.44–0.51 | 0.65–0.74 |
| towerblox (S75), in the app | 0.53–0.59 | 0.55–0.61 | 0.73–0.81 |
| the EL71 boot, guest 0–15 s, qemu alone | 0.37–0.39 | 0.37–0.39 | |
| the KE970 boot, the same | 0.57–0.61 | 0.54–0.60 | |

- **Against the tree before the review rounds** (main `a0da587`, qemu
  `81bf353aaa`, bsp `502d8d7`), paired runs in both orders: no change.
  The boots differ by −0.2 % (EL71) and +1.0 % (KE970) of the vCPU's CPU;
  the scenes (two pairs an order) by −4 % (stopwatch) and −1 %
  (towerblox), se 0.6–5.6 %.
- **The compiler.** clang with ThinLTO costs what gcc's LTO does (+0.4 %
  and +0.8 % on the two boots, both orders). clang with ThinLTO and a
  profile trained as the Android build's is (`tools/build/pgo-train.mjs` on the
  six presets) took 10–12 % less in a trial: −10.8 % and −9.8 % on the EL71
  boot, −11.5 % and −11.9 % on the KE970's, se under 1.5.
- **PGO in the build** (2026-11-30, section 10): the Linux qemu as
  `build-desktop.sh` now makes it, against the one it made before (clang,
  full LTO, no profile), both on the 24.04 root's libraries, paired runs in
  both orders, three pairs an order, the vCPU's CPU per guest second over
  guest 0–15 s: the EL71 boot −5.9 % and −8.6 % (mean −7.3 %, se 1.3 and
  2.8), the KE970's −8.6 % and −11.5 % (mean −10.0 %, se 1.0 and 3.0). The
  host was at load 12–17 from other work, which the trial's quieter runs
  were not; the KE970 agrees with it, the EL71 reads a few points less.

## 2. The proposal in brief

1. **qemu gets a display backend, `-display page`.** It speaks the page's
   engine API over a socket instead of through wasm exports.
2. **The page gets a second engine, `site/engine/engine-native.js`.** `app.js`
   drives an engine by its members ([architecture.md](../architecture.md), The
   engine): `site/engine/engine-wasm.js` makes them of the wasm build's exports,
   `engine-native.js` of `-display page`'s messages, so `app.js` drives a
   native qemu with the code that drives the wasm one.
3. **Electron hosts it.** Its main process spawns qemu and relays the socket
   to the page. Its renderer is the page, with the UI unchanged.
4. **Sound does not go through the page.** qemu plays it through its own
   backend, as pmb887x-emu does today.

```
 Electron renderer                Electron main                 qemu-system-arm (native JIT)
┌─────────────────────┐ Message  ┌────────────────────┐ socket  ┌───────────────────────────┐
│ site/ui/* (the UI)  │  Port    │ bridge.mjs         │ or TCP  │ -display page             │
│ site/app.js         │◀────────▶│  argv/env, checked │◀───────▶│   ui/page.c, page-ipc.c   │
│ engine-native.js    │          │  run directory     │         │ -audiodev pa|dsound|      │
└─────────────────────┘          │  spawn, exit code  │         │   coreaudio ──▶ speakers  │
                                 └────────────────────┘         └───────────────────────────┘
```

Nothing in qemu or in the page depends on Electron: the link is a socket
protocol, so another shell could host the same page later.

**Missing features drop out of the UI.** When the qemu being run lacks a
feature, the UI still works and that part of it is removed, not shown
disabled (section 8). Upstream's qemu has no card assist, mic, GSM relay or
network-state property, and these stay this fork's: upstream will not take
them. On upstream's qemu the app runs without those rows.

**Where things live.** This repo is the UI part: the page, the engine
adapter and the Electron shell are built and released here. qemu-pmb887x
gets `-display page` and the output mute: the qemu branch `ui` holds them
(section 4).

## 3. What the page needs from an engine

The UI (`site/ui/*`) never touches the engine. It reads one snapshot
(`B.s`) and calls actions on `uiBridge` (`site/app.js:3826`), and it hears
events on `uiBus` (`site/app.js:100`); see [ui.md](../ui/ui.md). Everything
engine-facing is in four places:
- `site/app.js`
- `site/features/gprs-net.js`
- `site/features/gsm-relay.js`
- `site/features/mic.js`

They drive an engine by its members ([architecture.md](../architecture.md),
The engine), and the argv and environment `boot()` builds. The wasm
engine (`site/engine/engine-wasm.js`) makes the members of:
- 40 exports: 39 in `qemu-wasm/ui/page-wasm.c` and `wasm_audio_ring_ptr` in
  `qemu-wasm/audio/wasmaudio.c`
- the MEMFS paths
- the heap: the framebuffer, the audio ring (`site/engine/audio-worklet.js` reads
  it), and the buffers it fills before a call: the accessory name, the
  card path, GPRS frames, relay bytes and mic samples

The table lists what each feature takes. The last column is upstream qemu
master (`827e5a7e62`, 2026-11-24); "with `-display page`" means with the
port on the qemu branch `ui` (section 4). pmb887x-emu pins an
older `3403936c99`.

| Feature | wasm today | native | upstream qemu |
|---|---|---|---|
| LCD | `wasm_fb_*`: a staging buffer read from the heap on each animation frame (`app.js:2782`). `ui/page.c` polls the console adaptively, because the LCD redraws only when polled (`hw/lcd/lcd.c:489-515`). | `FB` messages, on change, one in flight per credit | with `-display page` |
| Keys | `wasm_send_key` → ring → bottom half | `KEY` | with `-display page` |
| Type letters | `wasm_send_key_after` spaces each edge in guest time (`ui/page.c:170`, `page_key_push`). `pumpTyping` polls `wasm_keys_queued` and `wasm_key_last_at` every 5 ms (`app.js:3566-3601`). | `KEY{seq, after_us}`; the last key handed over and its guest time come back in `STATUS` | with `-display page`. QMP `send-key` does hold in guest time, but one hold for the whole list, released in reverse order, in whole ms, with no gap between two lists (`ui/input.c:692-716`). |
| Start, Stop, exit | emscripten `arguments`/`ENV`, `wasm_quit`, `onExit(code)` | spawn with argv/env, `QUIT`, the process exit code | yes |
| Files | MEMFS: `/data/fullflash.bin` and its `.cfi-*` sidecars, `/data/card.img`, `/boards` from boards.tar. Export and Restart read them back. | a per-run directory with the same files; Export copies out of it | yes |
| Serial log, Firmware EXIT | a tap on `/serial.log`'s MEMFS stream (`engine-wasm.js` `tapSerial`) | `CHAN{serial}` | yes |
| HUD, stall check | `wasm_vclock`, `wasm_insns`, `wasm_halts`, `wasm_fb_updates`, `wasm_clock_banked`. The stall check (`app.js:3156`) watches insns, halts and LCD updates. | `STATUS`. Native TCG has no cheap instruction count, so the HUD has no MIPS and the stall check watches the guest clock, halts and LCD updates. | clock and LCD updates with `-display page`; halts and the banked clock no |
| Accessory | `wasm_accessory_buf/plug` → QOM `accessory` | `ACCESSORY` | yes (`hw/misc/phone/accessory-connector.c:417`) |
| Memory card at boot | `-drive if=sd` on the MEMFS image | the same on the run directory's image | yes (`hw/arm/pmb887x/mci.c`, newer than pmb887x-emu's pin) |
| Memory card while running | `wasm_card_*` (eject, insert, unmount, sync) through card assist | `CARD`, states in `STATUS` | no (card assist is this fork's) |
| Microphone | `getUserMedia` → `wasm_mic_put` → afe-mic | `MIC` | no (afe-mic is this fork's; upstream has no mic input) |
| GPRS | frames over `wasm_net_*`, relayed by the page to the gateway at `/gprs` | slirp inside qemu: `-netdev user`, as pmb887x-emu (`src/main.cpp:539-540`) and `tools/checks/gprscheck.mjs` do | yes |
| Network state in the status bar | `wasm_gsm_state` → gsm-bts `ms-state` | `STATUS.gsm` | no (`ms-state` is this fork's) |
| GSM relay (SMS, USSD, calls between people) | the `wasm-gsm` chardev's byte rings, relayed by `gsm-relay.js` over a WebSocket | not yet: `CHAN{relay}` is specified, but the page looks for a relay on its own origin (`relayOffered`, `site/features/gsm-relay.js`), and `app://` has none, so the desktop offers no relay | no (gsm-relay is this fork's) |
| Sound | `-audio wasm`: a ring in the shared heap read by `audio-worklet.js` | qemu's own backend | yes |
| Mute | the ring's `active` word | `MUTE` | with the output mute (section 6) |
| Recording with sound | MediaRecorder on the canvas and the AudioContext | the canvas and qemu's mix: the page turns `REC` on while it records and feeds the `REC_AUDIO` frames to a node wired only to the recording | with `-display page` |

**Everything that never touches the engine stays as it is:**
- the preset inventory and its cache
- device detection and Siemens keys: `siemens-recalc.wasm`, independent of
  qemu, runs anywhere the page does
- the keyboards and the UI itself

## 4. qemu: `-display page`

The wasm build's `ui/wasm.c` was plain qemu C apart from the export markers,
the buffers it handed out by pointer and two emscripten-only counters, and
its job was the one a native transport needs. It is now split along that
line (qemu branch `wasm-browser-port`):

| File | Holds | Built |
|---|---|---|
| `ui/page.c`, `page.h` | the core: the console listener's blit into the XRGB8888 staging buffer, the adaptive refresh poll (16–500 ms), the key ring with its bottom half and the guest-time key timer, quit, the accessory | both builds |
| `ui/page-wasm.c` | the 37 exports, with the same names and ABI; the wasm-only counters (insns, halts), the GPRS hub port and the vCPU-thread refresh timer | emscripten (`-display wasm`) |
| `ui/page-ipc.c` | the protocol over any chardev: `-display page,chardev=<id>`, plus the `page-serial` and `page-relay` chardevs | `CONFIG_PAGE_DISPLAY`: system emulation, not emscripten, with pixman |
| `ui/page-fork.c`, `page-fork.h` | this fork's features: the card's bottom halves, the mic push, the cell's `ms-state`, the relay's byte rings and the `wasm-gsm` chardev. It fills a table of hooks (`PageFeatures`) that `page-ipc.c` calls; without it the table is NULL and those caps are clear. | where `CONFIG_PMB887X` is |
| `audio/audio-mixeng-be.c` | `audio_set_output_muted()`, the output mute (section 6) | both |

- **The web page does not change.** The wasm dist exports the same 38
  names, and `-display wasm` stays its display.
- **`HELLO` says what was built in.** Upstream can take `ui/page.c`,
  `page-ipc.c` and the mute without the fork's features, which it will not
  take; `page-ipc.c` never includes `page-fork.h`, and the UI drops what the
  caps lack.

**On upstream master: the qemu branch `ui`**, siemens-mobile-hacks', the
`qemu-native/` submodule ([README.md](../README.md), "Sources and pins"), one
commit per mechanism, first written on `827e5a7e62` as the local branch
`page-upstream`, rebased onto smh/master `96ef1208ad`, and rewritten after an
upstream maintainer's review (2026-12-01: fork markers out, the fix-up
commits folded into the commits they fix, the protocol documented in
`docs/interop/page-protocol.rst` and `qemu-options.hx`, no trailers), then
again for a review of its comments, once more for a final review, which
fixed bugs in its own code inside the commits that add it, and last for the
protocol's `QUIT` text and key spacing after a `loadvm`, both in the first
commit:

| Commit | Adds | From the fork | HELLO caps |
|---|---|---|---|
| `1d0850bc6c` | `ui/page.c`, `page.h`, `page-ipc.c`; `CONFIG_PAGE_DISPLAY`; the QAPI display `page`; the protocol document | `e0fe2217ae`, with `b781d4a2ce`'s relay half and `354c7fbd99` | `0x3`: KEYS_TIMED, ACCESSORY |
| `eb576546c1` | the output mute (`audio_set_output_muted`) | | |
| `ceca2d8145` | `MUTE` | | `0x103` |
| `874080f2fb` | `REC`, `REC_AUDIO` | | `0x303` |
| `e6c38f874e` | `REC_AUDIO`'s `END` | `d5cdf391b9` | `0x303` |
| `073866baf7` | `PAUSE`; paused, no `STATUS` timer and no console poll | `d7cdfa36b1`, with `b781d4a2ce`'s `PAUSE` half | `0x703` |
| `2c67724644` | `token-secret=`, the Windows link's token | `9be6615d90` | `0x703` |
| `7c73d7c1eb` | builds without POSIX shared memory | `896e04e2d4` (`upstream-posix-shm`) | |
| `eecdd870d1` | Android's heap tags off | `72f5f518de`, `1269c74c13`, `39d41265ae`, `ed723d6f85`, `24456b8d36` | |
| `f595243b42` | macOS's `sys/mount.h` without IOKit | `d252f67213` | |
| `5ed5d8100a` | no `__try1` handler around Windows' `closesocket` | `7bf3040bcb` | |
| `f2f49b5019` | the wasm audiodev | `4f3bc15b3a`, `9b7f9c3398`, `6e821e08b6`, `ab1b086728`, `e1d27d837b`, `a357f7ab05` | |
| `c51deb3222` | the CFI flash writeback BH | merge `d7fab9092f` | |
| `e200ab4779` | the SD card's wasm I/O | `9280184fb8`, `c4c0a62371` | |
| `54e1a65af8` | a fix on top: `PAUSE` on and off report at once, even unchanged | | `0x703` |

It boots only with bsp `e0a5937`, the board data of upstream's keypad rework
(`key-matrix`/`key-switch` devices in place of the `[keyboard]` tables);
the fork merges the same pair. The commits from `7c73d7c1eb` on are the
fork's changes that leave qemu's core alone and fix no bug
([wasm-fast-paths.md](../web/wasm-fast-paths.md), "Moved to ui"). The
Asyncify onlylist stays on the fork. The fork merges `ui` (`c91ea3e655`, then `99ac15f5ab` for the `PAUSE` fix).

- **The code is the fork's.** `ui/page.c`, `page.h` and `page-ipc.c` are
  the fork's (`41f1722973`) code as `ui`'s reviews left it; the fork has
  them exactly as `ui` does. The mute differs by
  the fork's `PMB887X-WEB FEATURE` markers only, `qapi/ui.json` by them and
  the wasm display. `PageFeatures` stays: it is how a tree adds the card,
  mic, relay and cell state, and it is NULL here.
- **Not on it:** `page-fork.c`, `page-wasm.c`, the wasm64 backend and the
  fork's features. A change to the display or the protocol is made on `ui`
  and reaches the fork when it merges `ui`.
- **Checked.** It builds with `--without-default-features` plus tcg, pixman,
  slirp and pa; the page files compile without a warning. Upstream's own
  `hw/arm/pmb887x/board/cpu_module.c:84` fails `-Werror` under GCC 15
  (`-Wformat-overflow`), so this build, like upstream's, uses
  `--disable-werror`. The S75's power-on jingle through `-audio wav`, to 12 s
  of guest time with a SIM and the cell: 328096 bytes at rms 68, and muted
  from `HELLO` on as many bytes at rms 0; `REC` on from `HELLO` brought
  329904 bytes of `REC_AUDIO` at rms 68, as many as the wav backend wrote in
  that run, and none after `REC` off. The app on it: section 12, step 3.
  `tools/platform/page-proto-check.mjs --caps 0x703` boots it without the fork's
  options (the plain vcpu-timers clock the apps use, no relay): 22/22 with
  `--mute` at `4811045603` (`page-upstream` on `827e5a7e62`), and
  `tools/platform/desktop-smoke.mjs --qemu` on it 13/13. Without `token-secret=` the Windows app could not start on it.

**Why stock qemu isn't enough**, given that upstream's configure already turns
VNC and the D-Bus display off (`--without-default-features`):
- the LCD needs polling;
- QMP can't space key edges in guest time;
- QMP has no route to the counters, the card unmount or live mic samples.

## 5. The wire protocol

[page-protocol.md](../page-protocol.md) specifies it. In short: framed messages
(`u32 length, u8 type, payload`, little-endian, at most 1 MiB) on one stream.
qemu sends `HELLO` (version, caps) first, then `FB` rectangles paced by
credits, a 64-byte `STATUS` record on change (at most every 20 ms, at once
when the key queue drains or a command is applied), `CHAN` bytes of the
serial log and the relay, and `REC_AUDIO` while recording. The host sends
`KEY` (with a sequence number and the guest-time gap), `FB_CREDIT`, `QUIT`,
`ACCESSORY`, `CARD`, `MIC`, `MUTE`, `CHAN`/`CHAN_OPEN` and `REC`.

**Bandwidth is no concern.** The largest panels are 240×320 (300 KB a frame
in XRGB8888), so even 60 frames a second is under 20 MB/s on a local socket.
No shared memory is needed.

**Transport:** section 9 (a Unix socket, or loopback TCP with a token on
Windows).
`tools/platform/page-proto-check.mjs` checks a qemu's side of the protocol without
the page: `HELLO`, the first frames and credits, `STATUS`, timed keys, the
accessory, the relay channel, mute, recording, and the exit.

## 6. Sound: qemu's own backend

qemu plays the phone through pa, dsound or coreaudio, exactly as
pmb887x-emu's builds do today. Latency is lower than the page's, and there is
no new audio path. Three things need care:

- **Mute.** The page's Sound switch must keep the guest running at the
  nominal rate, as the wasm ring does when muted; it must not stop the voice.
  qemu had only a per-voice `Volume.mute` that the devices set
  (`include/qemu/audio.h:60-61`). `audio_set_output_muted()`, set by `MUTE`,
  makes every mixing-engine output play silence in place of the mix: the
  voices are mixed and consumed as before, and captures still get the mix.
  A qemu without it (no `MUTE` cap) has no Sound switch in the UI: it plays
  what it plays.
- **Recordings keep their sound.** `REC on` adds a capture on the default
  audio backend with `audio_be_add_capture`, as `wavcapture` does, and qemu
  streams the mix as `REC_AUDIO` (44100 Hz stereo). The page turns it on
  while a recording runs and plays those frames, through the audio
  worklet's feed mode ([android.md](android.md) § 4), into a node wired only
  to the MediaRecorder's destination, not to the speakers
  (`site/app.js` `attachFeed`). `tools/platform/desktop-smoke.mjs` checks the sound
  of a recording over the power-on jingle.
- **The mic still comes from the page** (`getUserMedia` → `MIC`) where the
  qemu has afe-mic. qemu's coreaudio backend has no capture, and the page
  already resamples to the 8 kHz the AFE takes (`site/features/mic.js`).

**What goes away natively:** the worklet's time stretching, and the
stretched, cut and drained figures it reports to the audio tools (the HUD
never showed them). Stretching exists for a guest slower than real time,
which the native JIT is not. Where qemu plays the sound (the desktop), the
page creates an AudioContext only to record: a recording's sound is qemu's
`REC_AUDIO` through a worklet wired to the recording alone. Where the page
plays it (`pageAudio`, the Android app's `-audio none`), it has one from the
start, as for the wasm engine.

## 7. The page: the native engine

**`site/engine/engine-native.js` is the native engine.** When the shell is there
(`globalThis.pmbNative`, from Electron's preload or the Android app's
`pmb-native.js`), `app.js` loads it in place of the emscripten factory and
calls it as it calls the wasm one: `factory({ arguments, preRun, onExit,
print, printErr })`. `preRun` gets the engine, to write the run's files and
environment into, and the factory resolves to it once qemu has started. It
has the members `app.js` drives either engine by
([architecture.md](../architecture.md), The engine); `site/engine/engine-wasm.js`
makes the other engine of the emscripten Module.

**From a facade to an engine interface.** The first `engine-native.js`
imitated the emscripten Module: the `_wasm_*` exports, a `HEAPU8` the page
wrote names, card paths and mic samples into, `ENV`, and the MEMFS calls
`app.js` made, down to the serial node's `stream_ops`. That left every line
the wasm engine ran as it was. The page now calls members named for what
they do (`vclock()`, `cardInsert(path)`, `micPut(samples)`,
`writeFile(path, bytes)`), which `engine-wasm.js` makes of the exports, the
heap and MEMFS, with the calls in the order the page made them before. The
UI's side (`uiBridge`, plain data in `B.s`) did not change, which keeps the
UI free to move to SolidJS: nothing in the engines, the bridge or the shell
knows what draws the UI.

**What the native engine does:**
- **Pause.** With `PAUSE`, `setPaused(on)` posts `{ t: "pause", on }` on
  the port; the host builds the `PAUSE` message (`bridge.mjs`
  `Session.pause`, `Link.kt`). The desktop app pauses only for the user,
  never on its own (a minimised window runs on).
- **Members by caps.** A member whose feature the qemu lacks is not
  defined, so `app.js`'s checks (`m.cardWrites`, `m.micPut`, ...) take the
  path they take on a wasm dist without the export.
- **The screen.** Each `FB` message is copied into the engine's screen
  (`fbPixels()`) and a credit goes back at once; `fbTakeDirty()` says a
  frame came.
- **A `STATUS` mirror.** The clock, the counters and the card's state answer
  synchronously from the last `STATUS`. `guestWait` polls the clock every
  5 ms, so a mirror up to 20 ms old only lengthens a wait slightly.
- **The key queue is counted, not mirrored.** `keysTaken` checks the queue
  right after sending (`pumpTyping`); a mirror that still said 0 would let
  typing run ahead of the phone. Each `KEY` carries a sequence number,
  `STATUS` the last one done, and `keysQueued()` is sent minus done. Keys
  before `HELLO` are dropped, as the wasm exports drop keys sent before the
  machine exists.
- **Card commands take effect at once.** `cardUnmount()` issues the unmount
  and the page polls for its pending state right away; `page-wasm.c` sets
  that state on the caller's thread for exactly this reason. The engine
  sets it when it sends the command, and `STATUS` carries the last command
  qemu applied, so an older `STATUS` can't undo it.
- **Files.** What the page writes into the engine before the run
  (`/boards`, `/data`) goes to the bridge before the start message; a
  `/data` file written during the run (a card image before an insert) goes
  at once. Files travel in pieces of at most 8 MiB both ways (a fullflash
  can be hundreds of MB, more than one IPC message should carry), at most
  two on their way at a time: the bridge answers each piece the page puts
  with `took` once written, and a card command or the start waits behind
  the pieces before it. Without that a 512 MiB card ran the Android app's
  Java heap out of memory before its run started. When the
  run ends, the bridge sends the run directory's `/data` back before the
  exit, so Restart, Phone stopped's Export and the card's last pull read
  them synchronously, as on wasm. While the run lasts, Export and the card
  sync read the run directory through `readRunFile()`. After a force stop,
  a read waits for the exit, so it gets the files as qemu left them, and
  Restart waits for the same (`settled()`). The Export panel's sizes (flash
  and card, read on each draw; the EFA only on a click) come from the
  page's own copies, which a run never resizes.
- **The serial log.** Channel 0's bytes are kept as `/serial.log` and
  handed to `tapSerial()`'s callback as they come, so the serial view and
  the Firmware EXIT report work as on wasm.
- **The command line.** `nativeOptions` names the native engine's devices
  in `boot()`'s command line: `-netdev user,id=net0` (slirp),
  `-chardev page-relay,id=gsmrelay`, and `-chardev page-serial,id=pgser
  -serial chardev:pgser`. The display and the sound are the bridge's
  (section 9).
- **Beyond the wasm engine's members:** `kill()`, `setMuted()` (with the
  `MUTE` cap), `setRec()` and `setAudioSink()` (with `REC_AUDIO`),
  `readRunFile()`, `settled()`, `netLocal` and `pageAudio`.

**The seams in `app.js`**, each a no-op on the wasm engine:

| Where | On the native engine |
|---|---|
| `loadFactory`, `startEngine`, `ensureEngine` | `engine-native.js`'s factory; no wasm fetched or prefetched |
| `boot()` | the native engine's options (`nativeOptions`); no `?lockstep=` variables, which are the wasm64 backend's |
| the isolation check | skipped: only the wasm engine needs cross-origin isolation |
| `forceStop` | `m.kill()` ends the process: the kill goes ahead of any pieces still queued (a card image's), and a run whose start never went ends at once |
| `cardPull`, `cardInsertNow`, `downloadRunFile` | read the run directory with `readRunFile()` |
| `cardStop` | a qemu without card assist counts no writes, so its folder card is pulled at the end of every run (a Read-only folder's never is) |
| `startRun`, `attachAudio`, `setSound` | where qemu plays the sound, no AudioContext but a recording's, and the Sound switch sends `MUTE`; with `pageAudio` the `REC_AUDIO` stream plays through the worklet |
| `metricTokens`, `hudTick`, `trackStall` | no MIPS token, halt/s only with the halts cap; the stall check also watches the guest clock |
| `GprsNet` | local mode: it follows the cell's state and dials nothing, since slirp is inside qemu; the GPRS row says "Connected to: this computer" |
| `diagnostics()` | `engine: { native, version, caps }` |

**What `B.s` gains** (plain values): `native`, `netUnknown`,
`soundSupported`, `cardLive`, `hostName` (what the app calls the machine:
"this computer", or "this device" from Android's caps) and `shell` (the app
as it names itself in its caps: `"electron"` or `"android"`; null on the
web), from which `site/ui/words.js` words the UI for the app it is in.
`micSupported` follows the caps before Start too.

**Two leaks in the bridge remain:** `B.s.gprs` and `B.s.relay` are live
objects, and the UI calls `relay.setPresence()` directly
(`site/ui/running.js`). They go with the move to SolidJS, which wants
snapshots anyway.

**Own fullflashes and card images** are read as today and copied into the
run directory. The user's files are never written, as on the web.

## 8. Capabilities: the UI without missing features

**A feature the qemu lacks is absent from the UI, not greyed out.** The page
checks for an engine's member before it uses a feature or shows its row
(`netAttach`, `relayReady`, `cardWrites`, the key-queue trio,
`accessoryPlug`, `micPut` in `site/features/mic.js`). Each engine defines only the
members its qemu can do: the wasm engine those whose export the dist has,
the native engine those its qemu's caps allow. So those checks do the
removing. Where the UI drew a row whatever the engine, `B.s`
now says, in plain values: `micSupported`, `soundSupported`, `cardLive`,
`netUnknown`.

**Where the caps come from.** `HELLO` carries them. The bridge learns them
before any run, because the pre-start rows (Mic, Sound) depend on them: it
runs the binary once with `-machine none -display page,…`, reads the
`HELLO`, and kills it. The display says hello before it looks for a screen,
so the probe needs no board or firmware. Until it answers (`B.s.capsPending`)
the Sound row keeps its place, greyed, so the rows under it do not move
when it comes in: under wine the probe took seconds.

| Cap | Removed from the UI when missing | Upstream qemu |
|---|---|---|
| `KEYS_TIMED` | Keyboard ▸ Type letters | part of `-display page` |
| `ACCESSORY` | Accessory while running (it stays before Start) | yes |
| `CARD` (card assist) | Refresh contents while running. A card is still chosen before Start, and a folder card's changes are pulled back at the end of every run (not a Read-only folder's, [sd-card.md](../web/sd-card.md#read-only-folder)): without the write counter `cardStop` cannot tell whether the phone wrote, so a native run pulls unconditionally (a change; on wasm it pulls only after writes it saw). Memory card's "How it syncs" and the running card box say so (`cardLive`, from the caps before Start). | no |
| `MIC` (afe-mic) | Mic, before Start and while running, and its status-bar icon | no |
| `RELAY` (gsm-relay) | Calls, SMS, USSD with its Show my number and Nickname rows (`site/ui/prestart.js`) and Online now (`site/ui/running.js`). Without it the page does not ask the app's origin for `/gsmrelay` either. The desktop offers no relay yet whatever the qemu (section 3). | no |
| `GSM_STATE` (`ms-state`) | the status bar's signal and GPRS pictures, and the Network box; the GSM network switch stays | no |
| `BANKED` | nothing visible: the bridge leaves `vcpu-timers-bank` and `vcpu-timers-idle-lead` out of `-accel` | no |
| `HALTS` | the HUD's halt/s | no |
| `MUTE` (the output mute) | Sound, before Start and while running, and its status-bar icon | with the output mute |
| `PAUSE` | Pause beside Stop (`setPaused`; the page asks with `{ t: "pause", on }` and the host builds `PAUSE`, section 9) | no |
| (none) instruction count | the HUD's MIPS; the stall check watches the guest clock instead | no native engine has it |

## 9. The host: bridge and Electron shell

**`platforms/desktop/bridge.mjs`** is plain Node (no Electron), so tests and tools can
drive it too.
- **It takes the argv and environment the page builds for a native run**
  (`boot()` in `site/app.js`, with `site/engine/engine-native.js`'s
  `nativeOptions`) and makes them this run's. Every option and variable
  must be one `boot()` builds; anything else is refused, the wasm engine's
  options and `W64_` variables among them, so a renderer cannot run
  arbitrary qemu options or preload libraries. `PMB_DEV=1` lets a `?qargs=`
  experiment through. What the bridge does:
  - puts its own display first, `-display page,chardev=pg` and the link's
    chardev, then its sound: the host's backend (`PMB_AUDIO`), or none
    given, so qemu picks its default. The page sends neither;
  - takes `-netdev user` (slirp), as pmb887x-emu (`src/main.cpp:539-540`)
    and `tools/checks/gprscheck.mjs` run the cell natively, and the `page-serial`
    chardev (channel 0) with `-serial chardev:pgser`;
  - takes the `page-relay` chardev with the `RELAY` cap, else drops it with
    the gsm-bts `relay=` property;
  - drops `-object pmb887x-card-assist` without the `CARD` cap, and
    `vcpu-timers-bank` and `vcpu-timers-idle-lead` without `BANKED`;
  - turns the engine's paths (`-drive file=`, `PMB887X_BOARD`) into the
    run directory's.
  `tests/fixtures/native-args.json` (`tools/dev/gen-native-args.mjs`) holds
  `bridge.mjs` and the Android app's `Bridge.kt` to the same cases.
- **A run directory** holds the engine's files: `boards/` (from the page's
  `boards.tar`, as on the web) and `data/` (the flash and its sidecars, the
  card image). It is removed when the run ends, after its `data/` has gone
  back to the page.
- **The link.** Linux and macOS: a Unix socket in the run directory, which
  the bridge listens on and qemu connects to. A run directory too deep for
  `sun_path` (108 bytes with its NUL on Linux, 104 on macOS) gets its socket
  in a directory of its own under `/tmp`.
  - **Windows: loopback TCP with a token.** The bridge listens on
    `127.0.0.1:0` and qemu connects (`nodelay=on`). Any local process can
    reach that port, so the run makes a 32-character token, hands it to qemu
    as a secret object (`-display page,…,token-secret=`), and takes the one
    connection whose `HELLO` ends with it (`platforms/desktop/bridge.mjs` `tcpLink()`,
    [page-protocol.md](../page-protocol.md)).
  - **Why not a named pipe.** Node can listen on one, but qemu's pipe
    chardev polls its reads and never sees the host go. Measured under wine
    with a booted S75: a `KEY`'s `STATUS` came back in a median 11.70 ms
    over the pipe (p90 19.68) against 0.55 and 0.74 ms over TCP (two runs),
    and a closed pipe left qemu running after 15 s, where a closed socket
    ends it in 2 ms.
  - **Not used: a WebSocket.** qemu's socket chardev can serve one
    (`websocket=on`), which would let the page talk to qemu directly, but any
    web page can reach a loopback WebSocket and qemu checks no Origin.
- **Paths on Windows.** qemu runs in the run directory and gets paths
  relative to it (`data\fullflash.bin`): its block layer and the board
  loader open files through the ANSI API, which mangles a profile path with
  letters outside the code page (a Cyrillic user name). `runPath()` refuses
  `\` and `:` in a name. The shared vectors (`tests/fixtures/native-args.json`,
  which the Android app's tests run too) are POSIX paths and skip on Windows.
- **Sound the page plays.** The probe also reads `-audio help`. A qemu with
  `REC_AUDIO` and no driver that reaches the speakers (macOS's, built without
  CoreAudio, section 10) runs with `-audio none`, and the page plays the
  `REC_AUDIO` mix (`pageAudio`), as the Android app does.
- **Reports** each stderr line (the page's `printErr`, so the Phone stopped
  reasons work as on the web) and the exit code.

**`platforms/desktop/main.mjs` and `platforms/desktop/preload.cjs` (Electron):**
- **Serving the page.** `site/` is served from a privileged `app://` scheme
  with the headers nginx sends (`platforms/web/deploy/nginx/site.conf`), COOP and COEP
  included, so the page behaves as it does on the web.
- **The window's title** is the installed app's name, `package.json`'s
  `productName` ("pmb887x emulator", `app.getName()`), as the launcher,
  the Start menu and the installer call it; the page's `<title>` does not
  replace it (`page-title-updated`). The web tab keeps the page's title.
- **No menu.** Electron's default menu, with its reload (which ended a
  running phone) and DevTools shortcuts, is replaced: no menu on Linux and
  Windows, where Ctrl+Q still quits (`before-input-event`), and on macOS
  only the app, Edit and Window menus (Cmd+Q, copy and paste in the text
  fields). `PMB_DEV=1` keeps the default menu.
- **Renderer.** Sandboxed, with `contextIsolation` and no `nodeIntegration`.
  The preload exposes `pmbNative` through `contextBridge`: `caps()` and
  `open(id)`. A `MessagePort` cannot cross `contextBridge`, so the port main
  creates (`MessageChannelMain`) reaches the preload over IPC and the page
  through `window.postMessage`, tagged with the id the page asked with. One
  port is one run.
- **Downloads.** Export, the serial log, screenshots and recordings stay
  `<a download>` blobs; Electron asks where to save them, in Downloads
  first, then in the folder the last save went to. The dialog's title
  says what is saved ("Save screenshot", "Save flash", …, from the file
  name). The folder picker's "Select where this site can save changes"
  is Chromium's own, which Electron has no option for.
  `PMB_DOWNLOAD_DIR` saves without asking, for tools. How each one ended
  reaches the page (`pmbNative.onSaved`: the name typed and its folder, or
  why it failed: no permission, the folder gone, the disk full): a save
  gets a "<name> saved." note that goes by itself after 3 s, one that
  could not be written the UI's "wasn't saved" popup with Retry.
- **One app per profile.** A second start focuses the first window and
  quits (`requestSingleInstanceLock`): two instances on one profile lost
  one's settings. Chromium's lock is a socket in a new folder of the temp
  folder, which a TMPDIR deeper than ~74 bytes takes past `sun_path`
  (Chromium aborts with no window): the lock is then taken with TMPDIR at
  `/tmp`, and TMPDIR is put back at once.
- **The environment.** `PMB_QEMU`, `PMB_SITE`, `PMB_DEV` and `PMB_AUDIO`
  are honoured in a checkout only. A packaged app takes `PMB_AUDIO=none`
  and `PMB_DOWNLOAD_DIR`, so nothing outside it runs with its microphone
  grant.
- **A qemu that does not answer.** `pmb:caps` answers `{ error }`, and the
  UI says "The emulator can't start." with qemu's own words and a Retry;
  one that cannot be run at all (EACCES, ENOENT) comes with `words`, which
  the UI shows instead ("The app's qemu isn't allowed to run. Reinstall
  the app, then press Retry.").
- **Permissions:** the mic, the folder picker (`showDirectoryPicker`, the
  card's folder sync), the clipboard and fullscreen, for the page's own
  origin only. Links out of the page open in the system browser.
- **Presets work as on the web (checked 2026-11-29, against
  git.siepatch.dev, where the presets came from then).**
  - **The download.** The page is `crossOriginIsolated` on `app://`. The
    presets now come compressed from emu-cdn.siepatch.dev and then
    emu.siepatch.dev (`PRESETS_CDN`, `PRESETS_BASE` in
    `site/features/fullflashes.js`), whose nginx answers
    `Access-Control-Allow-Origin: *` with a `Content-Length`, exposes
    `Content-Range` and answers the preflight a resumed download can need,
    so the page's `mode: "cors"` fetch passes COEP
    `require-corp`, with progress. CX70v56 (32 MiB, then uncompressed)
    came in 7.5–8 s.
  - **The cache.** The Cache API works on the privileged scheme. The cache
    lives in the profile (`~/.config/pmb887x emulator/Service
    Worker/CacheStorage` on Linux) and survives the app's restart: the
    preset then boots with no request to the repo. As in a browser it is
    best-effort storage (the page asks for no `navigator.storage.persist()`,
    on the web either), so only disk pressure evicts it; the quota here was
    31 GB.
  - Nothing in `platforms/desktop/` had to change for either.
- **No relay, by the page's own probe.** `relayOffered`
  (`site/features/gsm-relay.js`) asks `app://localhost/gsmrelay`, which the shell
  answers 404: the desktop offers no relay, and the console shows that one
  404.

**Testing.**
- `tests/unit/desktop-bridge.test.mjs`: the command line the bridge builds,
  the allowlist and the framing. `tests/unit/engine-native.test.mjs`: the
  native engine's members by caps, keys, card commands, frames, the serial
  tap and the files at exit; `tests/unit/engine-wasm.test.mjs` the wasm
  engine's over a fake Module.
- `tools/platform/desktop-smoke.mjs` starts the app and attaches Playwright over
  CDP once its window has loaded the page (a debugger attached while the
  window is being created, as `_electron.launch` does, hangs it now and
  then), then drives it with the helpers in `tools/lib/page.mjs`.
  - **The checks:** caps probe, own fullflash boot, LCD, guest clock, the
    UI against the caps (section 8), timed keys, serial log, Export ▸ Flash,
    Stop with exit code 0, Restart, no wasm fetched, and no run directory
    left once the app has quit.
  - **Options.** `--app` runs a packaged app (section 10) and checks it
    runs its own qemu. `--preset ID` downloads a preset, checks the cache,
    restarts the app and boots it from the cache alone. `--qemu` picks the
    binary.
  - **Isolation.** Each run gets a profile and a temp folder of its own.
- `tools/platform/page-proto-check.mjs` checks qemu's side of the protocol alone
  (section 5). `tools/platform/desktop-bridge-check.mjs` checks `platforms/desktop/bridge.mjs`
  with a qemu and no Electron: the probe, an S75 run of the page's recipe
  under a Cyrillic folder name, keys, the card ejected and inserted by its
  path, `QUIT`, the files back and the run directory gone. Both run under
  any Node, Windows' too (section 10).
- `serve.mjs` is not involved; it is being retired in favour of nginx. A
  browser-against-native path for the tools would be a small standalone
  bridge service behind a dev-only nginx location, never in the public
  config, since it starts processes on the host.

## 10. Packaging

**electron-builder, for x64 and arm64 each** (`platforms/desktop/package.json`):
Linux .deb and AppImage, Windows NSIS installer and zip, macOS .dmg and zip.
The app takes its qemu from `resources/qemu` (`Contents/Resources/qemu` on
macOS) and the page from `resources/site` (`platforms/desktop/main.mjs:21-25`). All of
it builds on one Linux host: `platforms/desktop/scripts/build-desktop.sh --target T`, T one of
`linux-x64`, `linux-arm64`, `linux` (the host's architecture), `win-x64`,
`win-arm64`, `mac-arm64`, `mac-x64`; the toolchains, sysroots and libraries
are downloads pinned by URL and SHA-256 (`platforms/desktop/scripts/desktop-cross.sh`).

| | Linux | Windows | macOS |
|---|---|---|---|
| qemu | built against Ubuntu 24.04's packages, clang and lld | cross-built, llvm-mingw | cross-built, zig cc, no Apple SDK |
| packages | .deb, AppImage, x64 and arm64; glibc 2.38 and newer (Ubuntu 24.04, Debian 13) | NSIS installer and zip, x64 and arm64 | .app in a zip and a dmg, arm64 and x64, ad hoc signed |
| checked | x64: `tools/platform/desktop-smoke.mjs --app` on all three forms, and its qemu on 24.04's glibc and libraries; arm64: its qemu's checks under qemu-aarch64 on 24.04's, the package by inspection | x64 under wine 11.0: `tools/platform/desktop-smoke.mjs --app --wine`, unpacked and installed | by inspection: Mach-O, imports, signatures, entitlements |
| CI | none | none | none |

**Linux: `platforms/desktop/scripts/build-desktop.sh [--target linux-x64|linux-arm64] [qemu|site|packages|pack|all]`.**
- **qemu.** `QEMU_SRC` (default the `qemu-native/` submodule) is configured as pmb887x-emu
  configures its Linux qemu (`pmb887x-emu/CMakeLists.txt:151-200`:
  `--without-default-features`, release, LTO, tcg, pixman, slirp, pa) but
  without GTK, since the page is the window. It is built against Ubuntu
  24.04 (noble), as upstream's packages are (see the glibc floor below):
  a root of noble's own .debs in `build/desktop-deps/noble-<arch>`, 51 of
  them pinned by SHA-256 (libc6-dev, linux-libc-dev, libgcc-13-dev, the
  -dev packages of glib, pcre2, libffi, pixman, libslirp, libfdt,
  libpulse and zlib, and what those libraries need at run time), and the
  host's clang and lld with `--target`/`--sysroot` and pkg-config aimed at
  it, with PGO and ThinLTO (the next item). Built in
  `build/desktop-qemu-build-linux-<arch>`, stripped into
  `build/desktop-qemu-linux-<arch>`; the other builds (the native
  reference build, `build/qemu-ref-build`) are untouched. The libraries
  a desktop that runs Electron may lack (libslirp, libfdt) go into `lib/`
  beside it, from the root, through an `$ORIGIN` rpath. Glibc, libgcc,
  zlib, glib, pixman and libpulse are the system's; the .deb depends on
  them. The script refuses a qemu that needs a glibc newer than 2.39
  (something of the host's leaking in), loads it with the root's own
  dynamic linker and libraries (`--inhibit-cache`, every library checked
  to come from the root or `lib/`, every symbol bound at start), and so
  checks for `-display page`, `-netdev user` and the pmb887x machine;
  arm64's runs that way under qemu-aarch64.
  `build/desktop-qemu-build-linux-<arch>/qemu-on-noble` runs the staged
  qemu the same way, for `tools/platform/page-proto-check.mjs --qemu`.
- **PGO and ThinLTO** (`PGO=1`, the default; `PGO=0` builds as before,
  with full LTO and no profile, in `build/desktop-qemu-build-linux-<arch>-nopgo`,
  so that the two kinds of build do not rebuild each other). An instrumented Linux x64 build,
  configured as the target's but without LTO, in
  `build/desktop-qemu-build-pgo-gen` (as deep as each target's directory,
  so the source paths in the profile's names are the ones every build
  compiles), boots the page's six presets on this host on the 24.04 root's
  dynamic linker and libraries, 40 s of guest time each, as the Android
  build trains (`scripts/pgo-train.sh`, `tools/build/pgo-train.mjs`;
  [android.md](android.md) section 3). The merged profile,
  `build/desktop-pgo/qemu.profdata`, builds x64 and arm64 with ThinLTO; it
  is kept until qemu's tree, the functions of `build-desktop.sh` that build
  and train it, the training or the host's clang change. Training takes an
  x86_64 host (clang's profile runtime) and about 5 minutes. Of the 352
  functions whose code does not match the profile in the x64 build
  (`-Wbackend-plugin`'s hash mismatches), all but two are copies that do
  not run: stubs named as the real functions, and the user-mode copies of
  `cpu-exec.c` and `translate-all.c` (`libuser`, not linked); their
  `libsystem` copies match. The two are the ARM translator's
  `thumb_tr_translate_insn` and `disas_t32`. arm64 takes the x64 profile
  as the Android build's arm64 does: 929 functions miss it (1158 in
  Android's arm64 build), among them the TCG backend's in `tcg/tcg.c` (82)
  and 15 of `cputlb.c`'s, the same on both; on the Motorola that profile
  made the KE970 boot 14 % faster all the same. Linux arm64 is not
  measured: there is no arm64 machine here. Speed: section 1.
- **site.** `site/` without its build outputs. From `dist/` it takes only
  what the app loads: `boards.tar`, packed from the bsp, and
  `siemens-recalc.{js,wasm}`. It writes `version.json` (`VERSION` and the
  commit), as bundle-dist does for the web, for Help ▸ About and Copy
  diagnostics; pack refuses one that is not `VERSION`'s. It copies the working tree as it is; a
  release wrapper that insists on clean pins, as `build-release.sh` does,
  is still to write.
- **packages.** `npm ci` at the repository root, every workspace (the root
  `package-lock.json`), when the lock has changed since the last one; pack
  runs it first. `npm ci` empties the root `node_modules`, the tools'
  packages too, so `scripts/gate.sh apps` runs it before its jobs.
- **pack.** electron-builder into `build/desktop-dist`, the version the
  repository's `VERSION` (not `package.json`'s):
  `pmb887x-desktop-<version>-amd64.deb`, `…-x86_64.AppImage`, `linux-unpacked/`
  (arm64: `…-arm64.deb`, `…-arm64.AppImage`, `linux-arm64-unpacked/`).
  The app is unpacked first and the .deb made from it, so that its Depends
  comes from the binaries that ship: electron-builder's list for Electron
  (`platforms/desktop/package.json`), `libc6 (>= <the newest GLIBC_ version any ELF
  file of the app needs>)`, and qemu's libraries as dpkg-shlibdeps finds
  them in the root's packages, as upstream's cpack does
  (`CPACK_DEBIAN_PACKAGE_SHLIBDEPS`). On 2026-11-30, both architectures:
  `libc6 (>= 2.38), libgcc-s1 (>= 3.0), libglib2.0-0t64 (>= 2.77.3),
  libpixman-1-0 (>= 0.30.0), libpulse0 (>= 0.99.1), zlib1g (>= 1:1.2.0)`
  (arm64: `libgcc-s1 (>= 4.2)`) after Electron's; every entry is met by
  noble's release pocket.
  - The .deb's install script picks the sandbox mode and installs the
    AppArmor profile Ubuntu 24.04+ needs.
  - The .desktop entry, `StartupWMClass` and the app id all read
    `pmb887x-desktop` (`desktopName`).
  - Section `otherosfs`, as Debian files qemu-system; the copyright file
    (`platforms/desktop/debian-copyright`, which `build.deb.fpm` adds and
    the build checks for) names the app's copyright holder, its license
    (GPLv2, `LICENSE`) and the licenses of what it bundles (qemu,
    libslirp, libfdt, Electron). The control file's `License` is
    `package.json`'s `GPL-2.0-only`.
  - The changelog is `platforms/desktop/debian-changelog`
    (`--deb-changelog` in `build.deb.fpm`; fpm's own says only "Package
    created with FPM."). The build checks the .deb carries it and that its
    top entry is `VERSION`'s, so a release needs an entry there first.
  - On Windows `build.copyright` is the exe's LegalCopyright, and the
    shortcut's description is `package.json`'s "Siemens and LG phone
    emulator".
  - The icon is the phone of `scripts/icon/icon.svg` (drawn by
    `scripts/icon/icon.py`) without its tile, on transparency, as the page's
    favicon is. `scripts/icon/build-icons.sh` renders it into
    `platforms/desktop/icons/`: `icon-mac.png` as tall as macOS's grid has
    its tiles and `icon.png` filling the canvas for Windows (electron-builder
    makes the .icns and the .ico from these), and `linux/`, one PNG a size
    from 16 to 512, the sizes the hicolor theme lists. Given one PNG,
    electron-builder installs only its size, and a 1024 alone sits in a
    folder no `index.theme` names: no desktop found it. The Linux window
    takes `linux/256x256.png`.

**Sizes (2026-11-29; the page is 1.5 MB in each):**

| Piece | Linux x64 | Windows x64 | Windows arm64 | macOS arm64 | macOS x64 |
|---|---|---|---|---|---|
| qemu-system-arm, stripped (xz) | 32 MB (4.6) | 28 MB (3.8) | 27 MB (3.3) | 29 MB (3.8) | 28 MB (4.2) |
| qemu with its libraries | 32 MB | 33 MB | 32 MB | 29 MB | 28 MB |
| unpacked app | 307 MB | 392 MB | 390 MB | 289 MB | 294 MB |
| packages | .deb 103 MB, AppImage 127 MB | installer 111 MB, zip 155 MB | installer 106 MB, zip 152 MB | dmg 115 MB, zip 122 MB | dmg 120 MB, zip 127 MB |

**Checked with `tools/platform/desktop-smoke.mjs --app`, on the fork's qemu
(`9be6615d90`, caps `0x77f`, 2026-11-29; the preset run on `fdf6fe0f6a`):**

| Form | Checks |
|---|---|
| `linux-unpacked/` | 14/14 |
| `linux-unpacked/` with `--preset cx70v56lg3` | 16/16 |
| the AppImage, `--appimage-extract-and-run` | 14/14 |
| the .deb installed with apt on Ubuntu 26.04, run from `/opt/pmb887x emulator/` | 14/14 |

**The glibc floor.** Upstream builds its Linux packages natively on
GitHub's `ubuntu-24.04` and `ubuntu-24.04-arm` runners
(`pmb887x-emu/.github/workflows/release.yml:60-64`, apt's -dev packages,
cpack with dpkg-shlibdeps), so glibc 2.39 is its floor; its only
Dockerfile, `docker/Dockerfile.windows`, is Arch's, for the Windows
cross-build. This app's Linux qemu is built against the same release's
packages, without Docker: it needs `GLIBC_2.38` (Electron 45 needs 2.25),
where the qemu built on this Ubuntu 26.04 host needed `GLIBC_2.43`. So the
packages run on Ubuntu 24.04 and newer, and on Debian 13. Checked on
2026-11-30 (qemu `577339fc5c`): the x64 qemu on the 24.04 root's dynamic
linker and libraries passes `tools/platform/page-proto-check.mjs --qemu
build/desktop-qemu-build-linux-x64/qemu-on-noble`, all 23 checks (a first
run, on a host at load 16, failed one: the guest clock did not move in the
second after the screen lit); `linux-unpacked/` and the AppImage pass the
smoke on this host. Speed against the gcc 15 build made on the 26.04 host
(same source, LTO both), an S75 boot on the deterministic clock, ABBA on
one core set: 20 guest s in 4.48/4.74 s (gcc) and 4.64/4.48 s (clang,
24.04); 60 guest s in 5.36/6.29 s and 5.65/5.32 s. No regression within
the noise.

**Windows (`--target win-x64`, `win-arm64`).**
- **qemu.** Cross-built with llvm-mingw 20261020, the toolchain of
  upstream's Docker image (`pmb887x-emu/CMakeLists.txt:67-98`), against
  MSYS2's CLANG64 and CLANGARM64 packages (glib, pixman, libslirp, zlib,
  pcre2, gettext, iconv). Configured as Linux's but `--enable-dsound` for
  sound, and with full LTO and no profile. The Linux build's profile was
  tried (2026-11-30): llvm-mingw's clang 23 reads clang 21's profile, but
  shapes the IR of the hot files otherwise, so 2349 functions in 676 files
  miss it, the hottest among them (`tcg/tcg.c`, `accel/tcg/cputlb.c`'s
  loads and stores, `cpu-exec.c`, `tcg/optimize.c`, `dif_v2.c`); and with
  ThinLTO the link failed on `qemu_build_not_reached()` calls left in
  `tcg/`. A profile for Windows would have to come from llvm-mingw's own
  instrumented build, run under wine. The DLLs it imports, followed
  recursively, go beside
  `qemu-system-arm.exe` in `build/desktop-qemu-win-<arch>` (8 of them,
  5.0 MB): Windows looks in the exe's directory first, so no rpath is
  needed.
- **qemu's changes for it**, on `wasm-browser-port`: the SMS timestamp
  from GDateTime (Windows' `struct tm` has no `tm_gmtoff`), the lazy BQL's
  raw lock as the SRWLOCK a Windows QemuMutex is, no `__try1` handler under
  LTO (its stray `.text` directive put an int3 where closing the link
  ended up, so qemu crashed instead of exiting), and `token-secret=`. The
  first two touch fork code (the relay, the lazy BQL). The `__try1` code
  is upstream's too, and `token-secret=` belongs to `-display page`
  itself, so both are on `ui` too (section 4).
- **Packaging.** `electron-builder --win nsis zip` runs rcedit under wine
  10.0 here. The installer is NSIS's one-click per-user one, with no
  blockmap (no updater reads it). Unsigned, it meets SmartScreen.
- **Checked under wine, x64** (the arm64 build is only inspected: its exe
  and qemu are `coff-arm64`). The app needs wine 11.0 (below), and the
  Node checks run under it too:
  - the packaged app, by `platforms/desktop/scripts/desktop-wine.sh smoke`: WineHQ's
    wine-stable 11.0 on Xvfb, a new prefix,
    `tools/platform/desktop-smoke.mjs --app "win-unpacked/pmb887x emulator.exe"
    --wine`: 15/15, the same checks as on Linux. The Electron fuses (no
    Node mode, no `NODE_OPTIONS`, no `--inspect`, the asar checked); caps
    `0x77f`; the fullflash boots to a drawn LCD in 0.7 s on the packaged
    `qemu-system-arm.exe`; the guest clock and timed keys; a recording with
    the jingle (-35.6 dB); Export ▸ Flash; Stop (exit 0) and Restart; no
    wasm fetched; no run directory left in the prefix's `%TEMP%`;
  - the same with `--preset cx70v56lg3`: 17/17. The preset is 32 MB from its
    repo, booted under COEP, kept in the Cache API, and booted again from
    the cache after a restart;
  - the app started as a user starts it (no flags, the sandbox on): its
    window shows the page;
  - `tools/platform/desktop-bridge-check.mjs` and `tools/platform/page-proto-check.mjs`, by
    `platforms/desktop/scripts/desktop-wine.sh bridge`: Windows' Node (22.22.1, nodejs.org's
    win-x64 zip, pinned by SHA-256) against the packaged
    `qemu-system-arm.exe`. The bridge check 9/9 (caps `0x77f`, 20 s of
    guest time in 20.2 s, keys, the card ejected and inserted, a CARD the
    page builds refused, QUIT 0, the fullflash back through `pieces()`,
    the run directory gone, all under a Cyrillic folder name); the
    protocol check 24/24 with `--mute` (HELLO 40 bytes with its token, a
    card insert of another file refused, no `STATUS` while paused; the probe and a
    booted qemu both exit 0 when the link closes). The packaged app's own
    exe no longer runs as Node: its RunAsNode fuse is off. Two wine
    quirks the step works around: Windows' Node cannot take a pipe as its
    stdout (EBADF), so its output goes to a file; and in the C locale wine
    cannot name the Cyrillic folder, so the step runs in C.UTF-8;
  - the unit tests under Windows' Node: 16 pass, the 21 shared POSIX
    vectors skip;
  - the installer's payload is the same files as `win-unpacked/`.
- **Why the app needs wine 11.0.** Chromium 156 delay-loads user32's
  `IsWindowArranged`, and wine 10.0's user32 lacks it. Chromium's
  delay-load failure hook (`HandleDelayLoadFailureCommon`,
  `chrome/common/win/delay_load_failure_support.cc:34`) then ends the
  browser process with an int3: exit 3, no window. No flag helps.
  - Found by looking up the int3's address (RVA `0x6D0AAE2`) in Electron's
    Breakpad symbols for 45.5.0, with `WINEDEBUG=+loaddll,+seh` showing
    `"IsWindowArranged" not found`.
  - Wine has had the function since 10.10; 11.0 is the first stable release
    with it.
  - `platforms/desktop/scripts/desktop-wine.sh setup` installs WineHQ's `wine-stable`
    11.0.0.0 into `/opt/wine-stable`, beside the distribution's wine. The
    repository's key is checked against fingerprint
    `D43F 6401 4536 9C51 D786 DDEA 76F1 A20F F987 672F` first.
  - The app runs unchanged; nothing in it checks for wine.
- **What the smoke does differently under wine** (`--wine`; none of it is
  in the app):
  - It gives the app `Z:\` paths.
  - The app's stdio goes to a file. A pipe or `/dev/null` handed to a
    Windows process is a handle Node cannot open (`EBADF`), and the main
    process dies on its first stderr write.
  - It looks for run directories in the prefix's own `%TEMP%`: wine sets
    `TEMP` from its registry, not from `TMPDIR`.
  - It finds the qemu by its `argv[0]` within the prefix, since wine
    parents every process to init.
  - It quits the app by closing its window, then waits on `wineserver -w`.
    There is no process group to signal.
  - The app saves the downloads itself (`PMB_DOWNLOAD_DIR`, with
    `Browser.setDownloadBehavior` set back to `default`). Playwright's
    download folder is a host path.
  - `--no-sandbox` is passed, as on Linux.
  - The script sets `WINEDLLOVERRIDES=mscoree,mshtml=`, so a new prefix
    raises no Mono or Gecko prompts. It also turns winedbg's crash dialog
    off in the prefix, so a crash ends the process instead of waiting on a
    "Program Error" dialog.
- **Where wine still differs from Windows:**
  - **Drawing.** Chromium composites on the GPU through ANGLE's D3D11, on
    wined3d over Mesa's software GL on Xvfb (no DRI3). wined3d presents
    itself as a GeForce GTX 470. GPU rasterization is unavailable, and
    there is no DirectComposition (`DCompositionCreateDevice3`: not
    implemented).
  - **Sound.** There is no sound card in this container. The smoke runs
    qemu with `-audio none`, as on Linux, and the recording is qemu's own
    mix (`REC_AUDIO`), so qemu's dsound output and the mic are untried.
  - **A wine bug in downloads.** Chromium moves each finished download into
    place with `IFileOperation`. When that move fails, wine's
    `copy_engine_move` releases a NULL `IShellItem`
    (`dlls/shell32/shlfileop.c:1967`, in 11.0 and master), and the browser
    process crashes. Windows would just fail the download. It happened
    with Playwright's host folder as the target. A writable folder works.
  - **The save dialog.** It is untried under wine, because the smoke always
    sets `PMB_DOWNLOAD_DIR`.
  - **First-run crash.** Once, the first launch in a prefix made moments
    before stopped at `ui/gfx/win/hwnd_util.cc:65` (`CheckWindowCreated`,
    error 1400, `ERROR_INVALID_WINDOW_HANDLE`). The script now waits for
    `wineserver -w` after `wineboot -i`, and the crash has not come back.
- **The installer under wine** (`platforms/desktop/scripts/desktop-wine.sh installer`, on a
  new prefix, 71 s):
  - `pmb887x-desktop-<version>-win-x64.exe /S` installs into
    `%LOCALAPPDATA%\Programs\pmb887x-desktop`. Its `app.asar` is
    `win-unpacked/`'s.
  - The smoke passes 14/14 on the installed app.
  - Run again over the running app, the installer closes it and installs.
    The app exits 0, so it was closed by its window, not terminated.
  - The uninstaller, run with `/S`, removes the app, and the run
    directories a terminated app left in `%TEMP%` (those with the bridge's
    `.owner` file; `customUnInstall`). Other `pmb887x-*` entries stay.
    It also removes the copy of the installer electron-builder keeps for
    its updater (`%LOCALAPPDATA%\pmb887x-desktop-updater`, 111 MB; the app
    has no updater), except in an update. The profile (`%APPDATA%\pmb887x
    emulator`) stays.
- **Why the installer needs its own running-app check.** The check is
  `platforms/desktop/installer.nsh`, wired in through `nsis.include`.
  - electron-builder's own check asks PowerShell (`Get-CimInstance
    Win32_Process`) for the processes under the install folder. Wine's
    `powershell.exe` is a stub that exits 0 to everything, so that check
    always sees the app running. The installer then gives up with exit 2.
  - electron-builder's fallback without PowerShell (`tasklist | findstr`)
    fails under wine too: wine's `findstr` ignores `/B` and exits 0 with no
    match.
- **How the replacement works.** `customCheckAppRunning` asks Windows
  directly, through NSIS's System plugin.
  - It finds the app's processes by a Toolhelp32 snapshot and
    `QueryFullProcessImageNameW`, matching any image under `$INSTDIR\`. It
    leaves out itself and the uninstaller's image.
  - It first posts `WM_CLOSE` to their visible windows, as `taskkill`
    without `/F` does. The app then quits the usual way, and its
    `will-quit` removes the runs' copies of the user's flash.
  - Whatever is left after 10 s is ended with `TerminateProcess`, as
    `Stop-Process` does.
  - The prompts and their silent answers are electron-builder's.
- **Why this rather than a PowerShell installed for the test.** It is the
  same installer users run, not a wine-only path. On Windows it also:
  - saves a PowerShell start per check;
  - does not depend on PowerShell being allowed;
  - catches any process under the install folder, such as a qemu left
    running. electron-builder's fallback matches the app's exe name only.
- **How far it is checked.** A test installer ran the macros under wine
  against three processes:
  - a windowed process: closed by `WM_CLOSE` in 0.1 s;
  - a windowless one: terminated after the 10 s;
  - the uninstaller's image: left alone.

  It is not yet run on a real Windows.

**macOS (`--target mac-arm64`, `mac-x64`), without Apple's SDK.**
- **The route.** zig 0.17.1's `zig cc` carries macOS's libc headers and a
  `libSystem.tbd`, so no Xcode or Command Line Tools is downloaded and no
  Apple licence accepted. What zig lacks, `platforms/desktop/scripts/desktop-cross.sh` writes
  as text stubs: `CoreFoundation.tbd` with the one symbol qemu calls
  (`CFRunLoopRun`, its darwin main thread), `libiconv.tbd` (4 symbols),
  `util.h` (`openpty`, `forkpty`, `login_tty`). zlib, libffi, glib (without
  gio), pixman and libslirp are built from source and linked statically.
- **What that leaves out.** No CoreAudio, Cocoa, HVF or vmnet (their
  headers are the SDK's): qemu has no sound driver, so the page plays the
  sound (section 9). No IOKit, so no host block devices, which the app does
  not use; slirp reads `/etc/resolv.conf` instead of linking libresolv. No
  LTO, and no profile: zig's clang 22 takes the Linux build's, but 2012
  functions miss it, 83 of them in `tcg/tcg.c` and 19 in `cputlb.c`
  (2026-11-30, mac-arm64). zig defines `NDEBUG` when optimizing, which
  qemu refuses, so the build undefines it.
- **The floor: macOS 13**, Electron 45's own (`minos` and
  `LSMinimumSystemVersion` 13.0). zig's `libSystem.tbd` also lists newer
  functions, so the wrappers make `-Wunguarded-availability-new` an error:
  configure checks then miss what 13 lacks (`strchrnul`, 15.4; glib's
  `pipe2`, 27).
- **qemu's change for it:** `block/file-posix.c` took `<sys/mount.h>` only
  with IOKit, though every macOS build calls `fstatfs()`. Upstream's tree
  has the same bug.
- **Signing: ad hoc, with rcodesign 0.29.0.** qemu, the app, its four
  helpers and qemu again inside the bundle carry
  `platforms/desktop/entitlements.mac.plist`: `com.apple.security.cs.allow-jit` (TCG's
  code buffer is `MAP_JIT`) and `device.audio-input` (the mic). rcodesign's
  `verify` rejects every ad hoc signature, so `platforms/desktop/scripts/mac-sign-check.py`
  checks them offline: each page hash, the special slots, each bundle's
  sealed resources and nested code's cdhash, and the entitlement.
- **The dmg.** hfsprogs' `mkfs.hfsplus` and libdmg-hfsplus (a pinned
  revision) make an HFS+ image with the app and an `/Applications` link,
  zlib-compressed.
- **Checked by inspection only** (no Mac here): each qemu's architecture,
  `minos` 13.0, imports from libSystem, libiconv and CoreFoundation only,
  none weak; the signatures and entitlements of the .app and of its copies
  extracted from the zip and the dmg; `Info.plist`'s floor and microphone
  text.
- **Left for the owner.** Distribution outside the quarantine prompt needs
  a Developer ID certificate, the hardened runtime and notarization
  (Apple's accounts and terms); until then a downloaded copy opens only
  after the user overrides Gatekeeper.

**CI** is not written. One Linux runner could build all six targets with
the script; running them needs Windows and macOS runners (and an arm64
Linux one for that app).

**Costs:**
- Electron adds roughly 100 MB to each package (97 of the Linux .deb's
  103 MB).
- Homebrew would move from a source formula to a cask.
- AUR can depend on Arch's system `electron` package.
- An unsigned Electron app meets Gatekeeper and SmartScreen warnings, as the
  current zips do.

**Updates are manual.** A new release is downloaded and installed; there
is no auto-updater.

**The `pmb887x-emu` CLI keeps working as it is.** The app is a second front
end, not a replacement for scripted or headless use.

## 11. Alternatives considered

| Alternative | Why not |
|---|---|
| QMP plus VNC or screendump | Upstream's builds have VNC off. screendump writes a PPM/PNG file per frame. `send-key` holds a whole list for one time and can't space single edges. No mic, card unmount or counters. |
| `-display dbus` | Built for out-of-process UIs (shared-memory scanout, keyboard, audio in and out, chardevs), but a Node client needs D-Bus with fd passing. Windows support is partial and macOS untested. The timed keys, card and relay would still need a second channel. Also off in upstream's builds. |
| qemu inside the Electron process | qemu's global state, signal handling and main loop are not built for embedding, and a guest crash would take the UI down. |
| The wasm engine inside Electron | No engine work, but it throws away the native JIT, the reason for a desktop build ([performance.md](../web/performance.md)). |
| A system webview (the webview C++ library in the launcher, or Tauri) | A few MB instead of ~100 MB, and it fits CMake. But it means three browser engines to test (WebView2, WKWebView, WebKitGTK). The page is least proven on WebKit: it has Safari paths for downloads and the AudioContext, but the wasm engine needs Memory64, so the page has never run a phone there. Downloads and dialogs would need native glue per platform. The protocol keeps this open for later: the native engine needs no Memory64. |

## 12. Roadmap

Each step ends on a gate; nothing moves on while a gate is red.

1. **qemu: `ui/wasm.c` → `ui/page.c` + `page-wasm.c` + `page-fork.c` +
   `page-ipc.c`, plus the output mute and `REC_AUDIO`.** Built.
   - Gate: the wasm dist's export list is unchanged, and
     `bash scripts/gate.sh keep` is green.
   - Gate: `tools/platform/page-proto-check.mjs` boots an S75 natively with
     `-display page` and checks the first frame, a timed key sequence and
     the serial channel.
2. **Page: `engine-native.js`, the seams and the caps; bridge and Electron on
   Linux.** Built.
   - Gate: the unit tests, `tools/platform/desktop-smoke.mjs`, and for the web
     `bash scripts/gate.sh close` and `tools/checks/ui-acceptance.mjs`.
3. **Upstream's qemu.** The app on a build of upstream master plus `ui/page*`
   only. Built: the qemu branch `ui` (section 4), which the apps ship.
   - Gate: it boots, and the UI shows no Refresh contents, mic, relay or
     network state. Green (2026-11-29): `tools/platform/desktop-smoke.mjs --qemu` on
     that build passes 12/12 with caps `0x303`. Its UI check found Sound
     alone: no Mic row, `cardLive` false (no Refresh contents), no relay,
     `netUnknown` (no signal or GPRS pictures, no Network box). The same
     check on the fork's qemu (`0x77f`) finds the mic, card and network
     state there, so the check sees them when present.
4. **The relay** on the desktop. Recording sound, the page's half of
   `REC_AUDIO`, is built and checked by the smoke.
5. **Packaging:** Linux, then Windows, then macOS, and CI that builds each.
   All built from Linux alone (section 10). Linux: .deb and AppImage, x64
   and arm64, built against Ubuntu 24.04's packages; x64 checked by the
   smoke. Windows: installer and zip, x64 and arm64; the x64
   app passes the smoke under wine 11.0.
   macOS: .app in a zip and a dmg, arm64 and x64, ad hoc signed, checked by
   inspection. Left: runs on real Windows and Macs, Developer ID signing
   and notarization, Windows code signing, CI.
6. **Upstreaming:** `ui/page.c`, `page-ipc.c` and the output mute go to
   qemu-pmb887x, as the commits of `ui` (section 4). The app and
   its packages are built and released from this repo. The fork features
   stay in this fork.

## 13. Open questions for upstream

1. **Size.** Is ~100 MB of Electron per package acceptable? Measured: the
   .deb is 103 MB, of which qemu is 4.6 MB; the AppImage 127 MB, the
   Windows installer 111 MB, the macOS dmg 115–120 MB (section 10).
2. **Distribution.** A Homebrew cask instead of the formula; signing with
   upstream's own certificates (Developer ID and notarization, Windows code
   signing), since the packages built here are unsigned or ad hoc signed.
   The Linux packages are built against Ubuntu 24.04's packages, the
   floor upstream's own runners set (the glibc floor, section 10).
3. **Which qemu the app ships.** Answered (2026-11-30): `ui`'s.
   `platforms/desktop/scripts/build-desktop.sh` and `platforms/android/scripts/build-android-qemu.sh` build the
   `qemu-native/` submodule, siemens-mobile-hacks' branch `ui`, and the app
   leaves the fork's rows out (section 8). `QEMU_SRC=qemu-wasm` builds them
   from the fork, with every feature.
4. **The qemu window.** Does it stay available (GTK/Cocoa via the CLI) next
   to the app? This proposal assumes yes.
5. **Who builds the qemu command line natively?**
   - Option A, the page and the bridge, as now: the page builds it
     (`boot()` with `nativeOptions`), and the bridge checks it and adds
     the display and the sound (section 9).
   - Option B, the launcher: `pmb887x-emu` grows a flag that appends
     `-display page,…`. Its multi-threaded ESN recovery and its board lookup
     would then serve the app.
   - Starting with A matches the page; B can follow.

### Settled (2026-11-29)

- **Fork features.** Upstream will not take card assist, the mic, the GSM
  relay, `ms-state` or the banked clock. They stay this fork's, and the app
  removes them on upstream's qemu (section 8).
- **The relay for desktop users.** The relay is not an upstream feature, so
  the question of which relay server desktop users join does not arise for
  upstream's builds.
- **Updates.** Manual; no auto-updater.
- **Home.** This repo is the UI part for now. The long-term home is not
  decided.
