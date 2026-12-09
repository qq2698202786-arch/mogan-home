# 莫干地球之家 · Mogan Earth Home

> 面向莫干地球平台开发团队的门户：产品动态、留言墙、技术论坛、终端聊天室与广播。
> 前端无构建步骤，后端单进程可跑，数据落 SQLite——一台 1C1G 的机器就能承载整个团队。

![首页](docs/screenshots/home-light.png)

---

## 1. 它解决什么问题

分散在群聊、邮件、文档里的团队信息，最后都会变成"没人记得在哪说过"。
这个门户把四件事收进一个地址：

| 模块 | 作用 | 关键设计 |
|---|---|---|
| **产品动态** | 版本发布与路线同步，替代散落的更新邮件 | 草稿/发布状态机，RSS 可直接订阅 |
| **留言墙** | 文字 / 照片 / 语音 / 视频寄语，每条化作一朵飘过莫干山的云 | 三层视差云海 + 列表视图；媒体先审后发，实时飘入 |
| **技术论坛** | 架构讨论、踩坑记录、接口约定 | 分类 + 主题 + 回复，轻量 Markdown |
| **聊天室** | 实时沟通，**支持 `ssh` 从终端进入**；**地图视图**按登录地址把消息气泡放到发言人所在城市 | 网页与终端共用一条消息流；城市级定位、内置点阵地图（平面 / 地球） |
| **广播** | 全员通知，可订阅短信 / 企业微信 | 通道适配器可插拔，未配置绝不假成功 |
| **管理台** | 批量审核、论坛分类、聊天记录、成员角色与禁言 / 停用、站点开关、操作日志 | 按**权限**而非角色名鉴权（超级管理员 / 管理员 / 版主 / 成员）；所有管理操作留痕 |

最有辨识度的是第三项：`ssh -p 2222 你的用户名@主机`，用门户同一套账号口令登录，
进入一个行编辑聊天室：打字实时回显（支持中文与表情），回车后这一行变成带时间戳的消息显示在上方。网页里发的消息会实时出现在终端里，反过来也一样。

---

## 2. 五分钟跑起来

```bash
cd mogan-home
./scripts/dev.sh
```

打开 <http://127.0.0.1:8088>，用超级管理员 `admin` / `mogan-earth-2026` 登录（全部初始账号见 [§3 初始账号](#初始账号)）。

终端聊天室另开一个窗口：

```bash
ssh -p 2222 admin@127.0.0.1
# 口令同上，进入后输入 /help
```

> 演示口令仅用于本机。对外部署前请务必改掉，并关闭公开注册或收紧账号策略。

手动安装（不用脚本）：

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python scripts/seed.py --admin admin --password '换成你的口令'
python -m uvicorn app.main:app --host 127.0.0.1 --port 8088
```

---

## 3. 管理台（后台）

地址：<http://127.0.0.1:8088/#/admin>。登录后点右上角头像 →「管理台」，导航栏也会出现「管理」（**仅管理员与超级管理员可见**，版主与普通成员看不到这一项，接口也返回 403；版主的审核在前台就地完成）。

### 角色与权限

接口只检查**权限**，角色只是权限的集合（定义在 `app/security.py` 的 `ROLE_PERMISSIONS`，管理台「站点设置」里有只读矩阵）：

| 权限 | 成员 | 版主 | 管理员 | 超级管理员 |
|---|:-:|:-:|:-:|:-:|
| 前台就地审核留言、管理主题与回复、删除聊天消息 | | ✓ | ✓ | ✓ |
| 查看成员列表（含登录地址）、操作日志 | | | ✓ | ✓ |
| 禁言 / 停用、重置口令、增删成员、任免版主（仅限成员与版主） | | | ✓ | ✓ |
| 产品动态、论坛分类、发送广播、测试通道、页面内容（文案与图片） | | | ✓ | ✓ |
| 配置广播通道（Webhook 地址与密钥） | | | | ✓ |
| 修改站点开关 | | | | ✓ |
| 任免管理员 / 超级管理员，处置其他管理员账号 | | | | ✓ |

分级规则（服务端强制，前端只是把做不了的按钮锁住）：角色从低到高为 成员 < 版主 < 管理员 < 超级管理员；
**管理员只能处置、授予比自己低的角色**，看得到但改不了其他管理员与超级管理员；超级管理员不受此限；
不能改自己的角色与状态；系统至少保留一名未停用的超级管理员。

从旧版本升级时，若库里还没有超级管理员，启动时会把**最早创建的一名管理员**自动升为超级管理员（记入操作日志），
其余管理员保持为普通管理员；新部署的初始账号（`seed.py` / Docker bootstrap）直接就是超级管理员。

账号状态：**正常** / **禁言**（能看不能发：留言墙、论坛、网页聊天、SSH 一律拒绝，会话中途禁言下一条即生效）/ **停用**（立即踢下线，网页与 SSH 都不能再登录）。

### 分区

| 分区 | 能做什么 |
|---|---|
| 概览 | 计数、近 14 天新内容趋势、待办清单、最近操作 |
| 留言审核 | 待审 / 已通过 / 已隐藏 筛选 + 类型筛选 + 搜索；照片缩略图；**勾选批量**通过 / 隐藏 / 删除（删除同时删媒体文件） |
| 论坛管理 | 分类增删改（有主题的分类拒绝删除）；主题置顶、锁定、移动分类、删除；回复可在帖子页直接删除 |
| 聊天记录 | 搜索、删除（所有在线网页与地图同步消失） |
| 产品动态 | 新建、编辑、发布/下架、删除；草稿只在管理台可见 |
| 广播与通道 | 配置 Webhook / 短信网关、启停、删除（超级管理员）；连通性测试、查看投递记录 |
| 成员与权限 | 搜索与筛选；改角色、改状态、重置口令（一次性临时口令）、新建成员、手工校正地图位置、移除 |
| 页面内容 | 各页面的标题、导语、按钮、提示语与提问、功能卡片、心情标签、导航与页脚文字，以及 Logo / 主视觉 / 卡片图标 / 横幅图片；关于页的「我们的故事」时间线（每条可配图片、视频、说明，标为里程碑，填写章节即插入章节过场，最多 40 条）。按页面分组编辑，支持上传图片、列表增删排序、逐项恢复默认，**保存即生效**（已打开的页面自动刷新）。默认文案在 `app/services/content.py` |
| 站点设置 | 留言审核、访客留言、开放注册、聊天地图四个开关，**即时生效**，覆盖环境变量初始值（仅超级管理员可改，其他人只读） |
| 操作日志 | 所有管理操作（谁、何时、对什么、做了什么），按类型筛选 |

![管理台](docs/screenshots/admin-overview.png)

### 初始账号

首次初始化（`./scripts/dev.sh`、`scripts/seed.py`、Docker 首次启动）会创建下列账号。
**只在用户名不存在时创建**，重复运行不会覆盖已有账号或口令。

| 用户名 | 显示名 | 角色 | 初始口令 | 地图演示位置 | 何时创建 |
|---|---|---|---|---|---|
| `admin` | 管理员 | ♛ 超级管理员 | `mogan-earth-2026`（`seed.py` 默认）<br>Docker：`MOGAN_ADMIN_PASSWORD`，留空则随机生成 | — | 总是 |
| `lin` | 林 | 成员 | `demo12345` | 杭州 | 演示数据 |
| `zhou` | 周 | 成员 | `demo12345` | 北京 | 演示数据 |
| `chen` | 陈 | 成员 | `demo12345` | 慕尼黑 | 演示数据 |

* 超级管理员的用户名与口令可改：`seed.py --admin <用户名> --password '<口令>'`；Docker 用 `MOGAN_ADMIN_USER` / `MOGAN_ADMIN_PASSWORD`。
* 演示成员：`dev.sh` / `seed.py` 默认创建，加 `--no-demo-users` 跳过；Docker 默认**不**创建，`MOGAN_DEMO_DATA=true` 才创建。
* 演示成员的位置只是占位（来源 `seed`），他们第一次真正登录后会被按 IP 解析的位置覆盖。
* 管理员、版主没有预置账号：在「成员与权限」里新建成员或调整角色（管理员只能由超级管理员任命；管理员可以任命版主）。
* SSH 聊天室使用同一套账号与口令：`ssh -p 2222 <用户名>@<主机>`。

> 这些都是**演示凭据**，对外部署前请：
> 1. 登录 `admin`，右上角头像 →「修改口令」；
> 2. 在「成员与权限」里移除 `lin` / `zhou` / `chen`（他们的留言会保留）；
> 3. 在「站点设置」里按需关闭「开放注册」（或设 `MOGAN_ALLOW_REGISTRATION=false`）。
>
> 全新部署则直接 `python scripts/seed.py --admin 你的账号 --password '强口令' --no-demo-users`。
> 注意 `seed.py` 不会修改已存在账号的口令，对已有数据库重跑它不能"重置"口令。

自我锁定防护：不能修改自己的角色与状态、不能删除自己；系统至少保留一名未停用的超级管理员。

## 4. 界面

| 首页 | 留言墙 |
|---|---|
| ![首页](docs/screenshots/home-light.png) | ![留言墙](docs/screenshots/wall.png) |

| 论坛 | 聊天室（网页 + 终端同房间） |
|---|---|
| ![论坛](docs/screenshots/forum.png) | ![聊天室](docs/screenshots/chat.png) |

| 动态详情（Markdown 渲染） | 广播与订阅 |
|---|---|
| ![动态详情](docs/screenshots/update-detail.png) | ![广播](docs/screenshots/broadcast.png) |

| 管理台 · 留言审核 | 管理台 · 通道配置 |
|---|---|
| ![审核](docs/screenshots/admin-wall.png) | ![通道](docs/screenshots/admin-broadcast.png) |

深色模式跟随系统，也可手动切换（右上角月亮图标）。

---

## 5. 架构

```
┌──────────────────────────── 浏览器 ────────────────────────────┐
│  index.html + app.css + ES 模块（api / ui / views / app）        │
│  无打包、无框架：改一行刷新即生效                                 │
└───────────┬───────────────────────────────┬────────────────────┘
            │ fetch / SSE                    │ WebSocket
┌───────────▼───────────────────────────────▼────────────────────┐
│                     FastAPI（app/main.py）                       │
│                                                                  │
│  routers/    auth admin updates wall forum broadcast chat feed   │
│  services/   media   delivery   chat   sshchat                   │
│  events.py   进程内事件总线（一条总线，三种终端）                  │
└──────┬──────────────────┬──────────────────────┬─────────────────┘
       │                  │                      │
   SQLite(WAL)      data/media/            asyncssh :2222
```

### 为什么这样选

* **FastAPI + SQLite**：无需额外中间件，备份就是复制一个文件。
  团队门户的写入量（每天几十条）远低于 SQLite 的能力上限。
* **前端不打包**：没有 `node_modules`、没有构建等待、没有版本错配。
  代码按职责分成 4 个 ES 模块，浏览器原生支持。
* **一条事件总线**：网页 SSE、网页 WebSocket、SSH 终端都订阅 `events.bus`，
  所以"终端能看到网页消息"不是特例逻辑，而是同一套机制的自然结果。
* **通道适配器**：新增短信服务商或 IM 平台 = 新增一个类 + 注册，不改路由和数据库。

更细的边界与取舍见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 6. 目录

```
mogan-home/
├── app/
│   ├── main.py            # 应用装配、生命周期、静态资源与媒体服务
│   ├── config.py          # 全部配置（环境变量 + 默认值）
│   ├── db.py              # SQLite 访问层（4 个函数 + JSON 辅助）
│   ├── schema.sql         # 唯一事实来源：建表语句
│   ├── security.py        # 口令哈希、会话、鉴权依赖
│   ├── models.py          # 请求/响应模型
│   ├── events.py          # 进程内事件总线
│   ├── routers/           # 按业务域拆分，一个文件一个域（admin.py = 管理台接口）
│   ├── services/          # 可复用能力：媒体、投递、聊天、SSH
│   └── web/               # 前端（index.html + assets，含 admin.js 管理台）
├── scripts/               # dev.sh 启动、seed.py 初始化、bootstrap.py 容器首启、build_earth.py 地图数据
├── deploy/                # systemd / nginx / 环境变量示例、docker-entrypoint.sh、docker.env.example
├── Dockerfile             # 运行镜像（非 root、/data 卷、健康检查）
├── docker-compose.yml     # 一条命令部署
├── tests/                 # 153 个用例
└── data/                  # 运行时生成：数据库、媒体、密钥（已 gitignore）
```

---

## 7. 配置

全部通过环境变量，见 [deploy/mogan-home.env.example](deploy/mogan-home.env.example)。
生产环境**必须**设置的两项：

```bash
MOGAN_PUBLIC_URL=https://home.example.org   # RSS 与分享链接要用
MOGAN_SECRET_KEY=$(python -c "import secrets;print(secrets.token_urlsafe(48))")
```

常用开关：

| 变量 | 默认 | 说明 |
|---|---|---|
| `MOGAN_PORT` | 8088 | HTTP 端口 |
| `MOGAN_SSH_PORT` | 2222 | 终端聊天室端口；设为 `MOGAN_SSH_ENABLED=false` 可关闭 |
| `MOGAN_DATA_DIR` | `./data` | 数据库、媒体、密钥目录 |
| `MOGAN_WALL_REVIEW` | true | 留言墙是否审核 |
| `MOGAN_WALL_GUEST` | true | 是否允许未登录访客留言 |
| `MOGAN_ALLOW_REGISTRATION` | true | 是否开放注册 |
| `MOGAN_MAX_UPLOAD_MB` | 64 | 单个照片 / 音视频上限 |
| `MOGAN_GEO_HOME` | `30.56,119.87,莫干山` | 内网地址成员在地图上的位置 |
| `MOGAN_TZ` | `Asia/Shanghai` | SSH 聊天室消息时间戳的显示时区（当天显示 时:分:秒，更早的带 月-日） |
| `MOGAN_GEOIP_DB` | 空 | MaxMind GeoLite2-City.mmdb 路径（离线定位，需 `pip install maxminddb`） |
| `MOGAN_GEOIP_URL` | 空 | 在线定位接口模板，如 `https://ipwho.is/{ip}`；**会把成员 IP 发给第三方** |
| `MOGAN_TRUST_PROXY` | false | 反代后置 true，按 `X-Real-IP` 取真实地址 |

留言审核、访客留言、开放注册三项环境变量只是**初始值**，管理台改过后以管理台为准。

### 聊天室地图的定位

按成员**最近一次登录**（网页登录、打开聊天室、SSH 接入）的来源 IP 解析，顺序：
内网 / 本机地址 → `MOGAN_GEO_HOME`；否则本地 mmdb；否则在线接口；都没有则**不显示**（不猜）。
坐标在写库前粗化到 0.1°（约 10 km），地图接口不返回 IP；IP 只有管理员在成员列表里能看到。
走 VPN 的同事可由管理员手工校正位置，手工值不会被之后的登录覆盖。地图本身是内置的 Natural Earth 点阵
（`scripts/build_earth.py` 生成），不请求任何外部瓦片。

---

## 8. 部署

> 线上实例（阿里云 `share-storage`，`47.107.61.86`）的实际目录布局、一键发版脚本与回滚步骤见 [docs/DEPLOY.md](docs/DEPLOY.md)；本地一条命令：`.\scripts\deploy.ps1`。

### 8.1 Docker（推荐）

```bash
cp deploy/docker.env.example .env      # 至少改 MOGAN_PUBLIC_URL；可设 MOGAN_ADMIN_PASSWORD
docker compose up -d --build
docker compose logs mogan-home          # 未设口令时，初始管理员口令打印在这里
```

打开 `MOGAN_PUBLIC_URL`（默认 <http://localhost:8088>），SSH 聊天室在 2222 端口。

> **构建卡在 `load metadata for docker.io/library/python:3.12-slim`、报 `i/o timeout`？**
> 这台机器连不上 Docker Hub（常见于 DNS 污染，`registry-1.docker.io` 被解析到无关地址）。
> 在 `.env` 里启用镜像源后重新构建即可，不需要改 Dockerfile：
>
> ```bash
> PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.12-slim   # 或 docker.1ms.run/library/python:3.12-slim
> PIP_MIRROR=https://mirrors.aliyun.com/pypi/simple/
> ```
>
> 不用 compose 时：`docker build --build-arg PYTHON_IMAGE=... --build-arg PIP_MIRROR=... -t mogan-home .`。
> 公共镜像源会不定期失效，换一个即可；也可以在 Docker 守护进程里配置 `registry-mirrors`，对所有镜像生效。

| 要点 | 说明 |
|---|---|
| 数据 | 全部在命名卷 `mogan-data`（容器内 `/data`）：SQLite、媒体、会话密钥、SSH 主机密钥 |
| 首次启动 | 空库才初始化：用 `MOGAN_ADMIN_PASSWORD` 建管理员；未设置则随机生成，打印到日志并存于 `/data/initial-admin-password`（0600，改密后删除）。已有数据时**绝不**改动任何口令 |
| 演示数据 | `MOGAN_DEMO_DATA=true` 才创建 lin / zhou / chen（公开口令），默认关闭 |
| 暴露范围 | `MOGAN_BIND` 控制宿主机监听地址：`127.0.0.1`（只给本机反代）、Tailscale 地址（只在 tailnet 可见）或 `0.0.0.0` |
| SSH 命令展示 | 容器里监听 `0.0.0.0`，聊天页展示的地址取 `MOGAN_SSH_PUBLIC_HOST`，留空则取 `MOGAN_PUBLIC_URL` 的主机名 |
| 离线定位 | 把 `GeoLite2-City.mmdb` 放进 `./geoip/`，取消 compose 里对应挂载的注释，并设 `MOGAN_GEOIP_DB=/geoip/GeoLite2-City.mmdb`（镜像已含 maxminddb） |
| 升级 | `git pull && docker compose up -d --build`；老库启动时自动补列，数据与账号保留（见 8.3） |
| 停机 | `stop_grace_period: 15s` 配合 uvicorn `--timeout-graceful-shutdown 10`，长连接不会让 `docker stop` 挂住 |

备份（SQLite 在线一致性备份 + 媒体）：

```bash
docker compose exec mogan-home python -c "import sqlite3;s=sqlite3.connect('/data/mogan_home.db');d=sqlite3.connect('/data/backup.db');s.backup(d)"
docker run --rm -v mogan-home_mogan-data:/data -v "$PWD":/out alpine tar czf /out/mogan-backup.tgz -C /data backup.db media
```

放在 nginx 后面时：`MOGAN_BIND=127.0.0.1`、`MOGAN_TRUST_PROXY=true`，nginx 配置沿用 `deploy/nginx.conf.example`。

镜像以非 root（uid 10001）运行，自带 `HEALTHCHECK`（`/health`）。

### 8.2 systemd（不用容器）

```bash
# 1) 代码与依赖
sudo useradd -r -s /usr/sbin/nologin mogan
sudo mkdir -p /opt/mogan-home /var/lib/mogan-home
sudo rsync -a --exclude data ./ /opt/mogan-home/
cd /opt/mogan-home && sudo -u mogan python3 -m venv .venv
sudo -u mogan .venv/bin/pip install -r requirements.txt

# 2) 初始化（生产不要建演示成员）
sudo -u mogan .venv/bin/python scripts/seed.py \
     --admin admin --password '强口令' --no-demo-users

# 3) 服务
sudo cp deploy/mogan-home.env.example /etc/mogan-home.env   # 改成生产值
sudo cp deploy/mogan-home.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now mogan-home

# 4) 反代（SSE 必须关缓冲，见示例）
sudo cp deploy/nginx.conf.example /etc/nginx/conf.d/mogan-home.conf
```

备份就是备份 `data/` 目录（SQLite + 媒体）。建议每天 `sqlite3 ... ".backup"` 到别处。

> 注意：SSE 与 WebSocket 是长连接，uvicorn 默认会**无限等待**连接关闭，
> 导致 `systemctl restart` 挂住。示例单元里已加 `--timeout-graceful-shutdown 10`，
> 自己写启动命令时别漏。

---

### 8.3 升级（保留数据与已有账号）

代码与数据是分开的：所有运行数据都在 `data/`（Docker 里是卷 `mogan-data`），已被 git 忽略，`git pull` 不会碰它。

| `data/` 里的文件 | 内容 |
|---|---|
| `mogan_home.db` | 全部账号（口令哈希、角色、状态、位置）、留言墙、论坛、聊天、广播、站点设置、操作日志 |
| `media/` | 上传的照片、语音、视频 |
| `secret.key` | 会话密钥：保留它，升级后大家不用重新登录 |
| `ssh_host_key` | SSH 主机密钥：保留它，终端不会报"主机密钥已改变" |

```bash
# 1) 备份（服务运行中也安全）
sqlite3 data/mogan_home.db ".backup data/backups/before-update-$(date +%Y%m%d-%H%M).db"
tar czf data/backups/media-$(date +%Y%m%d-%H%M).tgz -C data media
# 2) 新代码与依赖
git pull && .venv/bin/pip install -r requirements.txt
# 3) 重启服务（systemd：sudo systemctl restart mogan-home）
```

新版本启动时只做"加表、加列"这类向后兼容的变更，不删除、不改写已有数据；
从 v1.1 升到 v1.2 时会把最早创建的管理员升为超级管理员（见 §3）。

**线上不要做：** `./scripts/dev.sh --reset`（删除整个 `data/`）、`docker compose down -v`（删除数据卷）、
删除 `secret.key` / `ssh_host_key`、对生产库运行 `seed.py`（会补建演示成员与示例内容）。

**回滚：** 停服务 → `git checkout <上一个版本>` → 仅当数据确实被破坏时才用备份覆盖 `data/mogan_home.db` → 启动。

## 9. 扩展指南

### 增加一个广播通道（例如短信服务商 A）

```python
# app/services/delivery.py
class ProviderA(BroadcastProvider):
    key = "provider_a"
    kind = "sms"          # inapp / im / sms 三选一

    def configured(self) -> bool:
        return bool(self.config.get("url") and self.config.get("key"))

    async def send(self, message, target):
        if not self.configured():
            return DeliveryResult("skipped", "未配置")
        # ... 调服务商接口
        return DeliveryResult("sent", "HTTP 200")

PROVIDERS[ProviderA.key] = ProviderA
```

后端在「广播」页新建通道（key 填 `provider_a`）即可使用，前端自动出现订阅开关。

### 增加一个业务模块

1. 新建 `app/routers/xxx.py`，写 `router = APIRouter(prefix="/api/xxx")`
2. 在 `app/main.py` 的 `create_app()` 里 `app.include_router(xxx.router)`
3. 在 `app/web/assets/js/views.js` 加一个 `renderXxx()`，在 `app.js` 的 `ROUTES` 加一行

不需要动数据库迁移框架：`schema.sql` 用 `CREATE TABLE IF NOT EXISTS`，
新增表直接追加，启动时自动建。

### 换成 PostgreSQL

只改 `app/db.py` 里的 `_connect / get_db / init_db` 与 `schema.sql` 的类型声明；
业务代码只依赖 `query_all / query_one / insert / execute` 四个函数。

---

## 10. 测试

```bash
source .venv/bin/activate
pytest -q
```

当前 **153 个用例**，覆盖：

* 账户：注册、登录、口令哈希、会话过期、改密后旧会话失效
* 动态：草稿不外泄、发布状态机、RSS、slug 冲突、**发布触发实时事件**
* 留言墙：访客实名、审核流、点赞幂等、媒体类型与魔数校验、路径穿越
* 论坛：分类统计、浏览计数、锁定后拒回、仅管理员置顶
* 广播：**未配置通道必须 skipped 而非 sent**、无订阅者跳过、重复发送拦截
* SSE / 总线：帧格式、慢消费者丢弃策略
* SSH：真实 TCP 连接、错误口令拒绝、**`/quit` 只关会话不杀进程**、两个会话互通
* 管理台：普通成员访问 403、不能撤销自己的管理员、不能删掉最后一个管理员、删成员后内容保留
* 权限：管理台只对管理员 / 超级管理员开放，版主可前台就地审核但进不了管理台；禁言后三处都不能发言；停用立即踢线且口令错误时仍返回 401
* 留言墙 v1.1：照片类型与魔数、SVG 拒收、`audio/webm` 不被误判为视频、批量审核写审计、删除连带删媒体、站点开关即时生效
* 地图：内网落"家"、公网无来源不瞎猜、在线结果粗化且缓存、手工位置不被覆盖、IP 不外泄、`X-Forwarded-For` 伪造无效
* 角色分级：管理员不能改站点开关与通道配置、只能授予 / 处置比自己低的角色，超级管理员可任免管理员
* 迁移：v1.0 老库启动时自动补列；v1.1 老库自动指定最早的管理员为超级管理员（幂等、写审计）
* Docker：首启用给定 / 生成的口令建管理员且口令文件为 0600、**已有数据时不覆盖口令**、SSH 展示地址不出现 0.0.0.0、Dockerfile 只引用存在的文件、compose 传入的变量都被应用读取
* 前端：index 引用的每个资源都可取到、模块 import 目标存在、CSS 括号配平

测试使用独立临时数据目录（`tests/conftest.py` 强制覆盖 `MOGAN_DATA_DIR`），
不会碰到开发数据。

---

## 11. 已知边界

诚实说明，避免误用：

* **单进程**。事件总线在进程内，多副本部署需要换 Redis/NATS（接口不变）。
* **短信/IM 未内置服务商**。只提供通用 HTTP 适配器，凭据与模板由运营填写；
  未配置时投递结果为 `skipped` 并在后台明示，绝不假装已发送。
* **媒体不做转码**。按上传原样存储，依赖浏览器 `MediaRecorder` 产出 webm；
  Safari 老版本可能录制失败，此时会给出提示而不是静默失败。
* **定位只到城市级，且依赖 IP**。VPN、移动网络出口会让人"出现在别的城市"；
  默认未配置任何定位来源时，只有内网成员会出现在地图上。
* **界面文案以中文为主**，导航与页头配有英文副标题；尚未做完整的多语言切换。
* **审核是人工的**。没有自动内容识别——团队门户规模下，人比模型更合适。
* **SSH 仅密码认证**，未开放公钥上传（避免任意公钥入驻）。
  如需公钥，应由管理员侧导入而不是让用户自助上传。
* **不做多租户**。这是内部团队门户，账号即成员；多租户属于主平台的能力。

---

## 12. 许可

内部项目，未附开源许可。如需对外发布请先补充 LICENSE。