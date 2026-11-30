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
| **留言墙** | 文字 / 语音 / 视频寄语，团队情感连接 | 浏览器内录制，音视频先审后发 |
| **技术论坛** | 架构讨论、踩坑记录、接口约定 | 分类 + 主题 + 回复，轻量 Markdown |
| **聊天室** | 实时沟通，**支持 `ssh` 从终端进入** | 网页与终端共用一条消息流 |
| **广播** | 全员通知，可订阅短信 / 企业微信 | 通道适配器可插拔，未配置绝不假成功 |
| **管理台** | 内容审核、发布、通道配置、成员管理 | 独立页面，仅管理员可见；接口层同样鉴权 |

最有辨识度的是第三项：`ssh -p 2222 你的用户名@主机`，用门户同一套账号口令登录，
进入一个行编辑聊天室。网页里发的消息会实时出现在终端里，反过来也一样。

---

## 2. 五分钟跑起来

```bash
cd mogan-home
./scripts/dev.sh
```

打开 <http://127.0.0.1:8088>，用 `admin` / `mogan-earth-2026` 登录。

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

地址：<http://127.0.0.1:8088/#/admin>。登录后点右上角头像 →「管理台」，导航栏也会出现「管理」（**仅管理员可见**，普通成员看不到这一项，接口也返回 403）。

| 分区 | 能做什么 |
|---|---|
| 概览 | 成员/动态/主题/留言计数；待办清单（待审留言、动态草稿、未配置通道、投递异常） |
| 产品动态 | 新建、编辑、发布/下架、删除；草稿只在管理台可见 |
| 留言审核 | 待审 / 已通过 / 已隐藏 三态筛选，通过、隐藏、删除，可直接查看语音视频 |
| 论坛管理 | 置顶、锁定、删除主题（回复级联删除） |
| 广播与通道 | 配置 Webhook / 短信网关、连通性测试、启停、删除；查看投递记录 |
| 成员 | 升/降管理员、移除成员（其内容保留，作者置空） |

![管理台](docs/screenshots/admin-overview.png)

初始账号由 `scripts/seed.py` 创建：

| 角色 | 用户名 | 口令 |
|---|---|---|
| 管理员 | `admin` | `mogan-earth-2026` |
| 成员 | `lin` / `zhou` / `chen` | `demo12345` |

> 这是**演示凭据**。对外部署前请执行
> `python scripts/seed.py --admin 你的账号 --password '强口令' --no-demo-users`
> 重新初始化，并关闭公开注册（`MOGAN_ALLOW_REGISTRATION=false`）。

两条自我锁定防护：不能撤销自己的管理员权限；系统至少保留一名管理员。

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
├── scripts/               # dev.sh 启动、seed.py 初始化
├── deploy/                # systemd / nginx / 环境变量示例
├── tests/                 # 93 个用例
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
| `MOGAN_MAX_UPLOAD_MB` | 64 | 单个音视频上限 |

---

## 8. 部署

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

当前 **93 个用例**，覆盖：

* 账户：注册、登录、口令哈希、会话过期、改密后旧会话失效
* 动态：草稿不外泄、发布状态机、RSS、slug 冲突、**发布触发实时事件**
* 留言墙：访客实名、审核流、点赞幂等、媒体类型与魔数校验、路径穿越
* 论坛：分类统计、浏览计数、锁定后拒回、仅管理员置顶
* 广播：**未配置通道必须 skipped 而非 sent**、无订阅者跳过、重复发送拦截
* SSE / 总线：帧格式、慢消费者丢弃策略
* SSH：真实 TCP 连接、错误口令拒绝、**`/quit` 只关会话不杀进程**、两个会话互通
* 管理台：普通成员访问 403、不能撤销自己的管理员、不能删掉最后一个管理员、删成员后内容保留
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
* **审核是人工的**。没有自动内容识别——团队门户规模下，人比模型更合适。
* **SSH 仅密码认证**，未开放公钥上传（避免任意公钥入驻）。
  如需公钥，应由管理员侧导入而不是让用户自助上传。
* **不做多租户**。这是内部团队门户，账号即成员；多租户属于主平台的能力。

---

## 12. 许可

内部项目，未附开源许可。如需对外发布请先补充 LICENSE。