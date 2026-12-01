import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("../../tools/checks/doclinks.mjs", import.meta.url));

function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doclinks-"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "add", "."]);
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [CHECK, "--root", dir], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

const GOOD = {
  "README.md": [
    "# Top",
    "[guide](doc/guide.md), [its use](doc/guide.md#use), [again](doc/guide.md#use-1),",
    "[code](doc/guide.md#the-foo-bar--baz-1), [named](doc/guide.md#here), [folder](site/),",
    "[handoff](doc/s75-ui-handoff/README.md), [web](https://example.com/x.md), [self](#top)",
    "`[not a link](nowhere.md)`",
    "```",
    "[not a link either](nowhere.md)",
    "```",
    "[ref]: doc/guide.md",
    '<img src="site/a.txt">',
  ].join("\n"),
  "doc/guide.md": "## Use\n\n## Use\n\n## The `foo` bar — baz (1)\n\n<a id=\"here\"></a>\n[up](../README.md)\n",
  "site/a.txt": "a\n",
};

test("doclinks: GitHub's ids for snake_case, entities, setext, quoted and HTML headings", () => {
  const r = run(tree({
    ...GOOD,
    "doc/ids.md": [
      "## gate_lint_make & _em_ &amp; a < b",
      "Setext title",
      "------------",
      "> ## Quoted",
      '<h3 id="raw">Raw</h3>',
      "[a](#gate_lint_make--em--a--b) [b](#setext-title) [c](#quoted) [d](#raw)",
      "- item",
      "  ```",
      "  [code in a list](gone.md)",
      "  ```",
      "<!--",
      "[commented out](gone.md)",
      "-->",
      "[^1]: a footnote, not a link",
    ].join("\n"),
  }));
  assert.equal(r.status, 0, r.stderr);
});

test("doclinks: files, folders, anchors, the handoff and external links pass", () => {
  const r = run(tree(GOOD));
  assert.equal(r.status, 0, r.stderr);
});

test("doclinks: a missing file and a missing heading fail", () => {
  const r = run(tree({
    ...GOOD,
    "doc/bad.md": "[gone](gone.md)\n\n[no such heading](guide.md#nowhere)\n\n[ref]: ../missing/\n",
  }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /doc\/bad\.md:1: gone\.md: no such tracked file/);
  assert.match(r.stderr, /doc\/bad\.md:3: guide\.md#nowhere: no heading #nowhere/);
  assert.match(r.stderr, /doc\/bad\.md:5: \.\.\/missing\/: no such tracked file/);
  assert.match(r.stderr, /3 broken/);
});
