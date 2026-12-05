# The products, built by their scripts.  Environment variables pass through
# to them, either way: PGO=0 make desktop-linux-x64, make PGO=0 android.
# The scripts' headers have the details.

ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
NGINX_DIR := $(ROOT)/platforms/web/deploy/nginx
LAN_COMPOSE := docker compose -f docker-compose.yml -f docker-compose.lan.yml

.DEFAULT_GOAL := help
.PHONY: help web web-release serve serve-stop \
	desktop-linux-x64 desktop-linux-arm64 desktop-win-x64 desktop-win-arm64 desktop-mac-arm64 desktop-mac-x64 \
	android android-release

# The targets share build directories (the staged page, the PGO profile,
# electron-builder's output) and each script runs its own jobs in parallel
.NOTPARALLEL:

help: ## this list
	@awk -F':.*## ' '/^[a-z0-9-]+:.*## / { printf "  make %-22s %s\n", $$1, $$2 }' "$(ROOT)/Makefile"

web: ## the page: toolchain, wasm qemu into site/dist/, then the bundle in dist/
	"$(ROOT)/platforms/web/build.sh"

web-release: ## the page from the pinned sources only, rebuilt clean, into dist/
	"$(ROOT)/platforms/web/scripts/build-release.sh"

# The address printed is the one the default route leaves by; in a
# container that is the container's, and the port is on the docker host's.
serve: ## dist/ with the GPRS gateway and the relay in docker, https on the LAN
	git -C "$(ROOT)" submodule update --init platforms/web/deploy/gprs-gw/bts-emulator platforms/web/gsmrelay platforms/web/fullflashes
	@[ -f "$(ROOT)/dist/index.html" ] || $(MAKE) -f "$(ROOT)/Makefile" web
	cd "$(NGINX_DIR)" && LAN_SITE_DIR="$(ROOT)/dist" $(LAN_COMPOSE) up -d --build
	@env_of() { sed -nE "s/^[[:space:]]*$$1[[:space:]]*=[[:space:]]*//p" "$(NGINX_DIR)/.env" 2>/dev/null | tail -n 1 | \
		sed -E "s/[[:space:]]+#.*$$//; s/^[\"']//; s/[\"'][[:space:]]*$$//"; }; \
	port="$${LAN_HTTPS_PORT:-$$(env_of LAN_HTTPS_PORT)}"; \
	host="$${LAN_ADDRESS:-$$(env_of LAN_ADDRESS)}"; \
	case "$$host" in ""|0.0.0.0) host="$$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')";; esac; \
	[ -n "$$host" ] || host="$$(hostname -I 2>/dev/null | awk '{print $$1}')"; \
	[ -n "$$host" ] || host="$$(ipconfig getifaddr "$$(route -n get default 2>/dev/null | awk '/interface:/ {print $$2}')" 2>/dev/null)"; \
	echo "serving dist/ at https://$${host:-localhost}:$${port:-8443} (self-signed: accept the warning once)"; \
	[ ! -f /.dockerenv ] || echo "(this is a container: use the docker host's LAN address instead)"

serve-stop: ## stop what serve started
	cd "$(NGINX_DIR)" && $(LAN_COMPOSE) down

desktop-linux-x64: ## the desktop app for Linux x86_64: .deb and .AppImage
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target linux-x64 all

desktop-linux-arm64: ## the desktop app for Linux arm64: .deb and .AppImage
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target linux-arm64 all

desktop-win-x64: ## the desktop app for Windows x64: installer and .zip
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target win-x64 all

desktop-win-arm64: ## the desktop app for Windows arm64: installer and .zip
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target win-arm64 all

desktop-mac-arm64: ## the desktop app for macOS on Apple silicon: .dmg and .zip
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target mac-arm64 all

desktop-mac-x64: ## the desktop app for macOS on Intel: .dmg and .zip
	"$(ROOT)/platforms/desktop/scripts/build-desktop.sh" --target mac-x64 all

android: ## the Android app's debug APKs, one per ABI
	"$(ROOT)/platforms/android/scripts/build-android.sh" qemu site apk

android-release: ## the Android app's release APKs, signed when PMB_KEYSTORE and its passwords are set
	"$(ROOT)/platforms/android/scripts/build-android.sh" qemu site release
