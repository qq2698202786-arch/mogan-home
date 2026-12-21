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
from ..events import bus, emit
from ..security import (
    COOKIE_NAME,
    client_ip,
    current_user,
    ensure_can_post,
    extract_ws_token,
    require_perm,
    require_poster,
    resolve_session,
)
from ..services import audit, chat, geo, sitecfg
from ..services.sshchat import fingerprint

#: WebSocket 转发给浏览器的事件类型（其余事件走 SSE）
WS_EVENTS = {"chat.message": "message", "chat.delete": "delete", "chat.presence": "presence"}

router = APIRouter(tags=["realtime"])


# ── 聊天 ─────────────────────────────────────────────────────────────────


@router.get("/api/chat/history")
def history(room: str = "lobby", limit: int = 60) -> dict:
    return {"items": chat.recent(room, limit), "online": chat.online_hint()}


@router.post("/api/chat/messages", status_code=201)
async def post_message(payload: dict, user: dict = Depends(require_poster)) -> dict:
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
    token = extract_ws_token(websocket)
    user = resolve_session(token) if token else None
    if user is None:
        await websocket.close(code=4401, reason="请先登录")
        return

    await websocket.accept()
    # 按这次连接的来源地址刷新位置（换了城市 / 网络的人，地图上会跟着走）。
    # 解析可能访问外部接口，放到线程里，不阻塞事件循环。
    location = await asyncio.to_thread(geo.record, user["id"], client_ip(websocket))
    await websocket.send_json(
        {
            "type": "hello",
            "me": {"id": user["id"], "display_name": user["display_name"], "geo": location},
            "history": chat.recent("lobby", 50),
        }
    )
    if location:
        await emit(
            "chat.presence",
            {
                "id": user["id"],
                "display_name": user["display_name"],
                "avatar_hue": user["avatar_hue"],
                "avatar_url": (
                    f"/media/{user['avatar_file']}" if user.get("avatar_file") else None
                ),
                "geo": location,
            },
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
        kind = WS_EVENTS.get(event.get("type", ""))
        if kind is None:
            continue
        await websocket.send_json({"type": kind, "message": event["payload"]})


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
        # 每条都重新读一次状态：会话期间被禁言，下一条就应该生效
        fresh = resolve_session(websocket.cookies.get(COOKIE_NAME))
        if fresh is None:
            await websocket.close(code=4401, reason="会话已失效")
            return
        try:
            ensure_can_post(fresh)
        except HTTPException as exc:
            await websocket.send_json({"type": "error", "message": exc.detail})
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


@router.get("/api/chat/geo")
def chat_geo() -> dict:
    """地图视图：有位置的成员 + 各自最后一条消息。

    不含 IP，坐标为城市级（0.1°）。关闭「聊天室地图」开关后返回 enabled=false。
    """
    if not sitecfg.get("chat_map"):
        return {"enabled": False, "people": [], "home": None}
    return {"enabled": True, "people": geo.people(), "home": geo.home().public()}


@router.delete("/api/chat/messages/{message_id}")
async def delete_message(
    message_id: int, actor: dict = Depends(require_perm("content.moderate"))
) -> dict:
    row = chat.delete_message(message_id)
    if row is None:
        raise HTTPException(404, "消息不存在")
    detail = f"{row['display_name']}：{row['body'][:80]}"
    audit.record(actor, "chat.delete", f"chat:{message_id}", detail)
    await emit("chat.delete", {"id": message_id})
    return {"ok": True}


@router.get("/api/chat/ssh")
def ssh_info() -> dict:
    """告诉前端如何用终端接入，以及主机指纹（便于核对）。"""
    host, port = settings.ssh_display()
    return {
        "enabled": settings.ssh_enabled,
        "host": host,
        "port": port,
        "command": f"ssh -p {port} <用户名>@{host}",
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
    viewer = current_user(request)
    viewer_id = viewer["id"] if viewer else None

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
                if event.get("type") == "mention" and (
                    viewer_id is None or event.get("payload", {}).get("recipient_id") != viewer_id
                ):
                    # @提及属于定向通知：只推给对应的已登录接收人，绝不广播给其他人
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
