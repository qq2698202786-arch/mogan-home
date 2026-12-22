"""骗子酒馆 · Liar's Bar 多人联机 REST & WebSocket 路由（/api/liars-bar/* + /ws/liars-bar/{room_id}）。"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from ..security import extract_ws_token, require_user, resolve_session
from ..services import sitecfg
from ..services.liars_bar import CHARACTER_PROFILES, hub

router = APIRouter(tags=["liars-bar"])
MAX_FRAME_BYTES = 4096


class CreateRoomIn(BaseModel):
    max_players: int = Field(default=4, ge=2, le=4)
    character_id: str = Field(default="fox")


@router.get("/api/liars-bar/rooms")
def list_rooms(_user: dict = Depends(require_user)) -> dict:
    if not sitecfg.get("games_enabled"):
        raise HTTPException(403, "娱乐中心已关闭")
    return {"rooms": hub.list_rooms()}


@router.post("/api/liars-bar/rooms", status_code=201)
async def create_room(payload: CreateRoomIn, user: dict = Depends(require_user)) -> dict:
    if not sitecfg.get("games_enabled"):
        raise HTTPException(403, "娱乐中心已关闭")
    cid = payload.character_id if payload.character_id in CHARACTER_PROFILES else "fox"
    room = await hub.create_room(user, max_players=payload.max_players, character_id=cid)
    return {"room": room}


@router.websocket("/ws/liars-bar/{room_id}")
async def liars_bar_socket(websocket: WebSocket, room_id: str) -> None:
    token = extract_ws_token(websocket)
    user = resolve_session(token) if token else None
    if user is None:
        await websocket.close(code=4401, reason="请先登录")
        return
    if not sitecfg.get("games_enabled"):
        await websocket.close(code=4403, reason="娱乐中心已关闭")
        return

    preferred_char = websocket.query_params.get("char") or None
    await websocket.accept()
    peer = await hub.join(room_id, websocket, user, preferred_char=preferred_char)
    if peer is None:
        await websocket.send_json({"t": "ERROR", "error": "房间不存在或已解散"})
        await websocket.close(code=4404, reason="房间不存在")
        return

    explicit_leave = False
    try:
        while True:
            raw = await websocket.receive_text()
            if len(raw) > MAX_FRAME_BYTES:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            if msg.get("t") == "LEAVE":
                explicit_leave = True
                break
            await hub.handle_message(peer, msg)
    except WebSocketDisconnect:
        pass
    finally:
        await hub.leave(peer, explicit=explicit_leave)
