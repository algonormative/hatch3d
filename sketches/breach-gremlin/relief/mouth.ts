import type { Point } from '../../../src/sketch/types.ts';
import { densify, insideRing, keepAlong, pathLength, segDist } from '../../kit/page.ts';

/**
 * The open mouth. The upper lip (`upperLip`, points left to right, page mm) and the lower lip (`lowerLip`, the same
 * corners) close a lens of bare black paper: the throat, with no texture in it, its two lips drawn in the gold contour.
 * The tongue comes out of it and lolls over the lower lip (`hump`): the outline's points above `cutY` are replaced by
 * the back of the tongue pushing forward, a rounded dome whose top is `peak`, `halfWidth` mm either side of it at its
 * widest (left, right; the root, narrower than the mouth, so the throat shows either side), `domeMm` below the peak;
 * then its sides run down past the lip through `sides.left` and `sides.right` (points, from the dome down), swelling
 * gently into the hanging body, to join the outline below `cutY`.
 *
 * `teeth`: the upper row, `count` incisors evenly from `from` to `to` (mm across), each `widthMm` wide at the gum,
 * narrowing to `tipShare` of that at its rounded tip; hanging from the upper lip (`tuckMm` up under it; negative:
 * starting that far below it, so the lip runs whole above them), `lengthMm` long at the row's ends and in its middle,
 * so the middle ones reach furthest down over the tongue; `each` gives every incisor its own width, length, tilt and
 * tip instead, for a row that is not all alike. `fangs`: one more tooth at each `at` (mm across), `widthMm`
 * wide, `lengthMm` long, sharper (`tipShare`), reaching down past the dome's sides into the throat. They are black
 * paper: the tongue's window is cut round them, so they lie in front of the tongue, outlined and hatched in gold
 * (`hatchMm` apart on the lit side; the shadow side, `shadeShare` of the tooth, twice as far apart). `lower`: canines
 * standing on the lower lip each side of the tongue's root, pointing up, each `at` its base's middle, `widthMm` wide,
 * `heightMm` tall.
 *
 * `shadow`: what the teeth and lips cast on the tongue, drawn on the gold sheet, where the tongue's own texture and the
 * tunnel give way: rows `pitchMm` apart at `angle` degrees in a band `bandMm` deep under the window's top edge (the
 * teeth's tips included), and where the tongue folds over the lower lip a crease `lipCreaseMm` under the lip's line
 * (bowed as the lip is) with rows at `lipAngle` in a band `lipBandMm` deep under it (each band's depth wandering a little); and a crease down the tongue's middle from the top of the dome, from
 * `groove.x` drifting `groove.drift` mm across, `groove.lengthMm` long, its two lines `groove.apartMm` apart.
 */
export interface MouthParams {
  on: boolean;
  upperLip: number[][]; lowerLip: number[][];
  hump: { on: boolean; cutY: number; peak: [number, number]; halfWidth: [number, number]; domeMm: number; sides: { left: number[][]; right: number[][] } };
  teeth: {
    count: number; from: number; to: number; widthMm: number; tipShare: number; lengthMm: [number, number]; tuckMm: number; hatchMm: number; shadeShare: number;
    fangs: { at: number[]; widthMm: number; lengthMm: number; tipShare: number };
    /** Each incisor its own (left to right; any list shorter than the row leaves the rest as above): width and length (mm), tilt (degrees; positive swings the tip left) and tip (share of its width). */
    each?: { widthMm?: number[]; lengthMm?: number[]; tilt?: number[]; tipShare?: number[] };
  };
  lower: { at: [number, number]; widthMm: number; heightMm: number }[];
  shadow: { bandMm: number; pitchMm: number; angle: number; lipBandMm: number; lipAngle: number; lipCreaseMm?: number; groove: { x: number; drift: number; lengthMm: number; apartMm: number } };
}

const P = (xy: number[]): Point => ({ x: xy[0], y: xy[1] });
/** A polyline's height at x (straight between its points, level past its ends). */
export function heightAt(line: Point[], x: number): number {
  if (x <= line[0].x) return line[0].y;
  for (let i = 1; i < line.length; i++) if (x <= line[i].x) { const a = line[i - 1], b = line[i]; return a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x || 1); }
  return line[line.length - 1].y;
}
/** Signed distance from a closed ring (positive inside, mm). */
export function signedDistance(ring: Point[], q: Point): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, segDist(q, ring[i], ring[(i + 1) % ring.length]));
  return insideRing(ring, q) ? d : -d;
}

/**
 * The tongue's outline with its top replaced (see `MouthParams.hump`): the points above `cutY` go (one run: the top),
 * and in their place, from the side before them to the side after, that side's line up to the dome, the dome (a quarter
 * ellipse each side of `peak`, upright at its widest), and back down the other side. Without the hump, the outline as
 * it is.
 */
export function humped(shape: number[][], hump: MouthParams['hump'] | undefined): number[][] {
  if (!hump?.on) return shape;
  const gone = shape.map(([, y]) => y < hump.cutY);
  if (!gone.some(Boolean) || gone.every(Boolean)) return shape;
  // Start just after the run of dropped points, so the new top goes from the last kept point to the first.
  const n = shape.length, start = Math.max(0, shape.findIndex((_, i) => !gone[i] && gone[(i - 1 + n) % n]));
  const kept = Array.from({ length: n }, (_, k) => (start + k) % n).filter(i => !gone[i]).map(i => shape[i]);
  const from = kept[kept.length - 1], to = kept[0], [px, py] = hump.peak;
  const leftSide = from[0] < to[0] ? from : to;
  /** One side, from below up to the peak (`s` -1 left, 1 right): its line from the bottom up, then the dome. */
  const side = (s: number): number[][] => {
    const half = hump.halfWidth[s < 0 ? 0 : 1], down = (s < 0 ? hump.sides.left : hump.sides.right).filter(([, y]) => y < hump.cutY);
    const dome: number[][] = [];
    for (let k = 0; k < 10; k++) { const t = k / 10 * Math.PI / 2; dome.push([px + s * half * Math.cos(t), py + hump.domeMm * (1 - Math.sin(t))]); }
    return [...[...down].reverse(), ...dome];
  };
  const top = [...side(-1), [px, py], ...side(1).reverse()];
  return [...kept, ...(leftSide === from ? top : top.reverse())];
}

export interface Mouth {
  /** The throat: the lens between the lips. */
  cavity: Point[];
  upperLip: Point[]; lowerLip: Point[];
  /** The teeth's outlines (closed rings): the upper row, then the lower canines. */
  rings: Point[][];
  /** How far inside the nearest tooth a point is (mm; negative outside them all). */
  inTeeth: (q: Point) => number;
  /** The teeth in gold: each one's outline (open where it goes under the lip) and its hatching. */
  lines: Point[][];
}

/** The mouth's shapes from its knobs; `gelGap` is how far apart two gel lines must stay. */
export function mouthOf(M: MouthParams, gelGap: number): Mouth {
  const upperLip = densify(M.upperLip.map(P), 0.6), lowerLip = densify(M.lowerLip.map(P), 0.6);
  const cavity = [...upperLip, ...[...lowerLip].reverse().slice(1, -1)];
  const T = M.teeth, rings: Point[][] = [], outlines: Point[][] = [], gums: number[] = [], count = Math.max(0, Math.round(T.count));
  const mid = (T.from + T.to) / 2, half = Math.max(1, (T.to - T.from) / 2);
  const upperTeeth = [
    ...Array.from({ length: count }, (_, i) => {
      const cx = T.from + (i + 0.5) * (T.to - T.from) / count, u = (cx - mid) / half, E = T.each ?? {};
      return { cx, width: E.widthMm?.[i] ?? T.widthMm, length: E.lengthMm?.[i] ?? T.lengthMm[0] + (T.lengthMm[1] - T.lengthMm[0]) * (1 - u * u), tipShare: E.tipShare?.[i] ?? T.tipShare, tilt: E.tilt?.[i] ?? 0 };
    }),
    ...(T.fangs?.at ?? []).map(cx => ({ cx, width: T.fangs.widthMm, length: T.fangs.lengthMm, tipShare: T.fangs.tipShare, tilt: 0 })),
  ];
  const n = upperTeeth.length;
  // Upper teeth: each from just under the lip, down to a rounded tip; the outline open along the top, under the lip.
  for (const t of upperTeeth) {
    const cx = t.cx, gum = heightAt(upperLip, cx), length = t.length, w = t.width / 2, tip = w * t.tipShare, top = gum - T.tuckMm, end = gum + length;
    const side = (s: number): Point[] => [{ x: cx + s * w, y: top }, { x: cx + s * w * 0.97, y: gum + length * 0.3 }, { x: cx + s * (tip + (w - tip) * 0.35), y: gum + length * 0.65 }];
    const arc: Point[] = [];
    for (let k = 0; k <= 10; k++) { const a = Math.PI - k / 10 * Math.PI; arc.push({ x: cx + tip * Math.cos(a), y: end - tip + tip * Math.sin(a) }); }
    // (Tilted about the middle of its top, and let down as far as its top corners rise, so they stay clear of the lip.)
    const a = t.tilt * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), drop = Math.abs(w * sa);
    const outline = [...side(-1), ...arc, ...side(1).reverse()].map(q => { const dx = q.x - cx, dy = q.y - top; return { x: cx + dx * ca - dy * sa, y: top + drop + dx * sa + dy * ca }; });
    rings.push(outline); outlines.push(outline); gums.push(gum + drop);
  }
  // Lower canines: from the lower lip up to a blunt point; the outline open along the base, behind the lip.
  for (const t of M.lower) {
    const [x, base] = t.at, w = t.widthMm / 2, tip = w * 0.35, top = base - t.heightMm;
    const arc: Point[] = [];
    for (let k = 0; k <= 8; k++) { const a = Math.PI + k / 8 * Math.PI; arc.push({ x: x + tip * Math.cos(a), y: top + tip + tip * Math.sin(a) }); }
    const outline = [{ x: x - w, y: base + 1.2 }, { x: x - w * 0.8, y: base - t.heightMm * 0.45 }, ...arc, { x: x + w * 0.8, y: base - t.heightMm * 0.45 }, { x: x + w, y: base + 1.2 }];
    rings.push(outline); outlines.push(outline); gums.push(-Infinity);
  }
  const boxes = rings.map(r => ({ x0: Math.min(...r.map(q => q.x)), x1: Math.max(...r.map(q => q.x)), y0: Math.min(...r.map(q => q.y)), y1: Math.max(...r.map(q => q.y)) }));
  const inTeeth = (q: Point) => {
    let best = -Infinity;
    rings.forEach((r, i) => { const b = boxes[i]; if (q.x > b.x0 - 8 && q.x < b.x1 + 8 && q.y > b.y0 - 8 && q.y < b.y1 + 8) best = Math.max(best, signedDistance(r, q)); });
    return best;
  };
  // Each tooth hatched up and down: the lit (left) side `hatchMm` apart, the shadow side twice as far; a gel gap in from its outline and under the lip.
  const lines: Point[][] = [];
  rings.forEach((ring, i) => {
    const b = boxes[i], drawn = outlines[i], upper = i < n, gum = gums[i];
    lines.push(drawn);
    const split = b.x0 + (b.x1 - b.x0) * (1 - T.shadeShare), pitch = Math.max(gelGap, T.hatchMm);
    let flip = false;
    for (let x = b.x0 + pitch * 0.75; x < b.x1; x += x < split ? pitch : 2 * pitch) {
      const column = densify([{ x, y: b.y0 }, { x, y: b.y1 }], 0.3);
      for (const run of keepAlong(column, q => signedDistance(ring, q) > gelGap + 0.05 && (!upper || q.y > gum + gelGap), 0.2)) if (pathLength(run) >= 1.5) { lines.push(flip ? [...run].reverse() : run); flip = !flip; }
    }
  });
  return { cavity, upperLip, lowerLip, rings, inTeeth, lines };
}
