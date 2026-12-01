// A Siemens firmware EXIT, end to end: boot an image that crashes and check
// the page does what receiving a crash dump on the serial port should do —
// stop the guest, beep, and leave the parsed dump over the last screen on
// Phone stopped, kept (window.__ui.exit) until the next Start.
//
//   node tools/checks/exitcheck.mjs                 # fullflashes/BROKEN)S66_no_recalc.bin
//   node tools/checks/exitcheck.mjs <flash> <board> # any image that EXITs
//   node tools/checks/exitcheck.mjs --inject        # the recorded EL71 dump, written
//                                            # into a healthy guest's log
//
// --inject takes the same path from the page's side (the poll reads MEMFS
// either way) and costs a boot instead of a crash, so it is the check that
// runs without an image that happens to be broken.
//
// A crashing image boots with the Siemens keys "Run as is": the page's
// default recalculation repairs the broken S66's keys, and it never EXITs.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { flashPath } from "../lib/boards.mjs";
import { bootOwnFlash, bounded, leaveStopped, pageCall, pressStart } from "../lib/page.mjs";
import { resultPath } from "../lib/results.mjs";

const PORT = process.env.PORT || "8080";
// SERIAL_POLL=1 takes the page's fallback path (no FS tap) through the same
// checks — the one thing about it that must keep working is this
const POLL = process.env.SERIAL_POLL === "1";
const URL_ = `http://127.0.0.1:${PORT}/` + (POLL ? "?serialpoll=1" : "");
const INJECT = process.argv.includes("--inject");
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const FLASH = args[0] ?? flashPath("s66-broken");
const DEVICE = args[1] ?? "siemens-s65";
const BOOT_TIMEOUT = Number(process.env.BOOT_TIMEOUT || 600) * 1000;

let fails = 0, count = 0, pageErrors = 0;
function ok(name, cond, extra = "") {
  count++;
  if (!cond) fails++;
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  — " + extra : ""}`);
}

// The trace framing the phones print (see serialMessages() in site/app.js):
// FF FE, a big-endian length, that length with its low bit flipped, text.
function frame(msg) {
  const body = [...msg].map((c) => c.charCodeAt(0));
  const n = body.length;
  return [0xff, 0xfe, n >> 8, n & 0xff, (n ^ 1) >> 8, (n ^ 1) & 0xff, ...body];
}
const RECORDED = [
  ">>EXIT<<", "ExitType: Processor Exit", "ExitCode: 0x0206",
  "FILE: Prefetch_Abort!", "At address: 0xA068C7A8",
  "ExitString: Address: 0xA068C7A8", "CepId: 0x430F",
  "CepName: DDL_HANDLER", "CPSR: 0x20000110", "Checksum: 0x0000",
].flatMap(frame);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
page.on("pageerror", (e) => { pageErrors++; console.log("PAGEERROR", String(e).slice(0, 300)); });
// every call into the page is bounded: a frozen main thread fails the check
// instead of hanging it. Playwright's own timeouts do not do that: a 20 s
// waitForFunction on a frozen page came back after 199 s.
const ev = (fn, arg) => pageCall(page.evaluate(fn, arg), "evaluate");
const waitFor = (fn, ms) => pageCall(page.waitForFunction(fn, null, { timeout: ms }), "wait", ms + 5000);
const shot = (target, file) => pageCall(target.screenshot({ path: resultPath(file) }), `screenshot ${file}`, 35000);

// the beep leaves no trace in a headless run; record the oscillator instead
await page.addInitScript(() => {
  const Real = window.AudioContext;
  window.__beeps = [];
  if (!Real) return;
  window.AudioContext = class extends Real {
    createOscillator() {
      const osc = super.createOscillator();
      const start = osc.start.bind(osc), stop = osc.stop.bind(osc);
      osc.start = (t) => { window.__beeps.push({ type: osc.type, freq: osc.frequency.value, start: t }); start(t); };
      osc.stop = (t) => { const b = window.__beeps.at(-1); if (b) b.stop = t; stop(t); };
      return osc;
    }
  };
});

await page.goto(URL_, { waitUntil: "networkidle", timeout: 120000 });
const flash = INJECT ? (await import("../lib/testflash.mjs")).fullflash : FLASH;
// the device is picked once detection has landed, as a user would; the
// keys mode exists only for a Siemens board
const t0 = await bootOwnFlash(page, flash, INJECT ? {} : { device: DEVICE, siemensMode: "as-is" });
const asIs = !INJECT && await ev(() => window.__uiCtx.B.s.siemensKeys && window.__uiCtx.B.s.siemensMode === "as-is");
console.log(`booting ${flash} as ${await ev(() => window.__ui.device)}`
  + (asIs ? ", keys as is" : "") + (INJECT ? " (dump injected once it is up)" : ""));

const serialTail = (n) => ev((n) => window.__uiCtx.B.serialAll().slice(-n), n);

if (INJECT) {
  await waitFor(() => window.__ui.state === "running", BOOT_TIMEOUT);
  // let the phone actually draw something first, so Phone stopped has a last
  // screen to put the dump over (bounded — plenty of firmware crashes first)
  const lit = await waitFor(() => {
    const c = document.querySelector('[data-test="lcd"]');
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
    return n > d.length / 4 / 20;      // 5% of the panel
  }, Number(process.env.LIT_WAIT || 300) * 1000)
    .then(() => true).catch(() => false);
  console.log(lit ? "the screen is lit; injecting" : "nothing drawn yet; injecting anyway");
  // appended through the FS, which is exactly where the guest's own writes
  // land — the page's tap sees it as one more thing the phone printed
  await ev((bytes) => {
    const FS = window.__qemu.FS;
    const at = FS.stat("/serial.log").size;
    const stream = FS.open("/serial.log", "a");
    FS.write(stream, new Uint8Array(bytes), 0, bytes.length, at);
    FS.close(stream);
  }, RECORDED);
}

const seen = await waitFor(() => window.__ui.exit, BOOT_TIMEOUT)
  .then(() => true).catch(() => false);
ok(`the dump is received (${Math.round((Date.now() - t0) / 1000)}s)`, seen);
if (!seen) {
  console.log("serial log so far:", await bounded(serialTail(400), "(the page did not answer)"));
  await bounded(browser.close(), undefined);
  process.exit(1);
}

/* ---- the report ---- */
const report = await ev(() => window.__ui.exit);
console.log(JSON.stringify(report));
ok(POLL ? "the fallback read the log instead" : "the page was pushed the bytes, not polling for them",
  await ev(() => window.__ui.serialTap) === !POLL);
ok("it is parsed into fields", Object.keys(report.fields).length >= 3,
  JSON.stringify(report.fields));
// x75 names the kind of exit ("Processor Exit"), x65 only prints the code
ok("there is a headline to put on it", !!(report.type ?? report.code),
  `${report.type} ${report.code}`);

/* ---- the run is over ---- */
const stopped = await waitFor(() => window.__ui.state === "idle", 120000)
  .then(() => true).catch(() => false);
ok("the emulator stopped itself", stopped, await ev(() => window.__ui.state));

/* ---- the beep ---- */
const beeps = await ev(() => window.__beeps);
ok("one short beep", beeps.length === 1 && beeps[0].stop - beeps[0].start < 0.2,
  JSON.stringify(beeps));

/* ---- Phone stopped: the last screen with the dump over it ---- */
await page.waitForSelector(".lastscr .exitpop", { timeout: 10000 }).catch(() => {});
const exitBox = () => ev(() => {
  const el = document.querySelector(".exitpop");
  const wrap = document.querySelector(".lastscr");
  const fields = el?.querySelector(".exf");
  if (!el || !wrap) return null;
  const card = el.getBoundingClientRect(), w = wrap.getBoundingClientRect();
  return {
    visible: card.width > 0 && card.height > 0,
    title: el.querySelector(".tb, [class*=title]")?.textContent?.trim() ?? el.innerText.split("\n")[0],
    // the headline without the <small> line under it
    head: [...(el.querySelector(".ehd .pt")?.childNodes ?? [])]
      .filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("").trim(),
    rows: el.querySelectorAll(".exf .er .k").length,
    text: el.innerText,
    inside: card.top >= w.top - 0.5 && card.bottom <= w.bottom + 0.5
      && card.left >= w.left - 0.5 && card.right <= w.right + 0.5,
    // the fields are the part that scrolls (.exf), not the card around them
    scrolled: !!fields && fields.scrollHeight > fields.clientHeight + 1,
    cardH: Math.round(card.height), wrapH: Math.round(w.height),
    screenImg: !!wrap.querySelector("img"),
  };
});
const panel = await exitBox();
ok("Phone stopped shows the dump over the last screen",
  !!panel?.visible && panel.inside && /Firmware EXIT/.test(panel.text), JSON.stringify(panel && { ...panel, text: undefined }));
ok("its headline is the exit's", panel?.head === String(report.type ?? report.code), panel?.head);
ok("a row per field", panel?.rows === Object.keys(report.fields).length - 1, // the type is the headline
  `${panel?.rows} rows, ${Object.keys(report.fields).length} fields`);
ok("and the phone's last screen is under it", !!panel?.screenImg);
// x75 opens the dump with ">>EXIT<<", x65 with "EXIT: <code>"
ok("the raw dump is still in the serial log", await ev((code) => {
  const log = window.__uiCtx.B.serialAll();
  return /(>>EXIT<<|EXIT: )/.test(log) && (!code || log.includes(code));
}, report.code), await serialTail(120));
if (panel) console.log(panel.text.split("\n").map((l) => "    " + l).join("\n"));

await shot(page, "exitcheck.png");
await shot(page.locator(".lastscr"), "exitcheck-lcd.png");

/* ---- and the same thing on the phone layout ---- */
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
const phone = await exitBox();
ok("it fits the phone layout's last screen too", !!phone?.visible && phone.inside && !phone.scrolled,
  phone ? `card ${phone.cardH}px of ${phone.wrapH}px, scrolled ${phone.scrolled}` : "no dump shown");
await shot(page.locator(".lastscr"), "exitcheck-lcd-phone.png");
await page.setViewportSize({ width: 1400, height: 950 });
await page.waitForTimeout(300);

/* ---- and a new run clears it ---- */
// back on Phone emulator the dump is still the page's (window.__ui.exit),
// though no longer shown, until Start
const dumpState = () => ev(() => ({
  phase: window.__uiCtx.phase(),
  exit: !!window.__ui.exit,
  shown: !!document.querySelector(".exitpop"),
}));
await leaveStopped(page);
await page.waitForTimeout(300);
const before = await dumpState();
ok("leaving Phone stopped keeps the dump until Start", before.phase === "idle" && before.exit && !before.shown,
  JSON.stringify(before));
await pressStart(page);
await waitFor(() => window.__ui.state !== "idle", 30000);
await page.waitForTimeout(300);
const after = await dumpState();
ok("Start clears the dump", !after.exit && !after.shown, JSON.stringify(after));

console.log(`\n${count - fails}/${count} checks passed` +
  (pageErrors ? `, ${pageErrors} page error${pageErrors > 1 ? "s" : ""} (FAIL)` : ""));
await bounded(browser.close(), undefined);
process.exit(fails || pageErrors ? 1 : 0);
