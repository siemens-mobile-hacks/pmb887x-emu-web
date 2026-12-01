import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("../../tools/checks/boundaries.mjs", import.meta.url));

function run(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boundaries-"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "add", "."]);
  const r = spawnSync(process.execPath, [CHECK, "--root", dir], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

const CLEAN = {
  "site/app.js": [
    'import { a } from "./features/a.js";',
    'const w = new URL("./engine/worklet.js", import.meta.url);',
    'fetch("dist/boards.tar");',
    "// import { x } from \"../tools/x.mjs\";  a comment is not a load",
  ].join("\n"),
  "site/features/a.js": 'import r from "../dist/recalc.js";\nexport const a = 1;\n',
  "site/ui/main.js": 'import { a } from "../features/a.js";\n',
  "site/index.html": '<link rel="stylesheet" href="style.css"><script type="module" src="app.js"></script>\n',
  "site/style.css": 'body { background: url("img/x.webp"); }\n',
  "platforms/desktop/main.mjs": [
    'const SITE = app.isPackaged ? path.join(process.resourcesPath, "site") : path.join(HERE, "..", "..", "site");',
    "// headers as platforms/web/deploy/nginx/site.conf sends them",
  ].join("\n"),
  "platforms/android/scripts/build.sh": 'cp -a "$BUILD/android-site" "$OUT"  # not platforms/desktop\n',
  "platforms/web/deploy/x.yml": "image: x\n",
};

test("boundaries: a tree that keeps to its layers passes", () => {
  const r = run(CLEAN);
  assert.equal(r.status, 0, r.stderr);
});

test("boundaries: one violation of each rule fails", () => {
  const r = run({
    ...CLEAN,
    "site/app.js": CLEAN["site/app.js"] + '\nconst t = await import("../tools/lib/x.mjs");\n',
    "site/engine/e.js": 'import { U } from "../ui/ctx.js";\n',
    "site/features/f.js": 'const u = new URL("../ui/assets/a.webp", import.meta.url);\n',
    "platforms/android/scripts/build.sh": 'bash "$WEB_DIR/platforms/desktop/scripts/x.sh"\n',
    "platforms/desktop/package.json": '{ "files": ["../web/deploy"] }\n',
    "platforms/desktop/scripts/stage.sh": 'cp -a "$WEB_DIR/site" "$OUT"\n',
    "platforms/desktop/main.mjs": CLEAN["platforms/desktop/main.mjs"] + '\nconst ui = path.join(HERE, "..", "..", "site", "ui");\n',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /site\/app\.js:5: rule 1: \.\.\/tools\/lib\/x\.mjs leaves site\//);
  assert.match(r.stderr, /site\/engine\/e\.js:1: rule 2:/);
  assert.match(r.stderr, /site\/features\/f\.js:1: rule 2:/);
  assert.match(r.stderr, /platforms\/android\/scripts\/build\.sh:1: rule 3: names platforms\/desktop/);
  assert.match(r.stderr, /platforms\/desktop\/package\.json:1: rule 3: \.\.\/web is platforms\/web/);
  assert.match(r.stderr, /platforms\/desktop\/scripts\/stage\.sh:1: rule 4:/);
  // the development fallback's exception is for its one line, not the file
  assert.match(r.stderr, /platforms\/desktop\/main\.mjs:3: rule 4: "\.\.", "\.\.", "site", "ui"/);
});
