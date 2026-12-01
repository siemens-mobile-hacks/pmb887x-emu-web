# Test suite

Boot + benchmark tests for the pmb887x emulator (native build), run over
the fullflashes that currently work: **s75, el71, c81, ke800, ke970**
(`fullflashes/`). The LG flashes carry their EEPROM in the NOR flash EFA
block — the `.cfi-efa` sidecar (`KE800-v11b.bin.cfi-efa`,
`KE970v10d.bin.cfi-efa`) must sit next to the fullflash (the launcher picks
it up automatically).

Sibling suites in this directory (each with its own README): `tcg-isa/`
(the guest op-suite, gate `scripts/run-tcg-isa.sh`) and `tcgbench/` (the
versatilepb perf bench + device-tax mirrors, `tools/bench/tcgbench.mjs`); both
build on `baremetal/` (startup, linker script, compiler flags).
`wasm/dispatchbench.mjs` is a standalone node microbenchmark of the
wasm64 TB-to-TB transition (no build, no page; options in its header).
`unit/` holds `node --test` suites for the page's pure modules and some of
the tools' helpers and checks: `node --test tests/unit/*.test.mjs`, milliseconds,
also the gate's `unit` job.

| file | covers |
|---|---|
| `argv.test.mjs` | `tools/lib/argv.mjs`: known options, flags and bare arguments; an unknown option, a missing value or a stray argument exits 2 |
| `boards.test.mjs` | `site/features/boards.js`: `untar` (ustar prefix, pax/GNU long names), the `extends` chain and the readers on it (panel, SIM slot, accessories) |
| `boundaries.test.mjs` | `tools/checks/boundaries.mjs` on a small git tree: a tree within its layers passes (comments and the desktop's development fallback included); a load from outside `site/`, the engine and a feature loading the UI, a platform naming another by path and by `../`, a platform reading `site/`, and a second read beside the fallback's excused line fail |
| `build-dirs.test.mjs` | `tools/lib/build-dirs.mjs` resolves the same build directories as `scripts/build-dirs.sh` (defaults, `WEB_BUILD`, relative paths) |
| `doclinks.test.mjs` | `tools/checks/doclinks.mjs` on a small git tree: files, folders, heading ids (repeated headings, inline code, snake_case, setext, quoted and HTML headings), `<a id>` and external links pass, and code in a list, HTML comments and footnotes are not read as links; a missing file, heading or reference target fails |
| `exit-report.test.mjs` | `site/features/exit-report.js`: serial messages and the firmware EXIT dump (x75/x85, x65, none) |
| `fullflashes.test.mjs` | `site/features/fullflashes.js`: device inference from file names, one rule per bsp phone board, detection, the Cache API entries |
| `gprs-net.test.mjs` | `site/features/gprs-net.js` on a fake WebSocket: when it dials and redials, close reasons, traffic counts, the cell's `ms-state` |
| `gsm-badge.test.mjs` | `site/features/gsm-badge.js`: the GPRS state, the GPRS row and status-bar picture for each state, the short close reasons |
| `gsm-relay.test.mjs` | `site/features/gsm-relay.js` on a fake WebSocket: presence, the online list in parts, nickname cleaning, frame boundaries |
| `keyboards.test.mjs` | `site/features/keyboards.js`: the typing tables and symbol pickers, the case key, key legends, the Siemens soft-key bar |
| `otp.test.mjs` | `site/features/otp.js`: the OTP words from ESN and IMEI, and that `scripts/run-native.sh` derives the same |
| `sdcard.test.mjs` | `site/features/sdcard.js`: the FAT image round trip and folder sync (capitals, deletions, case clashes, broken chains, conflict copies) |
| `ua.test.mjs` | `site/features/ua.js`: the short user agent on the HUD's second line and in Copy diagnostics (desktop, Android with UA-CH, Safari, iOS) |

The lockstep harness is documented below.

## Running

```bash
scripts/build-native.sh          # build/qemu-ref-build/qemu-system-arm (WEB_BUILD, QEMU_NATIVE_BUILD)
bash scripts/sync-bsp.sh         # the bsp/ submodule, at its gitlink

node tests/run.mjs               # ~1 min (see defaults below)
node tests/run.mjs --label after --timeout 150 --bench-secs 45
```

Useful options:

| flag | default | meaning |
|---|---|---|
| `--label NAME` | `run` | labels results JSON + tmp dirs |
| `--timeout SECS` | 180 | per-flash hard deadline |
| `--bench-secs SECS` | 45 | benchmark window (see below) |
| `--flash a,b` | all | subset of `s75,el71,c81,ke800,ke970` |
| `--keep` | – | keep per-run dirs under `/tmp` for inspection |

Env overrides `QEMU_BIN` / `BOARDS_DIR` select the emulator binary and
board-config directory (forwarded to `scripts/run-native.sh`); the default
binary and the insncount plugin come from the build directories of
`tools/lib/build-dirs.mjs` (`WEB_BUILD`, `QEMU_NATIVE_BUILD`,
`TEST_PLUGINS_DIR`, as for `scripts/build-dirs.sh`). Results are
written to `tests/results/<label>-<timestamp>.json` together with a PNG
screenshot per flash — `<label>-<stamp>-<flash>-boot.png` (first shot with
LCD content, the boot-progress proof) and `<label>-<stamp>-<flash>.png`
(final state); the JSON records the paths under `screenshots`. Exit code
is non-zero if any test fails.

## What is tested

Every fullflash boots **in parallel** with the exact `run-native.sh`
recipe (the page's `vcpu-timers` clock, OTP words derived from IMEI/ESN,
virtual SIM, ONLINE startup). The harness drives the HMP monitor
(screendump, `info registers`) and reads the serial log + the
instruction-count plugin.

1. **boot-init** (15 s) — board config parses, no `hardware error:` on
   stderr, guest executes ≥ 10M instructions, monitor answers.
2. **boot-progress** (deadline) — the LCD shows content (≥ 300
   saturated pixels in screendumps — splash/menu), or serial output
   together with a lit LCD; no firmware `>>EXIT<<` abort.
3. **no-exit** — no `>>EXIT<<` / hw_error / early process death during
   the whole observation window (catches regressions that only abort
   after early milestones).

## Benchmarks

- `tests/insncount.c` — TCG plugin that counts executed guest
  instructions (compiled to `build/test-plugins/insncount.so`, or into
  `$WEB_BUILD/test-plugins` / `TEST_PLUGINS_DIR` when set, by
  `scripts/build-plugins.sh`, which `gate.sh` runs; needs the qemu source
  tree headers).
- **MIPS** — executed instructions per second over the `--bench-secs`
  window (plugin's own monotonic clock; comparable across builds,
  independent of guest-visible milestones).
- **milestone timings** — seconds to first serial byte / LCD lit / LCD
  content. Under `vcpu-timers` they are paced to wall time like the
  page's, so a slow host shows as late milestones; the instruction window
  is the pure-CPU measure.

The suite stops each instance ~10 s after the benchmark window once all
verdicts are in (fast path); the `--timeout` deadline is the worst case.

## Lockstep (cross-backend value equality)

Whole-boot, value-level comparison of guest state between two TCG
backends; `tools/checks/lockstep-wasm.mjs` runs the same comparison against the
wasm page. The gate forces `one-insn-per-tb`, so it cannot see
multi-instruction-TB bugs: `tools/checks/bootcheck.mjs` and the `LS_QARGS` run of
`lockstep-wasm.mjs` cover those (doc/web/performance.md, Lockstep).

```bash
scripts/build-native.sh          # a-side: reference JIT
scripts/build-native-tci.sh      # b-side: TCI, plugins force-enabled
bash scripts/sync-bsp.sh

scripts/run-lockstep.sh                  # the gate: 3 full S75 boots
RUNS=1 INSNS=300e6 scripts/run-lockstep.sh   # quick smoke
SELF=1 scripts/run-lockstep.sh           # harness self-check (JIT vs JIT)
node tools/checks/lockstep.mjs --corrupt 67108864 --insns 100e6   # positive control
```

- **Plugin** `tests/lockstep.c` (built to `build/test-plugins/lockstep.so`,
  next to `insncount.so` as above): samples
  the r0–pc + CPSR vector every 2^16 executed guest insns (an inline
  per-insn counter + conditional callback) and writes a tiny text log —
  one E-line per 2^20 insns with a hash of the vector at that sample,
  one M-line of SRAM/SDRAM digests per 2^23. Sampling is keyed on *executed guest instructions*, not TB
  boundaries (TB partitioning is TCG-internal — see the plugin header
  for the three qemu properties this design owes to).
- **Driver** `tools/checks/lockstep.mjs`: boots the fullflash on both binaries
  under `-accel tcg,thread=multi,vcpu-timers=on,vcpu-timers-deterministic=on,
  cross-page-links=on,one-insn-per-tb=on -rtc base=2000-01-01T00:00:00,
  clock=vm` (`LOCKSTEP_ACCEL`) until both sides reach `--insns`, quits via the HMP monitor,
  byte-diffs the digest streams (+ serial logs), and saves both sides'
  final screendump next to the results JSON
  (`lockstep-<label>-<stamp>-run<N>-{a,b}.png`; the wasm gate
  `tools/checks/lockstep-wasm.mjs` adds the browser page + LCD crops as
  `-b.png`/`-b-lcd.png`). On divergence it
  re-runs both sides with a dense per-insn dump window over the
  divergent epoch and reports the exact first differing insn + register
  vector — hand that to the op-suite (`tests/tcg-isa`) to bisect by op.
- **Positive control**: `--corrupt N` flips one bit of r0 on the b-side
  only, from insn N to the end of its epoch; the gate must flag that
  epoch and the dense rerun must pinpoint insn N.

The gate is JIT vs TCI on S75, 3 × 2.5G guest insns (a full boot through
idle), run in parallel. Lockstep requires a clock without real time in
it: the page's vcpu-timers clock with `vcpu-timers-deterministic=on`
(two paced `vcpu-timers` runs of one build diverge within ~12.6M insns;
under the deterministic mode, 300M insns match). SL65
is not deterministic enough for it even against itself
(doc/web/performance.md, Lockstep).

## Notes

- The instances run in parallel, one per fullflash. Under heavy contention a phone may miss a firmware deadline
  (`>>EXIT<<`) — if a flake is suspected, rerun, or boot that phone alone
  with `--flash <id>`.
- `lit` = non-black pixels of the qemu console screendump (240×320 frame
  containing the phone LCD); `col` = saturated-pixel count.
