import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import {
  inferDevice, variantFor, detectDevice, downloadEntry, readCachedEntry, entryCacheState, deleteEntry, presetTimeouts, packedName,
} from "../../site/features/fullflashes.js";

const BOARD_DIR = new URL("../../bsp/lib/data/board/", import.meta.url);
const RECALC = new URL("../../site/dist/siemens-recalc.js", import.meta.url);

test("inferDevice: substring rules, longer tokens first", () => {
  assert.equal(inferDevice("KE800-v11b.bin"), "lg-ke800");
  assert.equal(inferDevice("rr_ff_el71_stock.bin"), "siemens-el71");
  assert.equal(inferDevice("E71_v45.bin"), "siemens-e71");
  assert.equal(inferDevice("cl61a.bin"), "siemens-cl61a");
  assert.equal(inferDevice("CL61.bin"), "siemens-cl61");
  assert.equal(inferDevice("SK65RU_v53.bin"), "siemens-sk65ru");
  assert.equal(inferDevice("sk65 ru.bin"), "siemens-sk65ru");
  assert.equal(inferDevice("SK65_v50.bin"), "siemens-sk65");
  assert.equal(inferDevice("ME75.bin"), "siemens-me75");
  assert.equal(inferDevice("s75_working20060710172101.bin"), "siemens-s75");
  assert.equal(inferDevice("CX70_FW56_clean.bin"), "siemens-cx70");
  assert.equal(inferDevice("BROKEN)S66_no_recalc.bin"), null, "S66 runs as the S65, flagged");
  assert.equal(inferDevice("CF75v23.bin"), "siemens-cf75");
  assert.equal(inferDevice("unknown.bin"), null);
  // whole tokens, as the page reads a picked file's name
  const whole = (n) => inferDevice(n, { whole: true });
  for (const [n, dev] of [["S75v40lg1.bin", "siemens-s75"], ["SL65v49lg1_TIM.bin", "siemens-sl65"],
    ["KE800v11b.bin", "lg-ke800"], ["rr_ff_el71_stock.bin", "siemens-el71"], ["cl61a.bin", "siemens-cl61a"],
    ["CL61.bin", "siemens-cl61"], ["E71_v45.bin", "siemens-e71"]]) assert.equal(whole(n), dev, n);
  for (const n of ["fullflash_3fe71a.bin", "devs7.bin", "my_CS75_x.bin", "MC60_VS75.bin", "rrC81 .bin"]) {
    assert.equal(whole(n), null, n);
  }
});

test("variantFor: exact model names only, rebadges flagged inexact", () => {
  assert.deepEqual(variantFor("C1F0"), { device: "siemens-el71", exact: true });
  assert.deepEqual(variantFor("c66"), { device: "siemens-c65", exact: false });
  assert.deepEqual(variantFor("s66"), { device: "siemens-s65", exact: false });
  assert.equal(variantFor("S665"), null);
  assert.equal(variantFor("CL61A"), null);
});

// Every bsp board with a model of its own has a filename rule, unless
// MODEL_VARIANTS runs that model on another board (S66 on the S65's, the
// owner's choice): a board the rules miss is found by the image only. The
// bare chip boards name no phone, and upstream's EL71 config calls itself
// E71 (BOARD_NAME_FIXUPS in app.js).
test("DEVICE_RULES: one rule per bsp phone board", { skip: !existsSync(BOARD_DIR) && "no bsp checkout" }, () => {
  const missed = [];
  for (const f of readdirSync(BOARD_DIR).filter((f) => f.endsWith(".toml"))) {
    const id = f.slice(0, -5);
    if (/^(apoxi|generic)-|^siemens-pmb887[56]$/.test(id) || id === "siemens-el71") continue;
    const model = readFileSync(new URL(f, BOARD_DIR), "utf8").match(/^model\s*=\s*"([^"]+)"/m)?.[1];
    if (variantFor(model ?? "")) continue;
    if (inferDevice(model ?? "") !== id) missed.push(`${id} (model ${model})`);
  }
  assert.deepEqual(missed, []);
});

// a head the library's probe accepts: the CJKT mark and the vendor/model
// records at the four offsets siemensfw reads
function siemensHead(model) {
  const h = new Uint8Array(0x90000);
  const put = (s, off) => h.set(new TextEncoder().encode(s), off);
  put("CJKT", 0x3c);
  for (const v of [0x8fc80, 0x220, 0x880, 0xc80]) { put("SIEMENS", v); put(model, v - 16); }
  return new Blob([h]);
}

test("detectDevice: the stand-in table, else the library's board wherever it exists",
  { skip: !existsSync(RECALC) && "no site/dist/siemens-recalc.js (scripts/build-recalc-wasm.sh)" }, async () => {
  const has = (...ids) => (dev) => ids.includes(dev);
  assert.deepEqual(await detectDevice(siemensHead("CF75"), has("siemens-cf75")),
    { device: "siemens-cf75", model: "CF75", exact: true });
  // S66 has a board, and still runs as the S65
  assert.deepEqual(await detectDevice(siemensHead("S66"), has("siemens-s66", "siemens-s65")),
    { device: "siemens-s65", model: "S66", exact: false });
  // a board no rule knows yet is still taken when it exists
  assert.deepEqual(await detectDevice(siemensHead("ZX99"), has("siemens-zx99")),
    { device: "siemens-zx99", model: "ZX99", exact: true });
  assert.deepEqual(await detectDevice(siemensHead("ZX99"), has()),
    { device: null, model: "ZX99", exact: false });
  // no board of its own: the stand-in, flagged
  assert.deepEqual(await detectDevice(siemensHead("C66"), has("siemens-c65")),
    { device: "siemens-c65", model: "C66", exact: false });
  assert.equal(await detectDevice(new Blob([new Uint8Array(0x1000)])), null);
});

// The Cache API over a Map, and two servers, a CDN and the page's, that hand
// out `files` (name -> raw bytes) as .zst with byte ranges, as nginx does.
// `cut` makes the next answer for a name break off after that many bytes,
// and `stall` stop sending there until the request is aborted; `down` (the
// page's server) and `cdnDown` make one unreachable, answer with that
// status, or ("hang") never answer. The fallback, git.siepatch.dev, hands
// out the files as they are.
const BASE = "https://srv.test/ff/";
const CDN = "https://cdn.test/ff/";
const KEY = "https://emu.siepatch.dev/fullflashes/";
const OLD = "https://git.siepatch.dev/api/v1/repos/siepatch/fullflashes/raw/";
const MiB = 1 << 20;

function fakeServer(t, files) {
  const store = new Map();
  const cache = {
    match: async (url) => store.get(url)?.clone(),
    put: async (url, res) => { store.set(url, new Response(await res.blob(), { headers: res.headers })); },
    delete: async (url) => store.delete(url),
    keys: async (url, { ignoreSearch } = {}) =>
      [...store.keys()].filter((k) => (ignoreSearch ? k.split("?")[0] === url.split("?")[0] : k === url)).map((k) => ({ url: k })),
  };
  globalThis.caches = { open: async () => cache };
  t.after(() => { delete globalThis.caches; });
  const served = {};
  const put = (name, raw) => { served[name] = { zst: new Uint8Array(zstdCompressSync(raw)) }; };
  for (const [name, raw] of Object.entries(files)) put(name, raw);
  const cut = {};
  const stall = {};
  const requests = [];
  const state = { down: null, cdnDown: null, fallbackDown: false, noRanges: false };
  t.mock.method(globalThis, "fetch", async (url, opts = {}) => {
    if (url.startsWith(OLD)) {
      const name = decodeURIComponent(url.slice(OLD.length));
      requests.push({ name, fallback: true, range: opts.headers?.Range ?? null });
      if (state.fallbackDown) throw new TypeError("Failed to fetch");
      return files[name] ? new Response(files[name], { headers: { "content-length": String(files[name].length) } })
        : new Response("not found", { status: 404 });
    }
    const base = [BASE, CDN].find((b) => url.startsWith(b));
    const name = decodeURIComponent(url.slice(base.length)).replace(/\.[0-9a-f]{16}\.zst$/, "");
    const h = opts.headers ?? {};
    requests.push({ name, host: new URL(base).host, range: h.Range ?? null });
    const down = base === CDN ? state.cdnDown : state.down;
    if (down === "network") throw new TypeError("Failed to fetch");
    const aborted = () => new Promise((resolve) => {
      if (opts.signal?.aborted) resolve();
      opts.signal?.addEventListener("abort", resolve, { once: true });
    });
    if (down === "hang") {
      await aborted();
      throw opts.signal.reason;
    }
    if (down) return new Response("down", { status: down });
    const s = served[name];
    if (!s) return new Response("not found", { status: 404 });
    if (url !== base + encodeURIComponent(packedName({ name, sha256: sha(files[name]) }))) {
      return new Response("not found", { status: 404 });
    }
    const from = h.Range && !state.noRanges ? Number(/bytes=(\d+)-/.exec(h.Range)[1]) : 0;
    const stop = cut[name];
    delete cut[name];
    const hold = stall[name];
    delete stall[name];
    let pos = from;
    const stream = new ReadableStream({
      async pull(c) {
        if (stop != null && pos >= stop) { c.error(new TypeError("network error")); return; }
        if (hold != null && pos >= hold) {
          await aborted();
          c.error(opts.signal.reason);
          return;
        }
        const n = Math.min(MiB, s.zst.length - pos, (stop ?? hold) != null ? (stop ?? hold) - pos : Infinity);
        if (!n) { c.close(); return; }
        c.enqueue(s.zst.slice(pos, pos + n));
        pos += n;
      },
    });
    const headers = { "content-length": String(s.zst.length - from) };
    if (from) headers["content-range"] = `bytes ${from}-${s.zst.length - 1}/${s.zst.length}`;
    return new Response(stream, { status: from ? 206 : 200, headers });
  });
  const key = (name) => KEY + encodeURIComponent(packedName({ name, sha256: sha(files[name]) }));
  return { store, served, put, cut, stall, requests, state, key };
}

const sha = (b) => createHash("sha256").update(b).digest("hex");
const presetOf = (id, files, srv, bases = [BASE]) => ({
  id, bases,
  files: Object.entries(files).map(([name, raw]) => ({ name, size: raw.length, zsize: srv.served[name].zst.length, sha256: sha(raw) })),
});
const noise = (n, seed = 1) => {
  const b = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; b[i] = x >>> 24; }
  return b;
};

test("downloadEntry: a preset is kept packed and read back unpacked", async (t) => {
  const files = { "X.bin": new Uint8Array(1000).fill(7), "X.bin.cfi-efa": new Uint8Array(24).fill(1) };
  const srv = fakeServer(t, files);
  const entry = presetOf("x", files, srv);
  const got = await downloadEntry(entry);
  assert.equal(got.stored, true);
  assert.deepEqual(got.files.map((f) => [f.name, f.bytes.length, f.bytes[0]]), [["X.bin", 1000, 7], ["X.bin.cfi-efa", 24, 1]]);
  assert.deepEqual([...srv.store.keys()], [srv.key("X.bin"), srv.key("X.bin.cfi-efa")], "whole files, no parts left");
  assert.equal((await srv.store.get(srv.key("X.bin")).clone().arrayBuffer()).byteLength, srv.served["X.bin"].zst.length, "kept packed");
  const back = await readCachedEntry(entry);
  assert.deepEqual(back.map((f) => [f.name, f.bytes.length, f.bytes[0]]), [["X.bin", 1000, 7], ["X.bin.cfi-efa", 24, 1]]);
  assert.equal(back[0].bytes.buffer.byteLength, 1000, "the image's buffer is the image alone");
  assert.deepEqual(await entryCacheState(entry), { complete: true, count: 2, totalSize: entry.files[0].zsize + entry.files[1].zsize });
});

test("downloadEntry: a broken download goes on where it stopped", async (t) => {
  const files = { "R.bin": noise(9 * MiB) };
  const srv = fakeServer(t, files);
  const entry = presetOf("r", files, srv);
  srv.state.fallbackDown = true;
  const stop = 8 * MiB + MiB / 2;
  srv.cut["R.bin"] = stop;
  await assert.rejects(downloadEntry(entry), /Could not download R\.bin from srv\.test or git\.siepatch\.dev/);
  assert.deepEqual(await entryCacheState(entry), { complete: false, count: 1, totalSize: stop }, "every byte that came is kept");

  const seen = [];
  const got = await downloadEntry(entry, (name, loaded, total) => seen.push([loaded, total]));
  assert.deepEqual(srv.requests.at(-1), { name: "R.bin", host: "srv.test", range: `bytes=${stop}-` });
  assert.equal(seen.at(-1)[0], entry.files[0].zsize - stop, "progress counts what this request brings");
  assert.equal(sha(got.files[0].bytes), entry.files[0].sha256);
  assert.deepEqual([...srv.store.keys()], [srv.key("R.bin")], "the parts gave way to the whole file");
});

test("downloadEntry: a server that ignores the Range sends the file whole, and the parts give way", async (t) => {
  const files = { "P.bin": noise(9 * MiB, 2) };
  const srv = fakeServer(t, files);
  const entry = presetOf("p", files, srv);
  srv.state.fallbackDown = true;
  srv.cut["P.bin"] = 8 * MiB + 100;
  await assert.rejects(downloadEntry(entry), /Could not download/);
  srv.state.noRanges = true;
  const got = await downloadEntry(entry);
  assert.equal(srv.requests.at(-1).range, `bytes=${8 * MiB + 100}-`, "asked for the rest");
  assert.equal(sha(got.files[0].bytes), entry.files[0].sha256, "and took it whole");
  assert.deepEqual([...srv.store.keys()], [srv.key("P.bin")]);
});

test("downloadEntry: a file that is not the one the list names is dropped", async (t) => {
  const files = { "Y.bin": new Uint8Array(1000) };
  const srv = fakeServer(t, files);
  const entry = presetOf("y", files, srv);
  srv.put("Y.bin", new Uint8Array(1000).fill(3));
  await assert.rejects(downloadEntry(entry), /Y\.bin did not arrive as the preset list has it/);
  assert.equal(srv.store.size, 0);
  srv.put("Y.bin", new Uint8Array(999));
  await assert.rejects(downloadEntry(entry), /did not arrive/);
});

test("readCachedEntry: a file damaged in the cache is dropped", async (t) => {
  const files = { "Z.bin": new Uint8Array(1000) };
  const srv = fakeServer(t, files);
  const entry = presetOf("z", files, srv);
  srv.store.set(srv.key("Z.bin"), new Response(zstdCompressSync(new Uint8Array(512))));
  await assert.rejects(readCachedEntry(entry), /Z\.bin was damaged in the cache/);
  assert.equal(srv.store.size, 0);
  srv.store.set(srv.key("Z.bin"), new Response("not zstd"));
  await assert.rejects(readCachedEntry(entry), /damaged/);
});

test("downloadEntry: a file the cache will not keep is handed back from memory", async (t) => {
  const files = { "Q.bin": new Uint8Array(1000).fill(7), "Q.bin.cfi-efa": new Uint8Array(24) };
  const srv = fakeServer(t, files);
  const entry = presetOf("q", files, srv);
  const { open } = globalThis.caches;
  globalThis.caches.open = async () => {
    const c = await open();
    return { ...c, put: async (url, res) => {
      if (url.startsWith(srv.key("Q.bin"))) throw new DOMException("quota", "QuotaExceededError");
      return c.put(url, res);
    } };
  };
  const got = await downloadEntry(entry);
  assert.equal(got.stored, false);
  assert.deepEqual(got.files.map((f) => [f.name, f.bytes.length, f.bytes[0]]), [["Q.bin", 1000, 7], ["Q.bin.cfi-efa", 24, 0]]);
  assert.deepEqual([...srv.store.keys()], [srv.key("Q.bin.cfi-efa")], "the sidecar the cache took stays cached");

  globalThis.caches.open = async () => { throw new DOMException("denied", "SecurityError"); };
  const again = await downloadEntry(entry);
  assert.deepEqual([again.stored, again.files.length], [false, 2], "a refusing cache: everything from memory");
  assert.deepEqual(await entryCacheState(entry), { complete: false, count: 0, totalSize: 0 });
});

test("deleteEntry: the parts of a download go too", async (t) => {
  const files = { "D.bin": noise(9 * MiB, 3) };
  const srv = fakeServer(t, files);
  const entry = presetOf("d", files, srv);
  srv.state.fallbackDown = true;
  srv.cut["D.bin"] = 8 * MiB + 1;
  await assert.rejects(downloadEntry(entry));
  assert.equal(srv.store.size, 2);
  await deleteEntry(entry);
  assert.equal(srv.store.size, 0);
});

test("downloadEntry: with the page's server out of reach, the file comes as it is from git.siepatch.dev", async (t) => {
  const files = { "F.bin": new Uint8Array(1000).fill(5), "F.bin.cfi-efa": new Uint8Array(24).fill(6) };
  const srv = fakeServer(t, files);
  const entry = presetOf("f", files, srv);
  srv.state.down = "network";
  const got = await downloadEntry(entry);
  assert.deepEqual([got.stored, got.fallback], [true, true]);
  assert.deepEqual(got.files.map((f) => [f.name, f.bytes.length, f.bytes[0]]), [["F.bin", 1000, 5], ["F.bin.cfi-efa", 24, 6]]);
  assert.deepEqual([...srv.store.keys()], [OLD + "F.bin", OLD + "F.bin.cfi-efa"], "kept as they came");
  assert.equal(srv.requests.filter((r) => r.fallback).some((r) => r.range), false, "no ranges asked of the fallback");
  assert.deepEqual(await entryCacheState(entry), { complete: true, count: 2, totalSize: 1024 });
  srv.state.down = null;
  const back = await readCachedEntry(entry);
  assert.deepEqual(back.map((f) => f.bytes[0]), [5, 6], "booted uncompressed, without asking again");
  await deleteEntry(entry);
  assert.equal(srv.store.size, 0);
});

test("downloadEntry: a server without the presets (404) falls back too", async (t) => {
  const files = { "N.bin": new Uint8Array(1000).fill(2) };
  const srv = fakeServer(t, files);
  const entry = presetOf("n", files, srv);
  srv.state.down = 404;
  const got = await downloadEntry(entry);
  assert.equal(got.fallback, true);
  assert.equal(got.files[0].bytes[0], 2);
});

test("downloadEntry: both servers out of reach is said with both names", async (t) => {
  const files = { "B.bin": new Uint8Array(1000) };
  const srv = fakeServer(t, files);
  const entry = presetOf("b", files, srv);
  srv.state.down = "network";
  srv.state.fallbackDown = true;
  await assert.rejects(downloadEntry(entry), /Could not download B\.bin from srv\.test or git\.siepatch\.dev/);
});

test("downloadEntry: the CDN is asked first, and the page's server only when it is not there", async (t) => {
  const files = { "C.bin": new Uint8Array(1000).fill(8) };
  const srv = fakeServer(t, files);
  const entry = presetOf("c", files, srv, [CDN, BASE]);
  assert.equal((await downloadEntry(entry)).files[0].bytes[0], 8);
  assert.deepEqual(srv.requests.map((r) => r.host), ["cdn.test"]);
  await deleteEntry(entry);
  srv.state.cdnDown = 503;
  const got = await downloadEntry(entry);
  assert.deepEqual([got.fallback, got.files[0].bytes[0]], [false, 8]);
  assert.deepEqual(srv.requests.slice(1).map((r) => r.host), ["cdn.test", "srv.test"]);
});

test("downloadEntry: a connection lost partway on the CDN goes on from the page's server where it stopped", async (t) => {
  const files = { "L.bin": noise(9 * MiB, 4) };
  const srv = fakeServer(t, files);
  const entry = presetOf("l", files, srv, [CDN, BASE]);
  srv.cut["L.bin"] = 8 * MiB + 10;
  const got = await downloadEntry(entry);
  assert.equal(got.fallback, false);
  assert.deepEqual(srv.requests.map((r) => [r.host, r.range]), [["cdn.test", null], ["srv.test", `bytes=${8 * MiB + 10}-`]]);
  assert.equal(sha(got.files[0].bytes), entry.files[0].sha256);
  assert.deepEqual([...srv.store.keys()], [srv.key("L.bin")]);
});

test("downloadEntry: with both packed servers out, git.siepatch.dev", async (t) => {
  const files = { "G.bin": new Uint8Array(1000).fill(7) };
  const srv = fakeServer(t, files);
  const entry = presetOf("g", files, srv, [CDN, BASE]);
  srv.state.cdnDown = "network";
  srv.state.down = 404;
  const got = await downloadEntry(entry);
  assert.deepEqual([got.fallback, got.files[0].bytes[0]], [true, 7]);
  srv.state.fallbackDown = true;
  await deleteEntry(entry);
  await assert.rejects(downloadEntry(entry), /Could not download G\.bin from cdn\.test, srv\.test or git\.siepatch\.dev/);
});

test("readCachedEntry: a preset cached uncompressed before the presets were packed still boots", async (t) => {
  const files = { "V.bin": new Uint8Array(1000).fill(9) };
  const srv = fakeServer(t, files);
  const entry = presetOf("v", files, srv);
  srv.store.set(OLD + "V.bin", new Response(files["V.bin"], { headers: { "x-fullflash-size": "1000" } }));
  assert.deepEqual(await entryCacheState(entry), { complete: true, count: 1, totalSize: 1000 });
  assert.equal((await readCachedEntry(entry))[0].bytes[0], 9);
  const got = await downloadEntry(entry);
  assert.equal(srv.requests.length, 0, "nothing downloaded");
  assert.equal(got.files[0].bytes.length, 1000);
  srv.store.set(OLD + "V.bin", new Response(new Uint8Array(512)));
  await assert.rejects(readCachedEntry(entry), /V\.bin was damaged in the cache/);
});

// short timeouts for the tests below, and no skipping unless a test asks
function quickTimeouts(t, skip = 0) {
  const was = { ...presetTimeouts };
  Object.assign(presetTimeouts, { answer: 50, stall: 50, skip });
  t.after(() => Object.assign(presetTimeouts, was));
}

test("downloadEntry: a page server that never answers (an ISP's block) gives way to the fallback", async (t) => {
  quickTimeouts(t);
  const files = { "H.bin": new Uint8Array(1000).fill(4) };
  const srv = fakeServer(t, files);
  const entry = presetOf("h", files, srv);
  srv.state.down = "hang";
  const got = await downloadEntry(entry);
  assert.deepEqual([got.fallback, got.stored, got.files[0].bytes[0]], [true, true, 4]);
});

test("downloadEntry: a download that stalls partway gives way to the fallback, its parts dropped once that is in", async (t) => {
  quickTimeouts(t);
  const files = { "S.bin": noise(9 * MiB, 5) };
  const srv = fakeServer(t, files);
  const entry = presetOf("s", files, srv);
  srv.stall["S.bin"] = 8 * MiB + 5;
  const got = await downloadEntry(entry);
  assert.equal(got.fallback, true);
  assert.equal(sha(got.files[0].bytes), entry.files[0].sha256);
  assert.deepEqual([...srv.store.keys()], [OLD + "S.bin"]);
});

test("downloadEntry: once the page server timed out, the next downloads go to the fallback straight away", async (t) => {
  quickTimeouts(t, 60000);
  const files = { "A.bin": new Uint8Array(1000).fill(1), "C.bin": new Uint8Array(1000).fill(3) };
  const srv = fakeServer(t, files);
  srv.state.down = "hang";
  assert.equal((await downloadEntry(presetOf("a", { "A.bin": files["A.bin"] }, srv))).fallback, true);
  srv.state.down = null;
  const before = srv.requests.length;
  assert.equal((await downloadEntry(presetOf("c", { "C.bin": files["C.bin"] }, srv))).fallback, true);
  assert.deepEqual(srv.requests.slice(before).map((r) => !!r.fallback), [true], "the page server was not asked");
  presetTimeouts.skip = 0;
  await deleteEntry(presetOf("c", { "C.bin": files["C.bin"] }, srv));
  assert.equal((await downloadEntry(presetOf("c", { "C.bin": files["C.bin"] }, srv))).fallback, false, "asked again after the skip");
});

test("downloadEntry: a Cancel while the page server hangs is a Cancel, not a fallback", async (t) => {
  quickTimeouts(t);
  presetTimeouts.answer = 10000;
  const files = { "K.bin": new Uint8Array(1000) };
  const srv = fakeServer(t, files);
  srv.state.down = "hang";
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new DOMException("cancelled", "AbortError")), 30);
  await assert.rejects(downloadEntry(presetOf("k", files, srv), null, ctl.signal), { name: "AbortError" });
  assert.equal(srv.requests.some((r) => r.fallback), false);
});
