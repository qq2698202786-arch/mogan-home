"""广播系统：发布通知、订阅通道、投递回执。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from ..config import settings
from ..db import dump_json, get_db, insert, load_json, query_all, query_one
from ..models import BroadcastIn, ChannelIn, SubscriptionIn
from ..security import current_user, has_perm, iso, now_utc, require_perm, require_user
from ..services import delivery

router = APIRouter(prefix="/api/broadcast", tags=["broadcast"])

_broadcast = require_perm("broadcast.manage")
#: 通道配置里有 Webhook 地址与密钥，只交给超级管理员
_channels = require_perm("channels.manage")


def _shape(row: dict) -> dict:
    row = dict(row)
    row["channels"] = load_json(row.get("channels"), ["inapp"])
    return row


@router.get("/channels")
def list_channels(request: Request) -> dict:
    """通道清单。配置项（url/token）只对持有 channels.manage 的超级管理员可见。"""
    user = current_user(request)
    is_admin = has_perm(user, "channels.manage")
    items = delivery.list_channels()
    if not is_admin:
        items = [
            {
                "key": c["key"],
                "name": c["name"],
                "kind": c["kind"],
                "enabled": c["enabled"],
                "configured": c["configured"],
            }
            for c in items
        ]
    return {"items": items}


@router.get("/messages")
def list_messages(limit: int = Query(30, ge=1, le=100)) -> dict:
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT m.*, u.display_name AS author_name
               FROM broadcast_messages m LEFT JOIN users u ON u.id = m.author_id
               WHERE m.status <> 'draft' ORDER BY m.id DESC LIMIT ?""",
            (limit,),
        )
    return {"items": [_shape(r) for r in rows]}


@router.get("/messages/{message_id}")
def get_message(message_id: int) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM broadcast_messages WHERE id = ?", (message_id,))
        if row is None:
            raise HTTPException(404, "广播不存在")
        deliveries = query_all(
            conn,
            "SELECT * FROM broadcast_deliveries WHERE message_id = ? ORDER BY id",
            (message_id,),
        )
    return {"message": _shape(row), "deliveries": deliveries}


@router.post("/messages", status_code=201)
async def create_message(payload: BroadcastIn, admin: dict = Depends(_broadcast)) -> dict:
    now = iso(now_utc())
    status = "draft"
    with get_db() as conn:
        known = {r["key"] for r in query_all(conn, "SELECT key FROM broadcast_channels")}
        unknown = [c for c in payload.channels if c not in known]
        if unknown:
            raise HTTPException(400, f"未知通道：{', '.join(unknown)}")

        new_id = insert(
            conn,
            """INSERT INTO broadcast_messages
               (author_id, title, body, level, channels, status, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (
                admin["id"],
                payload.title,
                payload.body,
                payload.level,
                dump_json(payload.channels),
                status,
                now,
            ),
        )

    result = {"id": new_id, "status": status, "deliveries": []}
    if payload.send_now:
        result = await _send(new_id, admin)
    return result


@router.post("/messages/{message_id}/send")
async def send_message(message_id: int, admin: dict = Depends(_broadcast)) -> dict:
    return await _send(message_id, admin)


async def _send(message_id: int, admin: dict) -> dict:
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM broadcast_messages WHERE id = ?", (message_id,))
    if row is None:
        raise HTTPException(404, "广播不存在")
    if row["status"] == "sent":
        raise HTTPException(409, "该广播已发送，如需重发请新建")

    message = {"id": row["id"], "title": row["title"], "body": row["body"], "level": row["level"]}
    channels = load_json(row["channels"], ["inapp"])
    results = await delivery.dispatch(message, channels)

    sent_at = iso(now_utc())
    statuses = {r["status"] for r in results}
    if statuses <= {"sent"}:
        overall = "sent"
    elif "sent" in statuses or "partial" in statuses:
        overall = "partial"
    elif statuses == {"skipped"}:
        overall = "skipped"
    else:
        overall = "failed"

    with get_db() as conn:
        conn.execute(
            "UPDATE broadcast_messages SET status = ?, sent_at = ? WHERE id = ?",
            (overall, sent_at, message_id),
        )
        for r in results:
            conn.execute(
                """INSERT INTO broadcast_deliveries
                   (message_id, channel_key, status, detail, created_at) VALUES (?,?,?,?,?)""",
                (message_id, r["channel_key"], r["status"], r.get("detail"), sent_at),
            )
    return {"id": message_id, "status": overall, "deliveries": results}


# ── 订阅 ─────────────────────────────────────────────────────────────────


@router.get("/subscriptions")
def my_subscriptions(user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        rows = query_all(
            conn,
            "SELECT channel_key, target, verified FROM broadcast_subscriptions WHERE user_id = ?",
            (user["id"],),
        )
        available = delivery.list_channels()
    mine = {r["channel_key"]: r for r in rows}
    items = []
    for channel in available:
        if channel["kind"] == "inapp":
            continue
        sub = mine.get(channel["key"])
        items.append(
            {
                "channel_key": channel["key"],
                "name": channel["name"],
                "kind": channel["kind"],
                "enabled": channel["enabled"],
                "configured": channel["configured"],
                "subscribed": bool(sub),
                "target": sub["target"] if sub else None,
            }
        )
    return {"items": items, "inapp": True}


@router.put("/subscriptions")
def set_subscription(payload: SubscriptionIn, user: dict = Depends(require_user)) -> dict:
    with get_db() as conn:
        channel = query_one(
            conn, "SELECT * FROM broadcast_channels WHERE key = ?", (payload.channel_key,)
        )
        if channel is None:
            raise HTTPException(404, "通道不存在")
        if not payload.enabled:
            conn.execute(
                "DELETE FROM broadcast_subscriptions WHERE user_id = ? AND channel_key = ?",
                (user["id"], payload.channel_key),
            )
            return {"ok": True, "subscribed": False}
        target = (payload.target or "").strip() or None
        if channel["kind"] != "inapp" and not target:
            raise HTTPException(400, "该通道需要填写接收地址（手机号或 Webhook）")
        conn.execute(
            """INSERT INTO broadcast_subscriptions
                   (user_id, channel_key, target, verified, created_at)
               VALUES (?,?,?,0,?)
               ON CONFLICT(user_id, channel_key) DO UPDATE SET target = excluded.target""",
            (user["id"], payload.channel_key, target, iso(now_utc())),
        )
    return {"ok": True, "subscribed": True}


@router.post("/channels", status_code=201)
def upsert_channel(payload: ChannelIn, admin: dict = Depends(_channels)) -> dict:
    with get_db() as conn:
        existing = query_one(
            conn, "SELECT id FROM broadcast_channels WHERE key = ?", (payload.key,)
        )
        if existing:
            conn.execute(
                "UPDATE broadcast_channels SET name=?, kind=?, config=?, enabled=? WHERE key=?",
                (
                    payload.name,
                    payload.kind,
                    dump_json(payload.config),
                    int(payload.enabled),
                    payload.key,
                ),
            )
        else:
            conn.execute(
                """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
                   VALUES (?,?,?,?,?)""",
                (
                    payload.key,
                    payload.name,
                    payload.kind,
                    dump_json(payload.config),
                    int(payload.enabled),
                ),
            )
    return {"ok": True, "key": payload.key}


@router.post("/channels/{key}/test")
async def test_channel(key: str, admin: dict = Depends(_broadcast)) -> dict:
    """给管理员发一条测试消息，验证通道配置是否正确。"""
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM broadcast_channels WHERE key = ?", (key,))
    if row is None:
        raise HTTPException(404, "通道不存在")
    provider = delivery._provider_for(row)
    if provider is None:
        raise HTTPException(400, "未知的通道类型")
    message = {
        "id": 0,
        "title": "【测试】莫干地球之家广播通道",
        "body": "收到这条消息，说明该通道配置正确。",
        "level": "info",
    }
    result = await provider.send(message, None)
    return {"channel_key": key, "status": result.status, "detail": result.detail}


@router.delete("/channels/{key}")
def delete_channel(key: str, admin: dict = Depends(_channels)) -> dict:
    if key == "inapp":
        raise HTTPException(400, "站内通道是内置的，不能删除")
    with get_db() as conn:
        changed = conn.execute("DELETE FROM broadcast_channels WHERE key = ?", (key,)).rowcount
    if not changed:
        raise HTTPException(404, "通道不存在")
    return {"ok": True}


@router.get("/settings")
def settings_hint() -> dict:
    return {
        "app_name": settings.app_name,
        "public_url": settings.public_url,
        "channels_hint": "短信与企业微信/钉钉/飞书需在后台配置 URL 与模板后才会真正投递",
    }
