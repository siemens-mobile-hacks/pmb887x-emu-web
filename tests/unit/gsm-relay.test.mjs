import { test } from "node:test";
import assert from "node:assert/strict";

class FakeSocket {
  static OPEN = 1;
  static made = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeSocket.made.push(this); }
  send(d) { this.sent.push(Array.from(d)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop() { this.readyState = 3; this.onclose?.({}); }
  receive(bytes) { this.onmessage?.({ data: Uint8Array.from(bytes).buffer }); }
}
globalThis.WebSocket = FakeSocket;
const { GsmRelay } = await import("../../site/gsm-relay.js");

const enc = (s) => Array.from(new TextEncoder().encode(s));
const frame = (type, payload) => [type.charCodeAt(0), payload.length, ...payload];
const entry = (num, nick = "") => [num.length, ...enc(num), enc(nick).length, ...enc(nick)];
const part = (i, n, others, entries) => frame("o", [i, n, others >> 8, others & 255, ...entries.flat()]);

// a relay link on a fake module; out() queues bytes the cell sends
function rig(presence = { show: true, nick: "Max" }) {
  FakeSocket.made = [];
  const out = [];
  const m = {
    HEAPU8: new Uint8Array(8192),
    _wasm_gsmrelay_ready: () => 1, _wasm_gsmrelay_buf: () => 0, _wasm_gsmrelay_open: () => {},
    _wasm_gsmrelay_put: (n) => n,
    _wasm_gsmrelay_take: () => {
      const d = out.shift();
      if (!d) return 0;
      m.HEAPU8.set(d, 0);
      return d.length;
    },
  };
  const changes = [];
  const r = new GsmRelay(m, { url: "ws://x/gsmrelay", onChange: (w) => changes.push(w), presence });
  r.pump();
  const ws = FakeSocket.made[0];
  ws.open();
  return { r, ws, out, changes };
}

test("presence goes out when the link opens", () => {
  const { ws } = rig();
  assert.deepEqual(ws.sent, [frame("O", [1, ...enc("Max")])]);
});

test("a list in parts, cut anywhere by messages, is taken whole; own number left out", () => {
  const { r, ws, changes } = rig();
  ws.receive(frame("N", enc("4821")));
  const bytes = [...part(0, 2, 3, [entry("5307", "Анна"), entry("4821")]), ...part(1, 2, 3, [entry("7390", "Max")])];
  for (let i = 0; i < bytes.length; i += 5) {
    assert.equal(r.online, null);
    ws.receive(bytes.slice(i, i + 5));
  }
  assert.deepEqual(r.online, { others: 3, numbers: [{ number: "5307", nick: "Анна" }, { number: "7390", nick: "Max" }] });
  assert.ok(changes.includes("online"));
  ws.receive(part(0, 1, 0, []));
  assert.deepEqual(r.online, { others: 0, numbers: [] });
});

test("a part out of order starts over", () => {
  const { r, ws } = rig();
  ws.receive(part(1, 2, 1, [entry("5307")]));
  assert.equal(r.online, null);
  ws.receive([...part(0, 2, 1, [entry("5307")]), ...part(0, 1, 1, [entry("6112")])]);
  assert.deepEqual(r.online.numbers, [{ number: "6112", nick: "" }]);
});

test("nicknames lose control and format characters and keep 16", () => {
  const { r, ws } = rig();
  ws.receive(part(0, 1, 1, [entry("5307", "A\u0000b‮c" + "x".repeat(20)), entry("12a4", "bad number")]));
  assert.deepEqual(r.online.numbers, [{ number: "5307", nick: "Abc" + "x".repeat(13) }]);
});

test("the page's frame waits for the end of the cell's frame", () => {
  const { r, ws, out } = rig();
  ws.sent = [];
  r.presenceAt = 0;
  // an 'S' frame of 6 bytes, taken in two chunks: the presence must not land inside it
  out.push([0x53, 6, 1, 2], [3, 4]);
  r.pump();
  out.push([5, 6]);
  r.setPresence({ show: false, nick: "" });
  assert.deepEqual(ws.sent, [[0x53, 6, 1, 2], [3, 4], [5, 6], frame("O", [0])]);
});

test("presence at most every 2 s; the last change goes out", () => {
  const { r, ws } = rig();
  ws.sent = [];
  r.setPresence({ show: true, nick: "A" });
  r.setPresence({ show: true, nick: "B" });
  assert.deepEqual(ws.sent, []);
  r.presenceAt -= 2000;
  r.pump();
  assert.deepEqual(ws.sent, [frame("O", [1, ...enc("B")])]);
  r.setPresence({ show: true, nick: "B" });
  r.presenceAt -= 2000;
  r.pump();
  assert.equal(ws.sent.length, 1, "no change, nothing sent");
});

test("the list goes when the link closes and presence is sent again on the next", () => {
  const { r, ws } = rig();
  ws.receive(part(0, 1, 0, []));
  assert.ok(r.online);
  ws.drop();
  assert.equal(r.online, null);
  r.retryAt = 0;
  r.pump();
  const ws2 = FakeSocket.made.at(-1);
  assert.notEqual(ws2, ws);
  ws2.open();
  assert.deepEqual(ws2.sent, [frame("O", [1, ...enc("Max")])]);
});

// simImsi with site data blocked: storage throws, and the browser may refuse
// Web Locks too. Each case gets a module instance of its own (the query).
async function withBlockedSite(locks, fn) {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  Object.assign(globalThis, { localStorage: blocked, sessionStorage: blocked });
  Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
  try {
    await fn();
  } finally {
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
    if (nav) Object.defineProperty(globalThis, "navigator", nav);
    else delete globalThis.navigator;
  }
}
const settles = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("still pending"), 1000))]);

test("simImsi: Web Locks refused, the tab's own IMSI, the same on the next Start", async () => {
  await withBlockedSite({ request: () => Promise.reject(new Error("denied")) }, async () => {
    const { simImsi } = await import("../../site/gsm-relay.js?locks-refused");
    const a = await settles(simImsi("00101"));
    assert.match(a, /^00101\d{10}$/);
    assert.equal(await settles(simImsi("00101")), a);
  });
});

test("simImsi: storage blocked, locks granted: one lock, the same IMSI on the next Start", async () => {
  const held = [];
  const locks = { request: (name, opts, cb) => { held.push(name); return Promise.resolve(cb({ name })); } };
  await withBlockedSite(locks, async () => {
    const { simImsi } = await import("../../site/gsm-relay.js?locks-granted");
    const a = await settles(simImsi("26201"));
    assert.match(a, /^26201\d{10}$/);
    assert.equal(await settles(simImsi("26201")), a);
    assert.equal(held.length, 1);
  });
});
