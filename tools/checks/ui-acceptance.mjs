// Drives the emulator page (the UI, site/ui/) through its acceptance
// checks: the layouts, picking a phone and the settings before Start, the
// status bars, the behaviour while running, the HUD, and a real boot.
//
//   node tools/checks/ui-acceptance.mjs [--flash id]   # everything, including a real boot
//   SKIP_BOOT=1 node tools/checks/ui-acceptance.mjs
//
// The boot section needs a built site/dist and a Siemens fullflash:
// --flash names one by its tools/lib/boards.mjs id (the gate pins one),
// else the test fullflash (tools/testflash.local.json or TESTFLASH=).
// Everything else is pure UI.
import { chromium } from "playwright-core";
import { readFile, stat } from "node:fs/promises";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bootOwnFlash, pageCall, sel, setSettings, toBase, pressStart, pressStop } from "../lib/page.mjs";
import { parseArgs } from "../lib/argv.mjs";
import { flashFiles } from "../lib/boards.mjs";

const FLASH = parseArgs(process.argv.slice(2), {
  values: ["flash"], usage: "node tools/checks/ui-acceptance.mjs [--flash id]",
}).opt("flash", "");

const PORT = process.env.PORT || "8080";
const URL_ = `http://127.0.0.1:${PORT}/`;
// what the page's short user agent starts with on this host's desktop
// Chrome (its reduced user agent says x86_64 on every Linux)
const UA_OS = { linux: "Linux x86_64", darwin: "macOS", win32: "Windows x64" }[process.platform] ?? "[^·]+";

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1440, height: 900 } };

let fails = 0, count = 0;
function ok(name, cond, extra = "") {
  count++;
  if (!cond) fails++;
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  — " + extra : ""}`);
}

const browser = await chromium.launch({ headless: true });

// a fresh page; storage seeds localStorage before the page's own scripts run
// init runs in the page before its own scripts (a fake app shell)
async function open(opts = DESK, { query = "", storage = null, route = null, init = null } = {}) {
  const ctx = await browser.newContext({ ...opts, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await ctx.newPage();
  if (route) await route(page);
  if (init) await page.addInitScript(init);
  page.on("pageerror", (e) => { fails++; console.log("PAGEERROR", String(e).slice(0, 300)); });
  if (storage) {
    await page.addInitScript((s) => {
      if (sessionStorage.__seeded) return;
      sessionStorage.__seeded = 1;
      for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
    }, storage);
  }
  await page.goto(URL_ + query, { waitUntil: "networkidle" });
  await page.waitForSelector("#ui .scr", { timeout: 20000 });
  await page.waitForTimeout(300);
  return page;
}

// a frozen page ends the run with an error instead of hanging it
const ev = (page, fn, arg) => pageCall(page.evaluate(fn, arg), "evaluate");
const ui = (page) => ev(page, () => window.__ui);
const st = (page) => ev(page, () => {
  const S = window.__uiCtx.S;
  return {
    layers: S.layers.map((l) => l.id), phase: window.__uiCtx.phase(),
    popups: S.popups.map((p) => ({ title: typeof p.title === "function" ? p.title() : p.title, text: p.text })),
  };
});
const layout = (page) => ev(page, () => {
  const c = document.getElementById("ui").classList;
  return c.contains("lay-desk") ? "desktop" : c.contains("land") ? "landscape" : "phone";
});
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rowLoc = (page, label) => page.locator("#ui button.it")
  .filter({ has: page.locator(".lt", { hasText: new RegExp(`^${esc(label)}$`) }) }).last();
async function clickRow(page, label) { await rowLoc(page, label).click(); await page.waitForTimeout(150); }
async function softKey(page, text) {
  await page.locator("#ui .sk button", { hasText: new RegExp(`^${esc(text)}$`) }).last().click();
  await page.waitForTimeout(150);
}
// the visible screens' titles, topmost last
const titles = (page) => ev(page, () =>
  [...document.querySelectorAll("#ui .scr .tn")].filter((e) => e.offsetParent).map((t) => t.textContent));
// the centre of the run time (phone) or of the middle group (desktop)
// against the bar's own
const barCentre = (page, bar) => ev(page, (bar) => {
  const b = document.querySelector(bar);
  if (!b) return null;
  let l, r;
  if (b.classList.contains("topbar")) {
    const seps = b.querySelectorAll(".zm .sep");
    l = seps[0].getBoundingClientRect().left; r = seps[1].getBoundingClientRect().right;
  } else {
    const range = document.createRange();
    range.selectNodeContents(b.querySelector(".rt"));
    ({ left: l, right: r } = range.getBoundingClientRect());
  }
  const bb = b.getBoundingClientRect();
  return { off: Math.abs((l + r) / 2 - (bb.left + bb.right) / 2), free: b.classList.contains("zfree") };
}, bar);

// A host too slow to keep up, as the page sees one: the guest's workers held
// in the debugger until the returned function lets them go. Throttling the
// page does not do it — the guest runs in pthread workers, which
// Emulation.setCPUThrottlingRate refuses — and nor does a pause/run duty
// cycle: past the banked window the cap repays up to 500 ms of every stall,
// which an idle guest warps through at once, so each run slot is a sample at
// v/wall >= 1 that resets the 3 s hysteresis. One session per page, kept for
// every later call: a second auto-attach after a detach gets the workers
// listed but never answered.
const hostSessions = new WeakMap();
async function slowHost(page) {
  if (!hostSessions.has(page)) {
    const cdp = await page.context().newCDPSession(page);
    const workers = new Map();
    cdp.on("Target.attachedToTarget", (e) => {
      if (e.targetInfo.type === "worker") workers.set(e.targetInfo.targetId, e.sessionId);
    });
    cdp.on("Target.detachedFromTarget", (e) => workers.delete(e.targetId));
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
    await page.waitForTimeout(200);
    hostSessions.set(page, { cdp, workers });
  }
  const { cdp, workers } = hostSessions.get(page);
  let id = 1;
  const all = (...methods) => Promise.all([...workers.values()].flatMap((sessionId) =>
    methods.map((method) => cdp.send("Target.sendMessageToTarget",
      { sessionId, message: JSON.stringify({ id: id++, method }) }).catch(() => {}))));
  await all("Debugger.enable", "Debugger.pause");
  return () => all("Debugger.resume", "Debugger.disable");
}

/* ---------------- one UI: nothing of the old page ---------------- */
{
  const page = await open(DESK);
  ok("one UI: the UI is mounted without a flag", await ev(page, () => !!document.querySelector("#ui .scr")));
  ok("one UI: none of the old controls are in the document", await ev(page, () =>
    !document.querySelector("main, header, .sheet, #status, #btn-start, #firmware-panel, #startup, #gsm, #imei, #sim, #vp-probe")));
  ok("one UI: the emulator's nodes and the test hooks are there", await ev(page, () =>
    ["lcd", "keypad", "start", "fullflash-input", "card-image-input"].every((t) => document.querySelector(`[data-test="${t}"]`))));
  ok("one UI: window.__ui says idle and ready", await ev(page, () =>
    window.__ui.state === "idle" && window.__ui.ready === true && window.__ui.mode === "preset"));
  ok("one UI: the boot settings are the defaults", await ev(page, () => {
    const b = window.__uiCtx.B.bootSettings;
    return b.sim === "virtual" && b.operator === "00101" && b.startup === "ONLINE" && b.gsm === true
      && b.imei === "490154203237518" && b.esn === "12345678";
  }));

  /* ---------------- the HUD (the page's own, kept) ---------------- */
  ok("hud: an overlay on the screen box", await ev(page, () => {
    const h = document.getElementById("hud");
    return h.parentElement === document.querySelector(".lcd-wrap") && getComputedStyle(h).position === "absolute";
  }));
  ok("hud: hidden until turned on, aria-hidden", await ev(page, () => {
    const h = document.getElementById("hud");
    return h.hidden && h.getAttribute("aria-hidden") === "true";
  }));
  const ua = await ev(page, () => window.__hud.shortUserAgent());
  ok("hud: short user agent: " + ua, new RegExp(`^${UA_OS} · Chrome \\d+$`).test(ua) && !/undefined/.test(ua));
  ok("hud: diagnostics keeps the full user agent, the averages and the viewport", await ev(page, () => {
    const d = window.__hud.diagnostics();
    return d.ua === navigator.userAgent && !!d.avg10s && "vratio" in d.avg10s && Array.isArray(d.samples)
      && d.viewport && typeof d.viewport.dpr === "number" && d.viewport.layout === "desk";
  }));
  await ev(page, () => { document.getElementById("hud").hidden = false; window.__hud.drawHud(); });
  ok("hud: exactly two monospace lines, never wrapped", await ev(page, () => {
    const lines = [...document.querySelectorAll("#hud .hud-line")];
    return lines.length === 2 && lines.every((e) => {
      const s = getComputedStyle(e);
      return /mono/i.test(s.fontFamily) && s.whiteSpace === "pre" && s.overflow === "hidden";
    });
  }));
  await ev(page, () => { document.getElementById("hud").hidden = true; });
  await page.context().close();
}

/* ---------------- section 3: layouts ---------------- */
for (const [w, h, want] of [[390, 844, "phone"], [1267, 900, "phone"], [1268, 621, "desktop"],
  [1268, 620, "landscape"], [800, 400, "landscape"], [1440, 900, "desktop"], [360, 640, "phone"]]) {
  const page = await open({ viewport: { width: w, height: h } });
  const got = await layout(page);
  const fits = await ev(page, () => {
    const r = document.getElementById("ui").getBoundingClientRect();
    // the root is the window rounded down to even pixels (style.css), so its
    // pixel-font text never lands on half pixels
    return document.documentElement.scrollWidth <= innerWidth
      && r.width === innerWidth - (innerWidth % 2) && r.height === innerHeight - (innerHeight % 2);
  });
  ok(`3 layout at ${w}x${h} is ${want}, no page scroll`, got === want && fits, `${got}, fits ${fits}`);
  if (want === "desktop") {
    ok(`3 desktop ${w}x${h}: Phone emulator is a centred window with Start and Help`, await ev(page, () => {
      const s = document.getElementById("ui-emu").getBoundingClientRect();
      const keys = [...document.querySelectorAll("#ui-emu .sk button")].map((b) => b.textContent);
      return Math.abs((s.left + s.right) / 2 - innerWidth / 2) <= 1 && s.width < innerWidth && keys.includes("Start") && keys.includes("Help");
    }));
  } else {
    // the phone layout's screens are the window's width, at most
    // 480px, centred
    const emu = await ev(page, () => {
      const s = document.getElementById("ui-emu").getBoundingClientRect();
      return { w: s.width, centre: (s.left + s.right) / 2, want: Math.min(innerWidth, 480), mid: innerWidth / 2 };
    });
    ok(`3 ${want} ${w}x${h}: Phone emulator fills the width up to 480px, centred`,
      Math.abs(emu.w - emu.want) <= 2 && Math.abs(emu.centre - emu.mid) <= 1,
      `${emu.w}px wide (want ${emu.want}), centre ${emu.centre} (want ${emu.mid})`);
  }
  await page.context().close();
}

/* ---------------- 4.1: picking a phone ---------------- */
{
  const page = await open(PHONE);
  const presets = () => ev(page, () => [...document.querySelectorAll('#ui-emu [data-test^="preset:"]')]
    .map((e) => e.dataset.test.slice(7) + (e.getAttribute("aria-checked") === "true" ? "*" : "")));
  const first = await presets();
  ok("4.1 a first visit offers three phones, the first picked", first.length === 3 && first[0].endsWith("*"), first.join(", "));
  ok("4.1 the picked phone is the page's", (await ui(page)).preset === first[0].replace("*", ""));
  await page.click(sel(`preset:${first[1]}`));
  await page.waitForTimeout(300);
  ok("4.1 a tap picks another", (await ui(page)).preset === first[1]);
  await clickRow(page, "All phones");
  ok("4.1 All phones opens the Phones screen", (await st(page)).layers.at(-1) === "phones"
    && /^Phones: All · \d+$/.test((await titles(page)).at(-1)), (await titles(page)).at(-1));
  const listed = await ev(page, () => [...document.querySelectorAll("#ui-phones [data-test^='preset:']")].map((e) => e.dataset.test.slice(7)));
  const extra = listed.find((id) => !first.map((x) => x.replace("*", "")).includes(id));
  if (extra) {
    await page.click(`#ui-phones ${sel("preset:" + extra)}`);
    await page.waitForTimeout(200);
    const after = await presets();
    ok("4.1 a phone picked from the list takes the third row until Start",
      after.length === 3 && after[2] === extra + "*" && (await st(page)).layers.length === 0, after.join(", "));
  } else ok("4.1 the Phones list has phones beyond the three", false, listed.join(", "));
  // (history.length need not grow: the entry may replace a forward one)
  const depth = () => ev(page, () => history.state?.ui ?? null);
  const hist0 = await depth();
  await clickRow(page, "All phones");
  const hist1 = await depth();
  await page.goBack();
  await page.waitForTimeout(300);
  ok("4.1 history: the Phones screen pushed an entry and the browser's Back closed it",
    hist1 > hist0 && (await st(page)).layers.length === 0 && (await titles(page)).at(-1) === "Phone emulator",
    `history depth ${hist0} -> ${hist1}, layers ${JSON.stringify((await st(page)).layers)}`);
  ok("export: nothing to download before a run", await ev(page, () =>
    !document.querySelector('[data-test^="save-"]')));

  // Start with a bad setting: the popup is titled by the screen that holds it
  await ev(page, () => { window.__uiCtx.S.set.mcc = "1"; window.__uiCtx.invalidate(); });
  await page.click(sel("start"));
  await page.waitForTimeout(200);
  const p = (await st(page)).popups[0];
  ok("4.3 a bad MCC at Start is a popup titled SIM & network",
    p?.title === "SIM & network" && /MCC must be 3 digits/.test(p.text) && (await ui(page)).state === "idle", JSON.stringify(p));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  ok("4.3 OK (Esc) opens SIM & network", (await st(page)).layers.at(-1) === "sim" && (await st(page)).popups.length === 0,
    JSON.stringify(await st(page)));
  await ev(page, () => { window.__uiCtx.S.set.mcc = "001"; window.__uiCtx.invalidate(); });
  await softKey(page, "Back");

  // the settings as a user changes them: Advanced ▸ Test mode, SIM &
  // network ▸ GSM network off; what the next Start boots with, remembered
  await toBase(page);
  await clickRow(page, "Advanced");
  await clickRow(page, "Test mode");
  await softKey(page, "Back");
  await clickRow(page, "SIM & network");
  await clickRow(page, "GSM network");
  await softKey(page, "Back");
  ok("4.3 settings changed on their screens are what the next Start boots with", await ev(page, () =>
    window.__uiCtx.B.bootSettings.startup === "PTEST" && window.__uiCtx.B.bootSettings.gsm === false),
    JSON.stringify(await ev(page, () => window.__uiCtx.B.bootSettings)));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("#ui .scr");
  ok("4.3 settings survive a reload", await ev(page, () =>
    window.__uiCtx.S.set.startup === "PTEST" && window.__uiCtx.S.set.gsm === false && window.__uiCtx.B.bootSettings.startup === "PTEST"));
  await page.context().close();
}

/* ---------------- old keys: kept and migrated ---------------- */
{
  const page = await open(PHONE, { storage: { "ff-preset": "sl65v49lg1_TIM", "opt-sound": "0", "kbd-keyboard": "ke800", "siemens-mode": "as-is" } });
  const known = await ev(page, () => window.__uiCtx.B.presets.some((p) => p.id === "sl65v49lg1_TIM"));
  if (known) {
    ok("keys: the page's remembered preset becomes the first recent phone, once", await ev(page, () =>
      window.__ui.preset === "sl65v49lg1_TIM" && JSON.parse(localStorage.getItem("ui-recent"))[0] === "sl65v49lg1_TIM"));
  } else console.log("skip keys: preset sl65v49lg1_TIM is not in this inventory");
  ok("keys: opt-sound=0 is Sound off", await ev(page, () => window.__uiCtx.B.s.soundOn === false)
    && /Off/.test(await rowLoc(page, "Sound").textContent()));
  ok("keys: siemens-mode is kept", await ev(page, () => window.__uiCtx.B.s.siemensMode === "as-is"));
  await page.context().close();
}

/* ---------------- 4.2: own fullflash ---------------- */
{
  const page = await open(PHONE);
  // a .bin the size of the smallest flash (sparse, on disk: handed over as
  // a path), anything else 32 bytes; each pick gets a folder of its own
  const fakeDir = mkdtempSync(path.join(os.tmpdir(), "ui-acc-ff-"));
  let picks = 0;
  const files = (names, binSize = 32 << 20) => {
    const dir = path.join(fakeDir, String(++picks));
    mkdirSync(dir);
    return names.map((name) => {
      const f = path.join(dir, name);
      writeFileSync(f, "");
      truncateSync(f, /\.bin$/i.test(name) ? binSize : 32);
      return f;
    });
  };
  // under the smallest flash of any board: refused when picked, in words
  await page.setInputFiles(sel("fullflash-input"), files(["empty.bin"], 0));
  await page.waitForTimeout(300);
  let s0 = await st(page);
  ok("4.2 an empty .bin is refused when picked: empty, a fullflash is 32 MiB or more",
    /^empty\.bin is empty\. A fullflash is 32 MiB or more\.$/.test(s0.popups[0]?.text ?? "") && (await ui(page)).mode === "preset",
    JSON.stringify(s0.popups));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  await page.setInputFiles(sel("fullflash-input"), files(["junk.bin"], 1 << 20));
  await page.waitForTimeout(300);
  s0 = await st(page);
  ok("4.2 a 1 MiB .bin is refused when picked: only 1 MiB",
    /^junk\.bin is only 1 MiB\. A fullflash is 32 MiB or more\.$/.test(s0.popups[0]?.text ?? "") && (await ui(page)).mode === "preset",
    JSON.stringify(s0.popups));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  await page.setInputFiles(sel("fullflash-input"), files(["a.bin", "b.bin"]));
  await page.waitForTimeout(300);
  let s = await st(page);
  ok("4.2 two .bin files: an error popup, nothing picked",
    /one \.bin/.test(s.popups[0]?.text ?? "") && (await ui(page)).mode === "preset", JSON.stringify(s.popups));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  await page.setInputFiles(sel("fullflash-input"), files(["x.cfi-efa"]));
  await page.waitForTimeout(300);
  s = await st(page);
  ok("4.2 an EFA without a fullflash: an error popup", s.popups.length === 1 && (await ui(page)).mode === "preset");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
  // the rest of the file-pick rules: one .bin and at most one .cfi-efa, the
  // other files ignored, an EFA alone only onto a loaded .bin, any case
  const dismiss = async () => {
    while ((await st(page)).popups.length) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(600);
    }
  };
  const ownEfa = () => ev(page, () => window.__uiCtx.B.s.ownEfa?.name ?? null);
  await page.setInputFiles(sel("fullflash-input"), files(["a.bin", "a.cfi-efa", "b.cfi-efa"]));
  await page.waitForTimeout(300);
  s = await st(page);
  ok("4.2 two .cfi-efa files: an error popup, nothing picked",
    /one \.bin/.test(s.popups[0]?.text ?? "") && (await ui(page)).mode === "preset", JSON.stringify(s.popups));
  await dismiss();
  await page.setInputFiles(sel("fullflash-input"), files(["S75-one.bin", "note.txt", "x.cfi-otp0"]));
  await page.waitForFunction(() => window.__ui.ready, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  s = await st(page);
  let u = await ui(page);
  ok("4.2 one .bin among other files: the .bin is taken, the others named as ignored",
    u.mode === "own" && u.file === "S75-one.bin" && s.popups.some((p) => /Ignored 2 other file/.test(p.text)),
    JSON.stringify([u.file, s.popups]));
  ok("4.2 the device is read from the file's name", u.device === "siemens-s75" && u.detect?.state === "name",
    JSON.stringify([u.device, u.detect]));
  await dismiss();
  await page.setInputFiles(sel("fullflash-input"), files(["a.cfi-efa"]));
  await page.waitForTimeout(300);
  s = await st(page);
  u = await ui(page);
  // a Siemens .bin: the EFA is not kept, the .bin stays (only LG phones use one)
  ok("4.2 an EFA alone onto a loaded S75 .bin: the .bin stays, the EFA is not kept",
    u.file === "S75-one.bin" && u.ready && (await ownEfa()) === null, JSON.stringify([u.file, await ownEfa()]));
  ok("4.2 an EFA on a board without one: a popup says it does not use one",
    s.popups.some((p) => /EFA sidecar was provided but this device doesn't use one/.test(p.text)), JSON.stringify(s.popups));
  await dismiss();
  await page.setInputFiles(sel("fullflash-input"), files(["KE800.BIN", "KE800.CFI-EFA"]));
  await page.waitForFunction(() => window.__ui.device === "lg-ke800", null, { timeout: 15000 }).catch(() => {});
  u = await ui(page);
  ok("4.2 extensions in capitals: KE800.BIN with its KE800.CFI-EFA, an LG KE800",
    u.file === "KE800.BIN" && u.device === "lg-ke800" && (await ownEfa()) === "KE800.CFI-EFA",
    JSON.stringify([u.file, u.device, await ownEfa()]));
  await dismiss();
  // the LG's own EFA picker takes only a .cfi-efa
  ok("4.2 an LG image's screen offers its EFA sidecar, no Siemens keys", await ev(page, () => {
    const t = document.getElementById("ui-own")?.innerText ?? "";
    return /EFA sidecar/.test(t) && !/Siemens keys/.test(t);
  }), await ev(page, () => window.__uiCtx.S.layers.map((l) => l.id).join()));
  const chooser = page.waitForEvent("filechooser", { timeout: 5000 });
  await page.getByRole("button", { name: "Choose another EFA…" }).last().click();
  await (await chooser).setFiles(files(["wrong.bin"]));
  await page.waitForTimeout(300);
  s = await st(page);
  ok("4.2 a .bin in the EFA picker: an error popup, the sidecar kept",
    s.popups.some((p) => /Expected a \.cfi-efa file/.test(p.text)) && (await ownEfa()) === "KE800.CFI-EFA",
    JSON.stringify([s.popups, await ownEfa()]));
  await dismiss();
  await toBase(page);
  // a name that says nothing sends the page to the image; a 32-byte stub has
  // nothing to read, so it comes back with no device and the Device list
  await page.setInputFiles(sel("fullflash-input"), files(["dump.bin"]));
  await page.waitForFunction(() => window.__ui.detect && window.__ui.detect.state !== "detecting", null, { timeout: 15000 });
  await page.waitForTimeout(300);
  u = await ui(page);
  ok("4.2 a file the page cannot place: no device, Start disabled, the Device list opens",
    u.mode === "own" && u.detect.state === "none" && !u.device && !u.ready && (await st(page)).layers.at(-1) === "device",
    JSON.stringify([u.detect, (await st(page)).layers]));
  const names = await ev(page, () => Object.fromEntries(window.__uiCtx.B.boards().map((b) => [b.id, b.label])));
  ok("4.2 devices read as names", names["siemens-s75"] === "Siemens S75" && names["lg-ke800"] === "LG KE800",
    `${names["siemens-s75"]} / ${names["lg-ke800"]}`);
  ok("4.2 EL71 and E71 do not collide", names["siemens-el71"] === "BenQ-Siemens EL71" && names["siemens-e71"] === "BenQ-Siemens E71");
  // the Device list: every board, by brand (BenQ-Siemens with Siemens), then
  // by model with the numbers in order
  const devRows = await ev(page, () => [...document.querySelectorAll("#ui-device button.it .lt")].map((e) => e.textContent));
  const fam = (l) => (l.split(" ")[0] === "BenQ-Siemens" ? "Siemens" : l.split(" ")[0]);
  const model = (l) => l.replace(/^\S+\s/, "");
  const sorted = [...devRows].sort((a, b) => fam(a).localeCompare(fam(b))
    || model(a).localeCompare(model(b), "en", { numeric: true }));
  ok("4.2 the Device list holds every board, sorted by brand, then model",
    devRows.length === Object.keys(names).length && JSON.stringify(devRows) === JSON.stringify(sorted),
    devRows.join(", "));
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-cx70"));
  ok("4.2 a device picked by hand makes it ready", await ev(page, () => window.__ui.ready && window.__ui.device === "siemens-cx70"));
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-s75"));
  await toBase(page);
  await ev(page, () => window.__uiCtx.open("own"));
  await page.waitForTimeout(200);
  const sizeWarn = await ev(page, () => [...document.querySelectorAll("#ui-own .txt.warn")].map((e) => e.textContent).join(" | "));
  ok("4.2 a fullflash not the device's flash size: Own fullflash says so",
    /^dump\.bin is 32 MiB, but a Siemens S75 fullflash is 64 MiB\.$/.test(sizeWarn),
    sizeWarn);
  await page.locator(sel("start-here")).last().click();
  await page.waitForTimeout(600);
  const sizeStart = await st(page);
  ok("4.2 ...and Start refuses it with the same words, nothing started",
    sizeStart.popups.some((p) => /^dump\.bin is 32 MiB, but a Siemens S75 fullflash is 64 MiB\.$/.test(p.text)) && (await ui(page)).state === "idle",
    JSON.stringify(sizeStart.popups));
  await toBase(page);
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-cx70"));
  ok("4.2 the keyboard follows the device", await ev(page, () => window.__uiCtx.B.s.kbd === "siemens"));
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-s75"));
  ok("4.12 a board with its own keypad gets it", await ev(page, () => window.__uiCtx.B.s.kbd === "s75"));
  await ev(page, () => window.__uiCtx.B.setKeyboard("ke800"));
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-cx70"));
  await ev(page, () => window.__uiCtx.B.setDevice("siemens-s75"));
  ok("4.12 the keyboard is remembered per board", await ev(page, () =>
    window.__uiCtx.B.s.kbd === "ke800" && localStorage.getItem("kbd-board:siemens-s75") === "ke800"));
  await toBase(page);
  ok("4.2 the own file is the first row, picked", await ev(page, () =>
    document.querySelector(`#ui-emu [data-test="own-row"]`)?.getAttribute("aria-checked") === "true"));

  // Siemens keys: offered for an own image on a Siemens board only, and
  // Brute-force ESN takes IMEI and ESN over from Advanced
  const checked = async (label) => (await rowLoc(page, label).getAttribute("aria-checked")) === "true";
  const advImei = async () => {
    await clickRow(page, "Advanced");
    const r = await ev(page, () => ({
      disabled: !!document.getElementById("ui-imei")?.disabled && !!document.getElementById("ui-esn")?.disabled,
      text: document.getElementById("ui-adv")?.innerText ?? "",
    }));
    await softKey(page, "Back");
    return r;
  };
  await page.click(sel("own-fullflash"));
  await page.waitForTimeout(200);
  ok("keys: an own Siemens image offers the Siemens keys, Recalculate picked",
    (await ev(page, () => /Siemens keys/.test(document.getElementById("ui-own")?.innerText ?? "")))
    && await checked("Recalculate keys"));
  await clickRow(page, "Brute-force ESN");
  ok("keys: Brute-force ESN is picked", await checked("Brute-force ESN")
    && await ev(page, () => window.__uiCtx.B.s.siemensMode === "recover-esn"));
  await softKey(page, "Back");
  let adv = await advImei();
  ok("keys: Brute-force ESN takes IMEI and ESN over", adv.disabled && /IMEI and ESN come from the fullflash/.test(adv.text));
  await page.locator('#ui-emu [data-test^="preset:"]').first().click();
  await page.waitForTimeout(200);
  adv = await advImei();
  ok("keys: a preset has no Siemens keys, IMEI and ESN editable again",
    (await ui(page)).mode === "preset" && !(await ev(page, () => window.__uiCtx.B.s.siemensKeys)) && !adv.disabled);
  await page.click(sel("own-row"));
  await page.click(sel("own-fullflash"));
  await page.waitForTimeout(200);
  ok("keys: back on the own image the mode is still Brute-force ESN", await checked("Brute-force ESN"));
  await clickRow(page, "Recalculate keys");
  ok("keys: Recalculate keys picked again", await checked("Recalculate keys"));

  // a memory card only for a board with a slot: the S65 has none
  const cardRow = () => ev(page, () => {
    const r = document.querySelector('#ui-emu [data-test="row-card"]');
    return r && { disabled: r.getAttribute("aria-disabled") === "true", value: r.querySelector(".rv")?.textContent ?? "" };
  });
  const pickDevice = async (label) => {
    await clickRow(page, "Device");
    await clickRow(page, label);
  };
  await page.setInputFiles(sel("card-image-input"), [{ name: "card.img", mimeType: "application/octet-stream", buffer: Buffer.alloc(1024) }]);
  await page.waitForTimeout(300);
  await pickDevice("Siemens S65");
  await softKey(page, "Back");
  let card = await cardRow();
  ok("card: a board without a card slot: Memory card says No slot and does not open",
    (await ui(page)).device === "siemens-s65" && card?.disabled && card.value === "No slot", JSON.stringify(card));
  await page.click(sel("start"));
  await page.waitForTimeout(400);
  const asked = await page.locator(sel("start-confirm")).isVisible().catch(() => false);
  ok("card: Start with a card on such a board asks first (No memory card slot)", asked
    && (await st(page)).popups.some((p) => /No memory card slot/.test(p.text)), JSON.stringify((await st(page)).popups));
  if (asked) await page.click(sel("cancel"));
  else if ((await ui(page)).state !== "idle") await pressStop(page);
  await page.waitForTimeout(600);
  ok("card: Cancel leaves the phone not started", (await ui(page)).state === "idle" && (await st(page)).popups.length === 0);
  await page.click(sel("own-fullflash"));
  await page.waitForTimeout(200);
  await pickDevice("Siemens S75");
  await softKey(page, "Back");
  card = await cardRow();
  ok("card: a board with a slot takes the card", !card?.disabled && card?.value === "card.img", JSON.stringify(card));
  await ev(page, () => window.__uiCtx.open("own"));
  await page.waitForTimeout(200);
  await page.locator("#ui button.gb", { hasText: "Remove" }).last().click();
  await page.waitForTimeout(300);
  ok("4.2 Remove falls back to the preset picked before", await ev(page, () =>
    window.__ui.mode === "preset" && !!window.__ui.preset && window.__ui.ready && !document.querySelector('[data-test="own-row"]')));
  await page.context().close();
  rmSync(fakeDir, { recursive: true, force: true });
}

/* ---------------- card: a read-only folder ---------------- */
{
  const page = await open(PHONE);
  // the picker hands out an OPFS folder and keeps the mode it was asked for
  await ev(page, async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("uiacc-ro", { create: true });
    window.showDirectoryPicker = async (o) => {
      window.__pickModes = [...(window.__pickModes ?? []), o?.mode];
      return window.__pickDir ?? dir;
    };
  });
  await ev(page, () => window.__uiCtx.open("card"));
  await page.waitForTimeout(200);
  const roRow = () => ev(page, () => document.querySelector('#ui [data-test="card-read-only"]')?.getAttribute("aria-checked") ?? null);
  ok("card: Read-only folder is offered before a folder is picked, off", await roRow() === "false");
  await page.click(sel("card-read-only"));
  await page.waitForTimeout(200);
  ok("card: Read-only folder ticked is remembered and goes to the next Start", await roRow() === "true"
    && await ev(page, () => JSON.parse(localStorage.getItem("ui-settings")).cardReadOnly === true
      && window.__uiCtx.B.bootSettings.cardReadOnly === true));
  await clickRow(page, "Folder on your disk");
  await page.waitForTimeout(300);
  const how = await ev(page, () => document.querySelector("#ui")?.textContent ?? "");
  ok("card: a read-only folder is picked for reading only, and the screen says the phone's writes stay on the card",
    await ev(page, () => JSON.stringify(window.__pickModes) === '["read"]' && !!window.__uiCtx.B.s.cardDir)
    && /never reach the folder/.test(how) && /save the card image/.test(how), await ev(page, () => JSON.stringify(window.__pickModes)));
  // a folder the browser lets the page read but not write
  await ev(page, () => {
    window.__pickDir = { kind: "directory", name: "ro-only",
      queryPermission: async ({ mode }) => (mode === "read" ? "granted" : "prompt"),
      requestPermission: async ({ mode }) => (mode === "read" ? "granted" : "denied") };
  });
  await page.locator("#ui button.gb", { hasText: "Choose another folder" }).click();
  await page.waitForTimeout(300);
  await page.click(sel("card-read-only"));
  await page.waitForTimeout(300);
  const refused = await ev(page, () => window.__uiCtx.S.popups.at(-1)?.small ?? "");
  ok("card: Read-only folder turned off with writing refused stays on, and says writing was refused",
    await roRow() === "true" && /No permission to write to/.test(refused)
      && await ev(page, () => window.__uiCtx.B.bootSettings.cardReadOnly === true), refused);
  await page.locator(`${sel("ok")}:visible`).last().click();
  await ev(page, () => { window.__pickDir = null; });
  await page.locator("#ui button.gb", { hasText: "Choose another folder" }).click();
  await page.waitForTimeout(300);
  await page.click(sel("card-read-only"));
  await page.waitForTimeout(300);
  ok("card: Read-only folder turned off with the folder writable keeps the folder", await roRow() === "false"
    && await ev(page, () => window.__uiCtx.B.bootSettings.cardReadOnly === false && !!window.__uiCtx.B.s.cardDir
      && window.__uiCtx.S.popups.length === 0));
  await page.locator("#ui button.gb", { hasText: "Choose another folder" }).click();
  await page.waitForTimeout(300);
  ok("card: with Read-only off the picker asks to write", await ev(page, () => window.__pickModes.at(-1) === "readwrite"));
  await page.context().close();
}

/* ---------------- typing: the tables (site/features/keyboards.js) ---------------- */
{
  const { typingTable, forDevice } = await import("../../site/features/keyboards.js");
  // multi-tap: a character is the key it is on, pressed as often as the
  // firmware cycles to it; English and Russian on every keyboard, each
  // script counting from its own input language
  const at = (kbd, ch) => { const t = typingTable(kbd).chars.get(ch); return t && `${t.key}x${t.count}`; };
  ok("typing: multi-tap tables", at("s75", "s") === "7x4" && at("s75", " ") === "1x1" && at("s75", "?") === "0x3"
    && at("siemens", "a") === "2x1" && at("siemens", "в") === "2x3" && at("siemens", "ё") === "3x3"
    && at("ke800", " ") === "0x1" && at("ke800", ".") === "1x1"
    && at("ke970", "z") === "9x4" && at("ke970", "я") === "9x4" && at("ke800", "я") === "9x4");
  // a character on no cycle goes through the * picker: Siemens walks its
  // circular grid from the "*" it opens on, LG turns pages and presses the
  // symbol's key; LG also wakes a phone that has been quiet
  const keys = (kbd, ch) => typingTable(kbd).chars.get(ch)?.keys?.join();
  ok("typing: symbol pickers", keys("siemens", "$") === "star,right,right,right,right,right,right,center"
    && keys("siemens", "Ω") === "star," + Array(15).fill("left").join() + ",center"
    && keys("s75", "`") === undefined && keys("s75", "§") === "star," + Array(24).fill("right").join() + ",center"
    && keys("ke800", "~") === "star,down,down,7,left_soft"
    && keys("ke800", "}") === "star,up,1,left_soft"
    && typingTable("ke800").wake?.key === "vol_up" && typingTable("s75").wake === undefined);
  // capitals: Siemens keeps the case it left the phone in, LG switches back
  // after every capital; Backspace is the model's erase key
  const s75 = typingTable("s75"), ke = typingTable("ke800"), gen = typingTable("siemens");
  ok("typing: capitals and erase", s75.upper.capital.lower.join() === "hash" && s75.upper.small.caps.join() === "hash"
    && ke.upper.before.join() === "hash" && ke.upper.after.join() === "hash,hash,hash"
    && typingTable("ke970").upper.after.length === 7
    && s75.erase === "right_soft" && ke.erase === "clear"
    && gen.erase.pmb8875 === "left_soft" && gen.erase.default === "right_soft");
  // tap speed is the phone's own: the generic Siemens keyboard goes by the
  // board's chip (PMB8875 quicker than PMB8876, an unknown one the slower)
  const t = (kbd, dev, cpu) => { const x = forDevice(typingTable(kbd).timing, dev, cpu); return `${x.hold}/${x.gap}/${x.pause}`; };
  ok("typing: tap timing per phone", t("siemens", "siemens-sl65", "pmb8875") === "30/30/900"
    && t("siemens", "siemens-el71", "pmb8876") === "60/40/1100" && t("siemens", "siemens-x", null) === "60/40/1100"
    && t("s75", "siemens-s75", "pmb8876") === "60/40/1100"
    && t("ke800", "lg-ke800") === "30/30/1100" && t("ke970", "lg-ke970") === "30/30/800"
    && forDevice(gen.erase, "siemens-cx70", "pmb8875") === "left_soft");
  // ... with the chip as the board configs give it (window.__boardCpu),
  // through an include (C75) and an extends (S66, on the S65's)
  const page = await open(DESK);
  await page.waitForFunction(() => window.__boardCpu?.("siemens-s75"), null, { timeout: 15000 }).catch(() => {});
  ok("typing: the board's chip from its config", await ev(page, () =>
    ["siemens-c75", "siemens-cx75", "siemens-s66", "siemens-sk65"].every((d) => window.__boardCpu(d) === "pmb8875")
    && ["siemens-s75", "siemens-e71", "siemens-m81"].every((d) => window.__boardCpu(d) === "pmb8876")));
  await page.context().close();
}

/* ---------------- 11: scroll bars, Esc, history ---------------- */
{
  const page = await open(PHONE);
  ok("11 the Phone emulator pane overflows and has the firmware's scroll bar", await ev(page, () => {
    const vs = [...document.querySelectorAll("#ui .vs")].filter((v) => !v.hidden);
    const sb = document.querySelector("#ui-emu .sb");
    return vs.length === 1 && sb.scrollHeight > sb.clientHeight && getComputedStyle(sb).scrollbarWidth === "none";
  }));
  const thumb = () => ev(page, () => document.querySelector("#ui .vs:not([hidden]) i").getBoundingClientRect().top);
  const t0 = await thumb();
  await ev(page, () => { document.querySelector("#ui-emu .sb").scrollTop = 400; });
  await page.waitForTimeout(200);
  ok("11 the thumb follows the scroll", (await thumb()) > t0);
  await clickRow(page, "SIM & network");
  const h0 = await ev(page, () => history.length);
  await page.goBack();
  await page.waitForTimeout(300);
  ok("11 the browser's Back closes a screen", (await st(page)).layers.length === 0, `history ${h0}`);
  await clickRow(page, "Advanced");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  ok("11 Esc is Back on a screen", (await st(page)).layers.length === 0);
  await page.context().close();
}

/* ---------------- errors a reload cannot fix ---------------- */
// a blocking popup, no ✕ and no soft keys, the code's message (__ui.error) as
// its small print, no "Reload" advice, and Start blocked
const noHeaders = (page) => page.route("**/*", async (r) => {
  const res = await r.fetch();
  const headers = { ...res.headers() };
  delete headers["cross-origin-opener-policy"];
  delete headers["cross-origin-embedder-policy"];
  await r.fulfill({ response: res, headers });
});
for (const [query, what, route] of [
  ["?dist=..%2Fx", "a bad ?dist="], ["?suite=..%2Fx", "a bad ?suite="],
  ["?dist=nonexistent", "a ?dist= with no build"], ["?suite=nonexistent.bin", "a ?suite= with no file"],
  ["", "a page that isn't cross-origin isolated", noHeaders],
]) {
  const page = await open(PHONE, { query, route });
  await page.waitForFunction(() => window.__uiCtx.S.popups.length > 0, null, { timeout: 30000 }).catch(() => {});
  const s = await st(page);
  const pop = await ev(page, () => {
    const p = document.querySelector(".pop");
    return p && { role: p.getAttribute("role"), x: !!p.querySelector(".xbtn"), sk: !!p.querySelector(".sk"),
      small: p.querySelector(".ps")?.textContent ?? "", all: p.textContent, error: window.__ui.error };
  });
  const msgShown = pop && pop.error && pop.small.replace(/[–—]/g, "-").replace(/[“”]/g, '"')
    .includes(pop.error.replace(/[–—]/g, "-").replace(/[“”]/g, '"').slice(0, 40));
  ok(`errors: ${what} is a blocking popup with the code's message as small print, Start blocked`,
    s.popups.length === 1 && pop?.role === "alertdialog" && !pop.x && !pop.sk && msgShown
      && !(await ui(page)).ready && !/[Rr]eload/.test(pop.all), JSON.stringify({ popups: s.popups, pop }));
  await page.context().close();
}

/* ---------------- the apps: a qemu that did not answer, a save that failed ---------------- */
// a fake shell (the desktop's pmbNative): its first caps probe fails, as
// main.mjs answers one whose qemu gave no HELLO; every save fails
{
  const page = await open(PHONE, { init: () => {
    let probes = 0;
    window.__shell = { probes: () => probes, saves: 0 };
    window.pmbNative = {
      caps: async () => (++probes === 1 ? { error: "/opt/app/qemu-system-arm: no HELLO within 15000 ms" }
        : { version: 1, caps: 0x7ff, shell: "electron", host: "this computer" }),
      open() {},
      save: async () => { window.__shell.saves++; throw new Error("no space left on device"); },
    };
  } });
  await page.waitForSelector("#ui .pops .pop", { timeout: 20000 }).catch(() => {});
  const pop = () => ev(page, () => {
    const p = [...document.querySelectorAll(".pops .pop")].at(-1);
    return p && { role: p.getAttribute("role"), text: p.querySelector(".pt")?.firstChild?.textContent ?? "",
      small: p.querySelector(".ps")?.textContent ?? "", keys: [...p.querySelectorAll(".sk button")].map((b) => b.textContent) };
  });
  const p1 = await pop();
  ok("apps: a qemu that did not answer is a blocking popup in plain words with Retry, Start blocked",
    p1?.role === "alertdialog" && /^The emulator can.t start\.$/.test(p1.text) && /no HELLO/.test(p1.small)
      && !/Error invoking|[Rr]estart the app/.test(p1.small) && JSON.stringify(p1.keys) === '["Retry"]'
      && !(await ui(page)).ready, JSON.stringify(p1));
  await page.click(sel("retry"));
  await page.waitForFunction(() => window.__ui.ready, null, { timeout: 10000 }).catch(() => {});
  ok("apps: its Retry probes again, and a qemu that answers unblocks Start",
    (await ev(page, () => window.__shell.probes())) === 2 && (await st(page)).popups.length === 0 && (await ui(page)).ready);
  await ev(page, () => window.__uiCtx.B.downloadBlob(new Blob(["x"]), "S75 modified.bin"));
  await page.waitForSelector("#ui .pops .pop", { timeout: 5000 }).catch(() => {});
  const p2 = await pop();
  ok("apps: a save that failed says so, why, with Retry and OK",
    /^S75 modified\.bin wasn.t saved\.$/.test(p2?.text ?? "") && /^No space left on device\.$/.test(p2.small)
      && JSON.stringify(p2.keys) === '["Retry","OK"]', JSON.stringify(p2));
  await page.click(sel("retry"));
  await page.waitForTimeout(300);
  ok("apps: its Retry saves again", (await ev(page, () => window.__shell.saves)) === 2);
  await page.context().close();
}

/* ---------------- ?suite=: Running, the LCD and Stop ---------------- */
{
  const page = await open(PHONE, { query: "?suite=dist/tcgisa.bin" });
  const up = await page.waitForFunction(() => ["booting", "running"].includes(window.__ui.state), null, { timeout: 60000 })
    .then(() => true, () => false);
  await page.waitForTimeout(1500);
  ok("suite: a test image runs with no board", up);
  ok("suite: Running, the LCD and Stop, nothing else", await ev(page, () => {
    const scr = document.getElementById("ui-suite");
    const keys = [...document.querySelectorAll("#ui .sk button")].map((b) => b.textContent);
    return !!scr && /^Running \d+:\d\d$/.test(scr.querySelector(".tn").textContent)
      && scr.contains(document.getElementById("lcd")) && !scr.contains(document.getElementById("keypad"))
      && JSON.stringify(keys) === '["Stop"]' && !document.querySelector(".stbar, .topbar");
  }), await ev(page, () => document.getElementById("ui-suite")?.innerText.replace(/\s+/g, " ")));
  await page.click(sel("stop"));
  const stopped = await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 20000 }).then(() => true, () => false);
  await page.waitForTimeout(500);
  ok("suite: Stop stops it", stopped && await ev(page, () => document.querySelector("#ui-suite .tn").textContent === "Stopped"));
  await page.context().close();
}


// the whole phone body (screen, side keys, keypad, its bottom
// included) is inside the window at Max zoom and at the largest Custom zoom
// the list offers, on desktop, phone and landscape sizes; and the landscape
// fullscreen view keeps a usable screen beside its keypad, and the portrait
// one its screen and keypad inside the body. Resizes the running page and
// puts it back.
const FIT_SIZES = [[1280, 900], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440],
  [390, 844], [360, 740], [430, 932], [844, 390], [740, 360]];
const FS_PORTRAIT = [[800, 1280], [390, 844]];
async function fitChecks(page, board) {
  const back = page.viewportSize();
  const bad = [];
  const inside = () => ev(page, () => {
    const W = innerWidth, H = innerHeight;
    const body = document.querySelector(window.__uiCtx.S.fullscreen ? ".fsview .pbody" : "#ui .pbody");
    const parts = [body, document.getElementById("keypad"), document.querySelector(".aux-keys-left"), document.querySelector(".aux-keys-right"), document.getElementById("lcd")];
    const out = parts.filter((el) => { const r = el?.getBoundingClientRect(); return r && r.width && (r.bottom > H + 0.5 || r.right > W + 0.5 || r.left < -0.5 || r.top < -0.5); });
    const b = body?.getBoundingClientRect();
    return { ok: !!body && !out.length, body: b && [b.left, b.top, b.right, b.bottom].map(Math.round), lcdW: Math.round(document.getElementById("lcd").getBoundingClientRect().width) };
  });
  const set = (fn, arg) => ev(page, fn, arg).then(() => page.waitForTimeout(400));
  for (const [w, h] of FIT_SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await set(() => { const U = window.__uiCtx; U.S.layers = []; U.S.menu = null; U.S.zoom = null; U.S.fullscreen = false; U.invalidate(); });
    const max = await inside();
    if (!max.ok) bad.push(`${w}x${h} Max ${JSON.stringify(max.body)}`);
    const top = await ev(page, () => window.__uiCtx.bodyGeom().steps.at(-1) ?? null);
    if (top != null) {
      await set((z) => { const U = window.__uiCtx; U.S.zoom = z; U.invalidate(); }, top);
      const c = await inside();
      if (!c.ok) bad.push(`${w}x${h} ${top}% ${JSON.stringify(c.body)}`);
    }
    if (w > h && w < 1000) {
      await set(() => { const U = window.__uiCtx; U.S.zoom = null; U.S.fullscreen = true; U.invalidate(); });
      const f = await inside();
      if (!f.ok || f.lcdW < 150) bad.push(`${w}x${h} fullscreen ${JSON.stringify(f)}`);
    }
    await set(() => { const U = window.__uiCtx; U.S.zoom = null; U.S.fullscreen = false; U.invalidate(); });
  }
  // portrait fullscreen, a phone layout wider than the 480px body included:
  // the screen row and the keypad inside the body, the body inside the window
  const fsBad = [];
  for (const [w, h] of FS_PORTRAIT) {
    await page.setViewportSize({ width: w, height: h });
    await set(() => { const U = window.__uiCtx; U.S.layers = []; U.S.menu = null; U.S.zoom = null; U.S.fullscreen = true; U.invalidate(); });
    const win = await inside();
    const f = await ev(page, () => {
      const b = document.querySelector(".fsview .pbody")?.getBoundingClientRect();
      const out = [".fsview .srow", "#keypad", "#lcd"].filter((q) => {
        const r = document.querySelector(q)?.getBoundingClientRect();
        return !b || !r || r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5;
      });
      return { out, lcdW: Math.round(document.getElementById("lcd").getBoundingClientRect().width) };
    });
    if (!win.ok || f.out.length || f.lcdW < 150) fsBad.push(`${w}x${h} ${JSON.stringify({ body: win.body, ...f })}`);
    await set(() => { const U = window.__uiCtx; U.S.fullscreen = false; U.invalidate(); });
  }
  await page.setViewportSize(back);
  await page.waitForTimeout(400);
  ok(`6 ${board}: the whole body fits at Max and at the top Custom zoom, ${FIT_SIZES.length} sizes, and the landscape fullscreen view`,
    !bad.length, bad.join("; "));
  ok(`6 ${board}: the portrait fullscreen view keeps its screen and keypad inside the body and the window, ${FS_PORTRAIT.length} sizes`,
    !fsBad.length, fsBad.join("; "));
}

// the keypad, the side keys (their hints too) and the HUD keep
// the page's own font; nothing in them may inherit the firmware's ("S75 …")
// or its crisp rendering (no smoothing, no synthesis)
const PAGE_FONT_PARTS = "#keypad, .aux-keys-left, .aux-keys-right, #hud";
const pageFontCheck = (page) => ev(page, (q) => {
  const bad = [];
  let n = 0;
  for (const part of document.querySelectorAll(q)) {
    for (const el of [part, ...part.querySelectorAll("*")]) {
      n++;
      const cs = getComputedStyle(el);
      const smooth = cs.getPropertyValue("-webkit-font-smoothing");
      if (/S75/.test(cs.fontFamily) || smooth === "none" || cs.fontSynthesis === "none") {
        bad.push(`${el.id || el.className || el.tagName}: ${cs.fontFamily} / ${smooth} / ${cs.fontSynthesis}`);
      }
    }
  }
  return { n, bad: bad.slice(0, 5), count: bad.length };
}, PAGE_FONT_PARTS);
{
  const page = await open(DESK);
  const f = await pageFontCheck(page);
  ok(`8 before Start: the keypad, side keys and HUD keep the page's font (${f.n} elements)`, f.n > 50 && !f.count, JSON.stringify(f));
  await page.context().close();
}

/* ---------------- boot ---------------- */
if (!process.env.SKIP_BOOT) {
  const fullflash = FLASH ? flashFiles(FLASH) : [(await import("../lib/testflash.mjs")).fullflash];
  const page = await open(PHONE);
  await bootOwnFlash(page, fullflash);
  ok("boot: the picked fullflash is detected as a Siemens phone", /^siemens-/.test((await ui(page)).device), (await ui(page)).device);
  const seenWait = await page.waitForSelector(".pwbox", { timeout: 10000 }).then(() => true, () => false);
  ok("4.6 Start shows Please wait with Stop", seenWait && await page.locator(sel("stop")).isVisible());
  // once qemu is up (the module takes keys) and before the phone's first
  // frame, the state is "booting"
  await page.waitForFunction(() => window.__qemu?._wasm_send_key || window.__uiCtx.B.s.firstFrameV != null,
    null, { timeout: 120000 }).catch(() => {});
  const early = await ev(page, () => ({
    qemu: !!window.__qemu?._wasm_send_key, firstFrame: window.__uiCtx.B.s.firstFrameV,
    state: window.__ui.state, phase: window.__uiCtx.phase(),
  }));
  ok("test hooks: __ui.state is booting once qemu is up, before the first frame",
    early.qemu && early.firstFrame == null && early.state === "booting" && early.phase === "starting", JSON.stringify(early));

  // no slow warning while the clock is still banked: the guest is seconds
  // into its own clock, so it certainly is now
  const banked = await page.waitForFunction(() => window.__ui.bank === "banked", null, { timeout: 15000 })
    .then(() => true, () => false);
  if (!banked) ok("6 the clock is banked during the boot", false, `bank is "${(await ui(page)).bank}"`);
  else {
    const recover = await slowHost(page);
    const under = await page.waitForFunction(() => window.__hud.diagnostics().avg10s.vratio < 0.8, null, { timeout: 30000 })
      .then(() => true, () => false);
    await page.waitForTimeout(4000);      // longer than the 3 s hysteresis
    ok("6 no slow warning while the clock is still banked",
      under && await ev(page, () => window.__ui.bank === "banked" && !window.__ui.slow));
    await recover();
  }

  await page.waitForFunction(() => window.__ui.state === "running", null, { timeout: 180000 });
  await page.waitForTimeout(1500);
  ok("4.7 the first frame ends Booting: Running", await ev(page, () =>
    window.__uiCtx.phase() === "running" && !document.querySelector(".pwbox")));
  ok("5 phone: the status bar is over the phone body, 46px", await ev(page, () => {
    const b = document.querySelector(".stbar").getBoundingClientRect();
    return Math.round(b.height) === 46 && !!document.querySelector(".pbody");
  }));
  const rt0 = await ev(page, () => document.querySelector(".stbar .rt").textContent);
  await page.waitForTimeout(2200);
  const rt1 = await ev(page, () => document.querySelector(".stbar .rt").textContent);
  ok("6 the run time ticks: " + rt1, /^\d+:\d\d$/.test(rt1) && rt1 !== rt0, `${rt0} -> ${rt1}`);
  const c = await barCentre(page, ".stbar");
  ok("5 phone: the run time is centred on the bar (within 1px) or between the groups where it does not fit",
    c && (c.off <= 1 || c.free), JSON.stringify(c));
  ok("5 phone: no number without the relay, the GSM state in the signal picture", await ev(page, () =>
    !document.querySelector(".stbar .num") && !!document.querySelector('.stbar [aria-label^="Network: "]')));
  ok("6 the LCD is the model's screen to a screen reader", await ev(page, () =>
    document.getElementById("lcd").getAttribute("role") === "img" && / screen$/.test(document.getElementById("lcd").getAttribute("aria-label"))));
  ok("6 the keypad and LCD sit in the phone body", await ev(page, () => {
    const body = document.querySelector(".pbody");
    return body.contains(document.getElementById("lcd")) && body.contains(document.getElementById("keypad"));
  }));
  {
    const f = await pageFontCheck(page);
    ok(`8 running: the keypad, side keys and HUD keep the page's font (${f.n} elements, none in an S75 font or unsmoothed)`,
      f.n > 50 && !f.count, JSON.stringify(f));
  }
  ok("6 the keypad fits the window", await ev(page, () =>
    document.getElementById("keypad").getBoundingClientRect().bottom <= innerHeight + 0.5));
  await fitChecks(page, "S75");
  // F6 is the phone's play key while the guest runs; F5 stays the browser's
  ok("6 F6 is a phone key while the guest runs, F5 the browser's", await ev(page, () => {
    // a release goes through the timed queue (the page's minimum hold)
    const m = window.__qemu, send = m._wasm_send_key, after = m._wasm_send_key_after, sent = [];
    m._wasm_send_key = (k, d) => { sent.push([k, d]); };
    m._wasm_send_key_after = (k, d) => { sent.push([k, d]); };
    try {
      const taken = (code) => {
        const e = new KeyboardEvent("keydown", { code, key: code, bubbles: true, cancelable: true });
        document.body.dispatchEvent(e);
        document.body.dispatchEvent(new KeyboardEvent("keyup", { code, key: code, bubbles: true }));
        return e.defaultPrevented;
      };
      return !taken("F5") && taken("F6") && JSON.stringify(sent) === "[[64,1],[64,0]]";
    } finally { m._wasm_send_key = send; m._wasm_send_key_after = after; }
  }));
  ok("6 GSM: the cell knows the phone, no GPRS link dialled", await ev(page, () =>
    window.__ui.gsm.known && window.__ui.gprs.state === "idle"));

  // the controls
  await page.click(sel("open-controls"));
  await page.waitForTimeout(300);
  // the first row is Stop, with Pause before it where the engine can hold
  // the guest (a wasm with wasm_pause)
  const firstRow = await ev(page, () => {
    const c = document.getElementById("ui-controls");
    const first = c?.querySelector(".sbi > *");
    const tests = first?.dataset.test ? [first.dataset.test] : [...(first?.children ?? [])].map((e) => e.dataset.test);
    return c && { got: tests.join(), want: window.__uiCtx.B.s.pauseSupported ? "pause,stop" : "stop" };
  });
  ok("4.7 the controls open from the status bar, Stop first (after Pause where there is one)",
    firstRow && firstRow.got === firstRow.want, JSON.stringify(firstRow));
  ok("4.7 the controls' close is labelled", await ev(page, () =>
    document.querySelector('#ui-controls [aria-label="Close the controls"]') != null));
  if (await ev(page, () => window.__uiCtx.B.s.pauseSupported)) {
    const pauseState = () => ev(page, () => ({ paused: !!window.__uiCtx.B.s.paused, controls: !!document.getElementById("ui-controls") }));
    await page.click(sel("pause"));
    await page.waitForTimeout(300);
    const held = await pauseState();
    ok("4.7 Pause holds the phone and leaves the controls open", held.paused && held.controls, JSON.stringify(held));
    await page.click(sel("pause"));
    await page.waitForTimeout(300);
    const back = await pauseState();
    ok("4.7 Resume runs it again and closes the controls, back to the phone", !back.paused && !back.controls, JSON.stringify(back));
    await page.click(sel("open-controls"));
    await page.waitForTimeout(300);
  }
  ok("4.11 the Screen zoom row reads Max", /Screen zoom\s*Max/.test(await rowLoc(page, "Screen zoom").innerText()));
  await clickRow(page, "Screen zoom");
  ok("6 zoom: Max names its percentage in device pixels", /\d+%/.test(await ev(page, () => document.getElementById("ui-zoom").innerText)));
  await softKey(page, "Back");
  await clickRow(page, "Export");
  // what a run offers to download: the flash, no EFA sidecar on a Siemens
  // phone (LG only), no card image without a card
  const offered = () => ev(page, () => [...document.querySelectorAll('[data-test^="save-"]')]
    .filter((e) => e.offsetParent).map((e) => e.dataset.test).sort().join());
  const runOffers = await offered();
  ok("export: a Siemens run without a card offers the flash only", runOffers === "save-flash", runOffers);
  const dl = page.waitForEvent("download", { timeout: 10000 }).then((d) => d.suggestedFilename(), () => null);
  await page.locator(sel("save-flash")).click();
  const fname = await dl;
  ok("4.7 the flash downloads while running: " + fname, /\.bin$/.test(fname ?? ""));
  await softKey(page, "Back");

  // the HUD with a live guest
  await ev(page, () => window.__uiCtx.B.setHud(true));
  await page.waitForTimeout(1500);
  ok("hud: with a live guest, line 1 is speed, MIPS, fps", await ev(page, () =>
    !document.getElementById("hud").hidden && /\d+\.\d\d× .*MIPS.*fps/.test(document.getElementById("hud-metrics").textContent)));
  const h0 = await ev(page, () => document.getElementById("hud-metrics").textContent);
  await page.waitForTimeout(700);
  const env = await ev(page, () => document.getElementById("hud-env").textContent.trim());
  ok("hud: line 2 is the environment: " + env,
    new RegExp(`^${UA_OS} · Chrome \\d+ · \\d+c( · \\d+ GB)?( · isolated)?$`).test(env));
  ok("hud: it updates at 2 Hz", (await ev(page, () => document.getElementById("hud-metrics").textContent)) !== h0);
  // the HUD is an overlay on the screen box: a screenshot is the canvas
  // alone, at its own size, not the box with the HUD over it
  {
    const shotDl = page.waitForEvent("download", { timeout: 10000 }).catch(() => null);
    await page.locator(`${sel("screenshot")}:visible`).first().click();
    const d = await shotDl;
    const png = d ? await readFile(await d.path()) : null;
    const got = png && png.readUInt32BE(12) === 0x49484452 ? [png.readUInt32BE(16), png.readUInt32BE(20)] : null;
    const want = await ev(page, () => {
      const c = document.getElementById("lcd"), r = c.getBoundingClientRect();
      return { canvas: [c.width, c.height], box: [Math.round(r.width * devicePixelRatio), Math.round(r.height * devicePixelRatio)] };
    });
    ok("hud: a screenshot with the HUD on is the LCD canvas alone: " + (d?.suggestedFilename() ?? "no download"),
      /\.png$/.test(d?.suggestedFilename() ?? "") && JSON.stringify(got) === JSON.stringify(want.canvas),
      `PNG ${got} vs canvas ${want.canvas} (box ${want.box})`);
  }
  await ev(page, () => window.__uiCtx.B.setHud(false));
  ok("hud: off hides it", await ev(page, () => document.getElementById("hud").hidden));

  // recording: Record video in the controls, the bar while it runs, Stop
  // recording hands over the file
  const recSupported = await ev(page, () => window.__uiCtx.B.s.recSupported);
  if (!recSupported) ok("record: this browser can record the screen", false);
  else {
    const live = () => ev(page, () => document.getElementById("live-region").textContent);
    await page.locator(`${sel("record")}:visible`).first().click();
    const started = await page.waitForFunction(() => window.__uiCtx.B.s.recording, null, { timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(300);
    ok("record: Record video starts a capture, the button turns into Stop recording", started && await ev(page, () =>
      document.querySelector('#ui-controls [data-test="record"]')?.getAttribute("aria-label") === "Stop recording"),
      await ev(page, () => document.querySelector('#ui-controls [data-test="record"]')?.outerHTML.slice(0, 200)));
    ok("record: start is announced", (await live()) === "Recording started", await live());
    // Esc only with a screen open over the phone: with none it is the
    // phone's End key, which at the idle screen crashes the S75
    const open = (await st(page)).layers;
    if (open.length) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
      ok("6 Esc closes the controls", (await st(page)).layers.length === open.length - 1,
        `${JSON.stringify(open)} -> ${JSON.stringify((await st(page)).layers)}`);
    } else ok("6 the controls are open to close with Esc", false, "no layer open");
    await toBase(page);
    ok("record: while it records, the status bar is the recording bar: time and Stop recording", await ev(page, () => {
      const bar = document.querySelector(".stbar.recbar");
      return !!bar && /^\d+:\d\d$/.test(bar.querySelector(".rt")?.textContent ?? "")
        && [...bar.querySelectorAll("button")].some((b) => b.textContent === "Stop recording");
    }), await ev(page, () => document.querySelector(".stbar")?.innerText.replace(/\s+/g, " ")));
    await page.waitForTimeout(1500);
    const recDl = page.waitForEvent("download", { timeout: 15000 }).catch(() => null);
    await page.locator(".stbar.recbar button", { hasText: /^Stop recording$/ }).click();
    const d = await recDl;
    const size = d ? (await stat(await d.path())).size : 0;
    ok("record: Stop recording downloads the video: " + (d?.suggestedFilename() ?? "no download"),
      /^siemens-[\w-]+-\d{8}-\d{6}\.(mp4|webm)$/.test(d?.suggestedFilename() ?? "") && size > 1000, `${size} bytes`);
    await page.waitForTimeout(500);
    ok("record: save is announced, the status bar is back", (await live()) === "Recording saved" && await ev(page, () =>
      !window.__uiCtx.B.s.recording && !!document.querySelector(".stbar") && !document.querySelector(".stbar.recbar")),
      await live());
  }
  await toBase(page);
  await page.waitForTimeout(400);

  // desktop, mid-run
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(600);
  ok("3 desktop while running: the two panels, the body and the top bar", await ev(page, () =>
    !!document.querySelector(".topbar") && !!document.getElementById("ui-runpanel") && !!document.getElementById("ui-setup")
    && !!document.querySelector(".deskbody .pbody")));
  const tc = await barCentre(page, ".topbar");
  ok("5 desktop: separator, run time with name and separator centred on the bar", tc && tc.off <= 1, JSON.stringify(tc));
  // the bar is as wide as the body (owner), to the even pixel
  ok("5 desktop: the bar is as wide as the body, centred over it", await ev(page, () => {
    const t = document.querySelector(".topbar").getBoundingClientRect(), b = document.querySelector(".deskbody .pbody").getBoundingClientRect();
    return Math.abs(t.width - b.width) <= 1.5 && Math.abs((t.left + t.right) / 2 - (b.left + b.right) / 2) <= 1;
  }), JSON.stringify(await ev(page, () => [document.querySelector(".topbar").getBoundingClientRect().width, document.querySelector(".deskbody .pbody").getBoundingClientRect().width])));

  // the slow warning, once the clock is no longer banked (the boot covers the
  // banked half): the run panel's title says it while the host keeps the
  // guest under 0.80x for 3 s, and stops once it keeps up again
  {
    const runTitle = () => ev(page, () => document.querySelector("#ui-runpanel .tn")?.textContent ?? null);
    const speed = () => ev(page, () => window.__hud.diagnostics().avg10s.vratio);
    const unbanked = await page.waitForFunction(() => window.__ui.bank !== "banked", null, { timeout: 180000 })
      .then(() => true, () => false);
    const recover = await slowHost(page);
    const slow = unbanked && await page.waitForFunction(() => window.__ui.slow, null, { timeout: 30000 })
      .then(() => true, () => false);
    await page.waitForTimeout(600);
    const during = await runTitle();
    ok("6 slow: under 0.80x for 3 s the title reads Running m:ss · slow",
      slow && /^Running \d+:\d\d · slow$/.test(during ?? ""), `bank ${(await ui(page)).bank}, v/wall ${await speed()}, title "${during}"`);
    await recover();
    const back = await page.waitForFunction(() => !window.__ui.slow, null, { timeout: 40000 })
      .then(() => true, () => false);
    await page.waitForTimeout(600);
    const after = await runTitle();
    ok("6 slow: and the warning clears once it keeps up again",
      back && /^Running \d+:\d\d$/.test(after ?? ""), `v/wall ${await speed()}, title "${after}"`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);

  // Stop: asked, then Phone stopped
  await pressStop(page);
  await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 });
  await page.waitForTimeout(800);
  ok("4.13 Stop asks, then Phone stopped with Restart and Launch another phone", await ev(page, () =>
    window.__uiCtx.phase() === "stopped" && !!document.querySelector('[data-test="restart"]') && !!document.querySelector('[data-test="launch-another"]')));
  ok("4.13 the stopped run's flash is still there to save", await ev(page, () => window.__uiCtx.B.flashSize() > 0));
  const stoppedOffers = await offered();
  ok("export: Phone stopped offers the flash and the last screen, no EFA, no card",
    stoppedOffers === "save-flash,save-screen", stoppedOffers);
  await page.click(sel("restart"));
  const again = await page.waitForFunction(() => window.__ui.state === "running", null, { timeout: 180000 }).then(() => true, () => false);
  ok("4.13 Restart runs the phone again from its own flash", again && await ev(page, () => window.__uiCtx.phase() === "running"));
  await pressStop(page);
  await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 });
  await page.waitForTimeout(500);
  await page.click(sel("launch-another"));
  await page.waitForTimeout(300);
  ok("4.13 Launch another phone is back at Phone emulator", (await st(page)).phase === "idle"
    && await page.locator(sel("start")).isVisible());

  // the same image with the GSM network off: the status bar says so. It runs
  // with a memory card folder (an OPFS one, as tools/checks/cardfoldercheck.mjs
  // does), whose sync writes [card] lines into the serial log: the S75
  // prints nothing there itself, so this is the run with lines to count.
  await ev(page, async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("uiacc-card", { recursive: true }).catch(() => {});
    const dir = await root.getDirectoryHandle("uiacc-card", { create: true });
    const w = await (await dir.getFileHandle("hello.txt", { create: true })).createWritable();
    await w.write("on the card");
    await w.close();
    window.showDirectoryPicker = async () => dir;
  });
  const picked = await ev(page, () => window.__uiCtx.B.pickCardFolder());
  await setSettings(page, { gsm: false });
  await pressStart(page);
  await page.waitForFunction(() => window.__ui.state === "running", null, { timeout: 180000 });
  await page.waitForTimeout(800);
  ok("4.8 a run without the GSM network: Network off", await ev(page, () =>
    !!document.querySelector('.stbar [aria-label="Network: off"]') && window.__ui.gprs.state === "off"));
  await pressStop(page);
  await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 });
  await page.waitForFunction(() => window.__uiCtx.phase() === "stopped", null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(800);
  const serial = await ev(page, () => ({
    row: document.querySelector('[data-test="serial-log"] .rv')?.textContent ?? null,
    lines: window.__uiCtx.B.s.serialLines,
    card: window.__uiCtx.B.serialAll().split("\n").filter((l) => /^\[card\]/.test(l)).length,
  }));
  ok("4.13 Phone stopped: the serial log row counts the run's lines (its [card] lines here)",
    picked === "ok" && /^[1-9]\d* lines?$/.test(serial.row ?? "") && parseInt(serial.row) === serial.lines && serial.card > 0,
    JSON.stringify({ picked, ...serial }));
  await page.context().close();
}

/* ---------------- an LG board fits too (its keypad differs) ---------------- */
if (!process.env.SKIP_BOOT) {
  let files = null;
  try { files = flashFiles("ke800"); await stat(files[0]); } catch { files = null; }
  if (!files) ok("6 KE800: the body fits (needs fullflashes/KE800-v11b.bin)", false, "no KE800 fullflash");
  else {
    const page = await open(DESK);
    await bootOwnFlash(page, files);
    const up = await page.waitForFunction(() => window.__uiCtx.phase() === "running", null, { timeout: 180000 }).then(() => true, () => false);
    if (!up) ok("6 KE800: the body fits", false, "it didn't reach Running");
    else { await page.waitForTimeout(1500); await fitChecks(page, "KE800"); }
    await page.context().close();
  }
}

await browser.close();
console.log(`\n${count - fails}/${count} checks passed`);
process.exit(fails ? 1 : 0);
