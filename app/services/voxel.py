"""莫干山地信实验室 3D 体素园区多人联机房间与协同建造状态。"""

from __future__ import annotations

import asyncio
import contextlib
import math
import secrets
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket

from ..db import get_db
from ..security import iso, now_utc

WORLD_W = 384
WORLD_H = 64
WORLD_D = 560
MAX_BLOCK_ID = 23
MAX_SAVED_EDITS = 25000
VALID_SKINS = frozenset({"lab", "geo", "hacker", "disco"})
ADMIN_ROLES = frozenset({"admin", "superadmin"})


def _clamp_float(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(f):
        return default
    return max(lo, min(hi, f))


def load_edits() -> list[list[int]]:
    """读取全部持久化方块修改：[[x, y, z, block_id], ...]。"""
    with get_db() as conn:
        rows = conn.execute(
            "SELECT x, y, z, block_id FROM voxel_edits ORDER BY updated_at ASC"
        ).fetchall()
    return [[int(r["x"]), int(r["y"]), int(r["z"]), int(r["block_id"])] for r in rows]


def save_edit(x: int, y: int, z: int, block_id: int, user_id: int | None) -> bool:
    """写入单个体素方块修改（幂等覆盖）。达到上限且是新坐标时拒绝。"""
    ts = iso(now_utc())
    with get_db() as conn:
        existing = conn.execute(
            "SELECT 1 FROM voxel_edits WHERE x = ? AND y = ? AND z = ?",
            (x, y, z),
        ).fetchone()
        if existing is None:
            total = int(conn.execute("SELECT COUNT(*) FROM voxel_edits").fetchone()[0])
            if total >= MAX_SAVED_EDITS:
                return False
        conn.execute(
            """INSERT INTO voxel_edits (x, y, z, block_id, updated_by, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(x, y, z) DO UPDATE SET
                 block_id = excluded.block_id,
                 updated_by = excluded.updated_by,
                 updated_at = excluded.updated_at""",
            (x, y, z, block_id, user_id, ts),
        )
    return True


def clear_edits() -> int:
    """清空园区所有方块修改（仅管理员可调用）。"""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM voxel_edits")
        return int(cur.rowcount or 0)


@dataclass
class Peer:
    conn_id: str
    ws: WebSocket
    user_id: int
    username: str
    display_name: str
    role: str
    skin: str = "lab"
    x: float = 325.0
    y: float = 6.0
    z: float = 351.0
    yaw: float = 0.72
    pitch: float = 0.08
    fly: bool = True
    held: int = 0
    speed: float = 0.0

    @property
    def is_admin(self) -> bool:
        return self.role in ADMIN_ROLES

    def snapshot(self) -> dict[str, Any]:
        return {
            "id": self.conn_id,
            "userId": self.user_id,
            "name": self.display_name,
            "skin": self.skin,
            "x": round(self.x, 3),
            "y": round(self.y, 3),
            "z": round(self.z, 3),
            "yaw": round(self.yaw, 3),
            "pitch": round(self.pitch, 3),
            "fly": self.fly,
            "held": self.held,
            "speed": round(self.speed, 2),
        }


class VoxelHub:
    """单园区共享大厅：实时角色同步、共享迪斯科状态与协同建造广播。"""

    def __init__(self) -> None:
        self._peers: dict[str, Peer] = {}
        self.disco_active: bool = False

    def online_count(self) -> int:
        return len(self._peers)

    def reset_runtime_for_tests(self) -> None:
        self._peers.clear()
        self.disco_active = False

    async def _send(self, peer: Peer, payload: dict[str, Any]) -> bool:
        try:
            await peer.ws.send_json(payload)
            return True
        except Exception:
            return False

    async def broadcast(self, payload: dict[str, Any], *, exclude: str | None = None) -> None:
        targets = [p for cid, p in list(self._peers.items()) if cid != exclude]
        if not targets:
            return
        await asyncio.gather(*(self._send(p, payload) for p in targets), return_exceptions=True)

    async def join(self, ws: WebSocket, user: dict[str, Any]) -> Peer:
        conn_id = secrets.token_urlsafe(8)
        peer = Peer(
            conn_id=conn_id,
            ws=ws,
            user_id=int(user["id"]),
            username=str(user["username"]),
            display_name=str(user.get("display_name") or user["username"]),
            role=str(user.get("role") or "member"),
        )
        others = [p.snapshot() for p in self._peers.values()]
        edits = await asyncio.to_thread(load_edits)
        self._peers[conn_id] = peer

        await self._send(
            peer,
            {
                "type": "hello",
                "selfId": conn_id,
                "me": {
                    "id": peer.user_id,
                    "username": peer.username,
                    "display_name": peer.display_name,
                    "role": peer.role,
                    "is_admin": peer.is_admin,
                },
                "players": others,
                "edits": edits,
                "disco": self.disco_active,
            },
        )
        await self.broadcast({"type": "join", "player": peer.snapshot()}, exclude=conn_id)
        return peer

    async def leave(self, conn_id: str) -> None:
        removed = self._peers.pop(conn_id, None)
        if removed is None:
            return
        await self.broadcast({"type": "leave", "id": conn_id})

    async def handle_message(self, peer: Peer, msg: dict[str, Any]) -> None:
        kind = msg.get("type")

        if kind == "state":
            peer.x = _clamp_float(msg.get("x"), -16.0, WORLD_W + 16.0, peer.x)
            peer.y = _clamp_float(msg.get("y"), 0.0, WORLD_H + 64.0, peer.y)
            peer.z = _clamp_float(msg.get("z"), -16.0, WORLD_D + 16.0, peer.z)
            peer.yaw = _clamp_float(msg.get("yaw"), -1000.0, 1000.0, peer.yaw)
            peer.pitch = _clamp_float(msg.get("pitch"), -1.6, 1.6, peer.pitch)
            peer.fly = bool(msg.get("fly", peer.fly))
            peer.speed = _clamp_float(msg.get("speed"), 0.0, 40.0, 0.0)
            skin = msg.get("skin")
            if isinstance(skin, str) and skin in VALID_SKINS:
                peer.skin = skin
            held = msg.get("held")
            if isinstance(held, int) and 0 <= held <= MAX_BLOCK_ID:
                peer.held = held
            await self.broadcast(
                {"type": "state", "player": peer.snapshot()},
                exclude=peer.conn_id,
            )
            return

        if kind == "swing":
            await self.broadcast({"type": "swing", "id": peer.conn_id}, exclude=peer.conn_id)
            return

        if kind == "block":
            try:
                x = int(msg["x"])
                y = int(msg["y"])
                z = int(msg["z"])
                block_id = int(msg["blockId"])
            except (KeyError, TypeError, ValueError):
                return
            if not (0 <= x < WORLD_W and 2 <= y < WORLD_H and 0 <= z < WORLD_D):
                await self._send(peer, {"type": "error", "message": "坐标超出允许范围或受基岩保护"})
                return
            if not (0 <= block_id <= MAX_BLOCK_ID):
                return
            saved = await asyncio.to_thread(save_edit, x, y, z, block_id, peer.user_id)
            if not saved:
                await self._send(peer, {"type": "error", "message": "园区协同方块已达上限，请联系管理员重置"})
                return
            await self.broadcast(
                {
                    "type": "block",
                    "x": x,
                    "y": y,
                    "z": z,
                    "blockId": block_id,
                    "by": peer.display_name,
                },
                exclude=peer.conn_id,
            )
            return

        if kind == "disco":
            active = bool(msg.get("active"))
            if active == self.disco_active:
                return
            self.disco_active = active
            await self.broadcast(
                {
                    "type": "disco",
                    "active": active,
                    "by": peer.display_name,
                },
                exclude=peer.conn_id,
            )
            return

        if kind == "reset":
            if not peer.is_admin:
                await self._send(peer, {"type": "error", "message": "仅管理员可重置整个园区"})
                return
            await asyncio.to_thread(clear_edits)
            await self.broadcast({"type": "reset", "by": peer.display_name})
            return

        if kind == "ping":
            with contextlib.suppress(Exception):
                await self._send(peer, {"type": "pong"})


hub = VoxelHub()
