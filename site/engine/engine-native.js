// The emulator engine as a native qemu run by a shell: the desktop's
// (platforms/desktop/) or the Android app's (platforms/android/). It has the members app.js
// drives an engine by (doc/architecture.md, "The engine"; engine-wasm.js is
// the other one), and turns them into doc/page-protocol.md's messages, which
// the shell's bridge relays to qemu's -display page over a MessagePort
// (desktop) or a WebMessagePort (Android, native-link.js).
//
// What the qemu cannot do is left out of the engine: app.js checks for a
// member before it offers what needs it, so a qemu without card assist, the
// mic or the cell's state (upstream's) runs with those parts gone from the
// UI. Only imported where the shell is there (app.js NATIVE).

export const nativeHost = globalThis.pmbNative ?? null;

// The options of qemu's command line that name this engine's own devices
// (engine-wasm.js wasmOptions has the other engine's). The display and the
// sound are the shell's: its bridge adds the display's link and its audio.
export const nativeOptions = {
  display: [],
  audio: () => [],
  // qemu's own slirp
  cellNet: ["-netdev", "user,id=net0"],
  relay: ["-chardev", "page-relay,id=gsmrelay"],
  // CHAN 0, kept where tapSerial() says
  serial: () => ["-chardev", "page-serial,id=pgser", "-serial", "chardev:pgser"],
};

// HELLO caps (doc/page-protocol.md)
export const CAP = {
  KEYS_TIMED: 0x1, ACCESSORY: 0x2, CARD: 0x4, MIC: 0x8, RELAY: 0x10,
  GSM_STATE: 0x20, BANKED: 0x40, HALTS: 0x80, MUTE: 0x100, REC_AUDIO: 0x200,
  // the host builds PAUSE: the page asks for it ({ t: "pause" }), and the
  // Android app pauses qemu while off screen besides
  PAUSE: 0x400,
};

const Q_HELLO = 0x01, Q_FB = 0x02, Q_STATUS = 0x03, Q_CHAN = 0x04, Q_REC_AUDIO = 0x05;
const H_KEY = 0x81, H_FB_CREDIT = 0x82, H_QUIT = 0x83, H_ACCESSORY = 0x84,
  H_MIC = 0x86, H_MUTE = 0x87, H_REC = 0x8a;
const REC_END = 0x1;   // REC_AUDIO flags: the output voice stopped
const PROTOCOL_VERSION = 1;
const CHAN_SERIAL = 0;
// files cross the port in pieces: one IPC message has a size limit, and a
// card image can be 2 GiB
const PIECE = 8 << 20;
// Pieces on their way to the host at once: it answers each with "took" once
// written, so a card image of a gigabyte is never in its memory whole (the
// Android app's Java heap is a few hundred MB)
const PUTS_IN_FLIGHT = 2;
const CARD_EJECT = 1, CARD_INSERT = 2, CARD_UNMOUNT = 3;
const MIC_SAMPLES = 2048;   // per MIC, as the wasm build's buffer holds
const SERIAL_LOG = "/serial.log";   // app.js SERIAL_PATH, until tapSerial() names it

const enc = new TextEncoder();

let capsP = null;
// what the shell's qemu can do: { version, caps } once per page (the bridge
// probes the binary), null when there is no shell. The Android shell adds
// link: "webmessage" (its port carries strings and ArrayBuffers only),
// pageAudio (the page plays qemu's mix, which qemu streams as REC_AUDIO) and
// host (what the UI calls the machine qemu runs on). Each shell adds shell,
// its own name ("electron", "android"), for the UI's words about the app.
export function nativeCaps() {
  if (!nativeHost) return Promise.resolve(null);
  // a shell answers { error } for a qemu that cannot start, with `words`
  // when it can say why in a user's terms
  return (capsP ??= Promise.resolve(nativeHost.caps()).then((info) => {
    if (info?.error) throw Object.assign(new Error(info.error), { words: info.words ?? null });
    return info;
  }).catch((e) => {
    capsP = null;
    throw e;
  }));
}

// a MessagePort to a new bridge session. Electron's preload posts it to the
// window (a port cannot cross contextBridge); the Android shell's open()
// resolves to its WebMessagePort, which native-link.js makes one.
async function openPort(info) {
  if (info.link === "webmessage") {
    const { linkPort } = await import("./native-link.js");
    return linkPort(await nativeHost.open());
  }
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const onMsg = (e) => {
      if (e.source !== window || e.data?.pmbPort !== id || !e.ports?.[0]) return;
      removeEventListener("message", onMsg);
      resolve(e.ports[0]);
    };
    addEventListener("message", onMsg);
    nativeHost.open(id);
  });
}

// a file of the run as the page has it: bytes[0, size), room to grow for
// the serial log
const file = (bytes) => ({ bytes, size: bytes.length });

function append(f, data) {
  const end = f.size + data.length;
  if (end > f.bytes.length) {
    const grown = new Uint8Array(Math.max(end, f.bytes.length * 2, 4096));
    grown.set(f.bytes.subarray(0, f.size));
    f.bytes = grown;
  }
  f.bytes.set(data, f.size);
  f.size = end;
}

const enoent = (path) => Object.assign(new Error(`${path}: no such file`), { code: "ENOENT", errno: 44 });

function message(type, size) {
  const buf = new ArrayBuffer(5 + size);
  const v = new DataView(buf);
  v.setUint32(0, 1 + size, true);
  v.setUint8(4, type);
  return { buf, v, u8: new Uint8Array(buf) };
}

export class NativeEngine {
  constructor(port, caps, opts, info = {}) {
    this.kind = "native";
    this.port = port;
    this.caps = caps;
    this.opts = opts;
    // the page plays the sound (Android): qemu streams its mix as REC_AUDIO
    this.pageAudio = !!info.pageAudio && (caps & CAP.REC_AUDIO) !== 0;
    // the cell's IP side is qemu's own slirp: no frames come to the page
    this.netLocal = true;
    this.recOn = false;        // the last REC asked for, sent once live
    this.audioSink = null;     // (message, transfer) for REC_AUDIO, from app.js
    // Files under /data and /boards go to the run directory when the run
    // starts; a /data file written during the run goes there at once (the
    // card image before an insert). They come back when the run ends, so
    // Restart and the downloads read them as they do on wasm.
    this.files = new Map();
    this.putSize = new Map();  // a /data file written during the run -> its size
    this.env = {};
    this.serialPath = SERIAL_LOG;   // CHAN 0, the guest's serial port
    this.onSerialBytes = null;
    this.live = false;         // HELLO is in: the machine exists
    this.running = false;      // started and not yet exited
    this.exited = false;
    this.muted = null;         // the last MUTE asked for, sent once live
    this.outQ = [];            // messages behind the puts in flight, made when sent
    this.putsOut = 0;
    this.fb = { w: 0, h: 0, dirty: 0, px: new Uint32Array(0), u8: new Uint8Array(0) };
    this.st = {
      vclock: 0, fbUpdates: 0, halts: 0, keyLastAt: 0, keySeqDone: 0, cmdSeqDone: 0,
      cardState: -1, cardWrites: 0, cardDone: 0, cardUnmount: 0, gsm: 0, banked: 0,
    };
    this.keySeq = 0;
    this.cmdSeq = 0;
    this.cardSeq = 0;          // the last CARD command: older card fields are stale
    this.reads = new Map();
    this.readId = 0;
    this.incoming = new Map();  // "id:path" -> the file its pieces fill
    this.killing = false;
    this.startSent = false;
    this.startedP = new Promise((resolve, reject) => { this.startedOk = resolve; this.startedFail = reject; });
    this.exitedP = new Promise((resolve) => { this.exitedOk = resolve; });
    this.defineMembers();
    port.onmessage = (e) => this.onMessage(e.data);
    port.start?.();
  }

  // what the engine has beyond the core, as far as the caps go
  defineMembers() {
    const has = (bit) => (this.caps & bit) !== 0;
    const st = this.st;
    if (has(CAP.KEYS_TIMED)) {
      Object.assign(this, {
        sendKeyAfter: (lnx, down, us) => this.key(lnx, down, us),
        // a STATUS older than the last KEY can never make the queue look empty
        keysQueued: () => Math.max(0, this.keySeq - st.keySeqDone),
        keyLastAt: () => st.keyLastAt,
      });
    }
    if (has(CAP.BANKED)) this.clockBanked = () => !!st.banked;
    if (has(CAP.HALTS)) this.halts = () => st.halts;
    if (has(CAP.GSM_STATE)) this.gsmState = () => Math.max(0, st.gsm);
    if (has(CAP.ACCESSORY)) {
      this.accessoryPlug = (name) => {
        const b = enc.encode(name);
        const m = message(H_ACCESSORY, 4 + b.length);
        m.v.setUint32(5, ++this.cmdSeq, true);
        m.u8.set(b, 9);
        this.send(m.buf);
      };
    }
    if (has(CAP.CARD)) {
      Object.assign(this, {
        cardWrites: () => st.cardWrites,
        cardState: () => st.cardState,
        cardDone: () => st.cardDone,
        cardUnmountState: () => st.cardUnmount,
        cardEject: () => this.card(CARD_EJECT),
        cardInsert: (path) => this.card(CARD_INSERT, path),
        // pending at once, as wasm_card_unmount sets it on the caller's thread
        cardUnmount: () => { st.cardUnmount = 1; this.card(CARD_UNMOUNT); },
      });
    }
    if (has(CAP.MIC)) {
      this.micPut = (samples) => {
        if (!this.live) return 0;
        const count = Math.min(samples.length, MIC_SAMPLES);
        const m = message(H_MIC, count * 2);
        m.u8.set(new Uint8Array(samples.buffer, samples.byteOffset, count * 2), 5);
        this.send(m.buf);
        return count;
      };
    }
    // where the page plays the sound, the page mutes it
    if (has(CAP.MUTE) && !this.pageAudio) this.setMuted = (on) => this.mute(on);
    if (has(CAP.PAUSE)) {
      this.setPaused = (on) => {
        if (!this.running) return false;
        this.port.postMessage({ t: "pause", on: !!on });
        return true;
      };
    }
    if (has(CAP.REC_AUDIO)) {
      this.setRec = (on) => this.rec(on);
      this.setAudioSink = (fn) => { this.audioSink = fn; };
    }
  }

  vclock() { return this.st.vclock; }
  fbUpdates() { return this.st.fbUpdates; }
  quit() { this.send(message(H_QUIT, 0).buf); }
  sendKey(lnx, down) { this.key(lnx, down, -1); }

  fbTakeDirty() {
    const d = this.fb.dirty;
    this.fb.dirty = 0;
    return d;
  }
  fbWidth() { return this.fb.w; }
  fbHeight() { return this.fb.h; }
  fbStride() { return this.fb.w * 4; }
  // the screen as the frames left it: XRGB8888, at least `words` words
  fbPixels() { return this.fb.px; }

  writeFile(path, data) {
    let bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
    // a view into a bigger buffer (a file untarred from boards.tar) would
    // carry that whole buffer across the port
    if (bytes.byteLength !== bytes.buffer.byteLength) bytes = bytes.slice();
    this.files.set(path, file(bytes));
    if (this.running && path.startsWith("/data/")) {
      this.putSize.set(path, bytes.length);
      this.put(path, bytes, bytes.length);
    }
  }

  // the page's copy, from byte `from` on: what the run left, once it has
  // ended (readRunFile has the run directory's while it runs)
  readFile(path, from = 0) {
    const f = this.files.get(path);
    if (!f) throw enoent(path);
    return f.bytes.slice(from, f.size);
  }

  exists(path) { return this.files.has(path); }

  size(path) {
    const f = this.files.get(path);
    if (!f) throw enoent(path);
    return f.size;
  }

  setEnv(name, value) { this.env[name] = value; }

  // the guest's serial port comes as CHAN 0: kept in `path`, each piece
  // handed to onBytes as it comes
  tapSerial(path, onBytes) {
    this.files.set(path, file(new Uint8Array(0)));
    this.serialPath = path;
    this.onSerialBytes = onBytes;
  }

  send(buf) {
    if (this.running) this.port.postMessage({ t: "q", data: buf });
  }

  // a key before the machine exists is dropped, as the wasm exports drop it
  key(lnx, down, afterUs) {
    if (!this.live) return;
    const m = message(H_KEY, 16);
    m.v.setUint32(5, ++this.keySeq, true);
    m.v.setUint32(9, lnx >>> 0, true);
    m.v.setUint8(13, down ? 1 : 0);
    m.v.setInt32(17, afterUs, true);
    this.send(m.buf);
  }

  card(op, path = "") {
    const seq = this.cardSeq = ++this.cmdSeq;
    // behind the card image's puts
    if (this.running) this.later({ t: "card", seq, op, path });
  }

  mute(on) {
    this.muted = !!on;
    if (!this.live) return;
    const m = message(H_MUTE, 1);
    m.v.setUint8(5, on ? 1 : 0);
    this.send(m.buf);
  }

  rec(on) {
    this.recOn = !!on;
    if (!this.live) return;
    const m = message(H_REC, 1);
    m.v.setUint8(5, on ? 1 : 0);
    this.send(m.buf);
  }

  // REC_AUDIO: u32 frequency, u16 channels, u16 flags, then S16LE frames. The
  // frames go to the worklet in a buffer of their own (an Int16Array needs
  // an even offset; they start at 9 in the message).
  onAudio(v, buf) {
    if (!this.audioSink) return;
    const pcm = buf.slice(9);
    this.audioSink({
      type: "pcm", freq: v.getUint32(1, true), channels: v.getUint16(5, true),
      end: (v.getUint16(7, true) & REC_END) !== 0, pcm,
    }, [pcm]);
  }

  // the run's copy of a file as it is now (the guest writes the flash and the
  // card): the run directory's while the run is on, the one it left after.
  // A killed run's files are the ones it left: they come once it has gone.
  readRunFile(path) {
    if (this.killing && !this.exited) return this.exitedP.then(() => this.readFile(path));
    if (!this.running) return Promise.resolve().then(() => this.readFile(path));
    const id = ++this.readId;
    return new Promise((resolve, reject) => {
      this.reads.set(id, { resolve, reject, path });
      this.later({ t: "read", id, path });
    });
  }

  // resolves once the run has ended and its files are back
  settled() {
    return this.running ? this.exitedP : Promise.resolve();
  }

  put(path, bytes, size) {
    let at = 0;
    do {
      const from = at, end = Math.min(size, at + PIECE);
      this.outQ.push(() => ({ t: "put", path, at: from, bytes: bytes.slice(from, end) }));
      at = end;
    } while (at < size);
    this.pump();
  }

  // a message that keeps its place behind the puts still to go
  later(m) {
    this.outQ.push(() => m);
    this.pump();
  }

  pump() {
    while (this.outQ.length && this.putsOut < PUTS_IN_FLIGHT) {
      const m = this.outQ.shift()();
      if (m.t === "put") this.putsOut++;
      else if (m.t === "start") this.startSent = true;
      this.port.postMessage(m);
    }
  }

  // ahead of the pieces still to go (a card image's can be GiBs): the run is
  // over. One whose start never went has no qemu to answer with its exit.
  kill() {
    if (!this.running) return;
    this.killing = true;
    this.outQ.length = 0;
    this.port.postMessage({ t: "kill" });
    if (!this.startSent) this.onExit(-1);
  }

  // a start that failed: whatever the host started anyway is killed, and
  // nothing of it reaches the page (its exit would end the run after it)
  abandon() {
    // no "took" comes once unwired: the kill goes ahead of what waits
    this.outQ.length = 0;
    this.port.onmessage = null;
    if (this.running) this.port.postMessage({ t: "kill" });
    this.running = this.live = false;
    this.port.close();
  }

  start(argv) {
    this.running = true;
    for (const [path, f] of this.files) {
      if (path.startsWith("/boards/") || path.startsWith("/data/")) this.put(path, f.bytes, f.size);
    }
    this.later({ t: "start", argv, env: { ...this.env } });
  }

  // a piece of a file the bridge sends: id 0 for the run directory's files at
  // the end of the run, else a readRunFile's
  onPiece(m) {
    const key = `${m.id}:${m.path}`;
    let buf = this.incoming.get(key);
    if (!buf) this.incoming.set(key, (buf = new Uint8Array(m.size)));
    buf.set(new Uint8Array(m.bytes), m.at);
    if (m.at + m.bytes.byteLength < m.size) return;
    this.incoming.delete(key);
    if (m.id === 0) {
      // Shorter than the page wrote it: the run ended before its last pieces
      // landed (a card image of Refresh contents, behind a Stop or a kill).
      // The run never had that file whole; the page's copy is the file
      if (buf.length >= (this.putSize.get(m.path) ?? 0)) this.files.set(m.path, file(buf));
      else this.opts.printErr?.(`${m.path}: the run ended before it was written; the page's copy is kept`);
    } else {
      const r = this.reads.get(m.id);
      this.reads.delete(m.id);
      r?.resolve(buf);
    }
  }

  onMessage(m) {
    switch (m?.t) {
      case "q": this.onQemu(m.data); break;
      case "started": this.startedOk(); break;
      case "error":
        this.opts.printErr?.(m.message);
        this.startedFail(new Error(m.message));
        break;
      case "stderr": this.opts.printErr?.(m.line); break;
      case "piece": this.onPiece(m); break;
      // a put written (or refused: an error came first)
      case "took":
        this.putsOut = Math.max(0, this.putsOut - 1);
        this.pump();
        break;
      // a read that found no file
      case "missing": {
        const r = this.reads.get(m.id);
        this.reads.delete(m.id);
        this.incoming.delete(`${m.id}:${m.path}`);
        r?.reject(enoent(m.path));
        break;
      }
      // after the run directory's files, as the run left them
      case "exit": this.onExit(m.code); break;
    }
  }

  onExit(code) {
    if (this.exited) return;
    this.exited = true;
    this.running = this.live = false;
    // a read the run's end cut short gets the file the run left
    for (const r of this.reads.values()) {
      try { r.resolve(this.readFile(r.path)); } catch (e) { r.reject(e); }
    }
    this.reads.clear();
    this.incoming.clear();
    this.outQ.length = 0;
    this.startedOk();   // a qemu that ended while it started has still started
    this.port.close();
    this.exitedOk();
    this.opts.onExit?.(code);
  }

  onQemu(buf) {
    const v = new DataView(buf);
    switch (v.getUint8(0)) {
      case Q_HELLO: {
        const version = v.getUint16(1, true);
        if (version !== PROTOCOL_VERSION) {
          this.opts.printErr?.(`page protocol ${version}, this page speaks ${PROTOCOL_VERSION}`);
        }
        this.live = true;
        if (this.muted !== null) this.mute(this.muted);
        if (this.recOn) this.rec(true);
        break;
      }
      case Q_FB: this.onFrame(v, buf); break;
      case Q_STATUS: this.onStatus(v); break;
      case Q_REC_AUDIO: this.onAudio(v, buf); break;
      case Q_CHAN:
        if (v.getUint8(1) === CHAN_SERIAL) this.onSerial(new Uint8Array(buf, 2));
        break;
    }
  }

  onSerial(bytes) {
    let f = this.files.get(this.serialPath);
    if (!f) this.files.set(this.serialPath, (f = file(new Uint8Array(0))));
    append(f, bytes);
    if (!this.onSerialBytes) return;
    try {
      this.onSerialBytes(bytes.slice());
    } catch (e) {
      console.error("serial tap:", e);
    }
  }

  onFrame(v, buf) {
    const W = v.getUint16(1, true), H = v.getUint16(3, true);
    const x = v.getUint16(5, true), y = v.getUint16(7, true);
    const w = v.getUint16(9, true), h = v.getUint16(11, true);
    const fb = this.fb;
    if (W * H > fb.px.length) {
      fb.px = new Uint32Array(W * H);
      fb.u8 = new Uint8Array(fb.px.buffer);
    }
    fb.w = W;
    fb.h = H;
    const src = new Uint8Array(buf, 13);
    const row = w * 4;
    if (x + w <= W && y + h <= H && src.length >= row * h) {
      for (let r = 0; r < h; r++) {
        fb.u8.set(src.subarray(r * row, r * row + row), ((y + r) * W + x) * 4);
      }
      fb.dirty = 1;
    }
    const c = message(H_FB_CREDIT, 4);
    c.v.setUint32(5, 1, true);
    this.send(c.buf);
  }

  onStatus(v) {
    const st = this.st;
    st.vclock = Number(v.getBigInt64(1, true));
    st.fbUpdates = Number(v.getBigUint64(9, true));
    st.halts = Number(v.getBigUint64(17, true));
    st.keyLastAt = Number(v.getBigInt64(25, true));
    st.keySeqDone = v.getUint32(33, true);
    st.cmdSeqDone = v.getUint32(37, true);
    if (st.cmdSeqDone >= this.cardSeq) {
      st.cardState = v.getInt32(41, true);
      st.cardWrites = v.getInt32(45, true);
      st.cardDone = v.getInt32(49, true);
      st.cardUnmount = v.getInt32(53, true);
    }
    st.gsm = v.getInt32(57, true);
    st.banked = v.getUint8(61);
  }
}

// The factory app.js calls in place of the wasm loader's (app.js startQemu):
// the same options, preRun given the engine to write its files and
// environment into before the run starts.
export async function nativeFactory(opts) {
  const info = await nativeCaps();
  if (!info) throw new Error("no shell to run the emulator");
  const port = await openPort(info);
  const emu = new NativeEngine(port, info.caps >>> 0, opts, info);
  const pre = opts.preRun;
  for (const f of Array.isArray(pre) ? pre : pre ? [pre] : []) f(emu);
  emu.start(opts.arguments ?? []);
  try {
    await emu.startedP;
  } catch (e) {
    emu.abandon();
    throw e;
  }
  return emu;
}
