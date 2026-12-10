"""运行时站点开关：管理台可改，覆盖环境变量默认值。

为什么不直接改 Settings：Settings 是进程启动时读取的不可变配置
（端口、目录、密钥），改它需要重启；而"留言要不要审核"这类开关
运营希望立刻生效。两者分开，环境变量仍是兜底与初始值。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ..config import settings
from ..db import dump_json, get_db, load_json, query_all
from ..security import iso, now_utc


@dataclass(frozen=True)
class Switch:
    key: str
    label: str
    hint: str
    default: bool


SWITCHES: dict[str, Switch] = {
    s.key: s
    for s in (
        Switch(
            "wall_require_review",
            "留言墙审核",
            "开启时，访客留言与所有图片 / 音视频先进待审队列；关闭则全部直接上墙",
            settings.wall_require_review,
        ),
        Switch(
            "wall_allow_guest",
            "允许访客留言",
            "未登录的访客能否在留言墙留言（需填写称呼）",
            settings.wall_allow_guest,
        ),
        Switch(
            "allow_registration",
            "开放注册",
            "关闭后只能由管理员在「成员」中创建账号",
            settings.allow_registration,
        ),
        Switch(
            "chat_map",
            "聊天室地图",
            "按成员登录地址在地图上显示其消息气泡（城市级精度）",
            True,
        ),
        Switch(
            "games_enabled",
            "娱乐中心",
            "向已登录成员开放网页游戏与团队联机大厅（#/games）",
            settings.games_enabled,
        ),
    )
}


def _overrides() -> dict[str, Any]:
    with get_db() as conn:
        rows = query_all(conn, "SELECT key, value FROM site_settings")
    return {r["key"]: load_json(r["value"], None) for r in rows}


def get(key: str) -> bool:
    switch = SWITCHES[key]
    value = _overrides().get(key)
    return bool(value) if isinstance(value, bool) else switch.default


def snapshot() -> list[dict[str, Any]]:
    overrides = _overrides()
    out = []
    for s in SWITCHES.values():
        value = overrides.get(s.key)
        out.append(
            {
                "key": s.key,
                "label": s.label,
                "hint": s.hint,
                "default": s.default,
                "value": value if isinstance(value, bool) else s.default,
                "overridden": isinstance(value, bool),
            }
        )
    return out


def update(values: dict[str, bool], actor_id: int | None) -> list[str]:
    """只接受已登记的布尔开关；返回实际改动的键。"""
    changed = []
    now = iso(now_utc())
    current = {s["key"]: s["value"] for s in snapshot()}
    with get_db() as conn:
        for key, value in values.items():
            if key not in SWITCHES or not isinstance(value, bool):
                continue
            if current.get(key) == value:
                continue
            conn.execute(
                """INSERT INTO site_settings (key, value, updated_at, updated_by) VALUES (?,?,?,?)
                   ON CONFLICT(key) DO UPDATE SET value=excluded.value,
                     updated_at=excluded.updated_at, updated_by=excluded.updated_by""",
                (key, dump_json(value), now, actor_id),
            )
            changed.append(key)
    return changed
