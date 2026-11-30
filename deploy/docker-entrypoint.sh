#!/bin/sh
# 容器入口：初始化（仅空库）→ 以 PID 1 运行 uvicorn。
#
# 用 exec 让 uvicorn 直接接收 SIGTERM：`docker stop` 时能优雅退出。
# --timeout-graceful-shutdown 必须带上：SSE 与 WebSocket 是长连接，
# 不设上限的话 uvicorn 会一直等到浏览器关闭标签页，docker 最后只能 SIGKILL。
set -eu

python /app/scripts/bootstrap.py

exec python -m uvicorn app.main:app \
    --host "${MOGAN_HOST:-0.0.0.0}" \
    --port "${MOGAN_PORT:-8088}" \
    --timeout-graceful-shutdown 10 \
    "$@"
