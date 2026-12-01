// site/features/recalc.js: the ESN cache in localStorage ("siemens-esn-v1"), read
// back whatever a hand edit or another page left there.
import { test } from "node:test";
import assert from "node:assert/strict";

const id = { imei: "350000000000000", key: new Uint8Array(16) };

for (const [stored, what] of [["null", "null"], ["[1,2]", "a list"], ['"abc"', "a string"], ["{bad", "no JSON"]]) {
  test(`the ESN cache holding ${what} reads as empty`, async () => {
    globalThis.localStorage = { getItem: () => stored, setItem() {}, removeItem() {} };
    try {
      const { cachedEsnCount, cachedEsn } = await import(`../../site/features/recalc.js?${encodeURIComponent(stored)}`);
      assert.equal(cachedEsnCount(), 0);
      assert.equal(cachedEsn(id), null);
    } finally {
      delete globalThis.localStorage;
    }
  });
}
