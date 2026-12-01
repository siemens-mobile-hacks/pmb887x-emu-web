// The emulator engine app.js drives, over qemu built for the browser: the
// emscripten Module's exports (qemu-wasm/ui/page-wasm.c), its heap and its MEMFS.
// engine-native.js is the other engine, a native qemu behind a shell. Both
// have the members doc/architecture.md lists under "The engine"; one whose
// export a dist lacks is left out, and so is what the UI offers with it.
//
// Every call looks its export up as it is made: once main() has returned,
// the loader replaces the exports with stubs that abort, and the callers
// catch that. MEMFS stays readable after the exit.

// The options of qemu's command line that name this engine's own devices.
// app.js boot() builds the rest, which both engines share (engine-native.js
// nativeOptions has the other engine's).
export const wasmOptions = {
  display: ["-display", "wasm"],
  // rate(): the output device's, which the guest's mixer resamples to
  audio: (rate) => ["-audio", `wasm,out.frequency=${rate()},out.channels=2`],
  // the cell's IP side: a hub whose other port is the page (gprs-net.js)
  cellNet: ["-netdev", "hubport,id=net0,hubid=0"],
  relay: ["-chardev", "wasm-gsm,id=gsmrelay"],
  // a MEMFS file, which tapSerial() taps
  serial: (path) => ["-serial", `file:${path}`],
};

export function wasmEngine(m) {
  const has = (name) => typeof m[name] === "function";
  const FS = m.FS;
  // a NUL-terminated ASCII string into one of qemu's buffers
  const putString = (at, s) => {
    const heap = m.HEAPU8;
    for (let i = 0; i < s.length; i++) heap[at + i] = s.charCodeAt(i);
    heap[at + s.length] = 0;
  };
  const take = (len, buf) => {
    if (len <= 0) return null;
    const at = Number(buf());
    return m.HEAPU8.slice(at, at + len);
  };

  const e = {
    kind: "wasm",
    module: m,
    quit: () => m._wasm_quit(),
    vclock: () => Number(m._wasm_vclock()),
    fbUpdates: () => Number(m._wasm_fb_updates()),
    sendKey: (lnx, down) => m._wasm_send_key(lnx, down ? 1 : 0),

    writeFile(path, bytes, { own = false } = {}) {
      FS.mkdirTree(path.slice(0, path.lastIndexOf("/")) || "/");
      FS.writeFile(path, bytes, { canOwn: own });
    },
    // the file from byte `from` on; throws when there is none
    readFile(path, from = 0) {
      if (!from) return FS.readFile(path);
      const data = new Uint8Array(Math.max(0, FS.stat(path).size - from));
      const fd = FS.open(path, "r");
      try { FS.read(fd, data, 0, data.length, from); } finally { FS.close(fd); }
      return data;
    },
    exists: (path) => FS.analyzePath(path).exists,
    size: (path) => FS.stat(path).size,
    setEnv: (name, value) => { m.ENV[name] = value; },

    // onBytes(copy) for every write the guest makes to `path`, as it makes it.
    // MEMFS is plain JS on the page's own thread: with pthreads every FS
    // syscall a worker makes is proxied here, so its write() is where the
    // guest's bytes surface. FS.open copies the node's ops into the stream,
    // so qemu's own handle (opened later, from main()) picks the wrapper up.
    // Throws where MEMFS has moved under it: app.js then polls the file.
    tapSerial(path, onBytes) {
      FS.writeFile(path, new Uint8Array(0));
      const node = FS.lookupPath(path).node;
      const base = node.stream_ops;
      node.stream_ops = Object.assign(Object.create(base), {
        write(stream, buffer, offset, length, position, canOwn) {
          const n = base.write(stream, buffer, offset, length, position, canOwn);
          // The guest's thread is blocked in this syscall and nothing here may
          // throw into it. slice(): the heap these arrive on is a
          // SharedArrayBuffer, which TextDecoder will not read.
          try {
            if (n > 0) onBytes(buffer.slice(offset, offset + n));
          } catch (err) {
            console.error("serial tap:", err);
          }
          return n;
        },
      });
    },
  };

  if (has("_wasm_insns")) e.insns = () => Number(m._wasm_insns());
  if (has("_wasm_halts")) e.halts = () => Number(m._wasm_halts());
  if (has("_wasm_clock_banked")) e.clockBanked = () => !!m._wasm_clock_banked();
  if (has("_wasm_fb_ptr")) {
    Object.assign(e, {
      fbTakeDirty: () => m._wasm_fb_take_dirty(),
      fbWidth: () => m._wasm_fb_width(),
      fbHeight: () => m._wasm_fb_height(),
      fbStride: () => m._wasm_fb_stride(),
      // the screen: XRGB8888 words, rows fbStride() bytes apart
      fbPixels: (words) => new Uint32Array(m.HEAPU8.buffer, Number(m._wasm_fb_ptr()), words),
    });
  }
  if (has("_wasm_send_key_after")) e.sendKeyAfter = (lnx, down, us) => m._wasm_send_key_after(lnx, down ? 1 : 0, us);
  if (has("_wasm_keys_queued")) e.keysQueued = () => m._wasm_keys_queued();
  if (has("_wasm_key_last_at")) e.keyLastAt = () => Number(m._wasm_key_last_at());
  if (has("_wasm_accessory_plug")) {
    e.accessoryPlug = (name) => {
      putString(Number(m._wasm_accessory_buf()), name);
      m._wasm_accessory_plug();
    };
  }
  if (has("_wasm_card_writes")) e.cardWrites = () => m._wasm_card_writes();
  if (has("_wasm_card_state")) e.cardState = () => m._wasm_card_state();
  if (has("_wasm_card_eject")) {
    Object.assign(e, {
      cardDone: () => m._wasm_card_done(),
      cardEject: () => m._wasm_card_eject(),
      cardInsert: (path) => {
        putString(Number(m._wasm_card_buf()), path);
        m._wasm_card_insert();
      },
    });
  }
  if (has("_wasm_card_unmount")) {
    Object.assign(e, {
      cardUnmount: () => m._wasm_card_unmount(),
      cardUnmountState: () => m._wasm_card_unmount_state(),
    });
  }
  if (has("_wasm_mic_put")) {
    // returns how many samples qemu kept; none drops what it has queued
    e.micPut = (samples) => {
      if (samples.length) new Int16Array(m.HEAPU8.buffer, Number(m._wasm_mic_buf()), samples.length).set(samples);
      return m._wasm_mic_put(samples.length);
    };
  }
  if (has("_wasm_gsm_state")) e.gsmState = () => m._wasm_gsm_state();
  if (has("_wasm_net_attach")) {
    Object.assign(e, {
      netAttach: () => !!m._wasm_net_attach(),
      netPut: (frame) => {
        m.HEAPU8.set(frame, Number(m._wasm_net_buf()));
        return !!m._wasm_net_put(frame.length);
      },
      netTake: () => take(m._wasm_net_take(), m._wasm_net_buf),
    });
  }
  if (has("_wasm_gsmrelay_ready")) {
    Object.assign(e, {
      relayReady: () => !!m._wasm_gsmrelay_ready(),
      relayOpen: (on) => m._wasm_gsmrelay_open(on ? 1 : 0),
      relayPut: (bytes) => {
        m.HEAPU8.set(bytes, Number(m._wasm_gsmrelay_buf()));
        return m._wasm_gsmrelay_put(bytes.length);
      },
      relayTake: () => take(m._wasm_gsmrelay_take(), m._wasm_gsmrelay_buf),
    });
  }
  // Pause: the guest and its clock stop (engine-native.js's PAUSE cap). It
  // takes effect a moment later, from a bottom half; false when refused,
  // before the machine exists or after the quit
  if (has("_wasm_pause")) e.setPaused = (on) => m._wasm_pause(on ? 1 : 0) !== 0;
  if (has("_wasm_paused")) e.paused = () => !!m._wasm_paused();
  if (has("_wasm_audio_ring_ptr")) {
    e.audioRing = () => {
      const ptr = Number(m._wasm_audio_ring_ptr());
      return ptr ? { buffer: m.HEAPU8.buffer, ptr } : null;
    };
  }
  return e;
}
