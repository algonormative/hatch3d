import * as THREE from 'three';
import type { Point } from '../../../src/sketch/types.ts';
import type { ReliefMap } from '../../breach-triptych/ka-trace/behind.ts';
import { Clearance, keepAlong, pathLength, straightened, type Rect } from '../../kit/page.ts';
import { atPoint, isoLines, platesOn, scatterOn, type IsoLine, type SculptMesh, type SurfacePoint, type V3 } from '../../kit/sculpt.ts';

/**
 * A relief map (a clay render's brightness on a millimetre grid, `ka-trace/reliefmap.py`) drawn as Close's piece behind
 * the piece is (`ka-trace/behind.ts`: plates, each with its own lines, tone by how many lines are kept), with two
 * things added.
 *
 * Elevation lines. Most plates carry the level lines of one field over the whole sheet: how far inside the silhouette
 * a point is, plus the relief's height, read through a warp (a curl-noise drift and a handful of eddies that turn the
 * sheet round their centres). So the lines nest like a map's contours, follow the form, and swirl. The levels pulse
 * (`rhythm`), so the lines gather into bands. A plate shifts the levels by its own amount, which breaks the lines at
 * its seams; the shift dies away toward the silhouette, where the plates join into one system.
 *
 * The smoke. The field runs on past the silhouette to the sheet's edge, so the form's own lines are the smoke round it.
 * Out there the levels are pulled into plumes that stream in toward the figure (`converge`), and they are drawn fewer
 * the further out (every second line at the silhouette; every fourth, then eighth, toward the edge: `edge`, `gather`),
 * with longer gaps between strokes (`loosen`), the warp growing and lifting. Inside the form every line may be drawn,
 * so the figure is the densest thing on the sheet: it condenses out of the smoke. A hatched plate's straight lines stop
 * at the silhouette and each end is carried on as a streamline along the levels.
 *
 * Every line is broken into strokes (`strokeMm`, `gapMm`): a granular texture rather than long unbroken contours.
 *
 * No two elevation lines are drawn nearer than `minGap`: where the field steepens and the levels bunch, every second
 * (or fourth, eighth) is skipped, by the field's slope at the point. The same for bent hatching.
 */

export interface FormOptions {
  /** Plates are about this far across (mm). */
  plateMm: number;
  /** Straight hatching: lines apart (mm). */
  pitchMm: number;
  /** Shares of plates: elevation lines, cross-hatched, bare; the rest are straight hatching. */
  contours: number; cross: number; bare: number;
  /** How far the relief's height moves a line (mm between the darkest and lightest clay). */
  bend: number;
  /** How far the height is smoothed before the elevation lines read it (mm): more gives broad bands, less follows every detail. */
  soften: number;
  /** How far plates' hatch directions vary (0 to 1). */
  swing: number;
  /** Elevation lines: levels apart (mm on flat clay). */
  contourMm: number;
  /** Elevation lines: how much the spacing pulses (0 even, toward 1 strongly banded), and the pulse's length in levels. */
  rhythm: number; rhythmEvery: number;
  /** Lines gather in the light (silver on black) or in the dark (black on colour). */
  gather: 'light' | 'dark';
  /** How far the clay's tones are spread to use the whole range (0 as rendered, 1 equalised). */
  toneSpread: number;
  /** 1: no tone is left empty (the deepest still gets every fourth line), so the texture fills the form; 0: the deepest tone is bare. */
  fill: number;
  /** No two elevation lines nearer than this (mm). */
  minGap: number;
  /** Shortest stroke kept (mm). */
  minRun: number;
  /** Lines are broken into strokes about this long (mm; 0 leaves them whole), with gaps about `gapMm` between. */
  strokeMm: number; gapMm: number;
  /**
   * A region with its own relief (the face, so it can stand out in nested bumps while the body keeps calm bands): an
   * ellipse at `at` of half-axes `size` (mm), fading out over its outer third, inside which the height is smoothed by
   * its `soften`, moves the lines by its `bend`, and the levels lie its `contourMm` apart.
   */
  face?: { at: [number, number]; size: [number, number]; soften: number; bend: number; contourMm: number };
  /** How far the clay is smoothed for `Form.soft` (mm; `EDGE_MM` if not given): less keeps small shapes, teeth say, that outlines are then traced round. */
  edgeMm?: number;
  /** How much the levels follow the outline (1 nested rings inside it, 0 not at all). */
  hug: number;
  /** A steady slope added to the field (per mm, across and down): with a low `hug` the levels become bands across it, hoops round a mass. */
  lean: [number, number];
  /**
   * Facets set by hand (`facetsOf`): each is one plate, whatever the scattered plates are there, with its own direction
   * of hatching; `hatch` is the share of them that carry straight hatching (the rest elevation lines).
   */
  facets?: Facets & { hatch: number };
  /** How much fuller the plates are: the tones are read this many times lighter (for `gather` light; darker for dark) before they thin the lines, so more of the form gets every line (1 as the tones say). */
  dense?: number;
  /**
   * Shade zones drawn with the form's own lines (0 to 1 at a point; `sketch.ts` builds it from `front.shade`): where it
   * is 1 the tone's thinning is undone (a plate drawn every fourth line gets every line), at 0.5 halved, so the plate's
   * lines close up without any new kind of line. The closest two lines may run (`minGap`) still holds.
   */
  denser?: (x: number, y: number) => number;
  /**
   * Shade zones that darken (0 to 1 at a point): the plate's lines thinned, every second one dropped (then every
   * second of those), but never so far that the lines left lie more than `bareMm` apart (a plate already sparser than
   * that is left as it is), and the gaps between strokes grown toward `bareMm` (at most twice as long). Only ever fewer
   * lines and shorter strokes: it never adds ink.
   */
  thinner?: (x: number, y: number) => number;
  /** The widest bare gap `thinner` may open (mm). */
  bareMm?: number;
  /** Mark the strokes drawn only because `denser` asked for them (`Stroke.extra`), each its own stroke, so they can be thinned again later. */
  markExtra?: boolean;
}
/** Regions of a form closed off by drawn lines: which one a point is in (-1 for none), and twice its distance from the nearest of the lines (mm). */
export interface Facets { of: (x: number, y: number) => number; gap: (x: number, y: number) => number; count: number }
export interface FlowOptions {
  /** Curl-noise drift: how far it moves the field (mm) and the size of its swirls (mm). */
  warp: number; scale: number;
  /** How much of the warp the form itself takes (0 none: the lines there keep to the form; 1 as much as the smoke). */
  core: number;
  /** Eddies: how many on the sheet, how far each turns the field at its centre (radians), and its radius (mm). */
  eddies: number; eddyTurn: number; eddyMm: number;
}
export interface SmokeOptions {
  /** The jump at the silhouette: the smoke's density just outside it, as a share of the form's (0.25: every fourth line). */
  step: number;
  /** How dense the smoke is at the sheet's edge, as a share of what it is at the silhouette (0 gone, 1 the same). */
  edge: number;
  /** How late the smoke thickens on its way in (1 evenly from edge to figure; more: thin until close, then quickly). */
  gather: number;
  /** How strongly the smoke converges on the figure: the plumes' sweep, and how far the rings round it are pulled into lobes. */
  converge: number;
  /**
   * Plumes: ribbons of about `plumeLines` lines side by side (each its own width) that start out by the sheet's edge, sweep round (`converge` is how far
   * round, in radians, they are turned off the straight way in while far out) and bend into the figure. How many, and the
   * point they are set round. The rest of the smoke gives way to them.
   */
  plumes: number; plumeLines: number; centre: [number, number];
  /** The lane kept clear of other smoke each side of a plume (mm). */
  plumeLane: number;
  /** How far short of the figure every second line of a plume stops (1: 7 to 22 mm, so the ribbon is half as dense where it lands; 0: every line runs in). */
  plumeThin?: number;
  /** Boxes a plume goes round rather than through (the crown's columns). */
  avoid?: Rect[];
  /** How much more the field is warped at the sheet's edge than at the figure (0 none). */
  curl: number;
  /** How far the pattern lifts by the sheet's edge (mm): smoke rising. */
  rise: number;
  /** How many times longer the gaps between strokes are at the sheet's edge than at the figure, less one. */
  loosen: number;
  /** How far a hatch line runs on past the silhouette as a streamline (mm, about). */
  stream: number;
  /** The smoke's own interval between elevation levels (mm on flat clay; the form's `contourMm` if not given): the same field, so the smoke still runs on from the form, but as sparse as asked whatever the form's interval. */
  smokeMm?: number;
  /** How far apart a plume's lines lie where it lands (mm; 1.2 times the form's `minGap` if not given). */
  plumeGap?: number;
  /** The share of the hatch lines reaching the silhouette that run on as streamlines (1: all). */
  streamShare?: number;
}
export interface Stroke { kind: 'contour' | 'hatch' | 'seam' | 'flow'; line: Point[]; /** Drawn only because a `denser` zone asked for it (with `markExtra`). */ extra?: boolean }
export interface Form {
  strokes: Stroke[];
  /** Millimetres inside the silhouette (negative outside). */
  inside: (q: Point) => number;
  /** The clay's brightness, lightly smoothed (0 dark to 1 light; 0.5 off the form and at its edge): at a point, and per vertex of `mesh`. */
  soft: (q: Point) => number; softAt: Float64Array;
  mesh: SculptMesh; insideAt: Float64Array;
}

const smooth = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };

/** Smooth value noise on the plane, about -1 to 1. */
export function noiseOf(rng: () => number): (x: number, y: number) => number {
  const perm = Array.from({ length: 256 }, (_, i) => i), val = Array.from({ length: 256 }, () => rng() * 2 - 1);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  const at = (ix: number, iy: number) => val[perm[(perm[ix & 255] + iy) & 255]];
  return (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = smooth(x - ix), fy = smooth(y - iy);
    return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
  };
}

/** Squared distance from every cell to the nearest cell of `on` (Felzenszwalb and Huttenlocher), in cells. */
export function distanceTo(on: Uint8Array, w: number, h: number): Float64Array {
  const INF = 1e12, out = new Float64Array(w * h), n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len: number) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let i = 0; i < w; i++) { for (let j = 0; j < h; j++) f[j] = on[j * w + i] ? 0 : INF; pass(h); for (let j = 0; j < h; j++) out[j * w + i] = d[j]; }
  for (let j = 0; j < h; j++) { for (let i = 0; i < w; i++) f[i] = out[j * w + i]; pass(w); for (let i = 0; i < w; i++) out[j * w + i] = d[i]; }
  return out;
}

/**
 * The facets a set of lines cuts a relief map's form into. The lines are drawn on a grid `cell` mm fine, each run on
 * `reach` mm past its ends (so two that nearly meet do), and the form flood-filled between them: every closed region
 * of `least` to `most` mm² is a facet. Anything larger is not closed off (the fill leaked) and is left as it was.
 */
export function facetsOf(map: ReliefMap, lines: Point[][], cell = 0.5, least = 14, most = 1400, reach = 2.5): Facets {
  const text = atob(map.data), w = Math.ceil(map.w * map.cell / cell), h = Math.ceil(map.h * map.cell / cell);
  const wall = new Uint8Array(w * h), label = new Int32Array(w * h).fill(-1);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const mi = Math.floor((i + 0.5) * cell / map.cell), mj = Math.floor((j + 0.5) * cell / map.cell);
    if (!(mi < map.w && mj < map.h && text.charCodeAt(mj * map.w + mi) > 0)) wall[j * w + i] = 1;
  }
  const stamp = (x: number, y: number) => {
    const ci = Math.floor((x - map.x0) / cell), cj = Math.floor((y - map.y0) / cell);
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) if (Math.abs(a) + Math.abs(b) < 4 && ci + a >= 0 && cj + b >= 0 && ci + a < w && cj + b < h) wall[(cj + b) * w + ci + a] = 1;
  };
  for (const line of lines) {
    if (line.length < 2) continue;
    const a = line[0], b = line[1], y = line[line.length - 1], z = line[line.length - 2], la = Math.hypot(a.x - b.x, a.y - b.y) || 1, ly = Math.hypot(y.x - z.x, y.y - z.y) || 1;
    const closed = Math.hypot(a.x - y.x, a.y - y.y) < 0.01;
    const long = closed ? line : [{ x: a.x + (a.x - b.x) / la * reach, y: a.y + (a.y - b.y) / la * reach }, ...line, { x: y.x + (y.x - z.x) / ly * reach, y: y.y + (y.y - z.y) / ly * reach }];
    for (let i = 1; i < long.length; i++) {
      const p = long[i - 1], q = long[i], n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / (cell / 2)));
      for (let k = 0; k <= n; k++) stamp(p.x + (q.x - p.x) * k / n, p.y + (q.y - p.y) * k / n);
    }
  }
  let count = 0;
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (wall[start] || label[start] !== -1) continue;
    const cells = [start];
    label[start] = -2; stack.push(start);
    while (stack.length) {
      const k = stack.pop()!, i = k % w;
      for (const n of [i > 0 ? k - 1 : -1, i + 1 < w ? k + 1 : -1, k - w, k + w]) if (n >= 0 && n < w * h && !wall[n] && label[n] === -1) { label[n] = -2; cells.push(n); stack.push(n); }
    }
    const area = cells.length * cell * cell, id = area >= least && area <= most ? count++ : -3;
    for (const k of cells) label[k] = id;
  }
  const far = distanceTo(wall, w, h);
  const at = (x: number, y: number) => { const i = Math.floor((x - map.x0) / cell), j = Math.floor((y - map.y0) / cell); return i >= 0 && j >= 0 && i < w && j < h ? j * w + i : -1; };
  return {
    count,
    of: (x, y) => { const k = at(x, y); return k < 0 ? -1 : Math.max(-1, label[k]); },
    gap: (x, y) => { const k = at(x, y); return k < 0 ? 0 : 2 * Math.sqrt(far[k]) * cell; },
  };
}

/** How far the clay is smoothed for `Form.soft`, which outlines are traced from (mm): enough to lose the render's grain, not its edges. */
const EDGE_MM = 1.3;
interface Grid { sample: (a: Float64Array, x: number, y: number) => number; inside: Float64Array; height: Float64Array; heightFace: Float64Array; edge: Float64Array; tone: Float64Array }
/** The map's fields on its grid: millimetres inside the silhouette, the height (blurred brightness, about a middle of 0), the tone. */
function gridOf(map: ReliefMap, spread: number, soften: number, softenFace = soften, edgeMm = EDGE_MM): Grid {
  const text = atob(map.data), { w, h, cell, x0, y0 } = map, raw = new Uint8Array(w * h);
  for (let i = 0; i < raw.length; i++) raw[i] = text.charCodeAt(i);
  const form = raw.map(v => (v ? 1 : 0)), off = raw.map(v => (v ? 0 : 1));
  const toOff = distanceTo(off, w, h), toForm = distanceTo(form, w, h);
  let inside = new Float64Array(w * h);
  for (let k = 0; k < w * h; k++) inside[k] = (form[k] ? Math.sqrt(toOff[k]) - 0.5 : 0.5 - Math.sqrt(toForm[k])) * cell;
  const blur = (a: Float64Array, only?: Uint8Array) => {
    const out = new Float64Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (only && !only[j * w + i]) continue;
      let sum = 0, n = 0;
      for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const k = Math.min(h - 1, Math.max(0, j + b)) * w + Math.min(w - 1, Math.max(0, i + c));
        if (!only || only[k]) { sum += a[k]; n++; }
      }
      out[j * w + i] = sum / n;
    }
    return out;
  };
  inside = blur(blur(inside));
  // The tone: as rendered, and spread by rank so light, half tone and shadow each take their share of the form.
  const cells = [...raw.keys()].filter(k => raw[k]).sort((a, b) => raw[a] - raw[b]), tone = new Float64Array(w * h);
  cells.forEach((k, i) => { tone[k] = (1 - spread) * raw[k] / 255 + spread * i / Math.max(1, cells.length - 1); });
  const heightBy = (mm: number) => {
    let height = new Float64Array(w * h);
    for (let k = 0; k < w * h; k++) height[k] = raw[k] ? raw[k] / 255 - 0.5 : 0;
    for (let n = Math.max(2, Math.round((mm / (0.82 * cell)) ** 2)); n > 0; n--) height = blur(height, form);
    for (let k = 0; k < w * h; k++) height[k] *= smooth(inside[k] / 3);
    return height;
  };
  const height = heightBy(soften), heightFace = softenFace === soften ? height : heightBy(softenFace), edge = heightBy(edgeMm);
  const sample = (a: Float64Array, x: number, y: number) => {
    const gx = Math.min(w - 1.001, Math.max(0, (x - x0) / cell - 0.5)), gy = Math.min(h - 1.001, Math.max(0, (y - y0) / cell - 0.5)), i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j, k = j * w + i;
    return (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fy) + (a[k + w] * (1 - fx) + a[k + w + 1] * fx) * fy;
  };
  return { sample, inside, height, heightFace, edge, tone };
}

/** Lines kept by index: every one, every second, fourth or eighth; 0 for none. */
const everyNth = (index: number, n: number) => n > 0 && ((index % n) + n) % n === 0;

/**
 * A line broken into strokes about `stroke` long with gaps about `gap` (each varied by half), the gaps `stretch(p)`
 * times longer at p. `stroke` 0 leaves it whole.
 */
export function inStrokes(line: Point[], stroke: number, gap: number, rng: () => number, stretch: (p: Point) => number = () => 1): Point[][] {
  if (!(stroke > 0) || !(gap > 0)) return [line];
  let on = true, until = stroke * (0.2 + 1.3 * rng());
  return keepAlong(line, (p, at) => {
    while (at > until) { on = !on; until += on ? stroke * (0.5 + rng()) : gap * (0.6 + 0.8 * rng()) * stretch(p); }
    return on;
  }, 0.4);
}

/**
 * The form's strokes on the sheet. `limit` is where the art must end. Without `smoke` only the form itself is drawn.
 * `gridMm` is the mesh the lines are walked on.
 */
export function smokeLines(map: ReliefMap, o: FormOptions, flow: FlowOptions, smoke: SmokeOptions | undefined, limit: Rect, rng: () => number, gridMm = 0.75): Form {
  const grid = gridOf(map, o.toneSpread, o.soften, o.face?.soften, o.edgeMm), drift = noiseOf(rng);
  /** How far into the face's region a point is: 1 in its middle two thirds, 0 outside. */
  const inFace = (x: number, y: number) => (o.face ? smooth((1 - Math.hypot((x - o.face.at[0]) / o.face.size[0], (y - o.face.at[1]) / o.face.size[1])) * 3) : 0);
  const insideOf = (x: number, y: number) => grid.sample(grid.inside, x, y);
  /** How near the figure: 1 on it, falling to `edge` at the sheet's edge. */
  const near = (x: number, y: number): number => {
    const d = insideOf(x, y);
    if (d >= 0) return 1;
    if (!smoke) return d > -0.3 ? 1 : 0;
    const edge = Math.max(0, Math.min(x - limit.x0, limit.x1 - x, y - limit.y0, limit.y1 - y));
    return 1 - (1 - smoke.edge) * (-d / (edge - d + 1e-6)) ** (1 / Math.max(0.05, smoke.gather));
  };
  // The eddies: round the silhouette and out in the smoke.
  const eddies: { x: number; y: number; turn: number; r: number }[] = [];
  for (let tries = 0; eddies.length < flow.eddies && tries < 4000; tries++) {
    const x = limit.x0 + rng() * (limit.x1 - limit.x0), y = limit.y0 + rng() * (limit.y1 - limit.y0), d = insideOf(x, y), r = flow.eddyMm * (0.6 + 0.8 * rng());
    if (d > 22 || (!smoke && d < 0) || eddies.some(e => Math.hypot(e.x - x, e.y - y) < (e.r + r) * 0.9)) continue;
    eddies.push({ x, y, turn: flow.eddyTurn * (rng() < 0.5 ? -1 : 1) * (0.6 + 0.4 * rng()), r });
  }
  /** Where the field is read for a point: drifted by the curl of a noise, turned round the eddies, lifted in the smoke. */
  const warped = (x: number, y: number, c: number): [number, number] => {
    const s = flow.scale, h = 0.05, more = (flow.core + (1 - flow.core) * (1 - c)) * (1 + (smoke ? smoke.curl * (1 - c) : 0));
    const psi = (a: number, b: number) => drift(a, b) + 0.45 * drift(a * 2.1 + 17, b * 2.1 - 9);
    const u = x / s, v = y / s, amp = flow.warp * more * 0.5;
    let px = x + amp * (psi(u, v + h) - psi(u, v - h)) / (2 * h), py = y - amp * (psi(u + h, v) - psi(u - h, v)) / (2 * h);
    for (const e of eddies) {
      const dx = px - e.x, dy = py - e.y, r2 = (dx * dx + dy * dy) / (e.r * e.r);
      if (r2 > 9) continue;
      const a = e.turn * more * Math.exp(-r2), cs = Math.cos(a), sn = Math.sin(a);
      px = e.x + dx * cs - dy * sn; py = e.y + dx * sn + dy * cs;
    }
    if (smoke) py += smoke.rise * (1 - c) ** 2;
    return [px, py];
  };
  const period = Math.max(2, o.rhythmEvery) * o.contourMm;
  /**
   * The elevation field: how far inside, plus the height (a plate's own share of it), plus the plate's shift; then the
   * pulse. Outside, the distance is scaled round the figure by a wave of `plumes` lobes: where the wave nears 1 over
   * `converge` the levels open out and run in toward the figure.
   */
  const fieldAt = (x: number, y: number, c: number, lift: number, shift: number) => {
    const [px, py] = warped(x, y, c);
    let ins = insideOf(px, py);
    if (smoke && ins < 0) {
      const wave = Math.sin(smoke.plumes * Math.atan2(py - smoke.centre[1], px - smoke.centre[0]) + 2.6 * drift(px / 80 + 31, py / 80 - 7));
      ins *= 1 - Math.min(0.85, 0.5 * smoke.converge) * wave * smooth(-ins / 14);
    }
    const face = inFace(px, py);
    let f = o.hug * ins + o.lean[0] * px + o.lean[1] * py + shift;
    f += face > 0 && o.face ? lift * ((1 - face) * o.bend * grid.sample(grid.height, px, py) + face * o.face.bend * grid.sample(grid.heightFace, px, py)) : o.bend * lift * grid.sample(grid.height, px, py);
    // (The face's own interval: the whole field stretched there, so the same levels fall closer or wider.)
    if (face > 0 && o.face) f *= 1 + face * (o.contourMm / o.face.contourMm - 1);
    return f + o.rhythm * period / (2 * Math.PI) * Math.sin(2 * Math.PI * f / period);
  };

  /** Straight hatching bends half as far as the elevation lines move: it folds over itself sooner. */
  const HATCH_BEND = 0.5;
  // The mesh: the form, and with smoke the whole sheet, on a square grid.
  const nx = Math.floor((limit.x1 - limit.x0) / gridMm) + 1, ny = Math.floor((limit.y1 - limit.y0) / gridMm) + 1, index = new Int32Array(nx * ny).fill(-1);
  const xs: number[] = [], ys: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = limit.x0 + i * gridMm, y = limit.y0 + j * gridMm;
    if (smoke || insideOf(x, y) > -0.3) { index[j * nx + i] = xs.length; xs.push(x); ys.push(y); }
  }
  const count = xs.length, pos = new Float64Array(count * 3), nrm = new Float64Array(count * 3), tri: number[] = [];
  const inside = new Float64Array(count), nearAt = new Float64Array(count), bright = new Float64Array(count);
  for (let v = 0; v < count; v++) {
    inside[v] = insideOf(xs[v], ys[v]); nearAt[v] = near(xs[v], ys[v]);
    const tone = grid.sample(grid.tone, xs[v], ys[v]);
    bright[v] = o.gather === 'light' ? 1 - tone : tone;
    pos[3 * v] = xs[v]; pos[3 * v + 1] = ys[v]; pos[3 * v + 2] = (grid.sample(grid.height, xs[v], ys[v]) + 0.5) * o.bend * HATCH_BEND; nrm[3 * v + 2] = 1;
  }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = index[j * nx + i], b = index[j * nx + i + 1], c = index[(j + 1) * nx + i], e = index[(j + 1) * nx + i + 1];
    if (a >= 0 && b >= 0 && c >= 0 && e >= 0) tri.push(a, b, c, b, e, c);
  }
  const mesh: SculptMesh = { pos, nrm, tri: Uint32Array.from(tri), transform: new THREE.Matrix4() };

  // Plates, as `reliefLines` cuts them: each its own kind, hatch direction, share of the height and shift of the levels.
  const flat = (p: V3): V3 => [p[0], p[1], 0];
  const seeds = scatterOn(mesh, o.plateMm, rng, (_p, v) => inside[v] > 0, [], flat), scattered = platesOn(mesh, seeds, flat);
  const dirs = seeds.map(() => { const a = (rng() * 2 - 1) * o.swing * Math.PI / 2 + 0.3; return [Math.cos(a), Math.sin(a), 0.8 * (rng() * 2 - 1)] as V3; });
  const kinds = seeds.map(() => { const r = rng(); return r < o.bare ? 'bare' : r < o.bare + o.contours ? 'contour' : r < o.bare + o.contours + o.cross ? 'cross' : 'lines'; });
  const lifts = seeds.map(() => 0.45 + 1.1 * rng()), shifts = seeds.map(() => rng() * period);
  // The facets set by hand: each a plate of its own after the scattered ones. Its hatching turns by the golden angle
  // from the last one's, so no two neighbours run the same way; nothing here draws on `rng`, so without facets the
  // texture is what it was.
  const plates = { plate: scattered.plate, second: scattered.second, gap: scattered.gap }, faceted = new Uint8Array(count);
  if (o.facets) {
    const F = o.facets, part = (i: number, k: number) => { const t = (i + 1) * k; return t - Math.floor(t); };
    for (let i = 0; i < F.count; i++) {
      const a = i * 2.39996 + 0.5;
      dirs.push([Math.cos(a), Math.sin(a), 0.8 * (2 * part(i, 0.4142) - 1)]);
      kinds.push(part(i, 0.6180) < F.hatch ? 'lines' : 'contour');
      lifts.push(0.6 + 0.8 * part(i, 0.7548)); shifts.push(part(i, 0.5698) * period);
    }
    plates.plate = new Int32Array(count); plates.second = new Int32Array(count); plates.gap = new Float64Array(count);
    for (let v = 0; v < count; v++) {
      const on = inside[v] > 0, r = on ? F.of(xs[v], ys[v]) : -1;
      if (r >= 0) { faceted[v] = 1; plates.plate[v] = plates.second[v] = seeds.length + r; plates.gap[v] = F.gap(xs[v], ys[v]); }
      else { plates.plate[v] = scattered.plate[v]; plates.second[v] = scattered.second[v]; plates.gap[v] = on ? Math.min(scattered.gap[v], F.gap(xs[v], ys[v])) : scattered.gap[v]; }
    }
  }
  const kindAt = (v: number) => (inside[v] > 0 ? kinds[plates.plate[v]] : 'off');
  /** How much of a plate's own shift and seam is left: all of it well inside, none by the silhouette. */
  const own = new Float64Array(count);
  for (let v = 0; v < count; v++) own[v] = smooth(inside[v] / 8);
  const skipFor = (apart: number) => (apart >= o.minGap ? 1 : apart * 2 >= o.minGap ? 2 : apart * 4 >= o.minGap ? 4 : apart * 8 >= o.minGap ? 8 : 0);
  const level = new Float64Array(count), nearest = new Float64Array(count), nearestSmoke = new Float64Array(count), smokeMm = smoke?.smokeMm ?? o.contourMm;
  for (let v = 0; v < count; v++) {
    const p = plates.plate[v], lift = 1 + (lifts[p] - 1) * own[v], shift = shifts[p] * own[v], x = xs[v], y = ys[v], c = nearAt[v], h = 0.35;
    level[v] = fieldAt(x, y, c, lift, shift);
    const gx = (fieldAt(x + h, y, c, lift, shift) - fieldAt(x - h, y, c, lift, shift)) / (2 * h), gy = (fieldAt(x, y + h, c, lift, shift) - fieldAt(x, y - h, c, lift, shift)) / (2 * h);
    // The levels here lie this far apart on the sheet; so many must be skipped to keep `minGap`.
    nearest[v] = skipFor(o.contourMm / Math.max(1e-6, Math.hypot(gx, gy)));
    nearestSmoke[v] = skipFor(smokeMm / Math.max(1e-6, Math.hypot(gx, gy)));
  }

  const strokes: Stroke[] = [];
  // A hatch line stops this far short of a seam (as a difference of distances: twice the distance from it).
  const SEAM = 1.3 * o.minGap;
  const dense = Math.max(0.25, o.dense ?? 1), toneOf = (sp: SurfacePoint) => atPoint(bright, sp) / dense;
  // (The shade zones' share, per vertex: each step of it halves how many lines the tone skips.)
  const denserAt = new Float64Array(count);
  if (o.denser) for (let v = 0; v < count; v++) denserAt[v] = inside[v] > 0 ? Math.min(1, Math.max(0, o.denser(xs[v], ys[v]))) : 0;
  const closer = (n: number, sp: SurfacePoint) => { if (!o.denser || n <= 1) return n; const k = Math.round(atPoint(denserAt, sp) * Math.log2(n)); return Math.max(1, n >> k); };
  // (And the darkening zones' share: each step of it doubles how many lines are skipped, while the gap left stays under `bareMm`.)
  const thinnerAt = new Float64Array(count), bare = Math.max(0.5, o.bareMm ?? 3);
  if (o.thinner) for (let v = 0; v < count; v++) thinnerAt[v] = inside[v] > 0 ? Math.min(1, Math.max(0, o.thinner(xs[v], ys[v]))) : 0;
  const thinned = (n: number, sp: SurfacePoint, interval: number) => {
    if (!o.thinner || n <= 0) return n;
    const t = atPoint(thinnerAt, sp), most = Math.max(n, 2 ** Math.floor(Math.log2(Math.max(1, bare / interval))));
    return t > 0 ? n << Math.round(t * Math.log2(most / n)) : n;
  };
  /** 0: not drawn; 1: drawn; 2: drawn only because a `denser` zone asks (counted apart with `markExtra`). */
  const drawnAs = (index: number, plain: number, dense: number) => (everyNth(index, plain) ? 1 : everyNth(index, dense) ? (o.markExtra ? 2 : 1) : 0);
  const byTone = (b: number) => (b < 0.34 ? 1 : b < 0.62 ? 2 : b < 0.97 ? 4 : o.fill >= 0.5 ? 4 : 0);
  // Elevation lines are bolder and fewer, so their deep tone is thinner still: the form's shadow (or, in black, its light).
  const byToneOpen = (b: number) => (b < 0.38 ? 1 : b < 0.72 ? 2 : o.fill >= 0.5 ? (b < 0.9 ? 2 : 4) : b < 0.86 ? 4 : 0);
  // The smoke: `step` of the form's density at the silhouette (every fourth line for a quarter), thinning to the edge.
  const bySmoke = (c: number) => { const d = (smoke?.step ?? 0.5) * c * 1.02; return d >= 1 ? 1 : d >= 0.5 ? 2 : d >= 0.25 ? 4 : d >= 0.125 ? 8 : d >= 0.0625 ? 16 : 0; };
  const worst = (...ns: number[]) => (ns.some(n => n === 0) ? 0 : Math.max(...ns));
  const runs = (lines: IsoLine[], okay: (sp: SurfacePoint, line: IsoLine) => boolean | number, kind: Stroke['kind'], ends?: { at: Point; from: Point }[]) => {
    for (const line of lines) {
      let run: SurfacePoint[] = [], as = 0;
      const flush = (cut: boolean) => {
        if (run.length >= 2) {
          const piece = run.map(sp => ({ x: sp.p[0], y: sp.p[1] }));
          if (pathLength(piece) >= 0.8) {
            strokes.push(as === 2 ? { kind, line: piece, extra: true } : { kind, line: piece });
            if (ends && cut) ends.push({ at: piece[piece.length - 1], from: piece[Math.max(0, piece.length - 4)] }, { at: piece[0], from: piece[Math.min(piece.length - 1, 3)] });
          }
        }
        run = [];
      };
      for (const sp of line.points) {
        const now = Number(okay(sp, line));
        // (A run changes stroke where it goes from drawn anyway to drawn only for a `denser` zone, or back.)
        if (now && run.length && now !== as) { const last = run[run.length - 1]; flush(false); run.push(last); }
        if (now) { as = now; run.push(sp); } else flush(true);
      }
      flush(false);
    }
  };
  const A = (sp: SurfacePoint) => sp.a ?? 0, B = (sp: SurfacePoint) => sp.b ?? 0;
  const samePlate = (sp: SurfacePoint) => plates.plate[A(sp)] === plates.plate[B(sp)] || atPoint(own, sp) < 0.04;
  const clearOfSeam = (sp: SurfacePoint) => plates.gap[A(sp)] > SEAM * Math.min(1, atPoint(own, sp) * 3);
  const cross = (v: number) => kindAt(v) === 'cross';

  // Elevation lines: on their plates, and all round the form as its smoke (at the smoke's own interval, if it has one).
  const ownSmoke = smokeMm !== o.contourMm;
  runs(isoLines(mesh, level, o.contourMm, rng() * o.contourMm), (sp, line) => {
    const v = A(sp), kind = kindAt(v);
    if (!(kind === 'contour' || (kind === 'off' && !ownSmoke)) || !samePlate(sp) || !clearOfSeam(sp)) return false;
    if (kind === 'off') return everyNth(line.index, worst(nearest[v], nearest[B(sp)], bySmoke(atPoint(nearAt, sp))));
    const tone = byToneOpen(toneOf(sp)), cap = Math.max(nearest[v], nearest[B(sp)]), none = nearest[v] === 0 || nearest[B(sp)] === 0;
    return none || tone === 0 ? 0 : drawnAs(line.index, Math.max(cap, thinned(tone, sp, o.contourMm)), Math.max(cap, thinned(closer(tone, sp), sp, o.contourMm)));
  }, 'contour');
  if (ownSmoke) runs(isoLines(mesh, level, smokeMm, rng() * smokeMm), (sp, line) => {
    const v = A(sp);
    return kindAt(v) === 'off' && kindAt(B(sp)) === 'off' && everyNth(line.index, worst(nearestSmoke[v], nearestSmoke[B(sp)], bySmoke(atPoint(nearAt, sp))));
  }, 'contour');

  // Straight hatching, bending over the height; a second set across it on the cross-hatched plates.
  // Where the height is steep the bent lines crowd (or fold back): there every second or fourth is skipped, as for the levels.
  const slopeX = new Float64Array(count), slopeY = new Float64Array(count);
  for (let v = 0; v < count; v++) {
    const h = 0.5, k = o.bend * HATCH_BEND / (2 * h);
    slopeX[v] = (grid.sample(grid.height, xs[v] + h, ys[v]) - grid.sample(grid.height, xs[v] - h, ys[v])) * k;
    slopeY[v] = (grid.sample(grid.height, xs[v], ys[v] + h) - grid.sample(grid.height, xs[v], ys[v] - h)) * k;
  }
  const hatch = (turn: number, pitch: number) => {
    const value = new Float64Array(count), skip = new Float64Array(count), c = Math.cos(turn), s = Math.sin(turn);
    for (let v = 0; v < count; v++) {
      const d = dirs[plates.plate[v]], dx = d[0] * c - d[1] * s, dy = d[0] * s + d[1] * c;
      value[v] = pos[3 * v] * dx + pos[3 * v + 1] * dy + pos[3 * v + 2] * d[2];
      skip[v] = Math.min(4, skipFor(pitch / Math.max(1e-6, Math.hypot(dx + d[2] * slopeX[v], dy + d[2] * slopeY[v]))));
    }
    return { value, skip };
  };
  const ends: { at: Point; from: Point }[] = [];
  const hatched = (sp: SurfacePoint, line: IsoLine, kindsOkay: string[], skip: Float64Array) => {
    const v = A(sp);
    if (!(kindsOkay.includes(kindAt(v)) && plates.plate[v] === plates.plate[B(sp)] && plates.gap[v] > SEAM)) return 0;
    const tone = byTone(toneOf(sp)), rest = worst(cross(v) ? 2 : 1, skip[v], skip[B(sp)]);
    return rest === 0 || tone === 0 ? 0 : drawnAs(line.index, Math.max(rest, thinned(tone, sp, o.pitchMm)), Math.max(rest, thinned(closer(tone, sp), sp, o.pitchMm)));
  };
  const first = hatch(0, o.pitchMm), second = hatch(1.25, o.pitchMm * 1.3);
  runs(isoLines(mesh, first.value, o.pitchMm, rng() * o.pitchMm), (sp, line) => hatched(sp, line, ['lines', 'cross'], first.skip), 'hatch', smoke ? ends : undefined);
  // (Both sets of a cross-hatched plate are drawn every second line at most, so the two together ink no more than one set would.)
  runs(isoLines(mesh, second.value, o.pitchMm * 1.3, rng() * o.pitchMm), (sp, line) => hatched(sp, line, ['cross'], second.skip), 'hatch');
  // The seams: one line along each, on the side of the lower-numbered plate (a groove's two lines would fuse).
  runs(isoLines(mesh, scattered.gap, 1, 0, [0.2]), sp => !faceted[A(sp)] && plates.plate[A(sp)] < plates.second[A(sp)] && inside[A(sp)] > 0.6 && atPoint(own, sp) > 0.3 && (kindAt(A(sp)) !== 'bare' || atPoint(bright, sp) < 0.5), 'seam');

  if (smoke && smoke.plumes > 0) {
    // The plumes. Each is a ribbon: its middle line is walked in from near the sheet's edge toward the figure (the way in
    // is up the slope of `inside`; far out it is turned off that way, so the stream sweeps round, and it straightens as it
    // nears the form and runs a little way into it), and the other lines lie side by side with it, the whole ribbon
    // narrowing a little as it comes in. So a plume holds together from the edge to the figure.
    const streams: Point[][] = [], gap = smoke.plumeGap ?? o.minGap * 1.2, count = Math.round(smoke.plumes);
    const wayIn = (x: number, y: number): [number, number] => {
      const h = 2.5, gx = insideOf(x + h, y) - insideOf(x - h, y), gy = insideOf(x, y + h) - insideOf(x, y - h), l = Math.hypot(gx, gy) || 1;
      return [gx / l, gy / l];
    };
    for (let i = 0; i < count; i++) {
      // Out from the centre on a ray, to near the edge; the first comes from straight above, to sweep in round the crown.
      const a = -Math.PI / 2 + (i === 0 ? 0 : (i + 0.25 * (rng() - 0.5)) / count * 2 * Math.PI), ca = Math.cos(a), sa = Math.sin(a), side = rng() < 0.5 ? -1 : 1;
      const lines = Math.max(1, Math.round(smoke.plumeLines * (0.8 + 0.45 * rng()))), half = (lines - 1) / 2 * gap * 1.7 + 4;
      let r = 0;
      while (true) { const x = smoke.centre[0] + ca * (r + 4), y = smoke.centre[1] + sa * (r + 4); if (x < limit.x0 + half || x > limit.x1 - half || y < limit.y0 + half || y > limit.y1 - half) break; r += 4; }
      let x = smoke.centre[0] + ca * r, y = smoke.centre[1] + sa * r, hx = 0, hy = 0;
      const far = Math.max(20, -insideOf(x, y)), mid: { x: number; y: number; nx: number; ny: number; d: number }[] = [], step = 0.8;
      for (let n = 0; n < 900; n++) {
        const d = insideOf(x, y);
        if (d > 9 || x < limit.x0 || x > limit.x1 || y < limit.y0 || y > limit.y1) break;
        const [gx, gy] = wayIn(x, y), turn = side * smoke.converge * smooth(-d / far) + 0.35 * drift(x / 70 + 9, y / 70 + 3), ct = Math.cos(turn), st = Math.sin(turn);
        let tx = gx * ct - gy * st, ty = gx * st + gy * ct;
        // Round a box in its way: turned along its side (the way the plume already sweeps) and a little off it.
        for (const box of smoke.avoid ?? []) {
          const ox = Math.max(box.x0 - x, 0, x - box.x1), oy = Math.max(box.y0 - y, 0, y - box.y1), w = smooth(1 - Math.hypot(ox, oy) / (half + 14));
          if (w <= 0) continue;
          let ax = x - (box.x0 + box.x1) / 2, ay = y - (box.y0 + box.y1) / 2;
          const al = Math.hypot(ax, ay) || 1; ax /= al; ay /= al;
          const turnSide = (-ay * tx + ax * ty) >= 0 ? 1 : -1;
          tx = (1 - w) * tx + w * (turnSide * -ay * 1.1 + ax * 0.6); ty = (1 - w) * ty + w * (turnSide * ax * 1.1 + ay * 0.6);
          const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        }
        hx = n ? hx + (tx - hx) * 0.07 : tx; hy = n ? hy + (ty - hy) * 0.07 : ty;
        const l = Math.hypot(hx, hy) || 1; hx /= l; hy /= l;
        mid.push({ x, y, nx: -hy, ny: hx, d });
        x += hx * step; y += hy * step;
      }
      if (mid.length < 30) continue;
      for (let k = 0; k < lines; k++) {
        const line: Point[] = [], stop = 2 + 6 * ((k * 5) % 4) / 3, short = k % 2 ? (smoke.plumeThin ?? 0) * (7 + 5 * ((k * 3) % 4)) : 0;
        for (const m of mid) {
          if (short > 0 && m.d > -short) break;
          // Wide out by the edge (1.7 gaps apart), closing to 1 gap apart by the figure.
          const off = (k - (lines - 1) / 2) * gap * (1 + 0.7 * smooth(-m.d / far)), q = { x: m.x + m.nx * off, y: m.y + m.ny * off };
          if (q.x < limit.x0 || q.x > limit.x1 || q.y < limit.y0 || q.y > limit.y1 || insideOf(q.x, q.y) > stop) { if (line.length) break; continue; }
          line.push(q);
        }
        if (pathLength(line) >= 12) streams.push(line);
      }
    }
    // The rest of the smoke gives way: a clear lane each side of a plume outside the form, just the pen's gap inside it.
    const lane = new Clearance(Math.max(gap, smoke.plumeLane), 0.5), close = new Clearance(gap, 0.3);
    for (const line of streams) { lane.add(line); close.add(line); }
    const clear = (q: Point) => !(insideOf(q.x, q.y) > 0.5 ? close.near(q) : lane.near(q));
    const still: Stroke[] = [];
    for (const s of strokes) {
      if (s.kind === 'seam' || s.line.every(clear)) { still.push(s); continue; }
      for (const run of keepAlong(s.line, clear, 0.3)) if (pathLength(run) >= 0.8) still.push({ kind: s.kind, line: run });
    }
    strokes.length = 0;
    strokes.push(...still, ...streams.map(line => ({ kind: 'flow' as const, line })));
  }
  if (smoke) {
    // A hatch line that reached the silhouette goes on as a streamline: first the way it was going, then along the levels.
    const taken = new Clearance(o.minGap, 0.3);
    for (const s of strokes) if (s.kind === 'contour') taken.add(s.line);
    const along = (x: number, y: number): [number, number] => {
      const c = near(x, y), h = 0.4, gx = fieldAt(x + h, y, c, 1, 0) - fieldAt(x - h, y, c, 1, 0), gy = fieldAt(x, y + h, c, 1, 0) - fieldAt(x, y - h, c, 1, 0), l = Math.hypot(gx, gy) || 1;
      return [-gy / l, gx / l];
    };
    const share = smoke.streamShare ?? 1;
    for (const end of ends) {
      if (insideOf(end.at.x, end.at.y) > 1.2 || (share < 1 && rng() >= share)) continue;
      let hx = end.at.x - end.from.x, hy = end.at.y - end.from.y;
      const l0 = Math.hypot(hx, hy);
      if (l0 < 1e-6) continue;
      hx /= l0; hy /= l0;
      const reach = smoke.stream * (0.35 + 0.9 * rng()), line: Point[] = [{ ...end.at }], step = 0.6;
      let x = end.at.x, y = end.at.y;
      for (let s = 0; s < reach; s += step) {
        const [tx, ty] = along(x, y), sign = tx * hx + ty * hy < 0 ? -1 : 1, k = 0.06 + 0.3 * Math.min(1, s / 10);
        hx += (sign * tx - hx) * k; hy += (sign * ty - hy) * k;
        const l = Math.hypot(hx, hy) || 1; hx /= l; hy /= l;
        x += hx * step; y += hy * step;
        if (x < limit.x0 || x > limit.x1 || y < limit.y0 || y > limit.y1 || insideOf(x, y) > 0.3 || (s > 1.2 && taken.near({ x, y }))) break;
        line.push({ x, y });
      }
      if (pathLength(line) >= 2.5) { strokes.push({ kind: 'flow', line }); taken.add(line); }
    }
  }

  // Broken into strokes; the gaps longer the further out in the smoke.
  const out: Stroke[] = [];
  for (const s of strokes) {
    // (A plume's lines run five times as long between gaps, and their gaps do not lengthen: they are the long strokes in the texture.)
    // (In a darkening zone the gaps grow too, toward `bareMm`.)
    const longer = (p: Point) => (o.thinner && s.kind !== 'flow' ? 1 + Math.min(1, Math.max(0, o.thinner(p.x, p.y))) * (Math.max(o.gapMm, Math.min(bare, 2 * o.gapMm)) / o.gapMm - 1) : 1);
    const pieces = s.kind === 'seam' ? [s.line] : inStrokes(s.line, o.strokeMm * (s.kind === 'flow' ? 5 : 1), o.gapMm, rng, p => (s.kind === 'flow' ? 1 : 1 + (smoke ? smoke.loosen * (1 - near(p.x, p.y)) : 0)) * longer(p));
    for (const piece of pieces) if (pathLength(piece) >= (s.kind === 'seam' ? 0.8 : o.minRun)) out.push(s.extra ? { kind: s.kind, line: straightened(piece), extra: true } : { kind: s.kind, line: straightened(piece) });
  }
  const softAt = new Float64Array(count);
  for (let v = 0; v < count; v++) softAt[v] = grid.sample(grid.edge, xs[v], ys[v]) + 0.5;
  return { strokes: out, inside: q => insideOf(q.x, q.y), soft: q => grid.sample(grid.edge, q.x, q.y) + 0.5, softAt, mesh, insideAt: inside };
}
