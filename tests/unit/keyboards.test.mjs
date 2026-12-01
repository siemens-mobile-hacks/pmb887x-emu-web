import { test } from "node:test";
import assert from "node:assert/strict";
import { typingTable, forDevice, caseStep, KBD_KEYBOARDS } from "../../site/features/keyboards.js";

test("typingTable: multi-tap counts take the shortest cycle", () => {
  const t = typingTable("siemens");
  assert.deepEqual(t.chars.get("a"), { key: "2", count: 1 });
  assert.deepEqual(t.chars.get("c"), { key: "2", count: 3 });
  assert.equal(typingTable("no-such-keyboard").chars.get("a").key, "2");
});

test("typingTable: ring picker takes the shorter way round (Siemens)", () => {
  const s75 = typingTable("s75").chars.get("§");
  assert.deepEqual(s75.keys, ["star", ...Array(24).fill("right"), "center"]);
  const gen = typingTable("siemens").chars.get("§").keys;
  assert.equal(gen[0], "star");
  assert.equal(gen.at(-1), "center");
  assert.ok(gen.slice(1, -1).every((k) => k === gen[1]));
});

test("typingTable: paged picker turns the fewer pages (LG) and carries its waits", () => {
  const t = typingTable("ke800");
  assert.deepEqual(t.chars.get("<"), { keys: ["star", "down", "down", "1", "left_soft"], settle: 800, after: 600 });
  assert.deepEqual(t.chars.get("}").keys, ["star", "up", "1", "left_soft"]);
});

test("forDevice: the device's own, else its chip's, else the default", () => {
  const set = { default: "d", pmb8875: "c", "siemens-x": "own" };
  assert.equal(forDevice(set, "siemens-x", "pmb8875"), "own");
  assert.equal(forDevice(set, "siemens-y", "pmb8875"), "c");
  assert.equal(forDevice(set, "siemens-y", "pmb8876"), "d");
  assert.equal(forDevice(5, "a", "b"), 5);
});

test("caseStep: Siemens keeps the case it left; LG wraps every capital", () => {
  const sie = KBD_KEYBOARDS.s75.upper, lg = KBD_KEYBOARDS.ke800.upper;
  const run = (up, seq) => {
    let state = "lower";
    return seq.map((a) => { const r = caseStep(up, state, a); state = r.state; return [r.before.join(), state]; });
  };
  const U = { upper: true, letter: true }, l = { upper: false, letter: true }, d = { upper: false, letter: false };
  assert.deepEqual(run(sie, [U, U, U, l]), [["hash", "one"], ["hash", "caps"], ["", "caps"], ["hash", "lower"]]);
  assert.deepEqual(run(sie, [U, d, l]), [["hash", "one"], ["", "lower"], ["", "lower"]]);
  const r = caseStep(lg, "lower", U);
  assert.deepEqual([r.before, r.after, r.state], [lg.before, lg.after, "lower"]);
  assert.deepEqual(caseStep(lg, "lower", l), { before: [], after: [], state: "lower" });
  assert.deepEqual(caseStep(undefined, "one", U), { before: [], after: [], state: "one" });
});

// The legend is what the user reads off the key, the typing table what
// pressing it types: every Cyrillic letter printed on a key must be typed by
// that key (the table may type more than the key prints, ё on 3 say).
test("legends: a key's Cyrillic letters are typed by that key", () => {
  const bad = [];
  for (const [id, kbd] of Object.entries(KBD_KEYBOARDS)) {
    const { chars } = typingTable(id);
    for (const [v, { subs }] of Object.entries(kbd.variants)) {
      for (const key of Object.keys(subs ?? {})) {
        const missing = [...subs[key]].filter((c) => /[Ѐ-ӿ]/.test(c) && chars.get(c)?.key !== key);
        if (missing.length) bad.push(`${id}/${v} ${key}: ${missing.join("")} is not typed by its key`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("screenKeys: Siemens keyboards tap their soft-key bar, LG ones have none", () => {
  for (const id of ["siemens", "s75"]) {
    assert.deepEqual(KBD_KEYBOARDS[id].screenKeys.keys.map((k) => k.key), ["left_soft", "center", "right_soft"]);
  }
  for (const id of ["ke800", "ke970"]) assert.equal(KBD_KEYBOARDS[id].screenKeys, undefined);
});

test("trimBoard: the generic keypad without the keys the phone's board lacks; a phone's own keypad as it is", async () => {
  const { KBD_BOARDS, BOARD_KEY, trimBoard } = await import("../../site/features/keyboards.js");
  // a CX70's board (bsp e0a5937): no volume, camera, play, music or PTT
  const cx70 = new Set(["NAV_UP", "NAV_DOWN", "NAV_LEFT", "NAV_RIGHT", "NAV_CENTER", "SOFT_LEFT", "SOFT_RIGHT",
    "SEND", "END_CALL", "NUM0", "NUM1", "NUM2", "NUM3", "NUM4", "NUM5", "NUM6", "NUM7", "NUM8", "NUM9", "STAR", "BROWSER"]);
  const has = (k) => cx70.has(BOARD_KEY[k]);
  const g = trimBoard(KBD_BOARDS.generic, has);
  assert.deepEqual(g.auxLeft.map((d) => d.key), ["browser"]);
  const cells = g.rows.flatMap((r) => r.keys);
  assert.equal(cells.length, KBD_BOARDS.generic.rows.flatMap((r) => r.keys).length);
  assert.deepEqual(cells.filter((c) => c.gap).length, 1);   // # has no key here
  assert.ok(cells.some((c) => c.key === "center"));
  assert.equal(trimBoard(KBD_BOARDS.s75, has), KBD_BOARDS.s75);
  assert.equal(trimBoard(KBD_BOARDS.generic, null), KBD_BOARDS.generic);
  for (const b of Object.values(KBD_BOARDS)) {
    const keys = [...(b.auxLeft ?? []), ...(b.auxRight ?? []), ...b.rows.flatMap((r) => r.keys.flatMap((d) => d.keys ?? [d]))];
    for (const d of keys) assert.ok(BOARD_KEY[d.key], `${d.key} has a board name`);
  }
});
