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

echo "serve with:  node tools/dev/serve.mjs   -> http://127.0.0.1:8080  (LAN/phone: https://<lan-ip>:6808)"
echo "deploy:      dist/ (platforms/web/deploy/nginx/README.md)"
