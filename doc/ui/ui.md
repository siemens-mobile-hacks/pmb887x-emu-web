# The UI

The page has one UI: the screens of a Siemens phone's firmware (the S75's
fonts, pictures and green), drawn by the modules in `site/ui/`.
There is no other UI, no flag and no toggle.

## Using it

- **Phone emulator**, the start screen, picks a phone. The **Phones** list,
  by brand, has the presets of `site/features/fullflashes.js`: Siemens
  CX70 v56, EL71 v41, SL65 v49 (TIM) and S75 v40, LG KE800 v11b and KE970
  v10d with their `.cfi-efa`, from the fullflashes repository
  (`platforms/web/fullflashes`, a submodule). They are handed out
  zstd-compressed (`dist/fullflashes/<file>.<sha256 start>.zst`, packed by
  `bundle-dist.sh`) by emu-cdn.siepatch.dev, the same files through
  Cloudflare, asked first, then by the page's own server (the apps:
  emu.siepatch.dev). **Start phone**
  downloads a preset on first use (progress on Please wait) and keeps it,
  still compressed, in the browser's Cache API storage, so later boots
  unpack it from there (`fzstd` in a worker, about 0.3 s for 64 MiB). A
  download is kept as it comes in, in 8 MiB parts: after a Cancel, a lost
  connection or a closed tab the next Start asks for the rest (`Range`),
  and the row says "Partly downloaded". A file's name on the server
  carries the start of its SHA-256 (`packedName`), so what is at a URL
  never changes: both servers hand out the same bytes, a download one of
  them broke off goes on from the other where it stopped (the cache keeps
  one copy under emu.siepatch.dev's URL), and nginx lets Cloudflare keep
  the files for good. Each file is
  checked against the size and SHA-256 the list pins before it is kept.
  A server that can't hand a file out (out of reach, answering with an
  error such as a deployment without the presets, losing the connection,
  or blocked: no answer within 15 s, or nothing for 20 s partway,
  `presetTimeouts`; after a timeout the next 10 minutes' downloads pass
  it by) gives way to the next. When neither can, the file comes from
  the fullflashes repository on `git.siepatch.dev` instead, uncompressed
  and whole: its raw endpoint answers plain CORS requests, but not the
  `Range` preflight a resumed download can need. The cache
  (`fullflashes-v1`) holds both kinds, so presets cached uncompressed
  before the presets were packed still boot without a new download.
  The desktop and Android
  apps follow the deployed page's list, `presets.json` on
  emu.siepatch.dev (`PRESETS_URL`, written by `bundle-dist.sh`, with the
  servers said once, as `bases`): they
  start with the newest list they have, the one they were built with or
  the one they fetched last (localStorage `presets`), by
  `PRESETS_REVISION`, and fetch the next copy in the background, kept for
  the next start only when its revision is higher. Without a connection
  they start the same, with the presets already downloaded bootable. An
  entry an app can't boot (a phone it has no rules for) is left out of
  its list. Every change to the list raises `PRESETS_REVISION`
  (`tests/unit/presets.test.mjs` pins the list to it). The Phones list's
  **Options** menu has **Clear cache** and **Clear all cached**. A search
  that matches nothing says "No phones match."; while the search or a
  brand tab hides the selected phone from the list on screen, Start is off
  ("Pick a phone from the list").
- **Own fullflash…** takes a `.bin` of your own, picked or dropped on the
  page. The device is inferred from the file name and the image; **Own
  fullflash ▸ Device** changes it. An LG fullflash needs its `.cfi-efa`
  sidecar, the EFA block that holds the LG EEPROM: without it the
  firmware factory-resets. Pick both files in one go, or use the sidecar
  picker the screen offers once an LG device is selected. A Siemens one
  has **Siemens keys** (below).
- Before Start, **SIM & network** sets the SIM and operator, and
  **Advanced** the IMEI and ESN (written into the flash's OTP), the
  startup mode and the date and time the phone's clock starts at: Now,
  Year 2007 (today's date and time in 2007) or Custom (a date and time
  picked with the browser's own date and time inputs). Until one is
  picked it follows the firmware: Year 2007 for a preset with
  `clock: "2007"` (all of today's), Now for any other and for an own
  fullflash; picking the firmware's own choice goes back to following it
  (`startClock: "auto"` in `ui-settings`). It goes to qemu
  as `-rtc base=`, once at Start, and the clock runs on from there.
  Siemens firmware reads the RTC as GMT and adds its own time-zone
  setting, so a Custom time there is GMT ("Time (GMT)"); LG firmware
  shows the RTC as it is, so an LG phone gets the host's local time for
  Now and Year 2007, and a Custom time as typed (`boardRtcLocal()`, the
  board's `[rtc] format = "calendar"`). On the desktop layout the group
  sits under Network.
- While the phone runs, the status bar above it opens **Controls**. On
  the desktop layout the same controls sit in two panels beside the phone,
  under a top bar. They hold Stop, the network, sound and the memory card,
  and under Setup the keyboard, **Export** (the flash, an LG phone's EFA,
  the card image) and **Diagnostics** (a two-line performance strip on the
  screen's top edge, off by default, and **Copy diagnostics**). The title
  reads `Running 3:12 · slow` once the guest has run under 0.80× real time
  for three seconds.
- **Pause** sits beside Stop, the two green buttons side by side, where the
  engine can hold its guest (`B.s.pauseSupported`: the engine has
  `setPaused`, a native qemu with the `PAUSE` cap or a wasm dist with
  `wasm_pause`). It is off until the first frame (a wasm qemu has no
  machine to stop before then) and while stopping; a pause the engine
  refuses (`setPaused` false) leaves the run as it was. Paused, the
  button reads Resume, the screen dims under "Paused" (the firmware font,
  white on a darker box of its own, so it reads on a light screen too),
  and the titles and the bars' run time read `Paused 3:12`, the run time
  held with the guest clock; on the phone layout the status bar does so
  while recording too. Only Resume
  resumes: a tap on the screen does not. Keys pressed while paused are
  dropped, not kept for later, with no pressed look and no vibration; a key
  held at Pause goes up first, and
  typing still to go is dropped. The stall check and the slow warning skip
  the held time, and the HUD's lag starts over at Resume (`setPaused` in
  app.js). A recording leaves the held time out: `MediaRecorder.pause()`
  while the guest is held (by either pause, or the Android app off
  screen), so the file goes on from the last frame at Resume, and its
  counter (`B.recMs()`) holds meanwhile. Refresh contents is off while
  paused; one already under way waits for Resume, as the card's waits for
  the phone count only the time it runs (`phoneClock`), so the phone still
  unmounts its card before it goes out. The web pauses on its own while its tab is hidden, but only on
  a touch-first device (`(hover: none) and (pointer: coarse)`, read when
  the tab goes hidden: phones and tablets), only after the first frame and
  not once Stop was pressed; back in view it resumes only that pause.
  `blur` and `focus` never pause, and a desktop browser, a touchscreen
  laptop's too, runs on hidden or minimised, as the desktop app does. The
  user's Pause and this one are two flags (`userPaused`, `autoPaused`)
  and the guest is held while either is set, so neither undoes the other.
  The Android app pauses in the background itself (its shell, not this
  rule) and coming back leaves a user's Pause in place
  (doc/native/android.md).
- When a run ends, **Phone stopped** shows why, the last screen and the
  downloads.

### Siemens keys

Siemens firmware binds itself to the NOR flash serial number: the keys in
the bootcore and the confidential EEPROM blocks must match the ESN the
phone is handed, or it refuses to boot. A dump read off a real phone
answers to that phone's ESN, not to the page's. **Own fullflash ▸ Siemens
keys** offers the three ways pmb887x-emu settles this, for a `siemens-*`
device with an own fullflash. The presets are published already
recalculated, so the modes have nothing to do there.

| Mode | What happens |
|---|---|
| **Recalculate keys** (default) | The bootcore HASH/IMEI and the confidential EEPROM blocks in this run's copy are rewritten for the IMEI and ESN set under Advanced. Your file is not touched; **Export ▸ Flash** hands back the patched copy. A flash that already matches is left alone. |
| **Brute-force ESN** | The IMEI, SKEY and stored key are read out of the image, and the 2³² ESN space is swept for the one they were built from; the flash then boots byte for byte with its own identity. About 25 M candidates a second per core over `min(hardwareConcurrency, 8)` workers, so single-digit minutes at worst, with progress on Please wait ("Recovering ESN") and Cancel. The answer is remembered, keyed on the IMEI and stored key (so it follows the image, not the file name), and checked again on every reuse; **Clear ESN cache** drops it. It needs intact keys: a cleared bootcore leaves nothing to recover. |
| **Run as is** | The fullflash goes to the phone unchanged. |

The arithmetic is pmb887x-emu's own siemensfw library compiled to wasm
([architecture.md](../architecture.md), Page).

### Keys

Every phone key is a button on the keypad. The computer's keyboard presses
them too; **Keyboard ▸ Show shortcuts on keys** draws the bindings on the
keypad (`CODE_TO_KEY` in `site/app.js`):

| Computer | Phone |
|---|---|
| arrows, Enter | the joystick, its press |
| F1, F2 | left and right soft keys |
| F3; F4 or Esc | call; end (Esc only when no screen, menu or popup is open: otherwise it closes the topmost) |
| F6, F7, F8, F9 | play, push-to-talk, camera, browser, where the phone has them. F5 stays the browser's reload, so the music key is on the screen only |
| Backspace | clear (the LGs' C key) |
| 0–9 | the digits. The numpad goes by position: its 7-8-9 row presses 1-2-3, and 1-2-3 press 7-8-9 |
| Numpad `*` or `` ` ``; Numpad `/` or `/` | `*`; `#` |
| Numpad `+` and `−`, `=` and `-` | volume up and down |

With **Keyboard ▸ Type letters**, a letter, space or punctuation mark
typed on the computer presses its digit key as many times as that phone's
multi-tap needs. It is on by default where there is a mouse or trackpad,
remembered once changed, and greyed out for a keyboard without a
multi-tap table. The phone's editor has to be in multi-tap, not T9. Shift
reaches the characters on keys that are phone keys of their own (Shift+1
for "!"). A character no key cycles through, such as `$`, `;` or `{`, is
picked from the phone's `*` symbol picker; a capital is typed with the
phone's `#` case key, and Backspace presses the erase key. While typing is
on, `-`, `=`, `/` and `` ` `` type their characters; volume, `#` and `*`
stay on the numpad. The S75's and EL71's symbol picker has no `` ` ``, so
there it types nothing, as Help says.

The tables and pickers are read off the firmware and kept with the keypads
in `site/features/keyboards.js`, per keyboard and language, along with how
fast each phone takes taps: the PMB8875 Siemens and the LGs a tap every
60 ms, the PMB8876 Siemens every 100 ms, with a multi-tap timeout of
0.7–1 s ([lessons.md](../lessons.md), pmb887x facts). The generic Siemens
keyboard goes by the board's chip for this and for the erase key. The taps
are spaced in the phone's own time: qemu hands each edge to the guest on
its virtual clock (`wasm_send_key_after`), so a slow or busy host types
slower, never too fast for the phone. A capital assumes the phone is in
lower case; where the phone capitalises by itself (the start of a new
message, and on the KE970 after "! "), type that letter in lower case.

The screen keeps the board's own aspect ratio and the keypad scales with
it, the same on a phone and a desktop; [Layouts](#layouts) has the sizes.

## How it is built

- **`site/index.html`** holds only the emulator's own nodes, in
  `.emu-nodes`: `#lcd` (the canvas) in `.lcd-wrap` with the HUD (`#hud`) and
  the screen's tap zones (`#lcd-soft`), the keypad (`#keypad`) and the two
  side-key columns (`#aux-keys-left`, `#aux-keys-right`); plus the live
  region (`#live-region`). A loader at the end of the body waits for the
  stylesheet and the start screen's fonts (or 3 s), then modulepreloads
  every module (the list is `tools/build/page-preloads.mjs`'s) and starts
  `app.js`. A bundle's `index.html` also carries the start screen
  prerendered (`tools/build/prerender.mjs`), which the UI drops on its first draw.
- **`site/style.css`** is the page's only stylesheet: the keypad, side
  keys, screen box and HUD first, then the UI's own rules (fonts, screens,
  rows, popups, bars, phone body).
- **`site/app.js`** runs the emulator, boards, card, GSM, keyboards and
  typing, and has no UI of its own. It mounts `ui/main.js` once
  `boards.tar` is in (or 3 s on) and hands it the bridge, `uiBridge`:
  - `B.s`: one snapshot of everything the views draw from (run state,
    firmware choice, download and ESN counters, errors, the EXIT report,
    card, relay and GPRS state, keyboard, sound and mic, the page's
    `version.json`, which Help ▸ About shows, …), read once per draw as
    `U.s`;
  - the emulator's nodes (`canvas`, `lcdWrap`, `keypad`, `auxLeft`,
    `auxRight`), which the UI places in its phone body. On the generic
    Siemens keypad they hold only the keys the phone's board has
    (`boardKeys` in `site/features/boards.js`, from the boards pack): a missing side
    key is left out, a missing key in a row leaves its cell empty, and no
    PC key presses it. A phone's own keypad (S75, KE800, KE970) is drawn
    as it is;
  - actions: `selectPreset`, `useOwn`, `pickFiles`, `setDevice`,
    `setSiemensMode`, `start`, `restart`, `stop`, `forceStop`, `screenshot`,
    `record`, `setSound`, `micStart`, `setHud`, `setKeyboard`, `setHints`,
    `setTyping`, `plug`, the card pickers and `syncCard`, the downloads
    (`saveFlash`, `saveEfa`, `saveCard`, `retrySave`), `retryError`, `copyDiagnostics`, the serial log
    (`serialView`, `serialDownload`, `setSerial`), the board tables
    (`boards`, `boardLabel`, `boardStartups`, `panel`, `boardHasSdSlot`), …;
  - `bus`, the event bus `uiBus` (an `EventTarget`). Its events: `render`
    (the run state changed), `progress`, `net` (relay, cell or GPRS),
    `card`, `detect` (own-file detection), `cache` (a preset's cache
    changed), `serial` (the log grew), `note` (a file message), `error`,
    and the run's life below.
- **`site/features/settings.js`**: `bootSettings`, what the next Start boots with
  (SIM, operator, startup mode, GSM, relay, Show my number, nickname,
  IMEI, ESN, the clock's start; `rtcBase()` turns that into `-rtc base=`). The UI keeps its own remembered copy (`ui-settings`)
  and copies it in at mount and before Start (`U.pushSettings()`); `boot()`
  reads only `bootSettings`. The same file has `store`, the localStorage
  wrapper both sides use (a browser that blocks site data remembers
  nothing).
- **The vdom** (`ui/vdom.js`): views are plain functions returning
  `h()` trees; `patch()` brings the live DOM in line in place, so focus,
  caret, scroll positions and the moved-in emulator nodes survive every
  redraw. An element keeps one listener per event type for its life,
  calling the handler of the latest draw. Draws are coalesced to one per
  frame; a 250 ms tick redraws only for what is timed on screen (Please
  wait's animation, a run time or countdown when its second changes).

### The modules (`site/ui/`)

| Module | Holds |
|---|---|
| `main.js` | mount, the UI's state (`U.S`), the draw loop, layout, navigation (layers, menus, popups, history), dropdowns (an ARIA listbox), key handling, Start, Please wait, the run's life, the `?suite=` view |
| `prestart.js` | everything before Start: Phone emulator, Phones, Own fullflash, Device, SIM & network, Advanced, Memory card, Keyboard, Accessory |
| `running.js` | the phone body and its geometry (`bodyGeom()`, zoom), the status bar and the desktop top bar and panels, the controls and their screens (Screen zoom, Export, Diagnostics, Serial log), the network table, Stop and its popups |
| `stopped.js` | Phone stopped: the reason, the last screen with the Firmware EXIT popup, the downloads, Restart, Launch another phone |
| `help.js` | Help: one wide screen on desktop, a list of pages on the phone |
| `widgets.js` | the building blocks (title bar, soft keys, rows, buttons, info boxes, icons, pictures); every widget takes a `test` that becomes its `data-test` |
| `ctx.js` | `U`, what every module shares (bridge, snapshot, state, navigation calls); the remembered settings; `fontSafe()` |
| `format.js` | sizes, run times and data amounts as the UI writes them |
| `words.js` | the words that differ between the page in a browser and in the desktop or Android app (`hostWords(U.s)`, by `native`, `hostName` and `shell`), and What works by what the engine can do and the phone has (`worksWords(U.s, card)`: no mic without `micSupported`, as the Setup rows; no memory card where `cardSlot()` finds the running or picked phone without one, as the CX70) |
| `icons.js` | the pixel icons, as data URIs for CSS masks |
| `pictures.js` | every picture under `assets/`, preloaded once the start screen is up (the list is `tools/build/page-preloads.mjs`'s) |
| `fontcps.js` | the code points the S75 Medium and Small fonts draw; `fontSafe()` swaps or replaces the rest with "?" |
| `scrollbars.js` | the firmware's drawn scroll bar on every pane that overflows (native bars are hidden there) |
| `assets/` | `fonts/` (each face split in a core and a rest part, `scripts/split-fonts.py`), `fw/` and `crops/` (firmware pictures), `wait/` (Please wait's animation) |

## Layouts

`layout()` in `main.js` picks one on every resize, and the root
(`#ui`) gets its class:

- **Desktop** (`.lay-desk`): `innerWidth >= 1268 && innerHeight >= 621`.
  Before Start the Phone emulator screen is one wide screen (at most
  1120px wide and at least 812px tall where the window has room), centred
  58px from the top; its layered screens are the same size, and Keyboard,
  Accessory and Device are 396px popups. While running: the top bar
  (40px, 14px from the top, as wide as the phone body and never narrower
  than its content; with no network to show, as in the desktop app, its
  left group and the separator beside it are left out), the Running panel on the left and the Setup panel on
  the right (396px each, 14px in from the window), the phone body centred
  between them. Screens opened while running (Help, Serial log) are 1120px
  popups on a scrim below the top bar.
- **Phone** (`.lay-phone`): anything else. Screens, the status bar and the
  phone body are at most 480px wide and centred.
- **Landscape** (`.lay-phone.land`): the phone layout at least 560px wide
  and under 621px tall. The LCD and the keypad sit side by side under the
  status bar. A window at least 480px tall (a desktop window such as
  800×600, not a phone on its side) gets the body framed, 8px in from
  each side, with 30px side keys, and keys no taller than lets the screen
  take the window's height (down to 32px).

The UI's root is the window rounded down to even pixels (`round()` in
style.css), and everything inside is laid out in even pixels, so the 2×
pixel fonts never land on half pixels.

**The phone body** is computed by `bodyGeom()` (`running.js`): the LCD
scale, the key height, the side columns and the paddings, for the layout
and the zoom. `phoneBody()` hands them to the CSS as custom properties
(`--lw`/`--lh` the screen box, `--key-h`, `--pad-h`, `--pad-w`, `--tab-w`,
`--side`, `--pb-*`). The keypad is always seven key rows tall. On the
phone layout the body runs down to the window's bottom edge, except in a
window wider than the body (a desktop window under the desktop layout's
size, a tablet), where it gets a rounded foot and 7px under it (`.framed`). A side with
no keys for the board keeps its column, so the screen stays centred; a
side key that prints a word widens its columns on the phone layouts.
Zoom: Max (the largest that fits) or a custom step in 25% of device
pixels, remembered per layout (`ui-zoom*`); a custom step that no longer
fits draws at Max but stays saved.

## The run's life

The run state is `B.s.emuState`: idle, downloading, recovering (ESN),
booting, running. The UI's own phase (`__uiCtx.phase()`) is idle, starting
(Please wait), running or stopped. The bus events that move it:

- `firstframe`: the phone drew its first LCD frame. Please wait gives way
  to the phone; the run time starts (guest clock).
- `beforeexit`: the guest is about to go. The UI takes the last screen for
  Phone stopped before anything can touch the canvas.
- `exit` (`{ code, forced, lastLog }`): a guest ran and has gone, before
  or after its first frame. The UI shows Phone stopped with its reason
  (stopped by you, force stopped, turned itself off, quit unexpectedly,
  Firmware EXIT), except after a plain Stop or Cancel before the first
  frame, which returns to where Start was pressed.
- `startended` (`{ why }`): a Start ended with no guest (cancel, download
  or ESN error, an early return of `boot()`). The UI leaves Please wait for
  the screen Start was pressed on, and says "The phone couldn't start." if
  no popup said why.

A screen that has shown nothing but one colour for 20 s of guest time
(`B.s.blankScreen`; a file that is not the phone's firmware, run as is,
keeps the guest clock going, so the stall check never fires) gets a popup
once a run: "The screen is still blank.", that the file may not be
firmware for this phone. The run goes on, and the popup closes itself if
the screen lights up. Real firmware draws within 1–2.5 s (CX70, S75,
KE800, KE970 on wasm, 2026-12-01). Copy diagnostics' `litAt` is the guest
second of the first drawn frame.

A run ends by `exit` or `startended` only. A firmware EXIT (`exitReport`,
`window.__ui.exit`) is kept until the next Start. Restart reuses the last
run's flash and `.cfi-efa` (`boot({ restart: true })`), without
recalculating the keys. Closing or reloading the tab never asks.

## Navigation and keys

- Every screen, menu and popup pushes a history entry, except a popup
  that opens without a gesture (a stall, a card failure, an error) and a
  blocking error. Please wait has one too, so Back cancels a start made
  from the start screen, where no entry lies under it. The Android app's Back asks the UI first (the bus's
  cancelable `back` event), which closes such a popup itself. Back closes the topmost; during Please wait it stops or
  cancels the start. The page has no entry of its own, so at the top Back
  leaves the page, whatever the phone is doing. Each entry carries its
  depth (`history.state.ui`): a Back that skips several entries closes as
  many things, and the browser's Forward onto an entry whose screen has
  closed is undone at once.
- The topmost popup, else Please wait, else an open menu, else the top
  layer is modal: everything outside it is `inert`, the phone included.
  Inert covers focus and the pointer only. Physical keys still go to a
  running phone under an open screen (Serial log, Help, Controls, …), as
  the spec's "keys keep going to the phone" asks, unless a text field or a
  Tab-focused control has them (below); only a popup, Please wait and an
  open menu keep every key from it.
- Esc closes the topmost dropdown, menu, popup or screen (or leaves the
  fullscreen view) and is never sent to the phone; an Esc within 500 ms of
  one is swallowed. A Tab-focused control keeps the keys; Esc gives them
  back. Pointer clicks don't focus controls. Closing a screen or popup
  returns focus to what opened it, found again after the draw
  (`focusRef()`), unless it opened without one.
- During Please wait every key but Tab and the focused Stop's Enter or
  Space is kept from the phone; browser shortcuts keep their default.
- Errors and file notes are popups, their text made font-safe. Errors a
  reload can't fix (`setError(msg, { final: true })`: no cross-origin
  isolation, a bad `?dist=` or `?suite=`) say "The emulator can't run on
  this page." with no ✕ and no soft keys. An error with a retry
  (`setError(msg, { block: true, retry })`, the apps' qemu that did not
  answer) offers Retry only (`retryError`), and a save that failed says
  "<name> wasn't saved." with Retry (`retrySave`) and OK. In the apps,
  whose save dialogs leave no sign, a save that went through says
  "<name> saved." in a popup that closes itself after 3 s (`closeAfter`).
- A popup with no title takes the screen's under it, read at each draw, so
  a run time in it goes on; a popup's run time leaves out "· slow".
- A second Folder on your disk or Choose another folder… while the page's
  folder picker is open does nothing. Chromium refuses a second picker
  with a `NotAllowedError` ("File picker already active"), which is no
  missing permission: where the page has no picker of its own open (it
  forgets one when its window gets the focus back, as once a picker
  Chromium lost stayed "already active"), it says "A folder picker is
  already open." with Retry.
- An own fullflash under the smallest flash of any board (32 MiB) is
  refused when it is picked; one that is not its board's flash size
  (`boardFlashSize`) is said so when the device is known, and refused at
  Start.
- Saved files are named after what they came from, then the date and
  time, with no spaces: the flash's or card's own name (`S75v40lg1-20261130-132823.bin`),
  the phone for screenshots, recordings and the serial log
  (`siemens-s75-20261130-132823.png`).
- A phone key let go sooner than 40 ms after its press is held 40 ms of
  the phone's own time (`MIN_HOLD_MS`, the timed key queue): the CX70
  misses shorter presses.

## Test hooks

- **`data-test`**: `start` (Phone emulator), `start-here` (Start on the
  setup screens), `start-confirm`, `start-phone`, `stop`, `stop-confirm`,
  `force-stop`, `open-controls`, `options`, `ok`, `retry`, `cancel`,
  `own-fullflash`, `own-row`, `preset:<id>`, `clear-cache`, `row-card`,
  `row-sim`, `row-adv`, `row-kbd`, `row-acc`, `show-number`, `sound`,
  `mic`, `record`, `screenshot`, `save-flash`, `save-efa`, `save-card`,
  `save-screen`, `refresh-card`, `refresh-confirm`, `card-read-only`, `copy-diagnostics`, `serial-log`,
  `restart`, `launch-another`, `lcd`, `keypad`; and the file pickers,
  in the document from mount: `fullflash-input`, `card-image-input`.
- **`window.__ui`** (app.js, rebuilt on every `render`): `state` (idle,
  downloading, recovering, booting until the first LCD frame, running),
  `mode`, `device`, `preset`, `file`, `detect`, `ready`, `error`,
  `exitCode`, `slow`, `stalled`, `progress` (`{ msg }`: the step under
  way), `noEfa`, `bank`, `serialTap`, `gprs`, `gsm`, `relay`
  (`{ state, number }`), `exit` (`{ type, code, fields }`).
- **`window.__uiCtx`** is `U`: `B` (the bridge, so `__uiCtx.B.s` is the
  snapshot), `S` (the UI's state: layers, popups, menu, zoom, run, …),
  `phase()`, `invalidate()`, `open(id)`, `back()`, `popup(spec)`,
  `pushSettings()`, `bodyGeom()`, `layout`, `land`.
- `window.__hud`, `window.__engine`, `window.__emu` (the engine),
  `window.__qemu` (the emscripten module, on wasm), `window.__qemutail`,
  `window.__boardCpu` and `window.__gprsNet` are app.js's (see
  [diagnostics.md](../web/diagnostics.md)).
- `tools/lib/page.mjs` drives the page as a user does (`pressStart`,
  `pressStop`, `loadOwnFlash`, `bootOwnFlash`, `setSettings`, `toBase`).
  `tools/checks/ui-acceptance.mjs` checks the UI (`SKIP_BOOT=1` without a boot,
  `--flash s75-v40` with one); `tools/checks/uidiff.mjs` compares the keypad
  geometry of two servers; `tools/checks/exitcheck.mjs` the Firmware EXIT path.

## Remembered (localStorage)

| Key | What |
|---|---|
| `ui-settings` | the SIM & network and Advanced settings, and Memory card's Read-only folder (JSON) |
| `ui-recent` | the recently started phones (JSON) |
| `ui-zoom`, `ui-zoom-custom` (desktop); `-phone`, `-land` suffixed on the phone layouts | the zoom and the last custom step |
| `ff-preset` | the selected preset (app.js); on the first visit with no `ui-recent` it becomes the first recent phone, once |
| `siemens-mode` | Own fullflash ▸ Siemens keys |
| `siemens-esn-v1` | ESNs a brute force found, keyed on IMEI + stored key |
| `kbd-keyboard`, `kbd-variant`, `kbd-board:<board>`, `kbd-typing`, `kbd-hints` (`kbd-layout` is read once, from an older page) | the keyboard, its language, per-board choice, Type letters, Show shortcuts on keys |
| `opt-sound`, `opt-hud` | Sound, the performance HUD |
| `ser-wrap`, `ser-tail` | the serial log's Wrap lines and Follow |
| `gsm-relay-imsi` (and `gsm-relay-imsi-tab` in sessionStorage) | the relay's IMSI, so the phone number survives a reload |

The `ui-*` keys were `s75-*` until 2026-11-29. `ui/ctx.js` moves each
old key to its new name once, as it is evaluated (before `mount()` and
anything that reads them); a new key already present wins, and the old
one is removed either way.

## Decisions where the spec was silent

- Please wait uses the popup title style; it is the full width on the
  phone and 640px on desktop.
- The desktop Setup panel's Help is a "Help ›" row opening the Help screen
  over the run.
- While running, the Memory card section with no card is an info box
  "Card: None".
- Memory card's Read-only folder is a check right under Folder on your
  disk, shown whatever card is chosen: ticked before a folder is picked,
  the picker asks only to read it. Turning it off asks to write to the
  folder already picked; refused, it stays on. The screen's text says
  the phone's writes stay on the card and to save the card image
  ("Memory card" under Export) to keep them. While running, the card box
  adds "Mode: Read-only" and "Phone writes stay on the card, not in the
  folder."; Refresh contents asks "Refresh the card?" (Refresh, Cancel)
  when the phone has written to the card, which it would drop
  ([sd-card.md](../web/sd-card.md#read-only-folder)).
- Online now shows only its label until the relay's first list.
- Icons are data URIs (`icons.js`): the dev server (`serve.mjs`) serves
  `.svg` as octet-stream, which breaks CSS masks.
- The phone status bar has a 2px black border, as the mock's island.
- Keyboard and Accessory before Start on the phone have Start and ✔ like
  the other setup screens; the desktop popups keep only their keys.
- Esc on a Tab-focused phone key only takes the focus off it. Enter and
  Space still press it.
- A landscape message popup that would scroll at 300px widens to 480px
  (`.lw`).
- The keypad, the side keys and the HUD keep the page's system font, not
  the firmware's (the owner's).
- Copy diagnostics' `viewport` reports the window, dpr, layout and the
  LCD and keypad boxes.

## Known gaps

- The status bar's network states ("Network: offline mode", …) reach a
  screen reader only as the picture's `aria-label`; network changes are
  announced only as far as app.js's own `say()` does.
- An open listbox swallows the keys itself rather than through app.js's
  `takesText()`.
