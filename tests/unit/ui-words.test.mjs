import { test } from "node:test";
import assert from "node:assert/strict";
import { hostWords } from "../../site/ui/words.js";

const web = hostWords({ native: false, hostName: "this computer", shell: null });
const desktop = hostWords({ native: true, hostName: "this computer", shell: "electron" });
const android = hostWords({ native: true, hostName: "this device", shell: "android" });

test("ui words: the web's are as they were", () => {
  assert.equal(web.about, "qemu-pmb887x, compiled to WebAssembly, runs the firmware in your browser. Files you pick never leave your computer.");
  assert.equal(web.cached, "Cached in this browser");
  assert.equal(web.saveTo, "Save to your computer:");
  assert.equal(web.noFolderApi(true), "Chrome, Edge (PC only)");
  assert.equal(web.tryAgain, "Reload the page.");
});

test("ui words: a folder refused for reading is not asked to be writable", () => {
  assert.equal(web.folderDenied(false), "Allow it when the browser asks, or in this site's settings.");
  assert.equal(desktop.folderDenied(true), "Pick a folder you can write to.");
  assert.equal(desktop.folderDenied(false), "Pick a folder you can read.");
});

test("ui words: an app names its machine and itself, never the browser or the page", () => {
  assert.equal(desktop.tagline, "Run real Siemens and compatible firmware on this computer.");
  assert.equal(android.about, "qemu-pmb887x runs the firmware on this device. Files you pick never leave it.");
  assert.equal(desktop.saveTo, "Save to your computer:");
  assert.equal(android.saveTo, "Save to this device:");
  for (const w of [desktop, android]) {
    for (const v of Object.values(w)) {
      const text = typeof v === "function" ? v(true) : v;
      assert.doesNotMatch(text, /browser|this page|this site|Chrome|WebAssembly/, text);
    }
  }
});

test("ui words: a refused mic points at the settings of the app it is in", () => {
  assert.match(desktop.micDenied, /system's privacy settings\.$/);
  assert.match(android.micDenied, /when Android asks, or in the app's settings\.$/);
  assert.equal(hostWords({ native: true, hostName: "this computer", shell: null }).micDenied, "No permission for the microphone.");
});
