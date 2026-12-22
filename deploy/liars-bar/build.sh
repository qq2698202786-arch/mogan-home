#!/usr/bin/env bash
# Build the Liar's Bar static web bundle with Mogan Home ID multiplayer support.
#
# Usage:
#   deploy/liars-bar/build.sh <work-dir> <output-liars-bar.tgz>
#
# Requires: Node >= 20, npm, git, python3, internet access to clone upstream + install npm deps.
# Deploy output tarball into /data/games/liars-bar/ (no container rebuild or Caddy edits needed).
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <work-dir> <output-liars-bar.tgz>" >&2
  exit 2
fi

WORKDIR=$(realpath -m "$1")
OUT_TGZ=$(realpath -m "$2")
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
UPSTREAM="https://github.com/huhu2008/liars-bar.git"
COMMIT="87b453734aaffefd74ad9002cc42fd0bb927f8ba"

mkdir -p "$WORKDIR"
SRC="$WORKDIR/src"
rm -rf "$SRC"

echo "==> Cloning $UPSTREAM @ $COMMIT"
git init -q "$SRC"
git -C "$SRC" remote add origin "$UPSTREAM"
git -C "$SRC" fetch --depth 1 origin "$COMMIT"
git -C "$SRC" checkout -q FETCH_HEAD

echo "==> Applying mogan-multiplayer.patch"
git -C "$SRC" apply "$SCRIPT_DIR/mogan-multiplayer.patch"

echo "==> Installing @liars/web dependencies via npm"
python3 - "$SRC/apps/web/package.json" <<'PY'
import json, sys
from pathlib import Path
p = Path(sys.argv[1])
d = json.loads(p.read_text(encoding="utf-8"))
d["dependencies"]["@liars/engine"] = "file:../../packages/engine"
p.write_text(json.dumps(d, indent=2) + "\n", encoding="utf-8")
PY

npm --prefix "$SRC/apps/web" install --no-audit --no-fund
npm --prefix "$SRC/apps/web" run typecheck
npm --prefix "$SRC/apps/web" run build

DIST="$SRC/apps/web/dist"
# Prune verified unused legacy .glb models (only *-art-v2, *-table-v5, *-grip-v5, and props/*-trial.glb are loaded)
rm -f \
  "$DIST/assets/models/characters/boar.glb" \
  "$DIST/assets/models/characters/cat.glb" \
  "$DIST/assets/models/characters/fox.glb" \
  "$DIST/assets/models/characters/mage.glb" \
  "$DIST/assets/models/characters/raven.glb" \
  "$DIST/assets/models/characters/rogue.glb" \
  "$DIST/assets/models/characters/preview/cat.glb" \
  "$DIST/assets/models/characters/preview/mage.glb" \
  "$DIST/assets/models/characters/preview/raven.glb" \
  "$DIST/assets/models/characters/preview/rogue.glb" \
  "$DIST/assets/models/characters/seated/mage.glb" \
  "$DIST/assets/models/characters/seated/rogue.glb" \
  "$DIST/assets/models/hands/boar.glb" \
  "$DIST/assets/models/hands/cat.glb" \
  "$DIST/assets/models/hands/fox.glb" \
  "$DIST/assets/models/hands/mage.glb" \
  "$DIST/assets/models/hands/raven.glb" \
  "$DIST/assets/models/hands/rogue.glb" \
  "$DIST/models/char-dagger.glb" \
  "$DIST/models/char-hooded.glb" \
  "$DIST/models/char-mage.glb" \
  "$DIST/models/char-rogue.glb" \
  "$DIST/models/char-swordsman.glb" \
  "$DIST/models/revolver.glb"

mkdir -p "$(dirname "$OUT_TGZ")"
tar -czf "$OUT_TGZ" -C "$DIST" .
echo "==> Built $OUT_TGZ ($(du -h "$OUT_TGZ" | awk '{print $1}'))"
