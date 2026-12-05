// What the next Start boots with. The UI (ui/) writes it before Start;
// boot() in app.js reads it. Nothing here is remembered: the UI keeps its
// own settings (localStorage "ui-settings") and copies them in.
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
  clock: "auto",         // "auto" (the preset's, else now) | null (now) | "2007" | "YYYY-MM-DDTHH:MM" in GMT
  cardReadOnly: false,   // a folder card: the phone's writes stay on the card, never in the folder
});

export const bootSettings = { ...BOOT_DEFAULTS };

// qemu's -rtc base= for a run started at `now`, null for qemu's own (GMT).
// Siemens firmware takes the RTC as GMT and adds its own time-zone setting;
// LG firmware (local: boardRtcLocal) shows it as it is, so an LG phone gets
// the host's local time instead. "2007" is today's date and time with the
// year moved, and a 29 February that 2007 lacks becomes the 28th rather
// than spilling into March. A custom date and time are taken as typed.
export function rtcBase(clock, { now = Date.now(), local = false } = {}) {
  if (clock && clock !== "2007") return clock.length === 16 ? clock + ":00" : clock;
  if (!clock && !local) return null;
  const iso = phoneNow(now, local).toISOString().slice(0, 19);
  return clock === "2007" ? "2007" + iso.slice(4).replace(/^-02-29/, "-02-28") : iso;
}

// the phone's wall time at `now`, read with the getUTC* methods
export function phoneNow(now = Date.now(), local = false) {
  return new Date(now - (local ? new Date(now).getTimezoneOffset() * 60000 : 0));
}

// Remembered settings (localStorage), for the page and the UI. With site
// data blocked the localStorage getter itself throws; the page then runs on
// its defaults and remembers nothing.
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
