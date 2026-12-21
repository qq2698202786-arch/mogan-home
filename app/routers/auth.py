"""账户：注册 / 登录 / 登出 / 当前身份。"""

from __future__ import annotations

import secrets

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import RedirectResponse

from ..db import get_db, insert, query_one
from ..models import LoginIn, ProfileIn, RegisterIn, UserOut
from ..security import (
    COOKIE_NAME,
    clear_session_cookie,
    client_ip,
    create_session,
    current_user,
    destroy_session,
    extract_request_token,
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
from ..services import media as media_service

router = APIRouter(prefix="/api/auth", tags=["auth"])

#: 头像只收位图，刻意不支持 SVG（可内嵌脚本，同源打开等于存储型 XSS）
AVATAR_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
AVATAR_MAX_MB = 5


def _avatar_url(filename: str | None) -> str | None:
    return f"/media/{filename}" if filename else None


def _to_out(row: dict) -> UserOut:
    return UserOut(
        id=row["id"],
        username=row["username"],
        display_name=row["display_name"],
        role=row["role"],
        avatar_hue=row["avatar_hue"],
        avatar_url=_avatar_url(row.get("avatar_file")),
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


@router.post("/token")
def login_token(
    payload: LoginIn, request: Request, response: Response, background: BackgroundTasks
) -> dict:
    """供微信小程序等无自动 Cookie 容器客户端使用的登录接口：返回 Bearer Token + 用户信息。"""
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM users WHERE username = ?", (payload.username,))
    if row is None or not verify_password(payload.password, row["password_hash"]):
        raise HTTPException(401, "用户名或口令不正确")
    if row.get("status") == "banned":
        raise HTTPException(403, "该账号已被停用，请联系管理员")
    token = create_session(row["id"])
    set_session_cookie(response, token)
    background.add_task(geo.record, row["id"], client_ip(request))
    return {"token": token, "user": _to_out(row).model_dump()}


@router.get("/webview-handoff", include_in_schema=False)
def webview_handoff(
    token: str = Query(..., min_length=16, max_length=128),
    next_path: str = Query("/games/moganshan-voxel/", alias="next"),
) -> Response:
    """小程序 <web-view> 进娱乐中心游戏时的免登桥接：校验会话 token，种下 HttpOnly Cookie 并 302 跳转。"""
    user = resolve_session(token)
    if user is None:
        raise HTTPException(401, "会话无效或已过期，请重新登录")
    target = (next_path or "").strip()
    if not (target.startswith("/games/") or target.startswith("/arcade/")) or "://" in target or target.startswith("//"):
        raise HTTPException(400, "不允许的跳转目标")
    resp = RedirectResponse(url=target, status_code=302)
    set_session_cookie(resp, token)
    return resp


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    token = extract_request_token(request)
    if token:
        destroy_session(token)
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/me", response_model=UserOut | None)
def me(request: Request):
    user = current_user(request)
    return _to_out(user) if user else None


@router.patch("/profile", response_model=UserOut)
def update_profile(payload: ProfileIn, user: dict = Depends(require_user)) -> UserOut:
    """个人中心：改自己的显示名与签名。

    登录名（username）不开放修改：它是终端登录、会话与历史内容的锚点，
    改名只会带来“旧消息找不到人”的问题；显示名才是给人看的那一个。
    """
    if payload.display_name is None and payload.bio is None:
        raise HTTPException(400, "请至少修改一项")
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM users WHERE id = ?", (user["id"],))
        if row is None:
            raise HTTPException(404, "账号不存在")
        name = row["display_name"] if payload.display_name is None else payload.display_name.strip()
        if not name:
            raise HTTPException(400, "显示名不能为空")
        bio = row.get("bio") if payload.bio is None else (payload.bio.strip() or None)
        conn.execute(
            "UPDATE users SET display_name = ?, bio = ? WHERE id = ?",
            (name, bio, user["id"]),
        )
        row = query_one(conn, "SELECT * FROM users WHERE id = ?", (user["id"],))
    return _to_out(row or {})


@router.post("/avatar", response_model=UserOut)
async def upload_avatar(
    file: UploadFile = File(...), user: dict = Depends(require_user)
) -> UserOut:
    """上传自定义头像：落盘用随机名（旧文件随即删除），库里只存文件名。"""
    declared = (file.content_type or "").split(";")[0].strip().lower()
    if declared not in AVATAR_TYPES:
        raise HTTPException(415, "头像只支持 JPG / PNG / WebP / GIF")
    saved = await media_service.save_upload(file, max_mb=AVATAR_MAX_MB)
    with get_db() as conn:
        old = query_one(conn, "SELECT avatar_file FROM users WHERE id = ?", (user["id"],))
        conn.execute("UPDATE users SET avatar_file = ? WHERE id = ?", (saved.filename, user["id"]))
        row = query_one(conn, "SELECT * FROM users WHERE id = ?", (user["id"],))
    # 事务提交后再删旧图，避免数据库回滚后头像文件已丢
    media_service.remove((old or {}).get("avatar_file"))
    return _to_out(row or {})


@router.delete("/avatar", response_model=UserOut)
def delete_avatar(user: dict = Depends(require_user)) -> UserOut:
    """恢复默认的首字头像。"""
    with get_db() as conn:
        old = query_one(conn, "SELECT avatar_file FROM users WHERE id = ?", (user["id"],))
        conn.execute("UPDATE users SET avatar_file = NULL WHERE id = ?", (user["id"],))
        row = query_one(conn, "SELECT * FROM users WHERE id = ?", (user["id"],))
    media_service.remove((old or {}).get("avatar_file"))
    return _to_out(row or {})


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
            """SELECT id, display_name, role, avatar_hue, avatar_file, bio, last_seen_at, geo_city
               FROM users WHERE status <> 'banned'
               ORDER BY CASE role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1
                                   WHEN 'moderator' THEN 2 ELSE 3 END, id
               LIMIT 200"""
        ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["avatar_url"] = _avatar_url(item.pop("avatar_file", None))
        out.append(item)
    return out


@router.get("/session-check")
def session_check(request: Request) -> dict:
    token = request.cookies.get(COOKIE_NAME)
    return {"valid": resolve_session(token) is not None}
