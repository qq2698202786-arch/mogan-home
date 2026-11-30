"""审计日志：管理类操作留痕。

只记录"改了别人的东西或站点状态"的操作（审核、封禁、改角色、改设置……），
不记录普通成员自己的发帖——那是内容本身，不是管理行为。
"""

from __future__ import annotations

import sqlite3
from typing import Any

from ..db import get_db, query_all
from ..security import iso, now_utc


def record(
    actor: dict[str, Any] | None,
    action: str,
    target: str | None = None,
    detail: str | None = None,
    conn: sqlite3.Connection | None = None,
) -> None:
    """写一条日志。传入 conn 时与业务写入处于同一事务：要么都成功，要么都回滚。"""
    params = (
        actor["id"] if actor else None,
        (actor or {}).get("display_name") or (actor or {}).get("username") or "系统",
        action,
        target,
        (detail or "")[:500] or None,
        iso(now_utc()),
    )
    sql = """INSERT INTO audit_log (actor_id, actor_name, action, target, detail, created_at)
             VALUES (?,?,?,?,?,?)"""
    if conn is not None:
        conn.execute(sql, params)
        return
    with get_db() as own:
        own.execute(sql, params)


def recent(limit: int = 100, action: str | None = None) -> list[dict[str, Any]]:
    sql = "SELECT * FROM audit_log"
    params: list[Any] = []
    if action:
        sql += " WHERE action LIKE ?"
        params.append(f"{action}%")
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(max(1, min(limit, 500)))
    with get_db() as conn:
        return query_all(conn, sql, tuple(params))
