#!/bin/bash
# 构建门户版 DeskPark（麻将 / 斗地主 / 掼蛋）。在能联网的机器上执行，产物再经局域网传到 .138。
#   deploy/tabletop/build.sh <空的工作目录> <输出 tabletop.tgz>
set -euo pipefail
COMMIT=72cb311962ff7d4e6a50a61367c3ccadfaf2ef5e
GAMES=doudizhu,guandan,sichuan
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(realpath -m "$1"); OUT=$(realpath -m "$2")

[ ! -e "$WORK" ] || [ -z "$(ls -A "$WORK")" ] || { echo "工作目录必须为空: $WORK" >&2; exit 1; }
mkdir -p "$WORK" "$(dirname "$OUT")"
git init -q "$WORK/src"
cd "$WORK/src"
git fetch -q --depth 1 https://github.com/solitern/DeskPark.git "$COMMIT"
git checkout -q --detach FETCH_HEAD
[ "$(git rev-parse HEAD)" = "$COMMIT" ]
git apply --check "$HERE/deskpark.patch"
git apply "$HERE/deskpark.patch"

# 依赖按 package-lock.json 的哈希安装，不执行任何安装脚本
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
AI_PROXY=on npm test          # 转发代码的上游测试需要开启；运行时默认关闭
VITE_GAMES=$GAMES npm run build

PKG="$WORK/tabletop"
mkdir -p "$PKG"
cp apps/server/dist/main.js "$PKG/server.mjs"
cp -r apps/web/dist "$PKG/web"
rm -rf "$PKG/web/engines"     # 棋类引擎（GPL）用不到，不分发
cp LICENSE "$PKG/LICENSE"
echo "solitern/DeskPark $COMMIT + deploy/tabletop/deskpark.patch; games=$GAMES" > "$PKG/VERSION"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='2026-12-10 00:00Z' -C "$WORK" -cf - tabletop | gzip -n > "$OUT"
sha256sum "$OUT"
