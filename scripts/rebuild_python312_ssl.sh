#!/bin/bash
# Python 3.12 重编译 — 链接 brew OpenSSL 3，启用 ensurepip
set -e

ROOT="/Volumes/mac/Users/mac/Repos/GeoNexus"
BUILD_DIR="$ROOT/tmp/Python-3.12.9"
PREFIX="$ROOT/.python3.12"
OPENSSL="/usr/local/opt/openssl@3"

echo "=== [$(date +%H:%M:%S)] 重编译 Python 3.12.9（含 SSL + pip）==="
echo "    OpenSSL: $OPENSSL"

cd "$BUILD_DIR"

# 清理旧配置，保留 .o 缓存
echo "[$(date +%H:%M:%S)] 重新配置..."
make distclean >/dev/null 2>&1 || true

./configure \
  --prefix="$PREFIX" \
  --with-openssl="$OPENSSL" \
  --with-ensurepip=install \
  LDFLAGS="-L$OPENSSL/lib" \
  CPPFLAGS="-I$OPENSSL/include" \
  2>&1 | grep -iE "openssl|ssl|error" | head -5

echo "[$(date +%H:%M:%S)] 检查 SSL 模块配置..."
grep -E "^#? *SSL=" Modules/Setup.local 2>/dev/null || true

echo "[$(date +%H:%M:%S)] 编译..."
make -j4 2>&1 | tail -3

echo "[$(date +%H:%M:%S)] 安装..."
make install 2>&1 | tail -3

echo "[$(date +%H:%M:%S)] 验证:"
"$PREFIX/bin/python3.12" -c "
import sys
print('  version:', sys.version.split()[0])
import ssl; print('  ssl: OK ->', ssl.OPENSSL_VERSION)
import sqlite3; print('  sqlite3: OK')
try:
    import pip; print('  pip: OK')
except ImportError:
    print('  pip: 未安装（可后续 ensurepip 引导）')
"
echo "[$(date +%H:%M:%S)] 完成"
