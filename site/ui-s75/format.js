// Numbers as the S75 UI writes them (README section 6 and 11).

const MiB = 1024 * 1024;

// files and flashes: whole MiB, one decimal under 10, GiB from 1024 MiB
export function fmtSize(bytes) {
  const m = bytes / MiB;
  if (m >= 1024) return `${(m / 1024).toFixed(1)} GiB`;
  if (m < 10) return `${(Math.round(m * 10) / 10).toFixed(1).replace(/\.0$/, "")} MiB`;
  return `${Math.round(m)} MiB`;
}

// the Data row: KiB up to 1023, then MiB and GiB with one decimal
// the unit is picked from the rounded value, so 1023.6 KiB reads "1.0 MiB",
// never "1024 KiB" (README 11)
export function fmtData(bytes) {
  const k = bytes / 1024;
  if (Math.round(k) < 1024) return `${Math.round(k)} KiB`;
  const m = k / 1024;
  if (Number(m.toFixed(1)) < 1024) return `${m.toFixed(1)} MiB`;
  return `${(m / 1024).toFixed(1)} GiB`;
}

// "24 of 64 MiB": only the total carries the unit
export function fmtProgress(loaded, total) {
  const m = loaded / MiB;
  return `${m >= 10 ? Math.round(m) : (Math.floor(m * 10) / 10).toFixed(1)} of ${fmtSize(total)}`;
}

// m:ss under an hour, then 1h42, then 312h
export function fmtRun(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const h = Math.floor(s / 3600);
  if (h < 100) return `${h}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  return `${h}h`;
}

const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// the spoken form of fmtRun's text
export function spokenRun(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const parts = [];
  if (s < 3600) {
    const m = Math.floor(s / 60), sec = s % 60;
    if (m) parts.push(unit(m, "minute"));
    if (sec || !m) parts.push(unit(sec, "second"));
  } else {
    const h = Math.floor(s / 3600);
    parts.push(unit(h, "hour"));
    const m = Math.floor((s % 3600) / 60);
    if (h < 100 && m) parts.push(unit(m, "minute"));
  }
  return parts.join(" ");
}
