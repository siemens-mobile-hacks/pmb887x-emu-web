// The page's module graph as the list site/index.html's loader preloads
// (its "modules" comment), so a slow link fetches every module at once
// instead of one import level per round trip; and the UI's pictures
// (ui/assets/*/*.webp) as ui/pictures.js, which the page loads once
// the start screen is up, so none shows as a missing image when first used.
//   node tools/page-preloads.mjs           rewrite the list
//   node tools/page-preloads.mjs --check   exit 1 when it is stale
// Roots: app.js and the UI it imports dynamically (ui/main.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site");
const ROOTS = ["app.js", "ui/main.js"];
const IMPORT = /^\s*(?:import|export)\s[^;]*?from\s*["'](\.{1,2}\/[^"']+)["']|^\s*import\s*["'](\.{1,2}\/[^"']+)["']/gm;

const ASSETS = path.join(SITE, "ui", "assets");
const pics = fs.readdirSync(ASSETS, { withFileTypes: true }).filter((d) => d.isDirectory())
  .flatMap((d) => fs.readdirSync(path.join(ASSETS, d.name)).filter((f) => f.endsWith(".webp")).map((f) => `${d.name}/${f}`)).sort();
const picFile = path.join(SITE, "ui", "pictures.js");
const picSrc = `// Every picture under assets/ (tools/page-preloads.mjs writes this list),
// loaded once the start screen is up (main.js preloadPictures)
export const PICTURES = [
${pics.map((f) => `  ${JSON.stringify(f)},`).join("\n")}
];
`;
const picOld = fs.existsSync(picFile) ? fs.readFileSync(picFile, "utf8") : "";
// written before the walk below, which reads it as a module
if (!process.argv.includes("--check") && picSrc !== picOld) fs.writeFileSync(picFile, picSrc);

const seen = new Set();
const order = [];
function walk(rel) {
  if (seen.has(rel)) return;
  seen.add(rel);
  const src = fs.readFileSync(path.join(SITE, rel), "utf8");
  for (const m of src.matchAll(IMPORT)) walk(path.posix.join(path.posix.dirname(rel), m[1] ?? m[2]));
  order.push(rel);
}
ROOTS.forEach(walk);

const block = order.map((f) => JSON.stringify(f)).join(", ");
const file = path.join(SITE, "index.html");
const html = fs.readFileSync(file, "utf8");
const re = /(const modules = \[\/\* modules: tools\/page-preloads\.mjs \*\/)[^\]]*(\];)/;
if (!re.test(html)) { console.error("page-preloads: no module list in the loader of site/index.html"); process.exit(2); }
const next = html.replace(re, `$1 ${block}$2`);

if (process.argv.includes("--check")) {
  if (next !== html) { console.error("page-preloads: the module list in site/index.html is stale; run node tools/page-preloads.mjs"); process.exit(1); }
  if (picSrc !== picOld) { console.error("page-preloads: site/ui/pictures.js is stale; run node tools/page-preloads.mjs"); process.exit(1); }
} else {
  if (next !== html) fs.writeFileSync(file, next);
  console.log(`page-preloads: ${order.length} modules, ${pics.length} pictures`);
}
