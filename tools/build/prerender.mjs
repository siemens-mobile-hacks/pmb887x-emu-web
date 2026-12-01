// The start screen, prerendered into a bundle's index.html (scripts/
// bundle-dist.sh), so a slow link shows it before the scripts are in.
//   node tools/build/prerender.mjs <bundle dir>
// One snapshot per layout (desktop, phone, landscape, the rule in
// ui/main.js layout()), taken with fresh storage, so the defaults. CSS
// shows the one the window's size picks; they are inert, and the UI drops
// them on its first draw (main.js draw()).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const dir = path.resolve(process.argv[2] ?? "");
const file = path.join(dir, "index.html");
if (!process.argv[2] || !fs.existsSync(file)) { console.error("usage: node tools/build/prerender.mjs <bundle dir with index.html>"); process.exit(2); }

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
  ".woff2": "font/woff2", ".webp": "image/webp", ".tar": "application/x-tar", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const p = path.join(dir, u.endsWith("/") ? u + "index.html" : u);
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404).end(); return; }
  // as site.conf: the page checks it is cross-origin isolated
  res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] ?? "application/octet-stream",
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}/`;

const LAYOUTS = [
  { name: "desk", viewport: { width: 1920, height: 1080 }, dpr: 1 },
  { name: "phone", viewport: { width: 390, height: 844 }, dpr: 2, mobile: true },
  { name: "land", viewport: { width: 844, height: 390 }, dpr: 2, mobile: true },
];
const browser = await chromium.launch();
const snaps = [];
try {
  for (const l of LAYOUTS) {
    const ctx = await browser.newContext({ viewport: l.viewport, deviceScaleFactor: l.dpr, isMobile: !!l.mobile, hasTouch: !!l.mobile });
    const page = await ctx.newPage();
    // the engine and key tool are fetched after the UI shows; not needed here
    await page.route(/\/dist\/(qemu-system-arm|siemens-recalc)\./, (r) => r.abort());
    await page.goto(origin, { waitUntil: "load" });
    await page.waitForFunction(() => document.querySelector("#ui .scr") && window.__uiCtx?.phase?.() === "idle", null, { timeout: 30000 });
    await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    });
    const html = await page.evaluate((o) => {
      const root = document.querySelector("#ui").cloneNode(true);
      for (const el of [root, ...root.querySelectorAll("*")]) {
        el.removeAttribute("id");
        el.removeAttribute("data-test");
        for (const a of ["src", "href"]) if (el.getAttribute(a)?.startsWith(o)) el.setAttribute(a, el.getAttribute(a).slice(o.length));
        if (el.getAttribute("style")?.includes(o)) el.setAttribute("style", el.getAttribute("style").replaceAll(o, ""));
      }
      return root.outerHTML;
    }, origin);
    if (html.includes(origin)) throw new Error(`the ${l.name} snapshot still names ${origin}`);
    snaps.push(html.replace(/^<div class="ui\b/, `<div inert aria-hidden="true" class="ui-pre pre-${l.name} ui`));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}

// the layout rule of ui/main.js layout(): desktop at 1268x621 and up,
// landscape when not desktop, at least 560 wide and under 621 tall
const DESK = "(min-width: 1268px) and (min-height: 621px)";
const LAND = "(min-width: 560px) and (max-height: 620.98px)";
const css = `<style>
@media not ((${DESK})) { .pre-desk { display: none !important; } }
@media not ((${LAND})) { .pre-land { display: none !important; } }
@media (${DESK}), (${LAND}) { .pre-phone { display: none !important; } }
</style>`;
let page = fs.readFileSync(file, "utf8");
const at = page.indexOf("<!-- app.js and every module");
if (at < 0 || page.includes("(tools/build/prerender.mjs) -->")) throw new Error("index.html: no script loader, or already prerendered");
page = page.slice(0, at) + `<!-- the start screen until the scripts are in (tools/build/prerender.mjs) -->\n${css}\n${snaps.join("\n")}\n` + page.slice(at);
fs.writeFileSync(file, page);
console.log(`prerender: ${LAYOUTS.map((l, i) => `${l.name} ${snaps[i].length} bytes`).join(", ")}`);
