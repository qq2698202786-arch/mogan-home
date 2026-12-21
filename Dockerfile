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
#
# 访问不了 Docker Hub / PyPI 的网络（例如 registry-1.docker.io 被 DNS 污染，
# 报 "failed to resolve source metadata ... i/o timeout"）：用构建参数换镜像源，
# 不需要改这个文件。compose 会从 .env 读取，见 deploy/docker.env.example：
#   PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.12-slim
#   PIP_MIRROR=https://mirrors.aliyun.com/pypi/simple/
ARG PYTHON_IMAGE=python:3.12-slim
FROM ${PYTHON_IMAGE}

# 留空 = 官方 PyPI。不直接用 PIP_INDEX_URL 这个名字：pip 会自动读取同名环境变量，
# 空字符串反而会让 pip 报错。
ARG PIP_MIRROR=

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt ./
RUN grep -vE '^\s*pytest' requirements.txt > /tmp/runtime-requirements.txt \
    && pip install --default-timeout=60 ${PIP_MIRROR:+--index-url "$PIP_MIRROR"} \
         -r /tmp/runtime-requirements.txt maxminddb \
    && rm /tmp/runtime-requirements.txt

# 影像墙缩略图 / 视频封面与宽高时长探测依赖 ffmpeg（含 ffprobe）
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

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
