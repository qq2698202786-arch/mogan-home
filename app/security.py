"""口令与会话。

口令：PBKDF2-HMAC-SHA256，迭代次数随环境变量可调。不引入 bcrypt/argon2，
是为了让 pip 依赖保持最少（argon2-cffi 需要编译）。PBKDF2 在 20 万次迭代下
对本站这种内部门户是足够的；如需更高强度，替换 hash_password/verify_password
两个函数即可，不需要动数据库（哈希串自带算法前缀）。
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import ipaddress
import os
import secrets
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request

from .config import settings
from .db import get_db, query_one

#: 迭代次数。可通过环境变量下调（测试用），生产环境不要低于 20 万。
PBKDF2_ROUNDS = int(os.environ.get("MOGAN_PBKDF2_ROUNDS", "240000"))
COOKIE_NAME = "mogan_session"


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def hash_password(password: str) -> str:
    if len(password) < 8:
        raise ValueError("口令至少 8 位")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PBKDF2_ROUNDS)
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, rounds, salt_b64, digest_b64 = stored.split("$")
    except ValueError:
        return False
    if algo != "pbkdf2_sha256":
        return False
    salt = base64.b64decode(salt_b64)
    expected = base64.b64decode(digest_b64)
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, int(rounds))
    return hmac.compare_digest(actual, expected)


def now_utc() -> datetime:
    return datetime.now(UTC)


def iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


# ── 会话 ─────────────────────────────────────────────────────────────────


def create_session(user_id: int) -> str:
    """返回明文 token；库里只存它的 SHA-256。"""
    token = secrets.token_urlsafe(32)
    expires = now_utc() + timedelta(days=settings.session_days)
    with get_db() as conn:
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
            (_token_hash(token), user_id, iso(now_utc()), iso(expires)),
        )
    return token


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def resolve_session(token: str | None) -> dict | None:
    if not token:
        return None
    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT u.id, u.username, u.display_name, u.role, u.status, u.avatar_hue,
                      u.avatar_file, u.bio, s.expires_at
               FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ?""",
            (_token_hash(token),),
        )
    if not row:
        return None
    if row["expires_at"] <= iso(now_utc()) or row["status"] == "banned":
        # 停用账号的会话在封禁时已被删除；这里再拦一道，防止并发窗口里漏网
        destroy_session(token)
        return None
    row.pop("expires_at", None)
    return row


def destroy_session(token: str) -> None:
    with get_db() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))


def purge_expired_sessions() -> int:
    with get_db() as conn:
        return conn.execute(
            "DELETE FROM sessions WHERE expires_at <= ?", (iso(now_utc()),)
        ).rowcount


# ── FastAPI 依赖 ─────────────────────────────────────────────────────────


def extract_request_token(request: Request) -> str | None:
    """优先读浏览器 Cookie，其次读 Authorization: Bearer <token>（供小程序/移动端客户端使用）。"""
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        if tok:
            return tok
    return None


def extract_ws_token(websocket) -> str | None:
    """WebSocket 认证：Cookie → Authorization Bearer → ?token= 查询参数。"""
    cookie_token = websocket.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth = websocket.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        if tok:
            return tok
    q = (websocket.query_params.get("token") or "").strip()
    return q or None


def current_user(request: Request) -> dict | None:
    """解析当前用户；未登录返回 None（用于可选登录的接口）。"""
    user = resolve_session(extract_request_token(request))
    if user:
        # 轻量记录活跃时间，供"在线成员"展示；每 5 分钟最多写一次
        _touch(user["id"])
    return user


def require_user(request: Request) -> dict:
    user = current_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="请先登录")
    return user


# ── 角色与权限 ───────────────────────────────────────────────────────────
#
# 角色是权限的集合，接口只检查"权限"而不检查"角色名"。这样新增一个
# 角色（例如只管广播的运营）只需要改这张表，不需要逐个接口找 if。

ROLES = ("member", "moderator", "admin", "superadmin")

#: 角色的高低。管理成员时只能处置比自己低的角色、只能授予比自己低的角色；
#: 持有 admins.manage（超级管理员）不受此限，但系统至少保留一名超级管理员。
ROLE_RANK = {"member": 0, "moderator": 1, "admin": 2, "superadmin": 3}

PERMISSIONS: dict[str, str] = {
    "console": "进入管理台",
    "content.moderate": "审核留言、管理论坛主题与回复、删除聊天消息",
    "members.view": "查看成员列表（含登录地址）",
    "members.manage": "调整角色、禁言 / 停用、重置口令、增删成员",
    "updates.manage": "发布与编辑产品动态",
    "forum.manage": "管理论坛分类",
    "broadcast.manage": "发送广播、配置投递通道",
    "channels.manage": "配置广播投递通道（含 Webhook 地址与密钥）",
    "settings.manage": "修改站点开关",
    "admins.manage": "任免管理员 / 超级管理员，处置其他管理员账号",
    "content.edit": "编辑各页面展示的文案与图片",
    "audit.view": "查看操作日志",
}

#: 只有超级管理员持有的权限：站点级配置、密钥、以及"管理管理员"
SUPER_ONLY = frozenset({"channels.manage", "settings.manage", "admins.manage"})

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "member": frozenset(),
    # 版主只在前台就地审核内容；管理台（console）只对管理员以上开放
    "moderator": frozenset({"content.moderate"}),
    "admin": frozenset(PERMISSIONS) - SUPER_ONLY,
    "superadmin": frozenset(PERMISSIONS),
}

ROLE_LABELS = {"member": "成员", "moderator": "版主", "admin": "管理员", "superadmin": "超级管理员"}


def role_rank(role: str | None) -> int:
    return ROLE_RANK.get(role or "", -1)


def can_manage_role(actor: dict, role: str | None) -> bool:
    """actor 能否处置（改资料 / 状态 / 口令 / 删除）一名角色为 role 的成员。"""
    if has_perm(actor, "admins.manage"):
        return True
    return has_perm(actor, "members.manage") and role_rank(role) < role_rank(actor.get("role"))


def assignable_roles(actor: dict) -> list[str]:
    """actor 可以授予的角色（从低到高）。"""
    return [r for r in ROLES if can_manage_role(actor, r)]


def permissions_for(role: str | None) -> frozenset[str]:
    return ROLE_PERMISSIONS.get(role or "", frozenset())


def has_perm(user: dict | None, perm: str) -> bool:
    return bool(user) and perm in permissions_for(user.get("role"))


def require_perm(perm: str) -> Callable[..., dict]:
    """FastAPI 依赖工厂：`Depends(require_perm("content.moderate"))`。"""

    def _dep(user: dict = Depends(require_user)) -> dict:
        if not has_perm(user, perm):
            raise HTTPException(status_code=403, detail=f"需要权限：{PERMISSIONS.get(perm, perm)}")
        return user

    _dep.__name__ = f"require_{perm.replace('.', '_')}"
    return _dep


def ensure_can_post(user: dict | None) -> None:
    """被禁言的成员可以浏览，但不能发言（留言墙 / 论坛 / 聊天室共用这条规则）。"""
    if user and user.get("status") == "muted":
        raise HTTPException(status_code=403, detail="你已被管理员禁言，暂时不能发言")


def require_poster(user: dict = Depends(require_user)) -> dict:
    ensure_can_post(user)
    return user


# ── 来源地址 ─────────────────────────────────────────────────────────────


def client_ip(request_or_ws) -> str | None:
    """取客户端 IP。只有显式开启 MOGAN_TRUST_PROXY 才读 X-Forwarded-For——
    否则任何人都能伪造一个头把自己"定位"到任意城市。"""
    if settings.trust_proxy:
        # 优先 X-Real-IP（nginx 用 $remote_addr 设置，客户端无法伪造）；
        # 其次取 X-Forwarded-For 的**最后一跳**——第一项是客户端自己可以随便写的，
        # nginx 的 $proxy_add_x_forwarded_for 只会在后面追加真实地址。
        forwarded = request_or_ws.headers.get("x-forwarded-for", "")
        candidate = request_or_ws.headers.get("x-real-ip", "") or forwarded.split(",")[-1].strip()
        if candidate:
            try:
                return str(ipaddress.ip_address(candidate.strip()))
            except ValueError:
                pass
    client = getattr(request_or_ws, "client", None)
    return client.host if client else None


_last_touch: dict[int, datetime] = {}


def _touch(user_id: int) -> None:
    last = _last_touch.get(user_id)
    current = now_utc()
    if last and (current - last).total_seconds() < 300:
        return
    _last_touch[user_id] = current
    with contextlib.suppress(Exception), get_db() as conn:
        conn.execute("UPDATE users SET last_seen_at = ? WHERE id = ?", (iso(current), user_id))


def set_session_cookie(response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=settings.session_days * 86400,
        httponly=True,
        samesite="lax",
        secure=settings.public_url.startswith("https://"),
        path="/",
    )


def clear_session_cookie(response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/")
