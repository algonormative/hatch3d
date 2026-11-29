"""cutcheck.py <assembled.json> [width height]: paper pieces, paper necks and window slits under 1.5 mm (the page 279.4 x 431.8 mm unless given)."""
import json, sys
from shapely.geometry import Polygon, box
from shapely.ops import unary_union
d = json.load(open(sys.argv[1])); W, H = (float(v) for v in (sys.argv[2:4] if len(sys.argv) > 3 else (279.4, 431.8)))
w = [Polygon(r).buffer(0) for r in d['windows']]
page = box(0, 0, W, H); paper = page.difference(unary_union(w))
parts = list(paper.geoms) if paper.geom_type == 'MultiPolygon' else [paper]
neck = paper.difference(paper.buffer(-0.75).buffer(0.75)); slit = unary_union(w).difference(unary_union(w).buffer(-0.75).buffer(0.75))
big = lambda g: [round(p.area, 2) for p in (g.geoms if hasattr(g, 'geoms') else [g]) if p.area > 0.05]
print(sys.argv[1].split('relief/')[-1], 'paper pieces', len(parts), '| necks<1.5mm (mm²)', big(neck)[:6], '| slits<1.5mm (mm²)', big(slit)[:6])
