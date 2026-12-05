// Memory card folder check: a folder as the card (doc/web/sd-card.md), with the
// folder picker answered by an origin-private folder (OPFS) the check fills.
//
//   node tools/checks/cardfoldercheck.mjs [--dist dist] [--flash <id|image>]
//       [--boot 90] [--wait 120] [--port P (default $PORT, else 8080)] [--read-only]
//
// After --boot seconds a file is added to the folder, as an editor would, and
// "Refresh contents" is pressed: the card must hold the new file and the phone must
// read it again (state "in") within --wait seconds.
// --read-only: the folder is the Memory card screen's Read-only folder. The
// picker must be asked to read only, Refresh contents must ask first once
// the phone has written to the card (the S75 makes Pictures/ and Videos/ on
// it), and the folder must hold only its own files, during the run and
// after Stop, while the run's card image is still there to save.
// PASS = that, no firmware exit, no abort and no page error.
import { chromium } from "playwright-core";
import fs from "node:fs";
import { parseArgs } from "../lib/argv.mjs";
import { FULLFLASHES, flashFiles, withSidecar } from "../lib/boards.mjs";
import { bootOwnFlash, clickControl, pageCall, pressStop, setSettings, sel } from "../lib/page.mjs";

const { opt, flag } = parseArgs(process.argv.slice(2), {
  values: ["dist", "flash", "boot", "wait", "port"],
  flags: ["read-only"],
  usage: "node tools/checks/cardfoldercheck.mjs [--dist d] [--flash id|image] [--boot s] [--wait s] [--port P] [--read-only]",
});
const READ_ONLY = flag("read-only");
const DIST = opt("dist", "dist");
const PORT = opt("port", process.env.PORT || "8080");
const BOOT = Number(opt("boot", 90));
const WAIT = Number(opt("wait", 120));
const flashOpt = opt("flash", "");
const flash = flashOpt in FULLFLASHES ? flashFiles(flashOpt)
  : withSidecar(flashOpt || (await import("../lib/testflash.mjs")).fullflash);
for (const f of flash) if (!fs.existsSync(f)) throw new Error(`fullflash not found: ${f}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("crash", () => errors.push("page crashed"));
page.on("console", (m) => {
  const t = m.text();
  if (/Aborted\(|Assertion failed|RuntimeError/.test(t)) errors.push(t.slice(0, 200));
  if (/Card sync failed/.test(t)) errors.push(t.slice(0, 200));
  if (process.env.VERBOSE || /\[card\]/.test(t)) console.log("  page:", t.slice(0, 400));
});
await page.goto(`http://127.0.0.1:${PORT}/?dist=${DIST}`, { waitUntil: "domcontentloaded" });

const call = (fn, arg, what) => pageCall(page.evaluate(fn, arg), what);
// the folder: an OPFS directory with one file, handed out by the picker
await call(async () => {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry("cardfolder", { recursive: true }).catch(() => {});
  const dir = await root.getDirectoryHandle("cardfolder", { create: true });
  const w = await (await dir.getFileHandle("before.txt", { create: true })).createWritable();
  await w.write("on the card from the start");
  await w.close();
  window.showDirectoryPicker = async (o) => { window.__pickMode = o?.mode; return dir; };
  window.__cardFolder = dir;
}, null, "folder");
// Memory card > Folder: the picker the UI calls, answered by the stub above
await page.waitForFunction(() => window.__uiCtx?.B, null, { timeout: 30000 });
if (READ_ONLY) await setSettings(page, { cardReadOnly: true });
const picked = await call(() => window.__uiCtx.B.pickCardFolder(), null, "pick folder");
if (picked !== "ok") errors.push(`the folder was not taken (${picked})`);
const pickMode = await call(() => window.__pickMode, null, "pick mode");
if (pickMode !== (READ_ONLY ? "read" : "readwrite")) errors.push(`the picker was asked for ${pickMode}`);
await bootOwnFlash(page, flash);

const live = () => call(() => ({
  running: window.__ui?.state === "running",
  exit: window.__ui?.exit ? [window.__ui.exit.type, window.__ui.exit.code].join(" ") : "",
  card: !!window.__qemu?._wasm_card_state,
}), null, "run state");
const t0 = Date.now();
while (Date.now() - t0 < BOOT * 1000) {
  await sleep(2000);
  const s = await live();
  if (s.exit) { errors.push("firmware exit: " + s.exit); break; }
}
const s0 = await live();
if (!s0.running || !s0.card) errors.push(`not running with a card (${JSON.stringify(s0)})`);

// the card's files, read in the page with the page's own FAT reader
const cardFiles = () => call(async () => {
  const { readImage } = await import("/features/sdcard.js");
  return readImage(window.__qemu.FS.readFile("/data/card.img")).map((e) => e.path);
}, null, "card files");
// as the controls' Memory card status line words it
const cardText = () => call(() => {
  const B = window.__uiCtx.B, st = B.s.cardState;
  return st < 0 ? "Card: reading…" : "Card: " + B.cardStates[st];
}, null, "card state");

// everything in the folder, folders ending in "/"
const folderFiles = () => call(async () => {
  const out = [];
  const walk = async (dir, prefix) => {
    for await (const [name, h] of dir.entries()) {
      out.push(prefix + name + (h.kind === "directory" ? "/" : ""));
      if (h.kind === "directory") await walk(h, prefix + name + "/");
    }
  };
  await walk(window.__cardFolder, "");
  return out.sort();
}, null, "folder files");
const onlyOwn = async (when, own) => {
  const got = await folderFiles();
  if (got.join() !== own.join()) errors.push(`${when}: the read-only folder holds ${got.join(", ")}, not only ${own.join(", ")}`);
};

if (!errors.length) {
  console.log("card at boot:", (await cardFiles()).join(", "));
  if (READ_ONLY) {
    // past the 3 s a pull would have waited for the phone to be quiet
    await sleep(5000);
    const wrote = await call(() => window.__uiCtx.B.cardChanged(), null, "card changed");
    if (!wrote) console.log("note: the phone has not written to the card, Refresh contents will not ask");
    await onlyOwn("after boot", ["before.txt"]);
  }
  await call(async () => {
    const w = await (await window.__cardFolder.getFileHandle("added.txt", { create: true })).createWritable();
    await w.write("added while the phone ran");
    await w.close();
  }, null, "add file");

  // the question is expected from what the phone had written before the
  // click, and answered whenever it shows: a write in between still asks
  const mustAsk = READ_ONLY && await call(() => window.__uiCtx.B.cardChanged(), null, "card changed");
  await clickControl(page, "refresh-card", { timeout: 10000 });
  if (READ_ONLY) {
    const ask = page.locator(sel("refresh-confirm"));
    if (await ask.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false)) await ask.click();
    else if (mustAsk) errors.push("Refresh contents did not ask before dropping the phone's changes");
  }
  const t = Date.now();
  let files = [], st = "";
  do {
    await sleep(1000);
    files = await cardFiles();
    st = await cardText();
  } while ((!files.some((p) => /^added\.txt$/i.test(p)) || !/^Card: in\b/.test(st))
           && Date.now() - t < WAIT * 1000);
  const ok = files.some((p) => /^added\.txt$/i.test(p)) && /^Card: in\b/.test(st);
  console.log(`sync: ${ok ? "ok" : "FAIL"} in ${((Date.now() - t) / 1000).toFixed(1)} s (${st}; card: ${files.join(", ")})`);
  if (!ok) errors.push("the new file did not reach the phone");
}
const s1 = await live().catch((e) => ({ exit: String(e) }));
if (s1.exit) errors.push("firmware exit: " + s1.exit);
if (READ_ONLY && !errors.length) {
  await sleep(5000);
  await onlyOwn("after the refresh", ["added.txt", "before.txt"]);
  await pressStop(page);
  await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).catch(() => {});
  await sleep(3000);
  await onlyOwn("after Stop", ["added.txt", "before.txt"]);
  const size = await call(() => window.__uiCtx.B.cardSize(), null, "card size");
  const save = await page.locator(`${sel("save-card")}:visible`).count();
  if (!size || !save) errors.push(`after Stop the card image cannot be saved (size ${size}, Memory card buttons ${save})`);
}
await browser.close();
for (const e of errors) console.log("error:", e);
console.log(errors.length ? "FAIL" : "PASS");
process.exitCode = errors.length ? 1 : 0;
