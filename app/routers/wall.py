"""留言墙：文字 / 语音 / 视频寄语。

审核策略：
  · 登录成员发的文字默认直接通过（内部信任）；
  · 访客（未登录）与所有音视频默认进待审队列——音视频无法快速人工扫读，
    且体积大，先审后展示可以避免门户被滥用。
  · 管理员可在后台批量通过/隐藏。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile

from ..config import settings
from ..db import get_db, insert, query_all, query_one
from ..events import emit
from ..models import WallModerateIn, WallTextIn
from ..security import current_user, iso, now_utc, require_admin, require_user
from ..services import media as media_service

router = APIRouter(prefix="/api/wall", tags=["wall"])


def _shape(row: dict) -> dict:
    row = dict(row)
    if row.get("media_path"):
        row["media_url"] = f"/media/{row['media_path']}"
    row.pop("media_path", None)
    row["liked"] = bool(row.get("liked"))
    return row


_SELECT = """SELECT w.*, u.display_name AS user_name, u.avatar_hue,
                    (SELECT 1 FROM wall_likes l WHERE l.post_id = w.id AND l.user_id = ?) AS liked
             FROM wall_posts w LEFT JOIN users u ON u.id = w.author_id"""


@router.get("")
def list_posts(
    request: Request,
    limit: int = Query(60, ge=1, le=200),
    include_pending: bool = False,
) -> dict:
    user = current_user(request)
    is_admin = bool(user and user["role"] == "admin")
    where = [] if (is_admin and include_pending) else ["w.status = 'approved'"]
    sql = _SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY w.id DESC LIMIT ?"
    params = [user["id"] if user else 0, limit]

    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
    return {
        "items": [_shape(r) for r in rows],
        "allow_guest": settings.wall_allow_guest,
        "require_review": settings.wall_require_review,
    }


def _status_for(user: dict | None, kind: str) -> str:
    if user is None:
        return "pending"
    if kind == "text" and not settings.wall_require_review:
        return "approved"
    if kind == "text":
        # 内部成员的文字寄语直接上墙，音视频仍走审核
        return "approved"
    return "pending"


@router.post("", status_code=201)
async def post_text(payload: WallTextIn, request: Request) -> dict:
    user = current_user(request)
    if user is None and not settings.wall_allow_guest:
        raise HTTPException(401, "请先登录后再留言")
    guest = (payload.guest_name or "").strip() or None
    if user is None and not guest:
        raise HTTPException(400, "访客留言请填写称呼")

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
        row = query_one(conn, _SELECT + " WHERE w.id = ?", (user["id"] if user else 0, new_id))

    post = _shape(row or {})
    if status == "approved":
        await emit("wall.post", post)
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
    if user is None and not settings.wall_allow_guest:
        raise HTTPException(401, "请先登录后再留言")
    guest = guest_name.strip() or None
    if user is None and not guest:
        raise HTTPException(400, "访客留言请填写称呼")

    saved = await media_service.save_upload(file)
    kind = "video" if saved.mime.startswith("video/") else "audio"
    status = _status_for(user, kind)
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
                kind,
                text.strip() or None,
                saved.filename,
                saved.mime,
                saved.bytes,
                seconds or None,
                mood.strip() or None,
                status,
                created,
            ),
        )
        row = query_one(conn, _SELECT + " WHERE w.id = ?", (user["id"] if user else 0, new_id))

    post = _shape(row or {})
    if status == "approved":
        await emit("wall.post", post)
    return post


@router.post("/{post_id}/like")
def toggle_like(post_id: int, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        post = query_one(conn, "SELECT id, status FROM wall_posts WHERE id = ?", (post_id,))
        if post is None:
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
    return {"liked": liked, "likes": int(count["likes"]) if count else 0}


@router.patch("/{post_id}")
def moderate(post_id: int, payload: WallModerateIn, admin: dict = Depends(require_admin)) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT id FROM wall_posts WHERE id = ?", (post_id,))
        if row is None:
            raise HTTPException(404, "留言不存在")
        conn.execute("UPDATE wall_posts SET status = ? WHERE id = ?", (payload.status, post_id))
    return {"ok": True, "status": payload.status}


@router.delete("/{post_id}")
def delete_post(post_id: int, admin: dict = Depends(require_admin)) -> dict:
    with get_db() as conn:
        changed = conn.execute("DELETE FROM wall_posts WHERE id = ?", (post_id,)).rowcount
    if not changed:
        raise HTTPException(404, "留言不存在")
    return {"ok": True}


@router.get("/pending")
def pending(admin: dict = Depends(require_admin)) -> dict:
    with get_db() as conn:
        rows = query_all(conn, _SELECT + " WHERE w.status = 'pending' ORDER BY w.id DESC", (0,))
    return {"items": [_shape(r) for r in rows]}
