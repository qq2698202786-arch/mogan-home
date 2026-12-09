# 部署与发版

线上门户跑在阿里云 ECS **share-storage**（华南 1 深圳 B，私网 `10.0.0.39`，EIP `47.107.61.86`，CentOS 7.9）。
代码不在服务器上做 git，而是按 **commit 一个 release 目录** 的方式发布：`/opt/mogan-home/releases/<sha>/` → 构建 `mogan-home:<sha>` → 切 compose → 重启。

## 1. 线上布局

```
阿里云 ECS share-storage (10.0.0.39 / 47.107.61.86)
├─ mogan-proxy.service      Caddy，监听 10.0.0.39:443，Let's Encrypt 签发 IP 短证书
│   └─ /etc/mogan-proxy/Caddyfile   reverse_proxy 127.0.0.1:8088
├─ docker: mogan-home       镜像 mogan-home:<sha>，host 网络，只读根文件系统
│   ├─ 127.0.0.1:8088       门户 HTTP（uvicorn）
│   ├─ 127.0.0.1:2222       SSH 聊天室（asyncssh，仅本机）
│   └─ 卷 mogan-home_mogan-data → /data（SQLite、media、secret.key、ssh_host_key）
└─ /opt/mogan-home
    ├─ compose.yaml          唯一事实来源：image 标签 + 环境变量文件 + 卷
    ├─ manage                包装 docker compose -p mogan-home -f compose.yaml
    ├─ releases/<sha>/       构建上下文（app/ scripts/ deploy/ Dockerfile requirements.lock wheels/）
    └─ /opt/backups/<ts>/    每次发布前的数据库与媒体备份
```

配置在 `/etc/mogan-home/portal.env`（`MOGAN_PUBLIC_URL=https://47.107.61.86`、`MOGAN_TRUST_PROXY=true` 等），**不在仓库里**。

## 2. 发版（Windows 本地一条命令）

```powershell
.\scripts\deploy.ps1              # 发布当前 HEAD
.\scripts\deploy.ps1 -Sha <sha>   # 发布指定提交
.\scripts\deploy.ps1 -BuildOnly   # 只构建 + 冒烟，不动线上
```

脚本做的事（`scripts/deploy.ps1` + 服务器侧 `scripts/remote-release.sh`）：

1. `git archive` 打包 `app/ scripts/ deploy/ requirements.txt`（只含已提交内容）；
2. `scp` 到服务器，解到 `/opt/mogan-home/releases/<sha>/`；
3. 从当前 release 复用 `Dockerfile`、`requirements.lock`、`wheels/`（离线构建）；
4. `deploy` 模式下先备份 `/data`（SQLite 用 `.backup`，media 打 tar）到 `/opt/backups/<ts>/`；
5. `docker build -t mogan-home:<sha>`；
6. **冒烟**：把数据卷复制到临时目录，用备用端口 18088 起一个一次性容器，验证 `/health` 和 `/api/stats`；
7. 切 `compose.yaml` 的 image 标签 → `manage up -d` → 等健康检查；
8. 失败自动把 image 标签切回上一个并重启；
9. 本地再验证一次 `https://47.107.61.86/health` 和 `/api/stats`。

## 3. 手动操作

```bash
# 看状态
docker ps --format '{{.Names}} | {{.Image}} | {{.Status}}'
/opt/mogan-home/manage ps
/opt/mogan-home/manage logs --tail 100

# 回滚到上一个镜像（老镜像都还在）
sed -i 's|image: mogan-home:.*|image: mogan-home:1a9be8156d75|' /opt/mogan-home/compose.yaml
/opt/mogan-home/manage up -d

# 恢复备份（先停服务）
/opt/mogan-home/manage stop
docker run --rm -v mogan-home_mogan-data:/data -v /opt/backups/<ts>:/bk alpine \
  sh -c 'rm -rf /data/mogan_home.db /data/media && cp /bk/mogan_home.db /data/ && tar xzf /bk/media.tgz -C /data'
/opt/mogan-home/manage start
```

## 4. 依赖变更时（新增/升级 Python 包）

镜像是**离线构建**：`Dockerfile` 用 `requirements.lock`（带 hash）+ `wheels/` 安装，`pip` 加 `--no-index`。
所以只改 `requirements.txt` 不够，`deploy.ps1` 会检测到差异并中止（`exit 2`）。需要重新生成锁与 wheels：

```bash
# 在能访问 PyPI 的机器或服务器上的临时容器里
python -m venv /tmp/lock && /tmp/lock/bin/pip install -q pip-tools
/tmp/lock/bin/pip-compile --generate-hashes --only-binary=:all: \
    --output-file requirements.lock requirements.txt
/tmp/lock/bin/pip download --only-binary=:all: --dest wheels -r requirements.lock
```

把新的 `requirements.lock` 和 `wheels/` 覆盖到 `/opt/mogan-home/releases/<上一个 sha>/`（后续 release 会自动复用），再重新发版。

## 5. 已踩过的坑

| 现象 | 原因 / 处理 |
|---|---|
| 容器起不来：`exec /usr/local/bin/mogan-entrypoint: no such file or directory` | Windows 检出把 `.sh` 转成了 CRLF，shebang 失效。仓库已加 `.gitattributes`（`*.sh eol=lf`），`remote-release.sh` 也会兜底 `sed -i 's/\r$//'` |
| 本地 `git push` / 访问 GitHub 失败 | 本机走代理到不了 GitHub；服务器可以直连。发布不依赖 GitHub，直接 scp |
| `manage up -d` 后容器 unhealthy | 看 `manage logs`；自动回滚已生效时只需修代码再发一次 |
| 升级后要重新登录 | 别删 `/data/secret.key`；它是会话密钥 |

## 6. 待修

- **SSH 聊天室对外不可用**：`portal.env` 里 `MOGAN_SSH_HOST=127.0.0.1`，且没设 `MOGAN_SSH_PUBLIC_HOST`，页面显示 `ssh -p 2222 <用户>@127.0.0.1`。要对外开放需要：改成 `0.0.0.0`、设 `MOGAN_SSH_PUBLIC_HOST=47.107.61.86`，并在安全组/边界端口转发里放行一个端口（公网 2222 目前被另一台 Ubuntu 机器占用）。
- 门户目前只有 IP 证书（Let's Encrypt 短证书，6 天一轮，Caddy 自动续），绑域名可减少后续迁移成本。
- 注册开关：`MOGAN_ALLOW_REGISTRATION=false` 已经关掉了公开注册（今天 12:39 曾有一个自助注册账号）。
