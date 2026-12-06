# pmb887x emulator

An emulator of Siemens and LG phones built on Infineon's PMB8875 and
PMB8876 basebands, made of [qemu-pmb887x](https://github.com/siemens-mobile-hacks/qemu-pmb887x)
and its board configs. The bsp has boards for 26 Siemens phones, such as
the S65, CX70, S75 and EL71, and for the LG KE800 and KE970. The page
offers six phones ready to start (Siemens CX70, EL71, SL65 and S75, LG
KE800 and KE970) and boots a fullflash of your own, with sound, a memory
card and an optional GSM network.

One page, `site/`, is the emulator's UI on every platform:

| Platform | Where | qemu | Built with |
|---|---|---|---|
| Web | `platforms/web/` | `qemu-wasm/`, compiled to WebAssembly and run in the browser | `make web` |
| Desktop (Electron) | `platforms/desktop/` | `qemu-native/`, native, driven over `-display page` | `make desktop-<os>-<arch>` |
| Android | `platforms/android/` | `qemu-native/`, built with the NDK | `make android` |

The page's UI is in `site/ui/`, the modules it builds on in
`site/features/`, and the glue to each engine (wasm or native) in
`site/engine/`; `site/app.js` ties them together.

## Getting started

```sh
git submodule update --init    # not --recurse-submodules: pmb887x-emu's own qemu is ~1 GB, unused
npm ci                         # the tools' and the desktop app's node packages
(cd tools && PLAYWRIGHT_BROWSERS_PATH=$PWD/chrome npx playwright-core install chromium-headless-shell)
make                           # lists the targets
make web                       # the page into dist/
make serve                     # dist/ over https on the LAN, in docker
```

`make serve` prints the address, `https://<lan-ip>:8443`. The certificate
is self-signed, so accept the warning once. The page needs https on any
host but localhost, because browsers give it `SharedArrayBuffer` only when
it is cross-origin isolated. `make serve-stop` stops it. Run `make serve`
on the Docker host: inside a container, the bind mount's path and the
printed address are the container's.

What each build needs on a Linux x86_64 host:

- **Web:** git, curl, node, and what qemu's
  `tests/docker/dockerfiles/emsdk-wasm64-cross.docker` installs, which
  the build mirrors: a C compiler and make, autoconf, libtool, bison,
  flex, pkg-config, python3, meson and ninja.
  `platforms/web/scripts/build-deps.sh` fetches emsdk 4.0.10 and builds
  glib, pixman, zlib and libffi for wasm64 into `build/deps/`. The first
  `make web` takes 30–60 minutes; later ones reuse that. The bundle's
  prerendered start screen needs the chromium of the third line above;
  `PRERENDER=0` bundles without it.
- **Desktop:** `make web` first, since the apps take the Siemens key
  module from `site/dist/`, and the host's clang, lld and LLVM tools,
  patchelf and dpkg-dev. The Ubuntu 24.04 root, llvm-mingw, MSYS2's
  libraries and zig are downloaded, pinned by SHA-256. Linux arm64 needs
  `qemu-user` for its checks, the macOS targets `hfsprogs` and cmake, the
  Windows ones wine (`platforms/desktop/scripts/desktop-wine.sh setup`).
  The Linux builds train a PGO profile on the presets (470 MB of
  downloads, on an x86_64 host only); `PGO=0` skips it. Packages land in
  `build/desktop-dist/`.
- **Android:** `make web` first, as for the desktop, and JDK 17 or newer.
  The NDK, SDK platform, build-tools and Gradle are downloaded, pinned by
  SHA-256, without a licence prompt, so read the
  [Android SDK licence](https://developer.android.com/studio/terms) before
  the first build: using them is subject to it. PGO training also needs debugfs and
  patchelf. APKs land in `build/android-apk/`.
- **Serve:** Docker with compose.

Environment variables pass through `make` to the scripts
(`PGO=0 make desktop-linux-x64`), and each script's header has the
details.

## Layout

```
site/          the page: app.js, index.html, style.css, ui/, features/, engine/
platforms/     web/ (build, deploy/ containers, gsmrelay/), desktop/, android/
scripts/       shared and native build, run and gate scripts; icon/, the apps' icon
tools/         node checks, benchmarks, probes and dev tools (playwright)
tests/         unit tests, the native boot suite, guest op-suites
site-src/      the C++ glue of the Siemens key module
doc/           the documentation
qemu-wasm/  qemu-native/  bsp/  pmb887x-emu/    submodules
```

## qemu

There are two qemu submodules. `qemu-native/` is siemens-mobile-hacks'
qemu-pmb887x on branch `ui`: upstream master plus `-display page` and the
fixes that let it build and start on Android, Windows and macOS. The
desktop and Android apps are built from it. `qemu-wasm/` is the fork on
`wasm-browser-port`: `ui` merged in, plus the wasm64 backend, the speed
paths and the page's extra features. The web build and the native
reference builds that the gates compare against come from it. Each
gitlink is the pin, and a release builds exactly that. The branch model,
the merge order and the bsp are in
[doc/README.md, Sources and pins](doc/README.md#sources-and-pins); the bug
fixes only the fork has, which the apps still lack, are listed under
[Fork-only bug fixes](doc/README.md#fork-only-bug-fixes).

## Releasing

1. Bump `VERSION` (`X.Y.Z`) and commit it. The Android version name and
   code, the desktop packages' version and the `version.json` of the web
   bundle and of the apps' pages (Help ▸ About, Copy diagnostics) all
   come from it. In the same commit, put an entry for the version on top
   of `platforms/desktop/debian-changelog` (the desktop build refuses a
   .deb without one), and set `platforms/desktop/package.json`'s version
   and its entry in `package-lock.json` to match.
2. Tag `vX.Y.Z` the commit the packages are built from: that one, or a
   later one if more changes go in first.
3. Build from a clean tree, with every submodule on its gitlink:
   `make web-release`, one `make desktop-<os>-<arch>` per package, and
   `make android-release`. `web-release` refuses local changes and a
   submodule off its gitlink; the desktop and Android builds refuse a qemu
   built from anything but `qemu-native/`'s gitlink.
4. Write the release notes and publish: `scripts/publish-release.sh`
   (where `gh` is logged in) checks that every package is there, built at
   the tag and signed, and that GitHub has the qemu, bsp and pmb887x-emu
   commits the packages carry, then pushes the branch and the tag and
   creates the GitHub release with the packages and their SHA256SUMS.
   `--draft` makes it a draft, `--dry-run` only checks; its header has the
   rest.

The Android release APKs are signed only when `PMB_KEYSTORE`,
`PMB_KEYSTORE_PASSWORD`, `PMB_KEY_ALIAS` and `PMB_KEY_PASSWORD` are set,
and unsigned otherwise. The release key is the owner's; its fingerprint is
in [doc/native/android.md, section 8](doc/native/android.md#8-packaging).
The apps' icon is drawn by `scripts/icon/icon.py`, and
`scripts/icon/build-icons.sh` renders what the builds take. Deploying `dist/` on
a server: [platforms/web/deploy/nginx/README.md](platforms/web/deploy/nginx/README.md).

## Development

`scripts/gate.sh` runs the checks concurrently and prints one verdict
table:

- `lint`: the static checks, no builds, seconds. Run it before every commit.
- `quick`: after an edit, before believing a number.
- `keep`: before committing a patch.
- `close`: before the session's last commit.
- `apps`: the page, the desktop app and the Android app, built with
  `PGO=0` and checked side by side. Not alongside a release build: they
  share the build directories.

The rest of the loop:

- `platforms/web/scripts/ninja-fast.sh` rebuilds the wasm engine
  incrementally into `site/dist/`. After that, or after editing `site/`,
  `platforms/web/scripts/bundle-dist.sh` refreshes `dist/`, which
  `make serve` serves as it is.
- `scripts/build-native.sh` builds a native qemu from `qemu-wasm/`, and
  `scripts/run-native.sh <fullflash>` boots it the way the page does.
- `npm start -w platforms/desktop` runs the desktop app from the tree,
  on `site/` and that native qemu.
- The tools take the test fullflash from `tools/testflash.local.json`
  (copy the `.example`).

[doc/web/diagnostics.md](doc/web/diagnostics.md) lists the tools, the
page's URL parameters and the native trace runs. Before any speed work,
read [doc/web/performance.md](doc/web/performance.md).

## Documentation

[doc/README.md](doc/README.md) is the index. Start with
[doc/ui/ui.md](doc/ui/ui.md) for using the page (presets, own fullflashes,
Siemens keys, the keyboard), [doc/architecture.md](doc/architecture.md)
for how the pieces fit, and [doc/native/native-ui.md](doc/native/native-ui.md)
and [doc/native/android.md](doc/native/android.md) for the apps.

## License

GNU General Public License, version 2: [LICENSE](LICENSE). The qemu
submodules carry their own licenses (QEMU is GPL-2.0 as a whole).
