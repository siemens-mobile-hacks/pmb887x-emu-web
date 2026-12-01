// E2E browser test: preset fullflash picker (download-on-Start -> cache -> boot).
//   node tools/checks/preset-web.mjs
// Requires the wasm build to be served (tools/dev/serve.mjs) at 127.0.0.1:$PORT (8080) and
// internet access — the inventory URLs are fetched from the real repo
// (git.siepatch.dev, CORS-enabled), exactly as a user's browser would.
// Covers: select-only-no-download, lazy download with progress on Start,
// Cache API persistence across reloads, boot-from-cache (flash + .cfi-efa
// sidecar into MEMFS), the Preset/Own file modes, and Clear cache, through
// the preset's row on the Phone emulator screen (desktop layout).
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { leaveStopped, loadOwnFlash, pressStart, pressStop, sel, statusLine, toBase } from "../lib/page.mjs";
import { ROOT } from "../lib/root.mjs";
import { resultPath } from "../lib/results.mjs";

const REPO = "https://git.siepatch.dev/api/v1/repos/siepatch/fullflashes/raw/";

// sparse fingerprint of the reference fullflash, computed the same way in
// the browser over the cached bytes
const ff = `${ROOT}/fullflashes/`;
const ref = new Uint8Array(await readFile(ff + "KE800-v11b.bin"));
function fingerprint(a) {
  let h = 0x9e3779b9;
  for (let i = 0; i < a.length; i += 1048576) h = (h * 31 + a[i]) >>> 0;
  h = (h * 31 + a[a.length - 1]) >>> 0;
  return { len: a.length, h };
}
const refFp = fingerprint(ref);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));

await page.goto(`http://127.0.0.1:${process.env.PORT || 8080}/`, { waitUntil: "networkidle", timeout: 120000 });

let fail = 0;
const assert = (name, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) fail++; };
const ID = "ke800v11b";
const rowSel = sel("preset:" + ID);
// the preset's row on the Phone emulator screen: its text (the cache line
// under the selected one) and whether it offers Clear cache
const rowText = () => page.locator(rowSel).first().textContent();
const clearBtn = () => page.locator(rowSel).first().getByRole("button", { name: "Clear cache" });
const cacheState = () => page.evaluate((id) => {
  const B = window.__uiCtx.B;
  return B.presetCacheState(B.presets.find((p) => p.id === id));
}, ID);
const repoReqs = [];
page.on("request", (r) => { if (r.url().startsWith(REPO)) repoReqs.push(r.url()); });
// the Phone stopped screen guards an unsaved flash against leaving the page
page.on("dialog", (d) => d.accept().catch(() => {}));

// 1. selecting a preset must NOT download anything yet
await page.waitForSelector(rowSel, { timeout: 30000 });
await page.click(rowSel);
await page.waitForFunction((id) => window.__ui.preset === id && window.__ui.mode === "preset", ID);
await page.waitForTimeout(1000);
assert("no auto-download: " + (await rowText()).trim(),
  repoReqs.length === 0 && !(await cacheState())?.count && / · download/.test(await rowText()));
assert("Clear cache hidden (nothing cached)", !(await clearBtn().count()));
assert("device from the preset", (await page.evaluate(() => window.__ui.device)) === "lg-ke800");
assert("keyboard inferred", (await page.evaluate(() => window.__uiCtx.B.s.kbd)) === "ke800");

// 2. Start triggers the download (progress on Please wait), then boots
//    from it
await pressStart(page);
await page.waitForFunction(() => window.__ui.state === "downloading", null, { timeout: 300000 });
await page.waitForFunction(() => window.__uiCtx.B.s.dlLoaded > 0, null, { timeout: 60000 }).catch(() => {});
assert("Please wait shows download progress: " + await statusLine(page),
  await page.evaluate(() => window.__uiCtx.B.s.dlWhat === "fullflash" && window.__uiCtx.B.s.dlLoaded > 0));
// Please wait is a dialog over the Phone emulator screen, whose Start stays
// in the document under it
const wait = page.getByRole("dialog").filter({ hasText: "Please wait" });
assert("Please wait offers Cancel",
  (await wait.locator(sel("stop")).first().textContent().catch(() => "")).trim() === "Cancel");
await page.screenshot({ path: resultPath("preset-web-dl.png") }).catch(() => {});
await page.waitForFunction(() => window.__ui.state === "running", null, { timeout: 300000 });
assert("boot status: " + await statusLine(page), await page.evaluate(() => window.__ui.state === "running" && !window.__ui.error));
assert("booted device", (await page.evaluate(() => window.__ui.device)) === "lg-ke800");
const cached = await cacheState();
assert("preset now cached: " + JSON.stringify(cached), !!cached?.complete);
assert("fullflash in MEMFS",
  await page.evaluate(() => window.__qemu.FS.analyzePath("/data/fullflash.bin").exists));
assert("EFA sidecar in MEMFS",
  await page.evaluate(() => window.__qemu.FS.analyzePath("/data/fullflash.bin.cfi-efa").exists));
assert("cached bytes == repo bytes", await page.evaluate((fp) => {
  const a = window.__qemu.FS.readFile("/data/fullflash.bin", { encoding: "binary" });
  let h = 0x9e3779b9;
  for (let i = 0; i < a.length; i += 1048576) h = (h * 31 + a[i]) >>> 0;
  h = (h * 31 + a[a.length - 1]) >>> 0;
  return a.length === fp.len && h === fp.h;
}, refFp));
assert("phone picker not offered while running",
  !(await page.locator(`${rowSel}:visible`).count()) && !(await page.locator(`${sel("start")}:visible`).count()));
await pressStop(page).catch(() => {});
await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 60000 });
// the stopped run's MEMFS image is still there, and this one is an LG
assert("exports stay available after Stop",
  await page.evaluate(() => window.__uiCtx.B.flashSize() > 0)
  && await page.getByRole("button", { name: /^Flash/ }).first().isEnabled().catch(() => false));
assert("EFA export offered for the LG run",
  await page.getByRole("button", { name: /EFA sidecar/ }).first().isVisible().catch(() => false));
await leaveStopped(page);
assert("picker back after Launch another phone",
  await page.locator(`${rowSel}:visible`).first().waitFor({ timeout: 5000 }).then(() => true, () => false));

// 3. cache survives a reload; Own file mode keeps its own inference
await page.reload({ waitUntil: "networkidle" });
await page.waitForSelector(rowSel, { timeout: 30000 });
await page.click(rowSel);
await page.waitForFunction((s) => /Cached in this browser/.test(document.querySelector(s)?.textContent ?? ""),
  rowSel, { timeout: 60000 });
assert("cached across reload: " + (await rowText()).trim(), true);
assert("Clear cache shown when cached", (await clearBtn().count()) > 0);

await loadOwnFlash(page, [ff + "s75_working20060710172101.bin"]);
await page.waitForFunction(() => window.__ui.device === "siemens-s75", null, { timeout: 15000 }).catch(() => {});
assert("own-file inference works", (await page.evaluate(() => window.__ui.device)) === "siemens-s75");

// 4. back to the preset (still cached) -> Clear cache empties it
await toBase(page);
await page.evaluate(() => window.__uiCtx.B.usePreset());
assert("preset selection survived the mode round trip",
  (await page.evaluate(() => window.__ui.preset)) === ID);
await page.click(rowSel);
await page.waitForFunction((s) => /Cached in this browser/.test(document.querySelector(s)?.textContent ?? ""),
  rowSel, { timeout: 60000 });
await clearBtn().first().click();
await page.waitForFunction((s) => !/Cached in this browser/.test(document.querySelector(s)?.textContent ?? ""),
  rowSel, { timeout: 60000 });
assert("Clear cache empties the cache: " + (await rowText()).trim(),
  await page.evaluate(async (url) => {
    const c = await caches.open("fullflashes-v1");
    return !(await c.match(url));
  }, REPO + "KE800v11b.bin"));
assert("Clear cache hidden again", !(await clearBtn().count()));

await page.screenshot({ path: resultPath("preset-web.png") }).catch(() => {});
await browser.close();
console.log("page errors:", errors.length ? errors : "none");
if (fail || errors.length) process.exit(1);
console.log("PASS");
