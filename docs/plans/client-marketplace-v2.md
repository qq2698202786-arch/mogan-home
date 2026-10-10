# GeoNexus 工具链总体方案：登记 · 插件市场 · 轻客户端 · GeoMCP V2

**状态**：方案稿（待批准后开工）
**范围**：GeoNexus-SDK（`core/`）+ GeoNexus-Platform（`tmp/platform-repo`）+ 新客户端（SPA）
**决策依据**：2026-10 会话确认 —— ① 登记工具＝CLI 向导＋平台复用同一核心；② 客户端＝Web SPA（可嵌入工作台）；③ 客户端 v1 **含 LLM 会话面板**；④ 插件/市场＝**pip entry-points**；⑤ GeoMCP V2 **本轮做完整**（含联邦与成本模型）。

---

## 0. 现状结论（完成度评估摘要）

协议与执行面**已完成且冻结**（v1.0：六个方法、错误码登记、HTTP+stdio 双传输、一致性向量套件、合同门控 2000、配方门控 2005、节点委托、产物回传 `/artifact`）。
缺口恰好四块：**登记不轻**（每种源一套 flag，无探测/引导）、**装不上**（无插件打包/安装/市场）、**没有自己的客户端**（地图+技能+会话）、**V2 未接线**（ContractGate/下推/联邦停在模型与原型）。
本方案只补这四块，不动冻结面。

## 1. 目标架构

```
                        ┌───────────────────────────────────────────────┐
                        │            公共产品市场（registry 扩展）          │
                        │  条目类型: card / recipe / skill / **plugin**    │
                        │  字段: 安装引用(pip 名或 URL) · sha256 · 审批状态   │
                        └───────────────▲───────────────▲───────────────┘
                                        │ 发布           │ 浏览/安装(经审批)
   ┌───────────────┐   geo.* (JSON-RPC) │               │
   │  轻客户端 SPA  │◄───────────────────┤               │
   │  地图: Cesium /│   ┌────────────────┴───────────────┴─────────┐
   │  MapLibre/Leaflet│  │              GeoNode（能力节点）          │
   │  技能面板·运行面板│  │  GeoCardRegistry · SkillRegistry          │
   │  LLM 会话面板   │  │  LocalRuntime · GeoMCPServer(+V2 接线)     │
   │  (工具=geo.*)   │  │  插件加载器: pip entry-points 发现          │
   └───────┬───────┘  └────────────────▲──────────────────────────┘
           │ 嵌入(同包复用)              │ 登记向导核心(共享库)
   ┌───────▼───────────────────────────┴──────────────────────────┐
   │                 GeoNexus-Platform（BFF + 前端）                 │
   │  工作台 /workbench/studio 嵌入客户端核心 · 后台「登记/市场」页     │
   │  approvals(审批) · quotas · audit —— 安装与登记都走这里          │
   └──────────────────────────────────────────────────────────────┘
```

两条插件平面（市场条目带 `plane` 字段区分）：
- **服务端平面（Python，pip entry-points）**：数据连接器、算子、模型、算力声明 → 节点启动时加载。
- **客户端平面（JS，渲染器/面板插件）**：地图引擎（Cesium/MapLibre/Leaflet）、图层渲染器、结果查看器 → SPA 启动时按清单加载。"通过 skill 使用 Cesium/GeoLibre"落在这一平面：渲染能力本身是可安装插件。

## 2. 工作包 W1：轻量登记（CLI 向导 + 平台同核）

新增共享库 `geonexus/register/`（探测→建卡→校验→提交四段式，纯函数、可测试）：

| 阶段 | 行为 |
|---|---|
| 探测 probe | 输入 URL/路径 → 依次试：OGC `conformance`+`collections`、STAC `catalog/collection`、WMS/WMTS GetCapabilities、文件嗅探（GeoTIFF magic+CRS、CSV 首行+坐标列启发、GeoJSON type）、模型（ONNX 元数据 / safetensors header / torch `state_dict` 键推断）、算力（节点自报：GPU 型号/显存/并发，来自 `geo.health` 扩展） |
| 建卡 build | 探测结果 → GeoCard 草稿（type 按资产；`access.protocol`/`access.url`；bbox/CRS 能取则取，取不到**留空不编**）；交互补 name/description/license/sensitivity |
| 校验 validate | 复用 `card.validate()` + 合同门控预检（有 bbox 才允许上地球，否则标 `spatial:false`） |
| 提交 submit | `--to registry`（含 `--status pending`）或 `--to platform`（走 `/api/geomcp/register`，需登录）；默认 pending，审批流不变 |

CLI：`geonexus register <target> [--interactive] [--to ...] [--dry-run]`；向导模式逐问逐答，每步可回退。
平台：后台新增「登记」页，BFF 调**同一个核心**（把核心做成无 HTTP 依赖的库，BFF 以子进程或内嵌方式调用——第一版用子进程 CLI，避免双份实现）。
验收：对 5 类真实目标（OGC Features、STAC、GeoTIFF、CSV、ONNX）各跑一次 dry-run，卡片字段与人工核对一致；平台页与 CLI 产出同一 sha256 的卡片 JSON。

## 3. 工作包 W2：插件与市场（pip entry-points）

**插件契约**（服务端平面）：
- 打包：普通 Python 包，声明 entry-point 组 `geonexus.plugins`，值指向 `plugin` 对象或 `register(node)` 函数；
- `plugin` 对象 API：`name / version / description / cards() / skills() / requirements()`（requirements 声明所需可选依赖，节点加载前检查并给出可执行提示）；
- 加载：节点启动 `importlib.metadata.entry_points(group="geonexus.plugins")` 逐个加载，失败**隔离报错不拖垮节点**（记入 `geo.health.plugins`）；
- 版本与卸载：版本=包版本（`importlib.metadata.version`）；卸载=`pip uninstall`；同节点多版本共存=多 venv（文档说明，不做魔法）；
- 安全边界（写进文档与市场页）：**安装即执行代码**。缓解＝市场条目必须 approved＋sha256 校验＋建议独立 venv＋平台审计留痕（`audit_events` 记 install/uninstall）。

**市场**＝registry 的新条目类型 `plugin`：`{name, version, install_ref(pip 名或 wheel URL), sha256, plane, status, approved_by}`；`geonexus market search/install/uninstall` 三个子命令（install = 校验 sha256 → `pip install` 到当前或指定环境 → 提示重启节点）。
平台「市场」页：浏览/搜索/详情/申请安装（生成 approval 单，管理员批准后 BFF 触发 install 到平台托管的节点环境）。
验收：做一个示例插件包 `geonexus-plugin-demo-ndvi`（1 技能+1 卡），`pip install -e` 后节点 capabilities 出现它；market install 从 wheel URL 装通；卸载后重启节点不再加载；审批未过 install 被拒。

## 4. 工作包 W3：轻客户端 SPA（含 LLM 会话面板）

技术：Vite + Vue3（与平台前端同栈，便于 W4 复用）；单页三栏：**地图 / 技能与运行 / 会话**。
- 连接：配置节点 URL（可多个）+ 平台 URL（可选）；`geo.capabilities` 拉技能与卡片；多节点时左侧节点切换器。
- 地图：渲染器插件平面（W1 的客户端半边）：内置 Cesium（3D 地球）与 MapLibre（2D libre）两个渲染器插件，接口 `renderLayer(geojson|tiles, style)` / `fit(bbox)` / `snapshot()`；Leaflet 作为第三个可选插件示例。**GeoJSON/矢量瓦片/COG 预览**都走渲染器插件，不写死。
- 技能面板：列表→参数表单（由 `input_schema` 生成）→ `geo.execute`/`geo.plan`+轮询→产物查看器（HTML 报告 iframe-blob、CSV 表格、GeoJSON 上图、TIFF 元数据卡）。
- LLM 会话面板：配置 OpenAI 兼容端点（base_url/key/model，存 localStorage，**不内置任何模型**）；工具集＝GeoMCP 方法（capabilities/describe/execute/plan）+ 平台只读 API（cases/deliverables）；agent 循环在浏览器内跑（tool-calling），每步显示"调用了什么、参数、结果摘要"，执行类工具**先展示后确认**（人在环）。
- 离线与诚实：节点不可达时界面标注"离线"，不伪造数据；所有数字标注来源（节点/平台/本地计算）。
验收：对 4090 节点跑通"列技能→执行 gpu-probe→结果上图"；对湿地案例跑通"plan→五步轮询→报告 iframe"；会话面板用任一 OpenAI 兼容端点完成一次"帮我看看这个节点有什么技能并执行其中一个"的两轮工具调用。

## 5. 工作包 W4：嵌入平台工作台

- 客户端核心抽成 npm 包 `@geonexus/client-core`（地图+技能+运行+查看器，**不含**会话面板的密钥管理）；
- 平台前端新增路由 `/workbench/studio`：复用平台 auth store（令牌同源，无需二次登录）+ 嵌入 core；案例页/数据页加"在 Studio 打开"按钮（带 case/card 上下文 query）；
- 会话面板在平台内默认关闭，管理员在后台开启并配置服务端代理的 LLM 端点（key 不落浏览器）。
验收：平台登录后 `/workbench/studio` 直接看到 4090 节点技能并执行；从案例页跳转带上下文定位到该案例图层。

## 6. 工作包 W5：GeoMCP V2 完整接线

1. **ContractGate 进执行路径**：`geo.execute(contract_binding=...)` → GAAG 双重验证（语义匹配＋合约条款与请求参数一致性），失败返回新错误码（登记进错误码表，V2 段）；
2. **下推决策引擎**：`pushdown_spec.strategy ∈ {local, migrate, auto}`；auto 用成本模型：`migrate_cost = size_bytes / bandwidth_est + transfer_fee_hint` vs `remote_exec_cost = queue_wait_est + node_fee_hint`；节点健康与配额（quotas）入模；决策写入运行记录（可解释：给出两边估算值）；
3. **联邦源解析**：`federated_sources` 跨注册中心 URI → 递归查卡（深度上限+环路检测）→ 组合可见性沿用 min 规则 → 执行时按持卡节点委托（复用现有 forward 机制）；
4. 一致性向量与文档：`tests/conformance/geomcp_vectors.py` 增 V2 用例；`docs/GEOMCP.md` 升 v1.1（**只增不改**冻结面：新参数、新错误码段、capabilities 广告新字段）。
验收：双节点+双 registry 的联邦用例（A 节点数据、B 节点算力，auto 决策可复现）；ContractGate 拒绝不一致绑定；成本模型单测覆盖边界（带宽为 0、size 为 0）。

## 6a. M1 完成记录（2026-10-10）

M1 切片已全部落地并验收：

| 里程碑项 | 证据 |
|---|---|
| W1 登记 | `geonexus register <ogc-url> --to registry` 一条命令：探测 ogc-features → bbox 提取 → 卡片入 registry（pending + CC-BY-4.0）；15 单测 |
| W2 插件 | 节点启动经 `geonexus.plugins` entry-points 发现示例包（health `plugins[]` 可见）；隔离目录实装验证；4 单测 |
| W5 合约门控 | `contract_binding` 进 `geo.execute`（2007 + capabilities v2 广告 + 一致性向量 + 规范 §1a）；6 单测 |
| W3 客户端 | `client/` SPA：连接→技能表单→execute→内联 GeoJSON 上图（MapLibre），Cesium 渲染器插件在列；浏览器 e2e 截图 `client/screenshots/e2e-m1-maplibre.png`；5 单测 |
| 全量 | SDK 815 passed/1 skipped · 验收驱动 65/65 · 平台 45/45 · 平台前端 41/41 · 客户端 5/5 · conformance 55 |

提交：sdk `e624388`→`6a01636`→`a64e34d`→`9793767`；monorepo `d2fa7fa`。
e2e 抓出的三个真问题（均已修并入审）：vite 代理前缀吞 `/node_modules`、渲染器 boot/render 竞态、py3.9 EntryPoint 无 `.dist`。

## 6b. M2 完成记录（2026-10-10）

| 里程碑项 | 证据 |
|---|---|
| 市场核心 | registry plugin 条目（审批态）+ `market publish/search/install/uninstall`；13 单测；实跑链：publish(pending+sha256) → approve → search → install（sha 逐字节校验、`--target` + `--no-deps`）→ `PYTHONPATH` 节点加载并执行市场装来的插件 |
| 平台登记/市场 | `/api/admin/register/probe|submit`（子进程复用 SDK 核心）、`/api/market/plugins|install`、审批钩子（approve→install→`installed`/`install-failed` 双事实留痕）、`/api/admin/market/installed`；后台「登记台」「产品市场」两页；46/46 含坏 wheel 失败留痕用例；实跑：tester 申请→admin 批准→sdkState=installed→托管目录出现 dist-info |
| 下推引擎 | local/migrate(别名)/push/auto；auto 缺估算回退 local 带理由；push 真委托属主（双节点用例）；2008 未解析；结果带 `pushdown` 可解释块；9 单测 + 向量 + 规范 §1a |
| `--gaag-db` | 节点挂 GAAG SQLite → capabilities `v2.contract_binding=True`，binding 查询返回 2007 正确语义 |

提交：sdk `e45f73b`→`681181d`→`428a075`→`f608c6e`；platform `3518561`→`d09da6d`。
e2e/测试抓出的问题（已修入审）：CLI `--json` 双文档、registry 写端点缺 X-API-Key、假 registry 路由两次插错宿主、pip 校验 wheel 文件名、托管安装需 `--no-deps`。

## 6c. M3 完成记录（2026-10-10）

| 里程碑项 | 证据 |
|---|---|
| W5 联邦 | `federated_sources`（`<registry_url>#<card_id>`）一跳解析、去重、只认 approved；联邦卡参与合同门控（**修复了门控只 keyed on geocards 的真洞**）；溯源进 `result.federated`（含委托结果）；属主并入 pushdown；2009；7 单测（双 registry fixture + 联邦×下推组合）+ 向量 + 规范 §1a |
| W3 多节点/查看器 | 节点列表缓存 health/caps 可切换；图层带节点标签、可单层移除（渲染器契约加 removeLayer）；CSV 内联表格（自研解析器 3 单测）、HTML 内联 iframe、GeoTIFF 诚实提示 |
| W3 会话面板 | GeoHarness 会话：OpenAI 兼容端点可配（localStorage）、工具集=geo.*、读自动/写确认的人在环、4 轮上限；纯逻辑 4 单测；浏览器 e2e 两轮工具调用+确认门截图 `client/screenshots/geoharness-chat-e2e.png` |
| 品牌 | 客户端定名 **GeoHarness** |

提交：sdk `27f1b7d`；monorepo `069b935`→`9faf7a2`→(截图)。
e2e/测试抓出的问题：门控漏联邦卡（真洞，已修）、委托结果丢联邦溯源（已修）、假 LLM 需 CORS（fixture 问题）。
回归：SDK 846 passed/1 skipped · conformance 57 · 验收 65/65 · 平台 46/46（其间一次 flaky，复跑绿）· 前端 41/41 · 客户端 12/12。

> **客户端归属（2026-10-10 调整）**：GeoHarness（原 `client/`，Web SPA）已独立成仓
> [muyang/GeoHarness](https://github.com/muyang/GeoHarness)，本地开发副本在 `tmp/geoharness-repo/`。
> GeoNexus-SDK 只保留协议与执行面；两者之间是纯 HTTP/JSON-RPC 关系，不共享代码。
> 下文 W3/W4 中出现的 `client/` 路径均指该新仓。

## 7. 里程碑与顺序（薄垂直切片优先）

| 里程碑 | 内容 | 出口判据 |
|---|---|---|
| M1（切片） | W1 探测核心+CLI 骨架；W2 加载器+示例插件；W3 SPA 骨架（地图+技能+execute）；W5 ContractGate 接线 | 一条命令把第三方 OGC 服务登记成卡→示例插件节点加载→SPA 执行并上图 |
| M2 | W1 全源探测+平台登记页；W2 market 三命令+平台市场页+审批；W5 下推引擎 | 市场安装示例插件走审批全流程；下推决策有可解释记录 |
| M3 | W3 产物查看器+多节点+会话面板；W5 联邦 | 会话面板两轮工具调用；双 registry 联邦执行 |
| M4 | W4 嵌入工作台；渲染器插件平面（MapLibre/Leaflet）；文档与教学案例更新 | 平台 /workbench/studio 可用；渲染器可插拔 |

估时（单人全速）：M1≈3-4 天，M2≈3 天，M3≈4 天，M4≈3 天；**合计约 3 周**。每里程碑结束跑全量测试（SDK+平台+前端+验收驱动）并截图留证。

## 8. 风险与边界（先说清）

- **市场安装=远程代码执行**：审批+sha256+独立 venv 只是缓解，不是消除；文档必须红字标注，生产建议白名单源。
- **LLM 会话面板依赖外部端点**：不内置模型；端点不可用时面板降级为"手动模式"并明示。
- **Cesium 许可/令牌**：默认不依赖 Cesium ion（用开放影像），ion 令牌为可选项。
- **联邦成本模型是启发式**：带宽/排队估算来自配置与历史，不做精确承诺；决策可解释但不保证最优。
- **协议冻结纪律**：V2 一律"加参数/加错误码段/capabilities 广告"，不改既有方法语义。

## 9. 不做什么（本轮）

容器化插件、客户端桌面壳、插件沙箱（WASM/进程隔离）、市场计费、跨语言插件（R/Julia）。
