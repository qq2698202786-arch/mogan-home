# 架构与设计取舍

这份文档记录"为什么这样做"，而不是"做了什么"——后者读代码即可。
每条都附上了它规避的具体失败模式；没有对应失败模式的设计，就是过度设计。

---

## 1. 分层

```
浏览器
  └─ app/web/            index.html · app.css · js/{api,ui,views,app}.js
        │  fetch JSON / SSE / WebSocket
FastAPI
  ├─ routers/            鉴权与参数校验（薄）
  ├─ services/           业务能力（媒体、投递、聊天、SSH）
  ├─ events.py           进程内事件总线
  └─ db.py + schema.sql  数据访问与结构
```

**规则**：`routers` 不写业务逻辑，`services` 不依赖 FastAPI 的 Request/Response。
好处是 `services` 可以被 CLI、定时任务复用，也可以脱离 HTTP 直接测试。
（SSH 聊天室就是这条规则的直接受益者：它复用 `services/chat.py`，一行 HTTP 代码都没有。）

---

## 2. 数据模型

七组表，全部在 `app/schema.sql`：

| 组 | 表 | 说明 |
|---|---|---|
| 账户 | `users` `sessions` | 口令 PBKDF2；会话只存 token 的 SHA-256；`status` 正常/禁言/停用；城市级位置 |
| 管理 | `audit_log` `site_settings` `geo_cache` | 审计只追加；运行时开关；IP 解析缓存（含失败缓存） |
| 动态 | `updates` | `status` 只有 draft / published 两态 |
| 留言墙 | `wall_posts` `wall_likes` | 点赞用联合主键保证一人一次 |
| 论坛 | `forum_categories` `forum_threads` `forum_replies` | 回复计数冗余在主题上 |
| 聊天 | `chat_messages` | `source` 区分 web / ssh |
| 广播 | `broadcast_channels` `broadcast_messages` `broadcast_deliveries` `broadcast_subscriptions` | 投递结果逐通道落库 |

### 为什么时间统一存 UTC ISO 字符串

SQLite 没有时区类型。存本地时间，跨时区部署就会集体错位；
存 `datetime('now')` 生成的 `YYYY-MM-DD HH:MM:SS`，又和 Python 的
`isoformat()`（带 `+00:00`）无法直接比较——这两种格式混用会导致
"最近 5 分钟"永远查不到数据。所以全程只用一种：`2026-11-30T03:15:00+00:00`。

### 为什么冗余 `reply_count` / `likes`

论坛列表要显示回复数、留言墙要显示点赞数，若每次都 `COUNT(*)` 子查询，
列表页会退化成 N+1。写路径上同步维护计数，读路径只做单表扫描。
代价是计数可能漂移——因此提供 `scripts/` 下的校验思路，且计数只用于展示，
不参与任何权限判断。

---

## 3. 事件总线：一条总线，三种终端

```
             ┌──────────────┐
  网页 SSE ──┤              │
  网页 WS  ──┤  events.bus  ├── publish(kind, payload)
  SSH 终端 ──┤              │
             └──────────────┘
```

`EventBus` 是一个 `set[asyncio.Queue]`。发布时对每个订阅者 `put_nowait`，
队列满则丢最旧的一条再放新的。

**为什么丢最旧而不是阻塞**：一个卡住的浏览器标签不应该让所有人的广播卡住。
丢事件的代价是某条通知没弹出来，而前端在切页时会重新拉列表——最终一致。

**为什么不上 Redis**：单进程部署时引入 Redis 只会增加一个故障点。
接口只有 `publish` / `subscription` 两个方法，真要横向扩展时替换实现即可，
调用方不需要改。

**SSH 与网页互通不是特例逻辑**：SSH 会话订阅同一个 bus，网页消息发布后
自然出现在终端；终端发布后自然出现在网页。没有"桥接"，因为只有一个源头。

---

## 4. 广播投递：适配器 + 绝不假成功

```
broadcast_messages ──dispatch()──► 每个 channel
                                      ├─ InAppProvider   → 事件总线
                                      ├─ WebhookProvider → HTTP（飞书/钉钉/Slack 格式）
                                      └─ SmsProvider     → 可配置 HTTP 网关
```

三条硬规则：

1. **未知通道 = failed**，不是静默忽略。数据库中 `kind` 不在已知集合时，
   投递结果记 `failed` 并附原因。
2. **未配置 = skipped**，不是 sent。短信没填网关却返回成功，
   是最危险的一类错误——运营会以为通知已经发出去了。
3. **单通道失败不中断其他通道**。广播的价值是"至少有一条送到"。

`channel.key` 与 `channel.kind` 必须分开：
`key` 是运营自定义标识（`wecom`、`hook`），`kind` 才是协议种类（`im`、`sms`）。
早期版本只按 `kind` 查表，导致自定义 key 全部落到"未知类型"——
这是测试 `test_channel_without_subscribers_is_skipped` 抓出来的真实缺陷。

### 接一个新通道

```python
class ProviderA(BroadcastProvider):
    key = "provider_a"
    kind = "sms"
    async def send(self, message, target) -> DeliveryResult: ...
PROVIDERS["provider_a"] = ProviderA
```

不动路由、不动表结构、不动前端。前端会自动把新通道渲染成订阅开关。

---

## 5. SSH 终端聊天室

### 认证

复用门户账号：`SSHServer.validate_password` 查 `users` 表并校验 PBKDF2。
用户名不存在时**仍执行一次等价耗时的哈希**，避免通过响应时间枚举账号。
未开放公钥认证——任意用户上传公钥等于给出一个长期后门。

### 行编辑

SSH 客户端把终端设为 raw 模式，服务端拿到的是逐字节流。所以：

* `set_echo(False)` 关掉服务端回显，自己回显，避免字符打两遍；
* 自实现退格、`Ctrl-U` 清行、`Ctrl-C` 取消、`Ctrl-D` 退出；
* 收到别人消息时先 `\r\x1b[2K` 清行，打印消息，再把当前输入缓冲重绘出来。

### 一个必须记住的坑

`/quit` 最初实现为 `raise SystemExit`。这个协程跑在 uvicorn 的事件循环里，
`SystemExit` 属于 `BaseException`，不会被 `except Exception` 拦住，
直接冒泡到 loop —— **任何用户敲 `/quit` 都会让整个门户进程退出**。

现在改成返回布尔值表示"结束本次会话"，并补了回归用例
`test_quit_closes_only_that_session`：退出后必须还能建立新连接。

教训：协程里永远不要用 `SystemExit` / `sys.exit()` 表达"我要退出"，
用返回值或专用异常类型。

### 主机密钥

首次启动生成并写入 `data/ssh_host_key`（0600）。必须持久化，
否则每次重启客户端都会报"远程主机密钥已更改"，用户会分不清是升级还是被劫持。
网页上展示指纹，供首次连接时人工核对。

---

## 6. 媒体上传

* 落盘用随机名（`token_urlsafe(16)`），原始文件名不参与路径；
* MIME 白名单 + **魔数嗅探**双重校验。只信 `Content-Type` 等于让攻击者
  上传任意文件并让服务器以该类型返回；
* 回源时按扩展名给 `Content-Type`，并附 `X-Content-Type-Options: nosniff`
  与严格的 `Content-Security-Policy`；
* 路径解析只允许 `data/media` 一层内的普通文件，`..%2F` 之类直接 404。

未做转码：`MediaRecorder` 产出 webm，Safari 老版本录制会失败并给出提示，
而不是生成一个坏文件。

---

## 7. 会话与口令

* PBKDF2-HMAC-SHA256，24 万次迭代，随机 16 字节盐，哈希串自带算法前缀，
  将来换算法不需要迁移数据；
* 会话 token 32 字节随机，库里只存 SHA-256；Cookie 为 `HttpOnly` + `SameSite=Lax`，
  HTTPS 下自动加 `Secure`；
* 改密后删除该用户全部会话——一处泄露不应长期有效；
* 登录失败不区分"用户不存在"与"口令错误"。

**已知未做**：CSRF token。当前依赖 `SameSite=Lax` + JSON Content-Type
（跨站表单无法构造 `application/json` 请求）。若将来支持跨域前端，必须补 CSRF。

---

## 8. 前端

没有构建步骤是刻意选择：

* 改一行 CSS/JS 刷新即生效，不需要等打包；
* 没有 `node_modules`，也没有"构建产物与源码不一致"的问题；
* 部署就是把目录拷过去。

代价是没有类型检查与 tree-shaking。以本项目的规模（4 个模块、约 2000 行），
这个代价远小于维护一套构建链的成本。

**渲染方式**：`innerHTML` + 模板字符串。所有用户内容必须过 `esc()`
或 `mdLite()`（内部先转义再套 Markdown），不允许把外部字符串直接拼进 HTML。

**路由**：hash 路由（`#/forum/t/12`）。刷新与分享不需要服务端配合，
部署在任何静态主机或反代后面都能工作。

**布局**：`.main` 是 `flex-direction: column`，聊天页用 `flex: 1` 吃掉剩余高度。
早期用 `calc(100vh - 212px)`，页头文案换行就会把输入框挤出视口——
固定魔法数字在响应式布局里迟早会错。

---

## 9. 测试策略

不追求覆盖率数字，而是**每个用例对应一类真实失败**：

| 用例 | 对应的失败 |
|---|---|
| `test_draft_is_hidden_from_public` | 草稿被当成正式内容发出去 |
| `test_unconfigured_channel_reports_skipped_not_sent` | 通知没发出去却显示成功 |
| `test_quit_closes_only_that_session` | 一个用户把整个服务弄挂 |
| `test_media_rejects_content_type_mismatch` | 伪造 MIME 上传任意文件 |
| `test_publishing_emits_realtime_event` | 实时通知静默失效（同步路由拿不到事件循环） |
| `test_every_referenced_asset_exists` | 前端重命名文件后 404 |
| `test_expired_session_is_rejected` | 过期会话仍可访问 |

SSH 用真实 TCP 连接测（`asyncssh` 客户端），不是 mock——
认证、PTY、行编辑任何一环断了，单测都发现不了。

**隔离**：`conftest.py` 强制覆盖 `MOGAN_DATA_DIR`。
用 `setdefault` 时，开发者若先 `source` 了含该变量的环境脚本，
测试会直接跑在开发库上并清空它（本项目真实踩过）。

---

## 9.1 优雅停机

SSE 与 WebSocket 是长连接，uvicorn 默认无限等待连接关闭，
`systemctl restart` 会一直挂到有人关掉浏览器标签。
启动命令必须带 `--timeout-graceful-shutdown`（示例给了 10 秒）。

这是运维层面的坑，代码里看不出来，所以写进文档。

## 10. 可扩展点

| 想做的事 | 改哪里 | 不用动 |
|---|---|---|
| 新增广播通道 | `services/delivery.py` 加类 + 注册 | 路由、表、前端 |
| 新增业务模块 | 新增 router + 在 `main.py` include + 前端加视图 | 其他模块 |
| 新增后台能力 | 在 `routers/admin.py` 加接口 + `admin.js` 加分区 | 前台页面 |
| 换数据库 | `db.py` 四个函数 + `schema.sql` 类型 | 全部业务代码 |
| 多副本部署 | 用 Redis/NATS 实现同名的 `publish`/`subscription` | 所有调用方 |
| 换成带构建的前端 | 替换 `app/web`，保留 `/api/*` 契约 | 后端 |

---

## 10.1 管理台

管理台是**独立页面**（`#/admin`）而不是散在前台的按钮，原因有二：

1. 权限边界可见。所有"改别人东西"的操作集中在 `routers/admin.py`，
   一眼能看全哪些能力只属于管理员；若散落在各业务路由里，
   新增接口时很容易漏掉 `require_admin`。
2. 前台可以做得更干净。普通成员看不到任何管理元素，
   而不是"按钮存在但点了 403"。

两条自我锁定防护写在接口里而不是前端：

* 不能撤销自己的管理员权限；
* 系统至少保留一名（v1.2 起：超级）管理员。

前端也做了对应隐藏，但**真正的保证在服务端**——前端只是减少误操作。

## 10.2 v1.1：权限、地图与云海

**权限而非角色。** 接口统一写 `Depends(require_perm("content.moderate"))`，
角色 → 权限的映射只在 `security.ROLE_PERMISSIONS` 一处。新增"只管广播的运营"
这类角色只需改这张表。前端拿 `/api/auth/me` 返回的 `permissions` 决定显示哪些入口，
但它只是减少误操作——每个接口都在服务端重新校验。

**超级管理员与管理员（v1.2）。** `admin` 拿走三项站点级权限
（`settings.manage`、`channels.manage`、`admins.manage`），这三项只属于 `superadmin`。
成员管理按 `ROLE_RANK` 分级：`can_manage_role(actor, role)` 要求目标角色低于自己，
持有 `admins.manage` 时不受此限；授予角色同理（`assignable_roles`）。
老库没有超级管理员时，`db._ensure_superadmin` 把最早的未停用管理员升级，并写一条操作日志。

**禁言与停用的生效时机。** 停用会删除该成员全部会话，`resolve_session` 再拦一道；
禁言不踢线，但 WebSocket 与 SSH 每条消息都重新读取账号状态，
所以"会话期间被禁言"下一条消息就生效，而不是等到重新登录。

**审计在同一事务里写。** `audit.record(..., conn=conn)` 与业务写入共用连接：
审核成功但日志没写上（或反过来）的情况不会出现。

**运行时开关与环境变量分离。** `services/sitecfg.py` 存在 `site_settings` 表里，
未设置的键回落到环境变量。端口、目录、密钥这类需要重启的配置仍只在环境变量里。

**加列迁移。** `CREATE TABLE IF NOT EXISTS` 对已有表无效，所以新列登记在
`db.ADDED_COLUMNS`，启动时 `ALTER TABLE ADD COLUMN` 补齐。只允许向后兼容的加列。

**定位的隐私边界写在代码里。** 坐标写库前粗化到 0.1°；地图接口不含 IP；
默认不调用任何外部服务。`X-Forwarded-For` 只在 `MOGAN_TRUST_PROXY=true` 时读取，
而且取 `X-Real-IP` 或**最后一跳**——第一项是客户端自己可以伪造的。

**地图不依赖瓦片。** 陆地是预生成的 1° 位图（约 11 KB，`earth-data.js`），
canvas 画点阵、DOM 叠加图钉与气泡。气泡用 DOM：文字可选中、跟随主题、数量有上限
（最新 6 条完整、14 条可见），邻近城市的气泡按新旧顺序向上避让并画引线。

**云海只动 transform。** 一个 rAF 驱动全部云朵，只改合成层属性；页面隐藏时停止，
`prefers-reduced-motion` 时静止，且始终有"列表"视图作为无动画的等价视图。

## 11. 明确的非目标

* **多租户**：账号即团队成员，没有租户隔离语义。这属于主平台的能力。
* **自动内容审核**：团队规模下人工审核更准确，也避免误杀。
* **富文本编辑器**：论坛只需要代码块与粗体，Markdown 子集足够。
* **移动 App**：响应式网页已覆盖。
* **消息持久化队列**：门户的通知允许丢，重要的是别拖垮发布方。