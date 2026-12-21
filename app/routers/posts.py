"""统一动态广场（合并原留言墙短动态 + 原技术论坛长文）。

设计约定：
  · 仅登录且未被禁言的成员可发帖与回复（与原论坛一致，历史访客留言保留只读展示）；
  · 复用 `forum_categories` 作为顶部话题芯片（#技术架构 / #莫干地信 等）；
  · 短动态（short）与长文（article）共用同一张 posts 表、同一套回复楼层、点赞与 @提及通知。
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field

from ..config import settings
from ..db import _sync_legacy_posts, execute, get_db, insert, query_all, query_one
from ..events import emit
from ..security import (
    current_user,
    has_perm,
    iso,
    now_utc,
    require_perm,
    require_poster,
    require_user,
)
from ..services import audit, mentions
from ..services import media as media_service

router = APIRouter(prefix="/api/posts", tags=["posts"])
_moderator = require_perm("content.moderate")


class PostMediaRef(BaseModel):
    media_path: str = Field(min_length=3, max_length=120)
    thumb_path: str | None = Field(default=None, max_length=120)
    kind: Literal["image", "audio", "video"] = "image"
    media_mime: str | None = Field(default=None, max_length=64)
    media_bytes: int | None = None
    media_seconds: float | None = None


class PostCreateIn(BaseModel):
    kind: Literal["short", "article"] = "short"
    title: str | None = Field(default=None, max_length=120)
    body: str = Field(default="", max_length=20000)
    category_id: int | None = None
    mood: str | None = Field(default=None, max_length=16)
    media: list[PostMediaRef] = Field(default_factory=list, max_length=9)


class PostReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=10000)


def _shape_media(row: dict) -> dict:
    thumb = row.get("thumb_path")
    return {
        "id": row["id"],
        "kind": row["kind"],
        "media_url": f"/media/{row['media_path']}",
        "thumb_url": f"/media/{thumb}" if thumb else f"/media/{row['media_path']}",
        "media_mime": row.get("media_mime"),
        "media_bytes": row.get("media_bytes"),
        "media_seconds": row.get("media_seconds"),
    }


def _shape_post(row: dict, media_rows: list[dict]) -> dict:
    out = dict(row)
    avatar_file = out.pop("avatar_file", None)
    out["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    out["liked"] = bool(out.get("liked"))
    out["pinned"] = bool(out.get("pinned"))
    out["locked"] = bool(out.get("locked"))
    out["author_name"] = out.get("user_name") or out.get("guest_name") or "成员"
    out["is_guest"] = bool(out.get("guest_name") and not out.get("author_id"))
    out["media"] = [_shape_media(m) for m in media_rows]
    return out


def _shape_reply(row: dict) -> dict:
    out = dict(row)
    avatar_file = out.pop("avatar_file", None)
    out["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    out["author_name"] = out.get("author_name") or "成员"
    return out


_POST_SELECT = """SELECT p.*,
       u.display_name AS user_name, u.username AS author_username,
       u.role AS author_role, u.avatar_hue, u.avatar_file,
       c.slug AS category_slug, c.name AS category_name,
       (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked
FROM posts p
LEFT JOIN users u ON u.id = p.author_id
LEFT JOIN forum_categories c ON c.id = p.category_id"""


def _attach_media(conn, rows: list[dict]) -> list[dict]:
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in ids)
    media_rows = query_all(
        conn,
        f"SELECT * FROM post_media WHERE post_id IN ({placeholders}) ORDER BY sort ASC, id ASC",  # noqa: S608
        tuple(ids),
    )
    by_post: dict[int, list[dict]] = {}
    for m in media_rows:
        by_post.setdefault(int(m["post_id"]), []).append(m)
    return [_shape_post(r, by_post.get(int(r["id"]), [])) for r in rows]


@router.get("")
def list_posts(
    request: Request,
    tab: Literal["all", "short", "article", "media"] = "all",
    category: str | None = None,
    q: str | None = None,
    before: int | None = Query(None, ge=1),
    limit: int = Query(30, ge=1, le=100),
) -> dict:
    user = current_user(request)
    uid = user["id"] if user else 0
    where = ["p.status = 'approved'"]
    params: list = [uid]

    if tab == "short":
        where.append("p.kind = 'short'")
    elif tab == "article":
        where.append("p.kind = 'article'")
    elif tab == "media":
        where.append("EXISTS (SELECT 1 FROM post_media pm WHERE pm.post_id = p.id)")

    if category:
        where.append("c.slug = ?")
        params.append(category)

    if q and q.strip():
        like = f"%{q.strip()}%"
        where.append("(COALESCE(p.title, '') LIKE ? OR p.body LIKE ?)")
        params.extend([like, like])

    if before:
        where.append("p.id < ?")
        params.append(before)

    sql = (
        f"{_POST_SELECT} WHERE {' AND '.join(where)} "
        "ORDER BY p.pinned DESC, p.created_at DESC, p.id DESC LIMIT ?"
    )
    params.append(limit + 1)

    with get_db() as conn:
        _sync_legacy_posts(conn)
        raw = query_all(conn, sql, tuple(params))
        has_more = len(raw) > limit
        items = _attach_media(conn, raw[:limit])
        categories = query_all(
            conn,
            """SELECT c.id, c.slug, c.name, c.description, c.sort,
                      COUNT(p.id) AS post_count
               FROM forum_categories c
               LEFT JOIN posts p ON p.category_id = c.id AND p.status = 'approved'
               GROUP BY c.id ORDER BY c.sort, c.id""",
        )

    return {"items": items, "categories": categories, "has_more": has_more}


@router.get("/by-thread/{thread_id}")
def resolve_legacy_thread(thread_id: int) -> dict:
    with get_db() as conn:
        _sync_legacy_posts(conn)
        row = query_one(
            conn, "SELECT id FROM posts WHERE legacy_source = ?", (f"thread:{thread_id}",)
        )
    if row is None:
        raise HTTPException(404, "主题不存在")
    return {"post_id": row["id"]}


@router.get("/{post_id}")
def post_detail(post_id: int, request: Request) -> dict:
    user = current_user(request)
    uid = user["id"] if user else 0
    with get_db() as conn:
        _sync_legacy_posts(conn)
        row = query_one(conn, f"{_POST_SELECT} WHERE p.id = ?", (uid, post_id))
        if row is None or (
            row["status"] != "approved" and not has_perm(user, "content.moderate")
        ):
            raise HTTPException(404, "动态不存在")
        conn.execute("UPDATE posts SET views = views + 1 WHERE id = ?", (post_id,))
        row["views"] = int(row["views"]) + 1
        media_rows = query_all(
            conn, "SELECT * FROM post_media WHERE post_id = ? ORDER BY sort ASC, id ASC", (post_id,)
        )
        replies = query_all(
            conn,
            """SELECT r.*, u.display_name AS author_name, u.username AS author_username,
                      u.role AS author_role, u.avatar_hue, u.avatar_file
               FROM post_replies r
               LEFT JOIN users u ON u.id = r.author_id
               WHERE r.post_id = ? ORDER BY r.id ASC""",
            (post_id,),
        )
    return {
        "post": _shape_post(row, media_rows),
        "replies": [_shape_reply(r) for r in replies],
    }


@router.post("/media", status_code=201)
async def upload_post_media(
    file: UploadFile = File(...),
    user: dict = Depends(require_poster),
) -> dict:
    saved = await media_service.save_upload(file)
    thumb = media_service.generate_thumbnail(saved.filename, saved.kind, max_width=720)
    return {
        "media_path": saved.filename,
        "thumb_path": thumb,
        "media_url": saved.url,
        "thumb_url": f"/media/{thumb}" if thumb else saved.url,
        "kind": saved.kind,
        "media_mime": saved.mime,
        "media_bytes": saved.bytes,
    }


@router.post("", status_code=201)
async def create_post(payload: PostCreateIn, user: dict = Depends(require_poster)) -> dict:
    body = payload.body.strip()
    title = (payload.title or "").strip() or None

    if payload.kind == "article":
        if not title or len(title) < 2:
            raise HTTPException(400, "长文标题至少 2 个字")
        if not body:
            raise HTTPException(400, "长文正文不能为空")
    else:
        if not body and not payload.media:
            raise HTTPException(400, "请填写内容或附加图片/音视频")
        if len(body) > 2000:
            raise HTTPException(400, "短动态不超过 2000 字，更长内容请切换为「写长文」")

    # 校验引用的媒体文件确实存在于 data/media/
    clean_media: list[PostMediaRef] = []
    for m in payload.media:
        safe = Path(m.media_path).name
        if safe != m.media_path or not (settings.media_dir / safe).is_file():
            raise HTTPException(400, "附件不存在，请重新上传")
        safe_thumb = None
        if m.thumb_path:
            st = Path(m.thumb_path).name
            if st == m.thumb_path and (settings.media_dir / st).is_file():
                safe_thumb = st
        clean_media.append(
            PostMediaRef(
                media_path=safe,
                thumb_path=safe_thumb,
                kind=m.kind,
                media_mime=m.media_mime,
                media_bytes=m.media_bytes,
                media_seconds=m.media_seconds,
            )
        )

    now = iso(now_utc())
    with get_db() as conn:
        cat_id = payload.category_id
        if cat_id is not None:
            cat = query_one(conn, "SELECT id FROM forum_categories WHERE id = ?", (cat_id,))
            if cat is None:
                raise HTTPException(404, "话题分类不存在")
        new_id = insert(
            conn,
            """INSERT INTO posts
               (kind, author_id, category_id, title, body, mood, status, last_reply_at, created_at)
               VALUES (?,?,?,?,?,?,'approved',?,?)""",
            (payload.kind, user["id"], cat_id, title, body, payload.mood, now, now),
        )
        for idx, m in enumerate(clean_media):
            conn.execute(
                """INSERT INTO post_media
                   (post_id, kind, media_path, thumb_path, media_mime, media_bytes, media_seconds, sort)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (
                    new_id,
                    m.kind,
                    m.media_path,
                    m.thumb_path,
                    m.media_mime,
                    m.media_bytes,
                    m.media_seconds,
                    idx,
                ),
            )
        row = query_one(conn, f"{_POST_SELECT} WHERE p.id = ?", (user["id"], new_id))
        media_rows = query_all(
            conn, "SELECT * FROM post_media WHERE post_id = ? ORDER BY sort ASC, id ASC", (new_id,)
        )

    shaped = _shape_post(row or {}, media_rows)
    await emit("post.created", shaped)
    mention_text = f"{title}\n{body}" if title else body
    await mentions.notify_mentions(
        text=mention_text,
        actor_id=user["id"],
        actor_name=user["display_name"],
        source_type="post",
        source_id=new_id,
        target_url=f"#/feed/p/{new_id}",
        preview_text=f"{title} · {body}" if title else body,
    )
    return shaped


@router.post("/{post_id}/like")
def toggle_like(post_id: int, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        post = query_one(conn, "SELECT id, likes FROM posts WHERE id = ?", (post_id,))
        if post is None:
            raise HTTPException(404, "动态不存在")
        exists = query_one(
            conn,
            "SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?",
            (post_id, user["id"]),
        )
        if exists:
            conn.execute(
                "DELETE FROM post_likes WHERE post_id = ? AND user_id = ?",
                (post_id, user["id"]),
            )
            conn.execute("UPDATE posts SET likes = MAX(0, likes - 1) WHERE id = ?", (post_id,))
            liked = False
        else:
            conn.execute(
                "INSERT INTO post_likes (post_id, user_id, created_at) VALUES (?,?,?)",
                (post_id, user["id"], iso(now_utc())),
            )
            conn.execute("UPDATE posts SET likes = likes + 1 WHERE id = ?", (post_id,))
            liked = True
        updated = query_one(conn, "SELECT likes FROM posts WHERE id = ?", (post_id,))
    return {"post_id": post_id, "liked": liked, "likes": int((updated or {}).get("likes", 0))}


@router.post("/{post_id}/replies", status_code=201)
async def create_reply(
    post_id: int, payload: PostReplyIn, user: dict = Depends(require_poster)
) -> dict:
    body = payload.body.strip()
    if not body:
        raise HTTPException(400, "回复内容不能为空")
    now = iso(now_utc())
    with get_db() as conn:
        post = query_one(conn, "SELECT id, title, locked FROM posts WHERE id = ?", (post_id,))
        if post is None:
            raise HTTPException(404, "动态不存在")
        if post["locked"]:
            raise HTTPException(403, "该动态已锁定，不能回复")
        reply_id = insert(
            conn,
            "INSERT INTO post_replies (post_id, author_id, body, created_at) VALUES (?,?,?,?)",
            (post_id, user["id"], body, now),
        )
        conn.execute(
            "UPDATE posts SET reply_count = reply_count + 1, last_reply_at = ? WHERE id = ?",
            (now, post_id),
        )
        row = query_one(
            conn,
            """SELECT r.*, u.display_name AS author_name, u.username AS author_username,
                      u.role AS author_role, u.avatar_hue, u.avatar_file
               FROM post_replies r
               LEFT JOIN users u ON u.id = r.author_id WHERE r.id = ?""",
            (reply_id,),
        )
    await mentions.notify_mentions(
        text=body,
        actor_id=user["id"],
        actor_name=user["display_name"],
        source_type="post_reply",
        source_id=reply_id,
        target_url=f"#/feed/p/{post_id}",
    )
    return _shape_reply(row or {})


@router.post("/{post_id}/pin")
def toggle_pin(post_id: int, user: dict = Depends(_moderator)) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT pinned FROM posts WHERE id = ?", (post_id,))
        if row is None:
            raise HTTPException(404, "动态不存在")
        new_val = 0 if row["pinned"] else 1
        conn.execute("UPDATE posts SET pinned = ? WHERE id = ?", (new_val, post_id))
    audit.record(user, "post.pin", f"post:{post_id}", f"pinned={new_val}")
    return {"post_id": post_id, "pinned": bool(new_val)}


@router.post("/{post_id}/lock")
def toggle_lock(post_id: int, user: dict = Depends(_moderator)) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT locked FROM posts WHERE id = ?", (post_id,))
        if row is None:
            raise HTTPException(404, "动态不存在")
        new_val = 0 if row["locked"] else 1
        conn.execute("UPDATE posts SET locked = ? WHERE id = ?", (new_val, post_id))
    audit.record(user, "post.lock", f"post:{post_id}", f"locked={new_val}")
    return {"post_id": post_id, "locked": bool(new_val)}


@router.delete("/replies/{reply_id}", status_code=204)
def delete_reply(reply_id: int, user: dict = Depends(require_user)) -> None:
    with get_db() as conn:
        row = query_one(conn, "SELECT id, post_id, author_id FROM post_replies WHERE id = ?", (reply_id,))
        if row is None:
            raise HTTPException(404, "回复不存在")
        if row["author_id"] != user["id"] and not has_perm(user, "content.moderate"):
            raise HTTPException(403, "只能删除自己的回复")
        execute(conn, "DELETE FROM post_replies WHERE id = ?", (reply_id,))
        conn.execute(
            "UPDATE posts SET reply_count = MAX(0, reply_count - 1) WHERE id = ?",
            (row["post_id"],),
        )
    audit.record(user, "post.reply.delete", f"post_reply:{reply_id}")


@router.delete("/{post_id}", status_code=204)
def delete_post(post_id: int, user: dict = Depends(require_user)) -> None:
    with get_db() as conn:
        row = query_one(
            conn, "SELECT id, author_id, legacy_source FROM posts WHERE id = ?", (post_id,)
        )
        if row is None:
            raise HTTPException(404, "动态不存在")
        if row["author_id"] != user["id"] and not has_perm(user, "content.moderate"):
            raise HTTPException(403, "只能删除自己的动态")
        media_rows = query_all(
            conn, "SELECT media_path, thumb_path FROM post_media WHERE post_id = ?", (post_id,)
        )
        execute(conn, "DELETE FROM posts WHERE id = ?", (post_id,))
        # 非历史共享文件才清理磁盘，避免影响老表引用
        if not row["legacy_source"]:
            for m in media_rows:
                media_service.remove(m["media_path"])
                media_service.remove(m["thumb_path"])
    audit.record(user, "post.delete", f"post:{post_id}")
