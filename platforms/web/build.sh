#!/bin/bash
# One-shot build: emsdk + wasm deps + patched qemu-system-arm into site/,
# then the deploy bundle in dist/. Individual steps are cached; see scripts/*.sh.
set -euo pipefail
WEB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

echo "== [1/3] toolchain + deps =="
bash "$WEB_DIR/platforms/web/scripts/build-deps.sh"

echo "== [2/3] qemu (wasm64, arm-softmmu, TCG backend -> site/dist) =="
bash "$WEB_DIR/platforms/web/scripts/build-qemu.sh"

echo "== [3/3] deploy bundle (site/ -> dist/) =="
bash "$WEB_DIR/platforms/web/scripts/bundle-dist.sh"

echo "serve with:  make serve   -> https://<lan-ip>:8443, in docker (make serve-stop stops it)"
echo "deploy:      dist/ (platforms/web/deploy/nginx/README.md)"
