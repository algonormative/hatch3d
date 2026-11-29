"""
Put a clay render on the sheet, as reliefmap.py reads it: 1024 x 1536, the image filling the trim's height, the clay on
flat #00ff00. How is set per render in clay/fit.json.

  uv run --quiet --no-project --with pillow --with numpy --with scipy python -I fit.py <name> out.png      (reads clay/<name>.png)

A render marked "registered" there (made with the guide images attached, already in their frame) is only resized and
its green keyed. The others (text-only renders: square, unregistered) are warped onto the idol:
  outline    row by row, its outline onto the idol's silhouette (the crown's columns left off), the centre line kept
  window     row by row onto the tongue window
  landmarks  one scale across, rows matched; kept inside the idol's silhouette
  box        scaled whole into a box of the frame, centred, its top on the box's
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
kind, out = sys.argv[1], sys.argv[2]
W, H, MID = 1024, 1536, 512
with open(os.path.join(HERE, 'traces', 'silhouette.json')) as fh:
    FR = json.load(fh)['frame']
with open(os.path.join(HERE, 'clay', 'fit.json')) as fh:
    CFG = json.load(fh)[kind]
to_px = lambda p: ((p[0] - FR['x0']) / FR['mm'], (p[1] - FR['y0']) / FR['mm'])

src = Image.open(os.path.join(HERE, 'clay', kind + '.png')).convert('RGB')
if CFG.get('registered'):
    src = src.resize((W, H), Image.LANCZOS)
img = np.asarray(src).astype(float) / 255
h0, w0 = img.shape[:2]
r, g, b = img[..., 0], img[..., 1], img[..., 2]
ground = g - (r + b) / 2 > 0.08
form = ndi.binary_opening(~ndi.binary_dilation(ground, iterations=1), iterations=2)
lab, n = ndi.label(form)
form = lab == 1 + int(np.argmax(ndi.sum(form, lab, range(1, n + 1))))

def save(res, keep):
    res = res.copy()
    res[~keep] = (0, 1, 0)
    Image.fromarray((res * 255).round().astype(np.uint8)).save(out)
    print(kind, {'form': round(float(keep.mean()), 3)})

if CFG.get('registered'):
    save(img, form)
    sys.exit(0)

mode = CFG['mode']
# The idol's silhouette without the crown's columns, and the tongue window.
body = np.asarray(Image.open(os.path.join(HERE, 'traces', 'silhouette.png'))) > 0
body[:296] = False
body[:334, 350:679] = False
with open(os.path.join(HERE, '..', 'idol', 'traces', 'idol.json')) as fh:
    ring = json.load(fh)['windows'][0]
m = Image.new('1', (W, H), 0)
ImageDraw.Draw(m).polygon([to_px(p) for p in ring], fill=1)
window = np.asarray(m).astype(bool)
target = window if mode == 'window' else body

def extents(mask):
    """Each row's leftmost and rightmost pixel, smoothed down the rows; rows off the form take their neighbours'."""
    rows = np.nonzero(mask.any(1))[0]
    left = np.array([np.argmax(mask[y]) for y in rows], float)
    right = np.array([mask.shape[1] - 1 - np.argmax(mask[y, ::-1]) for y in rows], float)
    ys = np.arange(mask.shape[0])
    return rows[0], rows[-1], ndi.gaussian_filter1d(np.interp(ys, rows, left), 3), ndi.gaussian_filter1d(np.interp(ys, rows, right), 3)

s_top, s_bot, s_l, s_r = extents(form)
yy, xx = np.mgrid[0:H, 0:W].astype(float)
if mode == 'box':
    x0, y0, x1, y1 = CFG['box']
    cols = np.nonzero(form.any(0))[0]
    k = min((x1 - x0) / (cols[-1] - cols[0] + 1), (y1 - y0) / (s_bot - s_top + 1))
    sx = (cols[0] + cols[-1]) / 2 + (xx - (x0 + x1) / 2) / k
    sy = s_top + (yy - y0) / k
    keep_in = np.ones((H, W), bool)
else:
    t_top, t_bot, t_l, t_r = extents(target)
    pairs = [(s * h0, d) for s, d in CFG['rows']]
    if mode == 'window':
        pairs = [(s_top, t_top)] + pairs + [(s_bot, t_bot)]
    dst_y, src_y = [p[1] for p in pairs], [p[0] for p in pairs]
    slope = lambda a, b_: (src_y[b_] - src_y[a]) / (dst_y[b_] - dst_y[a])
    sy = np.interp(yy, dst_y, src_y)
    sy = np.where(yy < dst_y[0], src_y[0] + (yy - dst_y[0]) * slope(0, 1), sy)
    sy = np.where(yy > dst_y[-1], src_y[-1] + (yy - dst_y[-1]) * slope(-2, -1), sy)
    row = np.clip(np.round(sy).astype(int), 0, h0 - 1)
    if mode == 'landmarks':
        sx = w0 / 2 + (xx - MID) / CFG['across'] * (w0 / 1024)
        keep_in = ndi.binary_dilation(body, iterations=6)
    else:
        tl, tr = t_l[:, None], t_r[:, None]
        sl, sr = s_l[row], s_r[row]
        if mode == 'outline':
            # Left half onto left half, right onto right: the face stays on the centre line whatever the tongue's end does.
            mid = w0 / 2
            sx = np.where(xx < MID, sl + (xx - tl) * (mid - sl) / np.maximum(MID - tl, 1), mid + (xx - MID) * (sr - mid) / np.maximum(tr - MID, 1))
        else:
            sx = sl + (xx - tl) * (sr - sl) / np.maximum(tr - tl, 1)
        keep_in = target
coords = [sy, sx]
got = ndi.map_coordinates(form.astype(float), coords, order=1, mode='constant') > 0.5
res = np.zeros((H, W, 3))
for c in range(3):
    res[..., c] = ndi.map_coordinates(img[..., c], coords, order=1, mode='nearest')
save(res, got & keep_in)
