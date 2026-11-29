// The virtual network's services in the browser (doc/gsm-relay.md): SMS,
// calls and USSD between the phones of every page (and real phones) on one
// relay server. qemu's cell (hw/gsm/gsm-relay.c)
// talks the relay's byte protocol over a chardev that is the page
// (ui/page-fork.c: "-chardev wasm-gsm", read with _wasm_gsmrelay_take, written
// with _wasm_gsmrelay_put, the link's state given with _wasm_gsmrelay_open),
// and this carries the bytes over a WebSocket to serve.mjs's /gsmrelay,
// which pipes them to the relay's TCP port.
//
// The relay names each phone by the last digits of its IMSI (it moves to the
// next free number when that one is taken) and says which number it gave in
// an 'N' frame; the page shows it. Each page gets an IMSI of its own,
// kept in localStorage so the number stays the same across reloads:
// simImsi() below.
//
// Online now: the page adds frames of its own to the cell's stream, an 'O'
// (show my number, nickname) when the link opens and on every change, and
// reads the relay's 'o' lists of the other phones that show their number.

const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 30000;
const HELD_MS = 60000;
const RELAY_BUF = 4096;   // RELAY_BUF_SIZE in qemu/ui/page-wasm.c
// relay bytes the cell has not taken: more means the emulator stalled, and the
// link is closed (and redialled) rather than handing the cell speech that old
const PENDING_MAX = 256 * 1024;
// 'O' frames at most this often: the relay's bucket allows 30 a minute
const PRESENCE_GAP = 2000;
const NICK_MAX = 16;
const ONLINE = 0x6f;     // 'o'
const NUMBER = 0x4e;     // 'N'

// state: "idle" (no machine yet), "connecting", "online", "offline" (the
// relay is not reachable; retried after a backoff), "off" after stop().
// onChange("state"), onChange("number") and onChange("online") follow each
// change.
// alive(): is the module still running? Once it says no, or a call into the
// module throws (it aborted), the link stops by itself.
// presence: { show, nick }, what the relay is told first; setPresence()
// changes it.
// online: { numbers: [{ number, nick }], others } from the relay, null until
// its first list on this link: the other phones that show their number, and
// how many other phones are connected, shown or not.
export class GsmRelay {
  constructor(module, { url = relayUrl(), onChange = () => {}, alive = () => true,
    presence = { show: false, nick: "" } } = {}) {
    this.m = module;
    this.url = url;
    this.onChange = onChange;
    this.alive = alive;
    this.ws = null;
    this.timer = 0;
    this.state = "idle";
    this.number = "";
    this.backoff = BACKOFF_MIN;
    this.retryAt = 0;
    this.openedAt = 0;
    this.pending = [];       // relay bytes qemu has not taken yet
    this.pendingBytes = 0;
    this.rx = new Uint8Array(0);  // a frame of the relay cut by a message end
    this.bytes = { in: 0, out: 0 };
    this.presence = { show: !!presence.show, nick: cleanNick(presence.nick) };
    this.presenceDue = false;
    this.presenceAt = 0;
    // bytes left of the cell's frame that is going out (-1: its length byte):
    // the page's own frames go in only where the cell's end
    this.txLeft = 0;
    this.online = null;
    this.onlineParts = [];
  }

  setPresence({ show, nick }) {
    const p = { show: !!show, nick: cleanNick(nick) };
    if (p.show === this.presence.show && p.nick === this.presence.nick) return;
    this.presence = p;
    this.presenceDue = true;
    this.poll();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), 20);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = 0;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.setState("off");
  }

  // fn() against the module, unless it is gone: then the link stops
  withModule(fn) {
    if (this.state === "off") return;
    try {
      if (!this.alive()) throw new Error("the emulator has exited");
      fn();
    } catch (e) {
      console.warn("gsm-relay: stopped:", e?.message ?? e);
      this.stop();
    }
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.onChange("state");
  }

  connect() {
    const ws = this.ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.openedAt = 0;
    this.setState("connecting");
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.openedAt = Date.now();
      this.pending = [];
      this.pendingBytes = 0;
      this.rx = new Uint8Array(0);
      this.txLeft = 0;
      this.presenceDue = true;
      this.presenceAt = 0;
      this.onlineParts = [];
      this.sendPresence();
      this.withModule(() => {
        this.m._wasm_gsmrelay_open(1);
        this.setState("online");
      });
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || !(e.data instanceof ArrayBuffer)) return;
      const data = new Uint8Array(e.data);
      this.bytes.in += data.length;
      this.watch(data);
      this.pending.push(data);
      this.pendingBytes += data.length;
      this.withModule(() => this.feed());
      if (this.ws !== ws) return;
      if (this.pendingBytes > PENDING_MAX) {
        ws.close();
        return;
      }
      // a background tab's timers fire once a second at best (once a minute
      // after 5 minutes): what the relay sends drives the pump too
      this.poll();
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.online = null;
      this.withModule(() => this.m._wasm_gsmrelay_open(0));
      if (this.state === "off") return;
      const now = Date.now();
      if (this.openedAt && now - this.openedAt >= HELD_MS) this.backoff = BACKOFF_MIN;
      this.retryAt = now + this.backoff;
      this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX);
      this.setState("offline");
    };
  }

  // the relay's frames are [type][length][payload]: 'N' carries the number,
  // 'o' a part of the Online now list
  watch(data) {
    let b = this.rx.length ? concat(this.rx, data) : data;
    let i = 0;
    while (b.length - i >= 2 && b.length - i >= 2 + b[i + 1]) {
      const p = b.subarray(i + 2, i + 2 + b[i + 1]);
      if (b[i] === NUMBER) {
        const n = String.fromCharCode(...p);
        if (n !== this.number) {
          this.number = n;
          this.onChange("number");
        }
      } else if (b[i] === ONLINE) {
        this.onlinePart(p);
      }
      i += 2 + b[i + 1];
    }
    this.rx = b.slice(i);
  }

  // [part][parts][others u16][entries]: the list is whole with its last part
  onlinePart(p) {
    if (p.length < 4 || p[0] >= p[1] || p[0] !== this.onlineParts.length) {
      this.onlineParts = [];
      if (p.length < 4 || p[0] !== 0 || p[1] === 0) return;
    }
    this.onlineParts.push(p.slice());
    if (p[0] < p[1] - 1) return;
    const parts = this.onlineParts;
    this.onlineParts = [];
    const numbers = [];
    const text = new TextDecoder();
    for (const q of parts) {
      let i = 4;
      while (i + 2 <= q.length) {
        const number = String.fromCharCode(...q.subarray(i + 1, i + 1 + q[i]));
        i += 1 + q[i];
        const nick = cleanNick(text.decode(q.subarray(i + 1, i + 1 + (q[i] ?? 0))));
        i += 1 + (q[i] ?? 0);
        if (i <= q.length && /^\d{1,20}$/.test(number) && number !== this.number) numbers.push({ number, nick });
      }
    }
    this.online = { numbers, others: (parts[0][2] << 8) | parts[0][3] };
    this.onChange("online");
  }

  // the cell's frames going out, to know where one ends
  skipFrames(d) {
    let i = 0;
    while (i < d.length) {
      if (this.txLeft > 0) {
        const k = Math.min(this.txLeft, d.length - i);
        this.txLeft -= k;
        i += k;
      } else if (this.txLeft < 0) {
        this.txLeft = d[i++];
      } else {
        this.txLeft = -1;
        i++;
      }
    }
  }

  // 'O' [flags: 1 = show my number][nickname UTF-8], between the cell's
  // frames and at most every PRESENCE_GAP
  sendPresence() {
    const ws = this.ws;
    if (!this.presenceDue || this.txLeft || ws?.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.presenceAt < PRESENCE_GAP) return;
    const nick = new TextEncoder().encode(this.presence.nick);
    const f = new Uint8Array(3 + nick.length);
    f.set([0x4f, 1 + nick.length, this.presence.show ? 1 : 0]);
    f.set(nick, 3);
    ws.send(f);
    this.bytes.out += f.length;
    this.presenceDue = false;
    this.presenceAt = Date.now();
  }

  // into qemu's ring as far as it has room; the rest waits for the next poll
  feed() {
    const m = this.m;
    const buf = Number(m._wasm_gsmrelay_buf());
    while (this.pending.length) {
      const d = this.pending[0];
      const n = Math.min(d.length, RELAY_BUF);
      m.HEAPU8.set(d.subarray(0, n), buf);
      const took = m._wasm_gsmrelay_put(n);
      this.pendingBytes -= took;
      if (took < d.length) this.pending[0] = d.subarray(took);
      else this.pending.shift();
      if (took < n) break;
    }
  }

  poll() {
    this.withModule(() => this.pump());
  }

  pump() {
    const m = this.m;
    if (!m._wasm_gsmrelay_ready()) return;
    if (!this.ws && Date.now() >= this.retryAt) this.connect();
    if (this.pending.length) this.feed();
    const buf = Number(m._wasm_gsmrelay_buf());
    let len;
    while ((len = m._wasm_gsmrelay_take()) > 0) {
      if (this.ws?.readyState !== WebSocket.OPEN) continue;
      const d = m.HEAPU8.slice(buf, buf + len);
      this.ws.send(d);
      this.bytes.out += len;
      this.skipFrames(d);
      this.sendPresence();
    }
    this.sendPresence();
  }
}

// at most NICK_MAX characters, none of them a control or format character
// (the relay keeps only the S75 font's own; the UI filters as typed)
function cleanNick(nick) {
  return [...String(nick ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "")].slice(0, NICK_MAX).join("").trim();
}

function concat(a, b) {
  const c = new Uint8Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
}

export function relayUrl() {
  const u = new URL("gsmrelay", location.href);
  u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return u.href;
}

// Does this server pipe /gsmrelay to a relay? (serve.mjs answers a plain GET
// with {"relay": true} when GSM_RELAY is set.)
export async function relayOffered() {
  try {
    const res = await fetch("gsmrelay", { cache: "no-store" });
    return res.ok && (await res.json()).relay === true;
  } catch {
    return false;
  }
}

// The SIM's IMSI for this page: the operator's MCC+MNC and subscriber
// digits of its own, kept in localStorage ("gsm-relay-imsi": a list, one per
// tab open at once) so a reload keeps its number. A tab holds its entry with
// a Web Lock while it runs, so a second tab takes the next free one or adds
// a new one: two tabs with one IMSI would be one phone to the relay. Where the
// browser has no Web Locks, or refuses them (site data blocked), no tab can
// tell which entries are taken: each tab then keeps its own in
// sessionStorage, which a reload of that tab keeps.
const IMSI_KEY = "gsm-relay-imsi";
const TAB_IMSI_KEY = "gsm-relay-imsi-tab";
let heldImsi = null;

const newSubscriber = (taken = []) => {
  let s;
  do {
    s = Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => x % 10).join("");
  } while (taken.includes(s));
  return s;
};

export async function simImsi(operator) {
  if (heldImsi) return imsiOf(operator, heldImsi);
  if (!navigator.locks) return tabImsi(operator);
  let list = [];
  try { list = JSON.parse(localStorage.getItem(IMSI_KEY) ?? "[]"); } catch {}
  if (!Array.isArray(list)) list = [];
  list = list.filter((s) => /^\d{10}$/.test(s));
  for (const s of list) {
    const held = await hold(s);
    if (held === null) return tabImsi(operator);
    if (held) return imsiOf(operator, heldImsi = s);
  }
  const s = newSubscriber(list);
  if (await hold(s) === null) return tabImsi(operator);
  list.push(s);
  try { localStorage.setItem(IMSI_KEY, JSON.stringify(list)); } catch {}
  return imsiOf(operator, heldImsi = s);
}

function tabImsi(operator) {
  let s = null;
  try { s = sessionStorage.getItem(TAB_IMSI_KEY); } catch {}
  if (!/^\d{10}$/.test(s ?? "")) {
    s = newSubscriber();
    try { sessionStorage.setItem(TAB_IMSI_KEY, s); } catch {}
  }
  return imsiOf(operator, heldImsi = s);
}

const imsiOf = (operator, subscriber) => operator + subscriber.slice(operator.length - 5);

// taken for as long as the tab lives; false if another tab has it, null if
// the browser refuses the lock (site data blocked)
function hold(s) {
  return new Promise((resolve) => {
    navigator.locks.request(`gsm-relay-imsi-${s}`, { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      return lock ? new Promise(() => {}) : undefined;
    }).catch(() => resolve(null));
  });
}
