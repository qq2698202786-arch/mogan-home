"""管理台接口。

与各业务路由的分工：
  · 业务路由负责"我能改自己的东西"（发帖、留言、点赞）；
  · 这里负责"管理员视角"的聚合与越权操作（改别人的角色、看草稿、删主题）。

放在单独模块里，是为了让"哪些能力只属于管理员"一眼可见，
而不是散落在十几个 `if user["role"] == "admin"` 里。
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..db import get_db, query_all, query_one
from ..security import require_admin
from ..services import delivery

router = APIRouter(prefix="/api/admin", tags=["admin"])


class RoleIn(BaseModel):
    role: Literal["member", "admin"]


@router.get("/overview")
def overview(admin: dict = Depends(require_admin)) -> dict:
    """管理台首屏需要的全部计数，一次查完，避免前端发 6 个请求。"""
    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT
                 (SELECT COUNT(*) FROM users) AS members,
                 (SELECT COUNT(*) FROM users WHERE role = 'admin') AS admins,
                 (SELECT COUNT(*) FROM wall_posts WHERE status = 'pending') AS wall_pending,
                 (SELECT COUNT(*) FROM wall_posts WHERE status = 'approved') AS wall_approved,
                 (SELECT COUNT(*) FROM updates WHERE status = 'draft') AS update_drafts,
                 (SELECT COUNT(*) FROM updates WHERE status = 'published') AS updates,
                 (SELECT COUNT(*) FROM forum_threads) AS threads,
                 (SELECT COUNT(*) FROM broadcast_messages
                   WHERE status IN ('failed', 'partial')) AS broadcast_issues,
                 (SELECT COUNT(*) FROM broadcast_channels
                   WHERE enabled = 0) AS channels_disabled""",
        )
    data = row or {}
    # 用 provider 自己的 configured() 判断，别在这里另写一套字符串启发式——
    # 两套判定迟早会不一致，而"以为配好了其实没配"正是最危险的状态。
    channels = delivery.list_channels()
    data["channels"] = len(channels)
    data["channels_unconfigured"] = sum(
        1 for c in channels if c["kind"] != "inapp" and not c["configured"]
    )
    return data


@router.get("/members")
def members(admin: dict = Depends(require_admin)) -> dict:
    """比公开成员列表多出 username / email / 创建时间，供管理台使用。"""
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT id, username, display_name, role, email, created_at, last_seen_at
               FROM users ORDER BY role DESC, id ASC""",
        )
    return {"items": rows}


@router.patch("/members/{user_id}")
def set_role(user_id: int, payload: RoleIn, admin: dict = Depends(require_admin)) -> dict:
    """调整成员角色。

    两条安全护栏，缺一不可：
      1. 不能撤销自己的管理员权限（防止手滑把自己锁在外面）；
      2. 系统里至少要保留一名管理员（防止把所有人降级后无人可管）。
    """
    with get_db() as conn:
        target = query_one(conn, "SELECT id, username, role FROM users WHERE id = ?", (user_id,))
        if target is None:
            raise HTTPException(404, "成员不存在")
        if user_id == admin["id"] and payload.role != "admin":
            raise HTTPException(400, "不能撤销自己的管理员权限")
        if target["role"] == "admin" and payload.role == "member":
            admins = query_one(conn, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")
            if admins and int(admins["n"]) <= 1:
                raise HTTPException(400, "至少要保留一名管理员")
        conn.execute("UPDATE users SET role = ? WHERE id = ?", (payload.role, user_id))
    return {"ok": True, "id": user_id, "role": payload.role}


@router.delete("/members/{user_id}")
def delete_member(user_id: int, admin: dict = Depends(require_admin)) -> dict:
    """删除成员。其发帖/留言会保留（外键 SET NULL），不会连带清空社区内容。"""
    if user_id == admin["id"]:
        raise HTTPException(400, "不能删除自己")
    with get_db() as conn:
        target = query_one(conn, "SELECT role FROM users WHERE id = ?", (user_id,))
        if target is None:
            raise HTTPException(404, "成员不存在")
        if target["role"] == "admin":
            admins = query_one(conn, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")
            if admins and int(admins["n"]) <= 1:
                raise HTTPException(400, "至少要保留一名管理员")
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return {"ok": True}
