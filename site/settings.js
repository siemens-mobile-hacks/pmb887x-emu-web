// What the next Start boots with. The UI (ui-s75/) writes it before Start;
// boot() in app.js reads it. Nothing here is remembered: the UI keeps its
// own settings (localStorage "s75-settings") and copies them in.
export const BOOT_DEFAULTS = Object.freeze({
  sim: "virtual",        // "virtual" | "none"
  operator: "00101",     // MCC + MNC
  startup: "ONLINE",     // ONLINE | PTEST | OFFLINE
  gsm: true,             // the GSM cell (gsm-bts), on boards with a radio
  relay: true,           // the virtual network's relay, where the server has one
  showNum: true,         // the relay's Online now: the others see this phone's number
  nick: "",              // and this nickname with it
  imei: "490154203237518",
  esn: "12345678",
});

export const bootSettings = { ...BOOT_DEFAULTS };

// Remembered settings (localStorage), for the page and the UI. With site
// data blocked the localStorage getter itself throws; the page then runs on
// its defaults and remembers nothing.
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
