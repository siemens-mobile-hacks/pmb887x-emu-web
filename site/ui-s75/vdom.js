// A small DOM patcher: views are plain functions returning h() trees, and
// patch() brings the live DOM in line with them in place, so focus, caret,
// scroll positions and the moved-in emulator elements (canvas, keypad)
// survive every redraw.

const TEXT = Symbol("text");
const RAW = Symbol("raw");

export function h(tag, props, ...children) {
  return { tag, props: props ?? {}, children: flat(children), key: props?.key };
}

// an existing DOM node, placed as it is
export const raw = (node) => ({ tag: RAW, node, key: node });

function flat(list, out = []) {
  for (const c of list) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) flat(c, out);
    else if (typeof c === "object") out.push(c);
    else out.push({ tag: TEXT, text: String(c) });
  }
  return out;
}

const PROPS = new Set(["value", "checked", "disabled", "indeterminate", "selected"]);

function setProp(el, name, value, old) {
  if (name === "key" || name === "ref") return;
  if (name.startsWith("on")) {
    const type = name.slice(2).toLowerCase();
    el.__h ??= {};
    // one listener per type, for the element's life; it calls whatever
    // handler the latest draw gave (none while a row is disabled)
    if (!(type in el.__h)) el.addEventListener(type, (e) => el.__h[type]?.(e));
    el.__h[type] = value ?? null;
    return;
  }
  if (name === "class") {
    const v = Array.isArray(value) ? value.flat(Infinity).filter(Boolean).join(" ") : value ?? "";
    if (el.getAttribute("class") !== v) {
      if (v) el.setAttribute("class", v); else el.removeAttribute("class");
    }
    return;
  }
  if (name === "style") {
    if (typeof value === "object" && value) {
      const prev = typeof old === "object" && old ? old : {};
      for (const k of Object.keys(prev)) if (!(k in value)) el.style.removeProperty(k);
      for (const [k, v] of Object.entries(value)) {
        if (v == null || v === false) el.style.removeProperty(k);
        else if (el.style.getPropertyValue(k) !== String(v)) el.style.setProperty(k, String(v));
      }
    } else if ((el.getAttribute("style") ?? "") !== (value ?? "")) {
      el.setAttribute("style", value ?? "");
    }
    return;
  }
  if (PROPS.has(name)) {
    // a field being typed in keeps what the user typed
    if (name === "value" && el === document.activeElement) return;
    if (el[name] !== value) el[name] = value ?? (name === "value" ? "" : false);
    return;
  }
  if (value == null || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else {
    const v = value === true ? "" : String(value);
    if (el.getAttribute(name) !== v) el.setAttribute(name, v);
  }
}

function create(v) {
  if (v.tag === TEXT) return document.createTextNode(v.text);
  if (v.tag === RAW) return v.node;
  const el = document.createElement(v.tag);
  el.__v = v;
  for (const [k, val] of Object.entries(v.props)) setProp(el, k, val);
  patchChildren(el, v.children);
  v.props.ref?.(el);
  return el;
}

function same(node, v) {
  if (v.tag === TEXT) return node.nodeType === 3;
  if (v.tag === RAW) return node === v.node;
  return node.nodeType === 1 && node.__v && node.localName === v.tag
    && node.__v.key === v.key;
}

function update(el, v) {
  if (v.tag === TEXT) {
    if (el.data !== v.text) el.data = v.text;
    return;
  }
  if (v.tag === RAW) return;
  const old = el.__v.props;
  for (const k of Object.keys(old)) if (!(k in v.props)) setProp(el, k, null, old[k]);
  for (const [k, val] of Object.entries(v.props)) {
    if (k.startsWith("on") || old[k] !== val || PROPS.has(k) || k === "style") setProp(el, k, val, old[k]);
  }
  el.__v = v;
  patchChildren(el, v.children);
  v.props.ref?.(el);
}

export function patchChildren(parent, vs) {
  let node = parent.firstChild;
  for (const v of vs) {
    if (node && same(node, v)) {
      update(node, v);
      node = node.nextSibling;
      continue;
    }
    // a keyed or raw node further along is moved here rather than rebuilt
    let found = null;
    if (v.key != null || v.tag === RAW) {
      for (let n = node?.nextSibling; n; n = n.nextSibling) {
        if (same(n, v)) { found = n; break; }
      }
      if (!found && v.tag === RAW && v.node.parentNode) found = v.node;
    }
    const el = found ?? create(v);
    if (found) update(found, v);
    parent.insertBefore(el, node);
  }
  while (node) {
    const next = node.nextSibling;
    // emulator-owned nodes are never dropped, only parked elsewhere by the view
    if (!node.__keep) node.remove();
    node = next;
  }
}

export function patch(root, vnodes) {
  patchChildren(root, Array.isArray(vnodes) ? flat(vnodes) : flat([vnodes]));
}
