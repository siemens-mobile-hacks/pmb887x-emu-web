#!/usr/bin/env node
// The qemu side of doc/page-protocol.md, checked on a native build.
//
// Boots an S75 on a natively built qemu-system-arm with `-display page`
// (the fullflash read-only), drives it the way the desktop bridge does, and
// prints a PASS/FAIL table.  Exit 0 iff every check passed.
//
//   node tools/platform/page-proto-check.mjs [--qemu PATH] [--flash PATH]
//       [--board siemens-s75] [--exit-flash PATH] [--exit-board siemens-s65]
//       [--caps 0x77f] [--secs 90] [--mute] [--verbose]
//
//   --qemu     the binary (default build/qemu-ref-build/qemu-system-arm)
//   --exit-flash, --exit-board
//              an image that crashes with a Firmware EXIT dump on its serial
//              port (default the broken S66 of tools/checks/exitcheck.mjs): the S75
//              prints nothing there on a healthy boot
//   --caps     the HELLO caps expected (default: everything but HALTS, which
//              only the wasm build counts)
//   --secs     the deadline for each wait on the guest
//   --mute     also boot twice with -audio wav and check MUTE: the power-on
//              jingle silent when muted, as many frames, and sound otherwise
//   --adb      on a phone over adb (doc/native/android.md § 7): --qemu (default the
//              Android build of the phone's ABI, build/android-qemu/<abi>/),
//              the board configs and both images are pushed to
//              /data/local/tmp/pmb-proto, where the shell user may run them,
//              and removed at the end. qemu serves its chardev and QMP on the
//              phone's loopback, reached through the adb server
//              (ADB_SERVER_SOCKET, tools/lib/adb.mjs). Not the app's SELinux
//              domain: tools/platform/android-smoke.mjs checks the app.
//   --device   the phone's serial, when adb lists more than one
//
// Run by a Windows node (on Windows, or under wine), the link and QMP are
// loopback TCP, and HELLO ends with the run's token (-display
// page,token-secret=), as platforms/desktop/bridge.mjs links there; --qemu defaults to
// build/desktop-qemu-win-<arch>/qemu-system-arm.exe (platforms/desktop/scripts/build-desktop.sh).
//
// The checks: HELLO comes first with the caps; a `-machine none` probe gets
// the same HELLO and ends when the socket closes; FB frames arrive, the
// first covers the console, never more than the credits allow, and the
// screen leaves black; STATUS records parse and the guest clock advances; a
// KEY sequence spaced in guest time reaches key_seq_done with the spacing
// kept; ACCESSORY changes the connector's
// profile (cmd_seq_done, and the QOM property over QMP); with CARD, a card
// ejected and inserted again by its own image, and an insert of any other
// file refused (sd0 over QMP); CHAN_OPEN on the
// relay brings the cell's keepalive on CHAN 1; PAUSE holds the guest clock,
// to the end of the pause and for a guest behind real time (on Linux, a
// stall first), and PAUSE off starts it again; PAUSE on and off each send one
// STATUS at once, before the 20 ms tick; paused qemu sends no other STATUS and (on
// Linux) wakes fewer than 20 times a second; REC brings REC_AUDIO, and an END once the
// jingle's voice stops; QUIT
// exits 0; closing the socket ends a booted qemu too; the crashing image's
// EXIT dump arrives on CHAN 0.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { adbFor } from "../lib/adb.mjs";
import { ROOT } from "../lib/root.mjs";

const { values: opt } = parseArgs({
  options: {
    qemu: { type: "string" },
    flash: { type: "string", default: path.join(ROOT, "fullflashes/s75_working20060710172101.bin") },
    board: { type: "string", default: "siemens-s75" },
    "exit-flash": { type: "string", default: path.join(ROOT, "fullflashes/BROKEN)S66_no_recalc.bin") },
    "exit-board": { type: "string", default: "siemens-s65" },
    caps: { type: "string", default: "0x77f" },
    secs: { type: "string", default: "90" },
    mute: { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
    adb: { type: "boolean", default: false },
    device: { type: "string" },
  },
});
if (opt.adb && opt.mute) throw new Error("--mute needs -audio wav, which the Android build does not have");
const phone = opt.adb ? adbFor(opt.device ?? process.env.ANDROID_SERIAL) : null;
const PHONE_DIR = "/data/local/tmp/pmb-proto";
const WIN = process.platform === "win32";
const TOKEN = WIN ? crypto.randomBytes(16).toString("hex") : "";
opt.qemu ??= phone
  ? path.join(ROOT, "build/android-qemu", phone.sh("getprop ro.product.cpu.abi") || "arm64-v8a", "libqemu-system-arm.so")
  : WIN ? path.join(ROOT, `build/desktop-qemu-win-${process.arch}`, "qemu-system-arm.exe")
  : path.join(ROOT, "build/qemu-ref-build/qemu-system-arm");
const DEADLINE_MS = Number(opt.secs) * 1000;
const WANT_CAPS = Number(opt.caps);
const BOARDS = process.env.PMB887X_BSP_DIR
  ? path.join(process.env.PMB887X_BSP_DIR, "lib/data/board")
  : path.join(ROOT, "bsp/lib/data/board");

const T = { HELLO: 0x01, FB: 0x02, STATUS: 0x03, CHAN: 0x04, REC_AUDIO: 0x05,
  KEY: 0x81, FB_CREDIT: 0x82, QUIT: 0x83, ACCESSORY: 0x84, CARD: 0x85, MIC: 0x86,
  MUTE: 0x87, CHAN_IN: 0x88, CHAN_OPEN: 0x89, REC: 0x8a, PAUSE: 0x8b };
const CAP_NAMES = ["KEYS_TIMED", "ACCESSORY", "CARD", "MIC", "RELAY", "GSM_STATE",
  "BANKED", "HALTS", "MUTE", "REC_AUDIO", "PAUSE"];
const capsText = (c) => CAP_NAMES.filter((_, i) => c & (1 << i)).join("|") || "-";
const KEY_DOWN = 108; // linux KEY_DOWN: the S75's NAV_DOWN

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  if (opt.verbose) console.error(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`);
  return !!ok;
}
const log = (...a) => opt.verbose && console.error(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the stream -----------------------------------------------------------

class Link {
  constructor(sock) {
    this.sock = sock;
    this.chunks = [];
    this.have = 0;
    this.msgs = 0;
    this.first = null;
    this.handlers = new Map();
    this.closed = false;
    this.waiters = new Set();
    sock.on("data", (d) => this.onData(d));
    sock.on("close", () => { this.closed = true; this.wake(); });
    sock.on("error", () => {});
    // an adb stream comes paused, so nothing is read before the handlers
    sock.resume();
  }
  onData(d) {
    this.chunks.push(d);
    this.have += d.length;
    let buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    let off = 0;
    while (buf.length - off >= 4) {
      const len = buf.readUInt32LE(off);
      if (buf.length - off - 4 < len) break;
      const type = buf[off + 4];
      const payload = Buffer.from(buf.subarray(off + 5, off + 4 + len));
      off += 4 + len;
      this.msgs++;
      if (this.first === null) this.first = type;
      this.handlers.get(type)?.(payload);
    }
    buf = buf.subarray(off);
    this.chunks = buf.length ? [buf] : [];
    this.have = buf.length;
    this.wake();
  }
  on(type, fn) { this.handlers.set(type, fn); }
  send(type, payload = Buffer.alloc(0)) {
    const b = Buffer.alloc(5 + payload.length);
    b.writeUInt32LE(payload.length + 1, 0);
    b[4] = type;
    payload.copy(b, 5);
    this.sock.write(b);
  }
  wake() { for (const w of this.waiters) w(); }
  // resolves true once pred() holds, false at the deadline or a close
  async until(pred, ms = DEADLINE_MS) {
    const end = Date.now() + ms;
    while (!pred()) {
      if (this.closed || Date.now() >= end) return pred();
      await new Promise((r) => {
        const t = setTimeout(done, Math.min(200, end - Date.now()));
        function done() { clearTimeout(t); link.waiters.delete(done); r(); }
        const link = this;
        this.waiters.add(done);
      });
    }
    return true;
  }
}

const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
function keyMsg(seq, lnx, down, afterUs) {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(seq, 0);
  b.writeUInt32LE(lnx, 4);
  b[8] = down ? 1 : 0;
  b.writeInt32LE(afterUs, 12);
  return b;
}

function parseStatus(p) {
  return {
    vclock: p.readBigInt64LE(0), fbUpdates: p.readBigUInt64LE(8), halts: p.readBigUInt64LE(16),
    keyLastAt: p.readBigInt64LE(24), keySeqDone: p.readUInt32LE(32), cmdSeqDone: p.readUInt32LE(36),
    cardState: p.readInt32LE(40), cardWrites: p.readInt32LE(44), cardDone: p.readInt32LE(48),
    cardUnmount: p.readInt32LE(52), gsmState: p.readInt32LE(56), banked: p[60],
  };
}

// ---- running qemu -----------------------------------------------------------

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "page-proto-"));
// the S75's card (CAP_CARD; the other boards' slots are not checked here),
// and a file of the same size that is not it: an insert may name the
// card's own image only
const WANT_CARD = (WANT_CAPS & 0x4) !== 0 && opt.board === "siemens-s75";
const CARD_IMG = path.join(TMP, "card.img"), STRANGER = path.join(TMP, "stranger.bin");
if (WANT_CARD) for (const f of [CARD_IMG, STRANGER]) fs.writeFileSync(f, Buffer.alloc(4 << 20));
const children = new Set();
process.on("exit", () => {
  for (const c of children) try { c.kill("SIGKILL"); } catch {}
  fs.rmSync(TMP, { recursive: true, force: true });
  // a qemu the adb shell left running, and what was pushed
  // (the bracket keeps pkill's pattern from matching this shell's own line)
  phone?.run(["shell", `rm -rf ${PHONE_DIR}; pkill -9 -f '${PHONE_DIR.slice(0, -1)}[${PHONE_DIR.at(-1)}]/qemu'`]);
});

// --adb: the binary, the board configs and both images on the phone
function pushToPhone() {
  phone.sh(`rm -rf ${PHONE_DIR}; mkdir -p ${PHONE_DIR}`);
  const push = (from, to) => {
    const r = phone.run(["push", from, to]);
    if (r.status !== 0) throw new Error(`adb push ${from}: ${(r.stderr || r.stdout).trim()}`);
  };
  push(opt.qemu, `${PHONE_DIR}/qemu`);
  phone.sh(`chmod 755 ${PHONE_DIR}/qemu`);
  push(BOARDS, `${PHONE_DIR}/board`);
  push(opt.flash, `${PHONE_DIR}/flash.bin`);
  push(opt["exit-flash"], `${PHONE_DIR}/exit.bin`);
  if (WANT_CARD) for (const f of [CARD_IMG, STRANGER]) push(f, `${PHONE_DIR}/${path.basename(f)}`);
}
const onPhone = (file) => (!phone ? file : file === opt.flash ? `${PHONE_DIR}/flash.bin`
  : file === opt["exit-flash"] ? `${PHONE_DIR}/exit.bin`
  : file === CARD_IMG || file === STRANGER ? `${PHONE_DIR}/${path.basename(file)}` : file);

// qemu with the args and env, here or in the phone's adb shell
function spawnQemu(args, env, stdio) {
  if (!phone) return spawn(opt.qemu, args, { env: { ...process.env, ...env }, stdio });
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const vars = Object.entries(env).map(([k, v]) => `${k}=${q(v)}`).join(" ");
  return phone.spawn(["shell", `cd ${PHONE_DIR} && exec env ${vars} ${PHONE_DIR}/qemu ${args.map(q).join(" ")}`], { stdio });
}

// qemu's end of a link: here a Unix socket the tool listens on (on Windows a
// loopback port, HELLO with the token); on a phone a port of its loopback
// that qemu serves (it says when it waits there) and the adb server connects to
let sockN = 0;
async function launch(args, env = {}, ms = 20000) {
  let server = null, accepted = null, chardev, port = 0, display = ["-display", "page,chardev=pg"];
  if (WIN) {
    server = net.createServer();
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    accepted = new Promise((r) => server.once("connection", r));
    chardev = `socket,id=pg,host=127.0.0.1,port=${server.address().port},nodelay=on`;
    display = ["-object", `secret,id=pgtoken,data=${TOKEN}`, "-display", "page,chardev=pg,token-secret=pgtoken"];
  } else if (!phone) {
    const sockPath = path.join(TMP, `pg${sockN++}.sock`);
    server = net.createServer();
    await new Promise((r) => server.listen(sockPath, r));
    accepted = new Promise((r) => server.once("connection", r));
    chardev = `socket,id=pg,path=${sockPath}`;
  } else {
    port = 20000 + ((process.pid + 7919 * sockN++) % 20000);
    chardev = `socket,id=pg,host=127.0.0.1,port=${port},server=on,wait=on`;
  }
  const child = spawnQemu([...display, "-chardev", chardev, ...args], env, ["ignore", "pipe", "pipe"]);
  children.add(child);
  let stderr = "";
  child.stdout.on("data", (d) => { stderr += d; });
  child.stderr.on("data", (d) => { stderr += d; log(String(d).trimEnd()); });
  const exited = new Promise((r) => child.on("exit", (code, sig) => {
    children.delete(child);
    r({ code, sig });
  }));
  let gone = false;
  exited.then(() => { gone = true; });
  const connected = phone ? (async () => {
    for (const end = Date.now() + ms; !gone && Date.now() < end; await sleep(100)) {
      if (stderr.includes("waiting for connection")) return phone.open(`tcp:${port}`).catch(() => null);
    }
    return null;
  })() : accepted;
  const sock = await Promise.race([connected, exited.then(() => null), sleep(ms).then(() => null)]);
  server?.close();
  return { sock, child, exited, stderr: () => stderr };
}

// OTP words from IMEI/ESN, as scripts/run-native.sh derives them
function otpEnv() {
  const esn = "12345678", imei = "490154203237518", key = [0x32, 0xe5, 0xf7, 0x03];
  let otp0 = "";
  for (let i = 0; i < 4; i++) {
    const byte = parseInt(esn.substr((3 - i) * 2, 2), 16) ^ key[i];
    otp0 += byte.toString(16).toUpperCase().padStart(2, "0");
  }
  otp0 += "00000000";
  let otp1 = "";
  for (let i = 0; i < 14; i += 2) otp1 += imei[i + 1] + imei[i];
  otp1 += "FF";
  return { PMB887X_FLASH0_OTP0: otp0, PMB887X_FLASH0_OTP1: otp1 };
}

// Starts qemu with `-display page` on a fresh link and resolves with the
// connected link and the child.
async function startQemu(args, env = {}) {
  const { sock, child, exited, stderr } = await launch(args, env);
  if (!sock) {
    child.kill("SIGKILL");
    throw new Error(`qemu did not connect: ${stderr().slice(-2000)}`);
  }
  return { link: new Link(sock), child, exited, stderr };
}

async function waitExit(q, ms) {
  return Promise.race([q.exited, sleep(ms).then(() => null)]);
}

// the boot of scripts/run-native.sh (vcpu-timers clock, SIM, ONLINE), with
// the serial and the GSM cell's relay on the page's chardevs.  A qemu
// without the fork's features (ui, qemu-native/: --caps 0x703) has neither the
// bank nor the relay: it runs the plain vcpu-timers clock, the apps' own
// (platforms/desktop/bridge.mjs nativeArgs, Bridge.kt FORK_CLOCK), and a cell
// of its own.
const ACCEL = "tcg,thread=multi,vcpu-timers=on,vcpu-timers-bank=30,vcpu-timers-idle-lead=2000,cross-page-links=on"
  .split(",").filter((p) => WANT_CAPS & 0x40 || !/^vcpu-timers-(bank|idle-lead)=/.test(p)).join(",");
function bootArgs(extra = [], board = opt.board, flash = opt.flash) {
  const config = path.join(BOARDS, `${board}.toml`);
  if (!fs.existsSync(config)) throw new Error(`no board config ${config}`);
  if (!fs.existsSync(flash)) throw new Error(`no fullflash ${flash}`);
  return {
    env: { PMB887X_BOARD: phone ? `${PHONE_DIR}/board/${board}.toml` : config, PMB887X_STARTUP: "ONLINE", ...otpEnv() },
    args: [
      "-machine", "pmb887x,gsm-network=gsm0",
      "-accel", ACCEL,
      // never writable: the firmware would rewrite the shared image's FFS
      "-drive", `if=pflash,format=raw,file=${onPhone(flash)},readonly=on`,
      "-chardev", "page-serial,id=ser", "-serial", "chardev:ser",
      ...(WANT_CAPS & 0x10
        ? ["-chardev", "page-relay,id=gsmrelay", "-object", "gsm-bts,id=gsm0,relay=gsmrelay"]
        : ["-object", "gsm-bts,id=gsm0"]),
      "-device", "gsm-sim,operator=00101",
      "-monitor", "none",
      ...(WANT_CARD && board === opt.board
        ? ["-drive", `if=sd,format=raw,file=${onPhone(CARD_IMG)}`, "-object", "pmb887x-card-assist,id=card"] : []),
      ...extra,
    ],
  };
}

// ---- QMP, for the accessory's QOM property ---------------------------------

// where: a Unix socket's path, or on a phone or Windows the loopback port
// qemu serves
async function qmpOpen(where) {
  let sock;
  if (phone) {
    sock = await phone.open(`tcp:${where}`);
  } else if (WIN) {
    for (let i = 0; ; i++) {
      sock = net.connect(where, "127.0.0.1");
      const up = await new Promise((r) => { sock.once("connect", () => r(true)); sock.once("error", () => r(false)); });
      if (up) break;
      if (i === 50) throw new Error(`no QMP on port ${where}`);
      await sleep(100);
    }
  } else {
    for (let i = 0; i < 50 && !fs.existsSync(where); i++) await sleep(100);
    sock = net.connect(where);
    await new Promise((r, j) => { sock.once("connect", r); sock.once("error", j); });
  }
  let buf = "";
  const pending = [];
  sock.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if ("return" in msg || "error" in msg) pending.shift()?.(msg);
    }
  });
  sock.resume();
  // a qemu that died never answers; left waiting, node runs out of work under
  // the await and quits with exit 13 instead of reporting the death
  let closed = false;
  // its reset or EPIPE comes as "error" before "close"; unheard, it would
  // throw instead of failing the pending commands
  sock.on("error", () => {});
  sock.on("close", () => {
    closed = true;
    for (const r of pending.splice(0)) r({ error: { desc: "QMP connection closed" } });
  });
  const cmd = (execute, args) => new Promise((r) => {
    if (closed) return r({ error: { desc: "QMP connection closed" } });
    pending.push(r);
    sock.write(JSON.stringify(args ? { execute, arguments: args } : { execute }) + "\n");
  });
  await sleep(100);
  await cmd("qmp_capabilities");
  return { cmd, close: () => sock.destroy() };
}

async function qomFind(qmp, type, root = "/machine", depth = 4) {
  const r = await qmp.cmd("qom-list", { path: root });
  if (!r.return) return null;
  for (const p of r.return) {
    if (p.type === `child<${type}>`) return `${root}/${p.name}`;
  }
  if (depth > 0) {
    for (const p of r.return) {
      if (p.type.startsWith("child<")) {
        const f = await qomFind(qmp, type, `${root}/${p.name}`, depth - 1);
        if (f) return f;
      }
    }
  }
  return null;
}

// ---- the checks ---------------------------------------------------------------

async function main() {
  if (phone) {
    pushToPhone();
    log(`pushed to ${PHONE_DIR} on ${phone.serial ?? "the phone"}`);
  }
  // 1. -machine none: HELLO, then the socket closes and qemu ends
  {
    const t0 = Date.now();
    const probe = await launch(["-machine", "none", "-monitor", "none"], {}, 10000);
    const { sock } = probe;
    const exited = probe.exited.then((e) => e.code);
    let hello = null;
    if (sock) {
      const link = new Link(sock);
      link.on(T.HELLO, (p) => { hello = p; });
      await link.until(() => link.first !== null, 10000);
      check("probe: HELLO first (-machine none)", link.first === T.HELLO && hello &&
        hello.length === 8 + TOKEN.length && hello.toString("latin1", 8) === TOKEN,
        `first=${link.first} len=${hello?.length}${WIN ? ", the token after the caps" : ""}`);
      const caps = hello ? hello.readUInt32LE(4) : -1;
      check("probe: version 1, caps", hello && hello.readUInt16LE(0) === 1 && caps === WANT_CAPS,
        `caps=0x${caps.toString(16)} ${capsText(caps)}`);
      sock.destroy();
    } else {
      check("probe: HELLO first (-machine none)", false, `no connection: ${probe.stderr().slice(-300)}`);
    }
    const code = await Promise.race([exited, sleep(10000).then(() => "timeout")]);
    check("probe: closing the socket ends qemu, exit 0", code === 0, `exit=${code} after ${Date.now() - t0} ms`);
  }

  // 2. the S75
  const qmpPath = phone || WIN ? 40000 + (process.pid % 20000) : path.join(TMP, "qmp.sock");
  const qmpArg = phone || WIN ? `tcp:127.0.0.1:${qmpPath},server=on,wait=off` : `unix:${qmpPath},server=on,wait=off`;
  const { env, args } = bootArgs(["-audio", "none", "-qmp", qmpArg]);
  const t0 = Date.now();
  const q = await startQemu(args, env);
  const L = q.link;
  const st = { hello: null, fbs: 0, granted: 0, overdraw: 0, firstFb: null, W: 0, H: 0,
    px: null, nonBlack: false, nonBlackAt: 0, status: [], last: null, serial: 0,
    relay: 0, rec: [], recBytes: 0, recEnergy: 0, badFb: 0, autoCredit: false };
  L.on(T.HELLO, (p) => {
    st.hello = p;
    // the power-on jingle (guest 4-6 s) is the sound a REC can catch
    if (p.readUInt32LE(4) & 0x200) L.send(T.REC, Buffer.from([1]));
  });
  L.on(T.FB, (p) => {
    st.fbs++;
    if (st.fbs > 2 + st.granted) st.overdraw++;
    const W = p.readUInt16LE(0), H = p.readUInt16LE(2), x = p.readUInt16LE(4), y = p.readUInt16LE(6);
    const w = p.readUInt16LE(8), h = p.readUInt16LE(10);
    if (p.length !== 12 + w * h * 4 || x + w > W || y + h > H) { st.badFb++; return; }
    if (!st.firstFb) st.firstFb = { W, H, x, y, w, h };
    if (W !== st.W || H !== st.H) { st.W = W; st.H = H; st.px = new Uint32Array(W * H); }
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const v = p.readUInt32LE(12 + (r * w + c) * 4);
        st.px[(y + r) * W + x + c] = v;
      }
    }
    if (!st.nonBlack && st.px.some((v) => (v & 0xffffff) !== 0)) {
      st.nonBlack = true;
      st.nonBlackAt = Date.now() - t0;
    }
    if (st.autoCredit) { st.granted++; L.send(T.FB_CREDIT, u32(1)); }
  });
  L.on(T.STATUS, (p) => {
    if (p.length !== 64) { st.badStatus = (st.badStatus || 0) + 1; return; }
    st.last = parseStatus(p);
    st.last.at = Date.now();
    st.status.push(st.last);
  });
  L.on(T.CHAN, (p) => {
    if (p[0] === 0) st.serial += p.length - 1;
    else if (p[0] === 1) st.relay += p.length - 1;
  });
  L.on(T.REC_AUDIO, (p) => {
    const r = { freq: p.readUInt32LE(0), ch: p.readUInt16LE(4), flags: p.readUInt16LE(6), bytes: p.length - 8 };
    st.rec.push(r);
    st.recBytes += r.bytes;
    for (let o = 8; o + 2 <= p.length; o += 2) {
      const v = p.readInt16LE(o);
      st.recEnergy += v * v;
    }
  });

  await L.until(() => L.first !== null, 20000);
  const caps = st.hello ? st.hello.readUInt32LE(4) : -1;
  check("HELLO first", L.first === T.HELLO && st.hello?.length === 8 + TOKEN.length && st.hello.readUInt16LE(0) === 1 &&
    st.hello.toString("latin1", 8) === TOKEN, `first=0x${(L.first ?? 0).toString(16)}`);
  check("HELLO caps", caps === WANT_CAPS, `0x${caps.toString(16)} ${capsText(caps)} (want 0x${WANT_CAPS.toString(16)})`);

  // credits: two frames, then nothing until one comes back
  await L.until(() => st.fbs >= 2, DEADLINE_MS);
  await sleep(1500);
  const heldFbs = st.fbs;
  check("FB: first covers the console", st.firstFb && st.firstFb.x === 0 && st.firstFb.y === 0 &&
    st.firstFb.w === st.firstFb.W && st.firstFb.h === st.firstFb.H,
    st.firstFb ? `${st.firstFb.W}x${st.firstFb.H} rect ${st.firstFb.x},${st.firstFb.y} ${st.firstFb.w}x${st.firstFb.h}` : "no FB");
  check("FB: at most 2 without FB_CREDIT", heldFbs >= 1 && heldFbs <= 2, `${heldFbs} frames held at 2 credits`);
  st.autoCredit = true;
  st.granted += 2;
  L.send(T.FB_CREDIT, u32(2));

  await L.until(() => st.nonBlack, DEADLINE_MS);
  check("FB: screen leaves black", st.nonBlack, st.nonBlack ? `after ${(st.nonBlackAt / 1000).toFixed(1)} s` : "still black");

  // STATUS
  const s0 = st.last;
  await sleep(1000);
  const s1 = st.last;
  check("STATUS: 64-byte records, vclock advances", s0 && s1 && !st.badStatus && s1.vclock > s0.vclock,
    s1 ? `${st.status.length} records, vclock ${(Number(s1.vclock) / 1e9).toFixed(2)} s, fb_updates ${s1.fbUpdates}` : "none");
  // a field whose cap is clear reads -1 (0 for halts)
  const has = (bit, v) => (WANT_CAPS & bit ? v >= 0 : v === -1);
  check("STATUS: cell and card fields", s1 && has(0x20, s1.gsmState) && has(0x4, s1.cardState) && s1.halts === 0n,
    s1 ? `gsm_state=${s1.gsmState} card_state=${s1.cardState} banked=${s1.banked} halts=${s1.halts}` : "");

  // let the boot settle into the idle screen before typing
  const settleTo = Number(s1?.vclock ?? 0n) + 8e9;
  await L.until(() => st.last && Number(st.last.vclock) >= settleTo, DEADLINE_MS);

  // an unknown type is skipped by its length
  L.send(0x9f, Buffer.from("not a message qemu knows"));

  // timed keys: three taps, every edge 100 ms of guest time after the one before
  const SPACING_US = 100000, EDGES = 6;
  const kBefore = st.last;
  const fbBefore = st.last.fbUpdates;
  for (let i = 1; i <= EDGES; i++) {
    L.send(T.KEY, keyMsg(i, KEY_DOWN, i % 2 === 1, i === 1 ? -1 : SPACING_US));
  }
  await L.until(() => st.last.keySeqDone === EDGES, DEADLINE_MS);
  const kEnd = st.last;
  const firstRec = st.status.find((s) => s.keySeqDone >= 1 && s.keySeqDone < EDGES && s.keyLastAt !== kBefore.keyLastAt);
  check("KEY: key_seq_done reaches the last seq", kEnd.keySeqDone === EDGES, `key_seq_done=${kEnd.keySeqDone}`);
  if (firstRec) {
    // the record with the first hand-over seen: the edges after it keep 100 ms each
    const span = Number(kEnd.keyLastAt - firstRec.keyLastAt) / 1e6;
    const want = (EDGES - firstRec.keySeqDone) * SPACING_US / 1000;
    check("KEY: guest spacing kept", span >= want - 0.001,
      `last hand-over ${span.toFixed(1)} ms after seq ${firstRec.keySeqDone}'s (>= ${want} ms)`);
  } else {
    const span = Number(kEnd.keyLastAt - kBefore.keyLastAt) / 1e6;
    check("KEY: guest spacing kept", false, `no intermediate STATUS; key_last_at moved ${span.toFixed(1)} ms`);
  }
  await sleep(1500);
  log(`fb_updates ${fbBefore} -> ${st.last.fbUpdates} after the keys`);

  // the accessory: cmd_seq_done, and the connector's property
  const qmp = await qmpOpen(qmpPath).catch((e) => null);
  const conn = qmp ? await qomFind(qmp, "accessory-connector") : null;
  const before = conn ? (await qmp.cmd("qom-get", { path: conn, property: "accessory" })).return : null;
  const profile = before === "headset-stereo" ? "data-cable" : "headset-stereo";
  L.send(T.ACCESSORY, Buffer.concat([u32(1), Buffer.from(profile)]));
  await L.until(() => st.last.cmdSeqDone === 1, 5000);
  const cmdDone = st.last.cmdSeqDone;
  await sleep(300);
  const after = conn ? (await qmp.cmd("qom-get", { path: conn, property: "accessory" })).return : null;
  check("ACCESSORY: cmd_seq_done, profile plugged", cmdDone === 1 && after === profile,
    `cmd_seq_done=${cmdDone}, ${conn ?? "no connector"}: ${before} -> ${after}`);

  // CARD: out, then in again by the card's own image; an insert naming any
  // other file (a host's, or a page's that got past it) is refused
  if (WANT_CARD) {
    const card = (seq, op, file = "") => L.send(T.CARD, Buffer.concat([u32(seq), Buffer.from([op, 0, 0, 0]),
      Buffer.from(file ? onPhone(file) : "")]));
    const sd0 = async () => {
      const r = qmp ? await qmp.cmd("query-block") : null;
      return r?.return?.find((d) => d.device === "sd0")?.inserted?.file ?? null;
    };
    const done0 = st.last.cardDone, said = q.stderr().length;
    card(2, 1);
    const out = await L.until(() => st.last.cmdSeqDone === 2 && st.last.cardDone >= done0 + 1, 10000);
    const ejected = await sd0();
    card(3, 2, STRANGER);
    await L.until(() => st.last.cmdSeqDone === 3, 10000);
    await sleep(500);
    const strange = { done: st.last.cardDone, sd0: await sd0(), said: q.stderr().slice(said) };
    card(4, 2, CARD_IMG);
    const back = await L.until(() => st.last.cmdSeqDone === 4 && st.last.cardDone >= done0 + 2, 10000);
    const inserted = await sd0();
    check("CARD: in again by its own image, no other file", out && back && ejected === null &&
      strange.done === done0 + 1 && strange.sd0 === null && /not the card's image/.test(strange.said) &&
      inserted === onPhone(CARD_IMG),
      `card_done ${done0} -> ${st.last.cardDone}; sd0 out: ${ejected ?? "empty"}, after the other file: ` +
      `${strange.sd0 ?? "empty"}${/not the card's image/.test(strange.said) ? " (refused)" : ""}, in: ${inserted && path.basename(inserted)}`);
  }
  qmp?.close();
  const died = await waitExit(q, 0);
  if (died) throw new Error(`qemu ended during the run: exit=${died.code} sig=${died.sig}; ${q.stderr().slice(-300)}`);

  // the relay link: open, the cell's keepalive comes as CHAN 1, close
  if (WANT_CAPS & 0x10) {
    L.send(T.CHAN_OPEN, Buffer.from([1, 1]));
    await L.until(() => st.relay > 0, 10000);
    check("CHAN 1: relay opened by CHAN_OPEN", st.relay > 0, `${st.relay} bytes`);
    L.send(T.CHAN_OPEN, Buffer.from([1, 0]));
  }

  // PAUSE: the guest clock holds while paused and goes on after
  if (WANT_CAPS & 0x400) {
    // qemu's main thread's voluntary context switches: its wakeups (Linux,
    // here; a preemption is not one)
    const switches = () => {
      try {
        const t = fs.readFileSync(`/proc/${q.child.pid}/task/${q.child.pid}/status`, "utf8");
        return Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(t)[1]);
      } catch {
        return null;
      }
    };
    // A guest behind real time (a boot, a slow phone) is where a pause could
    // let the clock run on without it: a stall puts this one behind first.
    const stall = !phone && !WIN;
    if (stall) {
      q.child.kill("SIGSTOP");
      await sleep(300);
      q.child.kill("SIGCONT");
    }
    const nOn = st.status.length, tOn = Date.now();
    L.send(T.PAUSE, Buffer.from([1]));
    await sleep(300);
    const v0 = st.last.vclock, n0 = st.status.length, c0 = phone ? null : switches();
    await sleep(2000);
    const v1 = st.last.vclock, n1 = st.status.length, c1 = phone ? null : switches();
    // a command's STATUS reads the clock late in the pause, after the vCPU
    // has settled
    const seq = st.last.cmdSeqDone + 1;
    L.send(T.ACCESSORY, Buffer.concat([u32(seq), Buffer.from(profile)]));
    await L.until(() => st.last.cmdSeqDone === seq, 5000);
    const vCmd = st.last.cmdSeqDone === seq ? st.last.vclock : null;
    // Without the fork's fix (47afbc2b85, doc/README.md "Fork-only bug
    // fixes" 6) a stopped vCPU releases the clock as in WFI: a read in the
    // pause may be ahead by the guest's lag, at most
    // CPU_CLOCK_OWNER_LAG_MAX_NS.
    const slack = WANT_CAPS & 0x40 ? 0n : 100_000_000n;
    // the guest runs again: STATUS after PAUSE off, past the command's,
    // which was itself past v1
    const from = vCmd ?? v1, nOff = st.status.length, tOff = Date.now();
    L.send(T.PAUSE, Buffer.from([0]));
    const went = () => st.status.slice(nOff).find((s) => s.vclock >= from + 100_000_000n);
    await L.until(() => went(), 10000);
    const v2 = went()?.vclock ?? st.last.vclock;
    check("PAUSE: guest time holds, and goes on after",
      v1 === v0 && vCmd !== null && vCmd >= v0 && vCmd - v0 <= slack && v2 - from >= 100_000_000n,
      `${(Number(v1 - v0) / 1e6).toFixed(1)} ms of guest time in 2 s paused` +
      `${stall ? " (after a 300 ms stall)" : ""}, ` +
      `${vCmd === null ? "no STATUS for a command" : `${(Number(vCmd - v0) / 1e3).toFixed(0)} us by a command's` +
        `${slack ? " (<= 100 ms: ui)" : ""}`}, ` +
      `${(Number(v2 - from) / 1e6).toFixed(1)} ms in ${Date.now() - tOff} ms after PAUSE off`);
    // PAUSE's own STATUS, not the 20 ms tick's: once with the stopped clock,
    // and on PAUSE off with the clock the guest starts from, which the tick
    // would skip as unchanged
    const soon = phone ? 100 : 15;
    const held = st.status.slice(nOn, n0).filter((s) => s.vclock === v0);
    const offFirst = st.status[nOff];
    check("PAUSE: on and off each report at once",
      held.length === 1 && held[0].at - tOn < soon &&
        offFirst !== undefined && offFirst.at - tOff < soon && offFirst.vclock - from < 20_000_000n,
      `on: ${held.length} STATUS with the stopped clock${held.length ? `, ${held[0].at - tOn} ms after` : ""}; ` +
      `off: ${offFirst ? `${offFirst.at - tOff} ms after, ${(Number(offFirst.vclock - from) / 1e6).toFixed(1)} ms past the held clock` : "none"}` +
      ` (< ${soon} ms)`);
    // the STATUS tick alone was 50 a second, the console poll up to 60
    const perSec = c0 !== null && c1 !== null ? (c1 - c0) / 2 : null;
    check("PAUSE: qemu sends no STATUS and stays quiet while paused", n1 === n0 && (perSec === null || perSec < 20),
      `${n1 - n0} STATUS in 2 s${perSec === null ? "" : `, ${perSec} wakeups a second`}`);
  }

  // REC: on since HELLO, so the jingle came as REC_AUDIO; nothing once off
  if (WANT_CAPS & 0x200) {
    L.send(T.REC, Buffer.from([0]));
    await sleep(300);
    const n = st.recBytes;
    await sleep(1000);
    const f = st.rec[0];
    const rms = n ? Math.sqrt(st.recEnergy / (n / 2)) : 0;
    check("REC_AUDIO: the mixed output between REC on and off",
      n > 0 && rms > 0 && st.recBytes === n && f && f.freq > 0 && f.ch >= 1,
      f ? `${n} bytes (${(n / (f.freq * f.ch * 2)).toFixed(2)} s at ${f.freq} Hz x${f.ch}), rms ${rms.toFixed(0)}, ` +
        `${st.rec.length} messages, ${st.recBytes - n} after off` : "none");
    // the jingle's voice stopped: an END with no frames, after frames
    const end = st.rec.findIndex((r) => r.flags & 1);
    check("REC_AUDIO: END once the voice stops", end > 0 && st.rec[end].bytes === 0 &&
      st.rec.slice(0, end).some((r) => r.bytes > 0),
      end >= 0 ? `message ${end + 1} of ${st.rec.length}, ${st.rec[end].bytes} bytes, ` +
        `${st.rec.slice(0, end).reduce((a, r) => a + r.bytes, 0)} bytes before it` : "no END");
  }

  check("FB: never more than the credits", st.overdraw === 0 && st.badFb === 0,
    `${st.fbs} frames, ${st.granted} credits returned, ${st.overdraw} over, ${st.badFb} malformed`);

  // QUIT
  L.send(T.QUIT);
  const ex = await waitExit(q, 15000);
  check("QUIT: exit 0", ex && ex.code === 0, ex ? `exit=${ex.code} sig=${ex.sig}` : "still running");
  if (!ex) q.child.kill("SIGKILL");

  // 3. a booted qemu whose host goes away
  {
    const b = bootArgs(["-audio", "none"]);
    const q2 = await startQemu(b.args, b.env);
    let fbs = 0;
    q2.link.on(T.FB, () => { fbs++; });
    await q2.link.until(() => fbs >= 1, DEADLINE_MS);
    q2.link.sock.destroy();
    const ex2 = await waitExit(q2, 15000);
    check("closing the socket ends a booted qemu, exit 0", fbs >= 1 && ex2 && ex2.code === 0,
      ex2 ? `exit=${ex2.code} sig=${ex2.sig}` : "still running");
    if (!ex2) q2.child.kill("SIGKILL");
  }

  // 4. a Firmware EXIT: the dump comes out of the serial port as CHAN 0
  {
    const b = bootArgs(["-audio", "none"], opt["exit-board"], opt["exit-flash"]);
    const q3 = await startQemu(b.args, b.env);
    let serial = Buffer.alloc(0), fbs = 0;
    q3.link.on(T.CHAN, (p) => { if (p[0] === 0) serial = Buffer.concat([serial, p.subarray(1)]); });
    q3.link.on(T.FB, () => { fbs++; q3.link.send(T.FB_CREDIT, u32(1)); });
    await q3.link.until(() => serial.includes("EXIT"), DEADLINE_MS);
    const text = serial.toString("latin1").replace(/[^\x20-\x7e]+/g, " ").trim();
    check("CHAN 0: serial (Firmware EXIT dump)", serial.includes("EXIT"),
      `${serial.length} bytes from ${path.basename(opt["exit-flash"])}: ${text.slice(0, 40)}`);
    q3.link.send(T.QUIT);
    if (!(await waitExit(q3, 15000))) q3.child.kill("SIGKILL");
  }

  if (opt.mute) await muteCheck();
}

// MUTE: the power-on jingle (guest 4-6 s) through the wav backend, once
// as it is and once muted from HELLO on.  Muted, the backend must take as
// many frames (the rate is kept) and all of them silent.
async function wavBoot(mute) {
  const wav = path.join(TMP, `out-${mute ? "muted" : "loud"}.wav`);
  const b = bootArgs(["-audio", `driver=wav,path=${wav}`]);
  const q = await startQemu(b.args, b.env);
  const L = q.link;
  let last = null;
  L.on(T.HELLO, () => { if (mute) L.send(T.MUTE, Buffer.from([1])); });
  L.on(T.STATUS, (p) => { last = parseStatus(p); });
  L.on(T.FB, () => L.send(T.FB_CREDIT, u32(1)));
  await L.until(() => last && last.vclock > 12e9, DEADLINE_MS);
  L.send(T.QUIT);
  if (!(await waitExit(q, 15000))) q.child.kill("SIGKILL");
  const data = fs.readFileSync(wav);
  let e = 0, n = 0;
  for (let o = 44; o + 2 <= data.length; o += 2) {
    const v = data.readInt16LE(o);
    e += v * v;
    n++;
  }
  return { bytes: data.length - 44, rms: n ? Math.sqrt(e / n) : 0 };
}

async function muteCheck() {
  const loud = await wavBoot(false);
  const muted = await wavBoot(true);
  check("MUTE: silence while muted, sound otherwise",
    loud.rms > 50 && muted.rms === 0 && muted.bytes > 0 &&
      Math.abs(muted.bytes - loud.bytes) <= loud.bytes / 10,
    `jingle ${loud.bytes} B rms ${loud.rms.toFixed(0)}; muted ${muted.bytes} B rms ${muted.rms.toFixed(0)}`);
}

let failed = false;
try {
  await main();
} catch (e) {
  check("run", false, e.stack.split("\n").slice(0, 3).join(" / "));
}
const w = Math.max(...results.map((r) => r.name.length));
console.log(`page protocol, ${path.relative(ROOT, opt.qemu)}${phone ? ` on ${phone.sh("getprop ro.product.model")} (adb)` : ""}`);
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(w)}  ${r.detail}`);
  if (!r.ok) failed = true;
}
console.log(failed ? "FAIL" : `PASS (${results.length} checks)`);
process.exit(failed ? 1 : 0);
