import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssemblySpec, Control, Page, Part, Point, Sketch, SketchContext } from '../../../src/sketch/types.ts';
import { plyControl, renderPly } from '../../../src/sketch/assembly.ts';
import { LODESTONE_ASSEMBLY } from '../../breach-triptych/lodestone-world.ts';
import { PAGE, PAPER, TRIM, pensOf } from '../../breach-triptych/world.ts';
import { blocksOf, reliefLines, throughBlocks, type Block, type Frame, type ReliefMap } from '../../breach-triptych/ka-trace/behind.ts';
import { Clearance, clipToRect, densify, insideRing, keepAlong, pathLength, segDist, straightened, type Rect } from '../../kit/page.ts';
import { isoLines } from '../../kit/sculpt.ts';
import { tunnelLines, type TunnelOptions } from './portal.ts';
import { clayTeeth, frontalSkull, howlBars, howlSpine, howlTeeth, skullMarks } from './skull.ts';
import { escapeLines, type EscapeParams, type FullLines, type Seen, type Spine } from './escape.ts';
import { goneOver, scratched } from './scratch.ts';
import { stepsOf, type StepsParams } from './steps.ts';
import { tongueLight, tongueTexture, type TongueLight, type TongueTexture } from './tongue.ts';
import { heightAt, humped, mouthOf, type MouthParams } from './mouth.ts';
import { clearedOf, denserOf, inkGoverned as governedInk, shadeLines, shadesOf, thinnerOf, toneOf, type ShadeParams } from './shade.ts';
import { facetsOf, inStrokes, noiseOf, smokeLines, type FlowOptions, type Form, type FormOptions, type SmokeOptions, type Stroke } from './smoke.ts';

/**
 * Breach / Gremlin: the idol in relief. The squatting stone gremlin of `../idol`, no longer flat plates: the goblin,
 * its skeleton and its tongue are clay renders read as height maps (`fit.py`, `ka-trace/reliefmap.py`) and drawn by
 * `smoke.ts`: faceted plates of elevation lines that swirl like smoke and bend over the form, a few plates of straight
 * hatching, and at the edges the same lines leaving the form and thinning out before the margin.
 *
 * The black sheet in front (silver gel; gold for the tusks, the ears' and horns' edges and the crown's columns) is cut
 * as the idol is: the tongue, the two eyes, the crown's columns and pixels. The gold-yellow sheet behind (Micron black)
 * carries the tongue as a rounded mass through its window, and under the black the skeleton: the piece behind the
 * piece, showing through the eyes as the skull's sockets, and whole when the sheets are apart.
 *
 * Every knob is in `params.json`; `render.sh <params.json>` renders a file's changes to it under the file's name.
 */

type Lines = number[][][];
const HERE = dirname(fileURLToPath(import.meta.url));
const json = <T,>(...path: string[]): T => JSON.parse(readFileSync(join(HERE, ...path), 'utf8')) as T;
const IDOL = json<{ windows: Lines; teeth: Lines }>('..', 'idol', 'traces', 'idol.json');
const pts = (lines: Lines): Point[][] => lines.map(line => line.map(([x, y]) => ({ x, y })));
/** The gremlin's hand-placed lines (`facets.json`, which says how each is read). A `none` pen divides two facets without being drawn. */
const FACETS = json<{ lines: { id: string; at: number; pen: 'silver' | 'gold' | 'none'; mirror?: boolean; pts: number[][] }[] }>('facets.json');

type FormParams = Omit<FormOptions, 'gather' | 'minRun' | 'lean'> & { flowShare: number; lean: number };
/**
 * The goblin's deliberate lines. `outline` runs from 0, texture alone, to 1, the whole hand-placed set (`facets.json`:
 * each line says from which setting it is drawn) and the silhouette. About 0.3: the silhouette broken, and the first
 * dozen divisions (brows, nose, grin, hands, knees, the plinth's steps). 0.6: the silhouette whole, the ears, horns,
 * shoulders, fingers and the planes of the face. 0.9: the knuckles, the plinth's joints and the lesser planes too.
 * The plinth has no traced silhouette: its edges are placed lines, with gaps. Lines traced from the clay's own shadows
 * fill in where nothing is placed (`outlineDark`, `outlineMid`: the tones they are traced at). `halo` is the texture
 * cleared each side of a line (mm); `facetHatch` the share of the facets the lines close off that are hatched straight,
 * each its own way, so they read as planes (the rest keep the elevation lines).
 */
type FrontParams = FormParams & { /** Contrast by scratching (`scratch.ts`): clay ranked by brightness, bare under `bareBelow`, scratched from `litFrom` up to `most` of the sheet at `litTo`; contour and placed lines gone over `passes` times. */ scratch?: { on: boolean; bareBelow: number; litFrom: number; litTo: number; most: number; tries: number; passes: number; wanderMm: number; /** The most a 10 mm patch is taken to by the rough work. */ cap: number }; outline: number; outlineDark: number; outlineMid: number; halo: number; facetHatch: number; contour: ContourParams; /** Hatch shading in zones (`shade.ts`). */ shade?: ShadeParams };
/**
 * The gremlin's contour, in gold gel: bolder than the silver lines of `outline`, and with the glitch in it. `pieces`
 * turns each part on or off: the `silhouette` (or, without it, only where the `ears`, `horns`, `arms` and `hands` are),
 * the `eyes`' crescents, the `tongue`'s outer edge, the `tusks`, and the placed lines (`facets.json`) of the `brow`,
 * `nose`, `grin`, `ears`, `horns`, `arms`, `hands` and `plinth`, which then go from silver to gold. The silhouette lies
 * `inset` mm inside the form's edge. `double` is how far apart a line and its twin lie (0 for single lines): the
 * silhouette, the tongue's edge, and the placed lines drawn from `outline` `doubleTo` or less are doubled. `halo` is the
 * smoke and texture cleared each side (mm). `glitch`: `blocks` more rectangles, set where the contour runs steeply (the
 * first two on the ears), `tall` mm tall (least and most), in which contour and texture alike are slid about `shift` mm
 * sideways, so the line steps; in the first `echoes` of them the line stays and is drawn again where it slid to. The
 * sheet's own rectangles (`glitch`) move the contour too; none drops it.
 */
interface ContourParams {
  on: boolean; inset: number; double: number; doubleTo: number; halo: number;
  pieces: Record<'silhouette' | 'ears' | 'horns' | 'brow' | 'eyes' | 'nose' | 'grin' | 'tusks' | 'arms' | 'hands' | 'plinth' | 'tongue', boolean>;
  /** `at`: the rectangles themselves, where the drawn tongue's builds keep the ones they had. */
  glitch: { blocks: number; shift: number; echoes: number; tall: [number, number]; at?: Block[] };
}
/**
 * The tongue drawn on the black sheet, with the portal an opening in it (`on`, with `content` portal). `shape` is its
 * outline (points in page mm, joined smoothly): as wide as the old window where it leaves the mouth, a little narrower
 * down its length, ending in two rounded lobes with a notch between, hanging over the plinth's front. The window is
 * then the opening alone: that outline, `portal.rim` in from its edge, so tongue-shaped itself; the band between is
 * gel on black. `groove`: the width of the channel down its middle, into the opening and out below it to the notch
 * (mm; 0 for none). `papillae`: about `count` short silver ticks `lengthMm` long, thinning away from the tongue's edge
 * over `falloff` mm. `highlights`: wet streaks, each a narrow leaf from one point to another (x, y, x, y, width, mm),
 * left bare inside. `texture`: the tongue's form drawn on the gold sheet inside the opening, in black (`tongue.ts`: hoops
 * round its sides, creases at the fold, its rounded ends), strongest at the opening's edge and the fold and thinning
 * toward the portal.
 */
interface TongueParts { on: boolean; shape: number[][]; groove: number; papillae: { count: number; falloff: number; lengthMm: number }; highlights: number[][]; texture?: TongueTexture;
  /** The outline the portal's figure is placed by, where the tongue's own has been redrawn since; the steps it comes down (`steps.ts`); and its root, which fades up into the throat: the window's `top` edge (page mm, left to right), above which gold gel scratched `most` dark at that edge dies away over `fadeMm`, with `arcs` (mm above it) drawn across; the outline breaks up and goes between `outline`'s two heights. */
  place?: number[][]; steps?: StepsParams; root?: { on: boolean; top: number[][]; most: number; fadeMm: number; arcs: number[]; outline: [number, number]; inkMm: number };
  /** Its side, seen along the edge away from the light (`at` 1 right, -1 left): a face `widthMm` at most, none where it goes back into the throat at `from` nor where it lies on the first step at `to`, widest at `fullAt`, crossed by lines `pitchMm` apart (if `hatch`) (in the mouth, then out), each rising `riseMm` per mm across as it wraps round, and its far edge broken. */
  side?: { on: boolean; at: 1 | -1; from: number; fullAt: number; to: number; widthMm: number; pitchMm: [number, number]; riseMm: number; edgeShare: number; /** Lines across it; without them it is bare black, nothing else drawn there. */ hatch: boolean } }
type TongueParams = FormParams & { content: 'tongue' | 'portal'; foldSag: number; foldShade: number; parts: TongueParts; /** Light on the drawn tongue (`tongue.ts`): value-true shading on the gold sheet. */ light?: TongueLight };
/**
 * The portal. `source` picks its figure. `frontal-skull` is a skull facing the viewer, a relief map made in code
 * (`skull.ts`) and drawn by Close's `reliefLines`: it stands at `at`, `scale` of the opening wide. The others are Close's
 * piece behind the piece itself (`ka-trace`, the skeleton on the magenta sheet: `relief-hair` drawn from its relief map
 * by `reliefLines`, the `glitch-*` its traced drawings), placed by `close`:
 * `focus` is the point of that sheet (mm: the skull) set at `at` (across and down the opening, 0 to 1), the drawing
 * `scale` times its size there, turned `rotate` degrees, mirrored if `flip`. `rim` is the tongue kept round the opening
 * (mm); `vanish` where the tunnel runs to (across and down the opening). `figure` are `reliefLines`' knobs, in
 * millimetres on this sheet; `minGap` the closest two of the figure's lines may lie.
 */
interface PortalParams {
  source: 'howl' | 'codex-skull' | 'frontal-skull' | 'relief-hair' | 'glitch-chassis' | 'glitch-hair' | 'glitch-collapse';
  scale: number; at: [number, number]; rim: number; vanish: [number, number]; minGap: number;
  close: { scale: number; rotate: number; flip: boolean; focus: [number, number]; at: [number, number] };
  /** `codex-skull` (clay/portal-skull.png): its width as a share of the opening's, where it stands, and on its own sheet the skull's middle (mm) and width (mm). */
  codex: { scale: number; at: [number, number]; focus: [number, number]; across: number; /** Where it is cut off under the chin, on its own sheet (mm down, at its middle; the cut rises to each side as the jaw does). 0 keeps the neck and collarbones. */ cropBelow: number };
  /**
   * `codex-skull`: the bone's texture, `smokeLines`' knobs in mm on this sheet. `plateMm` across a plate; shares of
   * plates with elevation lines (`contours`, `contourMm` apart, the height smoothed over `soften` and moving them `bend`,
   * following the outline by `hug`), hatched across (`cross`) and `bare`, the rest hatched straight at `pitchMm`.
   * `toneSpread` spreads the bone's tones over the whole range (the drawn shadows left out), `light` under 1 moves
   * them toward the light (fewer lines); `fill` 1 leaves no tone empty. `minRun` is the shortest stroke kept;
   * `teeth` draws the teeth by hand (`skull.ts`) rather than leaving the shadow between them.
   */
  texture: { plateMm: number; pitchMm: number; cross: number; contours: number; bare: number; bend: number; soften: number; hug: number; contourMm: number; toneSpread: number; light: number; fill: number; minRun: number; teeth: boolean };
  /**
   * `codex-skull`: how it is taken apart, off the face. `slices` bands across a line tilted `sliceDeg`, `sliceMin` to
   * `sliceMax` mm thick, each slid up to `shift` mm along it; `blocks` rectangles moved up to `far` mm, repeated or dropped.
   */
  damage: { sliceDeg: number; slices: number; shift: number; sliceMin: number; sliceMax: number; blocks: number; far: number; /** Where the bands lie, if given: how far up (negative) or down the skull from its middle, in skull widths. Otherwise anywhere off the face. */ sliceAt?: number[]; /** Draw a band's two edges: for all of them, or band by band (in `sliceAt`'s order). */ rails?: boolean | boolean[]; /** Band by band: slide only the bone inside it, leaving the outline, the drawn shadows and the teeth where they are. */ inside?: boolean[] };
  /**
   * `howl` (clay/portal-howl.png): a skeleton seen from below in three-quarter view, its skull howling. `scale`, `at`,
   * `focus` and `across` place it as `codex`'s do. The skull is read from the clay: `crop` is a line across its own
   * sheet (points, mm, left to right) under which the clay is not used. `dark` is the clay tone under which a shadow
   * (sockets, temple, the open mouth) is an outlined shape filled with rows `shadePitch` apart; `edgeMm` how far the
   * tones are smoothed before those are traced. `mouth` is a point in the open mouth; with `vanishAtMouth` the tunnel
   * runs to it. `teeth`: each row's gum line (points, mm on its own sheet), how many teeth stand on it and how tall.
   * `plates` are the skull's bone, as Close's skeleton is drawn (`reliefLines`' knobs in mm on this sheet;
   * `toneSpread`, `light` and `minRun` as `texture`'s). The rest of the skeleton is clean shapes (`skull.ts`), placed in
   * the clay's millimetres, which run on below its frame down the opening: `spine`, each row's path, how many
   * vertebrae, a body's width, its process's length, and how much smaller the last is than the first; `ribs`, each a
   * bar `width` across round a path (the collarbone too). `haloMm`: what gives way to the figure (the tongue's
   * texture, the tunnel) keeps this far off its outline, round the skull and every bone alike (at least the Micron's
   * spacing, the default).
   */
  howl: {
    haloMm?: number;
    scale: number; at: [number, number]; focus: [number, number]; across: number; crop: [number, number][]; mouth: [number, number]; vanishAtMouth: boolean; dark: number; shadePitch: number; edgeMm: number;
    teeth: { gum: number[][]; count: number; height: number }[];
    spine: { path: number[][]; count: number; width: number; process: number; shrink: number }[];
    ribs: { path: number[][]; width: number }[];
    plates: { plateMm: number; pitchMm: number; cross: number; contours: number; bare: number; bend: number; toneSpread: number; light: number; minRun: number };
  };
  /**
   * `howl`: the figure taken apart. Rings round the vanishing point, through the skull: what lies within `hold` mm of
   * it stays as it is (the mouth), and each ring outside, `widthMm` wide, is turned `twistDeg` more than the one inside
   * it, up to `bands` rings. (The spine is placed as a spiral already, and is not turned.) `slices`: straight bands cut through it, as Close's skull is cut: each crosses its own sheet at `at` (mm
   * down), tilted `deg`, `thick` mm thick on this sheet, and what is in it is turned `turn` degrees and slid `shift` mm
   * along the band. `ghost`: a second copy of its outlines behind it, `scale` times the size about the vanishing point
   * and turned `deg`, shaded with rows `hatchMm` apart where it shows past the figure (`on` false for none).
   */
  swirl: { hold: number; widthMm: number; bands: number; twistDeg: number; slices: { at: number; deg: number; thick: number; shift: number; turn: number }[]; ghost: { on: boolean; scale: number; deg: number; hatchMm: number } };
  /** `codex-skull`: how plainly it is drawn (0 texture alone; toward 1 a whole outline round it, and its shadows as filled shapes), and the clay tone under which a shadow is one of those shapes. */
  clarity: number; dark: number;
  /** `codex-skull`: how far apart the rows filling a drawn shadow lie (mm). */
  shadePitch: number;
  tunnel: Omit<TunnelOptions, 'minGap' | 'minRun' | 'radius'>;
  figure: { plateMm: number; pitchMm: number; cross: number; contours: number; bare: number; bend: number };
}
/**
 * The gremlin against the background, on the black sheet: one place to set how much it stands out (each 1 leaves the
 * build as `front` and `smoke` alone give it).
 * - `background`: how dense the smoke's elevation lines are outside the goblin, as a share of before: their interval
 *   is `front.contourMm` / `background`, so 0.5 draws half as many (twice as far apart). Still the same field, so it
 *   still converges on the figure and runs to the trim; `smoke.edge` and `gather` still thin it toward the edge.
 * - `plumes`: the share of each plume's lines kept (`smoke.plumeLines` times this): narrower ribbons.
 * - `streams`: the share of the hatch lines reaching the silhouette that run on out into the smoke as streamlines.
 * - `gremlin`: how dense the goblin's own texture is: its hatch pitch, elevation-line interval (the face's too) and the
 *   closest two lines may run are divided by it (the pitch and that gap never under 1 mm, where a patch of gel stays
 *   under 45 % ink), and its tones are read that many times
 *   lighter, so more of each plate gets every line.
 * - `halo`: the clear paper each side of the goblin's deliberate lines and of its contour (`front.halo`,
 *   `front.contour.halo`), times this: under 1 the texture runs closer up to them.
 */
interface ContrastParams { background: number; plumes: number; streams: number; gremlin: number; halo: number }
const KA = ['..', '..', 'breach-triptych', 'ka-trace', 'traces'];
interface Params { /** The figure hidden under the black (`escape.ts`), in place of the goblin's skeleton, on builds with the portal. */ escape?: EscapeParams; seed: number; edgeMm: number; /** The closest two Micron lines may run side by side anywhere on the gold sheet (mm): 1.25 keeps a patch of parallel lines of the 08 (0.55 mm) under 45 % ink. */ micronApart: number; /** The crown's columns and the pixels above the head, moved down this far to sit on it (mm). */ crownDrop: number; front: FrontParams; skeleton: FormParams; tongue: TongueParams; portal: PortalParams; flow: FlowOptions; smoke: Omit<SmokeOptions, 'centre'>; glitch: { blocks: number; far: number; deg: number }; contrast?: ContrastParams; /** The open mouth (`mouth.ts`): portal builds, with the tongue drawn on the black sheet. */ mouth?: MouthParams }
const merged = <T,>(base: T, change: unknown): T => (change && typeof change === 'object' && !Array.isArray(change) && base && typeof base === 'object'
  ? { ...base, ...Object.fromEntries(Object.entries(change).map(([k, v]) => [k, merged((base as Record<string, unknown>)[k], v)])) } as T : (change === undefined ? base : change as T));
/** The knobs for a build: `params.json`, with what `traces/<name>.params.json` changes (`render.sh` puts it there). */
function paramsOf(name: string): Params {
  const base = json<Params>('params.json');
  if (name === 'default') return base;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error(`not a build name: ${name}`);
  if (!existsSync(join(HERE, 'traces', `${name}.params.json`))) throw new Error(`no params named ${name}: run render.sh with its params file first`);
  return merged(base, json<unknown>('traces', `${name}.params.json`));
}

export const spec: AssemblySpec = {
  ...LODESTONE_ASSEMBLY,
  plies: [
    { id: 'gold', paper: PAPER.gold, pens: ['black'], cutInk: 'black' },
    { id: 'black', paper: PAPER.black, pens: ['silver', 'gold'], cutInk: 'silver' },
  ],
};
export const pens = pensOf(['silver', 'gold', 'black']);

const CONTROLS: Control[] = [
  { type: 'text', id: 'variant', label: 'Build (a params file\'s name; default is params.json)', default: 'default', maxLength: 64, group: 'Relief' },
  { type: 'slider', id: 'frameInset', label: 'Frame in from the trim (0 for none: the smoke runs to the trim)', default: 0, min: 0, max: 8, step: 0.5, group: 'Framing', units: 'mm' },
];

/** The closest two gel lines may run, and two Micron lines (the 08 fuses under about 0.66). */
let GEL_GAP = 0.85, MICRON_GAP = 0.7;
/** The closest `contrast.gremlin` packs the goblin's hatching and elevation lines (mm): a patch of the gel's 0.42 mm lines any tighter inks past 45 %. */
let GEL_DENSE = 1.0;
/** A shade zone's hatching, unless it says otherwise (mm apart). */
let SHADE_PITCH = 1.5;
/** The most a 10 mm window of the black sheet may be inked once the shade zones' lines are in (a share; report.py flags 45 %). */
const SHADE_INK = 0.43;
/** The most a 10 mm window of the gold sheet may be inked once the tongue's shading is in (report.py reads the Micron's lines a little wider than the governor's grid, so this sits lower). */
const GOLD_SHADE_INK = 0.42;
/** The Micron 08's real width on the gold sheet (mm): what its ink is measured at. */
let MICRON_INK = 0.55;
/** Two Micron lines nearer than this fuse, whatever the angle between them short of a crossing. */
let FUSED = 0.8;
/** Gel strokes shorter than this are not worth a pen-down. */
let GEL_RUN = 2, MICRON_RUN = 1.2;
const MID = PAGE.width / 2;

/**
 * The sheet a build is drawn for. The layout is the 11 x 17 in one, in its own mm; another sheet takes it shrunk by
 * `k` to the sheet's height, the frame widened round it by `dx` layout mm each side (so the layout's x runs from -dx),
 * and the gold sheet's full-frame figure stretched across to fill the wider frame. The pens' own lengths (gaps,
 * pitches, widths, stroke runs, the bleed, the 10 mm ink window) are taken 1/k larger in layout, so they come out true
 * on the sheet; so are the params' (`PEN_KEYS`).
 */
export interface Sheet { id: string; page: Page; k: number; dx: number }
export const SHEET_11X17: Sheet = { id: '11x17', page: PAGE, k: 1, dx: 0 };
const K14 = 355.6 / 431.8;
export const SHEET_11X14: Sheet = { id: '11x14', page: { width: 279.4, height: 355.6, margin: 11 }, k: K14, dx: (PAGE.width / K14 - PAGE.width) / 2 };
/** The params whose lengths are the pens' (how far apart, how wide, how short a run, a broken line's dashes and gaps), not the drawing's; but not the clay's smoothing (`portal.howl.edgeMm`). */
const PEN_KEYS = new Set(['pitchMm', 'apartMm', 'minGap', 'minRun', 'contourMm', 'strokeMm', 'gapMm', 'hatchMm', 'shadePitch', 'micronApart', 'penMm', 'haloMm', 'edgeMm', 'windowMm', 'wanderMm', 'fringeMm', 'hintMm', 'bareMm']);
/** The sheet being drawn (`world` sets it), and its pen lengths in layout mm: the bleed, and the frame. */
let SHEET = SHEET_11X17, BLEED: number = LODESTONE_ASSEMBLY.bleed, FRAME = { ...TRIM };
function sheetFor(sheet: Sheet): void {
  const k = sheet.k;
  SHEET = sheet;
  GEL_GAP = 0.85 / k; MICRON_GAP = 0.7 / k; GEL_DENSE = 1.0 / k; SHADE_PITCH = 1.5 / k; MICRON_INK = 0.55 / k; FUSED = 0.8 / k; GEL_RUN = 2 / k; MICRON_RUN = 1.2 / k;
  BLEED = LODESTONE_ASSEMBLY.bleed / k;
  const m = sheet.page.margin! / k;
  FRAME = { x0: -sheet.dx + m, y0: m, x1: PAGE.width + sheet.dx - m, y1: sheet.page.height / k - m };
}
/** A params tree with its pen lengths taken 1/k larger (the preview's pen widths are the sheet's, and stay). */
function penScaled<T>(o: T, k: number, key = '', parent = ''): T {
  if (k === 1 || key === 'preview') return o;
  if (typeof o === 'number') return (PEN_KEYS.has(key) && !(parent === 'howl' && key === 'edgeMm') ? o / k : o) as T;
  if (Array.isArray(o)) return o.map(v => penScaled(v, k, key, parent)) as T;
  if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([kk, v]) => [kk, penScaled(v, k, kk, key)])) as T;
  return o;
}
/** The ink governor (`shade.ts`) over the whole widened frame, its window and pen widths in layout mm. */
const inkGoverned = (base: { lines: Point[][]; width: number }[], shade: Point[][], width: number, _size: { w: number; h: number }, limit?: number, windowMm = 10, cell?: number, pad?: number, bites?: { x: number; y: number; v: number; dropped: number }[], rounds?: number) =>
  governedInk(base, shade, width, { w: PAGE.width + 2 * SHEET.dx, h: SHEET.page.height / SHEET.k, x0: -SHEET.dx, y0: 0 }, limit, windowMm / SHEET.k, cell, pad, bites, rounds);
/** The full-frame figure stretched across the frame (about the middle), for a sheet wider than 11 x 17 for its height. */
const across = () => (FRAME.x1 - FRAME.x0) / (TRIM.x1 - TRIM.x0);
const stretched = (q: Point): Point => ({ x: MID + (q.x - MID) * across(), y: q.y });
function stretchedMap(m: ReliefMap): ReliefMap {
  const a = across();
  if (a === 1) return m;
  const raw = Buffer.from(m.data, 'base64'), x0 = MID + (m.x0 - MID) * a, w = Math.ceil(m.w * a), out = new Uint8Array(w * m.h);
  for (let j = 0; j < m.h; j++) for (let i = 0; i < w; i++) { const x = MID + (x0 + (i + 0.5) * m.cell - MID) / a, si = Math.floor((x - m.x0) / m.cell); out[j * w + i] = si >= 0 && si < m.w ? raw[j * m.w + si] : 0; }
  return { ...m, x0, w, data: Buffer.from(out).toString('base64') };
}
function stretchedLines(f: FullLines): FullLines {
  if (across() === 1) return f;
  const on = (line: number[][]) => line.map(([x, y]) => { const q = stretched({ x, y }); return [q.x, q.y]; });
  return { outline: f.outline.map(on), shadows: f.shadows.map(on), shock: f.shock.map(s => ({ at: (([x, y]) => { const q = stretched({ x, y }); return [q.x, q.y] as [number, number]; })(s.at), rings: s.rings.map(r => ({ mm: r.mm, lines: r.lines.map(on) })) })), fists: f.fists.map(fist => fist.map(on)) };
}

/** The double frame, as the idol's: gold rings outside, silver inside. */
function frame(inset: number, pitch: number): { silver: Point[][]; gold: Point[][] } {
  if (inset <= 0) return { silver: [], gold: [] };
  const ring = (d: number): Point[] => {
    const x0 = FRAME.x0 + d, y0 = FRAME.y0 + d, x1 = FRAME.x1 - d, y1 = FRAME.y1 - d;
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }];
  };
  return { gold: [0, 1, 2].map(i => ring(inset + i * pitch)), silver: [3.4, 4.4].map(i => ring(inset + i * pitch)) };
}

const boxOf = (ring: Point[]): Rect => ({ x0: Math.min(...ring.map(p => p.x)), x1: Math.max(...ring.map(p => p.x)), y0: Math.min(...ring.map(p => p.y)), y1: Math.max(...ring.map(p => p.y)) });
/** Whether `p` is in a ring or within `d` of its edge. */
const within = (ring: Point[], box: Rect, p: Point, d: number) => p.x > box.x0 - d && p.x < box.x1 + d && p.y > box.y0 - d && p.y < box.y1 + d
  && (insideRing(ring, p) || ring.some((a, i) => segDist(p, a, ring[(i + 1) % ring.length]) < d));

/** A part of a relief map: the cells `keep` allows, their tone times `shade`. */
function partOf(map: ReliefMap, keep: (x: number, y: number) => boolean, shade: (x: number, y: number) => number = () => 1): ReliefMap {
  const text = atob(map.data), out: string[] = [];
  for (let k = 0; k < text.length; k++) {
    const x = map.x0 + (k % map.w + 0.5) * map.cell, y = map.y0 + (Math.floor(k / map.w) + 0.5) * map.cell, v = text.charCodeAt(k);
    out.push(String.fromCharCode(v && keep(x, y) ? Math.max(1, Math.round(v * shade(x, y))) : 0));
  }
  return { ...map, data: btoa(out.join('')) };
}

/** A relief map run on to the edge of a window: each of the window's cells the map leaves empty takes the nearest filled cell of its row. */
function filledTo(map: ReliefMap, ring: Point[]): ReliefMap {
  const text = atob(map.data), cells = Array.from(text, c => c.charCodeAt(0));
  for (let j = 0; j < map.h; j++) {
    const y = map.y0 + (j + 0.5) * map.cell, row = cells.slice(j * map.w, (j + 1) * map.w);
    for (let i = 0; i < map.w; i++) {
      if (row[i] || !insideRing(ring, { x: map.x0 + (i + 0.5) * map.cell, y })) continue;
      for (let d = 1; d < map.w; d++) { const v = row[i - d] || row[i + d]; if (v) { cells[j * map.w + i] = v; break; } }
    }
  }
  return { ...map, data: btoa(String.fromCharCode(...cells)) };
}

/** Level lines of a per-vertex value on a form's mesh, as page paths; only where `keep` allows, and no shorter than `least`. */
function levelPaths(form: Form, values: Float64Array, level: number, least: number, keep: (q: Point) => boolean = () => true): Point[][] {
  const out: Point[][] = [];
  for (const line of isoLines(form.mesh, values, 1, 0, [level])) for (const run of keepAlong(line.points.map(sp => ({ x: sp.p[0], y: sp.p[1] })), keep, 0.4)) if (pathLength(run) >= least) out.push(run);
  return out;
}
/**
 * A form's traced lines by `amount` (see `FrontParams`): its silhouette, then the edges of its deep shadows, then of its
 * half tones; only where `outlined` allows, and the shadows' edges not beside a `placed` line.
 */
function massLines(form: Form, amount: number, dark: number, mid: number, rng: () => number, outlined: (q: Point) => boolean, placed: Point[][]): Point[][] {
  if (amount <= 0) return [];
  const drawn = new Clearance(2.8, 0.4), out: Point[][] = [];
  for (const line of placed) drawn.add(line);
  const well = (q: Point) => form.inside(q) > 2.6 && outlined(q) && !drawn.near(q);
  for (const line of levelPaths(form, form.insideAt, 0.6, 14, outlined)) out.push(...(amount < 0.45 ? inStrokes(line, 6 + 60 * amount, 2 + 8 * (0.45 - amount), rng) : [line]));
  if (amount > 0.2) out.push(...levelPaths(form, form.softAt, dark, 8 + 40 * (1 - amount), well));
  if (amount > 0.75) out.push(...levelPaths(form, form.softAt, mid, 16 + 60 * (1 - amount), well));
  return out;
}

/**
 * A relief map with its tones spread by rank (as `smoke.ts` does for its own forms), so light, half tone and shadow each
 * take their share. Only the cells brighter than `floor` (0 to 1) are ranked: with the drawn shadows left out, the bone
 * itself runs from shadow to light. `light` under 1 moves the ranks toward the light.
 */
function spreadTones(map: ReliefMap, spread: number, floor = 0, light = 1): ReliefMap {
  const text = atob(map.data), cells = Array.from(text, c => c.charCodeAt(0)), order = cells.map((_, k) => k).filter(k => cells[k] > floor * 255).sort((a, b) => cells[a] - cells[b]);
  order.forEach((k, i) => { cells[k] = Math.max(1, Math.round((1 - spread) * cells[k] + spread * (1 + 254 * (i / Math.max(1, order.length - 1)) ** light))); });
  return { ...map, data: btoa(cells.map(v => String.fromCharCode(v)).join('')) };
}

/**
 * Lines kept apart where they run side by side: an index of drawn lines' points and directions, and a test for whether
 * a point of a new line, heading a given way, is abreast of a drawn one within `gap` and within 45 degrees of parallel
 * to it. Lines that cross, and a line's next stroke further along, do not count: two families may cross freely, but no
 * two lines run together nearer than the pen holds apart.
 */
class Abreast {
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly gap: number) {}
  /** Whether a point heading (tx, ty) is abreast of a drawn line. */
  near(p: Point, tx: number, ty: number): boolean {
    const ix = Math.floor(p.x / this.gap), iy = Math.floor(p.y / this.gap), g2 = this.gap * this.gap;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cell = this.cells.get((ix + i) * 100003 + iy + j);
      if (!cell) continue;
      for (let k = 0; k < cell.length; k += 4) {
        const dx = cell[k] - p.x, dy = cell[k + 1] - p.y;
        const d2 = dx * dx + dy * dy, cos = Math.abs(cell[k + 2] * tx + cell[k + 3] * ty), long = Math.abs(dx * tx + dy * ty);
        if (d2 < g2 && cos > 0.7 && long < 0.45) return true;
        // (Closer than the pen can hold apart, lines count as abreast at any slant short of a clean crossing.)
        if (d2 < FUSED * FUSED && cos > 0.45 && long < 0.7) return true;
      }
    }
    return false;
  }
  put(x: number, y: number, tx: number, ty: number): void {
    const key = Math.floor(x / this.gap) * 100003 + Math.floor(y / this.gap);
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, cell = []);
    cell.push(x, y, tx, ty);
  }
  add(line: Point[]): void {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < 1e-9) continue;
      const n = Math.max(1, Math.ceil(l / 0.25));
      for (let k = 0; k <= n; k++) this.put(a.x + (b.x - a.x) * k / n, a.y + (b.y - a.y) * k / n, (b.x - a.x) / l, (b.y - a.y) / l);
    }
  }
}
/**
 * Lines thinned so none runs abreast of another already kept (`drawn`): `first` in the order given, then the rest,
 * longest first; each keeps only its stretches that are clear, if at least `least` long. A line gives way to itself too, where it doubles
 * back: its own points count once it has run 3 mm past them.
 */
function keptApart(drawn: Abreast, gap: number, first: Point[][], rest: Point[][], least: number): Point[][] {
  const out: Point[][] = [];
  for (const line of [...first, ...[...rest].sort((a, b) => pathLength(b) - pathLength(a))]) {
    const kept: Point[][] = [], behind: number[] = [];
    let run: Point[] = [], along = 0, from = 0;
    // A run too short to keep takes its points back out of what is still to be registered.
    const flush = () => { if (run.length > 1 && pathLength(run) >= least) kept.push(run); else behind.length = from; run = []; from = behind.length; };
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < 1e-9) continue;
      const n = Math.max(1, Math.ceil(l / 0.25)), tx = (b.x - a.x) / l, ty = (b.y - a.y) / l;
      for (let k = 0; k < n; k++) {
        const p0 = { x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }, p1 = { x: a.x + (b.x - a.x) * (k + 1) / n, y: a.y + (b.y - a.y) * (k + 1) / n };
        const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        along += l / n;
        let own = false;
        for (let q = 0; q < behind.length && !own; q += 5) {
          const dx = behind[q] - mid.x, dy = behind[q + 1] - mid.y, d2 = dx * dx + dy * dy, cos = Math.abs(behind[q + 2] * tx + behind[q + 3] * ty), long = Math.abs(dx * tx + dy * ty), back_ = along - behind[q + 4];
          // (Its own points count once it has run 2 mm past them; in a hairpin, whose two legs fuse like any two lines, as soon as it has turned.)
          if ((back_ > 1.9 && d2 < gap * gap && cos > 0.7 && long < 0.45) || (back_ > 0.75 && d2 < FUSED * FUSED && cos > 0.45 && long < 0.7)) own = true;
        }
        if (own || drawn.near(mid, tx, ty)) flush();
        else { if (!run.length) run.push(p0); run.push(p1); behind.push(mid.x, mid.y, tx, ty, along); }
      }
    }
    flush();
    for (const piece of kept) { drawn.add(piece); out.push(straightened(piece)); }
  }
  return out;
}

/** A flat relief map of a closed shape: every cell inside it at one tone, on a grid `cell` mm fine. */
function mapOf(ring: Point[], cell = 0.5): ReliefMap {
  const box = boxOf(ring), x0 = box.x0 - 2, y0 = box.y0 - 2, w = Math.ceil((box.x1 - box.x0 + 4) / cell), h = Math.ceil((box.y1 - box.y0 + 4) / cell), out: string[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) out.push(String.fromCharCode(insideRing(ring, { x: x0 + (i + 0.5) * cell, y: y0 + (j + 0.5) * cell }) ? 128 : 0));
  return { w, h, x0, y0, cell, data: btoa(out.join('')) } as ReliefMap;
}
/** A smooth line through points (Catmull-Rom), sampled about every `step` mm. */
function through(points: number[][], step = 0.6): Point[] {
  const out: Point[] = [], at = (i: number) => points[Math.min(points.length - 1, Math.max(0, i))];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)], n = Math.max(2, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / step));
    for (let k = i ? 1 : 0; k <= n; k++) {
      const t = k / n, f = (j: number) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      out.push({ x: f(0), y: f(1) });
    }
  }
  return out;
}
/** A line moved `d` mm to its left (negative: right), point by point along its normals. */
function beside(line: Point[], d: number): Point[] {
  const dense = densify(line, 0.6);
  return dense.map((q, i) => { const a = dense[Math.max(0, i - 1)], b = dense[Math.min(dense.length - 1, i + 1)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: q.x + (b.y - a.y) / l * d, y: q.y - (b.x - a.x) / l * d }; });
}
/** A closed ring's outline `d` mm outside it (negative: inside), as lines: where the ring turns in on itself the offset is dropped rather than crossed. */
function around(ring: Point[], d: number): Point[][] {
  const closed = [...ring, ring[0]], box = boxOf(ring), raw = [beside(closed, d), beside(closed, -d)].map(line => line.filter(q => insideRing(ring, q) === d < 0));
  const side = raw[0].length >= raw[1].length ? beside(closed, d) : beside(closed, -d), reach = Math.abs(d) * 0.92;
  return keepAlong(side, q => (d < 0 ? insideRing(ring, q) && !ring.some((a, i) => segDist(q, a, ring[(i + 1) % ring.length]) < reach) : !within(ring, box, q, reach)), 0.3);
}

interface World { windows: Point[][]; art: { black: Part[]; gold: Part[] }; sealed: Part[] }
function world(ctx: SketchContext, sheet: Sheet): World {
  sheetFor(sheet);
  const P = penScaled(paramsOf(String(ctx.params.variant ?? 'default')), sheet.k), inset = Number(ctx.params.frameInset ?? 0);
  const rngOf = (id: string) => ctx.random(`relief:${P.seed}:${id}`);
  // The art runs to the trim (less `edgeMm`); with a frame, to just inside it.
  const edge = P.edgeMm + (inset > 0 ? inset + 5 : 0);
  const LIMIT: Rect = { x0: FRAME.x0 + edge, y0: FRAME.y0 + edge, x1: FRAME.x1 - edge, y1: FRAME.y1 - edge };

  // The idol's windows; the crown's columns and the pixels above the head come down onto the head this clay has.
  const above = (ring: Point[]) => Math.max(...ring.map(q => q.y)) < 100;
  const idolWindows = pts(IDOL.windows).map(ring => (above(ring) ? ring.map(q => ({ x: q.x, y: q.y + P.crownDrop })) : ring)), [tongueWindow, , , ...small] = idolWindows;
  const columns = small.filter(r => { const b = boxOf(r); return b.y1 - b.y0 > 12; });
  // The plumes go round the crown.
  const crownBox = columns.map(boxOf).reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) }));
  // Gremlin against background (`contrast`): the goblin's texture made denser, the smoke round it sparser.
  const K: ContrastParams = { background: 1, plumes: 1, streams: 1, gremlin: 1, halo: 1, ...P.contrast }, dense = Math.max(0.25, K.gremlin);
  const front: FrontParams = {
    ...P.front, pitchMm: Math.max(GEL_DENSE, P.front.pitchMm / dense), contourMm: P.front.contourMm / dense, minGap: Math.max(GEL_DENSE, P.front.minGap / dense), rhythmEvery: P.front.rhythmEvery * dense,
    face: P.front.face && { ...P.front.face, contourMm: P.front.face.contourMm / dense }, halo: P.front.halo * K.halo, contour: { ...P.front.contour, halo: P.front.contour.halo * K.halo },
  };
  const SMOKE: SmokeOptions = {
    ...P.smoke, centre: [MID, 215], avoid: [{ x0: crownBox.x0 - 3, x1: crownBox.x1 + 3, y0: crownBox.y0 - 3, y1: crownBox.y1 + 6 }],
    smokeMm: P.front.contourMm / Math.max(0.05, K.background), plumeLines: P.smoke.plumeLines * K.plumes, plumeGap: Math.max(P.front.minGap, GEL_GAP) * 1.2, streamShare: K.streams,
  };
  const flowOf = (share: number): FlowOptions => ({ ...P.flow, warp: P.flow.warp * share, eddyTurn: P.flow.eddyTurn * share });
  const formOf = (f: FormParams, gather: 'light' | 'dark', gel: boolean, across = false): FormOptions => ({ ...f, lean: across ? [f.lean, 0] : [0, f.lean], gather, pitchMm: Math.max(f.pitchMm, gel ? GEL_GAP : MICRON_GAP), minGap: Math.max(f.minGap, gel ? GEL_GAP : MICRON_GAP), minRun: gel ? GEL_RUN : MICRON_RUN });
  // Glitch: rectangles of the drawing moved, repeated or dropped, in a frame tilted `deg`.
  const tilt = P.glitch.deg * Math.PI / 180, ux = Math.cos(tilt), uy = Math.sin(tilt);
  const cut: Frame = { toFrame: q => ({ u: q.x * ux + q.y * uy, v: -q.x * uy + q.y * ux }), toPage: (u, v) => ({ x: u * ux - v * uy, y: u * uy + v * ux }) };
  // The face is left whole: no rectangle is taken from it.
  const FACE: Rect = { x0: 92, x1: 188, y0: 116, y1: 178 };
  const baseBlocks = (id: string) => blocksOf(cut, PAGE.width, PAGE.height, Math.round(P.glitch.blocks), P.glitch.far, rngOf(`blocks-${id}`)).filter(b => {
    const c = cut.toPage((b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2), rx = (b.u1 - b.u0) / 2, ry = (b.v1 - b.v0) / 2;
    return !(c.x > FACE.x0 - rx && c.x < FACE.x1 + rx && c.y > FACE.y0 - ry && c.y < FACE.y1 + ry);
  });
  const glitched = (strokes: Stroke[], id: string, gap: number, more: Block[] = []): Point[][] => {
    const blocks = [...baseBlocks(id), ...more];
    if (!blocks.length) return strokes.flatMap(s => clipToRect(s.line, LIMIT));
    // What a rectangle moved gives way to what stayed where it was, so nothing is inked twice over.
    const stayed: Point[][] = [], moved: Point[][] = [], taken = new Clearance(gap, 0.3);
    for (const s of strokes) for (const piece of throughBlocks(s.line, blocks, cut)) {
      const on = s.line.some((a, i) => i > 0 && segDist(piece[0], s.line[i - 1], a) < 0.02);
      for (const run of clipToRect(piece, LIMIT)) (on ? stayed : moved).push(run);
    }
    for (const line of stayed) taken.add(line);
    for (const line of moved) for (const run of keepAlong(line, q => !taken.near(q), 0.3)) { stayed.push(run); taken.add(run); }
    return stayed;
  };

  // The tongue is two forms, so the fold is an overlap: the fall, ending in a sagging hem, and the part on the floor,
  // which runs on under the hem (its lines stop at the hem and gather in the hem's shadow).
  const apartMm = Math.max(P.micronApart, MICRON_GAP);
  const whole = filledTo(json<ReliefMap>('traces', 'tongue.json'), tongueWindow), sag = P.tongue.foldSag, shade = P.tongue.foldShade;
  const crease = (x: number) => 373.7 + (x - 80.5) * (359.5 - 373.7) / (180.4 - 80.5);
  const hem = (x: number) => crease(x) + sag * Math.sin(Math.PI * Math.min(1, Math.max(0, (x - 68) / (186 - 68))));
  const fall = smokeLines(partOf(whole, (x, y) => y < hem(x)), formOf(P.tongue, 'dark', false), flowOf(P.tongue.flowShare), undefined, LIMIT, rngOf('tongue'));
  // The tongue drawn on the black sheet: its own outline, and the window the portal's opening alone (that outline,
  // `rim` in from its edge), so the cut is tongue-shaped; the band between them is gel on black.
  const TP = P.tongue.parts, drawnTongue = P.tongue.content === 'portal' && TP.on;
  // The open mouth: the tongue's top rises out of it in a hump, the upper teeth hang over it (the window is cut round
  // them: they are black paper in front of the tongue), lower canines stand beside its root, the throat is bare.
  const M = P.mouth, mouth = drawnTongue && M?.on ? mouthOf(M, GEL_GAP) : undefined;
  const outline_ = humped(TP.shape, mouth ? M?.hump : undefined);
  const shape_: Point[] = drawnTongue ? through([...outline_, outline_[0]]).slice(0, -1) : [];
  const shaped = drawnTongue ? smokeLines(mapOf(shape_), { ...formOf(P.tongue, 'dark', false), contours: 0, cross: 0, bare: 1, plateMm: 400, soften: 1, face: undefined }, flowOf(0), undefined, LIMIT, rngOf('tongue-shape')) : undefined;
  // (The window: `rim` in from the tongue's edge, less the teeth.)
  // (The portal's figure is placed by the tongue's outline as it was before the mouth reshaped its top, so it keeps its size and place.)
  const placing = TP.place ?? TP.shape;
  const shapedPlace = shaped && outline_ !== placing ? smokeLines(mapOf(through([...placing, placing[0]]).slice(0, -1)), { ...formOf(P.tongue, 'dark', false), contours: 0, cross: 0, bare: 1, plateMm: 400, soften: 1, face: undefined }, flowOf(0), undefined, LIMIT, rngOf('tongue-shape')) : undefined;
  // (And below the root, which is drawn on the black: `rootAt`, how far under the window's top edge a point is.)
  const root = drawnTongue && mouth && TP.root?.on ? TP.root : undefined, rootTop = root ? through(root.top) : [], steps = drawnTongue && TP.steps?.on ? stepsOf(TP.steps) : undefined;
  const rootAt = (q: Point) => {
    if (!root) return Infinity;
    const h = 1, slope = (heightAt(rootTop, q.x + h) - heightAt(rootTop, q.x - h)) / (2 * h);
    return (q.y - heightAt(rootTop, q.x)) / Math.hypot(1, slope);
  };
  // (On a sheet smaller than 11 x 17 the wedges where the window's top meets a tooth come out finer than the cut's guide
  // line, so the window's corners are rounded there, `CORNER` mm: a smooth least of its edges, not the plain one.)
  const CORNER = sheet.k === 1 ? 0 : 0.9 / sheet.k, least = (a: number, b: number) => { const h = Math.max(CORNER - Math.abs(a - b), 0); return Math.min(a, b) - (CORNER > 0 ? h * h / (4 * CORNER) : 0); };
  const openField = shaped && mouth ? Float64Array.from(shaped.insideAt, (d, v) => least(least(d - P.portal.rim, rootAt({ x: shaped.mesh.pos[3 * v], y: shaped.mesh.pos[3 * v + 1] })), -mouth.inTeeth({ x: shaped.mesh.pos[3 * v], y: shaped.mesh.pos[3 * v + 1] }))) : undefined;
  const openings = shaped ? (openField ? levelPaths(shaped, openField, 0, 30) : levelPaths(shaped, shaped.insideAt, P.portal.rim, 30)).sort((a, b) => pathLength(b) - pathLength(a)) : [];
  const opening_ = openings.length ? straightened(openings[0], 0.05) : undefined;
  const windows = opening_ ? [opening_, ...idolWindows.slice(1)] : idolWindows;
  const shapeBox = shape_.length ? boxOf(shape_) : boxOf(tongueWindow);
  /** Whether a point is on the drawn tongue, or within `d` of it. */
  const onTongue = (q: Point, d = 0) => drawnTongue && within(shape_, shapeBox, q, d);
  /** Whether a point is on a tooth, or within `d` of one; and whether it is in the throat or on a tooth (no silver there). */
  const onTeeth = (q: Point, d = 0) => !!mouth && mouth.inTeeth(q) > -d;
  const cavityBox = mouth ? boxOf(mouth.cavity) : undefined;
  const inMouth = (q: Point, d = 0) => !!mouth && (onTeeth(q, d) || (within(mouth.cavity, cavityBox!, q, d) && !onTongue(q)));

  // ── The black sheet: the goblin in silver, its contour and features in gold ──
  const plain = windows.map(ring => ({ ring, box: boxOf(ring) })), offWindows = (q: Point, d = 1.3) => !plain.some(w => within(w.ring, w.box, q, d));
  const C = front.contour;
  const pieceOf = (id: string): keyof ContourParams['pieces'] | undefined => (/^brow/.test(id) ? 'brow' : /^(nose|nostril|bridge)/.test(id) ? 'nose' : /^grin/.test(id) ? 'grin' : /^ear/.test(id) ? 'ears' : /^horn/.test(id) ? 'horns'
    : /^(shoulder|arm|forearm)/.test(id) ? 'arms' : /^(hand-top|knuckle-top|finger-ends)/.test(id) ? 'hands' : /^plinth/.test(id) ? 'plinth' : undefined);
  // The lines placed by hand, by `outline`; with the windows' edges they close off the facets. The contour's pieces go to gold.
  // (With the mouth open, its upper lip takes the grin's place.)
  const placedAll = P.front.outline > 0 ? FACETS.lines.filter(l => l.at <= P.front.outline + 1e-9 && !(mouth && /^grin/.test(l.id))).flatMap(l => {
    const line = l.pts.map(([x, y]) => ({ x, y })), piece = pieceOf(l.id), gilt = C.on && l.pen !== 'none' && piece !== undefined && C.pieces[piece];
    const one = { pen: gilt ? 'gold' : l.pen, line, twin: gilt && C.double > 0 && l.at <= C.doubleTo + 1e-9, gilt };
    return l.mirror ? [one, { ...one, line: line.map(q => ({ x: PAGE.width - q.x, y: q.y })).reverse() }] : [one];
  }) : [];
  const goblinClay = json<ReliefMap>('traces', 'goblin.json');
  const facets = placedAll.length ? facetsOf(goblinClay, [...placedAll.map(l => l.line), ...windows.map(ring => [...ring, ring[0]]), ...(drawnTongue ? [[...shape_, shape_[0]]] : [])]) : undefined;
  // Hatch shading (`front.shade`): the zones, read before the texture is drawn, since `denser` ones close its lines up.
  // `darken` (the default): the zones thin the texture, the `light` zones close it up; `texture`: the zones add lines.
  const SP = P.front.shade, darken = !!SP?.on && (SP.mode ?? 'darken') === 'darken', clayBox = { x0: goblinClay.x0, y0: goblinClay.y0, x1: goblinClay.x0 + goblinClay.w * goblinClay.cell, y1: goblinClay.y0 + goblinClay.h * goblinClay.cell };
  const clayTone = toneOf(goblinClay), onClay = (q: Point) => clayTone(q) < 1, shades = shadesOf(SP, MID, clayTone, SHADE_PITCH, onClay, clayBox);
  const lights = darken && SP ? shadesOf({ on: true, amount: SP.amount, zones: (SP.light ?? []).map(z => ({ ...z, approach: 'denser' as const })) }, MID, clayTone, SHADE_PITCH, onClay, clayBox) : [];
  const shadeLook = darken ? { denser: denserOf(lights), thinner: thinnerOf(shades), bareMm: SP?.darken?.bareMm ?? 3, markExtra: true } : { denser: denserOf(shades) };
  const goblin = smokeLines(goblinClay, { ...formOf(front, 'light', true), dense, ...shadeLook, facets: facets && { ...facets, hatch: P.front.facetHatch } }, flowOf(P.front.flowShare), SMOKE, LIMIT, rngOf('goblin'));
  const placedOf = (pen: string, gilt = false) => placedAll.filter(l => l.pen === pen && l.gilt === gilt).flatMap(l => keepAlong(l.line, q => goblin.inside(q) > -1.5 && offWindows(q) && !onTongue(q, 0.5) && !inMouth(q, 0.9), 0.3)).filter(line => pathLength(line) >= GEL_RUN);
  const placedSilver = placedOf('silver'), placedGold = placedOf('gold');
  // The tusks; with the mouth open, its teeth replace the idol's four in the mouth (the cheeks' two stay).
  const idolTeeth = pts(IDOL.teeth).filter(line => !mouth || !line.every(q => q.x > 90 && q.x < 190));
  const tusks = [...(!C.on || C.pieces.tusks ? idolTeeth : []), ...(mouth?.lines ?? [])];
  // The ears' and horns' edges: two gold lines just inside the silhouette, out at the ears and above the skull. (The contour, when on, takes their place.)
  const edges: Point[][] = [];
  if (!C.on) for (const line of isoLines(goblin.mesh, goblin.insideAt, 1, 0, [0.9, 2.3])) {
    const all = line.points.map(sp => ({ x: sp.p[0], y: sp.p[1] }));
    for (const run of keepAlong(all, q => (Math.abs(q.x - MID) > 62 && q.y < 163) || q.y < 99.5 + P.crownDrop * 0.6, 0.3)) if (pathLength(run) >= 4) edges.push(run);
  }
  // The crown's columns: a gold line round each window, and two more columns hatched in gold between them.
  const crown: Point[][] = [];
  // Each column's sides run on down into the skull, a different way each: the columns rise out of it.
  const roots = rngOf('crown-roots');
  for (const ring of columns) { const b = boxOf(ring), d = 1.9; crown.push([{ x: b.x0 - d, y: b.y1 + 5 + 14 * roots() }, { x: b.x0 - d, y: b.y0 - d }, { x: b.x1 + d, y: b.y0 - d }, { x: b.x1 + d, y: b.y1 + 5 + 14 * roots() }]); }
  for (const [x0, x1, y0, y1] of [[131.3, 139.7, 73 + P.crownDrop, 98.2 + P.crownDrop], [164.1, 169.9, 84.8 + P.crownDrop, 98.2 + P.crownDrop]]) for (let x = x0, i = 0; x <= x1 + 1e-6; x += 1.4, i++) { const low = y1 + (i % 2 ? 0 : 3 + 10 * roots()); crown.push(i % 2 ? [{ x, y: low }, { x, y: y0 }] : [{ x, y: y0 }, { x, y: low }]); }

  // The contour, in gold: the silhouette (down to the plinth, whose edges are placed lines), the eyes' crescents, the
  // tongue's edge, and the placed lines of its pieces; the first of these doubled.
  const PLINTH = 341, across_ = (q: Point) => Math.abs(q.x - MID);
  const traced = (q: Point) => C.on && q.y < PLINTH && (C.pieces.silhouette || (C.pieces.ears && across_(q) > 62 && q.y < 172) || (C.pieces.horns && q.y < 127 && across_(q) > 28 && across_(q) < 56) || (C.pieces.arms && q.y > 205 && q.y <= 250) || (C.pieces.hands && q.y > 250 && q.y < 300));
  const drawn_: Point[][] = [], twins = C.double > 0 ? [0, C.double] : [0];
  if (C.on) {
    for (const d of twins) drawn_.push(...levelPaths(goblin, goblin.insideAt, C.inset + d, 8, q => traced(q) && !onTongue(q, 1)));
    if (C.pieces.tongue) for (const d of twins) drawn_.push(...(drawnTongue ? (d ? around(shape_, -d) : [[...shape_, shape_[0]]]) : around(tongueWindow, 1.8 + d)));
    if (C.pieces.eyes) for (const ring of [windows[1], windows[2]]) drawn_.push(...around(ring, 1.7));
    // The lips: the upper whole (its twin above it), the lower where the tongue does not lie over it (its twin below).
    if (mouth && C.pieces.grin) for (const d of twins) {
      drawn_.push(d ? beside(mouth.upperLip, d) : mouth.upperLip);
      drawn_.push(...keepAlong(d ? beside(mouth.lowerLip, -d) : mouth.lowerLip, q => !onTongue(q, 1.2), 0.3).filter(run => pathLength(run) >= 3));
    }
    // (The placed lines stop at the drawn tongue, which lies in front of them.)
    for (const l of placedAll) if (l.gilt) for (const line of l.twin ? [l.line, beside(l.line, C.double)] : [l.line]) drawn_.push(...keepAlong(line, q => goblin.inside(q) > -1.5 && !onTongue(q, 1), 0.3));
  }
  // The glitch is in the line: the sheet's rectangles move it as they move the texture (none drops it), and a few more,
  // set on the contour itself, slide a short run of it, or leave it and draw it again where it slid to.
  const extra: Block[] = [], onLine = rngOf('contour-glitch'), spots = drawn_.filter(line => pathLength(line) > 30).map(line => densify(line, 1));
  if (C.on && drawnTongue && C.glitch.at) extra.push(...C.glitch.at);
  else for (let tries = 0; C.on && spots.length > 0 && extra.length < Math.round(C.glitch.blocks) && tries < 2000; tries++) {
    const line = spots[Math.floor(onLine() * spots.length)], i = 1 + Math.floor(onLine() * (line.length - 2)), q = line[i], c = cut.toFrame(q), w = 22 + 16 * onLine(), h = C.glitch.tall[0] + (C.glitch.tall[1] - C.glitch.tall[0]) * onLine();
    // Where the line runs across the glitch's direction, so a slide along that direction steps it; the first two on the ears.
    const a = cut.toFrame(line[i - 1]), b = cut.toFrame(line[i + 1]), steep = Math.abs(b.v - a.v) / (Math.hypot(b.u - a.u, b.v - a.v) || 1);
    if (steep < 0.75 || (extra.length < 2 && !(across_(q) > 62 && q.y < 172))) continue;
    if (q.x > FACE.x0 - w / 2 && q.x < FACE.x1 + w / 2 && q.y > FACE.y0 - h / 2 && q.y < FACE.y1 + h / 2) continue;
    if (onTongue(q, 8) || extra.some(e => c.v > e.v0 - 10 && c.v < e.v1 + 10 && c.u > e.u0 - 14 && c.u < e.u1 + 14)) continue;
    extra.push({ u0: c.u - w / 2, u1: c.u + w / 2, v0: c.v - h / 2, v1: c.v + h / 2, du: (onLine() < 0.5 ? -1 : 1) * C.glitch.shift * (0.75 + 0.5 * onLine()), dv: 0, kind: extra.length < Math.round(C.glitch.echoes) ? 'copy' : 'move' });
  }
  // Gold keeps a pen's gap from gold: the tusks and the crown first, then the contour in the order it was drawn.
  const goldTaken = new Clearance(GEL_GAP + 0.05, 0.3), contour: Point[][] = [];
  for (const line of [...tusks, ...crown]) goldTaken.add(line);
  const gilded = (lines: Point[][], on: (q: Point) => boolean): Point[][] => {
    const out: Point[][] = [];
    for (const line of lines) { const runs = clipToRect(line, LIMIT).flatMap(piece => keepAlong(piece, q => on(q) && !goldTaken.near(q), 0.3)).filter(run => pathLength(run) >= GEL_RUN); for (const run of runs) goldTaken.add(run); out.push(...runs); }
    return out;
  };
  const lineBlocks = [...baseBlocks('goblin').map(b => (b.kind === 'gone' ? { ...b, kind: 'move' as const } : b)), ...extra];
  // (Nothing gold crosses a tooth but the tooth's own lines: the teeth lie in front.)
  // (The tongue's outline breaks up and goes as it runs back into the throat.)
  const goneAt = noiseOf(rngOf('root-edge')), fades = (q: Point) => {
    if (!root || !within(shape_, shapeBox, q, 2.2) || Math.abs(q.y - (shapeBox.y0 + 10)) > 40) return false;
    const [y0, y1] = root.outline, t = (q.y - y0) / Math.max(1, y1 - y0);
    return t < 1 && 0.5 + 0.8 * goneAt(q.x / 5, q.y / 5) > t;
  };
  contour.push(...gilded(drawn_.flatMap(line => throughBlocks(line, lineBlocks, cut)), q => offWindows(q) && !onTeeth(q, 0.9) && !fades(q)));
  const placedGoldKept = gilded(placedGold, () => true);

  // The tongue's parts, drawn on the black: its groove, the curl in its end and its wet streaks in gold; papillae in silver.
  const tongueGold: Point[][] = [], papillae: Point[][] = [];
  /** Whether a point is on the tongue's side face, between its outline and its far edge (`side`). */
  let onSide: (q: Point) => boolean = () => false;
  if (drawnTongue && opening_) {
    const ob = boxOf(opening_), cx = (shapeBox.x0 + shapeBox.x1) / 2, at = (ring: Point[], low: boolean) => { const ys = ring.filter(q => Math.abs(q.x - cx) < 2.5 && (q.y > (ob.y0 + ob.y1) / 2) === low).map(q => q.y); return low ? Math.max(...ys) : Math.min(...ys); };
    const streaks = TP.highlights.map(([x0, y0, x1, y1, w]) => { const l = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / l, ny = (x1 - x0) / l, n = Math.max(8, Math.ceil(l / 1.2)); const side = (sign: number) => Array.from({ length: n + 1 }, (_, i) => { const t = i / n, half = sign * w / 2 * Math.sin(Math.PI * t) ** 0.7; return { x: x0 + (x1 - x0) * t + nx * half, y: y0 + (y1 - y0) * t + ny * half }; }); return [...side(1), ...side(-1).reverse()]; });
    const lines: Point[][] = [];
    // The groove: down the middle into the opening, and out below it to the notch between the lobes.
    if (TP.groove > 0) for (const [y0, y1] of [[at(shape_, false) + 3, at(opening_, false) - 1.6], [at(opening_, true) + 1.6, at(shape_, true) - 0.6]]) if (y1 - y0 > 2) for (const sign of [1, -1]) lines.push([{ x: cx + sign * TP.groove / 2, y: y0 }, { x: cx + sign * TP.groove / 2, y: y1 }]);
    for (const ring of streaks) lines.push([...ring, ring[0]]);
    // The root: across it, arcs like the window's top edge, each shorter than the one below it and broken as it goes back.
    if (root) for (const [i, up] of root.arcs.entries()) {
      const arc = densify(rootTop, 0.5).map(q => ({ x: q.x, y: q.y - up })), reach_ = 0.5 - 0.5 * i / root.arcs.length;
      lines.push(...keepAlong(arc, q => insideRing(shape_, q) && goneAt(q.x / 6 + 31 * i, 7 * i) < 1.1 * reach_, 0.3).filter(run => pathLength(run) >= GEL_RUN));
    }
    tongueGold.push(...gilded(lines, q => onTongue(q) && offWindows(q, 1.5) && !onTeeth(q, 0.9)));
    // Its side, the face away from the light: nothing where it goes back into the throat, widening as it comes out toward
    // us, gone again where it lies on the first step; crossed by lines that wrap round it, closer together further back,
    // or left bare black, its far edge alone.
    const SD = TP.side;
    if (SD?.on) {
      const edgeX = (y: number) => { let x = SD.at > 0 ? -Infinity : Infinity; for (let i = 0; i < shape_.length; i++) { const p = shape_[i], q = shape_[(i + 1) % shape_.length]; if ((p.y - y) * (q.y - y) > 0 || p.y === q.y) continue; const xi = p.x + (q.x - p.x) * (y - p.y) / (q.y - p.y); x = SD.at > 0 ? Math.max(x, xi) : Math.min(x, xi); } return x; };
      const ease = (t: number) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
      const width = (y: number) => SD.widthMm * (y < SD.fullAt ? ease((y - SD.from) / (SD.fullAt - SD.from)) : 1 - ease((y - SD.fullAt) / (SD.to - SD.fullAt)));
      const normal = (y: number) => { const dx = edgeX(y + 1) - edgeX(y - 1), l = Math.hypot(dx, 2); return { x: SD.at * 2 / l, y: -SD.at * dx / l }; };
      const off = (y: number, d: number) => { const n = normal(y); return { x: edgeX(y) + n.x * d, y: y + n.y * d }; };
      const sideLines: Point[][] = [], broken = noiseOf(rngOf('tongue-side'));
      // (Its far edge first, so the lines across stop short of it.)
      const far: Point[] = []; for (let y = SD.from; y <= SD.to; y += 0.5) far.push(off(y, Math.max(GEL_GAP + 0.3, width(y))));
      sideLines.push(...keepAlong(far, q => width(q.y) > GEL_GAP + 1 && broken(q.x / 4, q.y / 4) < SD.edgeShare, 0.3));
      onSide = q => { if (q.y < SD.from || q.y > SD.to) return false; const d = SD.at * (q.x - edgeX(q.y)) * Math.abs(normal(q.y).x); return d > GEL_GAP + 0.3 && d < width(q.y); };
      if (SD.hatch) for (let y = SD.from + 1; y < SD.to; ) {
        const w = width(y), t = (y - SD.from) / (SD.to - SD.from);
        if (w > 2 * GEL_GAP + 2.2) { const tick: Point[] = []; for (let d = GEL_GAP + 0.3; d <= w - GEL_GAP - 0.2; d += 0.4) { const q = off(y, d); tick.push({ x: q.x, y: q.y - SD.riseMm * (d - GEL_GAP) }); } sideLines.push(tick); }
        y += SD.pitchMm[0] + (SD.pitchMm[1] - SD.pitchMm[0]) * Math.min(1, t / 0.6);
      }
      tongueGold.push(...gilded(sideLines, q => !onTongue(q, GEL_GAP) && offWindows(q, 1.5) && !onTeeth(q, 0.9)));
    }
    // Papillae: short ticks down the tongue, thick by its edge and thinning toward the opening.
    const rng = rngOf('papillae'), spaced = new Clearance(1.7, 0.4);
    const edgeAway = (q: Point) => { let d = Infinity; for (let i = 0; i < shape_.length; i++) d = Math.min(d, segDist(q, shape_[i], shape_[(i + 1) % shape_.length])); return d; };
    for (let tries = 0; papillae.length < Math.round(TP.papillae.count) && tries < TP.papillae.count * 60; tries++) {
      const q = { x: shapeBox.x0 + rng() * (shapeBox.x1 - shapeBox.x0), y: shapeBox.y0 + rng() * (shapeBox.y1 - shapeBox.y0) };
      if (!insideRing(shape_, q) || edgeAway(q) < 1.4 || !offWindows(q, 2.2) || onTeeth(q, 1.5) || goldTaken.near(q) || streaks.some(ring => within(ring, boxOf(ring), q, 1)) || spaced.near(q)) continue;
      if (root && q.y < root.outline[1] + 4 * (rng() - 0.5)) continue;
      if (rng() > Math.exp(-(edgeAway(q) - 1.4) / Math.max(0.5, TP.papillae.falloff))) continue;
      const a = Math.PI / 2 + 0.5 * (rng() - 0.5), l = TP.papillae.lengthMm * (0.85 + 0.3 * rng()) / 2, tick = [{ x: q.x - Math.cos(a) * l, y: q.y - Math.sin(a) * l }, { x: q.x + Math.cos(a) * l, y: q.y + Math.sin(a) * l }];
      if (tick.some(e => !insideRing(shape_, e) || !offWindows(e, 1.5) || goldTaken.near(e))) continue;
      papillae.push(tick); spaced.add(tick);
    }
  }

  // Silver gives way to the gold.
  const goldInk = new Clearance(1.3, 0.3);
  for (const line of [...tusks, ...edges, ...crown, ...placedGoldKept, ...contour, ...tongueGold]) goldInk.add(line);
  // The silver's deliberate lines: the placed ones, and those traced from the clay (the silhouette where the contour
  // does not draw it; shadows' edges where nothing is placed). A halo of clear paper each side of a line, a wider one
  // each side of the contour, where the texture and the smoke give way.
  const masses = [...massLines(goblin, P.front.outline, P.front.outlineDark, P.front.outlineMid, rngOf('masses'), q => q.y < PLINTH && !traced(q) && !onTongue(q, 1) && !inMouth(q, 0.9), [...placedSilver, ...placedGoldKept, ...contour]), ...placedSilver], halo = new Clearance(Math.max(0.6, front.halo), 0.3), clear = new Clearance(Math.max(0.6, C.halo), 0.3);
  for (const line of [...masses, ...placedGoldKept]) halo.add(line);
  for (const line of contour) clear.add(line);
  // (In a deep shade zone the texture gives way to the zone's own hatching: `shade.clear`.)
  const cleared = clearedOf(shades, P.front.shade?.clear);
  const inTexture = (strokes: Stroke[]) => (strokes.length ? glitched(strokes, 'goblin', Math.max(front.minGap, GEL_GAP), extra) : []).flatMap(line => keepAlong(line, q => !halo.near(q) && !clear.near(q) && !onTongue(q, 1.2) && !cleared(q) && !inMouth(q, 0.9), 0.3));
  // The same contrast as under the black, turned round (silver lightens): planes facing the light are scratched bright,
  // those turned from it go bare black, the rest keep the texture. By rank, not by the clay's own narrow range of greys.
  const Z = P.front.scratch, rank = Z?.on ? (() => {
    const v = partOf(goblinClay, (x, y) => !onTongue({ x, y }) && !inMouth({ x, y })), cells = Array.from(atob(spreadTones(v, 1).data), c => c.charCodeAt(0) / 255), soft = (i: number, j: number) => { let sum = 0, n = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = cells[Math.min(v.h - 1, Math.max(0, j + b)) * v.w + Math.min(v.w - 1, Math.max(0, i + a))]; if (c) { sum += c; n++; } } return n ? sum / n : 0; };
    return (q: Point) => { const i = Math.floor((q.x - v.x0) / v.cell), j = Math.floor((q.y - v.y0) / v.cell); return i < 0 || j < 0 || i >= v.w || j >= v.h ? 0 : soft(i, j); };
  })() : undefined, offDark = (q: Point) => !rank || !Z || goblin.inside(q) < 0.2 || rank(q) > Z.bareBelow;
  const texture = inTexture(goblin.strokes.filter(st => !st.extra)).flatMap(line => keepAlong(line, offDark, 0.3));
  const silver = [...texture, ...masses].flatMap(line => keepAlong(line, q => !goldInk.near(q), 0.3)).filter(line => pathLength(line) >= GEL_RUN);
  // (The lines the `light` zones add, apart, so the ink limit can thin them again.)
  const litFree = inTexture(goblin.strokes.filter(st => st.extra)).flatMap(line => keepAlong(line, q => !goldInk.near(q) && offDark(q), 0.3)).filter(line => pathLength(line) >= GEL_RUN);
  // The shade zones' own lines: on the form, glitched with the texture, clear of the windows, the tongue, the gold and
  // both halos (so the contour still reads), and never abreast of a texture line nearer than the gel holds apart.
  const D = SP?.darken ?? { bareMm: 3, hintMm: 2.6, contourAt: 0.35 }, hint = darken ? { pitchMm: Math.max(2.5, D.hintMm), at: SP?.clear ?? 0.7, contourAt: D.contourAt } : undefined;
  // (`shadeLines` draws only the zones that draw lines; it is handed them all so each keeps its own salt.)
  const shadeRaw = shades.some(z => z.approach !== 'denser') ? shadeLines(shades, goblin, q => goblin.inside(q) > 0.6, front.strokeMm, front.gapMm, GEL_DENSE, GEL_RUN, rngOf('shade'), hint) : [];
  const shadingFree = shadeRaw.length ? keptApart(((): Abreast => { const a = new Abreast(GEL_GAP); for (const line of [...silver, ...litFree]) a.add(line); return a; })(), GEL_GAP, [],
    glitched(shadeRaw.map(line => ({ kind: 'hatch' as const, line })), 'goblin', GEL_GAP, extra).flatMap(line => keepAlong(line, q => goblin.inside(q) > 0.6 && offWindows(q) && !halo.near(q) && !clear.near(q) && !onTongue(q, 1.2) && !inMouth(q, 0.9) && !goldInk.near(q) && offDark(q), 0.3)), GEL_RUN) : [];
  // (And none of them pushes a 10 mm window of the sheet past the ink limit: the pockets are where the texture is densest.)
  const widthOf = (id: string) => (pens.find(p => p.id === id)?.width ?? 0.42) / sheet.k;
  // (The lit zones' added lines are governed with them.)
  const governed = new Set(inkGoverned([{ lines: [...silver, ...papillae], width: widthOf('silver') }, { lines: [...tusks, ...edges, ...crown, ...contour, ...placedGoldKept, ...tongueGold], width: widthOf('gold') }],
    [...shadingFree, ...litFree], widthOf('silver'), { w: PAGE.width, h: PAGE.height }, SHADE_INK));
  const shading = [...litFree, ...shadingFree].filter(line => governed.has(line));
  const scratchSilver: Point[][] = [], heavyGold: Point[][] = [];
  if (Z?.on && rank) {
    const rngZ = rngOf('gremlin-scratch'), zone = thinnerOf(shades), ok = (q: Point) => goblin.inside(q) > 0.7 && offWindows(q, 1.8) && !onTongue(q, 1.2) && !inMouth(q, 0.9) && !halo.near(q) && !clear.near(q) && !goldInk.near(q);
    const inLimit = (line: Point[], keep: (q: Point) => boolean, least: number) => clipToRect(line, LIMIT).flatMap(piece => keepAlong(piece, keep, 0.3)).filter(run => pathLength(run) >= least);
    // Contour and placed lines, gone over.
    for (const line of contour) heavyGold.push(...goneOver(line, Z.passes, Z.wanderMm, rngZ, l => inLimit(l, q => offWindows(q) && !onTeeth(q, 0.9), GEL_RUN)));
    for (const line of masses) scratchSilver.push(...goneOver(line, Z.passes, Z.wanderMm, rngZ, l => inLimit(l, q => offWindows(q) && !onTongue(q, 1) && !inMouth(q, 0.9) && !goldInk.near(q), GEL_RUN)));
    const ease = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c * c * (3 - 2 * c); };
    const asked = (q: Point) => (ok(q) ? Z.most * ease((rank(q) - Z.litFrom) / (Z.litTo - Z.litFrom)) * (1 - (zone ? zone(q.x, q.y) : 0)) : 0);
    const marks = scratched({
      box: LIMIT, base: [{ lines: [...silver, ...shading, ...papillae, ...scratchSilver], width: widthOf('silver') }, { lines: [...tusks, ...edges, ...crown, ...contour, ...placedGoldKept, ...tongueGold, ...heavyGold], width: widthOf('gold') }],
      penMm: widthOf('silver'), tries: Z.tries, cap: Z.cap - 0.005, rng: rngZ, asked,
      mark: q => {
        // Each facet raked its own way, and now and then across itself.
        const f_ = facets ? facets.of(q.x, q.y) : 0, turn = f_ > 0 ? (f_ * 2.399) % Math.PI : 0.6, angle = turn + (rngZ() - 0.5) * 0.4 + (rngZ() < 0.18 ? 1.15 : 0);
        return { angle, length: 4 + 8 * rngZ(), runs: line => inLimit(line, p => asked(p) > 0.02 && (!facets || facets.of(p.x, p.y) === f_), GEL_RUN) };
      },
    });
    scratchSilver.push(...glitched(marks.map(line => ({ kind: 'hatch' as const, line })), 'goblin', 0.3, extra).flatMap(line => keepAlong(line, ok, 0.3)).filter(line => pathLength(line) >= GEL_RUN));
  }
  // The plinth's steps lit, so the tongue lies on something: each face brightest under its top edge, bare in the tongue's shadow.
  if (Z?.on && steps && TP.steps) {
    const N = TP.steps.plinth, rngP = rngOf('plinth-light'), edges_ = N.edges, box = { x0: 40, x1: 240, y0: edges_[0], y1: 389 };
    const ok = (q: Point) => goblin.inside(q) > 0.7 && offWindows(q, 1.8) && !onTongue(q, 1.2) && !halo.near(q) && !clear.near(q) && !goldInk.near(q);
    const face = (q: Point) => { let i = 0; while (i + 1 < edges_.length && q.y >= edges_[i + 1]) i++; return i; };
    const inShadow = (q: Point) => { const [dx, dy] = N.shadow[Math.min(N.shadow.length - 1, face(q))]; return [0.25, 0.5, 0.75, 1].some(t => onTongue({ x: q.x - dx * t, y: q.y - dy * t })); };
    const asked = (q: Point) => (q.y < edges_[0] || !ok(q) || inShadow(q) ? 0 : N.most * Math.exp(-(q.y - edges_[face(q)]) / N.fallMm));
    for (const part of [silver, shading, scratchSilver]) part.splice(0, part.length, ...part.flatMap(line => (line.some(q => q.y > edges_[0]) ? keepAlong(line, q => q.y < edges_[0] || !inShadow(q), 0.3).filter(run => pathLength(run) >= GEL_RUN) : [line])));
    scratchSilver.push(...scratched({
      box, base: [{ lines: [...silver, ...shading, ...papillae, ...scratchSilver], width: widthOf('silver') }, { lines: [...contour, ...placedGoldKept, ...tongueGold, ...heavyGold], width: widthOf('gold') }], penMm: widthOf('silver'), tries: 60000, cap: Z.cap - 0.005, rng: rngP, asked,
      mark: () => ({ angle: Math.PI / 2 + 0.25 + (rngP() - 0.5) * 0.4 + (rngP() < 0.15 ? 1.1 : 0), length: 3 + 6 * rngP(), runs: line => keepAlong(line, p => asked(p) > 0.02, 0.25).filter(run => pathLength(run) >= GEL_RUN) }),
    }));
  }
  // The root, in gold on the black, dying away into the throat: the window's inked edge and this meet about as dark as each other.
  if (Z?.on && root) {
    const rngG = rngOf('root-scratch'), ok = (q: Point) => insideRing(shape_, q) && offWindows(q, 0.6) && !onTeeth(q, 0.9);
    const edgeIn = (q: Point) => { let d = Infinity; for (let i = 0; i < shape_.length; i++) d = Math.min(d, segDist(q, shape_[i], shape_[(i + 1) % shape_.length])); return d; };
    const asked = (q: Point) => { const up = -rootAt(q); return up < -8 || up > root.fadeMm || !ok(q) ? 0 : root.most * (1 - Math.max(0, up) / root.fadeMm) ** 1.3 * Math.min(1, edgeIn(q) / 5) * (up < 0 ? 1 + up / 8 : 1); };
    heavyGold.push(...scratched({
      box: { x0: shapeBox.x0, x1: shapeBox.x1, y0: shapeBox.y0, y1: shapeBox.y0 + 50 }, base: [{ lines: [...silver, ...shading, ...scratchSilver], width: widthOf('silver') }, { lines: [...tusks, ...contour, ...tongueGold, ...heavyGold], width: widthOf('gold') }], penMm: widthOf('gold'), tries: 40000, cap: Z.cap - 0.005, rng: rngG, asked,
      mark: q => ({ angle: Math.atan2(heightAt(rootTop, q.x + 2) - heightAt(rootTop, q.x - 2), 4) + (rngG() - 0.5) * 0.35 + (rngG() < 0.12 ? 1.2 : 0), length: 2.5 + 5 * rngG(), runs: line => keepAlong(line, p => asked(p) > 0.01, 0.25).filter(run => pathLength(run) >= GEL_RUN) }),
    }));
  }
  const f = frame(inset, 0.9 / sheet.k);
  const black: Part[] = [
    { id: 'goblin', pen: 'silver', paths: silver },
    { id: 'shade', pen: 'silver', paths: shading },
    { id: 'scratch', pen: 'silver', paths: scratchSilver },
    { id: 'papillae', pen: 'silver', paths: papillae },
    { id: 'tusks', pen: 'gold', paths: tusks },
    { id: 'edges', pen: 'gold', paths: edges },
    { id: 'crown', pen: 'gold', paths: crown },
    { id: 'contour', pen: 'gold', paths: contour },
    { id: 'contour-over', pen: 'gold', paths: heavyGold },
    { id: 'facets', pen: 'gold', paths: placedGoldKept },
    { id: 'tongue', pen: 'gold', paths: tongueGold },
    { id: 'frame-silver', pen: 'silver', paths: f.silver },
    { id: 'frame-gold', pen: 'gold', paths: f.gold },
  ];

  // ── The gold sheet: the tongue through its window (or, drawn on the black, through its opening); under the black, the skeleton ──
  const lobe = smokeLines(partOf(whole, (x, y) => y > crease(x) - 8, (x, y) => 1 - shade * (1 - Math.min(1, Math.max(0, (y - hem(x)) / 10)))), formOf(P.tongue, 'dark', false, true), flowOf(P.tongue.flowShare), undefined, LIMIT, rngOf('tongue-floor'));
  const hemLines: Point[][] = [];
  for (const line of isoLines(fall.mesh, fall.insideAt, 1, 0, [0.35, 0.35 + apartMm + 0.1])) for (const run of keepAlong(line.points.map(sp => ({ x: sp.p[0], y: sp.p[1] })), q => insideRing(tongueWindow, q) && !tongueWindow.some((a, i) => segDist(q, a, tongueWindow[(i + 1) % tongueWindow.length]) < 2.2), 0.3)) if (pathLength(run) >= 3) hemLines.push(run);
  const floorPart = lobe.strokes.flatMap(s => keepAlong(s.line, q => fall.inside(q) < -0.7, 0.3)).filter(line => pathLength(line) >= MICRON_RUN);
  let tongue = [...fall.strokes.map(s => s.line), ...floorPart], tongueEdges: Point[][] = hemLines, tongueShade: Point[][] = [], tongueForm: Point[][] = [], tongueShadeLate: Point[][] = [];
  // Where the portal's art is (the window and its bleed), and what its swirl turns round.
  /** The steps' creases gone over, the passes after the first. */
  const swell: Point[][] = [];
  let portalArt: ((q: Point) => boolean) | undefined, portalEye: Point | undefined, portalSeen: Seen | undefined, portalSpine: Spine = { rings: [], marks: [] };
  if (P.tongue.content === 'portal') {
    // The fall is an opening onto somewhere else. The tongue is kept as a rim round it (its hoops, and a line where they
    // stop); inside, a tunnel runs away to a vanishing point, and in front of that stands another being, looking out.
    const body = shaped ?? fall;
    const rim = P.portal.rim, cols = (shapedPlace ?? body).mesh.pos, box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (let v = 0; v < cols.length; v += 3) { box.x0 = Math.min(box.x0, cols[v]); box.x1 = Math.max(box.x1, cols[v]); box.y0 = Math.min(box.y0, cols[v + 1]); box.y1 = Math.max(box.y1, cols[v + 1]); }
    // The fall's own width: its middle rows (the heel at the floor is wider).
    const mid = (box.y0 + box.y1) / 2; let fx0 = Infinity, fx1 = -Infinity;
    for (let v = 0; v < cols.length; v += 3) if (Math.abs(cols[v + 1] - mid) < 20) { fx0 = Math.min(fx0, cols[v]); fx1 = Math.max(fx1, cols[v]); }
    let vp = { x: fx0 + (fx1 - fx0) * P.portal.vanish[0], y: box.y0 + (box.y1 - box.y0) * P.portal.vanish[1] };
    // (With the tongue drawn on the black, the opening is a window: what shows through it runs on under its edge by the bleed.)
    // (Nor under a tooth, past the bleed: the teeth are paper in front of it.)
    const opening = (q: Point) => body.inside(q) > (drawnTongue ? rim - BLEED : rim + 0.9) && !(mouth && mouth.inTeeth(q) > BLEED);
    // The figure: Close's skeleton, brought onto this sheet. A point p of its sheet goes to at + scale * turn(p - focus).
    const C = P.portal.source === 'frontal-skull' ? { scale: P.portal.scale, rotate: 0, flip: false, focus: [0, 0] as [number, number], at: P.portal.at }
      : P.portal.source === 'howl' ? { scale: P.portal.howl.scale * (fx1 - fx0 - 2 * rim) / P.portal.howl.across, rotate: 0, flip: false, focus: P.portal.howl.focus, at: P.portal.howl.at }
      : P.portal.source === 'codex-skull' ? { scale: P.portal.codex.scale * (fx1 - fx0 - 2 * rim) / P.portal.codex.across, rotate: 0, flip: false, focus: P.portal.codex.focus, at: P.portal.codex.at }
      : P.portal.close;
    const k = C.scale, turn = C.rotate * Math.PI / 180, cs = Math.cos(turn), sn = Math.sin(turn), mirror = C.flip ? -1 : 1;
    const to = { x: fx0 + (fx1 - fx0) * C.at[0], y: box.y0 + (box.y1 - box.y0) * C.at[1] }, [focusX, focusY] = C.focus;
    const onto = (q: Point): Point => { const dx = (q.x - focusX) * mirror, dy = q.y - focusY; return { x: to.x + k * (dx * cs - dy * sn), y: to.y + k * (dx * sn + dy * cs) }; };
    /** The same, and where the tongue comes down the steps, bent over them (the whole way in the opening, none at its edge). */
    const bent = (q: Point): Point => { const p = onto(q); return steps ? steps.moved(p, Math.min(1, Math.max(0, (body.inside(p) - rim + 4) / 8))) : p; };
    const back = (q: Point): Point => { const dx = (q.x - to.x) / k, dy = (q.y - to.y) / k; return { x: focusX + mirror * (dx * cs + dy * sn), y: focusY - dx * sn + dy * cs }; };
    if (P.portal.source === 'howl' && P.portal.howl.vanishAtMouth) vp = onto({ x: P.portal.howl.mouth[0], y: P.portal.howl.mouth[1] });
    portalArt = q => body.inside(q) > rim - BLEED; portalEye = vp;
    const gap = Math.max(P.portal.minGap, MICRON_GAP), figureInk = new Clearance(1.6, 0.4), figure: Point[][] = [];
    let onFigure = (_q: Point) => false;
    /** The figure itself, without its ghost (the mouth's shadow lies over the ghost, not the figure). */
    let onFigureItself = (q: Point) => onFigure(q);
    /** The figure's ghost copy alone; and the skull's middle and reach on this sheet (the tongue's hoops bow round it). */
    let inDark = (_q: Point) => false;
    let onGhost = (_q: Point) => false, skullDisc: { x: number; y: number; r: number } | undefined;
    /** On the skull's bone, clear of its outline, teeth, sockets, spine and their halo (where shading may lie over it). */
    let onSkullPlate = (_q: Point) => false;
    /** The part of the figure that gives way to nothing: kept first when the sheet's lines are thinned. */
    const figureFirst: Point[][] = [];
    if (P.portal.source === 'frontal-skull') {
      // A skull made for this opening, facing out: small, so the tunnel shows all round it and it stands far inside.
      const across = k * (fx1 - fx0 - 2 * rim), clay = frontalSkull(to.x, to.y, across), f = P.portal.figure, cells = atob(clay.data), drawn = skullMarks(to.x, to.y, across, Math.max(f.pitchMm, gap));
      const salted: SketchContext = { ...ctx, random: id => ctx.random(`relief:${P.seed}:portal:${id}`) };
      for (const d of reliefLines(salted, clay, { plateMm: f.plateMm, pitchMm: Math.max(f.pitchMm, gap), cross: f.cross, contours: f.contours, bare: f.bare, bend: f.bend, swing: 1 })) {
        // Not its seams (a groove's two lines fuse), nor the crumbs of hatching that pile up along them; and not in the
        // sockets and nose, which are drawn outright.
        if (d.rank !== 0.8) for (const run of keepAlong(d.line, q => !drawn.cavity(q), 0.3)) if (pathLength(run) >= 1.8) figure.push(run);
      }
      figure.push(...drawn.marks);
      // Its outline, so it stands clear of the tunnel.
      const on = (x: number, y: number) => { const i = Math.floor((x - clay.x0) / clay.cell), j = Math.floor((y - clay.y0) / clay.cell); return i >= 0 && j >= 0 && i < clay.w && j < clay.h && cells.charCodeAt(j * clay.w + i) > 0; };
      onFigure = q => on(q.x, q.y) || on(q.x - 1.2, q.y) || on(q.x + 1.2, q.y) || on(q.x, q.y - 1.2) || on(q.x, q.y + 1.2);
      // Its outline: the edge of the map, walked cell by cell along each row and column and joined where they meet.
      const outline: Point[][] = [], N = 120;
      for (const [ox, oy, a, b] of [[to.x, to.y - 0.25 * across / 2, across / 2, 1.05 * across / 2], [to.x, to.y + 0.72 * across / 2, 0.66 * across / 2, 0.78 * across / 2]]) {
        const ring: Point[] = [];
        for (let i = 0; i <= N; i++) { const t = i / N * 2 * Math.PI; ring.push({ x: ox + a * Math.cos(t), y: oy + b * Math.sin(t) }); }
        // Each ellipse's arc that is not inside the other.
        const other = (q: Point) => (ox === to.x && oy < to.y ? ((q.x - to.x) / (0.66 * across / 2)) ** 2 + ((q.y - to.y - 0.72 * across / 2) / (0.78 * across / 2)) ** 2 : ((q.x - to.x) / (across / 2)) ** 2 + ((q.y - to.y + 0.25 * across / 2) / (1.05 * across / 2)) ** 2) < 1;
        outline.push(...keepAlong(ring, q => !other(q), 0.3));
      }
      figure.push(...outline.filter(line => pathLength(line) >= 2));
    } else if (P.portal.source === 'howl') {
      // A skeleton in three-quarter view from below, its skull howling. Drawn as Close's skeleton is, and plainly enough
      // to read at a glance: its outline; its shadows (sockets, temple, the open mouth, the gaps between vertebrae) as
      // outlined shapes filled with hatching; each tooth its own shape, the mouth's dark between them; the skull's bone
      // in `reliefLines`' plates, each with its own lines bending over the form and gathering in the dark. The neck,
      // spine, collarbone and ribs are drawn simply. Then it is taken apart: slices, rings, and a second copy behind.
      const H = P.portal.howl, T = H.plates, W = P.portal.swirl, clarity = P.portal.clarity, rng = rngOf('portal-howl');
      const lineAt = (x: number) => { const c = H.crop; if (!c.length) return Infinity; let i = 0; while (i + 2 < c.length && x > c[i + 1][0]) i++; const [x0, y0] = c[i], [x1, y1] = c[Math.min(i + 1, c.length - 1)]; return x1 === x0 ? y0 : y0 + (y1 - y0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0))); };
      const all = json<ReliefMap>('traces', 'portal-howl.json'), raw = partOf(all, (x, y) => y < lineAt(x));
      const here: ReliefMap = { ...raw, cell: raw.cell * k, x0: to.x + (raw.x0 - focusX) * k, y0: to.y + (raw.y0 - focusY) * k };
      const form = smokeLines(here, { ...formOf(P.tongue, 'dark', false), contours: 0, cross: 0, bare: 1, plateMm: 400, soften: 1, face: undefined, edgeMm: H.edgeMm }, flowOf(0), undefined, LIMIT, rngOf('portal-form'), 0.4);
      const teeth = pts(howlTeeth(H.teeth, H.mouth, rngOf('portal-teeth'))).map(ring => ring.map(onto)), teethBox = teeth.length ? boxOf(teeth.flat()) : { x0: 0, x1: -1, y0: 0, y1: -1 };
      const inTooth = (q: Point) => q.x > teethBox.x0 && q.x < teethBox.x1 && q.y > teethBox.y0 && q.y < teethBox.y1 && teeth.some(ring => insideRing(ring, q));
      const toothInk = new Clearance(0.9, 0.3);
      for (const ring of teeth) toothInk.add(ring);
      const deep = (q: Point) => form.inside(q) > 0.7 && form.soft(q) < H.dark && !inTooth(q);
      const silhouette = levelPaths(form, form.insideAt, 0.45, 6), shadows = levelPaths(form, form.softAt, H.dark, 4, q => form.inside(q) > 1.2).flatMap(line => keepAlong(line, q => !inTooth(q) && !toothInk.near(q), 0.25)).filter(line => pathLength(line) >= 2);
      // The rest of the skeleton, clean shapes behind the skull: the spine (each vertebra, and the strokes of dark
      // between neighbours), then the ribs and collarbone, each giving way to what is already there.
      const spine = howlSpine(H.spine, H.mouth, rngOf('portal-spine')), solid: { ring: Point[]; box: Rect }[] = [], shapes: Point[][] = [];
      const inShape = (q: Point) => solid.some(s => q.x > s.box.x0 && q.x < s.box.x1 && q.y > s.box.y0 && q.y < s.box.y1 && insideRing(s.ring, q));
      // (The bars, the collarbone among them, are not sliced, and are shaded along their undersides.)
      const bars = pts(howlBars(H.ribs)).map(line => densify([...line, line[0]], 1.5 / k).slice(0, -1).map(bent)), barSet = bars.map(ring => ({ ring, box: boxOf(ring) })), barShapes: Point[][] = [];
      const inBar = (q: Point) => barSet.some(s => q.x > s.box.x0 && q.x < s.box.x1 && q.y > s.box.y0 && q.y < s.box.y1 && insideRing(s.ring, q));
      for (const ring of [...pts(spine.shapes).map(line => line.map(bent)), ...bars]) {
        if (bars.includes(ring)) {
          const b = boxOf(ring), far = Math.hypot(b.x1 - b.x0, b.y1 - b.y0), lean = 1.15, cl = Math.cos(lean), sl = Math.sin(lean), depth = 0.45 * H.ribs[bars.indexOf(ring)].width * k;
          for (let v = -far; v <= far; v += Math.max(1.45, apartMm + 0.05)) {
            const ox = (b.x0 + b.x1) / 2 - sl * v, oy = (b.y0 + b.y1) / 2 + cl * v;
            for (const run of keepAlong([{ x: ox - far * cl, y: oy - far * sl }, { x: ox + far * cl, y: oy + far * sl }], q => insideRing(ring, q) && insideRing(ring, { x: q.x, y: q.y + 0.5 }) && !insideRing(ring, { x: q.x, y: q.y + depth }) && !inShape(q), 0.2)) if (pathLength(run) >= 1) barShapes.push(run);
          }
        }
        (bars.includes(ring) ? barShapes : shapes).push(...keepAlong(ring, q => form.inside(q) < -0.9 && !inShape(q), 0.3).filter(run => pathLength(run) >= 1.5));
        solid.push({ ring, box: boxOf(ring) });
      }
      const joints = pts(spine.gaps).map(line => line.map(bent)).flatMap(line => keepAlong(line, q => form.inside(q) < -0.9, 0.3));
      portalSpine = { rings: pts(spine.shapes).map(line => line.map(bent)), marks: joints };
      const marks: Point[][] = [...silhouette.flatMap(line => inStrokes(line, 8 + 70 * clarity, 1.2 + 6 * (1 - clarity), rng)), ...teeth, ...shadows];
      // Each shadow filled: rows leaning, a little inside its edge, and not across a tooth.
      const shade = Math.max(H.shadePitch, gap), lean = 0.5, c = Math.cos(lean), sn2 = Math.sin(lean), reach = H.across * k * 2.2;
      let flip = false;
      for (let v = -reach; v <= reach; v += shade) {
        const row: Point[] = [{ x: to.x - reach * c - v * sn2, y: to.y - reach * sn2 + v * c }, { x: to.x + reach * c - v * sn2, y: to.y + reach * sn2 + v * c }];
        for (const run of keepAlong(row, q => deep(q) && form.soft(q) < H.dark - 0.04 && !toothInk.near(q), 0.25)) if (pathLength(run) >= MICRON_RUN) { marks.push(flip ? [...run].reverse() : run); flip = !flip; }
      }
      const lined = new Clearance(0.9 / sheet.k, 0.3);
      for (const line of marks) lined.add(line);
      const bone = (q: Point) => form.inside(q) > 0.9 && form.soft(q) < (P.escape?.on ? P.escape.window.bareAbove : 2) && !deep(q) && !inTooth(q) && !lined.near(q);
      const salted: SketchContext = { ...ctx, random: id => ctx.random(`relief:${P.seed}:portal:${id}`) };
      const whole = [...marks];
      for (const d of reliefLines(salted, spreadTones(raw, T.toneSpread, H.dark, T.light), { plateMm: T.plateMm / k, pitchMm: Math.max(T.pitchMm, gap) / k, cross: T.cross, contours: T.contours, bare: T.bare, bend: T.bend / k, swing: 1 })) {
        if (d.rank === 0.8) continue;
        for (const run of keepAlong(d.line.map(onto), bone, 0.25)) if (pathLength(run) >= T.minRun) whole.push(run);
      }
      // (The skull's lines are turned in rings; the shapes of the skeleton, after them in the list, are not.)
      const turnedLines = whole.length;
      whole.push(...shapes, ...joints);
      const unsliced = whole.length;
      whole.push(...barShapes);

      // Taken apart. First the slices, straight through it: what is in each is turned a little and slid along it.
      const turned = (q: Point, about: Point, a: number, by = 1): Point => { const ca = Math.cos(a), sa = Math.sin(a), dx = (q.x - about.x) * by, dy = (q.y - about.y) * by; return { x: about.x + dx * ca - dy * sa, y: about.y + dx * sa + dy * ca }; };
      const slices = W.slices.map(sl => { const a = sl.deg * Math.PI / 180, mid = onto({ x: focusX, y: sl.at }); return { mid, ux: Math.cos(a), uy: Math.sin(a), half: sl.thick / 2, shift: sl.shift, turn: sl.turn * Math.PI / 180 }; });
      const sliceOf = (q: Point) => slices.findIndex(sl => Math.abs(-(q.x - sl.mid.x) * sl.uy + (q.y - sl.mid.y) * sl.ux) < sl.half);
      const slid = (q: Point, n: number): Point => { const sl = slices[n], p = turned(q, sl.mid, sl.turn); return { x: p.x + sl.ux * sl.shift, y: p.y + sl.uy * sl.shift }; };
      const unslid = (q: Point, n: number): Point => { const sl = slices[n]; return turned({ x: q.x - sl.ux * sl.shift, y: q.y - sl.uy * sl.shift }, sl.mid, -sl.turn); };
      // Then the rings round the vanishing point (the mouth): the mouth stays; each ring outside it is turned a little
      // more than the one inside. A ring turns onto itself, so nothing overlaps; the lines step from ring to ring.
      const turn = W.twistDeg * Math.PI / 180, ringOf = (q: Point) => { const r = Math.hypot(q.x - vp.x, q.y - vp.y); return r < W.hold ? 0 : Math.min(Math.max(0, Math.round(W.bands)), 1 + Math.floor((r - W.hold) / Math.max(1, W.widthMm))); };
      for (const [index, line] of whole.entries()) {
        let piece: Point[] = [], at = '';
        // (The outline, the teeth and the shadows are kept before anything else on the sheet.)
        const flush = () => { if (piece.length >= 2) (index < marks.length || index >= turnedLines ? figureFirst : figure).push(piece); piece = []; };
        for (const q of densify(line, 0.5)) {
          const n = index >= unsliced ? -1 : sliceOf(q), p = n < 0 ? q : slid(q, n), ring = index < turnedLines ? ringOf(p) : 0, key = `${n}:${ring}`;
          if (key !== at) { flush(); at = key; }
          piece.push(turned(p, vp, ring * turn));
        }
        flush();
      }
      // (What gives way to the figure does so by an even halo, `haloMm`, round the skull and round each bone alike.)
      const margin = Math.max(apartMm + 0.3, H.haloMm ?? 0), boneHalo = new Clearance(margin, 0.3);
      const barHalo = new Clearance(margin, 0.3);
      for (const ring of bars) barHalo.add(ring);
      for (const s_ of solid) boneHalo.add(s_.ring);
      const nearBone = (q: Point) => inShape(q) || boneHalo.near(q);
      const main = (q: Point) => {
        if (inBar(q) || barHalo.near(q)) return true;
        const p = turned(q, vp, -ringOf(q) * turn);
        if (slices.some((_, n) => { const from = unslid(p, n), raw_ = unslid(q, n); return (sliceOf(from) === n && form.inside(from) > -margin) || (sliceOf(raw_) === n && nearBone(raw_)); })) return true;
        return (sliceOf(p) < 0 && form.inside(p) > -margin) || (sliceOf(q) < 0 && nearBone(q));
      };
      { const all = silhouette.flat(); if (all.length) { const b = boxOf(all); skullDisc = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, r: Math.max(b.x1 - b.x0, b.y1 - b.y0) / 2 }; } }
      // (Near the tongue's edges its hoops win over the ghost; the ghost keeps to the middle, round the skull.)
      const edgeBand = drawnTongue && TP.texture?.on ? TP.texture.bandMm * 0.7 : 0, nearEdge = (q: Point) => edgeBand > 0 && body.inside(q) - rim < edgeBand;
      onFigure = main;
      inDark = q => { const p = turned(q, vp, -ringOf(q) * turn); return sliceOf(p) < 0 && deep(p) && !toothInk.near(p); };
      onFigureItself = main;
      // The ghost: its outlines a second time, turned, behind it; shaded where it shows past the figure.
      if (W.ghost.on) {
        const G = W.ghost, a = G.deg * Math.PI / 180, behind = (q: Point) => form.inside(turned(q, vp, -a, 1 / G.scale));
        // (The skull alone: the rest would only crowd the opening.)
        for (const line of [...silhouette, ...shadows]) for (const run of keepAlong(densify(line, 0.5).map(q => turned(q, vp, a, G.scale)), q => !main(q) && !nearEdge(q), 0.3)) if (pathLength(run) >= 2) figure.push(run);
        if (G.hatchMm > 0) {
          const pitch = Math.max(G.hatchMm, gap), lean2 = -0.7, c2 = Math.cos(lean2), s2 = Math.sin(lean2);
          for (let v = -reach; v <= reach; v += pitch) {
            const row: Point[] = [{ x: vp.x - reach * c2 - v * s2, y: vp.y - reach * s2 + v * c2 }, { x: vp.x + reach * c2 - v * s2, y: vp.y + reach * s2 + v * c2 }];
            for (const run of keepAlong(row, q => behind(q) > 1.2 && !main(q) && !nearEdge(q), 0.3)) if (pathLength(run) >= 2) figure.push(run);
          }
        }
        onFigure = q => main(q) || behind(q) > -margin;
        onGhost = q => !main(q) && behind(q) > -margin && !nearEdge(q);
      }
      {
        const drawnHalo = new Clearance(margin, 0.3);
        for (const line of marks) drawnHalo.add(line);
        onSkullPlate = q => { const p = turned(q, vp, -ringOf(q) * turn); return sliceOf(p) < 0 && form.inside(p) > margin && !deep(p) && !inTooth(p) && !toothInk.near(p) && !drawnHalo.near(p) && !nearBone(q); };
      }
    } else if (P.portal.source === 'codex-skull') {
      // A clay skull facing out. Its deliberate lines first (by `clarity`): the outline, and the deep shadows of the clay
      // itself (sockets, nose, the mouth's corners, under the cheekbones) as outlined shapes filled with hatching, and
      // the teeth. Then its bone, in plates. Then a little damage, kept off the face.
      const f = P.portal.texture, D = P.portal.damage, clarity = P.portal.clarity, rng = rngOf('portal-damage'), crop = P.portal.codex.cropBelow;
      // The skull alone: the neck and collarbones are cut off under the chin, along a line that rises with the jaw.
      const all = json<ReliefMap>('traces', 'portal-skull.json'), raw = crop > 0 ? partOf(all, (x, y) => y < crop - 0.02 * (x - focusX) ** 2) : all;
      // The teeth are drawn, not read from the clay: their patch is kept clear of everything else.
      const teeth = f.teeth ? clayTeeth(rngOf('portal-teeth')) : undefined, inTeeth = (q: Point) => { if (!teeth) return false; const c = back(q); return teeth.within(c.x, c.y); };
      // The same clay on this sheet (for the outline and the shadows' shapes): the map itself made smaller and set in place.
      const here: ReliefMap = { ...raw, cell: raw.cell * k, x0: to.x + (raw.x0 - focusX) * k, y0: to.y + (raw.y0 - focusY) * k };
      const form = smokeLines(here, { ...formOf(P.tongue, 'dark', false), contours: 0, cross: 0, bare: 1, plateMm: 400, soften: 1, face: undefined }, flowOf(0), undefined, LIMIT, rngOf('portal-form'), 0.4);
      const W = P.portal.codex.across * k, deep = (q: Point) => form.inside(q) > 0.7 && form.soft(q) < P.portal.dark && !inTeeth(q);
      const marks: Point[][] = [];
      if (clarity > 0) {
        for (const line of levelPaths(form, form.insideAt, 0.45, 6)) marks.push(...inStrokes(line, 8 + 70 * clarity, 1.2 + 6 * (1 - clarity), rng));
        marks.push(...levelPaths(form, form.softAt, P.portal.dark, 5, q => form.inside(q) > 1.2 && !inTeeth(q)));
        // Each shadow filled: rows a pen's gap apart, leaning, a little inside its edge.
        const pitch = Math.max(P.portal.shadePitch, gap), lean = 0.5, c = Math.cos(lean), sn2 = Math.sin(lean), reach = W * 1.3;
        let flip = false;
        for (let v = -reach; v <= reach; v += pitch) {
          const row: Point[] = [{ x: to.x - reach * c - v * sn2, y: to.y - reach * sn2 + v * c }, { x: to.x + reach * c - v * sn2, y: to.y + reach * sn2 + v * c }];
          for (const run of keepAlong(row, q => deep(q) && form.soft(q) < P.portal.dark - 0.04, 0.25)) if (pathLength(run) >= MICRON_RUN) { marks.push(flip ? [...run].reverse() : run); flip = !flip; }
        }
      }
      if (teeth) marks.push(...teeth.lines.map(line => line.map(([x, y]) => onto({ x, y }))));
      // The plates keep out of the shadows that are drawn outright, and off the outline.
      const lined = new Clearance(0.9 / sheet.k, 0.3);
      for (const line of marks) lined.add(line);
      const clean: Point[][] = [];
      const bone = (q: Point) => !inTeeth(q) && !(clarity > 0 && (deep(q) || lined.near(q)));
      // The bone, drawn as the gremlin and the tongue are (`smokeLines`, with no smoke and no warp): small plates, most
      // carrying elevation lines that nest inside the outline and bend over the brow, the cheekbones and the dome, the
      // rest hatched straight or across, every one thinned by the clay's tone. The tones are spread over the bone alone
      // (the shadows drawn outright left out), so the bone itself runs from shadow to light.
      const boneClay = spreadTones(here, f.toneSpread, clarity > 0 ? P.portal.dark : 0, f.light), pitch = Math.max(f.pitchMm, gap);
      const drawnBone = smokeLines(boneClay, {
        plateMm: f.plateMm, pitchMm: pitch, contours: f.contours, cross: f.cross, bare: f.bare, bend: f.bend, soften: f.soften, swing: 1, contourMm: f.contourMm,
        rhythm: 0.3, rhythmEvery: 5, gather: 'dark', toneSpread: 0, fill: f.fill, minGap: gap, minRun: f.minRun, strokeMm: 0, gapMm: 0, hug: f.hug, lean: [0, 0],
      }, flowOf(0), undefined, LIMIT, rngOf('portal-bone'), 0.4);
      for (const stroke of drawnBone.strokes) if (stroke.kind !== 'seam') for (const run of keepAlong(stroke.line, q => form.inside(q) > 0.9 && bone(q), 0.25)) if (pathLength(run) >= f.minRun) clean.push(run);
      const whole = [...marks, ...clean];
      // Damage: a few thin bands across a tilted line (where `sliceAt` puts them: the dome, outline and all, and the chin,
      // only the bone inside it, so the jaw's outline stays whole), slid a little along it, and a rectangle or two moved
      // or dropped; none of it across the face (sockets, nose and teeth stay whole and in register).
      const tilt = D.sliceDeg * Math.PI / 180, sx = Math.cos(tilt), sy = Math.sin(tilt);
      const F: Frame = { toFrame: q => ({ u: q.x * sx + q.y * sy, v: -q.x * sy + q.y * sx }), toPage: (u, v) => ({ x: u * sx - v * sy, y: u * sy + v * sx }) };
      const face = [{ x: to.x - 0.37 * W, y: to.y - 0.22 * W }, { x: to.x + 0.37 * W, y: to.y - 0.22 * W }, { x: to.x + 0.37 * W, y: to.y + 0.47 * W }, { x: to.x - 0.37 * W, y: to.y + 0.47 * W }].map(F.toFrame);
      const faceU = [Math.min(...face.map(c => c.u)), Math.max(...face.map(c => c.u))], faceV = [Math.min(...face.map(c => c.v)), Math.max(...face.map(c => c.v))];
      const span = [{ x: to.x - 0.6 * W, y: to.y - 0.7 * W }, { x: to.x + 0.6 * W, y: to.y - 0.7 * W }, { x: to.x + 0.6 * W, y: to.y + 1.1 * W }, { x: to.x - 0.6 * W, y: to.y + 1.1 * W }].map(F.toFrame);
      const u0 = Math.min(...span.map(c => c.u)), u1 = Math.max(...span.map(c => c.u)), v0 = Math.min(...span.map(c => c.v)), v1 = Math.max(...span.map(c => c.v));
      const cuts: { v0: number; v1: number; shift: number }[] = [];
      for (const a of D.sliceAt ?? []) {
        const h = D.sliceMin + (D.sliceMax - D.sliceMin) * rng(), v = F.toFrame(to).v + a * W - h / 2;
        cuts.push({ v0: v, v1: v + h, shift: (rng() < 0.5 ? -1 : 1) * D.shift * (0.7 + 0.3 * rng()) });
      }
      for (let tries = 0; !D.sliceAt && cuts.length < Math.round(D.slices) && tries < 200; tries++) {
        const h = D.sliceMin + (D.sliceMax - D.sliceMin) * rng(), v = v0 + rng() * (v1 - v0 - h);
        if ((v < faceV[1] && v + h > faceV[0]) || cuts.some(c => v < c.v1 + 2 && v + h > c.v0 - 2)) continue;
        cuts.push({ v0: v, v1: v + h, shift: (rng() < 0.5 ? -1 : 1) * D.shift * (0.5 + 0.5 * rng()) });
      }
      const cutOf = (v: number) => cuts.findIndex(c => v >= c.v0 && v < c.v1), RAIL = 0.3;
      const slid: Point[][] = [];
      // A band may have its edges drawn (`rails`), and may slide only the bone inside it (`inside`): then the outline, the
      // drawn shadows and the teeth stay whole and in register, and what slides stops short of them.
      const railed = (b: number) => (Array.isArray(D.rails) ? !!D.rails[b] : !!D.rails), within = (b: number) => !!D.inside?.[b];
      whole.forEach((line, index) => {
        const deliberate = index < marks.length;
        let piece: Point[] = [], at = -2;
        const flush = () => { if (piece.length >= 2) slid.push(piece); piece = []; };
        for (const q of densify(line, 0.5)) {
          const c = F.toFrame(q), found = cutOf(c.v), b = found >= 0 && within(found) && deliberate ? -1 : found;
          if (b !== at) { flush(); at = b; }
          // (With rails, what slid keeps a pen's gap off them.)
          if (b >= 0 && railed(b) && (c.v < cuts[b].v0 + RAIL + gap || c.v > cuts[b].v1 - RAIL - gap)) { flush(); continue; }
          const to_ = b < 0 ? q : F.toPage(c.u + cuts[b].shift, c.v);
          if (b >= 0 && within(b) && !(form.inside(to_) > 0.9 && bone(to_))) { flush(); continue; }
          piece.push(to_);
        }
        flush();
      });
      // The rails: a band's two edges, drawn as far as the band's own piece of the skull reaches where it slid to. They
      // overhang the outline on one side and stop short on the other, which is what makes the slice findable.
      for (const [b, c] of cuts.entries()) if (railed(b)) for (const v of [c.v0 + RAIL, c.v1 - RAIL]) {
        for (const run of keepAlong([F.toPage(u0, v), F.toPage(u1, v)], q => form.inside(F.toPage(F.toFrame(q).u - c.shift, v)) > 0.2, 0.25)) if (pathLength(run) >= 2) slid.push(run);
      }
      const blocks: Block[] = [];
      for (let tries = 0; blocks.length < Math.round(D.blocks) && tries < 200; tries++) {
        const w = 5 + 12 * rng(), h = 2.5 + 6 * rng(), u = u0 + rng() * (u1 - u0 - w), v = v0 + rng() * (v1 - v0 - h), r = rng();
        if (u < faceU[1] && u + w > faceU[0] && v < faceV[1] && v + h > faceV[0]) continue;
        blocks.push({ u0: u, u1: u + w, v0: v, v1: v + h, du: (rng() < 0.5 ? -1 : 1) * D.far * (0.4 + 0.6 * rng()), dv: 0, kind: r < 0.5 ? 'move' : r < 0.8 ? 'copy' : 'gone' });
      }
      // What a rectangle moved gives way to what stayed, so nothing is inked twice over.
      const stayed: Point[][] = [], moved: Point[][] = [], taken = new Clearance(gap * 0.92, 0.25);
      for (const source of slid) for (const piece of throughBlocks(source, blocks, F)) (source.some((a, i) => i > 0 && segDist(piece[0], source[i - 1], a) < 0.02) ? stayed : moved).push(piece);
      for (const line of stayed) taken.add(line);
      for (const line of moved) for (const run of keepAlong(line, q => !taken.near(q), 0.25)) if (pathLength(run) >= MICRON_RUN) { stayed.push(run); taken.add(run); }
      figure.push(...stayed);
      // The tunnel stops at the skull's outline (a slid band's where it slid to) and shows through a moved or dropped rectangle.
      const holes = blocks.filter(b => b.kind !== 'copy');
      onFigure = q => {
        const c = F.toFrame(q), b = cutOf(c.v);
        if (holes.some(h => c.u >= h.u0 && c.u <= h.u1 && c.v >= h.v0 && c.v <= h.v1)) return false;
        return form.inside(b < 0 || within(b) ? q : F.toPage(c.u - cuts[b].shift, c.v)) > -1.1;
      };
    } else if (P.portal.source === 'relief-hair') {
      // Drawn here as it is there, by `reliefLines`, with its measures divided by the scale so they come out right on this sheet.
      const clay = json<ReliefMap>(...KA, 'relief-hair.json'), f = P.portal.figure, cells = atob(clay.data);
      const salted: SketchContext = { ...ctx, random: id => ctx.random(`relief:${P.seed}:portal:${id}`) };
      for (const d of reliefLines(salted, clay, { plateMm: f.plateMm / k, pitchMm: Math.max(f.pitchMm, gap) / k, cross: f.cross, contours: f.contours, bare: f.bare, bend: f.bend / k, swing: 1 })) {
        // Not its seams (a groove's two lines fuse at this size), nor the crumbs of hatching that pile up along them.
        const line = d.line.map(onto);
        if (d.rank !== 0.8 && pathLength(line) >= 2.4) figure.push(line);
      }
      onFigure = q => { const p = back(q), i = Math.floor((p.x - clay.x0) / clay.cell), j = Math.floor((p.y - clay.y0) / clay.cell); return i >= 0 && j >= 0 && i < clay.w && j < clay.h && cells.charCodeAt(j * clay.w + i) > 0; };
    } else {
      // A traced drawing: its lines lie closer than the pen holds apart once it is made smaller, so the longest are kept
      // and the rest give way to them.
      const drawing = pts(json<{ black: Lines }>(...KA, `hidden-${P.portal.source}.json`).black).map(line => line.map(onto)).filter(line => line.some(opening));
      const taken = new Clearance(gap, 0.25);
      for (const line of drawing.sort((a, b) => pathLength(b) - pathLength(a))) for (const run of keepAlong(line, q => opening(q) && !taken.near(q), 0.25)) if (pathLength(run) >= MICRON_RUN) { figure.push(run); taken.add(run); }
      for (const line of figure) figureInk.add(line);
      onFigure = q => figureInk.near(q);
    }
    // What the teeth and lips cast on the tongue: rows in a band under the window's top edge (the teeth's tips
    // included) and a band under the lower lip where the tongue folds over it, inside which the tongue's own texture
    // and the tunnel give way; and a crease down its middle from the top of the dome.
    const shadow: Point[][] = [];
    let inBand = (_q: Point) => false;
    if (mouth && M && opening_) {
      const S = M.shadow, col = 0.5, tops = new Map<number, number>(), noise = noiseOf(rngOf('mouth-shadow')), rngS = rngOf('mouth-shadow-strokes'), bleed = BLEED;
      for (const q of densify([...opening_, opening_[0]], 0.25)) if (q.y < shapeBox.y0 + 70) { const k = Math.round(q.x / col); tops.set(k, Math.min(tops.get(k) ?? Infinity, q.y)); }
      const topAt = (x: number) => tops.get(Math.round(x / col)) ?? Infinity, lipAt = (x: number) => heightAt(mouth.lowerLip, x);
      /** How far below each band's edge a point is (mm), and how deep the band is there. */
      const crease = Math.max(0, S.lipCreaseMm ?? 0);
      const bands = [{ under: topAt, depth: S.bandMm, angle: S.angle }, { under: (x: number) => lipAt(x) + (crease > 0 ? crease + apartMm + 0.1 : 0), depth: S.lipBandMm, angle: S.lipAngle }].filter(b => b.depth > 0);
      inBand = q => bands.some(b => { const d = q.y - b.under(q.x); return d > -bleed && d < b.depth; });
      const x0 = shapeBox.x0, x1 = shapeBox.x1;
      bands.forEach((b, n) => {
        const a = b.angle * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a), pitch = Math.max(S.pitchMm, apartMm + 0.1);
        const ys = Array.from({ length: 141 }, (_, i) => b.under(x0 + (x1 - x0) * i / 140)).filter(Number.isFinite), y0 = Math.min(...ys) - bleed, y1 = Math.max(...ys) + b.depth + 2;
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, reach = Math.hypot(x1 - x0, y1 - y0) / 2;
        let k = 0;
        for (let v = -reach; v <= reach; v += pitch, k++) {
          const ox = cx - uy * v, oy = cy + ux * v, row = densify([{ x: ox - ux * reach, y: oy - uy * reach }, { x: ox + ux * reach, y: oy + uy * reach }], 0.4), salt = 50 * n + k * 0.37;
          for (const run of keepAlong(row, q => { const d = q.y - b.under(q.x); return opening(q) && !onFigureItself(q) && d > -bleed && d < b.depth * (0.8 + 0.4 * noise(salt, q.x / 14)); }, 0.3))
            for (const piece of inStrokes(run, 9, 1.1, rngS)) if (pathLength(piece) >= MICRON_RUN) shadow.push(piece);
        }
      });
      // The crease: from under the top of the dome, down past where the tongue comes over the lip, drifting a little.
      const G = S.groove, g0 = topAt(G.x), steps = Math.ceil(G.lengthMm / 0.5);
      const groove = Array.from({ length: steps + 1 }, (_, i) => { const t = i / steps; return { x: G.x + G.drift * t * t + 0.6 * Math.sin(Math.PI * t), y: g0 - 1 + t * G.lengthMm }; });
      const clipped = (line: Point[]) => keepAlong(line, q => opening(q) && !onFigureItself(q), 0.3).filter(run => pathLength(run) >= MICRON_RUN);
      // The fold over the lower lip: a soft crease across the tongue just under the lip, bowed as the lip is.
      if (crease > 0) shadow.push(...clipped(densify(mouth.lowerLip, 0.5).map(q => ({ x: q.x, y: q.y + crease }))));
      shadow.push(...clipped(groove), ...clipped(beside(groove.slice(0, Math.ceil(groove.length * 0.85)), -Math.max(G.apartMm, apartMm + 0.15))));
    }
    // The tongue's own form, round the opening's edge and at the fold, before the tunnel, which gives way to it.
    // The light on the tongue: where it turns under, in a second direction of its own texture; and its shadow flank,
    // by its own hoops closing up (below); over the tunnel and the ghost (and, with `flank.over` bone, the skull's bone
    // plates, lighter), never over the bones' outlines or their halo.
    const L = P.tongue.light;
    let flankDark: ((q: Point) => number) | undefined;
    if (drawnTongue && shaped && L?.on) {
      const lightZones = shadesOf({ on: true, amount: 1, zones: L.zones.map(z => ({ ...z, approach: 'hatch' as const })) }, MID, () => 1, SHADE_PITCH, () => true, shapeBox);
      const zoneDark = (q: Point) => { let d = 0; for (const z of lightZones) d = Math.max(d, z.strength(q)); return d; };
      const lit = tongueLight(shaped.mesh, shaped.inside, rim, shape_, steps ? [] : TP.texture?.hem ?? [], L, zoneDark, q => opening(q) && !onFigureItself(q) && !(steps && steps.tone(q) < 0.3), rngOf('tongue-light'), MICRON_RUN, apartMm, TP.texture?.strokeMm ?? 12, TP.texture?.gapMm ?? 1.3);
      tongueShade = lit.lines; flankDark = lit.flank;
    }
    const F = L?.flank, band = flankDark && F ? {
      dark: flankDark, pitchMm: Math.max(F.pitchMm, apartMm + 0.1), apartMm, plateShare: F.boneShare,
      classify: (q: Point) => (!opening(q) || inBand(q) ? 0 : !onFigureItself(q) ? 1 : F.over === 'bone' && onSkullPlate(q) ? 2 : 0),
    } : undefined;
    const form_ = drawnTongue && shaped && TP.texture?.on
      ? tongueTexture(shaped.mesh, shaped.insideAt, shaped.inside, rim, { ...TP.texture, apartMm: Math.max(TP.texture.apartMm, apartMm) }, q => opening(q) && !onFigureItself(q) && !onGhost(q), rngOf('tongue-texture'), MICRON_RUN, skullDisc, band, steps)
      : undefined, formLines = (form_?.lines ?? []).flatMap(line => keepAlong(line, q => !inBand(q), 0.3)).filter(line => pathLength(line) >= MICRON_RUN), under = TP.texture?.tunnelUnder ?? 1;
    const tunnel = tunnelLines(body.mesh, vp, { ...P.portal.tunnel, radius: (fx1 - fx0) / 2 - rim, minGap: Math.max(P.tongue.minGap, MICRON_GAP), minRun: MICRON_RUN }, q => opening(q) && !onFigure(q) && !(form_ && form_.strength(q) >= under) && !inBand(q) && !(steps && q.y > steps.crease(0, q.x) - 16), rngOf('portal-tunnel'));
    const rimLines: Point[][] = [];
    for (const line of isoLines(fall.mesh, fall.insideAt, 1, 0, [rim])) rimLines.push(line.points.map(sp => ({ x: sp.p[0], y: sp.p[1] })));
    const within_ = (line: Point[], keep: (q: Point) => boolean) => keepAlong(line, keep, 0.3).filter(run => pathLength(run) >= MICRON_RUN);
    tongue = [...(drawnTongue ? [] : [...fall.strokes.flatMap(s => within_(s.line, q => fall.inside(q) < rim - 0.9)), ...floorPart]), ...tunnel, ...figure.flatMap(line => within_(line, opening))];
    // (Where it meets each tread, a crease, drawn thick in the middle.)
    const creases: Point[][] = [];
    if (steps && TP.steps) TP.steps.steps.forEach((s, i) => {
      // (Gone over more the further it is round into the shadow, away from the light.)
      for (let n = 0; n < TP.steps!.lines; n++) {
        // (Each pass a little under the last, so the crease swells toward the shadow.)
        const line: Point[] = [], from = s.cx - 1.2 * s.half + 1.7 * s.half * n / TP.steps!.lines;
        for (let x = from; x <= s.cx + 1.2 * s.half; x += 0.5) line.push({ x, y: steps.crease(i, x) + 0.4 * n * Math.min(1, (x - from) / 16) });
        (n ? swell : creases).push(...within_(line, q => opening(q) && !onFigureItself(q)));
      }
    });
    // The shadow it gathers there: strokes up from each crease the way the tongue falls, ragged at their ends, and shorter ones under it.
    if (steps && TP.steps) {
      const fringe: Point[][] = [], rngF = rngOf('step-shadow'), ragged = noiseOf(rngOf('step-ragged'));
      TP.steps.steps.forEach((s, i) => {
        for (let x = s.cx - 1.2 * s.half; x <= s.cx + 1.2 * s.half; x += TP.steps!.fringeMm) for (const sign of [-1]) {
          const x0 = x, len = TP.steps!.gatherMm * Math.min(1.15, Math.max(0.15, 0.65 + 0.75 * ragged(x0 / 9 + 40 * i, 5)) * (0.8 + 0.4 * rngF())) * (0.85 + 0.35 * (x0 - s.cx) / s.half);
          const line: Point[] = [];
          for (let q: Point = { x: x0, y: steps.crease(i, x0) + sign * 0.5 }, d = 0; d <= len; d += 0.4) { line.push(q); const a = steps.down(q); q = { x: q.x + sign * Math.cos(a) * 0.4, y: q.y + sign * Math.sin(a) * 0.4 }; }
          fringe.push(...within_(line, q => opening(q) && !onFigureItself(q)));
        }
      });
      shadow.unshift(...fringe);
    }
    tongueEdges = [...(drawnTongue ? [] : [...rimLines, ...hemLines]), ...figureFirst.flatMap(line => within_(line, opening)), ...creases];
    tongueForm = formLines;
    // (The scratching's share of the window: the shadows of the bone, and the tunnel, out to the edge; the foot stays lighter.)
    if (P.escape?.on) {
      const N = P.escape.window, lit = (q: Point) => N.footShare + (1 - N.footShare) * Math.min(1, Math.max(0, (N.foot - q.y) / 22));
      const deepest = root ? (q: Point) => Math.max(0, 1 - Math.max(0, rootAt(q)) / root.inkMm) : () => 0;
      portalSeen = {
        lines: [...figureFirst, ...creases], in: opening, shadow: q => inDark(q),
        asked: q => (inDark(q) ? N.shadow : onFigureItself(q) ? 0 : inBand(q) ? N.tunnel * N.band : N.tunnel * Math.max(deepest(q), steps ? steps.tone(q) : lit(q))),
        way: steps ? q => (q.y > steps.crease(0, q.x) - 14 ? steps.down(q) : undefined) : undefined,
      };
    }
    // (The cast shadows join the light's lines, first of them: both are the tongue's shading, which the ink limit may thin.)
    tongueShade = [...shadow, ...(form_?.band.free ?? []), ...tongueShade];
    // (The band over the bone comes after the figure's own lines, which keep their place.)
    tongueShadeLate = form_?.band.plate ?? [];
  }
  // The swirl over the window's edge: the portal's strokes run on as silver across the tongue's black rim, dying away toward its outline.
  if (P.escape?.on && Z?.on && drawnTongue && shaped && portalEye) {
    const N = P.escape.window, eye = portalEye, slant = P.escape.swirl.slant, rngR = rngOf('rim-scratch'), box = { x0: shapeBox.x0, x1: shapeBox.x1, y0: shapeBox.y0, y1: Math.min(LIMIT.y1, shapeBox.y1) };
    const ok = (q: Point) => shaped.inside(q) > 1.3 && offWindows(q, 1.4) && !onTeeth(q, 1.2) && !goldInk.near(q);
    // (Not over the root, which is gold; and on the steps as the tongue is lit: bright on a lip, gone in a crease.)
    const asked = (q: Point) => (ok(q) && !(root && q.y < root.outline[1]) ? N.rim * Math.min(1, shaped.inside(q) / P.portal.rim) ** N.rimFall * (steps && q.y > steps.crease(0, q.x) - 20 ? 1.15 * (1 - 0.95 * steps.tone(q)) : 1) : 0);
    scratchSilver.push(...scratched({
      box, base: [{ lines: [...silver, ...shading, ...papillae, ...scratchSilver], width: widthOf('silver') }, { lines: [...tusks, ...contour, ...tongueGold, ...heavyGold], width: widthOf('gold') }], penMm: widthOf('silver'), tries: 60000, cap: SHADE_INK - 0.005, rng: rngR, asked,
      mark: q => ({ angle: Math.atan2(q.y - eye.y, q.x - eye.x) + slant + (rngR() - 0.5) * 0.4, length: 2.5 + 6 * rngR(), runs: line => keepAlong(line, ok, 0.25).filter(run => pathLength(run) >= 1.8) }),
    }));
  }
  // (The tongue's side face kept bare: no scratching, silver or gone-over gold there. Its far edge and the outline stay,
  // and the outline's gone-over passes, which wander a little outward, are spared by a margin.)
  for (const part of [silver, shading, papillae, scratchSilver, heavyGold]) part.splice(0, part.length, ...part.flatMap(line => (line.some(onSide) ? keepAlong(line, q => !onSide(q), 0.3).filter(run => pathLength(run) >= GEL_RUN) : [line])));
  // (And the black sheet's rough work, under its limit: the gold gone over first, then the silver.)
  if (Z?.on) {
    const size = { w: PAGE.width, h: PAGE.height }, silverLaid = { lines: [...silver, ...shading, ...papillae], width: widthOf('silver') }, goldLaid = { lines: [...tusks, ...edges, ...crown, ...contour, ...placedGoldKept, ...tongueGold], width: widthOf('gold') };
    const over = inkGoverned([silverLaid, goldLaid], heavyGold, widthOf('gold'), size, Z.cap, 10, 0.2, 0.06, undefined, 900);
    heavyGold.splice(0, heavyGold.length, ...over);
    const kept = inkGoverned([silverLaid, goldLaid, { lines: over, width: widthOf('gold') }], scratchSilver, widthOf('silver'), size, Z.cap - 0.005, 10, 0.2, 0.06, undefined, 900);
    scratchSilver.splice(0, scratchSilver.length, ...kept);
  }
  // Under the black: the skeleton breaking out (`escape.ts`), or, without it, the goblin's own skeleton. Either stops
  // short of every window: they show plain gold (the eyes too) and the tongue.
  const reach = BLEED + 1, E = drawnTongue && P.portal.source === 'howl' && P.escape?.on ? P.escape : undefined;
  // (The figure keeps the whole glue tolerance from them, so no bone can show at an edge; the swirl round it may come nearer.)
  const offSmall = (d: number) => (q: Point) => !idolWindows.slice(1).some(ring => within(ring, boxOf(ring), q, d));
  const escape_ = E && portalArt && portalEye
    ? escapeLines(ctx, stretchedMap(json<ReliefMap>('traces', 'portal-full.json')), map => spreadTones(map, E.plates.toneSpread, 0, E.plates.light), stretchedLines(json<FullLines>('traces', 'portal-full-lines.json')), E, portalEye, LIMIT, q => !portalArt!(q), offSmall(BLEED + 0.3), offSmall(E.swirl.windowMm), portalSeen ?? { lines: [], in: () => false, asked: () => 0, shadow: () => false }, portalSpine, apartMm, MICRON_RUN, rngOf)
    : undefined;
  const bones = () => {
    const skeleton = smokeLines(json<ReliefMap>('traces', 'skeleton.json'), formOf(P.skeleton, 'dark', false), flowOf(P.skeleton.flowShare), undefined, LIMIT, rngOf('skeleton'));
    return glitched(skeleton.strokes, 'skeleton', Math.max(P.skeleton.minGap, MICRON_GAP)).flatMap(line => keepAlong(line, q => !idolWindows.some(ring => within(ring, boxOf(ring), q, reach)), 0.3)).filter(line => pathLength(line) >= MICRON_RUN);
  };
  // The Micron's lines, last of all: none runs abreast of another nearer than `micronApart` (the rim and the hem's
  // double line first, then the longest), so nothing fuses and no patch of parallel lines inks past the limit.
  const apart = apartMm, together = new Abreast(apart);
  // (In order: the figure's deliberate lines; the tongue's shading, cast shadows first, so where it is dark the hoops
  // give way to it; the tongue's own texture; the rest of the portal, longest first; the skeleton. Then the shading is
  // thinned where any 10 mm window would ink past the limit at the Micron's real width.)
  const edgePaths = keptApart(together, apart, tongueEdges, [], MICRON_RUN);
  const shadeFree = tongueShade.length ? keptApart(together, apart, tongueShade, [], MICRON_RUN) : [];
  // (The creases' further passes lie on their first, on purpose: one swelling line.)
  edgePaths.push(...swell);
  const tonguePaths = [...edgePaths, ...keptApart(together, apart, tongueForm, tongue, MICRON_RUN)];
  const plateFree = tongueShadeLate.length ? keptApart(together, apart, [], tongueShadeLate, MICRON_RUN) : [];
  const clean_ = escape_ ? [...keptApart(together, apart, escape_.first, [], MICRON_RUN), ...keptApart(together, apart, escape_.broken, [], MICRON_RUN), ...keptApart(together, apart, [], escape_.texture, MICRON_RUN), ...keptApart(together, apart, [], escape_.swirl, MICRON_RUN)] : [];
  const sealedPaths = escape_ ? clean_
    : keptApart(together, apart, [], bones(), MICRON_RUN);
  const bites: { x: number; y: number; v: number; dropped: number }[] = [];
  const shadeKept = shadeFree.length || plateFree.length ? inkGoverned([{ lines: [...tonguePaths, ...sealedPaths], width: MICRON_INK }], [...shadeFree, ...plateFree], MICRON_INK, { w: PAGE.width, h: PAGE.height }, GOLD_SHADE_INK, 10, 0.2, 0.08, bites) : [];
  if (bites.length) console.error(`[tongue light] ink governor dropped ${bites.reduce((n, b) => n + b.dropped, 0)} of ${shadeFree.length + plateFree.length} strokes in ${bites.length} windows: ${bites.slice(0, 12).map(b => `(${b.x.toFixed(0)},${b.y.toFixed(0)}) ${(b.v * 100).toFixed(1)}%`).join(', ')}`);
  // Then the rough work, over everything and under the same ink limit: lines gone over first, then the scratching.
  const rough: Point[][] = [];
  if (escape_) {
    const size = { w: PAGE.width, h: PAGE.height }, laid = [...tonguePaths, ...sealedPaths, ...shadeKept];
    const over = inkGoverned([{ lines: laid, width: MICRON_INK }], escape_.heavy.filter(line => !escape_.isDeep(line)), MICRON_INK, size, GOLD_SHADE_INK, 10, 0.2, 0.08, undefined, 900);
    rough.push(...over, ...inkGoverned([{ lines: [...laid, ...over], width: MICRON_INK }], escape_.scratch([...laid, ...over]), MICRON_INK, size, GOLD_SHADE_INK, 10, 0.2, 0.08, undefined, 900));
    // (Last, the skull's sockets and mouth, darker than the rest of the sheet may go: up to `window.cap`.)
    if (E) {
      const edges_ = inkGoverned([{ lines: [...laid, ...rough], width: MICRON_INK }], escape_.heavy.filter(line => escape_.isDeep(line)), MICRON_INK, size, E.window.cap, 10, 0.2, 0.08, undefined, 900);
      rough.push(...edges_);
      rough.push(...inkGoverned([{ lines: [...laid, ...rough], width: MICRON_INK }], escape_.scratch([...laid, ...rough], true), MICRON_INK, size, E.window.cap, 10, 0.2, 0.08, undefined, 900));
    }
  }
  const gold: Part[] = [{ id: 'tongue', pen: 'black', paths: [...tonguePaths, ...shadeKept] }];
  const sealed: Part[] = [{ id: 'skeleton', pen: 'black', paths: [...sealedPaths, ...rough] }];
  return { windows, art: { black: black.filter(p => p.paths.length > 0), gold }, sealed };
}

let last: { key: string; made: World } | undefined;
/** The world on its sheet: drawn in layout mm, then shrunk onto the sheet (nothing moves on 11 x 17). */
function worldOf(ctx: SketchContext, sheet: Sheet = SHEET_11X17): World {
  const key = JSON.stringify([sheet.id, ctx.seed, ctx.params.variant, ctx.params.frameInset]);
  if (last?.key !== key) {
    const w = world(ctx, sheet), { k, dx } = sheet;
    const on = (lines: Point[][]) => (k === 1 && dx === 0 ? lines : lines.map(line => line.map(q => ({ x: (q.x + dx) * k, y: q.y * k }))));
    const parts = (ps: Part[]) => ps.map(p => ({ ...p, paths: on(p.paths) }));
    last = { key, made: { windows: on(w.windows), art: { black: parts(w.art.black), gold: parts(w.art.gold) }, sealed: parts(w.sealed) } };
  }
  return last.made;
}

/** The lab's (and the assembler's) two sheets; the gold one with the skeleton that the black hides. */
export async function labSheets(ctx: SketchContext): Promise<{ ply: string; parts: Part[]; cuts: Point[][] }[]> { return labSheetsOn(ctx, SHEET_11X17); }
/** The same, for a sheet (`sketch-11x14.ts`). */
export async function labSheetsOn(ctx: SketchContext, sheet: Sheet): Promise<{ ply: string; parts: Part[]; cuts: Point[][] }[]> {
  const { windows, art, sealed } = worldOf(ctx, sheet);
  return [{ ply: 'gold', parts: [...art.gold, ...sealed], cuts: [] }, { ply: 'black', parts: art.black, cuts: windows }];
}

/** The sketch for a sheet: the 11 x 17 in (`sketch.ts`) or another (`sketch-11x14.ts`). */
export const sketchFor = (sheet: Sheet): Sketch => ({
  name: sheet === SHEET_11X17 ? 'Breach / Gremlin: Idol in Relief' : `Breach / Gremlin: Idol in Relief (${sheet.id})`,
  page: { ...sheet.page },
  pageAware: true,
  pens,
  controls: [plyControl(spec), ...CONTROLS],
  assembly: spec,
  draw(ctx) {
    const { windows, art, sealed } = worldOf(ctx, sheet);
    return renderPly(spec, ctx, pens, { cuts: { black: [{ id: 'windows', rings: windows, label: 'W' }] }, art, sealed: { gold: sealed } });
  },
});

const sketch = sketchFor(SHEET_11X17);
export default sketch;
