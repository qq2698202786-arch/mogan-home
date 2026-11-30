"""实时通道：聊天 WebSocket、通用事件 SSE、SSH 接入信息。"""

from __future__ import annotations

import asyncio
import contextlib
import json

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    WebSocket,
)
from fastapi.responses import StreamingResponse

from ..config import settings
from ..events import bus
from ..security import COOKIE_NAME, require_user, resolve_session
from ..services import chat
from ..services.sshchat import fingerprint

router = APIRouter(tags=["realtime"])


# ── 聊天 ─────────────────────────────────────────────────────────────────


@router.get("/api/chat/history")
def history(room: str = "lobby", limit: int = 60) -> dict:
    return {"items": chat.recent(room, limit), "online": chat.online_hint()}


@router.post("/api/chat/messages", status_code=201)
async def post_message(payload: dict, user: dict = Depends(require_user)) -> dict:
    body = str(payload.get("body") or "").strip()
    if not body:
        raise HTTPException(400, "消息不能为空")
    if len(body) > 1000:
        raise HTTPException(400, "单条消息不超过 1000 字")
    payload_obj = chat.post_message(
        room=str(payload.get("room") or "lobby"),
        display_name=user["display_name"],
        body=body,
        source="web",
        author_id=user["id"],
    )
    await chat.publish_message(payload_obj["message"])
    return payload_obj["message"]


@router.websocket("/ws/chat")
async def chat_socket(websocket: WebSocket) -> None:
    token = websocket.cookies.get(COOKIE_NAME)
    user = resolve_session(token) if token else None
    if user is None:
        await websocket.close(code=4401, reason="请先登录")
        return

    await websocket.accept()
    await websocket.send_json(
        {
            "type": "hello",
            "me": {"id": user["id"], "display_name": user["display_name"]},
            "history": chat.recent("lobby", 50),
        }
    )

    async with bus.subscription() as queue:
        sender = asyncio.create_task(_pump(websocket, queue))
        receiver = asyncio.create_task(_receive(websocket, user))
        try:
            done, pending = await asyncio.wait(
                {sender, receiver}, return_when=asyncio.FIRST_COMPLETED
            )
            for task in pending:
                task.cancel()
            for task in done:
                with contextlib.suppress(Exception):
                    task.result()
        finally:
            for task in (sender, receiver):
                task.cancel()
            with contextlib.suppress(Exception):
                await websocket.close()


async def _pump(websocket: WebSocket, queue: asyncio.Queue) -> None:
    while True:
        event = await queue.get()
        if event.get("type") != "chat.message":
            continue
        await websocket.send_json({"type": "message", "message": event["payload"]})


async def _receive(websocket: WebSocket, user: dict) -> None:
    while True:
        raw = await websocket.receive_text()
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        body = str(data.get("body") or "").strip()
        if not body:
            continue
        if len(body) > 1000:
            await websocket.send_json({"type": "error", "message": "单条消息不超过 1000 字"})
            continue
        payload = chat.post_message(
            room="lobby",
            display_name=user["display_name"],
            body=body,
            source="web",
            author_id=user["id"],
        )
        await chat.publish_message(payload["message"])


@router.get("/api/chat/ssh")
def ssh_info() -> dict:
    """告诉前端如何用终端接入，以及主机指纹（便于核对）。"""
    return {
        "enabled": settings.ssh_enabled,
        "host": settings.ssh_host,
        "port": settings.ssh_port,
        "command": f"ssh -p {settings.ssh_port} <用户名>@{settings.ssh_host}",
        "fingerprint": fingerprint() if settings.ssh_enabled else "",
        "note": "使用门户账号口令登录；进入后输入 /help 查看命令。",
    }


# ── 通用事件流（SSE）────────────────────────────────────────────────────


def format_sse(event: dict) -> str:
    """把一条事件编码成 SSE 帧。

    单独抽出来是为了可测：SSE 端点是无限流，任何 HTTP 测试客户端都会
    缓冲整包而挂住，只能退而验证"帧格式 + 总线投递"这两件真正会出错的事。
    """
    return f"event: {event['type']}\ndata: {json.dumps(event['payload'], ensure_ascii=False)}\n\n"


@router.get("/api/stream")
async def stream(request: Request, kinds: str = Query("")) -> StreamingResponse:
    """SSE：动态发布、留言上墙、广播通知。

    不比 WebSocket 更弱——SSE 自带断线重连，且不需要额外协议协商，
    对"门户通知"这种单向推送是更合适的选择。
    """
    allow = {k.strip() for k in kinds.split(",") if k.strip()}

    async def generator():
        yield "retry: 3000\n\n"
        async with bus.subscription() as queue:
            while True:
                if await request.is_disconnected():
                    return
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15.0)
                except TimeoutError:
                    # 心跳：保持连接（也避免代理 60s 超时切断）
                    yield ": ping\n\n"
                    continue
                if allow and event.get("type") not in allow:
                    continue
                yield format_sse(event)

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/stats")
def public_stats() -> dict:
    """首页概览：成员数、动态数、帖子数、在线提示。"""
    from ..db import get_db, query_one

    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT (SELECT COUNT(*) FROM users) AS members,
                      (SELECT COUNT(*) FROM updates WHERE status='published') AS updates,
                      (SELECT COUNT(*) FROM forum_threads) AS threads,
                      (SELECT COUNT(*) FROM wall_posts WHERE status='approved') AS wall,
                      (SELECT COUNT(*) FROM broadcast_messages
                       WHERE status<>'draft') AS broadcasts""",
        )
    data = row or {}
    data["online"] = chat.online_hint()
    return data
