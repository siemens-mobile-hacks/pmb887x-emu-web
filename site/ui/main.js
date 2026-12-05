// The UI. app.js runs the
// emulator; this draws the screens from its state (through the bridge
// app.js hands mount()) and acts through the bridge.

import { h, raw, patch } from "./vdom.js";
import { U, store, loadSettings, saveSettings, fontSafe, RX, BAD } from "./ctx.js";
import { screen, softKeys, titleBar, lab, txt, row, popupIcon, icon, preloadPictures as loadPictures } from "./widgets.js";
import { PICTURES } from "./pictures.js";
import * as P from "./prestart.js";
import { HELP_PAGES, helpList, helpDesk } from "./help.js";
import * as R from "./running.js";
import { stoppedView } from "./stopped.js";
import { fmtProgress, fmtSize, fmtRun } from "./format.js";
import { syncScrollbars } from "./scrollbars.js";
import { hostWords } from "./words.js";

let root = null;

// every picture, loaded once the start screen is up (app.js)
export const preloadPictures = () => loadPictures(PICTURES);

export function mount(B) {
  U.B = B;
  U.s = B.s;
  layout();
  const { set, def } = loadSettings(B.defaults);
  let recent = [];
  try { recent = JSON.parse(store.get("ui-recent") ?? "[]"); } catch { recent = []; }
  U.S = {
    set, def,
    recent: Array.isArray(recent) ? recent.filter((id) => B.presets.some((p) => p.id === id)).slice(0, 3) : [],
    cache: {},
    layers: [],          // screens over the base, topmost last
    popups: [],          // page popups, topmost last
    menu: null,          // an open Options menu
    dd: null,            // the open dropdown's id
    ddActive: null,      // its keyboard-highlighted option
    tab: "All", search: "", devSearch: "",
    run: null,           // the run under way, from Start to its end
    stopped: null,       // Phone stopped, until Restart or Launch another phone
    leaving: false,      // Back is on its way: a field losing focus is not checked
    escUntil: 0,         // an Esc this soon after one closed something is swallowed
    zoom: R.loadZoom(),
  };
  for (const el of [B.lcdWrap, B.keypad, B.auxLeft, B.auxRight]) el.__keep = true;

  root = document.createElement("div");
  root.className = "ui";
  root.id = "ui";
  document.body.appendChild(root);

  U.invalidate = invalidate;
  U.open = open;
  U.back = back;
  U.popup = popup;
  U.closePopup = closePopup;
  U.phase = phase;
  U.pushSettings = pushSettings;
  U.dropdown = dropdown;
  U.startPressed = () => startPressed();
  U.listbox = listbox;
  U.layerView = layerView;
  // a menu remembers its opener (Options) to give the focus back on close,
  // and takes the focus itself when the keyboard opened it
  U.menu = (m) => {
    m.returnFocus = focusRef();
    m.focusFirst = !!m.returnFocus;
    U.S.menu = m;
    invalidate();
  };
  U.tickFor = tickFor;

  // The page before this UI remembered one preset ("ff-preset"): it becomes
  // the first recent phone, once. A first visit picks the first suggested
  // phone.
  if (store.get("ui-recent") == null) {
    const last = store.get("ff-preset");
    if (B.presets.some((p) => p.id === last)) U.S.recent = [last];
    else if (B.s.ffMode === "preset" && B.presets.some((p) => p.id === P.SUGGESTED[0])) {
      B.selectPreset(P.SUGGESTED[0]);
    }
    store.set("ui-recent", JSON.stringify(U.S.recent));
  }
  P.filePickers();
  pushSettings();
  B.syncKeyboard();
  for (const t of ["render", "progress", "net", "card", "detect"]) B.bus.addEventListener(t, invalidate);
  // the log's lines are drawn only where the log shows; its line count
  // elsewhere follows with the run time's redraw
  B.bus.addEventListener("serial", () => { if (U.S.layers.some((l) => l.id === "serial")) invalidate(); });
  B.bus.addEventListener("render", watchRun);
  B.bus.addEventListener("cache", () => P.refreshCache());
  B.bus.addEventListener("startended", (e) => onStartEnded(e.detail));
  B.bus.addEventListener("net", R.onNet);
  B.bus.addEventListener("note", (e) => onNote(e.detail));
  B.bus.addEventListener("error", (e) => onError(e.detail));
  B.bus.addEventListener("firstframe", onFirstFrame);
  B.bus.addEventListener("beforeexit", onBeforeExit);
  B.bus.addEventListener("exit", (e) => onExit(e.detail));
  B.bus.addEventListener("back", (e) => { if (backWithoutEntry()) e.preventDefault(); });

  addEventListener("resize", invalidate);
  watchDpr();
  window.visualViewport?.addEventListener("resize", invalidate);
  addEventListener("keydown", onKeyCapture, true);
  addEventListener("keyup", onKeyUpCapture, true);
  // a keyup lost to another window can't leave the next Esc's keyup swallowed
  addEventListener("blur", () => { U.S.escHeld = false; });
  document.addEventListener("visibilitychange", () => { U.S.escHeld = false; });
  addEventListener("pointerdown", onPointerDownOutside, true);
  document.addEventListener("keydown", onKeyBubble);
  root.addEventListener("mousedown", onMouseDown, true);
  addEventListener("popstate", onPopState);
  wireDrop();
  setInterval(tick, 250);
  document.fonts?.ready.then(invalidate);
  P.refreshCache();
  // a page error that came before this module did
  if (B.s.errorMsg) onError({ msg: B.s.errorMsg, block: B.s.startBlocked, final: B.s.errorFinal, retry: B.s.errorRetry });
  // a reload over our own history entries: back to the base one first, so
  // Back isn't spent on entries no screen stands for
  const was = history.state?.ui;
  if (typeof was === "number" && was > 0) {
    histReady = false;
    histIgnore++;
    history.go(-was);
  } else {
    history.replaceState({ ui: 0 }, "");
  }
  invalidate();
  window.__uiCtx = U;
}

/* ---------------- drawing ---------------- */

// the devicePixelRatio query matches one ratio: a new one after each change
function watchDpr() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener?.("change", () => { invalidate(); watchDpr(); }, { once: true });
}

let queued = false;
function invalidate() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(draw);
}

let lastPopupCount = 0;
function draw() {
  queued = false;
  U.timed = null;
  U.s = U.B.s;
  layout();
  U.phoneDrawn = false;
  root.className = ["ui", U.layout === "desktop" ? "lay-desk" : "lay-phone", U.land ? "land" : "", U.S.dragging ? "drag" : ""].filter(Boolean).join(" ");
  patch(root, view());
  // the bundle's prerendered start screen (tools/build/prerender.mjs) is done
  if (!draw.done) { draw.done = true; for (const el of document.querySelectorAll(".ui-pre")) el.remove(); }
  syncInert();
  // the control that opened what just closed, now that it is usable again
  const f = U.S.focusAfter;
  if (f) {
    U.S.focusAfter = null;
    refocus(f);
  }
  // a menu opened from the keyboard: its first item
  if (U.S.menu?.focusFirst) {
    U.S.menu.focusFirst = false;
    root.querySelector('.menu [role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }
  syncScrollbars(root);
  focusPopup();
  syncHistory();
  R.afterDraw();
}

function layout() {
  const w = innerWidth, hgt = innerHeight;
  const was = `${U.layout}${U.land}`;
  U.layout = w >= 1268 && hgt >= 621 ? "desktop" : "phone";
  U.land = U.layout === "phone" && w >= 560 && hgt < 621;
  if (U.S && was !== `${U.layout}${U.land}`) U.S.zoom = R.loadZoom();
}

// What the 250 ms tick redraws for: "frame" each tick (Please wait's
// animation), "sec" when a shown second changes (the run time, countdowns);
// the views say during the draw. Nothing timed on screen, no redraw.
function tickFor(kind) {
  if (kind === "frame" || !U.timed) U.timed = kind;
}

// The topmost thing open is modal: a popup, else Please wait, else a
// screen's Options menu, else the top layer (a full screen, a screen on a
// scrim, a desktop popup screen). All else on the page is inert (no focus,
// no clicks, no Tab), the phone body included; with nothing open, the
// running desktop panels and the phone are all usable. Recomputed on each
// draw, and on closing a popup before the focus goes back.
let inerted = [];
function syncInert() {
  const S = U.S;
  const layers = root.querySelectorAll("[data-layer]");
  const menu = S.menu && root.querySelector(".menu");
  const top = S.popups.length ? document.getElementById(S.popups.at(-1).key)?.closest(".scrim")
    : root.querySelector(".pwbox")?.closest(".scrim")
    ?? (menu ? menu.parentElement : layers[layers.length - 1]);
  // the file pickers are opened by code and stay usable
  const keep = (el) => el.id === "live-region" || el.tagName === "SCRIPT" || el.matches("input[type=file]");
  const want = [];
  // a menu leaves its screen's title bar (✕ closes the menu) and soft keys
  // (Back) usable, and nothing else of it
  if (menu && top === menu.parentElement) {
    for (const el of top.children) if (el !== menu && !el.matches(".tt, .sk")) want.push(el);
  }
  for (let n = top; n && n.parentElement && n !== document.body; n = n.parentElement) {
    for (const sib of n.parentElement.children) {
      if (sib !== n && !keep(sib)) want.push(sib);
    }
  }
  for (const el of inerted) if (!want.includes(el)) el.inert = false;
  for (const el of want) if (!el.inert) el.inert = true;
  inerted = want;
}

function phase() {
  const s = U.s ?? U.B.s;
  if (U.S.stopped && !U.S.run) return "stopped";
  if (s.running && s.firstFrameV != null && U.S.run?.firstFrame) return "running";
  if (U.S.run || ["downloading", "recovering", "booting"].includes(s.emuState) || (s.running && s.firstFrameV == null)) {
    return U.S.run || s.emuState !== "idle" ? "starting" : "idle";
  }
  return "idle";
}

// ?suite=: a test image with no board. Running and the LCD, and Stop.
function suiteView() {
  const s = U.s;
  const live = s.running;
  const secs = live && s.runStartedAt ? Math.floor((Date.now() - s.runStartedAt) / 1000) : 0;
  const title = live ? `Running ${fmtRun(secs)}` : s.emuState === "idle" ? "Stopped" : "Starting";
  U.phoneDrawn = true;
  if (live) tickFor("sec");
  return h("div", { class: "page suite", key: "suite" },
    screen({ pic: "0061", title, id: "ui-suite", cls: "full",
      body: h("div", { class: "suite-lcd" }, raw(U.B.lcdWrap)),
      right: live || s.emuState !== "idle" ? { text: "Stop", test: "stop", onClick: () => U.B.stop() } : null }));
}

function view() {
  const S = U.S;
  if (U.s.suite) return [suiteView(), ...S.popups.map(popupView)];
  const ph = phase();
  const kids = [];
  if (ph === "idle") kids.push(prestartView());
  if (ph === "starting") kids.push(S.run?.stoppedBefore ? stoppedView(S.run.stoppedBefore) : prestartView());
  if (ph === "starting") kids.push(pleaseWait());
  if (ph === "running") kids.push(R.runningView());
  if (ph === "stopped") kids.push(stoppedView());
  for (const p of S.popups) kids.push(popupView(p));
  // the emulator's own nodes stay in the document while nothing shows them
  if (!U.phoneDrawn) {
    kids.push(h("div", { class: "parking", "aria-hidden": "true", key: "parking" },
      raw(U.B.lcdWrap), raw(U.B.auxLeft), raw(U.B.auxRight), raw(U.B.keypad)));
  }
  return kids;
}

/* ---------------- screens ---------------- */

const back1 = { text: "Back", nav: "back", onClick: () => back() };
const startKey = (test = "start-here") => ({ text: "Start", onClick: () => startPressed(), disabled: !U.s.ready || P.presetHidden(), test });

// the screens a layer can be, before Start and while running
function screenDef(layer) {
  const { S } = U;
  const desk = U.layout === "desktop";
  const running = phase() === "running";
  const preStart = !running && !S.stopped;
  const startHere = preStart ? { left: startKey(), mid: true } : {};
  switch (layer.id) {
    case "phones": {
      const n = P.filteredPresets().length;
      return { pic: "0061", title: `Phones: ${S.tab} · ${n}`, kind: "full", head: P.brandTabs(), bodyCls: "pl",
        body: P.phoneList({ onPicked: () => back() }),
        left: { text: "Options", test: "options", onClick: () => U.menu({ id: "phones" }) }, right: back1, menu: phonesMenu };
    }
    case "own": {
      return { pic: "1208", title: "Own fullflash", kind: desk ? "wide" : "full", drop: true,
        body: P.ownBody({ desk }), left: startKey(), mid: true, right: back1 };
    }
    case "device":
    {
      if (!desk) return { pic: "0061", title: "Device", kind: "full", body: P.deviceBody(layer.p), right: back1 };
      const dv = P.deviceBody(layer.p, { split: true });
      return { pic: "0061", title: "Device", kind: "pop396", head: h("div", { class: "sbi devhead" }, dv.head), body: dv.rows, right: back1 };
    }
    case "sim": {
      const sec = P.simSections();
      return { pic: "0122", title: "SIM & network", kind: "full", body: [sec.sim, sec.net], ...startHere, right: back1 };
    }
    case "adv":
      return { pic: "0328", title: "Advanced", kind: "full", body: P.advSections(), ...startHere, right: back1 };
    case "simadv": {
      const sec = P.simSections();
      return { pic: "0122", title: "SIM, network and Advanced", kind: "wide",
        body: h("div", { class: "cols cols3" }, h("div", null, sec.sim), h("div", null, sec.net, P.clockRows()), h("div", null, P.advSections({ clock: false }))),
        ...startHere, right: back1 };
    }
    case "card": {
      const c = P.cardSections();
      if (desk) {
        return { pic: "1203", title: "Memory card", kind: "wide", ...startHere, right: back1,
          body: h("div", { class: "cols cols3" },
            h("div", null, lab("Card:"), c.radios),
            h("div", null, c.mode === "none" ? null : [lab(c.mode === "folder" ? "Folder:" : "Image file:"), c.folder]),
            h("div", null, c.how ? [lab("How it syncs:"), txt(c.how)] : null, txt("Set before Start."))) };
      }
      return { pic: "1203", title: "Memory card", kind: "full", ...startHere, right: back1,
        body: [c.radios, c.folder, c.how ? txt(c.how) : null, txt("Set before Start.")] };
    }
    case "kbd":
      return { pic: "0166", title: "Keyboard", kind: desk && preStart ? "pop396" : "full", body: P.kbdSections(),
        ...(preStart && !desk ? startHere : {}), right: back1 };
    case "acc":
      return { pic: "1515", title: "Accessory", kind: desk && preStart ? "pop396" : "full", body: P.accSections(),
        ...(preStart && !desk ? startHere : {}), right: back1 };
    case "help":
      return desk
        ? { pic: "1372", title: "Help", kind: "wide", body: helpDesk(), right: back1 }
        : { pic: "1372", title: "Help", kind: "full", body: helpList(), right: back1 };
    default: {
      const page = HELP_PAGES[layer.id];
      if (page) return { pic: page.pic, title: page.title, kind: "full", body: page.body(), right: back1 };
      return R.screenDef(layer);
    }
  }
}

function phonesMenu() {
  const { s, B } = U;
  const sel = B.presets.find((p) => p.id === s.presetId);
  const selCached = sel && U.S.cache[sel.id]?.count;
  const total = P.cachedTotal();
  const item = (text, onClick, disabled, value) => row({ label: text, value, disabled, attrs: { role: "menuitem" },
    onClick: () => { U.S.menu = null; onClick(); invalidate(); } });
  return [
    item("Start", () => startPressed(), !s.ready || P.presetHidden()),
    item("Clear cache", () => P.clearCache(sel), !selCached, selCached ? fmtSize(U.S.cache[sel.id].totalSize || sel.size) : null),
    item("Clear all cached", () => P.clearAllCached(), !total, total ? fmtSize(total) : null),
    item("Own fullflash…", () => { back(); P.ownFullflash(); }),
  ];
}

// a layer as its layout draws it
function layerView(layer, i, under) {
  const def = screenDef(layer);
  if (!def) return null;
  const top = i === U.S.layers.length - 1;
  const menu = top && U.S.menu && def.menu ? h("div", { class: "menu", role: "menu" },
    h("p", { class: "mh" }, "Options"), h("div", { class: "sbi" }, def.menu())) : null;
  const menuBack = { text: "Back", nav: "back", onClick: () => closeMenu() };
  const scr = screen({
    pic: def.pic, title: def.title, titleLabel: def.titleLabel, closeLabel: def.closeLabel, key: "L" + i + layer.id, id: "ui-" + layer.id,
    onClose: () => back(), head: def.head, body: def.body, bodyCls: def.bodyCls,
    left: menu ? null : def.left, right: menu ? menuBack : def.right, mid: menu ? null : def.mid,
    cls: [def.kind === "wide" ? "wide" : def.kind === "pop396" ? "pop pop396" : "full", def.drop ? "dropok" : "", menu ? "menu-open" : ""],
    extra: menu,
  });
  if (def.kind === "full") return U.layout === "desktop" && phase() === "running"
    ? h("div", { class: "scrim", "data-layer": i, key: "Ls" + i }, scr)
    : h("div", { class: "page", "data-layer": i, key: "Lp" + i, style: "z-index:" + (10 + i) }, scr);
  if (def.kind === "wide") {
    return phase() === "running"
      ? h("div", { class: "scrim", "data-layer": i, key: "Ls" + i, style: "z-index:" + (40 + i) }, scr)
      : h("div", { class: "cover-l center", "data-layer": i, key: "Lc" + i, style: "z-index:" + (10 + i) }, scr);
  }
  return h("div", { class: "scrim", "data-layer": i, key: "Lq" + i, style: "z-index:" + (40 + i) }, scr);
}

function prestartView() {
  const desk = U.layout === "desktop";
  const base = desk
    ? h("div", { class: "center", key: "base" },
      screen({ pic: "0061", title: "Phone emulator", id: "ui-emu", cls: "wide dropok", body: P.emulatorBodyDesk(),
        left: startKey("start"), mid: true, right: { text: "Help", onClick: () => open("help") } }))
    : h("div", { class: "page", key: "base" },
      screen({ pic: "0061", title: "Phone emulator", id: "ui-emu", cls: "full dropok", body: P.emulatorBody(),
        left: startKey("start"), mid: true, right: { text: "Help", onClick: () => open("help") } }));
  return h("div", { class: "pre", key: "pre" },
    base, U.S.layers.map((l, i) => layerView(l, i)));
}

/* ---------------- navigation ---------------- */

// What had focus when something opened, for when it closes; a
// pointer leaves nothing focused, so this is the keyboard's case. Kept as a
// way to find the control again (its data-test, id or label), since a
// redraw may replace it meanwhile (fullscreen, the recording bar).
function focusRef(el = document.activeElement) {
  if (!el || el === document.body || !root.contains(el)) return null;
  for (const a of ["data-test", "data-focus-key", "id"]) {
    const v = el.getAttribute(a);
    if (v) return `[${a}="${CSS.escape(v)}"]`;
  }
  const l = el.getAttribute("aria-label");
  return l ? `${el.tagName.toLowerCase()}[aria-label="${CSS.escape(l)}"]` : el;
}
// focuses what a focusRef() names, if it is there and usable; true if so
function refocus(ref) {
  const el = typeof ref === "string"
    ? [...root.querySelectorAll(ref)].find((e) => !e.closest("[inert]") && e.getClientRects().length)
    : ref;
  if (!el?.isConnected || el.closest("[inert]")) return false;
  el.focus({ preventScroll: true });
  return true;
}
U.focusRef = focusRef;

function open(id, p = {}) {
  U.S.layers.push({ id, p, returnFocus: focusRef() });
  U.S.menu = null;
  U.S.dd = null;
  invalidate();
}

// closes the open menu; the focus goes back to its opener (Options)
function closeMenu() {
  const S = U.S;
  if (!S.menu) return;
  S.focusAfter = S.menu.returnFocus;
  S.menu = null;
  invalidate();
}
U.closeMenu = closeMenu;

function back() {
  const S = U.S;
  if (S.dd) { S.dd = null; invalidate(); return; }
  if (S.menu) { closeMenu(); return; }
  if (S.layers.length) {
    S.leaving = true;
    document.activeElement?.blur?.();
    S.leaving = false;
    S.focusAfter = S.layers.pop().returnFocus;
    invalidate();
  }
}

/* ---------------- popups ---------------- */

// spec: { title, kind: x|i|q|bang, text, small, buttons, onClose, enter, blocking, ... };
// with no title, the screen's under it, read at each draw (a run time goes on)
function popup(spec) {
  const S = U.S;
  if (spec.id && S.popups.some((p) => p.id === spec.id)) return;
  spec.title ??= popupTitle;
  // a note that only confirms goes by itself (closeAfter ms), as the
  // firmware's own do
  if (spec.closeAfter) setTimeout(() => closePopup(spec), spec.closeAfter);
  // closing returns focus where it was, or nowhere; one a field's own check
  // opens as it loses focus (a bad value) goes back to that field
  spec.returnFocus = U.blurField ? focusRef(U.blurField) : focusRef();
  spec.key = "pop" + (++popupSeq);
  // one that opens on its own (a stall, a card or an error) has no history
  // entry: browsers may skip an entry pushed without a gesture on Back. Nor
  // has a blocking error: Back leaves the page
  spec.noHist = !!spec.blocking || !(navigator.userActivation?.isActive ?? true);
  S.popups.push(spec);
  S.menu = null;
  S.dd = null;
  const title = val(spec.titleLabel) ?? val(spec.title), small = val(spec.small);
  say(`${title}: ${val(spec.text)}${small ? " " + small : ""}`);
  invalidate();
}
let popupSeq = 0;
const SAVED_FOR = 3000;   // ms a "saved" note stays
// a popup's title, text and small print may be functions, read at each draw
const val = (v) => (typeof v === "function" ? v() : v);

function closePopup(spec) {
  const S = U.S;
  const i = S.popups.indexOf(spec);
  if (i < 0) return;
  S.popups.splice(i, 1);
  // what is under it is usable again before the focus goes back to it
  syncInert();
  // (or after the draw, if a redraw has to bring it back first)
  if (spec.returnFocus && !refocus(spec.returnFocus)) S.focusAfter = spec.returnFocus;
  invalidate();
}

// the page's one live region (#live-region, app.js's say)
function say(text) {
  U.B.say(text);
}

function focusPopup() {
  const n = U.S.popups.length;
  if (n > lastPopupCount) document.getElementById(U.S.popups.at(-1).key)?.focus({ preventScroll: true });
  lastPopupCount = n;
}

// a popup's soft keys and what Esc (its ✕) and Enter do
function popupKeys(p) {
  const close = () => { closePopup(p); p.onClose?.(); };
  switch (p.buttons) {
    case "retry-ok": return { left: { text: "Retry", test: "retry", onClick: () => { closePopup(p); p.onRetry?.(); } }, right: { text: "OK", test: "ok", onClick: close }, esc: close, enter: close };
    case "start-cancel": return { left: { text: "Start", test: "start-confirm", onClick: () => { closePopup(p); p.onStart?.(); } }, right: { text: "Cancel", test: "cancel", onClick: close }, esc: close, enter: () => { closePopup(p); p.onStart?.(); } };
    case "remove-cancel": return { left: { text: "Remove", test: "remove-confirm", onClick: () => { closePopup(p); p.onRemove?.(); } }, right: { text: "Cancel", test: "cancel", onClick: close }, esc: close, enter: close };
    case "refresh-cancel": return { left: { text: "Refresh", test: "refresh-confirm", onClick: () => { closePopup(p); p.onRefresh?.(); } }, right: { text: "Cancel", test: "cancel", onClick: close }, esc: close, enter: close };
    case "stop-cancel": return { left: { text: "Stop", test: "stop-confirm", onClick: () => { closePopup(p); p.onStop?.(); } }, right: { text: "Cancel", test: "cancel", onClick: close }, esc: close, enter: close };
    case "force-wait": return { left: { text: "Force stop", test: "force-stop", onClick: () => { closePopup(p); p.onForce?.(); } }, right: { text: "Wait", onClick: () => { closePopup(p); p.onWait?.(); } }, esc: () => { closePopup(p); p.onWait?.(); }, enter: () => { closePopup(p); p.onWait?.(); } };
    case "retry": return { left: { text: "Retry", test: "retry", onClick: () => { closePopup(p); p.onRetry?.(); } }, esc: null, enter: () => { closePopup(p); p.onRetry?.(); } };
    case "none": return { esc: null, enter: null };
    case "back": return { right: { text: "Back", onClick: close }, esc: close, enter: close };
    default: return { left: { text: "OK", test: "ok", onClick: close }, esc: close, enter: close };
  }
}

// landscape: a message popup whose text would scroll at 300px
// widens to the 480px cap instead
function widenInLand(el, p) {
  if (!U.land || p.landWide || p.cls) return;
  requestAnimationFrame(() => {
    const sb = el.querySelector(".sb");
    if (!el.isConnected || !sb || sb.scrollHeight <= sb.clientHeight + 1) return;
    p.landWide = true;
    invalidate();
  });
}

function popupView(p) {
  const keys = popupKeys(p);
  const title = val(p.title);
  const small = val(p.small);
  if ([p.title, p.text, p.small, p.titleLabel].some((v) => typeof v === "function")) tickFor("sec");
  const body = p.body ? p.body() : h("div", { class: "pmsg" }, popupIcon(p.kind),
    h("div", { class: "pt" }, val(p.text), small ? h("p", { class: "ps" }, small) : null));
  return h("div", { class: "scrim pops", key: p.key + "s" },
    h("section", { class: ["scr", "pop", p.cls, p.landWide && U.land ? "lw" : ""], role: p.blocking ? "alertdialog" : "dialog", "aria-modal": "true",
      tabindex: "-1", id: p.key, key: p.key, "aria-labelledby": p.key + "-t", ref: (el) => widenInLand(el, p) },
    titleBar({ pic: p.pic ?? "0061", title, id: p.key + "-t", label: val(p.titleLabel),
      onClose: p.blocking ? null : keys.esc }),
    h("div", { class: "sb" }, body),
    keys.left || keys.right ? softKeys({ left: keys.left, right: keys.right }) : null));
}

/* ---------------- dropdowns (ARIA listbox) ---------------- */

function dropdown({ id, label, value, options, disabled, onPick }) {
  const S = U.S;
  const cur = options.find((o) => o.v === value);
  return h("div", { class: "dd", key: "dd-" + id },
    h("button", { class: "ddf", type: "button", disabled: !!disabled, "aria-haspopup": "listbox",
      "aria-expanded": String(S.dd === id), "aria-label": `${label}: ${cur?.t ?? ""}`, id: "dd-" + id,
      onClick: () => { S.dd = S.dd === id ? null : id; S.ddActive = value; invalidate(); } },
    h("span", { class: "ddv" }, cur?.t ?? ""),
    h("span", { class: "dda" }, icon("px9-chevd"))),
    S.dd === id ? listbox({ id, value, options, onPick, label }) : null);
}

function listbox({ id, value, options, onPick, label }) {
  const S = U.S;
  const place = S.ddPlace?.id === id ? S.ddPlace : null;
  return h("div", { class: ["ddl", place?.up ? "up" : ""], role: "listbox", tabindex: "-1", "aria-label": label, id: "ddl-" + id,
    style: place?.maxH ? `max-height:${place.maxH}px` : null,
    "aria-activedescendant": S.ddActive != null ? `opt-${id}-${S.ddActive}` : null,
    ref: (el) => {
      // this draw's options and handler: the keys read them as they are now
      el.__pick = (v) => { S.dd = null; onPick(v); invalidate(); document.getElementById("dd-" + id)?.focus({ preventScroll: true }); };
      el.__options = options;
      if (el.__opened) return;
      el.__opened = true;
      requestAnimationFrame(() => {
        // the whole list if its panel or screen has the room for it, below
        // the field or else above it; only when neither side has, the larger
        // side, cut to its room (the rest scrolls)
        const r = el.getBoundingClientRect();
        const full = el.scrollHeight + (el.offsetHeight - el.clientHeight);
        const box = (el.parentElement.closest(".sb") ?? document.documentElement).getBoundingClientRect();
        const below = box.bottom - r.top - 4, above = r.top - 36 - box.top - 4;
        const place = full <= below ? null
          : full <= above || above > below ? { id, up: true, maxH: full <= above ? null : Math.floor(above) }
          : { id, up: false, maxH: Math.floor(below) };
        S.ddPlace = place;
        el.classList.toggle("up", !!place?.up);
        el.style.maxHeight = place?.maxH ? place.maxH + "px" : "";
        if (place) invalidate();
        el.focus({ preventScroll: true });
        el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
      });
    } },
  options.map((o) => h("div", { class: ["opt", S.ddActive === o.v ? "act" : ""], role: "option", id: `opt-${id}-${o.v}`,
    "aria-selected": String(o.v === value), onClick: () => { S.dd = null; onPick(o.v); invalidate(); } }, o.t)));
}

// The keys an open listbox takes: the arrows, Home, End, PageUp, PageDown,
// Enter, Space, Esc, Tab and printable type-ahead. Any other key is not the
// list's: false, and it goes on as with the list closed.
function listboxKey(e) {
  const S = U.S;
  const el = document.getElementById("ddl-" + S.dd);
  if (!el) return false;
  const opts = el.__options ?? [];
  let i = opts.findIndex((o) => o.v === S.ddActive);
  const k = e.key;
  const page = Math.max(1, Math.floor(el.clientHeight / (el.querySelector(".opt")?.offsetHeight || 32)) - 1);
  if (k === "Escape") { S.dd = null; invalidate(); document.getElementById("dd-" + el.id.slice(4))?.focus({ preventScroll: true }); return true; }
  if (k === "Enter" || k === " ") { if (opts[i]) el.__pick(opts[i].v); return true; }
  if (k === "Tab") { S.dd = null; invalidate(); return false; }
  if (k === "ArrowDown") i = Math.min(opts.length - 1, i + 1);
  else if (k === "ArrowUp") i = Math.max(0, i - 1);
  else if (k === "ArrowLeft" || k === "ArrowRight") return true;
  else if (k === "Home") i = 0;
  else if (k === "End") i = opts.length - 1;
  else if (k === "PageDown") i = Math.min(opts.length - 1, i + page);
  else if (k === "PageUp") i = Math.max(0, i - page);
  else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const j = opts.findIndex((o, n) => n > i && o.t.toLowerCase().startsWith(k.toLowerCase()));
    i = j >= 0 ? j : opts.findIndex((o) => o.t.toLowerCase().startsWith(k.toLowerCase()));
  } else return false;
  if (opts[i]) {
    S.ddActive = opts[i].v;
    invalidate();
    requestAnimationFrame(() => document.getElementById(`opt-${el.id.slice(4)}-${S.ddActive}`)?.scrollIntoView({ block: "nearest" }));
  }
  return true;
}

// a press outside an open dropdown (its field and its list) closes it
function onPointerDownOutside(e) {
  const S = U.S;
  if (!S.dd) return;
  const t = e.target;
  if (t instanceof Element && t.closest(`#dd-${S.dd}, #ddl-${S.dd}`)) return;
  S.dd = null;
  invalidate();
}

/* ---------------- keys ---------------- */

// A key the UI takes. An Esc the UI takes also holds off the next ones for
// 500 ms, and its keyup is taken too: Esc is the phone's End, which at idle
// powers an S75 off (and crashes the emulator).
function swallow(e) {
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === "Escape") {
    U.S.escUntil = performance.now() + 500;
    U.S.escHeld = true;
  }
}

// browser shortcuts (reload, zoom, history, fullscreen, devtools)
const shortcut = (e) => e.ctrlKey || e.metaKey || e.altKey || /^F([5]|1[12])$/.test(e.key);

function onKeyUpCapture(e) {
  if (e.key !== "Escape" || !U.S.escHeld) return;
  U.S.escHeld = false;
  e.preventDefault();
  e.stopImmediatePropagation();
}

function onKeyCapture(e) {
  const S = U.S;
  const now = performance.now();
  // the fullscreen view: Esc only ever leaves it, also when the browser
  // refused fullscreen or never took the key; never the phone's
  if (e.key === "Escape" && S.fullscreen) {
    swallow(e);
    if (!e.repeat) R.leaveFullscreen();
    return;
  }
  // a held Esc repeats: never one for the phone
  if (e.key === "Escape" && (e.repeat || now < S.escUntil)) { swallow(e); return; }
  if (S.dd) {
    if (listboxKey(e)) { swallow(e); return; }
  }
  if (S.popups.length) {
    const p = S.popups.at(-1);
    const keys = popupKeys(p);
    if (e.key === "Escape") {
      swallow(e);
      if (p.blocking || !keys.esc) return;
      keys.esc();
      return;
    }
    if (e.key === "Enter") {
      const a = document.activeElement;
      if (a?.closest?.(".pop") && a.tagName === "BUTTON") { e.stopPropagation(); return; }
      swallow(e);
      keys.enter?.();
      return;
    }
    if (e.key !== "Tab") e.stopPropagation();
    return;
  }
  // Please wait is modal: until the first frame no key reaches the phone.
  // Tab, the focused Stop's own Enter or Space, and the browser's shortcuts
  // do what they do; nothing else does anything.
  if (phase() === "starting") {
    const a = document.activeElement;
    if (e.key === "Tab" || shortcut(e) || ((e.key === "Enter" || e.key === " ") && a?.closest?.(".pwbox") && a.tagName === "BUTTON")) {
      e.stopImmediatePropagation();
      return;
    }
    swallow(e);
    return;
  }
  // an open menu is modal too: its keys are its own, none reach the phone
  if (S.menu && e.key !== "Escape") {
    if (e.key !== "Tab") e.stopPropagation();
    return;
  }
  if (e.key === "Escape") {
    if (S.menu) { swallow(e); closeMenu(); return; }
    if (S.layers.length) { swallow(e); back(); return; }
    // a control reached with Tab gives the keys back to the phone; on a
    // Tab-focused phone key too, whose Esc is never End
    const a = document.activeElement;
    if (a && root.contains(a) && a !== document.body && a.matches(":focus-visible")) {
      swallow(e);
      a.blur();
      return;
    }
    if (phase() !== "running") return;
  }
}

// a control reached with Tab keeps the keys it is focused for
function onKeyBubble(e) {
  const a = e.target;
  if (!(a instanceof Element) || !root.contains(a)) return;
  if (a.closest("#keypad, .aux-keys-left, .aux-keys-right")) return;
  if (a.matches("input, textarea")) return;
  if (a.matches(":focus-visible") && a !== document.body) e.stopPropagation();
}

// pointer clicks leave the focus where it is (keys keep going to the phone);
// a click outside a focused text field takes the focus off it first
function onMouseDown(e) {
  const t = e.target;
  if (t.closest("input, textarea")) return;
  if (t.closest("#keypad, .aux-keys-left, .aux-keys-right")) return;
  const a = document.activeElement;
  if (a?.matches?.("input.fld") && !a.contains(t)) {
    U.S.leaving = !!t.closest("[data-nav=back]");
    a.blur();
    U.S.leaving = false;
  }
  if (t.closest("button, [role=option], [role=listbox], .tt, .sk, .stbar")) e.preventDefault();
}

/* ---------------- history: Back of the browser and of Android ---------------- */

let histDepth = 0, histIgnore = 0, histReady = true;
// an entry per screen, menu and popup over the page, so Back closes them; the
// page itself has none, so Back at the top always leaves it (owner), also
// while a phone runs. Please wait has one too: Back cancels the start, also
// one made from the start screen, which has no entry under it to go back over.
function wantedDepth() {
  const S = U.S;
  return S.layers.length + S.popups.filter((p) => !p.noHist).length + (S.menu ? 1 : 0)
    + (phase() === "starting" ? 1 : 0);
}
function syncHistory() {
  if (!histReady) return;
  const want = wantedDepth();
  if (want > histDepth) {
    for (; histDepth < want; histDepth++) history.pushState({ ui: histDepth + 1 }, "");
  } else if (want < histDepth) {
    histIgnore++;
    history.go(want - histDepth);
    histDepth = want;
  }
}
// The entry the browser landed on says how far it went: a Back may skip
// several entries (a long press), and Forward lands on one whose screen has
// closed, which is undone at once.
function onPopState() {
  if (histIgnore) {
    histIgnore--;
    if (!histReady) { histReady = true; invalidate(); }
    return;
  }
  const at = history.state?.ui;
  const to = typeof at === "number" && at >= 0 ? at : 0;
  if (to > histDepth) {
    histIgnore++;
    history.go(histDepth - to);
    return;
  }
  const steps = histDepth - to;
  histDepth = to;
  for (let i = 0; i < steps; i++) backStep();
  invalidate();
}

// what one step of Back closes
function backStep() {
  const S = U.S;
  const top = S.popups.at(-1);
  // Back over a popup that has no entry of its own closes it, and the entry
  // it used goes back for what is under it
  if (top?.noHist) {
    if (!top.blocking) popupKeys(top).esc?.();
    return;
  }
  if (top) {
    const keys = popupKeys(top);
    if (!top.blocking && keys.esc) keys.esc();
  } else if (phase() === "starting") {
    // Please wait covers the screens Start was pressed on: Back stops or
    // cancels at once and returns to them
    stopPressed();
  } else if (S.menu || S.dd || S.layers.length) {
    back();
  }
}

// Android's Back, asked before the WebView's history (app.js): it closes
// what Back would close but has no entry to go back over, a popup that
// opened without a tap (an error after the file picker) or an open dropdown;
// a blocking one stays, and Back leaves the app as on the web
function backWithoutEntry() {
  const S = U.S;
  const top = S.popups.at(-1);
  if (top?.noHist) {
    const esc = popupKeys(top).esc;
    if (top.blocking || !esc) return false;
    esc();
    return true;
  }
  if (!top && S.dd) {
    S.dd = null;
    invalidate();
    return true;
  }
  return false;
}

/* ---------------- files dropped on the page ---------------- */

function wireDrop() {
  let depth = 0;
  addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    depth++;
    U.S.dragging = true;
    invalidate();
  });
  addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; U.S.dragging = false; invalidate(); } });
  addEventListener("drop", (e) => {
    depth = 0;
    U.S.dragging = false;
    invalidate();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length || phase() !== "idle") return;
    const top = U.S.layers.at(-1)?.id;
    if (top && top !== "own") return;
    if (files.every((f) => /\.cfi-efa$/i.test(f.name)) && U.s.ownBin) { U.B.pickEfa(files); invalidate(); return; }
    P.picked(files);
  });
}

/* ---------------- app.js messages ---------------- */

// small print is sentences: it ends with a full stop
const fullStop = (t) => (t && !/[.!?…)]$/.test(t.trim()) ? t.trim() + "." : t);

const firstSentence = (msg) => {
  const m = /^(.*?[.!?])\s+(.*)$/s.exec(msg);
  if (m) return [m[1], m[2]];
  // split at a dash, the rest is a sentence of its own: a capital, and the
  // first part ends like one
  const d = /^(.*?)\s+[—–]\s+(.*)$/s.exec(msg);
  return d ? [d[1] + ".", d[2].charAt(0).toUpperCase() + d[2].slice(1)] : [msg, ""];
};

// a message popup is titled after the screen it opens over
function screenTitle() {
  const S = U.S;
  const ph = phase();
  if (ph === "running") return R.runTitle();
  if (S.run?.fromTitle && ph === "starting") return S.run.fromTitle;
  const top = S.layers.at(-1);
  if (top) return screenDef(top)?.title ?? "Phone emulator";
  return ph === "stopped" ? "Phone stopped" : "Phone emulator";
}
U.screenTitle = screenTitle;
const popupTitle = () => (phase() === "running" ? R.popTitle() : screenTitle());

function onError({ msg, block, final, retry }) {
  const S = U.S;
  const run = S.run;
  const wasDownloading = run?.downloading;
  const raw = String(msg).replace(/^(Type)?Error:\s*/, "");
  // the first sentence is the popup's text (S75 Medium), the rest its small print (Small)
  const [a, b] = firstSentence(raw).map((t, i) => fontSafe(i === 1 ? fullStop(t) : t, i === 1));
  if (block) {
    if (S.run && !S.run.firstFrame) endRun();
    // the page's own setup is wrong: the code's message is the
    // small print, and a reload wouldn't help
    if (final) {
      popup({ kind: "x", title: "Phone emulator", text: hostWords(U.s).cantRun, small: fontSafe(raw, true),
        blocking: true, buttons: "none" });
    } else if (retry) {
      popup({ kind: "x", title: "Phone emulator", text: a, small: b, blocking: true, buttons: "retry", onRetry: () => U.B.retryError() });
    } else {
      popup({ kind: "x", title: "Phone emulator", text: a, small: [b, hostWords(U.s).tryAgain].filter(Boolean).join(" "),
        blocking: true, buttons: "none" });
    }
    return;
  }
  const title = run?.fromTitle ?? popupTitle;
  // an error before a guest runs ends the Start (startended follows)
  if (run && !run.firstFrame && !U.B.s.running) endRun();
  if (wasDownloading) {
    popup({ kind: "x", title, text: "The download failed.", small: fontSafe(fullStop(raw), true), buttons: "retry-ok", onRetry: () => startPressed() });
    return;
  }
  popup({ kind: "x", title, text: a, small: b });
}

function onNote({ id, kind, text, small }) {
  if (id === "saved") {
    popup({ kind: "i", text: fontSafe(text), small: small ? fontSafe(small, true) : null, closeAfter: SAVED_FOR });
    return;
  }
  if (id === "save") {
    popup({ kind: "x", text: fontSafe(text), small: fontSafe(fullStop(small), true),
      buttons: "retry-ok", onRetry: () => U.B.retrySave() });
    return;
  }
  // a rejected pick stays on the screen it came from; any other note is
  // about a taken file, and sits over Own fullflash, which opens with it
  const title = kind === "err" ? popupTitle : "Own fullflash";
  if (id === "bin" && kind === "err") popup({ kind: "x", title, text: fontSafe(text) });
  else if (id === "bin") popup({ kind: "i", title, text: fontSafe(text) });
  else if (id === "efa" && kind === "err") popup({ kind: "x", title, text: fontSafe(text) });
  else if (id === "device" && /EFA sidecar was provided/.test(text)) popup({ kind: "x", title, text: fontSafe(text) });
  else if (id === "device" && /has no display/.test(text)) popup({ kind: "x", title, text: "This phone has no display and can't run here." });
  // a model with no board, or none found: the Device list, to choose it
  const d = U.B.s.detect;
  if (id === "device" && (d?.state === "nomodel" || d?.state === "none" || d?.state === "noboard")
      && U.S.layers.at(-1)?.id !== "device") {
    open("device", { from: "detect" });
  }
}

/* ---------------- settings into what boot() reads ---------------- */

function pushSettings() {
  const { B, S } = U;
  U.s = B.s;
  const set = S.set;
  Object.assign(B.bootSettings, {
    sim: set.sim,
    operator: set.mcc.trim() + set.mnc.trim(),
    startup: set.startup,
    gsm: set.gsm,
    relay: set.relay,
    showNum: set.showNum,
    nick: set.nick,
    clock: set.startClock === "custom" ? `${set.clockDate}T${set.clockTime}` : set.startClock === "now" ? null : set.startClock,
    cardReadOnly: set.cardReadOnly,
  });
  // Brute-force ESN reads both from the image: what it found stays shown
  if (!P.bruteForce()) {
    B.bootSettings.imei = set.imei.trim();
    B.bootSettings.esn = set.esn.trim();
  }
}

/* ---------------- Start ---------------- */

function badSetting() {
  const set = U.S.set;
  if (set.sim !== "none") {
    for (const k of ["mcc", "mnc"]) if (!RX[k].test(set[k].trim())) return { k, title: "SIM & network", screen: U.layout === "desktop" ? "simadv" : "sim" };
  }
  if (!P.bruteForce()) {
    for (const k of ["imei", "esn"]) if (!RX[k].test(set[k].trim())) return { k, title: "Advanced", screen: U.layout === "desktop" ? "simadv" : "adv" };
  }
  if (set.startClock === "custom") {
    for (const k of ["clockDate", "clockTime"]) if (!RX[k].test(set[k])) return { k, title: "Advanced", screen: U.layout === "desktop" ? "simadv" : "adv" };
  }
  return null;
}

function startPressed({ noCard = false } = {}) {
  U.s = U.B.s;
  const { s, S, B } = U;
  if (S.popups.length || !s.ready || phase() !== "idle" || P.presetHidden()) return;
  const bad = badSetting();
  if (bad) {
    const onTop = S.layers.at(-1)?.id === bad.screen;
    popup({ kind: "bang", title: bad.title, text: BAD[bad.k], field: bad.k,
      onClose: () => {
        if (!onTop) open(bad.screen);
        requestAnimationFrame(() => requestAnimationFrame(() =>
          document.getElementById("ui-l-" + bad.k)?.scrollIntoView({ block: "start" })));
      } });
    return;
  }
  const dev = s.currentDevice;
  if (!noCard && (s.cardDir || s.cardImage) && dev && B.boardKnown(dev) && !B.boardHasSdSlot(dev)) {
    popup({ kind: "i", text: "No memory card slot",
      small: "This phone does not have one in the emulator, so it starts without the card.",
      buttons: "start-cancel", onStart: () => startPressed({ noCard: true }) });
    return;
  }
  pushSettings();
  if (s.ffMode === "preset" && s.presetId) {
    S.recent = [s.presetId, ...S.recent.filter((x) => x !== s.presetId)].slice(0, 3);
    store.set("ui-recent", JSON.stringify(S.recent));
  }
  beginRun({ name: P.pickedName(), fromTitle: screenTitle() });
  if (S.set.mic && !s.micOn && s.micSupported) micAtStart();
  B.start();
}

function beginRun(extra) {
  const S = U.S;
  S.run = { started: performance.now(), firstFrame: false, userStop: false, secs: 0, set: { ...S.set }, ...extra };
  S.menu = null;
  S.dd = null;
  invalidate();
}
U.beginRun = beginRun;

async function micAtStart() {
  const err = await U.B.micStart();
  if (err) micRefused(err);
}
// err: what the browser said ({ name, message })
function micRefused(err) {
  const S = U.S;
  S.set.mic = false;
  saveSettings(S.set);
  const small = err?.name === "NotFoundError" ? "No microphone found."
    : err?.name === "NotAllowedError" || err?.name === "SecurityError" || !err
      ? hostWords(U.s).micDenied
      : fontSafe(err.message || err.name, true);
  popup({ kind: "x", text: "Can't use the mic", keep: true, small,
    buttons: "retry-ok", onRetry: async () => {
      S.set.mic = true; saveSettings(S.set);
      const again = await U.B.micStart();
      if (again) micRefused(again);
      invalidate();
    } });
}
U.micRefused = micRefused;

// a Start ends with no guest: back to where it was pressed
function endRun() {
  const S = U.S;
  const run = S.run;
  S.run = null;
  S.fullscreen = false;
  if (run?.stoppedBefore) S.stopped = run.stoppedBefore;
  invalidate();
}

// a Start that ended with no guest and no exit (app.js's startended): back
// to the screen Start was pressed on. An error has its popup already
// (onError); one that ended without a word says so here.
function onStartEnded({ why }) {
  const S = U.S;
  const { B } = U;
  // a Start with no guest leaves no mic on, and its download (whole,
  // cancelled or failed) shows in the cache rows
  if (!B.s.running && B.s.micOn) B.micStop();
  P.refreshCache();
  const run = S.run;
  if (!run || run.firstFrame || B.s.running) return;
  const popped = S.popups.length > 0;
  endRun();
  if (run.userStop || popped) return;
  popup({ kind: "x", title: run.fromTitle ?? popupTitle, text: "The phone couldn't start.",
    small: why === "notready" ? "Its fullflash or phone is no longer ready. Pick it again." : null });
}

// Cancel / Stop on Please wait
function stopPressed() {
  const S = U.S;
  // a second press: the stop is under way, and the Stopping popup comes
  // after 5 s
  if (!S.run || S.run.stopAt) return;
  S.run.userStop = true;
  // Stop or Cancel before the first frame: the run goes back to where Start
  // was pressed however it then ends
  S.run.stopEarly = !S.run.firstFrame;
  S.run.stopAt = performance.now();
  U.B.stop();
  invalidate();
}
U.stopPressed = stopPressed;

/* ---------------- Please wait ---------------- */

let waitFrame = 0;
function pleaseWait() {
  const { s, S, B } = U;
  const name = S.run?.name ?? P.pickedName();
  let task = "", pct = null, num = "", note = "", bar = false;
  const st = s.emuState;
  if (st === "downloading" && s.dlWhat === "engine") {
    task = "Downloading emulator";
    bar = true;
    pct = s.dlTotal ? Math.min(100, (s.dlLoaded / s.dlTotal) * 100) : null;
    num = s.dlTotal ? fmtProgress(s.dlLoaded, s.dlTotal) : fmtSize(s.dlLoaded);
    note = "Downloaded once, then cached in this browser.";
  } else if (st === "downloading") {
    task = `Downloading ${name}`;
    bar = true;
    pct = s.dlTotal ? Math.min(100, (s.dlLoaded / s.dlTotal) * 100) : null;
    num = s.dlTotal ? fmtProgress(s.dlLoaded, s.dlTotal) : "";
    const w = hostWords(s);
    note = `${B.cacheAvailable() ? w.dlCached : w.dlNoCache} The phone boots for about 30 s.`;
  } else if (st === "recovering") {
    task = "Recovering ESN";
    bar = true;
    pct = s.esnPct;
    num = `${s.esnPct}% searched`;
    note = "Finds the ESN matching your fullflash keys. Remembered for next time.";
  } else {
    task = `Booting ${name}`;
    note = s.bootKeyMode === "recalc" ? "Reading fullflash, recalculating keys, then about 30 s of boot." : "About 30 s of boot.";
    if (s.running && S.run?.launchedAt && performance.now() - S.run.launchedAt > 60000) note += " Still no picture after 60 s.";
  }
  tickFor("frame");
  const stop = st === "downloading" || st === "recovering" ? "Cancel" : "Stop";
  const frames = [0, 1, 2, 3, 2, 1];
  const lit = frames[waitFrame % 6];
  return h("div", { class: "scrim solid", key: "wait" },
    h("section", { class: "scr pwbox", role: "dialog", "aria-modal": "true", "aria-labelledby": "ui-wait-t" },
    titleBar({ pic: "0061", title: "Phone emulator", id: "ui-wait-t" }),
    // a short window scrolls this, never the soft keys (Cancel, Stop)
    h("div", { class: "sb pwc" },
      h("div", { class: "pwz" },
        h("p", { class: "dstrip" }, fontSafe(name)),
        h("div", { class: "pwd" },
          h("img", { src: new URL(`assets/wait/wait-${lit}.webp`, import.meta.url).href, width: 34, height: 154, alt: "" }),
          h("b", null, "Please wait"))),
      h("div", { class: "pwt", role: "status" },
        h("p", { class: "ptx" }, task),
        bar ? h("div", { class: ["pbar", pct == null ? "hold" : ""] }, h("i", { style: `width:${pct ?? 0}%` })) : null,
        bar ? h("p", { class: "pnum" }, num) : null,
        h("p", { class: "pnote" }, note))),
    softKeys({ right: { text: stop, test: "stop", onClick: stopPressed } })));
}

/* ---------------- the run's life ---------------- */

function onFirstFrame() {
  const S = U.S;
  // a frame that comes after Stop on Booting: the run is stopping, Please
  // wait stays
  if (S.run?.stopEarly) return;
  if (!S.run) beginRun({ name: P.pickedName(), fromTitle: "Phone emulator" });
  S.run.firstFrame = true;
  S.run.v0 = U.B.s.firstFrameV;
  S.layers = [];
  S.popups = S.popups.filter((p) => p.run || p.keep);
  S.menu = null;
  S.dd = null;
  say(`Running ${fmtRun(0)}`);
  invalidate();
}

function onBeforeExit() {
  const S = U.S;
  const run = S.run;
  if (!run) return;
  R.tickRun();
  if (run.firstFrame) {
    const c = U.B.canvas;
    try {
      run.lastScreen = { url: c.toDataURL("image/png"), w: c.width, h: c.height };
    } catch { run.lastScreen = null; }
  }
}

function onExit({ code, forced, lastLog }) {
  const { S, B } = U;
  const run = S.run;
  const s = B.s;
  S.run = null;
  S.fullscreen = false;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  S.popups = S.popups.filter((p) => !p.run);
  if (!run) { invalidate(); return; }
  // what the user stopped or cancelled before the first frame just returns,
  // Force stop and a frame that came while it stopped included; a dump is
  // the one thing still worth Phone stopped
  if (run.stopEarly && !s.exitReport) {
    if (run.stoppedBefore) S.stopped = run.stoppedBefore;
    invalidate();
    return;
  }
  lastLog = lastLog.replace(/^this\.program: /, "");   // qemu's own name for itself
  const stall = run.stallSecs ?? (s.stallSince != null ? Math.round((performance.now() - s.stallSince) / 1000) : 15);
  let reason;
  if (s.exitReport) reason = { kind: "exit", text: "The firmware stopped the phone.", small: exitNext(s.ranOwnKeys) };
  else if (forced && run.forceFrom === "stopping") reason = { kind: "x", text: "Force stopped", small: "It didn't stop when asked." };
  else if (forced) reason = { kind: "x", text: "Force stopped", small: `It had done nothing for ${stall} s.` };
  else if (run.userStop) reason = { kind: "i", text: "You stopped the phone.", small: `It ran for ${fmtRun(run.secs)}.` };
  else if (code === 0) reason = { kind: "i", text: "The phone turned itself off.", small: `Exit code 0. ${fontSafe(lastLog, true)}`.trim() };
  // qemu read less flash than the board has (a file of the wrong size)
  else if (/failed to read the initial flash content|Invalid fullflash size/.test(lastLog)) {
    reason = { kind: "x", text: "The fullflash doesn't fit this phone.", small: "Its size isn't this phone's flash size." };
  }
  // a board loaded from a file that qemu can't parse: it names the copy in
  // /boards, which the user has never seen, so the file's own name goes there
  else if (/^Invalid board config \/boards\/[^/]+\.toml: /.test(lastLog)) {
    const [, id, why] = lastLog.match(/^Invalid board config \/boards\/([^/]+)\.toml: (.*)$/);
    const file = U.B.boards().find((b) => b.id === id)?.file ?? `${id}.toml`;
    reason = { kind: "x", text: "The board config was refused.", small: fontSafe(`${file}: ${why}`, true) };
  }
  else reason = { kind: "x", text: "The phone quit unexpectedly.", small: `Exit code ${code}. ${fontSafe(lastLog, true)}`.trim() };
  S.layers = [];
  S.menu = null;
  S.stopped = {
    reason, exit: s.exitReport, secs: run.firstFrame ? run.secs : null, lastScreen: run.lastScreen,
    name: run.name, device: s.ranDevice,
  };
  say(`Phone stopped. ${reason.text ?? "Firmware EXIT"}`);
  P.refreshCache();
  invalidate();
}

// what to try after a Firmware EXIT: only an own Siemens file run as is
// gets advice
function exitNext(keys) {
  if (keys === "as-is") return "Its keys may not match the IMEI and ESN. Launch another phone, pick Recalculate keys under Own fullflash and start it again. If it still stops, the fullflash may be damaged.";
  return null;
}

// What a Start notes while it runs: when its guest launched (Please
// wait's 60 s note) and whether it was downloading (a failure's popup).
// Its end is the exit event's (a guest ran) or startended's (none did).
function watchRun() {
  const run = U.S.run;
  if (!run || run.firstFrame) return;
  const s = U.B.s;
  if (s.running && !run.launchedAt) run.launchedAt = performance.now();
  if (s.emuState !== "idle") run.downloading = s.emuState === "downloading";
}

let lastSec = "";
function tick() {
  waitFrame++;
  R.tickRun();
  R.watchBooting();
  // one beat a second: the run time's while a guest runs (the countdowns
  // shown with it read their wall clock at that draw), else the wall clock's.
  // A recording's time is its own: a slow guest would skip its seconds.
  const run = U.S.run;
  const rec = U.B.recMs();
  const sec = (run?.firstFrame && run.secs != null ? `r${run.secs}` : `w${Math.floor(Date.now() / 1000)}`)
    + (rec != null ? `/${Math.floor(rec / 1000)}` : "");
  if (U.timed === "frame" || (U.timed === "sec" && sec !== lastSec)) invalidate();
  lastSec = sec;
}
