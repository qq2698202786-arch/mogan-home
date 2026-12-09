"""技术论坛：分类 → 主题 → 回复。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from ..db import get_db, insert, query_all, query_one
from ..models import ReplyIn, ThreadIn
from ..security import iso, now_utc, require_perm, require_poster
from ..services import audit, mentions
from ..services import media as media_service

_moderator = require_perm("content.moderate")
#: 论坛插图仅收位图（拒绝 SVG，防止同源存储型 XSS）
FORUM_IMAGE_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
FORUM_IMAGE_MAX_MB = 10


def _shape(row: dict) -> dict:
    """把库里的头像文件名换成可直接用于 <img> 的地址。"""
    avatar_file = row.pop("avatar_file", None)
    row["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    return row


router = APIRouter(prefix="/api/forum", tags=["forum"])


@router.get("/categories")
def categories() -> dict:
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT c.*, COUNT(t.id) AS thread_count,
                      COALESCE(SUM(t.reply_count), 0) AS reply_count
               FROM forum_categories c
               LEFT JOIN forum_threads t ON t.category_id = c.id
               GROUP BY c.id ORDER BY c.sort, c.id""",
        )
    return {"items": rows}


@router.get("/threads")
def threads(
    category: str | None = None,
    q: str | None = None,
    limit: int = Query(30, ge=1, le=100),
) -> dict:
    where, params = [], []
    if category:
        where.append("c.slug = ?")
        params.append(category)
    if q:
        where.append("(t.title LIKE ? OR t.body LIKE ?)")
        params.extend([f"%{q}%", f"%{q}%"])
    sql = """SELECT t.*, c.slug AS category_slug, c.name AS category_name,
                    u.display_name AS author_name, u.avatar_hue, u.avatar_file
             FROM forum_threads t
             JOIN forum_categories c ON c.id = t.category_id
             LEFT JOIN users u ON u.id = t.author_id"""
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY t.pinned DESC, COALESCE(t.last_reply_at, t.created_at) DESC LIMIT ?"
    params.append(limit)
    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
    return {"items": [_shape(r) for r in rows]}


@router.get("/threads/{thread_id}")
def thread_detail(thread_id: int) -> dict:
    with get_db() as conn:
        thread = query_one(
            conn,
            """SELECT t.*, c.slug AS category_slug, c.name AS category_name,
                      u.display_name AS author_name, u.avatar_hue, u.avatar_file
               FROM forum_threads t
               JOIN forum_categories c ON c.id = t.category_id
               LEFT JOIN users u ON u.id = t.author_id
               WHERE t.id = ?""",
            (thread_id,),
        )
        if thread is None:
            raise HTTPException(404, "主题不存在")
        conn.execute("UPDATE forum_threads SET views = views + 1 WHERE id = ?", (thread_id,))
        replies = query_all(
            conn,
            """SELECT r.*, u.display_name AS author_name, u.avatar_hue, u.avatar_file
               FROM forum_replies r LEFT JOIN users u ON u.id = r.author_id
               WHERE r.thread_id = ? ORDER BY r.id ASC""",
            (thread_id,),
        )
    thread["views"] = int(thread["views"]) + 1
    return {"thread": _shape(thread), "replies": [_shape(r) for r in replies]}


@router.post("/threads", status_code=201)
async def create_thread(payload: ThreadIn, user: dict = Depends(require_poster)) -> dict:
    now = iso(now_utc())
    with get_db() as conn:
        cat = query_one(
            conn, "SELECT id FROM forum_categories WHERE id = ?", (payload.category_id,)
        )
        if cat is None:
            raise HTTPException(404, "分类不存在")
        new_id = insert(
            conn,
            """INSERT INTO forum_threads
               (category_id, author_id, title, body, last_reply_at, created_at)
               VALUES (?,?,?,?,?,?)""",
            (payload.category_id, user["id"], payload.title, payload.body, now, now),
        )
        row = query_one(conn, "SELECT * FROM forum_threads WHERE id = ?", (new_id,))
    await mentions.notify_mentions(
        text=f"{payload.title}\n{payload.body}",
        actor_id=user["id"],
        actor_name=user["display_name"],
        source_type="thread",
        source_id=new_id,
        target_url=f"#/forum/t/{new_id}",
        preview_text=f"{payload.title} · {payload.body}",
    )
    return row or {}


@router.post("/threads/{thread_id}/replies", status_code=201)
async def create_reply(
    thread_id: int, payload: ReplyIn, user: dict = Depends(require_poster)
) -> dict:
    now = iso(now_utc())
    with get_db() as conn:
        thread = query_one(
            conn, "SELECT id, title, locked FROM forum_threads WHERE id = ?", (thread_id,)
        )
        if thread is None:
            raise HTTPException(404, "主题不存在")
        if thread["locked"]:
            raise HTTPException(403, "该主题已锁定，不能回复")
        new_id = insert(
            conn,
            """INSERT INTO forum_replies (thread_id, author_id, body, created_at)
               VALUES (?,?,?,?)""",
            (thread_id, user["id"], payload.body, now),
        )
        conn.execute(
            "UPDATE forum_threads SET reply_count = reply_count + 1, last_reply_at = ? "
            "WHERE id = ?",
            (now, thread_id),
        )
        row = query_one(
            conn,
            """SELECT r.*, u.display_name AS author_name, u.avatar_hue, u.avatar_file
               FROM forum_replies r LEFT JOIN users u ON u.id = r.author_id WHERE r.id = ?""",
            (new_id,),
        )
    await mentions.notify_mentions(
        text=payload.body,
        actor_id=user["id"],
        actor_name=user["display_name"],
        source_type="reply",
        source_id=new_id,
        target_url=f"#/forum/t/{thread_id}",
        preview_text=f"回复「{thread['title']}」：{payload.body}",
    )
    return _shape(row or {})


@router.post("/threads/{thread_id}/pin")
def toggle_pin(thread_id: int, actor: dict = Depends(_moderator)) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT pinned FROM forum_threads WHERE id = ?", (thread_id,))
        if row is None:
            raise HTTPException(404, "主题不存在")
        value = 0 if row["pinned"] else 1
        conn.execute("UPDATE forum_threads SET pinned = ? WHERE id = ?", (value, thread_id))
        action = "forum.pin" if value else "forum.unpin"
        audit.record(actor, action, f"thread:{thread_id}", conn=conn)
    return {"pinned": bool(value)}


@router.post("/threads/{thread_id}/lock")
def toggle_lock(thread_id: int, actor: dict = Depends(_moderator)) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT locked FROM forum_threads WHERE id = ?", (thread_id,))
        if row is None:
            raise HTTPException(404, "主题不存在")
        value = 0 if row["locked"] else 1
        conn.execute("UPDATE forum_threads SET locked = ? WHERE id = ?", (value, thread_id))
        action = "forum.lock" if value else "forum.unlock"
        audit.record(actor, action, f"thread:{thread_id}", conn=conn)
    return {"locked": bool(value)}


@router.delete("/threads/{thread_id}")
def delete_thread(thread_id: int, actor: dict = Depends(_moderator)) -> dict:
    """删除主题。回复由外键 ON DELETE CASCADE 一并清除。"""
    with get_db() as conn:
        row = query_one(conn, "SELECT title FROM forum_threads WHERE id = ?", (thread_id,))
        if row is None:
            raise HTTPException(404, "主题不存在")
        reply_ids = [
            r["id"]
            for r in query_all(
                conn, "SELECT id FROM forum_replies WHERE thread_id = ?", (thread_id,)
            )
        ]
        conn.execute("DELETE FROM forum_threads WHERE id = ?", (thread_id,))
        mentions.delete_for_source("thread", thread_id, conn=conn)
        for rid in reply_ids:
            mentions.delete_for_source("reply", rid, conn=conn)
        audit.record(actor, "forum.delete", f"thread:{thread_id}", row["title"], conn=conn)
    return {"ok": True}


@router.delete("/replies/{reply_id}")
def delete_reply(reply_id: int, actor: dict = Depends(_moderator)) -> dict:
    """删除单条回复，并同步冗余的 reply_count / last_reply_at。"""
    with get_db() as conn:
        row = query_one(conn, "SELECT thread_id, body FROM forum_replies WHERE id = ?", (reply_id,))
        if row is None:
            raise HTTPException(404, "回复不存在")
        conn.execute("DELETE FROM forum_replies WHERE id = ?", (reply_id,))
        mentions.delete_for_source("reply", reply_id, conn=conn)
        conn.execute(
            """UPDATE forum_threads SET
                 reply_count = (SELECT COUNT(*) FROM forum_replies WHERE thread_id = :t),
                 last_reply_at = COALESCE(
                   (SELECT MAX(created_at) FROM forum_replies WHERE thread_id = :t), created_at)
               WHERE id = :t""",
            {"t": row["thread_id"]},
        )
        audit.record(actor, "forum.reply.delete", f"reply:{reply_id}", row["body"][:80], conn=conn)
    return {"ok": True}


@router.post("/media", status_code=201)
async def upload_image(
    file: UploadFile = File(...),
    _user: dict = Depends(require_poster),
) -> dict:
    """论坛富文本编辑器插图上传：存到 data/media，返回可直接嵌入正文的 /media/ 地址。"""
    declared = (file.content_type or "").split(";")[0].strip().lower()
    if declared not in FORUM_IMAGE_TYPES:
        raise HTTPException(415, "论坛插图只支持 JPG / PNG / WebP / GIF")
    saved = await media_service.save_upload(file, max_mb=FORUM_IMAGE_MAX_MB)
    return {
        "url": f"/media/{saved.filename}",
        "filename": saved.filename,
        "mime": saved.mime,
        "bytes": saved.bytes,
    }


@router.get("/stats")
def stats() -> dict:
    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT (SELECT COUNT(*) FROM forum_threads) AS threads,
                      (SELECT COUNT(*) FROM forum_replies) AS replies,
                      (SELECT COUNT(*) FROM users) AS members,
                      (SELECT COUNT(*) FROM wall_posts WHERE status='approved') AS wall""",
        )
    return row or {}
