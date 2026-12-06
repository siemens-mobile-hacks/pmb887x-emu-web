#!/usr/bin/env python3
"""Draws icon.svg, the apps' icon, and the Android app's themed (monochrome)
icon, from the shapes below.

The phone is the S75: its arched speaker, its main menu with the Media
player picked, the EL71's signal and battery bar above it, and its keypad's
legends.  The menu's pictures stand for the same entries as the firmware's,
in the same places, but are drawn here; Siemens' logo is left off.

The phone is drawn on a 200 x 430 grid, which puts its 128 x 172 display at
almost one unit per pixel of the real 132 x 176 one.  Lettering is DejaVu
Sans Bold's outlines, so the SVG needs no fonts to render the same anywhere.

    python3 scripts/icon/icon.py     (build-icons.sh runs it, then renders)

Needs fontTools (python3-fonttools) and DejaVu Sans Bold (fonts-dejavu-core).
"""
import math
import os
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
FONT = os.environ.get("ICON_FONT", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
SVG_OUT = os.path.join(HERE, "icon.svg")
MONO_OUT = os.path.join(ROOT, "platforms/android/app/src/main/res/drawable/ic_launcher_monochrome.xml")

# the phone on the 1024 canvas: 344 x 740, centred on the macOS tile
PHONE_AT = (340, 142)
PHONE_SCALE = 1.72


def n(v):
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


class Font:
    def __init__(self, path):
        self.font = TTFont(path)
        self.glyphs = self.font.getGlyphSet()
        self.cmap = self.font.getBestCmap()
        self.upm = self.font["head"].unitsPerEm

    def width(self, text, size, sx=1.0):
        return sum(self.glyphs[self.cmap[ord(c)]].width for c in text) * size / self.upm * sx

    def path(self, text, x, y, size, sx=1.0, anchor="start"):
        """the outline of text with its baseline at y, as SVG path data"""
        w = self.width(text, size, sx)
        x -= {"start": 0, "middle": w / 2, "end": w}[anchor]
        pen = SVGPathPen(self.glyphs, ntos=n)
        k = size / self.upm
        advance = 0
        for c in text:
            g = self.glyphs[self.cmap[ord(c)]]
            g.draw(TransformPen(pen, (k * sx, 0, 0, -k, x + advance * k * sx, y)))
            advance += g.width
        return pen.getCommands()


F = Font(FONT)


def rect(x, y, w, h, rx=0, **a):
    return f'<rect x="{n(x)}" y="{n(y)}" width="{n(w)}" height="{n(h)}"' + (f' rx="{n(rx)}"' if rx else "") + attrs(a) + "/>"


def circle(cx, cy, r, **a):
    return f'<circle cx="{n(cx)}" cy="{n(cy)}" r="{n(r)}"' + attrs(a) + "/>"


def path(d, **a):
    return f'<path d="{d}"' + attrs(a) + "/>"


def attrs(a):
    return "".join(f' {k.rstrip("_").replace("_", "-")}="{v}"' for k, v in a.items())


def group(body, x=0, y=0, s=1, **a):
    t = f"translate({n(x)} {n(y)})" + (f" scale({n(s)})" if s != 1 else "")
    return f'<g transform="{t}"' + attrs(a) + ">" + "".join(body) + "</g>"


def vgrad(id_, *stops):
    st = "".join(f'<stop offset="{o}" stop-color="{c}"/>' for o, c in stops)
    return f'<linearGradient id="{id_}" x1="0" y1="0" x2="0" y2="1">{st}</linearGradient>'


def star(cx, cy, ro, ri, points=5):
    pts = []
    for i in range(points * 2):
        r = ro if i % 2 == 0 else ri
        a = -math.pi / 2 + i * math.pi / points
        pts.append(f"{n(cx + r * math.cos(a))},{n(cy + r * math.sin(a))}")
    return "M" + " L".join(pts) + "Z"


# Material Design icons (Apache 2.0), on their 24 x 24 grid
HANDSET = ("M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57"
           ".55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 "
           "1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z")
# The keys beside the pad as the page's S75 keypad draws them
# (site/features/keyboards.js), in its colours (site/style.css): the call key
# is HANDSET turned a quarter (CALL_ICON).
# NOTES_ICON, the music key: two beamed notes, on 16 x 14
NOTES = ('<line x1="5.6" y1="3.2" x2="13.6" y2="1.7" stroke-width="2.6"/>'
         '<line x1="5.6" y1="3.4" x2="5.6" y2="10.4"/>'
         '<line x1="13.6" y1="1.9" x2="13.6" y2="8.8"/>'
         '<ellipse cx="3.7" cy="10.5" rx="2" ry="1.6" fill="#e6eaee" stroke="none" transform="rotate(-18 3.7 10.5)"/>'
         '<ellipse cx="11.7" cy="8.9" rx="2" ry="1.6" fill="#e6eaee" stroke="none" transform="rotate(-18 11.7 8.9)"/>')
# BROWSER_ORBIT_ICON: the planet ringed by its orbit, on 24 x 17
ORBIT = ('<circle cx="12" cy="8.5" r="7.6"/>'
         '<ellipse cx="12" cy="8.5" rx="11" ry="2.8" transform="rotate(20 12 8.5)"/>')
# END_ICON: the receiver hung up, over the power mark's closed ring, on 24 x 40
END = (f'<g fill="#9b2d2e" transform="rotate(180 12 7.5) translate(0 -4.5) rotate(-45 12 12)"><path d="{HANDSET}"/></g>'
       '<g fill="#d7dce4" transform="translate(0 13)">'
       '<path fill-rule="evenodd" d="M2 12a10 10 0 1 1 20 0 10 10 0 1 1-20 0Zm2.6 0a7.4 7.4 0 1 0 14.8 0 7.4 7.4 0 1 0-14.8 0Z"/>'
       '<rect x="10.8" y="6.4" width="2.4" height="11.2" rx="1.2"/></g>')
WRENCH = ("M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1"
          "c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z")

DEFS = [
    # the UI's own background, site/style.css's --body (the firmware's green);
    # drawable/ic_launcher_background.xml repeats it for Android
    vgrad("tile-fill", (0, "#addb39"), (0.25, "#adeb42"), (0.45, "#c6f76b"), (0.65, "#c6f76b"),
          (0.85, "#b5eb42"), (1, "#addb39")),
    '<linearGradient id="chrome" x1="0" y1="0" x2="1" y2="0">'
    '<stop offset="0" stop-color="#59616a"/><stop offset="0.045" stop-color="#eef1f3"/>'
    '<stop offset="0.2" stop-color="#a9b2ba"/><stop offset="0.8" stop-color="#a9b2ba"/>'
    '<stop offset="0.955" stop-color="#f6f8f9"/><stop offset="1" stop-color="#59616a"/></linearGradient>',
    vgrad("body", (0, "#363b41"), (0.45, "#16191c"), (1, "#08090b")),
    '<linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.2"/>'
    '<stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>',
    vgrad("silver", (0, "#f4f6f8"), (1, "#8a939b")),
    vgrad("lip", (0, "#ffffff"), (0.5, "#c3cad0"), (1, "#7c858d")),
    vgrad("key", (0, "#3c4248"), (1, "#0a0b0d")),
    vgrad("lcd", (0, "#ffffff"), (1, "#dbe8f3")),
    vgrad("bar", (0, "#f6f9fb"), (1, "#d3dee8")),
    vgrad("meter", (0, "#fff1a8"), (0.35, "#ffb21a"), (0.7, "#ff6a00"), (1, "#c22a12")),
    vgrad("i-contacts", (0, "#7ddc5e"), (1, "#1d8a2c")),
    vgrad("i-calls", (0, "#c9a2ff"), (1, "#6a35c2")),
    vgrad("i-globe", (0, "#63c4ff"), (1, "#1656b0")),
    vgrad("i-camera", (0, "#7cc8ff"), (1, "#1f62b4")),
    vgrad("i-mail", (0, "#fff8d6"), (1, "#f0bf3c")),
    vgrad("i-organiser", (0, "#6fe08a"), (1, "#16894a")),
    vgrad("i-die", (0, "#ff9a6a"), (1, "#d0281f")),
    vgrad("i-play", (0, "#9cf06a"), (1, "#22992c")),
    vgrad("i-clock", (0, "#fff07a"), (1, "#e09a00")),
    vgrad("i-box", (0, "#78ccff"), (1, "#2468c0")),
    vgrad("i-folder", (0, "#ffa8c4"), (1, "#d63c66")),
    vgrad("i-steel", (0, "#b9dcf7"), (1, "#3f78b8")),
    '<pattern id="mesh" width="2" height="2" patternUnits="userSpaceOnUse">'
    '<rect width="2" height="2" fill="#2f3439"/><circle cx="1" cy="1" r="0.6" fill="#a5adb4"/></pattern>',
    '<clipPath id="display"><rect x="36" y="43" width="128" height="172" rx="3"/></clipPath>',
    '<filter id="shadow" x="-30%" y="-15%" width="160%" height="130%">'
    '<feGaussianBlur in="SourceAlpha" stdDeviation="5"/><feOffset dy="6"/>'
    '<feComponentTransfer><feFuncA type="linear" slope="0.4"/></feComponentTransfer>'
    '<feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>',
]


# ---- the main menu's pictures, each on a 26 x 26 box -----------------------

def i_contacts():
    return [rect(5, 3, 17, 20, 2, fill="url(#i-contacts)"), rect(5, 3, 3.5, 20, 1.5, fill="#136b22"),
            group([path(HANDSET, fill="#ffffff")], 9.2, 8, 0.48)]


def i_calls():
    return [rect(11, 2, 11, 22, 3, fill="url(#i-calls)"), rect(13, 5, 7, 7, 1, fill="#efe6ff"),
            *(rect(13 + 2.6 * c, 14 + 2.5 * r, 1.6, 1.4, 0.4, fill="#3e1c7a") for r in range(3) for c in range(3)),
            path("M2,9 h5 M5,6.6 L7.4,9 L5,11.4", stroke="#6a35c2", stroke_width="1.6", fill="none",
                 stroke_linecap="round", stroke_linejoin="round"),
            path("M9,16 h-5 M6.4,13.6 L4,16 L6.4,18.4", stroke="#6a35c2", stroke_width="1.6", fill="none",
                 stroke_linecap="round", stroke_linejoin="round")]


def i_globe():
    return [circle(13, 13, 11.5, fill="url(#i-globe)"),
            path("M6,7 c2,-2 6,-3 7,-1 c1,2 -2,3 -1,5 c1,2 -1,4 -3,3 c-2,-1 -1,-3 -3,-4 c-1,-1 -1,-2 0,-3z", fill="#5fd35a"),
            path("M15,12 c2,-1 5,0 6,2 c1,3 -2,6 -4,7 c-2,1 -2,-2 -1,-3 c1,-2 -3,-4 -1,-6z", fill="#5fd35a"),
            path("M15.5,3.2 c2,0.3 4,1.4 5,2.8 c-1.5,0.6 -3,0 -4,-0.6z", fill="#5fd35a"),
            path("M6,6.5 A10,10 0 0 1 13,3", stroke="#ffffff", stroke_width="1.6", fill="none",
                 stroke_linecap="round", opacity="0.7")]


def i_camera():
    return [rect(6, 5, 7, 4, 1, fill="#1f62b4"), rect(2, 7.5, 22, 14, 3, fill="url(#i-camera)"),
            circle(14, 14.5, 5.6, fill="#e8f4ff"), circle(14, 14.5, 4.2, fill="#1b2a44"),
            circle(12.6, 13.1, 1.3, fill="#ffffff", opacity="0.85"), rect(4.5, 10, 4, 2.2, 0.6, fill="#ffffff")]


def i_mail():
    return [rect(2, 6, 22, 15, 1.5, fill="url(#i-mail)", stroke="#b88a22", stroke_width="0.8"),
            path("M2.8,6.8 L13,14.6 L23.2,6.8", stroke="#a87a18", stroke_width="1.3", fill="none", stroke_linejoin="round"),
            path("M2.8,20.2 L10,13.2 M23.2,20.2 L16,13.2", stroke="#c99a30", stroke_width="0.9", fill="none")]


def i_organiser():
    return [rect(4, 4, 18, 20, 2, fill="url(#i-organiser)"), rect(7, 8, 12.5, 13.5, 1, fill="#ffffff"),
            *(rect(x, 2, 2, 4.5, 1, fill="#2b3138") for x in (8.5, 12, 15.5)),
            path(F.path("1", 13.3, 19.6, 11, anchor="middle"), fill="#16894a")]


def i_die():
    pips = [(11, 16), (7.2, 12.2), (14.8, 12.2), (7.2, 19.8), (14.8, 19.8)]
    return [path("M3,8.5 L8,3.5 H24 L19,8.5Z", fill="#ffb08a"), path("M19,8.5 L24,3.5 V19 L19,24Z", fill="#a8201a"),
            rect(3, 8.5, 16, 15.5, 2, fill="url(#i-die)"), *(circle(x, y, 1.5, fill="#ffffff") for x, y in pips)]


def i_play():
    return [circle(13, 13, 11.5, fill="url(#i-play)"), circle(13, 13, 11.5, fill="none", stroke="#16701e", stroke_width="0.8"),
            path("M10,7.5 L19,13 L10,18.5Z", fill="#ffffff")]


def i_clock():
    ticks = "".join(f"M{n(13 + 6.2 * math.cos(a))},{n(13 + 6.2 * math.sin(a))} L{n(13 + 7.4 * math.cos(a))},{n(13 + 7.4 * math.sin(a))}"
                    for a in (k * math.pi / 2 for k in range(4)))
    return [circle(13, 13, 11.5, fill="url(#i-clock)"), circle(13, 13, 8.6, fill="#ffffff"),
            path(ticks, stroke="#7a5a00", stroke_width="1.2"),
            path("M13,13 L13,7.6 M13,13 L17,15", stroke="#2b3138", stroke_width="1.6", stroke_linecap="round", fill="none"),
            circle(13, 13, 1.2, fill="#d0281f")]


def i_favourites():
    return [path("M3,13 L7,10 H23 L19,13Z", fill="#9fdcff"), path("M19,13 L23,10 V21 L19,24Z", fill="#1b4f96"),
            rect(3, 13, 16, 11, 1.5, fill="url(#i-box)"),
            path(star(12, 9.5, 8, 3.4), fill="#ffd21a", stroke="#d08a00", stroke_width="0.8", stroke_linejoin="round")]


def i_mystuff():
    return [path("M2,7 a2,2 0 0 1 2,-2 h6 l2,2.5 h10 a2,2 0 0 1 2,2 v10.5 a2,2 0 0 1 -2,2 h-18 a2,2 0 0 1 -2,-2z", fill="#b8284f"),
            rect(5, 8.5, 16, 7, 0.8, fill="#ffffff"),
            path("M2,12 h22 v8 a2,2 0 0 1 -2,2 h-18 a2,2 0 0 1 -2,-2z", fill="url(#i-folder)")]


def i_settings():
    # the wrench from top left to bottom right, the screwdriver across it
    return [group([path(WRENCH, fill="url(#i-steel)", stroke="#2c5a92", stroke_width="0.7")], 1.5, 1.5, 0.96),
            '<g transform="translate(13 13) rotate(45)">'
            + rect(-1.8, -12, 3.6, 8.5, 1.5, fill="#e8442f") + rect(-0.75, -4, 1.5, 12, 0.5, fill="#d5e0e9") + "</g>"]


MENU = [i_contacts, i_calls, i_globe, i_camera, i_mail, i_organiser,
        i_die, i_play, i_clock, i_favourites, i_mystuff, i_settings]
PICKED = 7  # Media player, 8 on the keypad


def screen():
    out = [rect(26, 35, 148, 188, 10, fill="#050607", stroke="#4b525a", stroke_width="1.5"),
           '<g clip-path="url(#display)">', rect(36, 43, 128, 172, fill="url(#lcd)")]
    # the EL71's bar: the signal's arrow of chevrons, the battery filled from the right
    out += [rect(36, 43, 128, 12, fill="#000000"),
            path("M39,45.5 h27 l4.5,3.5 l-4.5,3.5 h-27z", fill="url(#meter)", stroke="#f4e6dc", stroke_width="0.6"),
            path("".join(f"M{n(x)},46.3 l2.4,2.7 l-2.4,2.7" for x in range(42, 68, 4)),
                 stroke="#b8300c", stroke_width="0.9", fill="none", stroke_linejoin="round"),
            rect(131.4, 47.4, 2, 3.2, 0.5, fill="#f4e6dc"),
            rect(133.4, 45.5, 27, 7, 1.2, fill="url(#meter)", stroke="#f4e6dc", stroke_width="0.6"),
            rect(36, 55, 128, 1, fill="#ff6a00")]
    # the menu's title and its number
    out += [rect(36, 56, 128, 16, fill="url(#bar)"), rect(36, 71.4, 128, 0.6, fill="#9fb0c0"),
            path(F.path("Mediaplayer", 40, 68, 10.5, sx=0.94), fill="#1b2026"),
            rect(149, 58.5, 11, 11, 1.5, fill="none", stroke="#1b2026", stroke_width="1"),
            path(F.path(str(PICKED + 1), 154.5, 67.3, 8.5, anchor="middle"), fill="#1b2026")]
    # four rows of three, 31.5 apart
    for i, draw in enumerate(MENU):
        cx, cy = 62 + 38 * (i % 3), 72 + 15.75 + 31.5 * (i // 3)
        if i == PICKED:
            out.append(rect(cx - 17, cy - 15, 34, 30, 5, fill="#e2efff", stroke="#3d7fc4", stroke_width="1.4"))
        out.append(group(draw(), cx - 13, cy - 13))
    # the soft keys' labels
    out += [rect(36, 198, 128, 17, fill="url(#bar)"), rect(36, 198, 128, 0.6, fill="#9fb0c0"),
            path(F.path("Options", 40, 210.5, 9.5, sx=0.94), fill="#1b2026"),
            path("M95.5,206.5 l3,3 l6,-6.5", stroke="#1b2026", stroke_width="2", fill="none",
                 stroke_linecap="round", stroke_linejoin="round"),
            path(F.path("Cancel", 160, 210.5, 9.5, sx=0.94, anchor="end"), fill="#1b2026"),
            "</g>"]
    return out


def glyph(d, cx, cy, s, fill, rotate=0):
    """a Material icon's 24 x 24 path, centred on (cx, cy)"""
    turn = f" rotate({rotate})" if rotate else ""
    return f'<g transform="translate({n(cx)} {n(cy)}){turn} scale({n(s)}) translate(-12 -12)">' + path(d, fill=fill) + "</g>"


def upper_keys():
    def cap(x, y, w, h):
        return rect(x, y, w, h, 7, fill="url(#key)", stroke="#5a626b", stroke_width="0.8")

    def legend(body, cx, cy, s, w, h, stroked=False):
        """markup drawn on a w x h box, centred on (cx, cy)"""
        line = ' fill="none" stroke="#e6eaee" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"' if stroked else ""
        return f'<g transform="translate({n(cx)} {n(cy)}) scale({n(s)}) translate({n(-w / 2)} {n(-h / 2)})"{line}>{body}</g>'
    out = []
    for x in (24, 130):
        out += [rect(x, 229, 46, 11, 5, fill="url(#key)", stroke="#5a626b", stroke_width="0.8"),
                rect(x + 15, 233.6, 16, 1.8, 0.9, fill="#c9d0d6")]
    out += [rect(78, 228, 44, 44, 9, fill="url(#silver)"),
            path("M100,230.2 l2.2,2.6 h-4.4z M100,269.8 l2.2,-2.6 h-4.4z M80.2,250 l2.6,2.2 v-4.4z M119.8,250 l-2.6,2.2 v-4.4z",
                 fill="#4b535b"),
            rect(85, 235, 30, 30, 6, fill="url(#key)"), rect(93, 249, 14, 2.4, 1.2, fill="#c9d0d6")]
    out += [cap(22, 246, 24, 22), glyph(HANDSET, 34, 257, 0.55, "#68ba9c", rotate=90),
            cap(50, 246, 22, 22), legend(NOTES, 61, 257, 0.8, 16, 14, stroked=True),
            cap(128, 246, 22, 22),
            legend(f'<g stroke-width="1.4">{ORBIT}</g>', 139, 257, 0.62, 24, 17, stroked=True),
            cap(154, 246, 24, 22), legend(END, 166, 257, 0.42, 24, 40)]
    return out


def keypad():
    letters = {"2": "abc", "3": "def", "4": "ghi", "5": "jkl", "6": "mno",
               "7": "pqrs", "8": "tuv", "9": "wxyz", "0": "+"}
    out = [rect(20, 280, 160, 130, 14, fill="url(#silver)")]
    for i, d in enumerate("123456789*0#"):
        x, y = 22 + 53 * (i % 3), 282 + 32 * (i // 3)
        out.append(rect(x, y, 50, 29, 8, fill="url(#key)"))
        # DejaVu's * is small and sits high: larger, and down to the digits' middle
        size, dy = (19, 5.6) if d == "*" else (15, 0)
        dw, gap = F.width(d, size), 2.5
        if d in letters:
            lw = F.width(letters[d], 8.5, 0.94)
        else:
            lw = {"1": 13, "*": 6, "#": 8}[d]
        x0 = x + (50 - dw - gap - lw) / 2
        base = y + 20.5
        out.append(path(F.path(d, x0, base + dy, size), fill="#f2f4f6"))
        lx = x0 + dw + gap
        if d in letters:
            out.append(path(F.path(letters[d], lx, base, 8.5, sx=0.94), fill="#c7cdd3"))
        elif d == "1":  # the space mark and voicemail's two reels
            out.append(path(f"M{n(lx)},{n(base - 4)} v3 h4.4 v-3 M{n(lx + 6.2)},{n(base - 0.6)} h4.4",
                            stroke="#c7cdd3", stroke_width="1.1", fill="none"))
            out += [circle(lx + 7.4, base - 2.4, 1.6, fill="none", stroke="#c7cdd3", stroke_width="1.1"),
                    circle(lx + 11.4, base - 2.4, 1.6, fill="none", stroke="#c7cdd3", stroke_width="1.1")]
        elif d == "*":  # the silent profile's bell
            out.append(path(f"M{n(lx)},{n(base - 0.6)} l3,-6 l3,6z M{n(lx + 2.2)},{n(base + 0.6)} h1.6",
                            stroke="#c7cdd3", stroke_width="1.1", fill="none", stroke_linejoin="round"))
        else:  # the keylock's key
            out.append(path(f"M{n(lx)},{n(base - 3)} h4.6 M{n(lx + 1.4)},{n(base - 3)} v1.6",
                            stroke="#c7cdd3", stroke_width="1.1", fill="none"))
            out.append(circle(lx + 6.4, base - 3, 1.8, fill="none", stroke="#c7cdd3", stroke_width="1.1"))
    return out


def speaker():
    # a chrome lip arched like the top of the phone, the mesh narrowing below it
    return [path("M59,20 Q100,15.6 141,20 L136,30 Q100,27.6 64,30Z", fill="url(#mesh)", stroke="#15181b", stroke_width="0.6"),
            path("M57,15.6 Q100,10.4 143,15.6 L141.4,20.4 Q100,16 58.6,20.4Z", fill="url(#lip)", stroke="#6f777f", stroke_width="0.5")]


def phone():
    return ([rect(0, 0, 200, 430, 36, fill="url(#chrome)"), rect(7, 6, 186, 418, 30, fill="url(#body)"),
             rect(7, 6, 186, 210, 30, fill="url(#gloss)")]
            + speaker() + screen() + upper_keys() + keypad())


def svg():
    x, y = PHONE_AT
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n'
            "<!-- drawn by icon.py: edit that, not this -->\n<title>pmb887x emulator</title>\n<defs>"
            + "".join(DEFS) + "</defs>\n"
            + '<rect id="tile" x="100" y="100" width="824" height="824" rx="185" fill="url(#tile-fill)"/>\n'
            + f'<g id="phone" transform="translate({x} {y}) scale({PHONE_SCALE})" filter="url(#shadow)">\n'
            + "\n".join(phone()) + "\n</g>\n</svg>\n")


def rounded(x, y, w, h, r):
    return (f"M{n(x + r)},{n(y)}h{n(w - 2 * r)}a{n(r)},{n(r)} 0,0 1 {n(r)},{n(r)}v{n(h - 2 * r)}"
            f"a{n(r)},{n(r)} 0,0 1 -{n(r)},{n(r)}h-{n(w - 2 * r)}a{n(r)},{n(r)} 0,0 1 -{n(r)},-{n(r)}"
            f"v-{n(h - 2 * r)}a{n(r)},{n(r)} 0,0 1 {n(r)},-{n(r)}z")


def monochrome():
    # the foreground's phone is 55 % of the 108dp layer: 0.14dp a unit
    s, x0, y0 = 0.14, 54 - 100 * 0.14, 54 - 215 * 0.14
    rr = lambda x, y, w, h, r: rounded(x0 + x * s, y0 + y * s, w * s, h * s, r * s)
    shapes = [rr(0, 0, 200, 430, 36), rr(26, 35, 148, 188, 10), rr(78, 228, 44, 44, 9)]
    shapes += [rr(22 + 53 * (i % 3), 282 + 32 * (i // 3), 50, 29, 8) for i in range(12)]
    data = "\n            ".join(shapes)
    return ('<?xml version="1.0" encoding="utf-8"?>\n'
            "<!-- drawn by scripts/icon/icon.py: the phone as one shape, its screen,\n"
            "     navigation key and keypad cut out, where the foreground's phone is.\n"
            "     A themed icon keeps only the alpha -->\n"
            '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
            '    android:width="108dp"\n    android:height="108dp"\n'
            '    android:viewportWidth="108"\n    android:viewportHeight="108">\n'
            "    <path\n        android:fillColor=\"#FF000000\"\n        android:fillType=\"evenOdd\"\n"
            f'        android:pathData="{data}" />\n</vector>\n')


def main():
    with open(SVG_OUT, "w") as f:
        f.write(svg())
    with open(MONO_OUT, "w") as f:
        f.write(monochrome())
    print(f"icon.py: {SVG_OUT}, {MONO_OUT}", file=sys.stderr)


if __name__ == "__main__":
    main()
