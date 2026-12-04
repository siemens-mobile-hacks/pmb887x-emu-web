// Board configs: the ustar reader for boards.tar and the readers over the
// boards' TOML text. Pure code; app.js fills boardText from boards.tar.

// Tiny ustar reader: regular files only, through writeFn(name, bytes).
// A pax extended header ('x') or GNU long name ('L') is not a file but the
// full name of the next one; pax globals ('g') and macOS's AppleDouble
// "._*" companions are skipped. Throws on a header without the ustar magic
// (POSIX "ustar\0" or GNU "ustar  "): that is no archive this can read.
export function untar(buf, writeFn) {
  const dec = new TextDecoder();
  const str = (bytes) => dec.decode(bytes).replace(/\0.*$/s, "");
  let off = 0;
  let longName = null;
  while (off + 512 <= buf.byteLength) {
    const h = new Uint8Array(buf, off, 512);
    let name = str(h.subarray(0, 100));
    if (!name) break;
    const magic = String.fromCharCode(...h.subarray(257, 263));
    if (magic !== "ustar\0" && magic !== "ustar ")
      throw new Error(`not a ustar archive (header at ${off})`);
    const size = parseInt(str(h.subarray(124, 136)).replace(/ .*$/, ""), 8) || 0;
    const type = String.fromCharCode(h[156]);
    const data = new Uint8Array(buf, off + 512, Math.min(size, buf.byteLength - off - 512));
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") { longName = paxPath(data) ?? longName; continue; }
    if (type === "L") { longName = str(data); continue; }
    if (longName != null) {
      name = longName;
      longName = null;
    } else if (magic === "ustar\0") {
      // POSIX only: GNU keeps other fields there
      const prefix = str(h.subarray(345, 500));
      if (prefix) name = prefix.replace(/\/$/, "") + "/" + name;
    }
    if (name.startsWith("./")) name = name.slice(2);
    if (name.split("/").pop().startsWith("._")) continue;
    if (type === "0" || type === "\0") writeFn(name, data);
  }
}

// the `path` record of a pax extended header: "<len> path=<value>\n" records,
// <len> counting bytes
function paxPath(data) {
  const dec = new TextDecoder();
  for (let i = 0; i < data.length;) {
    const sp = data.indexOf(0x20, i);
    const len = sp > i ? parseInt(dec.decode(data.subarray(i, sp)), 10) : NaN;
    if (!(len > sp - i)) break;
    const rec = dec.decode(data.subarray(sp + 1, i + len - 1));
    if (rec.startsWith("path=")) return rec.slice(5);
    i += len;
  }
  return null;
}

export const boardText = new Map();   // "siemens-s75.toml" -> file contents

// The size qemu's panel model (qemu-wasm/hw/lcd) gives a config that names only
// the type; any other model takes lcd.c's default.
const PANEL_SIZES = {
  l2f50250: [130, 130], lh15kah2: [130, 130], pcf8882: [132, 176], ssd1286: [132, 176],
};
const PANEL_DEFAULT = [240, 320];

// `[peripheral.LCD0] width/height` of the board or an include it `extends`,
// else the size of the panel `type` it names
export function readPanel(file) {
  let type = null;
  for (const [, txt] of boardChain(file)) {
    const sec = txt.match(/\[peripheral\.LCD0\]([\s\S]*?)(?=\n\[|$)/);
    if (!sec) continue;
    const w = sec[1].match(/^[ \t]*width[ \t]*=[ \t]*(\d+)/m);
    const h = sec[1].match(/^[ \t]*height[ \t]*=[ \t]*(\d+)/m);
    if (w && h) return { w: +w[1], h: +h[1] };
    type ??= sec[1].match(/^[ \t]*type[ \t]*=[ \t]*"([^"]+)"/m)?.[1] ?? null;
  }
  if (!type) return null;
  const [w, h] = PANEL_SIZES[type] ?? PANEL_DEFAULT;
  return { w, h };
}

// The same configs carry the device's real name in `[board] vendor/model`,
// which is what qemu itself prints at boot ("Board: Siemens S75").
export function readBoardName(file) {
  for (const [, txt] of boardChain(file)) {
    const name = boardNameIn(txt);
    if (name) return name;
  }
  return null;
}

// one config's own `[board] vendor/model`, not its includes'
export function boardNameIn(txt) {
  const sec = txt.match(/\[board\]([\s\S]*?)(?=\n\[|$)/);
  if (!sec) return null;
  const v = sec[1].match(/^[ \t]*vendor[ \t]*=[ \t]*"([^"]+)"/m);
  const m = sec[1].match(/^[ \t]*model[ \t]*=[ \t]*"([^"]+)"/m);
  return v && m ? `${v[1]} ${m[1]}` : null;
}

// The phone's system connector is a peripheral of type "accessory-connector":
// `accessories` is a (multi-line) inline table of profiles, `default` the one
// plugged in at boot, `unplugged` the one that means nothing is.
// -> { names: [...profiles], default, unplugged } or null (no connector).
export function readAccessories(file) {
  for (const [, txt] of boardChain(file)) {
    for (const sec of txt.matchAll(/(?:^|\n)\[peripheral\.[^\]]+\]([\s\S]*?)(?=\n\[|(?![\s\S]))/g)) {
      const body = sec[1];
      if (!/^[ \t]*type[ \t]*=[ \t]*"accessory-connector"/m.test(body)) continue;
      const key = (k) => body.match(new RegExp(`^[ \\t]*${k}[ \\t]*=[ \\t]*"([^"]+)"`, "m"))?.[1] ?? null;
      const start = body.search(/^[ \t]*accessories[ \t]*=[ \t]*\{/m);
      const names = [];
      if (start >= 0) {
        // the profile names are the keys one brace deep
        let level = 0;
        const tok = /\{|\}|"(?:[^"\\]|\\.)*"|#[^\n]*|([A-Za-z0-9_-]+)[ \t]*=/g;
        tok.lastIndex = body.indexOf("{", start);
        for (let m; (m = tok.exec(body));) {
          if (m[0] === "{") level++;
          else if (m[0] === "}" && --level === 0) break;
          else if (m[1] && level === 1) names.push(m[1]);
        }
      }
      return { names, default: key("default"), unplugged: key("unplugged") };
    }
  }
  return null;
}

// the transceiver models qemu has (hw/gsm): a board with one gets the cell
export const RADIO_TYPE_RE = /^[ \t]*type[ \t]*=[ \t]*"(?:hd155153np|hd155155npeb|hd155165bp|pmb6270|pmb6272|bright-6pla)"/m;

// The board's config files, the board itself first. An `extends` path is
// relative to the file that names it, as qemu reads it (board.c).
export function boardChain(file, depth = 0) {
  const txt = boardText.get(file);
  if (!txt || depth > 4) return [];
  const ext = txt.match(/^[ \t]*extends[ \t]*=[ \t]*"([^"]+)"/m);
  return [[file, txt], ...(ext ? boardChain(siblingPath(file, ext[1]), depth + 1) : [])];
}

function siblingPath(file, rel) {
  const out = [];
  for (const p of [...file.split("/").slice(0, -1), ...rel.split("/")]) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}


// The page shows the phone's LCD panel, the one console qemu's page display
// listens on, and every board with a screen declares it as LCD0. The bare
// chip boards (apoxi-, generic-, siemens-pmb8875/6) and the Panasonics have
// none: on wasm qemu stops at once with "wasm display: no console found".
const LCD0_RE = /^\[peripheral\.LCD0\]/m;
export function boardHasDisplay(device) {
  return boardChain(device + ".toml").some(([, txt]) => LCD0_RE.test(txt));
}

// the chip a board runs on, its config's cpu.type (keyboards.js settings go by it)
export const CPU_TYPE_RE = /^[ \t]*cpu\.type[ \t]*=[ \t]*"([^"]+)"/m;
export function boardCpu(device) {
  for (const [, txt] of boardChain(device + ".toml")) {
    const m = txt.match(CPU_TYPE_RE);
    if (m) return m[1];
  }
  return null;
}

// Does a GSM run of this board have a transceiver to receive with?
export function gsmBoardHasRadio(device) {
  return boardChain(device + ".toml").some(([, txt]) => RADIO_TYPE_RE.test(txt));
}

// Does the board have a memory card slot for a -drive if=sd? (qemu refuses
// an sd drive no slot takes)
export const SD_SLOT_RE = /^[ \t]*type[ \t]*=[ \t]*"sd-slot"/m;
export function boardHasSdSlot(device) {
  return boardChain(device + ".toml").some(([, txt]) => SD_SLOT_RE.test(txt));
}

// The startup modes the board defines ([startup.ONLINE], [startup.PTEST],
// [startup.OFFLINE]); qemu stops with "'OFFLINE' is required" for one it
// lacks. Online when the config names none.
export function boardStartups(device) {
  const modes = new Set();
  for (const [, txt] of boardChain(device + ".toml")) {
    for (const m of txt.matchAll(/^\[startup\.([A-Z]+)\]/gm)) modes.add(m[1]);
  }
  if (!modes.size) modes.add("ONLINE");
  return [...modes];
}

// Does the firmware read the RTC as local time? LG boards set [rtc]
// format = "calendar" (rtc.c): their firmware shows the counter as it is.
// Siemens firmware takes it as GMT and adds its own time-zone setting.
export function boardRtcLocal(device) {
  for (const [, txt] of boardChain(device + ".toml")) {
    const sec = txt.match(/^\[rtc\][^\n]*\n((?:(?!\[)[^\n]*\n?)*)/m)?.[1] ?? "";
    const m = sec.match(/^[ \t]*format[ \t]*=[ \t]*"(\w+)"/m) ?? txt.match(/^[ \t]*rtc\.format[ \t]*=[ \t]*"(\w+)"/m);
    if (m) return m[1] === "calendar";
  }
  return false;
}

// Does the board have a SIM slot for a -device gsm-sim to sit in?
export const SIM_SLOT_RE = /^[ \t]*type[ \t]*=[ \t]*"iso7816-slot"/m;
export function boardHasSimSlot(device) {
  return boardChain(device + ".toml").some(([, txt]) => SIM_SLOT_RE.test(txt));
}

// Each flash chip's size, 2^n at its CFI query's byte 0x27
// (qemu-wasm/hw/block/cfi-flash/parts.c), keyed "vid:pid" as the boards name them
const FLASH_CHIPS = new Map([
  ["0001:227e", 32 << 20], ["0020:8819", 64 << 20], ["0089:880d", 32 << 20], ["0089:8819", 32 << 20],
  ["0089:881c", 32 << 20], ["0089:887e", 64 << 20], ["0089:88b0", 128 << 20],
]);
// the smallest flash any board has: a file under it is no fullflash
export const FLASH_MIN = Math.min(...FLASH_CHIPS.values());

// The size of the board's fullflash: its cfi-flash chips together, as qemu
// lays them out in the one image, which must be exactly that big
// (board/devices.c). Sections merge across the extends chain, the board's
// own first. null for a chip the table lacks, or a board with none.
export function boardFlashSize(device) {
  const sections = new Map();   // "peripheral.FLASH0" -> { type, chip }
  for (const [, txt] of boardChain(device + ".toml")) {
    const parts = txt.split(/^[ \t]*\[([^\]\n]+)\][ \t]*(?:#.*)?$/m);
    for (let i = 1; i < parts.length; i += 2) {
      const sec = sections.get(parts[i]) ?? { type: null, chip: null };
      sections.set(parts[i], sec);
      const body = parts[i + 1];
      sec.type ??= body.match(/^[ \t]*type[ \t]*=[ \t]*"([^"]+)"/m)?.[1] ?? null;
      const f = body.match(/^[ \t]*flash[ \t]*=[ \t]*\{[^}]*?vid[ \t]*=[ \t]*0x([0-9a-f]+)[^}]*?pid[ \t]*=[ \t]*\[?[ \t]*0x([0-9a-f]+)/im);
      if (f) sec.chip ??= `${f[1].padStart(4, "0")}:${f[2].padStart(4, "0")}`.toLowerCase();
    }
  }
  let size = 0;
  for (const { type, chip } of sections.values()) {
    if (type !== "cfi-flash") continue;
    const n = FLASH_CHIPS.get(chip);
    if (!n) return null;
    size += n;
  }
  return size || null;
}

// The keys the board has, by the names qemu gives them
// (hw/arm/pmb887x/board/keyboard.c): every `keys.NAME` of a key-matrix and
// the `key = "NAME"` of every key-switch, over the extends chain. A section
// is one across the chain, as qemu merges it: a board that adds keys to its
// include's matrix (the SK65 RU) names no type of its own. null when the
// board declares no keys (the bare chip boards).
export function boardKeys(device) {
  const sections = new Map();   // "peripheral.KEYPAD_MATRIX" -> { type, keys }
  for (const [, txt] of boardChain(device + ".toml")) {
    const parts = txt.split(/^[ \t]*\[([^\]\n]+)\][ \t]*(?:#.*)?$/m);
    for (let i = 1; i < parts.length; i += 2) {
      const sec = sections.get(parts[i]) ?? { type: null, keys: [] };
      sections.set(parts[i], sec);
      const body = parts[i + 1];
      sec.type ??= body.match(/^[ \t]*type[ \t]*=[ \t]*"([^"]+)"/m)?.[1] ?? null;
      for (const m of body.matchAll(/^[ \t]*keys\.([A-Z0-9_]+)[ \t]*=/gm)) sec.keys.push(m[1]);
      const sw = body.match(/^[ \t]*key[ \t]*=[ \t]*"([A-Z0-9_]+)"/m);
      if (sw) sec.keys.push(sw[1]);
    }
  }
  const keys = new Set();
  for (const { type, keys: names } of sections.values()) {
    if (type === "key-matrix" || type === "key-switch") for (const k of names) keys.add(k);
  }
  return keys.size ? keys : null;
}
