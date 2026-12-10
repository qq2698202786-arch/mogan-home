"""@提及接口：候选成员查询、我的提及收件箱、标记已读。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import get_db, query_one
from ..security import require_user
from ..services import mentions

router = APIRouter(prefix="/api/mentions", tags=["mentions"])


@router.get("")
def list_mentions(
    unread_only: bool = False,
    limit: int = Query(40, ge=1, le=100),
    user: dict = Depends(require_user),
) -> dict:
    return {
        "items": mentions.list_for_user(user["id"], unread_only=unread_only, limit=limit),
        "unread": mentions.unread_count(user["id"]),
    }


@router.get("/candidates")
def list_candidates(
    q: str | None = None,
    limit: int = Query(200, ge=1, le=500),
    _user: dict = Depends(require_user),
) -> dict:
    """返回可 @ 的成员列表（含 username，仅限已登录成员访问，避免向匿名访客暴露登录名）。"""
    return {"items": mentions.candidates(q=q, limit=limit)}


@router.post("/{mention_id}/read")
def mark_one_read(mention_id: int, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        row = query_one(
            conn,
            "SELECT id FROM mentions WHERE id = ? AND recipient_id = ?",
            (mention_id, user["id"]),
        )
    if row is None:
        raise HTTPException(404, "通知不存在")
    unread = mentions.mark_read(user["id"], mention_id)
    return {"ok": True, "unread": unread}


@router.post("/read-all")
def mark_all_read(user: dict = Depends(require_user)) -> dict:
    unread = mentions.mark_read(user["id"])
    return {"ok": True, "unread": unread}
