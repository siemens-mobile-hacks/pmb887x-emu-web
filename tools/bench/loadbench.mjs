// Startup-path benchmark for the wasm page (the "page-side" complement to
// bootbench's in-window v-window metric):
//
//   t_page    page load (goto domcontentloaded) done
//   t_module  window.__qemu appears (fetch+compile+instantiate+runtime init)
//   t_v05/2   wall secs from the start of the navigation (the page load, the
//             Start click and the boot all count) until guest virtual time
//             crosses 0.5 / 2.0, polled every 250 ms — time-to-first-guest-
//             work, the user-facing number
//   compile   secs of the page's compileStreaming of the engine — where
//             Chromium's wasm code cache shows on a warm visit
//   wasm      resource-timing for qemu-system-arm.wasm (transferSize,
//             encodedBodySize, fetch duration) — shows 304/cache reuse
//
// Env:
//   PORT     server (default 8080)
//   PROFILE  persistent user-data-dir (repeat with the same PROFILE to
//            measure warm HTTP/wasm-code cache effects; default: throwaway)
//   NET      downlink Mbps emulation (default: none) — e.g. NET=20 for wifi
//   LAT_MS   added round-trip latency ms (default 0)
//   SECS     run length (default 60; argv[2] overrides)
//
// Usage:
//   PORT=8081 PROFILE=/tmp/lb-cand node tools/bench/loadbench.mjs 60   # cold
//   PORT=8081 PROFILE=/tmp/lb-cand node tools/bench/loadbench.mjs 60   # warm

import { chromium } from "playwright-core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { files as fullflashFiles } from "../lib/testflash.mjs";
import { bootOwnFlash } from "../lib/page.mjs";

const secs = Number(process.argv[2] || process.env.SECS || 60);
const port = process.env.PORT || "8080";
const profile =
  process.env.PROFILE || mkdtempSync(join(tmpdir(), "loadbench-"));
if (!process.env.PROFILE) {
  process.on("exit", () => { try { rmSync(profile, { recursive: true, force: true }); } catch {} });
}
const net = Number(process.env.NET || 0);
const lat = Number(process.env.LAT_MS || 0);

const ctx = await chromium.launchPersistentContext(profile, { headless: true });
const p = await ctx.newPage();
let compileSecs = null;
p.on("console", (m) => {
  const match = m.text().match(/^WB_COMPILE ([\d.]+)$/);
  if (match) compileSecs = Number(match[1]);
});
// time the page's streaming compile of the engine (its prefetch) precisely —
// this is where Chromium's wasm code cache (warm visits) shows up
await p.addInitScript(() => {
  const orig = WebAssembly.compileStreaming.bind(WebAssembly);
  WebAssembly.compileStreaming = async (source) => {
    const res = await source;
    if (!/qemu-system-arm\.wasm$/.test(new URL(res.url).pathname)) return orig(res);
    const t0 = performance.now();
    const r = await orig(res);
    console.log("WB_COMPILE " + ((performance.now() - t0) / 1000).toFixed(2));
    return r;
  };
});
if (net || lat) {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: lat,
    downloadThroughput: (net * 1024 * 1024) / 8,
    uploadThroughput: (1024 * 1024) / 8,
  });
}

const t0 = Date.now();
let tPage = null, tModule = null, tV05 = null, tV2 = null, lastV = null;
let lastStatus = "";
await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
tPage = (Date.now() - t0) / 1000;
await bootOwnFlash(p, fullflashFiles);

while ((Date.now() - t0) / 1000 < secs) {
  const v = await p
    .evaluate(() => {
      const m = window.__qemu;
      if (!m) return null;
      try { return Number(m._wasm_vclock()) / 1e9; } catch { return null; }
    })
    .catch(() => null);
  if (v !== null) lastV = v;
  lastStatus = await p
    .evaluate(() => {
      const u = window.__ui;
      return u ? [u.state, u.progress?.msg, u.error].filter(Boolean).join(" · ") : "";
    })
    .catch(() => lastStatus);
  const t = (Date.now() - t0) / 1000;
  if (v !== null && tModule === null) tModule = t;
  if (v !== null && v >= 0.5 && tV05 === null) tV05 = t;
  if (v !== null && v >= 2 && tV2 === null) tV2 = t;
  if (tV2 !== null) break;
  await new Promise((r) => setTimeout(r, 250));
}

const wasm = await p
  .evaluate(() => {
    const e = performance
      .getEntriesByType("resource")
      .find((r) => r.name.endsWith("qemu-system-arm.wasm"));
    return e
      ? {
          transferSize: e.transferSize,
          encodedBodySize: e.encodedBodySize,
          fetchMs: Math.round(e.duration),
        }
      : null;
  })
  .catch(() => null);

const f = (x) => (x === null ? null : +x.toFixed(1));
console.log(
  `LOADBENCH ${JSON.stringify({
    profile: process.env.PROFILE ? "persistent" : "throwaway",
    net: net || null,
    t_page: f(tPage),
    t_module: f(tModule),
    t_v05: f(tV05),
    t_v2: f(tV2),
    lastV: lastV === null ? null : +lastV.toFixed(2),
    status: lastStatus || undefined,
    compile: compileSecs,
    wasm,
  })}`,
);
await ctx.close();
