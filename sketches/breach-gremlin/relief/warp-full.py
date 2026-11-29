"""
The full-figure clay (clay/portal-full-codex.png, made in the guide's frame) with its arms brought clear of the black
sheet's windows: each fist made smaller about its outer edge, the change fading out down the forearm to the elbow.

  uv run --quiet --no-project --with pillow --with numpy --with scipy python -I warp-full.py      (writes clay/portal-full.png)
"""
import os

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

CLAY = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'clay')
src = np.asarray(Image.open(os.path.join(CLAY, 'portal-full-codex.png')).convert('RGB')).astype(float)
H, W = src.shape[:2]
yy, xx = np.mgrid[0:H, 0:W].astype(float)
out = src.copy()
# (columns it has to itself, the fist's top and wrist rows, the elbow's row, the scale, where its outer edge goes from
# and to, and where its top row goes)
ARMS = [
    {'cols': (0, 385), 'top': 50, 'wrist': 430, 'elbow': 900, 'k': 0.80, 'from': 11, 'to': 37, 'topTo': 50},
    {'cols': (640, W), 'top': 218, 'wrist': 650, 'elbow': 1050, 'k': 0.72, 'from': 1012, 'to': 994, 'topTo': 246},
]
GREEN = np.array([0.0, 255.0, 0.0])
for a in ARMS:
    top, wrist, k = a['topTo'], a['topTo'] + a['k'] * (a['wrist'] - a['top']), a['k']
    sy = np.where(yy < wrist, a['top'] + (yy - top) / k, a['wrist'] + (yy - wrist) * (a['elbow'] - a['wrist']) / (a['elbow'] - wrist))
    t = np.clip((yy - wrist) / (a['elbow'] - wrist), 0, 1)
    t = t * t * (3 - 2 * t)
    scale, to = k + (1 - k) * t, a['to'] + (a['from'] - a['to']) * t
    sx = a['from'] + (xx - to) / scale
    c0, c1 = a['cols']
    if c1 == W:  # the skull's side of the right arm, above its own rows: the fist overhangs the column limit
        c0 = 590
    here = (xx >= c0) & (xx < c1) & (yy < a['elbow'])
    ok = (sx >= c0) & (sx < c1) & (sy >= 0)
    skull = (xx > 250) & (xx < 640) & (yy > 780)
    for c in range(3):
        v = ndi.map_coordinates(src[..., c], [sy, sx], order=1, mode='nearest')
        out[..., c] = np.where(here & ~skull, np.where(ok, v, GREEN[c]), out[..., c])
Image.fromarray(out.round().astype(np.uint8)).save(os.path.join(CLAY, 'portal-full.png'))
