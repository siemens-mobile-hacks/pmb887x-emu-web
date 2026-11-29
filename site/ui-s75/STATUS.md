# S75 firmware UI: status

The page is the S75 firmware UI, following `doc/s75-ui-handoff/`. It is the only UI: there is no `?ui=new` flag and no toggle, and the old control panel is gone (markup, CSS and code).

**How it is built:**
- `site/index.html` holds only the emulator's own nodes (`#lcd` in `.lcd-wrap` with the HUD, `#keypad`, the two aux key columns) and the live region. `app.js` mounts `site/ui-s75/main.js`, which places those nodes in its phone body.
- `app.js` runs the emulator, boards, card, GSM, keyboards and typing. It hands the UI a bridge: a state snapshot (`B.s`), actions, and an event bus.
- The settings the next Start boots with are a plain object, `bootSettings` in `site/settings.js`. The UI writes it (`pushSettings`, from its own remembered `s75-settings`), and `boot()` reads it.
- The UI draws from the bridge with a small vdom.
- `?suite=` runs a test image with no board and shows Running, the LCD and Stop.

## Stages (README section 10 build order)

1. **Layouts and screens before Start: done.**
2. **Running and status bar: done.**
3. **Phone stopped and Restart: done.**
4. **Zoom: done.**
5. **Per-board keyboards and the Russian Type-letters rule: done.**
6. **Online now with the relay: partial.**
   - The page side is built: the box states, the two-line fit, Show more/less, sorting and nicknames.
   - It is hidden unless `relayOffered()` is true **and** the relay object exposes presence (`relay.online`, `relay.setPresence`).
   - The relay protocol has no presence frames yet, so nothing feeds it. Online now therefore never shows today.
   - Show my number and Nickname are stored and shown before Start, but are not sent anywhere.

## README areas

### 3. Layouts: done
- Desktop is used when `innerWidth >= 1268 && innerHeight >= 621`. Anything else gets the phone layout.
- In the phone layout, screens, the status bar and the body are at most 480px wide and centred.
- Landscape (≥560px wide, under 621px tall): the LCD and keypad sit side by side under the status bar.
- Desktop:
  - pre-start is the wide 1120×812 screen at top 58;
  - while running there are two 396px docked panels, the centred phone body, and the top bar following the body width (minimum 448px);
  - pre-start Keyboard, Accessory and Device are 396px popups.

### 4.1 Before Start: done
- Pick a phone: up to 3 recently used phones, filled with the suggested S75v40, CX70v56 and EL71v41. A first visit selects S75v40.
- Recent order changes only at Start.
- The own-file row is pinned above when there is one.
- All phones › N opens the Phones screen: brand tabs (from preset labels), search, the top phones, a dotted divider, then the rest sorted.
- Options menu (012): Start, Clear cache, Clear all cached (with sizes), Own fullflash…. ✕ and Back close only the menu.
- Desktop: inline list, the Clear cache small button on a cached selected row, and Clear all cached with its total.
- Selected-row second lines: download, cached, partly downloaded, and no browser cache.
- Setup row values:
  - Memory card: None, folder or file name, or No slot (disabled);
  - SIM & network: Virtual / No SIM / Off / Changed;
  - Advanced: Default / Changed;
  - Sound and Mic: On / Off;
  - Keyboard: full name; it moves to line 2 when it doesn't fit;
  - Accessory: hidden for boards without one.

### 4.2 Own fullflash: done
- Info box with File, Size and Detected ("Detecting device…" while reading).
- Choose another… and Remove; Phone: Device ›, with a substitution second line.
- Siemens keys: the three radios, plus Clear ESN cache when something is cached.
- LG: the EFA section with its warning, or the EFA info box with Choose another… and Remove.
- Screen-reader labels per README 11.
- Device (011): the three intro texts, search, and a list sorted by brand family then model.
- A model with no board opens Device automatically.
- Dropping a .bin on the page opens Own fullflash; dropping a .cfi-efa adds the sidecar.
- Desktop 090 uses three columns.

### 4.3 SIM, network and Advanced: done
- MCC and MNC are separate fields. Every setting is remembered in `localStorage` (`s75-settings`).
- Fields are checked on blur and Enter, with a popup titled by the section. Back or ✕ skips the check.
- Dependent rows are disabled, with "Needs …" second lines.
- Without `relayOffered()`, the relay rows are hidden.
- Restore defaults appears whenever something is changed.
- Brute-force ESN disables IMEI and ESN and shows the code's values.
- A bad value at Start: the popup's OK opens the screen holding it, scrolled to the field.
- Desktop 089 has three columns.
- Settings are copied into `bootSettings` (`site/settings.js`) at mount and before Start; `boot()` reads only that.

### 4.4 Memory card: done
- None / Folder / Image radios; tapping one with nothing picked opens the picker.
- The "Chrome, Edge" / "(PC only)" line.
- The 040 folder-refused popup with Retry.
- The empty or too-big image popup.
- Desktop 105: three columns, with the folder or image info boxes.
- The 039 no-slot popup at Start, with Start and Cancel.
- Refresh contents (041/042, README 4.4 and 11):
  - The Syncing popup (name, `xch` picture, "Card: …" status) closes itself on success. A refresh pressed while a background pull runs waits for it, then runs.
  - A failed refresh raises the same failure state as a background pull (`cardFails`, `cardRetryAt`): the "Sync: failed, retry in N s" row and the amber card icon, until a sync succeeds.
  - Its popup names the step that failed: saving the phone's changes ("The phone's changes stay on the card.") or reading the folder ("The folder's new files didn't reach the phone."), from which step of `cardPush` threw. "Trying again in N s" counts down to the real next try.
  - app.js retries the whole refresh on that schedule (6, 12, 24 s…) at most 3 times, then the background schedule only saves the phone's changes. A read failure after the last retry says "Press Refresh contents to try again." One schedule: a new Refresh contents replaces a waiting retry.

### 4.5 Help: done
- The phone list of pages (029–034) and the desktop's condensed 108.
- The About host sentence appears only with a relay.
- Copy diagnostics changes to "Copied" or "Clipboard blocked" for 1.6 s.

### 4.6 Starting: done
- Please wait on the solid cover, with the firmware name strip and the four-circle bounce (frames generated from `s75_wait_4x_300.png`).
- Covers Downloading (firmware or emulator), Recovering ESN and Booting, including the two Booting small prints and "Still no picture after 60 s.".
- The bar keeps its space when the total is unknown.
- Cancel and Stop return to the screen Start was pressed on, and to Phone stopped for a Restart.
- Download failed is a popup with Retry and OK.
- Booting ends on the first LCD frame (a new `firstframe` event from app.js).
- The stall and Stopping popups also run during Booting, titled "Booting".

### 4.7 Running: done (Online now partial, see stage 6)
- Phone status bar:
  - signal picture by state, number (50% while the relay is down), GPRS slot, centred run time, mic, sound and card icons, white ⌄;
  - the whole bar opens the controls.
- Recording bar: red square, time and Stop recording.
- Controls: Stop phone (asks first: 113/114), the icon row (Screenshot, Record with elapsed time, Fullscreen), the Network box, Audio ("Tap to start" while audio is suspended), Memory card, and the Setup rows.
- Stop phone reads "Stopping…" and is disabled for 5 s, then the Stopping popup appears (Force stop / Wait).
- 047 Phone not responding: counts up on its own wall clock and closes when the guest resumes. Wait snoozes it for 15 s.
- A stalled guest's Stop force-stops at once.
- Slow guest: the title gains " · slow".
- Fullscreen shows only the body, with a white ✕ and the recording square.
- Desktop: Running and Setup panels, top bar, and the serial log as a 1120px popup.

### 4.8–4.10 Network, GPRS icon, run time: done
- The Network, GPRS, Data and Phone number rows follow the README 6 table:
  - Searching vs No network (a run that has registered once);
  - Offline / Test mode;
  - relay connecting, online and offline, with a "retry in N s" countdown;
  - GPRS connecting, online with the 540/541/542 arrows, offline with the `shortReason`, and "waiting for the phone".
- Run time uses the guest clock (`_wasm_vclock`) from the first frame, formatted m:ss / XhYY / Xh, with spoken `aria-label`s.

### 4.11 Setup screens: done
- Screen zoom, Keyboard (an ARIA listbox: arrows, Home/End, type-ahead, Esc), Accessory (radios on the phone; field plus eject plus swap list on desktop), Export (Flash, EFA for LG, MMCard image), Diagnostics, and Serial log.
- Serial log Options: Copy shows "Copied" for 1.2 s, then closes; Download, Wrap lines and Follow close at once.

### 4.12 Phone body: done
- Graphite body with the earpiece slot and 40px (desktop) or 12px (phone) side columns. An empty side keeps its column.
- The LCD takes the height the keypad leaves.
- Tested with the S75 board. Other keypads use the same keypad DOM and CSS vars, but were not booted.

### 4.13 Phone stopped: done
- Reasons:
  - stopped by you;
  - force stopped (stall, or "It didn't stop when asked.");
  - turned itself off (code 0);
  - quit unexpectedly;
  - Firmware EXIT (popup over the last screen, a toggle with "Show/Hide the details", fields from `parseExit` rows).
- The last screen is captured on the `beforeexit` event, with a Last screen PNG download.
- "No screen yet." when the phone never drew.
- Download warning, Flash, EFA (LG), MMCard image.
- Restart:
  - reuses this run's MEMFS flash and `.cfi-efa`, via `boot({ restart: true })` in app.js;
  - the keys are not recalculated, and the mic restarts.
- Launch another phone.
- Report: Serial log and Copy diagnostics.
- The leave-page warning is active while running, and on Phone stopped until Flash is downloaded.
- Desktop 103/104: an 840px two-column screen.

### 5. Status bar: done
- Phone: 46px. Below 390px the icons are dropped; below 370px the number is too.
- Desktop top bar: 40px, with separators and the firmware name cut with "…".
- Alignment (owner, README 5 as rewritten): both bars are three zones (`zones()` in running.js). Each side zone also holds the other side's group, hidden, in the same grid cell, so in the centred layout the sides are equally wide and the middle sits on the bar's centre.
- `afterDraw` → `barFree()` decides per bar: the middle is centred on the bar only when it fits there whole, beside the wider side group: the run time at its "00h00" slot and the firmware name uncut (its `scrollWidth`). Otherwise the bar gets `.zfree`: the side groups take their own width, the middle is centred in the room between them, and only then is the name cut with "…". The inputs are what is shown (number, card icon, name, bar width), never the time, so nothing moves as time passes.
- The run time has a fixed slot on both bars (README 11, "Status bar slots"): `--rt-w`, the width of "00h00" in bold S75 Medium, measured once with the font in. On the desktop bar the time is right-aligned in its slot, so the name and separators stay put; on the phone bar it is centred.
- The desktop top bar is as wide as the body, measured from `.deskbody .pbody` after the draw (at least 448px): 620 = 620 at Max, 448 against a 312px body at 50%.
- The phone bar's 8px/4px edges are kept: the left group carries the extra 4px in both zones.

### 6. Behaviour: done
- Zoom counts device pixels.
- Max is not snapped and has no lower limit.
- The custom list runs in 25% steps up to what fits.
- The default custom zoom is 200%×dpr or the largest step that fits.
- A custom zoom that no longer fits draws at Max but stays saved.
- Everything recomputes on resize and on dpr change.
- At custom zoom the body shrinks to its content.

### 11. Behaviour the frames can't show: mostly done
- Done:
  - Esc closes the topmost dropdown, menu, popup or screen and is never sent to the phone. An Esc within 500 ms after one is swallowed.
  - A Tab-focused control keeps the keys; Esc gives them back.
  - Pointer clicks don't focus controls. A click outside a text field blurs it (Back and ✕ blur it without the check).
  - Popup Enter presses the safe key. Blocking errors have no ✕ or keys.
  - History: every screen, popup and menu pushes an entry, except a popup that opens without a gesture (it closes on Back without one) and a blocking error popup, which adds none, so Back leaves the page (README 11). Back while running asks 113, during Booting is Stop, and does nothing on Phone stopped.
  - Errors and `setNote` file messages become popups, made font-safe with the fonts' code points (`fontcps.js`).
  - Mic is asked at Start; the mic-refused popup has Retry.
  - Hidden Record or Fullscreen without browser support; Accessory hidden on builds that can't plug.
- Not done:
  - the "Network: offline mode" status-bar labels go only to the `aria-label`;
  - screen-reader announcements of network changes beyond what app.js already says;
  - the `takesText` change for an open listbox (the UI swallows the keys itself instead).

## Decisions where the spec was silent

- **Desktop Phone emulator height.** The pre-start wide screen is fixed at 812px (min with the window). Layered wide screens (Own fullflash, SIM/Advanced, Card, Help) are the same size, as 005 and 105 show; 089 draws shorter.
- **Desktop Setup panel's Help** is a "Help ›" row opening the 108 screen over the run.
- **Wide screens while running** (Help, Serial log) are 1120×640 popups on a scrim.
- **Memory card section with no card** while running shows an info box "Card: None".
- **Online now** is hidden entirely until the relay exposes presence (see stage 6), rather than showing an empty box.
- **Please wait title** uses the popup title style. Its box is full width on the phone and 640px on desktop.
- **A run's end** is two events only: `exit` when a guest ran (before or after its first frame), `startended` when a Start ended with none (cancel, download error, ESN error, early return).
- **The old `?vp=1` probe** is gone with the old layout. Copy diagnostics' `viewport` now reports the window, dpr, layout and the LCD and keypad boxes.
- **Icons** are embedded as data URIs (`icons.js`). The dev server (`serve.mjs`) serves `.svg` as octet-stream, which breaks CSS masks; nginx is fine, but this avoids depending on it.
- **Status bar** has a 2px black border, as in the mock's island.
- **Keyboard and Accessory screens before Start** on the phone have Start and ✔ like the other setup screens (QA round 1); the desktop popups keep only their keys.

## QA round 1 (fixed and verified)

Each was checked with a Playwright script at 390×844 dpr 3 (isMobile, touch) and on desktop, and by `tools/ui-acceptance.mjs` where it has a check.
1. **vdom listeners** (`vdom.js`): one listener per event type for the element's life, calling whatever handler the latest draw gave. A row that went disabled and back (CX70 ↔ S75 Memory card; No SIM ↔ Virtual GSM row) runs its action once per tap.
2. **Immediate download failure**: `onError` sees a run that was downloading and ended within 1.5 s, and shows 046 "The download failed." with the code's message (without the "Error: " prefix) as small print, Retry and OK; Enter is OK. Verified by aborting the preset fetch.
3. **`fontSafe`** reads `meta.json`'s alias keys too, and checks every SWAP target against the same set: `"a – b … c — d → e ☃"` gives `"a – b … c – d → e ?"`.
4. **Mic refused**: the popup is `keep: true`, so the first frame doesn't close it. Seen still up after Running with Mic on in a headless browser that refuses it.
5. **Keyboard and Accessory before Start** on the phone: Start and ✔ on the left (desktop popups unchanged).
6. **`B.useOwn()`** and **`B.usePreset()`** re-sync the keyboard: own S75 → CX70 → own row gives `s75` again.
7. **Accessory Disconnect** is "None" (field and row), and the eject button hides.
8. **Labels**: "Open the controls", "Close the controls", "<model> screen" on the LCD (`role=img`), "Memory card: <name>", and the Network rows' picture alts ("Registered:", "Connected to:", "sent", "received"), no aria-hidden summary.
9. **Smaller**: Remove falls back to the preset picked before (Start stays enabled); Detected shows the detected model (S66), not the substitute; at most three recent rows, a phone picked from the list takes the third until Start.
10. **Scroll bars** (`scrollbars.js`): a drawn `.vs` (2px track, 6px thumb) on `.sb`, `.ddl`, `.plbox`, `.exf` and `.menu`, shown only while the pane overflows; native bars hidden on those panes. Placed after every draw and on scroll.

Left as they were, as asked: the Esc swallow after closing a list or menu, and the short Booting.

Old-UI acceptance after these fixes, before the old UI was removed: `SKIP_BOOT=1 node tools/ui-acceptance.mjs` 156/156.

## One UI (owner decision)

- **Flag and switch removed**: `index.html` loads `style.css` and `ui-s75/s75.css` and holds only the emulator's nodes; no `html.ui-s75`, no `UI_NEW`.
- **Old controls removed**: the old status pill, dock, sheets, Firmware/Run panels, setup panel, LCD overlay, EXIT overlay, network badge DOM, fullscreen button, `?vp=1` probe and their listeners are gone from `app.js` (5041 → 3842 lines); their CSS is gone from `style.css` (1222 → 342 lines; what is left is the keypad, the side keys, the LCD box, the HUD and the base rules). Keypad screenshots of S75, KE800, KE970 and CX70 on phone, desktop and landscape are pixel-identical before and after the CSS removal (one pixel of hover noise on one image).
- **State instead of hidden fields** (`app.js`): `selectedPreset`, `ownDevice`, `siemensModeVal`, `kbdId`/`variantId`, `typingOn`/`typingWhy`, `hintsOn`, `hudOn`, `serOpt`, `soundOn` and `recSupported` are plain variables; the progress step is `progStep` (`__ui.progress.msg`); Please wait words it from the run's state and the download and ESN counters. Boot reads `bootSettings` (`site/settings.js`). File notes are only `note` events.
- **localStorage**: every key keeps its name and meaning (`ff-preset`, `siemens-mode`, `kbd-keyboard`, `kbd-variant`, `kbd-layout`, `kbd-typing`, `kbd-hints`, `kbd-board:*`, `opt-sound`, `opt-hud`, `ser-wrap`, `ser-tail`, `s75-*`). One migration: on the first visit of this UI (no `s75-recent`), a remembered `ff-preset` becomes the first recent phone; `s75-recent` is written then, so it runs once.
- **`window.__ui`**: `state` is now "booting" from launch until the first LCD frame, then "running". It also has `preset`, `file`, `detect` (live), `progress {msg, pct}` (msg is the step: "downloading fullflash", "booting", "stopping"…), `stalled`, `noEfa` (an LG run without its EFA block) and `relay {state, number}`, for the tools that used to read the old DOM.
- **`data-test` hooks**: start, start-here, start-confirm, stop, stop-confirm, force-stop, open-controls, ok, retry, cancel, own-fullflash, own-row, `preset:<id>`, row-card, row-sim, row-adv, row-kbd, row-acc, sound, mic, record, screenshot, save-flash, save-efa, save-card (running and on Phone stopped), save-screen, refresh-card, copy-diagnostics, serial-log, restart, launch-another, lcd, keypad; and the file pickers, now in the document from mount: fullflash-input, card-image-input.
- **`?suite=`**: `suiteView()` shows "Running m:ss" (then "Stopped"), the LCD and Stop, nothing else. `tools/tcgisa.mjs` passes (1312/1312).
- **Small fixes found on the way**: a fullflash too small to read is "couldn't detect" instead of "Detecting…" forever; a file selection the rules reject no longer switches the mode to Own; `text-overflow: "…"` (Firefox-only) is `ellipsis`, so Chrome shows the "…" too; the HUD gets `--box-w`, so its type is sized off the screen box as on the old page.

## QA round 2 (fixed and verified)

1. **Landscape side keys.** The body row is now exactly the screen box's height (`grid-template-rows` on `.srow`), and the side-key columns stretch to it, so a long column (the generic Siemens board's seven keys) shrinks its keys into the box, as the old page did. Booted S75, CX70, SL65, EL71, KE800 and KE970 and measured each at 844×390, 740×360, 390×844 and 1280×900: no key outside the window on any. CX70, SL65 and EL71 in landscape: 7 keys in y 58–382 (35px keys; 30px at 740×360). SL65's square screen also shrinks them slightly on the phone (37px) and desktop (39px).
2. **Network row (028/074).** Each part is one no-break run (picture and text); parts are separated by ", " outside them, so the value wraps only between parts; ", retry in N s" is its own run. 028 at 390px reads "local, [0451] 127.0.0.1:8080, retry in 6 s" over three lines with no overflow. The GPRS row's "reason, retry in N s" works the same way.
3. **Alignment** rewritten to README 5 as it stands now (see "5. Status bar" above), and re-measured (table below).
4. **Run time slot**: fixed `--rt-w` ("00h00") on both bars.
5. **Phones screen** pins the own-file row on the phone too; tapping it picks the own file and closes the screen.
6. **Keys during Booting**: while Please wait is up, `onKeyCapture` swallows every key except Tab and the focused Stop's own Enter or Space (Esc also arms the 500 ms swallow). `app.js` also sends no physical key before the first frame (except under `?suite=`). Checked: Escape, 1, ↑, Enter and F1 dispatched during Booting reach none of `app.js`'s listeners.
7. **Card sync log** goes to the serial log as `[card] …` lines (still also to the console, which `tools/cardfoldercheck.mjs` reads); `cardStatus` is gone. Seen with a folder card: `[card] Card in sync with "cardfolder"`, `[card] card: 2 change(s) from the phone written to the folder`. `cardfoldercheck` passes.
8. **Top bar width** from the body's measured width.
9. **"Connecting to:"** with its colon.
10. **Dead code**: the stale `gsm-badge.js` header comment; and the `B.s` fields nothing reads (presetState, presetBusy, boardsLoaded, exitCode, lastLog, ranFlashName, exportsReady, cardSync, relayRun, engine, gprsShown, gprsBadge; grep of `site/ui-s75` and `tools/` first: the tools' `exitCode` reads are `window.__ui.exitCode` or `process.exitCode`).

QA booted KE800, KE970, EL71, CX70 and SL65 on all three layouts (round 2), and I booted them again on four sizes for item 1.

**Bars re-measured** (S75v40lg1.bin running, phone registered, number and card forced; full table in `scratchpad/qa1/bars2.out`, screenshots in `scratchpad/qa1/bars2/`). In every row the measured centre is 0.00px from its target, nothing touches, and over 3:12, 59:59, 1h42, 27h05 and 312h nothing moved (time slot, separators, name, mode):

| Bar | Number | Card | Middle | Name |
|---|---|---|---|---|
| phone 390 | no | no / yes | on the bar | – |
| phone 390 | yes | no / yes | free space | – |
| desktop 620 (Max) | no / yes | no / yes | on the bar | S75v40lg1, whole |
| desktop 448, KE970v10d | no | no / yes | on the bar | whole |
| desktop 448, KE970v10d | yes | no / yes | free space | cut "…" |
| desktop 448, SL65v49 (TIM) | no | no / yes | on the bar | whole |
| desktop 448, SL65v49 (TIM) | yes | no / yes | free space | cut "…" |

Acceptance after round 2: `SKIP_BOOT=1` 57/57, `--flash s75-v40` 89/89.

## Code review fixes

Bugs:
- **B1 Esc.** Every swallowed Esc pushes the 500 ms hold forward, every repeat Esc is swallowed, and the keyup of a swallowed Esc is swallowed too (`onKeyUpCapture`). A held Esc after closing a popup reaches none of app.js's listeners (checked with three repeats over 900 ms).
- **B2 Dropdowns.** A press anywhere outside an open dropdown's field and list closes it. The listbox takes only arrows, Home, End, PageUp, PageDown, Enter, Space, Esc, Tab and type-ahead; other keys go on as with it closed. Its options and pick handler are this draw's.
- **B3 Refresh contents.** See 4.4. Checked with a folder whose read fails: the popup, row and amber icon appear; "Trying again in 6 s", then 12 s after the first retry; once the folder reads again the next retry succeeds and everything clears. Two refreshes at once both run, one after the other.
- **B4** Own fullflash opens only when `B.pickFiles` took the selection (it returns true). One `.bin` with two `.cfi-efa` gives the popup and no screen.
- **B5** One live region: `#live-region` (app.js's `say`). The UI's own `role=status` region is gone.
- **B6** During Please wait, browser shortcuts (F5, F11, F12, Ctrl/Cmd/Alt combinations) keep their default and only stay away from the phone.
- **B7, B8, P3 Serial log.** app.js counts the log's bytes and newlines as they arrive (tap and poll alike; the poll now reads only what the log grew by). The card sync's lines are a list of their own, each with the log position it came at; the view, Copy and Download merge them in after the line the guest was printing. The EXIT scan sees only the guest's bytes. The view keeps its lines and appends only what came since; the line still being printed is the only one redrawn.
- **B9** A Start that ends with no guest and no exit (any early return of `boot()`) emits `startended`. The UI leaves Please wait for the screen Start was pressed on; if no popup said why, it shows "The phone couldn't start.".
- **B10** A reload over our history entries walks back to the base entry first.
- **B11** `B.micStart()` resolves the error (`{name, message}`). NotFoundError shows "No microphone found."; NotAllowedError keeps the permission text; others show the browser's message.
- **B12** The devicePixelRatio query is re-armed after each change; Last screen PNG, Clear cache and Clear all cached catch their failures and say so; `S.fullscreen` resets when a run ends; the serial Copy timer clears only "Copied"; the listbox reads its options live.
- **B13–B17 (tools):** `pressStart` handles the No-slot popup; `setDevice` and `setSiemensMode` throw on unknown values; efa-web checks `__ui.noEfa`; exitcheck measures `.exf` and checks that Start clears the dump; ui-acceptance sets settings through the UI, checks Booting with qemu up and presses Back, and has the file-pick, Siemens-keys, card-slot, export, device-sort and typing-table checks back. uidiff compares new against new.

Removed:
- Unused assets: the font faces no `@font-face` declares (Large, Medium Italic and Bold Italic, the Digits), the Tiny Bold Italic face nothing renders (and its `@font-face`), `meta.json`, `fw/0540-0542`, `fw/0592-0604`, crops `cap_l`, `cap_r`, `mid_toggle`, `work_label`, `work_tile`, `sb_signal` and the duplicate `ke970-wheel.webp`: 284 514 bytes. `fontcps.js` (4 161 bytes) replaces the fetched `meta.json`.
- 25 unused icons (with `chevron-7x11`), the dead `.sr`, `.tiny`, `.lcd-overlay` and `.exit-overlay` rules.
- app.js: the quit timer (the UI's Stopping popup owns the 5 s), the overlay strings (now a progress step), `showRelayStatus`, its own `fmtProgress`/`fmtMiB` and `store`, the bridge's `hud`, `gsmFor` and `inferDevice`, the doubled comment. `window.__boardCpu` stays: ui-acceptance's typing check reads it.
- The UI's dead code: unused imports, `onRunning`, `watchStartingStop`, `_icons`, `lastBlob`/`getBlob`, `showExit`, `stopping`, optional calls on static imports. Merged: the card status line and text, Copy diagnostics, the bars' left groups, the downloads (one `exportButtons({ captions, device })`), the two "no EFA block" popups. The last screen is encoded once. A second Stop during Please wait does nothing; the Stopping popup comes after 5 s (README 4.6).
- `gsm-badge.js` is now the GPRS state both sides use; its old `badgeView`/`bearerOf` and their tests are gone, with new tests for what the UI draws. `tapTable` is gone; its tests run on `typingTable`.

Performance (`scratchpad/qa3/perf.mjs`, draws per second of the UI, 5 s samples):

| | before | after |
|---|---|---|
| phone, Phone emulator idle | 4.0 (1.8 ms/s) | 0.0 |
| phone, running | 4.0 (1.8 ms/s) | 2.0 (0.8 ms/s) |
| desktop, Phone emulator idle | 4.0 (2.1 ms/s) | 0.0 |
| desktop, running | 4.0 (3.0 ms/s) | 2.0 (2.5 ms/s) |
| desktop, running, serial log open | 4.2 (3.2 ms/s) | 2.2 (2.5 ms/s) |

- The tick redraws only for what is timed on screen: Please wait's animation every tick, a run time or countdown when its second changes. Events were already coalesced into one draw per frame; the serial event now redraws only while the log shows.
- The scroll bars read every pane first, then write. `afterDraw` re-measures a bar only when what it depends on changes (number, card, icons, name, window, zoom, fonts).
- `iconUrl` is memoized; the ESN cache count is kept, not parsed per snapshot.

Quality: the wrong comments in app.js (boot's overlay, the run-state note) and running.js (the bar rule) are fixed; Clear cache is a sibling of its row, not a button in a button; `launchedAt`, `everRegistered` and `lastNumber` are set where the events arrive.

Verified after the review: `SKIP_BOOT=1` acceptance 82/82, `--flash s75-v40` 116/116; all 11 unit test files pass; cardcheck, cardfoldercheck, keysboot (3 modes), efa-web (with and without the sidecar) and exitcheck (16/16) pass; the reviewer's probes (`scratchpad/review_code/`) show the fixed behaviour; `BUNDLE_OUT=<scratch> bash scripts/bundle-dist.sh` builds and verifies (the bundle's `ui-s75/` is 416 130 bytes).

## QA round 3 fixes

1. **Refresh contents' picture**: `assets/crops/sync.png` is the corrected 14×14 arrows from the handoff, drawn at 2× (28×28).
2. **"Card sync failed" closes itself** once a later sync succeeds (`closeCardFailed` on the run's tick). Checked: the retry after the pull came back cleared the failure and closed the popup 8 s later.
3. **The desktop accessory swap button** is part of its list (`data-dd="acc"`): a second click closes it.
4. **Serial log Options → Copy** closes the menu 1.2 s later, if that menu is still the one open (060).
5. **Desktop Phone stopped** (103/104) is 840px wide.
6. **Firmware EXIT** (049/104) as the mock: `pop_x` at 2×, the headline and "The phone stopped itself." beside it, the fields in a two-column grid starting beside the icon's empty foot, the popup 8px in from the screen's sides and centred on it.
7. **Record video's red dot** is red: an icon's own colours are drawn over its text-coloured mask (`.px.pxc::after`).
8. **The card popups** (041/106/107) have the 1203 Memory card title picture. "Syncing card" is laid out as 041/106: the folder name in grey and the sync picture on green, "Syncing card" and the card's state below; 638px on desktop, the screen's width on the phone.

Polish: "Flash  64 MiB" keeps a 14px gap (`sized()`); `FW_SIZE` and `CROP_SIZE` match every picture's real size (0310 is 13×14, sync 14×14); on the last manual retry, "Press Refresh contents to try again." appears only after it failed; while a retry runs, the Sync row gives way to the sync under way. A one-line log says "1 line".

Screenshots, compared against the frames: `scratchpad/qa5/shots/` (049, 104, 103, 041, 106, 107, 004, 007; `cmp1.png`–`cmp4.png` put them beside the frames). After round 3: acceptance `SKIP_BOOT=1` 82/82 and `--flash s75-v40` 116/116, cardcheck and cardfoldercheck pass, unit tests pass.

## Code review round 2

**Bugs**
1. **A run ends by `exit` or `startended` only.** The busy→idle guess (`checkRunEnd`, `S.endedRun`) is gone; `watchRun` only notes when the guest launched and whether it was downloading.
   - A guest exit before the first frame goes to Phone stopped with its reason. `?qargs=-bogus-option-xyz` now ends on "The phone quit unexpectedly. Exit code 1. -bogus-option-xyz: invalid option".
   - A dump, or a Force stop, before the first frame shows on Phone stopped too. Only a plain Stop or Cancel before it just returns.
2. **The topmost popup, else a menu, else Please wait, is modal** (`syncInert`, run after each patch). Everything outside it is `inert`, the phone body included; only the live region and the file inputs are kept, and a menu keeps its screen's Back soft key. It is recomputed every draw, so closing it leaves no `inert` behind. An open menu also keeps every key but Tab and Esc from the phone. Checked over a running S75:
   - Tab: pop, pop, (browser), pop…;
   - focusing a keypad key fails; a click on it, 5, ↑, ← and Space send no key (0 sent);
   - after closing: no `[inert]` left, and a keypad click sends its key.
   - The reviewer's probes: Tab stays in the popup (A), Space doesn't pick a preset behind it (probe2), Tab stays in Please wait (probe3).
3. **The mic stops** when a Start ends with no guest (`onStartEnded`). Probe F: `micOn: false` after the failed download.
4. **The presets' cache rows** are read again after a download begins, ends, fails or is cancelled (app.js emits `cache`), when a Start ends and on Phone stopped. app.js's own `presetState` and its Cache API read are gone.
5. **A run that ends during Refresh contents** isn't a failed sync: `CARD_GONE`, or any error once the run is over, opens no popup and counts no failure. Card popups are `run` popups, closed on exit.
6. **Fonts**: text drawn in S75 Small is checked against Small (the EXIT fields, the top bar's name, the folder in the permission popup, the exit reasons' small print, an error's small print, the mic error). The card icon's `aria-label` has the real name.
7. Smaller:
   - the signal picture is part of `barIn`;
   - the accessory swap button is the list's field (`id="dd-acc"`, `aria-expanded`) and sets `S.ddActive`;
   - a save-only success keeps a "read" failure (`cardStep`), with its popup, the amber icon and the advice, until a whole refresh succeeds. The Sync row reads "failed" while no retry is due;
   - the stall popup reads `stallSince` once from the draw's snapshot;
   - `escHeld` resets on `blur` and `visibilitychange`;
   - a popup that opens without a gesture (`navigator.userActivation.isActive` false: a stall, a card failure, an error) gets no history entry. Back closes it and leaves the entry for what is under it.
8. Tools:
   - exitcheck compares the headline without its small print. Its fade checks are gone with the fade; "keeps the dump until Start" and "Start clears the dump" check `__ui.exit` and the EXIT popup (14 checks).
   - ui-acceptance:
     - "fills the width" is within 2px of `min(innerWidth, 480)`, and centred;
     - "slow warning shows, then clears" is back ("Running m:ss · slow", then plain);
     - the serial row needs 1 line or more, on a run with a folder card (the S75 itself prints nothing);
     - Esc is pressed only with a layer open, and one must close;
     - the screenshot is the canvas's 132×176, not the on-screen box (no HUD);
     - recording: Record → "Stop recording" and the recording bar → a saved `.mp4`/`.webm`.
   - bootbench stops with exit 1 when `__engine()` stays null for 15 s after the flash loads.

**Removed**: the booting bar branch and `progPct`; `fadeScreen` and its constants (README 666: "Phone stopped replaces the phone body"); `exportsReady`, the unused exit `why`; `U.start`, `U.say`, `U.popupKeys`, `binBase`; the record redraw timer; popup `wide`/`width`/`noClose`; the dead widget parameters; the keyboard variants' `taps` (the legend test now reads `typingTable`); the dead CSS rules (the reviewer's list, `.lay-phone .scrim > .wide`, `.exf .er .v:only-child`, the `:disabled` row rules) and the duplicates (`.stbar`, `.dd`); `--bg`, `--row-gap`, `--tab-min`, `--tab-max`; `assets/fw/0672.png`. `style.css` is `color-scheme: light`.

**Performance**: the stall, stopping, card-retry and card-failure helpers read the draw's `U.s`.

**Comments**: the card section (Refresh contents), `renderAccessory`, `micStart`, `main.js`'s run-end comment, `s75.css`'s icons path, keyboards.js's variant comment.

**Errors a reload can't fix (README 11, coordinator follow-up).** `setError(msg, { final: true })` marks them; the UI shows "The emulator can't run on this page." with the code's message as small print, no ✕, no soft keys, no "Reload" advice, and Esc, Enter, Space and Back leave it open. The flag also travels in the snapshot (`errorFinal`), for an error raised before the UI mounted.
- not cross-origin isolated; a bad `?dist=` or `?suite=` value (as before, now final);
- a `?dist=` whose build is missing or broken (`distBroken`): the prefetch's wasm failing, a HEAD check of its `qemu-system-arm.js` at load, or the loader import at Start. A Start already waiting on that download ends with the one popup;
- a `?suite=` file that can't be fetched or run;
- a `boards.tar` that answers with an HTTP error, or any boards.tar failure under `?dist=`. A network error keeps the "Reload the page." advice.
- bootbench stops with the page's own message: `nonexistent: the page can't boot: ?dist=nonexistent can't be loaded: …/nonexistent/qemu-system-arm.wasm: HTTP 404`.
- ui-acceptance covers all five (`?dist=..%2Fx`, `?suite=..%2Fx`, `?dist=nonexistent`, `?suite=nonexistent.bin`, a route that strips COOP/COEP): `SKIP_BOOT=1` is now 85/85 and `--flash s75-v40` 128/128. tcgisa (1312/1312), engine-prefetch-web and bootbench (s75, 1 run) still pass. Also checked by hand: the loader, wasm and boards.tar 404s under `?dist=dist`, and a normal load (no popup, engine ready).

Verified after round 2: unit tests, acceptance 82/82 and 125/125, exitcheck 14/14, cardcheck and cardfoldercheck PASS, bootbench s75 (1 run) ok, idle at 23.4 s.

Selectors: a crawl of the three layouts (every layer, a menu, popups, a run with a folder card, recording, fullscreen, zoom, a dump) left only the selectors for states it didn't reach (other boards' keys, the HUD's speed classes, Please wait, Phone stopped's reason, the online list, the cache buttons); each was checked against the code that makes it.

## QA round 4 fixes

1. **Landscape Please wait fits.** Its content is a scroll body (`.pwc`) above the soft keys, so Cancel/Stop stay on screen; in landscape the animation is drawn at 1× in a 96px box with less spacing. At 844×390 and 740×360, Downloading and Booting fit whole.
2. **Announcements resolve function fields**: `popup()` reads title (or its label), text and small through `val()`, as the draw does. No other place stringifies a spec field.
3. **Stop or Cancel before the first frame returns** to where Start was pressed, Force stop on the Stopping popup included; after a Restart, to the Phone stopped it was pressed on. `stopPressed` records `stopEarly` at the press; `onExit` goes by it (a firmware dump still shows Phone stopped).
4. **A first frame during that stop is ignored**: Please wait stays until the run ends, then it returns (QA's B2 now ends on Phone emulator).
5. **An Options menu leaves its screen's title bar and soft keys usable**: ✕ closes the menu, Back closes it.
6. **Focus returns after a popup closes**: `closePopup` clears inert before focusing. IMEI "123", Enter, Enter, "4" gives "1234"; Esc on the ESN check returns to the ESN field (see round 5 for which popups return to a field).
7. **Landscape Firmware EXIT**: 340px wide, centred on the last screen, so "Firmware EXIT" fits. The icon's empty foot hangs out of the headline row and the headline keeps 44px above it, so the fields start beside the foot when the headline is short and below it when it is long; they never overprint. Unchanged on the other layouts (exitcheck 14/14).
8. **Popups on the phone layouts are at most 480px**, 8px from the window (`.lay-phone .scrim > .pop`); the card sync picture band is 150px tall in landscape.
9. **The top layer is modal**: a popup, else Please wait, else a menu, else the top layer of any kind (`data-layer`: full screens, screens on a scrim, desktop popup screens). Nothing is inert with nothing open, so the running desktop panels stay usable. Checked: Tab stays inside desktop Keyboard, Accessory, SIM/Advanced and Memory card before Start, the phone's SIM, Keyboard and phone list, and the running Help and Serial log; no key reached the phone; nothing inert after closing.
10. **Phone Screen zoom** has its "Screen:" label.

- **Lost Please wait after a Restart (desktop)**: not reproduced. My own hold after Restart (75 s) and QA's `t3-runend.mjs` on desktop (with the own layer closed before step D, since C now returns to it) both kept Please wait and printed "Still no picture after 60 s."
- **Blocking errors** add no history entry (`noHist` is always set for them), so Back leaves the page, as README 11 now says.
- Landscape check (`scratchpad/qa6/land.mjs`, shots in `qa6/land/`): every screen and popup before Start, Downloading, Booting, the running screens and menu, 113, Stopping, card failure, card sync, Firmware EXIT and Phone stopped, at 844×390 and 740×360: inside the window, popups ≤ 480px and 8px in, soft keys visible, titles uncut. (SIM, network and Advanced is desktop-only.)
- After round 4: unit tests pass, acceptance 85/85 and 128/128, exitcheck 14/14.

## QA round 5 fixes

1. **Esc in the fullscreen view only leaves it** (README 4.7): the UI's key capture handles it before anything else, so it never reaches the phone or a screen under the view, whether the browser refused fullscreen or not. The view also leaves when `fullscreenchange` reports the browser left. Checked: desktop with `requestFullscreen` rejected, desktop in real headless fullscreen, the phone layout with it rejected (the controls under the view stay open), and the browser leaving fullscreen itself. No key reached the phone in any of them.
2. **Focus after a popup** (rule 1): it returns to what had focus when the popup opened, or goes nowhere. Only a popup that a field's own check opens as the field loses focus returns to that field (`U.blurField`, set by `field()` while its focusout check runs). Checked on a touch phone: after typing in MNC, a tap on Start opens 039 "No memory card slot", and closing it leaves the focus on the body, so no on-screen keyboard. A bad MCC, then a tap elsewhere, returns to MCC.
3. **Desktop Phone stopped is centred** in the room below the top bar, 58px from the top at least: at 1280×900 it sits at 133–797 (centred in 58–872), and at 1280×700 at 58.
4. **The landscape EXIT popup fits the window** (rule 6): it starts at the last screen's top (measured after layout, `--exit-top`), its height is capped at the window's less 8px, and its fields scroll inside. At 740×360 it runs 94–352 with the fields scrolling; at 844×390, 94–358; the title is whole at both.

- After round 5: unit tests pass, acceptance 85/85 and 128/128, exitcheck 14/14. Checks: `scratchpad/qa6/r5.mjs`, `r5b.mjs`, `r5c.mjs`; shots in `qa6/r5/`.

## QA round 6 fixes

1. **The desktop body fits at Max** (README 6): `bodyGeom()`'s desktop branch now takes the keypad (`7 × key + 36`) off the LCD's height, as the phone branch does. The Custom zoom list stops where a framed (`.shrink`) body still fits: on the phone layouts that frame is 6px taller at the bottom, which is what let 150% overflow a 430×932 KE800 by 4px. Measured at Max and at the largest Custom step, S75, KE800 and KE970: 1280×900, 1366×768, 1440×900, 1920×1080 (keypad now ends at 1044), 2560×1440, 390×844, 360×740, 430×932, 844×390, 740×360, 915×412: all inside the window (`scratchpad/qa9/fit.mjs`).
   - **Acceptance**: `fitChecks()` in `ui-acceptance.mjs` resizes the running page through ten of those sizes (Max, the top Custom step, and the landscape fullscreen view) for the S75 (phone page, 3× DPR) and, in a second boot, the KE800 (desktop page, needs `fullflashes/KE800-v11b.bin`).
2. **The landscape fullscreen view** sizes the LCD with the keypad beside it (the landscape geometry): 269×359 at 844×390, 246×328 at 740×360, instead of 20×26.
3. **022 under Brute-force ESN** shows the fullflash's own IMEI (`readIdentity`, read when the file is picked or detected, the mode chosen or the device set) and the ESN an earlier recovery found for its keys (`cachedEsn`, new in recalc.js); what isn't known shows "–", never the typed values. A recovery updates it. S75v40lg1 reads 490154203237518, CX70_FW56_clean 353541005952557; the ESN is "–" until recovered.
4. **The desktop Options menu** (102) is a 360px box over the bottom-left soft key, as tall as its items; the log stays visible.
5. **Messages use the new names**: "Pick “Recalculate keys” instead." (twice); the detection notes say "under Device" instead of "below"; "boards.tar failed to load." (the popup adds "Reload the page."). No other message names a removed control.

**Spec decisions**
- **Esc on a Tab-focused phone key** only takes focus off it and sends nothing (checked: the camera key focused by Tab, Esc, nothing sent). Enter and Space still press it (app.js's click path).
- **Landscape message popups** that would scroll at 300px widen to 480px (`.lw`, decided once per popup after its first layout).

**Polish**
- The landscape EXIT popup's head is compact: the ✕ alone (its empty top and foot cropped, 60px) beside the headline and "The phone stopped itself.", less air. At 740×360 the popup runs 94–268 with every field visible.
- Running desktop screens on a scrim are as tall as before Start (812px), so Help fits one screen at 1280×900 (716px of 716, no scrolling).
- Rule 1: closing a screen (Esc or Back) returns focus to the control that opened it, if one had focus; leaving fullscreen returns it to the Fullscreen button (found again by its label, since the view replaced it). Checked: Help row → Enter → Esc → focus on Help; Fullscreen → Enter → Esc → focus on Fullscreen.
- The Device list opens scrolled to the selected board (SL65 picked: visible, scrolled 422px).

- After round 6: unit tests pass, acceptance 85/85 and 130/130 (with the two fit checks), exitcheck 14/14. Checks: `scratchpad/qa9/fit.mjs`, `r6.mjs`; shots in `qa9/shots/`.

## QA round 7 fixes

1. **Focus comes back to openers that a redraw replaced.** An opener is remembered as a way to find it again (`focusRef()`: its `data-test`, id or `aria-label`), not as an element, and found after the draw (`refocus()`). This covers screens, popups, menus and fullscreen; dropdowns already return to their field by id. At 390×844, running, keyboard only, with a guard recording every key sent to the phone:
   - ⌄, Fullscreen, Esc: focus on Fullscreen. Esc: the controls close and focus is on ⌄. Esc: focus off. Nothing sent.
   - ⌄, Record video, Esc: the controls close and focus is on ⌄ in the recording bar. Esc: focus off. Nothing sent.
2. **022 after a reload**: `setMode()` reads the image's identity once own mode is on, so the first file picked after a load shows 490154203237518 (the ESN stays "–" until a recovery has found it).
3. **Recalculate keys' failure** says "pick “Run as is” under Own fullflash". A scan of every string in app.js, recalc.js, siemensfw.js, sdcard.js and the gsm and gprs modules found no other old location and no character S75 Medium lacks (beyond the dashes and quotes fontSafe swaps); the keypad hints' arrows aren't drawn in an S75 font.
4. **Running desktop Help and Serial log** start at top 58 under the whole top bar (its bottom is 54) and are `min(812px, window − 72px)` tall: 812 at 1280×900 (Help unscrolled), 696 at 1366×768 (Help scrolls).
5. **The body's paddings are bodyGeom()'s**: `phoneBody()` hands them to the CSS (`--pb-t`, `--pb-x`, `--pb-b`, and `--pb-sx`, `--pb-sb` for a custom zoom), and the Custom steps stop where the framed body still fits. In landscape the custom-zoom paddings are Max's, as they were. Fit probe: S75, KE800, SL65 at 3× and SL65, CX70, KE970 at 1×, all sizes, Max and the top step: all inside.
6. **Options menus from the keyboard** (012, 060/102): Enter on Options focuses the menu's first item (Start; Copy); Esc closes it and focus is back on Options (`data-test="options"`).
7. **Detected** always shows what detection found, in the info box and the Device intro; the pick is the Device row's. Picking SL65 for an S75 file keeps "Detected Siemens S75".

**Polish**
- An error split at " — " ends its first part with a full stop and starts its small print with a capital ("…to recover an ESN from." / "Pick “Recalculate keys” instead.").
- Serial log Copy with the clipboard refused reads "Clipboard blocked" for 1.2 s, then the menu closes.
- File and folder names (`.fname`) never break at their own hyphens; one too long for its line breaks at any character.
- The desktop Device popup keeps its intro and Search above a scrolling list, which opens on the selected board.
- Side keys at custom zoom keep their offset from the LCD's top as at Max (README 11, 688); no change was needed.

- After round 7: unit tests pass, acceptance 85/85 and 130/130. Checks: `scratchpad/qa9/r7.mjs`, `r7a.mjs`, `fit.mjs`.

## QA round 8 fixes (final round)

1. **Startup modes come from the board** (4.3). `boardStartups()` (`boards.js`) reads `[startup.*]` across the board's config chain. Advanced offers only those modes; the others are disabled with "Not on this phone". `boot()` starts a remembered mode the board lacks as Online, and the choice stays for boards that have it. "Changed" and the running network state go by the mode the run actually gets (`startupFor()`, `prestart.js`). With Offline remembered: S75 and CX70 show Online picked, Test mode and Offline disabled, and Advanced "Default"; KE800 and KE970 show all three with Offline picked and "Changed". A desktop S75 boots with Offline remembered and reads "Network searching…".
2. **Back during Please wait** stops or cancels first (`onPopState` checks the starting phase before layers) and leaves you on the screen Start was pressed on. Checked on the phone from SIM & network, Advanced, Memory card, Keyboard and Accessory (Downloading); on desktop from SIM, network and Advanced, Memory card and Phone emulator; and from Own fullflash during Booting (phone and desktop) and Recovering ESN. Each one returns idle with the same screen and history depth (`scratchpad/qa12/backall.mjs`).
3. **A failed folder read keeps the last agreed card state.** `CardSync.initialImage()` builds the new base and skip list locally and swaps them in only after the whole folder has been read and the image built. A new unit test in `tests/unit/sdcard.test.mjs` covers the sequence: agreed state, then a read fails, then the phone edits one file and deletes another, then a pull. The edit is kept with no `~phone` copy and the deletion applies. It fails on the old code. QA's `card/conflict.mjs` now ends with "PHONE EDIT" and no `a~phone.txt`.
4. **A side key that prints a word widens its column** on the phone layouts (`bodyGeom()` measures `.key-short` text at the column's smallest font, as `.tabs-wide` did). KE970: the columns are 30px on the phone and in landscape, and "MP3" (24px) sits inside; the S75's picture keys are unchanged.
5. **The accessory is remembered per board** (`accChoice`, `app.js`). Restart, Launch another phone and the next Start of that board keep it. Desktop S75: picking Boot box from None survived Restart and Launch another.
6. **Online now breaks only between entries**: each entry, with its comma, is unbreakable and the space after it is outside it. Two lines then ", …" with Show more; Show less shows them all. An entry wider than the whole box (16 wide glyphs) may break inside, as a last resort. The desktop Running panel stays 396px (`.panel > .scr { min-width: 0 }`). Checked with stubbed lists of 3 and 14 on the phone and desktop (`scratchpad/qa12/online.mjs`).
7. **Keyboard focus around the accessory field** (desktop): the swap button is keyed, so it stays the same element when Disconnect appears beside it. A keyboard pick from None leaves the focus on the field, and the next Enter reopens the list. Disconnect moves the focus to the field (on the phone, to the first Plug in radio).
8. **Stop recording from the keyboard** moves the focus to ⌄ in the restored status bar (or to ✕ in fullscreen). QA's `focus.mjs`: Enter on Stop recording leaves focus on "Open the controls".
9. **The Sync row waits for the 107 popup to close.** After the last full retry it reads "Sync: failed" with no countdown, while the save-only retry goes on unshown (QA's `card/deskfolder.mjs`).

**Polish**
- Small print always ends with a full stop (the Recalculate keys failure, both 046 messages, and any error small print, via `fullStop()`).
- While running, card names (info box, 041/106) use `.fname` and don't break at hyphens.
- Desktop Memory card with an image shows the name only in the info box (105/696).
- The "EFA sidecar was provided…" popup is titled "Own fullflash". The EFA is dropped on a non-LG phone. A rejected pick keeps the title of the screen it came from.
- Dropdown lists that would run past their panel open upwards, or are cut to the room and scroll (the accessory list at 1280×900 opens upwards).
- Phone number in the info box is at full opacity with the relay down; only the status bars dim it.
- `fmtData` picks its unit from the rounded value: "1.0 MiB" and "1.0 GiB", never "1024 KiB" or "1024.0 MiB".
- The UI redraws once a second: on the run time's tick while a guest runs, else on the wall clock's.

**Owner changes**
- **Keypad, side keys and HUD keep the page's font** (README 8). The coordinator's `.keypad`/aux rule is kept, and `.s75 .hud` undoes the root's crisp rendering. A new acceptance check covers the keypad, both side-key columns (with their hints) and `#hud`, before Start and while running: no element computes an "S75 …" family, `-webkit-font-smoothing: none` or `font-synthesis: none`.
- **Phone stopped, phone layouts** (4.13): reason, Download, Next, then "Last screen · m:ss:" with the picture (and the EXIT popup), then Report. Desktop 103/104 is unchanged. The landscape EXIT popup is now capped to the window under the title bar, not to the last screen's measured top, since the last screen moved down. Screenshots at 390×844 and 844×390 of 048, 049 (EXIT, broken S66) and 050 (force stopped) are in `scratchpad/qa12/` (`stop048-*`, `exit049-*`, `force050-*`). Tab order: Flash, Last screen PNG, Restart, Launch another phone, Serial log, Copy diagnostics. The leave-page warning is still armed.

**Results after round 8**
- Unit tests: all 11 files pass (sdcard 8/8 with the new case).
- Acceptance: 86/86 without boot and 132/132 with boot. That includes the new font check before Start and while running (143 elements each).
- One check changed: "an EFA alone onto a loaded .bin is kept" became "…onto a loaded S75 .bin: the .bin stays, the EFA is not kept", per the new rule.
- exitcheck 14/14, cardcheck PASS, cardfoldercheck PASS.
- QA repros:
  - `backdl.mjs`: Back cancels and leaves SIM & network open.
  - `card/conflict.mjs`: no `~phone` copy.
  - `focus.mjs`: focus is on ⌄ after Stop recording.
  - `card/deskfolder.mjs`: no Sync row while 107 is open, and "failed" after the last retry.
  - Item 7: `scratchpad/qa12/runchk.mjs`.
- Screenshots for items 1, 4 and 6 are in `scratchpad/qa12/`:
  - `startup-{phone,desk}-{s75,cx70,ke800,ke970}.png`
  - `side-{ke970,s75}-{phone,land,desk}.png`
  - `online-{phone,desk}-{3,14,14-open}.png`
- The fit probe for item 4 (`mp3.mjs`) puts every side-key label inside its key on KE970 and S75, on the phone, in landscape and on desktop. The acceptance fit checks pass.

## Files

- `site/ui-s75/`:
  - `main.js`: mount, state, render loop, navigation, popups, listbox, keys, history, Start, Please wait, the run lifecycle and the `?suite=` view;
  - `prestart.js`, `help.js`, `running.js` (zoom, the network table, the status bars' zones), `stopped.js`;
  - `widgets.js` (every widget takes a `test` → `data-test`), `ctx.js`, `vdom.js`, `format.js`, `icons.js`, `scrollbars.js`, `s75.css`;
  - `fontcps.js`: the code points S75 Medium and Small draw, made from the handoff's `assets/fonts/meta.json` (which stays in the handoff only);
  - `assets/`: `fonts/` (the five faces the CSS uses), `fw/`, `crops/`, `wait/`: only what the page references.
- `site/settings.js` (new): `bootSettings`, `BOOT_DEFAULTS`, and the `store` (localStorage) that app.js and the UI share.
- `site/gsm-badge.js`: the GPRS state the UI draws (`gprsShown`, `gprsBadge`, `gprsView`, `shortReason`), unit-tested; app.js and running.js both use it.
- `site/index.html`: only the emulator's nodes, the live region and the two stylesheets.
- `site/style.css`: the keypad, side keys, LCD box, HUD and base rules only.
- `site/app.js`: the emulator without any UI of its own, the bridge (`uiBridge`) and the UI's import.
- `site/keyboards.js`: `typingTable` (Russian and Latin taps on every keyboard); `tapTable` and the old `.phone-panel` tab rule are gone.
- `tools/lib/page.mjs`: `sel`, `setSettings`, `toBase`, `pressStart`, `pressStop`, and `loadOwnFlash`/`bootOwnFlash` on the new UI.
- `tools/ui-acceptance.mjs`: rewritten for this UI (below); the other page-driving tools are ported (below).

`scripts/bundle-dist.sh` was updated by the coordinator (QA round 2), not by me: it lists `settings.js` and the `ui-s75/` tree (without STATUS.md), and adds `gsm-relay.js`, `mic.js` and `sdcard.js`.

## Testing

- **`tools/ui-acceptance.mjs`**, rewritten for this UI (README sections 3, 4, 5, 6, 11, the HUD, `?suite=`, old keys, and a real boot):
  - `SKIP_BOOT=1 node tools/ui-acceptance.mjs`: **82/82 passed** (after the code review).
  - `node tools/ui-acceptance.mjs --flash s75-v40` (`/workspace/fullflashes/S75v40lg1.bin`): **125/125 passed** (after code review round 2). This covers Please wait, `__ui.state` going booting → running, the banked clock, the status bars' centring, the controls, zoom, export, the live HUD, desktop mid-run, Stop → Phone stopped → Restart → Launch another, and a run with GSM off.
  - Dropped from the old 156 checks, because their subject is gone:
    - the dock and sheet geometry, the status pill and its 32/56px row, the recording pill;
    - the thin-edge-tab and screen-box arithmetic of the old phone column;
    - the Firmware panel's lock and focus rules, and `?vp=1`;
    - the network badge's SVG states.
  - Replaced by checks of README 3 (layouts and breakpoints), 5 (bar alignment) and 6 (run time, zoom, keypad fit).
- **Status bar alignment (owner request)**: measured in each case:
  - phone 390px: with and without a card, the time is 0.00px off the bar's centre;
  - phone with a number, at 0:0x and 27h05: falls back to centring between the groups, as amended;
  - desktop: the middle group is 0.00px off centre with and without a number and a card;
  - the 448px bar with KE970v10d and SL65v49 (TIM): 0.00px off centre, and with a number the name is cut first.
  - Screenshots: `/tmp/claude-1000/-workspace/ad988ff3-6515-486a-bb83-702337bc294a/scratchpad/qa1/bars/`.
- **Other tools, ported to `data-test` and `tools/lib/page.mjs`**: 42 files. All pass `node --check`. `lib/page.mjs` gained `leaveStopped` and `clickControl`. Results against :8080 with S75v40lg1.bin unless noted:
  - **Passed:** smoke, tcgisa (1312/1312), iotrace, iotrace2, execdump, tracedump, iorec, tracebuf, conlog, vclock, serialwatch, dsplive, wshot, syscallprobe, threadmap, wprof2, modfloor, loadbench, ab, bootmatrix, bootcheck (s75 and ke800), verify-boot, keysboot (recalc, as-is, recover-esn), detect-web (13/13), efa-web, uidiff, recprobe (SL65), audioprobe, cardcheck, cardfoldercheck, keylag, uibench, bootbench, idlebench (`--quick`, plus a full run), scenebench (`idle` with rr_ff_el71_stock.bin), gsmcheck (GSM on and off), exitcheck (14/14 after code review round 2, broken S66), engine-prefetch-web, preset-web (22/22, a real 128 MiB download), session and ctl.
  - **Ran, failed for a reason that isn't the port:** compare-lcd is 7.71% off its reference. The reference shows "Network search" and a 2091 date; today's boot registers on the GSM cell and uses the host date. The reference needs re-taking.
  - **Partly run:** lockstep-wasm. The wasm leg ran (282M insns); the native leg needs `libcapstone.so.5`, which isn't installed, and `--no-ref-check`.
  - **Not run:** ffboot (needs Firefox and `../bts-emulator/gprs-gw`) and gprscheck (needs the gprs-gw checkout and EL71v41lg91.bin).
  - **Checks dropped with a reason:**
    - efa-web: the "No EFA block" pill caption. The UI doesn't show it; `__ui.noEfa` now says it.
    - exitcheck: the brightness-while-fading samples (the fade is gone), the "Ready to boot" overlay, `#status-caption`, and the 11px/75% fit of the old EXIT card. Phone stopped now shows the dump as a popup over the last screen.
    - engine-prefetch-web: "prefetch shown in the idle pill" became "prefetch in flight", since the UI shows nothing while it prefetches.
    - preset-web: the file-input-absent and option-label checks.
  - A stale `tools/session.mjs` daemon (about 16 h old, idle) was stopped with `ctl.mjs quit` during the session test. Restart it if it was in use.
- **Grep**: no old control ids are referenced in `site/` or `tools/`. The only matches are ui-acceptance's own check that those ids are absent, and `#lcd`/`#keypad`/`#hud`/`#live-region`, which are the emulator nodes the UI still uses.
- **Other checks:**
  - `node --test tests/unit/*.test.mjs`: all 11 files pass.
  - The earlier QA scripts t3, t5 and t13 show no page errors.
  - t1 stops where it presses Esc twice within 500 ms on the Keyboard screen: that is the Esc swallow left as it is.

## Known gaps

Still open after the last QA round:
- Online now and presence need relay protocol work (stage 6). The box's two-line fit and Show more are checked only against a stubbed list.
- The accessory choice per board lives for the page's session; it is not stored across reloads.
- README 018: whether LG firmware takes the IMEI from qemu's setting or from its EFA is still unchecked, so the IMEI and ESN fields stay enabled for LG.
- A dropdown that opens upwards covers its own label (the accessory list at 1280×900 covers "Keyboard layout:" and "Accessory:" while open).
- At Start, `emuState` reads "booting" for one frame before "downloading". A script that presses Back in that frame leaves the page; a person can't.
- 050 "It had done nothing for 15 s." can break between the number and "s" at 390px.
- Tools not re-run this round: compare-lcd (its reference needs re-taking), lockstep-wasm's native leg (needs libcapstone.so.5), ffboot and gprscheck (need checkouts that aren't here).
- The status bar's offline/test-mode picture labels are not fully wired (see section 11).
- Under `?suite=`, `__ui.state` stays "booting": the suite boots without painting the LCD (as before), so there is no first frame.
