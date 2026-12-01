#!/usr/bin/env node
// Trains qemu's PGO profile (platforms/android/scripts/build-android-qemu.sh, doc/native/android.md
// section 3; platforms/desktop/scripts/build-desktop.sh): boots each image on an instrumented
// build the way the app runs qemu until its guest clock (STATUS) reaches
// --guest seconds, then QUIT, so the profile runtime writes its counts as qemu
// exits. Guest time, not wall time: a loaded host runs the paced guest slower
// and would train on less of each boot.
//
//   node tools/build/pgo-train.mjs --qemu PATH [--guest 40] [--max-wall 300] BOARD=FLASH...
//
// As the app runs it: -display page on a Unix socket, the page's -accel,
// -audio none with REC on (the app plays the sound from REC_AUDIO), a frame
// credit for every frame. What the qemu's HELLO caps lack is left out, as the
// apps' bridges leave it out (platforms/desktop/bridge.mjs nativeArgs): ui's qemu
// (qemu-native/) runs the plain vcpu-timers clock and a cell without the
// page's relay. A flash's .cfi-efa sidecar is found next to it, as qemu
// finds it in a run directory. The fullflash is never writable.
//
// Exit 0 iff every boot drew a frame, reached --guest seconds within
// --max-wall seconds of wall time, and qemu exited 0 after QUIT.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { CAP, probe } from "../../platforms/desktop/bridge.mjs";
import { ROOT } from "../lib/root.mjs";

const BOARDS = process.env.PMB887X_BSP_DIR
  ? path.join(process.env.PMB887X_BSP_DIR, "lib/data/board")
  : path.join(ROOT, "bsp/lib/data/board");
const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    qemu: { type: "string" },
    guest: { type: "string", default: "40" },
    "max-wall": { type: "string", default: "300" },
  },
});
const GUEST_NS = Number(opt.guest) * 1e9, MAX_WALL = Number(opt["max-wall"]);
if (!opt.qemu || !positionals.length || !(GUEST_NS > 0) || !(MAX_WALL > 0)) {
  console.error("usage: node tools/build/pgo-train.mjs --qemu PATH [--guest 40] [--max-wall 300] BOARD=FLASH...");
  process.exit(2);
}

const { caps } = await probe(opt.qemu);
const BANKED = (caps & CAP.BANKED) !== 0 ? ",vcpu-timers-bank=30,vcpu-timers-idle-lead=2000" : "";
const CELL = (caps & CAP.RELAY) !== 0
  ? ["-chardev", "page-relay,id=gsmrelay", "-object", "gsm-bts,id=gsm0,relay=gsmrelay"]
  : ["-object", "gsm-bts,id=gsm0"];

const T = { FB: 0x02, STATUS: 0x03, REC_AUDIO: 0x05, FB_CREDIT: 0x82, QUIT: 0x83, REC: 0x8a };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (type, payload = Buffer.alloc(0)) => {
  const b = Buffer.alloc(5 + payload.length);
  b.writeUInt32LE(payload.length + 1, 0);
  b[4] = type;
  payload.copy(b, 5);
  return b;
};
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };

// the page's default identity (presets are published recalculated for it)
function otpEnv(esn = "12345678", imei = "490154203237518") {
  const key = [0x32, 0xe5, 0xf7, 0x03];
  let otp0 = "";
  for (let i = 0; i < 4; i++) {
    otp0 += (parseInt(esn.substr((3 - i) * 2, 2), 16) ^ key[i]).toString(16).toUpperCase().padStart(2, "0");
  }
  let otp1 = "";
  for (let i = 0; i < 14; i += 2) otp1 += imei[i + 1] + imei[i];
  return { PMB887X_FLASH0_OTP0: otp0 + "00000000", PMB887X_FLASH0_OTP1: otp1 + "FF" };
}

async function boot(board, flash, tmp) {
  const config = path.join(BOARDS, `${board}.toml`);
  if (!fs.existsSync(config)) throw new Error(`no board config ${config}`);
  if (!fs.existsSync(flash)) throw new Error(`no fullflash ${flash}`);
  const sockPath = path.join(tmp, "pg.sock");
  fs.rmSync(sockPath, { force: true });
  const server = net.createServer();
  await new Promise((r) => server.listen(sockPath, r));
  const accepted = new Promise((r) => server.once("connection", r));
  const child = spawn(opt.qemu, [
    "-display", "page,chardev=pg", "-chardev", `socket,id=pg,path=${sockPath}`,
    "-machine", "pmb887x,gsm-network=gsm0",
    "-accel", `tcg,thread=multi,vcpu-timers=on${BANKED},cross-page-links=on`,
    "-drive", `if=pflash,format=raw,file=${flash},readonly=on`,
    "-chardev", "page-serial,id=ser", "-serial", "chardev:ser",
    ...CELL,
    "-device", "gsm-sim,operator=00101", "-monitor", "none", "-audio", "none",
  ], {
    env: { ...process.env, PMB887X_BOARD: config, PMB887X_STARTUP: "ONLINE", ...otpEnv() },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; });
  const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
  const sock = await Promise.race([accepted, exited.then(() => null), sleep(20000).then(() => null)]);
  server.close();
  if (!sock) {
    child.kill("SIGKILL");
    return { ok: false, why: `no connection: ${stderr.slice(-500)}` };
  }
  let fbs = 0, audio = 0, buf = Buffer.alloc(0), vclock = 0, reached;
  const guestDone = new Promise((r) => { reached = r; });
  sock.on("error", () => {});
  sock.on("data", (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    let off = 0;
    while (buf.length - off >= 4) {
      const len = buf.readUInt32LE(off);
      if (buf.length - off - 4 < len) break;
      const type = buf[off + 4];
      if (type === T.FB) { fbs++; sock.write(frame(T.FB_CREDIT, u32(1))); }
      else if (type === T.REC_AUDIO) audio += len - 1;
      else if (type === T.STATUS) {
        vclock = Number(buf.readBigInt64LE(off + 5));
        if (vclock >= GUEST_NS) reached(true);
      }
      off += 4 + len;
    }
    buf = buf.subarray(off);
  });
  sock.write(frame(T.FB_CREDIT, u32(2)));
  sock.write(frame(T.REC, Buffer.from([1])));
  const t0 = Date.now();
  const stop = await Promise.race([guestDone.then(() => "guest"), exited.then(() => "exit"),
    sleep(MAX_WALL * 1000).then(() => "cap")]);
  const wall = (Date.now() - t0) / 1000, guest = vclock / 1e9;
  sock.write(frame(T.QUIT));
  const end = await Promise.race([exited, sleep(20000).then(() => null)]);
  if (!end) child.kill("SIGKILL");
  sock.destroy();
  const ok = stop === "guest" && fbs > 0 && end?.code === 0;
  const short = `the guest clock at ${guest.toFixed(1)} of ${opt.guest} s after ${wall.toFixed(0)} s`;
  const why = ok ? "" : stop === "cap" ? `${short}: over --max-wall`
    : stop === "exit" ? `qemu ended (${end.code ?? end.sig}) with ${short}: ${stderr.slice(-300)}`
    : !end ? "no exit after QUIT" : !fbs ? "no frame" : `exit ${end.code ?? end.sig}`;
  return { ok, fbs, audio, guest, wall, why };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pgo-train-"));
let failed = 0;
try {
  for (const p of positionals) {
    const eq = p.indexOf("=");
    const board = p.slice(0, eq), flash = path.resolve(p.slice(eq + 1));
    const r = await boot(board, flash, tmp);
    if (!r.ok) failed++;
    console.log(`${r.ok ? "ok  " : "FAIL"} ${board} ${path.basename(flash)}: ${(r.guest ?? 0).toFixed(1)} guest s in ` +
      `${(r.wall ?? 0).toFixed(0)} s, ${r.fbs ?? 0} frames, ${r.audio ?? 0} bytes of REC_AUDIO${r.why ? `, ${r.why}` : ""}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
