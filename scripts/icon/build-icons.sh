#!/bin/bash
# The apps' icons.  icon.py draws icon.svg (a phone on a rounded tile, on
# macOS's 1024 grid: the tile 824 wide, 100 in from each edge) and the
# Android themed icon; this then renders the PNGs the builds take.  All of
# it is committed, so building the apps needs none of the tools here: run
# this after editing icon.py.  Needs python3 with fontTools, DejaVu Sans
# Bold and rsvg-convert (librsvg2-bin).
#
#   platforms/desktop/icons/icon-mac.png  the whole canvas, margin and all,
#       which macOS expects of every app icon
#   platforms/desktop/icons/icon.png  cropped close to the tile, for Windows
#       and Linux: at 16 and 32 px the macOS margin would take a fifth of the
#       few pixels there are
#   platforms/desktop/icons/window.png  the same at 256, the Linux window's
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

die() { echo "$(basename "$0"): $*" >&2; exit 1; }
command -v rsvg-convert >/dev/null || die "needs rsvg-convert (librsvg2-bin)"

python3 "$HERE/icon.py"
grep -q 'viewBox="0 0 1024 1024"' "$SVG" || die "$SVG is no longer on the 1024 grid this script crops"
grep -q '<rect id="tile"' "$SVG" || die "$SVG has no rect with id=\"tile\" for the Android foreground to leave out"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# the SVG seen through another window onto the same 1024 grid
view() {  # view <viewBox> <out.svg>
  sed "s/viewBox=\"0 0 1024 1024\"/viewBox=\"$1\"/" "$SVG" > "$2"
}

mkdir -p "$DESK"
rsvg-convert -w 1024 -h 1024 "$SVG" -o "$DESK/icon-mac.png"
view "84 84 856 856" "$tmp/tight.svg"
rsvg-convert -w 1024 -h 1024 "$tmp/tight.svg" -o "$DESK/icon.png"
rsvg-convert -w 256 -h 256 "$tmp/tight.svg" -o "$DESK/window.png"

# The phone is 740 tall around the grid's centre; a window 1346 wide puts
# it at 55 % of the layer, its corners 30.3 % from the centre, inside the
# safe circle's 30.6 %
view "-161 -161 1346 1346" "$tmp/android.svg"
sed -i '/<rect id="tile"/d' "$tmp/android.svg"
for d in mdpi:108 hdpi:162 xhdpi:216 xxhdpi:324 xxxhdpi:432; do
  mkdir -p "$RES/mipmap-${d%:*}"
  rsvg-convert -w "${d#*:}" -h "${d#*:}" "$tmp/android.svg" -o "$RES/mipmap-${d%:*}/ic_launcher_foreground.png"
done

echo "build-icons: $DESK/{icon,icon-mac,window}.png and $RES/mipmap-*/ic_launcher_foreground.png"
