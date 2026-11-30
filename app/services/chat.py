"""聊天消息的统一入口。

Web 端（WebSocket）和 SSH 终端共用这一个函数，保证：
  · 消息只落库一次、只广播一次，不会因为终端不同而出现两份历史；
  · 来源记为 web / ssh，便于在界面上区分"这是谁从哪儿说的"。
"""

from __future__ import annotations

import re
from datetime import timedelta
from typing import Any

from ..db import get_db, insert, query_all, query_one
from ..events import emit
from ..security import iso, now_utc

ROOM_PATTERN = re.compile(r"^[a-z0-9_-]{1,32}$")
MAX_HISTORY = 200


def post_message(
    *,
    room: str,
    display_name: str,
    body: str,
    source: str,
    author_id: int | None = None,
) -> dict[str, Any]:
    """落库并广播一条消息，返回可直接喂给前端的结构。"""
    room = room if ROOM_PATTERN.match(room) else "lobby"
    body = body.strip()
    if not body:
        raise ValueError("消息不能为空")

    created = iso(now_utc())
    with get_db() as conn:
        msg_id = insert(
            conn,
            """INSERT INTO chat_messages (room, author_id, display_name, body, source, created_at)
               VALUES (?,?,?,?,?,?)""",
            (room, author_id, display_name, body, source, created),
        )
        row = query_one(conn, "SELECT * FROM chat_messages WHERE id = ?", (msg_id,))

    message = {
        "id": msg_id,
        "room": room,
        "author_id": author_id,
        "display_name": display_name,
        "body": body,
        "source": source,
        "created_at": created,
    }
    # 同步派发；调用方在事件循环内 await 它
    return {"message": message, "row": row or message}


async def publish_message(message: dict[str, Any]) -> None:
    await emit("chat.message", message)


def recent(room: str = "lobby", limit: int = 60) -> list[dict[str, Any]]:
    room = room if ROOM_PATTERN.match(room) else "lobby"
    limit = max(1, min(limit, MAX_HISTORY))
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT id, room, author_id, display_name, body, source, created_at
               FROM chat_messages WHERE room = ? ORDER BY id DESC LIMIT ?""",
            (room, limit),
        )
    return list(reversed(rows))


def who_spoke_recently(minutes: int = 5) -> list[str]:
    """最近一段时间发过言的人（去重、按最后发言时间倒序）。"""
    cutoff = iso(now_utc() - timedelta(minutes=minutes))
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT display_name, MAX(id) AS last_id FROM chat_messages
               WHERE created_at >= ? GROUP BY display_name
               ORDER BY last_id DESC""",
            (cutoff,),
        )
    return [row["display_name"] for row in rows]


def online_hint() -> int:
    """粗略的在线人数：近 5 分钟在聊天里说过话的人数。

    时间比较用与应用层一致的 ISO 字符串（带 +00:00），不要用 SQLite 的
    datetime('now')——两者的文本格式不同，直接比较会得到错误结果。
    """
    cutoff = iso(now_utc() - timedelta(minutes=5))
    with get_db() as conn:
        row = query_one(
            conn,
            "SELECT COUNT(DISTINCT display_name) AS n FROM chat_messages WHERE created_at >= ?",
            (cutoff,),
        )
    return int(row["n"]) if row else 0
