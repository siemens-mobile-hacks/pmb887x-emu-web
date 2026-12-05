# Static-host image for the qemu-pmb887x wasm page, meant to run behind
# the perk11/nginx-proxy front (github.com/perk11/nginx-proxy:
# jwilder/nginx-proxy + letsencrypt companion) on the external
# `nginx-proxy` docker network.
#
# Build order matters: platforms/web/scripts/bundle-dist.sh must have produced ./dist
# (the webroot: page + dist/ artifacts + .gz sidecars).
# The build context is the repo root — /.dockerignore trims it to just
# dist/ + platforms/web/deploy/nginx/, so the multi-GB qemu submodules are never sent
# to the daemon.
FROM nginx:stable-alpine

# openssl and lan-tls.sh: the self-signed https of docker-compose.lan.yml
COPY platforms/web/deploy/nginx/lan-tls.sh /docker-entrypoint.d/40-lan-tls.sh
RUN apk add --no-cache openssl \
    && chmod 755 /docker-entrypoint.d/40-lan-tls.sh \
    && mkdir -p /etc/nginx/lan-tls
COPY platforms/web/deploy/nginx/site.conf /etc/nginx/conf.d/default.conf
COPY platforms/web/deploy/nginx/presets.conf /etc/nginx/presets.conf
COPY dist/ /usr/share/nginx/html/

EXPOSE 80
