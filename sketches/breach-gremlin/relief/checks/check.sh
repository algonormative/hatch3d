#!/bin/sh
# The relief idol's full check: typecheck, every build rendered (and the main one twice, which must match), the ink
# report, gremlin-vs-background contrast, the cut (paper pieces, necks, slits), the hidden fists' distance to the
# windows, where the gold sheet goes over 45 %, the optimized plot files against the originals, and the swatches
# rebuilt and checked. About 8 minutes; it overwrites the builds in sketch-output. Run from the repository root.
#   sh sketches/breach-gremlin/relief/checks/check.sh                 on 11 x 17 in
#   SHEET=11x14 sh sketches/breach-gremlin/relief/checks/check.sh     on 11 x 14 in (builds named ...-11x14)
#   REF=path/to/build sh .../check.sh                                 also compare the main build's plot files with a saved copy
set -u
R=sketches/breach-gremlin/relief; C=$R/checks; O=sketch-output/breach-gremlin/relief
SUF=""; W=279.4; H=431.8
if [ "${SHEET:-}" = 11x14 ]; then SUF=-11x14; H=355.6; fi
LOG="${TMPDIR:-/tmp}/relief-check$SUF"; mkdir -p "$LOG"
BUILDS="portal-converge tongue-converge long-strokes outline-03 outline-09"
date; npx tsc -p $C/tsconfig.json && echo tsc-clean
cp $R/presets/portal-converge.json "$LOG/portal-again.json"
for n in $BUILDS; do (sh $R/render.sh $R/presets/$n.json > "$LOG/$n.log" 2>&1 || echo "FAIL $n (log: $LOG/$n.log)") & done
(sh $R/render.sh "$LOG/portal-again.json" > "$LOG/again.log" 2>&1 || echo "FAIL repeat (log: $LOG/again.log)") & wait; date
for p in black gold; do
  for f in plot plot-opt; do cmp -s $O/portal-converge$SUF/ply-$p/$f.svg $O/portal-again$SUF/ply-$p/$f.svg && echo "repeat same: $p $f" || echo "REPEAT DIFFERS: $p $f"; done
  if [ -n "${REF:-}" ]; then cmp -s $O/portal-converge$SUF/ply-$p/plot.svg "$REF/ply-$p/plot.svg" && echo "same as REF: $p" || echo "DIFFERS FROM REF: $p"; fi
done
rm -rf $O/portal-again$SUF $R/traces/portal-again.params.json
NAMES=""; for n in $BUILDS; do NAMES="$NAMES $n$SUF"; done
uv run --quiet --with pillow --with numpy --with scipy --with shapely python -I $R/report.py --out sheet$SUF.png $NAMES 2>&1 | sed -E 's/"plot_layers".*"windows"/"windows"/;s/"micron_spacing"[^}]*}//'
for n in $NAMES; do
  uv run --quiet --with pillow --with numpy python -I $C/contrast.py $O/$n/ply-black/plot.svg $R/traces/goblin.json
  uv run --quiet --with shapely python -I $C/cutcheck.py $O/$n/assembled.json $W $H
done
uv run --quiet --with shapely python -I $C/hidden.py $O/portal-converge$SUF $R
uv run --quiet --no-project --with pillow --with numpy --with scipy python -I $C/where.py $C/over.py portal-converge$SUF
uv run --quiet --no-project --with numpy --with scipy --with pillow python -I $C/samepix.py $O/portal-converge$SUF/ply-gold/plot.svg $O/portal-converge$SUF/ply-gold/plot-opt.svg $O/portal-converge$SUF/ply-black/plot.svg $O/portal-converge$SUF/ply-black/plot-opt.svg
grep -h governor "$LOG"/*.log | cut -c1-90
mkdir -p $O/swatch$SUF
uv run --quiet --with shapely python -I $C/swatch.py $O/portal-converge$SUF $O/swatch$SUF \
  && uv run --quiet --no-project --with numpy --with scipy --with pillow --with shapely python -I $R/optimize.py $O/swatch$SUF/swatch-gold.svg $O/swatch$SUF/swatch-black.svg \
  && uv run --quiet --no-project --with numpy --with scipy --with pillow python -I $C/samepix.py $O/swatch$SUF/swatch-gold.svg $O/swatch$SUF/swatch-gold-opt.svg $O/swatch$SUF/swatch-black.svg $O/swatch$SUF/swatch-black-opt.svg
uv run --quiet --no-project --with pillow --with numpy python -I $C/swcheck.py $O/swatch$SUF; date
