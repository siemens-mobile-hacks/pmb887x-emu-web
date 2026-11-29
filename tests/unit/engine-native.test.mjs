import { test } from "node:test";
import assert from "node:assert/strict";
import { CAP, NativeModule } from "../../site/engine-native.js";

const ALL = Object.values(CAP).reduce((a, b) => a | b, 0);
const UPSTREAM = CAP.KEYS_TIMED | CAP.ACCESSORY | CAP.MUTE;

function fakePort() {
  return { sent: [], postMessage(m) { this.sent.push(m); }, start() {}, close() { this.closed = true; }, onmessage: null };
}

// a started module whose qemu has said hello
function live(caps = ALL, opts = {}) {
  const port = fakePort();
  const mod = new NativeModule(port, caps, opts);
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

test("native engine: the exports follow the caps, so the page drops what qemu lacks", () => {
  const { mod } = live(UPSTREAM);
  assert.ok(mod._wasm_send_key_after && mod._wasm_accessory_plug && mod.setMuted);
  for (const name of ["_wasm_card_eject", "_wasm_mic_put", "_wasm_gsm_state", "_wasm_halts",
    "_wasm_clock_banked", "_wasm_gsmrelay_ready", "_wasm_net_attach", "_wasm_insns", "_wasm_audio_ring_ptr"]) {
    assert.equal(mod[name], undefined, name);
  }
  assert.ok(live(ALL).mod._wasm_card_eject);
});

test("native engine: a key is a KEY message, and the queue counts what STATUS has not seen done", () => {
  const { port, mod } = live();
  mod._wasm_send_key_after(30, 1, 100000);
  mod._wasm_send_key_after(30, 0, 120000);
  const [k1, k2] = sentQ(port);
  assert.deepEqual([k1.getUint8(4), k1.getUint32(5, true), k1.getUint32(9, true), k1.getUint8(13), k1.getInt32(17, true)],
    [0x81, 1, 30, 1, 100000]);
  assert.equal(k2.getUint32(5, true), 2);
  assert.equal(mod._wasm_keys_queued(), 2);
  // a STATUS older than the keys can never make the queue look empty
  port.onmessage({ data: status({ keySeqDone: 0 }) });
  assert.equal(mod._wasm_keys_queued(), 2);
  port.onmessage({ data: status({ keySeqDone: 2, keyLastAt: 5e9, vclock: 6e9 }) });
  assert.equal(mod._wasm_keys_queued(), 0);
  assert.equal(mod._wasm_key_last_at(), 5e9);
  assert.equal(mod._wasm_vclock(), 6e9);
});

test("native engine: keys before qemu's hello are dropped, as the wasm exports drop them", () => {
  const port = fakePort();
  const mod = new NativeModule(port, ALL, {});
  mod.start([]);
  mod._wasm_send_key(30, 1);
  assert.equal(port.sent.filter((m) => m.t === "q").length, 0);
  assert.equal(mod._wasm_keys_queued(), 0);
});

test("native engine: an unmount is pending at once, and an older STATUS cannot undo it", () => {
  const { port, mod } = live();
  mod._wasm_card_unmount();
  assert.equal(mod._wasm_card_unmount_state(), 1);
  const card = port.sent.find((m) => m.t === "card");
  assert.equal(card.op, 3);
  port.onmessage({ data: status({ cmdSeqDone: card.seq - 1, cardUnmount: 0 }) });
  assert.equal(mod._wasm_card_unmount_state(), 1);
  port.onmessage({ data: status({ cmdSeqDone: card.seq, cardUnmount: 2 }) });
  assert.equal(mod._wasm_card_unmount_state(), 2);
});

test("native engine: a frame's rectangle lands in the screen buffer, and a credit goes back", () => {
  const { port, mod } = live();
  const W = 4, H = 3, x = 1, y = 1, w = 2, h = 2;
  const v = new DataView(new ArrayBuffer(13 + w * h * 4));
  v.setUint8(0, 0x02);
  [W, H, x, y, w, h].forEach((n, i) => v.setUint16(1 + i * 2, n, true));
  for (let i = 0; i < w * h; i++) v.setUint32(13 + i * 4, 0x00112233 + i, true);
  port.onmessage({ data: { t: "q", data: v.buffer } });
  assert.equal(mod._wasm_fb_take_dirty(), 1);
  assert.equal(mod._wasm_fb_take_dirty(), 0);
  assert.deepEqual([mod._wasm_fb_width(), mod._wasm_fb_height(), mod._wasm_fb_stride()], [4, 3, 16]);
  const fb = new Uint32Array(mod.HEAPU8.buffer, mod._wasm_fb_ptr(), W * H);
  assert.deepEqual([...fb], [0, 0, 0, 0, 0, 0x00112233, 0x00112234, 0, 0, 0x00112235, 0x00112236, 0]);
  const credit = sentQ(port).find((d) => d.getUint8(4) === 0x82);
  assert.equal(credit.getUint32(5, true), 1);
});

test("native engine: the guest's serial bytes go through the log's (tapped) stream_ops, as MEMFS writes do", () => {
  const { port, mod } = live();
  mod.FS.writeFile("/serial.log", new Uint8Array(0));
  const node = mod.FS.lookupPath("/serial.log").node;
  const seen = [];
  const base = node.stream_ops;
  node.stream_ops = Object.assign(Object.create(base), {
    write(stream, buffer, offset, length, position) {
      const n = base.write(stream, buffer, offset, length, position);
      seen.push(new TextDecoder("latin1").decode(buffer.slice(offset, offset + n)));
      return n;
    },
  });
  const chan = new Uint8Array([0x04, 0, ..."hi\n".split("").map((c) => c.charCodeAt(0))]);
  port.onmessage({ data: { t: "q", data: chan.buffer } });
  assert.deepEqual(seen, ["hi\n"]);
  assert.equal(new TextDecoder().decode(mod.FS.readFile("/serial.log")), "hi\n");
});

const piece = (id, path, all, at, n) => ({ t: "piece", id, path, at, size: all.length, bytes: all.slice(at, at + n).buffer });

test("native engine: the run's files come back in pieces before its exit, for Restart and the downloads", () => {
  const exits = [];
  const { port, mod } = live(ALL, { onExit: (c) => exits.push([c, [...mod.FS.readFile("/data/fullflash.bin")]]) });
  const flash = new Uint8Array([1, 2, 3, 4, 5, 6]);
  port.onmessage({ data: piece(0, "/data/fullflash.bin", flash, 0, 4) });
  port.onmessage({ data: piece(0, "/data/fullflash.bin", flash, 4, 2) });
  port.onmessage({ data: { t: "exit", code: 0 } });
  assert.deepEqual(exits, [[0, [1, 2, 3, 4, 5, 6]]]);
  assert.ok(port.closed);
});

test("native engine: files go to the bridge in pieces of their own, not as views of a bigger buffer", () => {
  const port = fakePort();
  const mod = new NativeModule(port, ALL, {});
  const big = new Uint8Array(64);
  mod.FS.writeFile("/boards/a.toml", big.subarray(8, 12));
  mod.FS.writeFile("/serial.log", new Uint8Array(0));
  mod.start(["-display", "wasm"]);
  const puts = port.sent.filter((m) => m.t === "put");
  assert.deepEqual(puts.map((m) => [m.path, m.at, m.bytes.byteLength, m.bytes.buffer.byteLength]), [["/boards/a.toml", 0, 4, 4]]);
  assert.equal(port.sent.at(-1).t, "start");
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
