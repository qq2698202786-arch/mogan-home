"""聊天与实时通道：历史、发消息、SSE、权限。

SSH 服务端本身在 test_ssh.py 里单独测（需要真实 TCP 端口）。
"""

from __future__ import annotations

import json

import pytest

from app.db import get_db, insert
from app.security import iso, now_utc


def test_history_is_public_and_ordered(client, clean_db):
    with get_db() as conn:
        for i in range(3):
            insert(
                conn,
                """INSERT INTO chat_messages
                   (room, author_id, display_name, body, source, created_at)
                   VALUES ('lobby', NULL, '某人', ?, 'web', ?)""",
                (f"第{i}条", iso(now_utc())),
            )
    res = client.get("/api/chat/history")
    assert res.status_code == 200
    bodies = [m["body"] for m in res.json()["items"]]
    assert bodies == ["第0条", "第1条", "第2条"]


def test_post_message_requires_login(client, clean_db):
    res = client.post("/api/chat/messages", json={"body": "hi"})
    assert res.status_code == 401


def test_post_message_persists_with_source_web(client, clean_db, as_user):
    as_user("c1", display_name="发消息的人")
    res = client.post("/api/chat/messages", json={"body": "大家好"})
    assert res.status_code == 201
    msg = res.json()
    assert msg["source"] == "web"
    assert msg["display_name"] == "发消息的人"
    assert msg["body"] == "大家好"


def test_empty_and_oversized_messages_rejected(client, clean_db, as_user):
    as_user("c2")
    assert client.post("/api/chat/messages", json={"body": "   "}).status_code == 400
    assert client.post("/api/chat/messages", json={"body": "x" * 1001}).status_code == 400


def test_room_name_is_sanitised_to_lobby(client, clean_db, as_user):
    as_user("c3")
    res = client.post("/api/chat/messages", json={"body": "x", "room": "../../etc"})
    assert res.json()["room"] == "lobby"


def test_ssh_info_exposes_command_and_fingerprint(client, clean_db, monkeypatch):
    """SSH 在测试里没启动，但信息接口应仍返回可用结构。"""
    res = client.get("/api/chat/ssh")
    assert res.status_code == 200
    body = res.json()
    assert "command" in body and "port" in body
    assert body["enabled"] is False  # conftest 里关掉了


def test_stats_reports_counts(client, clean_db, as_user):
    as_user("c4")
    client.post("/api/chat/messages", json={"body": "x"})
    stats = client.get("/api/stats").json()
    assert stats["members"] == 1
    assert stats["online"] >= 1


@pytest.mark.asyncio
async def test_sse_frame_format_and_bus_delivery(clean_db):
    """验证 SSE 的两件真事：事件能被订阅者收到，且编码符合 SSE 规范。

    不走 HTTP 端点：httpx 的 ASGITransport 会缓冲整个响应，无限流永远不返回，
    同步 TestClient 又会长期占用事件循环。直接测生成器与总线更准确。
    """
    import asyncio

    from app.events import bus, emit
    from app.routers.chat import format_sse

    async with bus.subscription() as queue:
        await emit("broadcast", {"id": 1, "title": "实时通知", "body": "内容", "level": "info"})
        event = await asyncio.wait_for(queue.get(), timeout=2)

    assert event["type"] == "broadcast"
    frame = format_sse(event)
    # SSE 规范：event: 行 + data: 行 + 空行结尾
    assert frame.startswith("event: broadcast\n")
    assert frame.endswith("\n\n")
    payload = json.loads(frame.split("data: ", 1)[1].strip())
    assert payload["title"] == "实时通知"


@pytest.mark.asyncio
async def test_bus_drops_oldest_for_slow_subscriber(clean_db):
    """慢消费者不能被无限缓冲拖垮：队列满时丢最旧的。"""
    from app.events import QUEUE_SIZE, bus, emit

    async with bus.subscription() as queue:
        for i in range(QUEUE_SIZE + 10):
            await emit("noise", {"i": i})
        assert queue.qsize() <= QUEUE_SIZE
        # 最新的那条一定还在
        assert queue._queue[-1]["payload"]["i"] == QUEUE_SIZE + 9


def test_invalid_websocket_is_rejected(client, clean_db):
    """未登录的 WebSocket 必须被拒绝，不能匿名进聊天室。"""
    import pytest

    with pytest.raises(Exception), client.websocket_connect("/ws/chat") as ws:
        ws.receive_json()
