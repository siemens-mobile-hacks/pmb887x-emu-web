import { test } from "node:test";
import assert from "node:assert/strict";
import { gprsShown, gprsBadge, gprsView, shortReason } from "../../site/features/gsm-badge.js";

// a GprsNet as the UI reads it: the link's state, the cell's bits and the last close
const net = (state, ms, { code = 0, retryAt = 0 } = {}) => ({
  state, ms, code, retryAt,
  get registered() { return !!(this.ms & 1); },
  get gprsAttached() { return !!(this.ms & 2); },
  get pdpActive() { return !!(this.ms & 4); },
});
const HOST = "emu.example.org";

test("gsm-badge: what the link shows", () => {
  assert.equal(gprsShown(null), "off");
  assert.equal(gprsShown(net("off", 1)), "off");
  assert.equal(gprsShown(net("idle", 1)), "idle");
  assert.equal(gprsShown(net("offline", 7, { retryAt: Infinity })), "refused");
  assert.equal(gprsShown(net("offline", 7, { retryAt: 5 })), "offline");
  assert.equal(gprsShown(net("online", 7)), "online");
  assert.equal(gprsShown(net("online", 7), { tx: true }), "active");
});

test("gsm-badge: the badge is the link once there is one, else the cell", () => {
  const rows = [
    [net("idle", 0), "nonet"], [net("idle", 1), "registered"], [net("idle", 3), "attached"],
    [net("idle", null), "idle"], [net("connecting", 0), "connecting"], [net("online", 0), "online"],
    [net("offline", 7, { retryAt: 9 }), "offline"], [net("offline", 7, { retryAt: Infinity }), "refused"],
  ];
  for (const [g, badge] of rows) assert.equal(gprsBadge(g), badge, `${g.state} ${g.ms}`);
  assert.equal(gprsBadge(net("online", 7), { rx: true }), "online");
});

test("gsm-badge: the GPRS row of every state (README 6, 088)", () => {
  const v = (g, o = {}) => {
    const x = gprsView(g, { host: HOST, ...o });
    return [x.fw ?? x.crop, x.text, x.retry ?? null, x.label, !!x.data];
  };
  assert.deepEqual(v(null), ["sb_gprs", "not attached", null, "GPRS not attached", false]);
  assert.deepEqual(v(net("idle", 1)), ["sb_gprs", "not attached", null, "GPRS not attached", false]);
  assert.deepEqual(v(net("idle", 3)), ["sb_gprs", HOST, null, "GPRS connected", true]);
  assert.deepEqual(v(net("connecting", 7)), ["1728", HOST, null, "GPRS connecting", false]);
  assert.deepEqual(v(net("online", 7)), ["sb_gprs", HOST, null, "GPRS connected", true]);
  assert.deepEqual(v(net("offline", 7, { code: 4002, retryAt: 1 }), { retryIn: 54 }),
    ["0538", "gateway full", "retry in 54 s", "GPRS offline", true]);
  assert.deepEqual(v(net("offline", 7, { code: 4002, retryAt: 1 })),
    ["0538", "gateway full", "waiting for the phone", "GPRS offline", true]);
  assert.deepEqual(v(net("offline", 7, { code: 4003, retryAt: Infinity })),
    ["0538", "address banned", null, "GPRS offline", true]);
  assert.deepEqual(v(net("offline", 7, { code: 1006, retryAt: 1 }), { retryIn: 3 }),
    ["0538", "unreachable", "retry in 3 s", "GPRS offline", true]);
  assert.equal(gprsView(net("idle", 0)).dim, true);
});

test("gsm-badge: the bar's picture follows the arrows", () => {
  const icon = (lit) => gprsView(net("online", 7), { lit }).icon.crop;
  assert.equal(icon({}), "sb_gprs");
  assert.equal(icon({ tx: true, rx: true }), "sb_gprs_540");
  assert.equal(icon({ rx: true }), "sb_gprs_541");
  assert.equal(icon({ tx: true }), "sb_gprs_542");
  assert.equal(gprsView(net("online", 7), { lit: { tx: true } }).label, "GPRS: sending");
});

test("gsm-badge: a short reason for every close code, unreachable otherwise", () => {
  const codes = { 4001: "two phones online", 4002: "gateway full", 4003: "address banned",
    4004: "daily traffic used up", 4008: "idle too long", 4009: "page not allowed",
    4029: "too many connections" };
  for (const [code, text] of Object.entries(codes)) assert.equal(shortReason(Number(code)), text);
  for (const code of [0, 1000, 1006, 4000]) assert.equal(shortReason(code), "unreachable");
});
