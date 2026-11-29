"""
Registration images for the clay renders, in the frame `reliefmap.py` reads (the image fills the trim's height, centred;
1024 x 1536): the idol's assembled render cropped to that frame, and a flat guide of its silhouette, windows and tusks.

  uv run --quiet --no-project --with pillow --with numpy --with scipy python -I guide.py <out-dir>

Also writes traces/silhouette.json: the masks' boxes in page millimetres, which `fit.py` registers a render against.
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
out = sys.argv[1]
PAGE = (279.4, 431.8); TRIM = 11.0
W, H = 1024, 1536
MM = (PAGE[1] - 2 * TRIM) / H
X0 = (PAGE[0] - W * MM) / 2
to_px = lambda p: ((p[0] - X0) / MM, (p[1] - TRIM) / MM)
with open(os.path.join(ROOT, 'sketches/breach-gremlin/idol/traces/idol.json')) as fh:
    idol = json.load(fh)

# The assembled idol, in the frame.
png = Image.open(os.path.join(ROOT, 'sketch-output/breach-gremlin/idol/assembled.png')).convert('RGB')
s = png.width / PAGE[0]
png.crop((round(X0 * s), round(TRIM * s), round((X0 + W * MM) * s), round((TRIM + H * MM) * s))).resize((W, H), Image.LANCZOS).save(os.path.join(out, 'guide-idol.png'))

# The silhouette: every figure line (not the floor dashes or the moss), drawn fat and closed.
mask = Image.new('L', (W, H), 0)
d = ImageDraw.Draw(mask)
for key in ('silverFace', 'silverBody', 'silverPlinth', 'gold', 'teeth'):
    for line in idol[key]:
        d.line([to_px(p) for p in line], fill=255, width=5)
for ring in idol['windows']:
    d.polygon([to_px(p) for p in ring], fill=255)
m = ndi.binary_fill_holes(ndi.binary_closing(np.asarray(mask) > 0, iterations=9))
m = ndi.binary_opening(m, iterations=3)
lab, n = ndi.label(m)
sizes = ndi.sum(m, lab, range(1, n + 1))
body = lab == (1 + int(np.argmax(sizes)))
guide = Image.new('RGB', (W, H), '#101012')
g = np.asarray(guide).copy()
g[m] = (96, 96, 104)
g[body] = (150, 150, 158)
guide = Image.fromarray(g)
d = ImageDraw.Draw(guide)
rings = idol['windows']
d.polygon([to_px(p) for p in rings[0]], fill='#e0b13a')            # the tongue
for ring in rings[1:3]: d.polygon([to_px(p) for p in ring], fill='#ffffff')   # the eyes
for line in idol['teeth']:
    d.line([to_px(p) for p in line], fill='#ff5a2a', width=3)
guide.save(os.path.join(out, 'guide-shapes.png'))

box = lambda a: [round(float(v), 2) for v in (X0 + a[1].min() * MM, TRIM + a[0].min() * MM, X0 + (a[1].max() + 1) * MM, TRIM + (a[0].max() + 1) * MM)]
ring_box = lambda r: [round(min(p[0] for p in r), 2), round(min(p[1] for p in r), 2), round(max(p[0] for p in r), 2), round(max(p[1] for p in r), 2)]
ys, xs = np.nonzero(body)
info = {'frame': {'w': W, 'h': H, 'mm': MM, 'x0': X0, 'y0': TRIM}, 'figure': box((ys, xs)), 'tongue': ring_box(rings[0]), 'eyes': [ring_box(r) for r in rings[1:3]]}
with open(os.path.join(HERE, 'traces', 'silhouette.json'), 'w') as fh:
    json.dump(info, fh, indent=1)
Image.fromarray((body * 255).astype(np.uint8)).save(os.path.join(HERE, 'traces', 'silhouette.png'))
px = lambda b: [round(v) for v in (*to_px(b[:2]), *to_px(b[2:]))]
print(json.dumps({k: (px(v) if k != 'eyes' else [px(e) for e in v]) for k, v in info.items() if k != 'frame'}))
print('teeth px', [[round(v) for v in to_px(l[0])] for l in idol['teeth'][:8]])
