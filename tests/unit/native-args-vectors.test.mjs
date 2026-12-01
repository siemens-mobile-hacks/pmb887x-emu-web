// tests/fixtures/native-args.json through platforms/desktop/bridge.mjs. The Android
// app's Bridge.kt runs the same file (platforms/android/app/src/test), so the two
// allowlists cannot drift.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nativeArgs, pageMessage, runPath } from "../../platforms/desktop/bridge.mjs";

const V = JSON.parse(fs.readFileSync(new URL("../fixtures/native-args.json", import.meta.url), "utf8"));
// the vectors' paths are POSIX ones, as on Android
const posix = path.sep === "/";

for (const c of V.cases) {
  test(`native args: ${c.name}`, { skip: !posix }, () => {
    const run = () => nativeArgs(c.argv ?? V.recipe.argv, c.env ?? V.recipe.env, {
      caps: V.caps[c.caps], runDir: c.runDir ?? V.runDir, link: c.link ?? V.link,
      audio: c.audio ?? null, dev: !!c.dev,
    });
    if (c.throws) {
      assert.throws(run, (e) => e.message.includes(c.throws));
      return;
    }
    const { args, env } = run();
    assert.deepEqual(args, c.args);
    assert.deepEqual(env, c.qenv);
  });
}

test("native args: run paths", { skip: !posix }, () => {
  for (const p of V.runPath) {
    if (p.throws) assert.throws(() => runPath(V.runDir, p.path), /not a run file/, String(p.path));
    else assert.equal(runPath(V.runDir, p.path), `${V.runDir}/${p.file}`);
  }
});

test("native args: the messages the page may send qemu as they are", () => {
  assert.ok(V.pageMessages.length >= 10);
  for (const m of V.pageMessages) {
    const b = Buffer.from(m.hex, "hex");
    if (m.ok) assert.deepEqual(pageMessage(b), b, m.name);
    else assert.throws(() => pageMessage(b), /not a message the page may send/, m.name);
  }
});
