// WASM-mode screenshot: boot until the splash renders, then capture.
import { chromium } from "playwright-core";
import { files as fullflashFiles } from "../lib/testflash.mjs";
import { bootOwnFlash, sel } from "../lib/page.mjs";
import { resultPath } from "../lib/results.mjs";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 150)));
await page.goto(`http://127.0.0.1:${process.env.PORT || 8080}/`, { waitUntil: "networkidle" });
await bootOwnFlash(page, fullflashFiles);
console.log("booted; waiting for LCD content…");
for (let t = 0; t < 240; t += 10) {
  await new Promise((r) => setTimeout(r, 10000));
  const u = await page.evaluate(() => Number(window.__qemu?._wasm_fb_updates?.() ?? 0));
  console.log(`t=${t + 10}s updates=${u}`);
  if (u > 50) break;
}
await new Promise((r) => setTimeout(r, 5000));
await page.screenshot({ path: resultPath("wasm-shot.png") });
const lcd = await page.$(sel("lcd"));
if (lcd) await lcd.screenshot({ path: resultPath("wasm-shot-lcd.png") });
console.log("state:", await page.evaluate(() => window.__ui.state));
await browser.close();
