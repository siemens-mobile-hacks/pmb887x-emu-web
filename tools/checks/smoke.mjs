// Headless smoke test: load the page, click Start, log console output.
//   node tools/checks/smoke.mjs [waitSeconds] [fullflash]
import { chromium } from "playwright-core";
import { withSidecar } from "../lib/boards.mjs";
import { bootOwnFlash, sel } from "../lib/page.mjs";
import { resultPath } from "../lib/results.mjs";

const waitS = Number(process.argv[2] || 25);
const flash = withSidecar(process.argv[3] || (await import("../lib/testflash.mjs")).fullflash);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => console.log("[page]", m.type(), m.text().slice(0, 300)));
page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 500)));
await page.goto(`http://127.0.0.1:${process.env.PORT || 8080}/`, { waitUntil: "networkidle", timeout: 120000 });
console.log("loaded; state:", await page.evaluate(() => window.__ui?.state));
await bootOwnFlash(page, flash);
console.log("started; waiting", waitS, "s");
await new Promise((r) => setTimeout(r, waitS * 1000));
console.log("state now:", await page.evaluate(() => window.__ui.state));
console.log("canvas:", await page.$eval(sel("lcd"), (c) => `${c.width}x${c.height}`));
await page.screenshot({ path: resultPath("smoke.png") });
await browser.close();
