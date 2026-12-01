// The native engine's port over a link that carries only strings and
// ArrayBuffers: Android's WebMessagePort (doc/native/android.md § 6). engine-native.js
// posts plain objects (doc/native/native-ui.md § 7); here they become
//   an ArrayBuffer alone      a qemu message, { t: "q", data } (the hot path:
//                             frames, STATUS, keys, sound; no JSON)
//   a string                  any other object, as JSON; one with a binary
//                             field names it in `bin`, and the field's bytes
//                             are the ArrayBuffer that follows (one port
//                             keeps the order)
// The host (platforms/android/.../Link.kt) speaks the same.

const bytesOf = (v) => {
  if (v instanceof ArrayBuffer) return v;
  if (ArrayBuffer.isView(v)) {
    return v.byteOffset === 0 && v.byteLength === v.buffer.byteLength
      ? v.buffer : v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  }
  return null;
};

// what one object becomes on the link, in order
export function encode(m) {
  if (m?.t === "q") return [bytesOf(m.data)];
  for (const [k, v] of Object.entries(m)) {
    const b = bytesOf(v);
    if (!b) continue;
    return [JSON.stringify({ ...m, [k]: undefined, bin: k }), b];
  }
  return [JSON.stringify(m)];
}

// the objects back, one push per message the link delivered
export function decoder(onMessage) {
  let pending = null;
  return (data) => {
    if (typeof data === "string") {
      const m = JSON.parse(data);
      if (m.bin) pending = m;
      else onMessage(m);
    } else if (pending) {
      const m = pending;
      pending = null;
      m[m.bin] = data;
      delete m.bin;
      onMessage(m);
    } else {
      onMessage({ t: "q", data });
    }
  };
}

// A MessagePort's shape over the raw port, for engine-native.js
export function linkPort(raw) {
  const port = {
    onmessage: null,
    postMessage(m) {
      for (const part of encode(m)) raw.postMessage(part);
    },
    start() { raw.start?.(); },
    close() { raw.close(); },
  };
  const push = decoder((data) => port.onmessage?.({ data }));
  raw.onmessage = (e) => push(e.data);
  return port;
}
