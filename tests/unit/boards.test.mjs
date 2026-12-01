import { test } from "node:test";
import assert from "node:assert/strict";
import {
  untar, boardText, boardChain, readPanel, readBoardName, readAccessories, boardCpu, gsmBoardHasRadio, boardHasDisplay, boardHasSimSlot,
  boardKeys, boardFlashSize, FLASH_MIN,
} from "../../site/features/boards.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";

// a minimal ustar archive: one 512-byte header per file, data padded to 512
function tar(files) {
  const blocks = [];
  for (const [name, text, opts = {}] of files) {
    const data = new TextEncoder().encode(text);
    const h = new Uint8Array(512);
    const put = (off, s) => h.set(new TextEncoder().encode(s), off);
    put(0, opts.name ?? name);
    put(124, data.length.toString(8).padStart(11, "0") + " ");
    put(156, opts.type ?? "0");
    put(257, opts.magic ?? "ustar\u000000");
    if (opts.prefix) put(345, opts.prefix);
    blocks.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of blocks) { out.set(b, o); o += b.length; }
  return out.buffer;
}

const read = (buf) => {
  const got = [];
  untar(buf, (name, data) => got.push([name, new TextDecoder().decode(data)]));
  return got;
};

test("untar: names, contents, ./ and the ustar prefix, directories skipped", () => {
  const buf = tar([
    ["a.toml", "x = 1\n"],
    ["./b.toml", "y".repeat(700)],
    ["dir/", "", { type: "5" }],
    ["c.toml", "z", { prefix: "include/" }],
  ]);
  assert.deepEqual(read(buf), [["a.toml", "x = 1\n"], ["b.toml", "y".repeat(700)], ["include/c.toml", "z"]]);
});

test("untar: an empty archive yields nothing", () => {
  assert.deepEqual(read(new ArrayBuffer(1024)), []);
});

// "<len> key=value\n", len counting its own digits and the bytes
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const bytes = (n) => new TextEncoder().encode(String(n) + body).length;
  let n = bytes(0);
  while (bytes(n) !== n) n = bytes(n);
  return String(n) + body;
}

test("untar: pax and GNU long names name the next file; globals and ._* skipped", () => {
  const long = "include/" + "d".repeat(70) + "/" + "e".repeat(70) + "/плата.toml";
  const buf = tar([
    ["pax_global_header", paxRecord("comment", "x"), { type: "g" }],
    ["./PaxHeaders/x", paxRecord("mtime", "1") + paxRecord("path", long), { type: "x" }],
    [long.slice(0, 99), "pax"],
    ["././@LongLink", long.replace("плата", "gnu") + "\0", { type: "L", magic: "ustar  \0" }],
    [long.slice(0, 99), "gnu", { magic: "ustar  \0" }],
    ["._a.toml", "apple"],
    ["include/._b.toml", "apple"],
    ["a.toml", "a"],
  ]);
  assert.deepEqual(read(buf), [[long, "pax"], [long.replace("плата", "gnu"), "gnu"], ["a.toml", "a"]]);
});

test("untar: no ustar magic, no archive", () => {
  assert.throws(() => read(tar([["a.toml", "a", { magic: "\0".repeat(8) }]])), /not a ustar archive/);
  const junk = new Uint8Array(2048).fill(0x41);
  assert.throws(() => read(junk.buffer), /not a ustar archive/);
});

function load(files) {
  boardText.clear();
  for (const [k, v] of Object.entries(files)) boardText.set(k, v);
}

test("boardChain follows extends, board first, and stops at the cap and on cycles", () => {
  load({
    "p.toml": 'extends = "include/q.toml"\n', "include/q.toml": "q = 1\n",
    "c0.toml": 'extends = "c1.toml"\n', "c1.toml": 'extends = "c0.toml"\n',
  });
  assert.deepEqual(boardChain("p.toml").map(([f]) => f), ["p.toml", "include/q.toml"]);
  assert.equal(boardChain("c0.toml").length, 5);
  assert.deepEqual(boardChain("missing.toml"), []);
});

test("boardChain resolves extends from the including file's directory", () => {
  load({
    "p.toml": 'extends = "include/q.toml"\n', "include/q.toml": 'extends = "r.toml"\n',
    "include/r.toml": 'extends = "../s.toml"\n', "r.toml": "wrong = 1\n", "s.toml": "s = 1\n",
  });
  assert.deepEqual(boardChain("p.toml").map(([f]) => f), ["p.toml", "include/q.toml", "include/r.toml", "s.toml"]);
});

test("readers take the first file of the chain that answers", () => {
  load({
    "phone.toml": 'extends = "base.toml"\n[board]\nvendor = "Siemens"\n[peripheral.LCD0]\nwidth = 132\n',
    "base.toml": '[board]\nvendor = "X"\nmodel = "Y"\ncpu.type = "pmb8876"\n[peripheral.LCD0]\nwidth = 132\nheight = 176\n'
      + '[peripheral.RF]\ntype = "pmb6270"\n',
    "bare.toml": "[board]\n",
  });
  assert.deepEqual(readPanel("phone.toml"), { w: 132, h: 176 });
  assert.equal(readBoardName("phone.toml"), "X Y");
  assert.equal(boardCpu("phone"), "pmb8876");
  assert.equal(gsmBoardHasRadio("phone"), true);
  assert.equal(gsmBoardHasRadio("bare"), false);
  assert.equal(readPanel("bare.toml"), null);
  assert.equal(readBoardName("nope.toml"), null);
});

test("boardHasDisplay: an LCD0 panel anywhere in the chain, with or without a size", () => {
  load({
    "phone.toml": 'extends = "include/sg2.toml"\n[board]\nmodel = "S75"\n',
    "include/sg2.toml": '[peripheral.LCD0]\ntype = "ssd1286"\nbus = "DIF"\n',
    "chip.toml": '[board]\ncpu.type = "pmb8876"\n[peripheral.GIMMICK]\ntype = "s1d13732"\n# [peripheral.LCD0]\n',
  });
  assert.equal(boardHasDisplay("phone"), true);
  assert.equal(boardHasDisplay("chip"), false);
  assert.equal(boardHasDisplay("missing"), false);
});

test("readPanel: a panel named by type alone has its model's size", () => {
  load({
    "s75.toml": 'extends = "include/sg2.toml"\n[board]\nmodel = "S75"\n',
    "include/sg2.toml": '[peripheral.LCD0]\ntype = "ssd1286"\nbus = "DIF"\n',
    "sl65.toml": 'extends = "include/sg2.toml"\n[peripheral.LCD0]\ntype = "l2f50250"\n',
    "big.toml": '[peripheral.LCD0]\ntype = "jbt6k71"\n',
  });
  assert.deepEqual(readPanel("s75.toml"), { w: 132, h: 176 });
  assert.deepEqual(readPanel("sl65.toml"), { w: 130, h: 130 }, "the board's own type before the include's");
  assert.deepEqual(readPanel("big.toml"), { w: 240, h: 320 }, "lcd.c's default");
});

test("boardHasSimSlot: a slot in the board or an include, not in a comment", () => {
  load({
    "phone.toml": 'extends = "include/sg2.toml"\n[board]\nmodel = "S75"\n',
    "include/sg2.toml": '[peripheral.SIM]\ntype = "iso7816-slot"\n',
    "noslot.toml": '[board]\n# [peripheral.SIM]\n# type = "iso7816-slot"\n',
  });
  assert.equal(boardHasSimSlot("phone"), true);
  assert.equal(boardHasSimSlot("noslot"), false);
  assert.equal(boardHasSimSlot("missing"), false);
});

test("readAccessories: the profile names one brace deep, default and unplugged", () => {
  load({
    "a.toml": `[peripheral.CONN]
type = "accessory-connector"
default = "data-cable"
unplugged = "none"
accessories = {
  none = { id = 0 },  # comment with = sign
  data-cable = { id = 1, nested = { deep = 2 } },
  "quoted = not a key" = 3,
  music_set = { id = "x}" },
}
[peripheral.OTHER]
type = "foo"
`,
    "child.toml": 'extends = "a.toml"\n[peripheral.X]\ntype = "bar"\n',
    "plain.toml": '[peripheral.CONN]\ntype = "accessory-connector"\n',
  });
  const want = { names: ["none", "data-cable", "music_set"], default: "data-cable", unplugged: "none" };
  assert.deepEqual(readAccessories("a.toml"), want);
  assert.deepEqual(readAccessories("child.toml"), want);
  assert.deepEqual(readAccessories("plain.toml"), { names: [], default: null, unplugged: null });
  assert.equal(readAccessories("missing.toml"), null);
});

test("boardKeys: a key-matrix's keys.NAME and a key-switch's key, over the chain", () => {
  load({
    "include/inc.toml": [
      "[peripheral.KEYPAD_MATRIX]", 'type = "key-matrix"', "keys.NAV_UP = [4, 3]", "keys.NUM1 = [3, 0]",
      "[peripheral.END_KEY] # the power key", 'type = "key-switch"', 'key = "END_CALL"',
      "[peripheral.LCD0]", 'type = "lcd"', "keys.NOT_A_KEY = 1",
      "[startup.ONLINE]", 'keys = ["END_CALL"]',
    ].join("\n"),
    // a board adding keys to its include's matrix names no type of its own
    "b.toml": ['extends = "include/inc.toml"', "[peripheral.KEYPAD_MATRIX]", "  keys.QWERTY_MINUS = [5, 4]"].join("\n"),
    "chip.toml": "[board]\nmodel = \"PMB8876\"\n",
  });
  assert.deepEqual([...boardKeys("b")].sort(), ["END_CALL", "NAV_UP", "NUM1", "QWERTY_MINUS"]);
  assert.equal(boardKeys("chip"), null);
  assert.equal(boardKeys("missing"), null);
});

// The bsp's own boards: the keys upstream's keypad rework (bsp e0a5937)
// left off the phones that lack them, and the boards that keep theirs.
const BSP_BOARDS = new URL("../../bsp/lib/data/board/", import.meta.url);
test("boardKeys on the bsp's boards", { skip: !existsSync(BSP_BOARDS) && "no bsp checkout" }, () => {
  const files = {};
  const walk = (dir) => {
    for (const e of readdirSync(new URL(dir, BSP_BOARDS), { withFileTypes: true })) {
      if (e.isDirectory()) walk(dir + e.name + "/");
      else if (e.name.endsWith(".toml")) files[dir + e.name] = readFileSync(new URL(dir + e.name, BSP_BOARDS), "utf8");
    }
  };
  walk("");
  load(files);
  const has = (dev, ...k) => k.forEach((n) => assert.ok(boardKeys(dev).has(n), `${dev} has ${n}`));
  const lacks = (dev, ...k) => k.forEach((n) => assert.ok(!boardKeys(dev).has(n), `${dev} lacks ${n}`));
  const base = ["NAV_UP", "NAV_DOWN", "NAV_LEFT", "NAV_RIGHT", "NAV_CENTER", "SOFT_LEFT", "SOFT_RIGHT", "SEND", "END_CALL",
    "NUM0", "NUM1", "NUM9", "STAR", "HASH"];
  for (const dev of ["siemens-s75", "siemens-el71", "siemens-cx70", "siemens-c81", "siemens-sl65", "lg-ke970", "siemens-sk65ru"]) has(dev, ...base);
  lacks("siemens-cx70", "VOLUME_UP", "VOLUME_DOWN", "CAMERA", "PLAY_PAUSE");
  lacks("siemens-c81", "CAMERA", "PLAY_PAUSE");
  has("siemens-c81", "VOLUME_UP", "VOLUME_DOWN");
  has("siemens-s75", "CAMERA", "PLAY_PAUSE", "VOLUME_UP", "VOLUME_DOWN");
  lacks("siemens-m72", "MUSIC", "PLAY_PAUSE", "CAMERA", "PTT");
  has("siemens-sk65ru", "QWERTY_MINUS", "QWERTY_Q");
  assert.equal(boardKeys("siemens-pmb8876"), null);
});

test("boardFlashSize: the cfi-flash chips together, the board's own section first", () => {
  load({
    "include/x75.toml": [
      "[peripheral.FLASH0]", 'type = "cfi-flash"', "flash = { vid = 0x0089, pid = 0x880D }",
      "[peripheral.FLASH1]", 'type = "cfi-flash"', "flash = { vid = 0x0089, pid = 0x881C }",
    ].join("\n"),
    "x75.toml": 'extends = "include/x75.toml"\n',
    // its own chip in its include's section, one with a pid list, one unknown
    "own.toml": ['extends = "include/x75.toml"', "[peripheral.FLASH1]", "flash = { vid = 0x0020, pid = 0x8819 }"].join("\n"),
    "list.toml": ["[peripheral.FLASH0]", 'type = "cfi-flash"', "flash = { vid = 0x0001, pid = [0x227E, 0x2230, 0x2200] }"].join("\n"),
    "odd.toml": ["[peripheral.FLASH0]", 'type = "cfi-flash"', "flash = { vid = 0x00AA, pid = 0x1234 }"].join("\n"),
    "chip.toml": "[board]\nmodel = \"PMB8876\"\n",
  });
  assert.equal(boardFlashSize("x75"), 64 << 20);
  assert.equal(boardFlashSize("own"), 96 << 20);
  assert.equal(boardFlashSize("list"), 32 << 20);
  assert.equal(boardFlashSize("odd"), null);
  assert.equal(boardFlashSize("chip"), null);
  assert.equal(FLASH_MIN, 32 << 20);
});

test("boardFlashSize on the bsp's boards: the presets' sizes", { skip: !existsSync(BSP_BOARDS) && "no bsp checkout" }, () => {
  const files = {};
  const walk = (dir) => {
    for (const e of readdirSync(new URL(dir, BSP_BOARDS), { withFileTypes: true })) {
      if (e.isDirectory()) walk(dir + e.name + "/");
      else if (e.name.endsWith(".toml")) files[dir + e.name] = readFileSync(new URL(dir + e.name, BSP_BOARDS), "utf8");
    }
  };
  walk("");
  load(files);
  for (const [dev, mib] of [["siemens-cx70", 32], ["siemens-sl65", 32], ["siemens-s75", 64], ["siemens-el71", 64],
    ["siemens-c81", 64], ["siemens-s66", 32], ["lg-ke800", 128], ["lg-ke970", 128]]) {
    assert.equal(boardFlashSize(dev), mib << 20, dev);
  }
});
