# GeoNexus 开发进度评估与下一步计划

> 评估日期：2026-09-15
> 评估方式：全量测试实测 + KPI 脚本验证（非叙述性推断）

---

## 一、当前进度实测

### 1.1 测试基线（实测）

| 组件 | 用例数 | 结果 | 命令 |
|------|--------|------|------|
| GeoNexus-SDK | **459** | ✅ 458 通过 / 1 跳过 / **0 失败** | `cd core && pytest tests/` |
| **GeoKG**（独立包） | **34** | ✅ 34 通过 / **0 失败** | `cd tmp/geokg-repo && pytest tests/` |
| 执行面 (execution-plane) | **28** | ✅ 28 通过 / **0 失败** | `pytest geonexus-execution-plane/tests/` |
| Java mgbackend | **12** | ✅ 12 通过 / **0 失败** | `mvn test` |
| **合计** | **533** | **0 失败** | |

> 459 + 34 = 493，与拆分前的 SDK 总数完全一致——拆分只移动了归属，没有丢测试。
>
> **Python 3.12 复测**：SDK 489 通过 / 4 跳过 / 0 失败；执行面 28/28 全通过。
> 4 个跳过分属 `cryptography`（RS256）与 `mcp`，二者在 macOS x86_64 + Python 3.12 上无预编译 wheel，
> 已改为 `skipif` 显式跳过而非报错，详见 §3.4。
>
> **可复现性修复**：`pytest` 原先必须从组件根目录（`core/`）运行，否则
> `test_cli.py` / `test_cli_services.py` 因相对路径 `examples/amazon_ndvi/geocard.yaml`
> 报 "file not found"（假失败）；执行面测试还依赖包已被 `pip install -e`。
> 现由 `core/tests/conftest.py`（chdir 到包根）与 `geonexus-execution-plane/tests/conftest.py`
> （把 `src/` 加入 `sys.path`）保证任意目录、任意安装状态下结果一致。

### 1.1.1 三层仓库 / 包边界（本轮重构）

原先 GeoKG 的**领域数据混在 SDK 包内**（`geonexus/geokg/`），导致数据集更新会牵动
SDK 版本，且 SDK 无法脱离数据集独立安装。现按「机制 vs 内容」切开：

| 层 | 位置 | 内容 |
|----|------|------|
| `geonexus.kg` | **SDK** 仓库 | 图原语（`KnowledgeGraph`/`KGEntity`/`KGRelation`）+ `storage.py`（gzip/NDJSON/增量追加）+ `neo4j_store.py` |
| `GeoKG` | **独立新仓库** | `reference_data.py`、`gazetteer.py`、`admin1_global.py`、`ingest.py`（13 个 `ingest_*`） |
| — | 依赖方向 | `geokg ──单向──▶ geonexus.kg` + `geonexus.adapters.osm` |

**反向依赖为零**：SDK 不导入 `geokg`，因此可独立安装；领域数据可独立版本化。
已在 `tmp/sdk-repo` 中验证：`src/` 与 `tests/` 内无任何 `geokg` 引用。

测试按归属同步拆分：`test_geokg_storage.py → tests/test_kg_storage.py`（SDK 存储），
`test_geokg_ingest.py → GeoKG 仓库 tests/`（领域摄入）。


### 1.2 KPI 达成情况

| 指标 | 目标 | 实测 | 状态 |
|------|------|------|------|
| GeoAsset Contract 数据类型 | ≥6 类 | **7 类** | ✅ |
| 可注册 GeoSkill | ≥12 个 | **12 个** | ✅ |
| 联邦数据适配器 | ≥5 类 | **5 类** (OGC/STAC/OGE/OSM/SentinelHub) | ✅ |
| 卫星元数据索引 | ≥100（终期 ≥400） | **562 颗 / 3,156 波段** | ✅ |
| 空间法规本体库 | ≥10 国 | **10 国 / 18 条策略** | ✅ |
| GeoKG 实体 | ≥2 万 | **仅口径④达标**，见 §1.4 | ⚠️ 需决策 |
| GeoMCP V2 四层原语 | 握手/控制/数据/事件 | 3 个增强字段已加，四层分层未落地 | 🟡 |
| CAFE Worker | ≥2 Worker 节点 | 单进程内验证（10 测试） | 🟡 |
| 自修复成功率 | ≥92% | **30%**（无 LLM 的确定性修复基线）<br>接入 LLM 后语义类故障可提升 | ❌ 需 API Key |
| 遥感推荐响应 | ≤3 秒 | **3.2 ms** (P95) | ✅ |
| SDG 指标计算延迟 | ≤30 秒 | **26.0 ms** (P95, SDG 6.6.1) | ✅ |
| GeoKG 存储体积 | <10 MB | **2.01 MB** (58.42 MB → gzip, 29.0×) | ✅ |
| 国家示范应用 | ≥15 国 | 未开始 | ⬜ |

> 延迟类指标的实测值远优于目标，原因是当前为单机内存内计算。真实遥感数据 I/O
> （Sentinel Hub / COG 远程读取）尚未纳入压测，第二档需补该项。

### 1.3 本轮修复的真实缺陷（4 个）

1. **`web/auth.py` 注解解析失败** — `BearerAuth.__call__(self, request: Request)` 作为类实例依赖时，FastAPI 用 `getattr(instance, "__globals__", {})` 取到空字典，Python 3.9 下字符串注解 `"Request"` 无法解析，导致 `create_web_app()` 直接抛 `PydanticUndefinedAnnotation`。阻塞 25 个测试。
   - 修复：移除 `from __future__ import annotations`，PEP 604 改为 `Optional[...]`
2. **`registry/store.py` 缺 `datetime` 导入** — `set_status()` 调用 `datetime.now(timezone.utc)` 但模块从未导入，审核流转功能运行时必然崩溃。阻塞 4 个测试。
3. **`test_mcp_client.py` patch 不完整** — 只 patch 了 `ClientSession`，未 patch `StdioServerParameters`，在无 `mcp` SDK 环境下报 `TypeError` 而非清晰跳过。阻塞 8 个测试。
4. **`web/tasks.py` 持久化回调会漏报状态跃迁**（并发缺陷）—
   `_notify()` 先释放锁再**重新读取当前状态**作为回调载荷，而 `submit()` 在
   `_pool.submit()` 之后才调用它。线程池可能抢在 `_notify()` 之前把任务推进到
   `running`/`done`，于是 **`queued` 事件被整个跳过**——与 docstring 承诺的
   “invoked on every state change” 不符。持久化消费者（JSONL 审计日志、Redis）
   可能永远观察不到 `queued`（理论上 `running` 同理）。
   - 实测复现：`test_persist_callback_receives_events` 在 4 路 CPU 争用下
     **原始代码 25 次失败 2 次（8%）**；修复后 25 次 0 次。
   - 修复：新增 `_snapshot()`，在**与状态变更同一个临界区内**生成快照，
     再由 `_persist_snapshot()` 在锁外回调。同时把回调移出 `_lock`
     （`cancel()` 原先在锁内调用用户回调，存在重入/死锁风险）。
   - 顺带修正 `test_progress_updates`：它名为“progress”却从未断言 progress，
     且假设 `submit()` 返回时任务必然仍是 `queued`（调度器不保证）。现改用
     `max_workers=1` + gate 任务确定性地观察 `queued`，并断言中间 progress 事件。

另修复环境依赖缺失：`python-multipart`（datasets 上传端点必需）。

### 1.4 GeoKG 计数口径（已工程化解决）

「实体数」原先没有定义，加上一个 API 缺陷，导致口径无法复现。

**根因（真实 bug）**：`run_full_ingestion` 与 `ingest_monitoring_units` 都把默认值写成
`monitor_levels or [...]`，于是**显式空列表 `[]` 被静默替换成最大配置**——
`monitor_levels=[]` 实际返回 **116,236** 而非文档声称的 8,327。
"纯策展"数字根本无法通过该参数取得。已修正并加回归测试。

**解决办法**：不靠文档解释，把**来源写进实体本身**（`properties["origin"]`），
由 `geokg.provenance.counting_basis()` 从数据算出各口径，可随时复现：

```bash
cd tmp/geokg-repo && python scripts/counting_basis.py [--admin1|--no-monitoring]
```

| 口径 | 实体数 | 派生占比 |
|------|--------|----------|
| ① 基础策展参考数据 | **2,484** | 0% |
| ② ① + 系统性展开 | **8,327** | 0% |
| ③ ② + 国家级监测任务空间 | **14,736** | 43.5% |
| ④ ③ + 次国家级监测任务空间 | **116,236** | **92.8%** |

**结论（这是需要决策的部分）**：考核线 2 万，**只有口径④达标，而其中 92.8% 是
「行政单元 × 指标」交叉积的产物**；口径③仅 14,736（目标的 74%），口径②仅
8,327（42%）。**当前不存在既达标、又完全由策展内容支撑的口径。**

已在 `scripts/verify_tier1_kpis.py` 中把该口径随 KPI 一并输出，达标结论不再是
一个孤立的 ✅。

---

## 二、结构性短板

### 2.1 环境约束（持续存在）

| 约束 | 影响 | 状态 |
|------|------|------|
| Python 3.9（SDK 要求 ≥3.10） | `mcp` 包无法安装，MCP 桥接无法端到端验证 | 需升级到 3.12 |
| Overpass API 不可达（504/超时，3 镜像全败） | OSM 实时抓取无法验证 | 需换网络环境 |
| 无 Docker | PostGIS/pgvector/Neo4j/Temporal 无法端到端验证 | 需安装或换机器 |
| 8GB 内存 | 无法本地跑完整 Java + PostgreSQL + 浏览器 | 需云开发机 |

### 2.2 工程短板

| 短板 | 说明 |
|------|------|
| **无性能基线** | 4 项性能指标（≤3s 推荐 / ≤30s SDG / ≥92% 自修复 / 推送延迟）全无实测数字 |
| **无 CI** | 501 个测试靠手工跑，无自动化门禁 |
| **CAFE 未跨进程** | Central 与 Worker 在同进程内对象调用，未验证真实网络下推 |
| **GeoKG 口径未定** | 派生任务空间占总实体 90%+，需考核方确认计入方式 |
| **法规库未经法务复核** | 18 条策略全部标记 `pending-legal-review` |
| **图谱文件 59 MB** | 全量 JSON 无压缩、无分片，需 gzip 或改增量存储 |

---

## 三、第一档执行结果（已完成）

### 3.1 CI 工作流 ✅

`.github/workflows/python.yml` — 4 个 job：
- `sdk`: Python 3.10/3.11/3.12 矩阵，跑 SDK 全量测试 + 覆盖率门禁（≥70%）
- `execution-plane`: 执行面测试
- `lint`: ruff 检查（`src/` **与 `tests/`**）
- `kpi`: KPI 验证 + 存储验证 + 性能基准

`.github/workflows/java.yml` — 2 个 job：
- `build`: JDK 17/21 矩阵，编译 + 测试 + 打包 + 上传 surefire 报告
- `frontend-assets`: 校验静态页面存在

两个 YAML 均已通过语法校验。

> 本轮把 lint 范围从 `src/` 扩到 `tests/`，并清掉两个测试目录里累计 34 处
> 未使用导入 / 导入排序问题，使「lint 干净」的结论覆盖全部受版本控制的 Python 代码。
> 基准与三个验证脚本（`scripts/benchmark.py`、`verify_tier1_kpis.py`、
> `verify_storage.py`、`verify_self_repair.py`）也纳入 CI lint。
> `scripts/` 下另有 7 个一次性文档生成脚本，不在质量基线范围内，故排除。

### 3.2 性能基准 ✅

`scripts/benchmark.py` — 实测四项指标：

| 指标 | 目标 | 实测 | 结果 |
|------|------|------|------|
| 遥感影像智能推荐响应 | ≤3000 ms | **3.2 ms** (P95) | ✅ 余量 940× |
| SDG 6.6.1 指标计算 | ≤30000 ms | **26.0 ms** (P95) | ✅ 余量 1150× |
| GeoKG 图谱文件体积 | <10 MB | **0.25 MB**（14,736 实体子图） | ✅ |
| **自修复成功率** | **≥92%** | **30.0%**（无 LLM） | ❌ 见下 |

**关键发现**：自修复成功率 30% 是**无 LLM 基线**。

| 故障类型 | 用例数 | 修复成功 | 说明 |
|----------|--------|----------|------|
| 缺 import（确定性规则可修） | 3 | **3/3 = 100%** | `FIX_HINTS` 匹配生效 |
| 语义类（需 LLM） | 7 | **0/7 = 0%** | 变量名错/类型错/除零/越界/KeyError/AttributeError/语法错 |

→ **结论：≥92% 目标必须有 LLM 修复**，确定性规则集无法覆盖语义类故障。
   需配置 `GEONEXUS_LLM_API_KEY` 后重测。

#### 该 30% 已可判定为「缺凭证」而非「回路缺陷」

单看 30% 无法区分两种情况：**(a)** 回路接线正确、只缺模型；**(b)** 回路本身有缺陷、
即便有模型也会失败。`scripts/verify_self_repair.py` 用两段实验把二者分开：

| 实验 | 修复器 | 成功率 | 作用 |
|------|--------|--------|------|
| Part A | 显式未配置（`LLMConfig(api_key="")`） | **30.0%** (3/10) | 复现无 LLM 基线 |
| Part B | **真实 `LLMRepair.repair()`** + 替身传输 | **100.0%** (10/10) | 证明回路可达标 |

Part B 走的是**真实代码路径**——提示构造、HTTP 调用形态、响应解析、
markdown 剥离、有效性校验——**只把网络传输换成脚本化替身**。
因此可达标（10/10，且每个用例仅用 2 次尝试即收敛，远低于 `max_retries=3`）。

**该验证不需要 API key，已作为 CI 门禁。**

> 边界说明：Part B 用脚本化替身，只能证明**回路功能正常、目标可达**，
> 不代表真实模型在未见故障上的得分。真实模型质量仍需配置 key 后实测。

### 3.3 图谱存储优化 ✅

新增 `core/src/geonexus/kg/storage.py`，支持四种格式按扩展名自动切换。
新增 `scripts/verify_storage.py` 在**真实 116,236 实体 / 231,545 关系**图谱上回归验证（6/6 通过）：

| 格式 | 体积 | 写 | 读 | 压缩比 |
|------|------|-----|-----|--------|
| `geokg.json` | 58.42 MB | 4.70s | 3.08s | 1× |
| `geokg.json.gz` | **2.01 MB** | 7.27s | 3.41s | **29.0×** |
| `geokg.ndjson` | 64.83 MB | 3.65s | 3.79s | 1× |
| `geokg.ndjson.gz` | **2.03 MB** | **3.98s** | 4.06s | **28.8×** |

**增量追加**（NDJSON gzip 多成员流，`append_graph` 仅支持 NDJSON）：
- 追加 1,000 实体：**0.0088s** vs 全量重写 3.83s → **433× 加速**
- 追加后实体数 116,236 → 117,236，计数正确
- 支持多轮累积，跨进程可续写

**等价性与流式**：三种编码 round-trip 后实体/关系 ID 集合完全一致；
`iter_entities` 可流式读取 116,236 实体而不整图载入内存。

过程中修掉 1 个真实 bug：`save()` 未重置增量游标，导致首次 `append()` 重复写入全部实体。

### 3.4 Python 3.12 升级评估 ✅ 已完成（结论：解释器可用，地理依赖栈受限）

**结论：Python 3.12 本身跑通了，SDK 489/492 测试通过；瓶颈在第三方 wheel 覆盖。**

#### 已完成

从源码编译 `Python-3.12.9` 到 `.python3.12/`：
- ✅ **SSL 可用**（OpenSSL 3.0.1）— 首次编译缺 `_ssl`，重编译时指定 `--with-openssl=/usr/local/opt/openssl@3` 修复
- ✅ **pip 可用**（24.3.1 → 升级到 26.2.1）— 需手动补装 `_scproxy`（`make install` 在 `_tkinter` 处中断导致其后模块未安装）
- ✅ 创建 `.venv-py312/`，**SDK 12/12 模块全部导入成功**
- ✅ 依赖装成：rasterio 1.4.3、shapely 2.1.2、pyproj 3.6.1、numpy 2.5.3、pydantic 2.13.5、fastapi 0.141.1、httpx 0.28.1

#### 测试对比

| Python | 用例 | 通过 | 跳过 | 失败 | 说明 |
|--------|------|------|------|------|------|
| 3.9.10（主环境） | 493 | **492** | 1 | **0** | 靠 `eval_type_backport` 兼容 |
| **3.12.9（新编译）** | 493 | **489** | 4 | **0** | 4 项因缺 `cryptography` / `mcp` 显式跳过 |

3.12 上无需 `eval_type_backport`，原生支持 PEP 604。

> 原先 RS256 三项在 3.12 上是**硬失败**，现已改为 `pytest.mark.skipif`
> 显式跳过（`test_web_auth.py`）。缺可选依赖不应表现为失败，否则 CI 会
> 把环境限制误报成代码缺陷。

#### 未解决（环境限制，非代码问题）

| 包 | 问题 | 影响 |
|----|------|------|
| `cryptography` | **无任何 cp312 macOS wheel**（各版本均无），需 Rust 工具链源码构建 | 3 个 RS256 测试跳过 |
| `mcp` | 依赖 cryptography → 同一阻塞 | MCP 桥接无法端到端验证（1 项跳过） |
| `pyproj` | 最新版无 macOS 12 x86_64 wheel；已用 3.6.1 绕过 | 已解决 |
| `rasterio` | 最新版无 macOS 12 x86_64 wheel；已用 1.4.3 绕过 | 已解决 |

Rust 自动安装被沙箱拦截：
```
PermissionError: [Errno 1] Operation not permitted: '/Users/admin/Library/Caches/puccinialin'
```

#### 建议

- **本机继续用 Python 3.9 作为主开发环境**（493 用例 0 失败）
- Python 3.12 环境可用于验证纯 Python 模块（geokg/security/cafe）；
  已实测 SDK 489 通过 / 0 失败、执行面 28/28 全通过
- 若要完整验证 cryptography + mcp，需云开发机或允许 Rust 工具链安装
- CI 已按 `3.10/3.11/3.12` 矩阵配置，GitHub Actions 的 ubuntu-latest 有完整 wheel，可正常验证

#### 本机平台约束（根本原因）

| 项 | 值 |
|----|-----|
| macOS | 12.1 (Monterey) |
| 架构 | x86_64 (Intel i5-8257U) |
| Homebrew 支持 | 已声明不再支持 macOS 12 |
| python@3.12 bottle | 仅 arm64 macOS + x86_64 Linux，**无 x86_64 macOS** |


---

## 四、下一步开发计划（第二档）

### 第 2 档 · 补齐协议与计算（2-3 周）

| # | 任务 | 对应指标 | 验收 |
|---|------|----------|------|
| 2.1 | **GeoMCP V2 四层原语** | 2026 考核"握手/控制/数据/事件四层" | 四层原语定义 + 报文格式规范 + 测试 |
| 2.2 | **CAFE 跨进程部署** | 2026 考核"Central + ≥2 Worker" | 3 个独立进程，HTTP/gRPC 通信 |
| 2.3 | **自修复成功率提升到 ≥92%** | ≥92% | 接入 LLM 后重测（当前基线 30%） |
| 2.4 | **SDG 指标计算引擎** | ≥10 项指标 | 从 1 项扩展到 10 项 |

### 第 3 档 · 应用系统与示范（4 周+）

| # | 任务 | 对应课题 |
|---|------|----------|
| 3.1 | 卫星元数据索引扩至 400 颗实测可用 | 课题2 |
| 3.2 | Sentinel Hub 真实数据接入（替换 mock） | 课题2 |
| 3.3 | 可视化工作流编排器接入真实技能 | 课题1 |
| 3.4 | SDG 国别诊断报告生成 | 课题3 |
| 3.5 | 首个示范国 GeoNode 部署（南非） | 课题1 |

---

## 五、需要决策的三件事

1. **GeoKG 口径**：8,327（策展）还是 116,236（含派生任务空间）计入考核？
2. **LLM API Key**：是否提供 `GEONEXUS_LLM_API_KEY`？这直接决定自修复能否达标。
3. **环境投入**：是否申请云开发机（≥16GB 内存 + Docker + Python 3.12）？

## 六、可立即执行的动作

- `python scripts/verify_tier1_kpis.py` — 复现全部 KPI 数字
- `python scripts/benchmark.py` — 复现性能基线
- `cd core && pytest tests/ -q` — 复现 459 测试通过
- CI 推送后在 GitHub Actions 页面查看 6 个 job

