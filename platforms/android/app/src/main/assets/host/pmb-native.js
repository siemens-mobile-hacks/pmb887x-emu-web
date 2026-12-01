// The Android app's pmbNative (doc/native/android.md § 5): what site/engine/engine-native.js
// and site/app.js get from the host, as platforms/desktop/preload.cjs gives it on the
// desktop. Runs at document start, for the app's origin only, over pmbHost:
// the object MainActivity injects with addWebMessageListener.
//   caps()            { version, caps, link, pageAudio, host, shell }
//   open()            a WebMessagePort to a new run (site/engine/native-link.js)
//   save(blob, name)  the host asks where, then takes the bytes in pieces;
//                     the name it was saved under, false when the user
//                     cancelled
//   onAway(fn)        fn(true) as the app leaves the screen, before the page's
//                     timers stop; fn(false) when it is back (MainActivity
//                     calls away())
//   onBack(fn)        fn() on Android's Back, before the WebView's history:
//                     true when the page closed something itself
//                     (MainActivity calls back())
(() => {
  if (globalThis.pmbNative) return;
  // The WebView has showDirectoryPicker with no picker behind it: every call
  // rejects at once with an AbortError (WebView 157). Without it the page's
  // folderApi() is false and the UI offers no folder card (doc/native/android.md § 6).
  delete globalThis.showDirectoryPicker;
  let seq = 0;
  let host = null;
  const calls = new Map();
  const ports = new Map();
  const PIECE = 4 << 20;

  const link = () => {
    if (host) return host;
    host = globalThis.pmbHost;
    if (!host) throw new Error("no host");
    host.onmessage = (e) => {
      const m = JSON.parse(e.data);
      const c = calls.get(m.id);
      if (!c) return;
      calls.delete(m.id);
      if (m.error) c.reject(new Error(m.error));
      else c.resolve(m.value);
    };
    return host;
  };

  // one request, one reply; `bytes` follows its header as its own message
  const call = (op, args, bytes) => new Promise((resolve, reject) => {
    const h = link();
    const id = ++seq;
    calls.set(id, { resolve, reject });
    h.postMessage(JSON.stringify({ ...args, id, op, bin: bytes ? true : undefined }));
    if (bytes) h.postMessage(bytes);
  });

  // the host posts a run's port to the window, tagged with the id open() sent
  window.addEventListener("message", (e) => {
    if (typeof e.data !== "string" || !e.data.startsWith("pmbPort:")) return;
    e.stopImmediatePropagation();
    const id = e.data.slice("pmbPort:".length);
    const resolve = ports.get(id);
    ports.delete(id);
    if (resolve && e.ports[0]) resolve(e.ports[0]);
    else e.ports[0]?.close();
  }, true);

  let awayFn = null;
  let backFn = null;
  globalThis.pmbNative = Object.freeze({
    caps: () => call("caps", {}).then((c) => ({ ...c, shell: "android" })),
    onAway: (fn) => { awayFn = fn; },
    away: (on) => { awayFn?.(!!on); },
    onBack: (fn) => { backFn = fn; },
    back: () => !!backFn?.(),
    open: () => new Promise((resolve, reject) => {
      const port = String(++seq);
      ports.set(port, resolve);
      call("open", { port }).catch((e) => {
        ports.delete(port);
        reject(e);
      });
    }),
    async save(blob, name) {
      const token = await call("save", { name: String(name), type: blob.type || "" });
      if (token == null) return false;
      let ok = false;
      let saved = null;
      try {
        for (let at = 0; at < blob.size; at += PIECE) {
          await call("write", { token }, await blob.slice(at, at + PIECE).arrayBuffer());
        }
        ok = true;
      } finally {
        saved = await call("close", { token, ok });
      }
      return saved || String(name);
    },
  });
})();
