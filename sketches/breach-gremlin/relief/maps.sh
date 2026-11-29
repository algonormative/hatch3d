#!/bin/sh
# Rebuild the relief maps from the clay renders. Run from the repository root, after replacing any clay/<name>.png
# (and its entry in clay/fit.json: "registered": true for a render made in the guide's frame).
#   sh sketches/breach-gremlin/relief/maps.sh            all six
#   sh sketches/breach-gremlin/relief/maps.sh goblin     one
set -eu
HERE=sketches/breach-gremlin/relief
for name in ${*:-goblin skeleton tongue portal-skull portal-howl portal-full}; do
  uv run --quiet --no-project --with pillow --with numpy --with scipy python -I "$HERE/fit.py" "$name" "$HERE/traces/$name.png"
  uv run --quiet --no-project --with pillow --with scipy --with numpy python -I sketches/breach-triptych/ka-trace/reliefmap.py "$HERE/traces/$name.png" "$HERE/traces/$name.json"
done
# (The full figure's clay is clay/portal-full-codex.png through warp-full.py; after its map, full-lines.py reads its lines and finer map.)
