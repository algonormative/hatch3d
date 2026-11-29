"""
A plot file made quicker to plot, the drawing left as it is: plot.svg in, plot-opt.svg beside it (layers, names and the
order of the parts within a layer kept).

  uv run --quiet --no-project --with numpy --with scipy --with pillow --with shapely python -I optimize.py plot.svg [...]

In each part: strokes wholly buried under other ink go (Micron only; gel is gone over on purpose); ends nearer than JOIN
are joined (under the pen's width, so no gap that shows is closed); points are thinned to TOL; then the strokes are put
in an order, and each run a way, that cuts the travel between them (nearest first, then Or-opt and 2-opt). Gel strokes
gone over twice are split into passes, so one is all down before the next begins. The cut layer is only copied.
"""
import re
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy.spatial import cKDTree
from shapely.geometry import LineString
from shapely.strtree import STRtree

JOIN, TOL, PX = 0.3, 0.02, 20
MICRON = 0.55      # the pen's real width (mm); a stroke is buried if others, drawn at BURY, cover it
BURY, COVERED = 0.45, 0.985

def lines_of(text):
    out = []
    for d in re.findall(r'<path d="([^"]+)"', text):
        for sub in re.split(r'(?=M)', d):
            q = np.array([(float(x), float(y)) for x, y in re.findall(r'(-?[\d.]+),(-?[\d.]+)', sub)])
            if len(q) > 1:
                out.append(q)
    return out

length = lambda q: float(np.hypot(*np.diff(q, axis=0).T).sum())

def stamp(q, width):
    """A stroke's pixels: (x0, y0, mask)."""
    r = width * PX / 2 + 2
    x0, y0 = np.floor(q.min(0) * PX - r).astype(int)
    x1, y1 = np.ceil(q.max(0) * PX + r).astype(int)
    im = Image.new('1', (x1 - x0 + 1, y1 - y0 + 1), 0)
    d = ImageDraw.Draw(im)
    z = [tuple(p) for p in q * PX - (x0, y0)]
    w = max(1, round(width * PX))
    d.line(z, fill=1, width=w, joint='curve')
    for x, y in (z[0], z[-1]):
        d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=1)
    return x0, y0, np.asarray(im)

def unburied(parts, w, h):
    """Strokes wholly covered by the rest, dropped: shortest first, each checked against what is still there."""
    count = np.zeros((int(h * PX) + 60, int(w * PX) + 60), np.uint16)
    flat = [(p, i) for p, ls in enumerate(parts) for i in range(len(ls))]
    thin = {}
    for key in flat:
        x, y, m = stamp(parts[key[0]][key[1]], BURY)
        thin[key] = (x, y, m)
        count[y + 20:y + 20 + m.shape[0], x + 20:x + 20 + m.shape[1]] += m
    gone = set()
    for key in sorted(flat, key=lambda k: length(parts[k[0]][k[1]])):
        x, y, m = thin[key]
        x2, y2, own = stamp(parts[key[0]][key[1]], MICRON)
        others = count[y2 + 20:y2 + 20 + own.shape[0], x2 + 20:x2 + 20 + own.shape[1]].astype(int)
        oy, ox = y - y2, x - x2
        others[oy:oy + m.shape[0], ox:ox + m.shape[1]] -= m
        if (others[own] > 0).mean() >= COVERED:
            gone.add(key)
            count[y + 20:y + 20 + m.shape[0], x + 20:x + 20 + m.shape[1]] -= m
    return [[q for i, q in enumerate(ls) if (p, i) not in gone] for p, ls in enumerate(parts)], len(gone)

def joined(ls):
    """Ends within JOIN of one another joined, nearest pairs first, each end once, no loops closed."""
    n = len(ls)
    if n < 2:
        return ls
    ends = np.array([e for q in ls for e in (q[0], q[-1])])
    pairs = cKDTree(ends).query_pairs(JOIN, output_type='ndarray')
    if not len(pairs):
        return ls
    d = np.hypot(*(ends[pairs[:, 0]] - ends[pairs[:, 1]]).T)
    root, mate = list(range(n)), {}
    def find(a):
        while root[a] != a:
            root[a] = root[root[a]]; a = root[a]
        return a
    for k in np.argsort(d, kind='stable'):
        a, b = map(int, pairs[k])
        if a in mate or b in mate or find(a // 2) == find(b // 2):
            continue
        # (Not a hairpin: turning straight back would go over the same ink.)
        qa, qb = ls[a // 2], ls[b // 2]
        ta = (qa[0] - qa[min(3, len(qa) - 1)]) if a % 2 == 0 else (qa[-1] - qa[max(0, len(qa) - 4)])
        tb = (qb[min(3, len(qb) - 1)] - qb[0]) if b % 2 == 0 else (qb[max(0, len(qb) - 4)] - qb[-1])
        if ta @ tb < -0.5 * np.hypot(*ta) * np.hypot(*tb):
            continue
        mate[a] = b; mate[b] = a; root[find(a // 2)] = find(b // 2)
    out, seen = [], set()
    for start in range(2 * n):
        if start // 2 in seen or start in mate:
            continue
        pieces, e = [], start
        while True:
            i = e // 2
            seen.add(i)
            pieces.append(ls[i] if e % 2 == 0 else ls[i][::-1])
            other = e ^ 1
            if other not in mate:
                break
            e = mate[other]
        out.append(np.vstack(pieces))
    return out

thinned = lambda q: np.array(LineString(q).simplify(TOL).coords)

def ordered(ls, at):
    """The strokes in an order and direction that keeps the pen-up travel short, starting near `at`."""
    n = len(ls)
    if n < 2:
        return ls
    s, e = np.array([q[0] for q in ls]), np.array([q[-1] for q in ls])
    ends = np.empty((2 * n, 2)); ends[0::2] = s; ends[1::2] = e
    tree, used, tour, pos = cKDTree(ends), np.zeros(n, bool), [], np.asarray(at, float)
    for _ in range(n):
        k = 8
        while True:
            _, idx = tree.query(pos, k=min(k, 2 * n))
            free = [int(j) for j in np.atleast_1d(idx) if not used[j // 2]]
            if free or k >= 2 * n:
                break
            k *= 4
        j = free[0]
        used[j // 2] = True; tour.append(j); pos = ends[j ^ 1]
    # tour: the end each stroke is entered by. 2-opt over a window of nearby strokes, and moving single strokes.
    P = lambda j: ends[j]
    hyp = lambda a, b: float(np.hypot(a[0] - b[0], a[1] - b[1]))
    mids = (s + e) / 2
    near = cKDTree(ends).query(ends, k=min(24, 2 * n))[1]
    for sweep in range(12):
        where = np.empty(n, int)
        for i, j in enumerate(tour): where[j // 2] = i
        better = 0.0
        for i in range(n - 1):
            out_i = tour[i] ^ 1
            gap = hyp(P(out_i), P(tour[i + 1]))
            for c in near[out_i]:
                c = int(c)
                dist = hyp(P(out_i), P(c))
                if dist >= gap - 1e-9:
                    break
                m = int(where[c // 2])
                # Reverse i+1..m so the stroke at m (left by c) follows i.
                if m > i + 1 and (tour[m] ^ 1) == c:
                    old = gap + (hyp(P(c), P(tour[m + 1])) if m + 1 < n else 0)
                    new = dist + (hyp(P(tour[i + 1]), P(tour[m + 1])) if m + 1 < n else 0)
                    if new < old - 1e-6:
                        tour[i + 1:m + 1] = [j ^ 1 for j in reversed(tour[i + 1:m + 1])]
                        for x in range(i + 1, m + 1): where[tour[x] // 2] = x
                        better += old - new
                        break
                # Move the stroke at m to between i and i+1, entered by c.
                elif m > i + 1 or m < i:
                    prev, nxt = (tour[m - 1] ^ 1 if m > 0 else None), (tour[m + 1] if m + 1 < n else None)
                    cut = (hyp(P(prev), P(tour[m])) if prev is not None else 0) + (hyp(P(tour[m] ^ 1), P(nxt)) if nxt is not None else 0) - (hyp(P(prev), P(nxt)) if prev is not None and nxt is not None else 0)
                    add = dist + hyp(P(c ^ 1), P(tour[i + 1])) - gap
                    if add < cut - 1e-6:
                        tour.pop(m)
                        tour.insert(i + 1 if m > i else i, c)
                        lo, hi = min(i, m), min(n, max(i, m) + 2)
                        for x in range(max(0, lo - 1), hi): where[tour[x] // 2] = x
                        better += cut - add
                        break
        if better < 5:
            break
    return [ls[j // 2] if j % 2 == 0 else ls[j // 2][::-1] for j in tour]

def passes(ls):
    """Strokes that lie along one already in a pass go to the next pass."""
    out, left = [], list(ls)
    while left and len(out) < 3:
        kept, rest, shapes = [], [], []
        tree = STRtree([LineString(q) for q in left])
        chosen = {}
        for i, q in enumerate(left):
            buf = LineString(q).buffer(0.6)
            over = sum(LineString(left[j]).intersection(buf).length for j in tree.query(buf) if chosen.get(int(j)))
            chosen[i] = over < 0.4 * length(q)
            (kept if chosen[i] else rest).append(q)
        out.append(kept); left = rest
    if left:
        out.append(left)
    return out

def travel(ls):
    return sum(float(np.hypot(*(b[0] - a[-1]))) for a, b in zip(ls, ls[1:]))

if __name__ == '__main__':
    for path in sys.argv[1:]:
        with open(path) as f:
            svg = f.read()
        w, h = map(float, re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg).groups())
        heads = list(re.finditer(r'<g inkscape:groupmode="layer"[^>]*>', svg))
        out = [svg[:heads[0].start()].rstrip('\n')]
        for k, head in enumerate(heads):
            body = svg[head.end():heads[k + 1].start() if k + 1 < len(heads) else svg.rindex('</svg>')]
            label = re.search(r'label="([^"]+)"', head.group(0)).group(1)
            if label.endswith('cut'):
                out.append((head.group(0) + body).rstrip('\n'))
                continue
            chunks = re.split(r'(<g data-part-id="[^"]+">)', body)
            names = chunks[1::2] or ['<g data-part-id="all">']
            parts = [lines_of(c) for c in chunks[2::2]] or [lines_of(body)]
            before = [q for ls in parts for q in ls]
            gone = 0
            micron = label.endswith('black')
            if micron:
                parts, gone = unburied(parts, w, h)
                # (One pen, one colour, nothing wet: the whole layer is ordered as one.)
                names, parts = [names[0]], [[q for ls in parts for q in ls]]
            at, done = (0, 0), []
            for name, ls in zip(names, parts):
                groups = passes(ls) if not micron and 'over' in name else [ls]
                final = []
                for g in groups:
                    g = ordered([thinned(q) for q in joined(g)], at)
                    if g:
                        at = g[-1][-1]
                    final += g
                done.append((name, final))
            after = [q for _, ls in done for q in ls]
            out.append(head.group(0))
            for name, ls in done:
                out += [name, *('<path d="M' + 'L'.join(f'{x:.3f},{y:.3f}' for x, y in q) + '"/>' for q in ls), '</g>']
            out.append('</g>')
            print(f'{path.split("relief/")[-1]} {label}: strokes {len(before)} -> {len(after)} (buried {gone}), drawn {sum(map(length, before))/1000:.1f} -> {sum(map(length, after))/1000:.1f} m, pen-up {travel(before)/1000:.1f} -> {travel(after)/1000:.1f} m, points {sum(map(len, before))} -> {sum(map(len, after))}')
        with open(path.replace('.svg', '-opt.svg'), 'w') as f:
            f.write('\n'.join(out) + '\n</svg>\n')
