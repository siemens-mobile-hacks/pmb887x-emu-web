import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  PRESET_FULLFLASHES, PRESETS_REVISION, PRESETS_URL, PRESETS_KEY, PRESETS_BASE, PRESETS_CDN,
  presetsJson, readPresets, startPresets, refreshPresets,
} from "../../site/features/fullflashes.js";

const BASE = "https://mirror.example.org/ff/";
const BASES = ["https://cdn.example.org/ff/", BASE];
const file = (name, over = {}) => ({ name, size: 67108864, zsize: 33167217, sha256: "a".repeat(64), ...over });
const entry = (over = {}) => ({
  id: "s75v40lg1", label: "Siemens S75v40", short: "S75v40", files: [file("S75v40lg1.bin")], ...over,
});
const doc = (presets, revision = PRESETS_REVISION + 1, { format = 2, bases = BASES } = {}) =>
  JSON.stringify({ format, revision, bases, presets });
const ids = (got) => got.presets.map((p) => p.id);

// The list as it was at PRESETS_REVISION. A change to the list fails here:
// raise PRESETS_REVISION in site/features/fullflashes.js, then put both new
// values here. Without the raise the apps keep the list they have.
const PINNED = { revision: 2, sha256: "d658cf0ce6694a0a3c3762a69d9ccdf349c96236f8a910ff06a5d36cd954c747" };

test("presets: a changed list has a new revision", () => {
  const sha256 = createHash("sha256").update(JSON.stringify(PRESET_FULLFLASHES)).digest("hex");
  assert.deepEqual({ revision: PRESETS_REVISION, sha256 }, PINNED);
});

test("presets: every one of today's starts in 2007", () => {
  for (const p of PRESET_FULLFLASHES) assert.equal(p.clock, "2007", p.id);
});

test("presets: an entry's size is what its .zst files weigh", () => {
  for (const p of PRESET_FULLFLASHES) assert.equal(p.size, p.files.reduce((n, f) => n + f.zsize, 0), p.id);
});

test("presetsJson: the apps read back what the page publishes, fetched from the CDN, then the public server", () => {
  const got = readPresets(presetsJson());
  const bases = [PRESETS_CDN, PRESETS_BASE];
  assert.equal(got.revision, PRESETS_REVISION);
  assert.deepEqual(got.bases, bases);
  assert.deepEqual(got.presets, PRESET_FULLFLASHES.map((p) => ({ ...p, bases })));
  assert.equal(JSON.parse(presetsJson()).presets.some((p) => "size" in p || "bases" in p), false,
    "size and the servers are said once, not per entry");
});

test("readPresets: every entry is fetched from the list's servers, its size from its files", () => {
  const [p] = readPresets(doc([entry({ size: 5, files: [file("S75v40lg1.bin", { zsize: 7 })] })])).presets;
  assert.deepEqual(p.bases, BASES);
  assert.equal(p.size, 7);
});

test("readPresets: a preset without a clock starts today, an unknown clock is left out", () => {
  const [plain, odd] = readPresets(doc([entry(), entry({ id: "b", clock: "1999" })])).presets;
  assert.equal("clock" in plain, false);
  assert.equal("clock" in odd, false);
});

test("readPresets: an entry this app can't boot is dropped, the rest kept", () => {
  const got = readPresets(doc([
    entry({ id: "ok" }),
    entry({ id: "ok" }),                                         // the same id again
    entry({ id: "phone", files: [file("Z99v10.bin")] }),                         // no rules for the phone
    entry({ id: "side", files: [file("S75v40lg1.bin"), file("notes.txt")] }),    // not a sidecar
    entry({ id: "path", files: [file("../S75v40lg1.bin")] }),
    entry({ id: "url", files: [file("https://example.org/S75v40.bin")] }),
    entry({ id: "name", files: ["S75v40lg1.bin"] }),                             // format 1's plain names
    entry({ id: "size", files: [file("S75v40lg1.bin", { size: "64M" })] }),
    entry({ id: "zsize", files: [file("S75v40lg1.bin", { zsize: 0 })] }),
    entry({ id: "hash", files: [file("S75v40lg1.bin", { sha256: "A".repeat(64) })] }),
    entry({ id: "label", label: "" }),
    entry({ id: "bad id/" }),
    null,
    entry({ id: "lg", files: [file("KE800v11b.bin"), file("KE800v11b.bin.cfi-efa", { size: 32768, zsize: 1536 })] }),
  ]));
  assert.deepEqual(ids(got), ["ok", "lg"]);
});

test("readPresets: nothing usable is null", () => {
  for (const text of [null, "", "{", "[]", doc([]), doc([entry()], 3, { format: 1 }), JSON.stringify({ format: 2, revision: 3, bases: BASES }),
    doc([entry()], 0), doc([entry()], "3"), JSON.stringify({ format: 2, bases: BASES, presets: [entry()] }),
    doc([entry()], 3, { bases: null }), doc([entry()], 3, { bases: [] }), doc([entry()], 3, { bases: BASE }),
    doc([entry()], 3, { bases: [BASE, "http://mirror.example.org/ff/"] }), doc([entry()], 3, { bases: Array(5).fill(BASE) }),
    doc([entry()], 3, { bases: ["https://mirror.example.org/ff"] }), doc([entry()], 3, { bases: ["https://x/?a=/"] }),
    doc([entry({ files: [] })]), " ".repeat(300 << 10)]) {
    assert.equal(readPresets(text), null, String(text).slice(0, 40));
  }
});

test("startPresets: a fetched list only when it is newer than the built-in one", () => {
  const builtIn = (got) => assert.deepEqual([got.revision, got.presets, got.fetched], [PRESETS_REVISION, PRESET_FULLFLASHES, false]);
  builtIn(startPresets(null));
  builtIn(startPresets("{"));
  builtIn(startPresets(doc([entry()], PRESETS_REVISION)));
  builtIn(startPresets(doc([entry()], PRESETS_REVISION - 1)));
  const newer = startPresets(doc([entry({ id: "n" })], PRESETS_REVISION + 1));
  assert.deepEqual([newer.revision, newer.fetched, newer.bases, ids(newer)], [PRESETS_REVISION + 1, true, BASES, ["n"]]);
});

test("refreshPresets: keeps a list it can read when it is newer, and only that", async (t) => {
  const kept = new Map();
  const store = { set: (k, v) => kept.set(k, v) };
  const answer = (body, status = 200) => async (url, opts) => {
    assert.equal(url, PRESETS_URL);
    assert.equal(opts.mode, "cors");
    return new Response(body, { status });
  };
  t.mock.method(globalThis, "fetch", answer("not found", 404));
  assert.equal(await refreshPresets(store), false);
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(await refreshPresets(store), false);
  t.mock.method(globalThis, "fetch", answer(doc([entry({ files: [file("Z99.bin")] })])));
  assert.equal(await refreshPresets(store), false);
  t.mock.method(globalThis, "fetch", answer(doc([entry()], PRESETS_REVISION)));
  assert.equal(await refreshPresets(store), false, "the same revision as the built-in list");
  t.mock.method(globalThis, "fetch", answer(doc([entry()], 5)));
  assert.equal(await refreshPresets(store, 5), false, "the same revision as the fetched list in use");
  assert.equal(kept.size, 0);

  const good = doc([entry({ clock: "2007" })], 6);
  t.mock.method(globalThis, "fetch", answer(good));
  assert.equal(await refreshPresets(store, 5), true);
  assert.equal(kept.get(PRESETS_KEY), good);
});
