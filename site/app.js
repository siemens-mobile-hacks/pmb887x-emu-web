// qemu-pmb887x's page: the phone, run by an engine: qemu compiled to wasm in
// the browser (engine-wasm.js), or a native qemu in the desktop and Android
// apps (engine-native.js):
//   - the fullflash picked by the user is written into the engine's files,
//   - board configs are unpacked from boards.tar,
//   - PMB887X_* env vars mirror the pmb887x-emu-mcp `load` tool options,
//   - the LCD is repainted from the engine's screen on requestAnimationFrame,
//   - every on-screen keypad <button data-key> maps to the same qcodes the
//     MCP `press_key` tool uses (converted to linux keycodes, which is what
//     this qemu fork's input layer consumes).

import { KBD_KEYBOARDS, DEFAULT_KEYBOARD, BOARD_KEY, pickVariant, applyKbdLayout, typingTable, forDevice, caseStep } from "./features/keyboards.js";
import {
  PRESETS_KEY, startPresets, refreshPresets, SIDE_CAR_RE, inferDevice, detectDevice,
  cacheAvailable, cacheChecked, entryCacheState, downloadEntry, deleteEntry, readCachedEntry,
} from "./features/fullflashes.js";
import {
  readIdentity, recalc, recoverEsn, cachedEsnCount, clearEsnCache, cachedEsn,
} from "./features/recalc.js";
import { loadSiemensFW } from "./features/siemensfw.js";
import { GprsNet } from "./features/gprs-net.js";
import { GsmRelay, relayOffered, simImsi } from "./features/gsm-relay.js";
import { Mic } from "./features/mic.js";
import { wasmEngine, wasmOptions } from "./engine/engine-wasm.js";
import { CardSync } from "./features/sdcard.js";
import { buildShortUA } from "./features/ua.js";
import { bootSettings, BOOT_DEFAULTS, rtcBase, store } from "./features/settings.js";
import { gprsShown as gprsShownOf, gprsBadge as gprsBadgeOf } from "./features/gsm-badge.js";
import { esnToOtp0, imeiToOtp1 } from "./features/otp.js";
import { serialMessages, parseExit, EXIT_MARK, EXIT_HEAD } from "./features/exit-report.js";
import {
  untar, boardText, readPanel, readBoardName, readAccessories,
  boardCpu, gsmBoardHasRadio, boardHasDisplay, boardHasSimSlot, boardHasSdSlot, boardStartups, boardRtcLocal,
  boardKeys, boardFlashSize, FLASH_MIN,
} from "./features/boards.js";
import { customBoards, checkCustomBoard, customLabel, customBase, CUSTOM_MAX } from "./features/customboards.js";

/* ------------------------------------------------------------------ */
/* phone key tables (mirrors pmb887x-emu-mcp/src/keys.ts)               */
/* ------------------------------------------------------------------ */

// phone key -> linux keycode (qemu converts lnx->qcode internally)
const KEY_TO_LINUX = {
  up: 103, down: 108, left: 105, right: 106, center: 96, // KEY_UP.., KEY_KPENTER
  left_soft: 59, right_soft: 60, // KEY_F1, KEY_F2
  send: 61, end: 62,             // KEY_F3, KEY_F4
  clear: 14,                     // KEY_BACKSPACE (LG "C" key)
  music: 63, play: 64, ptt: 65, camera: 66, browser: 67, // KEY_F5..KEY_F9
  vol_up: 78, vol_down: 74,      // KEY_KPPLUS, KEY_KPMINUS
  "0": 11, "1": 2, "2": 3, "3": 4, "4": 5, "5": 6,
  "6": 7, "7": 8, "8": 9, "9": 10,
  star: 55, hash: 98,            // KEY_KPASTERISK, KEY_KPSLASH
};

// browser KeyboardEvent.code -> phone key (physical keyboard convenience)
const CODE_TO_KEY = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Enter: "center", NumpadEnter: "center",
  F1: "left_soft", F2: "right_soft", F3: "send", F4: "end",
  // F5 is left to the browser (reload); the music key is on-screen only
  F6: "play", F7: "ptt", F8: "camera", F9: "browser",
  Backspace: "clear",
  NumpadAdd: "vol_up", NumpadSubtract: "vol_down", Equal: "vol_up", Minus: "vol_down",
  Digit0: "0", Digit1: "1", Digit2: "2", Digit3: "3", Digit4: "4",
  Digit5: "5", Digit6: "6", Digit7: "7", Digit8: "8", Digit9: "9",
  // the numpad is mapped by position, not by digit: its top row sits where
  // the phone's 1-2-3 row is, so 7-8-9 press 1-2-3 (and 1-2-3 press 7-8-9)
  // and the hand keeps the phone's layout under it
  Numpad7: "1", Numpad8: "2", Numpad9: "3",
  Numpad4: "4", Numpad5: "5", Numpad6: "6",
  Numpad1: "7", Numpad2: "8", Numpad3: "9",
  Numpad0: "0",
  NumpadMultiply: "star", Backquote: "star", NumpadDivide: "hash", Slash: "hash",
  Escape: "end",
};

// Physical-keyboard binding drawn on each key ("Show shortcuts on keys" on
// the Keyboard screen). Derived from CODE_TO_KEY so the two cannot
// drift: the first code listed there for a key is the one shown. Digit keys
// are left out — their own legend already names the key that presses them.
const CODE_LABEL = {
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Enter: "Enter", Backspace: "⌫", Escape: "Esc",
  NumpadAdd: "Num +", NumpadSubtract: "Num −",
  NumpadMultiply: "Num *", NumpadDivide: "Num /",
};
const KEY_HINT = {};
for (const [code, key] of Object.entries(CODE_TO_KEY)) {
  if (/^\d$/.test(key)) continue;
  KEY_HINT[key] ??= CODE_LABEL[code] ?? code;
}

/* ------------------------------------------------------------------ */
/* state                                                                */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
// The phone the keypad is for, and the keys its board has (boardKeys; null
// while unknown): a key the board lacks is not drawn on the generic keypad
// and no PC key presses it.
let keypadDevice = null;
let keypadKeys = null;
const boardHasKey = (key) => !keypadKeys || !BOARD_KEY[key] || keypadKeys.has(BOARD_KEY[key]);
// the page's query; it never changes while the page lives
const QS = new URLSearchParams(location.search);
// The UI (site/ui/) hears about changes on uiBus and acts through
// `uiBridge` at the bottom.
const uiBus = new EventTarget();
const uiEmit = (type, detail) => uiBus.dispatchEvent(new CustomEvent(type, { detail }));
// the guest clock (ns) at this run's first LCD frame, which ends Booting and
// starts the run time; null until then
let firstFrameV = null;
// The guest clock (ns) at the first frame that was not all one colour, null
// until then. A file that is not this phone's firmware runs on and on with
// the guest clock going, so the stall check never sees it: blankHint says
// so once BLANK_HINT_NS of guest time have passed with nothing drawn.
let litV = null;
let blankHint = false;
const BLANK_HINT_NS = 20e9;
// Pause (an engine with setPaused: a native qemu with the PAUSE cap, a wasm
// one with wasm_pause): qemu stops the guest and its clock. Keys pressed
// meanwhile are dropped: qemu's ring would keep them for the moment the
// phone runs again, a burst nobody meant. The user's Pause and the web's
// own on a hidden tab (autoPaused) hold it each, so neither undoes the
// other; the Android app's background pause is its shell's (Link.kt).
let userPaused = false;
let autoPaused = false;
const guestHeld = () => userPaused || autoPaused;
// the last run was ended by forceStop()
let lastForced = false;
// what reading the picked fullflash said (applyFullflashFile)
let detectInfo = null;
let emu = null;          // the last run's engine (engine-wasm.js, engine-native.js)
let running = false;     // a guest is live (the engine outlives it)
let gprsNet = null;      // the GSM cell's IP side (gprs-net.js) while it runs
let runGsm = false;      // the run has the GSM cell
let gsmRelay = null;     // the cell's link to the virtual network's relay (gsm-relay.js)
let relayAvail = false;  // does this server pipe /gsmrelay to a relay?
let relayRun = false;    // does this run's cell have the relay chardev?
// The engine outlives the guest, but its calls into the guest do not (on
// wasm, emscripten replaces the exports with stubs that abort, "called after
// runtime exit", once main() has returned), and the last run's engine is still
// assigned while the next one boots. Everything that calls into the guest asks
// for the engine here; only file reads (the downloads, the serial log) go to
// emu directly, since the run's files outlive it.
const liveEmu = () => (running ? emu : null);
// for debugging and the tools: window.__emu is the engine, window.__qemu a
// wasm run's emscripten Module
const debugHooks = () => {
  window.__emu = emu;
  window.__qemu = emu.module ?? null;
};
let rafHandle = 0;
let serialTimer = 0;
let boards = [];         // [{id, file}] parsed from boards.tar
let boardsBuf = null;
let bootCancelled = false; // Stop pressed before boot()/bootSuite() had a live guest
let startWaiting = false;  // a Start waiting for boards.tar
const BOOT_CANCELLED = Symbol("boot cancelled");
const ENGINE_BROKEN = Symbol("engine broken");   // distBroken() has said why
// boot() and bootSuite() call this before every step that can take a while
const checkCancel = () => { if (bootCancelled) throw BOOT_CANCELLED; };
let boardsReady = null;   // loadBoards() promise — boot() awaits it
let boardsLoaded = false; // ...and it has filled the device list
let pendingDevice = null; // device inferred from a fullflash picked before
                          // boards.tar finished loading (slow links)

// The run's state, which the UI reads through the bridge (B.s.emuState):
//   idle | downloading | recovering | booting | running
// (recovering: the Siemens ESN sweep before a boot)
let emuState = "idle";
let runStartedAt = 0;     // uptime origin, reset on every Start
let dlLoaded = 0, dlTotal = 0; // the download in progress
let dlWhat = "fullflash";      // ...and whether it is the preset's or the engine's
let esnPct = 0;                // ESN sweep progress, likewise
let errorMsg = null;      // the last error, until the next Start
let noEfaWarning = false; // this LG run booted without its EFA block
let startBlocked = false; // a failure Start cannot recover from (isolation)
// The exports read this run's MEMFS, which outlives the guest: once a boot
// has got that far they stay available after Stop, until the next Start
// replaces the image. ranDevice is the phone they belong to — only an LG
// one has an EFA block to hand back.
let ranDevice = null;
// a loaded board's config as that run started with it: Restart boots it
// still after the board was removed from the list (a replaced one restarts
// as it is now)
let ranBoardText = null;
// the Accessory control's board, its profiles and the one plugged in; null
// makes renderAccessory() read them again from the board config (a run boots
// with the board's default plugged in)
let acc = null;
// the accessory chosen per board, before Start or during a run: a Restart,
// Launch another phone and the next Start of that board keep it (4.13)
const accChoice = new Map();
// The filename the image came in under, so a saved dump is named after it.
let ranFlashName = null;
// What Own fullflash ▸ Siemens keys did to this run's image, for Copy diagnostics.
let keyReport = null;
// The Siemens keys mode an own file last ran with (a Restart keeps it), else
// null: what a Firmware EXIT's next step depends on
let ranOwnKeys = null;
// The ESN sweep's AbortController while it runs — Cancel uses it, the way
// downloadAbort works for a preset download.
let esnAbort = null;
// The guest has been slower than 0.80x for three seconds. Told to the UI
// whether or not the HUD itself is shown.
let slow = false;
// The clock is banked for the guest's first ?bank= seconds of its own clock —
// the boot: time lost to a slow host is caught up rather than dropped, so
// v/wall below 1 is not "slow" yet. The slow warning stays quiet while
// banked (see trackSpeed).
let banked = false;
// The guest has stopped executing while the page still believes it is
// running. The vCPU is a worker thread and the state machine above never
// hears about one that dies or wedges — the run stays "Running · 0:21" with
// a dead guest behind it, which is what an Android KE800 boot looks like.
// Only the counters can tell: insns, halts and display updates frozen
// *together* is a thread that is gone, not a guest that is idle or slow.
let stalled = false;
// the last thing qemu said before it stopped, and whatever killed a worker
let fatalMsg = null;
const logTail = [];
window.__qemutail = logTail;

// A pthread worker that throws — an abort(), a wasm trap, a failed
// allocation — surfaces on the main thread as an error event and nowhere
// else: emscripten rethrows it out of worker.onerror. Without this the
// vCPU dying is completely silent, which is why a stalled guest could not
// be told apart from a slow one.
function noteFatal(what) {
  fatalMsg ??= String(what);
  console.log("[qemu fatal]", what);
}
// emscripten rethrows the worker's own ErrorEvent, which prints as
// "Uncaught [object ErrorEvent]": say what is inside it (message, place,
// wasm stack)
function describeError(x, depth = 0) {
  if (x == null) return "error";
  if (typeof x !== "object" || depth > 2) return String(x);
  const inner = x.error ?? x.reason;
  const msg = x.message && !/\[object (Error)?Event\]/.test(x.message) ? x.message
    : inner != null && inner !== x ? describeError(inner, depth + 1) : String(x);
  const where = x.filename ? ` (${x.filename.split("/").pop()}:${x.lineno}:${x.colno})` : "";
  const stack = depth === 0 && inner?.stack && !msg.includes(inner.stack) ? "\n" + inner.stack : "";
  return msg + where + stack;
}
addEventListener("error", (e) => noteFatal(describeError(e)));
addEventListener("unhandledrejection", (e) => noteFatal(describeError(e.reason)));

// HUD elements up here: render() reaches the HUD, and render() runs while
// the HUD section further down is still in its temporal dead zone
const hudEl = $("hud");
const hudMetricsEl = $("hud-metrics");
const hudEnvEl = $("hud-env");
const hudRuler = $("hud-ruler");
let hudOn = store.get("opt-hud") === "1";
let hudReady = false;

/* ------------------------------------------------------------------ */
/* progress: what the run is doing until the guest owns the screen      */
/* ------------------------------------------------------------------ */

// The step under way ("downloading", "booting", "stopping", …; "" once the
// guest owns the screen), for tools (__ui.progress). The UI words Please
// wait from the run's state and the download and ESN counters.
let progStep = "";
function setProgress(step) {
  progStep = step;
  uiEmit("progress");
}

/* ------------------------------------------------------------------ */
/* firmware: a preset or the user's own file                           */
/* ------------------------------------------------------------------ */

// the apps start with the list they fetched last when it is newer than
// their own (refreshPresets, at the end)
const presetList = startPresets(globalThis.pmbNative ? store.get(PRESETS_KEY) : null);
const PRESETS = presetList.presets;

let ffMode = "preset";
let selectedPreset = null;  // PRESETS entry
let ownBin = null, ownEfa = null; // the picked File objects
let ownDevice = "";         // the board an own file runs as ("" until known)
let presetBusy = false;     // preset download in flight (during boot)
let downloadAbort = null;   // its AbortController while it runs — Cancel uses it
// The engine wasm prefetch (see the engine section by the ?dist block):
// engineAbort is the engine's twin of downloadAbort — set only while
// boot() itself waits the download out, Cancel uses it — and
// engineCancelled tells boot()'s catch which of the two an AbortError
// came from.
let engineAbort = null;
let engineCancelled = false;

const BIN_RE = /\.bin$/i;
const EFA_RE = /\.cfi-efa$/i;

function presetById(id) {
  return PRESETS.find((p) => p.id === id) ?? null;
}

// A note about the picked files, for the UI: id says which slot it is about
// (bin, device, efa). An empty text clears nothing:
// the UI shows each note once.
function setNote(id, kind, text) {
  if (text) uiEmit("note", { id, kind, text });
}

/* ------------------------------------------------------------------ */
/* Own fullflash ▸ Siemens keys                                         */
/* ------------------------------------------------------------------ */

// Siemens firmware checks the keys stored in the fullflash against the ESN it
// is handed, so a dump built for another phone does not boot as is. The three
// modes are pmb887x-emu's: recalculate the keys for our identity (its
// default), recover the ESN the stored keys answer to (--siemens-recover-esn),
// or hand the image over untouched (--siemens-no-recalc).
const SIEMENS_MODE_KEY = "siemens-mode";
const SIEMENS_MODES = ["recalc", "recover-esn", "as-is"];
// Unlike the identity it is remembered: it is a choice about how the page
// should behave, not a value to boot with.
let siemensModeVal = SIEMENS_MODES.includes(store.get(SIEMENS_MODE_KEY))
  ? store.get(SIEMENS_MODE_KEY) : "recalc";

function siemensMode() {
  return siemensModeVal;
}

// Brute-force ESN boots with the image's own IMEI and the ESN its keys
// answer to, so that is what Advanced shows: read from the picked file
// (readIdentity) once it is a Siemens one in that mode, the ESN from an
// earlier recovery when there was one. null for what can't be read (or not
// yet), which the UI shows as "–".
let ownIdentity = null;   // { file, imei, esn }
async function refreshOwnIdentity() {
  const file = ownBin;
  if (!file || siemensModeVal !== "recover-esn" || !siemensKeysApply()) return;
  if (ownIdentity?.file === file) return;
  ownIdentity = { file, imei: null, esn: null };
  let id = null;
  try { id = await readIdentity(new Uint8Array(await file.arrayBuffer())); } catch { id = null; }
  if (ownIdentity?.file !== file) return;   // another file came meanwhile
  ownIdentity = { file, imei: id?.ok && /^\d{15}$/.test(id.imei) ? id.imei : null, esn: id?.ok ? cachedEsn(id) : null };
  render();
}

// The block is Siemens-only, the way the EFA picker is LG-only: out of the
// DOM entirely for every other device. Own file only, too — every preset in
// the inventory is published already recalculated, so there is nothing for
// the modes to do there and no reason to offer them.
function siemensKeysApply() {
  return ffMode === "own" && !!currentDevice()?.startsWith("siemens-");
}

// the identity differs from the defaults: a preset's keys no longer match it
const identityChanged = () => bootSettings.imei.trim() !== BOOT_DEFAULTS.imei
  || bootSettings.esn.trim().toLowerCase() !== BOOT_DEFAULTS.esn.toLowerCase();
let bootKeyMode = null;   // what the last Start did to the keys

function setMode(mode) {
  ffMode = mode;
  if (mode === "preset") refreshPresetUi();
  // the first file picked arrives before the switch to own mode
  else refreshOwnIdentity();
  render();
}

/* ---- preset mode ---- */

// "was last used", else the first entry
const lastPreset = presetById(store.get("ff-preset") ?? "");
selectedPreset = lastPreset ?? PRESETS[0] ?? null;

// the presets' cache changed (a download began, ended, failed or was
// cancelled; a deletion): the UI reads it again
function refreshPresetUi() {
  uiEmit("cache");
  render();
}

async function selectPreset(id) {
  selectedPreset = presetById(id);
  if (selectedPreset) {
    store.set("ff-preset", selectedPreset.id);
    syncKeyboardToDevice(inferDevice(selectedPreset.files[0].name));
  }
  refreshPresetUi();
}

/* ---- own-file mode ---- */

// One selection can carry both slots. The rules are applied in
// order; a rejected selection leaves both slots exactly as they were.
function applyPicked(list) {
  const files = [...list];
  if (!files.length) return;
  const bins = files.filter((f) => BIN_RE.test(f.name));
  const efas = files.filter((f) => EFA_RE.test(f.name));
  const others = files.filter((f) => !BIN_RE.test(f.name) && !EFA_RE.test(f.name));
  const tooMany = "Choose one .bin and, optionally, one .cfi-efa.";

  if (bins.length > 1 || efas.length > 1) { setNote("bin", "err", tooMany); return; }
  // one that cannot be a fullflash is refused now, not by qemu after Start
  const small = bins.find((f) => f.size < FLASH_MIN);
  if (small) {
    setNote("bin", "err", `${small.name} is ${small.size ? `only ${sizeWords(small.size)}` : "empty"}. `
      + `A fullflash is ${sizeWords(FLASH_MIN)} or more.`);
    return;
  }
  if (!bins.length) {
    // only sidecars (or nothing usable): fills the sidecar slot, but only
    // on top of a fullflash that is already loaded
    if (efas.length === 1 && ownBin) ownEfa = efas[0];
    else { setNote("bin", "err", tooMany); return; }
  } else {
    ownBin = bins[0];
    // the device and the sidecar are the new file's own: one the page cannot
    // place stays unset rather than keep the last file's, and a sidecar comes
    // only with the file it was picked with
    ownDevice = "";
    pendingDevice = null;
    ownEfa = efas.length === 1 ? efas[0] : null;
    // async: reading the image to name the device settles after this returns
    applyFullflashFile(ownBin).catch(() => {});
    if (others.length) setNote("bin", null, `Ignored ${others.length} other file(s).`);
  }
  warnEfaDevice();
  render();
}

// a file's size in words: "1.5 MiB", "300 KiB", "12 bytes"
const sizeWords = (n) => n >= MiB ? `${+(n / MiB).toFixed(1)} MiB` : n >= 1024 ? `${Math.round(n / 1024)} KiB` : `${n} bytes`;
const MiB = 1 << 20;

// qemu takes an image exactly the size of the board's flash
// (boardFlashSize): what to say of one that is not, else null. Own
// fullflash shows it under the file, and Start refuses with it.
const flashSizes = new Map();   // board -> boardFlashSize, once boards.tar is in
function flashSizeOf(device) {
  if (!flashSizes.has(device) && boardsLoaded) flashSizes.set(device, boardFlashSize(device));
  return flashSizes.get(device) ?? null;
}
function ownSizeProblem(file = ownBin, device = ownDevice || pendingDevice) {
  const want = file && device ? flashSizeOf(device) : null;
  if (want == null || file.size === want) return null;
  return `${file.name} is ${sizeWords(file.size)}, but a ${boardLabel(device)} fullflash is ${sizeWords(want)}.`;
}

// An EFA sidecar only means something on an LG board. Re-checked after an
// async detection too, since that is what settles the device.
function warnEfaDevice() {
  if (ownEfa && ownDevice && !ownDevice.startsWith("lg-")) {
    // not kept: it would only ride along unused
    ownEfa = null;
    setNote("device", "warn",
      "An EFA sidecar was provided but this device doesn't use one.");
    return true;
  }
  return false;
}

function applyEfaPicked(list) {
  const f = [...list][0];
  if (!f) return;
  if (!EFA_RE.test(f.name)) { setNote("efa", "err", "Expected a .cfi-efa file."); return; }
  ownEfa = f;
  render();
}

// a file dropped outside the UI's drop targets must not navigate the page
// away to it
for (const t of ["dragover", "drop"]) {
  document.addEventListener(t, (e) => e.preventDefault());
}

// counts the devices picked by hand, so a detection that was reading the
// image meanwhile can tell (applyFullflashFile)
let devicePicks = 0;
function pickDevice(dev) {
  devicePicks++;
  ownDevice = dev;
  syncKeyboardToDevice(dev);
  render();
}

/* ------------------------------------------------------------------ */
/* run state                                                            */
/* ------------------------------------------------------------------ */

function currentDevice() {
  if (ffMode === "preset") {
    return selectedPreset ? inferDevice(selectedPreset.files[0].name) : null;
  }
  return ownDevice || null;
}

// the clock the phone starts at while Advanced leaves it to the firmware
function firmwareClock() {
  return ffMode === "preset" && selectedPreset?.clock === "2007" ? "2007" : null;
}

// Preset mode needs a preset, own-file mode a .bin and a device.
// The sidecar never gates Start.
function firmwareReady() {
  if (startBlocked) return false;
  if (ffMode === "preset") return !!selectedPreset;
  // pendingDevice counts: boot() awaits boards.tar before reading the
  // dropdown, so a device inferred while the list was still loading is as
  // good as one already in it
  return !!ownBin && !!(ownDevice || pendingDevice);
}

// one place every part of the page that depends on the run state is told
function render() {
  syncHud();
  syncLcdSoft();
  window.__ui = {
    // "booting" lasts until the phone first draws on its LCD
    state: emuState === "running" && firstFrameV == null ? "booting" : emuState,
    mode: ffMode, device: currentDevice(), preset: selectedPreset?.id ?? null,
    file: ownBin?.name ?? null,
    get detect() { return detectInfo && { ...detectInfo }; },
    ready: firmwareReady(), error: errorMsg, exitCode, slow, stalled,
    // live: the progress moves between renders
    get progress() { return { msg: progStep }; },
    // an LG run booted without its EFA block (the firmware may factory-reset)
    noEfa: noEfaWarning && emuState !== "idle",
    bank: banked ? "banked" : "off",
    serialTap: serialTapped,
    get gprs() { return gprsInfo(); },
    get gsm() { return gsmInfo(); },
    relay: gsmRelay && { state: gsmRelay.state, number: gsmRelay.number ?? null },
    exit: exitReport && {
      type: exitReport.type, code: exitReport.code,
      fields: Object.fromEntries(exitReport.rows),
    },
  };
  uiEmit("render");
}

const STATE_SAY = {
  idle: "Emulator stopped", downloading: "Downloading", recovering: "Recovering the ESN",
  booting: "Booting", running: "Running",
};

function setEmuState(next) {
  // every run gets its own metrics window: wall, virtual time and the slow
  // warning all start counting from the moment the guest does
  if (next === "booting" && emuState !== "booting") hudReset();
  // an EXIT report has just said that the emulator stopped
  if (next !== emuState && !(next === "idle" && exitReport)) say(STATE_SAY[next]);
  emuState = next;
  render();
}

// block: Start can't run again on this page. final: nor would a reload
// help (the page's own setup: isolation, a bad ?dist= or ?suite=)
// retry: what the error's Retry does (the UI calls retryError)
let errorFinal = false;
let errorRetry = null;
function setError(msg, { block = false, final = false, retry = null } = {}) {
  errorMsg = msg;
  errorFinal = final;
  errorRetry = retry;
  if (block || final) startBlocked = true;
  setProgress("failed");
  render();
  say(`Error: ${msg}`);
  uiEmit("error", { msg, block: block || final, final, retry: !!retry });
}

// a ?dist= whose build is missing or broken (its loader, its wasm): a
// reload can't fix that, and Start can't run it. Once, whichever finds it
// first (the prefetch, a Start).
function distBroken(e) {
  if (!DIST || startBlocked) return;
  setError(`?dist=${DIST} can't be loaded: ${e?.message ?? e}`, { final: true });
}

// The loader module is imported once and cached; what is new per boot is
// the instance the factory call returns (one per run: it is single-use once
// main() has run through exit()).
async function loadFactory() {
  if (NATIVE) return (await import("./engine/engine-native.js")).nativeFactory;
  try {
    return (await import(engineUrl("qemu-system-arm.js"))).default;
  } catch (e) {
    distBroken(e);
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* device list                                                          */
/* ------------------------------------------------------------------ */

// board id -> its LCD0 panel size, read out of the board configs (they are
// the device profile: `[peripheral.LCD0] width/height`, possibly on the
// include the board `extends`). The phone layout sizes the screen box to
// this ratio, so the canvas fills it without letterboxing.
const panelCache = new Map();

function panelFor(dev) {
  if (!dev) return null;
  if (!panelCache.has(dev)) panelCache.set(dev, readPanel(dev + ".toml"));
  return panelCache.get(dev);
}

// Upstream siemens-el71.toml declares model = "E71", the same as
// siemens-e71.toml, so the two boards would render under one name.
const BOARD_NAME_FIXUPS = { "siemens-el71": "BenQ-Siemens EL71" };

function boardLabel(dev) {
  return customLabel(dev) ?? BOARD_NAME_FIXUPS[dev] ?? readBoardName(dev + ".toml") ?? dev;
}

window.__boardCpu = boardCpu;   // tools/checks/ui-acceptance.mjs

/* ---- GSM network ---- */

// Does a run of this board get the GSM network, qemu's built-in cell
// (gsm-bts)? "GSM network" on SIM & network, on unless unticked, and only a
// board whose config has a transceiver: on the others the option does
// nothing.
function gsmFor(device) {
  return bootSettings.gsm && !!device && gsmBoardHasRadio(device);
}

// What a run boots with: the board's own default accessory, the data cable.
// With anything else the firmware deep-sleeps, which hung an EL71 until the
// SCCU fix of 2026-11-27 (doc/web/gsm-network.md); the cable stays the default.
// Sound plays with it too, and the Accessory control plugs anything else in.
function bootAccessory(conf) {
  return conf?.default ?? null;
}

async function loadBoards() {
  const res = await fetch("dist/boards.tar");
  if (!res.ok) throw new Error(`dist/boards.tar: HTTP ${res.status}`);
  boardsBuf = await res.arrayBuffer();
  const files = [];
  untar(boardsBuf, (name, data) => files.push({ name, data }));
  const dec = new TextDecoder();
  for (const f of files) {
    if (f.name.endsWith(".toml")) boardText.set(f.name, dec.decode(f.data));
  }
  // only what the page can run: a board without a display stops at start-up
  boards = files
    .filter((f) => /^[^/]+\.toml$/.test(f.name))
    .map((f) => ({ id: f.name.replace(/\.toml$/, ""), file: f }))
    .filter((b) => boardHasDisplay(b.id));
  loadCustomBoards();
  boardsLoaded = true;
  // A fullflash picked before boards.tar arrived (slow link) could not set
  // the device — apply the deferred inference now that the options exist.
  if (pendingDevice) {
    const dev = pendingDevice;
    pendingDevice = null;
    applyDevice(dev);
  }
  acc = null; // drawn before the configs were here
  if (keypadDevice) selectKeyboard();   // its key set is known now
  render();
}

// Fullflash sidecars (SIDE_CAR_RE) are documented in fullflashes.js:
// qemu derives <fullflash>.cfi-{efa,otp0,otp1} paths from the pflash
// filename (in MEMFS: /data/fullflash.bin.cfi-*).
const FULLFLASH_PATH = "/data/fullflash.bin";

// follow the device: picking one in the dropdown (or having it inferred from
// a fullflash) switches the on-screen keypad to that phone's, with the keys
// its board has
function syncKeyboardToDevice(dev) {
  const kbd = boardKeyboard(dev);
  const moved = (dev ?? null) !== keypadDevice;
  keypadDevice = dev ?? null;
  if (kbd && kbd in KBD_KEYBOARDS && kbd !== kbdId) kbdId = kbd;
  else if (!moved) return;
  selectKeyboard();
}

// The keyboard is remembered per board, and a board never set up
// gets its own keypad where keyboards.js has one, else the generic Siemens
const OWN_KEYPAD = { "siemens-s75": "s75", "lg-ke800": "ke800", "lg-ke970": "ke970" };
function boardKeyboard(dev) {
  if (!dev) return null;
  const kept = store.get("kbd-board:" + dev);
  return kept in KBD_KEYBOARDS ? kept : OWN_KEYPAD[dev] ?? OWN_KEYPAD[customBase(dev)] ?? DEFAULT_KEYBOARD;
}

/* ---- boards loaded from a .toml file (customboards.js) ---- */

const CUSTOM_KEY = "custom-boards";   // [{ id, file, text }], newest first

// Saved before boards.tar was here: put back once it is, since an id is only
// free and an extends only resolvable against the bundled configs. One the
// tar now has a board of its own for is dropped.
function loadCustomBoards() {
  let saved = [];
  try { saved = JSON.parse(store.get(CUSTOM_KEY) ?? "[]"); } catch { /* none kept */ }
  for (const b of Array.isArray(saved) ? saved : []) {
    if (typeof b?.id !== "string" || typeof b.text !== "string" || boardText.has(b.id + ".toml")) continue;
    customBoards.set(b.id, { file: String(b.file), text: b.text });
    boardText.set(b.id + ".toml", b.text);
  }
  listCustomBoards();
}

function saveCustomBoards() {
  store.set(CUSTOM_KEY, JSON.stringify([...customBoards].map(([id, b]) => ({ id, ...b }))));
}

// the device list: the loaded boards first, then the bundled ones
function listCustomBoards() {
  boards = [...[...customBoards.keys()].map((id) => ({ id, custom: true })), ...boards.filter((b) => !b.custom)];
}

// one id's cached reads of its config, stale once the file behind it changes
function forgetBoard(id) {
  boardText.delete(id + ".toml");
  panelCache.delete(id);
  flashSizes.delete(id);
  acc = null;
}

// null, or why the file can't be a board
async function addCustomBoard(file) {
  if (!boardsLoaded) return "The phone list is still loading. Try again in a moment.";
  if (file.size > CUSTOM_MAX) return `It is over ${CUSTOM_MAX >> 10} KiB, too big for a board config.`;
  const text = await file.text();
  // loading a file of the same name again replaces it: that is how an edited
  // board gets back in
  const old = [...customBoards].find(([, b]) => b.file === file.name)?.[0];
  const prev = old && customBoards.get(old);
  if (old) { customBoards.delete(old); forgetBoard(old); }
  const res = checkCustomBoard(file.name, text);
  if (res.error) {
    if (old) { customBoards.set(old, prev); boardText.set(old + ".toml", prev.text); }
    return res.error;
  }
  forgetBoard(res.id);
  // newest first
  const rest = [...customBoards];
  customBoards.clear();
  customBoards.set(res.id, { file: file.name, text });
  for (const [id, b] of rest) customBoards.set(id, b);
  boardText.set(res.id + ".toml", text);
  saveCustomBoards();
  listCustomBoards();
  pickDevice(res.id);
  refreshOwnIdentity();
  return null;
}

function removeCustomBoard(id) {
  if (!customBoards.delete(id)) return;
  forgetBoard(id);
  saveCustomBoards();
  listCustomBoards();
  if (ownDevice === id) {
    pickDevice(null);
    refreshOwnIdentity();
  }
  render();
}

// Device + on-screen keyboard inference from a fullflash filename (the user
// can still change the dropdown).
function applyFullflashName(name) {
  const dev = inferDevice(name, { whole: true });
  applyDevice(dev);
  return !!dev;
}

// false when the device is a board the page cannot run
function applyDevice(dev) {
  if (dev) {
    if (boards.some((b) => b.id === dev)) ownDevice = dev;
    else if (boardText.has(dev + ".toml")) {
      ownDevice = "";
      detectInfo = { state: "nodisplay", device: dev };
      setNote("device", "warn",
        `${boardLabel(dev)} has no display in its board config, so it cannot run here.`);
      return false;
    } else if (!boardsLoaded) {
      pendingDevice = dev;   // applied once boards.tar is in
    } else {
      ownDevice = "";
      detectInfo = { state: "noboard", device: dev };
      setNote("device", "warn", `There is no board config for ${dev}, so it cannot run here.`);
      return false;
    }
  }
  syncKeyboardToDevice(dev);
  return true;
}

// The filename is the cheap answer; when it gives nothing away (dump.bin,
// backup_2006.bin) the image itself says which phone it came off. Its answer
// is dropped when the user picks a device by hand while the image is read,
// and when a Start came first: the device and keyboard never change under a
// boot or a live guest.
async function applyFullflashFile(file) {
  detectInfo = null;
  if (applyFullflashName(file.name)) {
    if (ownDevice || pendingDevice) detectInfo = { state: "name", device: ownDevice || pendingDevice };
    uiEmit("detect");
    refreshOwnIdentity();
    return;
  }
  detectInfo = { state: "detecting" };
  uiEmit("detect");
  const picks = devicePicks;
  // the library's board is taken whenever boards.tar has it
  if (boardsReady) await boardsReady;
  // an image too small or too odd to read is a detection that found nothing
  const hit = await detectDevice(file, (dev) => boardText.has(dev + ".toml")).catch(() => null);
  if (ownBin !== file) return;   // the user moved on while we were reading
  const found = !hit ? { state: "none" }
    : !hit.device ? { state: "nomodel", model: hit.model }
    : { state: hit.exact ? "exact" : "substitute", model: hit.model, device: hit.device };
  // a device picked by hand (which cleared the note already) or a Start came
  // first: what was found is only shown
  if (devicePicks !== picks || emuState !== "idle") {
    detectInfo = found;
    uiEmit("detect");
    return;
  }
  if (!hit) {
    detectInfo = found;
    setNote("device", null, "Couldn't detect the device — please choose it under Device.");
    uiEmit("detect");
    return;
  }
  if (!hit.device) {
    detectInfo = found;
    setNote("device", "warn",
      `Detected ${hit.model}, which has no board yet — please choose the closest phone under Device.`);
    uiEmit("detect");
    return;
  }
  if (!applyDevice(hit.device)) { render(); uiEmit("detect"); return; }
  detectInfo = found;
  uiEmit("detect");
  // the sidecar warning outranks a detection note: it is about a mistake
  if (!warnEfaDevice() && !hit.exact) {
    setNote("device", "warn", `Detected ${hit.model} — running it as ${boardLabel(hit.device)}.`);
  }
  refreshOwnIdentity();
  render();
}

/* ------------------------------------------------------------------ */
/* boot / stop                                                          */
/* ------------------------------------------------------------------ */

/* ?suite=<url>: the guest op-suite (tests/tcg-isa) —
 * boot -M versatilepb with the raw image fetched from <url> (built by
 * tests/tcg-isa, installed to dist/tcgisa.bin) instead of a phone: the
 * suite prints TAP + value dumps on the PL011 and then parks, since a
 * semihosting exit from the vCPU thread would tear the page down first;
 * tools/checks/tcgisa.mjs reads the serial log up to its "# result:" line. */
/* ?dist=<dir>: which build output to run (default dist/; tools point
 * this at side-by-side builds).  boards.tar is always served from dist/.
 * Only a directory name under site/ is taken, anything else blocks Start;
 * the wasm fetch and the loader import both resolve against ENGINE_DIR,
 * since fetch() and import() resolve a free-form value differently. */
const DIST_DEFAULT = "dist";
// In the desktop and Android apps the engine is a native qemu
// (engine-native.js): no wasm to fetch, no isolation needed.
const NATIVE = !!globalThis.pmbNative;
let nativeInfo = null;   // the shell's qemu: { version, caps }, once probed
let pageVersion = null;  // version.json's { version, commit }, once read
const NATIVE_CAP_CARD = 0x4, NATIVE_CAP_MIC = 0x8, NATIVE_CAP_RELAY = 0x10, NATIVE_CAP_MUTE = 0x100;   // engine-native.js CAP
const nativeCap = (bit) => !!nativeInfo && (nativeInfo.caps & bit) !== 0;
const DIST = QS.get("dist") || null;
const DIST_OK = !DIST || (/^[\w.-]+$/.test(DIST) && !/^\.\.?$/.test(DIST));
const ENGINE_DIR = new URL(`${DIST_OK && DIST || DIST_DEFAULT}/`, import.meta.url);
const engineUrl = (file) => new URL(file, ENGINE_DIR).href;
// ?suite= likewise takes only a file under the site, the way the tools name
// it (dist/tcgisa.bin): the page boots it at load, with no click
const SUITE = QS.get("suite") || null;
const SUITE_URL = (() => {
  if (!SUITE || SUITE.split(/[/\\]/).includes("..")) return null;
  try {
    const u = new URL(SUITE, import.meta.url);
    return u.origin === location.origin
      && u.pathname.startsWith(new URL(".", import.meta.url).pathname) ? u.href : null;
  } catch { return null; }
})();

/* ---- engine prefetch ------------------------------------------------ */
/* The qemu wasm (~12 MB, ~4 on the wire) is the long pole of a first
 * Start, so it is fetched and compiled in the background once the page
 * itself is up (kick-off lives in the startup section at the bottom). A
 * Start that lands before the download is over rides the very same
 * in-flight fetch out — Cancel aborts it — and a prefetch that fails
 * outright costs nothing: boot falls back to the emscripten loader
 * fetching for itself, the pre-prefetch behaviour. The compiled module is
 * handed to the factory through Module.instantiateWasm, so a ready
 * prefetch means instantiation only at Start — and emscripten posts the
 * module to the pthread workers exactly as it would its own. */
let engineSt = null;    // the in-flight prefetch: { ctl, promise, loaded, total }
let engineMod = null;   // the compiled WebAssembly.Module, once it is in

function startEngine() {
  if (engineMod || engineSt) return engineSt; // single-flight
  const ctl = new AbortController();
  const st = { ctl, loaded: 0, total: 0 };
  st.promise = (async () => {
    const url = engineUrl("qemu-system-arm.wasm");
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    // a gzipped body (serve.mjs' sidecar) decodes to more bytes than
    // content-length says, so a total — and with it a percent — only
    // exists when the response is uncompressed; otherwise the byte
    // counter runs without one
    st.total = res.headers.get("content-encoding") ? 0
      : Number(res.headers.get("content-length")) || 0;
    // the response itself compiles while the body streams in, so Chrome
    // can cache the compiled code under its URL (a new Response() has none
    // and every load would start in the baseline tier); a clone only
    // counts bytes for the progress
    const forCount = res.clone().body;
    const count = (async () => {
      const rd = forCount.getReader();
      for (;;) {
        const { done, value } = await rd.read();
        if (done) return;
        st.loaded += value.byteLength;
        engineTick();
      }
    })();
    count.catch(() => {}); // a failed fetch errors the response and its clone
    try {
      return await WebAssembly.compileStreaming(res);
    } finally {
      // the compile is what failed: stop draining the counter branch (on
      // success this is a no-op on an exhausted stream)
      forCount.cancel().catch(() => {});
    }
  })()
    .then((m) => {
      engineMod = m;
      // clear before render(): the UI must not read a finished
      // prefetch as a live one (the .finally only runs after this, and
      // nothing re-renders between the two)
      if (engineSt === st) engineSt = null;
      try { render(); } catch (e) { console.error("[engine] render:", e); }
      return m;
    })
    .finally(() => { if (engineSt === st) engineSt = null; });
  // the background kick starts this unawaited; an aborted one is a Cancel
  st.promise.catch((e) => { if (!ctl.signal.aborted && e?.name !== "AbortError") distBroken(e); });
  engineSt = st;
  return st;
}

// Live prefetch state for drivers/debugging (null: not started, "ready":
// compiled and cached, otherwise the in-flight byte counters).
window.__engine = () => engineSt
  ? { loaded: engineSt.loaded, total: engineSt.total }
  : engineMod ? "ready" : null;

// once per received chunk: no render(), only the progress event
function engineTick() {
  const st = engineSt;
  if (!st) return;
  if (dlWhat === "engine") {
    dlLoaded = st.loaded;
    dlTotal = st.total;
  }
  uiEmit("progress");
}

// What boot() calls before importing the loader: the prefetched module,
// or the rest of the in-flight download with its progress and Cancel on
// it. Returns null after a non-abort failure (boot falls back to the
// loader's own fetch); rethrows AbortError for boot()'s cancelled path.
async function ensureEngine() {
  if (engineMod || NATIVE) return engineMod;
  const st = startEngine();
  engineAbort = st.ctl;
  dlWhat = "engine";
  dlLoaded = st.loaded;
  dlTotal = st.total;
  setEmuState("downloading");
  setProgress("downloading emulator");
  engineTick();
  try {
    return await st.promise;
  } catch (e) {
    // an aborted compileStreaming rejects with a TypeError ("network
    // error"), not an AbortError — the signal is the authoritative check
    if (st.ctl.signal.aborted || e?.name === "AbortError") {
      engineCancelled = true;
      throw e;
    }
    if (startBlocked) throw ENGINE_BROKEN;   // a ?dist= without its build
    console.warn("[engine] prefetch failed — fetching at boot instead:", e);
    return null;
  } finally {
    engineAbort = null;
    dlWhat = "fullflash";
    setEmuState("booting");
  }
}

// Module.instantiateWasm for a factory call: hand it the prefetched,
// already-compiled module. The success callback takes (instance, module)
// — the module is what emscripten keeps and posts to the pthread workers.
// The loader gives instantiateWasm no way to fail, so a failure goes to
// fail(), which startQemu() turns into a rejection.
const engineInstantiate = (mod, fail) => mod ? {
  instantiateWasm: (imports, receive) => {
    // instantiate(Module, imports) resolves to the Instance itself (the
    // {module, instance} shape is the bytes overload)
    WebAssembly.instantiate(mod, imports)
      .then((instance) => receive(instance, mod), fail);
  },
} : {};

// The loader parks the page thread's pthread mailbox in an Atomics.waitAsync
// on the engine heap that nothing notifies once the guest has exited, and a
// pending wait keeps its Module and the 2 GiB heap reachable for the life of
// the page. The latest wait on each heap is recorded so that releaseHeap()
// can settle it at exit; the woken loader re-arms at once, so a released
// heap gets an inert wait instead of a real one.
const heapWaits = new WeakMap();      // heap SharedArrayBuffer -> [view, index]
const releasedHeaps = new WeakSet();
if (typeof Atomics.waitAsync === "function") {
  const waitAsync = Atomics.waitAsync;
  Atomics.waitAsync = function (view, index) {
    if (releasedHeaps.has(view.buffer)) return { async: true, value: new Promise(() => {}) };
    const w = Reflect.apply(waitAsync, Atomics, arguments);
    if (w.async) heapWaits.set(view.buffer, [view, index]);
    return w;
  };
}

function releaseHeap(mod) {
  const heap = mod?.HEAPU8?.buffer;
  if (!heap) return;
  releasedHeaps.add(heap);
  const w = heapWaits.get(heap);
  heapWaits.delete(heap);
  if (w) Atomics.notify(w[0], w[1]);
}

// Starts qemu for both boot paths: factory and engine are the build's
// module factory and its prefetched module, opts more Module settings,
// setup(emu) writes the run's files and environment before main(), and
// report(read, code) hands logs out on exit — read(path) gives a file of the
// run or null — before the page's own exit handling. A prefetched module that
// does not instantiate (one fetched before a deploy no longer fits the
// loader) is dropped, and the factory is called once more without it, so
// the loader fetches the engine itself.
class EngineInstantiateError extends Error {}

async function launch(spec) {
  if (!spec.engine) return startQemu(spec);
  try {
    return await startQemu(spec);
  } catch (e) {
    if (!(e instanceof EngineInstantiateError)) throw e;
    console.warn("[engine] the prefetched engine did not instantiate — fetching it at boot instead:", e.cause);
    if (engineMod === spec.engine) engineMod = null;
    checkCancel();
    return startQemu({ ...spec, engine: null });
  }
}

// The engine's pthread workers, per factory call: the loader starts its pool
// (new Worker, four times) before its first await, and adds more whenever
// the guest creates a thread beyond it. A call that never starts its guest
// would leave them running, holding its Module and heap, for the life of the
// page, and a guest whose threads have died can only be ended by
// terminating them (forceStop).
let enginePool = null;   // the list of the factory call under way or live
const engineWorkers = new WeakMap();   // engine -> its workers
{
  const Worker = window.Worker;
  window.Worker = new Proxy(Worker, {
    construct(target, args) {
      const w = Reflect.construct(target, args);
      if (enginePool && /qemu-system-arm/.test(String(args[0]))) enginePool.push(w);
      return w;
    },
  });
}
// engines ended by forceStop(): an onExit that still comes is not news
const forcedEmus = new WeakSet();
const exitedEmus = new WeakSet();

function startQemu({ factory, engine, args, opts, setup, report }) {
  let run = null;   // the engine, from preRun on: onExit comes before emu is assigned
  let fail = null;
  const failed = new Promise((_, reject) => {
    fail = (e) => reject(new EngineInstantiateError(String(e), { cause: e }));
  });
  const pool = enginePool = [];
  const started = factory({
    arguments: args,
    ...engineInstantiate(engine, fail),
    ...opts,
    onExit: (code) => {
      if (run) exitedEmus.add(run);
      if (forcedEmus.has(run)) return;
      // before the runtime tears the page down
      if (run) {
        const read = (p) => {
          try { return new TextDecoder("latin1").decode(run.readFile(p)); }
          catch { return null; }
        };
        try { report(read, code); } catch (e) { /* page going down anyway */ }
      }
      onGuestExit(code);
      releaseHeap(run?.module);
    },
    preRun: (mod) => {
      run = NATIVE ? mod : wasmEngine(mod);
      engineWorkers.set(run, pool);
      tapSerial(run);   // every byte the guest prints, as it prints it
      setup(run);
      // ?env=NAME=VAL (repeatable): extra environment — e.g.
      // env=QEMU_COSTACK=1 logs the stacks a coroutine switch unwinds
      for (const kv of QS.getAll("env")) {
        const i = kv.indexOf("=");
        if (i > 0) run.setEnv(kv.slice(0, i), kv.slice(i + 1));
      }
    },
  }).then(() => run);
  // a failed start (its factory promise rejects, or the prefetched engine
  // did not instantiate and the call never settles) ends its pool before
  // launch() retries or reports it
  return (engine ? Promise.race([started, failed]) : started).catch((e) => {
    for (const w of pool.splice(0)) w.terminate();
    throw e;
  });
}

let exitCode = null;

// The catch of boot() and bootSuite(): true when e is a Stop or Cancel
// before the guest was live, which it reports.
function startCancelled(e) {
  if (e === BOOT_CANCELLED) {
    setProgress("cancelled");
  } else if (e?.name === "AbortError" || engineCancelled) {
    // a cancelled preset keeps what came in, and the next Start goes on
    // from there; the engine's partial fetch leaves nothing behind
    setProgress("cancelled");
    engineCancelled = false;
  } else {
    return false;
  }
  return true;
}

async function bootSuite(url) {
  errorMsg = null;
  exitCode = null;
  clearExit();
  serialTapped = false;
  ranDevice = null;       // not a phone: nothing here can EXIT
  ranFlashName = null;
  bootCancelled = false;
  setEmuState("booting");
  setProgress("loading suite");
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    checkCancel();
    const engineWasmMod = await ensureEngine();
    checkCancel();
    const factory = await loadFactory();
    checkCancel();
    // the last run's engine must not hold its heap while the loader allocates
    // this one's
    emu = null;
    window.__qemu = window.__emu = null;
    emu = await launch({
      factory,
      engine: engineWasmMod,
      args: [
        "-display", "wasm",
        "-M", "versatilepb",
        "-kernel", "/data/tcgisa.bin",
        "-semihosting",
        "-serial", "file:/serial.log",
        "-monitor", "none",
        "-parallel", "none",
      ],
      opts: { printErr: (t) => console.log("[qemu]", t) },
      // the headless runner installs window.__suiteReport
      report: (read, code) => {
        const ser = read("/serial.log");
        if (ser != null) window.__suiteReport?.(ser, code);
      },
      setup: (run) => run.writeFile("/data/tcgisa.bin", bytes),
    });
    setProgress("");
    debugHooks(); // as the phone boot
    startSerial();
    running = true;
    runStartedAt = Date.now();
    setEmuState("running");
    refreshTyping();
  } catch (e) {
    setEmuState("idle");
    // a suite that can't be fetched or run is a bad ?suite=: no reload fixes it
    if (!startCancelled(e) && !startBlocked) {
      console.error(e);
      setError(`?suite=${SUITE} can't be run: ${e?.message ?? e}`, { final: true });
    }
    return;
  }
  // Stop came while the factory was starting the guest: stop it the usual way
  if (bootCancelled) stop();
}

// The 2^32 ESN sweep, with the progress and Cancel a minutes-long wait needs.
// Returns null when it was cancelled or the space held no answer (the caller
// has already been told why).
async function runEsnRecovery(identity, device) {
  esnAbort = new AbortController();
  setEmuState("recovering");
  esnPct = 0;
  setProgress("recovering ESN");
  try {
    const found = await recoverEsn(identity, {
      signal: esnAbort.signal,
      onProgress: (frac) => {
        esnPct = Math.round(frac * 100);
        uiEmit("progress");
      },
    });
    if (esnAbort.signal.aborted) {
      setEmuState("idle");
      setProgress("cancelled");
      return null;
    }
    if (!found) {
      setEmuState("idle");
      setError("No ESN produces the keys stored in this fullflash — the whole " +
        "space was searched. Pick “Recalculate keys” instead.");
      return null;
    }
    setEmuState("booting");
    return found;
  } finally {
    esnAbort = null;
  }
}

// Restart's boot files: copies of the flash and EFA the last run left in its
// files, main .bin first. Read here rather than in boot(), whose scope every
// closure handed to the next engine shares: one that named the last engine
// there would keep it and its heap alive for the next run's life.
function restartFiles(run, flashName) {
  const read = (path) => (run.exists(path) ? run.readFile(path) : null);
  const flash = read(FULLFLASH_PATH);
  if (!flash) throw new Error("the last run's flash is gone");
  const efa = read(FULLFLASH_PATH + ".cfi-efa");
  return [{ name: flashName, bytes: flash }, ...(efa ? [{ name: "fullflash.bin.cfi-efa", bytes: efa }] : [])];
}

// restart ("Restart" on Phone stopped): the last run's phone again, from the flash and
// EFA that run left in its files, with no key work: they have the keys
async function boot({ restart = false } = {}) {
  if (!DIST_OK) return;   // setError() at load already said why (blocking)
  // guest op-suite mode: no fullflash, no boards.tar needed
  if (SUITE) {
    if (SUITE_URL) await bootSuite(SUITE_URL);
    return;   // otherwise setError() at load already said why
  }

  if (restart && (!emu || !ranDevice || running)) return;
  if (!restart && !firmwareReady()) { render(); return; }

  // boards.tar populates the device list and feeds preRun's untar — never
  // start a boot that could race it (device inference would be lost and
  // qemu would get an empty board dir).
  // the state is still idle here, so Start is still there to click again
  if (startWaiting) return;
  // a Stop from here until the guest is live cancels this Start
  bootCancelled = false;
  if (boardsReady) {
    startWaiting = true;
    try { await boardsReady; } finally { startWaiting = false; }
  }
  if (!boardsBuf) {
    // loadBoards() has said so already, and blocked Start
    if (!startBlocked) setError("boards.tar failed to load.", { block: true });
    return;
  }
  if (bootCancelled) { setProgress("cancelled"); return; }
  // the wait can have changed that: the file cleared, or the device the
  // name gave turned out to be a board without a display
  if (!restart && !firmwareReady()) { render(); return; }

  const device = restart ? ranDevice : currentDevice();
  if (!device) { render(); return; }
  const sizeWrong = !restart && ffMode === "own" && ownSizeProblem(ownBin, device);
  if (sizeWrong) { setError(sizeWrong); return; }
  // the board the args below are read from, and the one qemu gets
  if (restart && ranBoardText != null && !boardText.has(device + ".toml")) boardText.set(device + ".toml", ranBoardText);
  const ownBoard = customBoards.get(device)?.text ?? (restart ? ranBoardText : null);
  const preset = selectedPreset;
  // "as-is" wherever the radio is not offered: a non-Siemens board (only
  // Siemens firmware binds itself to the flash ESN) or a preset, which the
  // inventory publishes already recalculated — for the identity in the
  // defaults: a Siemens preset's keys are recalculated for any other
  const keyMode = restart ? "as-is"
    : siemensKeysApply() ? siemensMode()
    : ffMode === "preset" && device.startsWith("siemens-") && identityChanged() ? "recalc"
    : "as-is";
  bootKeyMode = keyMode;
  // the identity is the image's own in recover-esn mode, so it is only
  // checked in the modes that use it
  let imei = String(bootSettings.imei).trim();
  let esn = String(bootSettings.esn).trim();
  const sim = bootSettings.sim;
  const operator = String(bootSettings.operator).trim();
  // a remembered mode this board lacks starts it Online; the choice is kept
  // for the boards that have it
  const startup = boardStartups(device).includes(bootSettings.startup) ? bootSettings.startup : "ONLINE";

  if (keyMode !== "recover-esn") {
    if (!/^\d{15}$/.test(imei)) { setError("IMEI must be 15 digits"); return; }
    if (!/^[0-9A-Fa-f]{8}$/.test(esn)) { setError("ESN must be 8 hex chars"); return; }
  }
  if (sim === "virtual" && !/^\d{5,6}$/.test(operator)) {
    setError("Operator must be 5 or 6 digits (MCC + MNC)"); return;
  }

  const debug = QS.get("debug") === "1";

  errorMsg = null;
  exitCode = null;
  clearExit();            // a new run, a screen that is lit again
  serialTapped = false;   // until this run's preRun says otherwise
  // The last run's exports stay until this run replaces its image (launch
  // below): a Start that fails or is cancelled before that leaves them be.
  const flashName = restart ? ranFlashName
    : ffMode === "own" ? ownBin?.name ?? null
    : preset?.files[0].name ?? null;
  firstFrameV = null;
  litV = null;
  blankHint = false;
  userPaused = false;
  autoPaused = false;
  lastForced = false;
  let report = null;
  setEmuState("booting");
  setProgress("loading");

  // [[".cfi-efa", bytes], ...] — filled below, checked again after the boot
  let sidecarBytes = [];
  let gsm = false;

  try {
    // Boot source: the preset read back from the browser cache, or the
    // picked local files. Both yield { name, arrayBuffer() } objects (the
    // preset one wraps the cached bytes).
    let file, sidecars;
    const shim = (f) => ({ name: f.name, arrayBuffer: async () => f.bytes.buffer });
    if (restart) {
      // a force-stopped native qemu's files come back once its process has gone
      await emu.settled?.();
      const files = restartFiles(emu, flashName ?? "fullflash.bin");
      file = shim(files[0]);
      sidecars = files.slice(1).map(shim);
    } else if (ffMode === "preset") {
      // First Start with this preset: download it into the browser cache
      // (live progress; later boots come straight from the cache).
      const st = await entryCacheState(preset);
      checkCancel();
      // what the download unpacked, so the first boot does not read it back
      let fetched = null;
      if (!st.complete) {
        presetBusy = true;
        // a 64 MiB fullflash is a long wait — Cancel stops it (the catch
        // below turns the AbortError into a plain "cancelled")
        downloadAbort = new AbortController();
        dlLoaded = st.totalSize;   // what is already cached, whole or in parts
        dlTotal = preset.size;
        dlWhat = "fullflash";
        setEmuState("downloading");
        refreshPresetUi();
        // what is already here counts as done: the cached files, then each
        // finished file at what it actually brought
        let doneBytes = st.totalSize, curFile = null, curLoaded = 0;
        try {
          const got = await downloadEntry(preset, (name, loaded, total) => {
            if (name !== curFile) { doneBytes += curLoaded; curFile = name; }
            curLoaded = loaded;
            dlLoaded = doneBytes + loaded;
            // a file from the fallback comes uncompressed, more than the list's size
            dlTotal = Math.max(preset.size, doneBytes + total);
            // once per stream chunk: the progress event, not a cache-state refresh
            setProgress("downloading fullflash");
          }, downloadAbort.signal);
          fetched = got.files;
          if (got.fallback) say(`${preset.short} came from the fullflashes repository: the presets' servers did not answer or did not have it`);
          if (!got.stored) {
            say(`${preset.files[0].name} is not cached: the ${NATIVE ? "app" : "browser"} would not store it`);
            console.warn("[preset] not cached, booting from memory:", preset.id);
          }
        } finally {
          presetBusy = false;
          downloadAbort = null;
        }
        setEmuState("booting");
        refreshPresetUi();
        checkCancel();
      }
      setProgress("reading fullflash");
      const cached = fetched ?? await readCachedEntry(preset); // main .bin first
      file = shim(cached[0]);
      sidecars = cached.slice(1).map(shim);
    } else {
      file = ownBin;
      // a sidecar picked for a non-LG device is kept in the UI but
      // never handed to the emulator
      sidecars = ownEfa && device.startsWith("lg-") ? [ownEfa] : [];
    }

    // The engine wasm is normally prefetched and compiled by now (the
    // background download starts once the page is up); a Start that beat
    // it waits the rest of the download out inside ensureEngine.
    checkCancel();
    const engineWasmMod = await ensureEngine();
    checkCancel();
    if (startBlocked) throw ENGINE_BROKEN;
    setProgress("loading emulator");
    const factory = await loadFactory();
    // the command line's options that name the engine's own devices
    const own = NATIVE ? (await import("./engine/engine-native.js")).nativeOptions : wasmOptions;
    checkCancel();
    setProgress("booting");

    let flashBytes = new Uint8Array(await file.arrayBuffer());
    checkCancel();

    // Own fullflash ▸ Siemens keys. The image only ever lives in this run's
    // MEMFS, so "recalculate" changes this copy and the one Export ▸ Flash
    // hands back — never the preset cache or the file on disk.
    if (keyMode === "recalc") {
      setProgress("recalculating keys");
      let r;
      try {
        r = await recalc(flashBytes, imei, parseInt(esn, 16));
      } catch (e) {
        if (e?.recalcLog == null) throw e;
        // the keys of another phone or a damaged image: a popup says so,
        // and the console needs no stack for it, only what sr_recalc logged
        setEmuState("idle");   // no guest was ever started
        console.warn(e.recalcLog);
        setError(e.message);
        return;
      }
      report = { mode: keyMode, changed: r.changed, complete: r.complete };
      if (!r.complete) {
        say("Some EEPROM key blocks were not found — booting anyway");
        console.warn("[recalc]", r.log);
      }
      if (r.changed) say(`Recalculated the keys for ESN ${esn}`);
    } else if (keyMode === "recover-esn") {
      setProgress("reading keys");
      const identity = await readIdentity(flashBytes);
      if (!identity.ok) {
        setEmuState("idle");   // no guest was ever started
        setError("This fullflash carries no intact keys to recover an ESN from — " +
          "pick “Recalculate keys” instead.");
        return;
      }
      checkCancel();
      const found = await runEsnRecovery(identity, device);
      if (!found) return;   // cancelled, or the whole space held no answer
      imei = identity.imei;
      esn = (found.esn >>> 0).toString(16).padStart(8, "0");
      if (ownIdentity?.file === ownBin) ownIdentity = { ...ownIdentity, imei, esn };
      bootSettings.imei = imei;   // what the image actually boots with, for the UI
      bootSettings.esn = esn;
      report = { mode: keyMode, esn, cached: found.cached, seconds: found.seconds };
      say(`ESN ${esn}${found.cached ? " (remembered)" : ""}`);
      setProgress("booting");
    }
    checkCancel();

    const otp0 = esnToOtp0(esn);
    const otp1 = imeiToOtp1(imei);

    for (const sc of sidecars) {
      const suffix = sc.name.match(SIDE_CAR_RE)[0].toLowerCase();
      if (sidecarBytes.some(([s]) => s === suffix)) continue; // first one wins
      sidecarBytes.push([suffix, new Uint8Array(await sc.arrayBuffer())]);
    }
    checkCancel();

    // qemu stderr -> browser console, deduped (madvise/mprotect spam otherwise).
    // ?tracebuf=1 keeps the raw last lines in window.__qemulog instead (no CDP flood).
    const seenMsg = new Map();
    const tracebuf = QS.get("tracebuf") === "1";
    const logBuf = tracebuf ? [] : null;
    window.__qemulog = logBuf;
    const printErr = (t) => {
      // Kept whether or not ?tracebuf=1 is on: when the guest stops dead
      // these are the only account of why, and a phone has no console to
      // read them back from (the stall report). qemu ends most messages with
      // a newline of their own, so blank lines would be most of the window.
      if (t.trim()) {
        logTail.push(t);
        if (logTail.length > 40) logTail.shift();
      }
      if (tracebuf) {
        logBuf.push(t);
        if (logBuf.length > 30000) logBuf.splice(0, 10000);
        return;
      }
      if (debug) { console.log("[qemu]", t); return; }
      const n = (seenMsg.get(t) ?? 0) + 1;
      // with ?trace= every line is distinct
      if (n === 1 && seenMsg.size >= 4096) seenMsg.clear();
      seenMsg.set(t, n);
      if (n === 1 || n % 500 === 0) console.log(`[qemu${n > 1 ? " x" + n : ""}]`, t);
    };

    // Timing model: TCG vcpu-timers — the virtual clock counts guest CPU
    // cycles at the CGU's CPU clock and virtual timers run on the vCPU
    // thread, paced to wall time like the real phone. A slow host slows the
    // clock rather than starving firmware timing budgets.
    // ?bank=<s>: for the guest's first <s> seconds (default 30, the boot)
    // time lost to the host is caught up instead of dropped; 0 = never.
    // ?idlelead=<us>: while the guest waits for an interrupt its timers run
    // in batches up to <us> (default 2000) ahead of wall time, one host sleep per batch
    // instead of one per timer; 0 = follow wall time exactly.
    // cross-page-links=on chains TBs across guest pages (unlinked on every
    // TLB flush): EL71 boot window -5.8 %, steady state neutral to +1 %.
    // A ?qargs= with its own -accel replaces the default one: the lockstep
    // tools add vcpu-timers-deterministic=on, which keeps real time out of
    // the clock so that two runs match instruction for instruction.
    const bank = QS.get("bank") ?? "30";
    const idleLead = QS.get("idlelead") ?? "2000";
    const trace = QS.get("trace");
    const extraArgs = (QS.get("qargs") ?? "").split(/\s+/).filter(Boolean);
    const timingArgs = extraArgs.includes("-accel") ? []
      : ["-accel", `tcg,thread=multi,vcpu-timers=on,vcpu-timers-bank=${bank},vcpu-timers-idle-lead=${idleLead},cross-page-links=on`];
    // Advanced's Date and time: the RTC model seeds its counter from this
    // once, at reset, and counts on the guest's clock from there
    const rtc = extraArgs.includes("-rtc") ? null : rtcBase(bootSettings.clock === "auto" ? firmwareClock() : bootSettings.clock, { local: boardRtcLocal(device) });
    const rtcArgs = rtc ? ["-rtc", `base=${rtc}`] : [];
    // The guest's mixer resamples straight to the output device's own rate,
    // so the worklet copies frames instead of interpolating them. ?sound=off
    // leaves the machine without an audiodev at all: lockstep-wasm uses it,
    // because the native run it is compared with has none. The benchmarks
    // keep sound on. A native run's sound is the shell's.
    const audioArgs = QS.get("sound") === "off" ? [] : own.audio(audioRate);
    // the memory card (sdcard.js): an image built from the chosen folder,
    // or the chosen image, in the engine's files as qemu's sd drive, on a
    // board with an sd-slot; the card assist tells the firmware when the
    // card changes (doc/web/sd-card.md)
    const cardBytes = await cardBootImage(device);
    checkCancel();
    const cardArgs = cardBytes
      ? ["-drive", `if=sd,format=raw,file=${CARD_PATH}`, "-object", "pmb887x-card-assist,id=card"]
      : [];
    // the card is a device of its own, plugged into the board's empty
    // "iso7816-slot"; a board without one runs with no SIM
    const simSlot = boardHasSimSlot(device);
    // Virtual network (doc/web/gsm-relay.md): the cell's SMS, calls and USSD
    // go to the server's relay, which knows the phone by its IMSI's last
    // digits: each page gets an IMSI of its own (gsm-relay.js simImsi)
    const relay = relayAvail && bootSettings.relay && gsmFor(device) &&
      simSlot && sim === "virtual";
    const imsi = relay ? await simImsi(operator) : null;
    relayRun = relay;
    const simArgs = simSlot && sim === "virtual"
      ? ["-device", `gsm-sim,operator=${operator}${imsi ? `,imsi=${imsi}` : ""}`]
      : [];
    // GSM network (doc/web/gsm-network.md): on a board that has a radio, qemu
    // gets its built-in cell. Without the option, and on any other board,
    // the machine has no network object at all. The cell's IP side is the
    // engine's: the page on wasm (gprs-net.js), qemu's own slirp natively.
    gsm = gsmFor(device);
    const gsmArgs = gsm
      ? [...own.cellNet, ...(relay ? own.relay : []),
         "-object", `gsm-bts,id=gsm0,netdev=net0${relay ? ",relay=gsmrelay" : ""}`]
      : [];
    // what the Accessory control shows, chosen there or not
    const accConf = readAccessories(device + ".toml");
    const kept = accChoice.get(device);
    const bootAcc = acc?.dev === device && acc.gsm === gsm ? acc.plugged
      : kept != null && (accConf?.names.includes(kept)) ? kept
      : bootAccessory(accConf);
    const accArgs = accConf && bootAcc && bootAcc !== accConf.default
      ? ["-global", `accessory-connector.accessory=${bootAcc}`]
      : [];
    const args = [
      ...own.display,
      ...audioArgs,
      ...timingArgs,
      ...rtcArgs,
      "-machine", gsm ? "pmb887x,gsm-network=gsm0" : "pmb887x",
      ...gsmArgs,
      // always writable: the image is this run's copy (in MEMFS, or the run
      // directory natively), so the firmware's writes only ever touch it —
      // and "Export flash" hands that copy back
      "-drive", `if=pflash,format=raw,file=${FULLFLASH_PATH}`,
      ...own.serial(SERIAL_PATH),
      "-monitor", "none",
      // otherwise qemu backs a default parallel port with a hidden text
      // console, which a cursor timer redraws every 250 ms under the BQL
      "-parallel", "none",
      ...simArgs,
      ...accArgs,
      ...cardArgs,
      // ?trace=dsp,scu: device log lines and register accesses
      ...(trace ? ["-debug-channels", `log=${trace},io=${trace}`] : []),
      ...extraArgs,
    ];

    // the point of no return: this run's image replaces the last one's
    keyReport = report;
    if (!restart) ranOwnKeys = siemensKeysApply() ? keyMode : null;
    ranDevice = device;
    ranBoardText = ownBoard;
    ranFlashName = flashName;
    // the last run's engine must not hold its heap while the loader allocates
    // this one's. A Restart keeps it until this launch is in: one that fails
    // leaves Phone stopped with the last run's flash to save.
    if (!restart) emu = null;
    window.__qemu = window.__emu = null;
    emu = await launch({
      factory,
      // the prefetched module, when there is one: instantiation only —
      // no download, no re-compile
      engine: engineWasmMod,
      args,
      opts: {
        printErr,
        onAbort: noteFatal,
        log: debug ? (t) => console.log("[log]", t) : undefined,
      },
      // the lockstep driver installs window.__lockstepReport
      report: (read, code) =>
        window.__lockstepReport?.(read("/serial.log"), read("/lockstep.log"), code),
      setup: (run) => {
        untar(boardsBuf, (name, data) => run.writeFile("/boards/" + name, data));
        if (ownBoard != null) run.writeFile(`/boards/${device}.toml`, new TextEncoder().encode(ownBoard));
        // own: the engine takes these buffers as they are instead of a copy
        run.writeFile(FULLFLASH_PATH, flashBytes, { own: true });
        if (cardBytes) run.writeFile(CARD_PATH, cardBytes, { own: true });
        for (const [suffix, bytes] of sidecarBytes)
          run.writeFile(FULLFLASH_PATH + suffix, bytes, { own: true });
        run.setEnv("PMB887X_BOARD", `/boards/${device}.toml`);
        run.setEnv("PMB887X_STARTUP", startup);
        run.setEnv("PMB887X_FLASH0_OTP0", otp0);
        run.setEnv("PMB887X_FLASH0_OTP1", otp1);
        // ?lockstep=1: built-in guest-state fold (wasm64 backend; read by
        // tools/checks/lockstep-wasm.mjs) — env-driven twin of the
        // tests/lockstep.c plugin. Extra ls-* params map to
        // W64_LOCKSTEP_* (insns, period, epoch, meminsns, mem, from, to).
        if (!NATIVE && QS.get("lockstep")) {
          run.setEnv("W64_LOCKSTEP", "1");
          for (const k of ["insns", "period", "epoch", "meminsns", "mem", "from", "to"]) {
            const v = QS.get("ls-" + k);
            if (v != null) run.setEnv("W64_LOCKSTEP_" + k.toUpperCase(), v);
          }
        }
      },
    });
    // the engine's onExit keeps setup() and with it this scope alive for the
    // whole run: the engine has the image now, so the page lets go of it (not
    // in setup, which launch() may run a second time)
    flashBytes = null;
    // a guest that ended while it started (bad arguments, a failed board
    // init) has had its onGuestExit already: nothing of the run starts
    if (exitedEmus.has(emu)) return;
  } catch (e) {
    setEmuState("idle");
    if (!startCancelled(e) && e !== ENGINE_BROKEN) {
      console.error(e);
      setError(String(e));
    }
    refreshPresetUi(); // a failed preset download changed the cache state
    return;
  }

  // LG firmware without the EFA block factory-resets its EEPROM; warn but boot.
  const noEfa = device.startsWith("lg-") && !sidecarBytes.some(([s]) => s === ".cfi-efa");
  sidecarBytes = null;
  setProgress("");
  debugHooks();
  startPainting();
  startSerial();
  running = true;
  if (mic.on) mic.attach(emu);   // turned on before Start
  runStartedAt = Date.now();
  noEfaWarning = noEfa;
  setEmuState("running");
  refreshTyping();
  attachAudio();   // needs liveEmu(); the worklet loads on its own time
  // a dist built before the export existed runs without the phone's Internet;
  // a native qemu's cell has it through its own slirp, and reports only its state
  runGsm = gsm;
  const netLocal = !emu.netAttach && emu.netLocal;
  if (gsm && (emu.netAttach || (netLocal && emu.gsmState))) {
    gprsNet = new GprsNet(emu, { onChange: onGprsChange, local: netLocal });
    window.__gprsNet = gprsNet; // debugging and tools/checks/gprscheck.mjs --web
    gprsNet.start();
    renderGprs();
  }
  // a dist built before the wasm-gsm chardev existed has no relay
  if (relayRun && emu.relayReady) {
    const run = emu;
    gsmRelay = new GsmRelay(run, { onChange: () => uiEmit("net"), alive: () => liveEmu() === run,
      presence: { show: bootSettings.showNum, nick: bootSettings.nick } });
    window.__gsmRelay = gsmRelay; // debugging
    gsmRelay.start();
  }
  uiEmit("net");
  cardStart(cardRun);
  // Stop came while the factory was starting the guest: stop it the usual way
  if (bootCancelled) stop();
}

// offered only where the server has a relay; on by default there. The apps'
// origin has no /gsmrelay to ask (a 404 in every log): there only a qemu
// with gsm-relay asks, once probed (probeNative)
let relayAsked = false;
function askRelay() {
  if (relayAsked) return;
  relayAsked = true;
  relayOffered().then((ok) => {
    relayAvail = ok;
    render();
  });
}
if (!NATIVE) askRelay();

/* ---- network state ---- */
// The network state the UI's status bar draws (gprs-net.js): the phone's
// registration and GPRS attach as the cell sees them, and the relay's link
// to the gateway. Told on a change of either, from the relay's traffic
// notices (at most four a second) and by a 1 Hz countdown while a redial
// waits; nothing here runs per frame, per key or per paint.
const GPRS_LIT_MS = 400;      // how long an arrow stays lit after a notice
const gprsLit = { tx: false, rx: false };
const gprsSeen = { in: 0, out: 0 };
let gprsLitTimer = 0, gprsWaitTimer = 0;
let gprsSaid = "";            // the last announcement, so a redial loop says it once

function onGprsChange(what) {
  if (what === "traffic") gprsTraffic();
  else renderGprs();
}

const gprsShown = () => gprsShownOf(gprsNet, gprsLit);
const gprsBadge = () => gprsBadgeOf(gprsNet, gprsLit);

const gprsRetryIn = (g) => g?.state === "offline" && Number.isFinite(g.retryAt)
  ? Math.max(0, Math.ceil((g.retryAt - Date.now()) / 1000)) : 0;

function renderGprs() {
  const g = gprsNet;
  const badge = gprsBadge();
  uiEmit("net");
  if (badge !== "online") {
    gprsLight(false, false);
    clearTimeout(gprsLitTimer);
    gprsLitTimer = 0;
  }
  const wait = gprsRetryIn(g) > 0;
  if (wait && !gprsWaitTimer) gprsWaitTimer = setInterval(gprsWait, 1000);
  gprsWait();
  if (badge === "off") {
    gprsSaid = "";
    gprsSeen.in = gprsSeen.out = 0;
    return;
  }
  // once per change: a redial loop that fails the same way says it once,
  // traffic says nothing, and the "no network" a run starts with is not news
  const news = {
    registered: "Registered on the network", attached: "GPRS attached", online: "GPRS connected",
    offline: `GPRS offline: ${g.reason}`, refused: `GPRS refused: ${g.reason}`,
    nonet: gprsSaid && "No network",
  }[badge];
  if (news && news !== gprsSaid) say(gprsSaid = news);
}

// the redial countdown
function gprsWait() {
  const s = gprsRetryIn(gprsNet);
  if (!s && gprsWaitTimer) { clearInterval(gprsWaitTimer); gprsWaitTimer = 0; }
  uiEmit("net");
}

// each arrow is lit when frames went that way since the last notice
function gprsTraffic() {
  const g = gprsNet;
  if (!g) return;
  const tx = g.frames.out !== gprsSeen.out, rx = g.frames.in !== gprsSeen.in;
  gprsSeen.out = g.frames.out;
  gprsSeen.in = g.frames.in;
  gprsLight(tx, rx);
  clearTimeout(gprsLitTimer);
  gprsLitTimer = setTimeout(() => { gprsLight(false, false); uiEmit("net"); }, GPRS_LIT_MS);
  uiEmit("net");
}

function gprsLight(tx, rx) {
  gprsLit.tx = tx;
  gprsLit.rx = rx;
}

// window.__ui.gprs and window.__ui.gsm, for tools/: badge is what the status
// bar stands for, state the relay's link ("active" while an arrow is lit)
function gprsInfo() {
  const g = gprsNet;
  return {
    state: gprsShown(), badge: gprsBadge(), reason: g?.reason ?? "", code: g?.code ?? 0,
    retryIn: gprsRetryIn(g), txFrames: g?.frames.out ?? 0, rxFrames: g?.frames.in ?? 0,
    txBytes: g?.bytes.out ?? 0, rxBytes: g?.bytes.in ?? 0,
  };
}

function gsmInfo() {
  const g = gprsNet;
  return {
    known: g ? g.ms !== null : false, registered: !!g?.registered,
    gprsAttached: !!g?.gprsAttached, pdpActive: !!g?.pdpActive,
  };
}

function onGuestExit(code) {
  // the UI keeps the last frame for Phone stopped: taken before anything
  // below can touch the canvas
  uiEmit("beforeexit", { code });
  running = false;
  userPaused = false;
  autoPaused = false;
  if (acc?.dev) accChoice.set(acc.dev, acc.plugged);
  acc = null;
  gprsNet?.stop();
  gprsNet = null;
  window.__gprsNet = null;
  gsmRelay?.stop();
  gsmRelay = null;
  window.__gsmRelay = null;
  mic.stop();
  mic.attach(null);
  uiEmit("net");
  cardStop();
  lastRelease = null;       // names this run's module, which must not outlive it
  caseState = { m: null, state: "lower" };   // likewise
  renderGprs();
  exitCode = code;
  refreshTyping();
  stopGuestOutput();
  stopRecording();          // flushes whatever was captured
  endAudio();               // closed once that capture is saved
  finalExitCheck();         // a crash dump it printed on its way out
  setEmuState("idle");
  if (!exitReport) setProgress("exited");
  uiEmit("exit", { code, forced: lastForced, lastLog: logTail.at(-1) ?? "" });
}

function stop() {
  // with no guest live yet, the Start is cancelled whatever it waits on: the
  // next checkCancel() sees it where no abort below reaches the wait
  if (!running) bootCancelled = true;
  // before the guest exists, the action is "cancel the fullflash download"
  if (downloadAbort) {
    downloadAbort.abort();
    return; // boot()'s catch reports it and re-arms Start
  }
  // ...or "cancel the engine download" a too-soon Start is riding out
  // (the very download the background prefetch began)
  if (engineAbort) {
    engineAbort.abort();
    return; // ensureEngine() rethrows it to boot()'s catch
  }
  // ...or "cancel the ESN sweep", the other pre-guest wait worth stopping
  if (esnAbort) {
    esnAbort.abort();
    return; // runEsnRecovery() puts the page back to idle
  }
  // a capture in flight is finished and saved first — the frames stop
  // arriving the moment the guest goes away
  finishRecording(() => {
    // a Start still on its way to a live guest: checkCancel() turns this
    // into "Start cancelled" before the next step
    if (emuState === "booting" && !running) {
      bootCancelled = true;
      setProgress("stopping");
      return;
    }
    // flushing the capture takes a moment, in which the guest can exit on its
    // own — then there is nothing left to stop, and onGuestExit already
    // put the page back to idle
    const m = liveEmu();
    if (!m) return;
    // a guest whose threads are gone cannot act on a quit request; one that
    // does not act on it is the UI's Stopping popup's (Force stop) after 5 s
    if (stalled) { forceStop(m); return; }
    m.quit();
    setProgress("stopping");
  });
}

// Stop's last resort, for a guest that does not act on quit(): its workers
// are terminated and the page does the exit handling itself. A wasm run's
// MEMFS lives on the page's thread, so the downloads still work afterwards.
// Not the first thing Stop does: qemu's own shutdown is what writes back the
// flash.

function forceStop(m) {
  forcedEmus.add(m);
  for (const w of engineWorkers.get(m) ?? []) w.terminate();
  m.kill?.();   // a native qemu is a process of its own
  lastForced = true;
  onGuestExit(-1);
  releaseHeap(m.module);
  if (!exitReport) setProgress("force stopped");
}

// Start is the user gesture the browser's autoplay rules ask for, so each
// run's AudioContext is created here, before boot() awaits anything. A Start
// that ends without a live guest (an error, a cancel, a second click while
// the first waits) closes it again once no other Start is under way.
let startsPending = 0;
async function startRun(opts) {
  // a desktop qemu plays through the computer's own audio: no context
  if (QS.get("sound") !== "off" && !QS.get("suite") && (!NATIVE || nativeInfo?.pageAudio)) audioContext();
  startsPending++;
  if (startsPending === 1) {
    cardLines = [];
    serialFresh = true;
  }
  try {
    await boot(opts);
  } finally {
    // a Start that ended with no guest (an error, a cancel, a file no longer
    // ready): the UI leaves Please wait (startended)
    if (--startsPending === 0 && !running) {
      endAudio();
      uiEmit("startended", { why: firmwareReady() ? null : "notready" });
    }
  }
}

// "S75v40lg1.bin" -> "S75v40lg1 modified.bin": the suffix goes on the name, not
// after the extension, so the file still opens as a .bin
// One name for every saved file: what it came from (the flash's or the
// card's own name, else the phone), then the date and time, with no spaces:
// "S75v40lg1-20261130-132823", "siemens-s75-20261130-132823". A source
// saved before loses its old stamp (and the " modified" of older pages).
function savedName(source, fallback) {
  const t = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stem = String(source ?? "").replace(/\.(bin|img)$/i, "")
    .replace(/[\s<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/[_ ]modified$/i, "").replace(/-\d{8}-\d{6}$/, "").replace(/^[_.-]+|[_.-]+$/g, "");
  return `${stem || fallback}-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}`
    + `-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`;
}

// the name of the flash this run was booted from — read at boot, so changing
// the selection after stopping cannot rename a dump that is already out
function savedFlashName() {
  return savedName(ranFlashName, "fullflash") + ".bin";
}


/* ------------------------------------------------------------------ */
/* memory card (doc/web/sd-card.md, sdcard.js)                              */
/* ------------------------------------------------------------------ */

// The card is chosen before a run: a folder (File System Access API, read
// and write) becomes a FAT16 image and stays in sync with it, or an image
// file is the card (the next run starts from what the phone wrote to it).
// While the phone runs:
//  - phone -> folder: when the phone has written to the card and then been
//    quiet for CARD_QUIET_MS, the image is read (FAT) and new, changed and
//    deleted files go to the folder;
//  - folder -> phone: only on Refresh contents (B.syncCard): the phone
//    unmounts the card first (wasm_card_unmount: as its "Eject card", so no
//    "Data lost" note), the card is taken out (wasm_card_eject), the phone's
//    changes are saved to the folder, then a new image is built from the
//    folder and put in (wasm_card_insert). The phone drops its
//    card cache and reads it again (qemu's card assist, hw/arm/pmb887x/
//    card-assist.c, turns the change into its card detect).
// A file changed on both sides is kept twice: the phone's copy as "name~phone".
// A read-only folder (bootSettings.cardReadOnly, taken at boot) is only ever
// read: the phone writes to its image alone, Refresh contents puts the folder
// back on the card as it is, and the image can still be saved.
const CARD_PATH = "/data/card.img";
const CARD_QUIET_MS = 3000;
const CARD_GONE = new Error("the phone was stopped");   // card work for a run that ended
let cardDir = null;          // FileSystemDirectoryHandle
let folderPick = null;       // the folder picker we opened, until it answers (pickCardFolder)
addEventListener("focus", () => { folderPick = null; });
let cardImage = null;        // { name, bytes } chosen image
let cardSource = null;       // the name of the folder or image the run's card came from
let cardSync = null;         // CardSync of the running card (folder mode)
let cardRun = false;         // this run has a card
let cardTimer = null;
let cardWrites = -1, cardQuietSince = 0, cardDirty = false;
let cardBusy = false;
let cardIdle = Promise.resolve();   // settles once no card operation runs
let cardQueued = null;       // the run's last pull, waiting for the operation under way
let cardState = -1;          // wasm_card_state(): what the phone knows of the card
let cardStateSince = 0;      // performance.now() of the last state change
let cardPending = null;      // { sync, img }: a run's last changes no pull could write yet
let cardFails = 0, cardRetryAt = 0;   // failed syncs in a row, and when the next may run
let cardStep = null;         // where the last failed sync stopped: "save" (the phone's changes) or "read" (the folder)
let cardManual = 0;          // Refresh contents' whole-refresh retries left
let cardWritesIn = 0;        // the phone's write count when the card it has went in
const CARD_STATES = ["in", "out", "going out", "reading", "not seen by the phone"];
// a push waits at most this long for the phone to read the card (usually
// about a second; without the model's timer shortcut the firmware's own card
// timer, ~13 s of phone time after the last card access, can be in the way:
// doc/web/sd-card.md)
const CARD_SETTLE_MS = 240000;

// The card sync's log goes to the serial log: kept apart from
// the guest's bytes (the EXIT scan reads those alone) and merged into what
// the log view, Copy and Download hand out (withCardLines), each line after
// the line the guest was printing when it came.
function cardLog(text) {
  if (!text) return;
  console.log("[card]", text);
  cardLines.push({ at: serialFresh ? 0 : serialTotal, text });
  if (cardLines.length > 200) cardLines.splice(0, cardLines.length - 200);
  if (!serialDraw) serialDraw = setTimeout(drawSerial, 200);
  uiEmit("card");
}

// A failed sync. The next try waits, doubling up to 60 s: one schedule for
// Refresh contents' retries and the background's, which saves the phone's
// changes (still to save, so cardDirty).
function cardFailure(step) {
  cardDirty = true;
  cardFails++;
  cardStep = step;
  cardRetryAt = performance.now() + Math.min(CARD_QUIET_MS * 2 ** cardFails, 60000);
  uiEmit("card");
}
const cardStepped = (e, step) => {
  if (e && typeof e === "object" && !e.cardStep) e.cardStep = step;
  return e;
};

function folderRefused(dir, mode) {
  const err = new Error("no permission");
  err.name = "NotAllowedError";
  err.folder = dir.name;
  err.write = mode === "readwrite";
  return err;
}

// The image this boot starts with, null = no card; throws when it cannot be built
async function cardBootImage(device) {
  cardRun = false;
  cardSync = null;
  if (!cardDir && !cardImage) return null;
  cardSource = cardDir?.name ?? cardImage.name;
  if (!boardHasSdSlot(device)) {
    cardLog("This phone has no memory card slot in the emulator");
    return null;
  }
  // the last run's final pull goes to the folder before it is read again
  await cardIdle;
  try {
    let bytes;
    if (cardDir) {
      const readOnly = !!bootSettings.cardReadOnly;
      const mode = readOnly ? "read" : "readwrite";
      // (a handle without the permission calls, like OPFS, is always writable)
      if (cardDir.queryPermission &&
          (await cardDir.queryPermission({ mode })) !== "granted" &&
          (await cardDir.requestPermission({ mode })) !== "granted") {
        throw new Error(`no permission to ${readOnly ? "read" : "write to"} the folder`);
      }
      // the last run's changes that never reached this folder go first: the
      // new image is made from the folder, and would drop them. A read-only
      // run leaves them waiting: they came from a run that was meant to
      // write, and the next such run with this folder still writes them.
      if (cardPending && await cardPending.sync.dir.isSameEntry?.(cardDir)) {
        if (readOnly) {
          cardLog(`The phone's last card changes are still kept for "${cardDir.name}", for a run that writes to it`);
        } else {
          try {
            await cardPending.sync.pull(cardPending.img);
            cardPending = null;
          } catch (e) {
            throw new Error(`the phone's changes from the last run could not be written to the folder (${e.message})`);
          }
        }
      }
      cardSync = new CardSync({ dir: cardDir, log: cardLog, readOnly });
      bytes = await cardSync.initialImage();
    } else {
      bytes = cardImage.bytes.slice();
      if (!bytes.length || bytes.length > 2 ** 31) throw new Error("the image is empty or over 2 GB (an SD card's limit)");
      // qemu's sd-card takes a power-of-two size, or a multiple of 256 KiB
      // up to 1 GiB; anything else is padded to a power of two
      const pow2 = !(bytes.length & (bytes.length - 1));
      if (!pow2 && (bytes.length % (256 << 10) || bytes.length > 1 << 30)) {
        let n = 1;
        while (n < bytes.length) n *= 2;
        const b = new Uint8Array(n);
        b.set(bytes);
        bytes = b;
      }
    }
    cardRun = true;
    return bytes;
  } catch (e) {
    cardSync = null;
    throw new Error("Memory card: " + e.message);
  }
}

function cardStart(on) {
  // (the last run's final pull was onGuestExit's cardStop)
  if (cardTimer) clearInterval(cardTimer);
  cardTimer = null;
  if (!on) return;
  cardWrites = -1;
  cardDirty = false;
  cardState = -1;
  cardFails = 0;
  cardRetryAt = 0;
  cardStep = null;
  cardManual = 0;
  cardWritesIn = 0;
  cardTimer = setInterval(cardTick, 1000);
  if (cardSync) {
    cardLog(cardSync.readOnly ? `Card made from "${cardDir.name}", read-only: the phone's writes stay on the card`
      : `Card in sync with "${cardDir.name}"`);
  }
  window.__card = { sync: cardSync, now: () => cardRunExclusive(cardInsertNow), path: CARD_PATH };
  render();
}

// writes the phone made since cardTick last looked
function cardUnseenWrites(m) {
  try {
    return !!m?.cardWrites && m.cardWrites() !== Math.max(cardWrites, 0);
  } catch {
    return false;   // the engine is gone
  }
}

function cardStop() {
  if (cardTimer) clearInterval(cardTimer);
  cardTimer = null;
  // the phone's last writes still go to the folder, after any operation
  // under way: the image is taken now, the next run may replace the engine.
  // A read-only folder gets nothing; the run's image stays there to save.
  if (cardSync?.readOnly) return;
  const m = emu, sync = cardSync;
  // a native qemu without card assist (upstream's) counts no writes: its
  // card, left in the run directory, is pulled whatever the phone did
  const native = m?.kind === "native";
  const uncounted = native && !m.cardWrites;
  if (native) {
    // the card as the process left it, which comes back once it has gone
    // (at once after its own exit; a force stop waits for the kill)
    if (sync && (cardDirty || cardUnseenWrites(m) || uncounted)) {
      cardDirty = false;
      cardRunExclusive(() => cardPull(m, sync), true);
    } else if (cardRun && cardImage && !sync) {
      const picked = cardImage;
      m.readRunFile(CARD_PATH).then((bytes) => {
        if (cardImage === picked) cardImage = { ...picked, bytes };
      }, () => { /* the picked image stays */ });
    }
    return;
  }
  if (sync && (cardDirty || cardUnseenWrites(m)) && m) {
    cardDirty = false;
    let img = null;
    try {
      img = m.readFile(CARD_PATH);
    } catch (e) {
      cardLog("Card sync failed: " + e.message);
    }
    if (img) cardRunExclusive(() => cardPull(m, sync, img), true);
  } else if (cardRun && cardImage && !sync && m) {
    // an image card keeps what the phone wrote, as a real one: the next
    // run starts from it (Card downloads it)
    try {
      cardImage = { ...cardImage, bytes: m.readFile(CARD_PATH) };
    } catch { /* the engine is gone: the picked image stays */ }
  }
}

// the card's image to the folder. A pull that fails is tried again, with a
// growing wait, by cardTick while the run lasts (the phone's changes are only
// in the image until then); after the run, by the next boot with this folder
async function cardPull(m, sync, img = m.readRunFile ? null : m.readFile(CARD_PATH)) {
  // a native qemu's card is in its run directory (engine-native.js)
  img ??= await m.readRunFile(CARD_PATH);
  try {
    await sync.pull(img);
  } catch (e) {
    if (sync === cardSync && liveEmu() === m) {
      cardFailure("save");
    } else {
      cardPending = { sync, img };
      cardLog("The phone's last card changes are kept until this folder is used again");
    }
    throw e;
  }
  cardFails = 0;
  cardRetryAt = 0;
  // the phone's changes are saved; a folder that could not be read still
  // waits for a whole refresh (its popup, the amber icon, the advice)
  if (cardStep !== "read") cardStep = null;
  if (cardPending?.sync === sync) cardPending = null;
}

// One card operation at a time. queue: run fn after the one under way (only
// the last queued one runs); otherwise wait for it, then run fn.
async function cardRunExclusive(fn, queue = false) {
  if (cardBusy && queue) {
    cardQueued = fn;
    return cardIdle;
  }
  while (cardBusy) await cardIdle;
  cardBusy = true;
  render();
  let settle;
  cardIdle = new Promise((resolve) => { settle = resolve; });
  try {
    for (let f = fn; f; f = cardQueued, cardQueued = null) {
      try {
        await f();
      } catch (e) {
        if (e === CARD_GONE) continue;
        cardLog("Card sync failed: " + e.message);
        console.error(e);
      }
    }
  } finally {
    cardBusy = false;
    render();
    settle();
  }
}

// the phone's view of the card (0 in, 1 out, 2 going out, 3 reading, 4 not
// seen; | 0x10 waiting for the firmware's card timer), with a counter while
// it changes; returns the state without the flag
function cardShowState(m) {
  const raw = m?.cardState ? m.cardState() : -1;
  const st = raw < 0 ? raw : raw & 0xF;
  const now = performance.now();
  if (st !== cardState) {
    cardState = st;
    cardStateSince = now;
    if (st >= 0) console.log("[card] state:", CARD_STATES[st]);
  }
  uiEmit("card");
  return st;
}

function cardTick() {
  const m = liveEmu();
  if (cardRun) cardShowState(m);
  if (!m?.cardWrites || !cardSync || cardBusy) return;
  const now = performance.now();
  // Refresh contents' retries take the schedule until they run out; a
  // paused phone could not take the card, so they wait for Resume
  if (cardManual > 0) {
    if (cardFails && now >= cardRetryAt && !guestHeld() && !pageAway) {
      cardManual--;
      cardRunExclusive(cardRefresh);
    }
    return;
  }
  if (cardSync.readOnly) return;
  const w = m.cardWrites();
  if (w !== cardWrites) {
    if (cardWrites >= 0) cardDirty = true;
    cardWrites = w;
    cardQuietSince = now;
    if (!cardDirty) cardDirty = w > 0;   // the first look: boot-time writes
    return;
  }
  if (cardDirty && now - cardQuietSince >= CARD_QUIET_MS && now >= cardRetryAt) {
    cardDirty = false;
    const sync = cardSync;
    cardRunExclusive(() => cardPull(m, sync));
  }
}

// The card's waits for the phone count only the time it runs: a refresh
// under way when the phone is paused carries on after Resume, rather than
// giving up on a phone that could not answer and pulling the card out from
// under it.
function phoneClock() {
  let ms = 0, last = performance.now();
  return () => {
    const now = performance.now();
    if (!guestHeld() && !pageAway) ms += now - last;
    last = now;
    return ms;
  };
}

function cardWait(m, done, ms = 10000) {
  return new Promise((resolve, reject) => {
    const waited = phoneClock();
    const step = () => {
      try {
        if (liveEmu() !== m) return reject(CARD_GONE);
        if (m.cardDone() >= done) return resolve();
        if (waited() > ms) return reject(new Error("the emulator did not answer"));
        setTimeout(step, 20);
      } catch (e) {
        reject(e);
      }
    };
    step();
  });
}

// until the phone has acted on the last eject/insert (state "in"), or it
// gave up, or CARD_SETTLE_MS: another change is not started before
function cardSettle(m) {
  return new Promise((resolve) => {
    const waited = phoneClock();
    const step = () => {
      if (liveEmu() !== m) return resolve(-1);
      let st;
      try {
        st = cardShowState(m);
      } catch {
        return resolve(-1);
      }
      if (!m.cardState || st === 0 || st === 1 || st === 4) return resolve(st);
      if (waited() > CARD_SETTLE_MS) return resolve(st);
      setTimeout(step, 250);
    };
    step();
  });
}

// the phone unmounts the card itself first (as "Eject card": it writes its
// FAT and drops its cache, so taking the card out gives no "Data lost"):
// cardUnmount, then wait until the phone has stopped writing.
// Returns false when the firmware cannot be asked (the old way then).
async function cardUnmount(m) {
  if (!m.cardUnmount) return false;
  m.cardUnmount();
  // a stopped phone answers nothing more: waiting out the timeouts on it
  // held the card for seconds, and a Restart's boot image behind it
  const gone = () => { if (liveEmu() !== m) throw CARD_GONE; };
  const waited = phoneClock();
  while (m.cardUnmountState() === 1) {
    if (waited() > 5000) return false;
    await new Promise((r) => setTimeout(r, 20));
    gone();
  }
  if (m.cardUnmountState() !== 2) return false;
  let w = m.cardWrites(), quiet = waited();
  while (waited() - quiet < 600 && waited() < 8000) {
    await new Promise((r) => setTimeout(r, 50));
    gone();
    const w2 = m.cardWrites();
    if (w2 !== w) { w = w2; quiet = waited(); }
  }
  return true;
}

// folder -> phone: unmount, out, pull (not for a read-only folder), rebuild, in
async function cardPush(m) {
  const clean = await cardUnmount(m);
  console.log("[card] clean unmount:", clean);
  const d0 = m.cardDone();
  try {
    m.cardEject();
    await cardWait(m, d0 + 1);
    if (!cardSync.readOnly) {
      const out = m.readRunFile ? await m.readRunFile(CARD_PATH) : m.readFile(CARD_PATH);
      await cardSync.pull(out).catch((e) => { throw cardStepped(e, "save"); });
    }
    const img = await cardSync.rebuild().catch((e) => { throw cardStepped(e, "read"); });
    m.writeFile(CARD_PATH, img);
  } finally {
    // the card goes back in either way: the new image, or the one the
    // phone had when the eject, the pull or the rebuild failed
    if (liveEmu() === m) {
      m.cardInsert(CARD_PATH);
      await cardWait(m, d0 + 2);
    }
  }
  // a Stop during the pull or the rebuild left the card out, and the
  // stopped engine is no base for the next writes
  if (liveEmu() !== m) throw CARD_GONE;
  // the new image is the base; what the phone writes from now on is pulled
  cardWrites = cardWritesIn = m.cardWrites();
  cardDirty = false;
  cardLog(`Card updated from "${cardDir.name}", the phone reads it...`);
  const st = await cardSettle(m);
  if (liveEmu() !== m) throw CARD_GONE;
  cardLog(st === 0 ? `Card updated from "${cardDir.name}" (${new Date().toLocaleTimeString()})`
    : `Card updated from "${cardDir.name}", but the phone has not read it (${CARD_STATES[st] ?? "?"})`);
}

// Refresh contents: the folder onto the card at once (the phone's own changes
// go to the folder first, in cardPush), even when nothing seems changed:
// the phone then reads the card again in any case
async function cardInsertNow() {
  const m = liveEmu();
  if (!m || !cardSync) return;
  cardLog(cardSync.readOnly ? `Putting "${cardDir.name}" on the card as it is, the phone's changes left behind…`
    : `Putting "${cardDir.name}" on the card…`);
  await cardPush(m);
  cardShowState(m);
}

// Refresh contents: the whole refresh. A failed one is tried again on the
// schedule, CARD_MANUAL_TRIES times at most; then the background schedule
// only saves the phone's changes.
const CARD_MANUAL_TRIES = 3;
async function cardRefresh() {
  try {
    await cardInsertNow();
  } catch (e) {
    // a run that ended under it (CARD_GONE, or a module that is gone) is
    // not a failed sync. A read-only folder has no changes to save: what
    // failed is always the folder reaching the phone, and no background
    // retry would ever clear a "save".
    if (e !== CARD_GONE && running) cardFailure(cardSync?.readOnly ? "read" : e?.cardStep ?? "save");
    throw e;
  }
  cardFails = 0;
  cardRetryAt = 0;
  cardStep = null;
  cardManual = 0;
}

/* ------------------------------------------------------------------ */
/* accessory: what is plugged into the phone's system connector         */
/* ------------------------------------------------------------------ */

// board config profile name -> what the dropdown says; a profile missing
// here shows its config name
const ACCESSORY_LABELS = {
  "data-cable": "Data cable", "usb-cable": "USB cable", "usb-cable-nc": "USB cable (NC)",
  "boot-box": "Boot box", "desktop-charger": "Desktop charger",
  "tty": "TTY", "tty-x55": "TTY (x55)",
  "music-set": "Music set", "music-cable": "Music cable",
  "headset-mono": "Headset (mono)", "headset-stereo": "Headset (stereo)",
  "atc-device": "ATC device", "a2i-device": "A2I device",
};

// The accessory connector of the phone that runs, else the one picked:
// { dev, gsm, names, unplugged, plugged }. The list is the board's
// (readAccessories, the same boards.tar qemu boots from), read again when
// the phone or the GSM option changes; a run boots with the board's default
// plugged in. Plugging one in while another is plugged swaps them (the
// connector inserts the unplug); before a run it only chooses what the
// phone starts with.
function renderAccessory() {
  const dev = running ? ranDevice : currentDevice();
  const gsm = running ? acc?.gsm : gsmFor(dev);
  if (acc?.dev !== dev || acc.gsm !== gsm) {
    const conf = dev ? readAccessories(dev + ".toml") : null;
    const names = conf?.names.filter((n) => n !== conf.unplugged) ?? [];
    const kept = accChoice.get(dev);
    // (the connector's "unplugged" name is a choice too: nothing plugged in)
    const plugged = kept != null && (names.includes(kept) || kept === conf?.unplugged) ? kept : bootAccessory(conf);
    acc = { dev, gsm, unplugged: conf?.unplugged ?? null, names, plugged };
  }
}

// a save that went through, where the app's own dialog (no downloads list
// of its own) gives no sign of it: folder, where it went when known
function saveDone(name, folder) {
  say(`${name} saved`);
  uiEmit("note", { id: "saved", kind: "ok", text: `${name} saved.`, small: folder ? `In “${folder}”.` : null });
}

// a save that did not happen, said in a popup whose Retry saves it again
function saveFailed(name, why, again) {
  saveRetry = again;
  say(`${name} could not be saved: ${why}`);
  const w = String(why);
  uiEmit("note", { id: "save", kind: "err", text: `${name} wasn't saved.`, small: w.charAt(0).toUpperCase() + w.slice(1) });
}
let saveRetry = null;

function downloadBlob(blob, name) {
  // a WebView (the Android shell) cannot save a blob: URL; its host asks where
  if (globalThis.pmbNative?.save) {
    globalThis.pmbNative.save(blob, name)
      .then((saved) => { if (saved) saveDone(typeof saved === "string" ? saved : name); },
        (e) => saveFailed(name, e?.message ?? e, () => downloadBlob(blob, name)));
    return;
  }
  // the desktop app has no downloads list: how a save ended comes back
  // (main.mjs's will-download), a failed one with a Retry
  if (globalThis.pmbNative?.onSaved) lastDownload = { blob, name };
  const a = document.createElement("a");
  const url = a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  // a revoke in the same tick has cancelled large downloads in Safari; once
  // the download has begun the blob is not needed, and a flash is 32-128 MiB
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function downloadRunFile(path, name) {
  const m = emu;
  if (!m?.exists(path)) return false;
  // a native qemu's files are in its run directory, which the guest writes
  if (m.readRunFile) {
    m.readRunFile(path).then(
      (bytes) => downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), name),
      (e) => saveFailed(name, e?.message ?? e, () => downloadRunFile(path, name)));
    return true;
  }
  downloadBlob(new Blob([m.readFile(path)], { type: "application/octet-stream" }), name);
  return true;
}

/* ------------------------------------------------------------------ */
/* LCD capture: a PNG of the screen, or a .mp4/.webm of it            */
/* ------------------------------------------------------------------ */

// "siemens-s75-20260915-023000": the phone of the run this file came from
function captureName() {
  return savedName(ranDevice ?? currentDevice(), "phone");
}

// MediaRecorder over canvas.captureStream: the frames the guest paints, at
// most 30 fps. Only a paint makes a frame (Chromium's requestFrame() does not
// for an unchanged canvas), so a still screen would give none, and a file
// with no video track: startRecording repaints one pixel of the screen onto
// itself at the start and every REC_STILL_MS.
// "Finish" is the only verb for ending a capture — "Stop" belongs to the
// emulator, and on a phone the two controls sit side by side.
const REC_TYPES = [
  "video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4",
  "video/webm;codecs=h264",
  "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm",
];
// The same order with the phone's sound: AAC beside H.264, Opus in webm.
const REC_AV_TYPES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4",
  "video/webm;codecs=h264,opus",
  "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm",
];
// H.264 first: where the browser can record it the file plays anywhere,
// and the mp4 container is the one Safari writes. VP9/VP8 webm remain
// the fallback, so the extension follows whatever isTypeSupported picks.
// asked once: the answers cannot change, and render() wants one every time
const recTypes = typeof MediaRecorder === "undefined" ? []
  : [REC_TYPES, REC_AV_TYPES].map((list) => list.find((t) => MediaRecorder.isTypeSupported(t)));
const recType = (sound = true) => recTypes[sound ? 1 : 0];
const recExt = (t) => t?.startsWith("video/mp4") ? ".mp4" : ".webm";
let recorder = null;
let recDone = [];     // run after the file has been handed over
let recStill = 0;     // the interval asking for a frame of a still screen
const REC_STILL_MS = 250;
// A recording leaves out the time the phone is held (Pause, the web's
// hidden-tab pause, the Android app off screen): MediaRecorder's own pause
// drops that span from the file in Chromium and Firefox alike, so the video
// goes on from the frame it stopped at. Its clock holds meanwhile.
let recT0 = 0;        // performance.now() at the start
let recHeldMs = 0;    // the time spent held so far
let recHeldAt = null; // when the hold under way began
const recMs = () => (recorder ? (recHeldAt ?? performance.now()) - recT0 - recHeldMs : null);
const recSupported = typeof MediaRecorder !== "undefined";

function say(msg) { $("live-region").textContent = msg; }

// after = what to do once the capture has been saved (Stop finishes the
// recording before it takes the guest down). A Finish while the file is
// still being written must not drop a Stop that is waiting for it.
function finishRecording(after = null) {
  if (!recorder) { after?.(); return; }
  if (after) recDone.push(after);
  if (recorder.state !== "inactive") recorder.stop();
}
// the guest going away mid-capture: flush whatever was recorded
const stopRecording = () => finishRecording();

// Firefox's WebM says its Duration is 0: MediaRecorder writes the header
// first and never goes back to it, so players show no length and can't seek.
// The element is there at its full eight bytes, so the real length goes over
// it in place. A header with a real Duration, or none, is left as it is.
async function webmDuration(blob, ms) {
  if (!blob.type.startsWith("video/webm")) return blob;
  const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
  const find = (id, from) => {
    for (let i = from; i + id.length <= head.length; i++)
      if (id.every((b, k) => head[i + k] === b)) return i;
    return -1;
  };
  const info = find([0x15, 0x49, 0xa9, 0x66], 0);
  const at = info < 0 ? -1 : find([0x44, 0x89, 0x88], info);
  if (at < 0 || at + 11 > head.length) return blob;
  const dur = new DataView(head.buffer, at + 3, 8);
  if (dur.getFloat64(0) !== 0) return blob;
  // Duration counts in TimecodeScale's ticks (nanoseconds each), 1 ms unless said
  let scale = 1e6;
  const ts = find([0x2a, 0xd7, 0xb1], info);
  if (ts >= 0 && ts < at && (head[ts + 3] & 0xf8) === 0x80) {
    scale = 0;
    for (let k = 0; k < (head[ts + 3] & 7); k++) scale = scale * 256 + head[ts + 4 + k];
  }
  dur.setFloat64(0, ms * 1e6 / (scale || 1e6));
  return new Blob([head, blob.slice(head.length)], { type: blob.type });
}

function startRecording() {
  if (recorder || !recSupported) return;
  const video = canvas.captureStream(30);
  const sound = recordSound();
  let stream = new MediaStream([...video.getVideoTracks(), ...(sound?.getAudioTracks() ?? [])]);
  let mimeType = recType(!!sound);
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  } catch {
    // a browser that cannot mux the sound in still records the screen
    endRecordSound();
    stream = video;
    mimeType = recType(false);
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  }
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recStill);
    for (const t of stream.getTracks()) t.stop();
    endRecordSound();
    const ms = recMs();
    recorder = null;
    render();
    const name = captureName() + recExt(mimeType);
    if (chunks.length) {
      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      downloadBlob(await webmDuration(blob, ms).catch(() => blob), name);
    }
    say("Recording saved");
    for (const after of recDone.splice(0)) after();
  };
  try {
    recorder.start();
    recT0 = performance.now();
    recHeldMs = 0;
    recHeldAt = null;
  } catch (e) {
    // a recorder that never started never fires onstop either
    for (const t of stream.getTracks()) t.stop();
    endRecordSound();
    recorder = null;
    console.warn("[record]", e);
    say("Recording could not start");
    return;
  }
  recStillGo();
  syncRecHold();
  render();
  say("Recording started");
}

function recStillGo() {
  const still = () => ctx.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
  still();
  recStill = setInterval(still, REC_STILL_MS);
}

function syncRecHold() {
  if (!recorder || recorder.state === "inactive") return;
  const hold = guestHeld() || pageAway;
  if (hold && recorder.state === "recording") {
    recorder.pause();
    clearInterval(recStill);
    recHeldAt = performance.now();
  } else if (!hold && recorder.state === "paused") {
    recorder.resume();
    recHeldMs += performance.now() - recHeldAt;
    recHeldAt = null;
    // a screen that stays still after Resume still needs a frame to open
    // the resumed part
    recStillGo();
  }
}

/* ------------------------------------------------------------------ */
/* the guest's serial port                                              */
/* ------------------------------------------------------------------ */

// qemu writes the phone's serial port to a file (-serial file:), and the
// engine hands the page each write as the phone makes it (tapSerial), so
// nothing has to watch the file.

const SERIAL_PATH = "/serial.log";
const SERIAL_KEEP = 16384;   // the tail the <pre> holds; Download has it all

let serialTapped = false;    // the callback is in place for this run
let serialText = "";         // that tail, exactly as the guest printed it
let serialTotal = 0;         // the bytes the guest has printed this run
let serialNl = 0;            // ...and the newlines among them
let serialFresh = false;     // a Start is on its way: the log restarts
let cardLines = [];          // the card sync's log: { at: serialTotal then, text }
let serialWork = 0, serialDraw = 0;
let serialPolled = 0;        // the log's size at the last poll (no tap)
let exitScanned = 0;         // serialText up to here holds no EXIT marker

function tapSerial(run) {
  try {
    // ?serialpoll=1 exercises the fallback deliberately
    if (QS.get("serialpoll") === "1") {
      return (serialTapped = false);
    }
    const dec = new TextDecoder("latin1");
    // preRun is where this run's log starts: a phone that crashes before
    // the factory's promise resolves has already printed by then
    resetSerial();
    // the rest of the work is left to a timeout: the guest waits on the write
    run.tapSerial(SERIAL_PATH, (bytes) => {
      serialAppend(dec.decode(bytes));
      if (!serialWork) serialWork = setTimeout(onSerial, 0);
    });
    return (serialTapped = true);
  } catch (e) {
    console.warn("serial tap unavailable, falling back to polling:", e);
    return (serialTapped = false);
  }
}

function serialAppend(t) {
  serialText += t;
  serialTotal += t.length;
  for (let i = t.indexOf("\n"); i >= 0; i = t.indexOf("\n", i + 1)) serialNl++;
}

// the log's lines since Start, the card sync's among them
function serialLineCount() {
  return serialNl + (serialText && !serialText.endsWith("\n") ? 1 : 0) + cardLines.length;
}

// Where the card lines go in text, the log from byte base on: after the line
// the guest was printing at each one's byte (a line printed since the tail
// was cut is not in it)
function cardInserts(text, base) {
  const out = [];
  let from = 0;
  for (const c of cardLines) {
    if (c.at < base) continue;
    let j = Math.min(c.at - base, text.length);
    if (j > 0 && text[j - 1] !== "\n") {
      const nl = text.indexOf("\n", j);
      j = nl < 0 ? text.length : nl + 1;
    }
    j = Math.max(j, from);
    out.push({ j, line: `[card] ${c.text}\n` });
    from = j;
  }
  return out;
}

function withCardLines(text, base = 0) {
  let out = "", i = 0;
  for (const { j, line } of cardInserts(text, base)) {
    out += text.slice(i, j);
    if (out && !out.endsWith("\n")) out += "\n";
    out += line;
    i = j;
  }
  return out + text.slice(i);
}

// Off the syscall, once per batch of writes.
function onSerial() {
  serialWork = 0;
  if (serialText.length > SERIAL_KEEP * 2) {
    exitScanned = Math.max(0, exitScanned - (serialText.length - SERIAL_KEEP));
    serialText = serialText.slice(-SERIAL_KEEP);
  }
  if (!serialDraw) serialDraw = setTimeout(drawSerial, 200);  // the DOM, at 5 Hz
  watchForExit();
}

function drawSerial() {
  serialDraw = 0;
  uiEmit("serial");
}

// a fresh run starts with an empty log: drop the previous one and fold the
// box away again until this guest prints its first line
function resetSerial() {
  clearInterval(serialTimer);
  clearTimeout(serialDraw);
  serialWork = serialDraw = serialPolled = exitScanned = 0;
  serialTotal = serialNl = 0;
  serialText = "";
  serialFresh = false;
  uiEmit("serial");
}

// Once the engine is up. With the tap in place the bytes have been arriving
// since preRun and there is nothing to start; an engine that could not tap
// the log falls back to reading it on a timer, the way the page used to.
function startSerial() {
  if (serialTapped) return;
  resetSerial();
  serialTimer = setInterval(pollSerial, 1000);
}

function pollSerial() {
  if (serialRead(emu)) onSerial();
}

// what the log has grown by since the last look; true when it grew
function serialRead(m) {
  if (!m) return false;
  try {
    if (!m.exists(SERIAL_PATH)) return false;
    const size = m.size(SERIAL_PATH);
    if (size === serialPolled) return false;
    if (size < serialPolled) {   // a new log
      serialPolled = serialTotal = serialNl = exitScanned = 0;
      serialText = "";
    }
    const data = m.readFile(SERIAL_PATH, serialPolled);
    serialPolled += data.length;
    serialAppend(new TextDecoder("latin1").decode(data));
    return true;
  } catch {
    return false;   // not there yet
  }
}

// Copy and Download hand out the whole log, not the tail the <pre> holds.
function serialBytes() {
  try { return emu?.readFile(SERIAL_PATH) ?? null; }
  catch { return null; }
}

// the whole log with the card lines, as the guest's bytes (latin1) and the
// card lines' text
function serialParts() {
  const bytes = serialBytes();
  if (!bytes) return [withCardLines(serialText, serialTotal - serialText.length)];
  if (!cardLines.length) return [bytes];
  const text = new TextDecoder("latin1").decode(bytes);
  const parts = [];
  let i = 0;
  for (const { j, line } of cardInserts(text, 0)) {
    parts.push(bytes.subarray(i, j));
    if (j > 0 && text[j - 1] !== "\n") parts.push("\n");
    parts.push(line);
    i = j;
  }
  parts.push(bytes.subarray(i));
  return parts;
}

function saveSerial() {
  const blob = new Blob(serialParts(), { type: "text/plain" });
  if (blob.size) downloadBlob(blob, captureName() + "-serial.log");
}

// wrap: long lines fold instead of scrolling sideways.
// follow: stick to the newest line; off lets you read back while it grows.
// Both on unless turned off.
const serOpt = { wrap: store.get("ser-wrap") !== "0", tail: store.get("ser-tail") !== "0" };
function setSerialOpt(which, on) {
  serOpt[which] = on;
  store.set(which === "wrap" ? "ser-wrap" : "ser-tail", on ? "1" : "0");
}

/* ------------------------------------------------------------------ */
/* Sound                                                                */
/* ------------------------------------------------------------------ */

// qemu's emscripten audio backend (qemu-wasm/audio/wasmaudio.c) publishes S16
// frames into a ring that lives in the wasm heap; audio-worklet.js drains it
// on the audio render thread, reading the same SharedArrayBuffer. Nothing is
// copied through here per buffer — this side only sizes the guest's mixer to
// the output device, hands the worklet the ring's address, and owns the one
// word the backend reads to decide whether anybody is listening.
//
// Muted is not the same as "no audiodev": the backend keeps consuming at the
// nominal rate when nobody listens, so the guest's PCM pipeline drains either
// way and a mute never changes what the firmware is timing against.
const RING_WORDS = 16, RING_ACTIVE = 6, RING_UNDERRUNS = 8;
const SOUND_KEY = "opt-sound";
let audioCtx = null;      // one per run: startRun() creates it, endAudio() closes it
let audioNode = null;
let speaker = null;       // gain between the worklet and the device: the mute
let recSound = null;      // MediaStreamAudioDestinationNode while a capture records
let audioHdr = null;      // Int32Array over the ring header while attached
let audioFeed = false;    // audioNode keeps its own ring, fed qemu's REC_AUDIO (native)
let workletReady = null;  // addModule() promise, resolved once
let soundOn = store.get(SOUND_KEY) !== "0";

function audioContext() {
  if (audioCtx) return audioCtx;
  const AC = window.AudioContext ?? window.webkitAudioContext;
  if (!AC) return null;
  try {
    audioCtx = new AC({ latencyHint: "interactive" });
  } catch {
    return null;
  }
  // A backgrounded tab suspends the context: stop claiming a listener, or the
  // ring fills and back-pressure stalls the guest's audio pipeline.
  audioCtx.onstatechange = updateListening;
  return audioCtx;
}

// The end of a run closes its context. A context kept for the page kept its
// AudioWorklet's isolate too, and that isolate held every finished run's
// 2 GiB heap (the ring's buffer) until it happened to collect (PA-1). The
// next Start makes a new one; speaker and worklet belong to the old one. A
// capture still saving its file keeps the context until it has.
function endAudio() {
  const ac = audioCtx;
  if (!ac) return;
  audioCtx = null;
  speaker = null;
  workletReady = null;
  ac.onstatechange = null;
  const close = () => ac.close().catch(() => {});
  if (recorder) recDone.push(close); else close();
}

// What the guest's mixer resamples to. Matching the device's own rate leaves
// the worklet copying frames instead of interpolating them.
function audioRate() {
  return audioContext()?.sampleRate ?? 48000;
}

function setRingActive(on) {
  if (audioHdr) Atomics.store(audioHdr, RING_ACTIVE, on ? 1 : 0);
  else if (audioFeed) audioNode?.port.postMessage({ type: "active", on: !!on });
}

// The ring is drained while the speaker plays or a capture records; a mute
// during a capture only closes the speaker's gain.
function updateListening() {
  setRingActive((soundOn || !!recSound) && audioCtx?.state === "running");
  if (speaker) speaker.gain.value = soundOn ? 1 : 0;
  // a native qemu plays through the computer's own audio: muted there
  liveEmu()?.setMuted?.(!soundOn);
}

// Opening the microphone switches a mobile browser into call mode, which can
// leave the speaker's context suspended or (Safari) "interrupted", where
// resume() alone does nothing. Only a gesture may restart it: the mic and
// sound buttons call this.
async function wakeSpeaker() {
  const ac = audioCtx;
  if (!ac || !(soundOn || recSound) || ac.state === "running" || ac.state === "closed") return;
  try {
    if (ac.state === "interrupted") await ac.suspend();
    await ac.resume();
  } catch { /* the next gesture tries again */ }
  updateListening();
}

// The phone's sound for a capture (null without one), whether or not the
// speaker is muted. Called from the record click, so the context may resume.
function recordSound() {
  const ac = audioContext();
  if (!ac?.createMediaStreamDestination) return null;
  recSound = ac.createMediaStreamDestination();
  audioNode?.connect(recSound);
  // a desktop run's qemu plays the sound itself: its mix comes for the capture
  const m = liveEmu();
  if (m?.kind === "native" && !m.pageAudio && !audioNode) attachFeed(m, false);
  ac.resume().catch(() => {}).then(updateListening);
  updateListening();
  return recSound.stream;
}

function endRecordSound() {
  if (!recSound) return;
  try { audioNode?.disconnect(recSound); } catch { /* the guest went away first */ }
  recSound = null;
  const m = liveEmu();
  if (audioFeed && m?.kind === "native" && !m.pageAudio) {
    m.setRec?.(false);
    detachAudio();
  }
  updateListening();
}

// A native run's sound in the page: qemu streams its mix (REC_AUDIO) and the
// worklet keeps the ring itself, fed over its port. Android plays it
// (toSpeaker); on the desktop, where qemu plays it, it only goes to a capture.
async function attachFeed(m, toSpeaker) {
  const ac = audioContext();
  if (!ac || !m.setAudioSink) return;
  try {
    workletReady ??= ac.audioWorklet.addModule(new URL("./engine/audio-worklet.js", import.meta.url));
    await workletReady;
    // a capture that ended while the module loaded wants no feed
    if (liveEmu() !== m || audioNode || (!toSpeaker && !recSound)) return;
    const node = new AudioWorkletNode(ac, "qemu-audio", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    if (toSpeaker) {
      if (!speaker) {
        speaker = ac.createGain();
        speaker.connect(ac.destination);
      }
      node.connect(speaker);
    }
    if (recSound) node.connect(recSound);
    // REC_AUDIO's fixed format (doc/page-protocol.md)
    node.port.postMessage({ type: "feed", freq: 44100, channels: 2 });
    audioNode = node;
    audioFeed = true;
    m.setAudioSink((msg, transfer) => node.port.postMessage(msg, transfer));
    m.setRec(true);
    if (soundOn || recSound) await ac.resume();
    if (liveEmu() !== m) return;
    updateListening();
  } catch (e) {
    workletReady = null;
    console.log("[audio]", e);
  }
}

async function attachAudio() {
  const m = liveEmu();
  if (m?.kind === "native") {
    if (m.pageAudio) await attachFeed(m, true);
    else updateListening();   // qemu plays it through the computer's audio
    return;
  }
  const ac = audioContext();
  if (!m?.audioRing || !ac) return;
  const ring = m.audioRing();
  if (!ring) return;
  try {
    workletReady ??= ac.audioWorklet.addModule(new URL("./engine/audio-worklet.js", import.meta.url));
    await workletReady;
    // the guest this was for may have exited (and detachAudio run) meanwhile
    if (liveEmu() !== m) return;
    const node = new AudioWorkletNode(ac, "qemu-audio", {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    if (!speaker) {
      speaker = ac.createGain();
      speaker.connect(ac.destination);
    }
    node.connect(speaker);
    if (recSound) node.connect(recSound);
    node.port.postMessage({ type: "ring", buffer: ring.buffer, ptr: ring.ptr });
    audioNode = node;
    audioHdr = new Int32Array(ring.buffer, ring.ptr, RING_WORDS);
    if (soundOn || recSound) await ac.resume();
    if (liveEmu() !== m) return;
    updateListening();
  } catch (e) {
    workletReady = null;   // a failed addModule must not poison the next boot
    console.log("[audio]", e);
  }
}

function detachAudio() {
  setRingActive(false);
  audioHdr = null;
  if (audioFeed) {
    audioFeed = false;
    liveEmu()?.setAudioSink?.(null);
  }
  if (audioNode) {
    audioNode.port.postMessage({ type: "stop" });
    audioNode.disconnect();
    audioNode = null;
  }
}

async function setSound(on) {
  if (soundOn === on) return;
  soundOn = on;
  store.set(SOUND_KEY, soundOn ? "1" : "0");
  render();
  // the run's context; between runs there is none, and the next Start makes it
  const ac = audioCtx;
  if (!ac) {
    liveEmu()?.setMuted?.(!soundOn);
    return;
  }
  if (soundOn) await wakeSpeaker();
  updateListening();
}

// The microphone (mic.js): off until pressed, the browser asks then. Pressed
// before Start, it goes to the run once the phone is live; the end of a run
// turns it off.
const mic = new Mic({ onEnd: () => render() });
window.__mic = mic;   // debugging and headless checks

// Everything above is module-scoped, so a harness driving the page has no
// other way to ask whether the context actually started (tools/probes/audioprobe.mjs).
window.__audio = () => ({
  state: audioCtx?.state ?? null,
  rate: audioCtx?.sampleRate ?? 0,
  on: soundOn,
  attached: !!audioHdr,
});

/* ------------------------------------------------------------------ */
/* LCD painting                                                         */
/* ------------------------------------------------------------------ */

const canvas = $("lcd");
const ctx = canvas.getContext("2d");

function startPainting() {
  cancelAnimationFrame(rafHandle);
  // one ImageData for every frame of a size: this runs at the display's
  // rate on the main thread, next to the canvas upload it feeds
  let img = null, dst = null;
  const step = () => {
    rafHandle = requestAnimationFrame(step);
    const m = liveEmu();
    if (!m?.fbPixels) return;
    if (!m.fbTakeDirty()) return;
    const w = m.fbWidth(), h = m.fbHeight(), stride = m.fbStride();
    if (w <= 0 || h <= 0) return;
    let fresh = false;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      fresh = true;
      // the guest's panel ratio is the real one, for this board's later boots too
      if (ranDevice) panelCache.set(ranDevice, { w, h });
    }
    const tPaint = performance.now();
    if (img?.width !== w || img.height !== h) {
      img = ctx.createImageData(w, h);
      dst = new Int32Array(img.data.buffer);
      fresh = true;
    }
    // the engine's screen: XRGB8888 words, rows stride bytes apart
    const rowWords = stride >> 2;
    const src = m.fbPixels(rowWords * h);
    // dst still holds the frame painted last. A guest often sends its screen
    // again unchanged (towerblox: 4 frames in 10), and a canvas update costs
    // the compositor and the GPU far more than this compare: on a phone it
    // takes the emulator's speed with it (doc/native/android.md section 7).
    let changed = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let o = y * rowWords, end = o + w; o < end; o++) {
        const px = src[o];
        // XRGB8888 (LE u32 0x00RRGGBB) -> canvas RGBA (LE u32 0xffBBGGRR):
        // swap R and B, then set alpha.
        const v = 0xff000000 | ((px & 0x000000ff) << 16)
                | (px & 0x0000ff00) | ((px >>> 16) & 0x000000ff);
        changed |= dst[i] ^ v;
        dst[i++] = v;
      }
    }
    if (changed || fresh) {
      ctx.putImageData(img, 0, 0);
      if (litV == null && dst.some((x) => x !== dst[0])) {
        litV = m.vclock();
        if (blankHint) { blankHint = false; render(); }
      }
    }
    paintMs += performance.now() - tPaint;
    if (firstFrameV == null) {
      firstFrameV = m.vclock();
      render();
      uiEmit("firstframe");
    }
  };
  rafHandle = requestAnimationFrame(step);
}

// Everything that feeds off a live guest: the paint loop, the serial poll,
// the HUD sampler and the audio.
function stopGuestOutput() {
  cancelAnimationFrame(rafHandle);
  clearInterval(serialTimer);
  stopHudTimer();
  detachAudio();
}

/* ------------------------------------------------------------------ */
/* Siemens EXIT: the firmware's own crash dump, off the serial port      */
/* ------------------------------------------------------------------ */

// A Siemens phone that panics prints a crash dump on the trace USART and
// then stops being a phone. Two generations, two shapes of the same dump —
// the labels are the firmware's own, lifted from the images in fullflashes/:
//
//   x75/x85 (S75, EL71, C81)      x65 (S65, S66, C65)
//   >>EXIT<<                      EXIT: 000E:F7FB     <- the marker is the code
//   ExitType: Processor Exit      FILE:               <- the value follows as
//   ExitCode: 0x0206              ddsphw                 its own message
//   FILE: Prefetch_Abort!         CPSR: 60000130
//   At address: 0xA068C7A8        CepId: FFFF
//   ExitString: Address: 0x…      ExitString:
//   CepId: 0x430F                 0801
//   CepName: DDL_HANDLER
//   CPSR: 0x20000110
//   Checksum: 0x0000
//
// Receiving one ends the run — there is nothing left to run — and the page
// says so: a short beep, the last frame kept on the canvas, and Phone
// stopped showing that screen with the dump over it.

const EXIT_SETTLE_MS = 250;  // quiet on the port = the dump is all here
const EXIT_MAX_MS = 2000;    // …and a phone that will not stop talking

let exitReport = null;    // the dump this run ended on, once it is complete
let exitPending = null;   // { at, timer } while one is still being printed

// Called whenever the phone has printed something (and once more when the
// guest goes away). A dump takes several writes, so it is presented once the
// port has gone quiet — never later than EXIT_MAX_MS after its first byte,
// in case the firmware carries on talking.
function watchForExit() {
  if (exitReport || !ranDevice?.startsWith("siemens-")) return;
  if (!exitPending) {
    // only what is new can hold a marker, so the whole tail is parsed only
    // once one has arrived (backed off so one split across writes is seen)
    const from = Math.max(0, exitScanned - EXIT_MARK.length + 1);
    if (serialText.indexOf(EXIT_MARK, from) < 0 && serialText.indexOf(EXIT_HEAD, from) < 0) {
      exitScanned = serialText.length;
      return;
    }
    if (!parseExit(serialMessages(serialText))) return;
    exitPending = { at: performance.now(), timer: 0 };
  }
  clearTimeout(exitPending.timer);
  exitPending.timer = setTimeout(() => presentPendingExit(), Math.min(EXIT_SETTLE_MS,
    Math.max(0, exitPending.at + EXIT_MAX_MS - performance.now())));
}

function presentPendingExit(quit = true) {
  clearTimeout(exitPending?.timer);
  const report = parseExit(serialMessages(serialText));
  if (report) presentExit(report, quit);
  else exitPending = null;
}

// The guest has gone: whatever it printed on its way out is all there is.
// (Its log outlives it — MEMFS does — so a run whose tap never installed is
// read back from the file here.)
function finalExitCheck() {
  if (exitReport || !ranDevice?.startsWith("siemens-")) return;
  // without the tap the log is the last poll's, up to a second old
  if (!serialTapped) serialRead(emu);
  presentPendingExit(false);
}

function presentExit(report, quit) {
  if (exitReport) return;
  exitReport = report;
  exitPending = null;
  stopGuestOutput();       // the last frame the phone drew stays on the canvas
  setProgress("");
  beep();
  if (quit) liveEmu()?.quit();
  render();
  say(`Firmware EXIT — ${[report.type, report.code].filter(Boolean).join(" ") || "no details"}`
    + ". The emulator has stopped.");
}

function clearExit() {
  clearTimeout(exitPending?.timer);
  exitReport = null;
  exitPending = null;
}

// ~80 ms: long enough to notice, short enough not to be an alarm. Start was
// a user gesture, so the context is allowed to make a sound; a browser that
// refuses anyway leaves the rest of the report exactly as it is.
function beep() {
  try {
    const AC = window.AudioContext ?? window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    ac.resume?.();
    const t = ac.currentTime;
    const osc = ac.createOscillator(), gain = ac.createGain();
    osc.type = "square";
    osc.frequency.value = 880;
    // ramps at both ends: a square wave switched on at full gain clicks
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.16, t + 0.008);
    gain.gain.setValueAtTime(0.16, t + 0.055);
    gain.gain.linearRampToValueAtTime(0, t + 0.08);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.085);
    osc.onended = () => ac.close();
  } catch { /* no audio: nothing to say about it */ }
}

/* ------------------------------------------------------------------ */
/* the screen box (the UI sizes and places it)                          */
/* ------------------------------------------------------------------ */

const lcdWrap = document.querySelector(".lcd-wrap");

// The strip drops whole tokens to fit the box it sits on, which is the one
// piece of text fitting CSS cannot do; everything else about it is style.
// The box resizes for every reason the layout can change — window, rotation,
// URL bar, fullscreen, a board with a different panel.
new ResizeObserver(() => refitHud()).observe(lcdWrap);
function refitHud() { if (!hudEl.hidden) drawHud(); }
document.fonts?.ready.then(refitHud);

/* ------------------------------------------------------------------ */
/* Performance HUD: two lines, and never a third                        */
/* ------------------------------------------------------------------ */

// Per-second guest rates, on the page itself so a phone can report them
// without a debugger. Line 1: speed (virtual seconds per wall second — 1.0
// is real time), MIPS (guest insns/s), fps, the page's own paint cost, lag
// (wall − virtual since the run started: time the guest lost to a slow
// host; below zero on a clock that runs ahead of it) and halts/s. Line 2: the
// machine they were measured on. Whatever the width, it is exactly two
// lines: tokens are dropped off the line, never wrapped or shrunk.
let paintMs = 0;
let hudTimer = 0;
const HUD_MS = 500;          // 2 Hz — a readable number, not a per-frame one
const HUD_KEEP = 120;        // 60 s of samples for "Copy diagnostics"
const HUD_AVG = 20;          // the 10 s averages it still carries

let hudSamples = [];
let hudLast = null, hudNow = null, hudT0 = 0, hudV0 = null;
// lag has its own origin because the real-time cap forgives its debt when
// it switches from banked to its paced phase (strict, or budget: down to
// the 500 ms cap): measured from hudT0 it would freeze at the switch and
// show a debt that no longer exists, for the rest of the run.
let lagT0 = 0, lagV0 = null;
let slowSince = 0, fastSince = 0;

/* ---- shortUserAgent(): "Android 8 · Chrome 147 · SM-G955U" ---- */

let uaShort = null;   // built once per page load

function shortUserAgent() { return uaShort ??= buildShortUA(null); }

// the model and the platform version only come asynchronously: take the
// synchronous answer now and refine it the moment they land
navigator.userAgentData?.getHighEntropyValues?.(["platformVersion", "model"])
  .then((hi) => {
    uaShort = buildShortUA(hi);
    hudEnvCache = null;
    if (!hudEl.hidden) drawHud();
  })
  .catch(() => {});

/* ---- the two lines ---- */

const HUD_SEP = " · ";
const hudPad = (s, n) => String(s).padStart(n);

// Every token is padded to a fixed width, so a line does not jitter as its
// numbers move. `drop` is the order they leave in when the line will not
// fit, lowest first: paint goes before halts because the two narrow cases
// pin it that way (272px keeps speed, MIPS, fps and lag; 312px keeps
// halt/s too).
// An engine without a counter (a native qemu has no instruction count, and
// upstream's no halt count) has no token for it.
function metricTokens(r) {
  if (!r) return [];
  const lag = Math.max(0, r.lag);
  return [
    { t: `${r.vratio.toFixed(2)}×`, drop: 6,
      cls: "hud-speed " + (r.vratio >= 0.95 ? "good" : r.vratio >= 0.8 ? "warn" : "bad") },
    r.mips == null ? null : { t: `${hudPad(r.mips.toFixed(1), 4)} MIPS`, drop: 5 },
    { t: `${hudPad(Math.round(r.fps), 2)} fps`, drop: 4 },
    { t: `${hudPad(Math.round(r.paint), 3)} ms`, drop: 1 },
    { t: `lag ${hudPad(lag.toFixed(1), 3)}s`, drop: 3,
      cls: lag >= 3 ? "hud-lag bad" : lag >= 1 ? "hud-lag warn" : "" },
    r.halts == null ? null : { t: `${hudPad(Math.round(r.halts), 3)} halt/s`, drop: 2 },
  ].filter(Boolean);
}

let hudEnvCache = null;
function envTokens() {
  if (hudEnvCache) return hudEnvCache;
  const t = [{ t: shortUserAgent(), drop: 4 }];
  if (navigator.hardwareConcurrency) t.push({ t: `${navigator.hardwareConcurrency}c`, drop: 3 });
  if (navigator.deviceMemory) t.push({ t: `${navigator.deviceMemory} GB`, drop: 2 });
  if (crossOriginIsolated) t.push({ t: "isolated", drop: 1 });
  return (hudEnvCache = t);
}

// The budget in characters: how many glyphs of the lines' own monospace font
// fit the container, less two. Measured from a hidden "0" — once per font,
// which changes with the screen's width (the type is sized off it).
let hudCharW = 0, hudCharFont = "";
function hudCharWidth() {
  // not the `font` shorthand: Chrome serializes it to "" as soon as
  // font-variant-numeric is set, which would make every font look the same
  const s = getComputedStyle(hudRuler);
  const font = `${s.fontSize} ${s.fontWeight} ${s.fontFamily}`;
  if (font !== hudCharFont) {
    hudRuler.textContent = "0".repeat(20);   // 20 of them: sub-pixel advances
    const w = hudRuler.getBoundingClientRect().width / 20;
    hudRuler.textContent = "0";
    if (w > 0) { hudCharW = w; hudCharFont = font; }
  }
  return hudCharW;
}

function hudBudget() {
  const w = hudEl.getBoundingClientRect().width;
  const cw = hudCharWidth();
  return cw > 0 && w > 0 ? Math.floor(w / cw) - 2 : Infinity;
}

function drawLine(el, tokens, budget) {
  const keep = tokens.slice();
  const width = () => keep.reduce((n, k) => n + k.t.length, 0)
    + Math.max(0, keep.length - 1) * HUD_SEP.length;
  while (keep.length > 1 && width() > budget) {
    let worst = 0;
    for (let i = 1; i < keep.length; i++) if (keep[i].drop < keep[worst].drop) worst = i;
    keep.splice(worst, 1);
  }
  const out = [];
  for (const k of keep) {
    if (out.length) out.push(document.createTextNode(HUD_SEP));
    const s = document.createElement("span");
    if (k.cls) s.className = k.cls;
    s.textContent = k.t;
    out.push(s);
  }
  el.replaceChildren(...out);
}

function drawHud() {
  const budget = hudBudget();
  drawLine(hudMetricsEl, metricTokens(hudNow), budget);
  drawLine(hudEnvEl, envTokens(), budget);
}

/* ---- sampling ---- */

function hudTick() {
  const m = liveEmu();
  const native = m?.kind === "native";
  if (!(m?.insns || native)) return;
  // a clock held on purpose is neither a stall nor a slow phone; the
  // samples start over at Resume (setPaused)
  if (guestHeld()) { hudLast = null; stallMark = null; stallMs = 0; slowSince = 0; fastSince = 0; return; }
  const s = { t: performance.now(), v: m.vclock(), insns: m.insns ? m.insns() : null,
    fb: m.fbUpdates(), halts: m.halts ? m.halts() : native ? null : 0, paint: paintMs };
  // virtual time already on the clock when this window opened: lag is wall
  // minus virtual *since then*, the only thing this window can measure
  hudV0 ??= s.v;
  lagV0 ??= s.v;
  // old dists have no such export — treat them as "off"
  const b = !!m.clockBanked?.();
  if (b !== banked) {
    // lag left at the end of the bank is written off, so it restarts here
    if (banked) { lagT0 = s.t; lagV0 = s.v; }
    banked = b;
    render();     // __ui is rebuilt there, not per tick
  }
  if (hudLast) {
    const dt = (s.t - hudLast.t) / 1000;
    hudNow = {
      wall: (s.t - hudT0) / 1000,
      mips: s.insns == null ? null : (s.insns - hudLast.insns) / 1e6 / dt,
      vratio: (s.v - hudLast.v) / 1e9 / dt,
      fps: (s.fb - hudLast.fb) / dt,
      halts: s.halts == null ? null : (s.halts - hudLast.halts) / dt,
      paint: (s.paint - hudLast.paint) / dt,      // ms of page paint per second
      lag: (s.t - lagT0) / 1000 - (s.v - lagV0) / 1e9,
    };
    hudSamples.push({
      wall: +hudNow.wall.toFixed(1), mips: hudNow.mips == null ? null : +hudNow.mips.toFixed(1),
      vratio: +hudNow.vratio.toFixed(3), fps: +hudNow.fps.toFixed(1),
      halts: hudNow.halts == null ? null : Math.round(hudNow.halts), paintMsPerS: +hudNow.paint.toFixed(1),
      lag: +hudNow.lag.toFixed(1), insns: s.insns, v: +(s.v / 1e9).toFixed(2),
    });
    if (hudSamples.length > HUD_KEEP) hudSamples.shift();
    trackSpeed(hudNow.vratio, s.t);
    if (!hudEl.hidden) drawHud();
  }
  trackStall(s);
  if (litV == null && !blankHint && s.v >= BLANK_HINT_NS) { blankHint = true; render(); }
  hudLast = s;
}

// The stall detector. Fifteen seconds is past any legitimate gap — a GC
// pause, a compile burst, a phone that is merely slow — so a boot in slow
// motion is never called dead, and it still lands while the user is looking
// at the splash.
// All three counters must be still: a guest asleep in WFI stops retiring
// instructions, but the halt count moves every time it wakes, and the
// display keeps being read.
// The time is counted per sample, at most two sampling periods each, so a
// tab or machine suspended for longer than STALL_MS is not a stall.
const STALL_MS = 15000;
let stallMark = null, stallMs = 0;

// Without an instruction count (a native qemu) the guest clock stands in for
// it: a live guest's clock runs even asleep, a dead one's does not.
function trackStall(s) {
  if (!stallMark || s.insns !== stallMark.insns || s.halts !== stallMark.halts
      || s.fb !== stallMark.fb || (s.insns == null && s.v !== stallMark.v)) {
    stallMark = s;
    stallMs = 0;
    if (stalled) { stalled = false; setProgress(""); render(); }
    return;
  }
  stallMs += Math.min(s.t - (hudLast?.t ?? s.t), 2 * HUD_MS);
  if (stalled || stallMs < STALL_MS) return;
  stalled = true;
  setProgress("stalled");
  render();
}

// The slow warning: three consecutive seconds under 0.80x set it, three
// back over it clear it. The hysteresis is the point — one slow sample (a
// GC pause, a tab coming back) must not flicker it.
function trackSpeed(vratio, now) {
  // While the clock is still banked (the boot) v/wall below 1 is a guest
  // that is behind and will catch up, not a slow one. Clearing both timers
  // means the first paced sample starts a clean three seconds rather than
  // inheriting the boot's.
  if (banked) {
    slowSince = 0; fastSince = 0;
    if (slow) { slow = false; render(); }
    return;
  }
  if (vratio < 0.8) {
    fastSince = 0;
    slowSince ||= now;
    if (!slow && now - slowSince > 3000) { slow = true; render(); }
  } else {
    slowSince = 0;
    fastSince ||= now;
    if (slow && now - fastSince >= 3000) { slow = false; render(); }
  }
}

// every run gets its own window: wall, virtual time and the slow warning all
// start counting when the guest does
function hudReset() {
  hudSamples = [];
  hudLast = null; hudNow = null; hudV0 = null; hudT0 = performance.now();
  lagV0 = null; lagT0 = hudT0;
  slowSince = 0; fastSince = 0; slow = false; banked = false;
  stalled = false; stallMark = null; stallMs = 0; fatalMsg = null;
  logTail.length = 0;
  if (!hudEl.hidden) drawHud();
}

// A guest is live while it boots or runs. A firmware EXIT ends the run
// before qemu has finished going away: the guest is dead from then on, so
// there is nothing left to sample or to tap.
function guestLive() {
  return !exitReport && (emuState === "booting" || emuState === "running");
}

// The strip sits on the top edge of the screen, so it waits for a guest
// rather than sitting on an idle screen. The sampler follows the guest, not
// the strip: it runs for any live guest either way — the slow warning does
// not wait for the strip — and stops the moment the guest goes, since there
// is nothing left to sample and calling the exports past the runtime's exit
// aborts it. A strip left on keeps the last window's numbers.
function syncHud() {
  if (!hudReady) return;
  const show = hudOn && guestLive();
  hudEl.hidden = !show;
  if (guestLive()) { if (!hudTimer) hudTimer = setInterval(hudTick, HUD_MS); }
  else stopHudTimer();
  if (show) drawHud();
}

function stopHudTimer() { clearInterval(hudTimer); hudTimer = 0; }

// the toggle takes effect immediately, mid-run or before one; it starts off
// — the strip is an instrument, and it covers the top of the screen box,
// which is the one thing the page is there to show
function setHud(on) {
  hudOn = on;
  store.set("opt-hud", on ? "1" : "0");
  syncHud();
}

// The window and the phone's place in it, for Copy diagnostics: a report
// that something does not fit carries the numbers.
function viewportReport() {
  const r = (el) => {
    const b = el?.getBoundingClientRect();
    return b && b.width ? `${Math.round(b.width)}x${Math.round(b.height)}@${Math.round(b.left)},${Math.round(b.top)}` : null;
  };
  return {
    inner: `${innerWidth}x${innerHeight}`,
    visual: window.visualViewport
      ? `${Math.round(visualViewport.width)}x${Math.round(visualViewport.height)}` : null,
    dpr: +devicePixelRatio.toFixed(2),
    fullscreen: !!document.fullscreenElement,
    layout: ["lay-desk", "lay-phone"].find((c) => document.getElementById("ui")?.classList.contains(c))?.slice(4) ?? null,
    land: !!document.getElementById("ui")?.classList.contains("land"),
    lcd: r(canvas), keypad: r($("keypad")),
  };
}

/* ---- Copy diagnostics ---- */

// Everything the HUD drops to fit, plus what it never had room for: the
// averages, the full unmodified user agent and the last 60 s of samples.
function diagnostics() {
  const win = hudSamples.slice(-HUD_AVG);
  const avg = (k) => (win.length && win[0][k] != null
    ? +(win.reduce((a, x) => a + x[k], 0) / win.length).toFixed(2) : null);
  return {
    version: pageVersion,
    ua: navigator.userAgent, uaShort: shortUserAgent(),
    engine: NATIVE ? { native: true, ...nativeInfo } : "wasm",
    presets: NATIVE ? { revision: presetList.revision, fetched: presetList.fetched } : undefined,
    cores: navigator.hardwareConcurrency ?? null,
    deviceMemory: navigator.deviceMemory ?? null,
    isolated: crossOriginIsolated,
    // bank makes vratio readable: 0.6x is a slow host once the bank is
    // over, but a guest still catching up while banked
    device: currentDevice(), state: emuState, slow, exitCode,
    // a board loaded from a file: nobody else has it to reproduce the run with
    board: customBoards.has(currentDevice()) ? customBoards.get(currentDevice()) : undefined,
    // a run that says "running" with a dead guest behind it, and the
    // last thing qemu said — the whole report a stalled phone can give
    stalled, fatal: fatalMsg, log: logTail.slice(),
    // a held guest's still clock is no fault; held: whether wasm_pause has
    // taken effect (a native engine cannot say)
    paused: guestHeld() ? { user: userPaused, auto: autoPaused, held: liveEmu()?.paused?.() ?? null } : null,
    // guest seconds to the first frame that showed something, null: none yet
    litAt: litV == null ? null : +(litV / 1e9).toFixed(1),
    viewport: viewportReport(),
    // what Own fullflash ▸ Siemens keys was set to, and what it did to this image
    siemensMode: currentDevice()?.startsWith("siemens-") ? siemensMode() : null,
    siemensKeys: keyReport,
    bank: banked ? "banked" : "off",
    // "no sound in a call": is the speaker's context running, does the mic
    // reach qemu (dropped grows while the phone is not in a call), the relay
    audio: { ...window.__audio(), rec: !!recSound },
    mic: { on: mic.on, rate: mic.ctx?.sampleRate ?? 0, state: mic.ctx?.state ?? null,
      samples: mic.samples, dropped: mic.dropped },
    relay: gsmRelay ? { state: gsmRelay.state, number: gsmRelay.number } : null,
    // the firmware's own crash dump, if this run ended in one
    exit: exitReport && Object.fromEntries(exitReport.rows),
    avg10s: {
      mips: avg("mips"), vratio: avg("vratio"), fps: avg("fps"),
      halts: avg("halts"), paintMsPerS: avg("paintMsPerS"),
    },
    samples: hudSamples,
  };
}

// drawHud so a driver can render the strip without a guest to sample: it
// only shows while one is live
window.__hud = { shortUserAgent, diagnostics, drawHud };

hudReady = true;
syncHud();   // applies the remembered toggle, and nothing above could

/* ------------------------------------------------------------------ */
/* keypad: one <button> per phone key                                   */
/* ------------------------------------------------------------------ */

// the key the phone last saw let go, and when (guest ns): a typed character
// on that same key has to wait out the multi-tap window first (see typing)
let lastRelease = null;

// A phone key edge: now, or with `after` (ms) once that much guest time has
// passed since the edge queued before it reached the phone. Typing's taps
// go that way, so the phone sees their holds and gaps however fast it runs
// against the page; keysTaken() dates the release when it is in.
function sendKey(phoneKey, down, after) {
  const m = liveEmu();
  if (!m || guestHeld()) return;
  const lnx = KEY_TO_LINUX[phoneKey];
  if (lnx == null) return;
  if (after == null) m.sendKey(lnx, down);
  else m.sendKeyAfter(lnx, down, Math.round(after * 1000));
  if (!down) lastRelease = { m, key: phoneKey, at: m.vclock(), queued: after != null };
}

// A key let go sooner than this after its press (a click with no travel,
// adb's tap) is still held this long in the phone's own time: the CX70 scans
// its keypad too seldom to see a shorter press. A longer hold is let go at
// once (the release's spacing is from the edge before it, the press).
const MIN_HOLD_MS = 40;
function releaseKey(key) {
  sendKey(key, false, canQueueKeys(liveEmu()) ? MIN_HOLD_MS : undefined);
}

const KEY_SELECTOR =
  "#keypad button[data-key], .aux-keys-left button[data-key], .aux-keys-right button[data-key]";

// press-and-hold wiring for every on-screen key; re-run after each keyboard
// render since the buttons are rebuilt per layout
function bindKeypad() {
  for (const btn of document.querySelectorAll(KEY_SELECTOR)) bindKey(btn, btn.dataset.key);
}

function bindKey(btn, key) {
  const press = (ev) => {
    ev.preventDefault();
    // a paused phone drops the key: no tick and no pressed look to say it went in
    if (guestHeld()) return;
    // a touch has no travel and no click to feel — give it one
    if (ev.pointerType === "touch") navigator.vibrate?.(20);
    btn.classList.add("pressed");
    sendKey(key, true);
  };
  const release = () => {
    // pointerleave fires on a button the pointer merely moved over — and
    // on one that simply rendered under a stationary pointer, which is
    // what a layout change after Start does.  Only a key we actually
    // pressed has a release to send; otherwise the phone gets a key-up
    // for a key that was never down.
    if (!btn.classList.contains("pressed")) return;
    btn.classList.remove("pressed");
    releaseKey(key);
  };
  btn.addEventListener("pointerdown", press);
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointerleave", release);
  btn.addEventListener("pointercancel", release);
  // a click no pointer made (detail 0): Enter or Space on a focused key, or
  // an assistive technology's "activate"; a pointer's own click is ignored,
  // its press and release went out above
  btn.addEventListener("click", (ev) => { if (ev.detail === 0) tapKey(key); });
}

// one press of a phone key, held as long as the phone takes a tap
function tapKey(key) {
  const m = liveEmu();
  if (!m) return;
  if (typeBusy) { typeQueue.push({ key, down: true }, { key, down: false }); return; }
  const hold = tapTiming()?.hold ?? 100;
  if (canQueueKeys(m)) {
    sendKey(key, true, 0);
    sendKey(key, false, hold);
  } else {
    sendKey(key, true);
    setTimeout(() => { if (liveEmu() === m) sendKey(key, false); }, hold);
  }
}

// Holding a key must not turn into a gesture on the page. These are
// delegated on the containers, which keyboards.js only ever replaceChildren()
// on, so a layout switch cannot leave a rebuilt key uncovered.
for (const id of ["keypad", "aux-keys-left", "aux-keys-right", "lcd-soft"]) {
  const box = $(id);
  for (const type of ["contextmenu", "selectstart", "dragstart"]) {
    box.addEventListener(type, (e) => { if (e.target.closest("button")) e.preventDefault(); });
  }
}

// The screen's tap zones, which the keyboard on screen has or not (a Siemens
// one's soft-key bar): during a live run only. A zone held when they go lets
// its key go too.
function syncLcdSoft() {
  const box = $("lcd-soft");
  const show = box.childElementCount > 0 && guestLive();
  if (box.hidden === !show) return;
  box.hidden = !show;
  if (!show) releaseLcdSoft();
}

// Pause and Resume: the user's (Pause beside Stop) or the web's own on a
// hidden tab. What is held goes up first, while keys still reach the phone;
// typing still to go is dropped (its waits end, guestWait).
function holdGuest(user, auto) {
  const m = liveEmu();
  if (!m?.setPaused) return;
  const was = guestHeld();
  const now = user || auto;
  if (now && !was) {
    // Booting has no machine to stop yet on wasm, and a guest that is
    // stopping or hit a firmware EXIT has nothing left to pause
    if (firstFrameV == null || progStep === "stopping" || !guestLive()) return;
    releaseHeldKeys();
    releaseLcdSoft();
    for (const btn of document.querySelectorAll(KEY_SELECTOR)) {
      if (btn.classList.contains("pressed")) btn.dispatchEvent(new PointerEvent("pointercancel"));
    }
    // a pause the engine refused would show "Paused" over a running phone
    if (m.setPaused(true) === false) { render(); return; }
  } else if (!now && was) {
    m.setPaused(false);
    // the time held is not lag (as onAway's return)
    lagT0 = performance.now();
    lagV0 = null;
  }
  userPaused = user;
  autoPaused = auto;
  syncRecHold();
  render();
}
const setPaused = (on) => holdGuest(!!on, autoPaused);

// A web run on a touch-first device (a phone, a tablet) pauses while its
// tab is hidden, as an app in the background would, and comes back only
// from that pause. A mouse-first one does not: clicking away or minimising
// leaves a desktop browser's run going, as in the desktop app. The native
// engine is left alone: the Android shell pauses its own. Not before the
// first frame, nor once Stop was pressed (holdGuest).
document.addEventListener("visibilitychange", () => {
  const m = liveEmu();
  if (!m || m.kind === "native") return;
  if (!document.hidden) {
    if (autoPaused) holdGuest(userPaused, false);
    return;
  }
  if (!matchMedia("(hover: none) and (pointer: coarse)").matches) return;
  holdGuest(userPaused, true);
});

function releaseLcdSoft() {
  for (const btn of $("lcd-soft").querySelectorAll(".pressed")) {
    btn.classList.remove("pressed");
    releaseKey(btn.dataset.soft);
  }
}

// label each key with the physical key that presses it; the labels stay in
// the DOM and "Show shortcuts on keys" (the Keyboard screen) only toggles a
// body class
function renderKeyHints() {
  for (const btn of document.querySelectorAll(KEY_SELECTOR)) {
    const hint = KEY_HINT[btn.dataset.key];
    if (!hint) continue;
    const el = document.createElement("span");
    el.className = "key-hint";
    el.textContent = hint;
    btn.appendChild(el);
  }
}

// both halves of a keypad re-render (keyboards.js rebuilds the buttons)
function renderKeypad() {
  bindKeypad();
  for (const btn of $("lcd-soft").children) bindKey(btn, btn.dataset.soft);
  renderKeyHints();
}

/* ------------------------------------------------------------------ */
/* on-screen keyboard pickers (definitions live in keyboards.js): which     */
/* phone's keypad, and which letter variant is printed on it               */
/* ------------------------------------------------------------------ */

let kbdId = DEFAULT_KEYBOARD;   // the keyboard on screen
let variantId = "en";           // the letters printed on it

// "Type letters on the phone": the multi-tap table of the keyboard on screen
// (keyboards.js typingTable()). A keyboard without one has nothing to type
// with, so the option is greyed out there rather than silently doing nothing.
let typing = { chars: new Map() };
// off by default where there is no keyboard to type with (a touch-only
// device, no fine pointer)
let typingOn = store.get("kbd-typing") == null
  ? matchMedia("(any-pointer: fine)").matches
  : store.get("kbd-typing") !== "0";
let typingWhy = "";             // why typing cannot be used, "" when it can
function setTyping(on) {
  typingOn = on;
  store.set("kbd-typing", on ? "1" : "0");
}

// typing paces its taps through the guest-timed key queue, which a ?dist=
// built before qemu 8fb9035755 does not export; typingWhy is what keeps
// keydown away from it, so every guest that goes live refreshes it
const canQueueKeys = (m) => !!(m?.sendKeyAfter && m.keysQueued && m.keyLastAt);

function refreshTyping() {
  const none = typing.chars.size === 0;
  const m = liveEmu();
  const noQueue = !!m && !canQueueKeys(m);
  typingWhy = none ? "This keyboard has no multi-tap table"
    : noQueue ? "This emulator build cannot pace typed keys" : "";
}

// apply the pickers and remember them; keeps the chosen variant across a
// keyboard switch whenever the new keyboard also has it (see pickVariant).
// What is remembered is the letter set the user *asked for*, not the one
// that ended up on screen: hopping through a keyboard that has only English
// (the KE970) would otherwise drop a Russian choice for good.
let wantedVariant = "en";
function selectKeyboard(wanted = wantedVariant) {
  wantedVariant = wanted;
  variantId = pickVariant(kbdId, wanted);
  releaseLcdSoft();   // the rebuild takes a held zone away before its release
  keypadKeys = keypadDevice ? boardKeys(keypadDevice) : null;
  applyKbdLayout(kbdId, variantId, renderKeypad, keypadKeys && boardHasKey);
  // Russian as well as English, whatever the keys show
  typing = typingTable(kbdId);
  refreshTyping();
  store.set("kbd-keyboard", kbdId);
  store.set("kbd-variant", wanted);
}

// the pre-split picker remembered one id per keyboard+variant ("ke800_ru")
const legacy = store.get("kbd-layout") ?? "";
kbdId = store.get("kbd-keyboard") ?? (legacy.startsWith("ke800") ? "ke800" : DEFAULT_KEYBOARD);
if (!(kbdId in KBD_KEYBOARDS)) kbdId = DEFAULT_KEYBOARD;
selectKeyboard(store.get("kbd-variant") ?? (legacy.endsWith("ru") ? "ru" : "en"));

// key-binding hints: on by default on a desktop (a pointer that hovers and
// can point precisely => a real keyboard is attached, and a window wide
// enough to be one), off on phone-sized screens; the remembered choice wins
// over that default
const storedHints = store.get("kbd-hints");
let hintsOn = storedHints == null
  ? matchMedia("(hover: hover) and (pointer: fine) and (min-width: 640px)").matches
  : storedHints === "1";
const showKeyHints = () => document.body.classList.toggle("show-key-hints", hintsOn);
showKeyHints();
function setHints(on) {
  hintsOn = on;
  showKeyHints();
  store.set("kbd-hints", on ? "1" : "0");
}

/* ---- typing: a character becomes its digit key, pressed N times ---- */

// Each tap is held and then let go for as long as the phone needs
// (keyboards.js *_TIMING), and a character on the key just used first waits
// out its multi-tap timeout. All of it is guest time: the firmware times its
// multi-tap window on the guest clock, which falls behind the wall clock on
// a slow host.
const typingSetting = (setting) => {
  const dev = ranDevice ?? currentDevice();
  return forDevice(setting, dev, dev && boardCpu(dev));
};
const tapTiming = () => typingSetting(typing.timing);

// Typed characters and the physical keys pressed among them, in order:
// { key, count } is a character's taps, { keys, settle, after } a character's
// way through the symbol picker (one press each), { key, down } one edge of a phone
// key. While anything is queued every physical key goes through here too,
// or an Enter typed after a word would reach the phone before the word.
const typeQueue = [];
let typeBusy = false;

// resolves false if the guest went away (or was replaced) meanwhile
async function guestWait(m, ms, from = m.vclock()) {
  while (liveEmu() === m && !guestHeld()) {
    if (m.vclock() - from >= ms * 1e6) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

// resolves once the phone has every queued key edge (false as guestWait)
async function keysTaken(m) {
  while (liveEmu() === m && !guestHeld()) {
    if (!m.keysQueued()) {
      if (lastRelease?.m === m && lastRelease.queued) {
        lastRelease = { ...lastRelease, at: m.keyLastAt(), queued: false };
      }
      return true;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

// The case the phone's letters come out in, as far as typing has left it
// (keyboards.js *_UPPER): "lower", "one" (a capital for one letter just
// went by) or "caps". Per guest; it takes the phone to start in lower case.
let caseState = { m: null, state: "lower" };

// The case presses round a typed character (keyboards.js caseStep), with
// the state kept per guest. caseStep's own result is handed on, so a
// character costs one object, as before the split.
function casePresses(a, m) {
  const up = typing.upper;
  if (up?.capital && caseState.m !== m) caseState = { m, state: "lower" };
  const step = caseStep(up, caseState.state, a);
  if (up?.capital) caseState.state = step.state;
  return step;
}

async function pumpTyping() {
  if (typeBusy) return;
  typeBusy = true;
  const m = liveEmu();
  const { hold, gap, pause } = tapTiming();
  try {
    while (m && typeQueue.length) {
      const a = typeQueue.shift();
      if ("down" in a) {
        sendKey(a.key, a.down, a.down ? gap : hold);
        if (!(await keysTaken(m))) break;
        continue;
      }
      // a key let go just before is dated once the phone has it (releaseKey)
      if (lastRelease?.m === m && lastRelease.queued && !(await keysTaken(m))) break;
      const { before, after } = casePresses(a, m);
      // A letter still pending on the key just used would take these taps as
      // its own. Before a # that is any pending letter: a Siemens # does not
      // commit it, but changes its case and the mode (S75: "ABc" came out
      // "ACC").
      const pending = before.length ? /^\d$/.test(lastRelease?.key) : lastRelease?.key === a.key;
      if ((a.count || before.length) && pending && lastRelease.m === m
          && !(await guestWait(m, pause, lastRelease.at))) break;
      // a phone that swallows the first key after a quiet spell (keyboards.js
      // LG_WAKE) gets a harmless one first
      const quiet = typing.wake && !(lastRelease?.m === m
        && m.vclock() - lastRelease.at < typing.wake.idle * 1e6);
      // the presses after a letter wait for it to be taken, for the same reason
      const own = a.keys ?? Array(a.count).fill(a.key);
      const keys = [...(quiet ? [typing.wake.key] : []), ...before, ...own, ...after];
      const opener = quiet ? 1 : 0;   // a picker's settle follows the press that opened it
      const taken = keys.length - after.length - 1;
      const settle = (i) => i === opener ? a.settle ?? 0
        : i === keys.length - 1 ? a.after ?? 0
        : i === taken && after.length ? pause : 0;
      // the phone gets the character's edges with their spacing in its own time
      for (let i = 0; i < keys.length; i++) {
        sendKey(keys[i], true, i ? gap + settle(i - 1) : 0);
        sendKey(keys[i], false, hold);
      }
      if (!(await keysTaken(m))
          || !(await guestWait(m, gap + settle(keys.length - 1), lastRelease.at))) break;
    }
  } finally {
    typeQueue.length = 0;   // what a stopped guest left undone is dropped
    typeBusy = false;
  }
}

function pressPhysical(key, down) {
  if (!typeBusy) { if (down) sendKey(key, true); else releaseKey(key); return; }
  typeQueue.push({ key, down });
}

// Shortcuts that sit on character keys only for want of better ones (volume
// on - and =, # on /, * on `). While typing is on these keys type their
// characters, and volume, # and * are left to the numpad.
const TYPING_TAKES = new Set(["Minus", "Equal", "Slash", "Backquote"]);

// The presses for the character a keydown types, or null when it is not one
// to type. A key that is a phone key of its own (CODE_TO_KEY) stays that key;
// with Shift it types the character printed on it instead (Shift+1 is "!",
// Shift+Enter a new line). Ctrl/Alt/Meta shortcuts are left to the browser,
// but AltGr — which reports Ctrl+Alt on Windows — is how many layouts type
// their letters.
function typedTaps(e) {
  if (!typingOn || typingWhy || !liveEmu()) return null;
  if ((e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState("AltGraph")) return null;
  if (CODE_TO_KEY[e.code] && !e.shiftKey && !TYPING_TAKES.has(e.code)) return null;
  const ch = e.key === "Enter" ? "\n" : e.key;
  if ([...ch].length !== 1) return null;
  const lower = ch.toLowerCase();
  const taps = typing.chars.get(lower);
  // a letter: its lower case's taps, which the keyboard's case presses
  // (casePresses) turn into the case it was typed in
  if (taps?.count && lower !== ch.toUpperCase()) return { ...taps, upper: lower !== ch, letter: true };
  return taps ?? typing.chars.get(ch) ?? null;
}

// a keydown typing has taken from its shortcut, whether or not this phone
// can type the character: a phone with no new line (LG) must not take
// Shift+Enter as the joystick press, which sends the message
const typingOwns = (e) => typingOn && !typingWhy && !!liveEmu()
  && (TYPING_TAKES.has(e.code) || (e.key === "Enter" && e.shiftKey))
  && !(e.ctrlKey || e.altKey || e.metaKey);

// The key Backspace presses while typing: the keyboard's erase key, which on
// the generic Siemens keyboard depends on the device (keyboards.js).
function eraseKey(e) {
  if (e.code !== "Backspace" || e.ctrlKey || e.altKey || e.metaKey) return null;
  if (!typingOn || typingWhy || !liveEmu()) return null;
  return typingSetting(typing.erase) ?? null;
}

// Fields that take text keep their keys; a checkbox does not take any.
const takesText = (el) => el.isContentEditable || el.tagName === "TEXTAREA"
  || el.tagName === "SELECT" || (el.tagName === "INPUT" && el.type !== "checkbox");

// The control that the keyboard last focused: Enter and Space are its own (on
// a phone key they press that key, tapKey). One focused by a click is left
// out, or a mouse user typing into the phone after muting it would toggle the
// sound with each space. :focus-visible tells the two apart only at focus time, since any
// keydown makes the focused element match it.
let keyboardFocus = null;
document.addEventListener("focusin", (e) => {
  const t = e.target;
  keyboardFocus = t.matches?.("button, summary, a[href]")
    && t.matches(":focus-visible") ? t : null;
});

// physical keyboard -> phone keys
const heldKeys = new Set();
window.addEventListener("keydown", (e) => {
  // no guest, no phone: the keys stay the browser's; nor while it boots, under
  // the UI's modal Please wait (a test image has no first frame)
  if (!running || (firstFrameV == null && !SUITE)) return;
  if (takesText(e.target)) return;
  // a key a handler has already taken, such as the Escape that closes a popup
  if (e.defaultPrevented) return;
  // Ctrl/Alt/Meta combinations are the browser's (zoom, history); AltGr,
  // which reports Ctrl+Alt on Windows, types letters (typedTaps)
  if ((e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState("AltGraph")) return;
  if (e.target === keyboardFocus && (e.key === "Enter" || e.key === " ")) return;
  const erase = eraseKey(e);
  if (erase) {
    e.preventDefault();
    // a held Backspace erases at the phone's pace and stops when let go
    if (e.repeat && (typeBusy || typeQueue.length)) return;
    typeQueue.push({ keys: [erase] });
    pumpTyping();
    return;
  }
  const taps = typedTaps(e);
  if (taps) {
    // Space would otherwise scroll the page or press the focused button
    e.preventDefault();
    if (e.repeat) return;
    typeQueue.push(taps);
    pumpTyping();
    return;
  }
  if (typingOwns(e)) { e.preventDefault(); return; }
  const key = CODE_TO_KEY[e.code];
  if (!key || !boardHasKey(key)) return;
  // prevent on repeats too: otherwise holding an arrow key scrolls the page
  e.preventDefault();
  if (heldKeys.has(e.code)) return;
  heldKeys.add(e.code);
  pressPhysical(key, true);
});
window.addEventListener("keyup", (e) => {
  if (!heldKeys.delete(e.code)) return;
  const key = CODE_TO_KEY[e.code];
  if (key) pressPhysical(key, false);
});
// a key let go while the window has no focus never sends its keyup
function releaseHeldKeys() {
  for (const code of heldKeys) pressPhysical(CODE_TO_KEY[code], false);
  heldKeys.clear();
}
window.addEventListener("blur", releaseHeldKeys);
document.addEventListener("visibilitychange", () => { if (document.hidden) releaseHeldKeys(); });
// Off screen the Android app pauses the run and then the page's timers
// (MainActivity.onStop): the page's sound and the mic go quiet first, not
// left open for a paused phone. Back on screen, both resume, and so does a
// recording, which held meanwhile.
let micAway = false;
let pageAway = false;
globalThis.pmbNative?.onAway?.((away) => {
  pageAway = away;
  syncRecHold();
  if (away) {
    micAway = mic.on || mic.pending;
    mic.stop();
    audioCtx?.suspend().catch(() => {});
    return;
  }
  audioCtx?.resume().catch(() => {});
  // the pause stopped the guest's clock and the page's: lag and the next
  // sample start over from here, or the time away would count as lag
  // (as the bank's end writes it off, hudTick)
  lagT0 = performance.now();
  lagV0 = null;
  hudLast = null;
  if (!micAway) return;
  micAway = false;
  mic.start().then((on) => { if (on) mic.attach(running ? emu : null); render(); }, () => render());
});

// The Android app's Back asks the page first: what has no history entry
// of its own (a popup that came up without a tap) is the UI's to close, else
// Back goes to the WebView's history. True when the UI took it.
globalThis.pmbNative?.onBack?.(() => !uiBus.dispatchEvent(new CustomEvent("back", { cancelable: true })));

/* ------------------------------------------------------------------ */
/* start-up                                                             */
/* ------------------------------------------------------------------ */

// Cross-origin isolation is required for SharedArrayBuffer (pthread build).
// "not isolated" has several distinct causes — say which one this is.
async function diagnoseIsolation() {
  const why = [];
  if (!window.isSecureContext) {
    if (location.protocol === "https:") why.push("https certificate not accepted");
    else if (!["localhost", "127.0.0.1", "::1"].includes(location.hostname))
      why.push(`insecure origin (${location.host}) — COOP/COEP are ignored on plain http; serve.mjs redirects LAN clients to its https port`);
    else why.push("insecure origin");
  } else {
    const h = await fetch(location.href, { method: "HEAD", cache: "no-store" })
      .then((r) => ({
        coop: r.headers.get("cross-origin-opener-policy"),
        coep: r.headers.get("cross-origin-embedder-policy"),
      }))
      .catch(() => null);
    if (!h || !h.coop || !h.coep)
      why.push(`no COOP/COEP headers (got COOP=${h?.coop} COEP=${h?.coep}) — serve site/ via tools/dev/serve.mjs`);
    else if (window.top !== window.self) why.push('embedded in a frame without allow="cross-origin-isolated"');
    else why.push("browser ignored COOP/COEP — in-app browser/WebView? open in Chrome/Firefox/Safari");
  }
  if (/\bwv\b/.test(navigator.userAgent)) why.push("Android WebView cannot isolate — open in Chrome");
  setError("Page not cross-origin isolated — SharedArrayBuffer unavailable: " + why.join("; "),
    { final: true });
}

// the shell's qemu, probed once; a probe that failed (a qemu that does not
// start or answer) is tried again from the error's Retry
let capsFailed = false;
function probeNative() {
  import("./engine/engine-native.js").then((m) => m.nativeCaps()).then((info) => {
    nativeInfo = info;
    if (nativeCap(NATIVE_CAP_RELAY)) askRelay();
    if (capsFailed) {
      capsFailed = false;
      errorMsg = null;
      startBlocked = false;
      setProgress("");
    }
    render();
  }, (e) => {
    capsFailed = true;
    setError("The emulator can't start. " + (e?.words ?? "Its qemu did not start or did not answer: " + (e?.message ?? e)),
      { block: true, retry: probeNative });
  });
}

let lastDownload = null;   // the desktop's save under way, for a Retry
globalThis.pmbNative?.onSaved?.(({ name, savedAs, folder, error }) => {
  const d = lastDownload?.name === name ? lastDownload : null;
  if (d) lastDownload = null;
  if (error) saveFailed(savedAs || name, error, d && (() => downloadBlob(d.blob, d.name)));
  else saveDone(savedAs || name, folder);
});

// What this page is: version.json beside it, which bundle-dist.sh writes for
// the web and the apps' builds write into their pages. Help ▸ About and Copy
// diagnostics say it, so a report names its build. site/ itself has none.
fetch(new URL("version.json", import.meta.url), { cache: "no-cache" })
  .then((r) => (r.ok ? r.json() : null))
  .then((v) => {
    if (typeof v?.version !== "string") return;
    pageVersion = { version: v.version, commit: typeof v.commit === "string" && v.commit !== "unknown" ? v.commit : null };
    render();
  }, () => {});

setMode("preset");   // Preset, with the last-used entry selected
if (selectedPreset) syncKeyboardToDevice(inferDevice(selectedPreset.files[0].name));

if (!crossOriginIsolated && !NATIVE) diagnoseIsolation();
if (NATIVE) {
  // no WebAssembly here (the desktop window keeps the app's own name)
  document.title = document.title.replace(" (WASM)", "");
  probeNative();
  refreshPresets(store, presetList.revision);
}
if (!DIST_OK) {
  setError(`?dist= must name a build directory under the site, such as ${DIST_DEFAULT} — not “${DIST}”`,
    { final: true });
}
// a cache that turns out to refuse has its own preset line
cacheChecked.then(() => { if (!cacheAvailable() && ffMode === "preset") refreshPresetUi(); });
// a boards.tar the server doesn't have (or a ?dist= page's) is the site's
// own setup; a network error may be gone on a reload
boardsReady = loadBoards().catch((e) => {
  const missing = DIST || /HTTP \d/.test(String(e));
  if (!startBlocked) setError("boards.tar: " + (e?.message ?? e), { block: true, final: !!missing });
  return null; // resolved-with-null: boot() re-checks boardsBuf below
});

// The engine prefetch: once the UI is drawn with its fonts and pictures
// (uiShown, below; on a slow link the megabytes would otherwise hold them
// up) and then an idle callback where there is one, a short timeout where
// there is not — pull the qemu wasm and the small Siemens keys tool in the
// background, so Start finds them ready instead of downloading them then.
// ensureEngine() (what boot() calls) shares the very same in-flight
// download when Start beats it.
let uiShown;
const uiShownP = new Promise((r) => { uiShown = r; });
{
  const kick = () => {
    // Start is blocked on a page that is not cross-origin isolated; device
    // detection still uses the Siemens module there
    if (crossOriginIsolated && DIST_OK && !NATIVE) {
      startEngine();
      // the prefetch checks the wasm; a ?dist= build without its loader is
      // as broken, and better said now than at Start
      if (DIST) {
        const url = engineUrl("qemu-system-arm.js");
        fetch(url, { method: "HEAD" })
          .then((r) => { if (!r.ok) distBroken(new Error(`${url}: HTTP ${r.status}`)); })
          .catch(() => {});
      }
    }
    loadSiemensFW().catch(() => {});
  };
  const idle = "requestIdleCallback" in window
    ? (f) => requestIdleCallback(f, { timeout: 4000 })
    : (f) => setTimeout(f, 800);
  // the UI's pictures first (small; a GPRS icon must never show as a
  // missing image when it first lights up), then the engine
  uiShownP.then(() => idle(() => import("./ui/main.js")
    .then((m) => m.preloadPictures()).catch(() => {}).finally(kick)));
}

/* ------------------------------------------------------------------ */
/* what the UI (site/ui/) reads and calls                              */
/* ------------------------------------------------------------------ */

const fileSize = (path) => {
  try { return emu?.size(path) ?? 0; } catch { return 0; }
};

const uiBridge = {
  bus: uiBus,
  presets: PRESETS,
  canvas,
  lcdWrap,
  keypad: $("keypad"),
  auxLeft: $("aux-keys-left"),
  auxRight: $("aux-keys-right"),
  // one read of everything the views draw from
  get s() {
    return {
      emuState, running, firstFrameV, ffMode,
      presetId: selectedPreset?.id ?? null,
      ownBin, ownEfa, device: ownDevice || pendingDevice || null,
      currentDevice: currentDevice(), ready: firmwareReady(), firmwareClock: firmwareClock() ?? "now",
      dlWhat, dlLoaded, dlTotal, esnPct,
      errorMsg, errorFinal, startBlocked, errorRetry: !!errorRetry,
      exitReport, slow, stalled, stallSince: stallMark?.t ?? null, fatalMsg, blankScreen: blankHint,
      // Pause: an engine that can hold its guest (setPaused)
      paused: userPaused, pauseSupported: running && !!liveEmu()?.setPaused,
      detect: detectInfo, bootKeyMode, ranDevice, ranOwnKeys, ownSizeWrong: ffMode === "own" ? ownSizeProblem() : null,
      siemensMode: siemensMode(), siemensKeys: siemensKeysApply(), esnCached: cachedEsnCount(),
      cardDir: cardDir?.name ?? null, cardImage: cardImage && { name: cardImage.name, size: cardImage.bytes.length },
      cardRun, cardBusy, cardState, cardRetryAt, cardStep, cardManual,
      // the running card's folder; before Start the UI goes by its own setting
      cardReadOnly: !!cardSync?.readOnly,
      // the card can change under the running phone (card assist); a native
      // qemu without it takes a folder card's changes at the run's end only
      cardLive: running ? !!emu?.cardEject : !NATIVE || nativeCap(NATIVE_CAP_CARD),
      relayAvail,
      recording: !!recorder, recSupported,
      soundOn, micOn: mic.on, micPending: !!mic.pending,
      micSupported: running ? !!emu?.micPut : !NATIVE || nativeCap(NATIVE_CAP_MIC),
      // the apps' qemu not probed yet: the rows that follow its caps aren't known
      capsPending: NATIVE && !nativeInfo && !capsFailed,
      // a native qemu without the mute hook plays whatever the switch says
      soundSupported: running ? emu?.kind !== "native" || emu.pageAudio || !!emu.setMuted
        : !NATIVE || !!nativeInfo?.pageAudio || nativeCap(NATIVE_CAP_MUTE),
      audioState: audioCtx?.state ?? null,
      hudOn,
      kbd: kbdId, variant: variantId, hints: hintsOn,
      typing: typingOn, typingDisabled: !!typingWhy, typingWhy,
      serialLines: serialLineCount(), serWrap: serOpt.wrap, serTail: serOpt.tail,
      gprs: gprsNet, relay: gsmRelay, gprsLit: { ...gprsLit },
      // the run has the cell but its engine cannot say how the phone stands
      // with it (upstream's native qemu): the UI drops the network state
      netUnknown: running && runGsm && !gprsNet && emu?.kind === "native",
      gprsRetryIn: gprsRetryIn(gprsNet),
      imei: bootSettings.imei, esn: bootSettings.esn,
      // the picked image's own, for Brute-force ESN (null: not read, or unreadable)
      ownImei: ownIdentity?.file === ownBin ? ownIdentity.imei : null,
      ownEsn: ownIdentity?.file === ownBin ? ownIdentity.esn : null,
      suite: !!SUITE, runStartedAt,
      native: NATIVE,
      version: pageVersion,
      // what the UI calls the machine a native qemu runs on
      hostName: nativeInfo?.host ?? "this computer",
      // the app the page is in, as its caps name it: "electron", "android"
      shell: nativeInfo?.shell ?? null,
    };
  },
  // what the next Start boots with (settings.js): the UI writes it
  bootSettings,
  defaults: BOOT_DEFAULTS,
  say,

  selectPreset(id) {
    if (ffMode !== "preset") setMode("preset");
    selectPreset(id);
  },
  usePreset() {
    if (ffMode !== "preset") setMode("preset");
    syncKeyboardToDevice(currentDevice());
    render();
  },
  useOwn() {
    if (ffMode !== "own") setMode("own");
    syncKeyboardToDevice(currentDevice());
    refreshOwnIdentity();
    render();
  },
  // a selection the rules reject leaves the mode as it was; true when taken
  pickFiles(list) {
    const bin = ownBin, efa = ownEfa;
    applyPicked(list);
    const taken = !!ownBin && (ownBin !== bin || ownEfa !== efa);
    if (taken && ffMode !== "own") setMode("own");
    return taken;
  },
  pickEfa(list) { applyEfaPicked(list); },
  clearBin() { ownBin = null; detectInfo = null; render(); uiEmit("detect"); },
  clearEfa() { ownEfa = null; render(); },
  setDevice(dev) {
    if (dev != null && !boards.some((b) => b.id === dev)) throw new Error(`no such board: ${dev}`);
    pickDevice(dev);
    refreshOwnIdentity();
  },
  setSiemensMode(mode) {
    if (!SIEMENS_MODES.includes(mode)) throw new Error(`no such Siemens mode: ${mode}`);
    siemensModeVal = mode;
    store.set(SIEMENS_MODE_KEY, mode);
    refreshOwnIdentity();
    render();
  },
  clearEsnCache() { clearEsnCache(); say("Cached ESNs cleared"); render(); },
  presetCacheState: (entry) => entryCacheState(entry),
  async deletePreset(entry) {
    if (presetBusy) return;
    await deleteEntry(entry);
    refreshPresetUi();
  },
  cacheAvailable,

  start: () => startRun(),
  restart: () => startRun({ restart: true }),
  stop,
  setPaused,
  forceStop() { const m = liveEmu(); if (m) forceStop(m); },
  vclock() {
    const m = liveEmu();
    try { return m ? m.vclock() : null; } catch { return null; }
  },

  screenshot() {
    canvas.toBlob((b) => b && downloadBlob(b, captureName() + ".png"), "image/png");
  },
  record() { if (recorder) finishRecording(); else startRecording(); },
  // how long the recording under way is (ms), its held time left out; null
  // with none
  recMs,
  downloadBlob,
  captureName,
  setSound,
  async wakeAudio() { await audioCtx?.resume().catch(() => {}); updateListening(); render(); },
  // resolves null once the mic is on (or it was turned off while it
  // started), else the error that stopped it ({ name, message })
  async micStart() {
    try {
      if (await mic.start()) {
        mic.attach(running ? emu : null);
        await wakeSpeaker();
        say("Microphone on");
      }
    } catch (e) {
      render();
      return { name: e?.name ?? "Error", message: String(e?.message ?? e) };
    }
    render();
    return null;
  },
  micStop() { mic.stop(); render(); },
  setHud(on) { setHud(on); render(); },
  setKeyboard(id) {
    if (!(id in KBD_KEYBOARDS)) return;
    kbdId = id;
    selectKeyboard();
    const dev = ranDevice && running ? ranDevice : currentDevice();
    if (dev) store.set("kbd-board:" + dev, id);
    render();
  },
  setVariant(v) { selectKeyboard(v); render(); },
  setHints(on) { setHints(on); render(); },
  setTyping(on) { setTyping(on); render(); },
  syncKeyboard() { syncKeyboardToDevice(currentDevice()); },

  // the board's accessory connector: { names, plugged, unplugged } for the
  // phone that is running, else the one picked
  accessory() { renderAccessory(); return acc; },
  accessoryLabel: (n) => ACCESSORY_LABELS[n] ?? n,
  canPlug: () => !running || !!liveEmu()?.accessoryPlug,
  plug(name) {
    renderAccessory();
    if (!acc || !name || name.length >= 64) return;
    if (!running) { acc.plugged = name; accChoice.set(acc.dev, name); render(); return; }
    const m = liveEmu();
    if (!m?.accessoryPlug) return;
    m.accessoryPlug(name);
    acc.plugged = name;
    accChoice.set(acc.dev, name);
    render();
  },

  folderApi: () => typeof window.showDirectoryPicker === "function",
  // Resolves "ok", "cancel" or "busy" (our picker is open: a double click's
  // second half), or throws the browser's refusal. Chromium has one picker
  // at a time and refuses another with a NotAllowedError, which is no
  // missing permission (e.busy). Once, a picker it lost track of stayed
  // "already active" with no window: ours is forgotten when the window has
  // the focus back, so a click then says so instead of nothing happening.
  // A read-only card asks to read the folder only. e.write: what was refused
  // was writing, not reading.
  async pickCardFolder() {
    if (folderPick) return "busy";
    const mine = folderPick = {};
    const mode = bootSettings.cardReadOnly ? "read" : "readwrite";
    try {
      const dir = await window.showDirectoryPicker({ id: "phone-card", mode });
      if (dir.queryPermission && (await dir.queryPermission({ mode })) !== "granted"
          && (await dir.requestPermission({ mode })) !== "granted") {
        throw folderRefused(dir, mode);
      }
      cardDir = dir;
      cardImage = null;
      render();
      return "ok";
    } catch (e) {
      if (e.name === "AbortError") return "cancel";
      if (e.name === "NotAllowedError" && /already active/i.test(e.message)) e.busy = true;
      e.write ??= mode === "readwrite";
      throw e;
    } finally {
      if (folderPick === mine) folderPick = null;
    }
  },
  async pickCardImage(f) {
    if (!f.size || f.size > 2 ** 31) {
      throw new Error(`Memory card: ${f.name} is ${f.size ? "over 2 GB (an SD card's limit)" : "empty"}`);
    }
    cardImage = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
    cardDir = null;
    render();
  },
  cardNone() { cardDir = null; cardImage = null; render(); },
  // Read-only turned off: a folder picked for reading asks to be written now,
  // while the click still lets the browser ask. Throws the refusal, as
  // pickCardFolder does.
  async cardAllowWrites() {
    const dir = cardDir;
    if (!dir?.queryPermission || (await dir.queryPermission({ mode: "readwrite" })) === "granted") return;
    if ((await dir.requestPermission({ mode: "readwrite" })) !== "granted") throw folderRefused(dir, "readwrite");
  },
  // the phone wrote to the card it has, which a read-only refresh drops
  cardChanged() {
    const m = liveEmu();
    try {
      return !m?.cardWrites || m.cardWrites() !== cardWritesIn;
    } catch {
      return false;   // the engine is gone
    }
  },
  // Refresh contents: resolves null, or the error that stopped it
  async syncCard() {
    cardManual = CARD_MANUAL_TRIES;   // it replaces a background retry that waits
    let err = null;
    await cardRunExclusive(async () => {
      try { await cardRefresh(); } catch (e) { err = e; throw e; }
    });
    // the run ended under it: nothing failed, there is nothing to say
    return err === CARD_GONE || !running ? null : err;
  },
  cardStates: CARD_STATES,
  cardStateSince: () => cardStateSince,

  retrySave() {
    const again = saveRetry;
    saveRetry = null;
    again?.();
  },
  retryError() {
    const again = errorRetry;
    errorRetry = null;
    again?.();
  },
  saveFlash: () => downloadRunFile(FULLFLASH_PATH, savedFlashName()),
  saveEfa: () => downloadRunFile(FULLFLASH_PATH + ".cfi-efa", savedFlashName() + ".cfi-efa"),
  saveCard() {
    return downloadRunFile(CARD_PATH, savedName(cardSource, "card") + ".img");
  },
  flashSize: () => fileSize(FULLFLASH_PATH),
  cardSize: () => fileSize(CARD_PATH),
  hasEfa: () => fileSize(FULLFLASH_PATH + ".cfi-efa") > 0,
  async copyDiagnostics() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(diagnostics(), null, 1));
      say("Diagnostics copied to the clipboard");
      return true;
    } catch {
      say("Could not reach the clipboard");
      return false;
    }
  },
  serialAll() {
    const bytes = serialBytes();
    return bytes ? withCardLines(new TextDecoder("latin1").decode(bytes)) : withCardLines(serialText, serialTotal - serialText.length);
  },
  // the tail the log view shows, with the card lines
  serialView: () => withCardLines(serialText, serialTotal - serialText.length),
  serialDownload: saveSerial,
  setSerial(which, on) { setSerialOpt(which, on); render(); },

  // file: the .toml name of a board loaded from one, null for a bundled one
  boards: () => boards.map((b) => ({ id: b.id, label: boardLabel(b.id), file: customBoards.get(b.id)?.file ?? null })),
  addBoard: (file) => addCustomBoard(file),
  removeBoard: (id) => removeCustomBoard(id),
  boardLabel,
  // the startup modes the board defines
  boardStartups: (dev) => (dev && boardText.size ? boardStartups(dev) : ["ONLINE", "PTEST", "OFFLINE"]),
  boardRtcLocal: (dev) => !!dev && boardText.size > 0 && boardRtcLocal(dev),
  panel: (dev) => panelFor(dev),
  boardHasSdSlot: (dev) => !!dev && boardText.has(dev + ".toml") && boardHasSdSlot(dev),
  boardKnown: (dev) => !!dev && boardText.has(dev + ".toml"),
};

// mounted once boards.tar is in (or 3 s on), so the first draw already has
// the rows the board decides (Accessory) and doesn't change under the
// prerendered start screen it replaces
import("./ui/main.js")
  .then((m) => Promise.race([boardsReady, new Promise((r) => setTimeout(r, 3000))]).then(() => m.mount(uiBridge)))
  // the first draw is a frame away; a layout after it asks for the fonts
  .then(() => new Promise((r) => requestAnimationFrame(() => { void document.body.offsetHeight; r(); })))
  .then(() => document.fonts.ready)
  .then(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))))
  .catch((e) => console.error("[ui]", e))
  .finally(uiShown);

// ?suite= runs headlessly (tools/checks/tcgisa.mjs): the same path as pressing
// Start. Last, so the whole page is wired before it fires.
if (SUITE_URL) {
  startRun();
} else if (SUITE) {
  setError(`?suite= must name a file under the site, such as dist/tcgisa.bin — not “${SUITE}”`,
    { final: true });
}
