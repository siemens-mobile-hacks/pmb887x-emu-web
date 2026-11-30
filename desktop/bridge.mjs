// The host half of doc/page-protocol.md: one native qemu-system-arm per run,
// started from the boot recipe the page builds (site/app.js boot(), for the
// wasm engine), talking to the page's engine (site/engine-native.js) over
// -display page. Plain Node, no Electron, so node tools and tests drive it
// too; desktop/main.mjs relays a session to the page over a MessagePort.

import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const PROTOCOL_VERSION = 1;
export const Q = { HELLO: 0x01, FB: 0x02, STATUS: 0x03, CHAN: 0x04, REC_AUDIO: 0x05 };
export const H = {
  KEY: 0x81, FB_CREDIT: 0x82, QUIT: 0x83, ACCESSORY: 0x84, CARD: 0x85,
  MIC: 0x86, MUTE: 0x87, CHAN: 0x88, CHAN_OPEN: 0x89, REC: 0x8a,
};
export const CAP = {
  KEYS_TIMED: 0x1, ACCESSORY: 0x2, CARD: 0x4, MIC: 0x8, RELAY: 0x10,
  GSM_STATE: 0x20, BANKED: 0x40, HALTS: 0x80, MUTE: 0x100, REC_AUDIO: 0x200,
};
const MAX_MSG = 1 << 20;
const PIECE = 8 << 20;   // engine-native.js PIECE
const WIN = process.platform === "win32";
// sockaddr_un's sun_path with its NUL: 108 bytes on Linux, 104 on macOS and the BSDs
const SUN_PATH = process.platform === "linux" ? 108 : 104;

export function frame(type, payload = Buffer.alloc(0)) {
  const b = Buffer.allocUnsafe(5 + payload.length);
  b.writeUInt32LE(1 + payload.length, 0);
  b[4] = type;
  payload.copy(b, 5);
  return b;
}

// Splits the stream into messages, each handed on as its type byte and
// payload (the length word dropped).
export class Deframer {
  constructor(onMessage) {
    this.buf = Buffer.alloc(0);
    this.onMessage = onMessage;
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    while (this.buf.length - off >= 4) {
      const len = this.buf.readUInt32LE(off);
      if (len < 1 || len > MAX_MSG) throw new Error(`page protocol: a message of ${len} bytes`);
      if (this.buf.length - off - 4 < len) break;
      this.onMessage(this.buf.subarray(off + 4, off + 4 + len));
      off += 4 + len;
    }
    if (off) this.buf = this.buf.subarray(off);
  }
}

const qemuPath = (p) => p.replaceAll(",", ",,");
const listen = (server, where) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(where, resolve);
});

// The link qemu's -display page talks over (doc/native-ui.md, section 9),
// qemu connecting to the bridge: a Unix socket in the run directory, or on
// Windows a loopback TCP port (tcpLink). Resolves `connected` with the
// socket, none of it read yet: a reader attaches, then resume()s it.
async function openLink(dir) {
  if (WIN) return tcpLink();
  let sock = path.join(dir, "pg.sock"), own = null;
  // past sun_path's room (a long TMPDIR or user name): a directory of the
  // link's own in /tmp
  if (Buffer.byteLength(sock) >= SUN_PATH) {
    own = await fsp.mkdtemp("/tmp/pmb887x-link-");
    sock = path.join(own, "pg.sock");
  }
  const server = net.createServer();
  const close = () => {
    server.close();
    if (own) fs.rmSync(own, { recursive: true, force: true });
  };
  try {
    await listen(server, sock);
  } catch (e) {
    close();
    throw e;
  }
  const connected = new Promise((resolve) => server.once("connection", (s) => {
    server.close();
    resolve(s);
  }));
  return {
    args: ["-chardev", `socket,id=pg,path=${qemuPath(sock)}`], display: "page,chardev=pg",
    connected, close,
  };
}

// Windows: Node listens on named pipes, not Unix sockets, and qemu's pipe
// chardev polls its reads and never reports the host going away, so the
// link is TCP on 127.0.0.1. Any local process can connect there, so qemu
// proves itself: its HELLO ends with this run's token (-display
// page,token-secret=), and a connection that sends anything else is dropped.
const TOKEN_WAIT_MS = 10000;
export async function tcpLink() {
  const token = Buffer.from(crypto.randomBytes(16).toString("hex"));
  const helloLen = 9 + token.length;   // type, version, 0, caps, token
  const server = net.createServer({ pauseOnConnect: true });
  await listen(server, { host: "127.0.0.1", port: 0, exclusive: true });
  let done = false;
  const connected = new Promise((resolve) => server.on("connection", (s) => {
    if (done) return s.destroy();
    let head = Buffer.alloc(0);
    const t = setTimeout(() => s.destroy(), TOKEN_WAIT_MS);
    s.on("error", () => {});
    s.on("close", () => clearTimeout(t));
    const onData = (c) => {
      head = Buffer.concat([head, c]);
      if (head.length >= 4 && head.readUInt32LE(0) !== helloLen) return s.destroy();
      if (head.length < 4 + helloLen || done) return;
      const m = head.subarray(4, 4 + helloLen);
      if (m[0] !== Q.HELLO || !crypto.timingSafeEqual(m.subarray(9), token)) return s.destroy();
      clearTimeout(t);
      done = true;
      server.close();
      s.removeListener("data", onData);
      s.pause();
      s.unshift(head);
      resolve(s);
    };
    s.on("data", onData);
    s.resume();
  }));
  const { port } = server.address();
  return {
    args: ["-object", `secret,id=pgtoken,data=${token}`,
      "-chardev", `socket,id=pg,host=127.0.0.1,port=${port},nodelay=on`],
    display: "page,chardev=pg,token-secret=pgtoken",
    connected, close: () => { done = true; server.close(); },
  };
}

// -audio drivers that play nothing on the host
const SILENT_AUDIO = new Set(["none", "wav", "spice", "dbus"]);

function audioDrivers(qemu, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(qemu, ["-audio", "help"], { timeout: timeoutMs }, (e, out) => {
      if (e) return reject(new Error(`${qemu} -audio help: ${e.message}`));
      const lines = out.split(/\r?\n/).map((l) => l.trim());
      resolve(lines.slice(lines.indexOf("Available audio drivers:") + 1).filter(Boolean));
    });
  });
}

// What a qemu binary can do: its HELLO, read off a run with no machine (the
// display says hello before it looks for a screen, so the run ends there),
// and pageAudio when it has no sound driver of its own (macOS's, built
// without CoreAudio): the page then plays the mix qemu streams as
// REC_AUDIO, as on Android.
export async function probe(qemu, { timeoutMs = 15000 } = {}) {
  const drivers = audioDrivers(qemu, timeoutMs);
  drivers.catch(() => {});
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "pmb887x-probe-"));
  let child = null, link = null;
  try {
    link = await openLink(dir);
    child = spawn(qemu, ["-machine", "none", "-nodefaults", "-display", link.display, ...link.args,
      "-monitor", "none", "-serial", "none"], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    const hello = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${qemu}: no HELLO within ${timeoutMs} ms`)), timeoutMs);
      child.once("error", (e) => { clearTimeout(t); reject(e); });
      child.once("exit", (code) => {
        clearTimeout(t);
        reject(new Error(`${qemu} exited (${code}) before its HELLO: ${err.trim().split("\n").pop() ?? ""}`));
      });
      link.connected.then((s) => {
        const d = new Deframer((m) => {
          if (m[0] !== Q.HELLO) return;
          clearTimeout(t);
          resolve({ version: m.readUInt16LE(1), caps: m.readUInt32LE(5) });
        });
        s.on("data", (c) => d.push(c));
        s.on("error", () => {});
        s.resume();
      }, () => {});
    });
    const pageAudio = (hello.caps & CAP.REC_AUDIO) !== 0 && (await drivers).every((d) => SILENT_AUDIO.has(d));
    return { ...hello, pageAudio };
  } finally {
    if (child && child.exitCode === null) child.kill("SIGKILL");
    link?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// a path of the engine's files -> the run directory's; only /boards and /data exist,
// and a name is plain (no "..", no "\" or ":", which Windows would follow)
export function runPath(runDir, p) {
  const parts = typeof p === "string" ? p.split("/").filter((s) => s && s !== ".") : [];
  if (!/^\/(boards|data)\//.test(p) || parts.length < 2 || !parts.every((s) => /^[\w+-][\w.+-]*$/.test(s))) {
    throw new Error(`not a run file: ${p}`);
  }
  return path.join(runDir, ...parts);
}

// The page's qemu command line and environment for the wasm engine, made the
// native run's (doc/native-ui.md, section 9). Only what boot() builds gets
// through: anything else throws, unless dev (a ?qargs= experiment).
// caps: the binary's HELLO caps; link: the display link's chardev args, and
// display its -display value; runDir: the run directory as qemu sees it;
// audio: an -audio value for this host (null: qemu's own choice).
export function nativeArgs(argv, env, { caps, runDir, link, display = "page,chardev=pg", audio = null, dev = false }) {
  const has = (bit) => (caps & bit) !== 0;
  const out = [];
  let relayChardev = false;
  const take = (opt, val) => out.push(opt, val);
  const bad = (opt, val) => {
    if (!dev) throw new Error(`not a desktop run's option: ${opt} ${val ?? ""}`.trim());
    take(opt, val);
  };
  for (let i = 0; i < argv.length; i += 2) {
    const opt = argv[i], val = argv[i + 1];
    if (typeof opt !== "string" || typeof val !== "string") throw new Error(`bad argument at ${i}`);
    switch (opt) {
      case "-display":
        if (val !== "wasm") bad(opt, val);
        else take("-display", display), out.push(...link);
        break;
      case "-audio":
        if (!/^wasm(,|$)/.test(val)) bad(opt, val);
        else if (audio) take("-audio", audio);
        break;
      case "-accel": {
        if (!/^tcg(,[\w-]+=[\w.-]+)*$/.test(val)) { bad(opt, val); break; }
        // the bank and the idle lead are this fork's: a qemu without them
        // runs the plain vcpu-timers clock
        const parts = val.split(",").filter((p) => has(CAP.BANKED) || !/^vcpu-timers-(bank|idle-lead)=/.test(p));
        take(opt, parts.join(","));
        break;
      }
      case "-machine":
        if (!/^pmb887x(,gsm-network=gsm0)?$/.test(val)) bad(opt, val);
        else take(opt, val);
        break;
      case "-netdev":
        // the page's hub port is qemu's own slirp here
        if (val === "hubport,id=net0,hubid=0") take(opt, "user,id=net0");
        else bad(opt, val);
        break;
      case "-chardev":
        if (val === "wasm-gsm,id=gsmrelay") {
          if (has(CAP.RELAY)) { take(opt, "page-relay,id=gsmrelay"); relayChardev = true; }
        } else bad(opt, val);
        break;
      case "-object":
        if (/^gsm-bts,id=gsm0,netdev=net0(,relay=gsmrelay)?$/.test(val)) {
          take(opt, relayChardev ? val : val.replace(",relay=gsmrelay", ""));
        } else if (val === "pmb887x-card-assist,id=card") {
          if (has(CAP.CARD)) take(opt, val);
        } else bad(opt, val);
        break;
      case "-drive": {
        const m = /^if=(pflash|sd),format=raw,file=(\/data\/[\w.-]+)$/.exec(val);
        if (!m) { bad(opt, val); break; }
        take(opt, `if=${m[1]},format=raw,file=${qemuPath(runPath(runDir, m[2]))}`);
        break;
      }
      case "-serial":
        if (val === "file:/serial.log") take("-chardev", "page-serial,id=pgser"), take(opt, "chardev:pgser");
        else bad(opt, val);
        break;
      case "-monitor":
      case "-parallel":
        if (val === "none") take(opt, val);
        else bad(opt, val);
        break;
      case "-device":
        if (/^gsm-sim(,(operator|imsi)=\d+)*$/.test(val)) take(opt, val);
        else bad(opt, val);
        break;
      case "-global":
        if (/^accessory-connector\.accessory=[\w-]+$/.test(val)) take(opt, val);
        else bad(opt, val);
        break;
      case "-debug-channels":
        if (/^[\w.,=*-]+$/.test(val)) take(opt, val);
        else bad(opt, val);
        break;
      default:
        bad(opt, val);
    }
  }
  const qenv = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    const s = String(v);
    if (k === "PMB887X_BOARD") qenv[k] = runPath(runDir, s);
    else if (k === "PMB887X_STARTUP" && /^\w+$/.test(s)) qenv[k] = s;
    else if (/^PMB887X_FLASH0_OTP[01]$/.test(k) && /^[0-9A-Fa-f]+$/.test(s)) qenv[k] = s;
    else if (/^W64_/.test(k)) continue;   // the wasm64 backend's lockstep fold
    else if (dev) qenv[k] = s;
    else throw new Error(`not a desktop run's variable: ${k}`);
  }
  return { args: out, env: qenv };
}

// One run: its directory (the files the page wrote into the engine), its link and
// its qemu. create() makes the directory, put() fills it piece by piece (one
// IPC message has a size limit, and a card image can be 2 GiB), launch()
// starts qemu. Events: "message" (an ArrayBuffer: a qemu message, type byte
// first), "stderr" (a line) and "exit" (the code; -1 when it was killed),
// once qemu's output and its link are drained. The directory stays until
// dispose(), so its files can go back to the page first (dataFiles, pieces).
export class Session extends EventEmitter {
  static create({ tmpRoot = os.tmpdir() } = {}) {
    return new Session(fs.mkdtempSync(path.join(tmpRoot, "pmb887x-run-")));
  }

  constructor(runDir) {
    super();
    this.runDir = runDir;
    // Windows' qemu runs in the run directory and is given paths relative to
    // it: its block layer and the board loader open files with the ANSI API,
    // which takes a profile path with letters outside the code page wrongly
    this.qemuDir = WIN ? "." : runDir;
    this.link = null;
    this.sock = null;
    this.pending = [];
    this.child = null;
    this.launched = false;
    this.exited = false;
    this.disposed = false;
  }

  // synchronous, so a piece lands before any message sent after it (a card
  // image is written, then inserted)
  put(p, at, bytes) {
    const file = runPath(this.runDir, p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, at === 0 ? "w" : "r+");
    try {
      const b = toBuffer(bytes);
      fs.writeSync(fd, b, 0, b.length, at);
    } finally {
      fs.closeSync(fd);
    }
  }

  async launch({ qemu, caps, argv, env, audio = null, dev = false }) {
    if (this.launched || this.disposed) throw new Error("the run has started already");
    this.launched = true;
    this.link = await openLink(this.runDir);
    let built;
    try {
      if (this.disposed) throw new Error("the run was dropped while it started");
      built = nativeArgs(argv, env, {
        caps, runDir: this.qemuDir, link: this.link.args, display: this.link.display, audio, dev,
      });
    } catch (e) {
      this.link.close();
      throw e;
    }
    this.spawn(qemu, built.args, built.env);
  }

  spawn(qemu, args, qenv) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PMB887X_|QEMU_|W64_)/.test(k)));
    const child = this.child = spawn(qemu, args, {
      env: { ...base, ...qenv }, stdio: ["ignore", "pipe", "pipe"], cwd: WIN ? this.runDir : undefined,
    });
    let tail = "";
    const lines = (d) => {
      tail += d;
      let i;
      while ((i = tail.indexOf("\n")) >= 0) {
        this.emit("stderr", tail.slice(0, i));
        tail = tail.slice(i + 1);
      }
    };
    child.stdout.setEncoding("latin1").on("data", lines);
    child.stderr.setEncoding("latin1").on("data", lines);
    child.once("error", (e) => {
      this.emit("stderr", String(e?.message ?? e));
      this.finish(-1);
    });
    // "close", not "exit": its output has been read to the end by then
    child.once("close", (code) => {
      if (tail) this.emit("stderr", tail);
      this.finish(code ?? -1);
    });
    this.link.connected.then((sock) => {
      if (this.exited) { sock.destroy(); return; }
      this.sock = sock;
      sock.setNoDelay?.(true);
      const d = new Deframer((m) => this.emit("message", m.buffer.slice(m.byteOffset, m.byteOffset + m.length)));
      sock.on("data", (c) => {
        try { d.push(c); } catch (e) { this.emit("stderr", String(e.message)); this.kill(); }
      });
      sock.on("error", () => {});
      sock.resume();
      for (const b of this.pending.splice(0)) sock.write(b);
    }, () => {});
  }

  // a host message, as engine-native.js encodes it (length word included)
  send(buf) {
    if (this.exited) return;
    const b = toBuffer(buf);
    if (this.sock) this.sock.write(b);
    else this.pending.push(b);
  }

  card(seq, op, p = "") {
    const pathBytes = op === 2 ? Buffer.from(runPath(this.qemuDir, p), "utf8") : Buffer.alloc(0);
    const payload = Buffer.alloc(8 + pathBytes.length);
    payload.writeUInt32LE(seq >>> 0, 0);
    payload[4] = op;
    pathBytes.copy(payload, 8);
    this.send(frame(H.CARD, payload));
  }

  // the run directory's /data files, as page paths
  dataFiles() {
    try {
      return fs.readdirSync(path.join(this.runDir, "data"), { withFileTypes: true })
        .filter((d) => d.isFile()).map((d) => "/data/" + d.name);
    } catch {
      return [];
    }
  }

  // a run file in pieces of at most `piece` bytes: { at, size, bytes }, one
  // (empty) for an empty file
  async *pieces(p, piece = PIECE) {
    const fh = await fsp.open(runPath(this.runDir, p), "r");
    try {
      const { size } = await fh.stat();
      let at = 0;
      do {
        const n = Math.min(piece, size - at);
        const bytes = new Uint8Array(n);
        for (let got = 0; got < n;) {
          const { bytesRead } = await fh.read(bytes, got, n - got, at + got);
          if (!bytesRead) throw new Error(`${p} is shorter than its size`);
          got += bytesRead;
        }
        yield { at, size, bytes: bytes.buffer };
        at += n;
      } while (at < size);
    } finally {
      await fh.close();
    }
  }

  kill() {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
  }

  async finish(code) {
    if (this.exited) return;
    this.exited = true;
    this.link?.close();
    // what qemu wrote before it went (the end of a crash dump on the serial
    // channel): its side is closed, so the socket ends once it is read
    const sock = this.sock;
    if (sock && !sock.destroyed) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        sock.once("close", () => { clearTimeout(t); resolve(); });
      });
      sock.destroy();
    }
    this.emit("exit", code);
  }

  // the run directory goes; synchronous, for the app's quit
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.kill();
    this.link?.close();
    this.sock?.destroy();
    try {
      fs.rmSync(this.runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch { /* a file a dying qemu still holds (Windows): the temp folder's */ }
  }
}

function toBuffer(b) {
  if (Buffer.isBuffer(b)) return b;
  if (b instanceof ArrayBuffer) return Buffer.from(b);
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength);
}
