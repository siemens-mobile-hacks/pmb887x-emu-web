// Running: the status bar or the desktop top bar
// and panels, the phone body, the controls and their screens, and the
// popups a run can open (Stop the phone?, Phone not responding, Stopping).

import { h, raw } from "./vdom.js";
import { U, store, saveSettings, fontSafe, nickFilter } from "./ctx.js";
import { screen, row, lab, txt, infoBox, greenBtn, iconBtn, icon, fw, crop, cropSrc, field, sized } from "./widgets.js";
import { fmtRun, spokenRun, fmtData, fmtSize } from "./format.js";
import * as P from "./prestart.js";
import { copyDiagBtn } from "./help.js";
import { gprsView } from "../features/gsm-badge.js";
import { hostWords } from "./words.js";

const STALL_POPUP_AFTER = 15000;
const STOPPING_AFTER = 5000;

/* ---------------- zoom ---------------- */

// Each layout keeps its own zoom: the percentages are device pixels, so a
// desktop's 175% would be a tiny screen on a phone at 2x, and a browser's
// device emulation shares the desktop's storage. Desktop keeps the old keys.
const zoomKey = (k) => (U.layout === "desktop" ? k : `${k}-${U.land ? "land" : "phone"}`);
export function loadZoom() {
  const v = Number(store.get(zoomKey("ui-zoom")));
  return v >= 50 ? v : null;
}
// the last custom zoom picked, kept while Max is on, so going back to
// Custom zoom restores it
function lastCustom() {
  const v = Number(store.get(zoomKey("ui-zoom-custom")));
  return v >= 50 ? v : null;
}
function saveZoom(z) {
  U.S.zoom = z;
  store.set(zoomKey("ui-zoom"), z == null ? "" : String(z));
  if (z != null) store.set(zoomKey("ui-zoom-custom"), String(z));
  U.invalidate();
}

// the LCD's size in its own pixels: the running panel, else the board's
function lcdSize() {
  const { s, B } = U;
  const c = B.canvas;
  if (s.running && c.width > 0 && U.S.run?.firstFrame) return { w: c.width, h: c.height };
  const p = B.panel(s.ranDevice ?? s.currentDevice);
  return p ? { w: p.w, h: p.h } : { w: 132, h: 176 };
}

// Everything the body is drawn from: the key height, the space the LCD may
// take, Max's scale, the custom steps that fit and the scale in use.
U.bodyGeom = () => bodyGeom();   // for the tools' fit checks

// The widest word a side key prints in its narrow column (its .key-short,
// when that is text, not a picture), at the column's smallest font size
// (style.css: 0.7rem, the page's system font); 0 when there is none.
const wordWidths = new Map();
let measureCtx = null;
function sideWordWidth() {
  let w = 0;
  for (const el of [...U.B.auxLeft.querySelectorAll(".key-short"), ...U.B.auxRight.querySelectorAll(".key-short")]) {
    if (el.querySelector("svg, img")) continue;
    const t = el.textContent.trim();
    if ([...t].length < 2) continue;
    if (!wordWidths.has(t)) {
      measureCtx ??= document.createElement("canvas").getContext("2d");
      measureCtx.font = `400 ${0.7 * parseFloat(getComputedStyle(document.documentElement).fontSize)}px system-ui, "Segoe UI", Roboto, sans-serif`;
      wordWidths.set(t, measureCtx.measureText(t).width);
    }
    w = Math.max(w, wordWidths.get(t));
  }
  return w;
}
// On desktop the keypad is as wide as the screen (owner), and its keys
// keep their shape: a key row is that width / 7.6. Below 30px the key
// labels collide, so a small screen (a small custom zoom, or Max on a
// window under ~660px tall) gets a keypad wider than itself.
function tiedKh(g, s) {
  return Math.max(30, (g.lcd.w * s) / 7.6);
}
// the largest scale whose screen, with the keypad that goes with it, fits
// roomH (everything else in the body's height already taken off)
function tiedMax(g, roomH, maxS) {
  const fits = (s) => s * g.lcd.h + 7 * tiedKh(g, s) <= roomH;
  if (fits(maxS)) return maxS;
  let lo = 0, hi = maxS;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (fits(m)) lo = m; else hi = m;
  }
  return lo;
}

// the UI's root is the window rounded down to even pixels (style.css .ui),
// so the geometry is too
const evenDown = (v) => (CSS.supports("width: round(down, 1px, 2px)") ? Math.floor(v / 2) * 2 : v);

export function bodyGeom() {
  const desk = U.layout === "desktop";
  const dpr = devicePixelRatio || 1;
  const lcd = lcdSize();
  const W = evenDown(innerWidth), H = evenDown(innerHeight);
  const g = { desk, dpr, lcd };
  if (desk) {
    g.tabW = 34;
    g.side = 40;
    g.padTop = 14; g.padBottom = 22; g.padX = 8; g.gap = 10;
    g.shrinkX = g.padX; g.shrinkBottom = g.padBottom;
    g.availW = W - 2 * (14 + 396) - 2 * 6 - 2 * g.padX - 2 * g.side;
    // the keypad is under the screen: the whole body, its bottom included,
    // fits below the top bar
    g.roomH = H - 58 - 14 - g.padTop - g.padBottom - g.gap - 36;
    g.availH = tiedMax(g, g.roomH, Math.max(0, g.availW / lcd.w)) * lcd.h;
  } else if (U.land) {
    g.kh = Math.max(26, Math.min(56, (H - 46 - 24 - 36) / 7));
    g.padTop = 12; g.padBottom = 8; g.padX = 6; g.gap = 12;
    // A phone on its side is under ~480px tall, and its body runs to the
    // window's edges. A desktop window as short as 800×600 also lands here,
    // where that body went edge to edge with side keys a few pixels wide: it
    // is framed as the portrait body in a wide window is (rounded all round,
    // air around it), with side keys of a usable width, and gives the
    // screen the width a keypad at its tallest would take from it.
    g.framed = H >= 480;
    g.tabW = g.side = g.framed ? 30 : 14;
    if (g.framed) g.padBottom = 14;
    g.footGap = g.framed ? 7 : 0;
    const margin = g.framed ? 2 * 8 : 0;
    g.shrinkX = g.padX; g.shrinkBottom = g.padBottom;   // as at Max, in landscape
    g.availH = H - 46 - g.padTop - g.padBottom - g.footGap;
    const roomW = W - margin - 2 * g.padX - g.gap - 2 * (g.side + 6);
    // the frame's padding and foot also come off the keypad's height: in a
    // wide window under ~510px tall it ran into the padding under it
    if (g.framed) g.kh = Math.max(32, Math.min(g.kh, (g.availH - 36) / 7, (roomW - lcd.w * g.availH / lcd.h) / 7.2));
    g.availW = roomW - g.kh * 7.2;
  } else {
    const bw = Math.min(W, 480);
    g.kh = Math.max(30, Math.min(72, 0.0508 * (H - 12), 0.131 * bw));
    g.tabW = 12;
    g.side = 12;
    g.padTop = 13; g.padBottom = 8; g.padX = 6; g.gap = 8;
    g.shrinkX = 8; g.shrinkBottom = 14;
    // On a phone the body runs down to the bottom edge. In a wider window
    // (a desktop one under the desktop layout's size, a tablet) green shows
    // beside it, and a body flush with the bottom looked cut off: it gets a
    // rounded foot, as at a custom zoom, and air under it
    g.framed = W > bw;
    if (g.framed) g.padBottom = g.shrinkBottom;
    g.footGap = g.framed ? 7 : 0;
    g.availW = bw - 2 * g.padX - 2 * (g.side + 6);
    g.availH = H - 46 - g.padTop - g.padBottom - g.gap - (7 * g.kh + 36) - g.footGap;
  }
  // a side key that prints a word ("MP3" on the KE970) widens its columns
  // to the word; the LCD pays for it
  if (!desk) {
    const w = sideWordWidth();
    if (w) {
      const col = Math.ceil(w) + 6;
      if (col > g.side) {
        g.availW -= 2 * (col - g.side);
        g.side = g.tabW = col;
      }
    }
  }
  g.baseSide = g.side; g.baseTabW = g.tabW;
  g.padH = 7 * g.kh + 36;
  g.padW = U.land ? g.kh * 7.2 : g.kh * 7.6;
  g.maxScale = Math.max(0.05, Math.min(g.availW / lcd.w, g.availH / lcd.h));
  g.maxPct = Math.floor(g.maxScale * dpr * 100);
  // a custom zoom's body is framed on all sides (.pbody.shrink: wider
  // paddings on the phone layouts), so its steps stop that much sooner. The
  // paddings reach the CSS from here (--pb-*), so the two can't drift.
  const customMax = Math.min((g.availW - 2 * (g.shrinkX - g.padX)) / lcd.w,
    (g.availH - (g.shrinkBottom - g.padBottom)) / lcd.h);
  g.steps = [];
  for (let z = 50; z / 100 / dpr <= customMax + 1e-9; z += 25) g.steps.push(z);
  const want = U.S.zoom;
  g.custom = want != null && g.steps.length > 0;
  g.fits = g.custom && g.steps.includes(want);
  g.scale = g.fits ? want / 100 / dpr : g.maxScale;
  g.lw = Math.round(lcd.w * g.scale * 100) / 100;
  g.lh = Math.round(lcd.h * g.scale * 100) / 100;
  if (desk) {
    g.kh = tiedKh(g, g.scale);
    g.padW = g.kh * 7.6;
    // at Max the body is as tall as the panels (owner, .pbody.fill): when
    // the width is what limits the screen, the keys take the spare height,
    // up to 30% taller than their shape; the rest opens above the keypad
    if (!g.fits) g.kh = Math.min(g.kh * 1.3, Math.max(g.kh, (g.roomH - g.lh) / 7));
    g.padH = 7 * g.kh + 36;
  }
  widenSides(g, g.availW - (g.fits ? 2 * (g.shrinkX - g.padX) : 0) - g.lw);
  return g;
}

// The side keys take the width the screen leaves unused when its height is
// what limits it; the screen keeps its size.
const SIDE_MAX = 56;
function widenSides(g, spare) {
  const extra = Math.max(0, Math.min(Math.floor(spare / 2), SIDE_MAX - g.baseSide));
  g.side = g.baseSide + extra;
  g.tabW = g.baseTabW + extra;
}

// the default custom step: 200% x devicePixelRatio, else the largest that fits
function defaultCustom(g) {
  const want = Math.floor((200 * g.dpr) / 25) * 25;
  return g.steps.includes(want) ? want : g.steps.at(-1) ?? 100;
}

/* ---------------- the phone body ---------------- */

// the band the fullscreen view's ✕ (and recording time) sits in, top right:
// the phone body keeps out of it, under it on a phone, beside it in landscape
const FSX_BAND = 50;
const fsBand = () => (U.layout === "desktop" ? null : U.land ? "right" : "top");

function phoneBody({ fullscreen = false } = {}) {
  const { B } = U;
  const g = bodyGeom();
  if (fullscreen) {
    // the whole window; in landscape the keypad is beside the screen, as on
    // the landscape body, elsewhere under it
    const fs = { ...g };
    const W = evenDown(innerWidth), H = evenDown(innerHeight);
    const band = fsBand();
    if (U.land) {
      fs.availW = W - 2 * g.padX - g.padW - g.gap - 2 * (g.baseSide + 6) - FSX_BAND;
      fs.availH = H - g.padTop - g.padBottom;
    } else {
      fs.availW = W - 2 * g.padX - 2 * (g.baseSide + 6);
      fs.availH = g.desk
        ? tiedMax(g, H - g.padTop - g.padBottom - g.gap - 36, Math.max(0, fs.availW / g.lcd.w)) * g.lcd.h
        : H - g.padTop - g.padBottom - g.gap - g.padH - (band === "top" ? FSX_BAND : 0);
    }
    const max = Math.min(fs.availW / g.lcd.w, fs.availH / g.lcd.h);
    const scale = g.custom && g.fits && g.scale <= max ? g.scale : max;
    g.lw = g.lcd.w * scale;
    g.lh = g.lcd.h * scale;
    if (g.desk) {
      g.kh = tiedKh(g, scale);
      g.padH = 7 * g.kh + 36;
      g.padW = g.kh * 7.6;
    }
    widenSides(g, fs.availW - g.lw);
  }
  U.phoneDrawn = true;
  const model = B.boardLabel(U.s.ranDevice ?? U.s.currentDevice ?? "").replace(/^\S+\s+/, "");
  const lcdLabel = `${model || "Phone"} screen`;
  if (B.canvas.getAttribute("aria-label") !== lcdLabel) {
    B.canvas.setAttribute("role", "img");
    B.canvas.setAttribute("aria-label", lcdLabel);
  }
  const style = {
    "--key-h": g.kh + "px", "--pad-h": g.padH + "px", "--pad-w": g.padW + "px",
    "--tab-w": g.tabW + "px", "--side": g.side + "px", "--lw": g.lw + "px", "--lh": g.lh + "px",
    "--pb-t": g.padTop + "px", "--pb-x": g.padX + "px", "--pb-b": g.padBottom + "px",
    "--pb-sx": g.shrinkX + "px", "--pb-sb": g.shrinkBottom + "px", "--pb-foot": (g.footGap ?? 0) + "px",
  };
  const shrink = g.custom && g.fits;
  const fill = g.desk && !shrink && !fullscreen;
  const framed = g.framed && !shrink && !fullscreen;
  return h("div", { class: ["pbody", shrink ? "shrink" : "", fill ? "fill" : "", framed ? "framed" : "", U.s.paused ? "held" : ""],
    key: "pbody", style, role: "group", "aria-label": "Phone" },
  h("i", { class: "slot", "aria-hidden": "true" }),
  h("div", { class: "srow" },
    raw(B.auxLeft),
    h("div", { class: ["lcdbox", U.s.paused ? "paused" : ""] }, raw(B.lcdWrap)),
    raw(B.auxRight)),
  raw(B.keypad));
}

/* ---------------- network state ---------------- */

// a native run's cell goes out through the host's own network
function host() { return U.s.native ? U.s.hostName : location.host; }

function retryIn(at) {
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

// the run's settings: those it started with
const runSet = () => U.S.run?.set ?? U.S.set;

function netState() {
  const { s, S } = U;
  const set = runSet();
  const run = S.run;
  const g = s.gprs;
  const relay = s.relay;
  const st = { relay: null, number: null };
  if (!set.gsm) return { ...st, kind: "off", sig: { fw: "0345" }, text: "off", label: "Network: off", gprs: { fw: "0095", text: "off", label: "GPRS off" }, number: "–", hideGprsIcon: true };
  // an engine that cannot read the cell (upstream's native qemu): no state to draw
  if (s.netUnknown) return { ...st, kind: "unknown", sig: null, label: "", parts: [], gprs: null, number: "–", hideGprsIcon: true };
  if (set.sim === "none") return { ...st, kind: "nosim", sig: { fw: "0568" }, text: "no SIM", label: "Network: no SIM", gprs: gprsView(null), number: "–" };
  const registered = !!(g && (g.registered || g.gprsAttached));
  const relayOn = !!relay && relay.state !== "off";
  const parts = [];
  let kind, sig, label;
  // the mode the run got: Online where its board lacks the remembered one
  const startup = P.startupFor(set, s.ranDevice ?? s.currentDevice);
  if (startup !== "ONLINE" && !registered) {
    const mode = startup === "OFFLINE" ? "Offline mode" : "Test mode";
    kind = "mode"; sig = { fw: "0589" }; label = `Network: ${mode.toLowerCase()}`;
    parts.push({ text: mode });
  } else if (registered) {
    kind = "registered"; sig = { crop: "sb_signal_full" }; label = "Network: registered, full signal";
  } else if (run?.everRegistered) {
    kind = "nonet"; sig = { fw: "0589" }; label = "Network: no network";
    parts.push({ pic: { fw: "0589" }, text: "no network" });
  } else {
    kind = "searching"; sig = { fw: "0629" }; label = "Network: searching";
    parts.push({ pic: { fw: "0629" }, text: "searching…" });
  }
  if (registered) {
    const reg = { crop: "sb_signal_full", alt: "Registered:" };
    if (relayOn && relay.state === "online") parts.push({ pic: reg, text: host() });
    else parts.push({ pic: reg, text: "emulated" });
  }
  if (relayOn && relay.state === "connecting") {
    parts.push({ pic: { fw: "1728", alt: "Connecting to:" }, text: host() + "…" });
  } else if (relayOn && relay.state === "offline") {
    const n = retryIn(relay.retryAt);
    parts.push({ pic: { fw: "0451", alt: "Not reachable:" }, text: host(), retry: n > 0 ? `retry in ${n} s` : null });
    if (registered) label = "Network: registered, relay not reachable";
  }
  // the number: the relay's, kept while it is down
  let number;
  if (!relayOn) number = "–";
  else number = relay.number || run?.lastNumber || "waiting…";
  return { kind, sig, label, parts, registered, relayOn, relayState: relay?.state, number,
    numberDim: relayOn && relay.state !== "online" && number !== "waiting…" && number !== "–",
    gprs: gprsState() };
}

const gprsState = () => gprsView(U.s.gprs, { retryIn: U.s.gprsRetryIn, lit: U.s.gprsLit, host: host() });

function pic(p, cls) {
  if (!p) return null;
  if (p.fw) return fw(p.fw, { alt: p.alt ?? "", cls });
  return crop(p.crop, { alt: p.alt ?? "", cls });
}

// A value of parts, "local, [0451] host, retry in 6 s": it wraps
// between parts, and between a picture and its text, so a host too wide to
// sit beside the label leaves its picture on the label's line (owner); a
// host name never breaks, and ", retry in N s" takes a line of its own when
// it doesn't fit
function netValue(parts) {
  const out = [];
  parts.forEach((p, i) => {
    const comma = i < parts.length - 1 ? "," : "";
    if (i) out.push(" ");
    if (p.pic) out.push(pic(p.pic, "ki"));
    out.push(h("span", { class: "nw" }, p.text + (p.retry ? "," : comma)));
    if (p.retry) out.push(" ", h("span", { class: "nw nobr" }, p.retry + comma));
  });
  return out;
}

// what the run remembers of the network (net events): whether the phone
// ever registered (no network vs searching), and the relay's last number
export function onNet() {
  const run = U.S.run;
  if (!run) return;
  const { gprs: g, relay } = U.B.s;
  if (g && (g.registered || g.gprsAttached)) run.everRegistered = true;
  if (relay?.number) run.lastNumber = relay.number;
}

// the Network label and box, or nothing when the run's network state is unknown
function networkSection() {
  const n = netState();
  if (n.kind === "unknown") return null;
  return [lab("Network:"), networkBox(n)];
}

function networkBox(n) {
  const { s } = U;
  const rows = [];
  if (n.kind === "off") {
    rows.push(["Network", [pic({ fw: "0345" }, "ki"), h("span", { class: "nw" }, "off")]]);
    rows.push(["GPRS", [pic({ fw: "0095" }, "ki"), h("span", { class: "nw" }, "off")]]);
  } else if (n.kind === "nosim") {
    rows.push(["Network", [pic({ fw: "0568" }, "ki"), h("span", { class: "nw" }, "no SIM")]]);
    rows.push(["GPRS", gprsValue(n.gprs)]);
  } else {
    rows.push(["Network", netValue(n.parts)]);
    rows.push(["GPRS", gprsValue(n.gprs)]);
    const g = s.gprs;
    if (g && (n.gprs.data || g.gprsAttached)) {
      rows.push(["Data", h("span", { class: "nobr" },
        h("span", { role: "img", "aria-label": "sent" }, icon("px9-data-up")), " " + fmtData(g.bytes?.out ?? 0) + " ",
        h("span", { role: "img", "aria-label": "received" }, icon("px9-data-down")), " " + fmtData(g.bytes?.in ?? 0))]);
    }
  }
  // full strength here with the relay down; only the status bars dim it
  rows.push(["Phone number", n.number]);
  return infoBox(rows);
}

function gprsValue(gp) {
  return [h("span", { class: "nobr" },
    gp.fw ? fw(gp.fw, { alt: gp.alt ?? "", cls: "ki" }) : crop(gp.crop, { alt: gp.alt ?? "", cls: ["ki", gp.dim ? "dim" : ""] }),
    h("span", { class: "nw" }, gp.text + (gp.retry ? "," : ""))),
  gp.retry ? [" ", h("span", { class: "nw nobr" }, gp.retry)] : null];
}

/* ---------------- run time and titles ---------------- */

export function tickRun() {
  const { S, B } = U;
  const run = S.run;
  if (!run?.firstFrame || run.v0 == null) return;
  const v = B.vclock();
  if (v != null) run.secs = Math.max(0, Math.floor((v - run.v0) / 1e9));
  watchStall();
  watchStopping();
  watchBlank();
  closeCardFailed();
}

const runTime = () => fmtRun(U.S.run?.secs ?? 0);
// the bars' run time: "Paused 3:12" while paused, the time alone otherwise
const barTime = () => U.s?.paused ? `Paused ${runTime()}` : runTime();
const barLabel = () => `${U.s?.paused ? "Paused" : "Run time"}, ${spokenRun(U.S.run?.secs ?? 0)}`;

// "Running 3:12" ("Paused 3:12"), or "Booting" before the first frame
export function runTitle({ slow = true } = {}) {
  const run = U.S.run;
  if (!run?.firstFrame) return "Booting";
  if (U.s?.paused) return `Paused ${runTime()}`;
  return `Running ${runTime()}${slow && U.s?.slow ? " · slow" : ""}`;
}
// a popup's, read at each draw: no "· slow", for which a popup's title bar
// on a phone has no room
export const popTitle = () => runTitle({ slow: false });
const runLabel = () => U.S.run?.firstFrame ? `${U.s?.paused ? "Paused" : "Running"}, ${spokenRun(U.S.run.secs ?? 0)}` : "Booting";

/* ---------------- Stop, Stopping, Phone not responding ---------------- */

function askStop() {
  const { S } = U;
  if (!S.run) return;
  if (!S.run.firstFrame) { U.stopPressed(); return; }
  if (S.run.stopAt) return;
  U.popup({
    id: "ask-stop", kind: "q", title: popTitle, titleLabel: runLabel, run: true,
    text: "Stop the phone?", small: "You can still download the flash after it stops.",
    buttons: "stop-cancel", onStop: () => doStop(),
  });
}

function doStop() {
  const { S, s, B } = U;
  if (!S.run) return;
  S.run.userStop = true;
  S.run.stopAt = performance.now();
  if (s.stalled) { S.run.forceFrom = "stall"; B.forceStop(); return; }
  B.stop();
  U.invalidate();
}

function watchStopping() {
  const { S } = U;
  const run = S.run;
  if (!run?.stopAt || !U.B.s.running) return;
  const now = performance.now();
  if (now - run.stopAt < STOPPING_AFTER || now < (run.stoppingWaitUntil ?? 0)) return;
  if (S.popups.some((p) => p.id === "stopping")) return;
  U.popup({
    id: "stopping", kind: "bang", title: popTitle, titleLabel: runLabel, run: true,
    text: "The phone is still stopping.",
    small: () => `It has been trying to stop for ${Math.round((performance.now() - run.stopAt) / 1000)} s.`,
    buttons: "force-wait",
    onForce: () => { run.forceFrom = "stopping"; U.B.forceStop(); },
    onWait: () => { run.stoppingWaitUntil = performance.now() + STOPPING_AFTER; },
  });
}

function watchStall() {
  const { S, s } = U;
  const run = S.run;
  const open = S.popups.find((p) => p.id === "stall");
  if (!s.stalled || run?.stopAt) {
    if (open) U.closePopup(open);
    return;
  }
  if (open) return;
  if (performance.now() < (run.stallWaitUntil ?? 0)) return;
  // from the draw's snapshot, one read: no stall time is no count since page load
  const since = () => {
    const t = U.s.stallSince;
    return t != null ? Math.round((performance.now() - t) / 1000) : 15;
  };
  U.popup({
    id: "stall", kind: "bang", title: popTitle, titleLabel: runLabel, run: true,
    text: "The phone isn't responding.",
    small: () => {
      const n = since();
      run.stallSecs = n;
      const why = U.s.fatalMsg ? " " + fontSafe(U.s.fatalMsg, true) : "";
      return `It has done nothing for ${n} s.${why}`;
    },
    buttons: "force-wait",
    onForce: () => { run.forceFrom = "stall"; run.stallSecs = since(); U.B.forceStop(); },
    onWait: () => { run.stallWaitUntil = performance.now() + STALL_POPUP_AFTER; },
  });
}

// A run whose screen has stayed blank for 20 s of its own time (app.js
// blankHint): a file that is not this phone's firmware runs on, its clock
// going, and the stall check never sees it. Said once a run, and it runs on.
function watchBlank() {
  const run = U.S.run;
  const open = U.S.popups.find((p) => p.id === "blank");
  if (open && !U.s.blankScreen) U.closePopup(open);
  if (!run || run.blankShown || run.stopAt || !U.s.blankScreen) return;
  run.blankShown = true;
  U.popup({ id: "blank", kind: "i", title: popTitle, titleLabel: runLabel, run: true,
    text: "The screen is still blank.",
    small: "In 20 s of running it has drawn nothing: the file may not be firmware for this phone. It keeps running." });
}

// the stall popup also guards Booting
export function watchBooting() {
  const run = U.S.run;
  if (!run || run.firstFrame || !U.B.s.running) return;
  watchStall();
  watchStopping();
  watchBlank();
}

/* ---------------- recording, fullscreen ---------------- */

function toggleRecord() {
  const { S, B, s } = U;
  // Stop recording on the recording bar (or the fullscreen view) goes with
  // the bar: the focus moves to ⌄ in the restored status bar (or the view's ✕)
  const a = document.activeElement;
  if (s.recording && a?.closest?.(".recbar")) S.focusAfter = '[data-test="open-controls"]';
  else if (s.recording && a?.closest?.(".fsx")) S.focusAfter = 'button[aria-label="Leave fullscreen"]';
  B.record();
}
// the recording's own length: it holds while the phone is paused
const recSecs = () => Math.floor((U.B.recMs() ?? 0) / 1000);
const recTime = () => fmtRun(recSecs());

const fsApi = () => !!document.documentElement.requestFullscreen;
function enterFullscreen() {
  U.S.fullscreen = true;
  // the view replaces the screen it was opened from, Fullscreen button and
  // all: its way back is found again (focusRef)
  U.S.fsReturn = U.focusRef();
  document.documentElement.requestFullscreen?.().catch(() => {});
  U.invalidate();
}
export function leaveFullscreen() {
  U.S.fullscreen = false;
  U.S.focusAfter = U.S.fsReturn;
  U.S.fsReturn = null;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  U.invalidate();
}
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && U.S?.fullscreen) { U.S.fullscreen = false; U.invalidate(); }
});

/* ---------------- sections shared by the controls and the panels ---------------- */

function stopBtn() {
  const { s } = U;
  const stopping = !!U.S.run?.stopAt;
  const stop = greenBtn({ text: stopping ? "Stopping…" : "Stop", disabled: stopping, test: "stop",
    iconEl: stopping ? null : h("i", { class: "stq" }), onClick: askStop });
  if (!s.pauseSupported) return stop;
  // Pause beside Stop where the engine can hold the guest
  return h("div", { class: "gb2" },
    greenBtn({ text: s.paused ? "Resume" : "Pause", disabled: stopping || !U.S.run?.firstFrame, test: "pause",
      iconEl: icon(s.paused ? "px12-play" : "px12-pause", "p12"), onClick: () => {
        const resume = s.paused;
        U.B.setPaused(!s.paused);
        // Resume from the phone-sized menu is a way back to the phone
        if (resume && U.S.layers.at(-1)?.id === "controls") U.back();
      } }),
    stop);
}

function iconRow() {
  const { s } = U;
  return h("div", { class: "icr" },
    iconBtn({ name: "px12-cam", label: "Screenshot", test: "screenshot", onClick: () => U.B.screenshot() }),
    s.recSupported ? (s.recording
      ? iconBtn({ label: "Stop recording", cls: "rec", test: "record", onClick: toggleRecord,
        children: [h("i", { class: "stq" }), h("span", null, recTime())] })
      : iconBtn({ name: "px12-rec", label: "Record video", test: "record", onClick: toggleRecord })) : null,
    fsApi() ? iconBtn({ name: "px12-full", label: "Fullscreen", onClick: enterFullscreen }) : null);
}

function soundValue() {
  const { s } = U;
  if (s.soundOn && s.audioState === "suspended") return "Tap to start";
  return s.soundOn ? "On" : "Off";
}

function audioSection() {
  const { s, B, S } = U;
  if (!s.soundSupported && !s.micSupported) return null;
  return [
    lab("Audio:"),
    s.soundSupported ? row({ kind: "check", on: s.soundOn, label: "Sound", test: "sound", value: soundValue(),
      onClick: () => { if (s.soundOn && s.audioState === "suspended") B.wakeAudio(); else B.setSound(!s.soundOn); } }) : null,
    s.micSupported ? row({ kind: "check", on: s.micOn || !!s.micPending, label: "Mic", test: "mic", value: s.micOn ? "On" : "Off",
      onClick: async () => {
        if (s.micOn) { B.micStop(); S.set.mic = false; saveSettings(S.set); }
        else { S.set.mic = true; saveSettings(S.set); const err = await B.micStart(); if (err) U.micRefused(err); }
        U.invalidate();
      } }) : null,
  ];
}

// the relay's Online now and Show my number:
// shown only where the relay is offered and the phone can have a number
function onlineSection() {
  const { s, S } = U;
  if (!s.relayAvail || !s.relay) return null;
  if (!netState().relayOn) return null;
  const set = S.set;
  const relay = s.relay;
  const list = relay?.online;
  let box;
  if (relay?.state === "connecting" && !list) box = h("p", { class: "nums note" }, `Connecting to ${host()}…`);
  else if (relay?.state === "offline") box = h("p", { class: "nums note" }, "The relay is not reachable; retrying.");
  else if (!list) box = null;
  else if (!list.numbers.length) {
    box = h("p", { class: "nums note" }, list.others ? "Nobody else shows their number." : "Nobody else is online. Open this page in another tab for a second phone to call.");
  } else {
    const entries = [...list.numbers].sort((a, b) => String(a.number).localeCompare(String(b.number), "en", { numeric: true }))
      .map((e) => e.nick ? `${e.number} (${fontSafe(e.nick)})` : String(e.number));
    box = onlineBox(entries);
  }
  return [
    lab(list ? `Online now · ${list.numbers.length}:` : "Online now:"),
    box,
    row({ kind: "check", on: set.showNum, label: "Show my number", test: "show-number",
      onClick: () => { set.showNum = !set.showNum; saveSettings(set); sendPresence(); U.invalidate(); } }),
    lab("Nickname (optional):"),
    field({ id: "ui-nick-run", value: set.nick, placeholder: "Shown with your number", aria: "Nickname (optional)",
      disabled: !set.showNum,
      filter: nickFilter,
      onInput: (v) => { set.nick = v; saveSettings(set); },
      onCommit: () => sendPresence() }),
  ];
}

function sendPresence() {
  U.pushSettings();
  U.B.s.relay?.setPresence({ show: U.S.set.showNum, nick: U.S.set.nick });
}

// at most two lines of whole entries, then ", …" and Show more
function onlineBox(entries) {
  const S = U.S;
  const open = S.onlineOpen;
  const id = "ui-online";
  // each entry unbroken with its comma; the space after it, outside, is
  // where a line may break
  const box = h("p", { class: "nums", id, ref: (el) => (open ? showAll(el, entries) : fitTwoLines(el, entries)) },
    entries.flatMap((e, i) => [h("span", { class: "n" }, e + (i < entries.length - 1 ? "," : "")), i < entries.length - 1 ? " " : null]));
  const more = S.onlineCut || open;
  return [box, more ? h("div", { class: "showmore" },
    h("button", { class: "gbs", type: "button", onClick: () => { S.onlineOpen = !open; U.invalidate(); } }, open ? "Show less" : "Show more")) : null];
}

// every entry back as drawn; one wider than the box may break inside after all
function showAll(el, entries) {
  const spans = [...el.querySelectorAll(".n")];
  spans.forEach((sp, i) => { sp.hidden = false; sp.textContent = entries[i] + (i < entries.length - 1 ? "," : ""); });
  const w = el.clientWidth;
  for (const sp of spans) sp.classList.toggle("wide", sp.getBoundingClientRect().width > w);
  return spans;
}

function fitTwoLines(el, entries) {
  requestAnimationFrame(() => {
    const spans = showAll(el, entries);
    const line = parseFloat(getComputedStyle(el).lineHeight) || 32;
    const top = el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop);
    let cut = -1;
    for (let i = 0; i < spans.length; i++) {
      const r = spans[i].getBoundingClientRect();
      if (r.bottom - top > 2 * line + 1) { cut = i; break; }
    }
    const was = !!U.S.onlineCut;
    U.S.onlineCut = cut >= 0;
    if (cut >= 0) {
      for (let i = cut; i < spans.length; i++) spans[i].hidden = true;
      let k = cut - 1;
      spans[k].textContent = entries[k] + ", …";
      while (k > 0 && spans[k].getBoundingClientRect().bottom - top > 2 * line + 1) {
        spans[k].hidden = true;
        k--;
        spans[k].textContent = entries[k] + ", …";
      }
    }
    if (was !== U.S.onlineCut) U.invalidate();
  });
}

function cardName() {
  const { s } = U;
  return s.cardDir ?? s.cardImage?.name ?? "";
}

// a sync failed and nothing has made up for it yet: a read failure lasts
// until a whole refresh succeeds, a save failure until a save does
function cardFailed() {
  return !!U.s.cardStep;
}

function cardRetrySecs() {
  const at = U.s.cardRetryAt;
  return Math.max(0, Math.ceil((at - performance.now()) / 1000));
}

// "Card: reading… 9 s, waiting for the phone to check its card."
function cardStatusText() {
  const { s } = U;
  if (s.cardState < 0) return "Card: reading…";
  let t = "Card: " + U.B.cardStates[s.cardState];
  if (s.cardState === 2 || s.cardState === 3) {
    t += `… ${Math.round((performance.now() - U.B.cardStateSince()) / 1000)} s, waiting for the phone to check its card.`;
  }
  return t;
}
const cardStatusLine = () => U.s.cardBusy && U.s.cardState >= 0 ? txt(cardStatusText()) : null;

function cardSection({ desk } = {}) {
  const { s } = U;
  if (!s.cardRun) return [lab("Memory card:"), infoBox([["Card", "None"]])];
  const rows = [[s.cardDir ? "Folder" : "Image file", P.fname(s.cardDir ?? s.cardImage?.name ?? "")]];
  const readOnly = s.cardDir && s.cardReadOnly;
  if (readOnly) rows.push(["Mode", "Read-only"]);
  // while a retry runs, the box shows the sync under way, as for any sync
  // shown once the failure popup is closed (106/107 draw the panel idle);
  // after the last full retry it has no countdown: the save-only retry
  // goes on unshown
  const lastTry = s.cardStep === "read" && !s.cardManual;
  if (cardFailed() && !s.cardBusy && !U.S.popups.some((p) => p.id === "card-failed")) {
    rows.push(["Sync", s.cardRetryAt > 0 && !lastTry ? `failed, retry in ${cardRetrySecs()} s` : "failed", "warn"]);
  }
  return [
    lab("Memory card:"),
    infoBox(rows),
    desk ? cardStatusLine() : null,
    s.cardDir && s.cardLive ? refreshBtn() : null,
    readOnly ? txt("Phone writes stay on the card, not in the folder.")
      : s.cardDir && !s.cardLive ? txt("Phone writes reach the folder when the phone stops.") : null,
  ];
}

// off while paused: the phone has to let go of its card and read it again
function refreshBtn() {
  const { s } = U;
  return greenBtn({ text: "Refresh contents", test: "refresh-card", iconEl: crop("sync", { cls: "bi" }),
    disabled: !!s.cardBusy || U.S.cardSyncing || !!s.paused, onClick: askRefresh });
}

// a read-only folder's refresh drops what the phone wrote: asked first,
// unless the phone wrote nothing
function askRefresh() {
  const { s, B } = U;
  if (!s.cardReadOnly || !B.cardChanged()) { refreshCard(); return; }
  U.popup({ id: "ask-refresh", kind: "q", pic: "1203", title: "Memory card", run: true,
    text: "Refresh the card?", small: "The folder is read-only, so the phone's changes on the card will be lost. To keep them, save the card image first.",
    buttons: "refresh-cancel", onRefresh: refreshCard });
}

async function refreshCard() {
  const { S, B } = U;
  S.cardSyncing = true;
  const name = cardName();
  const pop = {
    id: "card-sync", kind: "i", pic: "1203", title: "Memory card", run: true, buttons: "back", cls: "csync",
    // 041/106: the folder and the sync picture on green, the state below
    body: () => [
      h("div", { class: "csp" }, h("p", null, P.fname(name)), h("img", { src: cropSrc("xch"), width: 240, height: 102, alt: "" })),
      h("div", { class: "csl" }, h("p", null, "Syncing card"), h("p", { class: "txt" }, cardStatusText())),
    ],
  };
  U.popup(pop);
  const run = S.run;
  const err = await B.syncCard();
  S.cardSyncing = false;
  if (S.popups.includes(pop)) U.closePopup(pop);
  if (S.run !== run || !run) return;   // the run ended under it
  // app.js retries a failed refresh on its schedule; the
  // popup counts down to the next try and follows what the last one did
  if (err) U.popup({ id: "card-failed", kind: "x", pic: "1203", title: "Memory card", run: true, text: "Card sync failed", small: cardFailText });
  U.invalidate();
}

// 042: where the last try stopped, and when the next comes. "Press Refresh
// contents" once the last retry has failed, not while it runs.
function cardFailText() {
  const s = U.s;
  const n = cardRetrySecs();
  const when = s.cardBusy || n <= 0 ? "Trying again now." : `Trying again in ${n} s.`;
  if (s.cardStep === "read") {
    return s.cardManual > 0 || s.cardBusy ? `The folder's new files didn't reach the phone. ${when}`
      : "The folder's new files didn't reach the phone. Press Refresh contents to try again.";
  }
  return `The phone's changes stay on the card. ${when}`;
}

// a sync that succeeded closes the failure popup
function closeCardFailed() {
  const pop = U.S.popups.find((p) => p.id === "card-failed");
  if (pop && !U.s.cardStep) U.closePopup(pop);
}

function zoomValue() {
  return U.S.zoom == null ? "Max" : `${U.S.zoom}%`;
}

function zoomSection({ desk } = {}) {
  const { S } = U;
  const g = bodyGeom();
  const custom = S.zoom != null;
  const noCustom = g.steps.length === 0;
  const cur = custom ? S.zoom : lastCustom() ?? defaultCustom(g);
  return [
    lab("Screen:"),
    row({ kind: "radio", on: !custom || noCustom, label: "Max size possible", value: `${g.maxPct}%`,
      onClick: () => saveZoom(null) }),
    row({ kind: "radio", on: custom && !noCustom, label: "Custom zoom", disabled: noCustom,
      onClick: () => saveZoom(cur) }),
    U.dropdown({ id: "zoom", label: "Custom zoom", value: cur, disabled: !custom || noCustom,
      options: (g.steps.includes(cur) ? g.steps : [...g.steps, cur].sort((a, b) => a - b)).map((z) => ({ v: z, t: `${z}%` })),
      onPick: (v) => saveZoom(v) }),
  ];
}

// The run's downloads (057 Export, Phone stopped): Flash, an LG phone's EFA
// sidecar, the memory card; captions: their second lines
function exportButtons({ captions = true, device = U.s.ranDevice } = {}) {
  const { B } = U;
  const cardSize = B.cardSize();
  return [
    greenBtn({ text: sized("Flash", fmtSize(B.flashSize())), test: "save-flash", line2: captions ? ".bin file with phone writes" : null,
      onClick: () => U.B.saveFlash() }),
    (device ?? "").startsWith("lg-") ? greenBtn({ text: "EFA sidecar", test: "save-efa", line2: captions ? ".cfi-efa, LG's EEPROM" : null,
      onClick: saveEfa }) : null,
    cardSize ? greenBtn({ text: sized("Memory card", fmtSize(cardSize)), test: "save-card", line2: captions ? ".img file with phone writes" : null,
      onClick: () => B.saveCard() }) : null,
  ];
}

function saveEfa() {
  if (!U.B.hasEfa()) {
    U.popup({ kind: "i", text: "The firmware has not written an EFA block yet." });
    return;
  }
  U.B.saveEfa();
}
export { exportButtons };

// the log's lines since Start, card lines among them (app.js counts them as
// they arrive)
const serialLines = () => U.s.serialLines ?? 0;
const linesText = (n = serialLines()) => `${n} ${n === 1 ? "line" : "lines"}`;
export { linesText };

function diagSection({ desk } = {}) {
  const { s, B } = U;
  return [
    desk ? lab("Diagnostics:") : lab("On screen:"),
    row({ kind: "check", on: s.hudOn, label: "Performance HUD", line2: desk ? null : "Guest speed metrics",
      onClick: () => B.setHud(!s.hudOn) }),
    desk ? null : lab("Report:"),
    copyDiagBtn({ line2: desk ? null : "Last 60 s, as JSON" }),
    row({ label: "Serial log", test: "serial-log", value: linesText(), chev: true, onClick: () => U.open("serial") }),
  ];
}

/* ---------------- serial log ---------------- */

// The log view, built only while it shows. The lines already drawn stay:
// each draw adds what came since, and only the line the guest is still
// printing is drawn again. A log whose start changed (its tail cut, a new
// run) is drawn afresh.
const TS = /^(\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]?)(\s.*)?$/;
const slog = { pre: null, text: "", tail: null };

function appendLines(pre, text) {
  const frag = document.createDocumentFragment();
  for (const l of text.split(/(?<=\n)/)) {
    const m = TS.exec(l.replace(/\n$/, ""));
    if (!m) { frag.append(l); continue; }
    const ts = document.createElement("span");
    ts.className = "ts";
    ts.textContent = m[1];
    frag.append(ts, (m[2] ?? "") + (l.endsWith("\n") ? "\n" : ""));
  }
  pre.append(frag);
}

function serialBody() {
  const { s, B } = U;
  const pre = slog.pre ??= document.createElement("pre");
  pre.className = s.serWrap ? "slog" : "slog nowrap";
  const text = B.serialView();
  // an empty pre is a blank screen that looks broken
  if (!text) {
    pre.textContent = "";
    slog.text = "";
    slog.tail = null;
    return txt(s.running ? "Nothing yet: the phone hasn't written to its serial port." : "The phone wrote nothing to its serial port.");
  }
  const done = text.lastIndexOf("\n") + 1;
  const grew = text.length !== slog.text.length + (slog.tail?.data.length ?? 0);
  if (!text.startsWith(slog.text)) {
    pre.textContent = "";
    slog.text = "";
    slog.tail = null;
  }
  if (done > slog.text.length) {
    slog.tail?.remove();
    slog.tail = null;
    appendLines(pre, text.slice(slog.text.length, done));
    slog.text = text.slice(0, done);
  }
  const rest = text.slice(done);
  if (rest !== (slog.tail?.data ?? "")) {
    if (!slog.tail) pre.append(slog.tail = document.createTextNode(""));
    slog.tail.data = rest;
  }
  if (grew && s.serTail) requestAnimationFrame(() => { const sb = pre.closest(".sb"); if (sb) sb.scrollTop = 1e9; });
  return raw(pre);
}

function serialMenu() {
  const { s, B, S } = U;
  const empty = !B.serialView();
  const item = (text, on, fn, disabled) => row({ kind: on == null ? null : "check", on, label: text, attrs: { role: "menuitem" }, onClick: fn, disabled });
  return [
    // "Copied", or "Clipboard blocked" when the browser refuses, for 1.2 s,
    // then the menu closes, if it is still this one
    item(S.serialCopied === "ok" ? "Copied" : S.serialCopied === "blocked" ? "Clipboard blocked" : "Copy", null, async () => {
      try { await navigator.clipboard.writeText(B.serialAll()); S.serialCopied = "ok"; } catch { S.serialCopied = "blocked"; }
      U.invalidate();
      const menu = S.menu;
      clearTimeout(S.serialCopiedTimer);
      S.serialCopiedTimer = setTimeout(() => {
        S.serialCopied = null;
        if (S.menu === menu) U.closeMenu();
        U.invalidate();
      }, 1200);
    }, empty),
    item("Download", null, () => { S.menu = null; B.serialDownload(); U.invalidate(); }, empty),
    item("Wrap lines", s.serWrap, () => { S.menu = null; B.setSerial("wrap", !s.serWrap); U.invalidate(); }),
    item("Follow", s.serTail, () => { S.menu = null; B.setSerial("tail", !s.serTail); U.invalidate(); }),
  ];
}

/* ---------------- screens while running ---------------- */

export function screenDef(layer) {
  const desk = U.layout === "desktop";
  const back1 = { text: "Back", nav: "back", onClick: () => U.back() };
  switch (layer.id) {
    case "controls":
      return { pic: "0061", title: runTitle(), titleLabel: runLabel(), kind: "full", right: back1, body: controlsBody(),
        closeLabel: "Close the controls" };
    case "zoom":
      return { pic: "0310", title: "Screen zoom", kind: "full", right: back1, body: zoomSection() };
    case "export": {
      const s = U.s;
      return { pic: "1215", title: "Export", kind: "full", right: back1, body: [
        lab(hostWords(s).saveTo),
        exportButtons(),
        s.cardDir && s.cardRun ? [lab("Memory card folder:"), refreshBtn(), cardStatusLine()] : null,
      ] };
    }
    case "diag":
      return { pic: "1546", title: "Diagnostics", kind: "full", right: back1, body: diagSection() };
    case "serial": {
      const n = serialLines();
      return { pic: "0065", title: desk ? `Serial log · ${linesText(n)}` : "Serial log", kind: desk ? "wide" : "full",
        bodyCls: "slogsb", body: serialBody(), menu: serialMenu,
        left: { text: "Options", test: "options", onClick: () => U.menu({ id: "serial" }) }, right: back1 };
    }
    default: return null;
  }
}

function setupRows() {
  const { s, B } = U;
  const acc = B.accessory();
  const kbdName = P.kbdValue(s);
  return [
    lab("Setup:"),
    row({ label: "Screen zoom", value: zoomValue(), chev: true, onClick: () => U.open("zoom") }),
    row({ label: "Keyboard", value: kbdName, chev: true, onClick: () => U.open("kbd") }),
    acc?.names?.length && B.canPlug() ? row({ label: "Accessory", value: acc.names.includes(acc.plugged) ? B.accessoryLabel(acc.plugged) : "None",
      chev: true, onClick: () => U.open("acc") }) : null,
    row({ label: "Export", chev: true, onClick: () => U.open("export") }),
    row({ label: "Diagnostics", value: s.hudOn ? "HUD on" : "HUD off", chev: true, onClick: () => U.open("diag") }),
    row({ label: "Help", chev: true, onClick: () => U.open("help") }),
  ];
}

function controlsBody() {
  return [
    stopBtn(),
    iconRow(),
    networkSection(),
    onlineSection(),
    audioSection(),
    cardSection(),
    setupRows(),
  ];
}

/* ---------------- the views ---------------- */

function statusIcons() {
  const { s } = U;
  const dev = s.ranDevice;
  const card = s.cardRun && (!dev || U.B.boardHasSdSlot(dev));
  const name = s.cardDir ?? s.cardImage?.name ?? "";
  const ic = (cls, label, name) => h("span", { class: cls, role: "img", "aria-label": label }, icon(name));
  return h("span", { class: "ics" },
    s.micSupported ? ic(s.micOn ? "" : "off", s.micOn ? "Mic on" : "Mic off", s.micOn ? "px9-mic" : "px9-micoff") : null,
    s.soundSupported ? ic(s.soundOn ? "" : "off", s.soundOn ? "Sound on" : "Sound off", s.soundOn ? "px9-spk" : "px9-spkoff") : null,
    card ? ic(cardFailed() ? "amber" : "", `Memory card: ${name}${cardFailed() ? ", sync failed" : ""}`, "px9-card") : null);
}

function sigPic(n) {
  if (!n.sig) return null;
  return n.sig.fw ? fw(n.sig.fw, { cls: "sig" }) : crop(n.sig.crop, { cls: "sig" });
}

function gprsSlot(n) {
  if (n.hideGprsIcon) return h("span", { class: "gslot" });
  const gp = n.gprs;
  const ic = gp.icon ?? (gp.fw ? { fw: gp.fw } : { crop: gp.crop });
  return h("span", { class: "gslot", "aria-label": gp.label, role: "img" },
    ic.fw ? fw(ic.fw) : crop(ic.crop, { cls: gp.dim || gp.none ? "dim" : "" }));
}

// The bar's three zones: the left group starts at
// the left edge, the right group ends at the right edge, and the middle is
// centred on the bar. Each side zone also holds the other side's group,
// hidden, so the two are as wide as the wider one needs and the middle
// stays centred whatever either side shows. side(ghost) builds a group.
function zones(left, mid, right) {
  const ghost = (kids) => h("span", { class: "zg", "aria-hidden": "true" }, kids);
  return [
    h("span", { class: "zs zl" }, h("span", { class: "zc" }, left(false)), ghost(right(true))),
    h("span", { class: "zm" }, mid),
    h("span", { class: "zs zr" }, ghost(left(true)), h("span", { class: "zc" }, right(false))),
  ];
}

function statusBar() {
  const { s, S } = U;
  const n = netState();
  const open = () => U.open("controls");
  // paused, the recording holds with the phone and the bar says Paused
  if (s.recording && !s.paused) {
    return h("div", { class: "stbar recbar", key: "stbar", onClick: open },
      h("i", { class: "rsq", "aria-hidden": "true" }),
      h("b", { class: "rt", "aria-label": `Recording, ${spokenRun(recSecs())}` }, recTime()),
      h("span", { class: "grow" }),
      h("button", { class: "wbtn", type: "button", onClick: (e) => { e.stopPropagation(); toggleRecord(); } }, "Stop recording"),
      h("button", { class: "open", type: "button", "aria-label": "Open the controls", "data-test": "open-controls", onClick: (e) => { e.stopPropagation(); open(); } }, icon("px9-chevd")));
  }
  const left = barLeft(n, "stbar");
  const right = (ghost) => [
    ghost ? h("span", { class: "ics" }, statusIcons().children) : statusIcons(),
    ghost ? h("span", { class: "open" })
      : h("button", { class: "open", type: "button", "aria-label": "Open the controls", "data-test": "open-controls", onClick: (e) => { e.stopPropagation(); open(); } }, icon("px9-chevd"))];
  // centred on the bar where it fits there whole, else in the room between
  // the two groups (afterDraw)
  return h("div", { class: ["stbar", S.barFree?.stbar ? "zfree" : ""], key: "stbar", onClick: open },
    zones(left, h("b", { class: "rt", "aria-label": barLabel() }, barTime()), right));
}

// Both bars' left group: the signal, the number, the GPRS picture. Notes
// what the bars' widths depend on, for afterDraw.
function barLeft(n, bar) {
  const { s, S } = U;
  const showNum = n.number && n.number !== "–" && n.number !== "waiting…";
  S.barIn ??= {};
  S.barIn[bar] = [n.sig?.fw ?? n.sig?.crop ?? "", showNum ? n.number : "", !!(s.cardRun), s.micSupported, s.micOn, s.soundSupported, s.soundOn, S.run?.name ?? "", n.hideGprsIcon, !!s.paused].join("|");
  // The top bar of a run with no network to show (the desktop app) has
  // nothing on the left: no room kept for a GPRS picture, and no separator
  // beside the empty space (topBar)
  if (bar === "topbar" && !n.sig && !showNum && n.hideGprsIcon) return null;
  return (ghost) => [
    n.sig ? h("span", { role: ghost ? null : "img", "aria-label": ghost ? null : n.label, class: "sigp" }, sigPic(n)) : null,
    showNum ? h("b", { class: ["num", n.numberDim ? "dim" : ""] }, n.number) : null,
    gprsSlot(n)];
}

function topBar(width) {
  const { S } = U;
  const n = netState();
  const left = barLeft(n, "topbar");
  const right = (ghost) => ghost ? h("span", { class: "ics" }, statusIcons().children) : statusIcons();
  return h("div", { class: ["topbar", S.barFree?.topbar ? "zfree" : ""], key: "topbar", style: { width: 2 * Math.round(width / 2) + "px" } },
    zones(left ?? (() => []), [
      left ? h("i", { class: "sep" }) : null,
      h("b", { class: "rt", "aria-label": barLabel() }, barTime()),
      h("span", { class: "fw" }, fontSafe(S.run?.name ?? "", true)),
      h("i", { class: "sep" })], right));
}

function runPanel() {
  return screen({ pic: "0061", title: runTitle(), titleLabel: runLabel(), id: "ui-runpanel", key: "runpanel",
    body: [stopBtn(), iconRow(), networkSection(), onlineSection(), audioSection(), cardSection({ desk: true })] });
}

function setupPanel() {
  return screen({ pic: "1530", title: "Setup", id: "ui-setup", key: "setuppanel",
    body: [
      zoomSection({ desk: true }),
      P.kbdSections(),
      P.accSections({ desk: true }),
      lab("Export:"),
      exportButtons({ captions: false }),
      diagSection({ desk: true }),
      lab("Help:"),
      row({ label: "Help", chev: true, onClick: () => U.open("help") }),
    ] });
}

export function runningView() {
  const { S } = U;
  const desk = U.layout === "desktop";
  U.tickFor("sec");   // the run time
  if (S.fullscreen) {
    const band = fsBand();
    return h("div", { class: "fsview", key: "fs",
      style: { "padding-top": band === "top" ? FSX_BAND + "px" : null, "padding-right": band === "right" ? FSX_BAND + "px" : null } },
      phoneBody({ fullscreen: true }),
      h("div", { class: "fsx" },
        U.s.recording ? h("button", { class: "rect", type: "button", "aria-label": "Stop recording", onClick: toggleRecord },
          h("i", { class: "rsq" }), recTime()) : null,
        h("button", { class: "xbtn", type: "button", "aria-label": "Leave fullscreen", onClick: leaveFullscreen }, icon("px9-close"))));
  }
  if (desk) {
    const body = phoneBody();
    const g = bodyGeom();
    const bodyW = 2 * g.padX + 2 * g.side + 2 * 6 + g.lw;
    return h("div", { class: "runv", key: "run" },
      topBar(U.S.deskBodyW ?? bodyW),
      h("div", { class: "panel left", key: "pl" }, runPanel()),
      h("div", { class: "deskbody", key: "db" }, body),
      h("div", { class: "panel right", key: "pr" }, setupPanel()),
      S.layers.map((l, i) => U.layerView(l, i)));
  }
  return h("div", { class: "runv page", key: "run" },
    statusBar(),
    phoneBody(),
    S.layers.map((l, i) => U.layerView(l, i)));
}

// The bars' middle: centred on the bar when it
// fits there whole (the run time at its widest, "00h00", and the firmware
// name uncut) beside the wider side group, else centred in the room between
// the groups, where only then is the name cut. Measured from what is shown,
// never from the time, so nothing moves as it passes.
function barFree(bar) {
  const width = (el) => {
    const kids = [...(el?.children ?? [])].filter((k) => k.getClientRects().length);
    if (!kids.length) return 0;
    return kids.at(-1).getBoundingClientRect().right - kids[0].getBoundingClientRect().left
      + parseFloat(getComputedStyle(el).paddingLeft);
  };
  const cs = getComputedStyle(bar);
  const inner = bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const gap = parseFloat(cs.columnGap) || 0;
  const side = Math.max(width(bar.querySelector(".zl > .zc")), width(bar.querySelector(".zr > .zc")));
  const zm = bar.querySelector(".zm");
  const kids = [...zm.children];
  const mgap = parseFloat(getComputedStyle(zm).columnGap) || 0;
  // each child at its full width: the name's scrollWidth is its uncut width
  const mid = kids.reduce((w, k) => w + Math.max(k.getBoundingClientRect().width, k.scrollWidth), 0)
    + mgap * Math.max(0, kids.length - 1);
  return 2 * side + 2 * gap + mid > inner + 0.5;
}

// The run time's slot: "00h00" in its own font, measured once the font
// is in
let rtSlot = 0;
function measureRtSlot() {
  if (rtSlot || !document.fonts?.check?.('700 30px "S75 Medium"')) return;
  const c = document.createElement("canvas").getContext("2d");
  c.font = '700 30px "S75 Medium"';
  rtSlot = Math.ceil(c.measureText("00h00").width);
  document.documentElement.style.setProperty("--rt-w", rtSlot + "px");
}

// what each bar was last measured for
const barMeasured = {};

export function afterDraw() {
  measureRtSlot();
  const S = U.S;
  S.barFree ??= {};
  const common = `${innerWidth}|${innerHeight}|${S.zoom}|${rtSlot}|${document.fonts?.status}|${U.layout}|${U.land}`;
  // the top bar is as wide as the body, measured
  const body = document.querySelector(".ui .deskbody .pbody");
  if (body && barMeasured.body !== common + "|" + lcdSize().w) {
    barMeasured.body = common + "|" + lcdSize().w;
    const w = Math.round(body.getBoundingClientRect().width * 100) / 100;
    if (w && w !== S.deskBodyW) {
      S.deskBodyW = w;
      U.invalidate();
    }
  }
  for (const [key, q] of [["stbar", ".ui .stbar:not(.recbar)"], ["topbar", ".ui .topbar"]]) {
    const bar = document.querySelector(q);
    if (!bar) { barMeasured[key] = null; continue; }
    const inputs = `${S.barIn?.[key]}|${common}|${S.deskBodyW}`;
    if (barMeasured[key] === inputs) continue;
    barMeasured[key] = inputs;
    const free = barFree(bar);
    if (free !== !!S.barFree[key]) {
      S.barFree[key] = free;
      U.invalidate();
    }
  }
}
