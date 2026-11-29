import type { Point } from '../../../src/sketch/types.ts';
import { pathLength } from '../../kit/page.ts';
import { atPoint, isoLines, type SculptMesh } from '../../kit/sculpt.ts';
import { inStrokes, noiseOf } from './smoke.ts';

/**
 * The space beyond the tongue's opening: a tunnel seen down its length. Rings are its sections, evenly spaced in depth,
 * so on the sheet they close in on the vanishing point (ring k at R / (1 + k / depth)); spokes are its walls' lines,
 * running in to the same point with a twist, like smoke drawn down it. Both thin out as they crowd (never nearer than
 * `minGap`) and stop short of the vanishing point, which is left as bare paper: the light at the far end.
 */
export interface TunnelOptions {
  /** Rings between the rim and half its size: more is a deeper, denser tunnel. */
  depth: number;
  /** Spokes round the vanishing point (0 for none), and how far they wind on the way in (radians per e-fold of distance). */
  spokes: number; twist: number;
  /** The rim's radius across (mm), and how much taller than wide the sections are. */
  radius: number; tall: number;
  /** How far a section winds inward in one turn, in sections (0: the sections nest, closed; 1: they are one spiral, each turn running into the next one in). */
  spiral?: number;
  /** How much the smoke wobbles the sections (0 none). */
  wobble: number;
  /** Strokes and the gaps between them (mm; 0 leaves lines whole). */
  strokeMm: number; gapMm: number;
  minGap: number; minRun: number;
}

/** The tunnel's lines on `mesh` (page millimetres), round the vanishing point `vp`, wherever `keep` allows. */
export function tunnelLines(mesh: SculptMesh, vp: Point, o: TunnelOptions, keep: (q: Point) => boolean, rng: () => number): Point[][] {
  const count = mesh.pos.length / 3, noise = noiseOf(rng);
  const ring = new Float64Array(count), spoke = new Float64Array(count), angle = new Float64Array(count), radius = new Float64Array(count);
  const spokes = Math.max(0, Math.round(o.spokes));
  for (let v = 0; v < count; v++) {
    const x = mesh.pos[3 * v], y = mesh.pos[3 * v + 1], dx = x - vp.x, dy = (y - vp.y) / o.tall;
    const r = Math.max(0.05, Math.hypot(dx, dy) * (1 + o.wobble * noise(x / 22, y / 22)));
    radius[v] = r; angle[v] = Math.atan2(dy, dx);
    ring[v] = o.depth * (o.radius / r - 1) + (o.spiral ?? 0) * angle[v] / (2 * Math.PI);
    spoke[v] = (angle[v] + o.twist * Math.log(r / o.radius)) * spokes / (2 * Math.PI);
  }
  const skipFor = (apart: number) => (apart >= o.minGap ? 1 : apart * 2 >= o.minGap ? 2 : apart * 4 >= o.minGap ? 4 : apart * 8 >= o.minGap ? 8 : 0);
  const every = (index: number, n: number) => n > 0 && ((index % n) + n) % n === 0;
  const out: Point[][] = [];
  const put = (points: Point[]) => { for (const piece of inStrokes(points, o.strokeMm, o.gapMm, rng)) if (pathLength(piece) >= o.minRun) out.push(piece); };
  const walk = (value: Float64Array, okay: (r: number, index: number, sp: { a?: number; b?: number }) => boolean) => {
    for (const line of isoLines(mesh, value, 1, rng())) {
      let run: Point[] = [];
      const flush = () => { if (run.length >= 2) put(run); run = []; };
      for (const sp of line.points) {
        const q = { x: sp.p[0], y: sp.p[1] };
        if (okay(atPoint(radius, sp), line.index, sp) && keep(q)) run.push(q); else flush();
      }
      flush();
    }
  };
  // Sections: ring k and k + 1 lie r * r / (R * depth) apart at radius r.
  walk(ring, (r, index, sp) => (!o.spiral || Math.abs(angle[sp.a ?? 0] - angle[sp.b ?? 0]) < 2) && every(index, skipFor(r * r / (o.radius * o.depth))));
  // Walls: spokes lie 2 pi r / n apart; the cut where the angle wraps is not a line.
  if (spokes > 0) walk(spoke, (r, index, sp) => Math.abs(angle[sp.a ?? 0] - angle[sp.b ?? 0]) < 2 && every(index, skipFor(2 * Math.PI * r * Math.min(1, o.tall) / spokes)));
  return out;
}
