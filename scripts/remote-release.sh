#!/bin/bash
# 在服务器上执行：构建 / 冒烟 / 切换 / 回滚
#   用法: bash remote-release.sh <sha> [build|deploy]
#   build  : 只构建新镜像 + 用真实数据副本做冒烟，不动线上
#   deploy : 备份 -> 构建 -> 切 compose 镜像 -> 重启 -> 健康检查（失败自动回滚）
set -euo pipefail

SHA="$1"; MODE="$2"
[ -n "$SHA" ] || { echo "usage: remote-release.sh <sha> [build|deploy]"; exit 1; }
[ -n "$MODE" ] || MODE=build
ROOT=/opt/mogan-home
COMPOSE="$ROOT/compose.yaml"
REL="$ROOT/releases/$SHA"
TS=$(date +%Y%m%d-%H%M%S)
log() { echo "[$(date +%H:%M:%S)] $*"; }

[ -d "$REL" ] || { echo "release dir missing: $REL"; exit 1; }

# Windows checkout 可能带 CRLF：统一成 LF，否则 entrypoint 的 shebang 会报 no such file
find "$REL" -type f -name "*.sh" -exec sed -i "s/\r$//" {} + 2>/dev/null || true
if [ -f "$REL/deploy/docker-entrypoint.sh" ]; then sed -i "s/\r$//" "$REL/deploy/docker-entrypoint.sh"; fi

PREV_IMAGE=$(sed -n "s/^[[:space:]]*image:[[:space:]]*mogan-home:\(.*\)$/\1/p" "$COMPOSE" | head -1)
[ -n "$PREV_IMAGE" ] || PREV_IMAGE=none
log "current image: $PREV_IMAGE"

# ---- 复用构建配方（离线 wheel + 固定 base 镜像）----
PREV_REL="$ROOT/releases/$PREV_IMAGE"
if [ "$PREV_REL" = "$REL" ]; then
  log "same release as the running image, skip recipe copy"
elif [ -d "$PREV_REL" ]; then
  for f in Dockerfile requirements.lock; do
    [ -f "$PREV_REL/$f" ] && cp -f "$PREV_REL/$f" "$REL/$f"
  done
  if [ -d "$PREV_REL/wheels" ]; then rm -rf "$REL/wheels"; cp -a "$PREV_REL/wheels" "$REL/wheels"; fi
  if [ -f "$PREV_REL/requirements.txt" ] && [ -f "$REL/requirements.txt" ] && ! cmp -s "$PREV_REL/requirements.txt" "$REL/requirements.txt"; then
    log "ERROR: requirements.txt 变了，但 wheels/requirements.lock 还是旧的"
    log "       先重新生成锁文件与 wheels，再发布；本次中止"
    exit 2
  fi
  log "reused build recipe from $PREV_REL"
else
  log "WARN: 找不到上一个 release 目录 $PREV_REL，使用本次自带的 Dockerfile"
fi

# ---- 备份（仅 deploy）----
if [ "$MODE" = "deploy" ]; then
  BK="/opt/backups/$TS"; mkdir -p "$BK"
  docker exec mogan-home python -c "import sqlite3;s=sqlite3.connect(\"/data/mogan_home.db\");d=sqlite3.connect(\"/data/.bak.db\");s.backup(d);d.close()"
  docker cp mogan-home:/data/.bak.db "$BK/mogan_home.db"
  docker exec mogan-home rm -f /data/.bak.db
  tar czf "$BK/media.tgz" -C /var/lib/docker/volumes/mogan-home_mogan-data/_data media 2>/dev/null || true
  cp "$COMPOSE" "$BK/compose.yaml.bak"
  log "backup -> $BK ($(du -sh "$BK" | cut -f1))"
fi

# ---- 构建 ----
log "building mogan-home:$SHA"
docker build -t "mogan-home:$SHA" "$REL"

# ---- 冒烟：真实数据副本 + 备用端口，不碰线上 ----
SMOKE=$(mktemp -d /var/tmp/mogan-smoke-XXXXXX)
cp -a /var/lib/docker/volumes/mogan-home_mogan-data/_data/. "$SMOKE"/
chown -R 10001:10001 "$SMOKE"
docker rm -f mogan-smoke >/dev/null 2>&1 || true
docker run -d --name mogan-smoke --network host \
  -e MOGAN_HOST=127.0.0.1 -e MOGAN_PORT=18088 -e MOGAN_SSH_PORT=12222 \
  -v "$SMOKE":/data "mogan-home:$SHA" >/dev/null
code=000
for i in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18088/health || true)
  [ "$code" = 200 ] && break
  sleep 2
done
if [ "$code" != 200 ]; then
  log "SMOKE FAILED (http $code)"; docker logs --tail 40 mogan-smoke || true
  docker rm -f mogan-smoke >/dev/null 2>&1 || true; rm -rf "$SMOKE"; exit 3
fi
log "smoke ok; stats: $(curl -s http://127.0.0.1:18088/api/stats)"
docker rm -f mogan-smoke >/dev/null 2>&1 || true
rm -rf "$SMOKE"

if [ "$MODE" = "build" ]; then log "build-only done: mogan-home:$SHA"; exit 0; fi

# ---- 切换 ----
log "switching compose image -> mogan-home:$SHA"
sed -i "s|^\([[:space:]]*image:[[:space:]]*\)mogan-home:.*|\1mogan-home:$SHA|" "$COMPOSE"
"$ROOT/manage" up -d

ok=0
for i in $(seq 1 40); do
  st=$(docker inspect -f '{{.State.Health.Status}}' mogan-home 2>/dev/null || echo none)
  [ "$st" = healthy ] && { ok=1; break; }
  sleep 2
done
if [ "$ok" = 1 ]; then
  log "deployed $SHA; stats: $(curl -s http://127.0.0.1:8088/api/stats)"
  docker ps --format '{{.Names}} | {{.Image}} | {{.Status}}'
else
  log "HEALTH FAILED -> rolling back to $PREV_IMAGE"
sed -i "s|^\([[:space:]]*image:[[:space:]]*\)mogan-home:.*|\1mogan-home:$PREV_IMAGE|" "$COMPOSE"
"$ROOT/manage" up -d
  docker logs --tail 40 mogan-home || true
  exit 4
fi
