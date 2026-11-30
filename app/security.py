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
import os
import secrets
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
            """SELECT u.id, u.username, u.display_name, u.role, u.avatar_hue, u.bio,
                      s.expires_at
               FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ?""",
            (_token_hash(token),),
        )
    if not row:
        return None
    if row["expires_at"] <= iso(now_utc()):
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


def current_user(request: Request) -> dict | None:
    """解析当前用户；未登录返回 None（用于可选登录的接口）。"""
    user = resolve_session(request.cookies.get(COOKIE_NAME))
    if user:
        # 轻量记录活跃时间，供"在线成员"展示；每 5 分钟最多写一次
        _touch(user["id"])
    return user


def require_user(request: Request) -> dict:
    user = current_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="请先登录")
    return user


def require_admin(user: dict = Depends(require_user)) -> dict:
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="需要管理员权限")
    return user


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
