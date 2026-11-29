// What the page (site/engine-native.js) gets from the shell: the qemu's caps,
// and a MessagePort per run. A port cannot cross contextBridge, so it is
// posted to the window, tagged with the id the page asked with.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pmbNative", {
  caps: () => ipcRenderer.invoke("pmb:caps"),
  open: (id) => ipcRenderer.send("pmb:open", String(id)),
});

ipcRenderer.on("pmb:port", (e, id) => {
  window.postMessage({ pmbPort: id }, "*", e.ports);
});
