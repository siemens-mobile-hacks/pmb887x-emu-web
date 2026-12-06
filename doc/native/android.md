# The page and the native build on Android

Status (2026-11-29): built, and working on two phones; its speed is still to
measure (section 7). It extends
[native-ui.md](native-ui.md) (the page over a native qemu, built and working
on Linux) to Android, with the same UI, the same native engine
(`site/engine/engine-native.js`) and the same qemu: `-display page` on the qemu
branch `ui`, the `qemu-native/` submodule (native-ui.md, section 4), without
the fork's features. Decisions the owner has taken are in section 11.

| Part | State |
|---|---|
| qemu for Android (section 3) | `platforms/android/scripts/build-android-qemu.sh` builds arm64-v8a and x86_64. On Android 10's own bionic in this container (`platforms/android/scripts/android-bionic.sh`), both pass all 21 checks of `tools/platform/page-proto-check.mjs`, `PAUSE` and `END` included (arm64 under qemu-user). |
| The page (section 6) | `site/engine/native-link.js`, the worklet's feed mode, `pageAudio`, the `open()` and `save()` seams; unit tests. No-ops on the web and on desktop. |
| The app (section 5) | `platforms/android/` (Gradle, Kotlin) and `platforms/android/scripts/build-android.sh` build the debug and release APKs of both ABIs; the JVM tests pass, `Bridge.kt` on the test vectors `platforms/desktop/bridge.mjs` is tested against. |
| On a phone (section 7) | On a Motorola One 5G Ace (Android 11, 2026-11-29) `tools/platform/android-smoke.mjs` passes all 26 checks, the R8 release build's included, and `page-proto-check --adb` its 21; GPRS works end to end. The Pixel 8 Pro runs it with sound. With qemu on the fast cores the app runs stopwatch and towerblox 1.4x as fast as the page in Chrome, and bobby in real time (x0.807 in Chrome). |

## 1. Why

**The page already runs on Android, in Chrome, on the wasm engine, and that
is its slowest place.** Android's V8 bounds-checks every wasm memory access
(no trap handler on Android, [performance.md](../web/performance.md) § Goal), and
the work is one thread. Measured with the paced scenes ([performance.md](../web/performance.md), "On
a phone"):

| Phone | towerblox | stopwatch | bobby |
|---|---|---|---|
| Motorola One 5G Ace (Snapdragon 750G) | x0.29–0.34 | x0.40–0.45 | x0.64–0.76 |
| Pixel 8 Pro (Tensor G3) | x0.81 idle, x0.46–0.60 hot | x0.75–0.88 | x0.93 |

The target is real time with smooth sound on the Pixel. A native qemu has
neither the bounds checks nor the wasm layer: TCG writes arm64 code directly.
The page stays the UI, so there is still one UI for the web, the desktop and
Android.

**The app is the native build only.** The APK carries no wasm engine
(`qemu-system-arm.wasm`/`.js`) and never falls back to one; its engine is
the native qemu, as on desktop. The wasm engine could not run in it anyway:
an Android WebView cannot be cross-origin isolated, so it has no
SharedArrayBuffer (`site/app.js:3752` says so to WebView users). The native
engine needs no isolation. The page's one other wasm module,
`siemens-recalc.wasm` (device detection and Siemens keys, independent of
qemu), stays: it is part of the UI, as on desktop.

## 2. The proposal in brief

1. **An Android app in this repo (`platforms/android/`, next to `platforms/desktop/`).** One
   Activity with the system WebView. The page comes from the APK at
   `https://appassets.androidplatform.net/` (androidx.webkit's
   `WebViewAssetLoader`).
2. **A Kotlin host in place of Electron's main process.** `Bridge.kt` ports
   `platforms/desktop/bridge.mjs`: the same boot recipe allowlist, run directory,
   spawn, exit code and file pieces.
3. **The same qemu, cross-built with the NDK** for arm64-v8a and x86_64. It
   ships in the APK as `libqemu-system-arm.so` and is executed from the app's
   native library directory.
4. **The page plays the sound.** qemu runs with `-audio none` and streams its
   mix (`REC_AUDIO`, already built for recordings). The page's audio worklet
   plays it, fed over a port instead of a SharedArrayBuffer, with the
   stretching the web uses.
5. **A run pauses while the app is off screen** (a new `PAUSE` message), as
   Chrome freezes a background tab.

```
 System WebView                    the app (Kotlin)               qemu-system-arm (native JIT)
┌──────────────────────┐ WebMessage ┌────────────────────┐ Unix   ┌──────────────────────────┐
│ site/ui/* (the UI)   │   Port     │ Bridge.kt          │ socket │ -display page            │
│ site/app.js          │◀──────────▶│  argv/env, checked │◀──────▶│   ui/page.c, page-ipc.c  │
│ engine-native.js     │            │  run directory     │        │ -audio none              │
│ audio-worklet.js ─▶ speakers      │  spawn, exit, PAUSE│        │   REC_AUDIO: the mix     │
└──────────────────────┘            └────────────────────┘        └──────────────────────────┘
```

| | Desktop ([native-ui.md](native-ui.md)) | Android |
|---|---|---|
| Shell | Electron | the system WebView through androidx.webkit 1.18.0; a WebView without the features the app checks (ArrayBuffer messages among them) gets a message to update it |
| The page's origin | `app://localhost`, with COOP/COEP | `https://appassets.androidplatform.net`, no isolation headers |
| Page ↔ host | a `MessagePort` (structured clone) | a `WebMessagePort` (strings and ArrayBuffers only), plus a codec |
| Host | `platforms/desktop/bridge.mjs` (Node) | `Bridge.kt`, checked against the same test vectors |
| qemu | built per platform by upstream's CMake and Docker | NDK cross-build, executed from `nativeLibraryDir` |
| Sound | qemu's backend (pa, dsound, coreaudio); `MUTE` | `-audio none`; the page plays `REC_AUDIO` |
| Downloads | `<a download>`, Electron's save dialog | `pmbNative.save()`, Android's "create document" picker |
| Window hidden | the run goes on | `PAUSE` |
| Size | about 100 MB per package | about 7 MB per APK and ABI (section 8) |

**What carries over unchanged:**
- the native engine (`site/engine/engine-native.js`), the page protocol
  ([page-protocol.md](../page-protocol.md)) and the caps-driven removal of rows
  (native-ui.md § 8);
- the phone layout and touch handling (`pointer: coarse` paths,
  `site/style.css:302`), and system Back through the page's history;
- the presets: the list (`presets.json`) comes from emu.siepatch.dev, the
  files (`/fullflashes/`) from emu-cdn.siepatch.dev and then
  emu.siepatch.dev, whose nginx sends
  `Access-Control-Allow-Origin: *` for those only, exposes `Content-Range`
  and answers the preflight a resumed download's `Range` can need (ui.md,
  Phone emulator); when it does not answer, the files come uncompressed
  from git.siepatch.dev;
- device detection and Siemens keys (`siemens-recalc.wasm`, single-threaded,
  needs no isolation);
- GPRS through slirp inside qemu, and no relay, as on desktop.

**SolidJS:** nothing in `site/ui/*` learns about Android. The page's changes
are at the engine and `app.js` seams (section 6), and the UI keeps reading
plain values from `B.s`.

## 3. qemu for Android

**The build.** `platforms/android/scripts/build-android-qemu.sh`, a sibling of
`build-native.sh`, writes `$WEB_BUILD/android-qemu/<abi>/libqemu-system-arm.so`:
- **Toolchain:** the Android NDK r30, pinned by URL and SHA-256 and fetched
  without `sdkmanager` (`platforms/android/scripts/android-sdk.sh`), as
  `scripts/setup-android-emu.sh` fetches its packages.
- **Targets:** `aarch64-linux-android` and `x86_64-linux-android` at API 29,
  the minimum (section 8), through a meson cross file. From 29 on the NDK
  makes ELF TLS instead of emulated TLS, and its `crtbegin_dynamic.o` aligns
  the TLS segment to the 64 bytes arm64 bionic wants (section 7, Speed).
- **Dependencies, built from source as static libraries:** glib 2.90.2 (its
  libffi, pcre2 and zlib from glib's own subprojects), pixman 0.46.4 and
  libslirp 4.9.7, each pinned by SHA-256. qemu links them through
  `pkg-config --static`; libc and libm stay the system's (qemu's
  `prefer_static` would link bionic statically too).
- **Configure:** `--target-list=arm-softmmu --enable-slirp`, as
  `build-native.sh`, plus `--without-default-features`, no audio drivers and
  no GTK or SDL. `-display page` is the only display.
- **Linking:** `-Wl,-z,max-page-size=16384`, so the binary loads on devices
  with 16 KB pages. Google Play would require it, and Android 15+ devices can
  run with 16 KB pages.
- **PGO and ThinLTO** (`PGO=1`, the default). An instrumented x86_64 build
  boots the page's six presets (CX70, EL71, SL65, S75, KE800, KE970) on
  Android 10's bionic on the build host (`platforms/android/scripts/android-bionic.sh
  --wrap`, `scripts/pgo-train.sh`, `tools/build/pgo-train.mjs`), each until its
  guest clock (the `STATUS` record's) reaches 40 s: every preset's boot to
  its idle home screen and 15 s or more there. A preset that takes over
  300 s of wall time for it fails the build. Guest time, not wall time, so
  that a loaded host trains on the same span as a quiet one (section 7). It
  runs qemu as the app does: `-display page`, the page's `-accel`, `-audio
  none` with `REC` on, a credit per frame. The desktop build trains the same
  way ([native-ui.md](native-ui.md) section 10). Both ABIs are built with
  the merged profile: arm64's hot files take it as x86_64's do (`cputlb.c`
  27 of x86_64's 31 profiled functions, `memory.c` 45 of 46, `cpu-exec.c`
  and `qemu-timer.c` all), the TCG backend being what differs. The profile
  is kept until qemu's tree, the scripts or the tool change; a training
  costs about 6 minutes of the build and needs node, debugfs, patchelf and
  the presets (470 MB, pinned by SHA-256, in `$WEB_BUILD/pgo-flashes`).
  `PGO=0` builds without it, in `build/android-deps/<abi>/qemu-build-nopgo`
  rather than `qemu-build`, so that the two kinds of build do not rebuild
  each other. Speed: section 7.
- **Result:** 29.5 MB stripped per ABI (30.6 MB without PGO), 5.9 MB
  gzipped (arm64); its `NEEDED` are `libc.so`, `libm.so` and `libdl.so`, its
  interpreter `/system/bin/linker64`.

**Only 64-bit.** qemu removed 32-bit hosts in 11.0
(`qemu-native/docs/about/removed-features.rst:575`), and `ui` is at 11.0.92. So
there is no armeabi-v7a. x86_64 covers Chromebooks and the SDK's emulator
images.

**The bionic fixes.** Termux builds qemu-system-arm for Android (its
`qemu-system-arm-headless` package), and its patch set was the reference.
Most of it is for older NDKs or for qemu-user; at API 28 and 29 with NDK r30 this
build needs four things:

| Fix | Where | Why |
|---|---|---|
| No POSIX shared memory | qemu `meson.build`, `util/oslib-posix.c` (`ui`) | Bionic has no `shm_open` and no librt. `qemu_shm_alloc()` fails with `ENOSYS` there; only a shared-RAM backend uses it. |
| Heap pointer tags off | qemu `system/vl.c`, `system/android-heap-tags.c` (`ui`) | Android 11+ tags arm64 heap pointers; Termux's qemu turns that off first thing (its patch 0016), and so does this one. Untested here: Android 10 and qemu-user have no tagging. |
| setjmp without bionic's checks | `platforms/android/scripts/patches/setjmp-aarch64/` (AOSP's, from Termux), arm64 only | Bionic's `longjmp` checks a cookie and a checksum, which qemu's coroutines trip over: without `ucontext`, they switch stacks with `sigaltstack` and `longjmp`. |
| libslirp's DNS | `platforms/android/scripts/patches/libslirp-resolv-conf.patch` | libslirp reads the DNS servers from `/etc/resolv.conf` (`src/slirp.c`), which Android does not have. On Android it reads the file `SLIRP_RESOLV_CONF` names; the app writes it per run from the active network's `LinkProperties`. |

Every syscall feature meson picks at API 29 (`signalfd4`, `eventfd2`,
`epoll`, `timerfd`, `getrandom`) has a bionic wrapper, so the app seccomp
filter allows it; `statx` and `memfd_create` are not used.

**The JIT.** Android lets apps map executable memory: emulators with JITs
ship on it. If a device refuses, qemu's `-accel tcg,split-wx=on`
(double-mapped code buffer) is the fallback. The spike checks this in an
app's SELinux domain, not just from `adb shell`, which runs in a different
one.

**Two protocol additions**, both in `ui/page-ipc.c` (the upstreamable
core, not `page-fork.c`), in [page-protocol.md](../page-protocol.md) and checked
by `tools/platform/page-proto-check.mjs`:

| Message | Payload | Cap | What it does |
|---|---|---|---|
| `PAUSE` (0x8b, host → qemu) | `u8 on` | `PAUSE` 0x400 | `vm_stop(RUN_STATE_PAUSED)` / `vm_start()`, as QMP `stop`/`cont`. The vCPUs and the guest clock stop together, so the phone sees no jump in time on return. A `SIGSTOP`ped qemu would come back to a clock that ran on. With vcpu-timers this needs the stopped vCPU to keep the clock where it stopped (qemu 47afbc2b85): before, a guest behind real time went on from the next timer, up to 3.2 ms a pause that the DSP and the TPU saw and the ARM never ran (review round 2, R2-01). page-proto-check stalls qemu first so the guest is behind, and reads the clock late in the pause. |
| `REC_AUDIO` flags (0x05) | the reserved `u16` after `channels` becomes flags. Bit 0, `END`: the output voice stopped. It is sent as a message with no frames. | `REC_AUDIO` | The payload had 0 there, so the change is compatible. `END` comes from the capture's `AUD_CNOTIFY_DISABLE` (`ipc_rec_notify`), which qemu sends where it disables the output voice, next to the backend's `enable_out(hw, false)` (`audio/audio-mixeng-be.c:993-1005`). That is what drops the wasm ring's `streaming` word (`wasm_enable_out()` in `qemu-wasm/audio/wasmaudio.c`). So the worklet can tell the end of a sound from a late producer. On the S75, `END` follows the power-on jingle's last frame. |

A qemu without `PAUSE` keeps running when the app is hidden. Every Android
build is this fork's, so the app always has it.

## 4. Sound: the page plays it

**qemu runs with `-audio none`**, and the page turns `REC` on as its
engine starts (`attachFeed`, through `engine-native.js`, which sends it
once the link is up).
- **The pacing is right.** The null backend and the audio timer run on
  `QEMU_CLOCK_VIRTUAL` (`audio/noaudio.c:52`,
  `audio/audio-mixeng-be.c:610, 1476, 1746`), so the mix arrives in guest
  time, as the wasm ring is filled.
- **The tap already works without a backend:** `tools/platform/page-proto-check.mjs`
  checks `REC_AUDIO` on a run with `-audio none`.

**The worklet gets a second producer.** `site/engine/audio-worklet.js` reads a ring
in the SharedArrayBuffer heap: a header of int32 words (cursors, `active`,
`streaming`, stats), then int16 frames. In feed mode (`{ type: "feed" }`):
- the worklet allocates the same layout in its own plain buffer, as large as
  qemu's wasm ring (`Atomics` works on unshared integer arrays too), and
  takes the stream's format at once;
- each `{ type: "pcm" }` message appends frames at the write cursor; `END`
  clears `streaming`; a new format, or a backlog past the ring (a suspended
  context), starts the consumer again from the newest frames;
- the render code (cushion, drain, cut, stretch, vocoder) runs unchanged.

The native engine (`onAudio`) forwards each `REC_AUDIO` payload to the
node's port by transfer. The page's main thread is nearly idle during a run
(0.02 cores, [performance.md](../web/performance.md) § Goal), so the hop costs little. If underruns
show up anyway, the host can give the worklet a `WebMessagePort` of its own,
and `REC_AUDIO` then bypasses the main thread.

**What follows from it:**
- **Sound is the web's.** The page has an AudioContext for a native run when
  the host says `pageAudio`, and the time stretching covers a phone that
  cannot keep up.
- **Mute** is the worklet's `active` word, as on wasm (`setRingActive`,
  `site/app.js:2597`, posts it in feed mode), so no `MUTE` is needed.
- **Recordings keep their sound** through `recSound`
  (`createMediaStreamDestination`, `site/app.js:2630`), as on the web.
- **The desktop gets the same mode for its recordings** (native-ui.md § 12,
  item 4): while a recording runs, a feed node wired only to `recSound`, with
  `REC` on; qemu still plays through pa, dsound or coreaudio.
- **Latency:** one hop more than the web (socket → Kotlin → `WebMessagePort`
  → main thread → worklet), plus Android's audio output latency. The spike
  measures it.
- **The mic** works as on desktop: `getUserMedia` →
  `WebChromeClient.onPermissionRequest` → the `RECORD_AUDIO` runtime
  permission → `MIC`.

## 5. The app

**The WebView:**
- **Serving.** `WebViewAssetLoader` serves the page from the APK's assets on
  an https origin, a secure context, so the Cache API (the preset cache),
  IndexedDB and `getUserMedia` work. No COOP/COEP headers: the WebView
  cannot isolate, and the native engine does not need it.
- **Navigation.** Navigation stays on that origin, and links out open in
  the system browser (`shouldOverrideUrlLoading`, as Electron's
  `setWindowOpenHandler` does).
- **Back.** System Back first asks the page (`pmbNative.back()`), which
  closes what has no history entry: a popup that opened without a tap,
  such as the error after the file picker, or an open dropdown. Otherwise
  it goes to the WebView's history. The page pushes an entry per screen and
  popup, so Back acts like the soft key. A page that does not answer within
  400 ms, a hung one, counts as having closed nothing.
- **File picker.** `onShowFileChooser` opens Android's document picker with
  `*/*`. The page's `accept` lists only extensions (`.bin,.cfi-efa`,
  `site/ui/prestart.js:122`), which have no MIME type, and a strict filter
  would grey the fullflashes out.
- **Permissions:** the mic for the app's origin only; `INTERNET` for the
  presets and slirp; `VIBRATE` for the key tick (`navigator.vibrate`),
  which the WebView drops without it.
- **The screen** stays on while a run lasts (`FLAG_KEEP_SCREEN_ON`).
- **Fullscreen.** `requestFullscreen` becomes immersive mode
  (`onShowCustomView`), so the page's Fullscreen control
  (`site/ui/running.js:485`) works.
- **Debug builds** enable WebView debugging, for the smoke tool, and let a
  `?qargs=`/`?env=` experiment through, as `PMB_DEV=1` does on desktop.
- **Back** (`OnBackInvokedCallback` from Android 13): out of fullscreen,
  then what the page closes itself, then the page's history, then the app
  goes to the background with its run kept (paused) rather than ending it.
- **Edge to edge** (enforced from Android 15): the page is inset from the
  system bars, the cutout and the keyboard.

All of it is `platforms/android/app/src/main/java/.../MainActivity.kt`.

**`pmbNative` is injected at document start**
(`WebViewCompat.addDocumentStartJavaScript`, for the app's origin only):
`platforms/android/app/src/main/assets/host/pmb-native.js`, over a `pmbHost` object
(`addWebMessageListener`, the same origin only).
- `caps()` → `{ version, caps, link: "webmessage", pageAudio: true, host:
  "this device", shell: "android" }`. The host's name replaces the GPRS
  row's "this computer" (`site/ui/running.js:237`); `pmb-native.js` adds
  `shell`, which the UI's words for the app go by (section 6).
- `open()` → a promise of a `MessagePort`. The host creates the channel
  (`createWebMessageChannel`), keeps one end and posts the other to the
  window (`postWebMessage`, tagged `pmbPort:<id>`); `site/engine/native-link.js`
  makes it the port `engine-native.js` expects.
- `save(blob, name)` → the host asks where to save (`ACTION_CREATE_DOCUMENT`)
  first, so a cancel costs nothing, then takes the bytes in 4 MiB pieces. It
  resolves to the name the file was saved under (the picker can rename it),
  which the page says in a popup, or false for a cancel. A
  save that fails half way deletes its file. It asks for the type the
  name's extension maps to, else `application/octet-stream`: the provider
  appends its type's extension to a name that does not match it.
- `onAway(fn)`, `away(on)`: leaving the screen and coming back (below).
- `onBack(fn)`, `back()`: `MainActivity.back()` asks the page first, by
  `evaluateJavascript`; `true` means the page closed something itself.

**The host,** a port of `platforms/desktop/bridge.mjs` and `main.mjs`:
- **`Bridge.kt`:** the framing (`frame`, `Deframer`), `runPath()` and
  `nativeArgs()`, the allowlist of `bridge.mjs`. No Android imports, so the
  JVM tests run it as it is.
- **`Host.kt`:** the probe, which reads the binary's `HELLO` once per
  install of the app (keyed by `lastUpdateTime`) and caches it; run
  directories; each run's `resolv.conf` and `TMPDIR`; the page's asset
  handler.
- **`Session.kt`:** a run directory right under the app's `no_backup` dir
  (not the cache, which Clear cache or a low-storage trim would empty under
  a running qemu; the socket path must fit 108 bytes) and a Unix socket in
  it. qemu serves the
  socket (`server=on,wait=on`) and the app connects: a socket file in the
  app's private directory is reachable by its own uid only, where an
  abstract socket the app listened on would be reachable by any app. It
  delivers stdout and stderr lines and the exit code, and passes files in
  8 MiB pieces both ways, two in flight at a time: `Link.kt` answers each
  piece the page puts with `took`, and posts the next piece back only once
  the main thread has passed one on. The app's heap limit is 192 MiB on
  the Motorola, and a 512 MiB card arriving unpaced ran it out.
- **`Link.kt`:** one page port, one run, as `main.mjs`'s `wire()`; the
  page's messages in order on a worker thread, and a file read back during
  the run (Export, Save card) on a thread of its own, so keys, frame
  credits and `PAUSE` don't wait for it.
- **Kill** is `kill9()` (Session.kt): a `SIGKILL` to the pid, then
  `destroyForcibly()`. On Android `destroyForcibly()` alone is `destroy()`,
  a `SIGTERM`, which a stopped qemu never takes and a stuck main loop never
  acts on: Force stop left a hung qemu running. It closes qemu's output
  under its reader: the readers take that as their end, since an exception
  that ends a thread ends an Android app. A kill never waits: the page
  posts it ahead of the pieces still to go, `Link.kt` applies it on the
  main thread as well as in order (its worker may be blocked writing to a
  hung qemu), and the socket write holds a lock of its own, not the one
  `kill()` takes. Run directories left over by
  an app the system killed are removed at the next start. A page reload ends
  its runs, as a closed port does on desktop. A save picker answered after
  its page went (a reload, a renderer that died) deletes the empty document
  it made, and keeps an existing one the user chose to overwrite. One save
  picker at a time: a second save while one is up is refused, and the page
  says so, as it says any save that failed.

**Executing qemu.** Apps targeting API 29 or later may not `execve` files in
their data directory, but their native library directory is executable. So
qemu ships as `jniLibs/<abi>/libqemu-system-arm.so`, extracted at install
(`useLegacyPackaging = true`), and runs with `ProcessBuilder`.

**The fast cores.** On big.LITTLE phones the scheduler leaves qemu's vCPU
thread, one busy thread, partly on the little cores. On the Motorola (six
A55 at `cpu_capacity` 452, two A77 at 1024) a stopwatch run spent a fifth
of its seconds on cores 0–5 (section 7).
- **The wrapper.** The host starts qemu under `/system/bin/taskset <mask>`,
  which execs it, so the pid stays qemu's. The mask holds every core whose
  `cpu_capacity` is above the lowest present (`fastCores` in `Bridge.kt`),
  or whose `cpuinfo_max_freq` is, where no capacity reads.
- **When it does nothing.** qemu starts as it is where every core is
  alike, nothing reads or there is no taskset.
- **Read once and logged.** The mask is read once per app process and
  logged (tag `pmb887x`: `qemu's cores: c0 (452 452 452 452 452 452 1024
  1024)`). The app (`untrusted_app`) can read those files
  (`sysfs_devices_system_cpu`). The affinity is the same after Home and
  back.
- **A debug switch for A/B runs,** read at each Start:
  `adb shell run-as io.github.siemens_mobile_hacks.pmb887x sh -c 'echo off
  > files/cpu-mask'` starts qemu as it is, a hex mask replaces the computed
  one, and removing the file goes back. A release build has no `run-as`.

**One allowlist, two implementations, one set of vectors.**
- The allowlist for the command line the page builds for a native run
  (`boot()` with `engine-native.js`'s `nativeOptions`) exists in JS and in
  Kotlin. Both put the host's display and sound first.
- `tests/fixtures/native-args.json` holds that command line, the caps and
  the expected output (or refusal) for 24 cases and 15 run paths, written
  by `tools/dev/gen-native-args.mjs` from `bridge.mjs` and read through.
- `tests/unit/native-args-vectors.test.mjs` and the JVM tests
  (`platforms/android/app/src/test/.../BridgeTest.kt`) both run it, so the two cannot
  drift.

**Leaving the screen.**
- `onStop` sends `PAUSE` to each running session, then has the page let
  go of its sound and the mic (`pmbNative.away(true)`: app.js suspends its
  `AudioContext` and stops the mic), and once that has run calls
  `WebView.onPause()` and `pauseTimers()`. That is the freeze Chrome applies
  to a background tab, so the page's stall check (`trackStall`) sees no
  frozen clock. With its timers stopped the page runs no event, not even
  `visibilitychange`, hence the call first.
- `onStart` does the reverse, in reverse order: the page's sound and a mic
  that was on resume, and the HUD's lag starts over, so the time away does
  not count as lag.
- The page's Pause (beside Stop) asks the shell with `{ t: "pause", on }`.
  `Link.kt` holds qemu while the app is off screen or the user paused, and
  sends `PAUSE` for the two together, so `onStart` does not resume a run
  the user paused, and Resume while away does not run it either. The
  page's own hidden-tab pause is for the wasm engine only and never runs
  here.
- A configuration change (rotation, font size) never recreates the
  activity, which would end the runs. An overlay switched on `android` (a
  theme's) still does on Android 11: the Motorola relaunched the activity
  with `assetsPaths` in `configChanges` too (smoke `overlay`, opt-in, review
  round 3). `assetsPaths` stays for Android 12 and later, which report an
  overlay change as that configuration change; not tested there.
- A paused qemu uses no CPU. That matters because Android 12+ treats an
  app's child processes as "phantom" processes: it kills them past a
  device-wide limit of 32, and for heavy CPU use while the app is in the
  background.
- There is no foreground service. If the system kills the app in the
  background, the run is lost, as a discarded Chrome tab is.

## 6. The page: what changes

Each change is a no-op on the web and on desktop.

| Where | Change |
|---|---|
| `site/engine/native-link.js` (new) | The codec between `engine-native.js`'s object messages and a `WebMessagePort`, which carries only strings and ArrayBuffers. An ArrayBuffer alone is a `q` message (the hot path: frames, `STATUS`, keys, sound; no JSON). A string is a JSON object, and one with a binary field (`put`, `piece`) names it in `bin`; its bytes are the ArrayBuffer that follows (one port keeps order). |
| `engine-native.js` `openPort` | With `link: "webmessage"`, the port is `native-link.js`'s wrapper around what `nativeHost.open()` resolves to. Electron's preload instead posts a `MessagePort` to the window, which the `e.source` check expects. |
| `engine-native.js` | `REC` (`setRec`, sent again after `HELLO`) and `REC_AUDIO` to an audio sink (`setAudioSink`, `onAudio`). With `pageAudio`, the page mutes, so `setMuted` (qemu's `MUTE`) is left out. |
| `app.js` audio | `attachFeed` makes the feed node: with `pageAudio` at `attachAudio`, wired to the speaker; on desktop only while a recording runs, wired to `recSound` alone. `startRun` makes the AudioContext and `soundSupported` is true with `pageAudio`. |
| `site/engine/audio-worklet.js` | The feed mode (section 4). |
| `downloadBlob` (`site/app.js:2228`) | `pmbNative.save(blob, name)` when the host has it. A WebView's `DownloadListener` gets a `blob:` URL it cannot fetch. Export, the serial log, screenshots and recordings all go through this one function. |
| `site/ui/running.js:237` | The GPRS row names the host as the shell does (`B.s.hostName`): "this device" on Android, "this computer" on desktop. |
| `site/ui/words.js` | The UI's words where the web's are false in the app: "on this device", "Cached in this app", "Restart the app.", Android's settings for a refused mic (`B.s.shell`). Help ▸ Calls and SMS is left out with no relay. |
| the folder card | Nothing on the page. WebView 157 has `showDirectoryPicker` with no picker behind it (every call rejects at once with an `AbortError`), so `pmb-native.js` removes it at document start, and `folderApi` (`site/app.js:3996`) drops folder sync. A host version on Android's tree picker is later work. |

**Big files stay as on the web.** The page holds the user's files in memory,
as it does in Chrome on Android today. A 2 GiB card image will hit a WebView
renderer's memory limit just as it hits Chrome's. Later, the host could take
the picked file's `content://` URI and copy it itself (Android's
`webUtils.getPathForFile`).

## 7. Testing

- **Unit (Node), in place:**
  - `tests/unit/native-link.test.mjs`: the codec's round trips and order;
  - `tests/unit/audio-worklet-feed.test.mjs`: the worklet's feed mode, its
    `process()` driven in Node: the first frame plays first, mute banks
    nothing, a short sound with `END` plays out whole, a backlog past the
    ring starts from the newest frames;
  - `tests/unit/native-args-vectors.test.mjs`: the shared vectors through
    `bridge.mjs`.
- **Unit (JVM, Gradle), in place:** `platforms/android/scripts/build-android.sh test`: the
  same vectors, `runPath`, the framing and the deframer through `Bridge.kt`,
  and the type a save asks for (`saveType`).
- **qemu on Android's bionic, in this container, in place:**
  `platforms/android/scripts/android-bionic.sh` takes Android 10's linker and libraries from
  its system images (API 29, the minimum: the `system` dynamic partition and
  its flattened runtime APEX, where bionic lives) and writes a wrapper per ABI:
  x86_64 runs with its interpreter pointed at that linker, arm64 under
  qemu-aarch64. `tools/platform/page-proto-check.mjs --qemu
  build/android-bionic/<abi>/qemu` then runs all of its checks on bionic's
  libc, linker, setjmp and the coroutines. It is not a phone: no app
  SELinux domain, no seccomp filter, no pointer tagging, and the kernel is
  the host's.
- **qemu on the phone:** `tools/platform/page-proto-check.mjs --adb [--device S]`
  pushes the build for the phone's ABI and the board files to
  `/data/local/tmp/pmb-proto` (the shell user may run binaries there),
  starts qemu over `adb shell` with TCP chardevs (`server=on`) that the
  tool reaches through the adb server, runs every check but `--mute`, and
  removes the directory. In the shell's domain, not the app's: the app is
  `tools/platform/android-smoke.mjs`'s.
- **The app:** `tools/platform/android-smoke.mjs [--device S] [--apk FILE] [--only
  a,b]` (`--list` names the checks; [diagnostics.md](../web/diagnostics.md) has
  the summary). It drives the page in the app's WebView over its DevTools
  socket, tunnelled through the adb server (`tools/lib/adb.mjs`, so neither
  a forward nor the 9229 relay is needed), and taps Android's own dialogs
  from uiautomator dumps. A file reaches the page's file input from the
  app's files directory (`DOM.setFileInputFiles`, pushed there with
  `run-as`): Playwright sends no file over 50 MB to a remote browser.
  Checks that need a debuggable build are skipped on a release build,
  which gets `release`, by taps alone.
- **The device:** a real phone over adb. The container's arm64 Android
  emulator is about 80 times too slow for this
  ([android-emulator.md](../web/android-emulator.md)); an x86_64 one with KVM is
  not (below, "Testing without the phone"). The container reaches the
  phone through the host's adb server: on the host, `socat
  TCP-LISTEN:5037,bind=172.17.0.1,reuseaddr,fork TCP:127.0.0.1:5037` (the
  docker0 address only, not the LAN), and in the container
  `ADB_SERVER_SOCKET=tcp:172.17.0.1:5037`. Tools that tunnel through it
  need nothing else; for a hand-made `adb forward tcp:9229 …` the host
  relays 9229 the same way, one phone at a time.
- **Phone etiquette:** the tools change only the app (install, `pm clear`,
  its permission) and what they put in `/sdcard/Download`, and leave the
  app force-stopped: a run left going drains a phone that charges at about
  1 % in 6 minutes over USB with the screen on.

### Testing without the phone

`scripts/gate.sh apps` runs `android-smoke.mjs` on the first device it
finds, in this order:

1. **The phone**, when `adb devices` through the host's relay
   (`ADB_SERVER_SOCKET=tcp:172.17.0.1:5037`) lists one. The gate
   force-stops the app afterwards, so the phone charges, also when the
   run is cut short.
2. **An x86_64 emulator**, when `/dev/kvm` is read- and writable:
   Android 15 (API 35) with Google APIs, headless, KVM-accelerated,
   SwiftShader as its GPU, running the x86_64 APK. Unlike the arm64
   emulator of [android-emulator.md](../web/android-emulator.md), it is not
   translated, so it runs at the host's speed. It has no audio devices
   (`-no-audio`), so the gate leaves out the *mic* check (`--skip mic`) and
   notes that under the table. The gate stops the emulator however the job
   ends.
3. **Otherwise the step is skipped**, shown as a yellow SKIP under the
   verdict table. A skip never fails the gate.

Every adb call the gate makes has a 5 s timeout, so a missing device never
hangs it. The emulator by hand:

```
platforms/android/scripts/android-avd.sh setup    # the emulator, the image (about 2 GB) and the AVD
platforms/android/scripts/android-avd.sh start    # boots it and prints its serial, emulator-5580
node tools/platform/android-smoke.mjs --device emulator-5580 \
  --apk build/android-apk/pmb887x-<version>-x86_64-debug.apk
platforms/android/scripts/android-avd.sh stop     # the emulator, its helpers and the adb server
```

The emulator uses this host's own adb server, not the relay, so these
commands run without `ADB_SERVER_SOCKET`. In the container it needs KVM:
start the container with `--device /dev/kvm`. Without it, `start` exits
with an error saying so.

### The tests

By area; *smoke* names an `android-smoke.mjs` check. Results on the
Motorola One 5G Ace (Snapdragon 750G, Android 11, WebView 157), debug
APK unless noted, 2026-11-29, battery 11–23 %, in short batches.

| Area | Test | How | Result |
|---|---|---|---|
| Install | `adb install -r` over the app keeps its data | smoke `install` (a marker file through `run-as`) | pass |
| | The release (R8) APK, signed with the debug key (`apksigner`, `~/.android/debug.keystore`), over the debug one, then the core checks | smoke `install,release` with `--apk` | pass: starts in 412–945 ms, Start runs qemu, the page plays (an AAudio player of the app's uid, `dumpsys audio`), Home pauses it (1 tick in 4 s), a force-stop leaves no qemu |
| Launch | The page at its origin, the caps probe (its cached answer deleted first, so the app runs it), no run or probe directory left | smoke `launch` | pass: cold start 594–899 ms, caps 0x77f, `pageAudio` |
| | A WebView without the features the app checks gets the update message | needs an un-updated Android 10 WebView | not run |
| Presets | Cancel mid-download | smoke `preset` | pass: at 1.7 of 32 MiB, nothing cached, no qemu |
| | A download with its progress, then the cache | smoke `preset` (the box's text sampled every 250 ms) | pass: CX70, 25 steps of "Downloading CX70v56 x of 32 MiB" over 7 s, then 0.3 s of "reading fullflash" |
| | A second Start from the cache, in a new app process | smoke `preset` | pass: first frame 0.7 s after Start, no repo request |
| | The first Start after `pm clear` (the Pixel's EL71 report) | a probe sampling `__ui.state`, `emuState`, the progress step, `dlLoaded` and the Please wait text every 250 ms, with the repo requests from DevTools' network events | Motorola: "Downloading EL71v41 x of 64 MiB" for all 24 s of the download, then "Booting" for 1.6 s (0.8 s reading the cache back, 0.3 s to qemu's first frame); from the cache "Booting" lasts 0.55 s. No download runs under "Booting". Pixel: not connected in this session |
| Own fullflash | Own fullflash… through Android's picker | smoke `picker` | pass: detected `siemens-s75`, first frame 1.2 s after Start |
| | An LG fullflash with its `.cfi-efa`, both in one pick | smoke `lg` (a long press, then the second file) | pass: KE800, `lg-ke800` with its EFA, boots |
| | A Firmware EXIT report (`BROKEN)S66_no_recalc.bin`, as `tools/checks/exitcheck.mjs`: the S65 board, keys as they are) | smoke `exit` | pass: EXIT 0002:0EF6 on the screen 5 s after Start |
| Boards | Presets to a lit LCD | smoke `boards` (`--boards`) | pass: EL71, SL65, S75v40, KE970 and CX70 (x0.70–1.11 in the 3 s after the first frame), and the own S75 and KE800 above |
| LCD and keys | The LCD, the guest clock, timed keys, the serial tap, the UI by the caps | smoke `run` | pass: last edge 301–319 guest ms after sending |
| | Taps on the page's keypad (`input tap` at the key's place on the screen) | smoke `keypad` | pass: 2 edges per tap, the LCD changes |
| | Typing (`input text abc`) | smoke `keypad` | pass: 12 key edges in 4.2 s (1, 2 and 3 taps of 2, each after the multi-tap pause) |
| Sound | qemu's mix reaches the worklet and plays; `END` | smoke `sound` | pass: 87 `REC_AUDIO` messages (1.84 s), 1 `END`, a 48 kHz context running |
| | The Sound switch | smoke `sound` | pass: the worklet's active word; qemu's `MUTE` unused |
| | Latency | smoke `sound` (the context's latencies, the ring's cushion) | the page's share: 160 ms of cushion, 42.7 ms base and 104 ms output latency, about 0.3 s from `REC_AUDIO` to the speaker; by ear or a loopback: not run |
| | No glitch after pause and resume | smoke `pause` (the jingle, paused half way) | pass: 27 messages before, 132 after, `END`, the ring empty after (no backlog), 2 underruns; by ear: not run |
| Captures | A recording with sound, a screenshot, Export ▸ Flash, the serial log, each through Android's save dialog | smoke `capture` (the file found by its name, pulled, ffmpeg) | pass after a fix (below): MP4 with audio at -35 dB, a 132x176 PNG, the whole 64 MiB flash, the log under its own name; a save whose page reloaded under the picker leaves no file (review round 2) |
| Mic | Android's prompt denied, then allowed | smoke `mic` (`pm revoke`, then the prompt's buttons) | pass: `NotAllowedError` on deny; 71 `MIC` messages in 3 s once allowed. While the mic is on, WebView's WebRTC puts the phone in communication mode with the speaker forced; the mode is normal again when the app stops |
| Card | A card image on the EL71 | smoke `card` (a 16 MiB FAT16 image) | pass: in, 18 writes by the phone 3 s after its first frame |
| | A 512 MiB card image | smoke `card --card-mib 512` (made in the app's files, deleted after) | pass after a fix (the pieces paced both ways, `took`): in, 42 writes 3 s after the first frame, all 536870912 bytes back in the page, the app the same process. Before it the main thread ran out of its 192 MiB heap and the page was gone |
| | The folder card | a probe calling `showDirectoryPicker()` on a real click | fixed (below): no longer offered |
| Accessory | Plugging one | smoke `accessory` | pass: data cable to USB cable and back |
| Network | The cell, and the run's DNS servers | smoke `gsm` | pass: the EL71 registers by guest 9 s; `resolv.conf` has the phone's servers |
| | The DNS servers following the network | smoke `dns` (opt-in: Wi-Fi off at Start, then on) | pass: none at Start, the network's two once Wi-Fi was back |
| | GPRS end to end | smoke `gprs`: `tools/checks/gprscheck.mjs`'s S75 walk; the page served here, reached through `adb reverse` from slirp's 10.0.2.2 | pass: registered 17 s after Start, `GET /` from `SIE-S75/40 UP.Browser/7.1.0.e.20` at 136 s |
| | A public URL | | not run: a native run shows the page no traffic, and the WAP browser opens no HTTPS site of today |
| Lifecycle | Home | smoke `pause` (qemu's CPU every 250 ms) | pass: idle 1.4 s after the key, 0 ticks in 4 s; running 0.36 s after `am start`; the guest moved 2.58 s while qemu ran 2.9 s |
| | Recents | smoke `pause` | pass: idle 0.8 s after, back in 0.37 s |
| | Back | smoke `back` | pass: the page's history, then the app leaves with the run kept |
| | Screen off and lock | seen while the phone sat locked: the activity stops, as on Home | unlocking needs the owner: not run |
| | Rotation | smoke `rotate` (`user_rotation`, put back) | pass: 917x384, the same qemu, the page kept |
| | Fullscreen | smoke `fullscreen` | pass: 891 to 915 px high, Back leaves it |
| | Reload | smoke `reload` | pass: no qemu, no run directory |
| | Force-stop | smoke `forcestop` | pass: no qemu; the next start removes the run directory |
| | `am send-trim-memory` (`RUNNING_CRITICAL` in front, `COMPLETE` behind) | smoke `trim` | pass: the run goes on |
| | A font size change while away (a configuration change the activity takes itself) | smoke `settings` (`font_scale` changed and put back) | pass: the same qemu and app, the page running; with the old `configChanges` the activity was recreated and the run ended |
| | Killed by the system in the background (`am kill`) | smoke `killed` | pass: no qemu; the next start removes the run directory |
| | The renderer gone | smoke `crash` (DevTools `Page.crash`) | pass: the same app process, a new page, the run ended |
| qemu | The protocol on the phone | `page-proto-check --adb` | pass: 21 of 21 in 31 s (battery 11 %) |
| Speed | The "On a phone" method of [performance.md](../web/performance.md), the app against Chrome | scenebench attached to the app (`SCENEBENCH_PAGE`) and to Chrome 158, alternating | the app ahead: stopwatch 1.42x, towerblox 1.40x, bobby real time against x0.807 (below) |
| Not possible here | An x86_64 phone, an Android 10 phone, a store install | | not run |

**Fixed on the way** (`eace485`):
- **The folder card.** WebView 157 has `showDirectoryPicker`, so the UI
  offered the folder card, but every call rejects at once with an
  `AbortError` and no picker shows. `pmb-native.js` now removes it at
  document start, so the UI offers no folder card.
- **Save names.** The serial log, a `text/plain` blob named
  `…-serial.log`, was saved as `…-serial.log.txt`: Android 11 has no type
  for `.log`, and the provider appends the requested type's extension. The
  host now asks for the type the name's extension maps to, else
  `application/octet-stream`, and the name is kept.

Earlier, on the Pixel 8 Pro, the first build closed at once: the caps
probe's stdout reader died on the stream `destroyForcibly()` closed, and an
exception that ends a thread ends an Android app. Both readers now take a
closed stream as their end; the second build runs, with sound.

### Speed

**The method** is [performance.md](../web/performance.md)'s "On a phone" one.
- **The scenes:** towerblox, stopwatch and bobby, the app against the page
  in Chrome on the same phone, in alternating runs.
- **The phone state.** The battery level does not change the Motorola's
  speed: battery saver, the thermal status and the big cores'
  `scaling_max_freq` do. So the battery level, `settings get global
  low_power`, the thermal status and cpu6's `scaling_max_freq` are read
  before and after each run. A batch stops when any of the last three
  changes.
- **The vCPU's core** is read from `/proc/<qemu>/task/<tid>/stat` (field
  39). The thread is named `CPU 0/TCG`, with a space, so the fields are
  counted after the `)`.
- **The app's side.** scenebench takes the app's own page, with the app
  started and its WebView's DevTools tunnelled:
  - `node tools/perf/adbtun.mjs listen 9223
    localabstract:webview_devtools_remote_$(adb shell pidof
    io.github.siemens_mobile_hacks.pmb887x)`
  - then `SCENEBENCH_CDP=http://127.0.0.1:9223
    SCENEBENCH_PAGE=https://appassets.androidplatform.net/ node
    tools/bench/scenebench.mjs stopwatch app --runs 1 --measure 30 --keyscale 3
    --flash <EL71v41lg91.bin>`.

By hand, before section 5's fast cores: the CX70 ran at x0.24–0.41 on the
Motorola, its vCPU thread 91 % busy on the Cortex-A55 cores (0–5, 1.8 GHz,
capacity 452) while the A77s (6–7, 2.2 GHz, capacity 1024) idled at their
lowest clock; top-app's schedtune boost is 0 there, and the big cores are
neither parked (`core_ctl` off) nor capped.

**The fast cores** (section 5), measured with the wrapper off and on in
alternate runs, 2026-11-29 23:00–23:43. The phone state, read before and
after every run:
- battery 24–28 %, charging;
- battery saver off, thermal status 0;
- cpu6's `scaling_max_freq` at its full 2208 MHz throughout;
- the vCPU thread's core sampled every second.

Results:
- **Stopwatch.** The app with scenebench attached (30 s measured,
  `--keyscale 3`). Off: x0.879 and x0.858. On: x0.888 and x0.910, so +3.5 %
  on the means, at 62 fps both ways.
  - Off, the vCPU thread was on cores 0–5 in 25 of 125 samples, and on 6–7
    in the rest.
  - On, it was on 6–7 in all 125, with `Cpus_allowed_list` 6-7.
- **The KE970 boot** (LG) falls behind real time. Off: x0.645 and x0.639.
  On: x0.679 and x0.677, so +5.6 %. These are 2+2 runs over the 15 s from
  the guest clock's start, with qemu 97–98 % of a core.
  - The once-a-second samples put the vCPU thread on 6–7 in both modes. So
    the gain comes from something they do not see: qemu's other threads,
    now on the big cores too, or moves between samples (not measured).
- **The EL71 and CX70 boots** keep real time either way, so they show no
  gain and no loss. These are 2+2 runs over the same 15 s, with the vCPU
  84–88 % busy.
  - EL71: off x0.999 and x0.998, on x0.998 and x0.997.
  - CX70: off x0.996 and x0.999, on x0.996 and x0.997.

The wrapper is on by default.

**PGO** (section 3), measured with a base and a PGO APK installed in
alternate runs, both with the fast cores, 2026-11-30. The profile came from
the same six phones' boots on other dumps of their firmware; the build now
trains on the presets themselves. The phone state, read before and after
every run: battery 26–28 % and charging, battery saver off, thermal status
0, cpu6 at 2208 MHz; the vCPU thread on 6–7 in every run.
- **Stopwatch:** x0.914 and x0.915, with PGO x0.970 and x0.970: +6.1 %.
- **The KE970 boot** (LG): x0.654 and x0.673, with PGO x0.760 and x0.757:
  +14 %.
- **The EL71 boot** keeps real time either way: qemu took 0.85–0.86 of a
  core, with PGO 0.80–0.81 (−6 %).

On the build host, the x86_64 build on bionic, under a load of 11–25 from
other builds, the vCPU thread's CPU per guest second fell to 0.80x (paired
median of five rounds) on a C81 boot, which the profile never saw, and to
0.83x on the KE800's. ThinLTO without the profile changed nothing there.

The build as the script now makes it (qemu `9be6615d90`, trained on the
presets) passes `page-proto-check` on Android 10's bionic (API 29, ELF TLS), 21 of 21 on both
ABIs, and on the Motorola every check of `tools/platform/android-smoke.mjs`
(2026-11-30).

**The app against Chrome**, measured 2026-11-29 23:43 to 2026-11-30 00:23.
- **The two sides.**
  - The app: the debug build, fast cores on, with scenebench attached
    through `SCENEBENCH_PAGE`.
  - Chrome 158: the page with the wasm dist, as [performance.md](../web/performance.md)'s "On a
    phone" runs it.
- **The runs.** 30 s measured, `--keyscale 3`, alternating runs.
- **The phone state,** read before and after every run: battery 28–30 %
  and charging, battery saver off, thermal status 0, cpu6 at 2208 MHz.
- **The vCPU** was on cores 6–7 in every sample of the app's runs.

| Scene | The app | Chrome | The app's lead |
|---|---|---|---|
| stopwatch (EL71) | x0.915, x0.910, at 62 fps | x0.635, x0.652, at 40 fps | 1.42x |
| towerblox (S75) | x0.548, at 59 fps | x0.391, at 24 fps | 1.40x |
| bobby (S75) | x1.00 (real time), at 26 fps | x0.807, at 23.5 fps | 1.24x or more |

Chrome is one run per scene for towerblox and bobby, against Chrome's
two-run spread of 2.7 % on stopwatch.

**Where the time goes**, profiled 2026-11-30 01:00–04:30 on the Motorola
with the landed PGO build (qemu `9be6615d90`) and the fast cores.
- **How.** `simpleperf record --app <pkg> -p <qemu pid>` (cycles at 2 kHz
  for 15–25 s; `--call-graph fp`; `-e sched:sched_switch`), reported on the
  host against the unstripped binary. Every thread of the app, of qemu and
  of the WebView's renderer (which simpleperf cannot attach to) from
  `/proc/<pid>/task/*/{stat,schedstat,status,sched}`.
- **The phone state,** read before and after every run: battery 35–43 %
  and charging, battery saver off, thermal status 0, cpu6 at 2208 MHz; the
  battery at 29–33 °C.
- **The vCPU thread** is 96–98 % busy on a big core and waits 0.2–0.9 % in
  the run queue. Its cycles:

| | stopwatch | towerblox | KE970 boot |
|---|---|---|---|
| generated code | 72 % | 71 % | 37–44 % |
| qemu's C | 25 % | 25 % | 50–57 % |
| the TB lookup (`helper_lookup_tb_ptr_link`, `_ptr`) | 10.5 % | 7.4 % | 9.5–10.3 % |
| emulated TLS (`__emutls_get_address`, `pthread_getspecific`) | 2.5 % | 1.1 % | 2.3–2.9 % |
| mutexes, outline atomics | 2.9 % | 1.6 % | 1.7 % |
| the DSP | 0.1 % | 7.6 % | 9.2 % |
| translation | – | 0.2 % | 9.5 % |
| `tlb_reset_dirty` | 0.2 % | 0.2 % | 4.3–5.8 % |

- **The TB lookup waits on memory:** most of its samples sit on three
  loads, the jump-cache entry, the TB it names and, on a miss, the qht
  bucket. Counters in a PGO=0 build, on stopwatch:
  - 3.6 M linked jumps a second, 78 % of them taken inline;
  - of the 0.78 M a second that call the helper, 35 % go into a TB with a
    memory-timing class, which a link may not cache (the fetch charge),
    and the rest change their target (returns);
  - 16 % of all lookups miss the 4096-entry jump cache and go to the qht.
- **`tlb_reset_dirty`** on the KE970 boot is code protection:
  `tb_link_page` walks the whole TLB for every new code page, 270 times a
  second. The scenes translate little and do not pay it.
- **The vCPU sleeps** 1.6 % of its time on towerblox, in 165 waits a second
  (`sched:sched_switch`): 90 % of them on a mutex, two thirds on the BQL in
  `tcg_vcpu_timers_next_budget` while the main loop holds it, 2–3 % in
  `helper_cpsr_write_eret`. BQL contention costs it at most that 1.6 %.
  qemu's `lcd-ram-writer` polls every millisecond while the guest draws:
  860 wakeups a second, 1.8 % of a core.
- **The app side at 60 fps** takes 1.4 cores: the WebView's GPU thread
  41–43 % (in the app's process), the renderer's main thread 26–32 %, the
  app's main thread 16–18 % (a debug build: CheckJNI), the compositor 11 %,
  HWUI's RenderThread 10 %. Cores 6 and 7 are about 80 % busy with it.

**The frame path**, A/B'd inside single towerblox runs (behind real time):
the page's paint loop swapped for a variant every 10–12 s, two windows
each. These runs had a flaw found later (below, "The readback"): scenebench
read the page's canvas back, so the page painted off the GPU, as no user's
page does, and the gains below are measured against that slower path.
- **Painting nothing** makes the guest 15 % faster: x0.768 against x0.667.
  With no frames over the link at all, x0.797 against x0.629. The vCPU's
  CPU time stays at 96–98 % either way: painting costs it speed per cycle,
  not time on its core.
- **The canvas hidden** but painted as before gains as much as not painting
  (x0.761): the cost is the WebView compositing a changed canvas, not the
  page's loop or `putImageData`.
- **Cheaper uploads help little:** `willReadFrequently` x0.674,
  `bitmaprenderer` x0.672, WebGL `texSubImage2D` x0.725, 0.674, 0.709 and
  0.695. Painting every other display frame (30 fps): x0.706.
- **A desynchronized canvas** (`desynchronized: true, alpha: false`, which
  the WebView grants) gains 6.5 %: x0.719, 0.733 and 0.705 against 0.648,
  0.691 and 0.685 in the same run; the app's threads at 52–56 % of a core
  instead of 84–92 %, the renderer's at 30–32 % instead of 47–51 %. Not in
  the page yet: unproven are the picture on screen (tearing), recording
  through `captureStream`, and which of the two attributes pays.
- **While the page paints, the vCPU moves** between cores 6 and 7 about 20
  times a second; 5–8 times when it does not. Holding qemu on core 7 alone
  (`files/cpu-mask` 80) loses more than that: x0.622 and x0.638 against
  x0.666 and x0.669, the vCPU at 94 % of a core, sharing it with qemu's
  other threads.
- **Unchanged frames:** 38–54 % of the frames towerblox sends are identical
  to the one before (none on stopwatch). The page now skips them
  (`startPainting`): in alternate runs x0.671 and x0.686 against x0.659 and
  x0.660 (+2.9 %), the app's threads at 58 % of a core instead of 88 %, the
  renderer's at 36 % instead of 49 %.

**The readback** (2026-11-30). scenebench checks the LCD with
`getImageData`, and it used to read the page's own canvas. Chromium takes a
2D canvas off the GPU after a few readbacks and keeps it there, so every
run with scenebench attached painted on the CPU path. The page reads its
canvas only for a screenshot (`toBlob`). scenebench now reads the LCD
through a canvas of its own (`drawImage`, then `getImageData`). Again in
single towerblox runs, 12 s windows, with a fresh plain canvas as the
control (the same paint loop on a new `<canvas>`), the phone at 74–75 %,
saver off, thermal 0, cpu6 at 2208 MHz, 27–28.5 °C:

| Variant | Before the fix | After it |
|---|---|---|
| the page's canvas as it is | x0.667, 0.723 | x0.713, 0.745, 0.707 |
| a fresh plain canvas (control) | x0.722, 0.713 | x0.742, 0.753 |
| `desynchronized: true, alpha: false` | x0.737, 0.723 | x0.748, 0.729, 0.745 |
| `alpha: false` alone | x0.736, 0.702 | x0.748, 0.730, 0.748 |
| `desynchronized` alone | x0.736, 0.738 | |
| painting every other display frame (30 fps) | x0.708, 0.711 | x0.732, 0.741, 0.755 |

- **A desynchronized canvas** gains nothing over the control: x0.741 on the
  means against 0.748. It takes 4–5 points of a core off the renderer, not
  speed. Dropped, and `alpha: false` with it; the 6.5 % above was the
  readback.
- **A 30 fps cap behind real time** reads x0.743 against the control's
  0.748, and halves the frames a player sees. Dropped.
- The page's own canvas reads 2–3 % under the fresh one on the means, but
  its three windows (the run's 1st, 10th and 11th) spread from x0.707 to
  0.745 by themselves, so this is within a window's noise.

**qemu builds**, A/B'd as whole APKs in alternate runs with the same page,
2026-11-30 01:30–04:15, the phone state as above: stopwatch measured for
30 s, and the KE970 boot's first 15 s from its first guest clock. Stopwatch
is near real time and no build moves it (x0.960–0.972 in every run), so
the boot decides. It spreads ±4 % run to run.

| Build, on the landed PGO and ThinLTO build | The KE970 boot | Verdict |
|---|---|---|
| as landed | x0.783, 0.731, 0.786, 0.796, 0.746, 0.789, 0.784: mean 0.774 | |
| ELF TLS: `-fno-emulated-tls`, TLS aligned to 64 | x0.817, 0.825 | +6 %: in the build at API 29 |
| a 65536-entry jump cache, the wasm build's hash | x0.745, 0.756 | dropped |
| the jump cache and the eret change | x0.810, 0.794 | |
| `cpsr_write_eret` without the BQL around empty hook lists | x0.794, 0.714 | no gain shown |

- **ELF TLS** takes `__emutls_get_address` (2.3–2.9 % of the vCPU) out of
  every `current_cpu` and TCG-context access. At API 29 the NDK builds it
  by default, and API 29's `crtbegin_dynamic.o` gives the 64-byte TLS
  alignment bionic wants; at 28 it needs both by hand, and Android 9's
  linker crashes on it. So the app's minSdk is 29 since 2026-11-30 and
  `platforms/android/scripts/build-android-qemu.sh` builds at API 29. That build (qemu
  `81bf353aaa`, which differs from `9be6615d90` in comments, profile
  retrained), A/B'd at 04:28–04:40 against the same APK with the landed
  API-28 qemu, battery 45–46 %: the KE970 boot x0.790 and 0.860 against
  0.791 and 0.772 (+5.5 %). The APK passes `page-proto-check` on Android
  10's bionic, 21 of 21 on both ABIs, and `tools/platform/android-smoke.mjs` on the
  Motorola: 47 of 47 in its second run; in the first, `back` found the run
  idle on return (and `trim` timed out after it), then passed three times
  alone, with this qemu and with the landed one.
- **The 16-bit jump cache** cuts its misses on stopwatch from 169 k to
  3.5 k a second (PGO=0 counters), but its 1 MiB table costs more in cache
  misses than the qht lookups it saves.
- **The eret change** is the wasm build's: no BQL pair around the el-change
  hooks when both lists are empty, as on the ARM926. It is 2.3 % of the
  vCPU on stopwatch, inclusive, which runs at real time; the boot shows no
  gain within its noise.
- **`-mtune=cortex-a76`** (+0.5 % size; the phone's big cores are A77s,
  which LLVM schedules as A76s), against a baseline built the same way,
  2026-11-30, 2 + 2 runs: the KE970 boot x0.813 and 0.811 against 0.809 and
  0.812, stopwatch x0.978 and 0.980 against 0.975 and 0.979. +0.2 %:
  dropped.
- **`tlb_reset_dirty` on boots** (2026-11-30). The full walk now skips the
  MMU modes that have had no entry since their last flush, as the
  ram-watch path beside it already did. On the host's native build, a
  KE970 boot calls it 4000 times in its first 15 guest seconds, and the
  skip cuts the entries walked from 59.5 M to 38.4 M (35 %): the modes in
  use have grown their TLBs, and those are walked as before. Paired on the
  host, both orders, three pairs each: −0.3 % and −1.6 % of the vCPU's CPU
  on the KE970 boot, −0.8 % and −1.7 % on the EL71's, se 1.0–3.7. About
  1 %, within the noise; not landed. What would pay is not walking at all:
  a code page's protection could drop only the entries that map that page
  (a reverse map, or the page's own few TLB indices); upstream's design,
  and a large change.
- **`lcd-ram-writer`'s 1 ms poll** (`hw/lcd/lcd.c`, the wasm port's fast
  path, 1.8 % of a core, off the vCPU thread). Waking on the guest's
  writes, as upstream does per 4 KiB, wakes more often while the guest
  draws, and writing the pixels on the vCPU thread puts the work where the
  time is short. Kept as it is.
- **The TB lookup** (7–10 % of the vCPU): no small fix. 35 % of the helper
  calls go to a TB with a memory-timing class, which a link may not cache
  because `tcg_memory_timing_fetch` charges the fetch on entry. Emitting
  that charge inline in the TB would let links cache those TBs too: a
  change to upstream's memory-timing code, for the owner to decide. A
  2-way jump cache is the other lever; the 16-bit one above lost.

**Before the review rounds against after them** (2026-11-30 15:33–17:00).
Before: main `a0da587`, qemu `81bf353aaa`, bsp `502d8d7`; now: main
`da56a2c`, qemu `577339fc5c`, bsp `e0a5937`. Each side's APK was built by
its own scripts in a worktree of its own, PGO=1, the profile trained on
this host for each. Whole APKs in alternate runs (stopwatch and towerblox
30 s measured, `--keyscale 3`; the KE970 boot's first 15 s from its first
guest clock). The phone at 72–75 %, on USB, saver off, thermal 0, cpu6 at
2208 MHz, 28.5–29.2 °C; the vCPU on 6–7 in every run.

| Scene | Before | Now | Now against before |
|---|---|---|---|
| stopwatch | x0.976, 0.977 | x0.971, 0.976 | −0.3 % |
| towerblox | x0.736, 0.727, 0.740 | x0.733, 0.712, 0.730 | −1.3 % (pairs −0.4, −2.1, −1.4) |
| the KE970 boot | x0.842, 0.879, 0.843, 0.814, 0.810, 0.880: 0.845 | x0.815, 0.835, 0.808, 0.791, 0.790, 0.833, 0.816: 0.813 | −3.8 % |
| the KE970 boot, PGO=0 both | x0.730, 0.749 | x0.756, 0.711 | −0.8 % |
| the KE970 boot, now with `build/`'s profile | | x0.828, 0.842 | −1.1 % |

- **The code is not slower:** without a profile the two read the same
  (and qemu just before the smh merge, `24456b8d36`, x0.785 and 0.721).
  Two profiles of the same tree, trained hours apart, differ by 3 % on the
  KE970 boot: the one trained here for this check, and the one in
  `build/android-deps/pgo` that the 14:42 APK carries.
- **Why a profile varies:** the training (now `tools/build/pgo-train.mjs`) ran each preset
  for 40 s of wall time on a paced guest, so a busy host (this one runs
  other agents' builds) got less of each boot into the profile. It now
  stops each preset at 40 s of guest time (below).

**Training by guest time** (2026-11-30). The same instrumented x86_64 build
on bionic, trained twice by the old rule, 40 s of wall time a preset:
- **On a quiet host** (load 2–4) every preset reached 39.6–39.9 guest
  seconds, at real time. Each boot is idle by guest 25 s: the vCPU's CPU per
  guest second falls under 0.1 by 10–15 s on the EL71 and SL65, 15–20 s on
  the S75 and KE970, 25 s on the CX70 and KE800. 40 s of guest time is that
  span plus 15 s or more on the home screen.
- **Under a parallel build** (`ninja -j32` of qemu, again and again; load
  17 rising to 55) the guest fell behind: the CX70 got 38.0 guest seconds,
  the EL71 38.8, the SL65 39.4, the S75 39.9, the KE970 37.5 and the KE800
  10.6, a quarter of its boot. The two profiles overlap by 91.9 % of their
  edge counts (`llvm-profdata overlap`), and the loaded one holds 15 % fewer.

Each preset now runs until its `STATUS` clock reaches 40 s, and one that
needs over 300 s of wall time for it fails the build. Two trainings of
one instrumented build by the new rule, the build's own at load 13–20
and one under the parallel build at load 35–73, where the KE800 took 63 s
of wall time and the KE970 50 s for their 40 guest seconds: every preset
got its 40 s, and the profiles overlap by 94.5 % of their edge counts, the
loaded one 6.5 % lighter (91.9 % and 15 % by the old rule, against a
quieter base). What remains is the guest itself: one that fell behind
skips its idle time to catch up (x8–x22 for a few guest seconds after the
boot), so a loaded boot runs some paths less.

The A/B of the new profile's APK on the Motorola is still to run: the
phone was not connected (the host's adb server listed no device).
- The preset download (section 5) took 162 s and more on this Wi-Fi on the
  first starts after an install; the window opens at the first guest
  clock, so it does not count.

The web and desktop gates are unchanged: `gate.sh keep` and `close`,
`tools/checks/ui-acceptance.mjs`, `tools/platform/desktop-smoke.mjs`, and a web A/B for
every page change that touches the audio path.

## 8. Packaging

**Signed APKs on releases**, one per ABI (arm64-v8a, x86_64). Updates are
manual: a new APK installs over the old one. That needs the same application
id and the same key forever, or users must uninstall first.

| What | Plan |
|---|---|
| Build | `platforms/android/scripts/build-android.sh [qemu\|site\|apk\|release\|test]`: the qemu cross-build, the page staged, then Gradle 9.9.3 (fetched by URL and SHA-256, no wrapper jar in the repo) with the Android Gradle plugin 9.5.3 and its built-in Kotlin, androidx.webkit 1.18.0. JDK 17 or newer. The SDK platform 37 and build-tools 37.0.0 come from `platforms/android/scripts/android-sdk.sh`, by URL and SHA-256. APKs land in `$WEB_BUILD/android-apk/`. |
| Versions | minSdk 29 (Android 10), since 2026-11-30: qemu's ELF TLS needs bionic's from 29 on (section 7, Speed); before, 28, where bionic's `iconv`, which glib needs, begins. Older phones can use the web page in Chrome. targetSdk 37. `PMB_VERSION`/`PMB_VERSION_CODE` set the version; by default the repository's `VERSION` X.Y.Z and X·10000 + Y·100 + Z. |
| Contents | `assets/site/`: the page as `platforms/desktop/scripts/build-desktop.sh` stages it for desktop (site/ without its build outputs, so without the wasm engine), with `dist/boards.tar`, the key calculator and `version.json` (the app's version and the commit, for Help ▸ About and Copy diagnostics). `assets/host/pmb-native.js`. `lib/<abi>/libqemu-system-arm.so`. |
| Size | qemu is 29.5 MB stripped per ABI and 5.9 MB gzipped (arm64) with PGO and ThinLTO, 30.6 and 6.1 MB without. The release APKs are 6.8 MB (arm64-v8a) and 7.1 MB (x86_64): R8 and resource shrinking take the dex from 3.6 MB to 128 KB (webkit's boundary interfaces are kept by the rules its AAR carries). The debug APKs, unshrunk, are 11 MB. Installed, about 35 MB, because the binary is extracted (measured 2026-11-29). |
| Icon | An adaptive icon (`res/mipmap-anydpi/ic_launcher.xml`): the phone of `scripts/icon/icon.svg` as the foreground, rendered per density by `scripts/icon/build-icons.sh`, on the tile's gradient, with a monochrome silhouette for Android 13's themed icons. |
| Signing | A release build is signed when `PMB_KEYSTORE`, `PMB_KEYSTORE_PASSWORD`, `PMB_KEY_ALIAS` and `PMB_KEY_PASSWORD` name the release key, and left unsigned otherwise. The key, made 2026-12-06 (RSA 4096, alias `pmb887x`, valid until 2056), is the owner's and kept outside the repo (later a CI secret). Its certificate's SHA-256, which `apksigner verify --print-certs` prints for a genuine APK, is `46:C1:9B:A1:1E:0E:8A:87:75:05:5E:27:6D:C9:DC:E0:7A:CB:7C:3A:AD:92:BF:74:AB:B8:76:26:56:6F:15:96`. Debug builds use the debug key. |
| The SDK licence | Using the SDK is subject to the Android SDK licence; the owner accepted it for this checkout (`$WEB_BUILD/android-sdk/licenses/android-sdk-license`, 2026-11-29), and the scripts accept nothing themselves. The platform zip, unlike build-tools', carries no `package.xml`: without one the Android Gradle plugin takes the platform for missing and sets out to install it, so `platforms/android/scripts/android-sdk.sh` writes the one an install records. |

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| The page in Chrome, as today | No install, but bounds-checked wasm on one thread: x0.29–0.93 (section 1). |
| The wasm engine in a WebView | Does not start: a WebView cannot be cross-origin isolated (`site/app.js:3752`). |
| A Trusted Web Activity | Chrome in an app frame: the same wasm engine at the same speed. |
| Capacitor or Cordova | A WebView plus a plugin bridge whose calls are JSON (bytes as base64), so frames and sound would need a side channel anyway. A framework for what is a few Kotlin files. |
| qemu in the app's process over JNI (as Limbo did), or in a separate `android:process` service | No exec from the library directory and no phantom-process rules. But qemu's `exit()`, its signals and its global state would live inside an ART process, and Restart needs a fresh process anyway. The fallback if executing from `nativeLibraryDir` is ever closed. |
| An AAudio backend in qemu | The lowest latency, but Android-only qemu code the fork would carry, and recordings would still need the page's stream (decided, section 11). |
| A native Android UI (Compose, Flutter) | A second UI to maintain: the opposite of the request. |
| iOS | Out of scope: iOS apps cannot map executable memory, so no TCG JIT, only the interpreter (TCI). |

## 10. Roadmap

Each step ends on a gate; nothing moves on while a gate is red. Steps 1 to 3
are built (2026-11-29) up to their device gates; what is left needs a phone
over adb.

0. **On the phone first (go or no-go).**
   - *Done (Motorola, section 7):* the debug APK runs qemu from
     `nativeLibraryDir` with the JIT on, in the app's SELinux domain; the
     run's `resolv.conf` has the phone's DNS servers.
   - *Done since (section 7):* GPRS end to end through slirp, and
     `page-proto-check --adb`.
   - *Measured (Motorola, 2026-11-30, section 7):* the speed against
     Chrome. Stopwatch x0.91 and towerblox x0.55, against Chrome's x0.64
     and x0.39; bobby in real time, against x0.81.
   - *Left:* the Pixel 8 Pro; the sound's latency by ear or a loopback.
   - *Go (the owner, 2026-11-30).* The bar set before any phone run,
     stopwatch and towerblox in real time, is dropped: the app leads Chrome
     by 1.24–1.42x on the Motorola, which is what the step had to show.
1. **qemu:** the bionic fixes, `PAUSE`, the `REC_AUDIO` `END` flag, libslirp's
   DNS. *Built.*
   - Gate: the wasm export list is unchanged (195 exports), `gate.sh keep`
     is green, `page-proto-check` passes on the host, on Android 10's
     bionic, and on the Motorola with `--adb` (21 of 21, 2026-11-29).
2. **Page:** `native-link.js`, the `open()` seam, the worklet's feed mode
   with `pageAudio`, and `save()`; the desktop's recording sound through the
   same mode (native-ui.md § 12, item 4). *Built.*
   - Gate: unit tests, `gate.sh close`, `tools/checks/ui-acceptance.mjs`,
     `tools/platform/desktop-smoke.mjs` (which now checks a recording's sound), and
     `tools/probes/audioprobe.mjs` on the web's audio path.
3. **The app:** `platforms/android/`, `Bridge.kt` on the shared vectors, the WebView
   shell, pause on leaving. *Built.*
   - Gate: the JVM tests (they pass); `tools/platform/android-smoke.mjs` on a phone
     (all 26 checks pass on the Motorola, 2026-11-29), on every build.
4. **Release:** `platforms/android/scripts/build-android.sh release` makes the per-ABI APKs
   with R8, signed with the release key (section 8). The device gates run on
   the release APK too, since R8 has rewritten its code: signed with the
   debug key and installed over the debug build, it passes smoke's
   `release` checks on the Motorola (2026-11-29).

## 11. Decisions and open questions

### Settled (2026-11-29)

- **Native only:** the app runs the native qemu and ships no wasm engine.
- **Sound** plays in the page, from qemu's `-audio none` mix over
  `REC_AUDIO`; no Android audio backend in qemu.
- **Leaving the app** pauses the run (`PAUSE`); no foreground service, no
  notification.
- **Distribution:** signed APKs on releases, manual updates. Not F-Droid or
  Google Play for now; the 16 KB alignment keeps Play possible later.
- **No relay** on Android, as on desktop (native-ui.md § 13).
- **Home:** this repo (`platforms/android/`), as the UI part.
- **The qemu** (2026-11-30): `ui`'s, the `qemu-native/` submodule, as on
  desktop (native-ui.md § 13, question 3). The results in section 7 were
  measured on the fork's qemu (caps `0x77f`).
- **Go** (2026-11-30): the app is built on, section 10's step 0; real time
  on the scenes is no longer its bar.
- **The application id and the release key** (2026-12-06):
  `io.github.siemens_mobile_hacks.pmb887x`, after the desktop's
  `io.github.siemens-mobile-hacks.pmb887x-desktop` (a Java package name has
  no hyphens), and a release key the owner holds (section 8). Both are
  permanent from 0.2.0, the first release, on: an update installs over the
  old app only with the same id and key.

### Open

1. **minSdk 29**, decided 2026-11-30 for ELF TLS: Android 9 and older are
   left to the page in Chrome.
2. **The card's folder sync on Android** through the tree picker
   (`ACTION_OPEN_DOCUMENT_TREE`): wanted, or is a card image enough?
