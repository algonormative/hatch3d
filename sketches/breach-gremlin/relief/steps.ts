import type { Point } from '../../../src/sketch/types.ts';

/**
 * The tongue coming down the plinth's steps. Each step is a `crease`, where the tongue meets a tread and turns out
 * toward the viewer, and a `lip` below it, where it rolls over the tread's front edge and hangs again (page mm, at the
 * tongue's middle); both bow down `bow` mm at `cx` and come up to nothing `half` mm either side (the tongue is thick,
 * its sides go round). `shift`: how far the drawing in the opening steps sideways at the crease (mm).
 *
 * Tone: dark gathers toward a crease over the `gatherMm` above it, the lip is left `lit` dark (0 bare), and between the
 * lip and the next crease it deepens again; below the last lip to `tail`. `hang` is the tone the part above the first
 * step eases to on its way. `lines`: the crease is
 * drawn and gone over, this many strokes in all; `fringeMm`: how far apart the strokes of its shadow stand.
 */
export interface StepsParams {
  on: boolean; steps: { crease: number; lip: number; bow: number; cx: number; half: number; shift: number }[];
  gatherMm: number; hang: number; lit: number; riser: number; tail: number; lines: number; fringeMm: number;
  /** The drawing in the opening crowds toward each crease, `squashMm` at most. */
  squashMm: number;
  /** The plinth's own light: silver on its faces, brightest at each `edges` line (page mm) and fading over `fallMm` below it (`most`); bare where the tongue's shadow falls, `shadow` (mm across and down) from it on each face. */
  plinth: { edges: number[]; fallMm: number; most: number; shadow: [number, number][] };
}
export interface Steps {
  /** A crease's, or a lip's, height at x. */
  crease: (i: number, x: number) => number; lip: (i: number, x: number) => number;
  /** How dark (0 to 1) the tongue is there. */
  tone: (q: Point) => number;
  /** How far down the tongue's surface a point is (mm): the page's distance, with the treads' foreshortened depth added. */
  along: (x: number, y: number) => number;
  /** 1 on a crease, falling to nothing over `mm`. */
  near: (q: Point, mm: number) => number;
  /** Where the drawing in the opening is moved to, `share` of the way. */
  moved: (q: Point, share: number) => Point;
  /** Which way strokes run down the tongue. */
  down: (q: Point) => number;
}

export function stepsOf(o: StepsParams): Steps {
  const bowed = (y: number, s: StepsParams['steps'][number], x: number) => y + s.bow * (1 - Math.min(1.6, ((x - s.cx) / s.half) ** 2));
  const crease = (i: number, x: number) => bowed(o.steps[i].crease, o.steps[i], x), lip = (i: number, x: number) => bowed(o.steps[i].lip, o.steps[i], x);
  const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };
  const tone = (q: Point) => {
    const knots: [number, number][] = [[crease(0, q.x) - 2.2 * o.gatherMm, 1], [crease(0, q.x) - o.gatherMm, o.hang]];
    o.steps.forEach((_, i) => {
      const c = crease(i, q.x), l = lip(i, q.x);
      if (i) { const before = knots[knots.length - 1][0]; knots.push([before + 0.5 * (c - before), o.riser]); }
      knots.push([c - 1, 1], [c + 0.8, 0.9], [l - 0.25 * (l - c), o.lit], [l + 1.5, o.lit]);
    });
    knots.push([lip(o.steps.length - 1, q.x) + 12, o.tail]);
    if (q.y <= knots[0][0]) return 1;
    for (let k = 1; k < knots.length; k++) if (q.y <= knots[k][0]) { const [y0, a] = knots[k - 1], [y1, b] = knots[k]; return a + (b - a) * ease((q.y - y0) / Math.max(0.1, y1 - y0)); }
    return o.tail;
  };
  const along = (x: number, y: number) => o.steps.reduce((sum, _, i) => sum + 4.5 * Math.tanh((y - crease(i, x)) / 2.2), y);
  const near = (q: Point, mm: number) => o.steps.reduce((m, _, i) => Math.max(m, Math.exp(-Math.abs(q.y - crease(i, q.x)) / mm)), 0);
  const moved = (q: Point, share: number) => {
    let x = q.x, y = q.y;
    o.steps.forEach((s, i) => {
      const t = (q.y - crease(i, q.x));
      x += share * s.shift * ease((t + 2.5) / 7);
      y -= share * o.squashMm * Math.tanh(t / 3) * Math.exp(-((t / 9) ** 2));
    });
    return { x, y };
  };
  const down = (q: Point) => { const s = o.steps[Math.min(o.steps.length - 1, Math.max(0, o.steps.findIndex((_, i) => q.y < lip(i, q.x))))]; return Math.PI / 2 - 0.45 * Math.max(-1.2, Math.min(1.2, (q.x - s.cx) / s.half)); };
  return { crease, lip, tone, along, near, moved, down };
}
