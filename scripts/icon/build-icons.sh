#!/bin/bash
# The apps' icons and the page's favicon.  icon.py draws icon.svg (a phone on
# a rounded tile of the UI's green, on macOS's 1024 grid: the tile 824 wide,
# 100 in from each edge) and the Android themed icon; this then renders the
# PNGs the builds take.  All of it is committed, so building the apps needs
# none of the tools here: run this after editing icon.py.  Needs python3
# with fontTools, DejaVu Sans Bold, rsvg-convert (librsvg2-bin) and
# zopflipng (zopfli), which shrinks every PNG losslessly, by about a fifth.
#
# The desktop and the favicon show the phone alone, on transparency; only
# Android keeps the tile, as the background layer an adaptive icon must have.
#
#   platforms/desktop/icons/icon-mac.png  the phone as tall as macOS's grid
#       has its tiles, so it stands as large as the Dock's other icons
#   platforms/desktop/icons/icon.png  the phone filling the canvas, for
#       Windows, whose 16 and 32 px sizes have no pixels to spare
#   platforms/desktop/icons/linux/NxN.png  the same, one file a size from 16
#       to 512, the sizes the hicolor theme lists: given one PNG,
#       electron-builder installs only its size, and a 1024 alone is in a
#       folder no index.theme names, so no desktop finds it.  256's is the
#       Linux window's too
#   site/img/favicon.png  the same at 256, which browsers scale down for
#       tabs and keep sharp for bookmarks and shortcuts
#   platforms/android/app/src/main/res/mipmap-*/ic_launcher_foreground.png
#       the phone alone, small enough that its corners stay inside the 66dp
#       circle every launcher's mask keeps of the 108dp layer.  The tile
#       behind it is drawable/ic_launcher_background.xml, drawn by hand:
#       change its colours with icon.py's
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SVG="$HERE/icon.svg"
DESK="$ROOT/platforms/desktop/icons"
RES="$ROOT/platforms/android/app/src/main/res"
FAVICON="$ROOT/site/img/favicon.png"

die() { echo "$(basename "$0"): $*" >&2; exit 1; }
command -v rsvg-convert >/dev/null || die "needs rsvg-convert (librsvg2-bin)"
command -v zopflipng >/dev/null || die "needs zopflipng (zopfli)"

python3 "$HERE/icon.py"
grep -q 'viewBox="0 0 1024 1024"' "$SVG" || die "$SVG is no longer on the 1024 grid this script crops"
grep -q '<rect id="tile"' "$SVG" || die "$SVG has no rect with id=\"tile\" to leave out"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sed '/<rect id="tile"/d' "$SVG" > "$tmp/phone.svg"

# the phone alone, seen through another window onto the same 1024 grid
view() {  # view <viewBox> <out.svg>
  sed "s/viewBox=\"0 0 1024 1024\"/viewBox=\"$1\"/" "$tmp/phone.svg" > "$2"
}

# The phone is 740 tall around the grid's centre (512, 512), its shadow
# reaching about 30 below it.  A 920 window makes it 824 of 1024, the
# tile's height; a 790 one leaves room for the shadow and little more
mkdir -p "$DESK" "$(dirname "$FAVICON")"
view "52 52 920 920" "$tmp/mac.svg"
rsvg-convert -w 1024 -h 1024 "$tmp/mac.svg" -o "$DESK/icon-mac.png"
view "117 117 790 790" "$tmp/tight.svg"
rsvg-convert -w 1024 -h 1024 "$tmp/tight.svg" -o "$DESK/icon.png"
rm -rf "$DESK/linux"
mkdir -p "$DESK/linux"
for s in 16 24 32 48 64 128 256 512; do
  rsvg-convert -w "$s" -h "$s" "$tmp/tight.svg" -o "$DESK/linux/${s}x${s}.png"
done
rsvg-convert -w 256 -h 256 "$tmp/tight.svg" -o "$FAVICON"

# A window 1346 wide puts the phone at 55 % of the layer, its corners 30.3 %
# from the centre, inside the safe circle's 30.6 %
view "-161 -161 1346 1346" "$tmp/android.svg"
for d in mdpi:108 hdpi:162 xhdpi:216 xxhdpi:324 xxxhdpi:432; do
  mkdir -p "$RES/mipmap-${d%:*}"
  rsvg-convert -w "${d#*:}" -h "${d#*:}" "$tmp/android.svg" -o "$RES/mipmap-${d%:*}/ic_launcher_foreground.png"
done

# Smaller files, the same pixels.  Not with --lossy_transparent: it recolours
# the clear pixels, and those bleed into their neighbours wherever an icon is
# scaled down, as electron-builder does to make every size from icon.png
printf '%s\0' "$DESK"/{icon,icon-mac}.png "$DESK"/linux/*.png "$FAVICON" "$RES"/mipmap-*/ic_launcher_foreground.png |
  xargs -0 -P "$(nproc)" -I{} zopflipng -y -m {} {} >/dev/null

echo "build-icons: $DESK/{icon,icon-mac}.png, $DESK/linux/, $FAVICON and $RES/mipmap-*/ic_launcher_foreground.png"
