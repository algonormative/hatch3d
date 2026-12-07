/**
 * Fidelity and cost of the buffered union (`outline` / `occupied`).
 *
 * The behavioural contract for these kinds lives in `region-shapes.test.ts`;
 * this file pins the two properties that the rasterised approximation is
 * actually judged on:
 *
 *  1. **Fidelity** — the ring tracks the geometry at the stroke radius. For a
 *     thin open stroke every point of it sits on the union's outer skin, so the
 *     nearest ring point must be at distance ≈ `strokeRadius`. The tolerance is
 *     stated as a fraction of the grid cell (see `TOL_CELLS`), which is what the
 *     approximation is actually bounded by.
 *  2. **Cost** — the adaptive grid resolves *fine* geometry by refining, so the
 *     bound that matters is a wall-clock ceiling on a fine-detail input.
 *
 * Both were regressions before the adaptive/distance-field pass: on the 12-point
 * star below, `outline` was off by 0.99px on a 4px radius (25%), and `occupied`
 * came back as **408 speck rings** instead of two, because a 1px stroke is
 * thinner than the fixed 2.1px cell and rasterised as a dotted line.
 */

import { describe, it, expect } from "vitest";
import {
  derivedRegionRings,
  polygonArea,
  rasterGridSpec,
  rasterUnionRings,
  CLUSTER_TOTAL_CELL_WALL,
  ESCALATE_FACTOR,
  EXACT_MAX_CELLS,
  OUTLINE_BASE_RADIUS,
  RASTER_MAX_CELLS,
  RASTER_CAP_CELLS,
  REFINE_CELL_BUDGET,
  REFINE_FACTOR,
  REFINE_PAD_CELLS,
  type Point,
  type Polyline,
  type RasterRefineStats,
} from "../operators/region-shapes";
import { pointInSilhouette } from "../operators/silhouette-knockout";

// ── Fine-detail fixtures ────────────────────────────────────────────────────

/** A closed n-point star polyline — 2n vertices, alternating outer/inner. */
function star(cx: number, cy: number, outer: number, inner: number, points: number): Polyline {
  const ring: Polyline = [];
  for (let i = 0; i < points * 2; i++) {
    const a = (Math.PI * i) / points - Math.PI / 2;
    const r = i % 2 === 0 ? outer : inner;
    ring.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  ring.push({ x: ring[0].x, y: ring[0].y });
  return ring;
}

/**
 * The fidelity fixture: a 12-point star, 400px across, arms 115px long. Its
 * inner vertices sit 90px out and its edges pass 40px from the centre, so up to
 * a ~12px buffer the arms stay separate and the star keeps one clean hole —
 * which is what makes every sampled point lie on the union's skin, and so makes
 * "distance to the ring = the stroke radius" a statement about the raster
 * rather than about the shape.
 */
const STAR: Polyline[] = [star(300, 300, 200, 90, 12)];

/** 24 of those stars, quarter size, over a 1080px canvas — 576 short segments. */
const STAR_FIELD: Polyline[] = Array.from({ length: 24 }, (_, i) =>
  star(150 + (i % 6) * 180, 150 + Math.floor(i / 6) * 180, 80, 34, 12),
);

// ── Distance helpers ────────────────────────────────────────────────────────

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = 0;
  if (l2 > 1e-18) t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Distance from p to the nearest edge of any ring (rings are closed loops). */
function distToRings(p: Point, rings: Polyline[]): number {
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const d = distToSegment(p, ring[j], ring[i]);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * Sample step for a fidelity sweep: one point per cell, but never more than
 * `budget` points in total — the check is O(samples × ring edges), and every
 * vertex is sampled regardless of step (each segment contributes its start).
 */
function stepFor(lines: Polyline[], cell: number, budget = 800): number {
  let total = 0;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      total += Math.hypot(line[i + 1].x - line[i].x, line[i + 1].y - line[i].y);
    }
  }
  return Math.max(cell, total / budget);
}

/** Points every `step` px along the geometry — vertices *and* edge interiors. */
function samplesAlong(lines: Polyline[], step: number): Point[] {
  const pts: Point[] = [];
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
  }
  return pts;
}

/**
 * Tolerance, in grid cells.
 *
 * The ring is a marching-squares contour of an *exact* distance field with
 * linearly interpolated crossings, so it is not quantised to the lattice: the
 * error is the field's departure from linear across one cell — curvature
 * (≈ cell²/8r) plus the kink where two strokes' distance fields meet. Measured
 * worst case over the cases below is 0.20 cell (0.05 cell where the radius
 * comfortably exceeds the cell); 0.35 leaves headroom without being vacuous —
 * the pre-adaptive implementation missed by 0.47 cell on the same fixture and
 * would fail this.
 */
const TOL_CELLS = 0.35;

/** A zeroed refinement-stats accumulator to hand to `rasterUnionRings`. */
const freshStats = (): RasterRefineStats => ({
  candidates: 0,
  kept: 0,
  dropped: 0,
  keptUnrefined: 0,
  replaced: 0,
  escalated: false,
  trimmed: false,
  fineCandidates: 0,
  radiusWidened: false,
});

/**
 * The stats of a call that stayed on the per-window path — every fixture in
 * this file except the dense 170 × 170 lattice at the bottom. Spelled as a
 * spread so the `toEqual`s below keep saying what they said before the
 * escalation fields existed: nothing escalated, there was no fine grid, and
 * (since the exact tier) the buffer is the one that was asked for.
 */
const SPARSE_PATH = {
  escalated: false,
  trimmed: false,
  fineCandidates: 0,
  radiusWidened: false,
} as const;

/** Best of `reps` timed runs, after a warm-up call for JIT and allocation. */
function timeBest(run: () => unknown, reps = 3): number {
  run();
  let best = Infinity;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    run();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

/** Centroid of a ring's bbox — where a sub-cell ring *is*, near enough. */
function ringCentre(ring: Polyline): Point {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const p of ring) {
    xMin = Math.min(xMin, p.x);
    xMax = Math.max(xMax, p.x);
    yMin = Math.min(yMin, p.y);
    yMax = Math.max(yMax, p.y);
  }
  return { x: (xMin + xMax) / 2, y: (yMin + yMax) / 2 };
}

/**
 * Worst |distance-to-ring − radius| over the geometry, in cells. A thin stroke
 * lies entirely on the union's skin, so every sampled point should be exactly
 * one stroke radius from the boundary.
 */
function worstRadialErrorCells(lines: Polyline[], offsetPx: number, baseRadius: number): number {
  const spec = rasterGridSpec(lines, baseRadius + offsetPx)!;
  const rings = derivedRegionRings(lines, { of: "n", kind: "outline", offsetPx });
  expect(rings.length, "outline produced no rings").toBeGreaterThan(0);
  let worst = 0;
  for (const p of samplesAlong(lines, stepFor(lines, spec.cell))) {
    worst = Math.max(worst, Math.abs(distToRings(p, rings) - spec.effectiveRadius) / spec.cell);
  }
  return worst;
}

// ── 1. Fidelity ─────────────────────────────────────────────────────────────

describe("outline fidelity — the ring tracks the geometry at the stroke radius", () => {
  // Radii up to 12: beyond that the star's own arms merge (adjacent inner
  // vertices are 46.6px apart) and its interior points stop lying on the skin,
  // so the two-sided property is no longer a statement about the raster. The
  // one-sided half still holds at any radius — see the last case in this block.
  it.each([0, 4, 8])("holds at +%s px of offset on a 12-point star", (offsetPx) => {
    const err = worstRadialErrorCells(STAR, offsetPx, OUTLINE_BASE_RADIUS);
    expect(err, `worst radial error ${err.toFixed(3)} cells`).toBeLessThan(TOL_CELLS);
  });

  it("holds on a field of 24 small stars (576 segments)", () => {
    const err = worstRadialErrorCells(STAR_FIELD, 0, OUTLINE_BASE_RADIUS);
    expect(err, `worst radial error ${err.toFixed(3)} cells`).toBeLessThan(TOL_CELLS);
  });

  it("holds for `occupied`, whose radius is barely wider than a cell", () => {
    const spec = rasterGridSpec(STAR, 1)!;
    const rings = derivedRegionRings(STAR, { of: "n", kind: "occupied" });
    let worst = 0;
    for (const p of samplesAlong(STAR, stepFor(STAR, spec.cell))) {
      worst = Math.max(worst, Math.abs(distToRings(p, rings) - spec.effectiveRadius) / spec.cell);
    }
    expect(worst, `worst radial error ${worst.toFixed(3)} cells`).toBeLessThan(TOL_CELLS);
  });

  it("never reports a ring *inside* the stroke radius, at any radius", () => {
    // The union contains the disc of `radius` around every geometry point, so a
    // ring closer than that is the approximation eating into the region. Unlike
    // the two-sided bound this holds however fat the buffer gets, so it is the
    // half worth checking at radii where the star's arms have merged.
    for (const offsetPx of [0, 8, 20, 60]) {
      const radius = OUTLINE_BASE_RADIUS + offsetPx;
      const spec = rasterGridSpec(STAR, radius)!;
      const rings = derivedRegionRings(STAR, { of: "n", kind: "outline", offsetPx });
      const floor = spec.effectiveRadius - TOL_CELLS * spec.cell;
      for (const p of samplesAlong(STAR, stepFor(STAR, spec.cell))) {
        expect(distToRings(p, rings), `offset ${offsetPx}`).toBeGreaterThan(floor);
      }
    }
  });
});

describe("thin strokes stay whole instead of rasterising into specks", () => {
  it("gives the star one outer ring and one hole, not hundreds of specks", () => {
    // Regression: at the old fixed 192-cell grid this returned 408 rings.
    const rings = derivedRegionRings(STAR, { of: "n", kind: "occupied" });
    expect(rings.length).toBe(2);
    for (const p of STAR[0]) expect(pointInSilhouette(p, rings)).toBe(true);
  });

  it("keeps a hair-thin stroke connected even when the cap forces a coarse grid", () => {
    // 5000px of geometry at radius 0.5 wants a 40 000-cell grid; the cap allows
    // 512, so the radius is widened to one cell rather than allowed to dot —
    // that is what the spec assertions below pin. Since round-9 this particular
    // stroke never reaches the lattice at all (a lone segment's buffer is a
    // capsule, emitted exactly), so it comes back at the 0.5 asked for; the
    // widening rule still governs every stroke that *is* rastered, and the
    // property being checked here — one connected ring covering the geometry,
    // not a dotted line of specks — is what both paths have to deliver.
    const long: Polyline[] = [[{ x: 0, y: 0 }, { x: 5000, y: 3000 }]];
    const spec = rasterGridSpec(long, 0.5)!;
    expect(spec.cells).toBe(RASTER_CAP_CELLS);
    expect(spec.effectiveRadius).toBeGreaterThan(0.5);
    expect(spec.effectiveRadius).toBeCloseTo(spec.cell, 6);

    const rings = rasterUnionRings(long, 0.5);
    expect(rings.length).toBe(1);
    for (const p of samplesAlong(long, 50)) expect(pointInSilhouette(p, rings)).toBe(true);
  });
});

// ── 2. Adaptive resolution ──────────────────────────────────────────────────

describe("rasterGridSpec — adaptive resolution, bounded both ways", () => {
  it("never drops below the legacy resolution and never exceeds the cap", () => {
    for (const lines of [STAR, STAR_FIELD]) {
      for (const radius of [0.25, 1, 4, 12, 40, 200]) {
        const spec = rasterGridSpec(lines, radius)!;
        expect(spec.cells, `radius ${radius}`).toBeGreaterThanOrEqual(RASTER_MAX_CELLS);
        expect(spec.cells, `radius ${radius}`).toBeLessThanOrEqual(RASTER_CAP_CELLS);
        // …and so does the grid itself: `cells` spans the longer side, plus 4
        // cells of border padding and up to 2 more when a sub-cell radius has
        // been widened. That product is the cost bound.
        expect(spec.gw, `radius ${radius}`).toBeLessThanOrEqual(RASTER_CAP_CELLS + 6);
        expect(spec.gh, `radius ${radius}`).toBeLessThanOrEqual(RASTER_CAP_CELLS + 6);
      }
    }
  });

  it("refines as the stroke gets finer — resolution follows the radius, not the extent", () => {
    const cells = [40, 12, 4, 2].map((r) => rasterGridSpec(STAR, r)!.cells);
    for (let i = 1; i < cells.length; i++) {
      expect(cells[i], `step ${i}`).toBeGreaterThanOrEqual(cells[i - 1]);
    }
    // A 4px stroke on this star used to get 2.1px cells; it now gets ~1px.
    expect(rasterGridSpec(STAR, 4)!.cell).toBeLessThan(1.5);
    expect(rasterGridSpec(STAR, 40)!.cells).toBe(RASTER_MAX_CELLS); // coarse is enough
  });

  it("reports the radius unchanged whenever the grid can resolve it", () => {
    for (const radius of [1, 4, 12, 40]) {
      const spec = rasterGridSpec(STAR, radius)!;
      expect(spec.effectiveRadius, `radius ${radius}`).toBeCloseTo(radius, 9);
    }
  });

  it("is null for empty geometry or a non-positive radius", () => {
    expect(rasterGridSpec([], 4)).toBeNull();
    expect(rasterGridSpec(STAR, 0)).toBeNull();
    expect(rasterGridSpec(STAR, -3)).toBeNull();
  });

  it("still honours an explicit finer `maxCells`, as the old signature did", () => {
    // `maxCells` is the *floor*, so it can only ever refine up to the cap —
    // raising it past the cap does not raise the ceiling (see the cap block).
    expect(rasterGridSpec(STAR, 40, 700, 700)!.cells).toBe(700);
    expect(rasterUnionRings(STAR, 40, 8).length).toBeGreaterThan(0);
  });
});

/**
 * `capCells` is a *cap*. It used to behave as one only when it happened to be
 * larger than the 192-cell floor: `max(floor, cap)` meant a caller asking for a
 * deliberately cheap 8-cell grid silently got a full-resolution one, while
 * `maxCells = 700` sailed past the advertised 512 ceiling. The cap is now
 * applied last and always wins.
 */
describe("rasterGridSpec — `capCells` is a true cap", () => {
  it("honours a cap below the 192-cell floor", () => {
    const spec = rasterGridSpec(STAR, 4, RASTER_MAX_CELLS, 8)!;
    expect(spec.cells).toBe(8);
    // The grid is `cells` across the longer side plus the 4 cells of border
    // padding marching squares needs to close a ring, plus up to 2 more when a
    // sub-cell radius has been widened — so `cap + 6` is the physical floor on
    // how small the grid itself can be made.
    expect(spec.gw).toBeLessThanOrEqual(8 + 6);
    expect(spec.gh).toBeLessThanOrEqual(8 + 6);
    // Coarse, but still a working raster rather than an empty one.
    expect(rasterUnionRings(STAR, 4, RASTER_MAX_CELLS, 8).length).toBeGreaterThan(0);
  });

  it("stays inside the default cap when no cap is passed", () => {
    for (const radius of [0.1, 0.5, 4, 40, 400]) {
      const cells = rasterGridSpec(STAR, radius)!.cells;
      expect(cells, `radius ${radius}`).toBeGreaterThanOrEqual(RASTER_MAX_CELLS);
      expect(cells, `radius ${radius}`).toBeLessThanOrEqual(RASTER_CAP_CELLS);
    }
  });

  it("lets an explicit cap above 512 win — the constant is a default, not a law", () => {
    // Documented choice: a caller who names a larger cap has priced it.
    expect(rasterGridSpec(STAR, 0.5, RASTER_MAX_CELLS, 700)!.cells).toBe(700);
    // …but only when the geometry actually wants that many cells.
    expect(rasterGridSpec(STAR, 40, RASTER_MAX_CELLS, 700)!.cells).toBe(RASTER_MAX_CELLS);
  });

  it("does not let `maxCells` raise the ceiling — a cap is a cap", () => {
    expect(rasterGridSpec(STAR, 40, 700)!.cells).toBe(RASTER_CAP_CELLS);
    expect(rasterGridSpec(STAR, 0.5, 4096, 256)!.cells).toBe(256);
  });
});

/**
 * Marching-squares saddle cases (5 / 10) and the chained-strand bookkeeping
 * around them — the topology half of the raster, as opposed to the fidelity
 * half above. The fixture is the reviewer's: two radius-10 point buffers whose
 * centres are 17.4px apart, so the discs overlap and the union is one peanut.
 *
 * The union of two discs has no holes and one or two boundary components, so
 * "how many rings" is a statement the geometry answers exactly — which makes it
 * the sharpest available probe of the saddle decider, swept over neck widths and
 * approach angles below.
 */
describe("buffered union topology — overlapping blobs come back as one ring", () => {
  const R = 10;
  /** A single-point polyline at polar (d, deg) — i.e. a point buffer. */
  const at = (d: number, deg: number): Polyline => [
    { x: d * Math.cos((deg * Math.PI) / 180), y: d * Math.sin((deg * Math.PI) / 180) },
  ];

  /** Exact area of the union of two radius-r discs whose centres are d apart. */
  const unionArea = (r: number, d: number) => {
    if (d >= 2 * r) return 2 * Math.PI * r * r;
    const lens = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
    return 2 * Math.PI * r * r - lens;
  };

  it("returns exactly one ring for two overlapping point buffers", () => {
    // Regression: this returned THREE rings — the true boundary plus two
    // specks shed where the near-tangent band along the top of a disc put two
    // crossings on the same lattice point and the chaining pass dead-ended.
    const pts: Polyline[] = [at(0, 0), at(17.4, 2)];
    const rings = rasterUnionRings(pts, R);
    expect(rings.length, `ring areas: ${rings.map((r) => polygonArea(r).toFixed(3))}`).toBe(1);
    // …and it is the *right* ring, not one of the specks.
    expect(Math.abs(polygonArea(rings[0]))).toBeCloseTo(unionArea(R, 17.4), 0);
    for (const p of [{ x: 0, y: 0 }, { x: 17.39, y: 0.6 }, { x: 8.7, y: 0.3 }]) {
      expect(pointInSilhouette(p, rings)).toBe(true);
    }
  });

  /**
   * Where two overlapping discs cross, the *exterior* has a reflex cusp: a wedge
   * (36° wide at d=19, r=10) whose tip is the circle intersection. A lattice
   * sample landing just inside that tip has all four of its 4-neighbours inside
   * the union and only a *diagonal* neighbour outside, so the wedge's connection
   * to the outside world is finer than the lattice. Marching squares then reads
   * the sample as an enclosed hole, and it is not wrong to: the bilinear
   * interpolant over those four corners really does close around it (its saddle
   * value is -4.0e-4, negative — the inside diagonal joins), and both the
   * asymptotic and the old corner-mean decider agree on that cell.
   *
   * So this is a *sampling* artefact of the distance field at a cusp, not a
   * saddle-decider artefact, and no per-cell contour rule removes it — see the
   * `silhouette-knockout.test.ts` refutations, which pin the decider's answer on
   * two cells of exactly this shape. It shows up at exactly these three of the
   * 48 sweep positions below, as one sub-cell hole at each of the neck's two
   * cusps (|area| ≈ 0.0008–0.002 against a cell of ≈0.032–0.037).
   *
   * `rasterUnionRings` is the layer that can settle it, because it holds the
   * exact segment set: it re-rasterises a window around each sub-cell candidate
   * at `REFINE_FACTOR`× and asks whether the pocket really is enclosed. At the
   * cusp it is not — the wedge opens out through a channel finer than the coarse
   * cell — so the speck is dropped *on evidence*, and `stats` below pins that it
   * went through the refinement rather than through a blanket area filter.
   */
  const CUSP_SPECKS = ["19/27", "19/63", "19.9/45"] as const;

  it.each(CUSP_SPECKS)("drops the cusp speck at %s on refined evidence", (pos) => {
    const [d, deg] = pos.split("/").map(Number);
    const pts: Polyline[] = [at(0, 0), at(d, deg)];
    const stats = freshStats();
    const rings = rasterUnionRings(pts, R, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);

    // The refinement is what removed them: one sub-cell candidate per cusp,
    // each examined and dropped. A blanket area filter would show up here as
    // candidates = 0 — nothing was ever looked at, and a spent budget as
    // keptUnrefined — nothing was affordable to look at.
    expect(stats, `ring areas: ${rings.map((r) => polygonArea(r).toFixed(4))}`).toEqual({
      candidates: 2,
      kept: 0,
      dropped: 2,
      keptUnrefined: 0,
      replaced: 0,
      // Two candidates against a million-cell allowance: nowhere near the
      // density that would make a whole-extent re-raster the cheaper tool.
      ...SPARSE_PATH,
    });
    expect(rings).toHaveLength(1);
    expect(Math.abs(polygonArea(rings[0]))).toBeCloseTo(unionArea(R, d), 0);

    // …and the classification around each cusp agrees with the true geometry.
    // The two cusps sit on the neck's midline, `out` px either side of the axis
    // joining the centres; stepping further off the axis leaves the union, and
    // stepping back towards it enters. Both circles are `R` from their own
    // centre at the cusp, so both probes are exact statements about the union,
    // not approximations of it.
    const u = { x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) };
    const n = { x: -u.y, y: u.x };
    const onMidline = (off: number) => ({
      x: (d / 2) * u.x + off * n.x,
      y: (d / 2) * u.y + off * n.y,
    });
    const out = Math.sqrt(R * R - (d / 2) * (d / 2)); // cusp offset from the axis
    for (const k of [1, -1]) {
      expect(pointInSilhouette(onMidline(k * (out - 0.5)), rings), `inside ${pos}`).toBe(true);
      expect(pointInSilhouette(onMidline(k * (out + 0.5)), rings), `outside ${pos}`).toBe(false);
    }
  });

  /**
   * The same cusp, one wall away from being an artefact.
   *
   * Drop the 19/27° peanut inside a closed rectangle buffered by the same
   * radius and the drawing becomes a **closed cavity complex**: a large chamber
   * (the paper between the box wall and the peanut), a narrow corridor (the
   * exterior wedge at each of the peanut's two cusps, which opens by 36° and is
   * finer than a coarse cell near its tip) and a small chamber (the sub-cell
   * pocket at the wedge tip that the lattice catches a sample in). Every one of
   * them is enclosed by ink; none of them touches the outside world.
   *
   * The candidate is the same cusp pocket, and the refined flood does exactly
   * what it does on the bare peanut — it walks out of the window along the
   * wedge. Reading that as drainage deleted a chamber of a genuine hole and
   * flipped its sample from paper to ink. Drainage is a statement about the
   * **global** exterior, so the escape point is now checked against the coarse
   * grid's border-connected outside mask: outside the box it is drainage and
   * the speck goes, inside the box it is a corridor and the chamber stays. The
   * bare peanut is run at the same call parameters below, so the verdicts flip
   * on the wall and on nothing else.
   *
   * `maxCells` is pinned so the enclosure — which triples the drawing's extent —
   * does not coarsen the grid away from the ≈0.2px cell that puts a sample in
   * the wedge tip in the first place. It is the fixture holding the cusp still,
   * not part of what is being tested.
   */
  it("keeps a sub-cell chamber whose corridor drains into an enclosed cavity", () => {
    const MARGIN = 25;
    const CELLS = 480;
    const c = at(19, 27)[0];
    const box: Polyline = [
      { x: -R - MARGIN, y: -R - MARGIN },
      { x: c.x + R + MARGIN, y: -R - MARGIN },
      { x: c.x + R + MARGIN, y: c.y + R + MARGIN },
      { x: -R - MARGIN, y: c.y + R + MARGIN },
      { x: -R - MARGIN, y: -R - MARGIN },
    ];
    const lines: Polyline[] = [at(0, 0), at(19, 27), box];

    const bare = freshStats();
    rasterUnionRings([at(0, 0), at(19, 27)], R, CELLS, RASTER_CAP_CELLS, bare);
    const enclosed = freshStats();
    const rings = rasterUnionRings(lines, R, CELLS, RASTER_CAP_CELLS, enclosed);

    // Same two candidates, opposite verdicts — the only difference is the wall.
    expect(bare).toMatchObject({ candidates: 2, kept: 0, dropped: 2 });
    expect(enclosed, `ring areas: ${rings.map((r) => polygonArea(r).toFixed(4))}`).toEqual({
      candidates: 2,
      kept: 2,
      dropped: 0,
      keptUnrefined: 0,
      // A component that leaves its window has no closed contour inside it, so
      // these two keeps stay on their coarse rings (cf. the pinhole below).
      replaced: 0,
      ...SPARSE_PATH,
    });

    // Three structural rings — the box's outer skin, the cavity inside it, the
    // peanut — plus the two chambers.
    expect(rings).toHaveLength(5);
    const spec = rasterGridSpec(lines, R, CELLS, RASTER_CAP_CELLS)!;
    const kept = rings.filter((ring) => Math.abs(polygonArea(ring)) <= spec.cell ** 2);
    expect(kept).toHaveLength(2);

    // …and they are the two cusps, not specks from somewhere else. The cusps sit
    // on the neck's midline, `out` px either side of the centre-to-centre axis.
    const u = { x: Math.cos((27 * Math.PI) / 180), y: Math.sin((27 * Math.PI) / 180) };
    const nrm = { x: -u.y, y: u.x };
    const off = Math.sqrt(R * R - 9.5 * 9.5);
    const cusps = [1, -1].map((k) => ({
      x: 9.5 * u.x + k * off * nrm.x,
      y: 9.5 * u.y + k * off * nrm.y,
    }));
    for (const ring of kept) {
      const centre = ringCentre(ring);
      const nearest = Math.min(...cusps.map((q) => Math.hypot(centre.x - q.x, centre.y - q.y)));
      expect(nearest, `sub-cell ring at ${centre.x.toFixed(3)},${centre.y.toFixed(3)}`).toBeLessThan(
        spec.cell,
      );
    }

    // The composition still reads correctly at large: wall is ink, the chamber
    // between wall and peanut is paper, the peanut is ink, outside is paper.
    expect(pointInSilhouette({ x: -R - MARGIN, y: 0 }, rings)).toBe(true);
    expect(pointInSilhouette({ x: -R - MARGIN + 12, y: 0 }, rings)).toBe(false);
    expect(pointInSilhouette({ x: 0, y: 0 }, rings)).toBe(true);
    expect(pointInSilhouette({ x: -R - MARGIN - 12, y: 0 }, rings)).toBe(false);
  });

  it("returns one boundary ring for a near-tangent neck at an off-axis angle", () => {
    // Second regression, same shape as 17.4/2° one rotation over.
    const pts: Polyline[] = [at(0, 0), at(19, 27)];
    const rings = rasterUnionRings(pts, R);
    expect(rings.length, `ring areas: ${rings.map((r) => polygonArea(r).toFixed(4))}`).toBe(1);
    expect(Math.abs(polygonArea(rings[0]))).toBeCloseTo(unionArea(R, 19), 0);
    for (const p of [{ x: 0, y: 0 }, { x: 16.9, y: 8.6 }, { x: 8.5, y: 4.3 }]) {
      expect(pointInSilhouette(p, rings)).toBe(true);
    }
  });

  it("keeps two rings when the blobs genuinely do not touch", () => {
    for (const d of [21, 60]) {
      const rings = rasterUnionRings([at(0, 0), at(d, 2)], R);
      expect(rings.length, `centres ${d}px apart`).toBe(2);
      for (const ring of rings) {
        expect(Math.abs(polygonArea(ring))).toBeCloseTo(Math.PI * R * R, 0);
      }
    }
  });

  it("is stable as the blobs are swept through the touching point", () => {
    // One ring while they overlap, two once they separate — never a speck in
    // between, at any approach angle. 20px is exactly tangent, so it is excluded
    // as a genuine tie. The angles are swept because the neck's orientation
    // relative to the lattice is what decides which cells go saddle at all:
    // 0°/45° are the two symmetric readings and 2°/27°/63°/88° are the lopsided
    // ones, where a cell's saddle sits well off its centre.
    const angles = [0, 2, 27, 45, 63, 88];
    const specked: string[] = [];
    for (const [d, want] of [
      [12, 1], [15, 1], [17.4, 1], [19, 1], [19.9, 1],
      [20.5, 2], [25, 2], [40, 2],
    ] as const) {
      for (const deg of angles) {
        const pts = [at(0, 0), at(d, deg)];
        const stats = freshStats();
        const rings = rasterUnionRings(pts, R, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
        const where = `d=${d} deg=${deg}: ${rings.map((r) => polygonArea(r).toFixed(4))}`;
        expect(rings.length, where).toBe(want);
        expect(stats.kept, `${where} kept a sub-cell ring`).toBe(0);
        expect(stats.keptUnrefined, `${where} kept a sub-cell ring unexamined`).toBe(0);
        if (stats.candidates > 0) specked.push(`${d}/${deg}`);
        expect(Math.abs(polygonArea(rings[0])), where).toBeCloseTo(
          want === 1 ? unionArea(R, d) : Math.PI * R * R,
          0,
        );
      }
    }
    // Exactly the documented cusp positions produce a sub-cell candidate at all,
    // so a change in the raster that creates (or stops creating) them fails here
    // rather than passing quietly.
    expect(specked).toEqual([...CUSP_SPECKS]);
  });
});

/**
 * A sub-cell ring is not automatically noise. The raster holds the *exact*
 * segment set and distance function, so when a candidate feature is finer than
 * the grid it can go and look instead of guessing from its area — and the two
 * cases really do differ: the cusp specks above are an artefact of sampling a
 * wedge whose channel to the outside is finer than a cell, while the pinhole
 * below is a genuine enclosed pocket that happens to catch a single sample.
 *
 * The fixture: a closed `2·HALF` square outline buffered at radius 4, with a
 * tail stroke attached at one corner — the tail is there only to widen the
 * drawing until the adaptive grid picks a cell of ≈0.157px, which is what makes
 * the hole land on exactly one sample. Points further than 4px from all four
 * sides form a real `2(HALF−4)` square pocket at the centre; the grid catches
 * one sample inside it, and the raw contour reports it as a ring of |area|
 * ≈ 0.02 against a cell² of ≈0.025 — sub-cell, and so a candidate.
 *
 * Blanket-filtering everything below a cell² deleted that ring and flipped the
 * centre of the square from outside the silhouette to inside — a hole in the
 * drawing filled in by the approximation.
 *
 * **Keeping the ring is only half the fix.** The coarse ring carries up to a
 * cell of positional error, which on a feature two thirds of a cell across is
 * error the size of the feature: at HALF = 4.05 the pinhole was kept and the
 * centre *still* came back inside the silhouette, because the ring the raster
 * reported sat 0.02px off the pocket it stood for. (The 8.2 case below is the
 * one that happened to be pinned first, and it passes either way — which is
 * exactly why it could not catch this.) A confirmed feature is therefore
 * re-drawn at refinement resolution, which is where its true extent already
 * lives: `replaced` in the stats, and a ring whose bounds are the pocket's.
 */
describe.each([4.05, 4.1])("sub-cell rings are decided on evidence — half %s", (HALF) => {
  const PINHOLE: Polyline[] = [
    [
      { x: -HALF, y: -HALF },
      { x: HALF, y: -HALF },
      { x: HALF, y: HALF },
      { x: -HALF, y: HALF },
      { x: -HALF, y: -HALF },
    ],
    [{ x: HALF, y: HALF }, { x: HALF + 14, y: HALF + 14 }],
  ];
  /** Half-width of the true pocket: everything further than the radius. */
  const POCKET = HALF - OUTLINE_BASE_RADIUS;

  it("the fixture really does have a hole — the centre is HALF px from every stroke", () => {
    // Guards the fixture itself: if the geometry ever stops enclosing a pocket,
    // the test below stops meaning anything.
    const rings = derivedRegionRings(PINHOLE, { of: "n", kind: "bbox" }); // cheap sanity
    expect(rings).toHaveLength(1);
    expect(distToRings({ x: 0, y: 0 }, PINHOLE)).toBeCloseTo(HALF, 9);
    expect(POCKET).toBeGreaterThan(0);
  });

  it("keeps a real sub-cell hole instead of filling it in", () => {
    const stats = freshStats();
    const rings = rasterUnionRings(
      PINHOLE,
      OUTLINE_BASE_RADIUS,
      RASTER_MAX_CELLS,
      RASTER_CAP_CELLS,
      stats,
    );
    expect(rings).toHaveLength(2);
    // The whole point: the centre of the square is *not* in the silhouette.
    expect(pointInSilhouette({ x: 0, y: 0 }, rings)).toBe(false);
    // …while the ink around it is.
    expect(pointInSilhouette({ x: HALF, y: 0 }, rings)).toBe(true);
    expect(pointInSilhouette({ x: 0, y: HALF }, rings)).toBe(true);
    // …and everything outside the buffered square still is not.
    expect(pointInSilhouette({ x: 0, y: HALF + OUTLINE_BASE_RADIUS + 1 }, rings)).toBe(false);
    expect(stats).toEqual({
      candidates: 1,
      kept: 1,
      dropped: 0,
      keptUnrefined: 0,
      replaced: 1,
      ...SPARSE_PATH,
    });
  });

  it("reports the hole where it actually is, to refinement resolution", () => {
    const spec = rasterGridSpec(PINHOLE, OUTLINE_BASE_RADIUS)!;
    const rings = rasterUnionRings(PINHOLE, OUTLINE_BASE_RADIUS);
    expect(rings).toHaveLength(2);
    const hole = rings.reduce((a, b) =>
      Math.abs(polygonArea(a)) < Math.abs(polygonArea(b)) ? a : b,
    );
    // The pocket is the square of points further than the radius from all four
    // sides: centred on the origin, POCKET px to each side. A ring built on the
    // coarse lattice can only place that to within a cell (0.157px) — a whole
    // pocket's width out. The refined one lands on it to a refined cell.
    const refinedCell = spec.cell / REFINE_FACTOR;
    for (const p of hole) {
      expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeCloseTo(POCKET, 1);
      expect(Math.abs(Math.max(Math.abs(p.x), Math.abs(p.y)) - POCKET)).toBeLessThan(2 * refinedCell);
    }
    const centre = ringCentre(hole);
    expect(Math.hypot(centre.x, centre.y)).toBeLessThan(refinedCell);
  });
});

/**
 * A dense field of genuine sub-cell holes — the case that sized the budget.
 *
 * Two review rounds shaped this: first "over budget" was read as "not real"
 * and 2 977 of 3 136 real holes were deleted; then fail-preserve kept the
 * ring *count* right but a kept-unrefined coarse ring is displaced by up to a
 * cell, so on an adversarial variant 1 715 hole centres still classified as
 * ink. Positional truth needs refinement, so the budget now scales with the
 * coarse grid (REFINE_BUDGET_PER_COARSE_CELL) and this density refines fully.
 *
 * The fixture is a 20px grid of strokes buffered at 8.8, which leaves a 56 × 56
 * lattice of 2.4 × 2.4 pockets — 3 136 holes that are unambiguously there, each
 * enclosed by 6.4px of solid ink on every side, each below the 2.22px grid's
 * cell² and so a refinement candidate. Refining all of them costs ~20M refined
 * cells against a budget of 1M.
 *
 * Reading an unaffordable candidate as "not real" therefore filled in 2 977 of
 * the 3 136 holes: stats came back `{candidates: 3136, kept: 159, dropped:
 * 2977}` and 159 of the 3 136 hole centres classified as paper — the other
 * 2 977 read as solid ink, on no evidence whatsoever. The budget bounds what
 * the raster may *look at*; it cannot be allowed to bound what the raster is
 * willing to *believe*, so a candidate it cannot afford keeps the ring marching
 * squares drew and is counted as `keptUnrefined`.
 */
describe("a spent refinement budget preserves rings, it does not delete them", () => {
  const PITCH = 20;
  const N = 56;
  const RADIUS = 8.8;
  /** Every genuine pocket: 2.4 × 2.4, centred between four grid lines. */
  const POCKET = PITCH - 2 * RADIUS;
  const LATTICE: Polyline[] = Array.from({ length: 2 * (N + 1) }, (_, i) => {
    const k = Math.floor(i / 2) * PITCH;
    const end = N * PITCH;
    return i % 2 === 0
      ? [{ x: 0, y: k }, { x: end, y: k }]
      : [{ x: k, y: 0 }, { x: k, y: end }];
  });
  const holeCentre = (i: number): Point => ({
    x: (Math.floor(i / N) + 0.5) * PITCH,
    y: ((i % N) + 0.5) * PITCH,
  });

  it("the fixture really does hold 3 136 sub-cell holes", () => {
    const spec = rasterGridSpec(LATTICE, RADIUS)!;
    expect(POCKET).toBeCloseTo(2.4, 9);
    // Every pocket is a real one: its centre is 10px from the nearest stroke,
    // well past the 8.8 buffer, and its walls are 6.4px of solid ink.
    expect(distToRings(holeCentre(0), LATTICE)).toBeCloseTo(PITCH / 2, 9);
    // …and each is about one cell across, so the contour drawn round the single
    // sample it catches comes back sub-cell — a candidate, 3 136 times over
    // (pinned as `stats.candidates` below).
    expect(POCKET / spec.cell).toBeGreaterThan(0.5);
    expect(POCKET / spec.cell).toBeLessThan(1.5);
    // …and refining all of them is far more than the budget allows.
    expect(N * N * (2 * REFINE_PAD_CELLS * REFINE_FACTOR) ** 2).toBeGreaterThan(
      REFINE_CELL_BUDGET,
    );
  });

  it("refines every real hole under the grid-proportional budget", () => {
    const stats = freshStats();
    const rings = rasterUnionRings(LATTICE, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);

    expect(stats.candidates).toBe(N * N);
    expect(stats.dropped).toBe(0);
    // Under the cost-optimal decision (review round-7) this density escalates:
    // 3 136 windows of 82² = 21.1M refined cells vs one 4× whole-extent pass
    // of ~4.1M — the fine pass is 5× cheaper and registers every pocket
    // uniformly. At the fine cell the 2.4px pockets are ~4 cells across, so no
    // sub-cell candidates remain.
    expect(stats.escalated).toBe(true);
    expect(stats.fineCandidates).toBe(0);
    expect(stats.keptUnrefined).toBe(0);
    expect(stats.kept).toBe(0);
    expect(stats.replaced).toBe(0);
    // One outer boundary plus one ring per hole: nothing was filled in.
    expect(rings).toHaveLength(1 + N * N);

    // Fine-grid holes come back as the pocket itself, 2.4 × 2.4, to within the
    // fine cell's interpolation error.
    const exact = rings.filter((r) => Math.abs(Math.abs(polygonArea(r)) - POCKET ** 2) < 0.6);
    expect(exact.length).toBe(N * N);
  });

  it("stays correct when a remote point reshapes the adaptive grid (review round-5 repro)", () => {
    // One independent dot far outside the lattice cannot affect the 3 136
    // analytic holes — it only changes the adaptive cell size. Under the fixed
    // budget this left 1 715 hole centres classifying as ink (misregistered
    // unrefined coarse rings); proportional sizing refines them all.
    const stats = freshStats();
    const withRemote = [...LATTICE, [{ x: 560, y: 1200 }]];
    const rings = rasterUnionRings(withRemote, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
    expect(stats.candidates).toBeGreaterThanOrEqual(N * N);
    expect(stats.keptUnrefined).toBe(0);
    expect(stats.dropped).toBe(0);
    for (let i = 0; i < 64; i++) {
      const p = holeCentre((i * 617) % (N * N));
      expect(pointInSilhouette(p, rings), `hole at ${p.x},${p.y}`).toBe(false);
    }
  });


  it("classifies the lattice correctly — paper in the holes, ink in the walls", () => {
    const rings = rasterUnionRings(LATTICE, RADIUS);
    // A deterministic scatter over the lattice; the full 3 136-point sweep is
    // the same answer at 80× the cost (every hole passes).
    for (let i = 0; i < 48; i++) {
      const p = holeCentre((i * 617) % (N * N));
      expect(pointInSilhouette(p, rings), `hole at ${p.x},${p.y}`).toBe(false);
    }
    // …and the ink between them still reads as ink.
    for (const p of [
      { x: PITCH, y: PITCH },
      { x: PITCH / 2, y: 2 * PITCH },
      { x: 3 * PITCH, y: 3.5 * PITCH },
    ]) {
      expect(pointInSilhouette(p, rings), `wall at ${p.x},${p.y}`).toBe(true);
    }
    // …and outside the lattice is paper.
    expect(pointInSilhouette({ x: -RADIUS - 2, y: -RADIUS - 2 }, rings)).toBe(false);
  });

  it("still resolves inside the wall-clock budget", () => {
    // The densest refinement case in the suite: 3 136 candidates, ~160 windows
    // opened before the budget closes, ~160 refined rings each checked against
    // 3 136 siblings for the substitution guard. Measured ~75ms on the dev
    // machine (M-series, node 24) against the same 250ms ceiling — the guard is
    // bbox-prefiltered, so this is where an accidental quadratic would show.
    const ms = timeBest(() => rasterUnionRings(LATTICE, RADIUS), 2);
    // Under the cost-optimal decision (review round-7) this fixture escalates
    // — one 4× whole-extent pass instead of 3 136 overlapping windows — which
    // is both the correct answer and ~4× cheaper than the per-window ~1.24s
    // it used to cost. The generous ceiling still guards against an
    // accidental quadratic without flaking on CI variance.
    expect(ms, `dense lattice took ${ms.toFixed(1)}ms`).toBeLessThan(2000);
  });
});

/**
 * Plotter-material density — the case per-window refinement cannot reach at any
 * budget, and the one that forces escalation (review round-6).
 *
 * The fixture is the lattice above scaled up: pitch 20 over a 3 400px extent —
 * 342 crossing strokes, 28 900 pockets — outlined at radius 1. The default cap
 * gives 6.64px cells, so the widened effective radius is 6.64 and each pocket is
 * 6.71px across: one cell, and so a sub-cell candidate 28 896 times over.
 *
 * **Radius 1, not the reviewer's 4, and that is the exact tier's doing.** The
 * density here has always come from the *widened* radius — which is the cell,
 * and so is set by the extent and the cap rather than by what was asked for.
 * Since `EXACT_MAX_CELLS` a default-cap call widens only when the exact grid is
 * unaffordable, i.e. past ~2 066 radii of extent: at radius 4 this drawing is
 * 852 radii wide, gets a 4px cell, and its pockets are 12px — three cells across
 * and not a candidate for anything (pinned below: it resolves without escalating
 * at all, 2.7× faster). At radius 1 it is 3 403 radii wide, past the ceiling, so
 * the widening still governs and the fixture is the one the review measured,
 * cell for cell — 6.64px against 6.66px. What it now additionally pins is the
 * beyond-ceiling contract: `radiusWidened` true, said out loud rather than left
 * for the caller to infer from a fatter region.
 *
 * The per-window path cannot carry that, and not by a tunable margin. A window
 * is the candidate's span plus two cells of padding on every side, sampled 16×
 * finer — ~5 600 cells for a compact one — while the candidates themselves sit
 * one per nine coarse cells. Demand is therefore ~600× the whole grid, against
 * an allowance that is 128× it: 162M cells wanted, 34.2M available. Measured
 * before this change: 6 116 candidates refined, **22 783 preserved unrefined**,
 * and because an unrefined coarse ring is displaced by up to a cell — the whole
 * width of the feature here — **166 of 256 sampled pocket centres came back as
 * ink**, each one analytically 10px from the nearest stroke against a 6.64px
 * radius. It took 10.1s to get that wrong.
 *
 * Raising the budget does not fix it: the windows *overlap*, so the same paper
 * is re-rasterised once per neighbour. Escalation drops the per-candidate
 * question entirely and rasters the whole extent at `ESCALATE_FACTOR`× once —
 * at which resolution a pocket is four fine cells across, not one, so there is
 * nothing sub-cell left to ask about (`fineCandidates: 0`) and the contour is
 * simply right. Measured after: 0 of 256 misclassified, 330ms.
 */
describe("a candidate field too dense to refine window-by-window escalates", () => {
  const PITCH = 20;
  const N = 170;
  const RADIUS = 1;
  const LATTICE: Polyline[] = Array.from({ length: 2 * (N + 1) }, (_, i) => {
    const k = Math.floor(i / 2) * PITCH;
    const end = N * PITCH;
    return i % 2 === 0
      ? [{ x: 0, y: k }, { x: end, y: k }]
      : [{ x: k, y: 0 }, { x: k, y: end }];
  });
  const holeCentre = (i: number): Point => ({
    x: (Math.floor(i / N) + 0.5) * PITCH,
    y: ((i % N) + 0.5) * PITCH,
  });

  it("the fixture really is past the per-window path's density ceiling", () => {
    // Guards the fixture: if it ever stops exhausting the allowance it stops
    // exercising escalation, and the test below would pass on the sparse path.
    const spec = rasterGridSpec(LATTICE, RADIUS)!;
    // The escalation decision is cost-optimal (review round-7): per-window
    // demand vs the fine pass's own cost. Guard that this fixture still sits
    // on the escalating side of that comparison.
    const fineCost = spec.gw * ESCALATE_FACTOR * (spec.gh * ESCALATE_FACTOR);
    // One window per pocket, each the pocket's ~1 cell plus 2 cells of padding
    // either side, at REFINE_FACTOR× — a floor on the true demand.
    const window = ((1 + 2 * REFINE_PAD_CELLS) * REFINE_FACTOR) ** 2;
    expect(N * N * window).toBeGreaterThan(fineCost);

    // …and the radius really is still widened, which is what makes the pockets
    // sub-cell in the first place: the grid that would hold a 1px radius over
    // 3 403px of extent is 3 403 cells a side, and EXACT_MAX_CELLS affords
    // 2 066, so this drawing is past the exact tier and stays widened.
    expect(spec.effectiveRadius).toBeGreaterThan(RADIUS);
    const exactSide = Math.ceil((spec.cell * spec.cells) / RADIUS);
    expect((exactSide + 6) ** 2, `exact grid ${exactSide + 6}²`).toBeGreaterThan(EXACT_MAX_CELLS);

    // …and every pocket is unambiguously real: its centre is 10px from the
    // nearest stroke against a 6.64px effective radius, and its walls are
    // 6.64px of solid ink.
    expect(distToRings(holeCentre(0), LATTICE)).toBeCloseTo(PITCH / 2, 9);
    expect(spec.effectiveRadius).toBeLessThan(PITCH / 2);
    // …and about one *coarse* cell across, which is what makes it a candidate…
    const pocket = PITCH - 2 * spec.effectiveRadius;
    expect(pocket / spec.cell).toBeGreaterThan(0.5);
    expect(pocket / spec.cell).toBeLessThan(1.5);
    // …and comfortably more than one *fine* cell across, which is what makes
    // escalating a fix rather than a smaller version of the same problem.
    expect(pocket / (spec.cell / ESCALATE_FACTOR)).toBeGreaterThan(3);
  });

  it("blank extent cannot suppress escalation (review round-7 repro)", () => {
    // A stray point far into empty space inflates the grid without adding a
    // single candidate. Under the allowance-gated decision that blank area
    // RAISED the allowance and kept the call on the per-window path — 23 474
    // of 28 900 real pockets read as ink. Cost-optimally, blank extent only
    // makes the fine pass costlier; demand is unchanged, so it still wins.
    const stats = freshStats();
    const withBlank = [...LATTICE, [{ x: 4150, y: 4150 }]];
    const rings = rasterUnionRings(withBlank, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
    expect(stats.escalated).toBe(true);
    expect(stats.dropped).toBe(0);
    expect(stats.keptUnrefined).toBe(0);
    for (let i = 0; i < 256; i++) {
      const p = holeCentre((i * 5449) % (N * N));
      expect(pointInSilhouette(p, rings), `hole at ${p.x},${p.y}`).toBe(false);
    }
  });

  it("escalates once, and registers every pocket where it actually is", () => {
    const stats = freshStats();
    const rings = rasterUnionRings(LATTICE, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);

    // The coarse grid saw the density — one sub-cell candidate per pocket, bar
    // the few whose contour came out a hair over a cell² and went straight
    // through as an ordinary ring (28 896 of 28 900 here; which pockets those
    // are is a matter of where the lattice falls against the grid's phase).
    expect(stats.escalated).toBe(true);
    // …and the buffer they were found on is the widened one, said out loud.
    expect(stats.radiusWidened).toBe(true);
    expect(stats.candidates).toBeGreaterThan(N * N - 8);
    expect(stats.candidates).toBeLessThanOrEqual(N * N);
    // …and at 4× there is nothing sub-cell left to ask about, so no window is
    // opened at all: the escalated grid resolves the pockets outright.
    expect(stats.fineCandidates).toBe(0);
    expect(stats.kept + stats.dropped + stats.keptUnrefined).toBe(0);
    // Nothing preserved-unrefined (the round-5 failure) and nothing deleted
    // (the round-4 one).
    expect(stats.keptUnrefined).toBe(0);
    expect(stats.dropped).toBe(0);

    // One outer boundary plus one ring per pocket — every hole present, exactly
    // once, with nothing filled in and nothing invented.
    expect(rings).toHaveLength(1 + N * N);

    // The finding itself: a deterministic 256-centre sample, every one of which
    // is 10px from the nearest stroke and so paper. 166 of these read as ink
    // before escalation existed.
    let ink = 0;
    for (let i = 0; i < 256; i++) {
      const p = holeCentre((i * 617) % (N * N));
      if (pointInSilhouette(p, rings)) ink++;
    }
    expect(ink, `${ink}/256 pocket centres classified as ink`).toBe(0);

    // …and the ink between the pockets still reads as ink.
    for (const p of [
      { x: PITCH, y: PITCH },
      { x: PITCH / 2, y: 40 * PITCH },
      { x: 100 * PITCH, y: 137.5 * PITCH },
    ]) {
      expect(pointInSilhouette(p, rings), `wall at ${p.x},${p.y}`).toBe(true);
    }
    // …and outside the drawing is paper. Stated against the *widened* radius,
    // which is what the corner is actually buffered by here (6.64px, against
    // the 1px asked for) — a point 3px out would be inside it.
    expect(pointInSilhouette({ x: -PITCH, y: -PITCH }, rings)).toBe(false);
  });

  it("costs less than the per-window path it replaces, not more", () => {
    // 10.1s before (162M refined cells demanded, 34.2M spent, 22 783 pockets
    // left misregistered); ~330ms after, for one 2 068² raster and a contour.
    // The ceiling is the same generous per-fixture one the 56 × 56 lattice
    // carries — what is being pinned is that escalation is the *cheap* path, so
    // a regression to per-window refinement at this density fails here.
    const ms = timeBest(() => rasterUnionRings(LATTICE, RADIUS), 1);
    expect(ms, `dense 170x170 lattice took ${ms.toFixed(1)}ms`).toBeLessThan(2000);
  });

  /**
   * Blank extent coarsens the *grid*, not just the escalation decision — the
   * round-8 finding, and the reason the pipeline now starts by decomposing the
   * drawing into clusters.
   *
   * Round-7 stopped a stray point from suppressing escalation. It could not
   * stop the stray from inflating the bounding box the grid is sized from: at
   * a stray 1 150px past the lattice's corner the 512-cap grid's cell grows
   * from 6.64px to 8.89px, the widened effective radius grows with it, and the
   * 20px pitch leaves pockets of only 2.22px — *thinner than the escalated fine
   * grid's own 2.22px cell*. So escalation fired, correctly and expensively,
   * and still landed on a grid too coarse to register the pockets: 28 224 FINE
   * candidates, 21 828 of them past the inherited allowance and preserved
   * unrefined, and (measured on this fixture, four stray placements) 120–132 of
   * 256 real pocket centres classifying as ink, in 6.4–9.0 seconds.
   *
   * The grid's resolution was tracking the bounding box rather than the ink,
   * and no budget or escalation factor fixes that, because the coarsening
   * happens before either is consulted. Cluster decomposition does: the stray
   * and the lattice are more than `2 · effectiveRadius` apart, so their
   * buffered unions provably cannot meet, and each is rastered on a grid sized
   * to its own extent. The lattice is then resolved exactly as if the stray
   * were not in the drawing at all — which is what the `toEqual(BARE)` below
   * says, counter for counter — and the stray comes back as its own small disc.
   */
  describe("a stray in empty space cannot coarsen the ink (review round-8)", () => {
    /** The four placements the reviewer pinned: diagonal, each axis, and both. */
    const STRAYS = {
      "diagonally past the corner": [{ x: 4550, y: 4550 }],
      "off the x axis only": [{ x: 4550, y: 1700 }],
      "off the y axis only": [{ x: 1700, y: 4550 }],
      "two orthogonal strays": [
        { x: 4550, y: 1700 },
        { x: 1700, y: 4550 },
      ],
    } as const;

    /** The lattice on its own — what every case below has to reproduce. */
    const bareStats = () => {
      const s = freshStats();
      rasterUnionRings(LATTICE, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, s);
      return s;
    };

    it("the fixture really does defeat escalation without decomposition", () => {
      // Guards the fixture: if the stray ever stops coarsening the grid past
      // the escalated fine cell, these cases stop exercising round-8 and would
      // pass on the undecomposed path.
      const alone = rasterGridSpec(LATTICE, RADIUS)!;
      const withStray = rasterGridSpec([...LATTICE, [STRAYS["diagonally past the corner"][0]]], RADIUS)!;
      expect(withStray.effectiveRadius).toBeGreaterThan(alone.effectiveRadius);

      // On the lattice's own extent a pocket is ~4 fine cells across, which is
      // what makes escalation a fix…
      const pocketAlone = PITCH - 2 * alone.effectiveRadius;
      expect(pocketAlone / (alone.cell / ESCALATE_FACTOR)).toBeGreaterThan(3);
      // …and on the inflated one it is *under* a fine cell, which is why
      // escalating there fixed nothing.
      const pocketInflated = PITCH - 2 * withStray.effectiveRadius;
      expect(pocketInflated / (withStray.cell / ESCALATE_FACTOR)).toBeLessThan(1);
    });

    it.each(Object.entries(STRAYS))("resolves the lattice at full fidelity — %s", (_label, pts) => {
      const BARE = bareStats();
      const stats = freshStats();
      const lines = [...LATTICE, ...pts.map((p) => [p] as Polyline)];
      const rings = rasterUnionRings(lines, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);

      // The lattice cluster is rastered exactly as it is alone, so every
      // counter matches the bare drawing's: same 28 899 coarse candidates, same
      // escalation, nothing sub-cell left on the fine grid, nothing dropped and
      // nothing preserved-unrefined. Before decomposition this read
      // `{candidates: 1764, kept: 6198, dropped: 198, keptUnrefined: 21828,
      // replaced: 6198, fineCandidates: 28224}`.
      expect(stats).toEqual(BARE);
      expect(stats.dropped).toBe(0);
      expect(stats.keptUnrefined).toBe(0);
      expect(stats.escalated).toBe(true);

      // One outer boundary, one ring per pocket, one disc per stray — nothing
      // filled in and nothing invented. 28 028 / 28 171 rings before.
      expect(rings).toHaveLength(1 + N * N + pts.length);

      // The finding itself: every sampled pocket centre is 10px from the
      // nearest stroke and so paper. 120 / 132 of these read as ink before.
      let ink = 0;
      for (let i = 0; i < 256; i++) {
        const p = holeCentre((i * 617) % (N * N));
        if (pointInSilhouette(p, rings)) ink++;
      }
      expect(ink, `${ink}/256 pocket centres classified as ink`).toBe(0);

      // …and the strays are present, each as its own ring, each buffered at the
      // radius that was actually asked for rather than at the lattice's widened
      // one. That is the honest half of per-cluster `effectiveRadius`: the disc
      // came back with |area| ≈ 248 (r ≈ 8.9) when one grid served the whole
      // drawing, and ≈ 3.14 (r = 1) now that the stray has a grid of its own —
      // in fact its own closed form, since a lone dot is a disc exactly.
      for (const q of pts) {
        const near = rings.filter((r) => {
          const c = ringCentre(r);
          return Math.hypot(c.x - q.x, c.y - q.y) < RADIUS;
        });
        expect(near, `stray at ${q.x},${q.y}`).toHaveLength(1);
        const area = Math.abs(polygonArea(near[0]));
        expect(area / (Math.PI * RADIUS * RADIUS), `stray disc area ${area.toFixed(2)}`).toBeCloseTo(
          1,
          1,
        );
        // …and it is a disc, not a smear: every vertex one radius from the dot.
        for (const p of near[0]) {
          expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeCloseTo(RADIUS, 0);
        }
      }

      // …and the ink between the pockets still reads as ink, while the paper
      // between the lattice and the stray does not.
      expect(pointInSilhouette({ x: PITCH, y: PITCH }, rings)).toBe(true);
      expect(pointInSilhouette({ x: 100 * PITCH, y: 137.5 * PITCH }, rings)).toBe(true);
      expect(pointInSilhouette({ x: 3900, y: 3900 }, rings)).toBe(false);
    });

    it.each(Object.entries(STRAYS))("costs no more than the lattice alone — %s", (_label, pts) => {
      // 8.98s / 6.42s / 6.35s / 8.81s before decomposition, for a *worse*
      // answer: the inflated grid pushed 28 224 candidates onto the per-window
      // path. ~200–260ms after — the lattice's own cost plus a 12 × 12 grid per
      // stray. The ceiling is the same generous one the fixture already
      // carries; what fails here is a regression to rastering the blank space.
      const lines = [...LATTICE, ...pts.map((p) => [p] as Polyline)];
      const ms = timeBest(() => rasterUnionRings(lines, RADIUS), 1);
      expect(ms, `lattice + ${pts.length} stray took ${ms.toFixed(1)}ms`).toBeLessThan(2000);
    });
  });

  /**
   * Separating the ink must not *cost* the ink its resolution — the round-9
   * finding, and the end of the last budget that was stated relative to the
   * bounding box.
   *
   * Round-8 gave every cluster a grid sized to its own extent, then held the
   * total to `4 ×` the single whole-extent grid it replaced. That comparison is
   * circular: the single grid is sized by the bounding box, and the bounding box
   * is the thing decomposition exists to stop trusting. Push the ink apart and
   * the divisor grows while the demand does not, so the budget bites hardest
   * exactly where decomposition was supposed to help.
   *
   * Three copies of the 170 × 170 pocket lattice 100px apart is that case, and
   * it is not exotic — it is a plate of panels, the ordinary shape of a plotter
   * page. The whole-drawing grid has 20.3px cells against the panels' own 6.7px,
   * so `4 × 518 × 174` allowance against `3 × 517 × 517` demand trimmed every
   * panel's cap from 512 cells to 343. At 343 the panel's cell is 9.94px, the
   * widened radius goes with it, and the 20px pitch has nothing left: **86 703
   * rings collapsed to 3, with all 768 sampled pocket centres reading as solid
   * ink.** Four panels: 4 rings, 1 024 / 1 024 wrong. The drawing did not get
   * harder — it got *wider*, and the budget read that as a reason to look less
   * carefully.
   *
   * A trimmed cap is not a cheaper answer, it is a wrong one, so there is no
   * trimming below what each cluster's own ink asks for. The only bound left is
   * an absolute wall on the total (see `CLUSTER_TOTAL_CELL_WALL`), the total is
   * proportional to ink rather than to page area, and when the wall does bite
   * the call says so in `trimmed` instead of quietly drawing something else.
   */
  describe("separated panels are each priced on their own ink (review round-9)", () => {
    /** The lattice shifted `dx` to the right — one panel of the plate. */
    const panel = (dx: number): Polyline[] =>
      LATTICE.map((line) => line.map((p) => ({ x: p.x + dx, y: p.y })));
    /** `n` panels in a row, 100px of blank paper between them. */
    const PANEL_PITCH = N * PITCH + 100;
    const panels = (n: number): Polyline[] =>
      Array.from({ length: n }, (_, i) => panel(i * PANEL_PITCH)).flat();
    const pocketIn = (p: number, i: number): Point => ({
      x: p * PANEL_PITCH + (Math.floor(i / N) + 0.5) * PITCH,
      y: ((i % N) + 0.5) * PITCH,
    });

    it("the fixture really does defeat a bounding-box-relative budget", () => {
      // Guards the fixture: if the panels ever stop tripping the old `4 ×
      // single grid` allowance, the cases below stop exercising round-9.
      const alone = rasterGridSpec(panel(0), RADIUS)!;
      const plate = rasterGridSpec(panels(3), RADIUS)!;
      const demand = 3 * alone.gw * alone.gh;
      const oldAllowance = 4 * plate.gw * plate.gh;
      expect(demand, `demand ${demand} vs old allowance ${oldAllowance}`).toBeGreaterThan(
        oldAllowance,
      );

      // …and the trim that allowance implied really did swallow the pitch: the
      // cap falls from 512 to 342 cells, which puts the panel's own cell at
      // 9.95px, widens the radius with it, and leaves 0.11px of pocket — a
      // twentieth of even the *escalated* fine cell, so no amount of looking
      // harder gets it back.
      const trimmedCap = Math.floor(alone.cells * Math.sqrt(oldAllowance / demand));
      expect(trimmedCap).toBe(342);
      const trimmed = rasterGridSpec(panel(0), RADIUS, trimmedCap, trimmedCap)!;
      const pocket = PITCH - 2 * trimmed.effectiveRadius;
      expect(pocket / (trimmed.cell / ESCALATE_FACTOR), `pocket ${pocket.toFixed(3)}px`).toBeLessThan(
        0.1,
      );
      // …while at its own cap the pocket is four escalated fine cells across.
      expect((PITCH - 2 * alone.effectiveRadius) / (alone.cell / ESCALATE_FACTOR)).toBeGreaterThan(3);
    });

    it.each([1, 2, 3, 4])("resolves every pocket of every panel — %s panel(s)", (n) => {
      const stats = freshStats();
      const rings = rasterUnionRings(panels(n), RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);

      // One outer boundary and N² pockets per panel — nothing lost, nothing
      // invented, and nothing borrowed from a neighbouring panel's budget.
      // 3 panels gave 3 rings before this change; 4 gave 4.
      expect(rings).toHaveLength(n * (1 + N * N));
      expect(stats.escalated).toBe(true);
      expect(stats.dropped).toBe(0);
      expect(stats.keptUnrefined).toBe(0);
      // Fidelity was not cut, and the stats say so rather than the caller
      // having to infer it from the geometry.
      expect(stats.trimmed).toBe(false);

      // The finding itself, sampled per panel: 256 pocket centres each 10px
      // from the nearest stroke and so paper. 768/768 and 1024/1024 read as ink
      // at 3 and 4 panels before.
      let ink = 0;
      let sampled = 0;
      for (let p = 0; p < n; p++) {
        for (let i = 0; i < 256; i++) {
          sampled++;
          if (pointInSilhouette(pocketIn(p, (i * 617) % (N * N)), rings)) ink++;
        }
      }
      expect(ink, `${ink}/${sampled} pocket centres classified as ink`).toBe(0);

      // …and the walls of every panel still read as ink, the gaps between them
      // as paper.
      for (let p = 0; p < n; p++) {
        expect(pointInSilhouette({ x: p * PANEL_PITCH + PITCH, y: PITCH }, rings)).toBe(true);
        if (p > 0) {
          expect(
            pointInSilhouette({ x: p * PANEL_PITCH - 50, y: 1700 }, rings),
            `gap before panel ${p}`,
          ).toBe(false);
        }
      }
      // 4 panels take ~6s locally and once hit the 30s default on the cloud
      // runner (vault-3o9kb), so this sweep gets its own ceiling.
    }, 120_000);

    it.each([1, 2, 3, 4])("costs about one panel's work per panel — %s panel(s)", (n) => {
      // Measured: 186 / 387 / 406 / 538ms — the point being that the total
      // tracks the *ink*, so adding a panel adds a panel's work rather than
      // re-pricing the ones already there. (Before the change 3 and 4 panels
      // were *fast* — 33ms and 19ms — because they had stopped resolving
      // anything; cheapness was the symptom.) The ceiling is the same generous
      // per-panel one the single-lattice fixture carries.
      const lines = panels(n);
      const ms = timeBest(() => rasterUnionRings(lines, RADIUS), 1);
      expect(ms, `${n} panel(s) took ${ms.toFixed(1)}ms`).toBeLessThan(2000 * n);
    });

    it("keeps four dense panels well clear of the absolute wall", () => {
      // What replaced the relative budget has to be loose enough that a real
      // drawing never meets it. Four panels ask for 1.07M coarse cells against
      // a 67.1M wall — 1.6% of it, or ~64 panels of headroom.
      const alone = rasterGridSpec(panel(0), RADIUS)!;
      const four = 4 * alone.gw * alone.gh;
      expect(four).toBeLessThan(CLUSTER_TOTAL_CELL_WALL / 32);
    });
  });
});

/**
 * The wall bites, and says so.
 *
 * `trimmed` is the one stat that means *fidelity was cut* — and it exists
 * because the round-9 failure was a silent cut. A caller that gets fewer rings
 * than the drawing has features should be able to tell "the raster looked and
 * this is what is there" from "the raster could not afford to look".
 *
 * The fixture is the shape that genuinely justifies a wall: 300 separated
 * hair-fine diagonal strokes, each 200px of geometry at radius 0.05, so each
 * cluster's own ink asks for the full 512-cell cap — 300 × 518² = 80.5M coarse
 * cells against the 67.1M wall. Every cap is scaled by √(67.1/80.5) together,
 * none below its floor, and `trimmed` comes back true.
 *
 * There is deliberately no fixture here where the trim *changes the pixels*:
 * by construction any such input has to allocate the wall's worth of cells —
 * that is what the wall is a wall on — which is seconds of work and not
 * something a unit suite should pay for once per run. What is pinned here is
 * the part that failed silently: that the call knows it trimmed and reports it.
 */
describe("trimming to the absolute wall is reported, never silent", () => {
  const RADIUS = 0.05;
  /** Diagonal, so each cluster's grid is square rather than a 6-cell ribbon. */
  const SPAN = 141;
  const N = 300;
  /** 300 fine strokes on a 20 × 15 plate, far enough apart to cluster apart. */
  const FINE: Polyline[] = Array.from({ length: N }, (_, i) => {
    const x = (i % 20) * 400;
    const y = Math.floor(i / 20) * 400;
    return [{ x, y }, { x: x + SPAN, y: y + SPAN }];
  });

  it("the fixture really does exceed the wall", () => {
    const one = rasterGridSpec([FINE[0]], RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS)!;
    expect(one.cells).toBe(RASTER_CAP_CELLS);
    expect(N * one.gw * one.gh).toBeGreaterThan(CLUSTER_TOTAL_CELL_WALL);
  });

  it("sets `trimmed`, and still returns every mark", () => {
    const stats = freshStats();
    const rings = rasterUnionRings(FINE, RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
    expect(stats.trimmed).toBe(true);
    // Nothing is lost to the wall — one ring per stroke, each still covering
    // the stroke it stands for.
    expect(rings).toHaveLength(N);
    for (const line of FINE) {
      expect(pointInSilhouette(line[0], rings)).toBe(true);
      const mid = { x: (line[0].x + line[1].x) / 2, y: (line[0].y + line[1].y) / 2 };
      expect(pointInSilhouette(mid, rings)).toBe(true);
    }
  });

  it("is false on every ordinary drawing", () => {
    for (const [label, lines, r] of [
      ["star", STAR, OUTLINE_BASE_RADIUS],
      ["star field", STAR_FIELD, OUTLINE_BASE_RADIUS],
    ] as const) {
      const stats = freshStats();
      rasterUnionRings(lines, r, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
      expect(stats.trimmed, label).toBe(false);
    }
  });
});

/**
 * Cluster decomposition must be *invisible* on a drawing that is one cluster.
 *
 * Everything above is a behavioural test, and behaviour has slack: a grid one
 * cell finer still passes a tolerance stated in cells. What a refactor of the
 * outermost step needs is the tighter statement — that on a single-cluster
 * input the pipeline does not merely agree with the old one, it *is* the old
 * one, down to the vertices it emits.
 *
 * So each digest below is the exact ring set the pre-decomposition
 * implementation produced (captured on the commit before, by running the same
 * cases against it): ring count, total vertex count, and the sum of every
 * coordinate — which pins position, resolution and ordering all at once and
 * would move under any change to the grid spec, the contour or the refinement.
 * The cases span the paths: the widened sub-cell radius, an explicit small cap,
 * an overlapping pair, a dropped cusp speck, a substituted pinhole, both
 * escalating lattices and the saturated canvas.
 *
 * Multi-blob fixtures are deliberately absent. Those *do* change — that is the
 * point of the change — and they are covered by the fidelity and cost blocks,
 * which state what must remain true of them rather than freezing what they are.
 */
describe("cluster decomposition is a no-op on single-cluster drawings", () => {
  const HALF = 4.05;
  const PINHOLE: Polyline[] = [
    [
      { x: -HALF, y: -HALF },
      { x: HALF, y: -HALF },
      { x: HALF, y: HALF },
      { x: -HALF, y: HALF },
      { x: -HALF, y: -HALF },
    ],
    [{ x: HALF, y: HALF }, { x: HALF + 14, y: HALF + 14 }],
  ];
  const at = (d: number, deg: number): Polyline => [
    { x: d * Math.cos((deg * Math.PI) / 180), y: d * Math.sin((deg * Math.PI) / 180) },
  ];
  const lattice = (n: number, pitch: number): Polyline[] =>
    Array.from({ length: 2 * (n + 1) }, (_, i) => {
      const k = Math.floor(i / 2) * pitch;
      const end = n * pitch;
      return i % 2 === 0
        ? [{ x: 0, y: k }, { x: end, y: k }]
        : [{ x: k, y: 0 }, { x: k, y: end }];
    });
  const hatch: Polyline[] = Array.from({ length: 2000 }, (_, i) => {
    const y = (i / 2000) * 1000;
    return [{ x: 0, y }, { x: 1000, y: y + 3 }];
  });

  /** [label, geometry, radius, maxCells, capCells, rings, vertices, Σ coords] */
  const DIGESTS: [string, Polyline[], number, number, number, number, number, number][] = [
    ["star, sub-cell radius", STAR, 1, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 2, 8866, 5319205.107857],
    ["star, outline", STAR, OUTLINE_BASE_RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 10, 6538, 3922414.17043],
    ["star, explicit 8-cell cap", STAR, OUTLINE_BASE_RADIUS, RASTER_MAX_CELLS, 8, 2, 50, 29855.953901],
    ["overlapping pair", [at(0, 0), at(17.4, 2)], 10, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 1, 693, 6220.980378],
    ["dropped cusp speck", [at(0, 0), at(19.9, 45)], 10, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 1, 865, 12146.473457],
    ["substituted pinhole", PINHOLE, OUTLINE_BASE_RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 2, 814, 10735.055055],
    ["56 × 56 lattice", lattice(56, 20), 8.8, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 3137, 61505, 68878121.369935],
    // Radius 1, matching the escalation block above: at radius 4 this drawing
    // is inside the exact tier and no longer takes the escalating path this row
    // exists to pin (the exact-tier ring set is pinned on its own terms in the
    // `EXACT_MAX_CELLS` block below). Captured the same way as the rest — by
    // running the case against the implementation before this change.
    ["170 × 170 lattice", lattice(170, 20), 1, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 28901, 504281, 1714624300.788006],
    ["saturated canvas", hatch, OUTLINE_BASE_RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, 1, 2047, 2048821.75533],
  ];

  it.each(DIGESTS)("reproduces the pre-change ring set — %s", (label, lines, r, maxC, capC, n, v, c) => {
    const rings = rasterUnionRings(lines, r, maxC, capC);
    let verts = 0;
    let coords = 0;
    for (const ring of rings) {
      verts += ring.length;
      for (const p of ring) coords += p.x + p.y;
    }
    expect({ rings: rings.length, verts }, label).toEqual({ rings: n, verts: v });
    // Relative, because the 170 × 170 lattice's coordinate sum is 1.7e9 and
    // float summation order is not something this test should be pinning. Eight
    // relative digits is as tight as the six-decimal digests above allow, and
    // is far tighter than a cell: any real change of grid moves this by
    // percent, not by parts per hundred million.
    expect(coords / c, `${label}: Σ coords ${coords}`).toBeCloseTo(1, 8);
  });
});

// ── 3. Cost bound ───────────────────────────────────────────────────────────

/**
 * Wall-clock ceiling for one region resolve on fine-detail geometry.
 *
 * Measured on the dev machine (M-series, node 24): 22–23ms for `outline` over
 * the star field below, 30ms for `occupied`, 50ms for a deliberately
 * pathological 2 000-stroke saturated canvas. The budget is set several times
 * above the measurement so machine and CI variance cannot flake it — it is a
 * guard against an accidental quadratic, not a performance target.
 *
 * None of these three sheds a sub-cell ring, so none of them pays for
 * refinement; where it does fire it is small change against the main grid —
 * the pinhole fixture's window is 6.4k refined cells against a 38k-cell main
 * raster, and the whole call still resolves in well under a millisecond. The
 * dense-lattice fixture above carries the same ceiling for the case that *does*
 * pay: 3 136 candidates, a spent budget and ~160 ring substitutions.
 *
 * The cloud routine runner (linux x64, shared CPU, full suite in parallel) is
 * far slower: the `occupied` star field measured 340–710ms there across
 * October and November against the old 250ms ceiling (vault-3o9kb). 1 500ms
 * sits about 2x above the worst cloud reading and is still ~50x the dev-machine
 * time, so an accidental quadratic (hundreds of times over, on 576 segments)
 * still trips it.
 */
const RESOLVE_BUDGET_MS = 1500;

describe("cost — the adaptive grid stays bounded on fine-detail geometry", () => {
  it.each(["outline", "occupied"] as const)(
    "resolves %s over 24 stars (576 segments) inside the budget",
    (kind) => {
      const ms = timeBest(() => derivedRegionRings(STAR_FIELD, { of: "n", kind }));
      expect(ms, `${kind} took ${ms.toFixed(1)}ms`).toBeLessThan(RESOLVE_BUDGET_MS);
    },
  );

  it("resolves a saturated 2 000-stroke canvas inside the budget", () => {
    // Every stroke spans the canvas, so the buffered bands overlap everywhere —
    // the case that would expose a per-stroke × whole-grid blow-up. It is also
    // the one-cluster extreme: 2 000 strokes, one live cluster from the second
    // stroke on, so the decomposition costs one box test each. Measured 47ms
    // both before and after decomposition existed.
    const hatch: Polyline[] = Array.from({ length: 2000 }, (_, i) => {
      const y = (i / 2000) * 1000;
      return [{ x: 0, y }, { x: 1000, y: y + 3 }];
    });
    const ms = timeBest(() => rasterUnionRings(hatch, OUTLINE_BASE_RADIUS), 2);
    expect(ms, `saturated canvas took ${ms.toFixed(1)}ms`).toBeLessThan(RESOLVE_BUDGET_MS);
  });

  /**
   * The other extreme, and the one decomposition itself creates: a drawing that
   * is *nothing but* clusters.
   *
   * Two things could blow up here and both are guarded. The partition is a scan
   * of the clusters still straddling the sweep line, which is a pairwise scan of
   * the whole drawing if nothing is ever retired (5 000 dots: 80ms unswept
   * against 38ms swept, and it is the 20 000 case that separates linear from
   * quadratic). And each cluster gets its own grid, which lets the drawing buy
   * past `capCells` once per mark — 20 000 marks each claiming the 192-cell
   * floor would be 750M cells — so the per-cluster floor is the resolution the
   * single grid would have given that cluster, and the total is held to
   * `CLUSTER_TOTAL_CELL_WALL` (2.9M cells here, 4% of it).
   *
   * What it buys is not subtle: the whole field spans 12 000px, so one grid at
   * the 512 cap has 23.4px cells and widens every 4px dot into a radius-23 blob
   * that merges with its neighbours. Decomposed, each dot is a radius-4 disc —
   * and since round-9 not a rastered approximation of one but the exact circle,
   * because a lone dot's buffered union is a disc and there is nothing for a
   * grid to discover about it. 20 000 grids that never get allocated: 76ms.
   */
  it("resolves 20 000 disjoint marks inside the budget", () => {
    const N = 20000;
    const cols = 200;
    const dots: Polyline[] = Array.from({ length: N }, (_, i) => [
      { x: (i % cols) * 60 + 20, y: Math.floor(i / cols) * 60 + 20 },
    ]);
    const ms = timeBest(() => rasterUnionRings(dots, OUTLINE_BASE_RADIUS), 1);
    expect(ms, `20 000 disjoint marks took ${ms.toFixed(1)}ms`).toBeLessThan(RESOLVE_BUDGET_MS * 4);

    // One ring per mark — no dot swallowed by a neighbour's widened buffer…
    const rings = rasterUnionRings(dots, OUTLINE_BASE_RADIUS);
    expect(rings).toHaveLength(N);
    // …and each is the disc that was actually asked for, not the 23px one a
    // single whole-extent grid would have had to widen it to.
    expect(rasterGridSpec(dots, OUTLINE_BASE_RADIUS)!.effectiveRadius).toBeGreaterThan(20);
    for (const i of [0, 1, cols, N - 1]) {
      const c = ringCentre(rings[i]);
      expect(Math.hypot(c.x - dots[i][0].x, c.y - dots[i][0].y)).toBeLessThan(0.1);
      // Every vertex exactly one radius from the mark — which the closed-form
      // emitter gives to floating point rather than to a fraction of a cell.
      for (const p of rings[i]) {
        expect(Math.hypot(p.x - dots[i][0].x, p.y - dots[i][0].y)).toBeCloseTo(
          OUTLINE_BASE_RADIUS,
          1,
        );
      }
    }
  });
});

/**
 * A sub-cell radius is *bought a finer grid*, not widened into the one the cap
 * happened to give — the exact tier (`EXACT_MAX_CELLS`).
 *
 * Widening keeps a hair-thin stroke from rasterising into a dotted line, and it
 * has to exist, but it is not a resolution decision: it changes which region is
 * drawn. Measured on the fixture below before this change — a 2 000px bent
 * stroke through `occupied`, i.e. a 1px buffer plus `offsetPx`:
 *
 * ```text
 * offsetPx   radius   band drawn   asked for
 *    0.0      1.000     7.8203       2.0000
 *   -0.5      0.500     7.8164       1.0000
 *   -0.9      0.100     7.8133       0.2000
 *   -0.999    0.001     7.8125       0.0020
 *   -1.0      0        (no rings)    —
 * ```
 *
 * The band never moves — it is `2 · cell`, and the cell is set by the extent and
 * the cap — and then the region vanishes. `offsetPx` did nothing at all over its
 * whole useful range and then did everything at once, which is not an
 * approximation of the requested offset but a different function.
 *
 * The cap is the caller's to choose, and for a default-cap call the caller is
 * this module, so it now names one that fits the radius: the band tracks the
 * request continuously across the old cliff. Past `EXACT_MAX_CELLS` the widening
 * is still there — it is the cheaper of two wrong answers against an unbounded
 * allocation — and is reported rather than silent.
 */
describe("the exact tier — a sub-cell radius re-specs instead of widening", () => {
  /** 2 000px of stroke with a bend, so the closed-form emitter cannot take it. */
  const LONG: Polyline[] = [
    [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 60 },
    ],
  ];
  /** Where the horizontal arm is measured — 1 000px from either end of it. */
  const PROBE_X = 1000;

  /** Every y at which a ring crosses `x = xq`, in order. */
  const crossingsAtX = (rings: Polyline[], xq: number): number[] => {
    const ys: number[] = [];
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j];
        const b = ring[i];
        if (a.x === b.x) continue;
        const t = (xq - a.x) / (b.x - a.x);
        if (t < 0 || t >= 1) continue;
        ys.push(a.y + t * (b.y - a.y));
      }
    }
    return ys.sort((p, q) => p - q);
  };
  /** The width of the union across `x = xq` — the band the stroke was drawn at. */
  const bandAt = (rings: Polyline[], xq: number): number => {
    const ys = crossingsAtX(rings, xq);
    expect(ys.length, `no band at x=${xq}`).toBeGreaterThanOrEqual(2);
    return ys[ys.length - 1] - ys[0];
  };

  it("the fixture really does straddle the old cliff", () => {
    // Guards the fixture: the default cap has to be too coarse for these radii,
    // or there was never a widening here to remove. 3.92px cells against radii
    // from 4 down to 1 — the whole sweep below bar its first point.
    const spec = rasterGridSpec(LONG, OUTLINE_BASE_RADIUS)!;
    expect(spec.cells).toBe(RASTER_CAP_CELLS);
    expect(spec.cell).toBeGreaterThan(1);
    expect(spec.cell).toBeLessThan(OUTLINE_BASE_RADIUS);
    // …and the finest of them is still inside the ceiling, so the tier applies.
    const finest = OUTLINE_BASE_RADIUS - 3;
    expect((Math.ceil((spec.cell * spec.cells) / finest) + 6) ** 2).toBeLessThan(EXACT_MAX_CELLS);
  });

  it("tracks `offsetPx` continuously across the old cliff", () => {
    // `outline` is a 4px buffer plus the offset, so this walks the radius from
    // 4 down to 1 — through 3.92, where the default cap used to take over and
    // pin the band at 7.84px for every offset below it.
    const widths = new Map<number, number>();
    for (const offsetPx of [0, -0.08, -0.1, -0.5, -1, -2, -2.9, -3]) {
      const rings = derivedRegionRings(LONG, { of: "n", kind: "outline", offsetPx });
      const want = 2 * (OUTLINE_BASE_RADIUS + offsetPx);
      const band = bandAt(rings, PROBE_X);
      widths.set(offsetPx, band);
      // The band is a straight stroke's, so the field is exactly linear across
      // it and the interpolated crossing is exact — this is not a tolerance on
      // the raster, it is the raster being right.
      expect(band, `offset ${offsetPx}: ${band.toFixed(4)} vs ${want.toFixed(4)}`).toBeCloseTo(
        want,
        3,
      );
    }
    // …and stated as the cliff itself: two offsets 0.02px apart across the old
    // step differ by 0.04px of band, not by the 3.9px they used to.
    const step = Math.abs(widths.get(-0.08)! - widths.get(-0.1)!);
    expect(step, `step across the old cliff: ${step.toFixed(4)}px`).toBeLessThan(0.05);
  });

  it("keeps the widened fallback past the ceiling, and says so", () => {
    // Same fixture, a radius fine enough that the exact grid no longer fits:
    // 2 002px of extent at radius 0.5 wants 4 002 cells a side against the
    // 2 066 the ceiling affords. Nothing is lost — the region is still drawn,
    // still connected — but it is drawn at 2 · cell, and `radiusWidened` is how
    // the caller finds that out instead of measuring the rings.
    const radius = 0.5;
    const spec = rasterGridSpec(LONG, radius)!;
    const exactSide = Math.ceil((spec.cell * spec.cells) / radius);
    expect((exactSide + 6) ** 2, `exact grid ${exactSide + 6}²`).toBeGreaterThan(EXACT_MAX_CELLS);

    const stats = freshStats();
    const rings = rasterUnionRings(LONG, radius, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
    expect(stats.radiusWidened).toBe(true);
    expect(rings.length).toBeGreaterThan(0);
    expect(bandAt(rings, PROBE_X)).toBeCloseTo(2 * spec.effectiveRadius, 3);
    // …and the stroke is still one connected band rather than a dotted line of
    // specks, which is the whole reason widening exists.
    for (const p of samplesAlong(LONG, 25)) expect(pointInSilhouette(p, rings)).toBe(true);
  });

  it("leaves an explicit `capCells` exactly as it was", () => {
    // A caller that names a cap has priced that grid; the tier does not spend
    // its money for it. Both directions: a deliberately cheap 8-cell grid, and
    // a generous 700-cell one that is still too coarse for the radius.
    for (const [cap, lines, radius] of [
      [8, STAR, 1],
      [700, LONG, 1],
    ] as const) {
      const stats = freshStats();
      const spec = rasterGridSpec(lines, radius, RASTER_MAX_CELLS, cap)!;
      const rings = rasterUnionRings(lines, radius, RASTER_MAX_CELLS, cap, stats);
      expect(spec.cells, `cap ${cap}`).toBe(cap);
      expect(spec.effectiveRadius, `cap ${cap}`).toBeGreaterThan(radius);
      expect(stats.radiusWidened, `cap ${cap}`).toBe(true);
      expect(rings.length, `cap ${cap}`).toBeGreaterThan(0);
    }
  });

  it("holds the radius per cluster, on both sides of the ceiling", () => {
    // Decomposition re-prices every cluster, so the tier has to hold there too,
    // and the two ways it can fail are opposite:
    //
    //  - A raised *global* spec can have more cells a side than `capCells`, and
    //    a cluster's floor is stated in those cells — so capping the cluster at
    //    512 would render it coarser than the undecomposed grid and widen it
    //    again. Here the drawing's exact grid is 1 402 cells and the long
    //    cluster's floor is 1 002 of them.
    //  - Past the ceiling the drawing keeps its widened spec, but a cluster
    //    whose own extent fits can still be drawn exactly. Here the drawing
    //    wants 2 262 cells (over) and the long cluster 1 802 (under).
    //
    // Both are two bent strokes far enough apart to be separate clusters, and
    // in both the answer is the same: each band is the 2px that was asked for.
    const bent = (x0: number, len: number): Polyline => [
      { x: x0, y: 0 },
      { x: x0 + len, y: 0 },
      { x: x0 + len, y: 40 },
    ];
    for (const [label, long, far] of [
      ["inside the ceiling", bent(0, 1000), bent(1300, 100)],
      ["past the ceiling", bent(0, 1800), bent(2200, 60)],
    ] as const) {
      const lines = [long, far];
      const spec = rasterGridSpec(lines, 1)!;
      const exactSide = Math.ceil(spec.cell * spec.cells);
      const fits = (exactSide + 6) ** 2 <= EXACT_MAX_CELLS;
      expect(fits, `${label}: exact grid ${exactSide + 6}²`).toBe(label === "inside the ceiling");
      // The long cluster's own extent is past the default cap either way, so a
      // cluster held to `capCells` would come back widened on either branch.
      expect(rasterGridSpec([long], 1)!.effectiveRadius, label).toBeGreaterThan(1);

      const stats = freshStats();
      const rings = rasterUnionRings(lines, 1, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
      expect(rings, label).toHaveLength(2);
      expect(stats.radiusWidened, label).toBe(false);
      expect(bandAt(rings, (long[0].x + long[1].x) / 2), label).toBeCloseTo(2, 3);
      expect(bandAt(rings, far[0].x + 30), label).toBeCloseTo(2, 3);
    }
  });

  it("resolves the plotter lattice at the radius asked for, without escalating", () => {
    // The round-6 fixture at the radius it was found with: 342 crossing strokes
    // over 3 400px, outlined at 4. The default cap gives 6.66px cells, which is
    // where its 28 899 sub-cell candidates came from — but 852 cells fit the
    // radius and fit the ceiling, so the pockets are now 12px across a 4px cell
    // and there is nothing sub-cell to decide at all. Same 28 901 rings, and
    // 222ms → 81ms because the escalated 2 068² pass is no longer needed.
    const PITCH = 20;
    const N = 170;
    const LATTICE: Polyline[] = Array.from({ length: 2 * (N + 1) }, (_, i) => {
      const k = Math.floor(i / 2) * PITCH;
      const end = N * PITCH;
      return i % 2 === 0
        ? [{ x: 0, y: k }, { x: end, y: k }]
        : [{ x: k, y: 0 }, { x: k, y: end }];
    });
    const stats = freshStats();
    const rings = rasterUnionRings(LATTICE, OUTLINE_BASE_RADIUS, RASTER_MAX_CELLS, RASTER_CAP_CELLS, stats);
    expect(rasterGridSpec(LATTICE, OUTLINE_BASE_RADIUS)!.effectiveRadius).toBeGreaterThan(
      OUTLINE_BASE_RADIUS,
    );
    expect(stats).toEqual(freshStats());
    expect(rings).toHaveLength(1 + N * N);

    // Every pocket is the pocket, not a widened remnant of one: 12 × 12 at the
    // radius asked for, against the 6.7 × 6.7 the widened buffer left.
    const pocket = PITCH - 2 * OUTLINE_BASE_RADIUS;
    const areas = rings.map((r) => Math.abs(polygonArea(r)));
    const pockets = areas.filter((a) => Math.abs(a - pocket ** 2) < pocket ** 2 * 0.06);
    expect(pockets).toHaveLength(N * N);
    // …and identically so: every one of them comes back at 136.0 against the
    // true 144, the four half-cell triangles the contour chamfers off the
    // corners where two walls' distance fields meet. That is the raster's known
    // corner behaviour, not a difference between pockets.
    let lo = Infinity;
    let hi = 0;
    for (const a of pockets) {
      lo = Math.min(lo, a);
      hi = Math.max(hi, a);
    }
    expect(hi - lo, `pocket areas ${lo.toFixed(4)}…${hi.toFixed(4)}`).toBeLessThan(1e-6);
    expect(lo).toBeCloseTo(pocket ** 2 - 4 * 2, 6);
    for (let i = 0; i < 64; i++) {
      const k = (i * 617) % (N * N);
      const p = { x: (Math.floor(k / N) + 0.5) * PITCH, y: ((k % N) + 0.5) * PITCH };
      expect(pointInSilhouette(p, rings), `pocket at ${p.x},${p.y}`).toBe(false);
    }
    expect(pointInSilhouette({ x: PITCH, y: PITCH }, rings)).toBe(true);
  });
});

/**
 * The step at the analytic emitter's isolation threshold was the widening error
 * wearing a different hat, and the exact tier closes it too.
 *
 * A mark far enough from everything else is emitted in closed form at the
 * radius asked for (`extractAnalyticStrokes`); one that is not is rastered at
 * `effectiveRadius` along with its neighbours. Where those two radii differ, the
 * threshold is a cliff: measured before this change, a radius-4 dot beside a
 * 3 400px bent stroke kept its exact 8px disc down to a 13.4px gap and then, at
 * 13.3px, welded into the stroke's 6.66px-radius band — its lower edge jumping
 * **2.26px outward as the gap closed by 0.1px**, from −17.40 to −19.56.
 *
 * Nothing in the drawing crosses at 13.31px; `2 · effectiveRadius` does. On the
 * exact grid the two radii are the same number, so the only threshold left is
 * `2 · radius`, where the two buffers are genuinely tangent and one ring is the
 * right answer — a transition of the geometry rather than of the bookkeeping.
 */
describe("the isolation threshold is continuous inside the exact tier", () => {
  const RADIUS = OUTLINE_BASE_RADIUS;
  /** Bent, so the stroke itself is rastered rather than emitted as a capsule. */
  const STROKE: Polyline = [
    { x: 0, y: 0 },
    { x: 3400, y: 0 },
    { x: 3400, y: 60 },
  ];
  const DOT_X = 1700;
  const drawing = (gap: number): Polyline[] => [STROKE, [{ x: DOT_X, y: -gap }]];
  /** The union's lowest point above `x = DOT_X` — the dot's outer edge. */
  const lowestEdge = (rings: Polyline[]): number => {
    let lo = Infinity;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j];
        const b = ring[i];
        if (a.x === b.x) continue;
        const t = (DOT_X - a.x) / (b.x - a.x);
        if (t < 0 || t >= 1) continue;
        lo = Math.min(lo, a.y + t * (b.y - a.y));
      }
    }
    return lo;
  };

  it("the fixture really does straddle the old threshold", () => {
    // Guards the fixture: the default cap's widened radius is what put the
    // threshold at 13.31px, and it is still what `rasterGridSpec` alone reports
    // — the tier is applied by `rasterUnionRings`, over the top of it.
    const spec = rasterGridSpec(drawing(13.3), RADIUS)!;
    expect(spec.effectiveRadius).toBeGreaterThan(RADIUS);
    expect(2 * spec.effectiveRadius).toBeGreaterThan(13.3);
    expect(2 * spec.effectiveRadius).toBeLessThan(13.4);
  });

  it("sweeps the dot through the old threshold without a step", () => {
    for (const gap of [13.5, 13.4, 13.35, 13.3, 13.2, 12, 10, 8.2, 8.05, 8.001]) {
      const rings = rasterUnionRings(drawing(gap), RADIUS);
      // Two rings throughout: the stroke's band and the dot's own disc. Before
      // the change the dot merged into the band below 13.31px.
      expect(rings, `gap ${gap}`).toHaveLength(2);
      // …and the disc is the one that was asked for, to floating point, on both
      // sides of where the threshold used to be.
      expect(lowestEdge(rings), `gap ${gap}`).toBeCloseTo(-gap - RADIUS, 9);
    }
  });

  it("still merges at `2 · radius`, where the buffers genuinely touch", () => {
    // The threshold that is left is the geometric one, and one ring is the
    // right answer at it. What the contour costs there is the raster's ordinary
    // curvature error — ~cell²/8r, and the exact grid's cell is the radius, so
    // ~0.66px on this fixture — rather than a change of buffer distance.
    for (const gap of [8, 7.999, 6, 4]) {
      const rings = rasterUnionRings(drawing(gap), RADIUS);
      expect(rings, `gap ${gap}`).toHaveLength(1);
      const err = lowestEdge(rings) - (-gap - RADIUS);
      expect(err, `gap ${gap}: edge off by ${err.toFixed(4)}px`).toBeGreaterThan(0);
      expect(err, `gap ${gap}: edge off by ${err.toFixed(4)}px`).toBeLessThan(1);
    }
    // …and it is a step of the *contour*, not of the region: the dot is still
    // buffered at 4, so the merged blob reaches within a cell's curvature of
    // where the two separate rings did.
    const outside = lowestEdge(rasterUnionRings(drawing(8.001), RADIUS));
    const inside = lowestEdge(rasterUnionRings(drawing(7.999), RADIUS));
    expect(Math.abs(inside - outside), "step at the geometric threshold").toBeLessThan(1);
  });
});

/**
 * A mark must not change shape because of where the *cluster boundary* fell.
 *
 * Clusters are merged by inflated bounding box, and a bounding box says nothing
 * about whether two buffers actually meet — so the boundary between "shares a
 * grid" and "gets its own" is a threshold in the bookkeeping that nothing in the
 * drawing crosses. Slide one radius-4 dot away from the end of a 3 400px stroke
 * and it lands squarely on that threshold: at a box gap of 13.364705882px
 * (exactly `2 · effectiveRadius`) the dot shares the stroke's 6.68px grid, where
 * it is barely one sample across, and came back as a **113.4px² blob 11.15px
 * wide with 9 vertices**. Two millionths of a pixel further out it is its own
 * cluster on its own 1px grid and came back as a **49.7px² disc 7.94px wide**.
 * A 128% jump in area from a 2e-6px move — the kind of pop that shows up in a
 * plot as one mark inexplicably fatter than its neighbours.
 *
 * No grid fixes this, because the answer on the merged side is a *sampled*
 * answer and the answer on the split side is a differently-sampled one. What
 * fixes it is not sampling at all: a dot's buffered union is exactly a disc and
 * a segment's is exactly a capsule, so a stroke that reduces to one of those and
 * is provably clear of everything else in its cluster is emitted in closed form
 * and taken off the grid entirely (`extractAnalyticStrokes`). "Provably clear"
 * is the exact pairwise distance against `2 · effectiveRadius` — the same
 * separation the clustering pass proves, measured on the geometry instead of on
 * the boxes, which is precisely the gap a box-chained neighbour falls into.
 *
 * The dot then takes the identical path on both sides, and the discontinuity is
 * not reduced but *gone*: the two rings below are equal vertex for vertex. What
 * a hard boundary remains for is strokes whose buffers genuinely interact, where
 * it is a real feature of the geometry and not an artefact of the bookkeeping —
 * the last case here pins that those still merge.
 */
describe("the cluster-split boundary is invisible in the output (review round-9)", () => {
  const RADIUS = 4;
  const LEN = 3400;
  const STROKE: Polyline = [{ x: 0, y: 0 }, { x: LEN, y: 0 }];
  /** The dot placed diagonally off the stroke's far end by `gap` on each axis. */
  const dotAt = (gap: number): Point => ({ x: LEN + gap, y: gap });
  const drawing = (gap: number): Polyline[] => [STROKE, [dotAt(gap)]];
  /** The largest box gap that still merges the dot into the stroke's cluster. */
  const MERGED = 13.364705882;
  const SPLIT = MERGED + 0.000002;

  /** The ring around `q`, described the way the finding described it. */
  const discAround = (rings: Polyline[], q: Point) => {
    const near = rings.filter((r) => Math.hypot(ringCentre(r).x - q.x, ringCentre(r).y - q.y) < 30);
    expect(near, `one ring around ${q.x},${q.y}`).toHaveLength(1);
    const ring = near[0];
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    let minR = Infinity, maxR = 0;
    for (const p of ring) {
      xMin = Math.min(xMin, p.x); xMax = Math.max(xMax, p.x);
      yMin = Math.min(yMin, p.y); yMax = Math.max(yMax, p.y);
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      minR = Math.min(minR, d); maxR = Math.max(maxR, d);
    }
    return { ring, area: Math.abs(polygonArea(ring)), w: xMax - xMin, h: yMax - yMin, minR, maxR };
  };

  it("the fixture really does straddle the split", () => {
    // Guards the fixture: the two placements have to sit on opposite sides of
    // the merge threshold, or nothing below is about a boundary at all.
    const merged = rasterGridSpec(drawing(MERGED), RADIUS)!;
    const split = rasterGridSpec(drawing(SPLIT), RADIUS)!;
    expect(MERGED).toBeLessThanOrEqual(2 * merged.effectiveRadius);
    expect(SPLIT).toBeGreaterThan(2 * split.effectiveRadius);
    // …and the merged side's grid really is too coarse to draw the dot: one
    // cell is wider than the dot's whole diameter.
    expect(merged.cell).toBeGreaterThan(2 * RADIUS * 0.8);
  });

  it("renders the same disc on both sides of the boundary", () => {
    const a = discAround(rasterUnionRings(drawing(MERGED), RADIUS), dotAt(MERGED));
    const b = discAround(rasterUnionRings(drawing(SPLIT), RADIUS), dotAt(SPLIT));
    const report = `merged ${a.area.toFixed(3)}/${a.w.toFixed(3)} vs split ${b.area.toFixed(3)}/${b.w.toFixed(3)}`;
    // 113.367 / 11.147 against 49.662 / 7.936 before — 128% and 40% apart.
    expect(b.area / a.area, `area: ${report}`).toBeCloseTo(1, 2);
    expect(b.w / a.w, `width: ${report}`).toBeCloseTo(1, 2);
    expect(b.h / a.h, `height: ${report}`).toBeCloseTo(1, 2);
    // …and both are the radius that was asked for, not the grid's widened one.
    for (const d of [a, b]) {
      expect(d.minR).toBeCloseTo(RADIUS, 6);
      expect(d.maxR).toBeCloseTo(RADIUS, 6);
      expect(d.area / (Math.PI * RADIUS * RADIUS)).toBeCloseTo(1, 3);
    }
    // The strong form: not merely within tolerance but the same ring, vertex
    // for vertex, once the 2e-6px translation between the two placements is
    // taken out. (Exactly, up to the float error of taking it out.)
    expect(a.ring).toHaveLength(b.ring.length);
    for (let i = 0; i < a.ring.length; i++) {
      expect(a.ring[i].x - MERGED, `vertex ${i}`).toBeCloseTo(b.ring[i].x - SPLIT, 9);
      expect(a.ring[i].y - MERGED, `vertex ${i}`).toBeCloseTo(b.ring[i].y - SPLIT, 9);
    }
  });

  it("sweeps through the boundary without a step in either direction", () => {
    // The threshold is not the only place the two regimes could disagree, so
    // walk the dot across it and pin the whole neighbourhood flat.
    const areas = [-1, -0.1, -1e-6, 1e-6, 0.1, 1].map(
      (d) => discAround(rasterUnionRings(drawing(MERGED + d), RADIUS), dotAt(MERGED + d)).area,
    );
    for (const area of areas) {
      expect(area, `disc areas across the boundary: ${areas.map((a) => a.toFixed(3))}`).toBeCloseTo(
        areas[0],
        6,
      );
    }
  });

  it("still merges a dot whose buffer genuinely touches the stroke", () => {
    // The residual discontinuity is geometric, not bookkeeping: inside
    // `2 · radius` the two buffers really do meet, and one ring is the right
    // answer. Nothing here is emitted in closed form, because nothing here is
    // isolated.
    const gap = 2;
    expect(Math.hypot(gap, gap)).toBeLessThan(2 * RADIUS);
    const rings = rasterUnionRings(drawing(gap), RADIUS);
    expect(rings).toHaveLength(1);
    expect(pointInSilhouette(dotAt(gap), rings)).toBe(true);
    expect(pointInSilhouette({ x: LEN / 2, y: 0 }, rings)).toBe(true);
  });

  it("emits an isolated mark exactly, not to the grid's resolution", () => {
    // What the closed form buys, stated on its own: every vertex is on the true
    // offset curve to floating point, and the enclosed area is within 0.04% of
    // the exact disc — the chord sagitta at ANALYTIC_ARC_SAMPLES, and two
    // orders of magnitude finer than the raster manages anywhere.
    for (const r of [0.5, 4, 37]) {
      const rings = rasterUnionRings([[{ x: 0, y: 0 }]], r);
      expect(rings).toHaveLength(1);
      for (const p of rings[0]) expect(Math.hypot(p.x, p.y)).toBeCloseTo(r, 9);
      expect(Math.abs(polygonArea(rings[0])) / (Math.PI * r * r), `r=${r}`).toBeCloseTo(1, 3);
    }
    // …and a segment is a capsule: two flanks and two half turns, exact.
    const capsule = rasterUnionRings([[{ x: 0, y: 0 }, { x: 100, y: 0 }]], 3);
    expect(capsule).toHaveLength(1);
    expect(Math.abs(polygonArea(capsule[0])) / (2 * 3 * 100 + Math.PI * 9)).toBeCloseTo(1, 3);
  });
});
