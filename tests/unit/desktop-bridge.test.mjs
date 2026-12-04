import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { CAP, Deframer, frame, H, nativeArgs, pageMessage, Q, runPath, Session, sweepRuns, tcpLink } from "../../platforms/desktop/bridge.mjs";

const RUN = path.join(path.sep, "tmp", "run");
const LINK = ["-chardev", "socket,id=pg,path=/tmp/run/pg.sock"];
const ALL = Object.values(CAP).reduce((a, b) => a | b, 0);
// upstream's qemu with -display page: no fork features
const UPSTREAM = CAP.KEYS_TIMED | CAP.ACCESSORY | CAP.MUTE;

// what site/app.js boot() builds for a native run (engine-native.js
// nativeOptions) of a GSM board with the relay, a card, a virtual SIM and an
// accessory, started in 2007
const PAGE_ARGV = [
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
  "-device", "gsm-sim,operator=25001,imsi=250010000012345",
  "-global", "accessory-connector.accessory=headset",
  "-drive", "if=sd,format=raw,file=/data/card.img", "-object", "pmb887x-card-assist,id=card",
  "-debug-channels", "log=dsp,io=dsp",
];
const PAGE_ENV = {
  PMB887X_BOARD: "/boards/siemens-s75.toml", PMB887X_STARTUP: "ONLINE",
  PMB887X_FLASH0_OTP0: "1F2E3D4C00000000", PMB887X_FLASH0_OTP1: "4910452032375318FF",
};

const at = (args, opt) => args.flatMap((a, i) => (a === opt ? [args[i + 1]] : []));

test("desktop bridge: the page's command line runs on this fork's qemu, the host's display and sound first", () => {
  const { args, env } = nativeArgs(PAGE_ARGV, PAGE_ENV, { caps: ALL, runDir: RUN, link: LINK, audio: "pa" });
  assert.deepEqual(args.slice(0, 6), ["-display", "page,chardev=pg", ...LINK, "-audio", "pa"]);
  assert.deepEqual(at(args, "-display"), ["page,chardev=pg"]);
  assert.deepEqual(at(args, "-chardev"), ["socket,id=pg,path=/tmp/run/pg.sock", "page-relay,id=gsmrelay", "page-serial,id=pgser"]);
  assert.deepEqual(at(args, "-audio"), ["pa"]);
  assert.deepEqual(at(args, "-accel"), [PAGE_ARGV[1]]);
  assert.deepEqual(at(args, "-netdev"), ["user,id=net0"]);
  assert.deepEqual(at(args, "-object"), ["gsm-bts,id=gsm0,netdev=net0,relay=gsmrelay", "pmb887x-card-assist,id=card"]);
  assert.deepEqual(at(args, "-drive"), [
    `if=pflash,format=raw,file=${path.join(RUN, "data", "fullflash.bin")}`,
    `if=sd,format=raw,file=${path.join(RUN, "data", "card.img")}`,
  ]);
  assert.deepEqual(at(args, "-serial"), ["chardev:pgser"]);
  assert.deepEqual(at(args, "-global"), ["accessory-connector.accessory=headset"]);
  assert.deepEqual(at(args, "-rtc"), ["base=2007-12-04T12:09:00"]);
  assert.equal(env.PMB887X_BOARD, path.join(RUN, "boards", "siemens-s75.toml"));
  assert.equal(env.PMB887X_FLASH0_OTP1, PAGE_ENV.PMB887X_FLASH0_OTP1);
});

test("desktop bridge: what upstream's qemu lacks is left out of the run", () => {
  const { args } = nativeArgs(PAGE_ARGV, PAGE_ENV, { caps: UPSTREAM, runDir: RUN, link: LINK });
  assert.deepEqual(at(args, "-accel"), ["tcg,thread=multi,vcpu-timers=on,cross-page-links=on"]);
  assert.deepEqual(at(args, "-chardev"), ["socket,id=pg,path=/tmp/run/pg.sock", "page-serial,id=pgser"]);
  assert.deepEqual(at(args, "-object"), ["gsm-bts,id=gsm0,netdev=net0"]);
  // no -audio value for this host: qemu picks its own driver
  assert.deepEqual(at(args, "-audio"), []);
});

test("desktop bridge: anything boot() does not build is refused, unless dev", () => {
  const opts = { caps: ALL, runDir: RUN, link: LINK };
  assert.throws(() => nativeArgs([...PAGE_ARGV, "-plugin", "/tmp/x.so"], PAGE_ENV, opts), /-plugin/);
  assert.throws(() => nativeArgs(["-drive", "if=pflash,format=raw,file=/data/../../etc/passwd"], {}, opts), /-drive/);
  assert.throws(() => nativeArgs(["-machine", "virt"], {}, opts), /-machine/);
  assert.throws(() => nativeArgs(["-rtc", "base=localtime,clock=vm"], {}, opts), /-rtc/);
  assert.throws(() => nativeArgs([], { LD_PRELOAD: "/tmp/x.so" }, opts), /LD_PRELOAD/);
  assert.throws(() => nativeArgs([], { PMB887X_BOARD: "/etc/passwd" }, opts), /not a run file/);
  // the display and the sound are the host's; the wasm engine's options are not a native run's
  assert.throws(() => nativeArgs(["-display", "wasm"], {}, opts), /-display/);
  assert.throws(() => nativeArgs(["-audio", "wasm,out.frequency=48000"], {}, opts), /-audio/);
  assert.throws(() => nativeArgs(["-serial", "file:/serial.log"], {}, opts), /-serial/);
  assert.throws(() => nativeArgs([], { W64_LOCKSTEP: "1" }, opts), /W64_LOCKSTEP/);
  const { args, env } = nativeArgs(["-plugin", "x.so"], { QEMU_COSTACK: "1", W64_LOCKSTEP: "1" }, { ...opts, dev: true });
  assert.deepEqual(args, ["-display", "page,chardev=pg", ...LINK, "-plugin", "x.so"]);
  assert.deepEqual(env, { QEMU_COSTACK: "1", W64_LOCKSTEP: "1" });
});

test("desktop bridge: messages are framed with their length and split back out of any chunking", () => {
  const a = frame(0x81, Buffer.from([1, 2, 3]));
  assert.deepEqual([...a], [4, 0, 0, 0, 0x81, 1, 2, 3]);
  const b = frame(0x03, Buffer.alloc(64, 7));
  const got = [];
  const d = new Deframer((m) => got.push(Buffer.from(m)));
  const all = Buffer.concat([a, b, frame(0x83)]);
  for (let i = 0; i < all.length; i += 3) d.push(all.subarray(i, i + 3));
  assert.deepEqual(got.map((m) => m[0]), [0x81, 0x03, 0x83]);
  assert.equal(got[1].length, 65);
  assert.throws(() => new Deframer(() => {}).push(Buffer.from([0, 0, 0, 0])), /0 bytes/);
});

test("desktop bridge: a run file is a plain name under /boards or /data, whatever the host's separators", () => {
  assert.equal(runPath(RUN, "/boards/./include/x.toml"), path.join(RUN, "boards", "include", "x.toml"));
  assert.equal(runPath(RUN, "/data/fullflash.bin.cfi-efa"), path.join(RUN, "data", "fullflash.bin.cfi-efa"));
  for (const bad of ["/data/../x", "/data/..\\..\\x.bat", "/data/a\\b", "/data/C:x", "/etc/passwd", "/data/", "/data/.hidden", 7]) {
    assert.throws(() => runPath(RUN, bad), /not a run file/, String(bad));
  }
});

test("desktop bridge: files go into the run directory and come back in pieces, the empty one too", async () => {
  const s = Session.create({ tmpRoot: os.tmpdir() });
  try {
    const flash = Uint8Array.from({ length: 10 }, (_, i) => i);
    s.put("/data/fullflash.bin", 0, flash.subarray(0, 6));
    s.put("/data/fullflash.bin", 6, flash.subarray(6));
    s.put("/data/empty.img", 0, new Uint8Array(0));
    s.put("/boards/./include/a.toml", 0, new TextEncoder().encode("x"));
    assert.deepEqual(s.dataFiles().sort(), ["/data/empty.img", "/data/fullflash.bin"]);
    const got = [];
    for await (const p of s.pieces("/data/fullflash.bin", 4)) got.push([p.at, p.size, [...new Uint8Array(p.bytes)]]);
    assert.deepEqual(got, [[0, 10, [0, 1, 2, 3]], [4, 10, [4, 5, 6, 7]], [8, 10, [8, 9]]]);
    const empty = [];
    for await (const p of s.pieces("/data/empty.img")) empty.push([p.at, p.size, p.bytes.byteLength]);
    assert.deepEqual(empty, [[0, 0, 0]]);
  } finally {
    s.dispose();
  }
  assert.equal(fs.existsSync(s.runDir), false);
});

test("desktop bridge: Windows' TCP link is the connection whose HELLO ends with the run's token", async () => {
  const link = await tcpLink();
  const port = Number(/port=(\d+)/.exec(link.args.join(" "))[1]);
  const token = /data=([0-9a-f]+)/.exec(link.args.join(" "))[1];
  assert.equal(link.display, "page,chardev=pg,token-secret=pgtoken");
  const hello = (t) => frame(Q.HELLO, Buffer.concat([Buffer.from([1, 0, 0, 0, 0xff, 0x07, 0, 0]), Buffer.from(t)]));
  const dial = (bytes) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(bytes));
    s.on("error", () => {});
    return { s, closed: new Promise((r) => s.on("close", r)) };
  };
  await dial(hello("0".repeat(token.length))).closed;
  await dial(frame(Q.FB, Buffer.alloc(40))).closed;
  const rest = frame(Q.STATUS, Buffer.alloc(64, 7));
  const right = dial(Buffer.concat([hello(token), rest]));
  const sock = await link.connected;
  const got = [];
  sock.on("data", (c) => got.push(c));
  sock.resume();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(Buffer.concat(got), Buffer.concat([hello(token), rest]));
  await dial(hello(token)).closed;
  right.s.destroy();
  link.close();
});

test("desktop bridge: a connection that has not said HELLO waits while the run lasts, and goes with the link", async () => {
  const link = await tcpLink();
  const port = Number(/port=(\d+)/.exec(link.args.join(" "))[1]);
  const token = /data=([0-9a-f]+)/.exec(link.args.join(" "))[1];
  const dial = () => {
    const s = net.connect(port, "127.0.0.1");
    s.on("error", () => {});
    return { s, closed: new Promise((r) => s.on("close", r)) };
  };
  // qemu connects at once and says HELLO once its machine is up
  const slow = dial();
  const idle = dial();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(slow.s.destroyed, false);
  slow.s.write(frame(Q.HELLO, Buffer.concat([Buffer.from([1, 0, 0, 0, 0xff, 0x07, 0, 0]), Buffer.from(token)])));
  const sock = await link.connected;
  await idle.closed;
  // the run's end: what is left waiting goes too
  const late = dial();
  await late.closed;
  sock.destroy();
  link.close();
});

test("desktop bridge: the page sends qemu only whole messages of its own types", () => {
  const ok = (type, n = 1) => frame(type, Buffer.alloc(n));
  for (const t of [H.KEY, H.FB_CREDIT, H.QUIT, H.ACCESSORY, H.MIC, H.MUTE, H.CHAN, H.CHAN_OPEN, H.REC]) {
    const b = ok(t, 4);
    assert.deepEqual(pageMessage(new Uint8Array(b).buffer), b, `0x${t.toString(16)}`);
  }
  // CARD names a file qemu opens, PAUSE is the host's
  const card = frame(H.CARD, Buffer.concat([Buffer.from([1, 0, 0, 0, 2, 0, 0, 0]), Buffer.from("/home/u/.bashrc")]));
  assert.throws(() => pageMessage(card), /type 0x85/);
  assert.throws(() => pageMessage(ok(0x8b)), /type 0x8b/);
  // a second message behind a first, or a length that is not the buffer's
  assert.throws(() => pageMessage(Buffer.concat([ok(H.KEY, 16), card])), /not a message/);
  const short = ok(H.KEY, 16);
  short.writeUInt32LE(5, 0);
  assert.throws(() => pageMessage(short), /not a message/);
  assert.throws(() => pageMessage(Buffer.from([1, 0, 0, 0])), /not a message/);
  assert.throws(() => pageMessage("KEY"), /not a message/);
  // the session takes from the page what pageMessage does, and builds CARD itself
  const s = Session.create();
  try {
    assert.throws(() => s.send(card), /type 0x85/);
    s.send(ok(H.KEY, 16));
    s.card(1, 2, "/data/card.img");
    assert.deepEqual(s.pending.map((b) => b[4]), [H.KEY, H.CARD]);
    assert.throws(() => s.card(2, 2, "/home/u/.bashrc"), /not a run file/);
  } finally {
    s.dispose();
  }
});

test("desktop bridge: the directories of an app that is gone are swept, a live one's and a stranger's stay", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-sweep-"));
  try {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
    const mk = (name, owner) => {
      fs.mkdirSync(path.join(root, name, "data"), { recursive: true });
      fs.writeFileSync(path.join(root, name, "data", "fullflash.bin"), "x");
      if (owner != null) fs.writeFileSync(path.join(root, name, ".owner"), String(owner));
    };
    mk("pmb887x-run-dead", dead);
    mk("pmb887x-probe-dead", dead);
    mk("pmb887x-run-live", process.pid);
    mk("pmb887x-run-stranger", null);
    mk("other-dead", dead);
    sweepRuns([root]);
    assert.deepEqual(fs.readdirSync(root).sort(), ["other-dead", "pmb887x-run-live", "pmb887x-run-stranger"]);
    const s = Session.create({ tmpRoot: root });
    assert.equal(fs.readFileSync(path.join(s.runDir, ".owner"), "utf8"), String(process.pid));
    assert.deepEqual(s.dataFiles(), []);
    s.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
