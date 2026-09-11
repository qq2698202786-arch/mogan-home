"""
统一网关 - 考生在此文件中实现代码

任务要求：
1. 实现 POST /api/query 端点，接收标准 JSON 请求:
   {"keyword": "flood", "page": 1, "page_size": 10}

2. 并发调用三个后端（aiohttp），获取全部匹配结果（非分页），将异构响应统一为标准格式:
   {"id": "...", "title": "...", "source": "backend_a|backend_b|backend_c", "updated": "..."}

   注意：网关需要先从每个后端获取全部数据，再在本地做去重和分页。
   不要用用户传入的 page/page_size 直接请求后端，应使用较大的 limit（如 1000）获取全部。

3. 合并去重（按 id），按 updated 降序排列，在本地做分页返回

4. 超时处理：若某后端超时（2秒），返回部分结果，附加 "degraded": ["backend_c"]

后端地址与接口：
  - Backend A: GET http://backend_a:8001/search?q={keyword}&page=1&limit=1000
    返回 XML: <results><item><id/><name/><category/><modified/></item></results>
    字段映射: id→id, name→title, modified→updated, source="backend_a"

  - Backend B: GET http://backend_b:8002/api/data?query={keyword}&offset=0&limit=1000
    返回 JSON: {"data": [{"record_id", "record_title", "data_source", "last_updated"}], "total_count": N}
    字段映射: record_id→id, record_title→title, last_updated→updated, source="backend_b"

  - Backend C: GET http://backend_c:8003/query?keyword={keyword}&page=1&size=1000
    返回 JSON: {"entries": [{"entry_id", "label", "type", "date"}], "count": N}
    字段映射: entry_id→id, label→title, date→updated, source="backend_c"

响应格式：
{
    "items": [{"id": "...", "title": "...", "source": "...", "updated": "..."}],
    "total": 12,
    "page": 1,
    "page_size": 10,
    "degraded": []
}

去重规则：
  - 同一 id 出现在多个后端时，保留 updated 最新的记录
  - total 为去重后的总记录数
"""

import asyncio
import aiohttp
from aiohttp import web
import xml.etree.ElementTree as ET

# 后端地址
BACKENDS = {
    "backend_a": "http://backend_a:8001",
    "backend_b": "http://backend_b:8002",
    "backend_c": "http://backend_c:8003",
}

# 超时时间（秒）
TIMEOUT = 2


# TODO: 实现并发调用后端的函数
async def fetch_all_backends(session, keyword):
    """
    并发调用三个后端，获取全部数据，返回 (统一格式的结果列表, 超时的后端列表)

    提示：
    - 使用 asyncio.gather 并发调用三个后端
    - 使用 asyncio.wait_for 设置 2 秒超时
    - 分别解析 XML (backend_a) 和 JSON (backend_b, backend_c)
    - 将各后端返回的数据统一为标准格式 {"id", "title", "source", "updated"}
    - 某个后端超时或出错时，将其名称加入 degraded 列表，其他后端结果正常返回
    """
    pass


# TODO: 实现合并去重和分页
def merge_and_paginate(all_items, page, page_size):
    """
    合并去重（按 id），按 updated 降序排列，返回 (分页后的列表, 总数)

    去重规则：同一 id 保留 updated 最新的记录
    """
    pass


# TODO: 实现 API 端点
async def handle_query(request):
    """
    POST /api/query
    接收: {"keyword": "flood", "page": 1, "page_size": 10}
    返回: {"items": [...], "total": N, "page": 1, "page_size": 10, "degraded": [...]}
    """
    pass


app = web.Application()
app.router.add_post("/api/query", handle_query)

if __name__ == "__main__":
    web.run_app(app, host="0.0.0.0", port=8080)
