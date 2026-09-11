"""
参考实现 - 统一网关（仅供验证测试脚本，考生不可见）
"""

import asyncio
import aiohttp
from aiohttp import web
import xml.etree.ElementTree as ET

BACKENDS = {
    "backend_a": "http://backend_a:8001",
    "backend_b": "http://backend_b:8002",
    "backend_c": "http://backend_c:8003",
}

TIMEOUT = 2


async def fetch_backend_a(session, keyword):
    """Backend A: XML 格式 - 获取全部结果"""
    url = f"{BACKENDS['backend_a']}/search"
    params = {"q": keyword, "page": 1, "limit": 1000}
    async with session.get(url, params=params) as resp:
        text = await resp.text()
        root = ET.fromstring(text)
        items = []
        for item in root.findall("item"):
            items.append({
                "id": item.findtext("id", ""),
                "title": item.findtext("name", ""),
                "source": "backend_a",
                "updated": item.findtext("modified", ""),
            })
        return items


async def fetch_backend_b(session, keyword):
    """Backend B: JSON，字段名不同 - 获取全部结果"""
    url = f"{BACKENDS['backend_b']}/api/data"
    params = {"query": keyword, "offset": 0, "limit": 1000}
    async with session.get(url, params=params) as resp:
        data = await resp.json()
        items = []
        for record in data.get("data", []):
            items.append({
                "id": record["record_id"],
                "title": record["record_title"],
                "source": "backend_b",
                "updated": record["last_updated"],
            })
        return items


async def fetch_backend_c(session, keyword):
    """Backend C: JSON，结构不同 - 获取全部结果"""
    url = f"{BACKENDS['backend_c']}/query"
    params = {"keyword": keyword, "page": 1, "size": 1000}
    async with session.get(url, params=params) as resp:
        data = await resp.json()
        items = []
        for entry in data.get("entries", []):
            items.append({
                "id": entry["entry_id"],
                "title": entry["label"],
                "source": "backend_c",
                "updated": entry["date"],
            })
        return items


async def fetch_all_backends(session, keyword):
    """并发调用三个后端，返回 (结果列表, 超时后端列表)"""
    degraded = []
    all_items = []

    async def safe_fetch(name, fetch_fn):
        try:
            result = await asyncio.wait_for(
                fetch_fn(session, keyword),
                timeout=TIMEOUT,
            )
            return name, result, None
        except asyncio.TimeoutError:
            return name, [], "timeout"
        except Exception as e:
            return name, [], str(e)

    tasks = [
        safe_fetch("backend_a", fetch_backend_a),
        safe_fetch("backend_b", fetch_backend_b),
        safe_fetch("backend_c", fetch_backend_c),
    ]

    results = await asyncio.gather(*tasks)
    for name, items, error in results:
        if error:
            degraded.append(name)
        else:
            all_items.extend(items)

    return all_items, degraded


def merge_and_paginate(all_items, page, page_size):
    """合并去重（按 id），按 updated 降序排列，返回分页结果"""
    unique = {}
    for item in all_items:
        item_id = item["id"]
        if item_id not in unique or item["updated"] > unique[item_id]["updated"]:
            unique[item_id] = item

    sorted_items = sorted(unique.values(), key=lambda x: x["updated"], reverse=True)

    total = len(sorted_items)
    start = (page - 1) * page_size
    end = start + page_size
    page_items = sorted_items[start:end]

    return page_items, total


async def handle_query(request):
    """POST /api/query"""
    body = await request.json()
    keyword = body.get("keyword", "")
    page = body.get("page", 1)
    page_size = body.get("page_size", 10)

    async with aiohttp.ClientSession() as session:
        all_items, degraded = await fetch_all_backends(session, keyword)

    items, total = merge_and_paginate(all_items, page, page_size)

    return web.json_response({
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "degraded": degraded,
    })


app = web.Application()
app.router.add_post("/api/query", handle_query)

if __name__ == "__main__":
    web.run_app(app, host="0.0.0.0", port=8080)
