// The emulator engine as a native qemu run by a shell: the desktop's
// (desktop/) or the Android app's (android/). A Module-shaped object with the
// wasm build's export ABI (qemu/ui/page-wasm.c's _wasm_* functions, HEAPU8,
// ENV and the bits of MEMFS app.js uses), so app.js drives a native qemu
// exactly as it drives the wasm one. The calls become doc/page-protocol.md's
// messages, which the shell's bridge relays to qemu's -display page over a
// MessagePort (desktop) or a WebMessagePort (Android, native-link.js).
//
// What the qemu cannot do is left out of the object: app.js already checks
// for an export before it offers what needs it, so a qemu without card
// assist, the mic or the cell's state (upstream's) runs with those parts
// gone from the UI. Only imported where the shell is there (app.js NATIVE).

export const nativeHost = globalThis.pmbNative ?? null;

// HELLO caps (doc/page-protocol.md)
export const CAP = {
  KEYS_TIMED: 0x1, ACCESSORY: 0x2, CARD: 0x4, MIC: 0x8, RELAY: 0x10,
  GSM_STATE: 0x20, BANKED: 0x40, HALTS: 0x80, MUTE: 0x100, REC_AUDIO: 0x200,
  // the shell's, not the page's: the Android app pauses qemu while off screen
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
const CARD_EJECT = 1, CARD_INSERT = 2, CARD_UNMOUNT = 3;

// The heap: the buffers the page writes into before a call (as on wasm, where
// they live in qemu's memory), and the screen the frames are copied into.
const ACC_OFF = 0, ACC_LEN = 64;          // wasm_accessory_buf
const CARD_OFF = 64, CARD_LEN = 512;      // wasm_card_buf
const MIC_OFF = 1024, MIC_SAMPLES = 2048; // wasm_mic_buf (int16)
const FB_OFF = 8192;                      // the screen, XRGB8888, stride width*4
const FB_ROOM = 640 * 480 * 4;            // past the largest panel (240x320)

const enc = new TextEncoder();
const dec = new TextDecoder();

let capsP = null;
// what the shell's qemu can do: { version, caps } once per page (the bridge
// probes the binary), null when there is no shell. The Android shell adds
// link: "webmessage" (its port carries strings and ArrayBuffers only),
// pageAudio (the page plays qemu's mix, which qemu streams as REC_AUDIO) and
// host (what the UI calls the machine qemu runs on).
export function nativeCaps() {
  if (!nativeHost) return Promise.resolve(null);
  return (capsP ??= Promise.resolve(nativeHost.caps()).catch((e) => {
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

// A file of the facade's FS: MEMFS's shape where app.js reaches into it (the
// serial tap wraps node.stream_ops.write, app.js tapSerial).
function makeNode(bytes) {
  const node = { bytes, size: bytes.length, stream_ops: null };
  node.stream_ops = {
    write(stream, buffer, offset, length) {
      const end = node.size + length;
      if (end > node.bytes.length) {
        const grown = new Uint8Array(Math.max(end, node.bytes.length * 2, 4096));
        grown.set(node.bytes.subarray(0, node.size));
        node.bytes = grown;
      }
      node.bytes.set(buffer.subarray(offset, offset + length), node.size);
      node.size = end;
      return length;
    },
  };
  return node;
}

const enoent = (path) => Object.assign(new Error(`${path}: no such file`), { code: "ENOENT", errno: 44 });

// The few MEMFS calls app.js makes. Files under /data and /boards go to the
// run directory when the run starts; a /data file written during the run goes
// there at once (the card image before an insert). The files come back when
// the run ends, so Restart and the downloads read them as they do on wasm.
class NativeFS {
  constructor(mod) {
    this.mod = mod;
    this.files = new Map();
  }

  writeFile(path, data) {
    let bytes = typeof data === "string" ? enc.encode(data)
      : data instanceof Uint8Array ? data : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
    // a view into a bigger buffer (a file untarred from boards.tar) would
    // carry that whole buffer across the port
    if (bytes.byteLength !== bytes.buffer.byteLength) bytes = bytes.slice();
    this.files.set(path, makeNode(bytes));
    this.mod.fileWritten(path, bytes);
  }

  readFile(path, opts) {
    const node = this.files.get(path);
    if (!node) throw enoent(path);
    const bytes = node.bytes.slice(0, node.size);
    return opts?.encoding === "utf8" ? dec.decode(bytes) : bytes;
  }

  mkdirTree() {}
  analyzePath(path) { return { exists: this.files.has(path) }; }

  stat(path) {
    const node = this.files.get(path);
    if (!node) throw enoent(path);
    return { size: node.size };
  }

  lookupPath(path) {
    const node = this.files.get(path);
    if (!node) throw enoent(path);
    return { node };
  }

  open(path) {
    const node = this.files.get(path);
    if (!node) throw enoent(path);
    return { node };
  }

  read(fd, buf, off, len, pos) {
    const n = Math.max(0, Math.min(len, fd.node.size - pos));
    buf.set(fd.node.bytes.subarray(pos, pos + n), off);
    return n;
  }

  close() {}

  // bytes the guest printed on a channel that is a file here (the serial log)
  append(path, bytes) {
    let node = this.files.get(path);
    if (!node) this.files.set(path, (node = makeNode(new Uint8Array(0))));
    node.stream_ops.write(null, bytes, 0, bytes.length, node.size);
  }
}

function message(type, size) {
  const buf = new ArrayBuffer(5 + size);
  const v = new DataView(buf);
  v.setUint32(0, 1 + size, true);
  v.setUint8(4, type);
  return { buf, v, u8: new Uint8Array(buf) };
}

export class NativeModule {
  constructor(port, caps, opts, info = {}) {
    this.port = port;
    this.caps = caps;
    this.opts = opts;
    this.native = true;
    // the page plays the sound (Android): qemu streams its mix as REC_AUDIO
    this.pageAudio = !!info.pageAudio && (caps & CAP.REC_AUDIO) !== 0;
    this.recOn = false;        // the last REC asked for, sent once live
    this.audioSink = null;     // (message, transfer) for REC_AUDIO, from app.js
    this.HEAPU8 = new Uint8Array(FB_OFF + FB_ROOM);
    this.ENV = {};
    this.FS = new NativeFS(this);
    this.live = false;         // HELLO is in: the machine exists
    this.running = false;      // started and not yet exited
    this.exited = false;
    this.muted = null;         // the last MUTE asked for, sent once live
    this.fb = { w: 0, h: 0, dirty: 0 };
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
    this.startedP = new Promise((resolve, reject) => { this.startedOk = resolve; this.startedFail = reject; });
    this.exitedP = new Promise((resolve) => { this.exitedOk = resolve; });
    this.defineExports();
    port.onmessage = (e) => this.onMessage(e.data);
    port.start?.();
  }

  // the export ABI, as far as the caps go
  defineExports() {
    const has = (bit) => (this.caps & bit) !== 0;
    const st = this.st, fb = this.fb;
    Object.assign(this, {
      _wasm_fb_ptr: () => FB_OFF,
      _wasm_fb_width: () => fb.w,
      _wasm_fb_height: () => fb.h,
      _wasm_fb_stride: () => fb.w * 4,
      _wasm_fb_take_dirty: () => {
        const d = fb.dirty;
        fb.dirty = 0;
        return d;
      },
      _wasm_fb_updates: () => st.fbUpdates,
      _wasm_vclock: () => st.vclock,
      _wasm_send_key: (lnx, down) => this.key(lnx, down, -1),
      _wasm_quit: () => this.send(message(H_QUIT, 0).buf),
    });
    if (has(CAP.KEYS_TIMED)) {
      Object.assign(this, {
        _wasm_send_key_after: (lnx, down, us) => this.key(lnx, down, us),
        // a STATUS older than the last KEY can never make the queue look empty
        _wasm_keys_queued: () => Math.max(0, this.keySeq - st.keySeqDone),
        _wasm_key_last_at: () => st.keyLastAt,
      });
    }
    if (has(CAP.BANKED)) this._wasm_clock_banked = () => st.banked;
    if (has(CAP.HALTS)) this._wasm_halts = () => st.halts;
    if (has(CAP.GSM_STATE)) this._wasm_gsm_state = () => Math.max(0, st.gsm);
    if (has(CAP.ACCESSORY)) {
      Object.assign(this, {
        _wasm_accessory_buf: () => ACC_OFF,
        _wasm_accessory_plug: () => {
          const name = this.cstr(ACC_OFF, ACC_LEN);
          const b = enc.encode(name);
          const m = message(H_ACCESSORY, 4 + b.length);
          m.v.setUint32(5, ++this.cmdSeq, true);
          m.u8.set(b, 9);
          this.send(m.buf);
        },
      });
    }
    if (has(CAP.CARD)) {
      Object.assign(this, {
        _wasm_card_buf: () => CARD_OFF,
        _wasm_card_writes: () => st.cardWrites,
        _wasm_card_state: () => st.cardState,
        _wasm_card_done: () => st.cardDone,
        _wasm_card_unmount_state: () => st.cardUnmount,
        _wasm_card_eject: () => this.card(CARD_EJECT),
        _wasm_card_insert: () => this.card(CARD_INSERT, this.cstr(CARD_OFF, CARD_LEN)),
        // pending at once, as wasm_card_unmount sets it on the caller's thread
        _wasm_card_unmount: () => { st.cardUnmount = 1; this.card(CARD_UNMOUNT); },
      });
    }
    if (has(CAP.MIC)) {
      Object.assign(this, {
        _wasm_mic_buf: () => MIC_OFF,
        _wasm_mic_put: (n) => {
          if (!this.live) return 0;
          const count = Math.max(0, Math.min(n, MIC_SAMPLES));
          const m = message(H_MIC, count * 2);
          m.u8.set(this.HEAPU8.subarray(MIC_OFF, MIC_OFF + count * 2), 5);
          this.send(m.buf);
          return count;
        },
      });
    }
    // not part of the wasm ABI: what a native run has instead of its pieces.
    // Where the page plays the sound, the page mutes it.
    if (has(CAP.MUTE) && !this.pageAudio) this.setMuted = (on) => this.mute(on);
    if (has(CAP.REC_AUDIO)) {
      this.setRec = (on) => this.rec(on);
      this.setAudioSink = (fn) => { this.audioSink = fn; };
    }
    // the cell's IP side is qemu's own slirp: no frames come to the page
    this.netLocal = true;
  }

  cstr(off, max) {
    const b = this.HEAPU8.subarray(off, off + max);
    const end = b.indexOf(0);
    return dec.decode(b.subarray(0, end < 0 ? max : end));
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
    if (this.running) this.port.postMessage({ t: "card", seq, op, path });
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
    if (this.killing && !this.exited) return this.exitedP.then(() => this.FS.readFile(path));
    if (!this.running) return Promise.resolve().then(() => this.FS.readFile(path));
    const id = ++this.readId;
    return new Promise((resolve, reject) => {
      this.reads.set(id, { resolve, reject, path });
      this.port.postMessage({ t: "read", id, path });
    });
  }

  // resolves once the run has ended and its files are back
  settled() {
    return this.running ? this.exitedP : Promise.resolve();
  }

  fileWritten(path, bytes) {
    if (this.running && path.startsWith("/data/")) this.put(path, bytes, bytes.length);
  }

  put(path, bytes, size) {
    let at = 0;
    do {
      const end = Math.min(size, at + PIECE);
      this.port.postMessage({ t: "put", path, at, bytes: bytes.slice(at, end) });
      at = end;
    } while (at < size);
  }

  kill() {
    if (!this.running) return;
    this.killing = true;
    this.port.postMessage({ t: "kill" });
  }

  start(argv) {
    this.running = true;
    for (const [path, node] of this.FS.files) {
      if (path.startsWith("/boards/") || path.startsWith("/data/")) this.put(path, node.bytes, node.size);
    }
    this.port.postMessage({ t: "start", argv, env: { ...this.ENV } });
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
      this.FS.files.set(m.path, makeNode(buf));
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
      try { r.resolve(this.FS.readFile(r.path)); } catch (e) { r.reject(e); }
    }
    this.reads.clear();
    this.incoming.clear();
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
        if (v.getUint8(1) === CHAN_SERIAL) this.FS.append("/serial.log", new Uint8Array(buf, 2));
        break;
    }
  }

  onFrame(v, buf) {
    const W = v.getUint16(1, true), H = v.getUint16(3, true);
    const x = v.getUint16(5, true), y = v.getUint16(7, true);
    const w = v.getUint16(9, true), h = v.getUint16(11, true);
    const need = FB_OFF + W * H * 4;
    if (need > this.HEAPU8.length) {
      const grown = new Uint8Array(need);
      grown.set(this.HEAPU8.subarray(0, FB_OFF));
      this.HEAPU8 = grown;
    }
    this.fb.w = W;
    this.fb.h = H;
    const src = new Uint8Array(buf, 13);
    const row = w * 4;
    if (x + w <= W && y + h <= H && src.length >= row * h) {
      for (let r = 0; r < h; r++) {
        this.HEAPU8.set(src.subarray(r * row, r * row + row), FB_OFF + ((y + r) * W + x) * 4);
      }
      this.fb.dirty = 1;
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
// the same options, preRun filling FS and ENV before the run starts.
export async function nativeFactory(opts) {
  const info = await nativeCaps();
  if (!info) throw new Error("no shell to run the emulator");
  const port = await openPort(info);
  const mod = new NativeModule(port, info.caps >>> 0, opts, info);
  const pre = opts.preRun;
  for (const f of Array.isArray(pre) ? pre : pre ? [pre] : []) f(mod);
  mod.start(opts.arguments ?? []);
  await mod.startedP;
  return mod;
}
