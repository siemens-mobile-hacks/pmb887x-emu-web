// Custom board configs (Device ▸ Custom .toml board config), end to end:
// a file loaded through the Device screen is saved, picked, kept over a
// reload and booted by qemu; bad files are refused with a reason; a ✕
// removes one after asking.
//
//   node tools/checks/customboard.mjs [--port P (default $PORT, else 8080)] [--secs 40]
//
// The boot is the proof that matters: the test board renames the S75, and
// qemu prints "Board: <vendor> <model>" from the config it read, so the
// name in its log can only come from the loaded file. Exit 0 iff all pass.
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "../lib/argv.mjs";
import { flashFiles } from "../lib/boards.mjs";
import { leaveStopped, loadOwnFlash, pressStart, pressStop, sel, toBase } from "../lib/page.mjs";

const args = parseArgs(process.argv.slice(2), {
  values: ["port", "secs"],
  usage: "node tools/checks/customboard.mjs [--port P] [--secs 40]",
});
const PORT = args.opt("port", process.env.PORT || "8080");
const SECS = Number(args.opt("secs", 40));
const URL = `http://localhost:${PORT}/?tracebuf=1`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "customboard-"));
const file = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };
const GOOD = file("s75-bt.toml", `[board]\nvendor = "Siemens"\nmodel = "S75 BT"\nextends = "siemens-s75.toml"\n`);
const ESCAPES = file("escape.toml", `[board]\nextends = "../data/fullflash.bin"\n`);
const NOSCREEN = file("bare.toml", `[board]\nextends = "generic-pmb8876.toml"\n`);
const BROKEN = file("broken.toml", `[board]\nextends = "siemens-s75.toml"\nmodel "S75 BT"\n`);

let failed = 0;
function ok(what, pass, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"} ${what}${pass || !detail ? "" : ` — ${detail}`}`);
  if (!pass) failed++;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 400, height: 860 } });
page.on("pageerror", (e) => ok("no page error", false, e.message));
await page.goto(URL);
await page.evaluate(() => localStorage.removeItem("custom-boards"));
await page.reload();

const s = () => page.evaluate(() => {
  const B = window.__uiCtx.B;
  return { device: B.s.device ?? null, saved: B.boards().filter((b) => b.file), popups: window.__uiCtx.S.popups.map((p) => `${p.text} ${p.small ?? ""}`) };
});
const openDevice = async () => {
  await toBase(page);
  await page.evaluate(() => { window.__uiCtx.open("own"); window.__uiCtx.open("device", { from: "own" }); });
  await page.waitForSelector(sel("custom-board"));
};

await loadOwnFlash(page, flashFiles("s75"), { device: "siemens-s75" });
await openDevice();
const last = await page.evaluate(() => {
  const btn = document.querySelector('[data-test="custom-board"]');
  return btn.parentElement.lastElementChild === btn || btn.nextElementSibling == null;
});
ok("Custom .toml board config is the last thing in the Device list", last);

for (const [f, want] of [[ESCAPES, /names no phone here/], [NOSCREEN, /no screen/]]) {
  await page.setInputFiles(sel("board-input"), f);
  await page.waitForTimeout(300);
  const st = await s();
  ok(`${path.basename(f)} is refused, and says why`, st.popups.some((p) => want.test(p)) && !st.saved.length, JSON.stringify(st.popups));
  await page.evaluate(() => { window.__uiCtx.S.popups.length = 0; window.__uiCtx.invalidate(); });
}

await page.setInputFiles(sel("board-input"), GOOD);
await page.waitForTimeout(300);
let st = await s();
ok("a good file is saved and picked", st.device === "siemens-custom-s75-bt" && st.saved.length === 1
  && st.saved[0].label === "Siemens S75 BT" && st.saved[0].file === "s75-bt.toml", JSON.stringify(st));
ok("...the Device screen closed as for a pick", !(await page.locator("#ui-device").count()));
ok("...it keeps the S75's keypad", await page.evaluate(() => window.__uiCtx.B.s.kbd === "s75"));

await page.setInputFiles(sel("board-input"), GOOD);
await page.waitForTimeout(300);
ok("loading the same file again replaces it", (await s()).saved.length === 1);

await page.reload();
await loadOwnFlash(page, flashFiles("s75"));
await page.waitForFunction(() => window.__uiCtx?.B.boards().some((b) => b.file), null, { timeout: 15000 }).catch(() => {});
await page.evaluate(() => window.__uiCtx.B.setDevice("siemens-custom-s75-bt"));
await openDevice();
const top = await page.evaluate(() => {
  const labs = [...document.querySelectorAll("#ui-device .lab")].map((e) => e.textContent);
  return { labs, rows: document.querySelectorAll('[data-test="saved-board"]').length };
});
ok("after a reload it is still under Saved boards, above Phones",
  top.rows === 1 && top.labs.indexOf("Saved boards:") >= 0 && top.labs.indexOf("Saved boards:") < top.labs.indexOf("Phones:"), JSON.stringify(top));

await toBase(page);
await pressStart(page);
await page.waitForTimeout(SECS * 1000);
const run = await page.evaluate(() => ({
  state: window.__ui.state,
  log: (window.__qemulog ?? []).join("\n"),
  litAt: window.__hud.diagnostics().litAt,
  board: window.__hud.diagnostics().board?.file ?? null,
}));
ok("qemu booted the loaded file (Board: Siemens S75 BT)", /Board: Siemens S75 BT/.test(run.log), run.log.slice(-400));
ok(`...and the phone runs, its screen lit after ${SECS} s`, run.state === "running" && run.litAt != null, JSON.stringify({ state: run.state, litAt: run.litAt }));
ok("...diagnostics carry the board file", run.board === "s75-bt.toml", String(run.board));
await pressStop(page);
await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).catch(() => {});
await leaveStopped(page);

await openDevice();
await page.click(sel("remove-board"));
await page.click(sel("remove-confirm"));
await page.waitForTimeout(300);
st = await s();
ok("✕ then Remove takes it off the list and unpicks it", !st.saved.length && !st.device, JSON.stringify(st));
ok("...and out of storage", await page.evaluate(() => localStorage.getItem("custom-boards") === "[]"));

// what the page can't check, qemu does at Start: the stop names the file
await page.setInputFiles(sel("board-input"), BROKEN);
await page.waitForTimeout(300);
await toBase(page);
await pressStart(page);
await page.waitForFunction(() => window.__uiCtx.S.stopped, null, { timeout: 60000 }).catch(() => {});
const why = await page.evaluate(() => window.__uiCtx.S.stopped?.reason ?? null);
ok("a file qemu can't parse stops the run, naming the file and the line",
  why?.text === "The board config was refused." && /^broken\.toml: \(line 3\)/.test(why.small), JSON.stringify(why));

await browser.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
