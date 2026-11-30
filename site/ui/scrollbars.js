// The firmware's scroll bar, drawn (README 11, "Scroll bars"): a 2px track
// and a 6px thumb at the right of every pane that overflows, as the mocks'
// .vs. Native bars are hidden on these panes, so touch browsers (overlay
// bars) and desktop look the same.
//
// Each bar is the last child of its pane's parent, marked __keep so the
// view's redraws leave it in place; it is placed over the pane's right edge.

const PANES = ".sb, .ddl, .plbox, .exf, .menu";
const bars = new Map();

// where the bar goes: layout reads only
function measure(pane, bar) {
  const parent = pane.parentElement;
  if (!parent || !pane.isConnected) return null;
  const view = pane.clientHeight, full = pane.scrollHeight;
  if (!(full - view > 1 && view > 0)) return { parent, over: false };
  const pr = parent.getBoundingClientRect(), r = pane.getBoundingClientRect();
  const track = Math.max(0, view - 8);
  // a pane only a little too tall still gets a thumb clearly shorter than
  // its track (a quarter of it free), or the bar reads as a border
  const thumb = Math.max(12, Math.min(Math.round(track * 0.75), Math.round((view / full) * track)));
  const z = parseInt(getComputedStyle(pane).zIndex, 10);
  return {
    parent, over: true, track, thumb,
    top: r.top - pr.top - parent.clientTop + parent.scrollTop + 4,
    left: r.left - pr.left - parent.clientLeft + pane.clientLeft + pane.clientWidth - 8,
    at: Math.round((pane.scrollTop / (full - view)) * (track - thumb)),
    // just above its own pane, so whatever covers the pane covers the bar too
    z: (Number.isNaN(z) ? 0 : z) + 1,
  };
}

// ...and the writes
function apply(bar, m) {
  if (!m) return;
  if (bar.parentElement !== m.parent) m.parent.appendChild(bar);
  if (bar.hidden !== !m.over) bar.hidden = !m.over;
  if (!m.over) return;
  const st = bar.style;
  st.zIndex = String(m.z);
  st.top = m.top + "px";
  st.left = m.left + "px";
  st.height = m.track + "px";
  bar.firstChild.style.top = m.at + "px";
  bar.firstChild.style.height = m.thumb + "px";
}

const place = (pane, bar) => apply(bar, measure(pane, bar));

function attach(pane) {
  const bar = document.createElement("div");
  bar.className = "vs";
  bar.setAttribute("aria-hidden", "true");
  bar.append(document.createElement("i"));
  bar.__keep = true;
  bar.hidden = true;
  bars.set(pane, bar);
  pane.addEventListener("scroll", () => place(pane, bar), { passive: true });
}

// after every draw: new panes get a bar, gone ones lose theirs, all are placed
export function syncScrollbars(root) {
  for (const pane of root.querySelectorAll(PANES)) if (!bars.has(pane)) attach(pane);
  for (const [pane, bar] of bars) if (!pane.isConnected) { bar.remove(); bars.delete(pane); }
  // every read first, then every write: one layout per draw
  const all = [...bars].map(([pane, bar]) => [bar, measure(pane, bar)]);
  for (const [bar, m] of all) apply(bar, m);
}
