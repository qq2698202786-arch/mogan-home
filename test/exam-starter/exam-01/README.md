# 题目一：统一网关与异构服务适配（45分钟）

## 背景

某机构下属三个实验室，各自维护一套数据查询 API，格式各异。现需构建一个统一网关，对外暴露标准接口，对内适配三个后端，合并结果并处理超时。

## 架构

```
                    ┌─────────────────────────────────────────┐
                    │           Gateway (:8080)               │
 POST /api/query ──►│  gateway.py  (考生实现)                  │
                    └──────────┬──────────────────────────────┘
                               │ 并发调用
                ┌──────────────┼──────────────┐
                ▼              ▼              ▼
         Backend A       Backend B       Backend C
          (:8001)         (:8002)         (:8003)
            XML             JSON            JSON
         字段名: id/name  字段名: record_id  字段名: entry_id
                          /record_title     /label
```

## 三个后端行为（已实现，不可修改）

| 后端 | 端口 | 格式 | 超时行为 |
|------|------|------|---------|
| A | 8001 | XML | 正常 |
| B | 8002 | JSON（字段名不同）| 正常 |
| C | 8003 | JSON（结构不同）| 50% 概率 3 秒延迟 |

### 后端 A (XML)
```
GET /search?q={keyword}&page={page}&limit={limit}

<?xml version="1.0"?>
<results>
  <item>
    <id>GEO-001</id>
    <name>2024 Yangtze River Flood Assessment</name>
    <category>hydrology</category>
    <modified>2024-03-15T10:30:00Z</modified>
  </item>
</results>
```

### 后端 B (JSON，字段名不同)
```
GET /api/data?query={keyword}&offset={offset}&limit={limit}

{
  "data": [
    {"record_id": "GEO-002", "record_title": "...", "data_source": "disaster-mgmt", "last_updated": "2024-03-14T09:15:00Z"}
  ],
  "total_count": 5
}
```

### 后端 C (JSON，结构不同)
```
GET /query?keyword={keyword}&page={page}&size={size}

{
  "entries": [
    {"entry_id": "GEO-003", "label": "...", "type": "geography", "date": "2024-03-13T16:45:00Z"}
  ],
  "count": 4
}
```

## 任务（在 gateway.py 中完成）

1. 实现 `POST /api/query` 端点，接收标准 JSON 请求：
   ```json
   {"keyword": "flood", "page": 1, "page_size": 10}
   ```

2. 并发调用三个后端（用 aiohttp），将异构响应统一为：
   ```json
   {"id": "...", "title": "...", "source": "backend_a|backend_b|backend_c", "updated": "..."}
   ```

3. 合并去重（按 id），按 `updated` 降序排列，分页返回

4. 处理超时：若某后端超时（2秒），返回部分结果，并在响应中附加：
   ```json
   "degraded": ["backend_c"]
   ```

### 响应格式
```json
{
  "items": [
    {"id": "GEO-001", "title": "...", "source": "backend_a", "updated": "2024-03-15T10:30:00Z"}
  ],
  "total": 12,
  "page": 1,
  "page_size": 10,
  "degraded": []
}
```

### 去重规则
- 同一 `id` 出现多次时，保留 `updated` 时间最新的记录
- `source` 字段标注该记录来自哪个后端

## 快速开始

```bash
# 启动所有服务
docker-compose up -d --build

# 手动测试
curl -X POST http://localhost:8080/api/query \
  -H "Content-Type: application/json" \
  -d '{"keyword": "flood", "page": 1, "page_size": 10}'

# 运行评分测试
bash run_exam.sh
```

## 评分标准

| 测试项 | 分值 |
|--------|------|
| 响应结构正确 | 20 分 |
| 数据格式正确 | 20 分 |
| 去重逻辑正确 | 20 分 |
| 排序与分页正确 | 20 分 |
| 超时降级处理 | 20 分 |
| **合计** | **100 分** |

及格线：60 分
