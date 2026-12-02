import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { boardText } from "../../site/features/boards.js";
import { customBoards, checkCustomBoard, customLabel, customBase, CUSTOM_MAX } from "../../site/features/customboards.js";

const LCD = "[peripheral.LCD0]\ntype = \"pcf8882\"\n";

beforeEach(() => {
  boardText.clear();
  customBoards.clear();
  boardText.set("siemens-s75.toml", `[board]\nvendor = "Siemens"\nmodel = "S75"\nextends = "include/siemens-sg2-x75.toml"\n`);
  boardText.set("include/siemens-sg2-x75.toml", `[board]\ncpu.type = "pmb8876"\n${LCD}`);
  boardText.set("lg-ke800.toml", `[board]\nvendor = "LG"\nmodel = "KE800"\n${LCD}`);
  boardText.set("generic-pmb8876.toml", `[board]\ncpu.type = "pmb8876"\n`);
});

// what app.js does with a board that passed
function keep(id, file, text) {
  customBoards.set(id, { file, text });
  boardText.set(id + ".toml", text);
}

test("the id starts with the brand of what it extends, then the file's name", () => {
  assert.deepEqual(checkCustomBoard("S75 BT.toml", `extends = "siemens-s75.toml"\n`),
    { id: "siemens-custom-s75-bt", target: "siemens-s75.toml" });
  assert.equal(checkCustomBoard("x.toml", `extends = "include/siemens-sg2-x75.toml"\n`).id, "siemens-custom-x");
  assert.equal(checkCustomBoard("ke.TOML", `extends = "./lg-ke800.toml"\n`).id, "lg-custom-ke");
  // a whole board of its own names no brand
  assert.equal(checkCustomBoard("mine.toml", LCD).id, "custom-mine");
  assert.equal(checkCustomBoard("!!!.toml", LCD).id, "custom-board");
});

test("an id already taken, bundled or loaded, gets a number", () => {
  keep("siemens-custom-a", "a.toml", `extends = "siemens-s75.toml"\n`);
  assert.equal(checkCustomBoard("A.toml", `extends = "siemens-s75.toml"\n`).id, "siemens-custom-a-2");
  boardText.set("custom-b.toml", LCD);
  assert.equal(checkCustomBoard("b.toml", LCD).id, "custom-b-2");
  // and the check leaves nothing behind in boardText
  assert.ok(!boardText.has("custom-b-2.toml"));
});

test("extends must name a bundled config, inside /boards", () => {
  for (const ext of ["../etc/passwd", "/boards/siemens-s75.toml", "include/../siemens-s75.toml", "C:\\x.toml", "siemens-s99.toml"]) {
    assert.match(checkCustomBoard("x.toml", `extends = "${ext}"\n`).error, /names no phone here/, ext);
  }
  keep("siemens-custom-a", "a.toml", `extends = "siemens-s75.toml"\n`);
  assert.match(checkCustomBoard("b.toml", `extends = "siemens-custom-a.toml"\n`).error, /names no phone here/);
});

test("a board with no screen, a big file, a binary or a wrong name is refused", () => {
  assert.match(checkCustomBoard("x.toml", `extends = "generic-pmb8876.toml"\n`).error, /no screen/);
  assert.match(checkCustomBoard("x.toml", "a".repeat(CUSTOM_MAX + 1)).error, /too big/);
  assert.match(checkCustomBoard("x.toml", `${LCD}\0`).error, /not a text file/);
  assert.match(checkCustomBoard("x.bin", LCD).error, /\.toml file/);
});

test("the label is the file's own [board] name, else its file name", () => {
  keep("siemens-custom-bt", "s75-bt.toml", `[board]\nvendor = "Siemens"\nmodel = "S75 BT"\nextends = "siemens-s75.toml"\n`);
  keep("siemens-custom-plain", "plain.toml", `[board]\nextends = "siemens-s75.toml"\n`);
  assert.equal(customLabel("siemens-custom-bt"), "Siemens S75 BT");
  assert.equal(customLabel("siemens-custom-plain"), "plain");
  assert.equal(customLabel("siemens-s75"), null);
});

test("the base is the bundled phone in its chain, not an include", () => {
  keep("siemens-custom-bt", "bt.toml", `extends = "siemens-s75.toml"\n`);
  keep("siemens-custom-x", "x.toml", `extends = "include/siemens-sg2-x75.toml"\n`);
  assert.equal(customBase("siemens-custom-bt"), "siemens-s75");
  assert.equal(customBase("siemens-custom-x"), null);
  assert.equal(customBase("siemens-s75"), null);
});
