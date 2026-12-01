// Every relative link in the tracked Markdown files goes somewhere: to a
// tracked file or directory, and an #anchor to a heading or an <a id> of
// the Markdown file it names (GitHub's heading ids).  External links are
// not followed.  doc/s75-ui-handoff/ is never committed, so links into it
// pass whether or not this clone has it.
//   node tools/checks/doclinks.mjs [--root DIR]   exit 1 on a broken link
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../lib/root.mjs";

const UNTRACKED_OK = ["doc/s75-ui-handoff"];

const args = process.argv.slice(2);
const root = args[0] === "--root" ? path.resolve(args[1]) : ROOT;

const staged = execFileSync("git", ["-C", root, "ls-files", "-s", "-z"], { encoding: "utf8" })
  .split("\0").filter(Boolean).map((l) => {
    const [meta, file] = l.split("\t");
    return { file, submodule: meta.startsWith("160000") };
  });
const files = new Set(staged.filter((s) => !s.submodule).map((s) => s.file));
const submodules = staged.filter((s) => s.submodule).map((s) => s.file);
const dirs = new Set([""]);
for (const f of [...files, ...submodules])
  for (let d = path.posix.dirname(f); d !== "."; d = path.posix.dirname(d)) dirs.add(d);

const under = (p, dir) => p === dir || p.startsWith(dir + "/");

const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// The text GitHub shows for a heading: its inline markup gone.  Code spans
// keep theirs.  * and ~ need no unwrapping, the slug drops them, but _ is
// kept, so only an _ that can open or close emphasis goes, not snake_case's.
function headingText(s) {
  return s.split(/(`+)(.*?)\1/).map((part, i) => {
    if (i % 3 === 2) return part;
    if (i % 3 === 1) return "";
    return part
      .replace(/\\_/g, "")
      .replace(/!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      .replace(/(?<![\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, "$2")
      .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (e, d, x, n) =>
        d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : ENTITY[n.toLowerCase()] ?? e)
      .replace(//g, "_");
  }).join("");
}

// github-slugger: lowercase, drop what is neither a letter, a digit, a
// space, - nor _, spaces to -, and a repeated slug gets -1, -2, ...  Its
// digits are Nd and Nl: ² and ½ go.
function slugger() {
  const seen = new Map();
  return (text) => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc} -]/gu, "").replace(/ /g, "-");
    let slug = base;
    while (seen.has(slug)) {
      seen.set(base, seen.get(base) + 1);
      slug = `${base}-${seen.get(base)}`;
    }
    seen.set(slug, 0);
    return slug;
  };
}

// The lines outside fenced code and HTML comments: with inline code blanked
// too, and without.  A fence inside a list item is indented past 3 spaces,
// so any indent opens one.
function proseLines(text) {
  const out = [];
  let fence = null;
  let comment = false;
  for (const [i, line] of text.split("\n").entries()) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null;
      continue;
    }
    let raw = line;
    if (comment) {
      const end = raw.indexOf("-->");
      if (end < 0) continue;
      raw = " ".repeat(end + 3) + raw.slice(end + 3);
      comment = false;
    }
    if (m) { fence = m[1]; continue; }
    raw = raw.replace(/<!--.*?-->/g, "");
    const open = raw.indexOf("<!--");
    if (open >= 0) { raw = raw.slice(0, open); comment = true; }
    out.push([i + 1, raw.replace(/(`+)(?:(?!\1).)+?\1/g, (s) => " ".repeat(s.length)), raw]);
  }
  return out;
}

const CONTAINER = /^(?:\s*(?:>\s?|[-*+]\s+|\d{1,9}[.)]\s+))*/;

const anchorCache = new Map();
function anchors(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const ids = new Set();
  const slug = slugger();
  // a setext heading's text is the paragraph above its === or --- line
  let para = [];
  for (const [, line, raw] of proseLines(fs.readFileSync(path.join(root, file), "utf8"))) {
    const inner = raw.replace(CONTAINER, "");
    const atx = inner.match(/^ {0,3}#{1,6}(?:\s+(.*?))?(?:\s+#+)?\s*$/);
    const setext = !atx && para.length && /^ {0,3}(?:=+|-+)\s*$/.test(raw);
    if (atx) ids.add(slug(headingText(atx[1] || "").trim()));
    if (setext) ids.add(slug(headingText(para.join(" ")).trim()));
    para = atx || setext || !raw.trim() || inner !== raw || /^\s*(?:[|<]|(?:[-*_]\s*){3,}$)/.test(raw) ? [] : [...para, raw.trim()];
    for (const a of line.matchAll(/<[A-Za-z][\w-]*\s[^>]*?\bid\s*=\s*["']([^"']+)["']/g)) ids.add(a[1]);
    for (const a of line.matchAll(/<a\s[^>]*?\bname\s*=\s*["']([^"']+)["']/gi)) ids.add(a[1]);
  }
  anchorCache.set(file, ids);
  return ids;
}

const LINK = /\]\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const REFDEF = /^ {0,3}\[[^\]^][^\]]*\]:\s*(<[^>]*>|\S+)/;
const HTML = /<(?:a|img)\s[^>]*?\b(?:href|src)\s*=\s*["']([^"']*)["']/gi;

function check(file, target) {
  target = target.replace(/^<|>$/g, "");
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return null;
  const hash = target.indexOf("#");
  let rel = hash < 0 ? target : target.slice(0, hash);
  const anchor = hash < 0 ? null : target.slice(hash + 1);
  rel = rel.replace(/\?.*$/, "");
  try { rel = decodeURIComponent(rel); } catch { return "bad URL escape"; }
  let dest = rel === "" ? file
    : path.posix.normalize(rel.startsWith("/") ? rel.slice(1) : path.posix.join(path.posix.dirname(file), rel));
  dest = dest.replace(/\/$/, "");
  if (dest === ".") dest = "";
  if (dest === ".." || dest.startsWith("../")) return "outside the repository";
  if (UNTRACKED_OK.some((d) => under(dest, d))) return null;
  const sub = submodules.find((s) => under(dest, s));
  if (sub) {
    const populated = fs.existsSync(path.join(root, sub)) && fs.readdirSync(path.join(root, sub)).length > 0;
    return populated && !fs.existsSync(path.join(root, dest)) ? "no such file in the submodule" : null;
  }
  if (!files.has(dest) && !dirs.has(dest)) return "no such tracked file";
  if (anchor && dest.endsWith(".md") && files.has(dest)) {
    let id = anchor;
    try { id = decodeURIComponent(anchor); } catch { /* checked as written */ }
    if (!anchors(dest).has(id)) return `no heading #${anchor} in ${dest}`;
  }
  return null;
}

const bad = [];
let count = 0;
for (const file of [...files].filter((f) => f.endsWith(".md") && !f.split("/").includes("node_modules")).sort()) {
  for (const [n, line] of proseLines(fs.readFileSync(path.join(root, file), "utf8"))) {
    const targets = [...line.matchAll(LINK)].map((m) => m[1]);
    const def = line.match(REFDEF);
    if (def) targets.push(def[1]);
    for (const m of line.matchAll(HTML)) targets.push(m[1]);
    for (const t of targets) {
      count++;
      const why = check(file, t);
      if (why) bad.push(`${file}:${n}: ${t}: ${why}`);
    }
  }
}

if (bad.length) {
  console.error(bad.join("\n"));
  console.error(`doclinks: ${bad.length} broken of ${count} links`);
  process.exit(1);
}
console.log(`doclinks: ${count} links, all resolve`);
