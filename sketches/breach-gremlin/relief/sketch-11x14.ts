/**
 * The relief idol on an 11 x 14 in sheet: the 11 x 17 in layout (`sketch.ts`) shrunk to the sheet's height, the
 * frame widened round it, the pens' lengths kept true. Render it with `SHEET=11x14 sh render.sh ...`.
 */
import { SHEET_11X14, labSheetsOn, sketchFor } from './sketch.ts';
import type { SketchContext } from '../../../src/sketch/types.ts';

export const labSheets = (ctx: SketchContext) => labSheetsOn(ctx, SHEET_11X14);
export default sketchFor(SHEET_11X14);
