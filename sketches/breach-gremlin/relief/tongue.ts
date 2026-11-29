import type { Point } from '../../../src/sketch/types.ts';
import { keepAlong, pathLength } from '../../kit/page.ts';
import { isoLines, type SculptMesh } from '../../kit/sculpt.ts';
import { inStrokes, noiseOf } from './smoke.ts';
import type { Steps } from './steps.ts';

/**
 * The tongue's own form, drawn on the gold sheet inside its opening, so the opening reads as a thick, rounded tongue
 * that the portal is in rather than a flat cut-out. Strongest at the opening's edge and at the fold, thinning toward
 * the middle, where the tunnel and the figure are left clear.
 *
 * Hoops: the tongue's cross-sections. Down the hanging part they run across it; on the floor, where it pools left
 * and flops right, they stand up across the floor part (each leaning out from where it lands, `landX`). Each is lifted
 * toward the edges by a round profile (`roundMm` in from the edge, `sag` of that high), so it turns along the edge as it
 * reaches it: the side of a thick tongue going round out of sight. Each hoop runs in from the edge a different way
 * (about `bandMm`, ragged).
 *
 * The fold: the `hem`, where the hanging part bends forward onto the floor, drawn as a crease with its shadow under it.
 * Above it the hanging part's hoops close up over the last `bulgeMm` (the bend turning toward the viewer, foreshortened:
 * the bulge); the texture is strong for `foldMm` either side of it (`fold` as strong as the edge's). `creases` short
 * fold lines run out of the inner corner (`foldAt`) where the flop turns right, `creaseMm` long or so.
 *
 * Caps: the flop's rounded end, and the pool's, each a few lines round the edge (`capRings`) that shorten inward, within
 * `capMm` of the end's point.
 */
export interface TongueTexture {
  on: boolean;
  /** How far in from the opening's edge the hoops reach, about (mm), and how sharply they stop there (1 an even fade; more, a firmer edge to the band). */
  bandMm: number; falloff: number;
  /** Hoops apart along the tongue (mm, on the flat), and the closest two texture lines may run side by side (mm). */
  pitchMm: number; apartMm: number;
  /** How far in from the edge the tongue's side turns (mm): the radius of its rounded sides; and how high a hoop lifts there, as a share of it. */
  roundMm: number; sag: number;
  /** The fold: how strongly its texture shows (0 none, 1 as strong as the edge's), the hem (page mm, left to right), the bulge above it (mm), and how far the fold's texture reaches either side of the hem (mm). */
  fold: number; hem: number[][]; bulgeMm: number; foldMm: number;
  /** Where the tongue lands on the floor (page mm across): the floor's hoops lean out from there. */
  landX: number;
  /** Crease lines out of the inner corner where the flop turns right (page mm), how many, and how long (mm, about). */
  foldAt: [number, number]; creases: number; creaseMm: number;
  /** Rounded ends (page mm, a point at each tip), how far round each its lines reach (mm), and how many lines. */
  caps: number[][]; capMm: number; capRings: number;
  /** Strokes and the gaps between them (mm; 0 leaves lines whole). */
  strokeMm: number; gapMm: number;
  /** The tunnel gives way where the texture is at least this strong (0 to 1; 1: never): the band at the edge reads as tongue, the portal opening inside it. */
  tunnelUnder: number;
  /** How far the hanging part's hoops bow round the figure in the opening (mm at its middle, fading over half again its reach): arched over it above, sagging under it below. */
  bowMm?: number;
}

export interface TongueForm {
  /** The texture's lines: crease and hem first, then the caps, then the hoops (the order to keep them apart in). */
  lines: Point[][];
  /** How strong the texture is at a point (0 to 1): 1 at the opening's edge and on the hem. */
  strength: (q: Point) => number;
  /** The shadow band's hoops (`TongueBand`): those clear of the figure, and those over its bone. */
  band: { free: Point[][]; plate: Point[][] };
}
/**
 * A shadow band drawn with the hoops themselves: where `dark` (0 to 1) rises, the hoops close up, the same curves at
 * `pitchMm` instead of the texture's own pitch, at least `apartMm` apart, each kept as far as the dark reaches it (so
 * the band grades in with staggered ends), and the texture's own hoops hand over to them as gradually. `classify` says
 * where a band line may go: 0 nowhere, 1 freely, 2 over the figure's bone, at `plateShare` of the darkness.
 */
export interface TongueBand { dark: (q: Point) => number; pitchMm: number; apartMm: number; classify: (q: Point) => number; plateShare: number }

/**
 * The texture's lines on the tongue's `mesh` (page mm). `inside` is how far inside the tongue's outline a point is (mm;
 * `insideAt` per vertex), `edge` the inside distance of the opening's visible edge. Lines are kept only where `keep`
 * allows (the opening, off the figure).
 */
export function tongueTexture(mesh: SculptMesh, insideAt: Float64Array, inside: (q: Point) => number, edge: number, o: TongueTexture, keep: (q: Point) => boolean, rng: () => number, minRun: number, around?: { x: number; y: number; r: number }, band?: TongueBand, steps?: Steps): TongueForm {
  const off: TongueForm = { lines: [], strength: () => 0, band: { free: [], plate: [] } };
  if (!o.on) return off;
  const count = mesh.pos.length / 3, noise = noiseOf(rng), apart = o.apartMm;
  // (On the steps there is no one hem: the whole tongue hangs, closing up at every crease.)
  const hem = steps ? [] : [...o.hem].sort((a, b) => a[0] - b[0]);
  /** The hem's height at x (straight between its points, level past its ends). */
  const hemAt = (x: number) => {
    if (!hem.length) return Infinity;
    if (x <= hem[0][0]) return hem[0][1];
    for (let i = 1; i < hem.length; i++) if (x <= hem[i][0]) { const [x0, y0] = hem[i - 1], [x1, y1] = hem[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
    return hem[hem.length - 1][1];
  };
  /** The side's lift: 1 at the opening's edge, falling round a quarter circle to 0 `roundMm` in. */
  const lift = (d: number) => { const t = Math.min(1, Math.max(0, (d - edge) / Math.max(0.5, o.roundMm))); return 1 - Math.sqrt(1 - (1 - t) ** 2); };
  const R = Math.max(0.5, o.bulgeMm), rise = o.sag * o.roundMm;
  /** Down the hanging part (mm, 0 at the hem): even, then closing up over the bulge as the bend turns toward the viewer. */
  const down = (x: number, y: number) => {
    const u = Math.max(0, hemAt(x) - y);
    return u >= R ? -R * Math.PI / 2 - (u - R) : R * Math.asin(1 - u / R) - R * Math.PI / 2;
  };
  // (Round the figure the hoops bow: up over it, down under it, straight past its sides; as if the surface wraps it.)
  const bow = (x: number, y: number) => (around && o.bowMm ? -o.bowMm * Math.exp(-((Math.hypot(x - around.x, y - around.y) / (1.5 * around.r)) ** 2)) * Math.tanh(2 * (y - around.y) / around.r) : 0);
  const fall = (x: number, y: number) => (steps ? steps.along(x, y) : down(x, y)) + rise * lift(inside({ x, y })) + bow(x, y);
  const floor = (x: number, y: number) => x + Math.sign(x - o.landX) * rise * lift(inside({ x, y }));
  const strength = (q: Point) => {
    const e = Math.max(0, inside(q) - edge), atEdge = Math.exp(-((e / Math.max(0.5, o.bandMm)) ** Math.max(0.2, o.falloff)));
    // (Bare on the lips; in a crease's shadow only its own strokes.)
    if (steps && (steps.tone(q) < 0.22 || (q.y > steps.crease(0, q.x) - 11 && steps.tone(q) > 0.62))) return 0;
    return Math.min(1, Math.max(atEdge, steps ? (steps.tone(q) < 0.3 ? 0 : steps.near(q, o.foldMm)) : o.fold * Math.exp(-Math.abs(q.y - hemAt(q.x)) / Math.max(1, o.foldMm))));
  };
  const lines: Point[][] = [];
  const put = (line: Point[], whole = false) => {
    for (const run of keepAlong(line, keep, 0.3)) for (const piece of whole ? [run] : inStrokes(run, o.strokeMm, o.gapMm, rng)) if (pathLength(piece) >= minRun) lines.push(piece);
  };
  const sideways = (line: Point[], d: (k: number) => number) => line.map((q, k) => {
    const b = line[Math.min(line.length - 1, k + 1)], c = line[Math.max(0, k - 1)], l = Math.hypot(b.x - c.x, b.y - c.y) || 1;
    return { x: q.x - (b.y - c.y) / l * d(k), y: q.y + (b.x - c.x) / l * d(k) };
  });

  // The hem: a crease across, where the hanging part bends forward onto the floor, and its shadow just under it over its middle.
  if (hem.length >= 2 && o.fold > 0) {
    const crease: Point[] = [];
    for (let x = hem[0][0]; x <= hem[hem.length - 1][0]; x += 0.5) crease.push({ x, y: hemAt(x) });
    put(crease, true);
    const n = crease.length, shadow = sideways(crease, () => Math.max(apart, 1.3)).slice(Math.floor(n * 0.12), Math.ceil(n * 0.85));
    put(shadow);
  }
  // Creases out of the inner corner, where the flop turns right: a little curved, the first part doubled.
  const [cx, cy] = o.foldAt;
  for (let i = 0; i < Math.round(o.creases); i++) {
    const a0 = Math.PI / 2 + (i + 0.5 + 0.4 * (rng() - 0.5)) / Math.round(o.creases) * Math.PI / 2, len = o.creaseMm * (0.7 + 0.6 * rng()), bow = 0.15 * (rng() < 0.5 ? -1 : 1);
    const line: Point[] = [];
    for (let r = 1; r <= len; r += 0.5) { const a = a0 + bow * Math.sin(Math.PI * r / len); line.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }); }
    put(line, true);
    put(sideways(line.slice(0, Math.floor(line.length * 0.6)), k => Math.max(apart, 1.3) * (1 - 0.3 * k / line.length)), true);
  }

  // The rounded ends: lines round the edge near each tip, the inner ones shorter.
  const caps = o.caps.map(([x, y]) => ({ x, y }));
  if (caps.length && o.capRings > 0) {
    const rings = Math.round(o.capRings), levels = Array.from({ length: rings }, (_, j) => edge + 1.1 + Math.max(apart, 1.3) * (j * 1.25 + 0.12 * j * j));
    for (const line of isoLines(mesh, insideAt, 1, 0, levels)) {
      const reach = o.capMm * (1 - line.index / (rings + 0.6));
      for (const run of keepAlong(line.points.map(sp => ({ x: sp.p[0], y: sp.p[1] })), q => caps.some(c => Math.hypot(q.x - c.x, q.y - c.y) < reach), 0.3)) put(run);
    }
  }

  // The hoops: level lines of each part's field, thinned where they crowd, each kept as far in as its own reach.
  const every = (i: number, k: number) => k > 0 && ((i % k) + k) % k === 0;
  const hoops = (field: (x: number, y: number) => number, part: (q: Point) => boolean, salt: number) => {
    const value = new Float64Array(count), skip = new Float64Array(count), h = 0.35;
    for (let v = 0; v < count; v++) {
      const x = mesh.pos[3 * v], y = mesh.pos[3 * v + 1];
      value[v] = field(x, y);
      const g = Math.hypot(field(x + h, y) - field(x - h, y), field(x, y + h) - field(x, y - h)) / (2 * h), gap = o.pitchMm / Math.max(1e-6, g);
      skip[v] = gap >= apart ? 1 : gap * 2 >= apart ? 2 : gap * 4 >= apart ? 4 : gap * 8 >= apart ? 8 : 0;
    }
    for (const line of isoLines(mesh, value, o.pitchMm, rng() * o.pitchMm)) {
      let run: Point[] = [];
      const flush = () => { if (run.length >= 2) put(run); run = []; };
      const jitter = rng();
      for (const sp of line.points) {
        const q = { x: sp.p[0], y: sp.p[1] }, sa = skip[sp.a ?? 0], sb = skip[sp.b ?? 0], s = sa && sb ? Math.max(sa, sb) : 0;
        // (Each hoop's reach in from the edge wanders along it, so its two sides, and its neighbours, stop at different depths.)
        const reach = Math.min(0.97, Math.max(0.03, 0.5 + 0.75 * noise(salt + line.index * 0.45 + 0.3 * jitter, (q.x + q.y) / 26)));
        // (In a shadow band they hand over to its closer hoops, each at its own point.)
        const handed = band ? band.dark(q) > Math.min(0.95, Math.max(0.15, 0.55 + 0.6 * noise(salt + 77 + line.index * 0.31, (q.x - q.y) / 17))) : false;
        if (part(q) && every(line.index, s) && strength(q) > reach && !handed) run.push(q); else flush();
      }
      flush();
    }
  };
  // (Each stops a pen's gap short of the hem, which is drawn.)
  const clear = Math.max(apart, 1.3);
  hoops(fall, q => q.y < hemAt(q.x) - clear, 0);
  hoops(floor, q => q.y > hemAt(q.x) + clear * 1.6, 57);
  // The shadow band: the same curves, closer, long strokes, graded in by the dark.
  const free: Point[][] = [], plate: Point[][] = [];
  const bandHoops = (B: TongueBand, field: (x: number, y: number) => number, part: (q: Point) => boolean, salt: number) => {
    const value = new Float64Array(count), skip = new Float64Array(count), h = 0.35;
    for (let v = 0; v < count; v++) {
      const x = mesh.pos[3 * v], y = mesh.pos[3 * v + 1];
      value[v] = field(x, y);
      const g = Math.hypot(field(x + h, y) - field(x - h, y), field(x, y + h) - field(x, y - h)) / (2 * h), gap = B.pitchMm / Math.max(1e-6, g);
      skip[v] = gap >= B.apartMm ? 1 : gap * 2 >= B.apartMm ? 2 : gap * 4 >= B.apartMm ? 4 : 0;
    }
    for (const line of isoLines(mesh, value, B.pitchMm, rng() * B.pitchMm)) {
      let run: Point[] = [], cls = 0;
      const flush = () => { if (run.length >= 2) for (const piece of inStrokes(run, o.strokeMm * 1.6, o.gapMm, rng)) if (pathLength(piece) >= minRun) (cls === 2 ? plate : free).push(piece); run = []; };
      for (const sp of line.points) {
        const q = { x: sp.p[0], y: sp.p[1] }, sa = skip[sp.a ?? 0], sb = skip[sp.b ?? 0], k = sa && sb ? Math.max(sa, sb) : 0, c = B.classify(q);
        const reach = Math.min(0.97, Math.max(0.04, 0.5 + 0.7 * noise(salt + line.index * 0.41, (q.x + q.y) / 19)));
        const ok = c > 0 && part(q) && every(line.index, k) && B.dark(q) * (c === 2 ? B.plateShare : 1) > reach;
        if (ok && run.length && c !== cls) { const last = run[run.length - 1]; flush(); run.push(last); }
        if (ok) { cls = c; run.push(q); } else flush();
      }
      flush();
    }
  };
  if (band) { bandHoops(band, fall, q => q.y < hemAt(q.x) - clear, 600); bandHoops(band, floor, q => q.y > hemAt(q.x) + clear * 1.6, 700); }
  return { lines, strength, band: { free, plate } };
}

/**
 * Light on the tongue, value-true on the gold sheet (more Micron is darker): one light, from `from` (a direction across
 * and down the sheet: the upper left, as on the gremlin). The flank away from it darkens (`flank`, drawn by the hoops
 * themselves: see `TongueBand`) all but a rim `rimMm` wide right at the edge, where reflected light lifts it by
 * `rimLight`; `zones` darken where the form turns under (beneath the drape over the lip, the bend onto the floor, the
 * foot's lower edge), as `front.shade` zones do (`region`, `strength`, `feather`, `mirror`). The whole is `strength`
 * strong. The zones are drawn with the tongue's own texture: a second direction, crossing the hoops, of
 * lines along the tongue (down the hanging part, fanning with its width so they follow both its edges; slanting across
 * the part lying on the floor), about `pitchMm` apart, each kept as far as the dark reaches it, so the darker, the more of
 * them.
 */
export interface TongueLight {
  on: boolean; from: [number, number]; rimMm: number; rimLight: number; strength: number; pitchMm: number;
  /**
   * The flank away from the light: a band `widthMm` wide in from the window's edge on that side, darkening smoothly
   * toward the edge (by the hoops closing up to `pitchMm`; `TongueBand`). `over`: where it may lie besides the tunnel
   * and the ghost: `tunnel` nowhere else; `bone` over the figure's bone too, at `boneShare` of its darkness (its
   * outline, teeth, sockets, spine and their halos stay clean).
   */
  flank: { widthMm: number; pitchMm: number; over: 'tunnel' | 'bone'; boneShare: number };
  zones: { name: string; region: number[][]; strength: number; feather: number; mirror?: boolean }[];
}

/**
 * The light's lines on the tongue's `mesh`: `ring` its outline, `hem` the bend onto the floor (points, page mm; as
 * `TongueTexture.hem`), `zones` the darkness of the named zones at a point. Kept where `keep` allows; at least
 * `apartMm` apart, broken into strokes as the texture is.
 */
export function tongueLight(mesh: SculptMesh, inside: (q: Point) => number, edge: number, ring: Point[], hem: number[][], o: TongueLight, zones: (q: Point) => number, keep: (q: Point) => boolean, rng: () => number, minRun: number, apartMm: number, strokeMm: number, gapMm: number): { lines: Point[][]; dark: (q: Point) => number; flank: (q: Point) => number } {
  const none = { lines: [], dark: () => 0, flank: () => 0 };
  if (!o.on || o.strength <= 0 || ring.length < 3) return none;
  // The outline's extent along each row (every half millimetre down).
  const ys = ring.map(q => q.y), y0 = Math.min(...ys), y1 = Math.max(...ys), step = 0.5, rows = Math.ceil((y1 - y0) / step) + 1, xl = new Float64Array(rows).fill(NaN), xr = new Float64Array(rows).fill(NaN);
  for (let j = 0; j < rows; j++) {
    const y = y0 + j * step;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if ((a.y - y) * (b.y - y) > 0 || a.y === b.y) continue;
      const x = a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
      if (Number.isNaN(xl[j]) || x < xl[j]) xl[j] = x;
      if (Number.isNaN(xr[j]) || x > xr[j]) xr[j] = x;
    }
  }
  const rowOf = (y: number) => Math.min(rows - 1, Math.max(0, Math.round((y - y0) / step)));
  const hemPts = [...hem].sort((a, b) => a[0] - b[0]);
  const hemAt = (x: number) => {
    if (!hemPts.length) return Infinity;
    if (x <= hemPts[0][0]) return hemPts[0][1];
    for (let i = 1; i < hemPts.length; i++) if (x <= hemPts[i][0]) { const [a, b] = [hemPts[i - 1], hemPts[i]]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); }
    return hemPts[hemPts.length - 1][1];
  };
  const smooth = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };
  const darkSide = o.from[0] <= 0 ? 1 : -1;
  /** How dark the flank is at a point (0 lit to 1): from the band's inner side to the window's edge, less the rim. */
  const flank = (q: Point) => {
    const j = rowOf(q.y), l = xl[j], r = xr[j];
    if (!(Number.isFinite(l) && Number.isFinite(r) && r - l > 1)) return 0;
    const fromDark = (darkSide > 0 ? r - q.x : q.x - l) - edge, w = Math.max(1, o.flank.widthMm);
    let f = smooth((w - Math.max(0, fromDark)) / w);
    if (fromDark < o.rimMm) f *= 1 - o.rimLight * (1 - Math.max(0, fromDark) / Math.max(0.1, o.rimMm));
    return o.strength * f;
  };
  /** How dark the zones make a point (0 lit to 1): what the crossing lines draw. */
  const dark = (q: Point) => o.strength * zones(q);
  // The second direction: down the hanging part, lines at equal shares of its width (so they follow both edges); along the floor where it lies there.
  const count = mesh.pos.length / 3, nominal = 70;
  const hanging = (x: number, y: number) => { const j = rowOf(y), l = xl[j], r = xr[j]; if (!(r - l > 1)) return 0; return Math.min(1, Math.max(0, (x - l) / (r - l))) * nominal; };
  // (On the floor they slant, so they cross the floor's hoops even where those turn along its lower edge.)
  const floor = (x: number, y: number) => y + 0.6 * x;
  const noise = noiseOf(rng), lines: Point[][] = [];
  const reachOf = (salt: number, q: Point) => Math.min(0.97, Math.max(0.05, 0.5 + 0.7 * noise(salt, (q.x + q.y) / 21)));
  const every = (i: number, k: number) => k > 0 && ((i % k) + k) % k === 0;
  const family = (field: (x: number, y: number) => number, part: (q: Point) => boolean, salt: number) => {
    const value = new Float64Array(count), skip = new Float64Array(count), h = 0.35;
    for (let v = 0; v < count; v++) {
      const x = mesh.pos[3 * v], y = mesh.pos[3 * v + 1];
      value[v] = field(x, y);
      const g = Math.hypot(field(x + h, y) - field(x - h, y), field(x, y + h) - field(x, y - h)) / (2 * h), gap = o.pitchMm / Math.max(1e-6, g);
      skip[v] = gap >= apartMm ? 1 : gap * 2 >= apartMm ? 2 : gap * 4 >= apartMm ? 4 : gap * 8 >= apartMm ? 8 : 0;
    }
    for (const line of isoLines(mesh, value, o.pitchMm, rng() * o.pitchMm)) {
      let run: Point[] = [];
      const flush = () => { if (run.length >= 2) for (const r of keepAlong(run, keep, 0.3)) for (const piece of inStrokes(r, strokeMm, gapMm, rng)) if (pathLength(piece) >= minRun) lines.push(piece); run = []; };
      for (const sp of line.points) {
        const q = { x: sp.p[0], y: sp.p[1] }, sa = skip[sp.a ?? 0], sb = skip[sp.b ?? 0], k = sa && sb ? Math.max(sa, sb) : 0;
        if (part(q) && inside(q) > edge - 4 && every(line.index, k) && dark(q) > reachOf(salt + line.index * 0.53, q)) run.push(q); else flush();
      }
      flush();
    }
  };
  family(hanging, q => q.y < hemAt(q.x) - 1.5, 300);
  family(floor, q => q.y > hemAt(q.x) + 2.4, 400);
  return { lines, dark, flank };
}
