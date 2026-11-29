#!/usr/bin/env python3
"""Split the S75 fonts (site-src/fonts): what the page needs first, and the rest.

    python3 scripts/split-fonts.py        (pip install fonttools brotli)

Each font becomes <name>.core.woff2 (Latin, Cyrillic for Russian typed in a
field or in a phone's name, and the UI's own punctuation and symbols) and
<name>.rest.woff2 (every other glyph) in site/ui-s75/assets/fonts.
site/style.css gives each part its unicode-range, so a browser fetches a part only for a
page showing its characters; together they draw exactly what the whole font
did (ui-s75/fontcps.js is unchanged).
"""
import pathlib
from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC, OUT = ROOT / 'site-src/fonts', ROOT / 'site/ui-s75/assets/fonts'
# keep in step with the unicode-ranges of the faces in site/style.css
CORE = [(0x0000, 0x024F), (0x0400, 0x045F), (0x2000, 0x206F), (0x20A0, 0x20CF), (0x2100, 0x23FF), (0x2700, 0x27BF)]


def write(src, cps, out):
    opt = subset.Options()
    opt.flavor = 'woff2'
    opt.layout_features = ['*']
    opt.name_IDs = ['*']
    opt.notdef_outline = True
    font = TTFont(src)
    sub = subset.Subsetter(opt)
    sub.populate(unicodes=cps)
    sub.subset(font)
    font.flavor = 'woff2'
    font.save(out)


OUT.mkdir(parents=True, exist_ok=True)
for src in sorted(SRC.glob('*.woff2')):
    cps = set(TTFont(src).getBestCmap())
    core = {c for c in cps if any(a <= c <= b for a, b in CORE)}
    for part, sel in (('core', core), ('rest', cps - core)):
        out = OUT / f'{src.stem}.{part}.woff2'
        write(src, sel, out)
        print(f'{out.relative_to(ROOT)}: {len(sel)} characters, {out.stat().st_size} bytes')
