// site/ui/ctx.js: the UI's remembered settings ("ui-settings"), read back
// with anything of the wrong kind left at its default.
import { test } from "node:test";
import assert from "node:assert/strict";

const kept = new Map();
globalThis.localStorage = {
  getItem: (k) => kept.get(k) ?? null,
  setItem: (k, v) => kept.set(k, String(v)),
  removeItem: (k) => kept.delete(k),
};
const { loadSettings, saveSettings } = await import("../../site/ui/ctx.js");
const ids = { imei: "490154203237518", esn: "12345678" };

test("a read-only memory card folder is off at first, and remembered once chosen", () => {
  kept.clear();
  const { set, def } = loadSettings(ids);
  assert.equal(def.cardReadOnly, false);
  assert.equal(set.cardReadOnly, false);
  saveSettings({ ...set, cardReadOnly: true });
  assert.equal(loadSettings(ids).set.cardReadOnly, true);
});

test("a remembered read-only that is not true or false is the default", () => {
  kept.clear();
  kept.set("ui-settings", JSON.stringify({ cardReadOnly: "yes" }));
  assert.equal(loadSettings(ids).set.cardReadOnly, false);
});
