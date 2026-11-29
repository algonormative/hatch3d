#!/bin/sh
# Render each ply and the assembled panel. Run from the repository root.
#   sh sketches/breach-gremlin/relief/render.sh                      params.json, into .../relief/default
#   sh sketches/breach-gremlin/relief/render.sh path/to/params.json  params.json with that file's changes, into a folder named after the file
#   SHEET=11x14 sh sketches/breach-gremlin/relief/render.sh ...       the same on the 11 x 14 in sheet
# The relief maps (traces/goblin.json, skeleton.json, tongue.json) are built once from the clay renders: see fit.py.
set -eu
HERE=sketches/breach-gremlin/relief
NAME=default
if [ "${1:-}" != "" ]; then
  NAME=$(basename "$1" .json)
  [ "$NAME" != default ] || { echo "name the params file something other than default.json" >&2; exit 2; }
  cp "$1" "$HERE/traces/$NAME.params.json"
fi
# SHEET=11x14 draws it on the 11 x 14 in sheet (sketch-11x14.ts), into a folder named with -11x14 after it.
SKETCH="$HERE/sketch.ts"; SUFFIX=""
if [ "${SHEET:-}" = 11x14 ]; then SKETCH="$HERE/sketch-11x14.ts"; SUFFIX="-11x14"; fi
OUT="sketch-output/breach-gremlin/relief/$NAME$SUFFIX"
for ply in black gold; do
  npm run --silent sketch -- render "$SKETCH" --params "{\"ply\":\"$ply\",\"variant\":\"$NAME\"}" --out "$OUT/ply-$ply" --timeout 300000 > /dev/null
done
node --import tsx "$HERE/assemble.ts" "$OUT" "$NAME"
# The plot files again, quicker to plot (plot-opt.svg beside each plot.svg).
uv run --quiet --no-project --with numpy --with scipy --with pillow --with shapely python -I "$HERE/optimize.py" "$OUT/ply-gold/plot.svg" "$OUT/ply-black/plot.svg"
