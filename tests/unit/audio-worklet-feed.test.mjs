// site/engine/audio-worklet.js in feed mode (a native run whose page plays qemu's
// mix): the worklet is the ring's producer too, fed REC_AUDIO payloads.
import { test } from "node:test";
import assert from "node:assert/strict";

const RATE = 44100;
let Processor = null;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  constructor() { this.port = { onmessage: null, postMessage() {} }; }
};
globalThis.registerProcessor = (name, cls) => { Processor = cls; };
await import("../../site/engine/audio-worklet.js");

const N = 128;
function node() {
  const p = new Processor({});
  const send = (d) => p.port.onmessage({ data: d });
  send({ type: "feed", freq: RATE, channels: 2 });
  send({ type: "active", on: true });
  return { p, send };
}
const ramp = (from, frames) => {
  const a = new Int16Array(frames * 2);
  for (let i = 0; i < frames; i++) { a[2 * i] = (from + i) % 30000; a[2 * i + 1] = -((from + i) % 30000); }
  return a.buffer;
};
const quantum = (p) => {
  const out = [new Float32Array(N), new Float32Array(N)];
  p.process(null, [out]);
  return out;
};

test("audio worklet feed: the first sound plays from its first frame, at the producer's rate", () => {
  const { p, send } = node();
  // 0.2 s of a ramp in 10 ms pieces, as qemu's audio timer sends them
  for (let at = 0; at < RATE / 5; at += 441) send({ type: "pcm", freq: RATE, channels: 2, end: false, pcm: ramp(at, 441) });
  let first = null;
  for (let q = 0; q < 40 && first === null; q++) {
    const out = quantum(p);
    const i = out[0].findIndex((x) => x !== 0);
    if (i >= 0) first = { l: Math.round(out[0][i] * 32768), r: Math.round(out[1][i] * 32768), next: Math.round(out[0][i + 1] * 32768) };
  }
  assert.ok(first, "nothing played");
  // frame 0 of the ramp is silent (0), so the first sound is frame 1
  assert.deepEqual(first, { l: 1, r: -1, next: 2 });
});

test("audio worklet feed: muted (not active), nothing plays and nothing banks", () => {
  const { p, send } = node();
  send({ type: "active", on: false });
  for (let at = 0; at < RATE; at += 441) send({ type: "pcm", freq: RATE, channels: 2, end: false, pcm: ramp(at + 1, 441) });
  for (let q = 0; q < 10; q++) assert.ok(quantum(p)[0].every((x) => x === 0));
  assert.equal(p.read, p.hdr[5]);   // H_WRITE: the bank went with the mute
});

test("audio worklet feed: a short sound that ended plays out whole, without waiting for a cushion", () => {
  const { p, send } = node();
  send({ type: "pcm", freq: RATE, channels: 2, end: false, pcm: ramp(1, 300) });
  send({ type: "pcm", freq: RATE, channels: 2, end: true, pcm: new ArrayBuffer(0) });
  let played = 0;
  for (let q = 0; q < 10; q++) played += quantum(p)[0].filter((x) => x !== 0).length;
  assert.ok(played >= 298 && played <= 300, `played ${played} of 300`);
  assert.equal(p.hdr[12], 0);   // H_STREAMING
});

test("audio worklet feed: a backlog past the ring starts again from the newest frames", () => {
  const { p, send } = node();
  const gen = p.hdr[7];
  // nothing renders (a suspended context): 7 s of frames for a 5.9 s ring
  for (let at = 0; at < RATE * 7; at += 4410) send({ type: "pcm", freq: RATE, channels: 2, end: false, pcm: ramp(at + 1, 4410) });
  assert.ok(p.hdr[7] > gen, "the generation moved on");
  quantum(p);
  assert.ok(((p.hdr[5] - p.read) | 0) < RATE, "the consumer went on from near the write cursor");
});

test("audio worklet feed: a stats request answers with the header", () => {
  const { p, send } = node();
  const sent = [];
  p.port.postMessage = (m) => sent.push(m);
  send({ type: "pcm", freq: RATE, channels: 2, end: false, pcm: ramp(1, 441) });
  send({ type: "stats" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "stats");
  assert.equal(sent[0].hdr.length, 16);
  assert.equal(sent[0].hdr[5], 441);   // H_WRITE
  assert.equal(sent[0].hdr[3], RATE);  // H_FREQ
});
