#!/bin/sh
# A quick look at the main build (about 90 s): typecheck, assemble it into a scratch folder, and crop the tongue.
# Prints the tongue's ink-governor line. Run from the repository root, after render.sh has built portal-converge once
# (assemble.ts reads the params copy it leaves in traces/).
#   sh sketches/breach-gremlin/relief/checks/preview.sh [out-dir]          (default: $TMPDIR/relief-preview)
#   SHEET=11x14 sh .../preview.sh                                          the same on 11 x 14 in
set -e
R=sketches/breach-gremlin/relief; C=$R/checks; OUT="${1:-${TMPDIR:-/tmp}/relief-preview}"
npx tsc -p $C/tsconfig.json
rm -rf "$OUT"
node --import tsx $R/assemble.ts "$OUT" portal-converge > "$OUT.log" 2>&1 || { tail "$OUT.log"; exit 1; }
grep governor "$OUT.log" | cut -c1-260 || true
# The tongue, in page mm (on 11 x 14 the layout is shrunk by 355.6/431.8 and centred).
if [ "${SHEET:-}" = 11x14 ]; then BOX="57.6 140 230.5 350"; else BOX="40 170 250 425"; fi
uv run --quiet --no-project --with pillow python -I $C/crop.py "$OUT/assembled.png" "$OUT/tongue.png" $BOX
echo "wrote $OUT/assembled.png and $OUT/tongue.png"
