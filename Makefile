# The products, built by their scripts.  Environment variables pass through
# to them, either way: PGO=0 make desktop-linux-x64, make PGO=0 android.
# The scripts' headers have the details.

NGINX_DIR := platforms/web/deploy/nginx
LAN_COMPOSE := docker compose -f docker-compose.yml -f docker-compose.lan.yml

.DEFAULT_GOAL := help
.PHONY: help web web-release serve serve-stop \
	desktop-linux-x64 desktop-linux-arm64 desktop-win-x64 desktop-win-arm64 desktop-mac-arm64 desktop-mac-x64 \
	android android-release

help: ## this list
	@awk -F':.*## ' '/^[a-z0-9-]+:.*## / { printf "  make %-22s %s\n", $$1, $$2 }' $(firstword $(MAKEFILE_LIST))

web: ## the page: toolchain, wasm qemu into site/dist/, then the bundle in dist/
	platforms/web/build.sh

web-release: ## the page from the pinned sources only, rebuilt clean, into dist/
	platforms/web/scripts/build-release.sh

serve: ## dist/ with the GPRS gateway and the relay in docker, https on the LAN
	git submodule update --init platforms/web/deploy/gprs-gw/bts-emulator platforms/web/gsmrelay
	@[ -f dist/index.html ] || $(MAKE) web
	cd $(NGINX_DIR) && LAN_SITE_DIR="$(CURDIR)/dist" $(LAN_COMPOSE) up -d --build
	@env_of() { sed -n "s/^$$1=//p" $(NGINX_DIR)/.env 2>/dev/null | tail -n 1; }; \
	port="$${LAN_HTTPS_PORT:-$$(env_of LAN_HTTPS_PORT)}"; \
	host="$${LAN_ADDRESS:-$$(env_of LAN_ADDRESS)}"; \
	case "$$host" in ""|0.0.0.0) host="$$(hostname -I 2>/dev/null | awk '{print $$1}')";; esac; \
	[ -n "$$host" ] || host="$$(ipconfig getifaddr en0 2>/dev/null)"; \
	echo "serving dist/ at https://$${host:-localhost}:$${port:-8443} (self-signed: accept the warning once)"

serve-stop: ## stop what serve started
	cd $(NGINX_DIR) && $(LAN_COMPOSE) down

desktop-linux-x64: ## the desktop app for Linux x86_64: .deb and .AppImage
	platforms/desktop/scripts/build-desktop.sh --target linux-x64 all

desktop-linux-arm64: ## the desktop app for Linux arm64: .deb and .AppImage
	platforms/desktop/scripts/build-desktop.sh --target linux-arm64 all

desktop-win-x64: ## the desktop app for Windows x64: installer and .zip
	platforms/desktop/scripts/build-desktop.sh --target win-x64 all

desktop-win-arm64: ## the desktop app for Windows arm64: installer and .zip
	platforms/desktop/scripts/build-desktop.sh --target win-arm64 all

desktop-mac-arm64: ## the desktop app for macOS on Apple silicon: .dmg and .zip
	platforms/desktop/scripts/build-desktop.sh --target mac-arm64 all

desktop-mac-x64: ## the desktop app for macOS on Intel: .dmg and .zip
	platforms/desktop/scripts/build-desktop.sh --target mac-x64 all

android: ## the Android app's debug APKs, one per ABI
	platforms/android/scripts/build-android.sh qemu site apk

android-release: ## the Android app's release APKs, signed when PMB_KEYSTORE and its passwords are set
	platforms/android/scripts/build-android.sh qemu site release
