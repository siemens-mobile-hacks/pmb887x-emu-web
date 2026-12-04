#!/usr/bin/env node
// platforms/desktop/bridge.mjs end to end without Electron: the caps probe, then one
// run of the command line the page builds for an S75, through the bridge as
// the app drives it.
//
//   node tools/platform/desktop-bridge-check.mjs [--qemu PATH] [--flash FILE] [--secs 20]
//
// Any Node runs it, Windows' too (under wine: wine node.exe
// tools\platform\desktop-bridge-check.mjs), so it checks the Windows link (loopback
// TCP, the token in HELLO) and its paths: the run directory sits under a
// folder named in letters outside the ANSI code page, as many users'
// C:\Users\<name>\AppData\Local\Temp is, and elsewhere also deeper than
// sun_path's room.  --qemu defaults to platforms/desktop/scripts/build-desktop.sh's staged one
// for this platform, --flash to the S75 of tools/platform/page-proto-check.mjs (the
// run boots a copy).
//
// PASS when: the probe gets HELLO; the run gets HELLO, frames and STATUS
// with the guest clock past --secs; qemu reports no file it could not open;
// four timed KEY edges are handed over; with PAUSE, the host's PAUSE holds
// the guest clock and off runs it again, and a PAUSE the page builds itself
// is refused; with CARD, the card is ejected and
// inserted again by its run path (qemu counts both done, the phone has the
// card back as it had it, and qemu says nothing meanwhile), and a CARD the
// page builds itself is refused; QUIT exits 0; the run's /data comes back
// through Session.pieces(), the fullflash byte for byte; dispose() removes
// the run directory.  Exit 0 iff every check passed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { CAP, frame, H, probe, Q, Session } from "../../platforms/desktop/bridge.mjs";
import { ROOT } from "../lib/root.mjs";

const WIN = process.platform === "win32";
const STAGED = { linux: `desktop-qemu-linux-${process.arch}`, win32: `desktop-qemu-win-${process.arch}`, darwin: `desktop-qemu-mac-${process.arch}` };
const { values: opt } = parseArgs({
  options: {
    qemu: { type: "string",
      default: path.join(ROOT, "build", STAGED[process.platform], WIN ? "qemu-system-arm.exe" : "qemu-system-arm") },
    flash: { type: "string", default: path.join(ROOT, "fullflashes/s75_working20060710172101.bin") },
    secs: { type: "string", default: "20" },
  },
});
const BOARDS = path.join(process.env.PMB887X_BSP_DIR ?? path.join(ROOT, "bsp"), "lib/data/board");

// what site/app.js boot() builds for a native run (engine-native.js
// nativeOptions) of an S75 with a SIM, the cell, a card and the headset
// plugged in, started in 2007
const ARGV = [
  "-accel", "tcg,thread=multi,vcpu-timers=on,vcpu-timers-bank=30,vcpu-timers-idle-lead=2000,cross-page-links=on",
  "-rtc", "base=2007-12-04T12:09:00",
  "-machine", "pmb887x,gsm-network=gsm0",
  "-netdev", "user,id=net0",
  "-chardev", "page-relay,id=gsmrelay",
  "-object", "gsm-bts,id=gsm0,netdev=net0,relay=gsmrelay",
  "-drive", "if=pflash,format=raw,file=/data/fullflash.bin",
  "-chardev", "page-serial,id=pgser", "-serial", "chardev:pgser",
  "-monitor", "none",
  "-parallel", "none",
  "-device", "gsm-sim,operator=00101",
  "-global", "accessory-connector.accessory=headset-stereo",
  "-drive", "if=sd,format=raw,file=/data/card.img",
  "-object", "pmb887x-card-assist,id=card",
];
const ENV = { PMB887X_BOARD: "/boards/siemens-s75.toml", PMB887X_STARTUP: "ONLINE",
  PMB887X_FLASH0_OTP0: "4AB3C31100000000", PMB887X_FLASH0_OTP1: "94104502237315FF" };

const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pmb887x-bridge-check-"));
const tmpRoot = path.join(scratch, "\u041f\u043e\u043b\u044c\u0437\u043e\u0432\u0430\u0442\u0435\u043b\u044c",
  ...(WIN ? [] : ["d".repeat(80)]), "Temp");
fs.mkdirSync(tmpRoot, { recursive: true });
let session = null;
try {
  const t0 = Date.now();
  const hello = await probe(opt.qemu).catch((e) => ({ error: e.message }));
  check("probe: HELLO", hello.caps > 0, `caps 0x${(hello.caps ?? 0).toString(16)} in ${Date.now() - t0} ms ${hello.error ?? ""}`);

  session = Session.create({ tmpRoot });
  const s = session;
  const put = (p, bytes) => {
    for (let at = 0; at === 0 || at < bytes.length; at += 8 << 20) s.put(p, at, bytes.subarray(at, at + (8 << 20)));
  };
  const walk = (dir, rel) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) walk(path.join(dir, d.name), `${rel}${d.name}/`);
      else if (d.name.endsWith(".toml")) put(`/boards/${rel}${d.name}`, fs.readFileSync(path.join(dir, d.name)));
    }
  };
  walk(BOARDS, "");
  put("/data/fullflash.bin", fs.readFileSync(opt.flash));
  put("/data/card.img", Buffer.alloc(16 << 20));

  let helloMsg = null, fbs = 0, exitCode = null;
  let status = { vclock: 0n, keyDone: 0, cmdDone: 0, card: -1, cardDone: 0 };
  const stderr = [];
  s.on("message", (ab) => {
    const m = Buffer.from(ab);
    if (m[0] === Q.HELLO) helloMsg = m;
    if (m[0] === Q.FB) { fbs++; s.send(frame(H.FB_CREDIT, Buffer.from([1, 0, 0, 0]))); }
    if (m[0] === Q.STATUS) {
      status = { vclock: m.readBigInt64LE(1), keyDone: m.readUInt32LE(33), cmdDone: m.readUInt32LE(37),
        card: m.readInt32LE(41), cardDone: m.readInt32LE(49) };
    }
  });
  s.on("stderr", (l) => stderr.push(l));
  const exited = new Promise((r) => s.on("exit", (c) => { exitCode = c; r(c); }));
  const until = async (pred, ms) => {
    for (const end = Date.now() + ms; !pred() && Date.now() < end && exitCode === null;) await sleep(50);
    return pred();
  };

  const t1 = Date.now();
  await s.launch({ qemu: opt.qemu, caps: hello.caps, argv: ARGV, env: ENV, audio: "none" });
  const want = BigInt(Number(opt.secs) * 1e9);
  await until(() => status.vclock > want, 240000);
  check("run: HELLO, frames, STATUS", helloMsg && fbs > 0 && status.vclock > want,
    `HELLO ${helloMsg?.length ?? 0} B, ${fbs} FB, guest ${(Number(status.vclock) / 1e9).toFixed(1)} s in ${Date.now() - t1} ms`);
  const fileErrors = stderr.filter((l) => /could not open|no such file|invalid name/i.test(l));
  check("run: every file opened", fileErrors.length === 0, fileErrors.slice(0, 2).join(" | "));

  const key = (seq, down, after) => {
    const b = Buffer.alloc(16);
    b.writeUInt32LE(seq, 0);
    b.writeUInt32LE(108, 4);   // linux KEY_DOWN: the S75's NAV_DOWN
    b[8] = down;
    b.writeInt32LE(after, 12);
    return frame(H.KEY, b);
  };
  for (let i = 1; i <= 4; i++) s.send(key(i, i % 2, i === 1 ? -1 : 100000));
  await until(() => status.keyDone === 4, 10000);
  check("KEY: four timed edges handed over", status.keyDone === 4, `key_seq_done ${status.keyDone}`);

  if (hello.caps & CAP.PAUSE) {
    // the host's PAUSE (the page's Pause): STATUS stops with the clock it
    // stopped at, and off brings both back. The page may not send it as is.
    let refused = null;
    try {
      s.send(frame(H.PAUSE, Buffer.from([1])));
    } catch (e) {
      refused = e.message;
    }
    // the last STATUS, the stopped clock's, comes with qemu's next console
    // poll, up to 500 ms apart on a still screen: 580 ms after PAUSE here,
    // past the 500 ms this once waited
    s.pause(true);
    await sleep(1200);
    const v0 = status.vclock;
    await sleep(2000);
    const held = status.vclock - v0;
    s.pause(false);
    const ran = await until(() => status.vclock > v0 + 500000000n, 10000);
    check("PAUSE: the host's holds the guest clock, off runs it; the page's own is refused", refused && held === 0n && ran,
      `${(Number(held) / 1e9).toFixed(3)} guest s in 2 s paused, then ${(Number(status.vclock - v0) / 1e9).toFixed(2)} s; ${refused ?? "the page's was sent"}`);
  }

  if (hello.caps & CAP.CARD) {
    // qemu counts a command done when it takes it, and the card's eject or
    // insert once it has happened (card_done); the phone's card state
    // (card_state) comes back to what it was once it has the card again
    const state0 = status.card, done0 = status.cardDone, said = stderr.length;
    s.card(1, 1);
    const out = await until(() => status.cmdDone === 1 && status.cardDone >= done0 + 1, 10000);
    await sleep(1500);
    s.card(2, 2, "/data/card.img");
    const back = await until(() => status.cmdDone === 2 && status.cardDone >= done0 + 2 && status.card === state0, 20000);
    const lines = stderr.slice(said);
    check("CARD: ejected, then inserted by its run path", out && back && lines.length === 0,
      `card_state ${state0} -> ${status.card}, card_done ${done0} -> ${status.cardDone} ${lines.slice(-1).join("")}`);
    let refused = null;
    try {
      s.send(frame(H.CARD, Buffer.concat([Buffer.from([3, 0, 0, 0, 2, 0, 0, 0]), Buffer.from(opt.flash)])));
    } catch (e) {
      refused = e.message;
    }
    check("CARD: one the page builds itself is refused", refused, refused ?? "sent");
  }

  s.send(frame(H.QUIT));
  const code = await Promise.race([exited, sleep(20000).then(() => "none in 20 s")]);
  check("QUIT: exit 0", code === 0, `exit ${code}`);
  const files = s.dataFiles();
  const left = fs.readFileSync(path.join(s.runDir, "data", "fullflash.bin"));
  const pieces = [];
  for await (const p of s.pieces("/data/fullflash.bin")) pieces.push(p);
  const got = Buffer.concat(pieces.map((p) => Buffer.from(p.bytes)));
  const inOrder = pieces.every((p, i) => p.size === left.length && p.at === (i ? pieces[i - 1].at + pieces[i - 1].bytes.byteLength : 0));
  check("files back: the run's /data, the fullflash through pieces()",
    files.includes("/data/fullflash.bin") && files.includes("/data/card.img") && inOrder && got.equals(left),
    `${files.join(" ")}; fullflash ${got.length} of ${left.length} bytes in ${pieces.length} pieces${got.equals(left) ? "" : ", not the same bytes"}`);
  s.dispose();
  check("dispose: the run directory goes", !fs.existsSync(s.runDir), s.runDir);
} finally {
  session?.dispose();
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`desktop bridge, ${opt.qemu}`);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(w)}  ${r.detail}`);
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
