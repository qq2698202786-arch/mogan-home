"""莫干山地信实验室 3D 体素园区 WebSocket 联机通道（/ws/voxel）。"""

from __future__ import annotations

import json

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..security import COOKIE_NAME, resolve_session
from ..services import sitecfg
from ..services.voxel import hub

router = APIRouter(tags=["voxel"])

MAX_FRAME_BYTES = 4096


@router.websocket("/ws/voxel")
async def voxel_socket(websocket: WebSocket) -> None:
    token = websocket.cookies.get(COOKIE_NAME)
    user = resolve_session(token) if token else None
    if user is None:
        await websocket.close(code=4401, reason="请先登录")
        return
    if not sitecfg.get("games_enabled"):
        await websocket.close(code=4403, reason="娱乐中心已关闭")
        return

    await websocket.accept()
    peer = await hub.join(websocket, user)
    try:
        while True:
            raw = await websocket.receive_text()
            if len(raw) > MAX_FRAME_BYTES:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if isinstance(msg, dict):
                await hub.handle_message(peer, msg)
    except WebSocketDisconnect:
        pass
    finally:
        await hub.leave(peer.conn_id)
