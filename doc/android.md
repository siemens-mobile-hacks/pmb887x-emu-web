# The page and the native build on Android

Status (2026-11-29): built, and working on two phones; its speed is still to
measure (section 7). It extends
[native-ui.md](native-ui.md) (the page over a native qemu, built and working
on Linux) to Android, with the same UI, the same native engine
(`site/engine-native.js`) and the same qemu (`-display page`, from this fork's
`wasm-browser-port`). Decisions the owner has taken are in section 11.

| Part | State |
|---|---|
| qemu for Android (section 3) | `scripts/build-android-qemu.sh` builds arm64-v8a and x86_64. On Android 9's own bionic in this container (`scripts/android-bionic.sh`), both pass all 21 checks of `tools/page-proto-check.mjs`, `PAUSE` and `END` included (arm64 under qemu-user). |
| The page (section 6) | `site/native-link.js`, the worklet's feed mode, `pageAudio`, the `open()` and `save()` seams; unit tests. No-ops on the web and on desktop. |
| The app (section 5) | `android/` (Gradle, Kotlin) and `scripts/build-android.sh` build the debug and release APKs of both ABIs; the JVM tests pass, `Bridge.kt` on the test vectors `desktop/bridge.mjs` is tested against. |
| On a phone (section 7) | The app works on a Motorola One 5G Ace (Android 11): every check of the desktop smoke, and pause off screen, the page's sound, Android's save and open dialogs, the mic, rotation, Back, a reload and a force-stop. The Pixel 8 Pro runs it with sound. Speed is open: on the Motorola qemu's vCPU stays on the little cores (x0.24–0.41). |

## 1. Why

**The page already runs on Android, in Chrome, on the wasm engine, and that
is its slowest place.** Android's V8 bounds-checks every wasm memory access
(no trap handler on Android, [performance.md](performance.md) § Goal), and
the work is one thread. Measured with the paced scenes (performance.md, "On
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
SharedArrayBuffer (`site/app.js:3714` says so to WebView users). The native
engine needs no isolation. The page's one other wasm module,
`siemens-recalc.wasm` (device detection and Siemens keys, independent of
qemu), stays: it is part of the UI, as on desktop.

## 2. The proposal in brief

1. **An Android app in this repo (`android/`, next to `desktop/`).** One
   Activity with the system WebView. The page comes from the APK at
   `https://appassets.androidplatform.net/` (androidx.webkit's
   `WebViewAssetLoader`).
2. **A Kotlin host in place of Electron's main process.** `Bridge.kt` ports
   `desktop/bridge.mjs`: the same boot recipe allowlist, run directory,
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
| Host | `desktop/bridge.mjs` (Node) | `Bridge.kt`, checked against the same test vectors |
| qemu | built per platform by upstream's CMake and Docker | NDK cross-build, executed from `nativeLibraryDir` |
| Sound | qemu's backend (pa, dsound, coreaudio); `MUTE` | `-audio none`; the page plays `REC_AUDIO` |
| Downloads | `<a download>`, Electron's save dialog | `pmbNative.save()`, Android's "create document" picker |
| Window hidden | the run goes on | `PAUSE` |
| Size | about 100 MB per package | about 7 MB per APK and ABI (section 8) |

**What carries over unchanged:**
- the facade engine, the page protocol ([page-protocol.md](page-protocol.md))
  and the caps-driven removal of rows (native-ui.md § 8);
- the phone layout and touch handling (`pointer: coarse` paths,
  `site/style.css:302`), and system Back through the page's history
  ([s75-ui-handoff/README.md](s75-ui-handoff/README.md):741);
- the presets: git.siepatch.dev sends `Access-Control-Allow-Origin: *`
  (checked 2026-11-29), so they download from the app's origin;
- device detection and Siemens keys (`siemens-recalc.wasm`, single-threaded,
  needs no isolation);
- GPRS through slirp inside qemu, and no relay, as on desktop.

**SolidJS:** nothing in `site/ui/*` learns about Android. The page's changes
are at the engine and `app.js` seams (section 6), and the UI keeps reading
plain values from `B.s`.

## 3. qemu for Android

**The build.** `scripts/build-android-qemu.sh`, a sibling of
`build-native.sh`, writes `$WEB_BUILD/android-qemu/<abi>/libqemu-system-arm.so`:
- **Toolchain:** the Android NDK r30, pinned by URL and SHA-256 and fetched
  without `sdkmanager` (`scripts/android-sdk.sh`), as
  `scripts/setup-android-emu.sh` fetches its packages.
- **Targets:** `aarch64-linux-android` and `x86_64-linux-android` at API 28,
  the minimum (section 8), through a meson cross file.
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
- **Result:** 30.6 MB stripped per ABI, 6.1 MB gzipped; its only `NEEDED`
  are `libc.so` and `libm.so`, its interpreter `/system/bin/linker64`.

**Only 64-bit.** qemu removed 32-bit hosts in 11.0
(`qemu/docs/about/removed-features.rst:575`), and the fork is at 11.0.92. So
there is no armeabi-v7a. x86_64 covers Chromebooks and the SDK's emulator
images.

**The bionic fixes.** Termux builds qemu-system-arm for Android (its
`qemu-system-arm-headless` package), and its patch set was the reference.
Most of it is for older NDKs or for qemu-user; at API 28 with NDK r30 this
build needs four things:

| Fix | Where | Why |
|---|---|---|
| No POSIX shared memory | qemu `meson.build`, `util/oslib-posix.c` (`wasm-browser-port`) | Bionic has no `shm_open` and no librt. `qemu_shm_alloc()` fails with `ENOSYS` there; only a shared-RAM backend uses it. |
| Heap pointer tags off | qemu `system/vl.c` | Android 11+ tags arm64 heap pointers; Termux's qemu turns that off first thing (its patch 0016), and so does this one. Untested here: Android 9 and qemu-user have no tagging. |
| setjmp without bionic's checks | `scripts/android/setjmp-aarch64/` (AOSP's, from Termux), arm64 only | Bionic's `longjmp` checks a cookie and a checksum, which qemu's coroutines trip over: without `ucontext`, they switch stacks with `sigaltstack` and `longjmp`. |
| libslirp's DNS | `scripts/android/libslirp-resolv-conf.patch` | libslirp reads the DNS servers from `/etc/resolv.conf` (`src/slirp.c`), which Android does not have. On Android it reads the file `SLIRP_RESOLV_CONF` names; the app writes it per run from the active network's `LinkProperties`. |

Every syscall feature meson picks at API 28 (`signalfd4`, `eventfd2`,
`epoll`, `timerfd`, `getrandom`) has a bionic wrapper, so the app seccomp
filter allows it; `statx` and `memfd_create` are not used.

**The JIT.** Android lets apps map executable memory: emulators with JITs
ship on it. If a device refuses, qemu's `-accel tcg,split-wx=on`
(double-mapped code buffer) is the fallback. The spike checks this in an
app's SELinux domain, not just from `adb shell`, which runs in a different
one.

**Two protocol additions**, both in `ui/page-ipc.c` (the upstreamable
core, not `page-fork.c`), in [page-protocol.md](page-protocol.md) and checked
by `tools/page-proto-check.mjs`:

| Message | Payload | Cap | What it does |
|---|---|---|---|
| `PAUSE` (0x8b, host → qemu) | `u8 on` | `PAUSE` 0x400 | `vm_stop(RUN_STATE_PAUSED)` / `vm_start()`, as QMP `stop`/`cont`. The vCPUs and the guest clock stop together, so the phone sees no jump in time on return. A `SIGSTOP`ped qemu would come back to a clock that ran on. |
| `REC_AUDIO` flags (0x05) | the reserved `u16` after `channels` becomes flags. Bit 0, `END`: the output voice stopped. It is sent as a message with no frames. | `REC_AUDIO` | The payload had 0 there, so the change is compatible. `END` comes from the capture's `AUD_CNOTIFY_DISABLE` (`ipc_rec_notify`), which qemu sends where it disables the output voice, next to the backend's `enable_out(hw, false)` (`audio/audio-mixeng-be.c:993-1005`). That is what drops the wasm ring's `streaming` word (`qemu/audio/wasmaudio.c:209-222`). So the worklet can tell the end of a sound from a late producer. On the S75, `END` follows the power-on jingle's last frame. |

A qemu without `PAUSE` keeps running when the app is hidden. Every Android
build is this fork's, so the app always has it.

## 4. Sound: the page plays it

**qemu runs with `-audio none`**, and the host sends `REC on` right after
`HELLO`.
- **The pacing is right.** The null backend and the audio timer run on
  `QEMU_CLOCK_VIRTUAL` (`audio/noaudio.c:52`,
  `audio/audio-mixeng-be.c:610, 1476, 1746`), so the mix arrives in guest
  time, as the wasm ring is filled.
- **The tap already works without a backend:** `tools/page-proto-check.mjs`
  checks `REC_AUDIO` on a run with `-audio none`.

**The worklet gets a second producer.** `site/audio-worklet.js` reads a ring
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
(0.02 cores, performance.md § Goal), so the hop costs little. If underruns
show up anyway, the host can give the worklet a `WebMessagePort` of its own,
and `REC_AUDIO` then bypasses the main thread.

**What follows from it:**
- **Sound is the web's.** The page has an AudioContext for a native run when
  the host says `pageAudio`, and the time stretching covers a phone that
  cannot keep up.
- **Mute** is the worklet's `active` word, as on wasm (`setRingActive`,
  `site/app.js:2630`, posts it in feed mode), so no `MUTE` is needed.
- **Recordings keep their sound** through `recSound`
  (`createMediaStreamDestination`, `site/app.js:2663`), as on the web.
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
- **Back.** System Back goes to the WebView's history. The page pushes an
  entry per screen and popup, so Back acts like the soft key.
- **File picker.** `onShowFileChooser` opens Android's document picker with
  `*/*`. The page's `accept` lists only extensions (`.bin,.cfi-efa`,
  `site/ui/prestart.js:122`), which have no MIME type, and a strict filter
  would grey the fullflashes out.
- **Permissions:** the mic for the app's origin only; `INTERNET` for the
  presets and slirp.
- **The screen** stays on while a run lasts (`FLAG_KEEP_SCREEN_ON`).
- **Fullscreen.** `requestFullscreen` becomes immersive mode
  (`onShowCustomView`), so the page's Fullscreen control
  (`site/ui/running.js:485`) works.
- **Debug builds** enable WebView debugging, for the smoke tool, and let a
  `?qargs=`/`?env=` experiment through, as `PMB_DEV=1` does on desktop.
- **Back** (`OnBackInvokedCallback` from Android 13): out of fullscreen,
  then the page's history, then the app goes to the background with its run
  kept (paused) rather than ending it.
- **Edge to edge** (enforced from Android 15): the page is inset from the
  system bars, the cutout and the keyboard.

All of it is `android/app/src/main/java/.../MainActivity.kt`.

**`pmbNative` is injected at document start**
(`WebViewCompat.addDocumentStartJavaScript`, for the app's origin only):
`android/app/src/main/assets/host/pmb-native.js`, over a `pmbHost` object
(`addWebMessageListener`, the same origin only).
- `caps()` → `{ version, caps, link: "webmessage", pageAudio: true, host:
  "this device" }`. The host's name replaces the GPRS row's "this computer"
  (`site/ui/running.js:236`).
- `open()` → a promise of a `MessagePort`. The host creates the channel
  (`createWebMessageChannel`), keeps one end and posts the other to the
  window (`postWebMessage`, tagged `pmbPort:<id>`); `site/native-link.js`
  makes it the port `engine-native.js` expects.
- `save(blob, name)` → the host asks where to save (`ACTION_CREATE_DOCUMENT`)
  first, so a cancel costs nothing, then takes the bytes in 4 MiB pieces. A
  save that fails half way deletes its file.

**The host,** a port of `desktop/bridge.mjs` and `main.mjs`:
- **`Bridge.kt`:** the framing (`frame`, `Deframer`), `runPath()` and
  `nativeArgs()`, the allowlist of `bridge.mjs`. No Android imports, so the
  JVM tests run it as it is.
- **`Host.kt`:** the probe, which reads the binary's `HELLO` once per
  install of the app (keyed by `lastUpdateTime`) and caches it; run
  directories; each run's `resolv.conf` and `TMPDIR`; the page's asset
  handler.
- **`Session.kt`:** a run directory right under the app's cache dir (the
  socket path must fit 108 bytes) and a Unix socket in it. qemu serves the
  socket (`server=on,wait=on`) and the app connects: a socket file in the
  app's private directory is reachable by its own uid only, where an
  abstract socket the app listened on would be reachable by any app. It
  delivers stdout and stderr lines and the exit code, and passes files in
  8 MiB pieces both ways.
- **`Link.kt`:** one page port, one run, as `main.mjs`'s `wire()`; the
  page's messages in order on a worker thread.
- **Kill** is `destroyForcibly()` (`SIGKILL`), which closes qemu's output
  under its reader: the readers take that as their end, since an exception
  that ends a thread ends an Android app. Run directories left over by
  an app the system killed are removed at the next start. A page reload ends
  its runs, as a closed port does on desktop.

**Executing qemu.** Apps targeting API 29 or later may not `execve` files in
their data directory, but their native library directory is executable. So
qemu ships as `jniLibs/<abi>/libqemu-system-arm.so`, extracted at install
(`useLegacyPackaging = true`), and runs with `ProcessBuilder`.

**One allowlist, two implementations, one set of vectors.**
- The argv and environment translation exists in JS and in Kotlin.
- `tests/fixtures/native-args.json` holds the page's recipe, caps and the
  expected output (or refusal) for 20 cases and 15 run paths, written by
  `tools/gen-native-args.mjs` from `bridge.mjs` and read through.
- `tests/unit/native-args-vectors.test.mjs` and the JVM tests
  (`android/app/src/test/.../BridgeTest.kt`) both run it, so the two cannot
  drift.

**Leaving the screen.**
- `onStop` sends `PAUSE` to each running session, then calls
  `WebView.onPause()` and `pauseTimers()`. That is the freeze Chrome applies
  to a background tab, so the page's stall check (`trackStall`) sees no
  frozen clock.
- `onStart` does the reverse, in reverse order.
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
| `site/native-link.js` (new) | The codec between `engine-native.js`'s object messages and a `WebMessagePort`, which carries only strings and ArrayBuffers. An ArrayBuffer alone is a `q` message (the hot path: frames, `STATUS`, keys, sound; no JSON). A string is a JSON object, and one with a binary field (`put`, `piece`) names it in `bin`; its bytes are the ArrayBuffer that follows (one port keeps order). |
| `engine-native.js` `openPort` | With `link: "webmessage"`, the port is `native-link.js`'s wrapper around what `nativeHost.open()` resolves to. Electron's preload instead posts a `MessagePort` to the window, which the `e.source` check expects. |
| `engine-native.js` | `REC` (`setRec`, sent again after `HELLO`) and `REC_AUDIO` to an audio sink (`setAudioSink`, `onAudio`). With `pageAudio`, the page mutes, so `setMuted` (qemu's `MUTE`) is left out. |
| `app.js` audio | `attachFeed` makes the feed node: with `pageAudio` at `attachAudio`, wired to the speaker; on desktop only while a recording runs, wired to `recSound` alone. `startRun` makes the AudioContext and `soundSupported` is true with `pageAudio`. |
| `site/audio-worklet.js` | The feed mode (section 4). |
| `downloadBlob` (`site/app.js:2234`) | `pmbNative.save(blob, name)` when the host has it. A WebView's `DownloadListener` gets a `blob:` URL it cannot fetch. Export, the serial log, screenshots and recordings all go through this one function. |
| `site/ui/running.js:236` | The GPRS row names the host as the shell does (`B.s.hostName`): "this device" on Android, "this computer" on desktop. |
| the folder card | Nothing: `showDirectoryPicker` does not exist in a WebView, and `folderApi` (`site/app.js:4016`) already drops folder sync. A host version on Android's tree picker is later work. |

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
- **Unit (JVM, Gradle), in place:** `scripts/build-android.sh test`: the
  same vectors, `runPath`, the framing and the deframer through `Bridge.kt`.
- **qemu on Android's bionic, in this container, in place:**
  `scripts/android-bionic.sh` takes Android 9's linker and libraries from
  its system images (API 28, the minimum) and writes a wrapper per ABI:
  x86_64 runs with its interpreter pointed at that linker, arm64 under
  qemu-aarch64. `tools/page-proto-check.mjs --qemu
  build/android-bionic/<abi>/qemu` then runs all of its checks on bionic's
  libc, linker, setjmp and the coroutines. It is not a phone: no app
  SELinux domain, no seccomp filter, no pointer tagging, and the kernel is
  the host's.
- **qemu on the phone:** `tools/page-proto-check.mjs --adb` (to write).
  - It pushes the Android build to `/data/local/tmp` (the shell user may run
    binaries there) and starts it over `adb shell` with a TCP chardev.
  - It listens on the host behind `adb reverse`.
  - The checks are today's: `HELLO`, frames and credits, `STATUS`, timed
    keys, the accessory, mute, `REC_AUDIO`, and the exit. `PAUSE` and `END`
    are new.
- **Speed:** the "On a phone" method of performance.md on the Pixel 8 Pro.
  towerblox, stopwatch and bobby, native against the page in Chrome, on the
  same phone and in alternating runs.
- **The app:** `tools/android-smoke.mjs` (to write).
  - It installs the debug APK and forwards the WebView's DevTools socket
    (`localabstract:webview_devtools_remote_<pid>`). It attaches with
    `connectOverCDP` as `tools/desktop-smoke.mjs` does, and runs the same
    checks, moved into a module both launchers share.
  - New checks: sound frames reach the worklet, and `PAUSE` freezes the
    guest clock and resumes it.
  - To verify: whether `DOM.setFileInputFiles` can hand the WebView a file
    the app pushed into its own files directory (`run-as`). If not, a
    debug-only host hook loads the flash.
- **The device:** a real phone over adb. The container's Android emulator
  is about 80 times too slow for this
  ([android-emulator.md](android-emulator.md)). The container reaches the
  phone through the host's adb server: on the host, `socat
  TCP-LISTEN:5037,bind=172.17.0.1,reuseaddr,fork TCP:127.0.0.1:5037` (the
  docker0 address only, not the LAN), and the same for 9229, where an `adb
  forward tcp:9229 localabstract:webview_devtools_remote_<pid>` made from
  the container listens on the host. In the container,
  `ADB_SERVER_SOCKET=tcp:172.17.0.1:5037`, and DevTools at
  `http://172.17.0.1:9229`.

**On the phones (2026-11-29),** by hand over that link, with the debug APK.
On the Motorola One 5G Ace (Snapdragon 750G, Android 11, WebView 157):
- qemu runs from `nativeLibraryDir` in the `untrusted_app` domain, JIT
  included. Its one SELinux denial is a read of `/proc/sys/vm/max_map_count`,
  which it does without.
- A preset downloads with its progress drawn (32 MiB in 14 s) and the CX70
  draws its first frame 0.8 s later. The LCD, the guest clock, the serial
  log and timed keys (last edge 302 guest ms after sending) work; the Sound
  switch is the page's gain, qemu's mute unused.
- Home pauses the run: qemu took 2/100 s of CPU in 4 s away, and the guest
  clock moved 0.73 s over the 10 s round trip. Back on the running screen
  leaves the app the same way, the run kept.
- Stop exits 0 and the run directory goes; Restart boots again, with 91
  `REC_AUDIO` messages (1.9 s of sound) and an `END` by guest second 8.
- Export ▸ Flash goes through `ACTION_CREATE_DOCUMENT` and saves the 32 MiB
  whole; a recording over the boot saves with its sound (AAC and H.264, peak
  -25.8 dB).
- Own fullflash… opens Android's picker, the S75 is detected and boots;
  the run's `resolv.conf` has the phone's DNS servers. The mic asks for
  Android's permission, then sends samples (71 `MIC` messages in 3 s).
- A turn to landscape keeps the run and the page (no recreate); a reload
  ends the run, its qemu and its directory; after a force-stop mid-run no
  qemu is left, and the next start removes the run directory.
- **Speed is not there yet:** the CX70 runs at x0.24–0.41. qemu's vCPU
  thread is 91 % busy and stays on the Cortex-A55 cores (0–5, 1.8 GHz,
  capacity 452) while the A77s (6–7, 2.2 GHz, capacity 1024) idle at their
  lowest clock; top-app's schedtune boost is 0 there. The phone was at 4 %
  and charging; it is measured again charged, and on the Pixel, before
  anything changes. If it holds, the likely fix is qemu putting its vCPU
  threads on the highest-capacity cores (`run-as` cannot: SELinux keeps it
  from the app's processes).

On the Pixel 8 Pro the first build closed at once: the caps probe's stdout
reader died on the stream `destroyForcibly()` closed, and an exception that
ends a thread ends an Android app. Both readers now take a closed stream as
their end; the second build runs, with sound.

Not checked yet: GPRS traffic end to end (only the DNS servers above), the
release (R8) APK, an Android 9 or 10 phone, and x86_64.
- **The web and desktop gates are unchanged:** `gate.sh keep` and `close`,
  `tools/ui-acceptance.mjs`, `tools/desktop-smoke.mjs`, and a web A/B for
  every page change that touches the audio path.

## 8. Packaging

**Signed APKs on releases**, one per ABI (arm64-v8a, x86_64). Updates are
manual: a new APK installs over the old one. That needs the same application
id and the same key forever, or users must uninstall first.

| What | Plan |
|---|---|
| Build | `scripts/build-android.sh [qemu\|site\|apk\|release\|test]`: the qemu cross-build, the page staged, then Gradle 9.9.3 (fetched by URL and SHA-256, no wrapper jar in the repo) with the Android Gradle plugin 9.5.3 and its built-in Kotlin, androidx.webkit 1.18.0. JDK 17 or newer. The SDK platform 37 and build-tools 37.0.0 come from `scripts/android-sdk.sh`, by URL and SHA-256. APKs land in `$WEB_BUILD/android-apk/`. |
| Versions | minSdk 28 (Android 9): bionic has `iconv` from 28 on, which glib needs; below it libiconv would join the build. Older phones can use the web page in Chrome. targetSdk 37. `PMB_VERSION`/`PMB_VERSION_CODE` set the version. |
| Contents | `assets/site/`: the page as `scripts/build-desktop.sh` stages it for desktop (site/ without its build outputs, so without the wasm engine), with `dist/boards.tar` and the key calculator. `assets/host/pmb-native.js`. `lib/<abi>/libqemu-system-arm.so`. |
| Size | qemu is 30.6 MB stripped per ABI and 6.1 MB gzipped. The release APKs are 6.8 MB (arm64-v8a) and 7.1 MB (x86_64): R8 and resource shrinking take the dex from 3.6 MB to 128 KB (webkit's boundary interfaces are kept by the rules its AAR carries). The debug APKs, unshrunk, are 11 MB. Installed, about 35 MB, because the binary is extracted (measured 2026-11-29). |
| Signing | A release build is signed when `PMB_KEYSTORE`, `PMB_KEYSTORE_PASSWORD`, `PMB_KEY_ALIAS` and `PMB_KEY_PASSWORD` name a key the owner holds outside the repo (later a CI secret), and left unsigned otherwise. Debug builds use the debug key. |
| The SDK licence | Using the SDK is subject to the Android SDK licence; the owner accepted it for this checkout (`$WEB_BUILD/android-sdk/licenses/android-sdk-license`, 2026-11-29), and the scripts accept nothing themselves. The platform zip, unlike build-tools', carries no `package.xml`: without one the Android Gradle plugin takes the platform for missing and sets out to install it, so `scripts/android-sdk.sh` writes the one an install records. |

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| The page in Chrome, as today | No install, but bounds-checked wasm on one thread: x0.29–0.93 (section 1). |
| The wasm engine in a WebView | Does not start: a WebView cannot be cross-origin isolated (`site/app.js:3714`). |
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
   - *Left:* the speed against Chrome on a charged phone and on the Pixel 8
     Pro, and the sound latency; slirp's DNS in use (GPRS end to end);
     `page-proto-check --adb`.
   - Go if stopwatch and towerblox run in real time where Chrome reaches
     x0.46–0.88.
1. **qemu:** the bionic fixes, `PAUSE`, the `REC_AUDIO` `END` flag, libslirp's
   DNS. *Built.*
   - Gate: the wasm export list is unchanged (195 exports), `gate.sh keep`
     is green, `page-proto-check` passes on the host and on Android 9's
     bionic. *Left:* `--adb`.
2. **Page:** `native-link.js`, the `open()` seam, the worklet's feed mode
   with `pageAudio`, and `save()`; the desktop's recording sound through the
   same mode (native-ui.md § 12, item 4). *Built.*
   - Gate: unit tests, `gate.sh close`, `tools/ui-acceptance.mjs`,
     `tools/desktop-smoke.mjs` (which now checks a recording's sound), and
     `tools/audioprobe.mjs` on the web's audio path.
3. **The app:** `android/`, `Bridge.kt` on the shared vectors, the WebView
   shell, pause on leaving. *Built.*
   - Gate: the JVM tests (they pass); the device checks of section 7, run
     by hand on the Motorola (they pass). *Left:* the same as
     `tools/android-smoke.mjs`, to run on every build.
4. **Release:** `scripts/build-android.sh release` makes the per-ABI APKs
   with R8, unsigned until the release key exists. The device gates run on
   the release APK too, since R8 has rewritten its code.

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
- **Home:** this repo (`android/`), as the UI part.

### Open

1. **minSdk 28?** It leaves Android 8 and older to the page in Chrome.
2. **The application id and the release key.** Who holds the key, and what
   id the app gets. Both are permanent once users have installed it. The
   build uses `io.github.siemens_mobile_hacks.pmb887x`, after the desktop's
   `io.github.siemens-mobile-hacks.pmb887x-desktop` (a Java package name has
   no hyphens).
3. **The card's folder sync on Android** through the tree picker
   (`ACTION_OPEN_DOCUMENT_TREE`): wanted, or is a card image enough?
