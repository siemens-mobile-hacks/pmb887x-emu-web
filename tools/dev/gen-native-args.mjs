// Writes tests/fixtures/native-args.json: the command line the page builds
// for a native run (site/app.js boot(), site/engine/engine-native.js nativeOptions)
// made the run's by platforms/desktop/bridge.mjs, and the messages the page may send
// qemu as they are (pageMessage), in the cases both of its implementations
// are held to. tests/unit/native-args-vectors.test.mjs runs
// them through bridge.mjs, platforms/android/app/src/test (BridgeTest.kt) through
// Bridge.kt. After a deliberate change to bridge.mjs, run this, read the diff
// through, and port the change to Bridge.kt.
//
//   node tools/dev/gen-native-args.mjs [out]   (default: tests/fixtures/native-args.json)
import fs from "node:fs";
import { CAP, frame, H, nativeArgs, pageMessage, runPath } from "../../platforms/desktop/bridge.mjs";
import { ROOT } from "../lib/root.mjs";

const RUN = "/tmp/run";
const LINK = ["-chardev", "socket,id=pg,path=/tmp/run/pg.sock"];
const CAPS = {
  ALL: 0x7ff,
  // ui's qemu (qemu-native/, the apps'): KEYS_TIMED, ACCESSORY, MUTE, REC_AUDIO, PAUSE
  UI: 0x703,
};
const recipe = {
  argv: [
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
  ],
  env: {
    PMB887X_BOARD: "/boards/siemens-s75.toml", PMB887X_STARTUP: "ONLINE",
    PMB887X_FLASH0_OTP0: "1F2E3D4C00000000", PMB887X_FLASH0_OTP1: "4910452032375318FF",
  },
};
const cases = [
  { name: "this fork's qemu, the page plays the sound (Android)", caps: "ALL", audio: "none" },
  { name: "this fork's qemu, qemu plays it (desktop)", caps: "ALL", audio: "pa" },
  { name: "ui's qemu: what it lacks is left out, qemu picks the audio", caps: "UI" },
  { name: "a comma in the run directory is doubled for qemu", caps: "ALL", runDir: "/tmp/a,b", argv: ["-drive", "if=pflash,format=raw,file=/data/fullflash.bin"], env: {} },
  { name: "a plain S65: no cell, no card", caps: "ALL", audio: "none", argv: [
    "-accel", "tcg,vcpu-timers=on", "-machine", "pmb887x",
    "-drive", "if=pflash,format=raw,file=/data/fullflash.bin",
    "-chardev", "page-serial,id=pgser", "-serial", "chardev:pgser",
    "-monitor", "none", "-parallel", "none"], env: { PMB887X_BOARD: "/boards/siemens-s65.toml" } },
  { name: "-plugin is refused", caps: "ALL", argv: [...recipe.argv, "-plugin", "/tmp/x.so"], throws: "-plugin" },
  { name: "a drive out of /data is refused", caps: "ALL", argv: ["-drive", "if=pflash,format=raw,file=/data/../../etc/passwd"], env: {}, throws: "-drive" },
  { name: "another machine is refused", caps: "ALL", argv: ["-machine", "virt"], env: {}, throws: "-machine" },
  { name: "the display is the host's: the page's is refused", caps: "ALL", argv: ["-display", "page,chardev=pg"], env: {}, throws: "-display" },
  { name: "the sound is the host's: the page's is refused", caps: "ALL", argv: ["-audio", "pa"], env: {}, throws: "-audio" },
  { name: "the wasm engine's display is refused", caps: "ALL", argv: ["-display", "wasm"], env: {}, throws: "-display" },
  { name: "the wasm engine's cell is refused", caps: "ALL", argv: ["-netdev", "hubport,id=net0,hubid=0"], env: {}, throws: "-netdev" },
  { name: "a chardev of the page's own is refused", caps: "ALL", argv: ["-chardev", "socket,id=pg2,path=/tmp/x.sock"], env: {}, throws: "-chardev" },
  { name: "an accel option with spaces is refused", caps: "ALL", argv: ["-accel", "tcg,x=a b"], env: {}, throws: "-accel" },
  { name: "a serial file is refused", caps: "ALL", argv: ["-serial", "file:/serial.log"], env: {}, throws: "-serial" },
  { name: "an rtc other than a fixed start is refused", caps: "ALL", argv: ["-rtc", "base=localtime,clock=vm"], env: {}, throws: "-rtc" },
  { name: "a monitor is refused", caps: "ALL", argv: ["-monitor", "stdio"], env: {}, throws: "-monitor" },
  { name: "an argument that is not a string is refused", caps: "ALL", argv: ["-machine", 7], env: {}, throws: "bad argument at 0" },
  { name: "an option without its value is refused", caps: "ALL", argv: ["-machine"], env: {}, throws: "bad argument at 0" },
  { name: "LD_PRELOAD is refused", caps: "ALL", argv: [], env: { LD_PRELOAD: "/tmp/x.so" }, throws: "LD_PRELOAD" },
  { name: "a board out of /boards is refused", caps: "ALL", argv: [], env: { PMB887X_BOARD: "/etc/passwd" }, throws: "not a run file" },
  { name: "a startup mode that is not a word is refused", caps: "ALL", argv: [], env: { PMB887X_STARTUP: "ON LINE" }, throws: "PMB887X_STARTUP" },
  { name: "an OTP that is not hex is refused", caps: "ALL", argv: [], env: { PMB887X_FLASH0_OTP0: "xyz" }, throws: "PMB887X_FLASH0_OTP0" },
  { name: "the wasm64 backend's variables are refused", caps: "ALL", argv: [], env: { W64_LOCKSTEP: "1" }, throws: "W64_LOCKSTEP" },
  { name: "dev lets an experiment through", caps: "ALL", dev: true,
    argv: ["-plugin", "x.so"], env: { QEMU_COSTACK: "1", W64_LOCKSTEP: "1" } },
];
const out = [];
for (const c of cases) {
  const argv = c.argv ?? recipe.argv, env = c.env ?? recipe.env;
  const runDir = c.runDir ?? RUN;
  const link = runDir === RUN ? LINK : ["-chardev", `socket,id=pg,path=${runDir.replaceAll(",", ",,")}/pg.sock`];
  const v = { name: c.name, caps: c.caps };
  if (c.runDir) v.runDir = c.runDir;
  if (c.argv) v.argv = c.argv;
  if (c.env) v.env = c.env;
  if (c.audio) v.audio = c.audio;
  if (c.dev) v.dev = true;
  if (c.runDir) v.link = link;
  try {
    const r = nativeArgs(argv, env, { caps: CAPS[c.caps], runDir, link, audio: c.audio ?? null, dev: !!c.dev });
    if (c.throws) throw new Error(`${c.name}: did not throw`);
    v.args = r.args;
    v.qenv = r.env;
  } catch (e) {
    if (!c.throws) throw e;
    if (!e.message.includes(c.throws)) throw new Error(`${c.name}: ${e.message}`);
    v.throws = c.throws;
  }
  out.push(v);
}
const paths = [];
for (const p of ["/boards/./include/x.toml", "/boards/siemens-s75.toml", "/data/fullflash.bin.cfi-efa", "/data//card.img"]) {
  paths.push({ path: p, file: runPath(RUN, p).slice(RUN.length + 1) });
}
for (const p of ["/data/../x", "/data/..\\..\\x.bat", "/data/a\\b", "/data/C:x", "/etc/passwd", "/data/", "/data/.hidden", "data/x", "/boards", 7, null]) {
  let threw = false;
  try { runPath(RUN, p); } catch { threw = true; }
  if (!threw) throw new Error(`runPath ${p} did not throw`);
  paths.push({ path: p, throws: true });
}
// what the page may send qemu as it is (bridge.mjs pageMessage)
const msgs = [];
const key = frame(H.KEY, Buffer.alloc(16));
const card = frame(H.CARD, Buffer.concat([Buffer.from([1, 0, 0, 0, 2, 0, 0, 0]), Buffer.from("/home/u/.bashrc")]));
const badLength = Buffer.from(key);
badLength.writeUInt32LE(5, 0);
for (const [name, b] of [
  ["KEY", key], ["FB_CREDIT", frame(H.FB_CREDIT, Buffer.from([1, 0, 0, 0]))], ["QUIT", frame(H.QUIT)],
  ["ACCESSORY", frame(H.ACCESSORY, Buffer.from([1, 0, 0, 0, 0x68]))], ["MIC", frame(H.MIC, Buffer.alloc(4))],
  ["MUTE", frame(H.MUTE, Buffer.from([1]))], ["CHAN", frame(H.CHAN, Buffer.from([1, 0x41]))],
  ["CHAN_OPEN", frame(H.CHAN_OPEN, Buffer.from([1, 1]))], ["REC", frame(H.REC, Buffer.from([1]))],
  ["CARD: a path is the host's to give", card], ["PAUSE: the host's", frame(0x8b, Buffer.from([1]))],
  ["a type qemu does not know", frame(0x8c)], ["a qemu message", frame(0x01, Buffer.alloc(8))],
  ["a KEY with a CARD behind it", Buffer.concat([key, card])], ["a length that is not the buffer's", badLength],
  ["a length word alone", Buffer.from([1, 0, 0, 0])], ["nothing", Buffer.alloc(0)],
]) {
  let ok = true;
  try { pageMessage(b); } catch { ok = false; }
  msgs.push({ name, hex: b.toString("hex"), ok });
}
const doc = {
  about: "The command line the page builds for a native run (site/app.js boot(), site/engine/engine-native.js nativeOptions) made the run's, and the messages the page may send qemu as they are: platforms/desktop/bridge.mjs nativeArgs, runPath and pageMessage, and platforms/android/.../Bridge.kt, which tests/unit/native-args-vectors.test.mjs and platforms/android/app/src/test check against these. Written by tools/dev/gen-native-args.mjs from bridge.mjs, then read through.",
  runDir: RUN,
  link: LINK,
  caps: CAPS,
  recipe,
  cases: out,
  runPath: paths,
  pageMessages: msgs,
};
const to = process.argv[2] ?? `${ROOT}/tests/fixtures/native-args.json`;
fs.writeFileSync(to, JSON.stringify(doc, null, 2) + "\n");
console.log(out.length, "cases,", paths.length, "paths,", msgs.length, "page messages");
