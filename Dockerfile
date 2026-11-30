# 莫干地球之家 · 容器镜像
#
#   docker compose up -d --build        # 推荐：见 docker-compose.yml
#   docker build -t mogan-home .         # 或单独构建
#
# 设计：
#   · 单阶段、python:3.12-slim：依赖都有现成 wheel，不需要编译工具链；
#   · 只装运行时依赖（requirements.txt 里的 pytest* 被过滤掉）；
#   · 非 root 运行（uid 10001），所有可写状态都在 /data 卷里：
#     SQLite、上传媒体、会话密钥、SSH 主机密钥——备份就是备份这个卷；
#   · 额外装 maxminddb：挂载一个 GeoLite2-City.mmdb 即可离线定位，无需重新构建。
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt ./
RUN grep -vE '^\s*pytest' requirements.txt > /tmp/runtime-requirements.txt \
    && pip install -r /tmp/runtime-requirements.txt maxminddb \
    && rm /tmp/runtime-requirements.txt

COPY app ./app
COPY scripts ./scripts
COPY deploy/docker-entrypoint.sh /usr/local/bin/mogan-entrypoint

RUN useradd --system --uid 10001 --user-group --home-dir /data --no-create-home mogan \
    && mkdir -p /data \
    && chown mogan:mogan /data \
    && chmod 0755 /usr/local/bin/mogan-entrypoint

# 容器内监听所有接口；对外暴露哪些地址由 docker 的端口映射决定
ENV MOGAN_DATA_DIR=/data \
    MOGAN_HOST=0.0.0.0 \
    MOGAN_PORT=8088 \
    MOGAN_SSH_HOST=0.0.0.0 \
    MOGAN_SSH_PORT=2222

USER mogan
VOLUME ["/data"]
EXPOSE 8088 2222

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('MOGAN_PORT','8088'), timeout=4)"

ENTRYPOINT ["mogan-entrypoint"]
