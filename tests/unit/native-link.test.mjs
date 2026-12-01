import { test } from "node:test";
import assert from "node:assert/strict";
import { decoder, encode, linkPort } from "../../site/engine/native-link.js";

const roundTrip = (m) => {
  const out = [];
  const push = decoder((x) => out.push(x));
  for (const part of encode(m)) push(part);
  return out;
};

test("native link: a qemu message is its ArrayBuffer alone, both ways", () => {
  const data = new Uint8Array([0x81, 1, 2, 3]).buffer;
  const parts = encode({ t: "q", data });
  assert.equal(parts.length, 1);
  assert.equal(parts[0], data);
  const [m] = roundTrip({ t: "q", data });
  assert.equal(m.t, "q");
  assert.deepEqual(new Uint8Array(m.data), new Uint8Array([0x81, 1, 2, 3]));
});

test("native link: control messages are JSON, and a binary field follows as its own ArrayBuffer", () => {
  assert.deepEqual(roundTrip({ t: "start", argv: ["-M", "pmb887x"], env: { A: "1" } }),
    [{ t: "start", argv: ["-M", "pmb887x"], env: { A: "1" } }]);
  // put: a piece of a bigger file, as a view into it
  const file = new Uint8Array(16).map((_, i) => i);
  const parts = encode({ t: "put", path: "/data/fullflash.bin", at: 4, bytes: file.subarray(4, 12) });
  assert.equal(typeof parts[0], "string");
  assert.equal(parts[1].byteLength, 8);
  const [put] = roundTrip({ t: "put", path: "/data/fullflash.bin", at: 4, bytes: file.subarray(4, 12) });
  assert.equal(put.path, "/data/fullflash.bin");
  assert.equal(put.at, 4);
  assert.equal(put.bin, undefined);
  assert.deepEqual([...new Uint8Array(put.bytes)], [4, 5, 6, 7, 8, 9, 10, 11]);
});

test("native link: the port keeps the order of objects and their bytes", () => {
  const sent = [];
  const raw = { postMessage: (p) => sent.push(p), start() {}, close() {}, onmessage: null };
  const port = linkPort(raw);
  const got = [];
  port.onmessage = (e) => got.push(e.data);
  port.postMessage({ t: "card", seq: 3, op: 2, path: "/data/card.img" });
  port.postMessage({ t: "q", data: new ArrayBuffer(5) });
  assert.equal(sent.length, 2);
  // what the host sends back: a piece (JSON + bytes), a frame, the exit
  raw.onmessage({ data: JSON.stringify({ t: "piece", id: 0, path: "/data/card.img", at: 0, size: 3, bin: "bytes" }) });
  raw.onmessage({ data: new Uint8Array([7, 8, 9]).buffer });
  raw.onmessage({ data: new ArrayBuffer(13) });
  raw.onmessage({ data: JSON.stringify({ t: "exit", code: 0 }) });
  assert.deepEqual(got.map((m) => m.t), ["piece", "q", "exit"]);
  assert.deepEqual([...new Uint8Array(got[0].bytes)], [7, 8, 9]);
  assert.equal(got[1].data.byteLength, 13);
});
