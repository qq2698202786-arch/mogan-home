"""@提及服务：从文本解析 @username、落库通知、实时推送、查询与已读。

设计约定：
  · 仅按唯一且不可变的 username 匹配（大小写不敏感），避免重名 display_name 歧义；
  · 跳过围栏代码块、行内代码与邮箱地址（如 a@b.com）；
  · 不给自己发通知，不给已停用账号发通知；
  · 同一来源对同一接收人最多生成一条通知（UNIQUE 约束），重复 @ 或重新审核通过不刷屏。
"""

from __future__ import annotations

import re
from typing import Any

from ..db import get_db, query_all, query_one
from ..events import emit
from ..security import iso, now_utc

#: 与 RegisterIn 一致的用户名字符集，且前面不能紧挨用户名字符（排除邮箱 foo@bar.com）
MENTION_RE = re.compile(r"(?<![A-Za-z0-9_.\-])@([A-Za-z0-9_.\-]{2,32})")
_FENCED_CODE_RE = re.compile(r"```[\s\S]*?```")
_INLINE_CODE_RE = re.compile(r"`[^`\n]+`")

MAX_MENTIONS_PER_ITEM = 20

SOURCE_LABELS: dict[str, str] = {
    "chat": "聊天室",
    "thread": "论坛主题",
    "reply": "论坛回复",
    "wall": "留言墙",
    "post": "动态广场",
    "post_reply": "动态回复",
}


def extract_usernames(text: str | None) -> list[str]:
    """提取文本里被 @ 的用户名列表（小写去重，保序）。"""
    if not text:
        return []
    cleaned = _FENCED_CODE_RE.sub(" ", text)
    cleaned = _INLINE_CODE_RE.sub(" ", cleaned)
    seen: set[str] = set()
    out: list[str] = []
    for match in MENTION_RE.finditer(cleaned):
        # 句末标点如 "@lin." 去掉尾随点号
        raw = match.group(1).rstrip(".")
        if len(raw) < 2:
            continue
        key = raw.lower()
        if key not in seen:
            seen.add(key)
            out.append(key)
            if len(out) >= MAX_MENTIONS_PER_ITEM:
                break
    return out


def _snippet(text: str | None, limit: int = 120) -> str:
    compact = " ".join((text or "").split())
    if len(compact) <= limit:
        return compact
    return compact[: limit - 1] + "…"


def _shape(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    avatar_file = out.pop("actor_avatar_file", None)
    out["actor_avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    out["read"] = bool(out.get("read_at"))
    out["source_label"] = SOURCE_LABELS.get(out.get("source_type", ""), out.get("source_type", ""))
    return out


def record_mentions(
    *,
    text: str | None,
    actor_id: int | None,
    actor_name: str,
    source_type: str,
    source_id: int,
    target_url: str,
    preview_text: str | None = None,
) -> list[dict[str, Any]]:
    """解析并写入 @ 提及记录，返回本次新建的通知列表（供调用方推送 SSE）。"""
    usernames = extract_usernames(text)
    if not usernames:
        return []

    placeholders = ",".join("?" for _ in usernames)
    created = iso(now_utc())
    preview = _snippet(preview_text if preview_text is not None else text)
    created_items: list[dict[str, Any]] = []

    with get_db() as conn:
        recipients = query_all(
            conn,
            f"SELECT id, username, display_name FROM users "  # noqa: S608 - 仅拼占位符
            f"WHERE status <> 'banned' AND LOWER(username) IN ({placeholders})",
            tuple(usernames),
        )
        if not recipients:
            return []

        actor_row = (
            query_one(conn, "SELECT avatar_hue, avatar_file FROM users WHERE id = ?", (actor_id,))
            if actor_id
            else None
        )
        actor_hue = actor_row["avatar_hue"] if actor_row else 200
        actor_avatar_file = actor_row["avatar_file"] if actor_row else None

        for user in recipients:
            if actor_id is not None and user["id"] == actor_id:
                continue
            cur = conn.execute(
                """INSERT OR IGNORE INTO mentions
                   (recipient_id, actor_id, actor_name, source_type, source_id,
                    target_url, preview, created_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (
                    user["id"],
                    actor_id,
                    actor_name,
                    source_type,
                    source_id,
                    target_url,
                    preview,
                    created,
                ),
            )
            if cur.rowcount == 0:
                continue
            row = query_one(conn, "SELECT * FROM mentions WHERE id = ?", (cur.lastrowid,))
            if row:
                row["actor_hue"] = actor_hue
                row["actor_avatar_file"] = actor_avatar_file
                created_items.append(_shape(row))

    return created_items


async def notify_mentions(
    *,
    text: str | None,
    actor_id: int | None,
    actor_name: str,
    source_type: str,
    source_id: int,
    target_url: str,
    preview_text: str | None = None,
) -> list[dict[str, Any]]:
    """写入 @ 提及并经 SSE 总线推送给对应接收人。"""
    items = record_mentions(
        text=text,
        actor_id=actor_id,
        actor_name=actor_name,
        source_type=source_type,
        source_id=source_id,
        target_url=target_url,
        preview_text=preview_text,
    )
    for item in items:
        await emit("mention", item)
    return items


def delete_for_source(source_type: str, source_id: int, conn: Any = None) -> None:
    """删除关联内容时顺带清理孤立的 @ 通知。"""
    if conn is not None:
        conn.execute(
            "DELETE FROM mentions WHERE source_type = ? AND source_id = ?",
            (source_type, source_id),
        )
        return
    with get_db() as c:
        c.execute(
            "DELETE FROM mentions WHERE source_type = ? AND source_id = ?",
            (source_type, source_id),
        )


def list_for_user(
    user_id: int, *, unread_only: bool = False, limit: int = 40
) -> list[dict[str, Any]]:
    limit = max(1, min(limit, 100))
    sql = (
        """SELECT m.*, COALESCE(u.avatar_hue, 200) AS actor_hue,
                  u.avatar_file AS actor_avatar_file
           FROM mentions m
           LEFT JOIN users u ON u.id = m.actor_id
           WHERE m.recipient_id = ? AND m.read_at IS NULL
           ORDER BY m.id DESC
           LIMIT ?"""
        if unread_only
        else """SELECT m.*, COALESCE(u.avatar_hue, 200) AS actor_hue,
                  u.avatar_file AS actor_avatar_file
           FROM mentions m
           LEFT JOIN users u ON u.id = m.actor_id
           WHERE m.recipient_id = ?
           ORDER BY m.id DESC
           LIMIT ?"""
    )
    with get_db() as conn:
        rows = query_all(conn, sql, (user_id, limit))
    return [_shape(r) for r in rows]


def unread_count(user_id: int) -> int:
    with get_db() as conn:
        row = query_one(
            conn,
            "SELECT COUNT(*) AS n FROM mentions WHERE recipient_id = ? AND read_at IS NULL",
            (user_id,),
        )
    return int(row["n"]) if row else 0


def mark_read(user_id: int, mention_id: int | None = None) -> int:
    now = iso(now_utc())
    with get_db() as conn:
        if mention_id is None:
            conn.execute(
                "UPDATE mentions SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL",
                (now, user_id),
            )
        else:
            conn.execute(
                """UPDATE mentions SET read_at = ?
                   WHERE id = ? AND recipient_id = ? AND read_at IS NULL""",
                (now, mention_id, user_id),
            )
        row = query_one(
            conn,
            "SELECT COUNT(*) AS n FROM mentions WHERE recipient_id = ? AND read_at IS NULL",
            (user_id,),
        )
    return int(row["n"]) if row else 0


def candidates(q: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
    """供已登录用户的 @ 选择器与芯片渲染使用。按角色与活跃度排序。"""
    limit = max(1, min(limit, 500))
    needle = (q or "").strip()
    with get_db() as conn:
        if needle:
            like = f"%{needle.lower()}%"
            rows = query_all(
                conn,
                """SELECT id, username, display_name, role, avatar_hue, avatar_file
                   FROM users
                   WHERE status <> 'banned'
                     AND (LOWER(username) LIKE ? OR LOWER(display_name) LIKE ?)
                   ORDER BY COALESCE(last_seen_at, '') DESC,
                            CASE role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1
                                      WHEN 'moderator' THEN 2 ELSE 3 END,
                            id
                   LIMIT ?""",
                (like, like, limit),
            )
        else:
            rows = query_all(
                conn,
                """SELECT id, username, display_name, role, avatar_hue, avatar_file
                   FROM users
                   WHERE status <> 'banned'
                   ORDER BY COALESCE(last_seen_at, '') DESC,
                            CASE role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1
                                      WHEN 'moderator' THEN 2 ELSE 3 END,
                            id
                   LIMIT ?""",
                (limit,),
            )
    out: list[dict[str, Any]] = []
    for r in rows:
        avatar_file = r.pop("avatar_file", None)
        r["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
        out.append(r)
    return out
