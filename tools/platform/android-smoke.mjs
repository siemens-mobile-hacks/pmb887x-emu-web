// The Android app (platforms/android/, doc/native/android.md) on a phone over adb: the page
// in the app's WebView driven over its DevTools as a user drives it
// (tools/lib/page.mjs), and Android's own dialogs (the document picker, the
// save dialog, the mic's permission) tapped from uiautomator dumps.
//
//   node tools/platform/android-smoke.mjs [--device SERIAL] [--apk FILE] [--only a,b] [--skip a,b]
//       [--list] [--flash FILE] [--preset ID] [--card-preset ID] [--lg FILE]
//       [--exit-flash FILE] [--boards id,id] [--secs 180]
//
// The adb server may be another machine's: ADB_SERVER_SOCKET=tcp:<host>:<port>
// (tools/lib/adb.mjs; in the container, the Docker host's through its
// relay, tcp:172.17.0.1:5037). Without it the server is this host's, as for
// the emulator of platforms/android/scripts/android-avd.sh (--device emulator-5580). DevTools
// is reached through that server too, so no port is forwarded. --device (or
// ANDROID_SERIAL) picks a device when adb lists several.
// --apk installs a build first (adb install -r: over the app, keeping its
// data). The checks run in the order --list prints; --only and --skip take
// their names. Without --only, the ones marked (opt-in) are left out.
//
// The page's checks need a debuggable build (WebView debugging, run-as). A
// release build gets the ones done by taps alone (release-*).
//
// What the tool puts on the phone it removes: the images in the app's files
// directory (files/pmb-smoke, through run-as) and in /sdcard/Download
// (pmb-smoke-*), every file the page saved there, the rotation and the mic
// permission as they were. It ends with the run stopped and the app
// force-stopped: a phone is not left emulating (doc/native/android.md § 7).
import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adbDevices, adbFor } from "../lib/adb.mjs";
import { parseArgs } from "../lib/argv.mjs";
import { clickControl, leaveStopped, pauseResume, pressStart, pressStop, sel, setSettings, toBase } from "../lib/page.mjs";
import { ROOT, TOOLS } from "../lib/root.mjs";

const a = parseArgs(process.argv.slice(2), {
  values: ["device", "apk", "only", "skip", "flash", "preset", "card-preset", "card-mib", "lg", "exit-flash", "boards", "secs"],
  flags: ["list"],
  usage: "node tools/platform/android-smoke.mjs [--device SERIAL] [--apk FILE] [--only a,b] [--skip a,b] [--list] "
    + "[--flash FILE] [--preset ID] [--card-preset ID] [--card-mib 16] [--lg FILE] [--exit-flash FILE] [--boards id,id] [--secs 180]",
});
const PKG = "io.github.siemens_mobile_hacks.pmb887x";
const ORIGIN = "https://appassets.androidplatform.net/";
const DL = "/sdcard/Download";
const SMOKE_DIR = "files/pmb-smoke";   // under the app's data directory, through run-as
const SECS = Number(a.opt("secs", "180"));
const FLASH = path.resolve(ROOT, a.opt("flash", "fullflashes/s75_working20060710172101.bin"));
const LG = path.resolve(ROOT, a.opt("lg", "fullflashes/KE800-v11b.bin"));
const EXIT_FLASH = path.resolve(ROOT, a.opt("exit-flash", "fullflashes/BROKEN)S66_no_recalc.bin"));
const PRESET = a.opt("preset", "cx70v56lg3");
const CARD_PRESET = a.opt("card-preset", "el71v41lg91");
const CARD_MIB = Number(a.opt("card-mib", "16"));
const BOARDS = a.opt("boards", "el71v41lg91,sl65v49lg1_TIM,s75v40lg1,ke970v10d").split(",");
const APK = a.opt("apk", null);

// name, what it checks, opt-in
const CHECKS = [
  ["install", "--apk installed over the app with adb install -r, its data kept"],
  ["launch", "the app starts, the page loads at its origin, the caps probe answers"],
  ["picker", "Own fullflash… through Android's document picker, then the image boots"],
  ["run", "LCD, guest clock, the UI by the caps, timed keys, the serial tap"],
  ["keypad", "taps on the page's keypad reach the guest; typed text goes out as multi-tap presses"],
  ["accessory", "plugging an accessory reaches qemu"],
  ["gsm", "--card-preset's phone registers on the built-in cell (without GSM_STATE: the UI drops the network state); the run's resolv.conf has the phone's DNS servers"],
  ["sound", "qemu's mix reaches the worklet and plays; END; the Sound switch; the ring's latency"],
  ["pause", "Home and the recents switcher pause the run (qemu idle, the guest clock with it); back, it runs; the user's Pause holds the clock, drops keys, and Resume runs it; paused by the user, Home and back leave it paused; the jingle across a pause"],
  ["capture", "a recording with sound, a screenshot, Export ▸ Flash, the serial log (an empty one has no dialog): each through the save dialog; none left by a page that reloaded under it"],
  ["mic", "the mic: Android's prompt denied, then allowed, and samples going to qemu; away, mic and sound let go; back, on again"],
  ["rotate", "a turn to landscape keeps the page and the run"],
  ["fullscreen", "the page's Fullscreen takes the screen; Back leaves it first"],
  ["back", "Back walks the page's history, then leaves the app with the run kept"],
  ["trim", "low-memory signals (am send-trim-memory) in front and behind leave the run going"],
  ["settings", "a font size change while the app is away (a configuration change) keeps the paused run and its page"],
  ["overlay", "a theme overlay switched while the app is away (an assets change) keeps the paused run and its page", true],
  ["reload", "a reload ends the run with its page: no qemu, no run directory"],
  ["crash", "the renderer crashing (DevTools Page.crash): a new page, the run ended"],
  ["killed", "the app killed by the system in the background takes its qemu along; the next start tidies"],
  ["forcestop", "a force-stop mid-run leaves no qemu; the next start removes the run directory"],
  ["preset", "a preset: Cancel mid-download, a download with its progress drawn, then a Start from the cache"],
  ["exit", "an image that crashes (Firmware EXIT) gets its report"],
  ["card", "a card image on --card-preset's board: inserted, mounted and written by the phone"],
  ["gprs", "the S75v40 preset's browser opens a page served here, through slirp and adb reverse", true],
  ["lg", "an LG fullflash with its .cfi-efa, both through the picker (128 MiB)", true],
  ["boards", "--boards' presets each boot to a lit LCD (downloads what is not cached)", true],
  ["release", "a build without WebView debugging, by taps: start, sound, pause, force-stop", true],
  ["dns", "a run started with Wi-Fi off gets the DNS servers in its resolv.conf once Wi-Fi is back (turns Wi-Fi off and on)", true],
];
if (a.flag("list")) {
  for (const [n, what, opt] of CHECKS) console.log(`${n.padEnd(11)} ${what}${opt ? " (opt-in)" : ""}`);
  process.exit(0);
}
const names = new Set(CHECKS.map((c) => c[0]));
const listOpt = (o) => (a.opt(o, "") ? a.opt(o).split(",").map((s) => s.trim()) : null);
const only = listOpt("only"), skip = listOpt("skip") ?? [];
for (const n of [...(only ?? []), ...skip]) if (!names.has(n)) { console.error(`no check named ${n} (--list)`); process.exit(2); }
const wanted = (n) => (only ? only.includes(n) : !CHECKS.find((c) => c[0] === n)[2]) && !skip.includes(n);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  return !!ok;
};
const note = (s) => console.log(`      ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, every = 500) => {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v || Date.now() >= end) return v;
    await sleep(every);
  }
};

// ---- the phone ----------------------------------------------------------

const devices = adbDevices();
const SERIAL = a.opt("device", process.env.ANDROID_SERIAL ?? (devices.length === 1 ? devices[0] : null));
if (!SERIAL || !devices.includes(SERIAL)) {
  console.error(devices.length ? `--device: one of ${devices.join(", ")}` : "adb lists no phone");
  process.exit(2);
}
const A = adbFor(SERIAL);
const sh = A.sh;
const model = sh("getprop ro.product.model");
const sdk = Number(sh("getprop ro.build.version.sdk"));
const qemuPid = () => sh("pidof libqemu-system-arm.so");
const appPid = () => sh(`pidof ${PKG}`);
const debuggable = () => /flags=\[[^\]]*DEBUGGABLE/.test(sh(`dumpsys package ${PKG} | grep -m1 'flags=\\['`));
const runAs = (cmd) => sh(`run-as ${PKG} sh -c '${cmd}'`);
const runDirs = () => runAs("ls no_backup").split(/\s+/).filter((f) => /^run-/.test(f));
// qemu's CPU time in ticks (1/100 s), user + system
const qemuTicks = (pid = qemuPid()) => {
  if (!pid) return null;
  const f = sh(`cat /proc/${pid}/stat`).replace(/^.*\) /, "").split(" ");
  return Number(f[11]) + Number(f[12]);
};
const focused = () => /mCurrentFocus=\S+ \S+ (\S+)\}/.exec(sh("dumpsys window | grep -m1 mCurrentFocus"))?.[1] ?? "";
const inFront = () => focused().startsWith(PKG + "/");
const battery = () => sh("dumpsys battery | grep -m1 ' level:'").replace(/\D+/g, "");
const startApp = () => sh(`am start -W -n ${PKG}/.MainActivity`);
const home = () => sh("input keyevent KEYCODE_HOME");

// uiautomator's view of the screen: [{ text, desc, id, cls, bounds, enabled }]
function ui() {
  const xml = A.run(["exec-out", "uiautomator", "dump", "/dev/tty"]).stdout ?? "";
  return [...xml.matchAll(/<node [^>]*>/g)].map((m) => {
    const at = (k) => new RegExp(` ${k}="([^"]*)"`).exec(m[0])?.[1] ?? "";
    const unxml = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    return { text: unxml(at("text")), desc: unxml(at("content-desc")), id: at("resource-id"), cls: at("class"),
      bounds: at("bounds").match(/\d+/g)?.map(Number), enabled: at("enabled") === "true", selected: at("selected") === "true" };
  });
}
const centre = (n) => [(n.bounds[0] + n.bounds[2]) >> 1, (n.bounds[1] + n.bounds[3]) >> 1];
const tapAt = ([x, y]) => sh(`input tap ${x} ${y}`);
const tap = (n) => tapAt(centre(n));
const longPress = (n) => { const [x, y] = centre(n); sh(`input swipe ${x} ${y} ${x} ${y} 900`); };
const match = (re) => (n) => re.test(n.text) || re.test(n.desc);
async function tapText(re, ms = 20000) {
  const n = await until(() => ui().find((x) => match(re)(x) && x.enabled && x.bounds), ms, 700);
  if (n) tap(n);
  return n ? n.text || n.desc : null;
}

// files the tool put on the phone or had the page save there, removed at the end
const created = new Set();
// an image in the app's files directory, where DOM.setFileInputFiles can
// hand it to the page; the path the page's process opens
function appFile(local, name = path.basename(local).replace(/[^\w.-]/g, "_")) {
  const tmp = `/data/local/tmp/pmb-smoke-${name}`;
  const there = `${SMOKE_DIR}/${name}`;
  const size = fs.statSync(local).size;
  if (Number(runAs(`stat -c %s ${there} 2>/dev/null`)) !== size) {
    const r = A.run(["push", local, tmp]);
    if (r.status !== 0) throw new Error(`adb push ${local}: ${r.stderr.trim()}`);
    runAs(`mkdir -p ${SMOKE_DIR} && cp ${tmp} ${there}`);
    sh(`rm -f ${tmp}`);
  }
  created.add("app:" + SMOKE_DIR);
  return `/data/user/0/${PKG}/${there}`;
}
// an image in Download, for the document picker
function downloadFile(local, name) {
  const there = `${DL}/${name}`;
  if (Number(sh(`stat -c %s "${there}" 2>/dev/null`)) !== fs.statSync(local).size) {
    const r = A.run(["push", local, there]);
    if (r.status !== 0) throw new Error(`adb push ${local}: ${r.stderr.trim()}`);
    // the media store lists it for the picker
    sh(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://${there}" >/dev/null`);
  }
  created.add(there);
  return there;
}

// ---- the page --------------------------------------------------------------

let browser = null, page = null, tunnel = null;
const pageErrors = [];
const repoRequests = [];
const wasmFetches = [];
async function connect(ms = 30000) {
  await disconnect();
  const pid = await until(appPid, ms);
  if (!pid) throw new Error("the app is not running");
  const sock = await until(() => sh("cat /proc/net/unix").match(new RegExp(`webview_devtools_remote_${pid}\\b`))?.[0], ms);
  if (!sock) throw new Error(`no DevTools socket for pid ${pid} (a debuggable build?)`);
  tunnel = await A.tunnel(`localabstract:${sock}`);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${tunnel.port}`, { timeout: ms });
  page = await until(() => browser.contexts()[0]?.pages().find((p) => p.url().startsWith(ORIGIN)), ms);
  if (!page) throw new Error("no page at the app's origin");
  page.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 200)); note(`pageerror ${String(e).slice(0, 200)}`); });
  page.on("request", (r) => {
    if (/qemu-system-arm\.(wasm|js)/.test(r.url())) wasmFetches.push(r.url());
    if (/^https:\/\/emu(-cdn)?\.siepatch\.dev\/fullflashes\//.test(r.url())) repoRequests.push(r.url());
  });
  await page.waitForFunction(() => window.__ui && window.__uiCtx?.S, null, { timeout: ms });
  return page;
}
async function disconnect() {
  await browser?.close().catch(() => {});
  await tunnel?.close().catch(() => {});
  browser = page = tunnel = null;
}
async function relaunch() {
  await disconnect();
  sh(`am force-stop ${PKG}`);
  startApp();
  return connect();
}

const state = () => page.evaluate(() => window.__ui.state);
const firstFrame = (ms = SECS * 1000) => page.waitForFunction(
  () => window.__uiCtx.B.s.firstFrameV != null && window.__ui.state === "running", null, { timeout: ms, polling: 250 }).then(() => true, () => false);
const vclock = () => page.evaluate(() => window.__emu?.vclock() ?? null);
const lcdLit = () => page.waitForFunction(() => {
  const c = document.getElementById("lcd");
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return true;
  return false;
}, null, { timeout: SECS * 1000, polling: 500 }).then(() => true, () => false);
const lcdHash = () => page.evaluate(() => {
  const c = document.getElementById("lcd");
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let h = 0;
  for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + 7 * d[i + 1] + 13 * d[i + 2]) | 0;
  return h;
});
async function stopRun() {
  if ((await state()) === "idle") return true;
  await pressStop(page).catch(() => page.evaluate(() => window.__uiCtx.B.stop()));
  const ok = await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).then(() => true, () => false);
  await leaveStopped(page, 3000);
  return ok;
}

// An own image into the page's file input: from the app's files directory
// (Playwright sends no file over 50 MB to a browser over CDP, and the
// WebView's process reads its own app's files)
async function pickOwn(files, settings = {}) {
  await stopRun();
  await page.evaluate(() => window.__uiCtx.B.clearBin());
  await setSettings(page, settings);
  await page.waitForSelector(sel("fullflash-input"), { state: "attached", timeout: 30000 });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: sel("fullflash-input") });
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: files.map((f) => appFile(f)) });
  await cdp.detach();
  return page.waitForFunction(() => window.__ui?.mode === "own" && window.__ui.ready, null, { timeout: 60000 }).then(() => true, () => false);
}
async function bootOwn(files, settings) {
  if (!(await pickOwn(files, settings))) return false;
  await pressStart(page);
  return firstFrame();
}
// a run of the own S75 for the checks that need one
async function ensureRun() {
  if (!page) await relaunch();
  if ((await state()) === "running" && (await page.evaluate(() => window.__ui.mode === "own" && window.__uiCtx.B.s.firstFrameV != null))) return true;
  return bootOwn([FLASH], { startup: "ONLINE", gsm: true });
}
// the page's element (CSS selector) on the screen, for input tap
async function onScreen(selector) {
  const r = await page.evaluate((s) => {
    const e = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length);
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: innerWidth };
  }, selector);
  if (!r) return null;
  const wv = ui().find((n) => n.cls === "android.webkit.WebView" && n.bounds);
  if (!wv) return null;
  const k = (wv.bounds[2] - wv.bounds[0]) / r.w;
  return [Math.round(wv.bounds[0] + r.x * k), Math.round(wv.bounds[1] + r.y * k)];
}

// Android's save dialog (ACTION_CREATE_DOCUMENT) for the page's save: in
// Downloads, the name it offers taken, Save tapped. Resolves to the saved
// file's path and size once its size holds still, or null.
// beforeSave: run just before Save is tapped; what it left then is looked
// for once the app has had time to delete it, not waited for
async function saveDialog(t0, beforeSave = null) {
  let name = null;
  for (const end = Date.now() + 40000; Date.now() < end && !name;) {
    const n = ui();
    const save = n.find((x) => /^save$/i.test(x.text) && x.enabled && x.bounds);
    if (!save) { await sleep(700); continue; }
    // the folder is the toolbar's title; another one than Downloads is left
    // through the roots drawer
    const title = n.find((x) => /toolbar|breadcrumb|dropdown/.test(x.id) && x.text) ?? null;
    if (title && !/^downloads?$/i.test(title.text)) {
      const roots = n.find((x) => /show roots|navigate up/i.test(x.desc) && x.bounds);
      if (roots) {
        tap(roots);
        await sleep(1200);
        await tapText(/^downloads?$/i, 5000);
        await sleep(1200);
        continue;
      }
    }
    name = n.find((x) => x.cls === "android.widget.EditText")?.text;
    if (!name) { await sleep(700); continue; }
    if (beforeSave) await beforeSave();
    tap(save);
  }
  if (!name) return null;
  if (beforeSave) await sleep(6000);
  // what was saved under the offered name, or one the provider made of it
  // (" (1)" before the extension, a type's extension after it): stat by the
  // name's own prefix only, so nothing but the tool's files is looked at
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const glob = `"${DL}/${base.replace(/(["\\$`])/g, "\\$1")}"*`;
  let found = null, last = -1;
  for (const end = Date.now() + 60000; Date.now() < end;) {
    found = null;
    for (const line of sh(`stat -c '%Y %s %n' ${glob} 2>/dev/null`).split("\n").filter(Boolean)) {
      const [mtime, size, ...rest] = line.split(" ");
      if (Number(mtime) * 1000 >= t0 - 2000) found = { path: rest.join(" "), size: Number(size) };
    }
    if ((found && found.size === last) || beforeSave) break;
    last = found?.size ?? -1;
    await sleep(1500);
  }
  if (found) created.add(found.path);
  return found ? { ...found, offered: name, asOffered: path.basename(found.path) === name } : { offered: name };
}
const pull = (remote) => {
  const to = path.join(scratch, path.basename(remote));
  A.run(["pull", remote, to]);
  return fs.existsSync(to) ? to : null;
};
function audioPeak(file) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  if (r.error?.code === "ENOENT") return { skipped: true };
  return { peak: /max_volume: (-?[\d.]+|-inf) dB/.exec(r.stderr)?.[1] ?? null, dur: /Duration: ([\d:.]+)/.exec(r.stderr)?.[1] ?? null };
}

// The feed worklet's header (site/engine/audio-worklet.js), through its stats
// request: the node is the one the page made, caught at its construction
const CATCH_WORKLET = `(() => {
  if (window.__awnCatch) return;
  window.__awnCatch = true;
  const Orig = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends Orig {
    constructor(...args) { super(...args); window.__awn = this; }
  };
})()`;
const workletStats = () => page.evaluate(() => new Promise((resolve) => {
  const n = window.__awn;
  if (!n) return resolve(null);
  const t = setTimeout(() => resolve(null), 2000);
  const on = (e) => {
    if (e.data?.type !== "stats") return;
    n.port.removeEventListener("message", on);
    clearTimeout(t);
    const h = e.data.hdr;
    resolve(h && { freq: h[3], read: h[4], write: h[5], active: h[6], gen: h[7], under: h[8], gap: h[9],
      primeMs: h[10], streaming: h[12], drained: h[13], cut: h[14], stretched: h[15],
      ctx: n.context.state, base: n.context.baseLatency, out: n.context.outputLatency ?? null, rate: n.context.sampleRate });
  };
  n.port.addEventListener("message", on);
  n.port.start();
  n.port.postMessage({ type: "stats" });
}));
// REC_AUDIO messages to the page counted from now on
const countAudio = () => page.evaluate(() => {
  const m = window.__emu;
  if (!m?.audioSink || m.__counted) return !!m?.__counted;
  const sink = m.audioSink;
  window.__snd = { n: 0, bytes: 0, ends: 0, lastAt: 0 };
  m.audioSink = (msg, t) => {
    const s = window.__snd;
    s.n++; s.bytes += msg.pcm.byteLength; s.lastAt = performance.now();
    if (msg.end) s.ends++;
    sink(msg, t);
  };
  m.__counted = true;
  return true;
});
const sound = () => page.evaluate(() => ({ ...window.__snd }));

// For a FAIL line: "" while the run is on, else the page's state and, on
// Phone stopped, its reason and the EXIT report's rows
const runGone = async () => {
  const why = await runGoneWhy();
  if (why) await dumpStopped(curStep);
  return why;
};
const runGoneWhy = () => page.evaluate(() => {
  const U = window.__uiCtx, ui = window.__ui, st = !U.S.run && U.S.stopped;
  if (ui.state === "running" || ui.state === "booting") return "";
  const rep = U.B.s.exitReport ?? (st && st.exit);
  return [`; the run is ${ui.state}`, ui.exitCode != null && `exit code ${ui.exitCode}`, ui.error && `error "${ui.error}"`,
    st && `Phone stopped: ${st.reason.text ?? "Firmware EXIT"}${st.reason.small ? ` (${st.reason.small})` : ""}`,
    rep && rep.rows.map(([k, v]) => `${k} ${v}`).join(", ")].filter(Boolean).join(", ");
}).catch((e) => `; no page (${String(e?.message ?? e).split("\n")[0]})`);

// On Phone stopped by a Firmware EXIT or an end nobody asked for: the
// report's rows and the serial port's last lines, which name the module
let dumpedStop = null, curStep = "";
async function dumpStopped(step) {
  const d = await page?.evaluate(() => {
    const U = window.__uiCtx, st = !U.S.run && U.S.stopped, rep = U.B.s.exitReport ?? (st && st.exit);
    if (!rep && !(st && st.reason.kind === "x")) return null;
    return { reason: st ? `${st.reason.text ?? "Firmware EXIT"}${st.reason.small ? ` (${st.reason.small})` : ""}` : "Firmware EXIT",
      rows: rep?.rows ?? [], serial: U.B.serialView().slice(-4000) };
  }).catch(() => null);
  const key = d && JSON.stringify(d);
  if (!d || key === dumpedStop) return;
  dumpedStop = key;
  note(`${step}: Phone stopped: ${d.reason}`);
  for (const [k, v] of d.rows) note(`  ${k}: ${v}`);
  note("  serial, the last lines:");
  for (const l of d.serial.split(/\r?\n/).filter(Boolean).slice(-30)) note(`  | ${l.replace(/[^\x20-\x7e\xa0-\xff]/g, "·")}`);
}

// ---- the checks -------------------------------------------------------------

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "android-smoke-"));
const settingsBefore = { accel: sh("settings get system accelerometer_rotation"), rot: sh("settings get system user_rotation") };
const micBefore = /RECORD_AUDIO: granted=true/.test(sh(`dumpsys package ${PKG} | grep -m1 'RECORD_AUDIO: granted'`));

const steps = {
  async install() {
    if (!APK) return note("no --apk: skipped");
    const had = !!sh(`pm path ${PKG}`);
    const before = sh(`dumpsys package ${PKG} | grep -m1 lastUpdateTime`).trim();
    const wasDebuggable = had && debuggable();
    if (wasDebuggable) runAs(`mkdir -p ${SMOKE_DIR} && echo kept > ${SMOKE_DIR}/marker`);
    sh(`am force-stop ${PKG}`);
    const r = A.run(["install", "-r", APK]);
    const after = sh(`dumpsys package ${PKG} | grep -m1 lastUpdateTime`).trim();
    const version = sh(`dumpsys package ${PKG} | grep -m1 versionName`).trim();
    check("install: adb install -r", r.status === 0 && after !== before, `${path.basename(APK)}: ${(r.stdout + r.stderr).trim().split("\n").pop()}; ${version}; ${after}`);
    if (wasDebuggable && debuggable()) {
      check("install: the app's data is kept", runAs(`cat ${SMOKE_DIR}/marker`) === "kept");
      created.add("app:" + SMOKE_DIR);
    } else if (had) note(wasDebuggable ? "the new build is not debuggable: its data is not readable" : "the old build was not debuggable");
  },

  async launch() {
    // the caps are kept per install (Host.kt): without them the app probes
    // qemu again, which this check is about
    sh(`am force-stop ${PKG}`);
    runAs("rm -f shared_prefs/probe.xml");
    const out = startApp();
    const total = /TotalTime: (\d+)/.exec(out)?.[1];
    const webview = /\((\S+), ([\d.]+)\)/.exec(sh("dumpsys webviewupdate | grep -m1 'Current WebView package'")) ?? [];
    await connect();
    const caps = await page.evaluate(() => window.pmbNative.caps());
    check("launch: the page at the app's origin", page.url().startsWith(ORIGIN), `${page.url()}, start ${total} ms, ${webview[1]} ${webview[2]}`);
    check("launch: the caps probe", caps?.version === 1 && (caps.caps & 0x600) === 0x600 && caps.pageAudio && caps.link === "webmessage",
      `version ${caps?.version} caps 0x${(caps?.caps ?? 0).toString(16)}, ${caps?.link}, pageAudio ${caps?.pageAudio}, host "${caps?.host}"`);
    const leftover = runAs("ls no_backup").split(/\s+/).filter((f) => /^(run|probe)-/.test(f));
    const probed = /name="caps"/.test(runAs("cat shared_prefs/probe.xml"));
    check("launch: no run or probe directory after the probe", probed && leftover.length === 0,
      `${probed ? "probed" : "no probe.xml: the caps did not come from a probe"}${leftover.length ? `; left: ${leftover.join(" ")}` : ""}`);
  },

  async picker() {
    await ensurePage();
    await stopRun();
    const name = "pmb-smoke-" + path.basename(FLASH).replace(/[^\w.-]/g, "_");
    downloadFile(FLASH, name);
    await page.evaluate(() => window.__uiCtx.B.clearBin());
    await setSettings(page, { startup: "ONLINE", gsm: true });
    await page.locator(`${sel("own-fullflash")}:visible`).first().click({ timeout: 10000 });
    const picked = await pickInDocuments([name]);
    const ready = picked && await page.waitForFunction(() => window.__ui.mode === "own" && window.__ui.ready, null, { timeout: 60000 }).then(() => true, () => false);
    const dev = await page.evaluate(() => window.__ui.device ?? window.__uiCtx.B.s.device);
    check("picker: Own fullflash… through Android's picker", ready, picked ? `picked ${name}, detected ${dev}` : "the file was not found in the picker");
    if (!ready) return;
    const t0 = Date.now();
    await pressStart(page);
    check("picker: the picked image boots", await firstFrame(), `first frame ${((Date.now() - t0) / 1000).toFixed(1)} s after Start`);
  },

  async run() {
    await ensureRun();
    const caps = (await page.evaluate(() => window.pmbNative.caps())).caps;
    const ui = await page.evaluate(() => {
      const s = window.__uiCtx.B.s;
      return { mic: s.micSupported, sound: s.soundSupported,
        cardLive: s.cardLive, relay: !!s.relayAvail, netUnknown: s.netUnknown, gsm: !!window.__uiCtx.S.set.gsm,
        host: s.hostName, shell: s.shell, folder: window.__uiCtx.B.folderApi() };
    });
    const want = { mic: !!(caps & 0x8), sound: true, cardLive: !!(caps & 0x4), relay: false,
      netUnknown: ui.gsm && !(caps & 0x20), gsm: ui.gsm, host: "this device", shell: "android", folder: false };
    const off = Object.keys(want).filter((k) => ui[k] !== want[k]);
    check("run: the UI has what the qemu has, and nothing it lacks", off.length === 0,
      off.length ? off.map((k) => `${k}=${ui[k]} (want ${want[k]})`).join(", ")
        : `mic, sound, card refresh; no relay, no folder card; "${ui.host}", shell "${ui.shell}"`);
    check("run: the LCD shows a picture", await lcdLit());
    const v0 = await vclock();
    await sleep(2000);
    const v1 = await vclock();
    check("run: the guest clock runs", v1 > v0, `${((v1 - v0) / 1e9).toFixed(2)} guest s in 2 s`);
    const keys = await page.evaluate(async () => {
      const m = window.__emu;
      const v0 = m.vclock();
      for (const down of [1, 0, 1, 0]) m.sendKeyAfter(43, down, 100000);
      const t = performance.now();
      while (m.keysQueued() && performance.now() - t < 20000) await new Promise((r) => setTimeout(r, 5));
      return { queued: m.keysQueued(), spent: (m.keyLastAt() - v0) / 1e6 };
    });
    check("run: timed keys are taken, spaced in guest time", keys.queued === 0 && keys.spent >= 300, `last edge ${keys.spent.toFixed(0)} guest ms after sending`);
    check("run: the serial log is tapped", await page.evaluate(() => window.__ui.serialTap === true));
  },

  async keypad() {
    await ensureRun();
    const seq = () => page.evaluate(() => window.__emu.st.keySeqDone);
    // the keypad may sit behind the controls on a phone layout
    let at = await onScreen('#keypad button[data-key="end"]');
    if (!at) {
      const open = await onScreen(sel("open-controls"));
      if (open) { tapAt(open); await sleep(800); }
      at = await onScreen('#keypad button[data-key="end"]');
    }
    if (!at) return check("keypad: the page's keypad is on the screen", false, "no #keypad key found");
    const s0 = await seq();
    for (let i = 0; i < 2; i++) { tapAt(at); await sleep(700); }
    await until(async () => (await seq()) >= s0 + 4, 10000);
    const one = await onScreen('#keypad button[data-key="1"]');
    const h0 = await lcdHash();
    const s1 = await seq();
    tapAt(one);
    const changed = await until(async () => (await lcdHash()) !== h0, 15000);
    const s2 = await seq();
    check("keypad: taps on the page's keys reach the guest", s1 >= s0 + 4 && s2 >= s1 + 2 && changed,
      `${s1 - s0} key edges for 2 taps on End, ${s2 - s1} for 1; the LCD ${changed ? "changed" : "did not change"} after "1"`);
    tapAt(at);
    await sleep(1500);
    // typing: a physical keyboard's text goes out as multi-tap presses,
    // paced in guest time (site/app.js typedTaps)
    await page.evaluate(() => { window.__uiCtx.B.setTyping(true); document.activeElement?.blur?.(); });
    const s3 = await seq();
    // a, b and c are 1, 2 and 3 taps of key 2, each after the one before
    // has waited out the phone's multi-tap pause: 12 edges in all
    const tt = Date.now();
    sh("input text abc");
    await until(async () => (await seq()) - s3 >= 12, 30000);
    const s4 = await seq();
    check("keypad: typed text goes out as multi-tap presses", s4 - s3 === 12, `"abc" typed: ${s4 - s3} key edges in ${((Date.now() - tt) / 1000).toFixed(1)} s`);
    for (let i = 0; i < 3; i++) { tapAt(at); await sleep(800); }
  },

  async accessory() {
    await ensureRun();
    const acc = await page.evaluate(() => { const x = window.__uiCtx.B.accessory(); return x && { names: x.names, plugged: x.plugged }; });
    if (!acc?.names?.length) return check("accessory: the board has a connector", false, JSON.stringify(acc));
    const to = acc.names.find((n) => n !== acc.plugged);
    const c0 = await page.evaluate(() => window.__emu.st.cmdSeqDone);
    await page.evaluate((n) => window.__uiCtx.B.plug(n), to);
    const took = await until(async () => (await page.evaluate(() => window.__emu.st.cmdSeqDone)) > c0, 10000);
    check("accessory: plugging reaches qemu", took, `${acc.plugged} -> ${to} (of ${acc.names.join(", ")})`);
    await page.evaluate((n) => window.__uiCtx.B.plug(n), acc.plugged);
  },

  async gsm() {
    // a preset that registers on the cell (doc/web/gsm-network.md: the EL71 in 19 s)
    await ensurePage();
    await stopRun();
    await leaveStopped(page, 1000);
    await setSettings(page, { startup: "ONLINE", gsm: true, sim: "virtual" });
    await page.evaluate((id) => window.__uiCtx.B.selectPreset(id), CARD_PRESET);
    await page.waitForFunction((id) => window.__ui.mode === "preset" && window.__ui.preset === id && window.__ui.ready, CARD_PRESET, { timeout: 30000 });
    await pressStart(page);
    if (!(await firstFrame(600000))) return check(`gsm: ${CARD_PRESET} boots`, false);
    const caps = (await page.evaluate(() => window.pmbNative.caps())).caps;
    if (caps & 0x20) {
      const got = await until(() => page.evaluate(() => {
        const g = window.__ui.gprs;
        return g && ["registered", "attached", "online", "connecting"].includes(g.badge) ? g.badge : null;
      }), SECS * 1000, 1000);
      const badge = await page.evaluate(() => JSON.stringify(window.__ui.gprs ?? null));
      check("gsm: the phone registers on the cell", !!got, `${CARD_PRESET}: ${badge}, guest ${((await vclock()) / 1e9).toFixed(0)} s`);
    } else {
      // ui's qemu runs the cell but cannot report how the phone stands with it
      const unknown = await page.evaluate(() => window.__uiCtx.B.s.netUnknown);
      check("gsm: the UI drops the network state", unknown === true,
        `netUnknown=${unknown}; registration not visible without GSM_STATE (caps 0x${caps.toString(16)})`);
    }
    // slirp's DNS servers: the phone's, written per run (Host.runEnv)
    const resolv = runDirs().map((d) => runAs(`cat no_backup/${d}/resolv.conf`)).join(" ").replace(/\s+/g, " ").trim();
    check("gsm: the run's resolv.conf names the phone's DNS servers", /nameserver \S+/.test(resolv), resolv);
  },

  async crash() {
    await ensureRun();
    const q = qemuPid(), pid = appPid();
    // the renderer goes (as when the system takes it): the app makes a new
    // WebView, the old page's run ends with it
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.crash").catch(() => {});
    await disconnect();
    await sleep(5000);
    const qAfter = qemuPid(), dirs = runDirs();
    await connect();
    check("crash: the renderer gone, the app makes a new page and ends the run", appPid() === pid && !qAfter && dirs.length === 0
      && (await state()) === "idle", `app ${appPid() === pid ? "the same process" : "restarted"}, qemu ${q} ${qAfter ? "still there" : "gone"}, run dirs ${dirs.join(" ") || "none"}`);
  },

  async sound() {
    await ensureRun();
    await page.addInitScript(CATCH_WORKLET);
    await page.evaluate(CATCH_WORKLET);
    // a Restart, so the power-on jingle comes again, counted from its start
    await stopRun();
    await page.evaluate(() => window.__uiCtx.B.restart());
    await until(() => page.evaluate(() => !!window.__emu?.audioSink), 60000, 200);
    await countAudio();
    const again = await firstFrame();
    await page.waitForFunction(() => window.__emu.vclock() >= 9e9, null, { timeout: SECS * 1000 }).catch(() => {});
    const s = await sound();
    const st = await workletStats();
    check("sound: qemu's mix reaches the page", again && s.bytes > 0 && s.ends > 0,
      `${s.n} REC_AUDIO messages, ${(s.bytes / 176400).toFixed(2)} s of 44.1 kHz stereo, ${s.ends} END, by guest ${((await vclock()) / 1e9).toFixed(1)} s`);
    check("sound: the worklet plays it", st && st.ctx === "running" && st.write > 0 && st.read > 0,
      st ? `context ${st.ctx} at ${st.rate} Hz; ring written ${st.write}, read ${st.read} frames; ${st.under} underruns, ${st.gap} frames of gap` : "no worklet");
    if (st) {
      const fill = ((st.write - st.read) | 0) / (st.freq || 44100) * 1000;
      note(`latency: ring ${fill.toFixed(0)} ms (cushion ${st.primeMs} ms), base ${(st.base * 1000).toFixed(1)} ms, output ${st.out == null ? "?" : (st.out * 1000).toFixed(1)} ms`);
    }
    await page.evaluate(() => window.__uiCtx.B.setSound(false));
    await sleep(800);
    const off = await workletStats();
    await page.evaluate(() => window.__uiCtx.B.setSound(true));
    await sleep(800);
    const on = await workletStats();
    check("sound: the Sound switch is the page's (the worklet's active word)", off?.active === 0 && on?.active === 1
      && !(await page.evaluate(() => !!window.__emu.setMuted)), `off: active ${off?.active}, on: active ${on?.active}; qemu's MUTE not used`);
  },

  async pause() {
    await ensureRun();
    // Away and back, timed at 250 ms steps of qemu's CPU: when the pause
    // takes hold after Home, and when the run goes on after the app is back.
    // The guest clock may move only while qemu ran.
    const leave = async (keyevent) => {
      const q = qemuPid(), v0 = await vclock(), t0 = Date.now();
      sh(`input keyevent ${keyevent}`);
      let prev = qemuTicks(q), held = null, quiet = 0;
      for (let i = 0; i < 16 && held == null; i++) {
        await sleep(250);
        const t = qemuTicks(q);
        quiet = t - prev <= 1 ? quiet + 1 : 0;
        prev = t;
        if (quiet === 2) held = Date.now() - 500 - t0;
      }
      const k0 = qemuTicks(q);
      await sleep(4000);
      const away = qemuTicks(q) - k0;
      const tb = Date.now();
      sh(`am start -n ${PKG}/.MainActivity`);
      let back = null;
      for (let i = 0; i < 20 && back == null; i++) {
        await sleep(250);
        const t = qemuTicks(q);
        if (t - prev > 5) back = Date.now() - tb;
        prev = t;
      }
      await sleep(1500);
      const v1 = await vclock(), ran = ((held ?? 4000) + (Date.now() - tb - (back ?? 0))) / 1000;
      return { held, away, back, moved: (v1 - v0) / 1e9, ran, total: (Date.now() - t0) / 1000 };
    };
    const h = await leave("KEYCODE_HOME");
    const hGone = await runGone();
    check("pause: Home pauses qemu", h.held != null && h.held <= 2500 && h.away <= 20,
      `idle ${h.held ?? "never"} ms after the Home key; ${h.away} ticks (1/100 s) of qemu CPU in 4 s away`);
    check("pause: back, it runs on with no jump in the guest clock", !hGone && h.back != null && h.moved > 0 && h.moved <= h.ran + 0.5,
      `running again ${h.back} ms after am start; the guest moved ${h.moved.toFixed(2)} s over ${h.total.toFixed(1)} s, qemu ran ${h.ran.toFixed(1)} s of it${hGone}`);
    const r = await leave("KEYCODE_APP_SWITCH");
    const rGone = await runGone();
    check("pause: the recents switcher pauses it too, and it comes back", !rGone && r.held != null && r.away <= 20 && r.back != null && inFront(),
      `idle ${r.held ?? "never"} ms after; ${r.away} ticks in 4 s; back in ${r.back} ms; guest ${r.moved.toFixed(2)} s over ${r.total.toFixed(1)} s${rGone}`);

    // the user's Pause, from the controls
    const p = await pauseResume(page).catch((e) => ({ error: e.message }));
    check("pause: Pause holds the guest clock and drops keys; Resume runs it again",
      !p.error && p.held < 0.05 && !p.keySent && p.dimmed && /Paused \d/.test(p.barText) && p.ran > 0.5,
      p.error ?? `held ${p.held.toFixed(3)} guest s, then ${p.ran.toFixed(2)} after Resume; key sent ${p.keySent}; bar "${p.barText}"`);
    // paused by the user, then away and back: coming back leaves it paused
    const u = await (async () => {
      await clickControl(page, "pause");
      await page.waitForFunction(() => window.__uiCtx.B.s.paused, null, { timeout: 5000 });
      await toBase(page);
      sh("input keyevent KEYCODE_HOME");
      await sleep(3000);
      sh(`am start -n ${PKG}/.MainActivity`);
      await sleep(2500);
      const v0 = await vclock(), k0 = qemuTicks(qemuPid());
      await sleep(2000);
      const out = { paused: await page.evaluate(() => window.__uiCtx.B.s.paused), moved: ((await vclock()) - v0) / 1e9,
        ticks: qemuTicks(qemuPid()) - k0 };
      await clickControl(page, "pause");
      await page.waitForFunction(() => !window.__uiCtx.B.s.paused, null, { timeout: 5000 });
      await toBase(page);
      const v1 = await vclock();
      await sleep(1500);
      out.ran = ((await vclock()) - v1) / 1e9;
      return out;
    })().catch((e) => ({ error: e.message }));
    check("pause: paused by the user, Home and back leave it paused; Resume runs it",
      !u.error && u.paused && u.moved < 0.05 && u.ticks <= 10 && u.ran > 0.3,
      u.error ?? `back: paused ${u.paused}, guest ${u.moved.toFixed(3)} s and ${u.ticks} ticks of qemu CPU in 2 s; ${u.ran.toFixed(2)} s in 1.5 s after Resume`);

    // the power-on jingle, paused half way: the rest plays after, with no
    // backlog (the ring no fuller than its cushion) and an END
    await page.evaluate(CATCH_WORKLET);
    await stopRun();
    await page.evaluate(() => window.__uiCtx.B.restart());
    await until(() => page.evaluate(() => !!window.__emu?.audioSink), 60000, 200);
    await countAudio();
    const first = await until(() => page.evaluate(() => window.__snd.n >= 10 ? window.__snd.n : 0), SECS * 1000, 100);
    if (!first) return check("pause: the jingle, paused half way, plays on", false, `no sound came${await runGone()}`);
    sh("input keyevent KEYCODE_HOME");
    await sleep(4000);
    const mid = await sound();
    sh(`am start -n ${PKG}/.MainActivity`);
    await until(() => page.evaluate(() => window.__snd.ends > 0), 30000, 250);
    await sleep(500);
    const end = await sound(), gone = await runGone(), st = gone ? null : await workletStats();
    const fill = st ? (((st.write - st.read) | 0) / (st.freq || 44100)) * 1000 : null;
    check("pause: the jingle, paused half way, plays on", end.n > mid.n && end.ends > 0 && st && fill <= st.primeMs + 50,
      `${mid.n} REC_AUDIO messages before the pause, ${end.n - mid.n} after, ${end.ends} END; ` +
      (st ? `worklet ${st.ctx}, ring ${fill.toFixed(0)} ms after, ${st.under} underruns, ${st.gap} frames of gap` : `no worklet${gone}`));
  },

  async capture() {
    await ensureRun();
    // a recording over a boot (the jingle), saved through the dialog
    await stopRun();
    await page.evaluate(() => window.__uiCtx.B.restart());
    let t0, r = null;
    if (!(await firstFrame())) {
      check("capture: a recording with the guest's sound", false, `no first frame after Restart${await runGone()}`);
    } else {
      const rec = await page.evaluate(() => { window.__uiCtx.B.record(); return window.__uiCtx.B.s.recording; });
      // the jingle is over by guest 8 s, unless the run ended first
      const reached = await page.waitForFunction(() => !window.__emu || window.__emu.vclock() >= 8e9, null, { timeout: SECS * 1000 })
        .then(() => page.evaluate(() => !!window.__emu), () => false);
      const why = reached ? "" : (await runGone()) || "; guest 8 s not reached in time";
      t0 = Date.now();
      await page.evaluate(() => window.__uiCtx.B.record());
      r = await saveDialog(t0);
      if (rec && r?.path) {
        const local = pull(r.path);
        const p = local ? audioPeak(local) : {};
        check("capture: a recording with the guest's sound", reached && (p.skipped || (p.peak && p.peak !== "-inf" && Number(p.peak) > -70)),
          `${path.basename(r.path)}: ${r.size} bytes, ${p.dur ?? "?"}, audio peak ${p.peak ?? "none"} dB${why}`);
      } else check("capture: a recording with the guest's sound", false, (rec ? `save dialog: ${JSON.stringify(r)}` : "no recording started") + why);
    }

    t0 = Date.now();
    const dims = await page.evaluate(() => [window.__uiCtx.B.canvas.width, window.__uiCtx.B.canvas.height]);
    await page.evaluate(() => window.__uiCtx.B.screenshot());
    const shot = await saveDialog(t0);
    const png = shot?.path && pull(shot.path);
    const pd = png ? [fs.readFileSync(png).readUInt32BE(16), fs.readFileSync(png).readUInt32BE(20)] : null;
    check("capture: a screenshot", pd && pd[0] === dims[0] && pd[1] === dims[1], shot?.path ? `${path.basename(shot.path)}: ${pd?.join("x")} (LCD ${dims.join("x")})` : JSON.stringify(shot));

    t0 = Date.now();
    const flashSize = await page.evaluate(() => window.__uiCtx.B.flashSize());
    await page.evaluate(() => window.__uiCtx.B.saveFlash());
    const fl = await saveDialog(t0);
    check("capture: Export ▸ Flash", fl?.size === flashSize, fl?.path ? `${path.basename(fl.path)}: ${fl.size} of ${flashSize} bytes` : JSON.stringify(fl));

    const lines = await page.evaluate(() => window.__uiCtx.B.s.serialLines);
    t0 = Date.now();
    await page.evaluate(() => window.__uiCtx.B.serialDownload());
    let sl = null;
    if (lines > 0) {
      sl = await saveDialog(t0);
      check("capture: the serial log", sl?.path && sl.size > 0,
        sl?.path ? `${path.basename(sl.path)}: ${sl.size} bytes, ${lines} lines on the page` : JSON.stringify(sl));
    } else {
      // the S75 writes nothing on a healthy boot, and the page saves no empty log
      await sleep(4000);
      const asked = ui().some((x) => /^save$/i.test(x.text) && x.bounds);
      if (asked) sh("input keyevent KEYCODE_BACK");
      check("capture: the serial log", !asked,
        asked ? "a save dialog for an empty log" : "0 lines on the page, and no save offered for them");
    }
    const renamed = [r, shot, fl, sl].filter((x) => x?.path && !x.asOffered);
    check("capture: each saved under the name the page offered", renamed.length === 0,
      renamed.map((x) => `"${x.offered}" became "${path.basename(x.path)}"`).join("; "));

    // the page reloaded while the picker was up: the document the picker
    // makes is deleted, not left empty (the run ends with the page). A
    // screenshot, since the serial log may be empty and then has no picker
    t0 = Date.now();
    await page.evaluate(() => window.__uiCtx.B.screenshot());
    const left = await saveDialog(t0, async () => {
      await page.evaluate(() => location.reload()).catch(() => {});
      await sleep(1500);
    });
    await page.waitForFunction(() => window.__ui && window.__uiCtx?.S, null, { timeout: 30000 }).catch(() => {});
    check("capture: a save whose page reloaded under the picker leaves no file", left && !left.path,
      !left ? "no save dialog" : left.path ? `${path.basename(left.path)}: ${left.size} bytes left` : `none named "${left.offered}"`);
  },

  async mic() {
    await ensureRun();
    // ui's qemu (qemu-native/) has no mic: the run check saw the page offer none
    const caps = (await page.evaluate(() => window.pmbNative.caps())).caps;
    if (!(caps & 0x8)) return note(`mic: the qemu has no MIC (caps 0x${caps.toString(16)}): skipped`);
    sh(`pm revoke ${PKG} android.permission.RECORD_AUDIO`);
    await sleep(500);
    // the revoke can take the app's process: then it starts again
    if (!appPid()) { await relaunch(); await ensureRun(); }
    const ask = page.evaluate(() => window.__uiCtx.B.micStart());
    // Android 11+ stops asking once the app was denied twice (USER_FIXED),
    // and earlier runs' denials count: then it denies without a prompt, and
    // pm can grant, but no pm on 11 clears the flag
    const fixed = () => /RECORD_AUDIO: granted=false, flags=\[[^\]]*USER_FIXED/.test(sh(`dumpsys package ${PKG} | grep -m1 'RECORD_AUDIO: granted'`));
    const denied = await tapText(/^(deny|don.t allow)$/i, 15000) ?? (fixed() ? "nothing: Android denied it unasked, denied twice before" : null);
    const err = await ask;
    check("mic: denied at Android's prompt, the page says so", denied && err?.name === "NotAllowedError" && !(await page.evaluate(() => window.__uiCtx.B.s.micOn)),
      `tapped ${denied}, the page got ${JSON.stringify(err)}`);
    await page.evaluate(() => {
      const m = window.__emu, send = m.send.bind(m);
      window.__mic = 0;
      m.send = (buf) => { if (new Uint8Array(buf)[4] === 0x86) window.__mic++; send(buf); };
    });
    let ask2 = page.evaluate(() => window.__uiCtx.B.micStart());
    let allowed = await tapText(/^(while using the app|allow|only this time)$/i, 15000);
    let err2 = await ask2;
    if (!allowed && fixed()) {
      sh(`pm grant ${PKG} android.permission.RECORD_AUDIO`);
      await sleep(500);
      allowed = "pm grant (no prompt: denied twice before)";
      ask2 = page.evaluate(() => window.__uiCtx.B.micStart());
      err2 = await ask2;
    }
    await sleep(3000);
    const mic = await page.evaluate(() => ({ on: window.__uiCtx.B.s.micOn, sent: window.__mic }));
    check("mic: allowed, samples go to qemu", !err2 && mic.on && mic.sent > 0,
      `${allowed ? `tapped "${allowed}"` : "no prompt"}, ${err2 ? JSON.stringify(err2) : `${mic.sent} MIC messages in 3 s`}`);
    // away, the paused phone's page lets go of the mic and the speaker, and
    // Android leaves its call audio mode; back, both are on again
    // the call mode's owner (0: none, MODE_NORMAL)
    const audioMode = () => {
      const owner = Number(sh("dumpsys audio | grep -m1 mModeOwnerPid").match(/\d+/)?.[0] ?? -1);
      return owner === 0 ? "MODE_NORMAL" : owner === appPid() ? "the app's" : `pid ${owner}'s`;
    };
    const modeOn = audioMode();
    sh("input keyevent KEYCODE_HOME");
    await sleep(3000);
    const away = await page.evaluate(() => ({ on: window.__uiCtx.B.s.micOn, audio: window.__uiCtx.B.s.audioState, sent: window.__mic }));
    const modeAway = audioMode();
    await sleep(2000);
    const sentAway = (await page.evaluate(() => window.__mic)) - away.sent;
    sh(`am start -n ${PKG}/.MainActivity`);
    const backOn = await until(() => page.evaluate(() => window.__uiCtx.B.s.micOn), 8000, 250);
    const back = await page.evaluate(() => ({ audio: window.__uiCtx.B.s.audioState, sent: window.__mic }));
    await sleep(2000);
    const sentBack = (await page.evaluate(() => window.__mic)) - back.sent;
    check("mic: away, the mic and the page's sound stop, and Android's call mode with them; back, they resume",
      !away.on && away.audio === "suspended" && sentAway === 0 && modeAway === "MODE_NORMAL" && backOn && back.audio === "running" && sentBack > 0,
      `mode ${modeOn} -> ${modeAway} away; away: mic ${away.on ? "on" : "off"}, sound ${away.audio}, ${sentAway} MIC in 2 s; back: mic ${backOn ? "on" : "off"}, sound ${back.audio}, ${sentBack} MIC in 2 s`);
    await page.evaluate(() => window.__uiCtx.B.micStop());
  },

  async rotate() {
    await ensureRun();
    await page.evaluate(() => { window.__marker = 1; });
    const pid0 = qemuPid();
    sh("settings put system accelerometer_rotation 0");
    sh("settings put system user_rotation 1");
    await sleep(4000);
    const turned = await page.evaluate(() => ({ marker: window.__marker, w: innerWidth, h: innerHeight, state: window.__ui.state }));
    sh(`settings put system user_rotation ${settingsBefore.rot}`);
    sh(`settings put system accelerometer_rotation ${settingsBefore.accel}`);
    await sleep(3000);
    check("rotate: landscape keeps the page and the run", turned.marker === 1 && turned.state === "running" && turned.w > turned.h && qemuPid() === pid0,
      `${turned.w}x${turned.h}, ${turned.state}, qemu ${qemuPid() === pid0 ? "the same" : "changed"}`);
  },

  async fullscreen() {
    await ensureRun();
    let at = await onScreen('button[aria-label="Fullscreen"]');
    if (!at) {
      const open = await onScreen(sel("open-controls"));
      if (open) { tapAt(open); await sleep(800); }
      at = await onScreen('button[aria-label="Fullscreen"]');
    }
    if (!at) return check("fullscreen: the page offers Fullscreen", false, "no Fullscreen button on the screen");
    const h0 = await page.evaluate(() => innerHeight);
    tapAt(at);
    const on = await until(() => page.evaluate(() => !!document.fullscreenElement), 5000);
    await sleep(1000);
    const statusShown = /statusBars.*visible=true|mStatusBar.*isVisible=true/.test(sh("dumpsys window | grep -m3 -iE 'InsetsSource type=ITYPE_STATUS_BAR|statusBars'"));
    const full = await page.evaluate(() => ({ h: innerHeight, screen: screen.height }));
    sh("input keyevent KEYCODE_BACK");
    const off = await until(() => page.evaluate(() => !document.fullscreenElement), 5000);
    await sleep(1000);
    check("fullscreen: the page's Fullscreen, then Back leaves it", on && off && full.h > h0 && inFront() && (await state()) === "running",
      `height ${h0} -> ${full.h} px (screen ${full.screen})${statusShown ? ", status bar still listed" : ""}; Back ${off ? "left it" : "did not leave it"}`);
  },

  async back() {
    await ensureRun();
    const backs = [];
    for (let i = 0; i < 5 && inFront(); i++) {
      sh("input keyevent KEYCODE_BACK");
      await sleep(1500);
      backs.push(inFront() ? await state().catch(() => "?") : "app left");
    }
    const kept = qemuPid();
    startApp();
    await sleep(2000);
    const after = await state().catch(() => "?");
    check("back: the page's history, then away with the run kept", backs.at(-1) === "app left" && !!kept && after === "running",
      `${backs.join(" → ")}; back again: ${after}`);
  },

  // The activity takes the configuration changes itself (AndroidManifest's
  // configChanges): a recreated activity would end the run. The owner's
  // font scale is put back whatever happens.
  async settings() {
    await ensureRun();
    const q = qemuPid(), app = appPid();
    const scale = sh("settings get system font_scale").trim();
    const other = Number(scale || 1) === 1.15 ? "1.0" : "1.15";
    let away, back;
    sh("input keyevent KEYCODE_HOME");
    await sleep(1500);
    try {
      // changed while away, and still changed when the app comes back
      sh(`settings put system font_scale ${other}`);
      await sleep(2000);
      sh(`am start -n ${PKG}/.MainActivity`);
      await sleep(2500);
      away = await state().catch((e) => `no page: ${e.message.split("\n")[0]}`);
    } finally {
      sh(scale && scale !== "null" ? `settings put system font_scale ${scale}` : "settings delete system font_scale");
    }
    // and back to the owner's with the app in front
    await sleep(2500);
    back = await state().catch((e) => `no page: ${e.message.split("\n")[0]}`);
    check("settings: a font size change away keeps the run and its page", qemuPid() === q && appPid() === app && away === "running" && back === "running",
      `font_scale ${scale || "unset"} -> ${other} -> ${sh("settings get system font_scale").trim()}; qemu ${q} -> ${qemuPid() || "gone"}, app ${app} -> ${appPid() || "gone"}; the page: ${away}, then ${back}`);
  },

  // An overlay on "android" (a theme's accent colour) changes every app's
  // assets: without configChanges' assetsPaths the activity is recreated and
  // the run ends. Opt-in: it switches the owner's theme, and switches it back
  // whatever happens.
  async overlay() {
    const dump = sh("cmd overlay dump");
    const ovs = dump.split(/\n(?=\S)/).map((b) => ({
      pkg: b.match(/mPackageName\.*: (\S+)/)?.[1], target: b.match(/mTargetPackageName\.*: (\S+)/)?.[1],
      cat: b.match(/mCategory\.*: (\S+)/)?.[1], on: /mIsEnabled\.*: true/.test(b), mutable: /mIsMutable\.*: true/.test(b),
    })).filter((o) => o.pkg && o.target === "android" && o.mutable && o.cat && o.cat !== "null");
    const cats = Map.groupBy(ovs, (o) => o.cat);
    const [cat, list] = [...cats].find(([, l]) => l.length >= 2) ?? [];
    if (!cat) return note(`overlay: not run, no switchable overlay on android (${ovs.length} with a category)`);
    const was = list.find((o) => o.on)?.pkg ?? null;
    const other = list.find((o) => !o.on).pkg;
    await ensureRun();
    const q = qemuPid(), app = appPid();
    let away, back;
    sh("input keyevent KEYCODE_HOME");
    await sleep(1500);
    try {
      sh(`cmd overlay enable-exclusive --category ${other}`);
      await sleep(2500);
      sh(`am start -n ${PKG}/.MainActivity`);
      await sleep(2500);
      away = await state().catch((e) => `no page: ${e.message.split("\n")[0]}`);
    } finally {
      sh(was ? `cmd overlay enable-exclusive --category ${was}` : `cmd overlay disable ${other}`);
    }
    await sleep(2500);
    back = await state().catch((e) => `no page: ${e.message.split("\n")[0]}`);
    check("overlay: a theme overlay switched away keeps the run and its page", qemuPid() === q && appPid() === app && away === "running" && back === "running",
      `${cat}: ${was ?? "none"} -> ${other} -> ${was ?? "none"}; qemu ${q} -> ${qemuPid() || "gone"}, app ${app} -> ${appPid() || "gone"}; the page: ${away}, then ${back}`);
  },

  // Host.kt follows the default network: a run's resolv.conf is rewritten
  // when its servers change. Wi-Fi goes off for the start and comes back on
  // whatever happens.
  async dns() {
    const resolv = () => runDirs().map((d) => runAs(`cat no_backup/${d}/resolv.conf`)).join(" ").replace(/\s+/g, " ").trim();
    let before = null, after = null;
    sh("svc wifi disable");
    try {
      await sleep(4000);
      // a new app process: one that ran keeps the last servers it saw
      await relaunch();
      await ensureRun();
      before = resolv();
    } finally {
      sh("svc wifi enable");
    }
    for (let i = 0; i < 60 && !/nameserver/.test(after ?? ""); i++) {
      await sleep(500);
      after = resolv();
    }
    check("dns: no network at Start, then the network's servers in the run's resolv.conf", before === "" && /nameserver \S+/.test(after ?? ""),
      `at Start: "${before}"; after Wi-Fi came back: "${after}"`);
    await stopRun();
  },

  async trim() {
    await ensureRun();
    const pid = appPid(), q = qemuPid();
    sh(`am send-trim-memory ${PKG} RUNNING_CRITICAL`);
    await sleep(2000);
    const front = appPid() === pid && qemuPid() === q && (await state()) === "running";
    home();
    await sleep(2000);
    sh(`am send-trim-memory ${PKG} COMPLETE`);
    await sleep(2000);
    startApp();
    await sleep(2000);
    const v0 = await vclock();
    await sleep(2000);
    const behind = appPid() === pid && qemuPid() === q && (await vclock()) > v0;
    check("trim: RUNNING_CRITICAL in front, COMPLETE behind, the run goes on", front && behind,
      `in front: ${front ? "running" : "lost"}; behind: ${behind ? "running after" : "lost"}`);
  },

  async reload() {
    await ensureRun();
    await page.reload();
    await sleep(5000);
    const q = qemuPid(), dirs = runDirs();
    check("reload: the run ends with its page", !q && dirs.length === 0, `qemu ${q || "gone"}, run dirs ${dirs.join(" ") || "none"}`);
    await page.waitForFunction(() => window.__ui && window.__uiCtx?.S, null, { timeout: 30000 });
  },

  async killed() {
    await ensureRun();
    home();
    await sleep(2000);
    sh(`am kill ${PKG}`);
    await sleep(2000);
    const app = appPid(), q = qemuPid(), dirs = runDirs();
    await disconnect();
    startApp();
    await sleep(4000);
    await connect();
    const after = runDirs();
    check("killed: the system's kill in the background takes qemu along; the next start tidies",
      !app && !q && after.length === 0 && (await state()) === "idle",
      `app ${app || "gone"}, qemu ${q || "gone"}, left: ${dirs.join(" ") || "none"}; after the next start: ${after.join(" ") || "none"}`);
  },

  async forcestop() {
    await ensureRun();
    await disconnect();
    sh(`am force-stop ${PKG}`);
    await sleep(2000);
    const q = qemuPid(), stale = runDirs();
    startApp();
    await sleep(4000);
    await connect();
    const after = runDirs();
    check("forcestop: no qemu outlives the app; the next start removes its run", !q && after.length === 0,
      `qemu after the stop: ${q || "none"}; left behind: ${stale.join(" ") || "none"}; after the next start: ${after.join(" ") || "none"}`);
  },

  async preset() {
    await ensurePage();
    await stopRun();
    const entry = await page.evaluate((id) => window.__uiCtx.B.presets.find((p) => p.id === id), PRESET);
    if (!entry) return check(`preset: ${PRESET} in the list`, false);
    const del = () => page.evaluate((id) => window.__uiCtx.B.deletePreset(window.__uiCtx.B.presets.find((p) => p.id === id)), PRESET);
    const cache = () => page.evaluate((id) => window.__uiCtx.B.presetCacheState(window.__uiCtx.B.presets.find((p) => p.id === id)), PRESET);
    const select = async () => {
      await leaveStopped(page, 1000);
      await page.evaluate((id) => window.__uiCtx.B.selectPreset(id), PRESET);
      await page.waitForFunction((id) => window.__ui.mode === "preset" && window.__ui.preset === id && window.__ui.ready, PRESET, { timeout: 30000 });
    };
    // Start, sampling the run and the Please wait box until a first frame
    // (or idle): [{ t, state, emu, loaded, box }]
    const sampleStart = async (stopAt = null) => {
      const samples = [];
      const t0 = Date.now();
      await pressStart(page);
      for (const end = Date.now() + 600000; Date.now() < end;) {
        const s = await page.evaluate(() => {
          const s = window.__uiCtx.B.s, box = document.querySelector(".pwbox");
          return { state: window.__ui.state, emu: s.emuState, step: window.__ui.progress?.msg, loaded: s.dlLoaded, total: s.dlTotal,
            box: box ? box.innerText.replace(/\s+/g, " ").slice(0, 100) : "", frame: s.firstFrameV != null };
        });
        samples.push({ t: Date.now() - t0, ...s });
        if (stopAt && stopAt(s)) break;
        if (s.frame || (s.state === "idle" && Date.now() - t0 > 3000)) break;
        await sleep(250);
      }
      return samples;
    };
    await select();
    await del();
    const r0 = repoRequests.length;
    const cancelAt = await sampleStart((s) => s.emu === "downloading" && s.loaded > 1 << 20);
    await pressStop(page);
    const idle = await page.waitForFunction(() => window.__ui.state === "idle", null, { timeout: 30000 }).then(() => true, () => false);
    await sleep(1500);
    const afterCancel = await cache();
    const last = cancelAt.at(-1);
    check("preset: Cancel mid-download", idle && !afterCancel.complete && !qemuPid(),
      `cancelled at ${(last.loaded / 1048576).toFixed(1)} of ${(last.total / 1048576).toFixed(0)} MiB, ${(last.t / 1000).toFixed(1)} s; nothing cached, no qemu`);

    await select();
    const s1 = await sampleStart();
    const dl = s1.filter((s) => s.emu === "downloading");
    // the box's own words: "Downloading <name> <x> of <n> MiB", x moving
    const drawn = dl.filter((s) => /Downloading \S+ [\d.]+ of \d+ MiB/.test(s.box));
    const moving = new Set(drawn.map((s) => /([\d.]+) of \d+ MiB/.exec(s.box)[1])).size;
    const booted = s1.at(-1).frame;
    const t = (s) => (s ? (s.t / 1000).toFixed(1) : "?");
    // "emu/step" and the time it was first seen, in order
    const phases = (l) => l.filter((x, i) => i === 0 || `${x.emu}/${x.step}` !== `${l[i - 1].emu}/${l[i - 1].step}`)
      .map((x) => `${t(x)} ${x.emu}/${x.step}`).join(", ");
    check("preset: a first Start downloads it with the progress drawn", booted && repoRequests.length > r0 && drawn.length > 0 && moving >= 2,
      `${dl.length ? `downloading ${t(dl[0])}-${t(dl.at(-1))} s, last drawn "${/Downloading .*? MiB/.exec(drawn.at(-1)?.box ?? "")?.[0] ?? "nothing"}"` : `never "downloading": ${s1.map((s) => `${t(s)} ${s.emu}`).filter((x, i, l) => l.indexOf(x) === i).slice(0, 6).join(", ")}`}`
      + `; ${moving} progress steps drawn; first frame ${t(s1.at(-1))} s`);
    note(`first Start: ${phases(s1)}`);
    const cached = await cache();
    check("preset: the Cache API keeps it", cached.complete && cached.totalSize === entry.size, JSON.stringify(cached));
    await stopRun();

    // the cache is on disk: a new app process boots from it alone
    await relaunch();
    await select();
    const r1 = repoRequests.length;
    const s2 = await sampleStart();
    check("preset: a second Start, in a new app process, from the cache", s2.at(-1).frame && repoRequests.length === r1
      && !s2.some((s) => s.emu === "downloading"), `${repoRequests.length - r1} repo requests, first frame ${t(s2.at(-1))} s; ${phases(s2)}`);
    await stopRun();
  },

  async exit() {
    await ensurePage();
    if (!fs.existsSync(EXIT_FLASH)) return check("exit: the crashing image", false, `${EXIT_FLASH} missing`);
    // as tools/checks/exitcheck.mjs: on the S65's board, with the Siemens keys run
    // as they are (the page's default recalculation repairs this image)
    const picked = await pickOwn([EXIT_FLASH], { startup: "ONLINE" });
    if (picked) {
      await page.evaluate(() => window.__uiCtx.B.setDevice("siemens-s65"));
      await page.waitForFunction(() => window.__ui.ready && window.__ui.device === "siemens-s65", null, { timeout: 30000 });
      await page.evaluate(() => { const B = window.__uiCtx.B; if (B.s.siemensKeys) B.setSiemensMode("as-is"); });
      await pressStart(page);
    }
    const t0 = Date.now();
    const got = picked && await page.waitForFunction(() => window.__ui.exit, null, { timeout: SECS * 1000 }).then(() => true, () => false);
    const rep = await page.evaluate(() => {
      const r = window.__ui.exit;
      return r && { type: r.type, code: r.code, fields: Object.keys(r.fields ?? {}).length, shown: /EXIT/.test(document.body.innerText) };
    });
    check("exit: a Firmware EXIT gets its report", got && rep?.shown,
      rep ? `${rep.type} ${rep.code}, ${rep.fields} fields, on the screen ${((Date.now() - t0) / 1000).toFixed(0)} s after Start` : `none in ${SECS} s${picked ? "" : " (not picked)"}`);
    await stopRun();
  },

  async card() {
    await ensurePage();
    // the card's state and writes come from the card assist, which ui's qemu lacks
    const caps = (await page.evaluate(() => window.pmbNative.caps())).caps;
    if (!(caps & 0x4)) return note(`card: the qemu has no CARD (caps 0x${caps.toString(16)}): skipped`);
    await stopRun();
    // a FAT16 image made here, of --card-mib (16 MiB): a large one goes back
    // to the page at the run's end in pieces the app holds two of at a time
    const img = path.join(scratch, "pmb-smoke-card.img");
    const mk = spawnSync("mkfs.fat", ["-C", "-F", "16", "-n", "SMOKE", img, String(CARD_MIB * 1024)], { encoding: "utf8" });
    if (mk.status !== 0) return check("card: an image to insert", false, `mkfs.fat: ${(mk.stderr || mk.error?.message || "").trim()}`);
    const there = appFile(img);
    await page.evaluate((id) => window.__uiCtx.B.selectPreset(id), CARD_PRESET);
    await page.waitForFunction((id) => window.__ui.mode === "preset" && window.__ui.preset === id && window.__ui.ready, CARD_PRESET, { timeout: 30000 });
    const slot = await page.evaluate(() => window.__uiCtx.B.boardHasSdSlot(window.__uiCtx.B.s.currentDevice));
    // the card's file input, as the UI's Memory card row opens it
    const took = await page.evaluate(async () => {
      const B = window.__uiCtx.B;
      return typeof B.pickCardImage === "function";
    });
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      if (document.querySelector("#smoke-card")) return;
      const el = document.createElement("input");
      el.type = "file"; el.id = "smoke-card"; el.hidden = true;
      el.addEventListener("change", () => window.__uiCtx.B.pickCardImage(el.files[0]).then(() => { window.__cardPicked = true; }, (e) => { window.__cardPicked = String(e); }));
      document.body.appendChild(el);
    });
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#smoke-card" });
    await cdp.send("DOM.setFileInputFiles", { nodeId, files: [there] });
    await cdp.detach();
    const picked = await until(() => page.evaluate(() => window.__cardPicked ?? null), 30000);
    const name = await page.evaluate(() => window.__uiCtx.B.s.cardImage);
    const pid = appPid();
    await pressStart(page);
    const booted = await firstFrame();
    // the phone mounts it some seconds into its boot
    const states = new Set();
    // qemu's card state: 0 in (| 0x10 while the firmware's card timer runs),
    // 1 out, 2 going out, 3 reading, 4 not seen; writes: the phone's own
    const NAMES = ["in", "out", "going out", "reading", "not seen"];
    const t0 = Date.now();
    const inState = await until(async () => {
      const c = await page.evaluate(() => ({ q: window.__emu?.st.cardState, writes: window.__emu?.st.cardWrites }));
      states.add(c.q < 0 ? "none" : NAMES[c.q & 0xf] ?? c.q);
      return (c.q & 0xf) === 0 && c.q >= 0 && c.writes > 0 ? c : null;
    }, SECS * 1000, 1000);
    check("card: an image on a board with a slot, mounted and written by the phone", slot && took && picked === true && booted && !!inState,
      `${CARD_PRESET} ${slot ? "has" : "lacks"} a slot; ${name ? `${name.name} ${name.size} bytes` : "not picked: " + picked}; `
      + `card ${[...states].join(" → ")}${inState ? `, ${inState.writes} writes by ${((Date.now() - t0) / 1000).toFixed(0)} s after the first frame` : ""}`);
    const stopped = await stopRun();
    const back = await page.evaluate(() => window.__uiCtx.B.s.cardImage);
    check("card: back in the page after the run, the app still the same process",
      stopped && appPid() === pid && back?.size === CARD_MIB << 20,
      `${back ? `${back.size} bytes back` : "no card"}; app pid ${pid} -> ${appPid() || "gone"}`);
    await page.evaluate(() => window.__uiCtx.B.cardNone());
  },

  // tools/checks/gprscheck.mjs's x75 walk on the S75v40: the WAP browser moved off
  // the operator's proxy, then Internet > Enter URL with 10.0.2.2:<port>,
  // which slirp sends to the phone's own loopback, where adb reverse brings
  // it to a page served here. Keys go out spaced in guest time; the idle
  // screen and the "Go online?" question are told by gprscheck's pictures.
  async gprs() {
    await ensurePage();
    await stopRun();
    const { startHostPage } = await import("../lib/gprs-host.mjs");
    const { adbServer } = await import("../lib/adb.mjs");
    const { PNG } = await import("pngjs");
    const ref = (name, y0, y1, x0, x1) => [PNG.sync.read(fs.readFileSync(path.join(TOOLS, "test_targets", name))), y0, y1, x0, x1];
    const IDLE = ref("s75v40_gsm_idle.png", 42, 62, 0, 132), PROMPT = ref("s75v40_gprs_prompt.png", 156, 176, 0, 132);
    // % of the region's pixels with a channel off by > 48 (gprscheck's off())
    const off = async ([want, y0, y1, x0, x1]) => {
      const live = await page.evaluate(() => {
        const c = document.getElementById("lcd");
        return { w: c.width, h: c.height, d: Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data) };
      });
      if (live.w !== want.width || live.h !== want.height) return 100;
      let diff = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++, n++) {
        const i = (y * live.w + x) * 4;
        if ([0, 1, 2].some((c) => Math.abs(live.d[i + c] - want.data[i + c]) > 48)) diff++;
      }
      return (100 * diff) / n;
    };
    // the page is served where the adb server can reach it: here, or this
    // machine's address on the server's network
    const ip = adbServer().host === "127.0.0.1" ? "127.0.0.1"
      : Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
    const host = await startHostPage({ host: ip, padding: 8192 });
    const rev = await A.open(`reverse:forward:tcp:${host.port};tcp:${ip}:${host.port}`).catch((e) => e);
    if (rev instanceof Error) { await host.close(); return check("gprs: adb reverse", false, rev.message); }
    rev.destroy();
    const CODE = { kp_enter: 96, f1: 59, f2: 60, up: 103, down: 108, right: 106, kp_divide: 98,
      0: 11, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10 };
    // [key, hold ms, gap ms after]: the edges spaced in guest time, then the queue waited out
    const press = async (list) => {
      await page.evaluate(([l, C]) => {
        const m = window.__emu;
        let gap = 0;
        for (const [k, hold, after] of l) {
          m.sendKeyAfter(C[k], 1, 1000 * gap);
          m.sendKeyAfter(C[k], 0, 1000 * hold);
          gap = after;
        }
      }, [list.map((k) => [k].flat()).map(([k, hold = 100, gap = 1800]) => [k, hold, gap]), CODE]);
      await until(() => page.evaluate(() => window.__emu.keysQueued() === 0), 600000, 500);
      const last = [list.at(-1)].flat();
      await page.waitForFunction((ms) => window.__emu.vclock() - window.__emu.keyLastAt() >= ms * 1e6, last[2] ?? 1800, { timeout: 120000 }).catch(() => {});
    };
    const t0 = Date.now();
    try {
      await leaveStopped(page, 1000);
      await setSettings(page, { startup: "ONLINE", gsm: true, sim: "virtual" });
      await page.evaluate(() => window.__uiCtx.B.selectPreset("s75v40lg1"));
      await page.waitForFunction(() => window.__ui.mode === "preset" && window.__ui.preset === "s75v40lg1" && window.__ui.ready, null, { timeout: 30000 });
      await pressStart(page);
      if (!(await firstFrame(600000))) return check("gprs: the S75v40 boots", false);
      const idle = await until(async () => (await off(IDLE)) <= 2, SECS * 1000, 1000);
      if (!idle) return check("gprs: the S75v40 registers (its idle screen)", false, await page.evaluate(() => JSON.stringify(window.__ui.gprs)));
      note(`gprs: registered ${((Date.now() - t0) / 1000).toFixed(0)} s after Start`);
      await press(["kp_enter", "kp_divide", "6", "up", "up", "kp_enter", "f1", "kp_enter", "right", "f1",
        "f1", "kp_enter", "down", "kp_enter", "f1", "down", "down", "kp_enter", "down", "down", "down", "down", "down", "kp_enter",
        "f1", "kp_enter", "f1", "down", ["kp_enter", 100, 4000], "f2", "f2", "f2", "f2", "f2", "3", "2"]);
      // a long press types a digit; "0" is ". / :" in that order, a short
      // press staying open for the next "0" for about 2 s
      const typed = [];
      for (const c of `10.0.2.2:${host.port}`) {
        if (/\d/.test(c)) typed.push([c, 1200, 600]);
        else {
          const n = { ".": 1, "/": 2, ":": 3 }[c];
          for (let i = 1; i < n; i++) typed.push(["0", 100, 150]);
          typed.push(["0", 100, 3000]);
        }
      }
      await press(typed);
      await press(["kp_enter", "kp_enter"]);
      let request = null, answered = false;
      for (const end = Date.now() + 120000; Date.now() < end && !request;) {
        request = host.requests.find((q) => q.method === "GET" && /UP\.Browser/.test(q.headers["user-agent"] ?? ""));
        if (!request && !answered && (await off(PROMPT)) <= 2) { await press(["f1"]); answered = true; }
        if (!request) await sleep(1000);
      }
      check("gprs: the guest's browser fetches a page here through slirp and adb reverse", !!request,
        request ? `GET ${request.url} from ${request.headers["user-agent"]}, ${((Date.now() - t0) / 1000).toFixed(0)} s after Start${answered ? ", Go online answered" : ""}`
          : `no request; ${answered ? "Go online answered" : "no Go online question seen"}; ${await page.evaluate(() => JSON.stringify(window.__ui.gprs))}`);
    } finally {
      await A.open(`reverse:killforward:tcp:${host.port}`).then((x) => x.destroy(), () => {});
      await host.close();
      await stopRun();
    }
  },

  async lg() {
    await ensurePage();
    await stopRun();
    if (!fs.existsSync(LG) || !fs.existsSync(LG + ".cfi-efa")) return check("lg: the LG image and its .cfi-efa", false, `${LG}(.cfi-efa) missing`);
    const bin = "pmb-smoke-" + path.basename(LG), efa = bin + ".cfi-efa";
    downloadFile(LG, bin);
    downloadFile(LG + ".cfi-efa", efa);
    await page.evaluate(() => window.__uiCtx.B.clearBin());
    await page.locator(`${sel("own-fullflash")}:visible`).first().click({ timeout: 10000 });
    const picked = await pickInDocuments([bin, efa]);
    const ready = picked && await page.waitForFunction(() => window.__ui.mode === "own" && window.__ui.ready, null, { timeout: 120000 }).then(() => true, () => false);
    const s = await page.evaluate(() => ({ dev: window.__uiCtx.B.s.device, efa: window.__uiCtx.B.s.ownEfa?.name ?? null }));
    check("lg: the .bin and its .cfi-efa through the picker", ready && !!s.efa && /^lg-/.test(s.dev ?? ""), `picked ${picked ? "both" : "not both"}; ${s.dev}, efa ${s.efa}`);
    if (!ready) return;
    await pressStart(page);
    const booted = await firstFrame();
    check("lg: it boots to a lit LCD", booted && await lcdLit());
    await stopRun();
  },

  async boards() {
    await ensurePage();
    for (const id of BOARDS) {
      await stopRun();
      await leaveStopped(page, 1000);
      const ok = await page.evaluate((id) => { const B = window.__uiCtx.B; if (!B.presets.some((p) => p.id === id)) return false; B.selectPreset(id); return true; }, id);
      if (!ok) { check(`boards: ${id}`, false, "no such preset"); continue; }
      await page.waitForFunction((id) => window.__ui.mode === "preset" && window.__ui.preset === id && window.__ui.ready, id, { timeout: 30000 });
      const t0 = Date.now();
      await pressStart(page);
      const cached = await page.evaluate(async (id) => {
        const B = window.__uiCtx.B;
        return (await B.presetCacheState(B.presets.find((p) => p.id === id))).complete;
      }, id).catch(() => null);
      const booted = await firstFrame(600000);
      const tFrame = (Date.now() - t0) / 1000;
      const lit = booted && await lcdLit();
      const tLit = (Date.now() - t0) / 1000;
      const v0 = booted ? await vclock() : 0;
      await sleep(3000);
      const v1 = booted ? await vclock() : 0;
      check(`boards: ${id}`, booted && lit && v1 > v0,
        `${await page.evaluate(() => window.__uiCtx.B.s.ranDevice)}${cached ? "" : " (downloaded)"}: first frame ${tFrame.toFixed(1)} s after Start, `
        + `LCD lit ${tLit.toFixed(1)} s, ${((v1 - v0) / 3e9).toFixed(2)}x over 3 s`);
    }
    await stopRun();
  },

  async release() {
    if (debuggable()) note("a debuggable build: the release checks run on it as on a release");
    sh(`am force-stop ${PKG}`);
    const out = startApp();
    await sleep(3000);
    const pid = appPid();
    check("release: the app starts and stays", !!pid && inFront(), `${/TotalTime: \d+/.exec(out)?.[0] ?? out.split("\n").pop()}`);
    // the page's Start for the preset it shows, by its text
    const start = await until(() => ui().find((n) => /^start$/i.test(n.text) && n.enabled && n.bounds), 20000, 1000);
    if (!start) return check("release: Start on the page, by a tap", false, "no Start in the page's accessibility tree");
    const label = ui().filter((n) => n.text && n.bounds && n.bounds[1] < start.bounds[1]).map((n) => n.text).slice(-4).join(" | ");
    tap(start);
    await sleep(1500);
    const confirm = ui().find((n) => /^start$/i.test(n.text) && n.enabled && n.bounds && n !== start);
    if (confirm) tap(confirm);
    const q = await until(qemuPid, 120000, 1000);
    // the page's sound: an AudioTrack of the app's uid playing during the boot
    const uid = /userId=(\d+)/.exec(sh(`dumpsys package ${PKG} | grep -m1 userId=`))?.[1];
    const playing = await until(() => sh("dumpsys audio").split("\n")
      .find((l) => /AudioPlaybackConfiguration/.test(l) && l.includes(`u/pid:${uid}/`) && /state:started/.test(l)), 20000, 1000);
    await sleep(5000);
    const k0 = qemuTicks(q);
    await sleep(3000);
    const k1 = qemuTicks(q);
    // an idle guest still takes 10-35 ticks in 3 s, a paused one 0-1
    check("release: Start runs qemu", !!q && k1 - k0 > 10, `${label}; qemu ${q || "none"}, ${k1 - k0} ticks in 3 s`);
    check("release: the page's sound plays (a player of the app's uid, started)", !!playing, (playing ?? `none for uid ${uid}`).trim().slice(0, 160));
    home();
    await sleep(2500);
    const p0 = qemuTicks(q);
    await sleep(4000);
    const p1 = qemuTicks(q);
    startApp();
    await sleep(3000);
    const b0 = qemuTicks(q);
    await sleep(3000);
    const b1 = qemuTicks(q);
    check("release: Home pauses it, back it runs", p1 - p0 <= 5 && b1 - b0 > 10, `${p1 - p0} ticks in 4 s away, ${b1 - b0} in 3 s back`);
    sh(`am force-stop ${PKG}`);
    await sleep(2000);
    check("release: a force-stop leaves no qemu", !qemuPid());
  },
};

async function ensurePage() {
  if (!page) {
    if (!appPid()) startApp();
    await connect();
  }
}

// the document picker (ACTION_OPEN_DOCUMENT): Downloads, then the files by
// their names, several by a long press on the first
async function pickInDocuments(files) {
  const found = async (name) => until(() => {
    const n = ui();
    const f = n.find((x) => x.text === name && x.bounds);
    if (f) return f;
    const dl = n.find((x) => /^downloads?$/i.test(x.text) && x.bounds && !x.selected);
    const roots = n.find((x) => /show roots/i.test(x.desc) && x.bounds);
    if (dl) tap(dl);
    else if (roots) tap(roots);
    return null;
  }, 40000, 1500);
  const first = await found(files[0]);
  if (!first) return false;
  if (files.length === 1) { tap(first); return true; }
  longPress(first);
  await sleep(1000);
  for (const f of files.slice(1)) {
    const n = await found(f);
    if (!n) return false;
    tap(n);
    await sleep(700);
  }
  return !!(await tapText(/^(select|open)$/i, 10000));
}

const t0 = Date.now();
console.log(`${model} (${SERIAL}), Android SDK ${sdk}, battery ${battery()} %`);
try {
  for (const [n] of CHECKS) {
    if (!wanted(n)) continue;
    if (n !== "install" && n !== "release" && n !== "launch" && !debuggable()) {
      check(n, false, "the app is not debuggable: --only release, or a debug build");
      continue;
    }
    const ts = Date.now();
    curStep = n;
    try {
      await steps[n]();
      await dumpStopped(n);
    } catch (e) {
      // where the page was: its state, and what covers its middle (a click
      // that timed out)
      const at = await page?.evaluate(() => {
        const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        const text = document.body.innerText.replace(/\s+/g, " ").slice(0, 300);
        return `state ${window.__ui?.state}, mode ${window.__ui?.mode}, on top ${top?.tagName}#${top?.id}.${top?.className}; "${text}"`;
      }).catch(() => "no page");
      check(`${n}: no unexpected error`, false, `${String(e?.message ?? e).split("\n")[0]} (${at})`);
      await dumpStopped(n);
      // a check that broke leaves the next one a fresh app
      await disconnect();
      sh(`am force-stop ${PKG}`);
    }
    note(`${n}: ${((Date.now() - ts) / 1000).toFixed(0)} s, battery ${battery()} %`);
  }
  if (page) {
    check("the page fetched no wasm engine", wasmFetches.length === 0, wasmFetches.join(" "));
    check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
  }
} finally {
  // the phone as it was, not emulating
  if (page) await stopRun().catch(() => {});
  await disconnect();
  sh(`am force-stop ${PKG}`);
  if (sh("settings get system user_rotation") !== settingsBefore.rot) sh(`settings put system user_rotation ${settingsBefore.rot}`);
  if (sh("settings get system accelerometer_rotation") !== settingsBefore.accel) sh(`settings put system accelerometer_rotation ${settingsBefore.accel}`);
  const micNow = /RECORD_AUDIO: granted=true/.test(sh(`dumpsys package ${PKG} | grep -m1 'RECORD_AUDIO: granted'`));
  if (micBefore !== micNow) sh(`pm ${micBefore ? "grant" : "revoke"} ${PKG} android.permission.RECORD_AUDIO`);
  for (const f of created) {
    if (f.startsWith("app:")) { if (debuggable()) runAs(`rm -rf ${f.slice(4)}`); }
    else sh(`rm -f "${f}"`);
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${failed.length ? `FAIL (${failed.length} of ${results.length})` : `PASS (${results.length} checks)`} in ${((Date.now() - t0) / 1000).toFixed(0)} s, battery ${battery()} %`);
process.exit(failed.length ? 1 : 0);
