import { test } from "node:test";
import assert from "node:assert/strict";
import { CAP, NativeEngine } from "../../site/engine/engine-native.js";

const ALL = Object.values(CAP).reduce((a, b) => a | b, 0);
const UPSTREAM = CAP.KEYS_TIMED | CAP.ACCESSORY | CAP.MUTE;

function fakePort() {
  return { sent: [], postMessage(m) { this.sent.push(m); }, start() {}, close() { this.closed = true; }, onmessage: null };
}

// a started engine whose qemu has said hello
function live(caps = ALL, opts = {}) {
  const port = fakePort();
  const mod = new NativeEngine(port, caps, opts);
  mod.start([]);
  port.onmessage({ data: { t: "started" } });
  const hello = new DataView(new ArrayBuffer(9));
  hello.setUint8(0, 0x01);
  hello.setUint16(1, 1, true);
  hello.setUint32(5, caps, true);
  port.onmessage({ data: { t: "q", data: hello.buffer } });
  port.sent.length = 0;
  return { port, mod };
}

function status(fields = {}) {
  const v = new DataView(new ArrayBuffer(65));
  v.setUint8(0, 0x03);
  v.setBigInt64(1, BigInt(fields.vclock ?? 0), true);
  v.setBigUint64(9, BigInt(fields.fbUpdates ?? 0), true);
  v.setBigInt64(25, BigInt(fields.keyLastAt ?? 0), true);
  v.setUint32(33, fields.keySeqDone ?? 0, true);
  v.setUint32(37, fields.cmdSeqDone ?? 0, true);
  v.setInt32(41, fields.cardState ?? 0, true);
  v.setInt32(53, fields.cardUnmount ?? 0, true);
  v.setInt32(57, fields.gsm ?? -1, true);
  return { t: "q", data: v.buffer };
}

const sentQ = (port) => port.sent.filter((m) => m.t === "q").map((m) => new DataView(m.data));

test("native engine: the members follow the caps, so the page drops what qemu lacks", () => {
  const { mod } = live(UPSTREAM);
  assert.equal(mod.kind, "native");
  assert.ok(mod.sendKeyAfter && mod.accessoryPlug && mod.setMuted);
  for (const name of ["cardEject", "cardInsert", "cardWrites", "micPut", "gsmState", "halts",
    "clockBanked", "relayReady", "netAttach", "insns", "audioRing", "setRec"]) {
    assert.equal(mod[name], undefined, name);
  }
  assert.ok(live(ALL).mod.cardEject);
  assert.equal(mod.module, undefined);
});

test("native engine: a key is a KEY message, and the queue counts what STATUS has not seen done", () => {
  const { port, mod } = live();
  mod.sendKeyAfter(30, true, 100000);
  mod.sendKeyAfter(30, false, 120000);
  const [k1, k2] = sentQ(port);
  assert.deepEqual([k1.getUint8(4), k1.getUint32(5, true), k1.getUint32(9, true), k1.getUint8(13), k1.getInt32(17, true)],
    [0x81, 1, 30, 1, 100000]);
  assert.equal(k2.getUint32(5, true), 2);
  assert.equal(mod.keysQueued(), 2);
  // a STATUS older than the keys can never make the queue look empty
  port.onmessage({ data: status({ keySeqDone: 0 }) });
  assert.equal(mod.keysQueued(), 2);
  port.onmessage({ data: status({ keySeqDone: 2, keyLastAt: 5e9, vclock: 6e9 }) });
  assert.equal(mod.keysQueued(), 0);
  assert.equal(mod.keyLastAt(), 5e9);
  assert.equal(mod.vclock(), 6e9);
});

test("native engine: keys before qemu's hello are dropped, as the wasm exports drop them", () => {
  const port = fakePort();
  const mod = new NativeEngine(port, ALL, {});
  mod.start([]);
  mod.sendKey(30, true);
  assert.equal(port.sent.filter((m) => m.t === "q").length, 0);
  assert.equal(mod.keysQueued(), 0);
});

test("native engine: an unmount is pending at once, and an older STATUS cannot undo it", () => {
  const { port, mod } = live();
  mod.cardUnmount();
  assert.equal(mod.cardUnmountState(), 1);
  const card = port.sent.find((m) => m.t === "card");
  assert.equal(card.op, 3);
  port.onmessage({ data: status({ cmdSeqDone: card.seq - 1, cardUnmount: 0 }) });
  assert.equal(mod.cardUnmountState(), 1);
  port.onmessage({ data: status({ cmdSeqDone: card.seq, cardUnmount: 2 }) });
  assert.equal(mod.cardUnmountState(), 2);
});

test("native engine: an insert names the card's path, an accessory goes by name", () => {
  const { port, mod } = live();
  mod.cardInsert("/data/card.img");
  const card = port.sent.find((m) => m.t === "card");
  assert.deepEqual([card.op, card.path], [2, "/data/card.img"]);
  mod.accessoryPlug("headset");
  const [acc] = sentQ(port);
  assert.equal(acc.getUint8(4), 0x84);
  assert.equal(new TextDecoder().decode(new Uint8Array(acc.buffer, 9)), "headset");
});

test("native engine: the mic's samples go as one MIC, none drops the queue", () => {
  const { port, mod } = live();
  assert.equal(mod.micPut(Int16Array.of(1, -2, 300)), 3);
  assert.equal(mod.micPut(new Int16Array(4096)), 2048);
  assert.equal(mod.micPut(new Int16Array(0)), 0);
  const mics = sentQ(port).filter((d) => d.getUint8(4) === 0x86);
  assert.deepEqual(mics.map((d) => d.byteLength - 5), [6, 4096, 0]);
  assert.deepEqual([...new Int16Array(mics[0].buffer.slice(5))], [1, -2, 300]);
});

test("native engine: a frame's rectangle lands in the screen buffer, and a credit goes back", () => {
  const { port, mod } = live();
  const W = 4, H = 3, x = 1, y = 1, w = 2, h = 2;
  const v = new DataView(new ArrayBuffer(13 + w * h * 4));
  v.setUint8(0, 0x02);
  [W, H, x, y, w, h].forEach((n, i) => v.setUint16(1 + i * 2, n, true));
  for (let i = 0; i < w * h; i++) v.setUint32(13 + i * 4, 0x00112233 + i, true);
  port.onmessage({ data: { t: "q", data: v.buffer } });
  assert.equal(mod.fbTakeDirty(), 1);
  assert.equal(mod.fbTakeDirty(), 0);
  assert.deepEqual([mod.fbWidth(), mod.fbHeight(), mod.fbStride()], [4, 3, 16]);
  const fb = mod.fbPixels(W * H);
  assert.deepEqual([...fb.subarray(0, W * H)], [0, 0, 0, 0, 0, 0x00112233, 0x00112234, 0, 0, 0x00112235, 0x00112236, 0]);
  const credit = sentQ(port).find((d) => d.getUint8(4) === 0x82);
  assert.equal(credit.getUint32(5, true), 1);
});

const chan = (text) => ({ t: "q", data: new Uint8Array([0x04, 0, ...text.split("").map((c) => c.charCodeAt(0))]).buffer });

test("native engine: the guest's serial bytes go to the tap as they come, and into the log", () => {
  const { port, mod } = live();
  const seen = [];
  mod.tapSerial("/serial.log", (b) => seen.push(new TextDecoder("latin1").decode(b)));
  port.onmessage({ data: chan("hi\n") });
  port.onmessage({ data: chan("ok") });
  assert.deepEqual(seen, ["hi\n", "ok"]);
  assert.equal(new TextDecoder().decode(mod.readFile("/serial.log")), "hi\nok");
  assert.equal(new TextDecoder().decode(mod.readFile("/serial.log", 3)), "ok");
  assert.equal(mod.size("/serial.log"), 5);
});

test("native engine: an untapped log is still kept, for the page's poll", () => {
  const { port, mod } = live();
  port.onmessage({ data: chan("hi\n") });
  assert.equal(mod.exists("/serial.log"), true);
  assert.equal(new TextDecoder().decode(mod.readFile("/serial.log")), "hi\n");
});

const piece = (id, path, all, at, n) => ({ t: "piece", id, path, at, size: all.length, bytes: all.slice(at, at + n).buffer });

test("native engine: the run's files come back in pieces before its exit, for Restart and the downloads", () => {
  const exits = [];
  const { port, mod } = live(ALL, { onExit: (c) => exits.push([c, [...mod.readFile("/data/fullflash.bin")]]) });
  const flash = new Uint8Array([1, 2, 3, 4, 5, 6]);
  port.onmessage({ data: piece(0, "/data/fullflash.bin", flash, 0, 4) });
  port.onmessage({ data: piece(0, "/data/fullflash.bin", flash, 4, 2) });
  port.onmessage({ data: { t: "exit", code: 0 } });
  assert.deepEqual(exits, [[0, [1, 2, 3, 4, 5, 6]]]);
  assert.ok(port.closed);
});

test("native engine: files go to the bridge in pieces of their own, not as views of a bigger buffer", () => {
  const port = fakePort();
  const mod = new NativeEngine(port, ALL, {});
  const big = new Uint8Array(64);
  mod.writeFile("/boards/a.toml", big.subarray(8, 12));
  mod.tapSerial("/serial.log", () => {});
  mod.setEnv("PMB887X_BOARD", "/boards/a.toml");
  mod.start(["-display", "page"]);
  const puts = port.sent.filter((m) => m.t === "put");
  assert.deepEqual(puts.map((m) => [m.path, m.at, m.bytes.byteLength, m.bytes.buffer.byteLength]), [["/boards/a.toml", 0, 4, 4]]);
  assert.deepEqual(port.sent.at(-1), { t: "start", argv: ["-display", "page"], env: { PMB887X_BOARD: "/boards/a.toml" } });
});

test("native engine: a /data file written during the run goes to the run directory at once", () => {
  const { port, mod } = live();
  mod.writeFile("/data/card.img", Uint8Array.of(1, 2));
  mod.writeFile("/boards/late.toml", Uint8Array.of(3));
  const puts = port.sent.filter((m) => m.t === "put");
  assert.deepEqual(puts.map((m) => [m.path, [...new Uint8Array(m.bytes)]]), [["/data/card.img", [1, 2]]]);
});

test("native engine: after a kill, a read waits for the files the run left", async () => {
  const { port, mod } = live();
  mod.kill();
  assert.equal(port.sent.at(-1).t, "kill");
  let got = null;
  const p = mod.readRunFile("/data/card.img").then((b) => (got = [...b]));
  await Promise.resolve();
  assert.equal(got, null);
  assert.equal(port.sent.filter((m) => m.t === "read").length, 0);
  port.onmessage({ data: piece(0, "/data/card.img", new Uint8Array([9, 8]), 0, 2) });
  port.onmessage({ data: { t: "exit", code: -1 } });
  await p;
  assert.deepEqual(got, [9, 8]);
  await mod.settled();
});

test("native engine: a failed start kills what the host started, and its exit never reaches the page", async () => {
  const port = fakePort();
  const mod = new NativeEngine(port, ALL, {});
  mod.start([]);
  port.onmessage({ data: { t: "error", message: "/data/card.img could not be written" } });
  await assert.rejects(mod.startedP, /could not be written/);
  mod.abandon();
  assert.equal(port.sent.at(-1).t, "kill");
  assert.equal(port.closed, true);
  assert.equal(port.onmessage, null);
  assert.equal(mod.running, false);
});

test("native engine: two pieces in flight at most; the start and a card insert keep their place behind them", () => {
  const port = fakePort();
  const mod = new NativeEngine(port, ALL, {});
  const MiB = 1 << 20;
  mod.writeFile("/data/card.img", new Uint8Array(20 * MiB));   // 3 pieces of 8 MiB at most
  mod.start([]);
  const kinds = () => port.sent.map((m) => (m.t === "put" ? `put@${m.at / MiB}` : m.t));
  assert.deepEqual(kinds(), ["put@0", "put@8"]);
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(kinds(), ["put@0", "put@8", "put@16"]);
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(kinds().at(-1), "start");
  port.onmessage({ data: { t: "started" } });
  port.sent.length = 0;
  // one of the start's pieces is still out: one more may go
  mod.writeFile("/data/card.img", new Uint8Array(20 * MiB));
  mod.cardInsert("/data/card.img");
  assert.deepEqual(kinds(), ["put@0"]);
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(kinds(), ["put@0", "put@8"]);
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(kinds(), ["put@0", "put@8", "put@16"]);
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(kinds(), ["put@0", "put@8", "put@16", "card"]);
});

test("native engine: a start abandoned with its pieces still out kills at once and sends none of the rest", () => {
  const port = fakePort();
  const mod = new NativeEngine(port, ALL, {});
  mod.writeFile("/data/card.img", new Uint8Array(40 << 20));   // 5 pieces
  mod.start([]);
  assert.equal(port.sent.filter((m) => m.t === "put").length, 2);
  mod.abandon();
  assert.deepEqual(port.sent.map((m) => m.t), ["put", "put", "kill"]);
});

test("native engine: a kill goes ahead of the pieces still to go, and none follow it", () => {
  const { port, mod } = live();
  mod.writeFile("/data/card.img", new Uint8Array(40 << 20));   // 5 pieces
  mod.cardInsert("/data/card.img");
  assert.deepEqual(port.sent.map((m) => m.t), ["put", "put"]);
  mod.kill();
  port.onmessage({ data: { t: "took" } });
  port.onmessage({ data: { t: "took" } });
  assert.deepEqual(port.sent.map((m) => m.t), ["put", "put", "kill"]);
  assert.equal(mod.running, true);   // until the host's exit
});

test("native engine: a card image the run's end cut short does not replace the page's copy", async () => {
  const errs = [];
  const { port, mod } = live(ALL, { printErr: (s) => errs.push(s) });
  const img = new Uint8Array(40 << 20).fill(7);   // Refresh contents' new image: 5 pieces
  mod.writeFile("/data/card.img", img);
  mod.cardInsert("/data/card.img");
  mod.kill();
  // the run directory's copy after one piece, read back at the exit
  port.onmessage({ data: piece(0, "/data/card.img", img.subarray(0, 8 << 20), 0, 8 << 20) });
  port.onmessage({ data: piece(0, "/data/flash.bin", Uint8Array.of(1, 2), 0, 2) });
  port.onmessage({ data: { t: "exit", code: -1 } });
  assert.equal(mod.size("/data/card.img"), 40 << 20);
  assert.equal(mod.readFile("/data/card.img")[(40 << 20) - 1], 7);
  assert.deepEqual([...mod.readFile("/data/flash.bin")], [1, 2]);
  assert.match(errs.join("\n"), /card\.img: the run ended before it was written/);
});

test("native engine: a card image written whole comes back as the run left it", () => {
  const { port, mod } = live();
  mod.writeFile("/data/card.img", new Uint8Array(4));
  const after = Uint8Array.of(1, 2, 3, 4);   // the phone wrote to it
  port.onmessage({ data: piece(0, "/data/card.img", after, 0, 4) });
  port.onmessage({ data: { t: "exit", code: 0 } });
  assert.deepEqual([...mod.readFile("/data/card.img")], [1, 2, 3, 4]);
});

test("native engine: a kill before the start went ends the run at once", async () => {
  const port = fakePort();
  let code = null;
  const mod = new NativeEngine(port, ALL, { onExit: (c) => (code = c) });
  mod.writeFile("/data/card.img", new Uint8Array(40 << 20));
  mod.start([]);
  mod.kill();
  assert.deepEqual(port.sent.map((m) => m.t), ["put", "put", "kill"]);
  assert.equal(code, -1);
  assert.equal(mod.running, false);
  assert.equal(port.closed, true);
  await mod.settled();
  await mod.startedP;
});

test("native engine: a shell's { error } caps answer is the qemu's own words, and the next ask probes again", async () => {
  let asks = 0;
  globalThis.pmbNative = {
    caps: async () => (++asks === 1 ? { error: "qemu-system-arm: no HELLO within 15000 ms" } : { version: 1, caps: 3 }),
  };
  try {
    const { nativeCaps } = await import("../../site/engine/engine-native.js?caps-error");
    await assert.rejects(nativeCaps(), { message: "qemu-system-arm: no HELLO within 15000 ms" });
    assert.deepEqual(await nativeCaps(), { version: 1, caps: 3 });
    assert.equal(asks, 2);
  } finally {
    delete globalThis.pmbNative;
  }
});
