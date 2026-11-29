import type { ReliefMap } from '../../breach-triptych/ka-trace/behind.ts';

/**
 * A skull facing the viewer, as a relief map (`ka-trace/reliefmap.py`'s kind: brightness on a grid of page millimetres,
 * 0 off the form) made in code rather than traced from a clay render: a height field (a cranium over a narrower face,
 * cheekbones, two big sockets, a nasal cavity, a row of teeth, a neck and a hint of collarbones) lit from the upper
 * left, and darkened in its cavities so the sockets and the nose are the darkest things on it. For `reliefLines`.
 */
export function frontalSkull(cx: number, cy: number, width: number, cell = 0.4): ReliefMap {
  const R = width / 2, x0 = cx - R * 1.55, y0 = cy - R * 1.45, w = Math.ceil(R * 3.1 / cell), h = Math.ceil(R * 3.7 / cell);
  const dome = (u: number, v: number, a: number, b: number) => Math.sqrt(Math.max(0, 1 - (u / a) ** 2 - (v / b) ** 2));
  const bump = (u: number, v: number, a: number, b: number) => Math.exp(-(((u / a) ** 2 + (v / b) ** 2) ** 2));
  const capsule = (u: number, v: number, ax: number, ay: number, bx: number, by: number, r: number) => {
    const t = Math.min(1, Math.max(0, ((u - ax) * (bx - ax) + (v - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2))), d = Math.hypot(u - ax - t * (bx - ax), v - ay - t * (by - ay));
    return Math.sqrt(Math.max(0, 1 - (d / r) ** 2));
  };
  /** Height (in half-widths) and how deep in a cavity (0 to 1) at a point, in half-widths from the skull's middle. */
  const at = (u: number, v: number): { z: number; cavity: number } => {
    const side = Math.abs(u);
    let z = Math.max(dome(u, v + 0.25, 1, 1.05), 0.82 * dome(u, v - 0.72, 0.66, 0.78));
    if (z > 0) {
      z += 0.14 * bump(side - 0.74, v - 0.34, 0.26, 0.2) + 0.1 * bump(u, v + 0.3, 0.9, 0.16);
      // Teeth: a row of rounded ridges under the nose, a dark line between each and along their lower edge.
      if (side < 0.44 && v > 0.9 && v < 1.16) z += 0.07 * Math.abs(Math.sin(Math.PI * (u + 0.44) / 0.147));
    }
    const sockets = bump(side - 0.42, v - 0.04 - 0.06 * (side - 0.42), 0.31, 0.27), nose = bump(u, v - 0.5, 0.15, 0.2) * (v > 0.34 ? 1 : 0.6);
    const mouth = side < 0.47 && z > 0 ? Math.max(Math.exp(-(((v - 1.17) / 0.035) ** 2)), v > 0.9 && v < 1.17 ? 0.8 * Math.exp(-((Math.sin(Math.PI * (u + 0.44) / 0.147) / 0.22) ** 2)) : 0) : 0;
    let cavity = Math.min(1, sockets + nose + mouth);
    z -= 0.5 * sockets + 0.35 * nose;
    // The neck, and a hint of collarbones.
    if (z <= 0.02) {
      const neck = 0.5 * capsule(u, v, 0, 1.3, 0, 2.05, 0.17) * (0.8 + 0.2 * Math.cos(Math.PI * v / 0.11));
      const collar = 0.42 * capsule(side, v, 0.12, 2.02, 1.3, 1.82, 0.1);
      z = Math.max(neck, collar); cavity = 0;
    }
    return { z, cavity };
  };
  const light = [-0.5, -0.62, 0.6], ll = Math.hypot(...light), out: string[] = [], e = cell / R;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = (x0 + (i + 0.5) * cell - cx) / R, v = (y0 + (j + 0.5) * cell - cy) / R, here = at(u, v);
    if (here.z <= 0.02) { out.push('\0'); continue; }
    const zx = (at(u + e, v).z - at(u - e, v).z) / (2 * e), zy = (at(u, v + e).z - at(u, v - e).z) / (2 * e), n = Math.hypot(zx, zy, 1);
    const shade = Math.max(0, (-zx * light[0] - zy * light[1] + light[2]) / (n * ll));
    const tone = Math.min(1, (0.2 + 0.85 * shade) * (1 - 0.9 * here.cavity));
    out.push(String.fromCharCode(1 + Math.round(tone * 254)));
  }
  return { w, h, x0, y0, cell, data: btoa(out.join('')) };
}

interface Pt { x: number; y: number }
/**
 * The skull's cavities drawn outright, where `frontalSkull` puts them: each socket and the nose an outline filled with
 * rows of hatching `pitch` apart (the sockets' rows lean in toward the nose), the teeth as ticks over a mouth line; and
 * `cavity`, whether a point lies in a socket or the nose (plate lines keep out, so nothing is inked twice).
 */
export function skullMarks(cx: number, cy: number, width: number, pitch: number): { marks: Pt[][]; cavity: (q: Pt) => boolean } {
  const R = width / 2, marks: Pt[][] = [];
  const holes = [
    { x: cx - 0.42 * R, y: cy + 0.04 * R, a: 0.27 * R, b: 0.23 * R, lean: 0.45 },
    { x: cx + 0.42 * R, y: cy + 0.04 * R, a: 0.27 * R, b: 0.23 * R, lean: -0.45 },
    { x: cx, y: cy + 0.5 * R, a: 0.12 * R, b: 0.18 * R, lean: Math.PI / 2 },
  ];
  for (const hole of holes) {
    const ring: Pt[] = [];
    for (let i = 0; i <= 28; i++) { const t = i / 28 * 2 * Math.PI; ring.push({ x: hole.x + hole.a * Math.cos(t), y: hole.y + hole.b * Math.sin(t) }); }
    marks.push(ring);
    // Rows across it in a frame turned by `lean`, each clipped to the ellipse a pitch inside the outline.
    const c = Math.cos(hole.lean), s = Math.sin(hole.lean), reach = Math.max(hole.a, hole.b);
    let flip = false;
    for (let v = -reach + pitch * 0.6; v < reach; v += pitch) {
      const run: Pt[] = [];
      for (let u = -reach; u <= reach; u += 0.3) {
        const dx = u * c - v * s, dy = u * s + v * c;
        if ((dx / (hole.a - pitch * 0.9)) ** 2 + (dy / (hole.b - pitch * 0.9)) ** 2 <= 1) run.push({ x: hole.x + dx, y: hole.y + dy });
      }
      if (run.length >= 2) { const line = [run[0], run[run.length - 1]]; marks.push(flip ? line.reverse() : line); flip = !flip; }
    }
  }
  // Teeth: the line of the mouth, and a tick between each two.
  const mouth: Pt[] = [];
  for (let u = -0.44; u <= 0.4401; u += 0.04) mouth.push({ x: cx + u * R, y: cy + (1.17 - 0.05 * (u / 0.44) ** 2) * R });
  marks.push(mouth);
  for (let i = 0; i <= 6; i++) { const u = -0.44 + i * 0.1467; marks.push([{ x: cx + u * R, y: cy + 0.96 * R }, { x: cx + u * R, y: cy + (1.15 - 0.05 * (u / 0.44) ** 2) * R }]); }
  const cavity = (q: Pt) => holes.some(hole => ((q.x - hole.x) / (hole.a + 0.05 * R)) ** 2 + ((q.y - hole.y) / (hole.b + 0.05 * R)) ** 2 <= 1);
  return { marks, cavity };
}

/**
 * The teeth of the clay skull (`clay/portal-skull.png`), drawn by hand rather than read from its shadows, which at
 * this size give only a dark gap: a gum line above, a gum line below, the bite between them stepping a little from
 * tooth to tooth, and the divisions of each row, no two quite evenly spaced or quite upright. In the clay's own
 * millimetres (the sheet `traces/portal-skull.json` is on); `within` is the patch they take, kept clear of all else.
 */
export function clayTeeth(rng: () => number): { lines: number[][][]; within: (x: number, y: number) => boolean } {
  const MID = 140, gumUp = (x: number) => 230.5 + 0.0035 * (x - MID) ** 2, bite = (x: number) => 248.5 - 0.004 * (x - MID) ** 2, gumDown = (x: number) => 262.5 - 0.0045 * (x - MID) ** 2;
  const arc = (f: (x: number) => number, x0: number, x1: number) => Array.from({ length: 25 }, (_, i) => { const x = x0 + (x1 - x0) * i / 24; return [x, f(x)]; });
  const upper = [105.5, 109.5, 115, 122, 130, 140, 150, 158, 165, 170.5, 174.5].map((x, i, all) => (i === 0 || i === all.length - 1 ? x : x + 1.4 * (rng() - 0.5)));
  const lower = [111.5, 115, 121.5, 128.5, 136, 143.5, 151, 158.5, 165, 168.5].map((x, i, all) => (i === 0 || i === all.length - 1 ? x : x + 1.4 * (rng() - 0.5)));
  const lines: number[][][] = [arc(gumUp, upper[0], upper[upper.length - 1]), arc(gumDown, lower[0], lower[lower.length - 1])];
  // The bite: each upper tooth's own lower edge, a little higher or lower than its neighbours'.
  const edge: number[][] = [];
  for (let i = 0; i + 1 < upper.length; i++) { const y = bite((upper[i] + upper[i + 1]) / 2) + 1.6 * (rng() - 0.5); edge.push([upper[i], y], [upper[i + 1], y]); }
  lines.push(edge);
  for (let i = 1; i + 1 < upper.length; i++) { const lean = 1.2 * (rng() - 0.5); lines.push([[upper[i] + lean, gumUp(upper[i]) + 2.2 + 2 * rng()], [upper[i], bite(upper[i]) - 0.6]]); }
  for (let i = 1; i + 1 < lower.length; i++) { const lean = 1.2 * (rng() - 0.5); lines.push([[lower[i], bite(lower[i]) + 3.4], [lower[i] + lean, gumDown(lower[i]) - 1.6 - 1.6 * rng()]]); }
  return { lines, within: (x, y) => x > 102.5 && x < 177.5 && y > gumUp(x) - 3 && y < gumDown(x) + 3 };
}

/**
 * The teeth of the howling skull (`clay/portal-howl.png`), each its own closed shape: along each row's gum line (points
 * fitted by eye to the clay, in its own millimetres) `count` teeth stand side by side, `height` tall toward `mouth`,
 * round-crowned, the ones at a row's ends smaller, no two quite alike.
 */
export function howlTeeth(rows: { gum: number[][]; count: number; height: number }[], mouth: [number, number], rng: () => number): number[][][] {
  const out: number[][][] = [];
  for (const row of rows) {
    // The gum line, finely sampled, with its length so far at each point.
    const line: number[][] = [];
    for (let i = 0; i + 1 < row.gum.length; i++) for (let k = 0; k < 24; k++) line.push([row.gum[i][0] + (row.gum[i + 1][0] - row.gum[i][0]) * k / 24, row.gum[i][1] + (row.gum[i + 1][1] - row.gum[i][1]) * k / 24]);
    line.push(row.gum[row.gum.length - 1]);
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = at[at.length - 1], n = Math.max(1, Math.round(row.count));
    const along = (s: number) => { let i = 1; while (i < line.length - 1 && at[i] < s) i++; const t = (s - at[i - 1]) / Math.max(1e-9, at[i] - at[i - 1]); return { p: [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t], d: [(line[i][0] - line[i - 1][0]) / Math.max(1e-9, at[i] - at[i - 1]), (line[i][1] - line[i - 1][1]) / Math.max(1e-9, at[i] - at[i - 1])] }; };
    for (let i = 0; i < n; i++) {
      const s0 = (i + 0.06) * total / n, s1 = (i + 0.94) * total / n, mid = along((s0 + s1) / 2);
      // The side the mouth is on.
      let nx = -mid.d[1], ny = mid.d[0];
      if (nx * (mouth[0] - mid.p[0]) + ny * (mouth[1] - mid.p[1]) < 0) { nx = -nx; ny = -ny; }
      const end = Math.min(i, n - 1 - i), h = row.height * (end === 0 ? 0.7 : end === 1 ? 0.88 : 1) * (0.9 + 0.2 * rng()), lean = 0.12 * (rng() - 0.5) * (s1 - s0), ring: number[][] = [];
      for (let k = 0; k <= 4; k++) ring.push(along(s0 + (s1 - s0) * k / 4).p);
      for (let k = 0; k <= 10; k++) { const t = k / 10, b = along(s1 + (s0 - s1) * t).p, rise = h * (0.6 + 0.4 * Math.sin(Math.PI * t) ** 0.6), pull = 0.12 * (s1 - s0) * Math.cos(Math.PI * t); ring.push([b[0] + nx * rise - mid.d[0] * (pull - lean * Math.sin(Math.PI * t)), b[1] + ny * rise - mid.d[1] * (pull - lean * Math.sin(Math.PI * t))]); }
      ring.push(ring[0]);
      out.push(ring);
    }
  }
  return out;
}

/**
 * The howling skeleton's vertebrae (`clay/portal-howl.png`), each a clean shape rather than a tracing: along each
 * `path` (points in the clay's own millimetres, which run on past its frame) `count` bones in a row, each a rounded body
 * `width` across with a spinous process `process` long on the side away from `away`, the last `shrink` smaller than the first, and a short stroke across each gap
 * between neighbours, the dark between them. `within` is the strip they take, kept clear of the tracing.
 */
export function howlSpine(rows: { path: number[][]; count: number; width: number; process: number; shrink: number }[], away: [number, number], rng: () => number): { shapes: number[][][]; gaps: number[][][]; within: (x: number, y: number) => boolean } {
  const shapes: number[][][] = [], gaps: number[][][] = [], strips: { line: number[][]; reach: number }[] = [];
  for (const row of rows) {
    const line: number[][] = [], pt = (i: number) => row.path[Math.min(row.path.length - 1, Math.max(0, i))];
    for (let i = 0; i + 1 < row.path.length; i++) for (let k = i ? 1 : 0; k <= 24; k++) {
      const t = k / 24, [a, b, c, d] = [pt(i - 1), pt(i), pt(i + 1), pt(i + 2)], f = (j: number) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      line.push([f(0), f(1)]);
    }
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = at[at.length - 1], n = Math.max(1, Math.round(row.count)), each = total / n;
    const along = (s: number) => { let i = 1; while (i < line.length - 1 && at[i] < s) i++; const l = Math.max(1e-9, at[i] - at[i - 1]), t = (s - at[i - 1]) / l; return { p: [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t], d: [(line[i][0] - line[i - 1][0]) / l, (line[i][1] - line[i - 1][1]) / l] }; };
    strips.push({ line, reach: row.width / 2 + row.process + 1 });
    for (let i = 0; i < n; i++) {
      const c = along((i + 0.5) * each), [tx, ty] = c.d;
      let nx = -ty, ny = tx;
      if (nx * (away[0] - c.p[0]) + ny * (away[1] - c.p[1]) > 0) { nx = -nx; ny = -ny; }
      // Smaller toward the row's far end; no two quite alike.
      const size = (1 - row.shrink * i / n) * (0.92 + 0.16 * rng()), half = each * 0.3 * Math.min(1, 0.55 + size), w = row.width / 2 * size, p = row.process * size, at_ = (u: number, v: number) => [c.p[0] + tx * u + nx * v, c.p[1] + ty * u + ny * v];
      // The body, round-cornered, and the process off its side, leaning back.
      const ring = [at_(-half, -w * 0.7), at_(-half * 0.7, -w), at_(half * 0.7, -w), at_(half, -w * 0.7), at_(half, w * 0.6), at_(half * 0.55, w), at_(half * 0.2 + 0.25 * p, w + p), at_(-half * 0.15 + 0.1 * p, w + 0.55 * p), at_(-half * 0.6, w), at_(-half, w * 0.6)];
      shapes.push([...ring, ring[0]]);
      if (i + 1 < n) { const g = along((i + 1) * each), gx = -g.d[1], gy = g.d[0]; for (const off of [0]) gaps.push([[g.p[0] + g.d[0] * each * off * 0.5 - gx * w * 0.55, g.p[1] + g.d[1] * each * off * 0.5 - gy * w * 0.55], [g.p[0] + g.d[0] * each * off * 0.5 + gx * w * 0.55, g.p[1] + g.d[1] * each * off * 0.5 + gy * w * 0.55]]); }
    }
  }
  const within = (x: number, y: number) => strips.some(s => s.line.some((q, i) => i % 6 === 0 && Math.hypot(q[0] - x, q[1] - y) < s.reach));
  return { shapes, gaps, within };
}

/** Long bones (ribs, a collarbone) as clean shapes: each a bar `width` across round a smooth path, a little thicker at its ends, closed. Points in the clay's own millimetres. */
export function howlBars(rows: { path: number[][]; width: number }[]): number[][][] {
  return rows.map(row => {
    const line: number[][] = [], at = (i: number) => row.path[Math.min(row.path.length - 1, Math.max(0, i))];
    for (let i = 0; i + 1 < row.path.length; i++) for (let k = i ? 1 : 0; k <= 12; k++) {
      const t = k / 12, [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)], f = (j: number) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      line.push([f(0), f(1)]);
    }
    const side = (sign: number) => line.map((q, i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = i / (line.length - 1), half = row.width / 2 * (1 + 0.35 * Math.abs(2 * t - 1) ** 3); return [q[0] - sign * (b[1] - a[1]) / l * half, q[1] + sign * (b[0] - a[0]) / l * half]; });
    const ring = [...side(1), ...side(-1).reverse()];
    return [...ring, ring[0]];
  });
}
