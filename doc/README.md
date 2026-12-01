# doc — documentation index

**Doing performance work?** Read [performance.md](performance.md) (the
owner's rules, the A/B method, validation, where the time goes, and the
closed ideas to grep before trying anything), then
[wasm-fast-paths.md](wasm-fast-paths.md) for what the fork changes for
speed. Everything else is reference.

| Doc | What it covers |
|---|---|
| [performance.md](performance.md) | **Where the perf work stands**: target and binding rules, the timing model, scenebench scenes, the paired free-run A/B and the boot A/B, profiling, lockstep and checkers, the cost model, closed ideas, open issues, history since the DSP LLE |
| [wasm-fast-paths.md](wasm-fast-paths.md) | Every fork change in `qemu-wasm/` that exists only for speed: where it is, what it buys, how to remove it, and what was returned to upstream |
| [lessons.md](lessons.md) | Platform facts and traps: the timing model's reasons, the io-recompile rewind, the emscripten runtime, wasm and V8, backend and device design, measuring, gates, shell traps |
| [diagnostics.md](diagnostics.md) | **The tooling**: page URL params, the environment variables qemu reads, wasm exports, which script does what, native trace runs |
| [gsm-network.md](gsm-network.md) | The optional GSM network: qemu's built-in cell in the page, where it runs and what it costs, which boards get it, what is not supported |
| [android-emulator.md](android-emulator.md) | An arm64 Android emulator and an arm64 Linux Chromium under qemu-user, both inside the container: what works, and why they were too slow for profiling (2026-11-10). A phone over adb is used instead ([performance.md](performance.md), "On a phone") |
| [architecture.md](architecture.md) | How the browser emulator works: the wasm engine, the build pipeline from the `qemu-wasm/` submodule, what the fork adds, the page, native reference builds, the testing ladder |
| [ui.md](ui.md) | The page's UI (`site/ui/`): how it is built on app.js's bridge, the modules, layouts, the run's life, navigation and keys, test hooks, what it remembers, decisions and known gaps |
| [native-ui.md](native-ui.md) | The page as the native build's UI in Electron (`desktop/`): qemu's `-display page` over a socket, the page's native engine (`site/engine-native.js`), capabilities that drop what upstream's qemu lacks, packaging, the roadmap and open questions |
| [android.md](android.md) | The same page and native qemu as an Android app (built 2026-11-29, working on two phones, its speed still to measure): a WebView shell with a Kotlin host (`android/`), an NDK build of qemu checked on Android's bionic, sound played by the page from qemu's mix, pause off screen, signed APKs, what is left |
| [page-protocol.md](page-protocol.md) | The wire protocol between `-display page` and the host: framing, messages, the `STATUS` record, caps, how the host mirrors keys and card commands |
| [version-pins.md](version-pins.md) | What the qemu and bsp submodules were bumped to and why, by date |

## Scripts worth knowing

| Command | What it does |
|---|---|
| `scripts/ninja-fast.sh` | incremental rebuild + deploy to `site/dist`, or to `$WEB_DIST` |
| `scripts/gate.sh quick\|keep\|close` | builds the native references from `qemu-wasm/` as checked out, then every correctness gate, run concurrently, one verdict table |
| `scripts/gate.sh lint` | the static checks, no builds, seconds: unit tests, `bash -n`, `node --check`, `py_compile`, the page's lists, the compose files |
| `scripts/gate.sh apps` | the page (`quick`), the desktop app and the Android app (doc/android.md, "Testing without the phone") built with `PGO=0` and checked side by side; not alongside a release build |
| `tools/perf/swab.sh` | paired free-run A/B of two dists built with `tools/perf/freerun.diff` |
| `tools/perf/bootab.sh` | paired boot A/B of two dists, paced as on the page |
| `tools/lockstep-wasm.mjs` | wasm vs native value lockstep; refuses a reference built from other sources |
| `scripts/run-tcg-isa.sh` | the guest op-suite on every built backend, serial logs byte-compared |
| `scripts/run-lockstep.sh` | native JIT-vs-TCI value lockstep over full boots |
| `scripts/build-qemu-wasm64.sh` | the wasm64 build and deploy on their own, from `qemu-wasm/` as checked out (`build-qemu.sh` adds the first submodule checkout and the bsp sync; neither moves a checkout) |
