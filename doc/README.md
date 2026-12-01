# doc — documentation index

**Doing performance work?** Read [performance.md](web/performance.md) (the
owner's rules, the A/B method, validation, where the time goes, and the
closed ideas to grep before trying anything), then
[wasm-fast-paths.md](web/wasm-fast-paths.md) for what the fork changes for
speed. Everything else is reference.

## Building

`make` at the repository root lists the targets: `web` and `web-release`
(the page into `dist/`), `serve` and `serve-stop` (`dist/` in docker with
the GPRS gateway and the relay, https on the LAN), one `desktop-<os>-<arch>`
per desktop package (`linux-x64`, `linux-arm64`, `win-x64`, `win-arm64`,
`mac-arm64`, `mac-x64`), and `android` and `android-release`. Each runs a
script under `platforms/`, whose header has the details; environment
variables such as `PGO=0` pass through.

## The docs

At the top, what holds for every platform:

| Doc | What it covers |
|---|---|
| [architecture.md](architecture.md) | How the browser emulator works: the wasm engine, the build pipeline from the `qemu-wasm/` submodule, what the fork adds, the page, native reference builds, the testing ladder |
| [lessons.md](lessons.md) | Platform facts and traps: the timing model's reasons, the io-recompile rewind, the emscripten runtime, wasm and V8, backend and device design, measuring, gates, shell traps |
| [page-protocol.md](page-protocol.md) | The wire protocol between `-display page` and the host: framing, messages, the `STATUS` record, caps, how the host mirrors keys and card commands |

[`ui/`](ui/), the page's UI:

| Doc | What it covers |
|---|---|
| [ui.md](ui/ui.md) | The page's UI (`site/ui/`): how it is built on app.js's bridge, the modules, layouts, the run's life, navigation and keys, test hooks, what it remembers, decisions and known gaps |
| [keypad-photos/](ui/keypad-photos/) | Photos of the real keypads that the page's keyboards and legends are drawn from |

[`web/`](web/), the page in the browser and its wasm engine:

| Doc | What it covers |
|---|---|
| [performance.md](web/performance.md) | **Where the perf work stands**: target and binding rules, the timing model, scenebench scenes, the paired free-run A/B and the boot A/B, profiling, lockstep and checkers, the cost model, closed ideas, open issues, history since the DSP LLE |
| [wasm-fast-paths.md](web/wasm-fast-paths.md) | Every fork change in `qemu-wasm/` that exists only for speed: where it is, what it buys, how to remove it, and what was returned to upstream |
| [diagnostics.md](web/diagnostics.md) | **The tooling**: page URL params, the environment variables qemu reads, wasm exports, which script does what, native trace runs |
| [gsm-network.md](web/gsm-network.md) | The optional GSM network: qemu's built-in cell in the page, where it runs and what it costs, which boards get it, what is not supported |
| [gsm-relay.md](web/gsm-relay.md) | SMS, USSD and calls for the cell: `gsm-bts relay=`, the relay server behind it, and the page's online network between pages |
| [sd-card.md](web/sd-card.md) | The memory card: upstream's card stack, the fork's card assist that makes the firmware see a changed card, the page's card image and folder |
| [android-emulator.md](web/android-emulator.md) | An arm64 Android emulator and an arm64 Linux Chromium under qemu-user, both inside the container: what works, and why they were too slow for profiling (2026-11-10). A phone over adb is used instead ([performance.md](web/performance.md), "On a phone") |

[`native/`](native/), the page over a native qemu: the desktop and Android apps:

| Doc | What it covers |
|---|---|
| [native-ui.md](native/native-ui.md) | The page as the native build's UI in Electron (`platforms/desktop/`): qemu's `-display page` over a socket, the page's native engine (`site/engine/engine-native.js`), capabilities that drop what upstream's qemu lacks, packaging, the roadmap and open questions |
| [android.md](native/android.md) | The same page and native qemu as an Android app (built 2026-11-29, working on two phones, its speed still to measure): a WebView shell with a Kotlin host (`platforms/android/`), an NDK build of qemu checked on Android's bionic, sound played by the page from qemu's mix, pause off screen, signed APKs, what is left |

## Sources and pins

| Submodule (name) | Repository, branch | Built into |
|---|---|---|
| `qemu-wasm/` (`qemu`) | Azq2/qemu-pmb887x, `wasm-browser-port` | the page's wasm engine, the native references the gates compare against |
| `qemu-native/` | siemens-mobile-hacks/qemu-pmb887x, `ui` (shallow) | the desktop and Android apps' qemu |
| `bsp/` | Azq2/pmb887x-dev, `master` | the board configs (`boards.tar`) |
| `pmb887x-emu/` | siemens-mobile-hacks/pmb887x-emu, `master` | the key module (siemensfw) |

```
smh/master ──► ui ──────────────────► wasm-browser-port
               (siemens-mobile-hacks)  (Azq2, origin)
               qemu-native/ gitlink    qemu-wasm/ gitlink
```

- **On `ui`:** smh/master, `-display page` and its protocol, the portability fixes a target needs to build or start (Android, Windows, macOS, no POSIX shared memory), and wasm pieces that leave qemu's core alone (`audio/wasmaudio.c`, the CFI flash writeback BH, `hw/sd/sd-wasm.*`; the Asyncify onlylist `configs/meson/asyncify-only.txt` stays on the fork). The protocol's qemu-side description is `docs/interop/page-protocol.rst` on `ui`. They are inert on `ui`: the browser build is never made from it, and `ui`'s own emscripten build stops in `hw/sd`, whose hooks stay on the fork. Core here: `accel/`, `tcg/*.[ch]`, `system/`, `util/`, `block/`, `chardev/`, `qapi/`, generic `include/`, `audio/audio*.c`, `target/arm/`.
- **Never on `ui`:** wasm changes inside the core, the wasm64 backend, the speed paths ([wasm-fast-paths.md](web/wasm-fast-paths.md)), the fork's features (card assist, mic, relay, `ms-state`, the banked and deterministic clocks) and bug fixes, which stay on the fork (below).
- **The gitlink is the pin.** Builds take a submodule as checked out and warn when it is off its gitlink; a release (`build-release.sh`, the desktop's `pack`, Android's `apk` and `release`) takes the gitlink only. A bump's reason goes in its commit message: `git log -- qemu-wasm qemu-native bsp`. The bumps before 2026-11-30 were logged in `doc/version-pins.md`, since removed: `git log -p --diff-filter=D -- doc/version-pins.md`.
- **Merge order:** smh/master is merged into `ui`, then `ui` into `wasm-browser-port` (a merge, never a rebase: old gitlinks must stay reachable). A change that belongs on `ui` is made there first. Both gitlinks and `bsp` move together, in one commit: the board data must suit both qemus (bsp `e0a5937` boots only on smh/master `96ef1208ad` or later).
- **A bump:** check the new revision out in the submodule, rebuild, and commit the gitlink. `node tests/run.mjs` boots s75/el71/c81/ke800/ke970 natively before and after (`--label` names each side), and `scripts/gate.sh keep` is the browser side. qemu's generated tables in `hw/arm/pmb887x/gen/` (pad names) must match the bsp: regenerate them with the bsp's `tools/qemu.sh` and compare.
- **`pmb887x-emu/` is not built from.** It is the source of the siemensfw library (`src/siemens`) that `scripts/build-recalc-wasm.sh` compiles for the Siemens keys and device detection. Its own runner still passes `-icount precise-clocks=on` and `PMB887X_SIM*` variables, which qemu no longer has, and its `qemu` submodule is not used: initialise the submodules with `git submodule update --init`, not `--recurse-submodules`, which clones that one too (about 1 GB).

## Fork-only bug fixes

Fixes to upstream code that stay on `wasm-browser-port`: they never go on `ui` and are not sent upstream. One line each: what goes wrong without it and how it shows; files; fork commit; whether the apps have the bug.

1. **char-socket reconnect:** a socket chardev with `reconnect-ms=` whose connect fails unregisters a yank function it never registered, so qemu aborts at the first failed reconnect (`run-native.sh`'s relay link). `chardev/char-socket.c`; `9d8247ba92`. Doesn't affect `ui`'s apps: they pass no `reconnect-ms=`.
2. **SCCU re-sleep:** a CPU woken before its sleep timer ran out gets no new sleep when the firmware writes `SLPEN` again, so it spins with IRQs off: an EL71 hangs at its first deep sleep unless the data cable is connected. `hw/arm/pmb887x/sccu.c`; `c4c0a62371`. Not on `ui`: the desktop and Android apps have this bug.
3. **DSP block repeat across program banks:** a loop set up in one program bank applies in every bank, so the S75 ROM's bank-2 interrupt handler runs into bank 1's loop end; the DSP halts on a block repeat body error and a call's sound sticks until the call drops. `hw/arm/pmb887x/dsp/{core.c, core.h, tcg.c, tcg.h, runtime.c, tests/tcg.c}`, one line in `tcg-fast.c.inc`; `ce3057f60c`. Not on `ui`: the desktop and Android apps have this bug.
4. **A32 compare/test with Rd ≠ 0:** TST/TEQ/CMP/CMN with a nonzero Rd raise Undefined Instruction where the ARM926 executes them, so patched fullflashes that branch into literal pools crash (`0xA153D588` on the CX65). `target/arm/tcg/a32.decode`, `translate.c` (`CMP_CHECK_RD`); `c2cb8c0f55`. Not on `ui`: the desktop and Android apps have this bug.
5. **Screendump rows:** `ppm_save` writes the linebuf's 4-byte-aligned stride per row, so a screendump of a 130 px wide LCD comes out sheared. `ui/ui-qmp-cmds.c`; `6e821e08b6`. Doesn't affect `ui`'s apps: they run with `-monitor none` and take no screendump.
6. **vcpu-timers clock across a stop:** a vCPU stopped by `vm_stop` (QMP `stop`, `PAUSE`) releases the clock as if in WFI, so on resume a guest behind real time jumps forward and the timers due in the gap fire back to back; with the fork's 30 s bank, the likely cause of the Android app's Firmware EXIT after being away. `accel/tcg/tcg-accel-ops.c`; `47afbc2b85`, written against the fork's `cpu_clock_owner_idle()`. Not on `ui`: the apps run `vcpu-timers=on` without the bank, where upstream caps the lag at 100 ms (`CPU_CLOCK_OWNER_LAG_MAX_NS`) and drops it at every idle anyway, so each `PAUSE` can skip up to 100 ms.
7. **Uplink LLC frame size:** the cell reassembles uplink LLC frames in 251 bytes and drops longer ones, though it accepts the N201-U the phone asks for (1520 on the EL71): IP packets over about 240 bytes are lost, and a phone browser's 1500-byte GET fails on every retry. `hw/gsm/gsm-bts-gprs.c`; `9bf917bb6e`. Not on `ui`: the desktop and Android apps have this bug.
8. **DIF TX DMA request with the FIFO full:** a TX DMA request the firmware sets while earlier bursts are still on the bus is served at once and overflows the DIF's TX FIFO, losing words on the LG boards' DIF v2. `hw/arm/pmb887x/dif_v2.c` (`dif_defer_tx_isr`); `6e821e08b6`. Not on `ui`: the desktop and Android apps have this bug.
9. **LG calendar RTC year:** the calendar seed put `0x400 - 365` in REL's day field, which the LG firmware reads as the year since 2000, so the KE800 and KE970 showed the year 2000 in Set date and 2000's weekdays on the idle screen (2026-12-01 as a Friday). `hw/arm/pmb887x/rtc.c`; `7aaec7ad7b`. Not on `ui`: the desktop and Android apps have this bug.
10. **Card eject after the slot let go:** when the page's `CARD` eject comes after smh's sd-slot has let the card go, `sd_cardchange()` runs for a card without a bus and the native build crashes in `sdbus_set_inserted(NULL)` (SIGSEGV); `ui` guards it only under `__EMSCRIPTEN__`. `hw/sd/sd.c`; `7aac8f4e2c`. Not on `ui`: its qemu has this bug, but the desktop and Android apps don't reach it, as `ui` has no `CARD`; QMP can (the slot's `inserted` set to false, then `eject sd0`).

## Scripts worth knowing

| Command | What it does |
|---|---|
| `platforms/web/scripts/ninja-fast.sh` | incremental rebuild + deploy to `site/dist`, or to `$WEB_DIST` |
| `scripts/gate.sh quick\|keep\|close` | builds the native references from `qemu-wasm/` as checked out, then every correctness gate, run concurrently, one verdict table |
| `scripts/gate.sh lint` | the static checks, no builds, seconds: unit tests, `bash -n`, `node --check`, `py_compile`, the page's lists, the compose files, the docs' links (`tools/checks/doclinks.mjs`), the layers' boundaries (`tools/checks/boundaries.mjs`), `make -n` of each Makefile target |
| `scripts/gate.sh apps` | the page (`quick`), the desktop app and the Android app ([android.md](native/android.md), "Testing without the phone") built with `PGO=0` and checked side by side; not alongside a release build |
| `tools/perf/swab.sh` | paired free-run A/B of two dists built with `tools/perf/freerun.diff` |
| `tools/perf/bootab.sh` | paired boot A/B of two dists, paced as on the page |
| `tools/checks/lockstep-wasm.mjs` | wasm vs native value lockstep; refuses a reference built from other sources |
| `scripts/run-tcg-isa.sh` | the guest op-suite on every built backend, serial logs byte-compared |
| `scripts/run-lockstep.sh` | native JIT-vs-TCI value lockstep over full boots |
| `platforms/web/scripts/build-qemu-wasm64.sh` | the wasm64 build and deploy on their own, from `qemu-wasm/` as checked out (`build-qemu.sh` adds the first submodule checkout and the bsp sync; neither moves a checkout) |
