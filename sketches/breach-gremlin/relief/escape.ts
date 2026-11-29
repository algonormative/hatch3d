import type { Point, SketchContext } from '../../../src/sketch/types.ts';
import { reliefLines, type ReliefMap } from '../../breach-triptych/ka-trace/behind.ts';
import { Clearance, densify, insideRing, keepAlong, pathLength, type Rect } from '../../kit/page.ts';
import { goneOver, scratched } from './scratch.ts';
import { distanceTo, inStrokes, noiseOf } from './smoke.ts';

/**
 * What the black sheet hides: the howling skeleton whole, filling the gold sheet to the trim, its two fists hammering at
 * the sheet from inside it and the sheet breaking where they land. Through the window only its skull and neck show (those
 * are the portal's, drawn in `sketch.ts`); no part of a hand lies under any window. Drawn as the portal's skull is:
 * outline, shadows filled with hatching, plates of lines bending over the bone. Round it the same swirl, running out to
 * the trim. `full-lines.py` reads the outline, the shadows and the contours round the fists off the clay.
 */
export interface EscapeParams {
  on: boolean;
  plates: { plateMm: number; pitchMm: number; cross: number; contours: number; bare: number; bend: number; toneSpread: number; light: number; minRun: number };
  /** Rows in the shadows (mm apart), and their slant (radians). */
  shadePitch: number; shadeLean: number;
  /** Paper kept bare round the figure (mm). */
  haloMm: number;
  /** Bone brighter than this (0 to 1) is left bare; and on the fists. */
  bareAbove: number; bareFist: number;
  /** The sheet breaking: cracks out of each fist, how long (mm), how jagged (radians a kink), how often one forks, and how many arcs of broken sheet join neighbours. */
  cracks: { count: number; lengthMm: [number, number]; jag: number; fork: number; arcs: number; /** The tear's width where it leaves the fist (mm), tapering to nothing: bare paper, the dark either side. */ widthMm: number };
  /** The blow's rings, hugging the fist: how many, and their strokes (the gaps open out with each ring). */
  shock: { count: number; strokeMm: number; gapMm: number };
  /**
   * The scratching, which makes the contrast: rough strokes laid until each patch of the sheet is as dark as asked (the
   * share inked over 6 mm, Micron at its real width). `near` right against the figure and `fist` round the fists, falling
   * to `far` over `reachMm`; `bone` in the bone's darkest tone, nothing above `bareAbove`; `shadow` in its shadows. `passes`:
   * times an outline is gone over (a fist's once more), each wandering by `wanderMm`.
   */
  scratch: { near: number; far: number; fist: number; reachMm: number; bone: number; shadow: number; haloMm: number; tries: number; passes: number; wanderMm: number; penMm: number; /** The most any 10 mm patch is taken to. */ cap: number };
  /** In the window: bone brighter than `bareAbove` goes bare; its shadows and the tunnel are scratched this dark, the tunnel out to the window's very edge, easing to `footShare` of it below `foot` (page mm). */
  window: { bareAbove: number; shadow: number; /** The most a 10 mm patch may be inked in its shadows (sockets, mouth): over the sheet's limit, on purpose. */ cap: number; tunnel: number; /** The teeth's cast shadow, as a share of `tunnel`. */ band: number; foot: number; footShare: number; /** The swirl carried over the window's edge onto the tongue's black rim, in silver: how bright at the edge, and how fast it dies away toward the tongue's outline (a power). */ rim: number; rimFall: number };
  /** The swirl: arms per family (each further ring of the sheet takes another family), their slant (radians off radial), strokes and gaps. */
  swirl: { arms: number; slant: number; from: number; wobble: number; strokeMm: number; gapMm: number; apartMm: number; /** How near the small windows (eyes, crown, pixels) it and the tears come (mm). */ windowMm: number };
}
export interface FullLines { outline: number[][][]; shadows: number[][][]; shock: { at: [number, number]; rings: { mm: number; lines: number[][][] }[] }[]; fists: number[][][][] }
/** The drawing in the order it is kept: the figure's own lines, then the break, then its texture, then the swirl; and the fists' rings. */
export interface Escape { first: Point[][]; broken: Point[][]; texture: Point[][]; swirl: Point[][]; /** Gone over on purpose: kept whatever lies beside it. */ heavy: Point[][]; /** (`deep`: the window's shadows alone, up to their own limit; otherwise all but them.) */ scratch: (base: Point[][], deep?: boolean) => Point[][]; /** Whether a rough line belongs to the window's shadows or their edges. */ isDeep: (line: Point[]) => boolean }

/** What shows in the window, for the scratching to take in too: its deliberate lines, where it is, how dark a place is asked to be there, whether it is a shadow, and which lines may cross which. */
export interface Seen { lines: Point[][]; in: (q: Point) => boolean; asked: (q: Point) => number; shadow: (q: Point) => boolean; /** Which way strokes run there (the tongue on the steps), where not round the swirl. */ way?: (q: Point) => number | undefined }

/** The spine, which runs on out of the window: its bones (closed, in page mm) and the strokes between them. */
export interface Spine { rings: Point[][]; marks: Point[][] }

interface Shape { ring: Point[]; box: Rect }
const shapeOf = (line: number[][]): Shape => { const ring = line.map(([x, y]) => ({ x, y })), xs = ring.map(q => q.x), ys = ring.map(q => q.y); return { ring, box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } }; };
const has = (s: Shape, q: Point) => q.x > s.box.x0 && q.x < s.box.x1 && q.y > s.box.y0 && q.y < s.box.y1 && insideRing(s.ring, q);
/** In an odd number of the shapes (holes are shapes of their own). */
const inAll = (shapes: Shape[], q: Point) => { let n = 0; for (const s of shapes) if (has(s, q)) n++; return n % 2 === 1; };

export function escapeLines(ctx: SketchContext, raw: ReliefMap, spread: (map: ReliefMap) => ReliefMap, lines: FullLines, o: EscapeParams, vp: Point, limit: Rect, outside: (q: Point) => boolean, figureOff: (q: Point) => boolean, swirlOff: (q: Point) => boolean, seen: Seen, spine: Spine, apart: number, minRun: number, rngOf: (id: string) => () => number): Escape {
  const spineShapes = spine.rings.map(ring => shapeOf(ring.map(q => [q.x, q.y]))), onSpine = (q: Point) => spineShapes.some(s => has(s, q)), clayOutline = lines.outline.map(shapeOf), outline = [...clayOutline, ...spineShapes], shadows = lines.shadows.map(shapeOf), fists = lines.fists.flat().map(shapeOf);
  const inForm = (q: Point) => inAll(clayOutline, q) || onSpine(q), inShadow = (q: Point) => inAll(shadows, q);
  let windowOff = figureOff;
  // (Outside the window, in it, or across its edge.)
  let seeing = false, across = false;
  const keep = (q: Point) => (across ? seen.in(q) || (outside(q) && windowOff(q)) : seeing ? seen.in(q) : outside(q) && windowOff(q));
  const clipped = (line: Point[], okay: (q: Point) => boolean, least = minRun) => keepAlong(line, q => q.x > limit.x0 && q.x < limit.x1 && q.y > limit.y0 && q.y < limit.y1 && keep(q) && okay(q), 0.3).filter(run => pathLength(run) >= least);
  const always = () => true, dense = (ring: Point[]) => densify(ring, 0.5);

  const onFist = (q: Point) => fists.some(f => has(f, q));
  // The figure: its outline and its shadows' edges, then the shadows filled.
  const first: Point[][] = [], drawn = new Clearance(0.95, 0.3), edges = new Clearance(0.6, 0.3);
  for (const s of [...outline, ...shadows]) { const line = dense(s.ring); drawn.add(line); edges.add(line); first.push(...clipped(line, always)); }
  for (const mark of spine.marks) first.push(...clipped(mark, always));
  const X = o.scratch, heavy: Point[][] = [], rngH = rngOf('escape-heavy');
  const goOver = (line: Point[], times: number, okay: (q: Point) => boolean) => heavy.push(...goneOver(line, times, X.wanderMm, rngH, l => clipped(l, okay, 2)));
  const byFist = (q: Point) => fists.some(f => q.x > f.box.x0 - 1 && q.x < f.box.x1 + 1 && q.y > f.box.y0 - 1 && q.y < f.box.y1 + 1);
  for (const s of outline) { goOver(s.ring, X.passes, always); goOver(s.ring, 1, byFist); }
  seeing = true;
  // (Not the crumbs a slice leaves: gone over, they only smudge.)
  for (const line of seen.lines) if (pathLength(line) >= 3) goOver(line, X.passes - 1, always);
  seeing = false;
  for (const s of shadows) goOver(s.ring, s.ring.some(onFist) ? X.passes : X.passes - 1, always);
  const reach = Math.hypot(limit.x1 - limit.x0, limit.y1 - limit.y0) / 2, cx = (limit.x0 + limit.x1) / 2, cy = (limit.y0 + limit.y1) / 2, c = Math.cos(o.shadeLean), s = Math.sin(o.shadeLean), pitch = Math.max(o.shadePitch, apart + 0.05);
  for (let v = -reach; v <= reach; v += pitch) {
    const row = [{ x: cx - reach * c - v * s, y: cy - reach * s + v * c }, { x: cx + reach * c - v * s, y: cy + reach * s + v * c }];
    for (const run of clipped(row, q => inShadow(q) && !edges.near(q))) first.push(run);
    // (Crossed on the fists: their creases are the darkest on the sheet.)
    const cross = [{ x: cx + reach * s - v * c, y: cy - reach * c - v * s }, { x: cx - reach * s - v * c, y: cy + reach * c - v * s }];
    for (const run of clipped(cross, q => onFist(q) && inShadow(q) && !edges.near(q))) heavy.push(run);
  }

  // The bone, in plates as the skull's.
  const cells = atob(raw.data), toneAt = (q: Point) => { const i = Math.floor((q.x - raw.x0) / raw.cell), j = Math.floor((q.y - raw.y0) / raw.cell); return i < 0 || j < 0 || i >= raw.w || j >= raw.h ? 0 : cells.charCodeAt(j * raw.w + i) / 255; };
  const T = o.plates, texture: Point[][] = [];
  const salted: SketchContext = { ...ctx, random: id => ctx.random(`escape:${id}`) };
  for (const d of reliefLines(salted, spread(raw), { plateMm: T.plateMm, pitchMm: Math.max(T.pitchMm, apart), cross: T.cross, contours: T.contours, bare: T.bare, bend: T.bend, swing: 1 })) {
    if (d.rank === 0.8) continue;
    texture.push(...clipped(d.line, q => inForm(q) && !inShadow(q) && !drawn.near(q) && toneAt(q) < (onFist(q) ? o.bareFist : o.bareAbove), T.minRun));
  }

  windowOff = swirlOff;
  // The sheet breaking round each fist: rings hugging it, and cracks running out, to the figure or the trim.
  const halo = new Clearance(o.haloMm, 0.4);
  for (const f of outline) halo.add(dense(f.ring));
  const off = (q: Point) => !inForm(q) && !halo.near(q);
  const tears: Shape[] = [], broken: Point[][] = [], cracked = new Clearance(1.7, 0.4), blows = lines.shock.map(b => ({ x: b.at[0], y: b.at[1] }));
  const mine = (q: Point, n: number) => blows.every((b, m) => m === n || Math.hypot(q.x - b.x, q.y - b.y) > Math.hypot(q.x - blows[n].x, q.y - blows[n].y));
  blows.forEach((b, n) => {
    const rng = rngOf(`escape-cracks-${n}`), K = o.cracks, rays: { angle: number; line: Point[] }[] = [];
    const grow = (from: Point, angle: number, length: number): Point[] => {
      const line = [from]; let { x, y } = from, a = angle, d = 0;
      while (d < length) { const l = Math.min(length - d, 6 + 13 * rng()); a = angle + (rng() - 0.5) * 2 * K.jag; x += Math.cos(a) * l; y += Math.sin(a) * l; line.push({ x, y }); d += l; }
      return line;
    };
    // A tear: a jagged spike, widest at the fist, its two sides broken on their own, filled with lines running down it.
    const tear = (line: Point[], width: number) => {
      const d = densify(line, 0.5), total = pathLength(d), out0 = d.findIndex(off), salt = rng() * 900, bite = noiseOf(rngOf(`escape-tear-${n}-${salt.toFixed(3)}`));
      const start = Math.max(0, out0), run = total - start * 0.5;
      if (out0 < 0 || run < 8) return;
      const at = (i: number, offset: number): Point => { const p = d[Math.max(0, i - 2)], q = d[Math.min(d.length - 1, i + 2)], l = Math.hypot(q.x - p.x, q.y - p.y) || 1; return { x: d[i].x - (q.y - p.y) / l * offset, y: d[i].y + (q.x - p.x) / l * offset }; };
      const half = (i: number, side: number) => width / 2 * Math.max(0, 1 - (i - start) * 0.5 / (0.94 * run)) * (1 + 0.4 * bite(i / 7 + 40 * side, 3 * side));
      const open = (i: number) => half(i, 1) + half(i, -1) > apart + 0.1;
      const sides: Point[][] = [];
      for (const side of [1, -1]) { const edge: Point[] = []; for (let i = start; i < d.length && open(i); i++) edge.push(at(i, side * half(i, side))); if (edge.length > 2) { put(edge); goOver(edge, 1, q => off(q) && mine(q, n)); sides.push(edge); } }
      if (sides.length === 2) { const ring = [...sides[0], ...[...sides[1]].reverse(), sides[0][0]]; tears.push(shapeOf(ring.map(q => [q.x, q.y]))); }
      const stop = (() => { for (let i = start; i < d.length; i++) if (!open(i)) return i; return d.length; })();
      if (stop < d.length - 2) put(d.slice(Math.max(start, stop - 1)));
      cracked.add(d);
    };
    const put = (line: Point[]) => { for (const run of clipped(line, q => off(q) && mine(q, n), 2)) { broken.push(run); cracked.add(run); } };
    for (let i = 0; i < K.count; i++) {
      const angle = (i + 0.5 * rng()) / K.count * 2 * Math.PI, length = K.lengthMm[0] + (K.lengthMm[1] - K.lengthMm[0]) * rng() ** 1.4, line = grow(b, angle, 30 + length);
      rays.push({ angle, line }); tear(line, K.widthMm * (0.6 + 0.6 * rng()));
      if (rng() < K.fork) { const k = Math.min(line.length - 1, 4 + Math.floor(rng() * 4)); tear(grow(line[k], angle + (rng() < 0.5 ? -1 : 1) * (0.5 + 0.4 * rng()), length * 0.45), K.widthMm * 0.45); }
    }
    // Arcs: straight breaks from one crack to the next, at about the same distance out.
    const onRay = (line: Point[], r: number): Point | undefined => { for (let i = 1; i < line.length; i++) { const r0 = Math.hypot(line[i - 1].x - b.x, line[i - 1].y - b.y), r1 = Math.hypot(line[i].x - b.x, line[i].y - b.y); if (r0 <= r && r1 >= r) { const t = (r - r0) / (r1 - r0 || 1); return { x: line[i - 1].x + t * (line[i].x - line[i - 1].x), y: line[i - 1].y + t * (line[i].y - line[i - 1].y) }; } } return undefined; };
    for (let k = 0; k < K.arcs; k++) {
      const r = 50 + k * 17 + 4 * rng();
      rays.forEach((ray, i) => { if (rng() < 0.45) return; const p = onRay(ray.line, r + 5 * (rng() - 0.5)), q = onRay(rays[(i + 1) % rays.length].line, r + 7 * (rng() - 0.5)); if (p && q) put([p, q]); });
    }
    const rngS = rngOf(`escape-shock-${n}`);
    lines.shock[n].rings.slice(0, o.shock.count).forEach((ring, k) => {
      for (const line of ring.lines) for (const run of clipped(line.map(([x, y]) => ({ x, y })), q => off(q) && !cracked.near(q), 2)) broken.push(...inStrokes(run, o.shock.strokeMm / (1 + 0.28 * k), o.shock.gapMm * (1 + 0.8 * k), rngS).filter(p => pathLength(p) >= 1.6));
    });
  });

  // The swirl: spirals round the vanishing point, out to the trim, thickening family by family as they spread.
  const W = o.swirl, swirl: Point[][] = [], noise = noiseOf(rngOf('escape-swirl')), rngW = rngOf('escape-swirl-strokes'), far = 2 * reach, tan = Math.tan(W.slant);
  const ringOff = new Clearance(1.5, 0.4);
  for (const line of broken) ringOff.add(line);
  const spaced = new Clearance(W.apartMm, 0.5);
  for (let family = 0, arms = W.arms, r0 = W.from; r0 < far && family < 5; family++, r0 *= 1.7) {
    for (let i = 0; i < arms; i++) {
      const a0 = (i + (family ? 0.5 : 0)) / arms * 2 * Math.PI, line: Point[] = [];
      for (let r = r0; r < far; r += 0.6) {
        const a = a0 + tan * Math.log(r / W.from), w = W.wobble * noise(r / 40 + 13 * family, a0 * 5);
        line.push({ x: vp.x + r * Math.cos(a + w), y: vp.y + r * Math.sin(a + w) });
      }
      const fresh = clipped(line, q => off(q) && !ringOff.near(q) && !tears.some(t => has(t, q)) && !spaced.near(q), 2.4);
      for (const run of fresh) { const strokes = inStrokes(run, W.strokeMm, W.gapMm, rngW).filter(p => pathLength(p) >= 2.4); swirl.push(...strokes); }
      for (const run of fresh) spaced.add(run);
    }
    if (family) arms *= 2;
  }

  // The scratching: strokes tried at random all over, each laid only while the patch round it is lighter than its tone asks.
  const scratch = (base: Point[][], deep = false): Point[][] => {
    // How far each place is from the figure, and from a fist.
    const dw = Math.ceil((limit.x1 - limit.x0) / 0.5), dh = Math.ceil((limit.y1 - limit.y0) / 0.5), on = new Uint8Array(dw * dh), onF = new Uint8Array(dw * dh), shade = new Uint8Array(dw * dh), torn = new Uint8Array(dw * dh);
    for (let j = 0; j < dh; j++) for (let i = 0; i < dw; i++) { const q = { x: limit.x0 + (i + 0.5) * 0.5, y: limit.y0 + (j + 0.5) * 0.5 }, k = j * dw + i; on[k] = inForm(q) ? 1 : 0; onF[k] = on[k] && onFist(q) ? 1 : 0; shade[k] = on[k] && inShadow(q) ? 1 : 0; torn[k] = tears.some(t => has(t, q)) ? 1 : 0; }
    const dForm = distanceTo(on, dw, dh), dFist = distanceTo(onF, dw, dh), at = (q: Point) => Math.min(dh - 1, Math.max(0, Math.floor((q.y - limit.y0) * 2))) * dw + Math.min(dw - 1, Math.max(0, Math.floor((q.x - limit.x0) * 2)));
    const asked = (q: Point): number => {
      const k = at(q);
      if (torn[k]) return 0;
      if (on[k]) { if (shade[k]) return X.shadow; if (onSpine(q)) return 0; const t = toneAt(q), lim = onF[k] ? o.bareFist : o.bareAbove; return t >= lim ? 0 : X.bone * (1 - t / lim) ** 0.7; }
      const d = Math.sqrt(dForm[k]) / 2, f = Math.sqrt(dFist[k]) / 2;
      return d < X.haloMm ? 0 : Math.max(X.far + (X.near - X.far) * Math.exp(-d / X.reachMm), X.far + (X.fist - X.far) * Math.exp(-((f / (2.2 * X.reachMm)) ** 2)));
    };
    const rng = rngOf(deep ? 'escape-deep' : 'escape-scratch'), blowNear = (q: Point) => { let best = blows[0], d = Infinity; for (const b of blows) { const e = Math.hypot(q.x - b.x, q.y - b.y); if (e < d) { d = e; best = b; } } return { b: best, d }; };
    return scratched({
      box: limit, base: [{ lines: base, width: X.penMm }], penMm: X.penMm, tries: X.tries, cap: deep ? o.window.cap : X.cap, rng,
      asked: q => { seeing = seen.in(q); if (deep !== (seeing && seen.shadow(q))) return 0; return seeing ? seen.asked(q) : outside(q) ? asked(q) : 0; },
      mark: q => {
        const k = at(q), dim = seeing && seen.shadow(q), onBone = !seeing && on[k] === 1, watching = seeing;
        let angle: number, length: number;
        if (dim) { angle = (rng() < 0.75 ? -0.9 : 1.7) + (rng() - 0.5) * 0.5; length = 3 + 7 * rng(); } else if (onBone) {
          // Across the light: along the bone's own form.
          const gx = toneAt({ x: q.x + 1.5, y: q.y }) - toneAt({ x: q.x - 1.5, y: q.y }), gy = toneAt({ x: q.x, y: q.y + 1.5 }) - toneAt({ x: q.x, y: q.y - 1.5 });
          angle = (shade[k] ? (rng() < 0.5 ? 0.6 : -0.9) : Math.atan2(gx, -gy) + (rng() < 0.25 ? 1.2 : 0)) + (rng() - 0.5) * 0.7; length = 2.5 + 5 * rng();
        } else {
          // Along the swirl; round a fist, straight out of it; now and then across.
          const { b, d } = blowNear(q);
          angle = !watching && rng() < Math.exp(-((d / 95) ** 4)) ? Math.atan2(q.y - b.y, q.x - b.x) : Math.atan2(q.y - vp.y, q.x - vp.x) + W.slant;
          const way = watching ? seen.way?.(q) : undefined;
          if (way !== undefined) angle = way;
          angle += (rng() - 0.5) * 0.45 + (rng() < 0.16 ? 1.1 : 0); length = way !== undefined ? 3 + 6 * rng() : watching ? 4 + 10 * rng() : 6 + 14 * rng();
        }
        // (The dark runs on over the window's edge: one ground, the tongue laid on it.)
        if (!dim && !onBone) return { angle, length, runs: line => { across = true; const runs = clipped(line, p => (seen.in(p) ? seen.asked(p) > 0.02 && !seen.shadow(p) : asked(p) > 0.02 && on[at(p)] === 0), 1.6); across = false; return runs; } };
        return { angle, length, runs: line => clipped(line, p => { const m = at(p); return watching ? seen.asked(p) > 0.02 && seen.shadow(p) === dim : on[m] === 1 && shade[m] === shade[k] && asked(p) > 0.02 && figureOff(p); }, 1.6) };
      },
    });
  };
  const byShadow = (q: Point) => seen.in(q) && [[0, 0], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]].some(([dx, dy]) => seen.shadow({ x: q.x + dx, y: q.y + dy }));
  const amid = (q: Point) => [[0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8]].every(([dx, dy]) => seen.shadow({ x: q.x + dx, y: q.y + dy }));
  // (The shadows' own rows are not gone over: what ink they may still take goes into crossing them.)
  const isFill = (line: Point[]) => { const d = densify(line, 0.6); return d.filter(amid).length > 0.6 * d.length; };
  const isDeep = (line: Point[]) => { const d = densify(line, 0.6); return d.filter(byShadow).length > 0.6 * d.length; };
  return { first, broken, texture, swirl, heavy: heavy.filter(line => !isFill(line)), scratch, isDeep };
}
