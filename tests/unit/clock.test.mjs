import { test } from "node:test";
import assert from "node:assert/strict";
import { rtcBase, phoneNow } from "../../site/features/settings.js";
import { boardText, boardRtcLocal } from "../../site/features/boards.js";

const AT = Date.UTC(2026, 11, 4, 18, 17, 42);
const offset = (t) => new Date(t).getTimezoneOffset() * 60000;
const isoOf = (t) => new Date(t).toISOString().slice(0, 19);

test("rtcBase: Now leaves a Siemens run on qemu's own clock, an LG one gets local time", () => {
  assert.equal(rtcBase(null, { now: AT }), null);
  assert.equal(rtcBase(null, { now: AT, local: true }), isoOf(AT - offset(AT)));
});

test("rtcBase: Year 2007 is today's date and time in 2007, 29 February becomes the 28th", () => {
  assert.equal(rtcBase("2007", { now: AT }), "2007-12-04T18:17:42");
  assert.equal(rtcBase("2007", { now: Date.UTC(2028, 1, 29, 23, 59, 59) }), "2007-02-28T23:59:59");
  assert.equal(rtcBase("2007", { now: AT, local: true }), "2007" + isoOf(AT - offset(AT)).slice(4));
});

test("rtcBase: a custom date and time are passed as typed, on either kind of board", () => {
  assert.equal(rtcBase("2007-06-15T13:45", { now: AT }), "2007-06-15T13:45:00");
  assert.equal(rtcBase("2007-06-15T13:45", { now: AT, local: true }), "2007-06-15T13:45:00");
});

test("phoneNow: the GMT clock unchanged, or shifted to the host's local time", () => {
  assert.equal(phoneNow(AT).getTime(), AT);
  assert.equal(phoneNow(AT, true).getTime(), AT - offset(AT));
});

test("boardRtcLocal: an [rtc] calendar format, in the board or what it extends", () => {
  boardText.set("lg-x.toml", 'extends = "include/lg.toml"\n[board]\nname = "X"\n');
  boardText.set("include/lg.toml", '[cpu]\ntype = "pmb8876"\n\n[rtc]\nformat = "calendar"\n\n[startup.ONLINE]\n');
  boardText.set("siemens-x.toml", '[rtc]\n# the default\nformat = "unix"\n[startup.ONLINE]\nformat = "calendar"\n');
  boardText.set("dotted.toml", 'rtc.format = "calendar"\n');
  boardText.set("plain.toml", '[startup.ONLINE]\nformat = "calendar"\n');
  assert.equal(boardRtcLocal("lg-x"), true);
  assert.equal(boardRtcLocal("siemens-x"), false);
  assert.equal(boardRtcLocal("dotted"), true);
  assert.equal(boardRtcLocal("plain"), false);
  assert.equal(boardRtcLocal("missing"), false);
});
