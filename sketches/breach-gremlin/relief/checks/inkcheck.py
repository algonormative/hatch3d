"""Independent ink check: rasterize a plot.svg layer's paths at a given pen width, report mean and worst sliding 10 mm window."""
import re
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

path, label, width = sys.argv[1], sys.argv[2], float(sys.argv[3])
PX = 10  # px per mm
W, H = 279.4, (355.6 if os.environ.get('SHEET') == '11x14' else 431.8)
TRIM = 11.0
with open(path) as f:
    svg = f.read()
parts = re.split(r'(<g[^>]*inkscape:label="[^"]+"[^>]*>)', svg)
body = ""
for i in range(1, len(parts), 2):
    if re.search(r'label="([^"]+)"', parts[i]).group(1) == label:
        body = parts[i + 1]  # runs to the next layer; nested part groups included
img = Image.new("L", (int(W * PX), int(H * PX)), 0)
d = ImageDraw.Draw(img)
lw = max(1, round(width * PX))
n = 0
for dd in re.findall(r'd="([^"]+)"', body):
    for sub in re.split(r"(?=M)", dd):
        pts = [(float(x) * PX, float(y) * PX) for x, y in re.findall(r"(-?[\d.]+),(-?[\d.]+)", sub)]
        if len(pts) >= 2:
            d.line(pts, fill=255, width=lw, joint="curve")
            n += 1
a = (np.asarray(img) > 127).astype(np.float64)
t = int(TRIM * PX)
a = a[t:-t, t:-t]
k = 10 * PX
c = np.pad(a.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
s = (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)
sub = s[::20, ::20]
j, i = np.unravel_index(sub.argmax(), sub.shape)
print(f"{path.split('relief/')[-1]} {label}@{width}mm subpaths={n} mean={a.mean()*100:.1f}% worst_sliding={sub.max()*100:.1f}% at=({(i*20+k/2)/PX+TRIM:.0f},{(j*20+k/2)/PX+TRIM:.0f})mm")
