#!/bin/bash
# Python 3.12 源码编译脚本（后台运行，避免 10 分钟超时）
set -e

ROOT="/Volumes/mac/Users/mac/Repos/GeoNexus"
SRC_TAR="$ROOT/tmp/Python-3.12.9.tar.xz"
BUILD_DIR="$ROOT/tmp/Python-3.12.9"
PREFIX="$ROOT/.python3.12"

echo "=== [$(date +%H:%M:%S)] 开始编译 Python 3.12.9 ==="

# 1. 解压
if [ ! -d "$BUILD_DIR" ]; then
  echo "[$(date +%H:%M:%S)] 解压源码..."
  tar xf "$SRC_TAR" -C "$ROOT/tmp"
fi

cd "$BUILD_DIR"

# 2. 配置（不做 PGO 优化，大幅缩短编译时间）
if [ ! -f Makefile ]; then
  echo "[$(date +%H:%M:%S)] 配置..."
  ./configure \
    --prefix="$PREFIX" \
    --with-ensurepip=install \
    --without-ensurepip 2>&1 | tail -3
fi

# 3. 编译
echo "[$(date +%H:%M:%S)] 编译 (make -j4)..."
make -j4 2>&1 | tail -5

# 4. 安装
echo "[$(date +%H:%M:%S)] 安装..."
make install 2>&1 | tail -5

# 5. 验证
echo "[$(date +%H:%M:%S)] 验证:"
"$PREFIX/bin/python3.12" --version

echo "[$(date +%H:%M:%S)] ✅ 完成: $PREFIX/bin/python3.12"
