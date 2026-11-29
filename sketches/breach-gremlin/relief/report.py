"""
Ink, line-spacing and cut checks, and a side-by-side contact sheet, for rendered relief builds.

  uv run --quiet --with pillow --with numpy --with scipy --with shapely python -I sketches/breach-gremlin/relief/report.py tongue-converge portal-converge long-strokes
  ... report.py --width black=0.55 --width silver=0.42 <names>     a pen measured at another width (mm)
  ... report.py --out outline-compare.png <names>                  the contact sheet under another name
  ... report.py --hot 6 <names>                                    also list each sheet's six worst windows

Run from the repository root, after `render.sh presets/<name>.json` for each name. Everything is measured on what is
plotted: each sheet's `plot.svg`, its lines drawn here at each pen's width. A pen's width is the one its layer declares,
unless `--width` gives another. The black Micron is measured at 0.55 mm unless told otherwise: the pen table declares
0.35 (the width the Breach cards were drawn with), but the Micron 08 this piece is plotted with lays down 0.55 or more.

For each build and each sheet: the share of the sheet inside the trim that is inked; the worst 10 mm cell of a grid; and
the worst 10 mm window anywhere (slid a twelfth of a millimetre at a time), with where its middle is. For the gold
sheet's Micron lines, the closest two run side by side anywhere, and how many millimetres of line lie under 0.66 mm
from another (where the 08 fuses them). Of the black sheet's windows: how many, the smallest one's lesser side, and the
least paper between two. A window over 45 % is flagged.

Writes sketch-output/breach-gremlin/relief/sheet.png (or the name after --out): each build assembled, and under it its
gold sheet alone.
"""
import json
import os
import re
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
from shapely.geometry import Polygon

OUT = 'sketch-output/breach-gremlin/relief'
LIMIT = 0.45
FUSE = 0.66
PAGE = (279.4, 431.8); TRIM = 11.0  # the page is read from each plot file's viewBox (11 x 17 or 11 x 14 in)
SCALE = 12  # px per mm the lines are drawn at
args = sys.argv[1:]
SHEET = 'sheet.png'
WIDTHS = {'black': 0.55}
HOT = 0
while '--out' in args:
    i = args.index('--out'); SHEET = args[i + 1]; del args[i:i + 2]
while '--hot' in args:
    i = args.index('--hot'); HOT = int(args[i + 1]); del args[i:i + 2]
while '--width' in args:
    i = args.index('--width'); pen, mm = args[i + 1].split('='); WIDTHS[pen] = float(mm); del args[i:i + 2]
names = args or ['tongue-converge', 'portal-converge', 'long-strokes']


def layers(path):
    """A plot file's layers: (pen id, declared width, its lines as arrays of points), the cut layer left out."""
    out = []
    with open(path) as fh:
        text = fh.read()
    global PAGE
    box = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', text)
    if box:
        PAGE = (float(box.group(1)), float(box.group(2)))
    for head, body in re.findall(r'<g inkscape:groupmode="layer"([^>]*)>(.*?)(?=<g inkscape:groupmode="layer"|</svg>)', text, re.DOTALL):
        pen = re.search(r'data-pen-id="([^"]+)"', head).group(1)
        if pen == 'cut':
            continue
        lines = [np.array(re.findall(r'(-?[\d.]+),(-?[\d.]+)', d), float) for d in re.findall(r'<path d="([^"]+)"', body)]
        out.append((pen, float(re.search(r'stroke-width="([^"]+)"', head).group(1)), [l for l in lines if len(l) > 1]))
    return out


def inked(sheet):
    """Where a sheet is inked, as a bitmap at SCALE: every point within half a pen's width of one of its lines."""
    w, h = round(PAGE[0] * SCALE), round(PAGE[1] * SCALE)
    ink = np.zeros((h, w), bool)
    for pen, declared, lines in sheet:
        core = Image.new('1', (w, h), 0); draw = ImageDraw.Draw(core)
        for line in lines:
            draw.line([tuple(p) for p in line * SCALE], fill=1)
        ink |= ndi.distance_transform_edt(~np.asarray(core)) <= WIDTHS.get(pen, declared) / 2 * SCALE
    return ink


def measures(ink):
    t = round(TRIM * SCALE); ink = ink[t:-t, t:-t].astype(float)
    c = round(10 * SCALE); h, w = ink.shape
    cells = ink[:h // c * c, :w // c * c].reshape(h // c, c, w // c, c).mean((1, 3))
    j, i = np.unravel_index(int(cells.argmax()), cells.shape)
    total = np.pad(ink.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    slid = (total[c:, c:] - total[:-c, c:] - total[c:, :-c] + total[:-c, :-c]) / c / c
    middle = lambda sj, si: [round(TRIM + si / SCALE + 5), round(TRIM + sj / SCALE + 5)]
    sj, si = np.unravel_index(int(slid.argmax()), slid.shape)
    out = {'ink': round(float(ink.mean()), 3), 'worst_10mm_grid': round(float(cells.max()), 3), 'grid_at_mm': [round(TRIM + (i + 0.5) * 10), round(TRIM + (j + 0.5) * 10)],
           'worst_10mm_sliding': round(float(slid.max()), 3), 'sliding_at_mm': middle(sj, si)}
    if HOT:
        # The worst windows that do not overlap one already listed.
        left, hot = slid.copy(), []
        for _ in range(HOT):
            sj, si = np.unravel_index(int(left.argmax()), left.shape)
            hot.append([round(float(left[sj, si]), 3), *middle(sj, si)])
            left[max(0, sj - c):sj + c, max(0, si - c):si + c] = 0
        out['hot'] = hot
    return out


def spacing(lines, step=0.2, reach=1.2):
    """
    The closest two lines run side by side (centre to centre, mm), and the length of line nearer than FUSE to another.
    Side by side: within 30 degrees of parallel and abreast of each other, so crossings and a line's own next stroke do
    not count; nor do two lines that meet end to end, one carrying on where the other stops (both points within 0.6 mm
    of an end, and less than 0.3 mm to the side of each other).
    """
    pts, tan, own, end = [], [], [], []
    for k, line in enumerate(lines):
        seg = np.diff(line, axis=0); length = np.hypot(seg[:, 0], seg[:, 1]); at = np.concatenate([[0], length.cumsum()])
        if at[-1] < step:
            continue
        s = np.arange(step / 2, at[-1], step); i = np.clip(np.searchsorted(at, s) - 1, 0, len(seg) - 1)
        pts.append(line[i] + seg[i] * ((s - at[i]) / np.maximum(length[i], 1e-9))[:, None]); tan.append(seg[i] / np.maximum(length[i], 1e-9)[:, None]); own.append(np.full(len(s), k)); end.append(np.minimum(s, at[-1] - s))
    pts, tan, own, end = np.concatenate(pts), np.concatenate(tan), np.concatenate(own), np.concatenate(end)
    pairs = cKDTree(pts).query_pairs(reach, output_type='ndarray')
    a, b = pairs[:, 0], pairs[:, 1]
    d = pts[b] - pts[a]
    keep = (own[a] != own[b]) & (np.abs((tan[a] * tan[b]).sum(1)) > 0.866) & (np.abs((d * tan[a]).sum(1)) < step)
    keep &= ~((end[a] < 0.6) & (end[b] < 0.6) & (np.abs(d[:, 0] * tan[a][:, 1] - d[:, 1] * tan[a][:, 0]) < 0.3))
    a, b, gap = a[keep], b[keep], np.hypot(d[keep, 0], d[keep, 1])
    close = np.zeros(len(pts), bool); close[a[gap < FUSE]] = True; close[b[gap < FUSE]] = True
    k = int(gap.argmin()) if len(gap) else -1
    return {'closest_mm': round(float(gap.min()), 2) if len(gap) else None, 'closest_at_mm': [round(float(v)) for v in pts[a[k]]] if len(gap) else None, f'line_under_{FUSE}_mm': round(float(close.sum() * step), 1)}


panels = []
for name in names:
    stats = {}
    for ply in ('black', 'gold'):
        sheet = layers(os.path.join(OUT, name, f'ply-{ply}', 'plot.svg'))
        stats[ply] = measures(inked(sheet))
        stats[ply]['widths_mm'] = {pen: WIDTHS.get(pen, declared) for pen, declared, _ in sheet}
        stats[ply]['paths'] = {pen: len(lines) for pen, _, lines in sheet}
        if ply == 'gold':
            stats[ply]['micron_spacing'] = spacing([l for pen, _, lines in sheet if pen == 'black' for l in lines])
    with open(os.path.join(OUT, name, 'assembled.json')) as fh:
        built = json.load(fh)
    rings = [Polygon(r) for r in built['windows']]
    stats['plot_layers'] = {p['ply']: p['plotLayers'] for p in built['plies']}
    sides = [min(r.bounds[2] - r.bounds[0], r.bounds[3] - r.bounds[1]) for r in rings]
    bridge = min(a.distance(b) for i, a in enumerate(rings) for b in rings[i + 1:])
    stats['windows'] = {'count': len(rings), 'smallest_mm': round(min(sides), 1), 'least_bridge_mm': round(bridge, 1)}
    flags = [f'{ply} worst window {stats[ply]["worst_10mm_sliding"]:.0%}' for ply in ('black', 'gold') if stats[ply]['worst_10mm_sliding'] > LIMIT]
    print(name, json.dumps(stats), 'OVER 45%: ' + ', '.join(flags) if flags else 'ok')
    panels.append((name, Image.open(os.path.join(OUT, name, 'assembled.png')).convert('RGB'), Image.open(os.path.join(OUT, name, 'ply-gold.png')).convert('RGB'), stats))

wide = 760
tall = round(wide * panels[0][1].height / panels[0][1].width)
sheet = Image.new('RGB', (len(panels) * wide + (len(panels) + 1) * 24, 2 * tall + 24 * 2 + 110), '#8a8a8a')
draw = ImageDraw.Draw(sheet)
for i, (name, front, back, s) in enumerate(panels):
    x = 24 + i * (wide + 24)
    sheet.paste(front.resize((wide, tall), Image.LANCZOS), (x, 24))
    sheet.paste(back.resize((wide, tall), Image.LANCZOS), (x, 48 + tall))
    for row, (ply, label) in enumerate([('black', f'{name}   black sheet'), ('gold', f"gold sheet, Micron at {WIDTHS['black']} mm")]):
        draw.text((x, 2 * tall + 58 + 26 * row), f"{label}: ink {s[ply]['ink']:.0%}, worst 10 mm {s[ply]['worst_10mm_sliding']:.0%} sliding, {s[ply]['worst_10mm_grid']:.0%} on the grid", fill='#141416', font_size=18)
sheet.save(os.path.join(OUT, SHEET))
print('wrote', os.path.join(OUT, SHEET))
