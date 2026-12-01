# The page protocol (`-display page`)

How a native qemu-system-arm and the page talk.

**What it is.** One byte stream, a qemu chardev on one end and the host bridge
(`platforms/desktop/bridge.mjs`) on the other, carrying framed binary messages. The
page itself never sees the stream: the bridge relays the messages over a
`MessagePort`, and `site/engine/engine-native.js` makes the page's engine of them:
the members `app.js` drives either engine by ([architecture.md](architecture.md),
The engine), so `app.js` drives a native qemu through the same calls it
makes on the wasm one.

**How it relates to wasm.** The wasm build does not use this protocol: there
the page calls the exports in shared memory. Both builds share the same core
(`ui/page.c`), so the two transports cannot drift apart. qemu's side is
`ui/page-ipc.c`; this fork's features are reached through `ui/page-fork.c`,
which upstream's qemu does not have.

Design and reasons: [native-ui.md](native/native-ui.md). qemu's own
description of the stream, without the hosts and the fork's features, is
`docs/interop/page-protocol.rst` on the qemu branch `ui` (`qemu-native/`).

## Starting qemu

```
qemu-system-arm … -display page,chardev=pg -chardev socket,id=pg,path=<sock>
```

**The link.**
- **Linux and macOS:** the bridge listens on a Unix socket in the run
  directory, and qemu connects to it (a client socket: no `server=on`).
- **Windows:** the bridge listens on a loopback TCP port, and qemu connects
  to it (`-chardev socket,id=pg,host=127.0.0.1,port=<port>,nodelay=on`).
  Node has no Unix sockets there, and qemu's pipe chardev polls its reads
  and never sees the host go ([native-ui.md](native/native-ui.md), section 9).
  Any local process can connect to a loopback port, so qemu proves itself:
  `-display page,chardev=pg,token-secret=<id>` with `-object
  secret,id=<id>,data=<token>` puts the token's bytes at the end of `HELLO`,
  and the bridge drops a connection whose `HELLO` does not end with this
  run's token. A connection that has sent nothing yet waits as long as the
  run's qemu lives: `HELLO` comes only after machine init (below), which a
  slow or busy PC can stretch past any fixed deadline.
- **Android:** qemu serves the socket, in the run directory
  (`-chardev socket,id=pg,path=<sock>,server=on,wait=on`: the machine waits
  for the app), and the app connects to it
  (`platforms/android/…/Session.kt`). A socket file in the app's private directory is
  reachable by the app's own uid only.

On Linux and macOS only the bridge's own child can be on the other end, and
on Android only the app's.

**What the page may send.** The page builds most host messages itself
(`site/engine/engine-native.js`), and the host passes on, as they are, only whole
messages of the types `KEY`, `FB_CREDIT`, `QUIT`, `ACCESSORY`, `MIC`,
`MUTE`, `CHAN`, `CHAN_OPEN` and `REC` (`platforms/desktop/bridge.mjs` `pageMessage`,
`Bridge.kt` `pageMessage`). `CARD` names a file qemu opens, so the host
builds it from a run path it checked. `PAUSE` is the host's own too: the
page asks for its Pause with `{ t: "pause", on }` on its port, and the host
sends `PAUSE` with what it holds itself (the Android app's background pause)
folded in, so neither undoes the other (`bridge.mjs` `Session.pause`,
`Link.kt`).

**qemu's half of the lifecycle.**
- It sends `HELLO` from display init (`qemu_init_displays()`), which comes
  after machine init: the board, the flash and the card have been read in by
  then. A client socket is connected well before (the chardev is created
  early), so the host sees the connection first and `HELLO` up to the whole
  machine init later. `HELLO` comes before anything else and before qemu
  checks for a graphic console. That lets the bridge probe a binary's caps
  with `-machine none`: it reads `HELLO`, then ends the process. Without a
  graphic console qemu sends `FB` of the monitor's text console, and no
  `FB` at all with `-monitor none`.
- The caps are decided once, at `HELLO`; a command whose cap is clear is
  ignored.
- Serial output written before `HELLO` (up to 1 MiB) is kept and sent as
  `CHAN 0` right after it.
- When the stream closes, qemu exits as on `QUIT`, `-no-shutdown` or not, so
  a bridge that died leaves no orphaned emulator behind.
- qemu's exit code is the run's exit code: 0 after `QUIT` or the guest's own
  power-off.

**Chardev backends `-display page` registers** (no options; the type name is
the backend):

| Backend | Carries |
|---|---|
| `-chardev page-serial,id=<id>` | guest output as `CHAN 0` (for `-serial chardev:<id>`); input is ignored |
| `-chardev page-relay,id=<id>` | the GSM relay link (`gsm-bts,relay=<id>`) as `CHAN 1` both ways, opened and closed by `CHAN_OPEN 1`, exactly as `wasm-gsm` is by `wasm_gsmrelay_open` |

## Framing

Every message is:

```
u32 length   bytes that follow (type + payload), little-endian
u8  type
…   payload
```

- All integers are little-endian.
- A receiver drops a message whose type it does not know, using the length
  to skip it.
- `length` never exceeds 1 MiB. qemu skips a message with length 0 or over
  1 MiB (and warns once) and goes on with the next.

**A host that stops reading.** When more than 8 MiB of qemu's output is
unsent, `STATUS`, serial `CHAN 0` and `REC_AUDIO` are dropped until the
backlog drains; the relay's bytes wait in its ring and go out as soon as it
has, and `FB` is paced by credits anyway. On a chardev without write
watches (Windows' pipe chardev, which the bridge does not use) qemu's write
would wait for the host instead.

## qemu → host

| Type | Name | Payload |
|---|---|---|
| 0x01 | `HELLO` | `u16 version` (1), `u16 0`, `u32 caps`, then the bytes of the `token-secret` object if the display names one (at most 256; none otherwise). A reader takes the first 8 bytes and ignores the rest |
| 0x02 | `FB` | `u16 width`, `u16 height` (the console's size), `u16 x`, `u16 y`, `u16 w`, `u16 h` (the rectangle that follows), then `w*h` pixels XRGB8888 (`u32` `0x00RRGGBB`, little-endian), rows packed with no padding |
| 0x03 | `STATUS` | the 64-byte record below |
| 0x04 | `CHAN` | `u8 channel` (0 serial, 1 relay), then the bytes |
| 0x05 | `REC_AUDIO` | `u32 frequency`, `u16 channels`, `u16 flags`, then S16LE interleaved frames of the mixed output (44100 Hz stereo). Frames come only while the guest's output voice runs; a gap is silence. Flag 0x1 `END`: the output voice stopped once its queue played out (the moment the wasm ring's `streaming` drops), sent with no frames; a page that plays the stream (the Android app, [android.md](native/android.md)) plays a short sound out whole on it instead of waiting for its cushion. |

### caps (`HELLO`)

| Bit | Name | Meaning |
|---|---|---|
| 0x0001 | `KEYS_TIMED` | `KEY.after_us` is honoured, and `STATUS` reports key hand-overs |
| 0x0002 | `ACCESSORY` | `ACCESSORY` plugs while running |
| 0x0004 | `CARD` | card assist: `CARD` commands and the card fields of `STATUS` |
| 0x0008 | `MIC` | `MIC` samples reach the AFE |
| 0x0010 | `RELAY` | the `page-relay` chardev exists |
| 0x0020 | `GSM_STATE` | `STATUS.gsm_state` is gsm-bts's `ms-state` |
| 0x0040 | `BANKED` | `STATUS.banked` is the vcpu-timers bank state |
| 0x0080 | `HALTS` | `STATUS.halts` counts idle halts. Never set by a native qemu: the counter exists only in the wasm build. |
| 0x0100 | `MUTE` | `MUTE` silences the audio output without stopping it |
| 0x0200 | `REC_AUDIO` | `REC` turns the `REC_AUDIO` stream on and off |
| 0x0400 | `PAUSE` | `PAUSE` stops and starts the guest |

A bit is set only when the qemu was built with the feature. Upstream's qemu
has no card assist, afe-mic, gsm-relay, `ms-state`, bank or halt counter.
The page removes whatever the caps lack ([native-ui.md](native/native-ui.md),
section 8).

### `FB`

**Credits.** qemu sends `FB` only while it holds a credit. It starts with
2, spends one per `FB` and gets them back through `FB_CREDIT`. Without a
credit it merges what changed into one dirty rectangle and sends that when a
credit comes.

**Full frames.** The first `FB` after the console is created or resized
covers the whole console.

**Bands.** A rectangle that would make a message over 1 MiB (a console far
larger than a phone's) goes as bands of whole rows, one `FB` per credit. A
console wider or taller than 65535 pixels is not sent.

**Refresh.** qemu polls the console as the wasm build does without
vcpu-timers (`ui/page.c`):
the interval halves (to 16 ms) while frames change and doubles (to 500 ms)
while they do not, because the LCD redraws only when polled.

### `STATUS`

A fixed 64-byte record, sent at most every 20 ms when any field changed.
It is sent at once, from a bottom half, when the key queue drains and after
a command has been applied, so that nothing waits a full period for those.

| Offset | Field | Meaning |
|---|---|---|
| 0 | `i64 vclock_ns` | `qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL)` |
| 8 | `u64 fb_updates` | console blits so far (`page_fb.updates`; wasm: `wasm_fb_updates`) |
| 16 | `u64 halts` | idle halts (0 without `HALTS`) |
| 24 | `i64 key_last_at_ns` | guest time the last key edge was handed to the phone (`page_keys.last_at`; wasm: `wasm_key_last_at`) |
| 32 | `u32 key_seq_done` | every `KEY` up to this `seq` has been handed to the phone or dropped: the `seq` of the last edge handed over while edges are queued, and the last `KEY` received once the queue is empty (0 before any) |
| 36 | `u32 cmd_seq_done` | `seq` of the last `ACCESSORY` or `CARD` command qemu has received and applied the immediate effect of (see below); a command ignored for a missing cap counts as done |
| 40 | `i32 card_state` | what the firmware knows of the card (`pmb887x_card_state`, card-assist.c; wasm: `wasm_card_state`); −1 without `CARD` |
| 44 | `i32 card_writes` | the phone's writes to the card so far (`pmb887x_card_writes`; wasm: `wasm_card_writes`) |
| 48 | `i32 card_done` | card operations finished so far, an eject and an insert one each (`page_card_done`; wasm: `wasm_card_done`) |
| 52 | `i32 card_unmount` | the unmount's state (`pmb887x_card_unmount_state`; wasm: `wasm_card_unmount_state`) |
| 56 | `i32 gsm_state` | gsm-bts's `ms-state` bits (wasm: `wasm_gsm_state`); −1 without `GSM_STATE` or no cell |
| 60 | `u8 banked` | `cpu_clock_banked()`: the guest is still in `vcpu-timers-bank`'s window, where time lost to the host is caught up (wasm: `wasm_clock_banked`) |
| 61 | `u8[3]` | 0 |

**Mirrors and sequence numbers.**
- **Keys.** A host that mirrors `STATUS` counts queued keys as "last `KEY`
  seq sent − `key_seq_done`". A stale `STATUS` can never make a queue look
  empty.
- **Commands.** It applies a command's immediate effect to its mirror when
  sending it: `CARD unmount` sets `card_unmount` to 1 (pending), as
  `wasm_card_unmount` does on the caller's thread. It ignores the card fields
  of any `STATUS` whose `cmd_seq_done` is older than its last command.

## host → qemu

| Type | Name | Payload |
|---|---|---|
| 0x81 | `KEY` | `u32 seq`, `u32 linux_keycode`, `u8 down`, `u8[3] 0`, `i32 after_us` (−1 = now; otherwise guest µs after the previous edge's hand-over; wasm: `wasm_send_key_after`) |
| 0x82 | `FB_CREDIT` | `u32 count` |
| 0x83 | `QUIT` | none: qemu ends the run as QMP's `quit` does, `-no-shutdown` or not (`page_quit()`) |
| 0x84 | `ACCESSORY` | `u32 seq`, then the profile name (ASCII, < 64 bytes) for the accessory connector (wasm: `wasm_accessory_plug`) |
| 0x85 | `CARD` | `u32 seq`, `u8 op` (1 eject, 2 insert, 3 unmount), `u8[3] 0`, then for insert the image path (UTF-8, < 512 bytes): the `file=` of the `-drive if=sd` qemu was booted with, as given there; qemu refuses any other path (it says so on stderr, and `card_done` does not count it); wasm: `wasm_card_eject`/`_insert`/`_unmount` |
| 0x86 | `MIC` | S16LE mono samples at 8 kHz for the mic ADC (`page_mic_put`); an empty payload drops what is queued (wasm: `wasm_mic_put`) |
| 0x87 | `MUTE` | `u8 on`: every mixing-engine output plays silence in place of the mix, at the same rate. A voice opened with `mixing-engine=off` is not covered, and `REC_AUDIO` still gets the mix. |
| 0x88 | `CHAN` | `u8 channel`, then the bytes (relay input); bytes the relay's input ring has no room for are dropped |
| 0x89 | `CHAN_OPEN` | `u8 channel`, `u8 open` (wasm: `wasm_gsmrelay_open`) |
| 0x8A | `REC` | `u8 on`: a capture on the default audio backend, the one the board's sound plays through |
| 0x8B | `PAUSE` | `u8 on`: QMP's `stop` (`vm_stop(RUN_STATE_PAUSED)`): guest time stops with the guest, so keys, sound and the cell hold too; off restarts a guest this message stopped and nothing else. `PAUSE` on and off each send a `STATUS` at once, from the same bottom half as a command's and even when no field changed: on, with the stopped clock; off, with the clock the guest starts from. Paused, there is no periodic `STATUS` and no console poll until `PAUSE` off; a command applied while paused still gets its `STATUS`. On `ui` the stopped clock can still creep by up to 100 ms (upstream's vcpu-timers; the fork's fix 6 in [README.md](README.md) "Fork-only bug fixes"). The host sends it for the page's Pause, and the Android app's while the app is off screen. wasm: `wasm_pause(on)`, applied from a bottom half, with `wasm_paused()` to read whether it holds the guest; no `STATUS` there. |

**Keys.**
- `seq` increases by one per `KEY`.
- Keys sent before the machine exists are dropped, as the wasm exports drop
  them: `KEY` before the first `FB` may be lost.
- Edges beyond the 256-edge ring are dropped, as on wasm.
- While the guest is stopped (`PAUSE`, QMP's `stop`), edges wait in the
  ring and go when it runs again.
