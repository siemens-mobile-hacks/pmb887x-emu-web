// The desktop shell end to end (platforms/desktop/, doc/native/native-ui.md): Electron with
// the page and a native qemu, driven as a user drives the page
// (tools/lib/page.mjs).
//
//   xvfb-run -a node tools/platform/desktop-smoke.mjs [--app PATH] [--qemu PATH]
//       [--flash FILE] [--preset ID] [--secs 120] [--keep] [--wine WINE]
//
// --app runs a packaged app instead of platforms/desktop/ with the checkout's Electron:
// its executable (build/desktop-dist/linux-unpacked/pmb887x-desktop) or its
// AppImage (run with --appimage-extract-and-run, so no FUSE is needed). The
// app then runs its own qemu and page (a packaged app takes no PMB_QEMU, so
// --qemu goes with a checkout only).
// --wine runs a Windows app's exe (build/desktop-dist/win-unpacked) through
// that wine (platforms/desktop/scripts/desktop-wine.sh sets one up): the paths the app is
// handed are Z:\ ones, the run directories are looked for in the prefix's
// own %TEMP% (wine sets TEMP from its registry), the downloads are saved by
// the app (PMB_DOWNLOAD_DIR), not into Playwright's host folder, and the app
// is quit by closing its window, which wine needs where Linux takes SIGTERM.
// --qemu defaults to build/qemu-ref-build's binary (it needs -display
// page), --flash to tools/testflash.local.json's fullflash (an S75 dump: the
// key check presses that phone's keys). The shell runs with -audio none,
// Chromium's sandbox off (a container has no setuid sandbox) and a profile
// of its own, removed at the end.
//
// PASS when: the shell's qemu answers the caps probe (with --caps, with
// those HELLO caps, such as 0x703 for ui's qemu); an own fullflash boots
// to a drawn LCD with the guest clock running; the UI has the mic, sound,
// card refresh and network state the caps allow and none they don't, and no
// relay; a timed key sequence is taken, spaced in guest time (the typing
// path); a recording over the power-on jingle has its sound (the qemu's
// REC_AUDIO, read back with ffmpeg: SKIP, outside the count, without one);
// the serial log is tapped; with PAUSE, Pause holds the guest clock (a
// key pressed meanwhile is not sent, the screen dims, the bar says Paused)
// and Resume runs it again; Export ▸ Flash saves the run's flash;
// Stop ends the run with exit code 0; Restart boots again; the page never
// fetched the wasm engine; and the app, once quit, left no run directory in
// its temp folder (no copy of a user's flash stays behind). With
// --app, the qemu that ran is the app's own, and the app's
// Electron fuses are set (not read inside an AppImage). With --preset
// (an id of site/features/fullflashes.js, such as cx70v56lg3, 32 MB; needs the
// network): Start downloads the preset from its repo under the page's COEP
// and boots it, the Cache API on app:// keeps it, and after the app is
// started again the preset boots from that cache without a request to the
// repo. --keep saves tools/desktop-smoke-running.png and
// tools/desktop-smoke.png.
import { chromium } from "playwright-core";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "../lib/argv.mjs";
import { leaveStopped, pauseResume, pressStart, pressStop, sel } from "../lib/page.mjs";
import { ROOT, TOOLS } from "../lib/root.mjs";

const a = parseArgs(process.argv.slice(2), {
  values: ["app", "qemu", "flash", "preset", "secs", "wine", "caps"], flags: ["keep"],
  usage: "xvfb-run -a node tools/platform/desktop-smoke.mjs [--app PATH] [--qemu PATH] [--flash FILE] [--preset ID] [--secs 120] [--keep] [--wine WINE] [--caps 0x703]",
});
const WANT_CAPS = a.opt("caps") ? Number(a.opt("caps")) : null;
if (WANT_CAPS !== null && !Number.isInteger(WANT_CAPS)) {
  console.error(`desktop-smoke: --caps takes a number such as 0x703, not "${a.opt("caps")}"`);
  process.exit(2);
}
const APP = a.opt("app") ? path.resolve(a.opt("app")) : null;
if (APP && a.opt("qemu")) {
  console.error("desktop-smoke: --qemu is for a checkout; a packaged app (--app) runs its own qemu");
  process.exit(2);
}
const QEMU = APP ? null : path.resolve(a.opt("qemu", path.join(ROOT, "build", "qemu-ref-build", "qemu-system-arm")));
const FLASH = path.resolve(ROOT, a.opt("flash", (() => {
  try { return JSON.parse(fs.readFileSync(path.join(TOOLS, "testflash.local.json"), "utf8")).fullflash; }
  catch { return "fullflashes/s75_working20060710172101.bin"; }
})()));
const PRESET = a.opt("preset", null);
const SECS = Number(a.opt("secs", "120"));
// wherever npm put the desktop workspace's Electron: hoisted to the root
// node_modules, or beside the app
const ELECTRON = (() => {
  const exe = process.platform === "win32" ? "electron.exe" : "electron";
  try {
    const pkg = createRequire(path.join(ROOT, "platforms", "desktop", "package.json")).resolve("electron/package.json");
    return path.join(path.dirname(pkg), "dist", exe);
  } catch {
    return path.join(ROOT, "node_modules", "electron", "dist", exe);
  }
})();
const WINE = a.opt("wine", null);
if (WINE && !APP) throw new Error("--wine runs a Windows app: give it --app");
// what a wine process calls a host path: Z: is the host's root
const hostPath = (p) => WINE ? "Z:" + p.replaceAll("/", "\\") : p;
// site/features/fullflashes.js PRESETS_CDN and PRESETS_BASE: the apps fetch the
// presets from the CDN, or the public server when it is out
const PRESET_REPO = /^https:\/\/emu(-cdn)?\.siepatch\.dev\/fullflashes\//;

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};
// a check this host cannot make: said, and left out of the count
const skipped = [];
const skip = (name, why) => {
  skipped.push(name);
  console.log(`SKIP  ${name}  ${why}`);
};

// The packaged app's Electron fuses (platforms/desktop/package.json electronFuses), as
// @electron/fuses reads them: the wire after its sentinel, one byte a fuse,
// "0" off and "1" on. Off: running as plain Node, NODE_OPTIONS and
// --inspect (any local program could run its code as the app, with the
// app's mic grant); on: the asar's integrity and loading the app from it alone
const FUSES = [["RunAsNode", 0, "0"], ["EnableNodeOptionsEnvironmentVariable", 2, "0"],
  ["EnableNodeCliInspectArguments", 3, "0"], ["EnableEmbeddedAsarIntegrityValidation", 4, "1"],
  ["OnlyLoadAppFromAsar", 5, "1"]];
function fuses(exe) {
  const b = fs.readFileSync(exe);
  const at = b.indexOf("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  if (at < 0) return null;
  const wire = b.subarray(at + 34, at + 34 + b[at + 33]).toString("latin1");
  return FUSES.filter(([, i, want]) => wire[i] !== want).map(([name, i]) => `${name} ${wire[i] === "1" ? "on" : wire[i] === "0" ? "off" : wire[i]}`);
}

// The qemu-system-arm a process tree runs, by its executable (Linux only).
// Wine parents every process to init, so there it is the qemu-system-arm.exe
// running in this wine prefix, by its argv[0] (every exe is wine's loader)
function qemuUnder(rootPid) {
  if (process.platform !== "linux") return null;
  if (WINE) {
    const prefix = process.env.WINEPREFIX ?? path.join(os.homedir(), ".wine");
    for (const d of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
      try {
        const argv0 = fs.readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0")[0];
        if (!/\\qemu-system-arm\.exe$/i.test(argv0)) continue;
        const environ = fs.readFileSync(`/proc/${d}/environ`, "utf8").split("\0");
        if (environ.includes(`WINEPREFIX=${prefix}`) || (!process.env.WINEPREFIX && !environ.some((e) => e.startsWith("WINEPREFIX=")))) return argv0;
      } catch { /* not ours to read, or gone */ }
    }
    return null;
  }
  const kids = new Map();
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(Number(d));
    } catch { /* gone meanwhile */ }
  }
  for (const todo = [rootPid]; todo.length;) {
    for (const pid of kids.get(todo.pop()) ?? []) {
      try {
        const exe = fs.readlinkSync(`/proc/${pid}/exe`);
        if (path.basename(exe) === "qemu-system-arm") return exe;
      } catch { /* not ours to read, or gone */ }
      todo.push(pid);
    }
  }
  return null;
}

// The app is started here and attached to over CDP once its window's page
// exists: a debugger that attaches while the window is being created (as
// Playwright's _electron.launch does) hangs it now and then.
async function launchApp(env, profile) {
  const flags = ["--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${hostPath(profile)}`];
  const [cmd, args] = !APP ? [ELECTRON, [...flags, path.join(ROOT, "platforms", "desktop")]]
    : /\.AppImage$/i.test(APP) ? [APP, ["--appimage-extract-and-run", ...flags]]
    : WINE ? [WINE, [APP, ...flags]]
    : [APP, flags];
  // its own process group: an AppImage's runtime waits for the app it runs
  // without passing signals on, so the whole group is signalled. Under wine
  // the app writes to a file: a pipe or /dev/null becomes a handle Node on
  // Windows cannot open, and the main process dies on its first stderr write
  const log = WINE ? fs.openSync(path.join(scratch, `app-${Date.now()}.log`), "w+") : null;
  const proc = spawn(cmd, args, { env, stdio: ["ignore", log ?? "ignore", log ?? "pipe"], detached: true });
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  const ws = await new Promise((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error("Electron printed no DevTools address in 60 s")), 60000);
    const seen = (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(t); clearInterval(poll); resolve(m[1]); }
    };
    // read at offsets of its own: the app's writes move the shared file offset
    let at = 0;
    const poll = log === null ? null : setInterval(() => {
      const b = Buffer.alloc(65536);
      for (let n; (n = fs.readSync(log, b, 0, b.length, at)) > 0; at += n) seen(b.toString("utf8", 0, n));
    }, 100);
    proc.stderr?.on("data", seen);
    exited.then((code) => {
      clearInterval(poll);
      reject(new Error(`Electron exited (${code}): ${err.trim().split("\n").pop()}`));
    });
  });
  const http = ws.replace(/^ws:\/\/([^/]+)\/.*$/, "http://$1");
  for (const t0 = Date.now(); ;) {
    const list = await fetch(`${http}/json/list`).then((r) => r.json()).catch(() => []);
    if (list.some((x) => x.type === "page" && x.url.startsWith("app://localhost/"))) break;
    if (Date.now() - t0 > 60000) throw new Error("the app's window never loaded its page");
    await new Promise((r) => setTimeout(r, 100));
  }
  const browser = await chromium.connectOverCDP(ws, { timeout: 60000 });
  const page = browser.contexts()[0].pages().find((p) => p.url().startsWith("app://localhost/"));
  // Playwright's downloads go to a host folder of its own, which the Windows
  // app cannot open: give them back to the app, which saves them into
  // PMB_DOWNLOAD_DIR
  if (WINE) await (await browser.newBrowserCDPSession()).send("Browser.setDownloadBehavior", { behavior: "default" });
  const signal = (sig) => { try { process.kill(-proc.pid, sig); } catch { /* gone */ } };
  const groupAlive = () => { try { process.kill(-proc.pid, 0); return true; } catch { return false; } };
  const settle = async (ms) => {
    for (const t0 = Date.now(); groupAlive() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 100));
    return !groupAlive();
  };
  // SIGTERM quits the app the usual way, so its runs are cleaned up. The
  // leader can go first (an AppImage's runtime does), so the wait is for
  // the whole group: the profile is removed only once nothing writes to it
  const close = async () => {
    if (WINE) {
      await page.evaluate(() => window.close()).catch(() => {});
      await Promise.race([exited, new Promise((r) => setTimeout(r, 20000))]);
      // the app's other processes are not in its group: wait for the prefix
      // to empty, or end what is left in it
      const ws = path.join(path.dirname(WINE), "wineserver");
      const wineserver = fs.existsSync(ws) ? ws : "wineserver";
      if (spawnSync(wineserver, ["-w"], { timeout: 20000 }).status !== 0) spawnSync(wineserver, ["-k"]);
    }
    await browser.close().catch(() => {});
    signal("SIGTERM");
    const t = setTimeout(() => signal("SIGKILL"), 10000);
    await exited;
    clearTimeout(t);
    if (!(await settle(10000))) {
      signal("SIGKILL");
      await settle(5000);
    }
  };
  return { page, close, pid: proc.pid };
}

// the host folder behind the wine prefix's %TEMP%
function wineTemp() {
  const run = (args) => {
    const r = spawnSync(WINE, args, { encoding: "utf8", env: { ...process.env, WINEDEBUG: "-all" } });
    if (r.status !== 0) throw new Error(`${WINE} ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  return run(["winepath.exe", "-u", run(["cmd.exe", "/c", "echo", "%TEMP%"])]);
}

const firstFrame = (page, ms) => page.waitForFunction(
  () => window.__uiCtx.B.s.firstFrameV != null && window.__ui.state === "running",
  null, { timeout: ms }).then(() => true, () => false);

const stopRun = async (page) => {
  await pressStop(page);
  return page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).then(() => true, () => false);
};

// A download the page starts in trigger(), saved into the smoke's folder: by
// Playwright, or under wine by the app itself (PMB_DOWNLOAD_DIR, see
// launchApp). Its path, or null.
async function download(page, trigger, ms = 30000) {
  if (!WINE) {
    const d = page.waitForEvent("download", { timeout: ms });
    await trigger();
    return d.then(async (d) => {
      const to = path.join(downloads, d.suggestedFilename());
      await d.saveAs(to);
      return to;
    }, () => null);
  }
  const old = new Set(fs.readdirSync(downloads));
  await trigger();
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 500))) {
    const f = fs.readdirSync(downloads).find((f) => !old.has(f) && !/\.(crdownload|tmp)$/i.test(f));
    if (!f) continue;
    const to = path.join(downloads, f);
    // done once its size holds for a second
    for (let size = -1; size !== fs.statSync(to).size;) {
      size = fs.statSync(to).size;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return to;
  }
  return null;
}

// The recording started at the first frame, stopped once the jingle is over:
// its audio track's peak, by ffmpeg ([ok, detail])
async function recordedSound(page) {
  await page.waitForFunction(() => window.__emu.vclock() >= 7e9, null, { timeout: SECS * 1000 }).catch(() => {});
  const file = await download(page, () => page.evaluate(() => window.__uiCtx.B.record()));
  if (!file) return [false, "no recording saved"];
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"],
    { encoding: "utf8" });
  if (r.error?.code === "ENOENT") return [null, `no ffmpeg to read ${path.basename(file)}`];
  const out = `${r.stdout}${r.stderr}`;
  const peak = /max_volume: (-?[\d.]+|-inf) dB/.exec(out)?.[1];
  // silence is -inf, or about -91 dB once encoded
  return [peak && peak !== "-inf" && Number(peak) > -70,
    peak ? `peak ${peak} dB in ${path.basename(file)}` : `no audio track in ${path.basename(file)}`];
}

// The own fullflash: boot, LCD, clock, keys, serial, Export, Stop, Restart
async function ownFlash(app) {
  const { page } = app;
  const info = await page.evaluate(() => window.pmbNative.caps());
  check("caps probe", info && info.version === 1, `version ${info?.version} caps 0x${(info?.caps ?? 0).toString(16)}`);
  if (WANT_CAPS !== null)
    check("HELLO caps", info?.caps === WANT_CAPS, `0x${(info?.caps ?? 0).toString(16)} (want 0x${WANT_CAPS.toString(16)})`);

  // Playwright sends no file over 50 MB to a browser it reached over CDP, so
  // the picker gets the path itself (the app runs on this machine)
  await page.waitForSelector(sel("fullflash-input"), { state: "attached", timeout: 30000 });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: sel("fullflash-input") });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [hostPath(FLASH)] });
  await cdp.detach();
  await page.waitForFunction(() => window.__ui?.mode === "own" && window.__ui.ready, null, { timeout: 30000 });
  const t0 = Date.now();
  await pressStart(page);
  const drew = await firstFrame(page, SECS * 1000);
  const ran = qemuUnder(app.pid);
  check("boots to a drawn LCD", drew, `${((Date.now() - t0) / 1000).toFixed(1)} s${ran ? ", " + ran : ""}`);
  if (!drew) throw new Error("no first frame: " + JSON.stringify(await page.evaluate(() => window.__ui)));
  if (APP && !QEMU && process.platform === "linux") {
    const own = WINE ? /\\resources\\qemu\\qemu-system-arm\.exe$/i : /\/resources\/qemu\/qemu-system-arm$/;
    check("the app runs its own qemu", ran && own.test(ran), ran ?? "no qemu found");
  }
  // a recording from the first frame spans the S75's power-on jingle (guest
  // 4-6 s); qemu plays the sound, and its mix (REC_AUDIO) reaches the
  // recording alone (doc/native/android.md § 4)
  const recording = info.caps & 0x200 ? await page.evaluate(() => {
    window.__uiCtx.B.record();
    return window.__uiCtx.B.s.recording;
  }) : false;

  // doc/native/native-ui.md section 8: a feature the qemu lacks is absent from the
  // UI. The Sound and Mic rows are drawn beside the phone on this layout;
  // Refresh contents needs a folder card, so its condition (cardLive) is
  // read instead; the desktop offers no relay whatever the qemu
  const caps = info?.caps ?? 0;
  const ui = await page.evaluate(() => {
    const s = window.__uiCtx.B.s;
    const drawn = (t) => !!document.querySelector(`[data-test="${t}"]`);
    return { mic: s.micSupported, micRow: drawn("mic"), sound: s.soundSupported, soundRow: drawn("sound"),
      cardLive: s.cardLive, relay: !!s.relayAvail, netUnknown: s.netUnknown, gsm: !!window.__uiCtx.S.set.gsm,
      shell: s.shell };
  });
  const want = { mic: !!(caps & 0x8), micRow: !!(caps & 0x8), sound: !!(caps & 0x100), soundRow: !!(caps & 0x100),
    cardLive: !!(caps & 0x4), relay: false, netUnknown: ui.gsm && !(caps & 0x20), gsm: ui.gsm, shell: "electron" };
  const off = Object.keys(want).filter((k) => ui[k] !== want[k]);
  check("the UI has what the qemu has, and nothing it lacks", off.length === 0,
    off.length ? off.map((k) => `${k}=${ui[k]} (want ${want[k]})`).join(", ")
      : ["mic", "sound", "cardLive", "relay"].map((k) => `${k} ${ui[k] ? "on" : "off"}`).join(", ") +
        `, network state ${ui.netUnknown ? "off" : ui.gsm ? "on" : "(no cell)"}, shell "${ui.shell}"`);

  // the splash, then the phone's own screen: wait until the LCD is not all one colour
  const lit = await page.waitForFunction(() => {
    const c = document.getElementById("lcd");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return true;
    return false;
  }, null, { timeout: SECS * 1000, polling: 500 }).then(() => true, () => false);
  check("the LCD shows a picture", lit);

  const v0 = await page.evaluate(() => window.__emu.vclock());
  await page.waitForTimeout(2000);
  const v1 = await page.evaluate(() => window.__emu.vclock());
  check("the guest clock runs", v1 > v0, `${((v1 - v0) / 1e9).toFixed(2)} guest s in 2 s`);

  const keys = await page.evaluate(async () => {
    const m = window.__emu;
    if (!m.sendKeyAfter) return { skipped: true };
    const v0 = m.vclock();
    // "#" pressed and released twice, 100 ms of guest time apart
    for (const down of [true, false, true, false]) m.sendKeyAfter(43, down, 100000);
    const t = performance.now();
    while (m.keysQueued() && performance.now() - t < 10000) await new Promise((r) => setTimeout(r, 5));
    return { queued: m.keysQueued(), spent: (m.keyLastAt() - v0) / 1e6 };
  });
  check("timed keys are taken, spaced in guest time", keys.skipped || (keys.queued === 0 && keys.spent >= 300),
    keys.skipped ? "the qemu has no timed keys" : `last edge ${keys.spent.toFixed(0)} guest ms after sending`);

  if (recording) {
    const [ok, detail] = await recordedSound(page);
    if (ok === null) skip("a recording has the guest's sound", detail);
    else check("a recording has the guest's sound", ok, detail);
  }

  // the firmware prints nothing on a plain boot: the tap on the log is what
  // the serial view and the Firmware EXIT report need (page-proto-check.mjs
  // checks the channel itself)
  check("the serial log is tapped", await page.evaluate(() => window.__ui.serialTap === true));

  if (caps & 0x400) {
    const p = await pauseResume(page).catch((e) => ({ error: e.message }));
    check("Pause holds the guest clock and drops keys; Resume runs it again",
      !p.error && p.held < 0.05 && !p.keySent && p.dimmed && /Paused \d/.test(p.barText) && p.ran > 0.5,
      p.error ?? `held ${p.held.toFixed(3)} guest s, then ${p.ran.toFixed(2)} after Resume; key sent ${p.keySent}; bar "${p.barText}"`);
  } else {
    skip("Pause and Resume", "the qemu has no PAUSE cap");
  }
  if (a.flag("keep")) await page.screenshot({ path: path.join(TOOLS, "desktop-smoke-running.png") });

  // attached over CDP, Playwright takes the page's downloads: the run's
  // flash comes back from the run directory in pieces and is saved through
  // the page's download
  const flashSize = fs.statSync(FLASH).size;
  const got = await download(page, () => page.evaluate(() => window.__uiCtx.B.saveFlash()));
  const saved = got && fs.statSync(got).size === flashSize ? path.basename(got) : null;
  check("Export ▸ Flash saves the run's flash", saved, saved ?? `no download of ${flashSize} bytes`);

  await pressStop(page);
  const stopped = await page.waitForFunction(() => window.__ui.state === "idle" && window.__ui.exitCode != null,
    null, { timeout: 30000 }).then(() => true, () => false);
  const code = await page.evaluate(() => window.__ui.exitCode);
  check("Stop ends the run cleanly", stopped && code === 0, `exit code ${code}`);

  await page.locator(`${sel("restart")}:visible`).first().click({ timeout: 10000 });
  const again = await firstFrame(page, SECS * 1000);
  check("Restart boots the run's flash again", again);
  if (again) await stopRun(page);
}

// A preset: picked, started (downloaded on the first Start), booted, stopped.
// Returns what the run fetched from the repo and how long each part took.
async function presetRun(page, id) {
  const repo = [];
  const onRequest = (r) => { if (PRESET_REPO.test(r.url())) repo.push(r.url()); };
  page.on("request", onRequest);
  try {
    await leaveStopped(page, 1000);
    await page.evaluate((id) => window.__uiCtx.B.selectPreset(id), id);
    await page.waitForFunction((id) => window.__ui.mode === "preset" && window.__ui.preset === id && window.__ui.ready,
      id, { timeout: 30000 });
    const cachedBefore = await cacheState(page, id);
    const t0 = Date.now();
    await pressStart(page);
    // the run goes booting, downloading (on a first Start), booting, running
    let downloaded = null, dlFrom = null, drew = false, left = false;
    for (const until = Date.now() + 600000 + SECS * 1000; Date.now() < until;) {
      const { state, frame } = await page.evaluate(() =>
        ({ state: window.__ui.state, frame: window.__uiCtx.B.s.firstFrameV != null }));
      if (state === "downloading") dlFrom ??= Date.now();
      else if (dlFrom && downloaded == null) downloaded = (Date.now() - dlFrom) / 1000;
      left ||= state !== "idle";
      if ((drew = state === "running" && frame) || (left && state === "idle")) break;
      await page.waitForTimeout(100);
    }
    const booted = (Date.now() - t0) / 1000;
    const error = await page.evaluate(() => window.__ui.error ?? null);
    const cachedAfter = await cacheState(page, id);
    if (drew) await stopRun(page);
    return { repo: [...repo], drew, error, downloaded, booted, cachedBefore, cachedAfter };
  } finally {
    page.off("request", onRequest);
  }
}

const cacheState = (page, id) => page.evaluate((id) => {
  const B = window.__uiCtx.B;
  const entry = B.presets.find((p) => p.id === id);
  return entry ? B.presetCacheState(entry).then((s) => ({ ...s, size: entry.size })) : null;
}, id);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pmb887x-smoke-"));
const subdir = (d) => {
  fs.mkdirSync(path.join(scratch, d));
  return path.join(scratch, d);
};
const downloads = subdir("dl"), profile = subdir("profile"), tmp = subdir("tmp");
// the app's temp folder (its run directories, an AppImage's extraction) is
// the smoke's, so what the app leaves there is seen and then removed
const env = { ...process.env, PMB_AUDIO: "none", TMPDIR: tmp };
if (QEMU) env.PMB_QEMU = hostPath(QEMU);
if (WINE) env.PMB_DOWNLOAD_DIR = hostPath(downloads);
const appTmp = WINE ? wineTemp() : tmp;
const runDirs = () => fs.readdirSync(appTmp).filter((f) => /^pmb887x-(run|probe)-/.test(f));
const before = new Set(WINE ? runDirs() : []);
const leftRuns = () => runDirs().filter((f) => !before.has(f));
const wasmFetches = [];
const watch = (page) => {
  page.on("request", (r) => { if (/qemu-system-arm\.(wasm|js)/.test(r.url())) wasmFetches.push(r.url()); });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  return page.waitForFunction(() => window.__uiCtx?.S, null, { timeout: 30000 });
};
console.log(`app: ${APP ?? "platforms/desktop/ on " + ELECTRON}; qemu: ${QEMU ?? "the app's own"}`);

let app = null;
try {
  if (APP && /\.AppImage$/i.test(APP)) skip("the app's Electron fuses", "not read inside an AppImage");
  else if (APP) {
    const wrong = fuses(APP);
    check("the app's Electron fuses: no Node mode, NODE_OPTIONS or --inspect; the asar checked",
      wrong && wrong.length === 0, wrong ? wrong.join(", ") : "no fuse wire in " + path.basename(APP));
  }
  app = await launchApp(env, profile);
  await watch(app.page);
  await ownFlash(app);

  if (PRESET) {
    const first = await presetRun(app.page, PRESET);
    const mb = ((first.cachedAfter?.size ?? 0) / 1048576).toFixed(0);
    check("a preset downloads from its repo under COEP and boots",
      first.drew && first.repo.length > 0 && first.downloaded != null && !first.cachedBefore?.count,
      first.drew ? `${mb} MB in ${first.downloaded?.toFixed(1)} s, first frame at ${first.booted.toFixed(1)} s`
        : `no first frame: ${first.error ?? "?"}; ${first.repo.length} repo requests`);
    check("the Cache API on app:// keeps it",
      first.cachedAfter?.complete && first.cachedAfter.totalSize === first.cachedAfter.size, JSON.stringify(first.cachedAfter));

    // the cache is on disk, in the app's profile: a new app process finds it
    await app.close();
    app = await launchApp(env, profile);
    await watch(app.page);
    const again = await presetRun(app.page, PRESET);
    check("after the app restarts, the preset boots from the cache alone",
      again.drew && again.cachedBefore?.complete && again.repo.length === 0 && again.downloaded == null,
      `${again.repo.length} repo requests, first frame at ${again.booted.toFixed(1)} s`);
  }

  check("the wasm engine was never fetched", wasmFetches.length === 0, wasmFetches.join(" "));
  if (a.flag("keep")) await app.page.screenshot({ path: path.join(TOOLS, "desktop-smoke.png") }).catch(() => {});
  await app.close();
  app = null;
  check("the app leaves no run directory behind", leftRuns().length === 0, leftRuns().join(" "));
} catch (e) {
  check("no unexpected error", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await app?.close().catch(() => {});
  fs.rmSync(scratch, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
const skips = skipped.length ? `, ${skipped.length} skipped` : "";
console.log(failed.length ? `FAIL (${failed.length} of ${results.length}${skips})` : `PASS (${results.length} checks${skips})`);
process.exit(failed.length ? 1 : 0);
