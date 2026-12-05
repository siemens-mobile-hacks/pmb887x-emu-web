import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  PRESET_FULLFLASHES, PRESETS_REVISION, PRESETS_URL, PRESETS_KEY,
  presetsJson, readPresets, startPresets, refreshPresets,
} from "../../site/features/fullflashes.js";

const entry = (over = {}) => ({
  id: "s75v40lg1", label: "Siemens S75v40", short: "S75v40", files: ["S75v40lg1.bin"], size: 67108864, ...over,
});
const doc = (presets, revision = PRESETS_REVISION + 1, format = 1) => JSON.stringify({ format, revision, presets });

// The list as it was at PRESETS_REVISION. A change to the list fails here:
// raise PRESETS_REVISION in site/features/fullflashes.js, then put both new
// values here. Without the raise the apps keep the list they have.
const PINNED = { revision: 1, sha256: "77e1a469f0e9e46e85b98e2bba9711ee6b916b4aee38ce3cde683ce369113d97" };

test("presets: a changed list has a new revision", () => {
  const sha256 = createHash("sha256").update(JSON.stringify(PRESET_FULLFLASHES)).digest("hex");
  assert.deepEqual({ revision: PRESETS_REVISION, sha256 }, PINNED);
});

test("presets: every one of today's starts in 2007", () => {
  for (const p of PRESET_FULLFLASHES) assert.equal(p.clock, "2007", p.id);
});

test("presetsJson: the apps read back what the page publishes", () => {
  assert.deepEqual(readPresets(presetsJson()), { revision: PRESETS_REVISION, presets: PRESET_FULLFLASHES });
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
    entry({ id: "phone", files: ["Z99v10.bin"] }),               // no rules for the phone
    entry({ id: "side", files: ["S75v40lg1.bin", "notes.txt"] }),  // not a sidecar
    entry({ id: "path", files: ["../S75v40lg1.bin"] }),
    entry({ id: "http", files: ["http://x/S75.bin"] }),
    entry({ id: "size", size: "64M" }),
    entry({ id: "label", label: "" }),
    entry({ id: "bad id/" }),
    null,
    entry({ id: "url", files: ["https://example.org/S75v40.bin"] }),
    entry({ id: "lg", files: ["KE800v11b.bin", "KE800v11b.bin.cfi-efa"] }),
  ]));
  assert.deepEqual(got.presets.map((p) => p.id), ["ok", "url", "lg"]);
});

test("readPresets: nothing usable is null", () => {
  for (const text of [null, "", "{", "[]", doc([]), doc([entry()], 2, 2), JSON.stringify({ format: 1, revision: 2 }),
    doc([entry()], 0), doc([entry()], "3"), JSON.stringify({ format: 1, presets: [entry()] }),
    doc([entry({ files: [] })]), " ".repeat(300 << 10)]) {
    assert.equal(readPresets(text), null, String(text).slice(0, 40));
  }
});

test("startPresets: a fetched list only when it is newer than the built-in one", () => {
  const builtIn = { revision: PRESETS_REVISION, presets: PRESET_FULLFLASHES, fetched: false };
  assert.deepEqual(startPresets(null), builtIn);
  assert.deepEqual(startPresets("{"), builtIn);
  assert.deepEqual(startPresets(doc([entry()], PRESETS_REVISION)), builtIn);
  assert.deepEqual(startPresets(doc([entry()], PRESETS_REVISION - 1)), builtIn);
  const newer = startPresets(doc([entry({ id: "n" })], PRESETS_REVISION + 1));
  assert.deepEqual([newer.revision, newer.fetched, newer.presets.map((p) => p.id)], [PRESETS_REVISION + 1, true, ["n"]]);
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
  t.mock.method(globalThis, "fetch", answer(doc([entry({ files: ["Z99.bin"] })])));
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
