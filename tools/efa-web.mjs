// E2E browser test: LG KE800 fullflash + .cfi-efa sidecar (LG EEPROM block).
//   node tools/efa-web.mjs            positive: sidecar picked -> EFA loaded
//   node tools/efa-web.mjs noefa      negative: flash only     -> no EFA loaded, the page
//                                     says so (__ui.noEfa), still boots
// Requires the wasm build to be served (tools/dev/serve.mjs) at 127.0.0.1:$PORT (8080).
// Boots with ?trace=cfi-flash and greps the page console for the flash device's
// "loaded EFA" line — no need to wait for the slow wasm boot. (Not
// ?tracebuf=1: the flash trace fills that ring buffer, and the line the test
// is looking for is printed before the first poll could read it.)
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootOwnFlash, bounded, pageCall } from "./lib/page.mjs";

const withSidecar = process.argv[2] !== "noefa";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
const log = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => { log.push(m.text()); if (log.length > 20000) log.splice(0, 5000); });
await page.goto(`http://127.0.0.1:${process.env.PORT || "8080"}/?trace=cfi-flash`, { waitUntil: "networkidle", timeout: 120000 });

const ff = fileURLToPath(new URL("../fullflashes/", import.meta.url));
const files = [ff + "KE800-v11b.bin"];
if (withSidecar) files.push(ff + "KE800-v11b.bin.cfi-efa");
await bootOwnFlash(page, files);
const dev = await pageCall(page.evaluate(() => window.__ui.device), "the device read");

let s = null;
const t0 = Date.now();
while (Date.now() - t0 < 60000) {
  await new Promise((r) => setTimeout(r, 1000));
  let page_;
  try {
    page_ = await pageCall(page.evaluate(() => ({
      error: window.__ui?.error || "",
      state: window.__ui?.state || "",
      // the page's "no EFA block" state: an LG run started without its sidecar
      noEfa: !!window.__ui?.noEfa,
    })), "status read");
  } catch (e) {
    errors.push(String(e.message || e).slice(0, 300));
    break;
  }
  const text = log.join("\n");
  s = {
    efaLoaded: /loaded EFA from \S*fullflash\.bin\.cfi-efa/.test(text),
    hwError: /hardware error|Invalid EFA file size|EFA file was provided/.test(text),
    ...page_,
  };
  // the flash device has long been set up by the first LCD frame
  if (s.hwError || s.efaLoaded || s.error || s.state === "running") break;
}
const results = fileURLToPath(new URL("../tests/results/", import.meta.url));
fs.mkdirSync(results, { recursive: true });
const shot = path.join(results, `efa-web-${withSidecar ? "with" : "no"}.png`);
await bounded(page.screenshot({ path: shot }), null);
await bounded(browser.close(), null, { ms: 30000 });

console.log("inferred device:", dev);
console.log(JSON.stringify(s));
console.log("page errors:", errors.length ? errors : "none");
console.log("screenshot:", shot);
const pass = !!s && (withSidecar
  ? dev === "lg-ke800" && s.efaLoaded && !s.noEfa && !s.hwError && !errors.length
  : dev === "lg-ke800" && !s.efaLoaded && s.noEfa && !s.hwError && !s.error && s.state === "running" && !errors.length);
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
