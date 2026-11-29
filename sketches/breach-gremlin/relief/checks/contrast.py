"""Gremlin vs background ink on the black ply: gel ink share inside the goblin silhouette (less the cut windows) and outside it, within the trim."""
import base64
import os
K14 = 355.6 / 431.8; DX14 = (279.4 / K14 - 279.4) / 2
ON14 = os.environ.get('SHEET') == '11x14'
import json
import re
import sys

import numpy as np
from PIL import Image, ImageDraw

svg_path, map_path = sys.argv[1], sys.argv[2]
PX, W, H, TRIM = 10, 279.4, (355.6 if ON14 else 431.8), 11.0
WIDTHS = {"1-silver": 0.42, "2-gold": 0.39}
with open(svg_path) as f:
    svg = f.read()
parts = re.split(r'(<g[^>]*inkscape:label="[^"]+"[^>]*>)', svg)
layers = {re.search(r'label="([^"]+)"', parts[i]).group(1): parts[i + 1] for i in range(1, len(parts), 2)}


def subpaths(body):
    for dd in re.findall(r'd="([^"]+)"', body):
        for sub in re.split(r"(?=M)", dd):
            pts = [(float(x) * PX, float(y) * PX) for x, y in re.findall(r"(-?[\d.]+),(-?[\d.]+)", sub)]
            if len(pts) >= 2:
                yield pts


size = (int(W * PX), int(H * PX))
ink = Image.new("L", size, 0)
d = ImageDraw.Draw(ink)
for name, w in WIDTHS.items():
    for pts in subpaths(layers.get(name, "")):
        d.line(pts, fill=255, width=max(1, round(w * PX)), joint="curve")
cut = Image.new("L", size, 0)
dc = ImageDraw.Draw(cut)
for pts in subpaths(layers.get("3-cut", "")):
    if len(pts) >= 3:
        dc.polygon(pts, fill=255)
with open(map_path) as f:
    m = json.load(f)
if ON14:
    m['x0'] = (m['x0'] + DX14) * K14; m['y0'] = m['y0'] * K14; m['cell'] = m['cell'] * K14
raw = np.frombuffer(base64.b64decode(m["data"]), dtype=np.uint8).reshape(m["h"], m["w"])
body = Image.fromarray(((raw > 0) * 255).astype(np.uint8)).resize((round(m["w"] * m["cell"] * PX), round(m["h"] * m["cell"] * PX)), Image.NEAREST)
mask = Image.new("L", size, 0)
mask.paste(body, (round(m["x0"] * PX), round(m["y0"] * PX)))
a = np.asarray(ink) > 127
g = np.asarray(mask) > 127
c = np.asarray(cut) > 127
t = int(TRIM * PX)
trim = np.zeros_like(a)
trim[t:-t, t:-t] = True
inside = g & ~c & trim
outside = ~g & ~c & trim
gi, bo = a[inside].mean(), a[outside].mean()
print(f"{svg_path.split('relief/')[-1]} gremlin={gi*100:.1f}% background={bo*100:.1f}% ratio={gi/bo:.2f}")
