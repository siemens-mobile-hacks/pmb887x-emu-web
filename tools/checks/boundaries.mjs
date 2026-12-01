// The layers' boundaries, checked on the tracked files:
//   1. site/ loads nothing from outside site/ (its dist/ is site/dist/);
//   2. site/engine/ and site/features/ never load site/ui/;
//   3. platforms/<a>/ never names platforms/<b>/ in code or scripts (docs
//      and comments may);
//   4. a platform takes the page from its staged bundle, not from site/:
//      only the stagers and the exceptions in ALLOW read site/ directly.
// What counts as a load in site/: import/export ... from, import(), new
// URL(..., import.meta.url), Worker, addModule, fetch and importScripts
// URLs, index.html's src/href and style.css's url().  In platforms/: a path
// through $WEB_DIR/$ROOT, a ../ chain from the file or from the platform's
// root, a join of "..", "site" or of a ROOT/REPO/WEB_DIR-named variable
// and "site", and a platforms/<b> path.
//   node tools/checks/boundaries.mjs [--root DIR]   exit 1 on a violation
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../lib/root.mjs";

const P = path.posix;

// Rule 4's exceptions.  ref is the whole path or join that reads site/,
// line the line it must be on.  Each must still match something, so the
// list cannot outlive the code it excuses.
const ALLOW = [
  { file: "platforms/web/scripts/", why: "the web's build scripts write site/dist and bundle site/ into dist/" },
  {
    file: "platforms/web/deploy/nginx/docker-compose.lan.yml", ref: /^(\.\.\/){4}site$/, line: /\$\{LAN_SITE_DIR:-/,
    why: "LAN mode's default webroot is the live site/, as serve.mjs serves it; make serve points LAN_SITE_DIR at dist/",
  },
  {
    file: "platforms/desktop/main.mjs", ref: /^"\.\.", "\.\.", "site"$/,
    line: /app\.isPackaged \? path\.join\(process\.resourcesPath, "site"\) : path\.join\(HERE, "\.\.", "\.\.", "site"\)/,
    why: "the development fallback: an unpackaged app without PMB_SITE runs the checkout's site/",
  },
  {
    file: "platforms/desktop/scripts/build-desktop.sh", ref: /^\$WEB_DIR\/site(\/dist(\/\$f)?)?$/,
    why: "its site step stages site/ and site/dist's recalc into build/desktop-site, and pack checks that stage against them",
  },
  {
    file: "platforms/android/scripts/build-android.sh", ref: /^\$WEB_DIR\/site(\/dist)?$/,
    why: "its site step stages site/ and site/dist's recalc into build/android-site",
  },
];

const args = process.argv.slice(2);
const root = args[0] === "--root" ? path.resolve(args[1]) : ROOT;
const files = execFileSync("git", ["-C", root, "ls-files", "-s", "-z"], { encoding: "utf8" })
  .split("\0").filter(Boolean).filter((l) => !l.startsWith("160000")).map((l) => l.split("\t")[1]);

const under = (p, dir) => p === dir || p.startsWith(dir + "/");
const BINARY = /\.(png|jpe?g|webp|gif|ico|icns|woff2?|ttf|otf|jar|wasm|bin|gz|tar|zip|keystore|jks|so|a|o)$/i;

function text(file) {
  if (BINARY.test(file)) return null;
  const buf = fs.readFileSync(path.join(root, file));
  return buf.subarray(0, 8192).includes(0) ? null : buf.toString("utf8");
}

// The code without its comments, line numbers kept
function code(file, src) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  if (/\.(m?js|cjs|ts|kts?|java|gradle|c|h|css)$/.test(file))
    return src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:\\"'])\/\/.*$/gm, "$1");
  if (/\.(html?|xml|plist)$/.test(file)) return src.replace(/<!--[\s\S]*?-->/g, blank);
  if (/\.json$/.test(file)) return src;
  if (/\.nsh$/.test(file)) return src.replace(/(^|\s)[;#].*$/gm, "$1");
  return src.replace(/(^|\s)#.*$/gm, "$1");
}

function lines(src) {
  return src.split("\n").map((l, i) => [i + 1, l]);
}

const found = [];
const add = (rule, file, n, what) => found.push({ rule, file, n, what });

// Rules 1 and 2
const MODULE_REL = [
  /(?:^|[^\w$.])(?:import|export)\s[^;]*?\bfrom\s*(["'])(.*?)\1/g,
  /(?:^|[^\w$.])import\s*(["'])(.*?)\1/g,
  /(?:^|[^\w$.])import\(\s*(["'`])(.*?)\1/g,
  /new\s+URL\(\s*(["'`])(.*?)\1\s*,\s*import\.meta\.url/g,
];
const PAGE_REL = [
  /new\s+(?:Shared)?Worker\(\s*(["'`])(.*?)\1/g,
  /\baddModule\(\s*(["'`])(.*?)\1/g,
  /\bfetch\(\s*(["'`])(.*?)\1/g,
  /\bimportScripts\(\s*(["'`])(.*?)\1/g,
];

function resolveUrl(spec, baseDir) {
  spec = spec.split("${")[0].replace(/[?#].*$/, "");
  if (!spec || /^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith("//")) return null;
  // an absolute path is on the page's own server, under its webroot
  if (spec.startsWith("/")) return null;
  return P.normalize(P.join(baseDir, spec));
}

for (const file of files.filter((f) => under(f, "site") && !/^site\/dist/.test(f))) {
  const src = text(file);
  if (src == null) continue;
  const body = code(file, src);
  const checks = [];
  if (/\.(m?js)$/.test(file)) {
    for (const [n, line] of lines(body)) {
      for (const re of MODULE_REL) for (const m of line.matchAll(re)) checks.push([n, m[2], P.dirname(file)]);
      for (const re of PAGE_REL) for (const m of line.matchAll(re)) checks.push([n, m[2], "site"]);
    }
  } else if (/\.html?$/.test(file)) {
    for (const [n, line] of lines(body))
      for (const m of line.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) checks.push([n, m[1], P.dirname(file)]);
  } else if (/\.css$/.test(file)) {
    for (const [n, line] of lines(body))
      for (const m of line.matchAll(/url\(\s*["']?([^"')]+)/g)) checks.push([n, m[1], P.dirname(file)]);
  }
  for (const [n, spec, base] of checks) {
    const dest = resolveUrl(spec, base);
    if (dest == null) continue;
    if (!under(dest, "site")) add(1, file, n, `${spec} leaves site/ (${dest})`);
    else if ((under(file, "site/engine") || under(file, "site/features")) && under(dest, "site/ui"))
      add(2, file, n, `${spec} loads the UI (${dest})`);
  }
}

// Rules 3 and 4
// The rest of a path after site, and of a join's arguments after "site",
// so that an exception for site/dist does not also excuse site/ui
const REST = String.raw`(?:/(?:[\w.$-]|\{\w+\})+)*(?![\w-])`;
const JOIN_SITE = String.raw`(?<q>["'])site\k<q>(?:\s*,\s*(?<r>["'])[^"']*\k<r>)*`;

const PLATFORMS = [...new Set(files.filter((f) => under(f, "platforms")).map((f) => f.split("/")[1]))]
  .filter((p) => files.some((f) => under(f, `platforms/${p}`) && f !== `platforms/${p}`));
const otherOf = (own) => PLATFORMS.filter((p) => p !== own);

for (const file of files.filter((f) => under(f, "platforms") && !f.endsWith(".md"))) {
  const own = file.split("/")[1];
  const src = text(file);
  if (src == null) continue;
  const bases = [P.dirname(file), `platforms/${own}`];
  for (const [n, line] of lines(code(file, src))) {
    for (const other of otherOf(own)) {
      if (new RegExp(`\\bplatforms/${other}(?![\\w-])`).test(line)) add(3, file, n, `names platforms/${other}`);
      for (const m of line.matchAll(new RegExp(`((?:\\.\\./)+)${other}(?![\\w-])`, "g")))
        if (bases.some((b) => P.normalize(P.join(b, m[1], other)) === `platforms/${other}`))
          add(3, file, n, `${m[0]} is platforms/${other}`);
    }
    const site = [];
    for (const m of line.matchAll(new RegExp(`\\$\\{?(?:WEB_DIR|ROOT|REPO_ROOT|TOP)\\}?/site${REST}`, "g"))) site.push(m[0]);
    for (const m of line.matchAll(new RegExp(`((?:\\.\\./)+)site${REST}`, "g")))
      if (bases.some((b) => P.normalize(P.join(b, m[1], "site")) === "site")) site.push(m[0]);
    for (const m of line.matchAll(new RegExp(`(?:(["'])\\.\\.\\1\\s*,\\s*)+${JOIN_SITE}`, "g"))) site.push(m[0]);
    for (const m of line.matchAll(new RegExp(`\\b\\w*(?:ROOT|Root|root|REPO|Repo|repo|WEB_DIR|webDir)\\w*\\s*,\\s*${JOIN_SITE}`, "g")))
      site.push(m[0]);
    for (const s of site) found.push({ rule: 4, file, n, what: `${s} reads site/, not the staged page`, ref: s, line });
  }
}

const used = new Set();
const bad = found.filter((f) => {
  if (f.rule !== 4) return true;
  const i = ALLOW.findIndex((a) => (a.file.endsWith("/") ? f.file.startsWith(a.file) : f.file === a.file)
    && (!a.ref || a.ref.test(f.ref)) && (!a.line || a.line.test(f.line)));
  if (i < 0) return true;
  used.add(i);
  return false;
});
const stale = ALLOW.filter((a, i) => !used.has(i) && files.some((f) => a.file.endsWith("/") ? f.startsWith(a.file) : f === a.file));

for (const f of bad) console.error(`${f.file}:${f.n}: rule ${f.rule}: ${f.what}`);
for (const a of stale) console.error(`boundaries: the exception for ${a.file} matches nothing any more: drop it`);
if (bad.length || stale.length) process.exit(1);
console.log(`boundaries: ${files.filter((f) => under(f, "site") || under(f, "platforms")).length} files, 4 rules, ${used.size} exceptions in use`);
