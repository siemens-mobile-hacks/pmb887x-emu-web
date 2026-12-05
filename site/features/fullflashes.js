// Inventory of predefined fullflashes + browser-side caching for them.
//
// The entries below are the fullflashes repository's files, which the page's
// server hands out zstd-compressed (PRESETS_BASE): picking one in the page
// downloads its files once and keeps them, still compressed, in the Cache
// API storage of this origin, so later boots (and later visits) read them
// from there instead of re-downloading — an alternative to uploading a full
// flash of your own.
//
// This module is data + cache plumbing + the filename/device inference; the
// image-reading half of detection is the Siemens library for Siemens phones
// (site/features/siemensfw.js) and a JS scan for LG, below.

import { probeFullflash } from "./siemensfw.js";

/* ------------------------------------------------------------------ */
/* filename helpers (shared with app.js — kept next to the inventory)   */
/* ------------------------------------------------------------------ */

// Fullflash sidecars: qemu derives <fullflash>.cfi-{efa,otp0,otp1} paths
// from the pflash filename (in MEMFS: /data/fullflash.bin.cfi-*).
// The EFA block ("extra flash area") holds the LG EEPROM — without it an LG
// firmware boots, complains "EEP DOES NOT FIT TO SW-VERSION" and factory-
// resets. Siemens fullflashes only use the otp0/otp1 sidecars (optional).
export const SIDE_CAR_RE = /\.cfi-[a-z0-9]+$/i;

// filename substring -> device id (mirrors pmb887x-emu-mcp/src/instance.ts)
// LG phones: their EEPROM lives in the NOR flash EFA block, so their
// fullflashes need the .cfi-efa sidecar (see SIDE_CAR_RE above).
// Longer tokens come first wherever one contains another: EL71 before E71,
// CL61A before CL61, ME75 before M75 — the first hit wins. One row per
// board in the bsp with a model of its own, except a model MODEL_VARIANTS
// runs on another board (tests/unit/fullflashes.test.mjs checks that against
// bsp/lib/data/board); C70 has neither a board nor a sourced stand-in.
const DEVICE_RULES = [
  ["KE800", "lg-ke800"], ["KE970", "lg-ke970"],
  ["EL71", "siemens-el71"], ["E71", "siemens-e71"], ["C81", "siemens-c81"],
  ["S75", "siemens-s75"], ["S65", "siemens-s65"],
  // the SK65 with Russian keycaps (bsp e0a5937), a board of its own
  ["SK65 RU", "siemens-sk65ru"], ["SK65RU", "siemens-sk65ru"], ["SK65_RU", "siemens-sk65ru"], ["SK65-RU", "siemens-sk65ru"],
  ["SK65", "siemens-sk65"],
  ["CF75", "siemens-cf75"],
  ["CX75", "siemens-cx75"],
  ["CX70", "siemens-cx70"], ["CX65", "siemens-cx65"], ["SL75", "siemens-sl75"],
  ["SL65", "siemens-sl65"],
  ["CL61A", "siemens-cl61a"], ["CL61", "siemens-cl61"],
  ["SL98", "siemens-sl98"],
  ["C75", "siemens-c75"], ["C72", "siemens-c72"],
  ["C65", "siemens-c65"], ["S68", "siemens-s68"], ["M81", "siemens-m81"],
  ["M72", "siemens-m72"], ["ME75", "siemens-me75"], ["M75", "siemens-m75"],
  ["M65", "siemens-m65"],
  ["705P", "panasonic-705p"], ["VS7", "panasonic-vs7"],
];

// Rebadges and regional variants: the same hardware under another name, run
// on the board of the model they are a variant of. Every row is sourced —
// an unsourced guess here would boot someone's phone as the wrong hardware,
// so a model we cannot place is left to the user instead. `exact` rows are asserted by upstream; the rest
// are stand-ins the UI says it is substituting, because even inside one
// platform family the board configs differ in their HW_DET_MOB_TYPE straps
// (S65 is 01100, C65 10010), which firmware can read.
// Deliberately absent: CL61A is *not* a CL61 (different flash part, 0x880D vs
// 0x8819); C70 has no source that puts it on the same silicon as a board we
// ship. A row wins over a board of the model's own (detectDevice checks this
// table first): S66 has one since bsp 65e63e4, and it still runs as the S65
// by the owner's choice. M75 and ME75 left the table for DEVICE_RULES when
// bsp e79169f gave them boards. See doc/architecture.md.
const MODEL_VARIANTS = [
  // upstream's own supported-hardware table (pmb887x-emu/README.md)
  ["C1F0", "siemens-el71", true],
  // ru.wikipedia.org/wiki/BenQ-Siemens_EL71 — the same phone renamed
  ["ELF1", "siemens-el71", false],
  ["ELC1", "siemens-el71", false],
  // ru.wikipedia.org/wiki/Siemens_S65: the S66 is the Americas-band S65,
  // "функционально ничем от своего европейского двойника не отличается".
  // The dump agrees: 32 MiB, BC65 bootcore, the R65 family that holds s65.
  // The bsp's siemens-s66 differs from s65 in HW_DET_BAND_SEL only; the
  // owner runs it as the S65, the hardware being mostly the same.
  ["S66", "siemens-s65", false],
  // en.wikipedia.org/wiki/Siemens_C65: "known in North America as the
  // Siemens C66"; CT65/CV65/CO65 are its carrier variants
  ["C66", "siemens-c65", false],
  ["CT65", "siemens-c65", false],
  ["CV65", "siemens-c65", false],
  ["CO65", "siemens-c65", false],
  // en.wikipedia.org/wiki/List_of_Siemens_phones lists CX66 as CX65 with
  // "minor changes for some countries" — the same Americas pattern
  ["CX66", "siemens-cx65", false],
];

// `whole`: a token counts only where it is not part of a longer run of
// letters and digits (CS75, VS75, the hex in fullflash_3fe71a), which is how
// the page reads a picked file's name; a name that gives nothing away is
// left to detectDevice(). The tools keep the substring rule, which their
// own fullflash names rely on ("rrC81 .bin").
export function inferDevice(filename, { whole = false } = {}) {
  const up = filename.toUpperCase();
  for (const [pat, dev] of DEVICE_RULES) {
    if (whole ? new RegExp(`(?<![A-Z0-9])${pat}(?![0-9])`).test(up) : up.includes(pat)) return dev;
  }
  return null;
}

// A model string run on another model's board, mapped onto the board that
// emulates it. Returns { device, exact } or null.
export function variantFor(model) {
  const up = String(model).toUpperCase();
  for (const [pat, dev, exact] of MODEL_VARIANTS) {
    if (up === pat) return { device: dev, exact };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* detecting the device from the image, when the filename cannot         */
/* ------------------------------------------------------------------ */

// Siemens phones are the library's business: probeFullflash() in
// pmb887x-emu's siemensfw (site/features/siemensfw.js loads its browser build) reads
// the vendor/model records straight out of the image and derives the board
// name — the same code path the emulator itself takes when --device is not
// given, so what the page detects and what boots agree by construction.
// It also knows more than the JS ever did: both vendors (SIEMENS and
// BENQ-SIEMENS), records at four fixed offsets rather than one, and the
// exact NUL-padded field format.
//
// Everything else — LG firmware, which carries none of the Siemens
// structures and names itself in a J2ME user agent ~4.2 MiB in — stays a JS
// scan: the upstream code has nothing to say about it. There is no longer
// any reading of bootcore blocks here: when the library cannot place an
// image, the records it did not find are not going to appear by walking the
// boot area in JS.

// Every pmb887x NOR dump carries this, LG included (bsp boot/fakesign.py):
// the cheap gate that says "this is a phone dump at all" before the library
// is fetched for it.
const CJKT_OFF = 0x3c;
// The head probeFullflash() needs: its farthest record is the vendor at
// 0x8FC80, 16 bytes long.
const PROBE_HEAD = 0x90000;
// LG's model is in the J2ME user agent, and how far in depends on the phone:
// ~4.2 MiB into a KE800 dump, ~32.1 MiB into a KE970 one (KE970v10d, first
// hit at 0x1EA7E4C). The scan is bounded all the same — it runs only for an
// image the Siemens library could not place, and 40 MiB of a File read in
// 1 MiB slices is a fraction of a second.
const LG_RE = /LG-(KE\d{3}) MIC\//;
const LG_SCAN_BYTES = 40 << 20;
const LG_CHUNK = 1 << 20;

async function readAt(file, start, end) {
  if (start >= file.size) return null;
  const buf = await file.slice(start, Math.min(end, file.size)).arrayBuffer();
  return new Uint8Array(buf);
}

// a NUL-padded ASCII field, or "" if it is not printable ASCII
function field(bytes, off, len = 16) {
  if (!bytes || off + len > bytes.length) return "";
  let s = "";
  for (let i = off; i < off + len; i++) {
    const c = bytes[i];
    if (c === 0) break;
    if (c < 0x20 || c > 0x7e) return "";
    s += String.fromCharCode(c);
  }
  return s;
}

const latin1 = new TextDecoder("latin1");

/**
 * Work out which phone a fullflash came from by reading it, for the files
 * whose name gives nothing away. Never reads the whole image: the Siemens
 * half is the library's own probe over the head, the LG half a scan for the
 * user agent. `hasBoard(id)` says whether a board config of that id exists
 * (the page asks boards.tar); without it only a board DEVICE_RULES knows
 * counts. Returns { device, model, exact } — `device` is null when the
 * model is readable but has no board — or null when nothing could be read
 * at all.
 */
export async function detectDevice(file, hasBoard = null) {
  try {
    const head = await readAt(file, 0, PROBE_HEAD);
    // not a pmb887x dump at all — worth saying differently from "no idea"
    if (field(head, CJKT_OFF, 4) !== "CJKT") return null;

    // Siemens: the library is the source of truth (probeFullflash). A model
    // in the stand-in table (S66, C66, ELF1…) runs on the board the table
    // gives it; otherwise the library's board name is used whenever that
    // board exists, and the filename rules are the last resort, the way
    // they were the only resort before the library took over. A module that
    // fails to load is "not a Siemens image" here, not the end of detection:
    // the LG scan below needs no module.
    let probed = null;
    try {
      probed = await probeFullflash(head.subarray(0, Math.min(PROBE_HEAD, head.length)));
    } catch { /* the fallbacks below are still worth their chance */ }
    if (probed) {
      const { model, device } = probed;
      const v = variantFor(model);
      if (v) return { device: v.device, model, exact: v.exact };
      if (device && (hasBoard ? hasBoard(device) : inferDevice(model) === device))
        return { device, model, exact: true };
      const byRules = inferDevice(model);
      if (byRules) return { device: byRules, model, exact: false };
      return { device: null, model, exact: false };
    }

    // Not a Siemens image the library recognizes — LG's J2ME user agent is
    // the one structure left worth a scan.
    const model = await scanLg(file);
    if (!model) return null;
    const device = inferDevice(model);
    if (device) return { device, model, exact: true };
    const v = variantFor(model);
    if (v) return { device: v.device, model, exact: v.exact };
    return { device: null, model, exact: false };
  } catch {
    return null; // an unreadable file is not a detection result
  }
}

async function scanLg(file) {
  const end = Math.min(file.size, LG_SCAN_BYTES);
  const overlap = 64; // so a match straddling a chunk edge is not lost
  for (let off = 0; off < end; off += LG_CHUNK - overlap) {
    const bytes = await readAt(file, off, Math.min(off + LG_CHUNK, end));
    if (!bytes || !bytes.length) break;
    const m = LG_RE.exec(latin1.decode(bytes));
    if (m) return m[1];
  }
  return "";
}

/* ------------------------------------------------------------------ */
/* the inventory                                                        */
/* ------------------------------------------------------------------ */

// Where the presets come from: the server of emu.siepatch.dev hands out every
// file zstd-compressed (platforms/web/scripts/bundle-dist.sh packs them from
// the fullflashes submodule, platforms/web/fullflashes), and so does
// emu-cdn.siepatch.dev, the same files through Cloudflare's cache, which is
// asked first. After it the page asks the server it came from, so a LAN
// deployment serves its own copies; the apps have no server of their own
// and ask the public one. FALLBACK_BASE (below) is the last resort.
export const PRESETS_CDN = "https://emu-cdn.siepatch.dev/fullflashes/";
export const PRESETS_BASE = "https://emu.siepatch.dev/fullflashes/";
const PAGE_BASE = globalThis.pmbNative ? PRESETS_BASE : new URL("../fullflashes/", import.meta.url).href;
const PAGE_BASES = [...new Set([PRESETS_CDN, PAGE_BASE])];

// One entry per bootable fullflash. files[0] is the main .bin; any further
// files are its .cfi-* sidecars (see SIDE_CAR_RE) and are downloaded and
// cached together with it. Each file carries its size and SHA-256, and
// zsize, what its .zst weighs; a download that does not unpack to exactly
// that size and hash is dropped. The entry's `size` is the zsizes together:
// what a first Start fetches and the cache then keeps.
// `short` is the name the UI writes for it: the phone list, titles and
// Please wait (ui/prestart.js). `clock: "2007"` starts the phone on today's
// date in 2007 unless Advanced says otherwise; without it, today.
// Extend this list as the repo grows (bundle-dist.sh checks every file
// against the submodule). The apps take it from the web page (PRESETS_URL
// below), so a new entry reaches them once the page is deployed.
const ff = (name, size, zsize, sha256) => ({ name, size, zsize, sha256 });
const sized = (p) => ({ ...p, size: p.files.reduce((n, f) => n + f.zsize, 0) });
export const PRESET_FULLFLASHES = [
  { id: "cx70v56lg3", label: "Siemens CX70v56", short: "CX70v56", clock: "2007", files: [
    ff("CX70v56lg3.bin", 33554432, 13437948, "c09757db1e7ee6c47bfc09bd8e1aa7a8264d71da0969921e7fa92271b57612ff")] },
  { id: "el71v41lg91", label: "Siemens EL71v41", short: "EL71v41", clock: "2007", files: [
    ff("EL71v41lg91.bin", 67108864, 23648784, "edd28e68f70071bbed4d25ee396a8d83cb54ee8f5cc2561a394695a68748abe0")] },
  { id: "sl65v49lg1_TIM", label: "Siemens SL65v49 (TIM)", short: "SL65v49 (TIM)", clock: "2007", files: [
    ff("SL65v49lg1_TIM.bin", 33554432, 11961986, "f12958e9500d0e2eb6c7d20750d956037f8022c72b8930e7191f5ae2bdf8a6ee")] },
  { id: "s75v40lg1", label: "Siemens S75v40", short: "S75v40", clock: "2007", files: [
    ff("S75v40lg1.bin", 67108864, 33167217, "ac28e7b1744c4413702f8be815f9d3fb0de51abb1ceb10b04b3f77530cd177d9")] },
  { id: "ke800v11b", label: "LG KE800v11b", short: "KE800v11b", clock: "2007", files: [
    ff("KE800v11b.bin", 134217728, 20394718, "8393d82336bb380efcba2037844633682af0d3fc88af44c5ced05421dbd16137"),
    ff("KE800v11b.bin.cfi-efa", 32768, 1536, "c1c79e8f006ad6ceb119ef28e703ca643e5d9ba76fa3c1fc067fcea0935aeb6f")] },
  { id: "ke970v10d", label: "LG KE970v10d", short: "KE970v10d", clock: "2007", files: [
    ff("KE970v10d.bin", 134217728, 24123174, "87ea47f6b1cf9dde68d34ad3567840fa53f4a06bf747ad5b77eb907b4e652e55"),
    ff("KE970v10d.bin.cfi-efa", 32768, 939, "55ba7207e818b6c30b2b3cdcc2d726a3baee76554fe98e56a88e5e85007df43f")] },
].map(sized);

// The apps ship the list above and then follow the deployed page's copy
// (platforms/web/scripts/bundle-dist.sh writes it): they start with the
// newest list they have, built in or fetched, and fetch the next one in the
// background, kept only when its revision is higher. Everything they need
// to start is in the app, so they start the same without a connection.
// The page on the web is as new as its server already, and uses its own.
export const PRESETS_URL = "https://emu.siepatch.dev/presets.json";
export const PRESETS_KEY = "presets";
// Raise it with every change to the list above, or the apps that already
// have this revision never take the change; tests/unit/presets.test.mjs
// fails on a list that changed without it.
export const PRESETS_REVISION = 2;
// 2: compressed files, from the servers `bases` names once, in the order
// they are asked. An app that reads format 1 keeps its own list, from
// git.siepatch.dev.
const PRESETS_FORMAT = 2;
const PRESETS_MAX = 256 << 10;

export function presetsJson(presets = PRESET_FULLFLASHES, revision = PRESETS_REVISION) {
  const listed = presets.map(({ id, label, short, files, clock }) => ({ id, label, short, files, ...(clock ? { clock } : {}) }));
  return JSON.stringify({ format: PRESETS_FORMAT, revision, bases: [PRESETS_CDN, PRESETS_BASE], presets: listed }, null, 2) + "\n";
}

const okName = (f) => typeof f === "string" && /^[\w.() -]{1,128}$/.test(f);
const okText = (t) => typeof t === "string" && t.length > 0 && t.length <= 80;
const okBytes = (n) => Number.isSafeInteger(n) && n > 0;
const okFile = (f) => okName(f?.name) && okBytes(f.size) && okBytes(f.zsize)
  && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256);

// A presets.json as { revision, bases, presets }, the entries this page can
// boot, each with the bases its files are fetched from; null when there are
// none. An entry it can't (a phone added after this app was built, a field
// it doesn't know how to read) is left out on its own, so an older app
// still offers the rest.
export function readPresets(text) {
  if (typeof text !== "string" || text.length > PRESETS_MAX) return null;
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (doc?.format !== PRESETS_FORMAT || !Array.isArray(doc.presets)) return null;
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) return null;
  const bases = doc.bases;
  const okBase = (b) => typeof b === "string" && /^https:\/\/[^\s?#]+\/$/.test(b);
  if (!Array.isArray(bases) || !bases.length || bases.length > 4 || !bases.every(okBase)) return null;
  const out = [];
  for (const p of doc.presets) {
    const files = p?.files;
    if (typeof p?.id !== "string" || !/^[\w.-]{1,64}$/.test(p.id) || out.some((q) => q.id === p.id)) continue;
    if (!okText(p.label) || !okText(p.short)) continue;
    if (!Array.isArray(files) || !files.length || !files.every(okFile)) continue;
    if (files.slice(1).some((f) => !SIDE_CAR_RE.test(f.name)) || !inferDevice(files[0].name)) continue;
    out.push({ ...sized({ id: p.id, label: p.label, short: p.short,
      ...(p.clock === "2007" ? { clock: "2007" } : {}),
      files: files.map((f) => ff(f.name, f.size, f.zsize, f.sha256)) }), bases: [...bases] });
  }
  return out.length ? { revision: doc.revision, bases: [...bases], presets: out } : null;
}

// The list to start with: the fetched one (its text) when it is newer than
// the built-in one. An app updated past the list it fetched starts with its own.
export function startPresets(fetchedText) {
  const got = readPresets(fetchedText);
  return got && got.revision > PRESETS_REVISION ? { ...got, fetched: true }
    : { revision: PRESETS_REVISION, bases: PAGE_BASES, presets: PRESET_FULLFLASHES, fetched: false };
}

// Fetches the list for the next start, kept when its revision is above
// `have`, the one in use. Whatever goes wrong (no connection, a server
// without the file, one this app can't read) leaves the last one in place.
export async function refreshPresets(store, have = PRESETS_REVISION) {
  try {
    const res = await fetch(PRESETS_URL, { mode: "cors", cache: "no-cache" });
    const text = res.ok ? await res.text() : null;
    if (!(readPresets(text)?.revision > have)) return false;
    store.set(PRESETS_KEY, text);
    return true;
  } catch {
    return false;
  }
}

// A file's name on the server carries the start of its SHA-256: what is at
// a URL never changes, so Cloudflare keeps the files for good, every server
// hands out the same bytes under it, and a download resumes without asking
// whether the file changed in between, from whichever server answers.
// The cache keeps it under one key for all of them, the public server's.
export const packedName = (f) => `${f.name}.${f.sha256.slice(0, 16)}.zst`;
const fileKey = (f) => PRESETS_BASE + encodeURIComponent(packedName(f));
const fileUrls = (entry, f) => (entry.bases ?? PAGE_BASES).map((b) => b + encodeURIComponent(packedName(f)));

// Where the presets came from before: the fullflashes repository's own
// server, the files as they are. A file comes from there when the server
// above can't hand it out (down, or deployed without the presets), and a
// file cached from there before is booted as it is.
const FALLBACK_BASE = "https://git.siepatch.dev/api/v1/repos/siepatch/fullflashes/raw/";
const fallbackUrl = (f) => FALLBACK_BASE + encodeURIComponent(f.name);

// A blocked server rarely says so: its connections hang, before any answer
// or after the first few kilobytes, until the browser gives up minutes
// later. So each server gets `answer` ms to answer and `stall` ms between
// two pieces of a file before the next one is asked, and once a server has
// timed out, the downloads of the next `skip` ms pass it by instead of
// waiting on it again.
export const presetTimeouts = { answer: 15000, stall: 20000, skip: 10 * 60000 };
const timedOutAt = new Map();   // host -> when it last timed out
const skipped = (url) => Date.now() < (timedOutAt.get(new URL(url).host) ?? -Infinity) + presetTimeouts.skip;

/* ------------------------------------------------------------------ */
/* unpacking                                                            */
/* ------------------------------------------------------------------ */

// fzstd needs about 0.3 s for a 64 MiB image, which would stop Please wait
// on the page's own thread. Node (the unit tests) has no Worker and unpacks
// in place.
export async function unzstd(bytes) {
  let out;
  if (typeof Worker === "undefined") {
    out = (await import("./fzstd.js")).decompress(bytes);
  } else {
    const w = new Worker(new URL("./unzstd-worker.js", import.meta.url), { type: "module" });
    try {
      out = await new Promise((resolve, reject) => {
        w.onmessage = ({ data }) => (data instanceof Uint8Array ? resolve(data) : reject(new Error(data?.error ?? "unzstd failed")));
        w.onerror = (e) => reject(new Error(`the unpacking worker failed: ${e.message || e.type}`));
        w.postMessage(bytes, [bytes.buffer]);
      });
    } finally {
      w.terminate();
    }
  }
  // the boot hands qemu out.buffer as the image, so it must be nothing more
  return out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out : out.slice();
}

async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

// The file's bytes from its .zst, or null when they are not the ones the
// list names. `check` also compares the hash: the first time, after a
// download; later boots trust what the cache kept and only see the size.
async function unpack(blob, f, { check = false } = {}) {
  let raw;
  try {
    raw = await unzstd(new Uint8Array(await blob.arrayBuffer()));
  } catch {
    return null;
  }
  if (raw.length !== f.size) return null;
  if (check && await sha256(raw) !== f.sha256) return null;
  return raw;
}

/* ------------------------------------------------------------------ */
/* Cache API plumbing                                                   */
/* ------------------------------------------------------------------ */

// One cache for both kinds: a .zst under the page server's URL, or the file
// as it is under the fallback's (FALLBACK_BASE), which is also where every
// preset cached before the presets were packed is
const CACHE_NAME = "fullflashes-v1";
// headers stamped on what the cache keeps, read without pulling the body out
const SIZE_HEADER = "x-fullflash-size";
// A download is kept as it comes in, in parts of PART bytes under the file's
// URL plus ?part=<offset>, so a Cancel, a lost connection or a closed tab
// costs at most one part: the next Start asks the server for the rest.
// Each part says how long the whole file is.
const PART = 8 << 20;
const TOTAL_HEADER = "x-part-total";

// `caches` can be there and refuse every call (site data blocked, some
// private modes): one open at start-up says which. Without a cache a preset
// is fetched on every Start instead.
let cacheRefused = false;
export const cacheChecked = typeof caches !== "undefined"
  ? caches.open(CACHE_NAME).then(() => {}, () => { cacheRefused = true; })
  : Promise.resolve();

export function cacheAvailable() {
  return typeof caches !== "undefined" && !cacheRefused;
}

const openCache = async () => (cacheAvailable() ? caches.open(CACHE_NAME).catch(() => null) : null);

const partUrl = (url, offset) => `${url}?part=${offset}`;
const stamped = (body, headers) => new Response(body, { headers });

// Every part kept for a file, by offset: [{ url, offset, size, total }].
async function partsOf(cache, url) {
  const keys = await cache.keys(url, { ignoreSearch: true }).catch(() => []);
  const parts = [];
  for (const req of keys) {
    const u = typeof req === "string" ? req : req.url;
    const m = /\?part=(\d+)$/.exec(u);
    const res = m && await cache.match(u).catch(() => null);
    if (!res) continue;
    parts.push({ url: u, offset: Number(m[1]), size: Number(res.headers.get(SIZE_HEADER)) || 0,
      total: Number(res.headers.get(TOTAL_HEADER)) || 0 });
  }
  return parts.sort((a, b) => a.offset - b.offset);
}

// The parts a download can go on from: one run from offset 0, every part
// where the last one ended. The rest is dropped.
async function resumable(cache, url) {
  const parts = await partsOf(cache, url);
  const run = [];
  let at = 0;
  for (const p of parts) {
    if (p.offset !== at || !p.size || p.total !== parts[0].total) break;
    run.push(p);
    at += p.size;
  }
  for (const p of parts.slice(run.length)) await cache.delete(p.url).catch(() => {});
  return run;
}

const dropParts = async (cache, parts) => {
  for (const p of parts) await cache.delete(p.url).catch(() => {});
};

// A file kept whole: its .zst, or the file as the fallback brought it.
// { key, res, packed } or null.
async function cachedFile(cache, entry, f) {
  for (const [key, packed] of [[fileKey(f), true], [fallbackUrl(f), false]]) {
    const res = await cache.match(key).catch(() => null);
    if (res) return { key, res, packed };
  }
  return null;
}

// Which of the entry's files are already cached. Returned state:
//   { complete, count, totalSize } — count is the files with anything kept,
//   whole or in parts, and totalSize the bytes kept for them.
export async function entryCacheState(entry) {
  const cache = await openCache();
  if (!cache) return { complete: false, count: 0, totalSize: 0 };
  let count = 0, totalSize = 0, complete = true;
  for (const f of entry.files) {
    const res = (await cachedFile(cache, entry, f))?.res;
    if (res) {
      count++;
      totalSize += Number(res.headers.get(SIZE_HEADER)) || 0;
      continue;
    }
    complete = false;
    const kept = (await partsOf(cache, fileKey(f))).reduce((n, p) => n + p.size, 0);
    if (kept) { count++; totalSize += kept; }
  }
  return { complete, count, totalSize };
}

// One file's .zst, from where its kept parts end, reporting (name, bytes
// fetched now, bytes this request brings) as it streams in; then unpacked
// and checked against the list. Returns { raw, stored }: stored is false when
// the cache would not keep it whole (it stays in parts, and the next Start
// puts it together without the network).
async function fetchFile(cache, key, url, f, onProgress, signal) {
  if (skipped(url)) throw new Unreachable(new Error("timed out a moment ago"));
  // this request's own abort, for a timeout, besides the caller's Cancel
  const ctl = new AbortController();
  const cancel = () => ctl.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  let timedOut = false, timer = 0;
  const wait = (ms) => {
    clearTimeout(timer);
    if (ms != null) timer = setTimeout(() => { timedOut = true; ctl.abort(); }, ms);
  };
  try {
    return await fetchFileWith(cache, key, url, f, onProgress, ctl.signal, wait);
  } catch (e) {
    if (signal?.aborted) throw e;
    if (timedOut) timedOutAt.set(new URL(url).host, Date.now());
    // a lost connection too: the next server goes on from the parts kept
    if (timedOut || e instanceof TypeError) throw new Unreachable(e);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// fetchFile's work. wait(ms) arms the timeout that ends the request, wait(null) disarms it.
async function fetchFileWith(cache, key, url, f, onProgress, signal, wait) {
  let parts = cache ? await resumable(cache, key) : [];
  let have = parts.reduce((n, p) => n + p.size, 0);
  let total = parts[0]?.total ?? 0;
  let keep = !!cache;   // false once the cache refuses a part: the rest stays in memory
  const memory = [];

  if (!(have && have === total)) {
    const headers = have ? { Range: `bytes=${have}-` } : {};
    // no-store: the HTTP cache would keep a second copy of every preset
    let res;
    wait(presetTimeouts.answer);
    try {
      res = await fetch(url, { mode: "cors", cache: "no-store", signal, headers });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new Unreachable(e);
    }
    const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
    if (res.status === 206 && have && range && Number(range[1]) === have) {
      total = Number(range[2]);
    } else if (res.status === 200) {
      // a server that sends it whole, ranges or not
      await dropParts(cache, parts);
      parts = [];
      have = 0;
      total = Number(res.headers.get("content-length")) || 0;
    } else if (res.status === 206) {
      // a range other than the one asked for: start over next time
      await dropParts(cache, parts);
      throw new Error(`${f.name}: HTTP ${res.status}`);
    } else {
      throw new Unreachable(new Error(`HTTP ${res.status}`));
    }

    let buf = [], bufLen = 0, offset = have, loaded = 0;
    const flush = async () => {
      if (!bufLen) return;
      const blob = new Blob(buf);
      const at = offset;
      buf = [];
      offset += bufLen;
      bufLen = 0;
      if (keep) {
        try {
          const part = partUrl(key, at);
          await cache.put(part, stamped(blob, {
            [SIZE_HEADER]: String(blob.size), [TOTAL_HEADER]: String(total),
          }));
          parts.push({ url: part, offset: at, size: blob.size });
          return;
        } catch {
          keep = false;
        }
      }
      memory.push(blob);
    };
    const reader = res.body.getReader();
    try {
      for (;;) {
        wait(presetTimeouts.stall);
        const { done, value } = await reader.read();
        if (done) break;
        buf.push(value);
        bufLen += value.byteLength;
        loaded += value.byteLength;
        onProgress?.(f.name, loaded, total - have);
        if (bufLen >= PART) await flush();
      }
    } catch (e) {
      // what came before a Cancel, a dropped connection or a stall is good:
      // kept for the next Start
      await flush().catch(() => {});
      throw e;
    }
    wait(null);
    await flush();
  }

  const blobs = [];
  for (const p of parts) {
    const b = await (await cache.match(p.url).catch(() => null))?.blob();
    if (!b) throw new Error(`${f.name}: part of the download went missing from the cache — press Start again`);
    blobs.push(b);
  }
  const zst = new Blob([...blobs, ...memory], { type: "application/zstd" });
  const raw = (!total || zst.size === total) ? await unpack(zst, f, { check: true }) : null;
  if (!raw) {
    if (cache) await dropParts(cache, await partsOf(cache, key));
    throw new Error(`${f.name} did not arrive as the preset list has it — it was dropped, Start downloads it again.`);
  }
  let stored = false;
  if (keep) {
    try {
      await cache.put(key, stamped(zst, { "Content-Type": "application/zstd", [SIZE_HEADER]: String(zst.size) }));
      stored = true;
      await dropParts(cache, parts);
    } catch { /* the parts stay: the next Start puts the file together from them */ }
  }
  return { raw, stored };
}

// The server did not answer the request at all, or answered it with an
// error: the file is fetched from the fallback instead. A connection lost
// partway is not this; its parts wait for the next Start.
class Unreachable extends Error {
  constructor(cause) {
    super("unreachable", { cause });
  }
}

// The file from the fallback, whole: that server answers no ranged request
// from another origin (its preflight allows no Range), so there
// is nothing to resume, and the file is kept as it came.
async function fetchRaw(cache, f, onProgress, signal) {
  const url = fallbackUrl(f);
  const res = await fetch(url, { mode: "cors", cache: "no-store", signal });
  if (!res.ok) throw new Error(`${f.name}: HTTP ${res.status} from ${new URL(url).host}`);
  const total = Number(res.headers.get("content-length")) || f.size;
  const chunks = [];
  let loaded = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.(f.name, loaded, total);
  }
  const blob = new Blob(chunks);
  const raw = new Uint8Array(await blob.arrayBuffer());
  if (raw.length !== f.size || await sha256(raw) !== f.sha256) {
    throw new Error(`${f.name} did not arrive as the preset list has it — Start downloads it again.`);
  }
  let stored = false;
  if (cache) {
    try {
      await cache.put(url, stamped(blob, { [SIZE_HEADER]: String(blob.size) }));
      stored = true;
    } catch { /* booted from memory this time */ }
  }
  return { raw, stored };
}

// fetchFile from each of the entry's servers in turn, the next one going on
// where the last left off, then fetchRaw when none of them can hand the file
// out; a network failure (fetch's bare "TypeError: Failed to fetch") said in
// words. An aborted signal rejects with AbortError.
async function fetchWithWords(cache, entry, f, onProgress, signal) {
  const key = fileKey(f);
  const hosts = [];
  try {
    for (const url of fileUrls(entry, f)) {
      hosts.push(new URL(url).host);
      try {
        return { ...await fetchFile(cache, key, url, f, onProgress, signal), fallback: false };
      } catch (e) {
        if (!(e instanceof Unreachable) || signal?.aborted) throw e;
      }
    }
    hosts.push(new URL(FALLBACK_BASE).host);
    const got = await fetchRaw(cache, f, onProgress, signal);
    // a .zst that stopped partway is not needed any more
    if (got.stored) await dropParts(cache, await partsOf(cache, key));
    return { ...got, fallback: true };
  } catch (e) {
    if (!(e instanceof TypeError) || signal?.aborted) throw e;
    const from = hosts.length > 1 ? `${hosts.slice(0, -1).join(", ")} or ${hosts.at(-1)}` : hosts[0];
    throw new Error(`Could not download ${f.name} from ${from}`
      + " — check the connection and press Start again to go on.", { cause: e });
  }
}

// A cached file's bytes; one that is not its size (or does not unpack) is dropped.
async function readFile(cache, { key, res, packed }, f) {
  const raw = packed ? await unpack(await res.blob(), f) : new Uint8Array(await res.arrayBuffer());
  if (raw && raw.length === f.size) return raw;
  await cache.delete(key).catch(() => {});
  throw new Error(`${f.name} was damaged in the cache — it was dropped, Start downloads it again.`);
}

// Downloads every file of the entry that is not cached whole yet (a file
// kept in parts goes on where they end) and returns all of them unpacked, in
// entry.files order (main .bin first, sidecars after): { files: [{ name,
// bytes }], stored, fallback }. stored is false when the cache is
// unavailable or would not keep a file (a quota): the entry boots from
// memory this time. fallback is true when a file came from FALLBACK_BASE.
// Aborting the optional signal throws AbortError; what came in stays cached.
export async function downloadEntry(entry, onProgress, signal) {
  const cache = await openCache();
  const files = [];
  let stored = !!cache, fallback = false;
  for (const f of entry.files) {
    signal?.throwIfAborted();
    const kept = cache && await cachedFile(cache, entry, f);
    if (kept) {
      files.push({ name: f.name, bytes: await readFile(cache, kept, f) });
      continue;
    }
    const got = await fetchWithWords(cache, entry, f, onProgress, signal);
    stored &&= got.stored;
    fallback ||= got.fallback;
    files.push({ name: f.name, bytes: got.raw });
  }
  // a Cancel while the last file went into the cache
  signal?.throwIfAborted();
  return { files, stored, fallback };
}

export async function deleteEntry(entry) {
  const cache = await caches.open(CACHE_NAME);
  for (const f of entry.files) {
    await cache.delete(fileKey(f));
    await cache.delete(fallbackUrl(f));
    await dropParts(cache, await partsOf(cache, fileKey(f)));
  }
}

// Read the entry back from the cache, unpacked, in entry.files order.
// Throws if a file is not cached whole, or no longer unpacks to its size.
export async function readCachedEntry(entry) {
  const cache = await caches.open(CACHE_NAME);
  const out = [];
  for (const f of entry.files) {
    const kept = await cachedFile(cache, entry, f);
    if (!kept) throw new Error(`${f.name} is not cached — download it again`);
    out.push({ name: f.name, bytes: await readFile(cache, kept, f) });
  }
  return out;
}
