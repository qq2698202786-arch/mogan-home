"""留言墙：文字 / 照片 / 语音 / 视频寄语。前端把每一条渲染成一朵云。

审核策略（由管理台「留言墙审核」开关控制，默认开启）：
  · 开启：登录成员的文字直接上墙（内部信任）；访客留言与所有图片、音视频
    进待审队列——媒体无法快速扫读，先审后展示可以避免门户被滥用。
  · 关闭：全部直接上墙。
被禁言的成员不能留言。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile

from ..db import get_db, insert, query_all, query_one
from ..events import emit
from ..models import WallModerateIn, WallTextIn
from ..security import (
    current_user,
    ensure_can_post,
    has_perm,
    iso,
    now_utc,
    require_perm,
    require_user,
)
from ..services import audit, mentions, sitecfg
from ..services import media as media_service

router = APIRouter(prefix="/api/wall", tags=["wall"])


def shape(row: dict) -> dict:
    row = dict(row)
    if row.get("media_path"):
        row["media_url"] = f"/media/{row['media_path']}"
    row.pop("media_path", None)
    avatar_file = row.pop("avatar_file", None)
    row["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    row["liked"] = bool(row.get("liked"))
    return row


SELECT = """SELECT w.*, u.display_name AS user_name, u.avatar_hue, u.avatar_file,
                   (SELECT 1 FROM wall_likes l WHERE l.post_id = w.id AND l.user_id = ?) AS liked
            FROM wall_posts w LEFT JOIN users u ON u.id = w.author_id"""


@router.get("")
def list_posts(
    request: Request,
    limit: int = Query(60, ge=1, le=200),
    include_pending: bool = False,
    before: int | None = Query(None, ge=1, description="分页：返回 id 小于它的留言"),
) -> dict:
    user = current_user(request)
    can_moderate = has_perm(user, "content.moderate")
    where: list[str] = [] if (can_moderate and include_pending) else ["w.status = 'approved'"]
    params: list = [user["id"] if user else 0]
    if before:
        where.append("w.id < ?")
        params.append(before)
    sql = SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY w.id DESC LIMIT ?"
    params.append(limit)

    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
    return {
        "items": [shape(r) for r in rows],
        "allow_guest": sitecfg.get("wall_allow_guest"),
        "require_review": sitecfg.get("wall_require_review"),
    }


def _status_for(user: dict | None, kind: str) -> str:
    if not sitecfg.get("wall_require_review"):
        return "approved"
    if user is not None and kind == "text":
        # 内部成员的文字寄语直接上墙，媒体仍走审核
        return "approved"
    return "pending"


def _guard_author(user: dict | None, guest_name: str | None) -> str | None:
    if user is None and not sitecfg.get("wall_allow_guest"):
        raise HTTPException(401, "请先登录后再留言")
    ensure_can_post(user)
    guest = (guest_name or "").strip() or None
    if user is None and not guest:
        raise HTTPException(400, "访客留言请填写称呼")
    return None if user else guest


@router.post("", status_code=201)
async def post_text(payload: WallTextIn, request: Request) -> dict:
    user = current_user(request)
    guest = _guard_author(user, payload.guest_name)
    status = _status_for(user, "text")
    created = iso(now_utc())
    with get_db() as conn:
        new_id = insert(
            conn,
            """INSERT INTO wall_posts
               (author_id, guest_name, kind, text, mood, status, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (
                user["id"] if user else None,
                guest,
                "text",
                payload.text,
                payload.mood,
                status,
                created,
            ),
        )
        row = query_one(conn, SELECT + " WHERE w.id = ?", (user["id"] if user else 0, new_id))

    post = shape(row or {})
    if status == "approved":
        await emit("wall.post", post)
        await mentions.notify_mentions(
            text=post.get("text"),
            actor_id=user["id"] if user else None,
            actor_name=post.get("user_name") or post.get("guest_name") or "访客",
            source_type="wall",
            source_id=int(post["id"]),
            target_url="#/wall",
        )
    return post


@router.post("/media", status_code=201)
async def post_media(
    request: Request,
    file: UploadFile = File(...),
    text: str = Form(""),
    mood: str = Form(""),
    guest_name: str = Form(""),
    seconds: float = Form(0.0),
) -> dict:
    user = current_user(request)
    guest = _guard_author(user, guest_name)
    if len(text) > 600:
        raise HTTPException(400, "附言不超过 600 字")

    saved = await media_service.save_upload(file)
    status = _status_for(user, saved.kind)
    created = iso(now_utc())

    with get_db() as conn:
        new_id = insert(
            conn,
            """INSERT INTO wall_posts
               (author_id, guest_name, kind, text, media_path, media_mime, media_bytes,
                media_seconds, mood, status, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                user["id"] if user else None,
                guest,
                saved.kind,
                text.strip() or None,
                saved.filename,
                saved.mime,
                saved.bytes,
                seconds or None,
                mood.strip()[:16] or None,
                status,
                created,
            ),
        )
        row = query_one(conn, SELECT + " WHERE w.id = ?", (user["id"] if user else 0, new_id))

    post = shape(row or {})
    if status == "approved":
        await emit("wall.post", post)
        await mentions.notify_mentions(
            text=post.get("text"),
            actor_id=user["id"] if user else None,
            actor_name=post.get("user_name") or post.get("guest_name") or "访客",
            source_type="wall",
            source_id=int(post["id"]),
            target_url="#/wall",
        )
    return post


@router.post("/{post_id}/like")
async def toggle_like(post_id: int, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        post = query_one(conn, "SELECT id, status FROM wall_posts WHERE id = ?", (post_id,))
        if post is None or post["status"] != "approved":
            raise HTTPException(404, "留言不存在")
        existing = query_one(
            conn,
            "SELECT 1 AS x FROM wall_likes WHERE post_id = ? AND user_id = ?",
            (post_id, user["id"]),
        )
        if existing:
            conn.execute(
                "DELETE FROM wall_likes WHERE post_id = ? AND user_id = ?", (post_id, user["id"])
            )
            conn.execute("UPDATE wall_posts SET likes = MAX(0, likes - 1) WHERE id = ?", (post_id,))
            liked = False
        else:
            conn.execute(
                "INSERT INTO wall_likes (post_id, user_id, created_at) VALUES (?,?,?)",
                (post_id, user["id"], iso(now_utc())),
            )
            conn.execute("UPDATE wall_posts SET likes = likes + 1 WHERE id = ?", (post_id,))
            liked = True
        count = query_one(conn, "SELECT likes FROM wall_posts WHERE id = ?", (post_id,))
    likes = int(count["likes"]) if count else 0
    # 让其他人天空里的那朵云也"长大"一点
    await emit("wall.like", {"id": post_id, "likes": likes})
    return {"liked": liked, "likes": likes}


# ── 审核（版主与管理员）──────────────────────────────────────────────────


async def apply_moderation(post_ids: list[int], action: str, actor: dict) -> int:
    """单条与批量审核共用。返回实际影响的条数。"""
    status = {"approve": "approved", "hide": "hidden"}.get(action)
    affected = 0
    newly_visible: list[dict] = []
    with get_db() as conn:
        for post_id in post_ids:
            row = query_one(
                conn, "SELECT id, status, media_path FROM wall_posts WHERE id = ?", (post_id,)
            )
            if row is None:
                continue
            if action == "delete":
                conn.execute("DELETE FROM wall_posts WHERE id = ?", (post_id,))
                mentions.delete_for_source("wall", post_id, conn=conn)
                media_service.remove(row["media_path"])
            else:
                if row["status"] == status:
                    continue
                conn.execute("UPDATE wall_posts SET status = ? WHERE id = ?", (status, post_id))
                if status == "approved":
                    full = query_one(conn, SELECT + " WHERE w.id = ?", (0, post_id))
                    if full:
                        newly_visible.append(shape(full))
            affected += 1
        if affected:
            audit.record(
                actor,
                f"wall.{action}",
                ",".join(f"wall:{i}" for i in post_ids[:20]),
                f"{affected} 条",
                conn=conn,
            )
    for post in newly_visible:
        await emit("wall.post", post)
        if post.get("text"):
            await mentions.notify_mentions(
                text=post.get("text"),
                actor_id=post.get("author_id"),
                actor_name=post.get("user_name") or post.get("guest_name") or "访客",
                source_type="wall",
                source_id=int(post["id"]),
                target_url="#/wall",
            )
    if action != "approve" and affected:
        await emit("wall.remove", {"ids": post_ids})
    return affected


@router.patch("/{post_id}")
async def moderate(
    post_id: int,
    payload: WallModerateIn,
    actor: dict = Depends(require_perm("content.moderate")),
) -> dict:
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM wall_posts WHERE id = ?", (post_id,)) is None:
            raise HTTPException(404, "留言不存在")
    if payload.status == "pending":
        with get_db() as conn:
            conn.execute("UPDATE wall_posts SET status = 'pending' WHERE id = ?", (post_id,))
            audit.record(actor, "wall.pending", f"wall:{post_id}", conn=conn)
    else:
        action = "approve" if payload.status == "approved" else "hide"
        await apply_moderation([post_id], action, actor)
    return {"ok": True, "status": payload.status}


@router.delete("/{post_id}")
async def delete_post(
    post_id: int, actor: dict = Depends(require_perm("content.moderate"))
) -> dict:
    if not await apply_moderation([post_id], "delete", actor):
        raise HTTPException(404, "留言不存在")
    return {"ok": True}


@router.get("/pending")
def pending(actor: dict = Depends(require_perm("content.moderate"))) -> dict:
    with get_db() as conn:
        rows = query_all(conn, SELECT + " WHERE w.status = 'pending' ORDER BY w.id DESC", (0,))
    return {"items": [shape(r) for r in rows]}
