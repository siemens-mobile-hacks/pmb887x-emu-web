// What every part of the UI shares: the bridge into app.js (B), this
// draw's snapshot of its state (s), the UI's own state (S) and the
// navigation calls main.js fills in.

export const U = {
  B: null,
  s: null,
  S: null,
  layout: "phone",      // "phone" or "desktop"
  land: false,          // a phone layout on a wide, short window
  invalidate() {},
  open() {},            // push a screen
  back() {},            // pop the top screen
  popup() {},           // open a popup
  closePopup() {},
  blurField: null,      // the field whose focusout check is running
  phase() { return "idle"; },
};

import { store } from "../features/settings.js";
import { MEDIUM_CPS, SMALL_CPS } from "./fontcps.js";
export { store };

// The UI's keys were "s75-*" until 2026-11-29: each moves to its "ui-*" name
// once, a key already there winning. Here, at this module's evaluation,
// because every UI module reads storage through this one's store, and the
// whole module graph is evaluated before app.js calls mount().
try {
  for (const old of Object.keys(localStorage).filter((k) => k.startsWith("s75-"))) {
    const now = "ui-" + old.slice(4);
    if (localStorage.getItem(now) == null) localStorage.setItem(now, localStorage.getItem(old));
    localStorage.removeItem(old);
  }
} catch { /* site data blocked: nothing was remembered */ }

const SETTINGS_KEY = "ui-settings";
// the values these settings take; anything else remembered is the default
const CHOICES = { sim: ["virtual", "none"], startup: ["ONLINE", "PTEST", "OFFLINE"], startClock: ["auto", "now", "2007", "custom"] };

export function loadSettings(defaults) {
  const def = {
    sim: "virtual", mcc: "001", mnc: "01", gsm: true, relay: true, showNum: true, nick: "",
    startup: "ONLINE", imei: defaults.imei, esn: defaults.esn, mic: false,
    // auto: the firmware's (B.s.firmwareClock). Not "clock", which an
    // earlier build saved as "now" whatever the firmware
    startClock: "auto", clockDate: "", clockTime: "",
    cardReadOnly: false,
  };
  let kept = {};
  try { kept = JSON.parse(store.get(SETTINGS_KEY) ?? "{}") ?? {}; } catch { kept = {}; }
  const set = { ...def };
  for (const k of Object.keys(def)) {
    if (typeof kept[k] !== typeof def[k] || (CHOICES[k] && !CHOICES[k].includes(kept[k]))) continue;
    set[k] = kept[k];
  }
  set.nick = nickFilter(set.nick);
  return { set, def };
}

export function saveSettings(set) {
  store.set(SETTINGS_KEY, JSON.stringify(set));
}

export const RX = {
  mcc: /^\d{3}$/,
  mnc: /^\d{2,3}$/,
  imei: /^\d{15}$/,
  esn: /^[0-9A-Fa-f]{8}$/,
  // what <input type=date> hands over, whatever the system shows; a year the
  // RTC can't start at reads as unset
  clockDate: { test: (v) => {
    const m = /^(20\d\d)-(\d\d)-(\d\d)$/.exec(v);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  } },
  clockTime: /^([01]\d|2[0-3]):[0-5]\d$/,
};
export const BAD = {
  mcc: "MCC must be 3 digits.",
  mnc: "MNC must be 2 or 3 digits.",
  imei: "IMEI must be 15 digits.",
  esn: "ESN must be 8 hex characters.",
  clockDate: "Pick a date from 2000 to 2099.",
  clockTime: "Pick a time.",
};

// The characters S75 Medium and Small draw (fontcps.js), for what the page
// draws but does not write: '?' stands in for the rest, as on the phone
const cpSet = (list) => {
  const set = new Set();
  for (const x of list) {
    if (typeof x === "number") set.add(x);
    else for (let c = x[0]; c <= x[1]; c++) set.add(c);
  }
  return set;
};
const mediumCps = cpSet(MEDIUM_CPS);
const smallCps = cpSet(SMALL_CPS);

// characters the fonts lack, drawn as the nearest one they have
const SWAP = { "—": "–", "“": '"', "”": '"', "‘": "'", "’": "'", "−": "-", "⌫": "Backspace" };

export function fontSafe(text, small = false) {
  const set = small ? smallCps : mediumCps;
  const has = (str) => [...str].every((x) => x === "\n" || set.has(x.codePointAt(0)));
  let out = "";
  for (const ch of String(text ?? "")) {
    if (has(ch)) out += ch;
    else if (SWAP[ch] && has(SWAP[ch])) out += SWAP[ch];
    else out += "?";
  }
  return out;
}

// the nickname: S75 Medium's characters only, at most 16
export function nickFilter(text) {
  let out = "";
  for (const ch of String(text)) {
    if (!mediumCps.has(ch.codePointAt(0))) continue;
    if ([...out].length >= 16) break;
    out += ch;
  }
  return out;
}
