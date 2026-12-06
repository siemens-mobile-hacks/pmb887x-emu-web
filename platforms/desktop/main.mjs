// The desktop shell: the page (site/) in a window, its engine a native qemu
// (doc/native/native-ui.md). The page is served from app://localhost/ with the same
// headers nginx sends, its preload (preload.cjs) hands it a MessagePort per
// run, and each port is one bridge session (bridge.mjs).
//
// Environment, in a checkout only (a packaged app runs what it was packed
// with): PMB_QEMU the qemu-system-arm to run (default
// build/qemu-ref-build's); PMB_SITE the page's directory; PMB_AUDIO an
// -audio value (default: qemu's own choice, or none when the page plays the
// sound, bridge.mjs probe()); PMB_DEV=1 lets a ?qargs=/?env= experiment
// through and opens DevTools. Packaged too: PMB_AUDIO=none, and
// PMB_DOWNLOAD_DIR, which saves the page's downloads there without asking
// (tools).

import { app, BrowserWindow, ipcMain, Menu, MessageChannelMain, protocol, session, shell } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probe, Session, SUN_PATH, sweepRuns } from "./bridge.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = "app://localhost";
const EXE = process.platform === "win32" ? "qemu-system-arm.exe" : "qemu-system-arm";
// another qemu or page in a packaged app would run with the app's own
// rights (its microphone grant), and -audio wav,path= writes anywhere
const devEnv = (name) => (app.isPackaged ? undefined : process.env[name] || undefined);
const SITE = path.resolve(devEnv("PMB_SITE")
  ?? (app.isPackaged ? path.join(process.resourcesPath, "site") : path.join(HERE, "..", "..", "site")));
const QEMU = path.resolve(devEnv("PMB_QEMU")
  ?? (app.isPackaged ? path.join(process.resourcesPath, "qemu", EXE) : path.join(HERE, "..", "..", "build", "qemu-ref-build", EXE)));
const AUDIO = devEnv("PMB_AUDIO") ?? (process.env.PMB_AUDIO === "none" ? "none" : null);
const DEV = devEnv("PMB_DEV") === "1";
const DOWNLOAD_DIR = process.env.PMB_DOWNLOAD_DIR || null;

protocol.registerSchemesAsPrivileged([{
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".tar": "application/x-tar", ".txt": "text/plain; charset=utf-8",
};

// the headers platforms/web/deploy/nginx/site.conf sends, so the page behaves as it does there
const HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-cache",
};

async function serveSite(req) {
  const url = new URL(req.url);
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.resolve(SITE, "." + rel);
  if (url.host !== "localhost" || (file !== SITE && !file.startsWith(SITE + path.sep))) {
    return new Response("not found", { status: 404, headers: HEADERS });
  }
  try {
    const body = await fsp.readFile(file);
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    return new Response(body, { headers: { ...HEADERS, "Content-Type": type } });
  } catch {
    return new Response("not found", { status: 404, headers: HEADERS });
  }
}

let capsP = null;
const caps = () => (capsP ??= probe(QEMU).catch((e) => { capsP = null; throw e; }));

// a qemu that cannot be run at all, in the page's words (it shows them after
// "The emulator can't start."); null for any other failure
function qemuWords(e) {
  if (e?.code === "EACCES" || e?.code === "EPERM") return "The app's qemu isn't allowed to run. Reinstall the app, then press Retry.";
  if (e?.code === "ENOENT") return "The app's qemu is missing. Reinstall the app, then press Retry.";
  return null;
}

// why a save was interrupted: Electron says only that it was
async function whyNotSaved(file, size) {
  const dir = path.dirname(file);
  const where = `the folder “${path.basename(dir) || dir}”`;
  try {
    await fsp.access(dir, fs.constants.W_OK);
  } catch (e) {
    return e.code === "ENOENT" ? `${where} is gone` : `there is no permission to write to ${where}`;
  }
  try {
    const st = await fsp.statfs(dir);
    if (size > 0 && st.bavail * st.bsize < size) return "the disk is full";
  } catch { /* no answer: the plain words below */ }
  return `it could not be written to ${where}`;
}
// the folder the last save went to, where the next save dialog opens
let saveDir = null;

// The save dialog's title, from the page's file name (app.js names them):
// left alone, it was the blob: URL the save came from
function saveTitle(name) {
  const n = name.toLowerCase();
  if (n.endsWith(".png")) return "Save screenshot";
  if (n.endsWith(".mp4") || n.endsWith(".webm")) return "Save recording";
  if (n.endsWith(".log")) return "Save serial log";
  if (n.endsWith(".cfi-efa")) return "Save EFA sidecar";
  if (n.endsWith(".img")) return "Save memory card image";
  if (n.endsWith(".bin")) return "Save flash";
  return "Save file";
}

// every run not yet cleaned up, for the app's quit
const sessions = new Set();

// one port, one run: the page's pieces fill the run directory, its start
// message starts qemu, and the run's end or the port's close ends it. One
// start per port: a run whose files did not all arrive never starts
function wire(port) {
  let s = null;
  let closed = false;
  let started = false;
  let lost = null;   // a file of the run that could not be written before its start
  const post = (m) => { try { port.postMessage(m); } catch { /* the page went away */ } };
  const session = () => {
    if (!s) sessions.add((s = Session.create()));
    return s;
  };
  const drop = () => {
    if (!s) return;
    s.dispose();
    sessions.delete(s);
  };
  // a file to the page in pieces (id 0: the run's files at its end)
  const send = async (id, path) => {
    for await (const piece of s.pieces(path)) post({ t: "piece", id, path, ...piece });
  };
  const start = async (m) => {
    if (lost) throw new Error(`${lost} could not be written: the run does not start`);
    const run = session();
    const { caps: c, pageAudio } = await caps();
    if (closed) return;
    run.on("message", (data) => post({ t: "q", data }));
    run.on("stderr", (line) => post({ t: "stderr", line }));
    run.on("exit", async (code) => {
      // the run directory's files as qemu left them, then the exit
      if (!closed) {
        for (const f of run.dataFiles()) {
          await send(0, f).catch((e) => post({ t: "stderr", line: `${f} could not be read back: ${e.message}` }));
        }
        post({ t: "exit", code });
        port.close();
      }
      drop();
    });
    await run.launch({ qemu: QEMU, caps: c, argv: m.argv, env: m.env, audio: AUDIO ?? (pageAudio ? "none" : null), dev: DEV });
    if (closed) run.kill();
    else post({ t: "started" });
  };
  port.on("message", async ({ data: m }) => {
    try {
      switch (m?.t) {
        // each piece answered once written, so the page sends the next
        // (engine-native.js PUTS_IN_FLIGHT)
        case "put":
          try {
            session().put(m.path, m.at, m.bytes);
          } catch (e) {
            if (!started) lost ??= String(m.path);
            throw e;
          } finally {
            post({ t: "took" });
          }
          break;
        case "start":
          if (started) throw new Error("the run has started already");
          started = true;
          try {
            await start(m);
          } catch (e) {
            post({ t: "error", message: String(e?.message ?? e) });
            drop();
            port.close();
          }
          break;
        case "q": s?.send(m.data); break;
        case "card": s?.card(m.seq, m.op, m.path); break;
        case "pause": s?.pause(!!m.on); break;
        case "read":
          if (!s) throw new Error("no run");
          await send(m.id, m.path).catch(() => post({ t: "missing", id: m.id, path: m.path }));
          break;
        case "kill": s?.kill(); break;
      }
    } catch (e) {
      post({ t: "error", message: String(e?.message ?? e) });
    }
  });
  // the page went away (a reload, the window closed): its qemu goes too, and
  // the run directory once it has
  port.on("close", () => {
    closed = true;
    if (s && !s.child) drop();
    else s?.kill();
  });
  port.start();
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 360,
    minHeight: 560,
    // the installed app's name (package.json productName), as the launcher,
    // Start menu and installer call it, not the page's <title>
    title: app.getName(),
    // Windows and macOS show the exe's and the bundle's icon; Linux finds the
    // .desktop entry's, which an AppImage run without desktop integration
    // does not have
    ...(process.platform === "linux" && { icon: path.join(HERE, "icons", "linux", "256x256.png") }),
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  // links out of the page (help, sources) open in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN + "/")) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  // With no menu Ctrl+Q has no accelerator: it quits as Electron's menu
  // had it do. macOS keeps its Cmd+Q in the app menu (appMenu below)
  if (!DEV && process.platform !== "darwin") {
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.control && !input.alt && !input.shift && !input.meta
        && input.key.toLowerCase() === "q") {
        e.preventDefault();
        app.quit();
      }
    });
  }
  if (DEV) win.webContents.openDevTools({ mode: "detach" });
  win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

// the mic, the card's folder and the clipboard, for the page's own origin only
const ALLOWED = new Set(["media", "fileSystem", "clipboard-sanitized-write", "clipboard-read", "fullscreen"]);
const fromPage = (wc, url) => (url ?? wc?.getURL() ?? "").startsWith(ORIGIN + "/");

// One app per profile: a second start shows the first's window (two would
// each keep the page's settings and overwrite the other's). Chromium's lock
// is a socket in a new folder of the temp folder, and past sun_path's room (a
// TMPDIR deeper than ~74 bytes) Chromium aborts before any window: the lock
// is taken in /tmp then, and TMPDIR is the user's again for everything else.
const LOCK_SOCKET = "/scoped_dirXXXXXX/SingletonSocket";
const tmpKept = process.platform !== "win32" && Buffer.byteLength(os.tmpdir() + LOCK_SOCKET) >= SUN_PATH
  ? process.env.TMPDIR : undefined;
if (tmpKept !== undefined) process.env.TMPDIR = "/tmp";
const first = app.requestSingleInstanceLock();
if (tmpKept !== undefined) process.env.TMPDIR = tmpKept;
if (!first) app.quit();
app.on("second-instance", () => {
  const w = BrowserWindow.getAllWindows()[0];
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.focus();
});

app.whenReady().then(() => {
  if (!first) return;
  protocol.handle("app", serveSite);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) =>
    cb(ALLOWED.has(perm) && fromPage(wc, details?.requestingUrl)));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) =>
    ALLOWED.has(perm) && (origin ?? "").startsWith(ORIGIN));
  // Electron has no downloads list: how each save ended goes back to the
  // page, which says where it went, or why it failed. A save dialog
  // cancelled is no news. name: the page's; savedAs: the one typed
  // with no XDG user-dirs.dirs, Electron's "downloads" is home itself
  const downloadsDir = () => {
    const d = app.getPath("downloads"), own = path.join(app.getPath("home"), "Downloads");
    return d === app.getPath("home") && fs.existsSync(own) ? own : d;
  };
  session.defaultSession.on("will-download", (e, item, wc) => {
    if (DOWNLOAD_DIR) item.setSavePath(path.join(DOWNLOAD_DIR, item.getFilename()));
    else {
      item.setSaveDialogOptions({ title: saveTitle(item.getFilename()),
        defaultPath: path.join(saveDir ?? downloadsDir(), item.getFilename()) });
    }
    item.once("done", async (_, state) => {
      if (state === "cancelled") return;
      const file = item.getSavePath();
      const error = state === "completed" ? null : await whyNotSaved(file, item.getTotalBytes());
      if (state === "completed") saveDir = path.dirname(file);
      if (!wc.isDestroyed()) {
        wc.send("pmb:saved", { name: item.getFilename(), savedAs: path.basename(file) || item.getFilename(),
          folder: path.basename(path.dirname(file)), error });
      }
    });
  });
  // a qemu that cannot start is an answer, not an error: an invoke's error
  // reaches the page wrapped in Electron's own words
  ipcMain.handle("pmb:caps", async () => {
    try {
      return { ...(await caps()), shell: "electron" };
    } catch (e) {
      return { error: String(e?.message ?? e), words: qemuWords(e) };
    }
  });
  ipcMain.on("pmb:open", (e, id) => {
    if (!fromPage(e.sender)) return;
    const { port1, port2 } = new MessageChannelMain();
    wire(port1);
    e.sender.postMessage("pmb:port", String(id), [port2]);
  });
  sweepRuns();
  // Electron's default menu is a developer's: Alt shows it, and its
  // Ctrl+R reloads the page and ends a running phone, Ctrl+Shift+I opens
  // DevTools. macOS needs a menu for Cmd+Q and the text fields' copy and
  // paste; elsewhere there is none. PMB_DEV keeps the default one
  if (!DEV) {
    Menu.setApplicationMenu(process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
      : null);
  }
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => app.quit());

// no qemu outlives the app, and no copy of a user's flash stays in the temp
// folder: what a crash or a kill leaves, the next start removes (sweepRuns)
app.on("will-quit", () => {
  for (const s of sessions) s.dispose();
  sessions.clear();
});
