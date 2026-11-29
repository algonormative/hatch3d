import type { Point } from '../../../src/sketch/types.ts';
import { densify, pathLength, type Rect } from '../../kit/page.ts';
import { inStrokes, noiseOf } from './smoke.ts';

/**
 * Scratching: rough strokes tried at random over `box`, each laid only while the 6 mm patch round it is inked less than
 * its place asks for (a share, 0 for none) and the 10 mm patch less than `cap`. `base` is what is on the sheet already.
 */
export interface ScratchJob {
  box: Rect; base: { lines: Point[][]; width: number }[]; penMm: number; tries: number; cap: number; rng: () => number;
  asked: (q: Point) => number;
  /** The stroke at a place: which way, how long, and where it may run; undefined to leave the place alone. */
  mark: (q: Point) => { angle: number; length: number; runs: (line: Point[]) => Point[][] } | undefined;
}
export function scratched(o: ScratchJob): Point[][] {
  const { box } = o, cell = 0.25, TILE = 2, per = TILE / cell, gw = Math.ceil((box.x1 - box.x0) / cell), gh = Math.ceil((box.y1 - box.y0) / cell), ink = new Uint8Array(gw * gh), tw = Math.ceil(gw / per), th = Math.ceil(gh / per), tile = new Uint16Array(tw * th);
  const cellsOf = (line: Point[], width: number) => {
    const seen = new Set<number>(), rad = (width + 0.04) / 2;
    for (let k = 1; k < line.length; k++) {
      const a = line[k - 1], b = line[k], m = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.12));
      for (let t = 0; t <= m; t++) {
        const x = a.x + (b.x - a.x) * t / m - box.x0, y = a.y + (b.y - a.y) * t / m - box.y0;
        for (let j = Math.floor((y - rad) / cell); j <= Math.floor((y + rad) / cell); j++) for (let i = Math.floor((x - rad) / cell); i <= Math.floor((x + rad) / cell); i++) if (i >= 0 && j >= 0 && i < gw && j < gh && ((i + 0.5) * cell - x) ** 2 + ((j + 0.5) * cell - y) ** 2 <= rad * rad) seen.add(j * gw + i);
      }
    }
    return seen;
  };
  const lay = (cells: Set<number>) => { for (const k of cells) if (!ink[k]) { ink[k] = 1; tile[Math.floor(Math.floor(k / gw) / per) * tw + Math.floor(k % gw / per)]++; } };
  for (const set of o.base) for (const line of set.lines) lay(cellsOf(line, set.width));
  /** The share inked in the (2 n + 1) tiles square round a point. */
  const share = (q: Point, n: number) => { const ti = Math.floor((q.x - box.x0) / TILE), tj = Math.floor((q.y - box.y0) / TILE); let sum = 0, count = 0; for (let j = tj - n; j <= tj + n; j++) for (let i = ti - n; i <= ti + n; i++) if (i >= 0 && j >= 0 && i < tw && j < th) { sum += tile[j * tw + i]; count++; } return count ? sum / (count * per * per) : 1; };
  const out: Point[][] = [], { rng } = o;
  for (let n = 0; n < o.tries; n++) {
    const q = { x: box.x0 + rng() * (box.x1 - box.x0), y: box.y0 + rng() * (box.y1 - box.y0) }, ask = o.asked(q);
    if (ask <= 0.02 || share(q, 1) >= ask) continue;
    const m = o.mark(q);
    if (!m) continue;
    const bend = (rng() - 0.5) * 0.35, line = [-1, -0.5, 0, 0.5, 1].map(t => ({ x: q.x + Math.cos(m.angle + bend * t) * t * m.length / 2, y: q.y + Math.sin(m.angle + bend * t) * t * m.length / 2 }));
    const run = m.runs(line).find(p => p.some(e => Math.hypot(e.x - q.x, e.y - q.y) < m.length / 2));
    if (!run || [run[0], run[run.length - 1], q].some(e => share(e, 2) >= o.cap || share(e, 1) >= ask * 1.12)) continue;
    lay(cellsOf(run, o.penMm)); out.push(run);
  }
  return out;
}

/** A line gone over `times` more, each pass wandering by `wanderMm` and lifting now and then. */
export function goneOver(line: Point[], times: number, wanderMm: number, rng: () => number, runs: (line: Point[]) => Point[][]): Point[][] {
  const out: Point[][] = [], wander = noiseOf(rng);
  for (let k = 0; k < times; k++) {
    const salt = 37 * k + 100 * rng(), moved = densify(line, 0.8).map((q, i) => ({ x: q.x + wanderMm * wander(i / 7 + salt, salt), y: q.y + wanderMm * wander(i / 7 + salt, salt + 50) }));
    for (const run of runs(moved)) out.push(...inStrokes(run, 16, 0.8 + 2.4 * rng(), rng).filter(p => pathLength(p) >= 2));
  }
  return out;
}
