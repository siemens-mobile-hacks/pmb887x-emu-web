# Architecture

The Siemens/LG phone emulator runs entirely in the browser. Repo layout:

```
.
  qemu-wasm/                                submodule qemu: Azq2/qemu-pmb887x @ its gitlink on
                                            branch wasm-browser-port: the qemu of the wasm build
                                            and the native references
  qemu-native/                              submodule: siemens-mobile-hacks/qemu-pmb887x @ its
                                            gitlink on branch ui: the desktop and Android apps' qemu
  pmb887x-emu/                              submodule: the meta-repo @ master (reference; also the
                                            source of the siemensfw library the page compiles)
  bsp/                                      submodule: Azq2/pmb887x-dev @ master, the board
                                            configs (lib/data/board)
  platforms/                                web/ (build.sh and scripts/ of the WASM build,
                                            deploy/ containers, gsmrelay/ submodule),
                                            desktop/ (Electron app), android/ (Android app)
  scripts/                                  shared build helpers, native builds and runs,
                                            gate.sh
  site-src/recalc/                          emcc glue around pmb887x-emu's siemensfw library
                                            (src/siemens) → site/dist/siemens-recalc.wasm
                                            (Advanced ▸ Siemens keys + device detection)
  site/                                     served web root: index.html / app.js /
                                            style.css; engine/ (the engines' glue and
                                            the audio worklet), features/ (the modules
                                            app.js builds on), ui/ (the UI); dist/ = the
                                            wasm build + boards.tar + key module + suite
                                            images, dist-*/ = A/B snapshots (all gitignored)
  tests/                                    native boot suite (run.mjs), tcg-isa op-suite,
                                            lockstep plugin, tcgbench perf bench
  tools/                                    headless-browser test/probe/bench scripts, in
                                            checks/ bench/ probes/ dev/ build/ platform/
                                            lib/ (web/diagnostics.md)
  doc/                                      this documentation
```

## WASM (client-side)

`qemu-system-arm` (arm-softmmu) is compiled to WebAssembly (wasm64 with
`-sMEMORY64=2`, pthreads, Asyncify) and driven from a page.

- `site/dist/` — the engine, built around the **wasm64 TCG backend**
  (`tcg/wasm64/`). A new TB runs in an interpreter tier for its first 64
  entries (`tcg/wasm64/w64-interp.c`), then the batch of TBs staged so far
  is compiled into one wasm module. TBs chain by tail calls through a
  shared funcref table, with an inline TLB probe and inline TB accounting.
  The ARM translator builds superblocks on wasm64: a TB carries on past
  conditional branches, loops back to its own start, absorbs short forward
  branches and inlines direct calls
  ([wasm-fast-paths.md](web/wasm-fast-paths.md), A3). ~12 MB wasm, ~4 MB
  gzip'd. There is no second wasm engine: the oracle for JIT-only failures
  is the native build (lockstep).
- `site/dist/` — where `boards.tar`, the Siemens key module and the
  suite images (`tcgisa.bin`, `tcgbench.bin`) are served from, whatever
  `?dist=` selects.

### Build pipeline

1. `platforms/web/scripts/build-deps.sh` installs emsdk 4.0.10 into `build/deps/emsdk`
   and builds glib 2.84, pixman 0.44.2, zlib 1.3.2 and libffi headers with
   emcc for wasm64 (mirrors qemu's own
   `tests/docker/dockerfiles/emsdk-wasm64-cross.docker`; the versions
   are set in that script).
2. `platforms/web/scripts/build-qemu.sh` checks the `qemu-wasm/`, `pmb887x-emu/` and `bsp/`
   submodules out the first time (`scripts/sync-bsp.sh` does bsp) and
   otherwise builds them as they are, with a warning for one that is not
   at its gitlink; `platforms/web/scripts/build-release.sh` refuses that, and local
   changes. It packs the board configs into
   `site/dist/boards.tar` (`scripts/pack-boards.sh`), builds the Siemens
   key module into `site/dist/siemens-recalc.wasm`
   (`scripts/build-recalc-wasm.sh`), then runs
   `platforms/web/scripts/build-qemu-wasm64.sh`: configure like qemu's CI wasm64
   job (`--static --cpu=wasm64 --target-list=arm-softmmu
   --with-coroutine=wasm`) in `build/qemu-wasm64`, link at `-O3` with the
   Asyncify onlylist (`configs/meson/asyncify-only.txt`) and
   `qom_cast_debug=false`, and deploy atomically (tmp+rename) to
   `site/dist/`, symbol map included, plus `qemu-source.txt`: the
   identity of the qemu source the dist was built from
   (`scripts/qemu-source-id.sh`: HEAD, plus a hash of the uncommitted diff
   when there is one), which the lockstep driver matches against the
   native reference.
3. `serve.mjs` serves `site/` — static page files edited in place, build
   artifacts in `site/dist*/` — with the COOP/COEP headers pthreads need
   (SharedArrayBuffer), a gzip sidecar + ETag revalidation for the wasm,
   and an https port for phone/LAN access.

Incremental iteration: `platforms/web/scripts/ninja-fast.sh` (wasm64 → `site/dist`;
rebuild + atomic deploy + `qemu-source.txt` + boards.tar refresh, no tree
reset). One-shot: `platforms/web/build.sh`.

### What the fork adds

All qemu changes are commits on the submodule branch, on top of upstream
`smh/master` (siemens-mobile-hacks/qemu-pmb887x), which is merged in
regularly. The `qemu-wasm/` gitlink pins the tip. `git -C qemu-wasm diff <upstream>` is
the authoritative list; in outline:

- **The wasm64 TCG backend** (`tcg/wasm64/` plus its hooks in `tcg/` and
  `accel/tcg/`): batched modules, the interpreter tier, tail-call
  chaining, eviction. `--enable-tcg-interpreter` is not used.
- **The page's display: `ui/page.c`, the core, and `ui/page-wasm.c`, its
  wasm transport** (`-display wasm`, compiled only for
  `host_os == 'emscripten'`; the fork's features through `ui/page-fork.c`):
  - a DisplayChangeListener that blits the console surface into an
    XRGB8888 staging buffer exported to JS (`wasm_fb_ptr/width/height/stride`,
    dirty flag `wasm_fb_take_dirty`), with adaptive `dpy_refresh` polling
    (the pmb887x LCD only repaints when `GraphicHwOps.gfx_update` is
    polled);
  - input: `wasm_send_key(linux_keycode, down)` → SPSC ring → bottom half
    on the qemu main loop (safe to call from the browser main thread);
  - `wasm_quit()` → thread-safe `qemu_system_shutdown_request`;
  - `wasm_pause(on)` → a one-shot bottom half stops the guest
    (`vm_stop(RUN_STATE_PAUSED)`, guest time held) or starts one it stopped,
    as the native `PAUSE` does; it returns 0 before the machine exists and
    after `wasm_quit()`. `wasm_paused()` is 1 once the guest is held;
  - `wasm_accessory_plug()` → the name the page wrote into
    `wasm_accessory_buf()` is copied and set as the connector's `accessory`
    QOM property from a one-shot bottom half;
  - the GSM cell's IP side: `wasm_net_attach()` adds the page as a port of
    hub 0 (the page boots the cell on `-netdev hubport,id=net0,hubid=0`);
    frames go out through `wasm_net_take()` and in through `wasm_net_put()`,
    both via `wasm_net_buf()` and SPSC rings, the inbound one drained by a
    bottom half. `site/features/gprs-net.js` relays those frames over a WebSocket to
    the GPRS gateway at `/gprs` ([gsm-network.md](web/gsm-network.md));
  - the relay link: the `wasm-gsm` chardev the cell's `relay=` uses, byte
    rings the page moves over a WebSocket (`site/features/gsm-relay.js`);
  - the microphone: `wasm_mic_put()` (`site/features/mic.js`);
  - the memory card: `wasm_card_eject/insert/unmount/state/writes/done`
    (`site/features/sdcard.js` and the card code in `site/app.js`);
  - the counters the page reads: `wasm_vclock`, `wasm_fb_updates`,
    `wasm_insns`, `wasm_halts`, `wasm_clock_banked`.
- **`ui/page-ipc.c`** (`-display page,chardev=<id>`, native builds): the same
  core over a byte stream, for the desktop app (`platforms/desktop/`,
  [native-ui.md](native/native-ui.md)); the protocol is
  [page-protocol.md](page-protocol.md). Its `MUTE` is a global output mute
  in `audio/audio-mixeng-be.c` (`audio_set_output_muted`).
- **`audio/wasmaudio.c`** (`-audio wasm`): a mixeng backend that publishes
  frames into a ring in the shared heap ([Sound](#sound), below).
- **Emscripten threading:** futex-based `QemuCond`/`QemuEvent`
  (`include/qemu/futex.h`, `util/qemu-thread-posix.c`), the main loop's
  futex wait (`util/main-loop.c`), event notifiers without eventfd
  syscalls, `util/coroutine-wasm.c` with the vCPU thread barred from
  coroutine switches, and the bottom half that starts the CFI flash
  writeback. Why each exists: [lessons.md](lessons.md), Emscripten
  runtime.
- **io barriers:** a PC that needed an io_recompile is retranslated as a
  single-instruction TB ([lessons.md](lessons.md), Mid-TB MMIO).
- **Clock options:** the default clock is upstream's TCG `vcpu-timers`.
  The fork adds `vcpu-timers-bank` (lag caught up during the boot, page
  `?bank=`) and `vcpu-timers-idle-lead` (an idle guest's timers run in
  batches ahead of wall time, page `?idlelead=`) and
  `vcpu-timers-deterministic` (real time kept out of the clock, for
  lockstep; a fork feature, below). `cross-page-links` is
  upstream's option, on in the page's default accel
  ([performance.md](web/performance.md), Timing model).
- **Speed-only changes** in accel/tcg, cputlb, memory, the ARM translator,
  the pmb887x devices, the DSP translator and the timers: every one is
  listed in [wasm-fast-paths.md](web/wasm-fast-paths.md).
- **The lockstep fold** (`W64_LOCKSTEP*`), the b-side of
  `tools/checks/lockstep-wasm.mjs`.

#### Fork features (not upstream's, kept on purpose)

Five features the page has and upstream does not. Each is a file of the fork
where it can be, and every hook in an upstream file carries the comment
`PMB887X-WEB FEATURE (<name>)` (`git -C qemu-wasm grep "PMB887X-WEB FEATURE"` lists
them all). Each is off unless asked for, so a qemu without the page behaves
as upstream's:

| feature | fork files | hooks in upstream files | turned on by |
|---|---|---|---|
| relay: SMS, USSD and calls ([gsm-relay.md](web/gsm-relay.md)) | `hw/gsm/gsm-relay.c`; the relay server is the `platforms/web/gsmrelay/` submodule | `gsm-bts.c`/`.h` (a one-line hook at each channel, the `relay=` property's registration), `gsm-coding.c`/`.h` (TCH/F coding), `hw/gsm/meson.build`, `qapi/qom.json` (`relay`) | `-object gsm-bts,...,relay=<chardev>` |
| mic: the phone's microphone | `hw/arm/pmb887x/dsp/peripheral/afe-mic.c`, `dsp/afe-mic.h` | `afe.c` (the mic ADC's sample), `meson.build` | `PMB887X_MIC_FILE`, or the page's samples (`page_mic_put`: `wasm_mic_put` on wasm, `MIC` natively) |
| card assist: the firmware sees a card change ([sd-card.md](web/sd-card.md)) | `hw/arm/pmb887x/card-assist.c`/`.h` | `target/arm` (a one-shot PC hook: `cpu.h`, `helper-defs.h`, `translate.c`, `op_helper.c`), `hw/sd/core.c` + `sd.h` (a command observer), `qapi/qom.json` (the object type), `meson.build` | `-object pmb887x-card-assist,id=card` |
| deterministic clock: two runs match instruction for instruction, for lockstep ([performance.md](web/performance.md), Timing model) | none | `system/cpu-timers.c` + `include/system/cpu-timers.h` (a host clock only the vCPU moves, budgets that end on the cycle a timer is due), `accel/tcg/tcg-all.c` (the property), `accel/tcg/memory-timing.c` (the I-cache fetch model off) | `-accel tcg,vcpu-timers=on,vcpu-timers-deterministic=on` |
| page display: the page drives a native qemu ([native-ui.md](native/native-ui.md)) | `ui/page.c`/`.h`, `ui/page-ipc.c`, `ui/page-wasm.c`, `ui/page-fork.c`/`.h` (the card, relay, mic and `ms-state` hooks, only where `CONFIG_PMB887X` is) | `meson.build` + `ui/meson.build` (`CONFIG_PAGE_DISPLAY`), `qapi/ui.json` (the `page` display type), `audio/audio-mixeng-be.c` + `include/qemu/audio.h` (the global output mute), `hw/gsm/gsm-bts.c`/`.h`, `gsm-bts-gprs.c` and `gsm-relay.c` (gsm-bts's read-only `ms-state` and its updates) | `-display page,chardev=<id>` |

Ports, not features: code that only makes upstream's own devices run in the
browser is marked `PMB887X-WEB WASM PORT` (the memory card's block I/O and
inserted state off the vCPU thread in `hw/sd/sd.c`). A bug fix upstream
does not have yet is marked `PMB887X-WEB UPSTREAM FIX` (the char-socket
reconnect that aborted on a failed connect). The page drives the features
through the `wasm_*` exports of `ui/page-wasm.c` on wasm, and through
`ui/page-ipc.c`'s messages natively.

DSP: the Teak DSP is emulated low-level by upstream. The mask ROM and the
code the ARM downloads run through the DSP's own TCG front end
(`hw/arm/pmb887x/dsp/tcg.c`) on the wasm64 backend, synchronously on the
vCPU thread, from inside the ARM device access that needs them. That
nesting is why `tcg_qemu_tb_exec` on wasm64 is re-entrant (a call frame
per nesting depth, and interpreter records freed only once no run on the
thread is using them).

### Sound

`audio/wasmaudio.c` (`host_os == 'emscripten'` only) is a mixeng backend,
selected with `-audio wasm`. It writes S16 frames into a fixed ring in the
wasm heap. The heap is a `SharedArrayBuffer`, so
`site/engine/audio-worklet.js` reads the same bytes on the audio render
thread: nothing is copied per buffer, and the main thread is never on the
path. The page passes `out.frequency=<AudioContext.sampleRate>,out.channels=2`,
so the guest's mixer resamples the DSP's 8/16 kHz output straight to the
output device, and the worklet copies frames rather than interpolating them.

The sound comes from the real DSP firmware: upstream's DSP LLE
(`hw/arm/pmb887x/dsp/`) runs the Teak (mask ROM plus the code the ARM
downloads) through a TCG JIT (`dsp/tcg.c`) on the vCPU thread, in step with
the guest's virtual clock. Two host voices carry it: the AFE DAC ring
(PMB8876 boards: S75, EL71, C81, CX70, the LGs) and the I2S2 link to the
PASIC codec in the d1094xx PMIC (PMB8875 boards such as the SL65, whose
mask ROM renders melodies there).

Nothing back-pressures the guest. The DSP produces samples at the speed of
the guest's clock, which during a Siemens boot is about 0.25× real time in
the browser. These keep that from coming out as stutter:

- Upstream's PCM output (`hw/audio/pcm-out.c`, `SPEAKER_PREFILL_MS` in
  `hw/audio/speaker.c`) holds a voice back until 60 ms of samples are
  queued, then plays until the queue runs dry. A mid-stream underrun stays
  a gap and waits for the next 60 ms; it is not padded with silence.
- `wasmaudio.c` paces its writes on the host clock, so a guest running
  ahead of real time cannot fill the ring ahead of it (about 70 ms queued
  at steady state). It also publishes `streaming` in the ring header. That
  drops when the mixer disables the voice, which it does only after the
  last device stopped and its frames were written, so it marks the end of
  every sound.
- `audio-worklet.js` banks a cushion before playing and after every
  dropout. It starts at 80 ms. A dropout grows it to cover a 5 s sound
  rendered at the measured producer speed and stretched as far as the
  worklet stretches (at least doubling, at most 400 ms). The speed is
  measured only while a sound is in progress. When a sound ends, whatever
  it banked plays at once and the cushion goes back to 80 ms; a second of
  silence inside a stream does the same and skips the silent backlog.
- The worklet keeps the delay low inside a long stream such as game
  music. After every 2 s in which the producer kept up and nothing dropped
  out, the cushion halves, and the lowest the bank went above 80 ms is
  played out 10 % faster at the same pitch: the worklet splices out 4–20 ms
  stretches where the sound repeats itself, with a 12 ms crossfade
  (time-domain WSOLA, as WebRTC's NetEQ does). The delay never stays above
  500 ms: past it the bank is cut back to the cushion in one crossfaded
  jump.
- While the guest renders slower than real time (below 95 %), the sound
  slows down with it at the same pitch. It follows the producer's speed,
  smoothed over 250 ms and corrected by how far the bank is from the
  cushion. A phase vocoder does the slow-down: 2048-frame Hann windows
  (43–46 ms) every quarter window, with identity phase locking (Laroche
  and Dolson), so a note is held longer rather than repeated. Attacks go
  through at full speed, and entering and leaving it are sample-exact. It
  slows down to 0.15×, below the 0.25× the cushion is sized for, so the
  bank refills and pays back the attacks. Until a window and a hop
  (~55 ms) are banked, the same splices as above jump back instead of
  ahead, down to a quarter speed; below that the sound is choppy rather
  than late. The vocoder runs once on made-up input when the first ring is
  attached (30–40 ms on a desktop), so V8 has compiled it before a real
  stream needs it ([performance.md](web/performance.md), 2026-11-05 audio
  worklet phase vocoder). The ring header counts the frames skipped or
  replayed (`drainedMs`, `cutMs` and `stretchedMs` in
  `tools/bench/scenebench.mjs`).

Muting is not the same as having no audiodev: the backend keeps consuming
at the nominal rate when nobody listens, so a mute drops audio instead of
stalling the phone. `?sound=off` leaves the machine without an audiodev at
all. `lockstep-wasm.mjs` uses it, since the native leg it is compared with
has none; the benchmarks keep the sound on and measure it.

To check it, `tools/probes/audioprobe.mjs` plays the sound path
(`TOGGLE_AT=` exercises mute and unmute):

```sh
TESTFLASH=fullflashes/KE800-v11b.bin node tools/probes/audioprobe.mjs
```

A video capture records the sound too, also while the speaker is muted
(the mute then only closes the speaker's gain). `tools/checks/recprobe.mjs`
plays a MIDI on the SL65, records it with the page's button and checks the
file with ffprobe and ffmpeg (`--unmuted` for the other case).

Boot chimes in the browser (ring peak, matching a native `-audio wav`
capture): C81 23317, EL71 13059, SL65 6841, KE800 13262, KE970 8571. The
S75 v40 has no boot chime, only a short blip. A native capture is
`scripts/run-native.sh <fullflash> -audio wav,path=<file>`.

### Page (site/)

The page is one UI, drawn by the modules in `site/ui/` and mounted by
`site/app.js`; [ui.md](ui/ui.md) describes it (layouts, screens, the bridge
between the two, test hooks). `app.js` runs the emulator and has no UI of
its own: `index.html` holds only its nodes (the LCD canvas with the HUD and
the screen's tap zones, the keypad, the two side-key columns) and the live
region, and the UI places them in the phone body it draws. All the CSS is
`site/style.css`.

- Firmware: a preset or the user's own file. Presets come from the
  `fullflashes.js` inventory and live in Cache API storage; own files are
  picked or dropped, `.bin` plus an optional `.cfi-efa` for LG. The bytes
  are written into the emscripten MEMFS. What the next Start boots with is
  `bootSettings` (`site/features/settings.js`), which the UI fills from its SIM &
  network and Advanced screens: they become `PMB887X_*` env vars
  (`PMB887X_BOARD`, `_STARTUP`, `_FLASH0_OTP0/1` from IMEI/ESN), except the
  SIM: a virtual SIM is `-device gsm-sim,operator=…`, plugged into the
  board's empty `"iso7816-slot"` (a board without one runs with no SIM).
- Which phone a fullflash came from (`detectDevice()` in `fullflashes.js`):
  the filename first (`DEVICE_RULES`, whole tokens only: `CS75`, `VS75` or
  the hex in `fullflash_3fe71a` name no model), then the image itself, so a
  dump named `dump.bin` still selects its board:
  - `0x3C` `"CJKT"` — every pmb887x NOR dump, LG included
    (`bsp/boot/fakesign.py`). Separates "not a fullflash" from
    "a fullflash I can't identify".
  - Siemens phones are the library's business: `probeFullflash()` in
    pmb887x-emu's siemensfw (`src/siemens`), whose browser build the page
    loads through `site/features/siemensfw.js` (entry point `sr_probe` in
    `site-src/recalc/recalc_wasm.cpp`), reads the vendor/model records
    straight out of the image and derives the board name — the same code
    path the emulator itself takes when `--device` is not given, so what
    the page detects and what boots agree by construction. It checks the
    vendor at four fixed offsets (`0x8FC80`, `0x220`, `0x880`, `0xC80`) for
    both `SIEMENS` and `BENQ-SIEMENS`, with the model in the 16 bytes
    before it; the page hands it the head of the image (`PROBE_HEAD` =
    `0x90000`, covering the farthest record) and it never reads further.
    A model in `MODEL_VARIANTS` runs on the board the table gives it;
    otherwise its board name is used whenever boards.tar has that board
    (the page passes `detectDevice()` a `hasBoard` predicate, as does
    detect-check), and the filename rules over the model string are the
    last resort. A board without a display is refused with a note, as for
    a filename hit.
  - LG carries none of the Siemens structures, so the fallback is a JS
    scan: the model comes from the J2ME user agent (`LG-KE800 MIC/…`), over
    a bounded window. How far in the string sits is the phone's business —
    ~4.2 MiB on a KE800 dump, ~32.1 MiB on a KE970 one — so the window is
    40 MiB, read in 1 MiB slices and only for an image the library could
    not place. The page does not read the bootcore block itself: if the
    library cannot place the image, walking the boot area in JS would only
    re-guess what upstream decided not to read.
  - `MODEL_VARIANTS` maps a model onto the board that emulates it, and
    wins over a board of the model's own. Sourced, never guessed — a wrong
    row boots someone's phone as the wrong hardware, so a model that cannot
    be placed is left to the user.
    `C1F0`→EL71 is upstream's own (`pmb887x-emu/README.md`); `ELF1`/`ELC1`→EL71
    and `S66`→S65 come from ru.wikipedia (the S66 is the Americas-band S65, and
    the dump agrees: 32 MiB, `BC65`, the R65 family that holds S65; the bsp's
    own `siemens-s66` since 65e63e4 differs only in `HW_DET_BAND_SEL`, and
    the owner keeps S66 on the S65 board, the hardware being mostly the
    same); `C66`/`CT65`/`CV65`/`CO65`→C65 from the
    en.wikipedia C65 article ("known in North America as the Siemens C66"
    plus its carrier variants); `CX66`→CX65 from the en.wikipedia model list.
    Every bsp board with a model of its own and no row here has a
    `DEVICE_RULES` row (a unit test checks it; CF75 came with bsp
    88c945f). Every row but the upstream one says in the UI that it is
    substituting, because same-family is not the same board:
    the configs carry per-model `HW_DET_MOB_TYPE` strap bits (S65 `01100`,
    C65 `10010`) that firmware can read. Deliberately not mapped: `CL61A` is a
    different part from CL61 (flash `0x880D` vs `0x8819`), and `C70` has no
    source putting it on the same silicon as a board here.
- Own fullflash ▸ Siemens keys (`site/features/recalc.js`, `site/features/recalc-worker.js`):
  for a `siemens-*` device in own-file mode only — the presets are
  published already recalculated — the three ways pmb887x-emu reconciles a
  fullflash with the ESN it is handed. **Recalculate keys** (the default)
  rewrites the bootcore HASH/IMEI and the confidential EEPROM blocks in this
  run's copy for the IMEI/ESN set under Advanced; **Brute-force ESN** reads
  the identity out of the image and sweeps the 2^32 ESN space in
  `min(hardwareConcurrency, 8)` Web Workers (~25M candidates/s per core on
  the library's batched MD5; the progress is on Please wait, whose Cancel
  ends it; the answer is kept in `localStorage["siemens-esn-v1"]` keyed on
  IMEI + stored key and re-verified on every hit) and then boots the image
  untouched with its own IMEI/ESN; **Run as is** hands it over unchanged.
  The arithmetic is pmb887x-emu's siemensfw library compiled to wasm, not a
  reimplementation — see `site-src/recalc/recalc_wasm.cpp` for how the
  sweep is re-expressed over the library's batched MD5 without its
  std::thread pool.
- The engine is fetched in the background once the page is up: the wasm,
  and the small Siemens key module, downloaded and compiled ahead of time,
  so Start only instantiates it. The page shows nothing of it. A Start
  that beats the download waits on the same fetch (Please wait says
  "Downloading emulator", Cancel aborts it), and a prefetch that failed
  leaves the fetch to the boot. `tools/checks/engine-prefetch-web.mjs`
  covers the flow; `tools/bench/loadbench.mjs` measures the startup path.
- `window.__ui` mirrors the run state for the drivers in `tools/` (idle,
  downloading, recovering, booting until the phone first draws, running);
  [ui.md](ui/ui.md) lists it and the rest of the test hooks.
- The network state the UI draws (the status bar's signal and GPRS
  pictures, the Network and GPRS rows): `GprsNet` (`gprs-net.js`, no DOM)
  keeps the relay link's `state`, `reason`, `code`, `retryAt`,
  `frames`/`bytes` both ways and `ms`, the cell's bits from
  `_wasm_gsm_state()` (qemu: gsm-bts's read-only `ms-state`, read under the
  BQL in a bottom half), which it reads at most once a second from its
  existing 20 ms poll. It calls `onChange("state")` and `onChange("gsm")`
  on each change and `onChange("traffic")` when frames were counted, at
  most every 250 ms. `app.js` turns those into the UI's `net` event, lights
  the traffic arrows for 400 ms, and counts a redial down at 1 Hz;
  `gsm-badge.js` says what the state stands for. Nothing runs from the
  paint loop, the key path or audio. `#live-region` says "Registered on the
  network", "GPRS attached", "GPRS connected", "GPRS offline: …" or "GPRS
  refused: …", and "No network" when registration is lost, once per change.
  `window.__ui.gprs` gives tools the link `state`, the `badge` (what the
  state stands for), reason, close code, `retryIn` and the counts;
  `window.__ui.gsm` gives `{known, registered, gprsAttached, pdpActive}`.
- The page is one `100dvh` view that never scrolls. **`min-height` on
  `html, body` must stay 0.** A `min-height: 100vh` there beats the `height`
  we set, and Chrome for Android resolves `100vh` to the
  URL-bar-*retracted* height — so the page gets floored ~80px taller than
  the viewport it must fit in and the keypad's last row goes under the
  bottom edge. Headless cannot see it: there `100vh == innerHeight` and the
  floor is a no-op. Reproduce it in a headless phone context with
  `:where(body){min-height:947px}`. `viewport-fit=cover` is deliberately not
  set, so the viewport stops above the system bars.
- The phone body's geometry is computed, not left to CSS: `bodyGeom()`
  (`ui/running.js`) sizes the LCD, the keypad rows and the side-key
  columns for the layout and zoom, and hands them to the CSS as custom
  properties on the body (`--lw`/`--lh` the screen box, `--key-h`,
  `--pad-h`, `--pad-w`, `--tab-w`, `--side`, the paddings). The keypad is
  always seven key rows (`--pad-h` = `7 × --key-h + 36px`) whatever board
  is in it — the rows divide that height rather than setting it, so the
  screen box does not depend on which phone is selected. The panel's
  aspect ratio is board data: `B.panel()` reads it from the board config
  (its LCD0 size, or the size of the panel type it names), or from the
  guest's own framebuffer once it is running, which is then remembered for
  that board. `tools/checks/uidiff.mjs` compares two builds' keypad geometry
  normalised by the screen box.
- Custom boards (`site/features/customboards.js`): Device ▸ Custom .toml
  board config loads a board config from a file. It is kept in localStorage
  (`custom-boards`), listed under Saved boards at the top of Device, and
  written to `/boards/<id>.toml` next to the bundled configs at Start, so
  its `extends` resolves as a bsp board's does. The id is
  `<brand>-custom-<file name>`, the brand taken from what it extends,
  because the page tells Siemens from LG by the id (Siemens keys, the EFA
  sidecar); its keypad is that of the bundled phone it extends. The page
  refuses a file whose `extends` names anything but a bundled config
  (natively qemu would read the path from the run directory) or that has no
  LCD0; syntax is qemu's to judge, and its refusal names the file on the
  Phone stopped screen. Copy diagnostics carries the file.
- `boards.tar` unpacked into `/boards`; qemu args (`-display wasm
  -audio wasm,… -accel
  tcg,thread=multi,vcpu-timers=on,vcpu-timers-bank=30,vcpu-timers-idle-lead=2000,cross-page-links=on
  -machine pmb887x -drive if=pflash… -serial file:/serial.log -monitor
  none -parallel none [-device gsm-sim,…]`, every board alike; on a board
  with a radio the GSM option adds `-netdev hubport,id=net0,hubid=0
  -object gsm-bts,id=gsm0,netdev=net0` and `gsm-network=gsm0` on the
  machine, see
  [gsm-network.md](web/gsm-network.md); `?bank=`/`?idlelead=` set
  those two values, a `?qargs=` with its own `-accel` drops it). The
  native launcher uses the same drive/serial/env/SIM set and the same
  `-accel`.
- LCD canvas repaints from the staging buffer on `requestAnimationFrame`;
  every phone key is a `<button>` mapped to linux keycodes, plus
  physical-key mapping.
- The **Accessory** screen plugs things into the phone's system connector
  (qemu's `accessory-connector`, `IO_CONNECTOR` in the board config). It
  lists the board's profiles, read out of boards.tar like the panel size
  (`readAccessories()`), minus the `unplugged` one; a run boots with the
  board's `default` (the data cable on the Siemens boards; anything else
  plugged in at boot can leave the firmware in a sleep the model does not
  wake it from, see `bootAccessory()`), or with what was chosen for that
  board before (remembered per board for the page's life), passed as
  `-global accessory-connector.accessory=` when it is not the default.
  Disconnect plugs `unplugged`. Before a run it chooses what the phone
  starts with; while one runs it goes through `wasm_accessory_buf/plug`
  (on a dist without them the row is not shown during a run); a board
  without a connector has no Accessory row.
- Serial is a push, not a poll: `tapSerial()` wraps the MEMFS `stream_ops`
  of `/serial.log` in `preRun`, so every write the guest makes surfaces as
  a callback on the page (with pthreads, FS syscalls from the vCPU worker
  are proxied to the page's thread, which is why this works at all). The
  guest's thread is blocked inside that syscall, so the tap only copies
  the bytes — the log view's redraw and the EXIT scan run off a timeout. A
  build whose FS internals moved falls back to a 1 Hz read of the file.
- **Siemens EXIT**: a panicking firmware prints a crash dump on the trace
  USART, framed `FF FE <len> <len^1> <text>` per message — `>>EXIT<<` plus
  labelled fields on x75/x85, `EXIT: <code>` with the values as separate
  messages on x65. Receiving one ends the run: the page beeps, keeps the
  last frame the phone drew and requests the guest's shutdown; Phone
  stopped then shows that last screen with the parsed dump in a popup over
  it, kept (`window.__ui.exit`) until the next Start.
  `tools/checks/exitcheck.mjs` drives the whole path.
- URL params (see [diagnostics.md](web/diagnostics.md)): `?dist=<dir>`
  runs another build output (A/B snapshots), `?suite=` boots a bare-metal
  image headlessly (the UI then shows only its LCD and Stop),
  `?env=NAME=VAL` passes environment variables, `?bank=`/
  `?idlelead=`/`?trace=`/`?qargs=`/`?sound=off` override the boot recipe,
  `?debug=1`/`?tracebuf=1` route qemu's stderr, `?serialpoll=1` takes the
  serial fallback, `?lockstep=1` turns on the built-in guest-state fold.

#### The engine

`app.js` (with `mic.js`, `gprs-net.js` and `gsm-relay.js`) drives qemu
through an engine: an object with the members below. `site/engine/engine-wasm.js`
makes it of the emscripten Module: the `_wasm_*` exports, the heap and
MEMFS. `site/engine/engine-native.js` is the native qemu run by the desktop or
Android app, over [page-protocol.md](page-protocol.md)'s messages
([native-ui.md](native/native-ui.md), section 7). A member the engine cannot do is
not there (an export the dist lacks, a cap the binary lacks), and the UI
leaves out what needs it.

| | members |
|---|---|
| identity | `kind` (`"wasm"` or `"native"`); `module`, the emscripten Module (wasm) |
| the run | `quit()`; native: `kill()`, `settled()`, `readRunFile(path)` |
| counters | `vclock()`, `fbUpdates()`, `halts()`, `clockBanked()`; wasm: `insns()` |
| the screen | `fbTakeDirty()`, `fbWidth()`, `fbHeight()`, `fbStride()`, `fbPixels(words)` (XRGB8888) |
| keys | `sendKey(lnx, down)`, `sendKeyAfter(lnx, down, us)`, `keysQueued()`, `keyLastAt()` |
| accessory | `accessoryPlug(name)` |
| memory card | `cardWrites()`, `cardState()`, `cardDone()`, `cardEject()`, `cardInsert(path)`, `cardUnmount()`, `cardUnmountState()` |
| microphone | `micPut(samples)`: 8 kHz samples in an `Int16Array`; returns how many qemu kept, and an empty one drops its queue |
| the cell | `gsmState()`; wasm: `netAttach()`, `netPut(frame)`, `netTake()`; native: `netLocal` (the cell's IP side is qemu's own slirp) |
| the relay | wasm: `relayReady()`, `relayOpen(on)`, `relayPut(bytes)`, `relayTake()` |
| sound | wasm: `audioRing()` (the ring in the heap, for `audio-worklet.js`); native: `setMuted(on)`, `setRec(on)`, `setAudioSink(fn)`, `pageAudio` |
| files and environment | `writeFile(path, bytes, { own })`, `readFile(path, from)`, `exists(path)`, `size(path)`, `setEnv(name, value)`, `tapSerial(path, onBytes)` |

The command line is `boot()`'s, but for the options that name the engine's
own devices (`wasmOptions` in `engine-wasm.js`, `nativeOptions` in
`engine-native.js`): the display, the sound, the cell's IP side, the
relay's chardev and the serial port. The native engine leaves the display
and the sound to the app's bridge. `window.__emu` is the engine;
`window.__qemu` is the emscripten Module, on wasm only.

## Native (Linux) reference builds

The directories are `scripts/build-dirs.sh`'s, which `tools/lib/build-dirs.mjs`
mirrors for the node tools: under `build/`, or `$WEB_BUILD` when set, with
`QEMU_NATIVE_BUILD`, `QEMU_NATIVE_TCI_BUILD` and `TEST_PLUGINS_DIR` (the
test plugins, `test-plugins/`) for each one alone.

- `scripts/build-native.sh` → `build/qemu-ref-build/` (real TCG JIT,
  built from `qemu-wasm/` as it is checked out, uncommitted edits included —
  the very tree the wasm builds compile; the emscripten parts are inert)
  — much faster than wasm; used by the test suite, the lockstep
  reference leg and quick experiments. It writes `qemu-source.txt` next
  to the binary, and `tools/checks/lockstep-wasm.mjs` refuses a reference whose
  stamp is missing or differs from the dist's (`--no-ref-check` for a
  deliberate cross-version comparison, `--a-bin` for another build).
- `scripts/build-native-tci.sh` → `build/qemu-ref-tci-build/`, native
  TCI with plugins force-enabled (the lockstep b-side), from the same
  source.
- `scripts/run-native.sh` — launcher mirroring the web boot recipe's
  pflash/serial/env-var set, SIM device and `vcpu-timers` clock
  (`ACCEL_OPTS=vcpu-timers-deterministic=on` for two runs that match
  instruction for instruction; an extra arg's own `-accel` replaces the
  default, as the lockstep tools pass theirs).

## Correctness / testing ladder

**`scripts/gate.sh quick|keep|close` runs all of the gates below
concurrently** and prints one verdict table. A gate asks whether the
guest reaches a state, not how fast; the gates that wait for it by a
wall-clock deadline (bootcheck's `--secs`, the native suite's boot-init
and `--timeout`, ffboot's `MAX`, each job's time limit) set it far above
the time the state takes, so running them together does not change a
verdict, though an overloaded host can still fail one. Before its jobs
start it brings the native reference builds (`build-native.sh`, and
`build-native-tci.sh` when a job needs TCI) up to date with `qemu-wasm/`, and
rebuilds the test plugins (`build-plugins.sh`: `insncount.so` and
`lockstep.so` in `build/test-plugins/` or `TEST_PLUGINS_DIR`) when their sources or
qemu's plugin API are newer. The benchmarks at the bottom are *not* in it and must be run one at a time on
a quiet host.

| gate | what it proves | driver |
|---|---|---|
| unit tests | the page modules' pure logic (board configs, device rules, keyboards, OTP words, exit reports, browser names) | `node --test tests/unit/*.test.mjs` |
| native boot suite | s75/el71/c81/ke800/ke970 boot-init/progress/no-exit | `node tests/run.mjs` |
| custom boards | load, refuse, keep, boot (qemu's `Board:` line names the loaded file) and remove a board config from a file | `node tools/checks/customboard.mjs` |
| browser boot gate | s75/el71/ke800/ke970/cx70 boot on a wasm dist (progress in executed insns) | `node tools/checks/bootcheck.mjs` |
| early key | a key delivered before the machine exists does not kill the module | `node tools/checks/earlykey.mjs --board <b>` |
| guest op-suite | (value, NZCV) cases byte-identical across every backend built, the wasm64 page leg included | `scripts/run-tcg-isa.sh` |
| lockstep | whole-boot cross-backend value equality (regs + SRAM/SDRAM digests) against a native reference built from the dist's own source (`qemu-source.txt`); full 2.5e9-insn gate | `scripts/run-lockstep.sh`, `tools/checks/lockstep-wasm.mjs` |
| Firefox smoke | the module budget, by its effect: no page errors, and the guest is still executing after 120 s (`progress=ok`) | `BROWSER=firefox node tools/checks/ffboot.mjs` |
| page checks (`close` tier) | device detection, the LG EFA flow, the layout | `tools/checks/detect-check.mjs`, `tools/checks/efa-web.mjs`, `tools/checks/ui-acceptance.mjs` |

| benchmark | what it measures | driver |
|---|---|---|
| scenebench | EL71 scenarios: stopwatch redraw speed, music playback dropouts, idle host CPU; SL65 MIDI and video; S75 J2ME games (Bobby Carrot, Tower Bloxx) with sound | `tools/bench/scenebench.mjs` |
| free-run A/B | paired A/B on pinned cores with the guest clock running free (both dists built with `tools/perf/freerun.diff`) | `tools/perf/swab.sh` |
| boot A/B | paired boots of two dists, paced as on the page: burst wall time, stretched and silent audio, lag | `tools/perf/bootab.sh` (`tools/bench/bootbench.mjs`) |
| parbench | scenebench A/B with every run of every dist started at once | `tools/bench/parbench.sh` |
| tcgbench | per-phase backend bench on versatilepb, with the device-tax mirrors | `tools/bench/tcgbench.mjs` |

Method, cost model and history: [performance.md](web/performance.md).
