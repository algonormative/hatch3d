import type { Point } from '../../../src/sketch/types.ts';
import type { ReliefMap } from '../../breach-triptych/ka-trace/behind.ts';
import { densify, insideRing, keepAlong, pathLength, segDist } from '../../kit/page.ts';
import { isoLines } from '../../kit/sculpt.ts';
import { inStrokes, noiseOf, type Form } from './smoke.ts';

/**
 * Hatch shading on the gremlin: zones of the black sheet where the form turns away from the light (one light, upper
 * left), each shaded more densely, in its own way, inside the texture that is already there.
 *
 * A zone's `approach`:
 * - `denser`: the texture's own lines closed up: the plate's elevation lines or hatching, the tone's thinning undone
 *   by `strength` (every fourth line becomes every second, then every line). No new kind of line.
 * - `hatch`: straight parallel lines at `angle` (degrees, 0 across, clockwise on the sheet), `pitchMm` apart, broken into
 *   strokes with the texture's own dash rhythm.
 * - `cross`: that, and a second set at `angle2` (`angle` + 90 if not given), 1.3 times as far apart.
 * - `contour`: lines along the clay's tone (where the light falls off evenly, they hug the form as it turns), at
 *   least `pitchMm` apart.
 * `strength` (0 to 1) is how much of that is drawn: for the line-drawing approaches the share of lines kept, each line
 * stopping at its own point as the zone fades, so the zone's edge is ragged rather than ruled. `feather` (mm) is how wide
 * that fade is, across the region's edge. `mirror` adds the same zone mirrored across the sheet's middle, at
 * `mirrorStrength` (the zone's own if not given: the left side faces the light, so it may be lighter).
 */
export type ShadeApproach = 'denser' | 'hatch' | 'cross' | 'contour';
export interface ShadeZone {
  name: string; region: number[][]; strength: number; approach: ShadeApproach; feather: number;
  angle?: number; angle2?: number; pitchMm?: number; mirror?: boolean; mirrorStrength?: number;
}
/**
 * `mode`: how a zone shades. `darken` (on black paper, darker is fewer lines): the texture under the zone is thinned in
 * proportion to its strength (lines dropped by the plate's own rhythm, and the gaps between strokes grown, never
 * opening a bare gap wider than `darken.bareMm`); where a `hatch` or `cross` zone reaches `clear` the texture gives way
 * to a few strokes at the zone's angle, `darken.hintMm` apart (two such directions for `cross`); a `contour` zone keeps
 * a few lines along the form at that pitch where it is at least `darken.contourAt` strong. Each darkened pocket is then
 * a darker plane with a hint of its hatching in it, never a hole. `light`: zones on the planes that face the light
 * (upper left), where the texture is closed up as a `denser` zone's is (their `approach` is ignored), to win back the
 * ink the shadows give up. `texture`: the zones lay their lines over the texture instead, as described above, and
 * `light` and `darken` are not used.
 *
 * `on`, and `amount`, a multiplier on every zone's strength. `clear`: in a `hatch` or `cross` zone at least this strong
 * (after `amount`), the texture gives way to the zone's own lines, so a deep pocket reads as one plane of hatching;
 * weaker zones, and the fade at a zone's edge, lay their lines over the texture (1 or more: never). `fromTone`: shading added wherever the clay's own tone
 * (0 dark to 1 light) is under `below`, the darker the stronger (`amount` at black), drawn by its own `approach` (for
 * comparing with the zones placed by hand).
 */
export interface ShadeParams {
  on: boolean; amount: number; zones: ShadeZone[]; clear?: number;
  mode?: 'darken' | 'texture';
  darken?: { bareMm: number; hintMm: number; contourAt: number };
  light?: ShadeZone[];
  fromTone?: { on: boolean; below: number; amount: number; approach: ShadeApproach; angle?: number; angle2?: number; pitchMm?: number; feather?: number };
}
/** A zone made ready: its strength at a point (0 to 1), and the box outside which that is 0. */
export interface Shade { name: string; approach: ShadeApproach; angle: number; angle2: number; pitchMm: number; strength: (q: Point) => number; box: { x0: number; x1: number; y0: number; y1: number } }

const smooth = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };

/** The clay's tone at a point (0 dark to 1 light; 1 off the form), read straight from the relief map. */
export function toneOf(map: ReliefMap): (q: Point) => number {
  const text = atob(map.data);
  return q => {
    const i = Math.floor((q.x - map.x0) / map.cell), j = Math.floor((q.y - map.y0) / map.cell);
    if (i < 0 || j < 0 || i >= map.w || j >= map.h) return 1;
    const v = text.charCodeAt(j * map.w + i);
    return v ? v / 255 : 1;
  };
}

/** The zones made ready, mirrored ones doubled, with `fromTone` last (over `bounds`, the form's box); `middle` is the sheet's middle across (mm). */
export function shadesOf(o: ShadeParams | undefined, middle: number, tone: (q: Point) => number, pitch: number, onForm: (q: Point) => boolean, bounds: Shade['box']): Shade[] {
  if (!o?.on) return [];
  const out: Shade[] = [];
  const add = (z: ShadeZone, ring: Point[], strength: number) => {
    const f = Math.max(0.1, z.feather), xs = ring.map(q => q.x), ys = ring.map(q => q.y), s = strength * o.amount;
    const box = { x0: Math.min(...xs) - f, x1: Math.max(...xs) + f, y0: Math.min(...ys) - f, y1: Math.max(...ys) + f };
    // Signed distance in from the region's edge, faded over `feather` across it.
    const at = (q: Point) => {
      if (q.x < box.x0 || q.x > box.x1 || q.y < box.y0 || q.y > box.y1) return 0;
      let d = Infinity;
      for (let i = 0; i < ring.length; i++) d = Math.min(d, segDist(q, ring[i], ring[(i + 1) % ring.length]));
      return s * smooth(((insideRing(ring, q) ? d : -d) + f / 2) / f);
    };
    const angle = z.angle ?? 0;
    out.push({ name: z.name, approach: z.approach, angle, angle2: z.angle2 ?? angle + 90, pitchMm: z.pitchMm ?? pitch, strength: at, box });
  };
  for (const z of o.zones) {
    if (z.region.length < 3 || !(z.strength > 0)) continue;
    const ring = z.region.map(([x, y]) => ({ x, y }));
    add(z, ring, z.strength);
    if (z.mirror) {
      const angle = z.angle === undefined ? undefined : 180 - z.angle, angle2 = z.angle2 === undefined ? undefined : 180 - z.angle2;
      add({ ...z, name: `${z.name} (mirrored)`, angle, angle2 }, ring.map(q => ({ x: 2 * middle - q.x, y: q.y })).reverse(), z.mirrorStrength ?? z.strength);
    }
  }
  const T = o.fromTone;
  if (T?.on && T.amount > 0 && T.below > 0) {
    const angle = T.angle ?? 45;
    out.push({
      name: 'from tone', approach: T.approach, angle, angle2: T.angle2 ?? angle + 90, pitchMm: T.pitchMm ?? pitch, box: bounds,
      strength: q => (onForm(q) ? o.amount * T.amount * smooth((T.below - tone(q)) / T.below * 1.5) : 0),
    });
  }
  return out;
}

/** Whether the texture gives way at a point: inside a `hatch` or `cross` zone at least `clear` strong. */
export function clearedOf(shades: Shade[], clear: number | undefined): (q: Point) => boolean {
  const mine = shades.filter(s => s.approach === 'hatch' || s.approach === 'cross');
  if (!mine.length || clear === undefined || clear >= 1) return () => false;
  return q => mine.some(z => z.strength(q) >= clear);
}

/** Where the zones thin the texture, in `darken` mode (0 to 1): every zone, whatever its approach; undefined if there are none. */
export function thinnerOf(shades: Shade[]): ((x: number, y: number) => number) | undefined {
  if (!shades.length) return undefined;
  return (x, y) => { let s = 0; for (const z of shades) s = Math.max(s, z.strength({ x, y })); return s; };
}

/** Where the `denser` zones close the texture up (0 to 1), for `smokeLines`' `denser`; undefined if there are none. */
export function denserOf(shades: Shade[]): ((x: number, y: number) => number) | undefined {
  const mine = shades.filter(s => s.approach === 'denser');
  if (!mine.length) return undefined;
  return (x, y) => { let s = 0; for (const z of mine) s = Math.max(s, z.strength({ x, y })); return s; };
}

/**
 * The line-drawing zones' lines (`hatch`, `cross`, `contour`), on the form (`form`, its mesh and clay tone), each
 * broken into strokes `strokeMm` long with gaps about `gapMm`, none shorter than `minRun`. Kept to where `keep` allows.
 */
export function shadeLines(shades: Shade[], form: Form, keep: (q: Point) => boolean, strokeMm: number, gapMm: number, minPitch: number, minRun: number, rng: () => number, hint?: { pitchMm: number; at: number; contourAt: number }): Point[][] {
  const noise = noiseOf(rng), out: Point[][] = [];
  /** A line's own threshold at a point: wandering along it, so lines stop raggedly as the zone fades. */
  const reachOf = (salt: number, q: Point) => Math.min(0.97, Math.max(0.03, 0.5 + 0.75 * noise(salt, (q.x + q.y) / 23)));
  const put = (line: Point[], keepHere: (q: Point) => boolean) => {
    for (const run of keepAlong(line, q => keepHere(q) && keep(q), 0.3)) for (const piece of inStrokes(run, strokeMm, gapMm, rng)) if (pathLength(piece) >= minRun) out.push(piece);
  };
  const rows = (z: Shade, angle: number, pitch: number, salt: number) => {
    const a = angle * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a), b = z.box, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, reach = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 1;
    let k = 0, flip = false;
    for (let v = -reach + rng() * pitch; v <= reach; v += pitch, k++) {
      const ox = cx - uy * v, oy = cy + ux * v, row = densify([{ x: ox - ux * reach, y: oy - uy * reach }, { x: ox + ux * reach, y: oy + uy * reach }], 0.4), s0 = salt + k * 0.61;
      // (Hints are every line where the zone is strong enough, so the plane they make has no holes; otherwise each line stops at its own point.)
      put(flip ? row.reverse() : row, hint ? q => z.strength(q) >= hint.at : q => z.strength(q) > reachOf(s0, q));
      flip = !flip;
    }
  };
  shades.forEach((z, n) => {
    const pitch = Math.max(minPitch, hint ? Math.max(hint.pitchMm, z.pitchMm) : z.pitchMm);
    if (z.approach === 'hatch' || z.approach === 'cross') rows(z, z.angle, pitch, 100 * n);
    if (z.approach === 'cross') rows(z, z.angle2, pitch * 1.3, 100 * n + 50);
  });
  // Contours: the tone's level lines, thinned to every second, fourth or eighth where they crowd under the pitch.
  const contoured = shades.filter(z => z.approach === 'contour');
  if (contoured.length) {
    const m = form.mesh, count = m.pos.length / 3, strength = (q: Point) => { let s = 0; for (const z of contoured) s = Math.max(s, z.strength(q)); return s; };
    const pitch = Math.max(minPitch, hint?.pitchMm ?? 0, Math.min(...contoured.map(z => z.pitchMm))), step = 0.03, skip = new Float64Array(count), h = 0.4;
    for (let v = 0; v < count; v++) {
      const q = { x: m.pos[3 * v], y: m.pos[3 * v + 1] };
      if (!(strength(q) > 0)) continue;
      const g = Math.hypot(form.soft({ x: q.x + h, y: q.y }) - form.soft({ x: q.x - h, y: q.y }), form.soft({ x: q.x, y: q.y + h }) - form.soft({ x: q.x, y: q.y - h })) / (2 * h), apart = step / Math.max(1e-6, g);
      skip[v] = apart >= pitch ? 1 : apart * 2 >= pitch ? 2 : apart * 4 >= pitch ? 4 : apart * 8 >= pitch ? 8 : 0;
    }
    const every = (i: number, k: number) => k > 0 && ((i % k) + k) % k === 0;
    for (const line of isoLines(m, form.softAt, step, rng() * step)) {
      const pts = line.points, s0 = 7 + line.index * 0.61;
      let run: Point[] = [];
      const flush = () => { if (run.length >= 2) put(run, () => true); run = []; };
      for (const sp of pts) {
        const q = { x: sp.p[0], y: sp.p[1] }, sa = skip[sp.a ?? 0], sb = skip[sp.b ?? 0], k = sa && sb ? Math.max(sa, sb) : 0;
        if (every(line.index, k) && (hint ? strength(q) >= hint.contourAt : strength(q) > reachOf(s0, q))) run.push(q); else flush();
      }
      flush();
    }
  }
  return out;
}

/**
 * The shade lines thinned so no 10 mm window of the sheet inks past `limit` (a share): `base` is everything else on the
 * sheet (each set with its pen's width, mm), which stays; in a window over the limit the shade lines that lie most in
 * it go first, until it is under. Measured on a grid `cell` mm fine, each line inked to half its width either side,
 * the width `pad` mm wider than the pen's (report.py draws a one-pixel line at 12 px/mm and grows it by half the width, which reads a little wider).
 */
export function inkGoverned(base: { lines: Point[][]; width: number }[], shade: Point[][], width: number, size: { w: number; h: number; x0?: number; y0?: number }, limit = 0.44, windowMm = 10, cell = 0.2, pad = 0.04, bites?: { x: number; y: number; v: number; dropped: number }[], rounds = 200): Point[][] {
  if (!shade.length) return shade;
  const W = Math.ceil(size.w / cell), H = Math.ceil(size.h / cell), count = new Uint16Array(W * H);
  const ox = size.x0 ?? 0, oy = size.y0 ?? 0;
  /** The cells a line inks (each once): those whose middles lie within half the pen's width of it. */
  const cellsOf = (line: Point[], w: number) => {
    const seen = new Set<number>(), r = (w + pad) / 2;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (cell * 0.4)));
      for (let t = 0; t <= n; t++) {
        const x = a.x + (b.x - a.x) * t / n - ox, y = a.y + (b.y - a.y) * t / n - oy;
        for (let j = Math.floor((y - r) / cell); j <= Math.floor((y + r) / cell); j++) for (let i = Math.floor((x - r) / cell); i <= Math.floor((x + r) / cell); i++) {
          if (i < 0 || j < 0 || i >= W || j >= H) continue;
          const dx = (i + 0.5) * cell - x, dy = (j + 0.5) * cell - y;
          if (dx * dx + dy * dy <= r * r) seen.add(j * W + i);
        }
      }
    }
    return [...seen];
  };
  for (const set of base) for (const line of set.lines) for (const k of cellsOf(line, set.width)) count[k]++;
  const mine = shade.map(line => cellsOf(line, width)), kept = shade.map(() => true), shadeCount = new Uint16Array(W * H);
  for (const cells of mine) for (const k of cells) { count[k]++; shadeCount[k]++; }
  const N = Math.round(windowMm / cell), total = new Float64Array((W + 1) * (H + 1)), mineTotal = new Float64Array((W + 1) * (H + 1));
  const integral = (out: Float64Array, on: (k: number) => boolean) => { for (let j = 0; j < H; j++) { let row = 0; for (let i = 0; i < W; i++) { row += on(j * W + i) ? 1 : 0; out[(j + 1) * (W + 1) + i + 1] = out[j * (W + 1) + i + 1] + row; } } };
  const sum = () => { integral(total, k => count[k] > 0); integral(mineTotal, k => shadeCount[k] > 0); };
  const boxOf = (t: Float64Array, i: number, j: number) => t[(j + N) * (W + 1) + i + N] - t[j * (W + 1) + i + N] - t[(j + N) * (W + 1) + i] + t[j * (W + 1) + i];
  const inWindow = (i: number, j: number) => (boxOf(mineTotal, i, j) > 0 ? boxOf(total, i, j) / (N * N) : 0);
  for (let round = 0; round < rounds; round++) {
    sum();
    let worst = limit, at = -1;
    for (let j = 0; j + N <= H; j += 2) for (let i = 0; i + N <= W; i += 2) { const v = inWindow(i, j); if (v > worst) { worst = v; at = j * W + i; } }
    if (at < 0) break;
    const i0 = at % W, j0 = Math.floor(at / W), inside = (k: number) => { const i = k % W, j = Math.floor(k / W); return i >= i0 && i < i0 + N && j >= j0 && j < j0 + N; };
    // The shade lines in that window, most cells in it first; dropped until it is under.
    const here = mine.map((cells, n) => ({ n, c: kept[n] ? cells.filter(inside).length : 0 })).filter(e => e.c > 0).sort((a, b) => b.c - a.c);
    if (!here.length) break;
    let over = (worst - limit) * N * N, dropped = 0;
    for (const { n, c } of here) {
      kept[n] = false; dropped++;
      for (const k of mine[n]) { count[k]--; shadeCount[k]--; }
      over -= c * 0.6;
      if (over <= 0) break;
    }
    bites?.push({ x: ox + (i0 + N / 2) * cell, y: oy + (j0 + N / 2) * cell, v: worst, dropped });
  }
  return shade.filter((_, n) => kept[n]);
}
