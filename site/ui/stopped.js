// Phone stopped (README 4.13): the reason, the last screen (with the
// Firmware EXIT popup over it), the downloads, Restart and Launch another
// phone. No soft keys and no ✕: the screen protects the run's flash.

import { h } from "./vdom.js";
import { U, fontSafe } from "./ctx.js";
import { lab, txt, greenBtn, row, titleBar, popupIcon, crop } from "./widgets.js";
import { fmtRun } from "./format.js";
import { copyDiagBtn } from "./help.js";
import { linesText, exportButtons, bodyGeom } from "./running.js";

function reasonView(r) {
  return h("div", { class: ["reason", "k-" + r.kind], role: "status" },
    popupIcon(r.kind),
    h("div", { class: "rtx" },
      h("p", { class: "pt" }, r.text),
      r.small ? h("p", { class: "ps" }, r.small) : null));
}

function exitPopup(st) {
  const x = st.exit;
  const headName = x.type ? "Type" : "Code";
  const head = x.type ?? x.code ?? "Firmware EXIT";
  let skipped = false;
  const fields = (x.rows ?? []).map(([label, value]) => ({ label, value }))
    .filter((f) => skipped || f.label !== headName || !(skipped = true));
  return h("div", { class: "exitpop", "aria-hidden": "true" },
    titleBar({ pic: "0061", title: "Firmware EXIT" }),
    h("div", { class: "eb" },
      h("div", { class: "ehd" }, crop("pop_x"),
        h("p", { class: "pt" }, fontSafe(head), h("small", null, "The phone stopped itself."))),
      h("div", { class: "exf" },
        fields.length ? fields.map((f) => h("div", { class: "er" },
          h("span", { class: "k" }, fontSafe(f.label, true)), h("span", { class: "v" }, f.value ? fontSafe(f.value, true) : "–")))
          : h("div", { class: "er" }, h("span", { class: "v" }, "No fields, see the serial log.")))));
}

function lastScreen(st) {
  const g = bodyGeom();
  const desk = U.layout === "desktop";
  const ls = st.lastScreen;
  const size = ls ?? U.B.panel(st.device) ?? { w: 132, h: 176 };
  const maxW = desk ? 330 : Math.min(innerWidth, 480) - 40 - 12;
  // as tall as the screen at Max, whatever the zoom: the EXIT details over it
  // are drawn at their full size. On a phone it shrinks until all but Report
  // fits the window (fitShot).
  const maxH = desk ? 440 : Math.min(g.lcd.h * g.maxScale, st.shotH ?? Infinity);
  const scale = Math.min(maxW / size.w, maxH / size.h);
  const w = Math.round(size.w * scale);
  const hh = Math.round(size.h * scale);
  const exit = !!st.exit;
  const label = exit ? (st.hideExit ? "Show the details" : "Hide the details") : null;
  const inner = [
    ls ? h("img", { src: ls.url, width: w, height: hh, alt: "The phone's last screen" })
      : h("p", { class: "none", style: { width: w + "px", height: hh + "px" } }, exit && !st.hideExit ? "" : "No screen yet."),
    exit && !st.hideExit ? exitPopup(st) : null,
  ];
  if (exit) {
    return h("button", { class: "lastscr", type: "button", "aria-label": label, "aria-pressed": String(!st.hideExit),
      onClick: () => { st.hideExit = !st.hideExit; U.invalidate(); } }, inner);
  }
  return h("div", { class: "lastscr" }, inner);
}

const keepWarning = () => txt("Save the flash to keep changes.", "warn");

function saves(st) {
  const { B } = U;
  return [
    lab("Save:"),
    exportButtons({ device: st.device }),
    st.lastScreen ? greenBtn({ text: "Last screen  PNG", test: "save-screen", onClick: () => {
      fetch(st.lastScreen.url).then((r) => r.blob())
        .then((b) => B.downloadBlob(b, B.captureName() + ".png"))
        .catch((e) => U.popup({ kind: "x", title: "Phone stopped", text: "The picture couldn't be saved.", small: String(e?.message ?? e) }));
    } }) : null,
  ];
}

function next(st) {
  return [
    lab("Next:"),
    greenBtn({ text: "Restart", test: "restart", onClick: () => restart(st) }),
    greenBtn({ text: "Launch another phone", test: "launch-another", onClick: () => { U.S.stopped = null; U.S.layers = []; U.invalidate(); } }),
  ];
}

function report() {
  return [
    lab("Report:"),
    row({ label: "Serial log", test: "serial-log", value: linesText(), chev: true, onClick: () => U.open("serial") }),
    copyDiagBtn(),
  ];
}

function restart(st) {
  const { S, B } = U;
  if (S.run) return;
  U.beginRun({ name: st.name, fromTitle: "Phone stopped", stoppedBefore: st, restart: true });
  S.stopped = null;
  if (S.set.mic && !U.B.s.micOn) B.micStart().then((err) => { if (err) U.micRefused(err); });
  B.restart();
}

// After the phone layouts' render: shrink the last screen until everything
// but Report fits the scroll box. A new window size starts from full size.
const SHOT_MIN = 120;
function fitShot(el, st) {
  requestAnimationFrame(() => {
    const sb = el.closest(".sb");
    if (!sb || !el.isConnected) return;
    const win = `${innerWidth}x${innerHeight}`;
    if (st.fitFor !== win) {
      st.fitFor = win;
      st.fitTries = 0;
      if (st.shotH != null) { st.shotH = null; U.invalidate(); return; }
    }
    const shot = el.querySelector(".lastscr img, .lastscr .none");
    if (!shot || st.fitTries > 4) return;
    const over = el.getBoundingClientRect().bottom - sb.getBoundingClientRect().top - sb.clientHeight;
    if (over <= 0.5) return;
    const h = Math.max(SHOT_MIN, shot.getBoundingClientRect().height - Math.ceil(over));
    if (st.shotH != null && h >= st.shotH) return;
    st.shotH = h;
    st.fitTries++;
    U.invalidate();
  });
}

export function stoppedView(st = U.S.stopped) {
  if (!st) return null;
  const desk = U.layout === "desktop";
  const head = st.secs != null ? `Last screen · ${fmtRun(st.secs)}:` : "Last screen:";
  // a Firmware EXIT's own popup over the last screen says the phone stopped
  // itself, so only the reason's advice is left to say
  const reason = st.exit ? (st.reason.small ? txt(st.reason.small) : null) : reasonView(st.reason);
  let body;
  if (desk) {
    body = h("div", { class: "cols stopcols" },
      h("div", null, reason, lab(head), lastScreen(st)),
      h("div", null, keepWarning(), saves(st), next(st), report()));
  } else {
    body = [
      h("div", { class: "stopfit", ref: (el) => fitShot(el, st) },
        reason, lastScreen(st), keepWarning(), next(st), saves(st)),
      report(),
    ];
  }
  const scr = h("section", { class: ["scr", desk ? "stopped wide" : "full"], key: "stopped", role: "region", "aria-labelledby": "ui-stopped-t" },
    titleBar({ pic: "0061", title: "Phone stopped", id: "ui-stopped-t" }),
    h("div", { class: "sb" }, h("div", { class: "sbi" }, body)));
  const layers = U.S.run ? [] : U.S.layers.map((l, i) => U.layerView(l, i));
  return h("div", { class: desk ? "center stopc" : "page", key: "stoppedv" }, scr, layers);
}
