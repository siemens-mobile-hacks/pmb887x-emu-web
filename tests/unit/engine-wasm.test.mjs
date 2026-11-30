import { test } from "node:test";
import assert from "node:assert/strict";
import { wasmEngine } from "../../site/engine-wasm.js";

// MEMFS as far as engine-wasm.js reaches into it
function fakeFS() {
  const dirs = new Set(["/"]);
  const files = new Map();   // path -> node
  const node = (bytes) => {
    const n = { bytes, stream_ops: null };
    n.stream_ops = {
      write(stream, buffer, offset, length) {
        const grown = new Uint8Array(n.bytes.length + length);
        grown.set(n.bytes);
        grown.set(buffer.subarray(offset, offset + length), n.bytes.length);
        n.bytes = grown;
        return length;
      },
    };
    return n;
  };
  const need = (path) => {
    const n = files.get(path);
    if (!n) throw Object.assign(new Error("ENOENT"), { errno: 44 });
    return n;
  };
  return {
    dirs, files, owned: [],
    mkdirTree(path) {
      let d = "";
      for (const part of path.split("/").filter(Boolean)) dirs.add((d += "/" + part));
    },
    writeFile(path, data, opts) {
      const dir = path.slice(0, path.lastIndexOf("/")) || "/";
      if (!dirs.has(dir)) throw Object.assign(new Error("ENOENT"), { errno: 44 });
      if (opts?.canOwn) this.owned.push(path);
      files.set(path, node(data));
    },
    readFile: (path) => need(path).bytes.slice(),
    analyzePath: (path) => ({ exists: files.has(path) }),
    stat: (path) => ({ size: need(path).bytes.length }),
    lookupPath: (path) => ({ node: need(path) }),
    open: (path) => ({ node: need(path) }),
    read(fd, buf, off, len, pos) {
      const n = Math.max(0, Math.min(len, fd.node.bytes.length - pos));
      buf.set(fd.node.bytes.subarray(pos, pos + n), off);
      return n;
    },
    close() {},
  };
}

// an emscripten Module with the exports given; wasm64's i64 results are BigInts
function fakeModule(exports = {}) {
  return { HEAPU8: new Uint8Array(4096), ENV: {}, FS: fakeFS(), _wasm_quit() {},
    _wasm_vclock: () => 0n, _wasm_fb_updates: () => 0n, _wasm_send_key() {}, ...exports };
}

const OPTIONAL = ["insns", "halts", "clockBanked", "fbTakeDirty", "fbPixels", "sendKeyAfter",
  "keysQueued", "keyLastAt", "accessoryPlug", "cardWrites", "cardState", "cardDone", "cardEject",
  "cardInsert", "cardUnmount", "cardUnmountState", "micPut", "gsmState", "netAttach", "netPut",
  "netTake", "relayReady", "relayOpen", "relayPut", "relayTake", "audioRing", "setMuted", "setRec",
  "setAudioSink", "readRunFile", "settled", "kill"];

test("engine-wasm: a dist without an export has no member for it", () => {
  const e = wasmEngine(fakeModule());
  assert.equal(e.kind, "wasm");
  for (const k of OPTIONAL) assert.equal(e[k], undefined, k);
  assert.equal(e.netLocal, false);
  assert.equal(e.pageAudio, false);
});

test("engine-wasm: numbers, not BigInts, and each call finds the export as it is then", () => {
  const m = fakeModule({ _wasm_vclock: () => 7n, _wasm_insns: () => 9n, _wasm_key_last_at: () => 3n,
    _wasm_clock_banked: () => 1 });
  const e = wasmEngine(m);
  assert.equal(e.vclock(), 7);
  assert.equal(e.insns(), 9);
  assert.equal(e.keyLastAt(), 3);
  assert.equal(e.clockBanked(), true);
  // once main() has returned the loader's stubs abort: the caller sees that
  m._wasm_vclock = () => { throw new Error("called after runtime exit"); };
  assert.throws(() => e.vclock(), /after runtime exit/);
});

test("engine-wasm: keys go as 1 and 0", () => {
  const sent = [];
  const e = wasmEngine(fakeModule({
    _wasm_send_key: (...a) => sent.push(a), _wasm_send_key_after: (...a) => sent.push(a),
  }));
  e.sendKey(30, true);
  e.sendKeyAfter(30, false, 100000);
  assert.deepEqual(sent, [[30, 1], [30, 0, 100000]]);
});

test("engine-wasm: an accessory name and a card path go NUL-terminated into qemu's buffers", () => {
  const calls = [];
  const m = fakeModule({
    _wasm_accessory_buf: () => 100n, _wasm_accessory_plug: () => calls.push("plug"),
    _wasm_card_buf: () => 200n, _wasm_card_insert: () => calls.push("insert"),
    _wasm_card_eject() {}, _wasm_card_done: () => 0,
  });
  m.HEAPU8.fill(0xff);
  const e = wasmEngine(m);
  e.accessoryPlug("headset");
  e.cardInsert("/data/card.img");
  const str = (at) => new TextDecoder().decode(m.HEAPU8.subarray(at, m.HEAPU8.indexOf(0, at)));
  assert.equal(str(100), "headset");
  assert.equal(str(200), "/data/card.img");
  assert.deepEqual(calls, ["plug", "insert"]);
});

test("engine-wasm: the mic's samples are copied to qemu's buffer, none drops the queue", () => {
  const put = [];
  const m = fakeModule({ _wasm_mic_buf: () => 64n, _wasm_mic_put: (n) => (put.push(n), n - 1) });
  const e = wasmEngine(m);
  assert.equal(e.micPut(Int16Array.of(1, -2, 300)), 2);
  assert.deepEqual([...new Int16Array(m.HEAPU8.buffer, 64, 3)], [1, -2, 300]);
  m.HEAPU8.fill(0);
  e.micPut(new Int16Array(0));
  assert.deepEqual(put, [3, 0]);
  assert.ok(m.HEAPU8.every((b) => b === 0));
});

test("engine-wasm: the cell's frames and the relay's bytes are copies, none when qemu has none", () => {
  const m = fakeModule({
    _wasm_net_attach: () => 1, _wasm_net_buf: () => 32n, _wasm_net_put: (n) => (n < 10 ? 1 : 0),
    _wasm_net_take: () => 0,
    _wasm_gsmrelay_ready: () => 1, _wasm_gsmrelay_buf: () => 512n, _wasm_gsmrelay_open() {},
    _wasm_gsmrelay_put: (n) => n, _wasm_gsmrelay_take: () => 0,
  });
  const e = wasmEngine(m);
  assert.equal(e.netAttach(), true);
  assert.equal(e.netPut(Uint8Array.of(1, 2, 3)), true);
  assert.deepEqual([...m.HEAPU8.subarray(32, 35)], [1, 2, 3]);
  assert.equal(e.netPut(new Uint8Array(20)), false);
  assert.equal(e.netTake(), null);
  m._wasm_net_take = () => 3;
  const frame = e.netTake();
  m.HEAPU8[32] = 99;
  assert.deepEqual([...frame], [0, 0, 0]);   // the 20 zero bytes written above
  assert.equal(e.relayReady(), true);
  assert.equal(e.relayPut(Uint8Array.of(7, 8)), 2);
  m._wasm_gsmrelay_take = () => 2;
  assert.deepEqual([...e.relayTake()], [7, 8]);
});

test("engine-wasm: the screen and the sound ring are views of the heap", () => {
  const m = fakeModule({
    _wasm_fb_ptr: () => 256n, _wasm_fb_take_dirty: () => 1, _wasm_fb_width: () => 2,
    _wasm_fb_height: () => 1, _wasm_fb_stride: () => 8, _wasm_audio_ring_ptr: () => 0n,
  });
  const e = wasmEngine(m);
  new Uint32Array(m.HEAPU8.buffer, 256, 2).set([0x00112233, 0x00445566]);
  assert.deepEqual([...e.fbPixels(2)], [0x00112233, 0x00445566]);
  assert.equal(e.audioRing(), null);
  m._wasm_audio_ring_ptr = () => 1024n;
  assert.deepEqual(e.audioRing(), { buffer: m.HEAPU8.buffer, ptr: 1024 });
});

test("engine-wasm: files and environment", () => {
  const m = fakeModule();
  const e = wasmEngine(m);
  e.writeFile("/boards/siemens/s75.toml", Uint8Array.of(1));
  e.writeFile("/data/fullflash.bin", Uint8Array.of(1, 2, 3, 4), { own: true });
  assert.ok(m.FS.dirs.has("/boards/siemens"));
  assert.deepEqual(m.FS.owned, ["/data/fullflash.bin"]);
  assert.equal(e.exists("/data/fullflash.bin"), true);
  assert.equal(e.exists("/data/none"), false);
  assert.equal(e.size("/data/fullflash.bin"), 4);
  assert.deepEqual([...e.readFile("/data/fullflash.bin")], [1, 2, 3, 4]);
  assert.deepEqual([...e.readFile("/data/fullflash.bin", 3)], [4]);
  assert.throws(() => e.readFile("/data/none"));
  e.setEnv("PMB887X_BOARD", "/boards/s75.toml");
  assert.deepEqual(m.ENV, { PMB887X_BOARD: "/boards/s75.toml" });
});

test("engine-wasm: the serial tap sees every write, and never throws into the guest's", () => {
  const m = fakeModule();
  const e = wasmEngine(m);
  const got = [];
  e.tapSerial("/serial.log", (b) => got.push([...b]));
  // qemu opens the log later: its stream takes the node's ops then
  const ops = m.FS.lookupPath("/serial.log").node.stream_ops;
  const heap = new Uint8Array(new SharedArrayBuffer(16));
  heap.set([65, 66, 67, 10], 4);
  assert.equal(ops.write({}, heap, 4, 4, 0), 4);
  assert.deepEqual(got, [[65, 66, 67, 10]]);
  assert.ok(!(got[0].buffer instanceof SharedArrayBuffer));
  assert.deepEqual([...e.readFile("/serial.log")], [65, 66, 67, 10]);
  const e2 = wasmEngine(fakeModule());
  e2.tapSerial("/serial.log", () => { throw new Error("page bug"); });
  const ops2 = e2.module.FS.lookupPath("/serial.log").node.stream_ops;
  const err = console.error;
  console.error = () => {};
  try { assert.equal(ops2.write({}, heap, 4, 2, 0), 2); } finally { console.error = err; }
});
