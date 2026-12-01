"""账户：注册 / 登录 / 登出 / 当前身份。"""

from __future__ import annotations

import secrets

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response

from ..db import get_db, insert, query_one
from ..models import LoginIn, RegisterIn, UserOut
from ..security import (
    COOKIE_NAME,
    clear_session_cookie,
    client_ip,
    create_session,
    current_user,
    destroy_session,
    hash_password,
    iso,
    now_utc,
    permissions_for,
    require_user,
    resolve_session,
    set_session_cookie,
    verify_password,
)
from ..services import geo, sitecfg

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_out(row: dict) -> UserOut:
    return UserOut(
        id=row["id"],
        username=row["username"],
        display_name=row["display_name"],
        role=row["role"],
        avatar_hue=row["avatar_hue"],
        bio=row.get("bio"),
        status=row.get("status") or "active",
        permissions=sorted(permissions_for(row["role"])),
    )


@router.post("/register", response_model=UserOut, status_code=201)
def register(payload: RegisterIn) -> UserOut:
    if not sitecfg.get("allow_registration"):
        raise HTTPException(403, "本站已关闭注册，请联系管理员开通账号")

    try:
        pwd_hash = hash_password(payload.password)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    # 头像色相只用于展示，但没必要引入伪随机：secrets 更省心
    hue = secrets.randbelow(360)
    with get_db() as conn:
        exists = query_one(conn, "SELECT id FROM users WHERE username = ?", (payload.username,))
        if exists:
            raise HTTPException(409, "用户名已被占用")
        user_id = insert(
            conn,
            """INSERT INTO users
               (username, display_name, email, password_hash, role, avatar_hue, created_at)
               VALUES (?,?,?,?,'member',?,?)""",
            (
                payload.username,
                payload.display_name,
                payload.email,
                pwd_hash,
                hue,
                iso(now_utc()),
            ),
        )
        row = query_one(conn, "SELECT * FROM users WHERE id = ?", (user_id,))
    if row is None:  # 理论上不可能：刚插入就读不到说明数据库异常
        raise HTTPException(500, "账户创建后读取失败，请查看服务端日志")
    return _to_out(row)


@router.post("/login", response_model=UserOut)
def login(
    payload: LoginIn, request: Request, response: Response, background: BackgroundTasks
) -> UserOut:
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM users WHERE username = ?", (payload.username,))
    if row is None or not verify_password(payload.password, row["password_hash"]):
        # 不区分"用户不存在"与"口令错误"，避免账号枚举
        raise HTTPException(401, "用户名或口令不正确")
    # 口令正确之后才告诉对方"已停用"：不会给猜口令的人泄露额外信息
    if row.get("status") == "banned":
        raise HTTPException(403, "该账号已被停用，请联系管理员")
    token = create_session(row["id"])
    set_session_cookie(response, token)
    # IP 定位可能要调外部接口：放到响应之后做，登录不因此变慢
    background.add_task(geo.record, row["id"], client_ip(request))
    return _to_out(row)


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        destroy_session(token)
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/me", response_model=UserOut | None)
def me(request: Request):
    user = current_user(request)
    return _to_out(user) if user else None


@router.post("/password")
def change_password(
    payload: dict,
    user: dict = Depends(require_user),
) -> dict:
    """修改自己的口令。要求提供旧口令，防止会话被盗后直接改密。"""
    old = str(payload.get("old_password") or "")
    new = str(payload.get("new_password") or "")
    with get_db() as conn:
        row = query_one(conn, "SELECT password_hash FROM users WHERE id = ?", (user["id"],))
    if row is None or not verify_password(old, row["password_hash"]):
        raise HTTPException(400, "原口令不正确")
    try:
        pwd_hash = hash_password(new)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    with get_db() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (pwd_hash, user["id"]))
        # 改密后让所有旧会话失效（安全要求：一处泄露不应长期有效）
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    return {"ok": True, "message": "口令已更新，请重新登录"}


@router.get("/members")
def members() -> list[dict]:
    """团队成员列表（用于"关于"页展示，不含敏感字段；已停用的账号不展示）。"""
    with get_db() as conn:
        rows = conn.execute(
            """SELECT id, display_name, role, avatar_hue, bio, last_seen_at, geo_city
               FROM users WHERE status <> 'banned'
               ORDER BY CASE role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1
                                   WHEN 'moderator' THEN 2 ELSE 3 END, id
               LIMIT 200"""
        ).fetchall()
    return [dict(r) for r in rows]


@router.get("/session-check")
def session_check(request: Request) -> dict:
    token = request.cookies.get(COOKIE_NAME)
    return {"valid": resolve_session(token) is not None}
