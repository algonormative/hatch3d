"""
What is drawn of the full figure before its texture, read off the registered clay (traces/portal-full.png, after maps.sh):
its outline, its deep shadows and the creases between its bones (polygons, filled in `escape.ts`), and the contours
round each fist, in page millimetres. Also the clay as a finer relief map than reliefmap.py's.

  uv run --quiet --no-project --with pillow --with numpy --with scipy --with scikit-image python -I full-lines.py
"""
import base64
import json
import os

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from skimage import measure

HERE = os.path.dirname(os.path.abspath(__file__))
T = os.path.join(HERE, 'traces')
img = np.asarray(Image.open(os.path.join(T, 'portal-full.png')).convert('RGB')).astype(float) / 255
H, W = img.shape[:2]
MM = (431.8 - 22) / H
X0, Y0 = (279.4 - W * MM) / 2, 11.0
r, g, b = img[..., 0], img[..., 1], img[..., 2]
form = ndi.binary_opening(~ndi.binary_dilation(g - (r + b) / 2 > 0.08, iterations=2), iterations=2)
luma = 0.3 * r + 0.59 * g + 0.11 * b
lo, hi = np.percentile(luma[form], [1, 99])
tone = np.clip((luma - lo) / (hi - lo), 0, 1)

body = form
def masked_blur(a, sigma_mm):
    s = sigma_mm / MM
    return ndi.gaussian_filter(a * body, s) / np.maximum(ndi.gaussian_filter(body.astype(float), s), 1e-3)

soft = masked_blur(tone, 0.45)  # (of the whole clay, torso and all: the arms' tones stay as they were)
# The torso is left out (its sternum and ribs; the spine is drawn, not read off the clay): each arm ends at its shoulder
# blade and collarbone. Points in px of the clay.
TORSO = [(400, 1262), (352, 1240), (318, 1226), (285, 1212), (262, 1206), (246, 1212), (240, 1232), (220, 1262), (200, 1288), (182, 1308), (166, 1362), (140, 1410), (118, 1432),
         (0, 1440), (0, H), (W, H), (W, 1278), (858, 1278), (850, 1290), (832, 1300), (805, 1304), (778, 1300), (756, 1290), (738, 1284), (716, 1283), (698, 1278), (684, 1266), (668, 1262), (640, 1274), (600, 1292), (500, 1300)]
cut = Image.new('1', (W, H), 0)
ImageDraw.Draw(cut).polygon(TORSO, fill=1)
whole = form
form = form & ~np.asarray(cut)
# A shadow: dark outright, or well darker than the bone round it (a crease between two bones).
around = masked_blur(tone, 4.5)
inside = ndi.distance_transform_edt(form) * MM
yy, xx = np.mgrid[0:H, 0:W]
px, py = X0 + (xx + 0.5) * MM, Y0 + (yy + 0.5) * MM
fists = [(8, 24, 88, 92), (188, 72, 270, 150)]  # the fists' boxes (page mm): knuckles, fingers, thumb
hands = np.zeros_like(form)
for x0, y0, x1, y1 in fists:
    hands |= (px > x0) & (px < x1) & (py > y0) & (py < y1)
# (On the fists a fainter crease counts, so every finger closes off from the next.)
fine = masked_blur(tone, 0.3)
dark = form & (inside > 0.9) & ((soft < 0.2) | (around - soft > 0.17) | (hands & (masked_blur(tone, 2.6) - fine > 0.085)))
dark = ndi.binary_opening(ndi.binary_closing(dark, iterations=2), iterations=2)
lab, n = ndi.label(dark)
sizes = ndi.sum(dark, lab, range(1, n + 1)) * MM * MM
dark = np.isin(lab, 1 + np.nonzero(sizes >= 2.0)[0])

page = lambda c: [[round(float(X0 + (x + 0.5) * MM), 2), round(float(Y0 + (y + 0.5) * MM), 2)] for y, x in c]
def contours(field, level, least_mm):
    out = []
    for c in measure.find_contours(np.pad(field, 1, constant_values=0), level):
        c = measure.approximate_polygon(c - 1, 0.35)
        if len(c) > 3 and np.hypot(*np.diff(c, axis=0).T).sum() * MM >= least_mm:
            out.append(page(c))
    return out

shock = []
for k, (x0, y0, x1, y1) in enumerate(fists):
    hand = form & (px > x0) & (px < x1) & (py > y0) & (py < y1)
    d = ndi.distance_transform_edt(~hand) * MM
    d = ndi.gaussian_filter(d, 1.5 / MM)
    cy, cx = ndi.center_of_mass(hand)
    shock.append({'at': [round(X0 + cx * MM, 1), round(Y0 + cy * MM, 1)], 'rings': [{'mm': m, 'lines': [page(measure.approximate_polygon(c, 0.35)) for c in measure.find_contours(d, m) if len(c) > 20]} for m in (4.4, 7.4, 11.4, 16.6)]})
fist_mask = [contours((form & (px > x0) & (px < x1) & (py > y0) & (py < y1)).astype(float), 0.5, 30) for x0, y0, x1, y1 in fists]

with open(os.path.join(T, 'portal-full-lines.json'), 'w') as fh:
    json.dump({'outline': contours(ndi.gaussian_filter(form.astype(float), 1.2), 0.5, 8), 'shadows': contours(ndi.gaussian_filter(dark.astype(float), 1.0), 0.5, 3), 'shock': shock, 'fists': fist_mask}, fh)
CELL = 0.5
nx, ny = int((279.4 - 22) / CELL), int((431.8 - 22) / CELL)
co = np.meshgrid((np.arange(ny) + 0.5) * CELL / MM, (11 + (np.arange(nx) + 0.5) * CELL - X0) / MM, indexing='ij')
t = ndi.map_coordinates(soft, co, order=1); m = ndi.map_coordinates(whole.astype(float), co, order=1) > 0.5
data = np.where(m, 1 + np.round(np.clip(t, 0, 1) * 254), 0).astype(np.uint8)
with open(os.path.join(T, 'portal-full.json'), 'w') as fh:
    json.dump({'w': nx, 'h': ny, 'x0': 11.0, 'y0': 11.0, 'cell': CELL, 'data': base64.b64encode(data.tobytes()).decode()}, fh)
v = Image.new('RGB', (W, H), (224, 177, 58)); a = np.asarray(v).copy(); a[form] = (255, 255, 255); a[dark] = (0, 0, 0); Image.fromarray(a).save(os.path.join(os.environ.get('VIEW', T), 'portal-full-view.png'))
print({'shadow share of form': round(float(dark.sum() / form.sum()), 3), 'shock centres': [s['at'] for s in shock]})
