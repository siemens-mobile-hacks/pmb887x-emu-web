// Boots ONLINE, soaks to the idle screen, then compares the live LCD canvas
// against a reference LCD dump pixel-wise (for example
// tools/test_targets/S75v40lg1_idle.png when the test flash is S75v40lg1).
//   PORT=8080 node tools/checks/compare-lcd.mjs <secs> <reference.png>
//   UPDATE=1 node tools/checks/compare-lcd.mjs <secs> <reference.png>   # retake it
// It boots the test fullflash (tools/lib/testflash.mjs), so the reference must be
// of that same flash: TESTFLASH=fullflashes/S75v40lg1.bin for the S75 one.
// The guest clock starts at RTC (default 2026-01-01T12:00:00) and follows
// the vm, so the idle screen's date and time are the same on every run.
// Exits 1 when more than MAX_DIFF percent of the pixels differ (default 5),
// when the sizes do not match, when the guest EXITed, or when the page stops
// answering.
import { chromium } from "playwright-core";
import { files as fullflashFiles } from "../lib/testflash.mjs";
import fs from "node:fs";
import { bootOwnFlash, bounded, pageCall, PageUnresponsive } from "../lib/page.mjs";
import { resultPath } from "../lib/results.mjs";

const secs = Number(process.argv[2] || 300);
if (!process.argv[3]) {
  console.error("usage: node tools/checks/compare-lcd.mjs <secs> <reference.png>");
  process.exit(2);
}
const update = process.env.UPDATE === "1";
const ref = update ? null : fs.readFileSync(process.argv[3]).toString("base64");
const rtc = process.env.RTC ?? "2026-01-01T12:00:00";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const qargs = encodeURIComponent(`-rtc base=${rtc},clock=vm`);
await page.goto(`http://127.0.0.1:${process.env.PORT || 8080}/?qargs=${qargs}`, { waitUntil: "networkidle", timeout: 120000 });
await bootOwnFlash(page, fullflashFiles, { startup: "ONLINE" });

let last = {};
let res = {}, exitSeen = false;
try {
  for (let t = 0; t < secs; t += 30) {
    await new Promise((r) => setTimeout(r, 30000));
    last = await pageCall(page.evaluate(() => {
      const m = window.__qemu;
      return {
        v: Number(m._wasm_vclock()) / 1e9,
        u: Number(m._wasm_fb_updates()),
      };
    }), "progress read").catch((e) => { if (e instanceof PageUnresponsive) throw e; return {}; });
    console.log(`t=${t + 30}s v=${last.v?.toFixed(1)} updates=${last.u}`);
  }

  exitSeen = await pageCall(page.evaluate(() => {
    const x = window.__ui?.exit;
    return x ? [x.type, x.code].filter(Boolean).join(" ") || "no details" : false;
  }), "EXIT read");
  if (update) {
    if (exitSeen) throw new Error("the guest EXITed; not writing a reference");
    const png = await pageCall(page.evaluate(() =>
      document.querySelector('[data-test="lcd"]').toDataURL("image/png")), "LCD read");
    fs.writeFileSync(process.argv[3], Buffer.from(png.split(",")[1], "base64"));
    console.log(`wrote ${process.argv[3]}`);
    res = { pct: "0.00" };
  } else {
    res = await pageCall(page.evaluate(async (refB64) => {
      const c = document.querySelector('[data-test="lcd"]');
      const live = c.getContext("2d").getImageData(0, 0, c.width, c.height);
      const img = new Image();
      img.src = "data:image/png;base64," + refB64;
      await img.decode();
      const rc = new OffscreenCanvas(img.width, img.height);
      const rctx = rc.getContext("2d");
      rctx.drawImage(img, 0, 0);
      const ref = rctx.getImageData(0, 0, img.width, img.height);
      const W = Math.min(live.width, ref.width), H = Math.min(live.height, ref.height);
      if (Math.abs(live.width - ref.width) > 2 || Math.abs(live.height - ref.height) > 2)
        return { sizeMismatch: [live.width, live.height, ref.width, ref.height] };
      let diff = 0, blocks = [], B = 16;
      for (let by = 0; by < Math.ceil(H / B); by++) {
        let row = "";
        for (let bx = 0; bx < Math.ceil(W / B); bx++) {
          let d = 0, n = 0;
          for (let y = by * B; y < Math.min((by + 1) * B, H); y++)
            for (let x = bx * B; x < Math.min((bx + 1) * B, W); x++) {
              const i = (y * live.width + x) * 4, j = (y * ref.width + x) * 4;
              n++;
              if (Math.abs(live.data[i] - ref.data[j]) > 48 ||
                  Math.abs(live.data[i + 1] - ref.data[j + 1]) > 48 ||
                  Math.abs(live.data[i + 2] - ref.data[j + 2]) > 48) d++;
            }
          diff += d;
          row += d > n * 0.3 ? "#" : d > n * 0.08 ? "." : " ";
        }
        blocks.push(row);
      }
      return { pct: (100 * diff / (W * H)).toFixed(2), blocks };
    }, ref), "LCD comparison");
    console.log("LCD diff vs reference:", JSON.stringify(res.pct ?? res), "%  (# = very different, . = some diff)");
    if (res.blocks) for (const b of res.blocks) console.log("|" + b + "|");
  }
  console.log("exitSeen:", exitSeen);
  await bounded(page.screenshot({ path: resultPath("compare-lcd-live.png") }), null);
} catch (e) {
  console.log(`FAIL: ${e.message || e}`);
  res = {};
}
await bounded(browser.close(), undefined);
const maxDiff = Number(process.env.MAX_DIFF ?? 5);
if (!res.pct || Number(res.pct) > maxDiff || exitSeen) process.exitCode = 1;
