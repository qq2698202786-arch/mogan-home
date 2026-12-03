"""管理台接口。

与各业务路由的分工：
  · 业务路由负责"我能改自己的东西"（发帖、留言、点赞），以及少量带权限的
    单条操作（审核一条留言、锁一个主题）；
  · 这里负责"管理视角"的聚合与越权操作（批量审核、改别人的角色与状态、
    分类管理、站点开关、审计日志）。

每个接口都用 `require_perm(...)` 声明它需要的**权限**，而不是写死角色名；
角色 → 权限的映射集中在 security.ROLE_PERMISSIONS。

自我锁定防护（全部在服务端，前端只是隐藏按钮）：
  · 不能修改自己的角色与状态，不能删除自己；
  · 系统里至少保留一名**未停用**的管理员；
  · 角色分级 成员 < 版主 < 管理员 < 超级管理员：只能处置、授予比自己低的
    角色；超级管理员（admins.manage）不受此限；
  · 系统里至少保留一名**未停用**的超级管理员。
"""

from __future__ import annotations

import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from ..db import get_db, insert, query_all, query_one
from ..events import emit
from ..models import (
    CategoryIn,
    ContentIn,
    GeoIn,
    MemberCreateIn,
    MemberPatchIn,
    SettingsIn,
    WallBatchIn,
)
from ..security import (
    PERMISSIONS,
    ROLE_LABELS,
    ROLE_PERMISSIONS,
    assignable_roles,
    can_manage_role,
    hash_password,
    iso,
    now_utc,
    require_perm,
)
from ..services import audit, chat, delivery, geo, media, sitecfg
from ..services import content as site_content
from . import wall as wall_router

router = APIRouter(prefix="/api/admin", tags=["admin"])

_console = require_perm("console")
_moderate = require_perm("content.moderate")
_members_view = require_perm("members.view")
_members_manage = require_perm("members.manage")


# ── 概览 ─────────────────────────────────────────────────────────────────


@router.get("/overview")
def overview(actor: dict = Depends(_console)) -> dict:
    """管理台首屏需要的全部计数，一次查完，避免前端发十几个请求。"""
    since = iso(now_utc().replace(hour=0, minute=0, second=0))
    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT
                 (SELECT COUNT(*) FROM users) AS members,
                 (SELECT COUNT(*) FROM users WHERE role = 'superadmin') AS superadmins,
                 (SELECT COUNT(*) FROM users WHERE role = 'admin') AS admins,
                 (SELECT COUNT(*) FROM users WHERE role = 'moderator') AS moderators,
                 (SELECT COUNT(*) FROM users WHERE status = 'muted') AS muted,
                 (SELECT COUNT(*) FROM users WHERE status = 'banned') AS banned,
                 (SELECT COUNT(*) FROM users WHERE geo_lat IS NOT NULL) AS located,
                 (SELECT COUNT(*) FROM wall_posts WHERE status = 'pending') AS wall_pending,
                 (SELECT COUNT(*) FROM wall_posts WHERE status = 'approved') AS wall_approved,
                 (SELECT COUNT(*) FROM wall_posts WHERE kind = 'image') AS wall_images,
                 (SELECT COUNT(*) FROM wall_posts WHERE kind IN ('audio','video')) AS wall_av,
                 (SELECT COUNT(*) FROM updates WHERE status = 'draft') AS update_drafts,
                 (SELECT COUNT(*) FROM updates WHERE status = 'published') AS updates,
                 (SELECT COUNT(*) FROM forum_threads) AS threads,
                 (SELECT COUNT(*) FROM forum_replies) AS replies,
                 (SELECT COUNT(*) FROM chat_messages) AS chat_total,
                 (SELECT COUNT(*) FROM chat_messages WHERE created_at >= :since) AS chat_today,
                 (SELECT COUNT(*) FROM broadcast_messages
                   WHERE status IN ('failed', 'partial')) AS broadcast_issues,
                 (SELECT COUNT(*) FROM broadcast_channels
                   WHERE enabled = 0) AS channels_disabled""",
            {"since": since},
        )
        # 近 14 天每天的新内容量：概览页的迷你趋势图
        days = query_all(
            conn,
            """SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM (
                 SELECT created_at FROM wall_posts
                 UNION ALL SELECT created_at FROM forum_threads
                 UNION ALL SELECT created_at FROM forum_replies
                 UNION ALL SELECT created_at FROM chat_messages)
               WHERE created_at >= :cutoff GROUP BY day ORDER BY day""",
            {"cutoff": _days_ago(13)},
        )
    data = row or {}
    data["activity"] = days
    # 用 provider 自己的 configured() 判断，别在这里另写一套字符串启发式——
    # 两套判定迟早会不一致，而"以为配好了其实没配"正是最危险的状态。
    channels = delivery.list_channels()
    data["channels"] = len(channels)
    data["channels_unconfigured"] = sum(
        1 for c in channels if c["kind"] != "inapp" and not c["configured"]
    )
    data["recent_audit"] = audit.recent(8) if "audit.view" in _perms(actor) else []
    return data


def _days_ago(n: int) -> str:
    return iso((now_utc() - timedelta(days=n)).replace(hour=0, minute=0, second=0))


def _perms(user: dict) -> frozenset[str]:
    return ROLE_PERMISSIONS.get(user.get("role", ""), frozenset())


@router.get("/roles")
def roles(actor: dict = Depends(_console)) -> dict:
    """角色与权限矩阵：前端据此渲染说明，避免两边各维护一份。"""
    return {
        "permissions": PERMISSIONS,
        "roles": [
            {"key": key, "label": ROLE_LABELS[key], "permissions": sorted(perms)}
            for key, perms in ROLE_PERMISSIONS.items()
        ],
        "mine": sorted(_perms(actor)),
        "assignable": assignable_roles(actor),
    }


# ── 成员与权限 ───────────────────────────────────────────────────────────


@router.get("/members")
def members(
    q: str | None = None,
    role: str | None = None,
    status: str | None = None,
    actor: dict = Depends(_members_view),
) -> dict:
    """比公开成员列表多出 username / email / 状态 / 登录地址，供管理台使用。"""
    where, params = [], []
    if q:
        where.append("(username LIKE ? OR display_name LIKE ? OR email LIKE ?)")
        params.extend([f"%{q}%"] * 3)
    if role:
        where.append("role = ?")
        params.append(role)
    if status:
        where.append("status = ?")
        params.append(status)
    sql = """SELECT id, username, display_name, role, status, email, avatar_hue, avatar_file,
                    created_at, last_seen_at,
                    last_ip, geo_lat, geo_lon, geo_city, geo_country, geo_source,
                    (SELECT COUNT(*) FROM wall_posts w WHERE w.author_id = users.id) AS wall_count,
                    (SELECT COUNT(*) FROM forum_threads t WHERE t.author_id = users.id)
                      + (SELECT COUNT(*) FROM forum_replies r WHERE r.author_id = users.id)
                      AS forum_count,
                    (SELECT COUNT(*) FROM chat_messages c WHERE c.author_id = users.id)
                      AS chat_count
             FROM users"""
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += """ ORDER BY CASE role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1
                               WHEN 'moderator' THEN 2 ELSE 3 END, id"""
    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
    for row in rows:
        # 前端据此锁定下拉框；真正的校验仍在 PATCH / DELETE 里
        row["manageable"] = row["id"] != actor["id"] and can_manage_role(actor, row["role"])
        avatar_file = row.pop("avatar_file", None)
        row["avatar_url"] = f"/media/{avatar_file}" if avatar_file else None
    return {"items": rows, "assignable": assignable_roles(actor)}


def _active_supers(conn, excluding: int | None = None) -> int:
    row = query_one(
        conn,
        """SELECT COUNT(*) AS n FROM users
           WHERE role = 'superadmin' AND status <> 'banned' AND id <> ?""",
        (excluding or 0,),
    )
    return int(row["n"]) if row else 0


def _guard_target(actor: dict, target: dict) -> None:
    if not can_manage_role(actor, target["role"]):
        raise HTTPException(403, "只能管理比自己角色低的成员；管理员账号由超级管理员管理")


def _guard_grant(actor: dict, role: str) -> None:
    if role not in assignable_roles(actor):
        raise HTTPException(403, f"无权授予「{ROLE_LABELS.get(role, role)}」角色")


@router.post("/members", status_code=201)
def create_member(payload: MemberCreateIn, actor: dict = Depends(_members_manage)) -> dict:
    """管理员直接开通账号（关闭公开注册时的唯一入口）。"""
    _guard_grant(actor, payload.role)
    try:
        pwd_hash = hash_password(payload.password)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM users WHERE username = ?", (payload.username,)):
            raise HTTPException(409, "用户名已被占用")
        new_id = insert(
            conn,
            """INSERT INTO users
               (username, display_name, email, password_hash, role, avatar_hue, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (
                payload.username,
                payload.display_name,
                payload.email,
                pwd_hash,
                payload.role,
                secrets.randbelow(360),
                iso(now_utc()),
            ),
        )
        audit.record(
            actor,
            "member.create",
            f"user:{new_id}",
            f"{payload.username} · {payload.role}",
            conn=conn,
        )
    return {"ok": True, "id": new_id}


@router.patch("/members/{user_id}")
def update_member(
    user_id: int, payload: MemberPatchIn, actor: dict = Depends(_members_manage)
) -> dict:
    """调整成员角色 / 状态 / 显示名。

    护栏，缺一不可：
      1. 不能修改自己的角色与状态（防止手滑把自己锁在外面）；
      2. 只能处置比自己低的角色、只能授予比自己低的角色（超级管理员除外）；
      3. 系统里至少要保留一名未停用的超级管理员（防止无人可管）。
    """
    with get_db() as conn:
        target = query_one(
            conn, "SELECT id, username, role, status FROM users WHERE id = ?", (user_id,)
        )
        if target is None:
            raise HTTPException(404, "成员不存在")
        is_self = user_id == actor["id"]
        if is_self and payload.role is not None and payload.role != target["role"]:
            raise HTTPException(400, "不能修改自己的角色")
        if is_self and payload.status is not None and payload.status != target["status"]:
            raise HTTPException(400, "不能修改自己的账号状态")
        if not is_self:
            _guard_target(actor, target)
        if payload.role is not None and payload.role != target["role"]:
            _guard_grant(actor, payload.role)

        losing_super = target["role"] == "superadmin" and (
            (payload.role is not None and payload.role != "superadmin")
            or payload.status == "banned"
        )
        if losing_super and _active_supers(conn, excluding=user_id) < 1:
            raise HTTPException(400, "至少要保留一名超级管理员")

        changes = []
        if payload.role is not None and payload.role != target["role"]:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (payload.role, user_id))
            changes.append(("member.role", f"{target['role']} → {payload.role}"))
        if payload.status is not None and payload.status != target["status"]:
            conn.execute("UPDATE users SET status = ? WHERE id = ?", (payload.status, user_id))
            if payload.status == "banned":
                # 停用立即生效：踢掉该成员所有在线会话
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            changes.append((f"member.{payload.status}", f"{target['status']} → {payload.status}"))
        if payload.display_name is not None:
            conn.execute(
                "UPDATE users SET display_name = ? WHERE id = ?", (payload.display_name, user_id)
            )
            changes.append(("member.rename", payload.display_name))
        for action, detail in changes:
            audit.record(
                actor, action, f"user:{user_id}", f"{target['username']}：{detail}", conn=conn
            )
        row = query_one(
            conn, "SELECT id, role, status, display_name FROM users WHERE id = ?", (user_id,)
        )
    return {"ok": True, **(row or {})}


@router.post("/members/{user_id}/password")
def reset_password(user_id: int, actor: dict = Depends(_members_manage)) -> dict:
    """生成一次性临时口令并返回（只显示这一次），同时注销该成员全部会话。"""
    temp = secrets.token_urlsafe(9)
    with get_db() as conn:
        target = query_one(conn, "SELECT username, role FROM users WHERE id = ?", (user_id,))
        if target is None:
            raise HTTPException(404, "成员不存在")
        if user_id != actor["id"]:
            _guard_target(actor, target)
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(temp), user_id)
        )
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        audit.record(
            actor, "member.password_reset", f"user:{user_id}", target["username"], conn=conn
        )
    return {"ok": True, "password": temp}


@router.put("/members/{user_id}/geo")
def set_member_geo(user_id: int, payload: GeoIn, actor: dict = Depends(_members_manage)) -> dict:
    """手工校正地图位置（例如走 VPN 的外派同事）。清空则回到按 IP 解析。"""
    with get_db() as conn:
        target = query_one(conn, "SELECT username, role FROM users WHERE id = ?", (user_id,))
    if target is None:
        raise HTTPException(404, "成员不存在")
    if user_id != actor["id"]:
        _guard_target(actor, target)
    geo.set_manual(user_id, payload.lat, payload.lon, payload.city)
    audit.record(
        actor,
        "member.geo",
        f"user:{user_id}",
        f"{target['username']}：{payload.city or ''} {payload.lat},{payload.lon}"
        if payload.lat is not None
        else f"{target['username']}：清除手工位置",
    )
    return {"ok": True, "geo": geo.user_geo(user_id)}


@router.delete("/members/{user_id}")
def delete_member(user_id: int, actor: dict = Depends(_members_manage)) -> dict:
    """删除成员。其发帖/留言会保留（外键 SET NULL），不会连带清空社区内容。"""
    if user_id == actor["id"]:
        raise HTTPException(400, "不能删除自己")
    with get_db() as conn:
        target = query_one(conn, "SELECT username, role FROM users WHERE id = ?", (user_id,))
        if target is None:
            raise HTTPException(404, "成员不存在")
        _guard_target(actor, target)
        if target["role"] == "superadmin" and _active_supers(conn, excluding=user_id) < 1:
            raise HTTPException(400, "至少要保留一名超级管理员")
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        audit.record(actor, "member.delete", f"user:{user_id}", target["username"], conn=conn)
    return {"ok": True}


# ── 留言墙 ───────────────────────────────────────────────────────────────


@router.get("/wall")
def wall_posts(
    status: str | None = Query(None, pattern="^(pending|approved|hidden)$"),
    kind: str | None = Query(None, pattern="^(text|image|audio|video)$"),
    q: str | None = None,
    limit: int = Query(200, ge=1, le=500),
    actor: dict = Depends(_moderate),
) -> dict:
    where, params = [], [0]
    if status:
        where.append("w.status = ?")
        params.append(status)
    if kind:
        where.append("w.kind = ?")
        params.append(kind)
    if q:
        where.append("(w.text LIKE ? OR w.guest_name LIKE ? OR u.display_name LIKE ?)")
        params.extend([f"%{q}%"] * 3)
    sql = wall_router.SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY w.id DESC LIMIT ?"
    params.append(limit)
    with get_db() as conn:
        rows = query_all(conn, sql, tuple(params))
        counts = query_all(conn, "SELECT status, COUNT(*) AS n FROM wall_posts GROUP BY status")
    return {
        "items": [wall_router.shape(r) for r in rows],
        "counts": {r["status"]: r["n"] for r in counts},
    }


@router.post("/wall/batch")
async def wall_batch(payload: WallBatchIn, actor: dict = Depends(_moderate)) -> dict:
    affected = await wall_router.apply_moderation(payload.ids, payload.action, actor)
    return {"ok": True, "affected": affected}


# ── 论坛分类 ─────────────────────────────────────────────────────────────


@router.post("/forum/categories", status_code=201)
def create_category(
    payload: CategoryIn, actor: dict = Depends(require_perm("forum.manage"))
) -> dict:
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM forum_categories WHERE slug = ?", (payload.slug,)):
            raise HTTPException(409, "分类标识已存在")
        new_id = insert(
            conn,
            "INSERT INTO forum_categories (slug, name, description, sort) VALUES (?,?,?,?)",
            (payload.slug, payload.name, payload.description, payload.sort),
        )
        audit.record(actor, "forum.category.create", f"category:{new_id}", payload.name, conn=conn)
    return {"ok": True, "id": new_id}


@router.patch("/forum/categories/{category_id}")
def update_category(
    category_id: int, payload: CategoryIn, actor: dict = Depends(require_perm("forum.manage"))
) -> dict:
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM forum_categories WHERE id = ?", (category_id,)) is None:
            raise HTTPException(404, "分类不存在")
        clash = query_one(
            conn,
            "SELECT id FROM forum_categories WHERE slug = ? AND id <> ?",
            (payload.slug, category_id),
        )
        if clash:
            raise HTTPException(409, "分类标识已存在")
        conn.execute(
            "UPDATE forum_categories SET slug=?, name=?, description=?, sort=? WHERE id=?",
            (payload.slug, payload.name, payload.description, payload.sort, category_id),
        )
        audit.record(
            actor, "forum.category.update", f"category:{category_id}", payload.name, conn=conn
        )
    return {"ok": True}


@router.delete("/forum/categories/{category_id}")
def delete_category(category_id: int, actor: dict = Depends(require_perm("forum.manage"))) -> dict:
    """有主题的分类拒绝删除：外键是 CASCADE，删分类会静默删掉整片讨论。"""
    with get_db() as conn:
        row = query_one(
            conn,
            """SELECT c.name, (SELECT COUNT(*) FROM forum_threads t WHERE t.category_id = c.id) AS n
               FROM forum_categories c WHERE c.id = ?""",
            (category_id,),
        )
        if row is None:
            raise HTTPException(404, "分类不存在")
        if row["n"]:
            raise HTTPException(409, f"该分类下还有 {row['n']} 个主题，请先移动或删除")
        conn.execute("DELETE FROM forum_categories WHERE id = ?", (category_id,))
        audit.record(
            actor, "forum.category.delete", f"category:{category_id}", row["name"], conn=conn
        )
    return {"ok": True}


@router.patch("/forum/threads/{thread_id}")
def move_thread(thread_id: int, payload: dict, actor: dict = Depends(_moderate)) -> dict:
    """把主题移到另一个分类。"""
    try:
        category_id = int(payload.get("category_id"))
    except (TypeError, ValueError):
        raise HTTPException(400, "缺少 category_id") from None
    with get_db() as conn:
        if query_one(conn, "SELECT id FROM forum_categories WHERE id = ?", (category_id,)) is None:
            raise HTTPException(404, "分类不存在")
        changed = conn.execute(
            "UPDATE forum_threads SET category_id = ? WHERE id = ?", (category_id, thread_id)
        ).rowcount
        if not changed:
            raise HTTPException(404, "主题不存在")
        audit.record(
            actor, "forum.move", f"thread:{thread_id}", f"→ category:{category_id}", conn=conn
        )
    return {"ok": True}


# ── 聊天记录 ─────────────────────────────────────────────────────────────


@router.get("/chat")
def chat_messages(
    q: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    actor: dict = Depends(_moderate),
) -> dict:
    return {"items": chat.search(q, limit)}


# ── 站点开关 ─────────────────────────────────────────────────────────────


@router.get("/settings")
def get_settings(actor: dict = Depends(_console)) -> dict:
    return {"items": sitecfg.snapshot()}


@router.put("/settings")
def put_settings(
    payload: SettingsIn, actor: dict = Depends(require_perm("settings.manage"))
) -> dict:
    unknown = [k for k in payload.values if k not in sitecfg.SWITCHES]
    if unknown:
        raise HTTPException(400, f"未知设置项：{', '.join(unknown)}")
    changed = sitecfg.update(payload.values, actor["id"])
    for key in changed:
        audit.record(actor, "settings.update", key, "开启" if payload.values[key] else "关闭")
    return {"ok": True, "changed": changed, "items": sitecfg.snapshot()}


# ── 页面内容 ─────────────────────────────────────────────────────────────


@router.get("/content")
def get_content(actor: dict = Depends(_console)) -> dict:
    return {"pages": site_content.snapshot()}


@router.put("/content")
async def put_content(
    payload: ContentIn, actor: dict = Depends(require_perm("content.edit"))
) -> dict:
    changed = site_content.update(payload.values, actor["id"])
    if changed:
        audit.record(actor, "content.update", ", ".join(changed[:8]), f"{len(changed)} 项")
        # 已打开的页面收到后重新拉取内容，不用刷新
        await emit("site.content", {"keys": changed})
    return {"ok": True, "changed": changed, "pages": site_content.snapshot()}


@router.post("/content/image", status_code=201)
async def upload_content_image(
    file: UploadFile = File(...), actor: dict = Depends(require_perm("content.edit"))
) -> dict:
    if not (file.content_type or "").lower().startswith("image/"):
        raise HTTPException(415, "只能上传图片（JPG / PNG / WebP / GIF）")
    saved = await media.save_upload(file)
    audit.record(actor, "content.image", saved.filename, f"{saved.bytes} 字节")
    return {"url": saved.url}


@router.post("/content/media", status_code=201)
async def upload_content_media(
    file: UploadFile = File(...), actor: dict = Depends(require_perm("content.edit"))
) -> dict:
    """页面内容用的图片或视频（关于页的故事时间线）。不收音频：页面上没有放音频的位置。"""
    if (file.content_type or "").lower().split("/")[0] not in ("image", "video"):
        raise HTTPException(415, "只能上传图片（JPG / PNG / WebP / GIF）或视频（MP4 / WebM / MOV）")
    saved = await media.save_upload(file)
    audit.record(actor, f"content.{saved.kind}", saved.filename, f"{saved.bytes} 字节")
    return {"url": saved.url, "kind": saved.kind}


# ── 审计日志 ─────────────────────────────────────────────────────────────


@router.get("/audit")
def audit_log(
    action: str | None = None,
    limit: int = Query(100, ge=1, le=500),
    actor: dict = Depends(require_perm("audit.view")),
) -> dict:
    return {"items": audit.recent(limit, action)}
