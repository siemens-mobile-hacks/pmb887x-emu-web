// Driving the page (the UI, site/ui/) the way a user does. The UI
// marks what tools press with data-test attributes ([data-test=start],
// [data-test=stop], ...) and keeps its file pickers in the document
// ([data-test=fullflash-input], [data-test=card-image-input]).
// window.__ui is the run state (idle | downloading | recovering | booting |
// running), window.__uiCtx the UI's own state.

export const sel = (name) => `[data-test="${name}"]`;

// The settings the next Start boots with, as the UI's SIM & network and
// Advanced screens set them: startup (ONLINE | PTEST | OFFLINE), gsm (the GSM
// network), relay (the virtual network), sim ("virtual" | "none"), operator
// (MCC + MNC, "00101"), imei, esn. Keys left undefined stay as they are.
export async function setSettings(page, opts = {}) {
  const set = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
  if (!Object.keys(set).length) return;
  await page.waitForFunction(() => window.__uiCtx?.S, null, { timeout: 30000 });
  await page.evaluate((o) => {
    const U = window.__uiCtx;
    const s = U.S.set;
    if (o.operator != null) { s.mcc = String(o.operator).slice(0, 3); s.mnc = String(o.operator).slice(3); }
    for (const k of ["startup", "gsm", "relay", "sim", "imei", "esn", "cardReadOnly"]) if (k in o) s[k] = o[k];
    U.pushSettings();
    U.invalidate();
  }, set);
}

// Back to the Phone emulator screen: every screen and popup closed
export async function toBase(page) {
  await page.evaluate(() => {
    const U = window.__uiCtx;
    U.S.popups.length = 0;
    U.S.menu = null;
    while (U.S.layers.length) U.back();
    U.invalidate();
  });
  await page.waitForTimeout(100);
}

// Start from the Phone emulator screen, the way a user does; a "No memory
// card slot" question is answered Start. The question comes a frame after
// the click, so it is waited for (up to 1.5 s, as pressStop waits for its
// own), the wait cut short once the run has left idle without one.
export async function pressStart(page) {
  await toBase(page);
  await page.click(sel("start"));
  const confirm = page.locator(sel("start-confirm"));
  await page.waitForFunction(() => document.querySelector('[data-test="start-confirm"]')
    || window.__ui?.state !== "idle", null, { timeout: 1500 }).catch(() => {});
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
}

// Stop as a user does: Stop (from the controls on a phone layout) and
// Stop in the question that follows; Stop or Cancel on Please wait
export async function pressStop(page) {
  const stop = page.locator(`${sel("stop")}:visible`).first();
  if (!(await stop.isVisible().catch(() => false))) {
    const open = page.locator(sel("open-controls")).first();
    if (await open.isVisible().catch(() => false)) await open.click();
  }
  await page.locator(`${sel("stop")}:visible`).first().click();
  const confirm = page.locator(sel("stop-confirm"));
  await confirm.waitFor({ state: "visible", timeout: 1500 }).then(() => confirm.click(), () => {});
}

// From the Phone stopped screen a run ends on back to the Phone emulator
// screen (Launch another phone), where pressStart() finds Start; nothing
// when that screen does not show up within ms
export async function leaveStopped(page, ms = 3000) {
  const another = page.locator(`${sel("launch-another")}:visible`).first();
  await another.waitFor({ state: "visible", timeout: ms }).then(() => another.click(), () => {});
}

// Click a control of the running phone ([data-test=name]: record, sound,
// screenshot, ...), opening the controls first where a phone-sized layout
// keeps it behind them
export async function clickControl(page, name, clickOpts = {}) {
  const target = () => page.locator(`${sel(name)}:visible`).first();
  if (!(await target().isVisible().catch(() => false))) {
    const open = page.locator(`${sel("open-controls")}:visible`).first();
    if (await open.isVisible().catch(() => false)) await open.click();
  }
  await target().click(clickOpts);
}

// Pause and Resume as a user does (the apps, a qemu with the PAUSE cap):
// Pause from the controls, then, with the phone in view, the guest clock
// over holdMs, a phone key pressed (which must not reach qemu), the bars'
// run time and the dimmed screen; then Resume and the clock over holdMs.
// { paused, held, keySent, barText, dimmed, resumed, ran } (clock in guest s)
export async function pauseResume(page, holdMs = 2000) {
  const press = async (want) => {
    await clickControl(page, "pause");
    await page.waitForFunction((w) => window.__uiCtx.B.s.paused === w, want, { timeout: 5000 });
    await toBase(page);
  };
  const clock = (ms) => page.evaluate(async (ms) => {
    const v0 = window.__emu.vclock();
    await new Promise((r) => setTimeout(r, ms));
    return (window.__emu.vclock() - v0) / 1e9;
  }, ms);
  await press(true);
  // qemu's last STATUS has the stopped clock
  await page.waitForTimeout(500);
  const held = await clock(holdMs);
  const seen = await page.evaluate(() => {
    const m = window.__emu;
    const seq0 = m.keySeq;
    const key = document.querySelector('#keypad button[data-key]');
    key?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    key?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return { keySent: m.keySeq !== seq0, barText: [...document.querySelectorAll(".rt")].map((e) => e.textContent).join(" | "),
      dimmed: !!document.querySelector(".lcdbox.paused") };
  });
  await press(false);
  const ran = await clock(holdMs);
  return { paused: true, held, ...seen, resumed: true, ran };
}

// The page's own-file boot: the settings, then the image (with its
// sidecars) into the UI's file picker. Every option left undefined is left
// as the page has it.
//
// device: picked once the page's own detection of the image has landed, and
// the wait ends only when the page reports that device as ready.
// siemensMode (Siemens keys: "recalc" | "recover-esn" | "as-is"): set once
// the device is known, and only where the page offers it (an own Siemens
// image); B.s.siemensMode says afterwards whether it took.
export async function loadOwnFlash(page, files, { startup, gsm, device, siemensMode } = {}) {
  await page.waitForSelector(sel("fullflash-input"), { state: "attached", timeout: 30000 });
  await setSettings(page, { startup, gsm });
  await page.setInputFiles(sel("fullflash-input"), files);
  await page.waitForFunction(() => window.__ui?.mode === "own", null, { timeout: 30000 });
  if (device === undefined && siemensMode === undefined) return;
  // a file the page cannot place is never ready on its own
  await page.waitForFunction(() => window.__ui.ready, null, { timeout: 30000 }).catch(() => {});
  if (device !== undefined) {
    await page.evaluate((d) => window.__uiCtx.B.setDevice(d), device);
    await page.waitForFunction((d) => window.__ui.ready && window.__ui.device === d, device,
                               { timeout: 30000 });
  }
  if (siemensMode !== undefined) {
    await page.evaluate((m) => {
      const B = window.__uiCtx.B;
      if (B.s.siemensKeys) B.setSiemensMode(m);
    }, siemensMode);
  }
}

// loadOwnFlash, then Start once the page is ready. Resolves to Date.now()
// as Start is pressed, for tools that time the boot from there.
export async function bootOwnFlash(page, files, opts) {
  await loadOwnFlash(page, files, opts);
  await page.waitForFunction(() => window.__ui.ready, null, { timeout: 30000 }).catch(() => {});
  const t0 = Date.now();
  await pressStart(page);
  return t0;
}

// What the page says it is doing, in one line: the run state, and what it
// downloads (from B.s: window.__ui.progress is only as new as the last render)
export function statusLine(page) {
  return page.evaluate(() => {
    const s = window.__uiCtx.B.s;
    return [window.__ui.state, s.emuState === "downloading" && `${s.dlWhat} ${s.dlLoaded}/${s.dlTotal || "?"}`]
      .filter(Boolean).join(" · ");
  });
}

// A page whose main thread is frozen never settles an evaluate, a $ or a
// screenshot, and Playwright gives evaluate no time limit of its own.
export const PAGE_CALL_MS = 20000;

export class PageUnresponsive extends Error {}

// The promise of a page call, or a PageUnresponsive rejection once ms have
// passed without an answer. what names the call in that message.
export function pageCall(promise, what = "page call", ms = PAGE_CALL_MS) {
  const call = Promise.resolve(promise);
  // the abandoned call rejects later, when the browser goes
  call.catch(() => {});
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new PageUnresponsive(
      `${what}: the page did not answer in ${ms / 1000} s (main thread frozen?)`)), ms);
  });
  return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}

// pageCall that resolves to fallback instead of rejecting; onError gets the
// reason (the call's own error, or the PageUnresponsive).
export async function bounded(promise, fallback, { ms = 15000, onError } = {}) {
  try {
    return await pageCall(promise, "page call", ms);
  } catch (e) {
    onError?.(e);
    return fallback;
  }
}

// What window.__ui says about the run, as page code to splice into a
// sampler (`{ ..., ui: ${UI_READ} }`): the frozen counters of a guest that
// died look like an idle one, so a sampler reads these with them.
export const UI_READ = `((u) => u && { state: u.state, error: u.error, exitCode: u.exitCode,
  exit: u.exit && { type: u.exit.type, code: u.exit.code } })(window.__ui)`;

// Why the guest is gone, from a UI_READ reading: the firmware's EXIT dump,
// qemu's exit (exitCode is cleared at Start), or an error the page shows.
// null while none of them has happened.
export function guestGone(ui) {
  if (!ui) return null;
  if (ui.exit) return `firmware EXIT ${[ui.exit.type, ui.exit.code].filter(Boolean).join(" ") || "(no details)"}`;
  if (ui.exitCode != null) return `qemu exited (${ui.exitCode}), page ${ui.state}`;
  if (ui.error) return `page error: ${String(ui.error).slice(0, 200)} (page ${ui.state})`;
  return null;
}

// window.__qemulog (?tracebuf=1) holds only the newest lines: past 30000
// the page cuts the oldest 10000, so an index into it goes stale and a tool
// that remembers one skips lines.  Added with page.addInitScript() before the
// page loads, QEMULOG_COUNT wraps the array the page assigns there so that
// log.total counts every line it ever pushed.
export const QEMULOG_COUNT = `(() => {
  let buf;
  Object.defineProperty(window, "__qemulog", {
    configurable: true,
    get: () => buf,
    set: (v) => {
      buf = v;
      if (!Array.isArray(v)) return;
      v.total = v.length;
      v.push = function (...xs) { this.total += xs.length; return Array.prototype.push.apply(this, xs); };
    },
  });
})()`;

// In-page source of (log, seen) => { lines, total, lost }: the lines pushed
// after the first `seen`, by the count above (by index without it), the new
// count, and how many of them the page had already cut.
export const QEMULOG_SINCE = `((log, seen) => {
  if (!log) return { lines: [], total: seen, lost: 0 };
  const total = log.total ?? log.length, first = total - log.length;
  const from = Math.max(seen, first);
  return { lines: log.slice(from - first), total, lost: from - seen };
})`;

// An empty page at origin (e.g. "http://127.0.0.1:19100"), answered by the
// browser itself: the wasm probes time compiles and calls with that origin's
// storage and headers, and index.html would fetch and compile the engine in
// the background meanwhile (its prefetch). No request reaches the server.
export async function gotoBlank(page, origin, ms = 60000) {
  const url = new URL("/probe-blank.html", origin).href;
  await page.route(url, (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" },
    body: "<!doctype html><title>probe</title>",
  }));
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: ms });
}
