// Everything before Start: Phone emulator, Phones, Own
// fullflash, Device, SIM & network, Advanced, Memory card, Keyboard and
// Accessory, on both layouts.

import { h } from "./vdom.js";
import { U, RX, BAD, saveSettings, nickFilter, fontSafe } from "./ctx.js";
import { row, lab, txt, infoBox, greenBtn, smallBtn, iconBtn, field, fw, icon } from "./widgets.js";
import { fmtSize } from "./format.js";
import { hostWords, worksWords, cardSlot } from "./words.js";
import { KBD_KEYBOARDS } from "../features/keyboards.js";
import { phoneNow } from "../features/settings.js";

export const SUGGESTED = ["s75v40lg1", "cx70v56lg3", "el71v41lg91"];

// "Siemens", "LG": the brand family a preset or board belongs to
function familyOf(label) {
  const w = String(label ?? "").split(" ")[0];
  return w === "BenQ-Siemens" ? "Siemens" : w;
}
const presetFamily = (p) => familyOf(p.label);
const byShort = (a, b) => (a.short ?? a.label).localeCompare(b.short ?? b.label, "en", { numeric: true });

// the phones above the divider: recently used, then the suggested ones, three at most
function topPresets() {
  const { B, S } = U;
  const ids = [...S.recent, ...SUGGESTED].filter((id, i, a) => a.indexOf(id) === i);
  return ids.map((id) => B.presets.find((p) => p.id === id)).filter(Boolean).slice(0, 3);
}

function cacheLine(p) {
  const st = U.S.cache[p.id];
  if (st?.complete) return hostWords(U.s).cached;
  if (!U.B.cacheAvailable()) return `${hostWords(U.s).noCache} · fetches ${fmtSize(p.size)} on every Start`;
  if (st?.count) return "Partly downloaded · fetches the rest on Start";
  return `${presetFamily(p)} · download`;
}

const modelLabel = (dev) => (dev ? U.B.boardLabel(dev) : "");

// the Keyboard row's value: "Generic" for a Siemens phone's "Siemens
// Generic", the brand being the phone's own, so the row keeps to one line on
// a phone; the brand stays for another's keyboard
export function kbdValue(s = U.s) {
  const name = KBD_KEYBOARDS[s.kbd]?.name ?? "";
  const brand = name.split(" ")[0];
  const dev = s.running ? s.ranDevice : s.currentDevice;
  return dev && brand && name.includes(" ") && familyOf(modelLabel(dev)) === brand ? name.slice(brand.length + 1) : name;
}

// the selected phone's name, as titles and Please wait write it
export function pickedName() {
  const { s, B } = U;
  if (s.ffMode === "own") return String(s.ownBin?.name ?? "").replace(/\.bin$/i, "");
  return B.presets.find((p) => p.id === s.presetId)?.short ?? "";
}

function ownRow() {
  const { s, B } = U;
  if (!s.ownBin) return null;
  const on = s.ffMode === "own";
  const dev = s.device;
  return row({
    kind: "radio", on, key: "own", test: "own-row",
    label: fname(s.ownBin.name), value: fmtSize(s.ownBin.size),
    line2: on ? `Own fullflash${dev ? " · " + modelLabel(dev) : ""}` : null,
    onClick: () => { B.useOwn(); U.invalidate(); },
  });
}

function presetRow(p, { desk, onClick } = {}) {
  const { s, B, S } = U;
  const on = s.ffMode === "preset" && s.presetId === p.id;
  const clearBtn = on && desk && S.cache[p.id]?.complete;
  const r = row({
    kind: "radio", on, key: "p-" + p.id, test: "preset:" + p.id, label: p.short ?? p.label, value: fmtSize(p.size),
    line2: on ? (clearBtn ? hostWords(s).cached : cacheLine(p)) : null,
    onClick: onClick ?? (() => { B.selectPreset(p.id); U.invalidate(); }),
  });
  if (!clearBtn) return r;
  // Clear cache sits on the row, beside it in the document: not a button in a button
  return h("div", { class: "prow", key: "pw-" + p.id }, r,
    smallBtn({ text: "Clear cache", test: "clear-cache", onClick: () => clearCache(p) }));
}

// a cache that can't be cleared says why, rather than failing unseen
async function cacheWork(fn) {
  try {
    await fn();
  } catch (e) {
    U.popup({ kind: "x", text: "The cache couldn't be cleared.", small: fontSafe(String(e?.message ?? e), true) });
  }
  await refreshCache();
}

export const clearCache = (p) => cacheWork(() => U.B.deletePreset(p));

export const clearAllCached = () => cacheWork(async () => {
  for (const p of U.B.presets) if (U.S.cache[p.id]?.count) await U.B.deletePreset(p);
});

export async function refreshCache() {
  const { B, S } = U;
  for (const p of B.presets) {
    try { S.cache[p.id] = await B.presetCacheState(p); } catch { /* unreadable: shown as not cached */ }
  }
  U.invalidate();
}

export function cachedTotal() {
  return U.B.presets.reduce((n, p) => n + (U.S.cache[p.id]?.totalSize || (U.S.cache[p.id]?.complete ? p.size : 0)), 0);
}

// Own fullflash…: the picker, or the screen for the file already picked
export function ownFullflash() {
  if (U.s.ownBin) {
    U.B.useOwn();
    U.open("own");
    return;
  }
  pickBin();
}

let binInput = null, efaInput = null, cardInput = null, boardInput = null;
function fileInput(accept, multiple, onPick, test) {
  const el = document.createElement("input");
  el.type = "file";
  if (test) el.dataset.test = test;
  el.accept = accept;
  el.multiple = multiple;
  el.hidden = true;
  el.addEventListener("change", () => { const f = [...el.files]; el.value = ""; if (f.length) onPick(f); });
  document.body.appendChild(el);
  return el;
}
const binPicker = () => binInput ??= fileInput(".bin,.cfi-efa", true, (files) => picked(files), "fullflash-input");
function pickBin() {
  binPicker().click();
}
function pickEfa() {
  efaInput ??= fileInput(".cfi-efa", false, (files) => { U.B.pickEfa(files); U.invalidate(); });
  efaInput.click();
}

// a .bin (and its .cfi-efa) picked or dropped
export function picked(files) {
  const { B, S } = U;
  // Own fullflash opens only for a selection the rules took; one already
  // open comes back to the top (a pick from Device over it)
  if (B.pickFiles(files)) {
    const at = S.layers.findIndex((l) => l.id === "own");
    if (at < 0) U.open("own");
    else while (S.layers.length > at + 1) U.back();
  }
  U.invalidate();
}

// ---- rows shared by Phone emulator (both layouts) ----

function cardValue() {
  const { s, B } = U;
  const dev = s.currentDevice;
  if (dev && B.boardKnown(dev) && !B.boardHasSdSlot(dev)) return "No slot";
  if (s.cardDir) return fontSafe(s.cardDir);
  if (s.cardImage) return fontSafe(s.cardImage.name);
  return "None";
}

function simValue() {
  const { set, def } = U.S;
  if (set.sim === "none") return "No SIM";
  if (!set.gsm) return "Off";
  const same = ["mcc", "mnc", "relay", "showNum"].every((k) => set[k] === def[k]);
  return same ? "Virtual" : "Changed";
}

// the startup mode a run of this board gets: the remembered one, or Online
// where the board doesn't define it
export function startupFor(set, dev) {
  return U.B.boardStartups(dev).includes(set.startup) ? set.startup : "ONLINE";
}

// only the modes the picked board defines; the others disabled, "Not on
// this phone". The remembered choice shows where the board has it, else Online.
function startupRows(set, change) {
  const have = U.B.boardStartups(U.s.currentDevice);
  const cur = startupFor(set, U.s.currentDevice);
  return [["ONLINE", "Online"], ["PTEST", "Test mode", "PTEST"], ["OFFLINE", "Offline"]].map(([m, label, value]) => {
    const ok = have.includes(m);
    return row({ kind: "radio", on: cur === m && ok, label, value: ok ? value : null, disabled: !ok,
      line2: ok ? null : "Not on this phone", onClick: () => change("startup", m) });
  });
}

function advChanged() {
  const { set, def } = U.S;
  return startupFor(set, U.s.currentDevice) !== def.startup || set.imei.trim() !== def.imei
    || set.esn.trim().toLowerCase() !== def.esn.toLowerCase() || set.startClock !== def.startClock;
}

function setupRows() {
  const { s, S, B } = U;
  const dev = s.currentDevice;
  const noSlot = dev && B.boardKnown(dev) && !B.boardHasSdSlot(dev);
  const acc = B.accessory();
  const plugged = acc?.names?.includes(acc.plugged) ? acc.plugged : null;
  const kbdName = kbdValue(s);
  return [
    row({ label: "Memory card", test: "row-card", value: cardValue(), chev: true, disabled: !!noSlot, onClick: () => U.open("card") }),
    row({ label: "SIM & network", test: "row-sim", value: simValue(), chev: true, onClick: () => U.open(U.layout === "desktop" ? "simadv" : "sim") }),
    row({ label: "Advanced", test: "row-adv", value: advChanged() ? "Changed" : "Default", chev: true,
      onClick: () => U.open(U.layout === "desktop" ? "simadv" : "adv", { focus: "adv" }) }),
    // Sound keeps its place while the apps' qemu is probed: under wine that
    // took seconds, and the rows below jumped as it came in
    s.soundSupported || s.capsPending ? row({ kind: "check", on: s.soundOn, label: "Sound", test: "sound",
      value: s.soundSupported ? (s.soundOn ? "On" : "Off") : null, disabled: !s.soundSupported, onClick: () => B.setSound(!s.soundOn) }) : null,
    s.micSupported ? row({ kind: "check", on: S.set.mic, label: "Mic", test: "mic", value: S.set.mic ? "On" : "Off",
      onClick: () => { S.set.mic = !S.set.mic; saveSettings(S.set); U.invalidate(); } }) : null,
    row({ label: "Keyboard", test: "row-kbd", value: kbdName, chev: true, onClick: () => U.open("kbd") }),
    acc?.names?.length ? row({ label: "Accessory", test: "row-acc", value: plugged ? B.accessoryLabel(plugged) : "None",
      chev: true, onClick: () => U.open("acc") }) : null,
  ];
}

const EXPECT = (s) => {
  const card = cardSlot(s, U.B);
  return [
    worksWords(s, card),
    // an own fullflash is never downloaded
    s.ffMode === "own" ? "It boots for about 30 s." : "First start downloads 32–128 MiB, then boots for about 30 s.",
    "Not emulated yet: camera, vibration, key clicks, SRT, IrDA, Bluetooth, backlight, flashlight, FM radio on the E71, MP3 on the S75.",
    card ? "To keep your changes outside the memory card, export the flash file." : "To keep your changes, export the flash file.",
  ];
};

// ---- Phone emulator ----

export function emulatorBody() {
  const { s, B } = U;
  let top = topPresets();
  const sel = s.ffMode === "preset" ? B.presets.find((p) => p.id === s.presetId) : null;
  // a phone picked from the full list stands in for the third row until Start
  if (sel && !top.includes(sel)) top = [...top.slice(0, 2), sel];
  const rows = top.map((p) => presetRow(p));
  return [
    txt(hostWords(s).tagline),
    lab("Pick a phone:"),
    ownRow(),
    rows,
    row({ label: "All phones", value: String(B.presets.length), chev: true, onClick: () => U.open("phones") }),
    lab("Or your own firmware dump (never uploaded):"),
    greenBtn({ text: "Own fullflash…", test: "own-fullflash", onClick: ownFullflash }),
    h("p", { class: "bcap" }, ".bin in V_Klay format"),
    lab("Setup:"),
    setupRows(),
    startPhoneBtn(),
    expect(),
  ];
}

// desktop 005: the list inline, Own fullflash and Setup on the right
export function emulatorBodyDesk() {
  return [
    txt(hostWords(U.s).tagline),
    h("div", { class: "cols" },
      h("div", null,
        lab("Pick a phone:"),
        phoneList({ desk: true }),
        clearAllBtn()),
      h("div", null,
        lab("Or your own firmware dump (never uploaded):"),
        greenBtn({ text: "Own fullflash…", test: "own-fullflash", onClick: ownFullflash }),
        h("p", { class: "bcap" }, ".bin in V_Klay format"),
        lab("Setup:"),
        setupRows(),
        startPhoneBtn())),
    expect({ desk: true }),
  ];
}

// Start's soft key as a button, the counterpart of the running controls'
// Stop, with the firmware's play picture (1130)
function startPhoneBtn() {
  const hidden = presetHidden();
  return greenBtn({ text: "Start phone", test: "start-phone", disabled: !U.s.ready || hidden,
    line2: hidden ? "Pick a phone from the list" : null,
    iconEl: fw("1130", { cls: "bi" }), onClick: () => U.startPressed() });
}

// The selected preset, when the phone list on screen (the desktop's start
// screen, Phones) has it filtered out by the search or a brand tab: Start
// would boot a phone the list doesn't show as picked
export function presetHidden() {
  const { s, B, S } = U;
  if (s.ffMode !== "preset") return false;
  const listShown = S.layers.at(-1)?.id === "phones" || (U.layout === "desktop" && !S.layers.length);
  const sel = B.presets.find((p) => p.id === s.presetId);
  return listShown && !!sel && !filteredPresets().includes(sel);
}

function clearAllBtn() {
  const total = cachedTotal();
  return h("button", { class: "gb split", type: "button", disabled: !total, onClick: clearAllCached },
    h("span", { class: "g1" }, h("span", null, "Clear all cached"), total ? h("span", null, fmtSize(total)) : null));
}

// ---- the phone list: tabs, search, recent first ----

function brands() {
  const fams = [];
  for (const p of U.B.presets) if (!fams.includes(presetFamily(p))) fams.push(presetFamily(p));
  return fams;
}

export function filteredPresets() {
  const { S, B } = U;
  const q = S.search.trim().toLowerCase();
  return B.presets.filter((p) => (S.tab === "All" || presetFamily(p) === S.tab)
    && (!q || (p.label + " " + (p.short ?? "")).toLowerCase().includes(q)));
}

export function brandTabs() {
  const { S } = U;
  return h("div", { class: "btabs", role: "tablist", "aria-label": "Brands" },
    ["All", ...brands()].map((b) => h("button", {
      class: ["btab", S.tab === b ? "on" : ""], type: "button", role: "tab",
      "aria-selected": String(S.tab === b), onClick: () => { S.tab = b; U.invalidate(); },
    }, b)));
}

// the list under the tabs: search, the phones above the divider, the rest
export function phoneList({ desk = false, onPicked } = {}) {
  const { S, s, B } = U;
  const shown = filteredPresets();
  const top = topPresets().filter((p) => shown.includes(p));
  const rest = shown.filter((p) => !top.includes(p)).sort(byShort);
  const pick = (p) => { B.selectPreset(p.id); onPicked?.(); U.invalidate(); };
  const r = (p) => presetRow(p, { desk, onClick: () => pick(p) });
  const list = [
    lab("Search:"),
    field({ id: "ui-search", value: S.search, aria: "Search phones",
      onInput: (v) => { S.search = v; U.invalidate(); } }),
    // the own file is pinned above the phones, on both layouts
    s.ownBin ? (() => {
      const v = ownRow();
      v.props.onClick = () => { B.useOwn(); onPicked?.(); U.invalidate(); };
      return v;
    })() : null,
    top.map(r),
    top.length && rest.length ? h("div", { class: "dots", role: "separator" }) : null,
    rest.map(r),
    shown.length ? null : txt("No phones match."),
  ];
  if (!desk) return list;
  return h("div", { class: "plist" }, brandTabs(), h("div", { class: "pl plbox" }, list));
}

// ---- Own fullflash ----

// a file or folder name: never broken at its own hyphens ("cfi-" / "efa");
// one too long for the line breaks at any character instead
export const fname = (name) => h("span", { class: "fname" }, fontSafe(name));

function detectedText() {
  const d = U.s.detect;
  if (d?.state === "detecting") return "Detecting device…";
  // what detection found, never the pick: that is the Device row's (4.2)
  if (d?.state === "substitute") return `${familyOf(modelLabel(d.device))} ${fontSafe(d.model)}`;
  if (d?.device) return modelLabel(d.device);
  if (d?.state === "nomodel") return fontSafe(d.model);
  return "–";
}

function ownSections() {
  const { s, B } = U;
  const bin = s.ownBin;
  const dev = s.device;
  const lg = dev?.startsWith("lg-");
  const siemens = dev?.startsWith("siemens-");
  const d = s.detect;
  const sub = d?.state === "substitute" && d.device === dev
    ? `Detected ${fontSafe(d.model)}, running it as ${B.boardLabel(dev).replace(/^\S+\s/, "")}` : null;
  const fullflash = [
    lab("Fullflash:"),
    bin ? infoBox([["File", fname(bin.name)], ["Size", fmtSize(bin.size)], ["Detected", detectedText()]]) : null,
    s.ownSizeWrong ? txt(fontSafe(s.ownSizeWrong), "warn") : null,
    greenBtn({ text: "Choose another…", aria: "Choose another fullflash…", onClick: pickBin }),
    greenBtn({ text: "Remove", aria: "Remove the fullflash", onClick: () => { B.clearBin(); B.usePreset(); U.back(); } }),
  ];
  const phone = [
    lab("Phone:"),
    row({ label: "Device", value: dev ? modelLabel(dev) : "", line2: sub, chev: true,
      onClick: () => U.open("device", { from: "own" }) }),
  ];
  const keys = siemens ? [
    lab("Siemens keys:"),
    row({ kind: "radio", on: s.siemensMode === "recalc", label: "Recalculate keys", line2: "Match IMEI and ESN",
      onClick: () => { B.setSiemensMode("recalc"); U.invalidate(); } }),
    row({ kind: "radio", on: s.siemensMode === "recover-esn", label: "Brute-force ESN", line2: "Find the ESN in the keys",
      onClick: () => { B.setSiemensMode("recover-esn"); U.invalidate(); } }),
    row({ kind: "radio", on: s.siemensMode === "as-is", label: "Run as is",
      onClick: () => { B.setSiemensMode("as-is"); U.invalidate(); } }),
    s.esnCached ? greenBtn({ text: "Clear ESN cache", onClick: () => { B.clearEsnCache(); U.invalidate(); } }) : null,
  ] : lg ? [
    lab("EFA sidecar (.cfi-efa):"),
    s.ownEfa ? [
      infoBox([["File", fname(s.ownEfa.name)]]),
      greenBtn({ text: "Choose another…", aria: "Choose another EFA…", onClick: pickEfa }),
      greenBtn({ text: "Remove", aria: "Remove the EFA", onClick: () => { B.clearEfa(); U.invalidate(); } }),
    ] : [
      greenBtn({ text: "Choose EFA…", line2: "LG's EEPROM", onClick: pickEfa }),
      txt("Without it the phone may factory-reset.", "warn"),
    ],
  ] : [];
  return { fullflash, phone, keys };
}

// Own fullflash laid out like Phone emulator (owner): what is run on the
// left (fullflash, phone, keys), Setup and Start phone on the right, What
// to expect under both; one column on the phone layout
export function ownBody({ desk = false } = {}) {
  const sec = ownSections();
  const setup = [lab("Setup:"), setupRows(), startPhoneBtn()];
  if (!desk) return [sec.fullflash, sec.phone, sec.keys, setup, expect()];
  return [
    h("div", { class: "cols" }, h("div", null, sec.fullflash, sec.phone, sec.keys), h("div", null, setup)),
    expect({ desk: true }),
  ];
}

function expect({ desk = false } = {}) {
  const e = EXPECT(U.s);
  return [
    lab("What to expect:"),
    desk ? h("div", { class: "cols flow" },
      h("div", null, txt(e[0]), txt(e[1])),
      h("div", null, txt(e[2]), txt(e[3])))
      : e.map((t) => txt(t)),
  ];
}

// ---- Device ----

function scrollOnce(el, p) {
  if (!p || p.scrolled) return;
  p.scrolled = true;
  requestAnimationFrame(() => el.isConnected && el.scrollIntoView({ block: "center" }));
}

export function deviceBody(p, { split = false } = {}) {
  const { s, B, S } = U;
  const d = s.detect;
  const intro = d?.state === "nomodel" ? `Detected ${fontSafe(d.model, true)}, which has no board yet. Choose the closest phone:`
    : d?.device ? `Detected ${modelLabel(d.device)}. Choose another only if that's wrong:`
    : "Couldn't tell which phone this is. Choose it:";
  const q = S.devSearch.trim().toLowerCase();
  const all = B.boards()
    .map((b) => ({ ...b, fam: familyOf(b.label) }))
    .filter((b) => !q || b.label.toLowerCase().includes(q) || b.file?.toLowerCase().includes(q));
  // saved boards keep their order, newest first
  const saved = all.filter((b) => b.file);
  const list = all.filter((b) => !b.file)
    .sort((a, b) => a.fam.localeCompare(b.fam) || a.label.replace(/^\S+\s/, "").localeCompare(b.label.replace(/^\S+\s/, ""), "en", { numeric: true }));
  const head = [
    txt(intro),
    lab("Search:"),
    field({ id: "ui-devsearch", value: S.devSearch, aria: "Search phones", onInput: (v) => { S.devSearch = v; U.invalidate(); } }),
  ];
  const pick = (b) => row({ kind: "radio", on: s.device === b.id, label: b.label, key: "d-" + b.id,
    line2: b.file ? fontSafe(b.file) : null,
    // the list opens scrolled to the selected board
    attrs: s.device === b.id ? { ref: (el) => scrollOnce(el, p) } : null,
    onClick: () => { B.setDevice(b.id); S.devSearch = ""; U.back(); } });
  const rows = [
    saved.length ? [
      lab("Saved boards:"),
      saved.map((b) => h("div", { class: "itx", key: "s-" + b.id, "data-test": "saved-board" },
        pick(b),
        h("button", { class: "xbtn", type: "button", "aria-label": `Remove ${b.label}`, "data-test": "remove-board",
          onClick: () => askRemoveBoard(b) }, icon("px9-close")))),
      lab("Phones:"),
    ] : null,
    list.map(pick),
    greenBtn({ text: "Custom .toml board config", test: "custom-board", onClick: () => boardPicker().click() }),
  ];
  // the desktop popup keeps its intro and Search in view: only the list scrolls
  return split ? { head, rows } : [...head, rows];
}

function askRemoveBoard(b) {
  U.popup({ kind: "q", title: "Saved boards", text: `Remove ${fontSafe(b.label)}?`,
    small: `${fontSafe(b.file)} stays on your computer.`, buttons: "remove-cancel",
    onRemove: () => { U.B.removeBoard(b.id); U.invalidate(); } });
}

// A loaded board is saved and picked, and Device closes as a pick from the
// list does. A refusal says why while Device stays open.
const boardPicker = () => boardInput ??= fileInput(".toml", false, async ([f]) => {
  const err = await U.B.addBoard(f);
  if (err) U.popup({ kind: "x", title: "Custom board", text: fontSafe(f.name, true), small: fontSafe(err) });
  else { U.S.devSearch = ""; U.back(); }
  U.invalidate();
}, "board-input");

// ---- SIM & network, Advanced ----

const bruteForce = () => U.s.ffMode === "own" && U.s.siemensKeys && U.s.siemensMode === "recover-esn";

function validField(name, value, screenTitle) {
  if (RX[name].test(String(value).trim())) return true;
  U.popup({ kind: "bang", title: screenTitle, text: BAD[name], field: name, buttons: "ok" });
  return false;
}

function settingField(name, { title, type, min, max, disabled, inputmode, maxlength, filter, placeholder, aria }) {
  const { S } = U;
  return field({
    id: "ui-" + name, type, min, max, value: S.set[name], disabled, inputmode, maxlength, filter, placeholder, aria,
    onInput: (v) => { S.set[name] = v; saveSettings(S.set); U.pushSettings(); U.invalidate(); },
    onCommit: (v) => {
      if (S.leaving || disabled || !RX[name]) return;
      if (U.S.popups.some((p) => p.field === name)) return;
      validField(name, v, title);
    },
  });
}

export function simSections() {
  const { S, s } = U;
  const set = S.set;
  const relay = s.relayAvail;
  const title = "SIM & network";
  const noSim = set.sim === "none";
  const callsWhy = noSim ? "Needs a virtual SIM" : !set.gsm ? "Needs the GSM network" : null;
  const showWhy = callsWhy ?? (!set.relay ? "Needs Calls, SMS, USSD" : null);
  const change = (k, v) => { set[k] = v; saveSettings(set); U.pushSettings(); U.invalidate(); };
  const sim = [
    lab("SIM:"),
    row({ kind: "radio", on: !noSim, label: "Virtual SIM", onClick: () => change("sim", "virtual") }),
    row({ kind: "radio", on: noSim, label: "No SIM", onClick: () => change("sim", "none") }),
    lab("MCC (3 digits):", { id: "ui-l-mcc" }),
    settingField("mcc", { title, disabled: noSim, inputmode: "numeric", maxlength: 3, aria: "MCC (3 digits)" }),
    lab("MNC (2 or 3 digits):", { id: "ui-l-mnc" }),
    settingField("mnc", { title, disabled: noSim, inputmode: "numeric", maxlength: 3, aria: "MNC (2 or 3 digits)" }),
  ];
  const net = [
    lab("Network:"),
    row({ kind: "check", on: set.gsm, label: "GSM network", line2: "Signal and GPRS", onClick: () => change("gsm", !set.gsm) }),
    relay ? [
      row({ kind: "check", on: set.relay, label: "Calls, SMS, USSD", line2: callsWhy ?? "Connects to an online gateway",
        disabled: !!callsWhy, onClick: () => change("relay", !set.relay) }),
      !callsWhy && set.relay ? txt("7777 answers SMS, 300 is an echo call, *100# to check your balance.") : null,
      row({ kind: "check", on: set.showNum, label: "Show my number", line2: showWhy,
        disabled: !!showWhy, onClick: () => change("showNum", !set.showNum) }),
      lab("Nickname (optional):"),
      settingField("nick", { title, disabled: !!showWhy || !set.showNum, placeholder: "Shown with your number",
        filter: nickFilter, aria: "Nickname (optional)" }),
    ] : null,
  ];
  return { sim, net };
}

// The phone's clock, as the board's firmware reads the RTC (phoneNow): its
// dates in the system's own format
const sysDate = (d) => fontSafe(d.toLocaleDateString(undefined, { day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC" }));
const in2007 = (d) => {
  const t = new Date(d);
  t.setUTCFullYear(2007, t.getUTCMonth(), t.getUTCMonth() === 1 && t.getUTCDate() === 29 ? 28 : t.getUTCDate());
  return t;
};

export function clockRows() {
  const set = U.S.set;
  // a preset can start in 2007; picking what the firmware would leaves it
  // to the firmware, so another preset or an own file starts at its own
  const fw = U.s.firmwareClock;
  const on = set.startClock === "auto" ? fw : set.startClock;
  const change = (v) => { set.startClock = v === fw ? "auto" : v; saveSettings(set); U.pushSettings(); U.invalidate(); };
  const local = U.B.boardRtcLocal(U.s.currentDevice);
  const now = phoneNow(Date.now(), local);
  const pickCustom = () => {
    // a first Custom starts from today in 2007, which is what most want
    const iso = in2007(now).toISOString();
    if (!set.clockDate) set.clockDate = iso.slice(0, 10);
    if (!set.clockTime) set.clockTime = iso.slice(11, 16);
    change("custom");
  };
  // LG firmware shows the RTC as it is; Siemens firmware adds its time zone
  const timeLabel = local ? "Time:" : "Time (GMT):";
  return [
    lab("Date and time:"),
    row({ kind: "radio", on: on === "now", label: "Now", value: sysDate(now), test: "clock-now",
      onClick: () => change("now") }),
    row({ kind: "radio", on: on === "2007", label: "Year 2007", value: sysDate(in2007(now)), test: "clock-2007",
      onClick: () => change("2007") }),
    row({ kind: "radio", on: on === "custom", label: "Custom", test: "clock-custom", onClick: pickCustom }),
    on === "custom" ? [
      lab("Date:", { id: "ui-l-clockDate" }),
      settingField("clockDate", { title: "Advanced", type: "date", min: "2000-01-01", max: "2099-12-31", aria: "Date" }),
      lab(timeLabel, { id: "ui-l-clockTime" }),
      settingField("clockTime", { title: "Advanced", type: "time", aria: timeLabel.slice(0, -1) }),
    ] : null,
    on === "now" ? null : txt("Set at Start. The phone's clock runs on from there."),
  ];
}

// the desktop's SIM, network and Advanced shows the clock under Network,
// where its column has room for the dates
export function advSections({ clock = true } = {}) {
  const { S, s } = U;
  const set = S.set;
  const brute = bruteForce();
  const title = "Advanced";
  const change = (k, v) => { set[k] = v; saveSettings(set); U.pushSettings(); U.invalidate(); };
  return [
    lab("Startup:"),
    startupRows(set, change),
    clock ? clockRows() : null,
    lab("IMEI (15 digits):", { id: "ui-l-imei" }),
    // Brute-force ESN: the fullflash's own, "–" when unreadable
    brute ? field({ id: "ui-imei", value: s.ownImei ?? "–", disabled: true, aria: "IMEI (15 digits)" })
      : settingField("imei", { title, inputmode: "numeric", maxlength: 15, aria: "IMEI (15 digits)" }),
    lab("ESN (8 hex):", { id: "ui-l-esn" }),
    brute ? field({ id: "ui-esn", value: s.ownEsn ?? "–", disabled: true, aria: "ESN (8 hex)" })
      : settingField("esn", { title, maxlength: 8, aria: "ESN (8 hex)" }),
    txt(brute ? "Brute-force ESN is selected, IMEI and ESN come from the fullflash."
      : "IMEI and ESN are written to the phone's memory at Start."),
    advChanged() ? greenBtn({ text: "Restore defaults", onClick: () => {
      for (const k of ["startup", "imei", "esn", "startClock"]) set[k] = S.def[k];
      saveSettings(set); U.pushSettings(); U.invalidate();
    } }) : null,
  ];
}

// ---- Memory card ----

export function cardSections() {
  const { s, B, S } = U;
  const folderApi = B.folderApi();
  const coarse = matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches;
  const mode = s.cardDir ? "folder" : s.cardImage ? "image" : "none";
  const desk = U.layout === "desktop";
  const readOnly = S.set.cardReadOnly;
  const radios = [
    row({ kind: "radio", on: mode === "none", label: "None", onClick: () => { B.cardNone(); U.invalidate(); } }),
    row({ kind: "radio", on: mode === "folder", label: "Folder on your disk",
      line2: !folderApi ? hostWords(s).noFolderApi(coarse) : (!desk && s.cardDir ? fname(s.cardDir) : null),
      disabled: !folderApi, onClick: () => { if (mode !== "folder") pickFolder(); } }),
    // under the folder it belongs to, and there before a folder is picked:
    // the picker then asks only to read it
    folderApi ? row({ kind: "check", on: readOnly, label: "Read-only folder", test: "card-read-only",
      line2: "Phone writes stay on the card", onClick: () => setReadOnly(!readOnly) }) : null,
    row({ kind: "radio", on: mode === "image", label: "Image file",
      // desktop: the info box under the radios has the name
      line2: s.cardImage && !desk ? [fname(s.cardImage.name), ` · ${fmtSize(s.cardImage.size)}`] : ".img or .bin, up to 2 GB",
      onClick: () => { if (mode !== "image") pickImage(); } }),
  ];
  const folder = mode === "folder" ? [
    desk ? infoBox([["Name", fname(s.cardDir)]]) : null,
    greenBtn({ text: "Choose another folder…", onClick: pickFolder }),
  ] : mode === "image" ? [
    desk && s.cardImage ? infoBox([["Name", fname(s.cardImage.name)], ["Size", fmtSize(s.cardImage.size)]]) : null,
    greenBtn({ text: "Choose another image…", onClick: pickImage }),
  ] : [];
  const how = mode === "folder" && readOnly
    ? "Phone writes stay on the card and never reach the folder. To keep them, save the card image: \"Memory card\" under Export. "
      + (s.cardLive ? "\"Refresh contents\" puts the folder on the card as it is now, without the phone's changes."
        : "New files in the folder reach the phone at the next Start.")
    : mode === "folder" && s.cardLive
    ? "Phone writes reach the folder a few seconds after the phone stops writing. For new files in the folder to reach the phone, use the \"Refresh contents\" button."
    : mode === "folder"
    ? "Phone writes reach the folder when the phone stops. New files in the folder reach the phone at the next Start."
    : mode === "image" ? `Your file is never changed. The phone writes to a copy that lasts ${hostWords(s).copyLasts}. Export to update your copy.`
    : null;
  return { radios, folder, how, mode };
}

async function pickFolder() {
  const { B } = U;
  try {
    await B.pickCardFolder();
  } catch (e) {
    if (e.busy) {
      U.popup({ kind: "x", title: "Memory card", text: "A folder picker is already open.",
        small: "Close it, then press Retry.", buttons: "retry-ok", onRetry: pickFolder });
      U.invalidate();
      return;
    }
    folderDenied(e, pickFolder);
  }
  U.invalidate();
}

function folderDenied(e, retry) {
  const name = fontSafe(e.folder ?? "the folder", true);
  const write = e.write !== false;
  U.popup({ kind: "x", title: "Memory card", text: "Can't use the folder",
    small: `No permission to ${write ? `write to ${name}` : `read ${name}`}. ${hostWords(U.s).folderDenied(write)}`,
    buttons: "retry-ok", onRetry: retry });
}

// Turning it off asks to write to the folder already picked: refused, the
// card stays read-only rather than fail at Start
async function setReadOnly(on) {
  const { S, B } = U;
  if (!on) {
    try {
      await B.cardAllowWrites();
    } catch (e) {
      folderDenied(e, () => setReadOnly(false));
      U.invalidate();
      return;
    }
  }
  S.set.cardReadOnly = on;
  saveSettings(S.set);
  U.pushSettings();
  U.invalidate();
}

const cardPicker = () => cardInput ??= fileInput(".img,.bin,application/octet-stream", false, async ([f]) => {
  try {
    await U.B.pickCardImage(f);
  } catch (e) {
    U.popup({ kind: "x", title: "Memory card", text: fontSafe(String(e.message)) });
  }
  U.invalidate();
}, "card-image-input");
function pickImage() {
  cardPicker().click();
}

// The pickers are in the document from the start, so tools can hand them
// files (data-test="fullflash-input", "card-image-input", "board-input") as
// a user does
export function filePickers() {
  binPicker();
  cardPicker();
  boardPicker();
}

// ---- Keyboard and Accessory (also while running) ----

export function kbdSections() {
  const { s, B } = U;
  const kbd = KBD_KEYBOARDS[s.kbd];
  const variants = Object.entries(kbd?.variants ?? {});
  return [
    lab("Keyboard layout:"),
    U.dropdown({ id: "kbd", label: "Keyboard layout", value: s.kbd,
      options: Object.entries(KBD_KEYBOARDS).map(([id, k]) => ({ v: id, t: k.name })),
      onPick: (v) => B.setKeyboard(v) }),
    lab("Language:"),
    U.dropdown({ id: "lang", label: "Language", value: s.variant, disabled: variants.length < 2,
      options: variants.map(([id, v]) => ({ v: id, t: v.name })),
      onPick: (v) => B.setVariant(v) }),
    lab("Typing:"),
    row({ kind: "check", on: s.hints, label: "Show shortcuts on keys", onClick: () => B.setHints(!s.hints) }),
    row({ kind: "check", on: s.typing, label: "Type letters", disabled: s.typingDisabled,
      line2: s.typingDisabled ? s.typingWhy : "From your keyboard", onClick: () => B.setTyping(!s.typing) }),
  ];
}

export function accSections({ desk = false } = {}) {
  const { B, S } = U;
  const acc = B.accessory();
  if (!acc?.names?.length) return [];
  const plugged = acc.names.includes(acc.plugged) ? acc.plugged : null;
  const label = plugged ? B.accessoryLabel(plugged) : "None";
  const can = B.canPlug();
  // keyed: the swap button stays the same element when Disconnect appears
  // beside it, so the focus a keyboard pick returns to it stays there
  const eject = plugged ? iconBtn({ name: "px12-eject", label: "Disconnect", cls: "sq", disabled: !can, attrs: { key: "eject" },
    // the button goes with what it ejected: the focus moves to the field
    onClick: () => { if (document.activeElement?.getAttribute("aria-label") === "Disconnect") S.focusAfter = desk ? "#dd-acc" : "[aria-checked]"; B.plug(acc.unplugged); } }) : null;
  const fieldBox = h("div", { class: "accrow" },
    h("div", { class: "ib" }, label),
    eject,
    // the swap button is the list's field: the list's keys return the focus to it
    desk ? iconBtn({ name: "px12-swap", label: "Plug in another accessory", cls: "sq", disabled: !can,
      attrs: { id: "dd-acc", key: "swap", "aria-haspopup": "listbox", "aria-expanded": String(S.dd === "acc") },
      onClick: () => { S.dd = S.dd === "acc" ? null : "acc"; S.ddActive = plugged; U.invalidate(); } }) : null,
    desk && S.dd === "acc" ? U.listbox({ id: "acc", value: plugged,
      options: acc.names.map((n) => ({ v: n, t: B.accessoryLabel(n) })), onPick: (v) => B.plug(v) }) : null);
  if (desk) return [lab("Accessory:"), fieldBox];
  return [
    lab("Accessory:"),
    fieldBox,
    lab("Plug in:"),
    acc.names.map((n) => row({ kind: "radio", on: plugged === n, label: B.accessoryLabel(n), key: "a-" + n,
      disabled: !can, onClick: () => { B.plug(n); U.invalidate(); } })),
  ];
}

export { bruteForce };
