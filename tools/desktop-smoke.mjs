// The desktop shell end to end (desktop/, doc/native-ui.md): Electron with
// the page and a native qemu, driven as a user drives the page
// (tools/lib/page.mjs).
//
//   xvfb-run -a node tools/desktop-smoke.mjs [--qemu PATH] [--flash FILE]
//       [--secs 120] [--keep]
//
// --qemu defaults to build/qemu-native-build's binary (it needs -display
// page), --flash to tools/testflash.local.json's fullflash (an S75 dump: the
// key check presses that phone's keys). The shell runs with -audio none and
// Chromium's sandbox off (a container has no setuid sandbox).
//
// PASS when: the shell's qemu answers the caps probe; an own fullflash boots
// to a drawn LCD with the guest clock running; a timed key sequence is
// taken, spaced in guest time (the typing path); the serial log is tapped;
// Export ▸ Flash saves the run's flash; Stop ends the run with exit code 0;
// Restart boots again; and the page never fetched the wasm engine. --keep
// saves tools/desktop-smoke-running.png and tools/desktop-smoke.png.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/argv.mjs";
import { pressStart, pressStop, sel } from "./lib/page.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const a = parseArgs(process.argv.slice(2), { values: ["qemu", "flash", "secs"], flags: ["keep"] });
const QEMU = path.resolve(a.opt("qemu", path.join(ROOT, "build", "qemu-native-build", "qemu-system-arm")));
const FLASH = path.resolve(ROOT, a.opt("flash", (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "testflash.local.json"), "utf8")).fullflash; }
  catch { return "fullflashes/s75_working20060710172101.bin"; }
})()));
const SECS = Number(a.opt("secs", "120"));
const ELECTRON = path.join(ROOT, "desktop", "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

// The app is started here and attached to over CDP once its window's page
// exists: a debugger that attaches while the window is being created (as
// Playwright's _electron.launch does) hangs it now and then.
async function launchApp(env) {
  const proc = spawn(ELECTRON, ["--no-sandbox", "--remote-debugging-port=0", path.join(ROOT, "desktop")],
    { env, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  const ws = await new Promise((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error("Electron printed no DevTools address in 60 s")), 60000);
    proc.stderr.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    exited.then((code) => reject(new Error(`Electron exited (${code}): ${err.trim().split("\n").pop()}`)));
  });
  const http = ws.replace(/^ws:\/\/([^/]+)\/.*$/, "http://$1");
  for (const t0 = Date.now(); ;) {
    const list = await fetch(`${http}/json/list`).then((r) => r.json()).catch(() => []);
    if (list.some((x) => x.type === "page" && x.url.startsWith("app://localhost/"))) break;
    if (Date.now() - t0 > 60000) throw new Error("the app's window never loaded its page");
    await new Promise((r) => setTimeout(r, 100));
  }
  const browser = await chromium.connectOverCDP(ws, { timeout: 60000 });
  const page = browser.contexts()[0].pages().find((p) => p.url().startsWith("app://localhost/"));
  // SIGTERM quits the app the usual way, so its runs are cleaned up
  const close = async () => {
    await browser.close().catch(() => {});
    proc.kill("SIGTERM");
    const t = setTimeout(() => proc.kill("SIGKILL"), 10000);
    await exited;
    clearTimeout(t);
  };
  return { page, close };
}

const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "pmb887x-smoke-dl-"));
const app = await launchApp({ ...process.env, PMB_QEMU: QEMU, PMB_AUDIO: "none" });
let page = null;
try {
  page = app.page;
  const wasmFetches = [];
  page.on("request", (r) => { if (/qemu-system-arm\.(wasm|js)/.test(r.url())) wasmFetches.push(r.url()); });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.waitForFunction(() => window.__uiCtx?.S, null, { timeout: 30000 });

  const info = await page.evaluate(() => window.pmbNative.caps());
  check("caps probe", info && info.version === 1, `version ${info?.version} caps 0x${(info?.caps ?? 0).toString(16)}`);

  // Playwright sends no file over 50 MB to a browser it reached over CDP, so
  // the picker gets the path itself (the app runs on this machine)
  await page.waitForSelector(sel("fullflash-input"), { state: "attached", timeout: 30000 });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: sel("fullflash-input") });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [FLASH] });
  await cdp.detach();
  await page.waitForFunction(() => window.__ui?.mode === "own" && window.__ui.ready, null, { timeout: 30000 });
  const t0 = Date.now();
  await pressStart(page);
  const drew = await page.waitForFunction(() => window.__uiCtx.B.s.firstFrameV != null && window.__ui.state === "running",
    null, { timeout: SECS * 1000 }).then(() => true, () => false);
  check("boots to a drawn LCD", drew, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (!drew) throw new Error("no first frame: " + JSON.stringify(await page.evaluate(() => window.__ui)));

  // the splash, then the phone's own screen: wait until the LCD is not all one colour
  const lit = await page.waitForFunction(() => {
    const c = document.getElementById("lcd");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return true;
    return false;
  }, null, { timeout: SECS * 1000, polling: 500 }).then(() => true, () => false);
  check("the LCD shows a picture", lit);

  const v0 = await page.evaluate(() => window.__qemu._wasm_vclock());
  await page.waitForTimeout(2000);
  const v1 = await page.evaluate(() => window.__qemu._wasm_vclock());
  check("the guest clock runs", v1 > v0, `${((v1 - v0) / 1e9).toFixed(2)} guest s in 2 s`);

  const keys = await page.evaluate(async () => {
    const m = window.__qemu;
    if (!m._wasm_send_key_after) return { skipped: true };
    const v0 = m._wasm_vclock();
    // "#" pressed and released twice, 100 ms of guest time apart
    for (const down of [1, 0, 1, 0]) m._wasm_send_key_after(43, down, 100000);
    const t = performance.now();
    while (m._wasm_keys_queued() && performance.now() - t < 10000) await new Promise((r) => setTimeout(r, 5));
    return { queued: m._wasm_keys_queued(), spent: (m._wasm_key_last_at() - v0) / 1e6 };
  });
  check("timed keys are taken, spaced in guest time", keys.skipped || (keys.queued === 0 && keys.spent >= 300),
    keys.skipped ? "the qemu has no timed keys" : `last edge ${keys.spent.toFixed(0)} guest ms after sending`);

  // the firmware prints nothing on a plain boot: the tap on the log is what
  // the serial view and the Firmware EXIT report need (page-proto-check.mjs
  // checks the channel itself)
  check("the serial log is tapped", await page.evaluate(() => window.__ui.serialTap === true));
  if (a.flag("keep")) await page.screenshot({ path: path.join(ROOT, "tools", "desktop-smoke-running.png") });

  // attached over CDP, Playwright takes the page's downloads: the run's
  // flash comes back from the run directory in pieces and is saved through
  // the page's download
  const flashSize = fs.statSync(FLASH).size;
  const download = page.waitForEvent("download", { timeout: 30000 });
  await page.evaluate(() => window.__uiCtx.B.saveFlash());
  const saved = await download.then(async (d) => {
    const to = path.join(downloads, d.suggestedFilename());
    await d.saveAs(to);
    return fs.statSync(to).size === flashSize ? d.suggestedFilename() : null;
  }, () => null);
  check("Export ▸ Flash saves the run's flash", saved, saved ?? `no download of ${flashSize} bytes`);

  await pressStop(page);
  const stopped = await page.waitForFunction(() => window.__ui.state === "idle" && window.__ui.exitCode != null,
    null, { timeout: 30000 }).then(() => true, () => false);
  const code = await page.evaluate(() => window.__ui.exitCode);
  check("Stop ends the run cleanly", stopped && code === 0, `exit code ${code}`);

  await page.locator(`${sel("restart")}:visible`).first().click({ timeout: 10000 });
  const again = await page.waitForFunction(() => window.__uiCtx.B.s.firstFrameV != null && window.__ui.state === "running",
    null, { timeout: SECS * 1000 }).then(() => true, () => false);
  check("Restart boots the run's flash again", again);
  if (again) {
    await pressStop(page);
    await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).catch(() => {});
  }

  check("the wasm engine was never fetched", wasmFetches.length === 0, wasmFetches.join(" "));
} catch (e) {
  check("no unexpected error", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  if (a.flag("keep") && page) await page.screenshot({ path: path.join(ROOT, "tools", "desktop-smoke.png") }).catch(() => {});
  await app.close().catch(() => {});
  fs.rmSync(downloads, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `FAIL (${failed.length} of ${results.length})` : `PASS (${results.length} checks)`);
process.exit(failed.length ? 1 : 0);
