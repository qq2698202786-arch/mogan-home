"""RSS 订阅源。

单独成文件的原因：它必须是根路径 `/feed.xml`，不能放在 `/api/updates/` 下面——
否则会被 `/{slug}` 路由抢先匹配。这种路由顺序问题排查起来很浪费时间，
用独立模块从结构上排除它。
"""

from __future__ import annotations

from xml.sax.saxutils import escape

from fastapi import APIRouter
from fastapi.responses import Response

from ..config import settings
from ..db import get_db, query_all

router = APIRouter(tags=["feed"])


@router.get("/feed.xml", include_in_schema=False)
def rss() -> Response:
    with get_db() as conn:
        rows = query_all(
            conn,
            "SELECT slug, title, summary, published_at FROM updates "
            "WHERE status='published' ORDER BY published_at DESC LIMIT 30",
        )
    items = "".join(
        f"""  <item>
    <title>{escape(r["title"])}</title>
    <link>{settings.public_url}/#/updates/{r["slug"]}</link>
    <guid>{settings.public_url}/#/updates/{r["slug"]}</guid>
    <description>{escape(r["summary"])}</description>
    <pubDate>{r["published_at"] or ""}</pubDate>
  </item>
"""
        for r in rows
    )
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>{escape(settings.app_name)} · 产品动态</title>
  <link>{settings.public_url}</link>
  <description>莫干地球平台最新产品动态</description>
{items}</channel></rss>"""
    return Response(xml, media_type="application/rss+xml; charset=utf-8")
