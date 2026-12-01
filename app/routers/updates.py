"""产品动态：面向团队与伙伴的版本更新日志。"""

from __future__ import annotations

import re
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import dump_json, get_db, insert, load_json, query_all, query_one
from ..events import emit
from ..models import UpdateIn
from ..security import current_user, has_perm, iso, now_utc, require_perm
from ..services import audit

_manage = require_perm("updates.manage")

router = APIRouter(prefix="/api/updates", tags=["updates"])


def _slugify(title: str) -> str:
    """中文标题无法直接转 slug，用时间戳 + 短哈希保证唯一且可读。"""
    ascii_part = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40]
    stamp = datetime.now().strftime("%Y%m%d")
    suffix = format(abs(hash(title)) % 0xFFFF, "04x")
    return f"{ascii_part + '-' if ascii_part else ''}{stamp}-{suffix}"


def _shape(row: dict) -> dict:
    row = dict(row)
    row["tags"] = load_json(row.get("tags"), [])
    row["author"] = row.pop("author_name", None)
    row.pop("author_username", None)
    return row


_SELECT = """SELECT u.*, a.display_name AS author_name, a.username AS author_username
             FROM updates u LEFT JOIN users a ON a.id = u.author_id"""


@router.get("")
def list_updates(
    limit: int = Query(20, ge=1, le=100),
    tag: str | None = None,
    include_drafts: bool = False,
    user: dict | None = Depends(current_user),
) -> dict:
    """公开列表默认只返回已发布；管理员可带 include_drafts 查看草稿。"""
    can_see_drafts = bool(has_perm(user, "updates.manage") and include_drafts)
    where = [] if can_see_drafts else ["u.status = 'published'"]
    params: list = []
    if tag:
        where.append("u.tags LIKE ?")
        params.append(f'%"{tag}"%')
    sql = _SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY COALESCE(u.published_at, u.created_at) DESC LIMIT ?"
    params.append(limit)

    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
    return {"items": [_shape(r) for r in rows]}


@router.get("/{slug}")
def get_update(slug: str) -> dict:
    with get_db() as conn:
        row = query_one(conn, _SELECT + " WHERE u.slug = ?", (slug,))
    if row is None or row["status"] != "published":
        raise HTTPException(404, "动态不存在")
    return _shape(row)


@router.post("", status_code=201)
async def create_update(payload: UpdateIn, admin: dict = Depends(_manage)) -> dict:
    slug = payload.slug or _slugify(payload.title)
    now = iso(now_utc())
    published_at = now if payload.status == "published" else None
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM updates WHERE slug = ?", (slug,)):
            raise HTTPException(409, f"slug 已存在：{slug}")
        new_id = insert(
            conn,
            """INSERT INTO updates
               (slug, version, title, summary, body, tags, status, published_at,
                author_id, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                slug,
                payload.version,
                payload.title,
                payload.summary,
                payload.body,
                dump_json(payload.tags),
                payload.status,
                published_at,
                admin["id"],
                now,
                now,
            ),
        )
        row = query_one(conn, _SELECT + " WHERE u.id = ?", (new_id,))
        action = f"update.create.{payload.status}"
        audit.record(admin, action, f"update:{new_id}", payload.title, conn=conn)
    if payload.status == "published":
        await emit("update.published", {"slug": slug, "title": payload.title})
    return _shape(row or {})


@router.patch("/{update_id}")
async def update_update(
    update_id: int, payload: UpdateIn, admin: dict = Depends(_manage)
) -> dict:
    now = iso(now_utc())
    with get_db() as conn:
        current = query_one(conn, "SELECT * FROM updates WHERE id = ?", (update_id,))
        if current is None:
            raise HTTPException(404, "动态不存在")
        was_published = current["status"] == "published"
        published_at = current["published_at"]
        if payload.status == "published" and not was_published:
            published_at = now
        conn.execute(
            """UPDATE updates SET title=?, summary=?, body=?, version=?, tags=?,
                      status=?, published_at=?, updated_at=? WHERE id=?""",
            (
                payload.title,
                payload.summary,
                payload.body,
                payload.version,
                dump_json(payload.tags),
                payload.status,
                published_at,
                now,
                update_id,
            ),
        )
        row = query_one(conn, _SELECT + " WHERE u.id = ?", (update_id,))
        action = f"update.edit.{payload.status}"
        audit.record(admin, action, f"update:{update_id}", payload.title, conn=conn)
    if payload.status == "published" and not was_published:
        await emit("update.published", {"slug": current["slug"], "title": payload.title})
    return _shape(row or {})


@router.delete("/{update_id}")
def delete_update(update_id: int, admin: dict = Depends(_manage)) -> dict:
    with get_db() as conn:
        changed = conn.execute("DELETE FROM updates WHERE id = ?", (update_id,)).rowcount
        if changed:
            audit.record(admin, "update.delete", f"update:{update_id}", conn=conn)
    if not changed:
        raise HTTPException(404, "动态不存在")
    return {"ok": True}
