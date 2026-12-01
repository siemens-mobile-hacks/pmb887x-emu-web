// Boots one fullflash through each Advanced ▸ Siemens keys mode and reports
// what the firmware made of it — the browser half of tools/checks/recalc-check.mjs.
//
//   node tools/checks/keysboot.mjs [--flash path] [--device siemens-s75]
//                           [--modes recalc,recover-esn,as-is] [--secs 60]
//
// A mode PASSes when the LCD drew something and the guest kept executing
// without a firmware EXIT (window.__ui.exit), and the exit status is 0 iff every
// mode did. Read the table, not just the status, on a fullflash built for
// another phone: "as-is" FAILing there is the whole point of the other two
// modes, so a run over such an image is expected to come back non-zero.
import { chromium } from "playwright-core";
import { fullflash } from "../lib/testflash.mjs";
import { bounded, loadOwnFlash, pageCall, pressStart } from "../lib/page.mjs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 ? process.argv[i + 1] : dflt;
};

const PORT = process.env.PORT || "8080";
const flash = arg("flash", fullflash);
const device = arg("device", "");
const modes = arg("modes", "recalc,recover-esn,as-is").split(",");
const secs = Number(arg("secs", 60));

const probe = () => {
  const m = window.__qemu;
  const x = window.__ui?.exit;
  return {
    fb: m?._wasm_fb_updates ? Number(m._wasm_fb_updates()) : 0,
    insns: m?._wasm_insns ? Number(m._wasm_insns()) : 0,
    exit: x ? [x.type, x.code].filter(Boolean).join(" ") || "no details" : "",
  };
};

const browser = await chromium.launch({ headless: true });
let fails = 0;

for (const mode of modes) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle" });

  // the page names the device from the image asynchronously (an LG image is
  // read whole) and __ui.ready turns true once it has one; an image it
  // cannot name never gets there, and --device settles that (a board id the
  // page does not have throws, as a --modes entry it does not have does below)
  await loadOwnFlash(page, flash, { device: device || undefined });
  await page.waitForFunction(() => window.__ui.ready, null, { timeout: 30000 }).catch(() => {});

  const dev = await page.evaluate(() => window.__ui.device || "");
  if (!dev.startsWith("siemens-")) {
    console.log(`SKIP ${mode}: ${dev || "(no device)"} is not a Siemens board`);
    await page.close();
    continue;
  }
  await page.evaluate((m) => window.__uiCtx.B.setSiemensMode(m), mode);

  const t0 = Date.now();
  await pressStart(page);

  let last = { fb: 0, insns: 0, exit: "" }, recovering = false, failed = "", frozen = "";
  const deadline = Date.now() + secs * 1000;
  try {
    while (Date.now() < deadline) {
      await page.waitForTimeout(1000);
      const ui = await pageCall(page.evaluate(() => ({ state: window.__ui.state, error: window.__ui.error })), "the run state");
      if (ui.state === "recovering") recovering = true;
      if (ui.error) { failed = ui.error; break; }
      last = await pageCall(page.evaluate(probe), "probe");
      if (last.exit) break;
      // same bar as tools/checks/bootcheck.mjs: the LCD drew and the guest is still
      // executing. A key check the firmware fails ends in an EXIT, which is
      // what the modes are here to avoid — not in a dark screen.
      if (last.fb > 0 && last.insns > 5e8) break;
    }
  } catch (e) {
    frozen = String(e.message || e).slice(0, 160);
  }

  // the ESN the run booted with (a recovered one in recover-esn mode)
  const esn = frozen ? "" : await bounded(page.evaluate(() => window.__uiCtx.B.s.esn), "");
  const pass = !frozen && !failed && !last.exit && last.fb > 0 && last.insns > 5e8;
  const took = ((Date.now() - t0) / 1000).toFixed(0);

  console.log(`${pass ? "PASS" : "FAIL"} ${mode.padEnd(11)} ` +
    `esn=${esn} fb=${last.fb} insns=${(last.insns / 1e9).toFixed(2)}G ` +
    `${took}s` + (last.exit ? `  ${last.exit.split("\n")[0].slice(0, 60)}` : "") +
    (recovering ? "  [Recovering the ESN]" : "") +
    (failed ? `  — ${failed}` : "") + (frozen ? `  — ${frozen}` : ""));
  if (errs.length) { console.log("  pageerrors:", errs.join(" | ")); fails++; }
  if (!pass) fails++;
  await bounded(page.close(), undefined);
}

await bounded(browser.close(), undefined);
process.exit(fails ? 1 : 0);
