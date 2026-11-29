// The GPRS state the UI draws (README 6: the GPRS row and the status bar's
// GPRS picture), from the cell's IP side (gprs-net.js). No DOM, so
// tests/unit can drive it.

// gprs-net.js's close reasons (CLOSED there), short, for the GPRS row;
// anything else is a link that did not come up or went away
const SHORT = {
  4001: "two phones online",
  4002: "gateway full",
  4003: "address banned",
  4004: "daily traffic used up",
  4008: "idle too long",
  4009: "page not allowed",
  4029: "too many connections",
};
export const shortReason = (code) => SHORT[code] ?? "unreachable";

// What the link shows (__ui.gprs.state): "off" with no GprsNet, "refused"
// for a close that will not be dialled again, "active" while an arrow is lit
// (lit: { tx, rx }), else the link's own state.
export function gprsShown(g, lit = {}) {
  if (!g || g.state === "off") return "off";
  if (g.state === "offline" && g.retryAt === Infinity) return "refused";
  if (g.state === "online" && (lit.tx || lit.rx)) return "active";
  return g.state;
}

// What the state stands for (__ui.gprs.badge): the link when there is one or
// was one (connecting, online, offline, refused), else what the cell says
// of the phone (nonet, registered, attached); "idle" on a dist that cannot
// read the cell (no _wasm_gsm_state).
export function gprsBadge(g, lit = {}) {
  const link = gprsShown(g, lit);
  if (link === "active") return "online";
  if (link !== "idle") return link;
  if (g.ms === null) return "idle";
  return g.gprsAttached ? "attached" : g.registered ? "registered" : "nonet";
}

// The GPRS row and the bar's picture for g: the row's picture ({ fw } or
// { crop }, dim) and its alt, the text, the retry after it ("retry in N s",
// "waiting for the phone", null when the close is final), the spoken label,
// the bar's picture (icon) and whether the Data row shows. retryIn is the
// redial countdown in seconds, host the relay's.
export function gprsView(g, { retryIn = 0, lit = {}, host = "" } = {}) {
  const notAttached = { crop: "sb_gprs", dim: true, text: "not attached", label: "GPRS not attached", none: true };
  switch (gprsShown(g, lit)) {
    case "off": return notAttached;
    case "connecting":
      return { fw: "1728", alt: "Connecting to:", text: host, label: "GPRS connecting", icon: { fw: "0538" } };
    case "offline":
    case "refused": {
      const retry = g.retryAt === Infinity ? null : retryIn > 0 ? `retry in ${retryIn} s` : "waiting for the phone";
      return { fw: "0538", alt: "GPRS offline:", text: shortReason(g.code), retry, label: "GPRS offline", icon: { fw: "0538" }, data: true };
    }
    case "online":
    case "active": {
      const pic = lit.tx && lit.rx ? "sb_gprs_540" : lit.rx ? "sb_gprs_541" : lit.tx ? "sb_gprs_542" : "sb_gprs";
      const label = lit.tx && lit.rx ? "GPRS: data both ways" : lit.rx ? "GPRS: receiving" : lit.tx ? "GPRS: sending" : "GPRS connected";
      return { crop: "sb_gprs", alt: "Connected to:", text: host, label, icon: { crop: pic }, data: true };
    }
    default:
      if (g.gprsAttached) return { crop: "sb_gprs", alt: "Connected to:", text: host, label: "GPRS connected", icon: { crop: "sb_gprs" }, data: true };
      return notAttached;
  }
}
