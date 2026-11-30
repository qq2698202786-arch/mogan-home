#!/usr/bin/env bash
# 本地启动脚本：建虚拟环境 → 装依赖 → 初始化数据 → 起服务
#
#   ./scripts/dev.sh            # 首次会创建 .venv 并初始化演示数据
#   ./scripts/dev.sh --reset    # 清空数据重新初始化（慎用）
set -euo pipefail

cd "$(dirname "$0")/.."
PYTHON="${PYTHON:-python3}"
VENV=".venv"

if [[ ! -d "$VENV" ]]; then
  echo "▸ 创建虚拟环境 $VENV"
  "$PYTHON" -m venv "$VENV"
fi
# shellcheck disable=SC1091
source "$VENV/bin/activate"

pip install -q --upgrade pip
pip install -q -r requirements.txt

if [[ "${1:-}" == "--reset" ]]; then
  echo "▸ 清空 data/ 并重新初始化"
  rm -rf data
fi

if [[ ! -f "data/mogan_home.db" ]]; then
  echo "▸ 初始化演示数据"
  python scripts/seed.py --admin admin --password 'mogan-earth-2026'
fi

echo "▸ 启动 http://127.0.0.1:8088  ·  SSH 聊天室端口 2222"
exec python -m uvicorn app.main:app --host 127.0.0.1 --port 8088 --reload \
     --timeout-graceful-shutdown 5