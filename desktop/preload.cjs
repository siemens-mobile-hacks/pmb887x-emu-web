// What the page (site/engine-native.js, app.js) gets from the shell: the
// qemu's caps, a MessagePort per run, and how each download ended. A port
// cannot cross contextBridge, so it is posted to the window, tagged with the
// id the page asked with.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pmbNative", {
  caps: () => ipcRenderer.invoke("pmb:caps"),
  open: (id) => ipcRenderer.send("pmb:open", String(id)),
  // a download's end: { name, error } (error null when it was saved)
  onSaved: (fn) => ipcRenderer.on("pmb:saved", (e, d) => fn({ name: String(d?.name ?? ""), error: d?.error ? String(d.error) : null })),
});

ipcRenderer.on("pmb:port", (e, id) => {
  window.postMessage({ pmbPort: id }, "*", e.ports);
});
