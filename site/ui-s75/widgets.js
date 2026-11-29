// The S75 UI's building blocks (README section 2), as h() trees.

import { h } from "./vdom.js";
import { iconUrl } from "./icons.js";
import { U } from "./ctx.js";

const asset = (p) => new URL(`assets/${p}`, import.meta.url).href;

// natural sizes; everything is drawn at 2x
const FW_SIZE = {
  "0122": [18, 14], "0166": [18, 14], "0451": [17, 14], "0589": [18, 14],
  "0310": [13, 14], "1300": [18, 14], "1303": [26, 14], "1372": [18, 14], "1373": [18, 14], "1515": [18, 14],
  "1530": [18, 14], "1546": [18, 14],
};
const CROP_SIZE = {
  radio_on: [12, 12], radio_off: [12, 12], chk_on: [12, 12], chk_off: [12, 12],
  mid_ok: [12, 9], pop_x: [26, 87], pop_i: [26, 87], pop_q: [26, 87], pop_bang: [26, 87],
  sb_gprs: [9, 13], sb_gprs_540: [14, 13], sb_gprs_541: [14, 13], sb_gprs_542: [13, 13],
  sb_signal_full: [28, 10], sync: [14, 14], xch: [240, 102],
};

// kept, so the browser keeps them decoded for the page's life
const kept = [];
export function preloadPictures(list) {
  return Promise.all(list.map((p) => {
    const img = new Image();
    img.src = asset(p);
    kept.push(img);
    return img.decode().catch(() => {});
  }));
}

export const fwSrc = (n) => asset(`fw/${n}.webp`);
export const cropSrc = (n) => asset(`crops/${n}.webp`);

// a firmware picture at 2x; alt only where it carries meaning
export function fw(n, { alt = "", cls, scale = 2 } = {}) {
  const [w, hh] = FW_SIZE[n] ?? [14, 14];
  return h("img", { src: fwSrc(n), width: w * scale, height: hh * scale, alt, class: cls, draggable: "false" });
}
export function crop(n, { alt = "", cls, scale = 2 } = {}) {
  const [w, hh] = CROP_SIZE[n] ?? [12, 12];
  return h("img", { src: cropSrc(n), width: w * scale, height: hh * scale, alt, class: cls, draggable: "false" });
}

// a pixel icon in currentColor
export function icon(name, cls) {
  const u = iconUrl(name);
  return h("i", { class: ["px", cls, u.colour ? "pxc" : ""], style: { "--i": u.mask, "--c": u.colour }, "aria-hidden": "true" });
}

export function titleBar({ pic, title, onClose, id, closeLabel = "Close", label }) {
  return h("div", { class: "tt" },
    pic && h("i", { class: "tic" }, typeof pic === "string" ? fw(pic) : pic),
    h("b", { class: "tn", id, "aria-label": label }, title),
    onClose && h("button", { class: "xbtn", type: "button", "aria-label": closeLabel, "data-nav": "back", onClick: onClose },
      icon("px9-close")));
}

// soft keys: { text, onClick, disabled } each side; mid adds the joystick tick
export function softKeys({ left, right, mid }) {
  const key = (k, cls) => k
    ? h("button", { class: cls, type: "button", disabled: !!k.disabled, onClick: k.onClick,
      "data-nav": k.nav, "data-test": k.test, "aria-disabled": k.disabled ? "true" : null }, k.text)
    : h("span", { class: cls, style: "flex:1 1 0" });
  return h("div", { class: "sk" },
    key(left, "skl"),
    mid ? h("button", { class: "mid", type: "button", "aria-label": mid.label ?? left?.text,
      disabled: !!left?.disabled, onClick: left?.onClick },
    h("img", { src: cropSrc("mid_ok"), width: 24, height: 18, alt: "" })) : null,
    key(right, "skr"));
}

export function screen({ pic, title, titleLabel, closeLabel, onClose, head, body, left, right, mid, cls, bodyCls, key, id, extra }) {
  const tid = id ? id + "-t" : undefined;
  return h("section", { class: ["scr", cls], key, id, role: "region", "aria-labelledby": tid },
    titleBar({ pic, title, onClose, id: tid, label: titleLabel, closeLabel }),
    head,
    h("div", { class: ["sb", bodyCls] }, h("div", { class: "sbi" }, body)),
    (left || right) && softKeys({ left, right, mid }),
    extra);
}

export const lab = (text, attrs) => h("p", { class: "lab", ...attrs }, text);
export const txt = (text, cls) => h("p", { class: ["txt", cls] }, text);

// a row: bitmap (radio/check) or none, the label, an optional value right
// on the first line (or the second when it does not fit), an optional
// second line, and a chevron for rows that open a screen
export function row({ kind, on, label, value, line2, chev, disabled, onClick, key, attrs, test }) {
  const bm = kind === "radio" ? crop(on ? "radio_on" : "radio_off", { cls: "bm" })
    : kind === "check" ? crop(on && !disabled ? "chk_on" : "chk_off", { cls: "bm" }) : null;
  const role = kind === "radio" ? "radio" : kind === "check" ? "checkbox" : null;
  return h("button", {
    class: ["it", line2 ? "two" : "", bm ? "" : "nobm", disabled ? "dis" : ""],
    type: "button", role, key,
    "aria-checked": role ? String(!!on && !disabled) : null,
    "aria-disabled": disabled ? "true" : null,
    "data-test": test,
    onClick: disabled ? null : onClick,
    ...attrs,
  },
  bm,
  h("span", { class: "c" },
    h("span", { class: "l1", style: "flex-wrap:wrap" },
      h("span", { class: "lt" }, label),
      value != null && value !== "" ? h("span", { class: "rv" }, value) : null),
    line2 ? h("span", { class: "l2" }, line2) : null),
  chev ? h("i", { class: "chev", "aria-hidden": "true" }) : null);
}

export function infoBox(rows, attrs) {
  return h("div", { class: "ib", ...attrs },
    rows.filter(Boolean).map(([k, v, cls]) =>
      h("div", { class: "ibr" }, h("span", { class: "ibl" }, k), h("b", { class: ["ibv", cls] }, v))));
}

export function greenBtn({ text, line2, iconEl, onClick, disabled, aria, test }) {
  return h("button", { class: "gb", type: "button", disabled: !!disabled, onClick, "aria-label": aria, "data-test": test },
    h("span", { class: "g1" }, iconEl, text),
    line2 ? h("span", { class: "g2" }, line2) : null);
}

// "Flash  64 MiB": a name and its size, the frames' 14px apart
export const sized = (name, size) => h("span", null, name, h("span", { class: "wg" }, " "), size);

export function smallBtn({ text, onClick, test }) {
  return h("button", { class: "gbs", type: "button", onClick, "data-test": test }, text);
}

export function iconBtn({ name, label, onClick, disabled, cls, children, test, attrs }) {
  return h("button", { class: ["ibtn", cls], type: "button", "aria-label": label, title: label, disabled: !!disabled, onClick, "data-test": test, ...attrs },
    children ?? icon(name, "p12"));
}

// a text field edited in place; commit runs on Enter and when it loses focus
export function field({ id, value, placeholder, disabled, inputmode, maxlength, onInput, onCommit, aria, filter }) {
  return h("input", {
    class: "fld", id, type: "text", value, placeholder, disabled: !!disabled,
    inputmode, maxlength, "aria-label": aria, autocomplete: "off", spellcheck: "false",
    autocapitalize: "off",
    onInput: (e) => {
      if (filter) {
        const v = filter(e.target.value);
        if (v !== e.target.value) e.target.value = v;
      }
      onInput?.(e.target.value);
    },
    onKeyDown: (e) => {
      if (e.key === "Enter") { e.preventDefault(); onCommit?.(e.target.value, "enter"); }
    },
    // a popup its check opens (a bad value) goes back to this field
    onFocusOut: (e) => {
      U.blurField = e.target;
      try { onCommit?.(e.target.value, "blur"); } finally { U.blurField = null; }
    },
  });
}

export function popupIcon(kind) {
  return crop({ x: "pop_x", i: "pop_i", q: "pop_q", bang: "pop_bang" }[kind] ?? "pop_i");
}
