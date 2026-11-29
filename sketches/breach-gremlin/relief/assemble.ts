/**
 * The relief idol, drawn through `draw` (the plot path, with renderPly's clipping): the assembled look as one PNG (the
 * black sheet with its windows cut, over the gold sheet); each sheet alone (`ply-black.png`, and `ply-gold.png` with the
 * skeleton the black hides: the sheets apart); and each ply's plot file (`plot.svg`) with only the layers that ply
 * draws (the runner's `render.svg` carries a layer for every pen the sketch declares). Viewing and hand-off aid; it
 * starts nothing. The PNGs draw a pen at the width `preview.widths` in `params.json` gives it, where that differs from
 * the width the pen table declares (the Micron 08: 0.55 mm, not 0.35), so they look like the plot; the plot files keep
 * the declared widths.
 *
 *   [SHEET=11x14] node --import tsx sketches/breach-gremlin/relief/assemble.ts [out-dir] [build name] [scale]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSvgPng } from '../../../cli/sketch/export-png.ts';
import { renderSheets, type Flat } from '../../../cli/sketch/lab/runtime.ts';
import sketch11x17 from './sketch.ts';
import sketch11x14 from './sketch-11x14.ts';

const out = resolve(process.argv[2] ?? 'sketch-output/breach-gremlin/relief/default');
const variant = process.argv[3] ?? 'default';
const scale = Number(process.argv[4] ?? 6);
/** The sheet (`SHEET=11x14` for the 11 x 14 in one; 11 x 17 otherwise). */
const sketch = process.env.SHEET === '11x14' ? sketch11x14 : sketch11x17;
const pathsOf = (f: Flat): string[] => {
  const res: string[] = [];
  for (let i = 0; i < f.starts.length; i++) {
    const a = f.starts[i], b = i + 1 < f.starts.length ? f.starts[i + 1] : f.xy.length / 2;
    const pts: string[] = [];
    for (let k = a; k < b; k++) pts.push(`${f.xy[2 * k].toFixed(3)},${f.xy[2 * k + 1].toFixed(3)}`);
    if (pts.length) res.push(pts.join(' '));
  }
  return res;
};
const { width: W, height: H } = sketch.page;
const widths: Record<string, number> = (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'params.json'), 'utf8')) as { preview?: { widths?: Record<string, number> } }).preview?.widths ?? {};
const sheets = await renderSheets(sketch, { variant } as never, 0);
const svgOf = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#8a8a8a"/>${body}</svg>`;
const sheetOf = (s: typeof sheets[number], i: number, cutOut: boolean) => {
  const rings = cutOut ? pathsOf(s.cuts).map(p => `M${p.replace(/ /g, 'L')}Z`).join('') : '';
  const clip = `<clipPath id="c${i}"><path clip-rule="evenodd" d="M0,0H${W}V${H}H0Z${rings}"/></clipPath>`;
  const ink = s.layers.map(l => pathsOf(l.paths).map(p => `<polyline points="${p}" fill="none" stroke="${l.color}" stroke-width="${widths[l.pen] ?? l.width}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')).join('');
  return `${clip}<g clip-path="url(#c${i})"><rect width="${W}" height="${H}" fill="${s.paper}"/>${ink}</g>`;
};
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'assembled.png'), renderSvgPng(svgOf(sheets.map((s, i) => sheetOf(s, i, true)).join('')), sketch.page, 'paper', scale));
// Each sheet alone and uncut, for the ink measures (`report.py`) and to see the skeleton whole.
for (const [i, s] of sheets.entries()) writeFileSync(join(out, `ply-${s.id}.png`), renderSvgPng(svgOf(sheetOf(s, i, false)), sketch.page, 'paper', scale));
// Each ply's plot file: the runner's render.svg (run `render.sh` first) without the layers that ply leaves empty,
// the rest in plotting order and numbered from 1.
const plot: Record<string, string[]> = {};
for (const s of sheets) {
  const dir = join(out, `ply-${s.id}`), from = join(dir, 'render.svg');
  if (!existsSync(from)) continue;
  const kept: string[] = [], layers: string[][] = [];
  let layer: string[] | undefined, depth = 0;
  for (const line of readFileSync(from, 'utf8').split('\n')) {
    if (!layer && line.startsWith('<g inkscape:groupmode="layer"')) { layer = [line]; depth = 1; continue; }
    if (!layer) { if (line !== '</svg>') kept.push(line); continue; }
    layer.push(line);
    if (line.startsWith('<g')) depth++;
    if (line === '</g>' && --depth === 0) { if (layer.some(l => l.startsWith('<path'))) layers.push(layer); layer = undefined; }
  }
  const numbered = layers.map((l, i) => [l[0].replace(/inkscape:label="\d+-/, `inkscape:label="${i + 1}-`), ...l.slice(1)].join('\n'));
  writeFileSync(join(dir, 'plot.svg'), [...kept, ...numbered, '</svg>', ''].join('\n'));
  plot[s.id] = layers.map((l, i) => `${i + 1}-${/data-pen-id="([^"]+)"/.exec(l[0])?.[1]}: ${l.filter(x => x.startsWith('<path')).length} paths`);
}
const windows = pathsOf(sheets.find(s => s.id === 'black')!.cuts).map(p => p.split(' ').map(q => q.split(',').map(Number)));
const report = { build: variant, windows, plies: sheets.map(s => ({ ply: s.id, plotLayers: plot[s.id] ?? [] })) };
writeFileSync(join(out, 'assembled.json'), JSON.stringify(report) + '\n');
console.log(JSON.stringify(report.plies));
