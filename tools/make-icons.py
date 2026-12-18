#!/usr/bin/env python3
"""Paper Reader: draw the app icon.

Writes icons/icon.svg (favicon), icons/icon-192.png, icons/icon-512.png (rounded "any" icons)
and icons/maskable-192.png, icons/maskable-512.png (full-bleed, artwork inside the safe zone).
The SVG and the PNGs are drawn from the same shape list below, so they always match.

Run from anywhere:  python3 tools/make-icons.py      (needs Pillow: pip3 install pillow)
Only needed when you change the icon design.
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'icons')

PAPER = '#E6E3DC'   # app background
PAGE = '#FBFAF7'    # book pages
EDGE = '#D2CCBF'    # page-block edge
INK = '#1D1C1A'
TEXT = '#ABA597'    # text lines
GREEN = '#2F5D50'   # bookcloth

# Artwork on a 512 x 512 grid, centred on (256, 256).
# ('poly', fill, [points]) | ('rrect', fill, x0, y0, x1, y1, r) | ('line', color, width, x0, y0, x1, y1)
def artwork():
    s = []
    s.append(('rrect', GREEN, 92, 142, 420, 398, 18))                          # cover (bookcloth)
    s.append(('poly', EDGE, [(110, 140), (250, 156), (250, 390), (110, 376)]))  # left page block edge
    s.append(('poly', EDGE, [(262, 156), (402, 140), (402, 376), (262, 390)]))  # right page block edge
    s.append(('poly', PAGE, [(114, 128), (250, 144), (250, 380), (114, 364)]))  # left page
    s.append(('poly', PAGE, [(262, 144), (398, 128), (398, 364), (262, 380)]))  # right page

    def slope_l(x):  # y offset that keeps lines parallel to the left page's top edge
        return (x - 114) * 16 / 136
    def slope_r(x):
        return (398 - x) * 16 / 136
    # left page: a chapter heading low on the page (sinkage), then text
    x0, x1 = 156, 208
    s.append(('line', INK, 10, x0, 196 + slope_l(x0), x1, 196 + slope_l(x1)))
    for i, (a, b) in enumerate([(148, 230), (134, 230), (134, 230), (134, 230), (134, 196)]):
        y = 240 + i * 24
        s.append(('line', TEXT, 8, a, y + slope_l(a), b, y + slope_l(b)))
    # right page: full text
    for i in range(9):
        a, b = 282, (378 if i != 8 else 330)
        y = 166 + i * 24
        if i < 3:
            b = 340  # leave room for the ribbon
        s.append(('line', TEXT, 8, a, y + slope_r(a), b, y + slope_r(b)))
    # ribbon bookmark hanging from the top of the right page
    rx0, rx1 = 352, 374
    top0, top1 = 128 + slope_r(rx0) - 2, 128 + slope_r(rx1) - 2
    s.append(('poly', GREEN, [(rx0, top0), (rx1, top1), (rx1, 236), (363, 224), (rx0, 236)]))
    # spine shadow
    s.append(('line', INK, 4, 256, 150, 256, 386))
    return s


def tf(scale):
    return lambda x, y: (256 + (x - 256) * scale, 256 + (y - 256) * scale)


def to_svg(shapes, scale, rounded):
    t = tf(scale)
    out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">']
    if rounded:
        out.append(f'<rect width="512" height="512" rx="112" fill="{PAPER}"/>')
    else:
        out.append(f'<rect width="512" height="512" fill="{PAPER}"/>')
    f = lambda v: ('%.1f' % v).rstrip('0').rstrip('.')
    for sh in shapes:
        if sh[0] == 'poly':
            pts = ' '.join(f(a) + ',' + f(b) for a, b in (t(*p) for p in sh[2]))
            out.append(f'<polygon fill="{sh[1]}" points="{pts}"/>')
        elif sh[0] == 'rrect':
            _, fill, x0, y0, x1, y1, r = sh
            (a, b), (c, d) = t(x0, y0), t(x1, y1)
            out.append(f'<rect fill="{fill}" x="{f(a)}" y="{f(b)}" width="{f(c - a)}" height="{f(d - b)}" rx="{f(r * scale)}"/>')
        elif sh[0] == 'line':
            _, col, w, x0, y0, x1, y1 = sh
            (a, b), (c, d) = t(x0, y0), t(x1, y1)
            out.append(f'<line stroke="{col}" stroke-width="{f(w * scale)}" stroke-linecap="round" '
                       f'x1="{f(a)}" y1="{f(b)}" x2="{f(c)}" y2="{f(d)}"/>')
    out.append('</svg>')
    return '\n'.join(out) + '\n'


def to_png(shapes, scale, rounded, size):
    ss = 4                      # supersample, then scale down for smooth edges
    big = size * ss
    k = big / 512
    t0 = tf(scale)
    t = lambda x, y: tuple(v * k for v in t0(x, y))
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=112 * k, fill=PAPER)
    else:
        d.rectangle([0, 0, big, big], fill=PAPER)
    for sh in shapes:
        if sh[0] == 'poly':
            d.polygon([t(*p) for p in sh[2]], fill=sh[1])
        elif sh[0] == 'rrect':
            _, fill, x0, y0, x1, y1, r = sh
            d.rounded_rectangle([*t(x0, y0), *t(x1, y1)], radius=r * scale * k, fill=fill)
        elif sh[0] == 'line':
            _, col, w, x0, y0, x1, y1 = sh
            a, b = t(x0, y0), t(x1, y1)
            wpx = w * scale * k
            d.line([a, b], fill=col, width=round(wpx))
            for (cx, cy) in (a, b):  # round caps
                d.ellipse([cx - wpx / 2, cy - wpx / 2, cx + wpx / 2, cy + wpx / 2], fill=col)
    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    shapes = artwork()
    ANY, MASK = 1.08, 0.90     # maskable art stays inside the 80% safe circle (radius 205)
    with open(os.path.join(OUT, 'icon.svg'), 'w') as fh:
        fh.write(to_svg(shapes, ANY, True))
    for size in (192, 512):
        to_png(shapes, ANY, True, size).save(os.path.join(OUT, f'icon-{size}.png'), optimize=True)
        to_png(shapes, MASK, False, size).convert('RGB').save(os.path.join(OUT, f'maskable-{size}.png'), optimize=True)
    print('icons written to', OUT)


if __name__ == '__main__':
    main()
