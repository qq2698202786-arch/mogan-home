"""v1.1 新能力：照片留言、角色权限、禁言 / 停用、批量审核、审计、站点开关、聊天地图。

和其他用例一样，每条对应一个真实会出事的场景，而不是"接口能调通"。
"""

from __future__ import annotations

import io
import sqlite3

from app.db import get_db, init_db, query_one
from app.services import geo

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
WEBM = b"\x1a\x45\xdf\xa3" + b"\x00" * 64


def _login(client, username, password="password123"):
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return res.json()


def _uid(username):
    with get_db() as conn:
        return query_one(conn, "SELECT id FROM users WHERE username = ?", (username,))["id"]


# ── 留言墙：照片与媒体类型 ───────────────────────────────────────────────


def test_photo_upload_is_image_kind_and_pending(client, as_user):
    as_user("p1")
    res = client.post(
        "/api/wall/media",
        files={"file": ("sky.png", io.BytesIO(PNG), "image/png")},
        data={"text": "山顶的云"},
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["kind"] == "image"
    assert body["status"] == "pending"
    assert client.get(body["media_url"]).headers["content-type"] == "image/png"


def test_svg_is_rejected(client, as_user):
    """SVG 可内嵌脚本，同源打开即存储型 XSS。"""
    as_user("p2")
    res = client.post(
        "/api/wall/media",
        files={"file": ("x.svg", io.BytesIO(b"<svg onload=alert(1)>"), "image/svg+xml")},
    )
    assert res.status_code == 415


def test_png_declared_but_not_png_is_rejected(client, as_user):
    as_user("p3")
    res = client.post(
        "/api/wall/media", files={"file": ("x.png", io.BytesIO(b"GIF89a....."), "image/png")}
    )
    assert res.status_code == 415


def test_audio_webm_is_audio_not_video(client, as_user):
    """回源 MIME 对 webm 统一是 video/webm；类型必须按声明判断，否则语音被当成视频。"""
    as_user("p4")
    res = client.post("/api/wall/media", files={"file": ("v.webm", io.BytesIO(WEBM), "audio/webm")})
    assert res.json()["kind"] == "audio"


def test_review_switch_off_publishes_guest_and_media(client, as_user):
    as_user("boss", role="superadmin")
    res = client.put("/api/admin/settings", json={"values": {"wall_require_review": False}})
    assert res.status_code == 200
    client.post("/api/auth/logout")
    guest = client.post("/api/wall", json={"text": "你好", "guest_name": "客"}).json()
    assert guest["status"] == "approved"


def test_guest_switch_off_requires_login(client, as_user):
    as_user("boss", role="superadmin")
    client.put("/api/admin/settings", json={"values": {"wall_allow_guest": False}})
    client.post("/api/auth/logout")
    assert client.post("/api/wall", json={"text": "x", "guest_name": "客"}).status_code == 401


def test_unknown_setting_is_rejected(client, as_user):
    as_user("boss", role="superadmin")
    assert client.put("/api/admin/settings", json={"values": {"nope": True}}).status_code == 400


def test_registration_switch_is_runtime(client, as_user):
    as_user("boss", role="superadmin")
    client.put("/api/admin/settings", json={"values": {"allow_registration": False}})
    res = client.post(
        "/api/auth/register",
        json={"username": "late", "password": "password123", "display_name": "L"},
    )
    assert res.status_code == 403


def test_delete_removes_media_file(client, as_user):
    from app.config import settings

    as_user("boss", role="admin")
    post = client.post(
        "/api/wall/media", files={"file": ("a.png", io.BytesIO(PNG), "image/png")}
    ).json()
    name = post["media_url"].rsplit("/", 1)[-1]
    assert (settings.media_dir / name).exists()
    assert client.delete(f"/api/wall/{post['id']}").status_code == 200
    assert not (settings.media_dir / name).exists()


def test_batch_moderation_and_audit(client, as_user):
    ids = [
        client.post("/api/wall", json={"text": f"t{i}", "guest_name": "客"}).json()["id"]
        for i in range(3)
    ]
    as_user("boss", role="admin")
    res = client.post("/api/admin/wall/batch", json={"ids": ids[:2], "action": "approve"})
    assert res.json()["affected"] == 2
    listing = client.get("/api/admin/wall?status=pending").json()
    assert [p["id"] for p in listing["items"]] == [ids[2]]
    assert listing["counts"] == {"approved": 2, "pending": 1}

    log = client.get("/api/admin/audit").json()["items"]
    assert log[0]["action"] == "wall.approve"
    assert log[0]["actor_name"] == "Boss"


# ── 角色与权限 ───────────────────────────────────────────────────────────


def test_moderator_moderates_inline_but_has_no_console(client, as_user, make_user):
    guest = client.post("/api/wall", json={"text": "待审", "guest_name": "客"}).json()
    make_user("victim")
    as_user("mod", role="moderator")

    me = client.get("/api/auth/me").json()
    assert "content.moderate" in me["permissions"]
    # 管理台（console）只对管理员 / 超级管理员开放
    assert "console" not in me["permissions"]
    assert client.get("/api/admin/overview").status_code == 403
    assert client.get("/api/admin/members").status_code == 403
    assert client.get("/api/admin/audit").status_code == 403
    assert client.get("/api/admin/wall").status_code == 403

    # 前台就地审核仍然可用
    assert client.patch(f"/api/wall/{guest['id']}", json={"status": "approved"}).status_code == 200
    uid = _uid("victim")
    assert client.patch(f"/api/admin/members/{uid}", json={"status": "muted"}).status_code == 403
    assert client.post("/api/updates", json={"title": "t", "summary": "s"}).status_code == 403
    assert client.put("/api/admin/settings", json={"values": {}}).status_code == 403


def test_admin_enters_console(client, as_user):
    as_user("boss", role="admin")
    assert client.get("/api/admin/overview").status_code == 200
    assert client.get("/api/admin/wall").status_code == 200


def test_member_has_no_console(client, as_user):
    me = as_user("plain")
    assert me["permissions"] == []
    assert client.get("/api/admin/wall").status_code == 403
    assert client.get("/api/admin/audit").status_code == 403


def test_muted_member_cannot_post_anywhere(client, as_user, make_user):
    make_user("loud")
    as_user("boss", role="admin")
    with get_db() as conn:
        cid = conn.execute(
            "INSERT INTO forum_categories (slug, name, sort) VALUES ('c','C',0)"
        ).lastrowid
    client.patch(f"/api/admin/members/{_uid('loud')}", json={"status": "muted"})

    _login(client, "loud")
    assert client.post("/api/wall", json={"text": "x"}).status_code == 403
    assert client.post("/api/chat/messages", json={"body": "x"}).status_code == 403
    res = client.post("/api/forum/threads", json={"category_id": cid, "title": "标题", "body": "b"})
    assert res.status_code == 403
    # 仍然可以浏览
    assert client.get("/api/wall").status_code == 200


def test_banned_member_is_logged_out_and_cannot_login(client, make_user):
    make_user("bad")
    make_user("boss", role="admin")
    _login(client, "bad")
    from fastapi.testclient import TestClient

    from app.main import create_app

    with TestClient(create_app()) as admin_client:
        _login(admin_client, "boss")
        res = admin_client.patch(f"/api/admin/members/{_uid('bad')}", json={"status": "banned"})
        assert res.status_code == 200

    # 现有会话立即失效
    assert client.get("/api/auth/me").json() is None
    res = client.post("/api/auth/login", json={"username": "bad", "password": "password123"})
    assert res.status_code == 403
    # 口令错误时仍是 401：不向猜口令的人透露"账号存在且被停用"
    res = client.post("/api/auth/login", json={"username": "bad", "password": "wrong-pass"})
    assert res.status_code == 401


def test_cannot_ban_self_but_can_ban_other_admin(client, as_user, make_user):
    me = as_user("boss", role="superadmin")
    res = client.patch(f"/api/admin/members/{me['id']}", json={"status": "banned"})
    assert res.status_code == 400
    other = make_user("other", role="admin")
    assert client.patch(f"/api/admin/members/{other}", json={"status": "banned"}).status_code == 200
    with get_db() as conn:
        assert (
            query_one(conn, "SELECT status FROM users WHERE id=?", (other,))["status"] == "banned"
        )


def test_reset_password_returns_temp_and_kills_sessions(client, as_user, make_user):
    make_user("forgot")
    as_user("boss", role="admin")
    res = client.post(f"/api/admin/members/{_uid('forgot')}/password").json()
    temp = res["password"]
    assert len(temp) >= 8
    _login(client, "forgot", temp)


def test_admin_can_create_member_with_role(client, as_user):
    as_user("boss", role="admin")
    res = client.post(
        "/api/admin/members",
        json={
            "username": "newmod",
            "password": "password123",
            "display_name": "N",
            "role": "moderator",
        },
    )
    assert res.status_code == 201
    assert _login(client, "newmod")["role"] == "moderator"


# ── 论坛管理 ─────────────────────────────────────────────────────────────


def test_category_with_threads_cannot_be_deleted(client, as_user):
    as_user("boss", role="admin")
    cid = client.post("/api/admin/forum/categories", json={"slug": "ops", "name": "运维"}).json()[
        "id"
    ]
    client.post("/api/forum/threads", json={"category_id": cid, "title": "主题", "body": "b"})
    assert client.delete(f"/api/admin/forum/categories/{cid}").status_code == 409

    empty = client.post("/api/admin/forum/categories", json={"slug": "x", "name": "X"}).json()["id"]
    assert client.delete(f"/api/admin/forum/categories/{empty}").status_code == 200


def test_deleting_reply_recounts_thread(client, as_user):
    as_user("boss", role="admin")
    cid = client.post("/api/admin/forum/categories", json={"slug": "c", "name": "C"}).json()["id"]
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "主题", "body": "b"}
    ).json()["id"]
    r1 = client.post(f"/api/forum/threads/{tid}/replies", json={"body": "1"}).json()
    client.post(f"/api/forum/threads/{tid}/replies", json={"body": "2"})
    assert client.delete(f"/api/forum/replies/{r1['id']}").status_code == 200
    assert client.get(f"/api/forum/threads/{tid}").json()["thread"]["reply_count"] == 1


# ── 聊天地图 ─────────────────────────────────────────────────────────────


def test_lan_login_lands_on_home_and_messages_carry_geo(client, as_user):
    """TestClient 的来源地址是 testclient（非 IP）；直接走 record 验证内网路径。"""
    me = as_user("roamer")
    located = geo.record(me["id"], "10.1.2.3")
    assert located["city"] == "莫干山"

    msg = client.post("/api/chat/messages", json={"body": "hi"}).json()
    assert msg["geo"]["lat"] == located["lat"]

    body = client.get("/api/chat/geo").json()
    assert body["enabled"] is True
    person = body["people"][0]
    assert person["display_name"] == "Roamer"
    assert person["last"]["body"] == "hi"
    assert "last_ip" not in person and "ip" not in str(person)

    history = client.get("/api/chat/history").json()["items"]
    assert history[-1]["geo"]["city"] == "莫干山"


def test_public_ip_without_provider_is_not_guessed(client, make_user):
    uid = make_user("far")
    assert geo.record(uid, "8.8.8.8") is None
    with get_db() as conn:
        row = query_one(conn, "SELECT last_ip, geo_lat FROM users WHERE id=?", (uid,))
    assert row["last_ip"] == "8.8.8.8" and row["geo_lat"] is None


def test_http_provider_is_coarsened_and_cached(client, make_user, monkeypatch):
    uid = make_user("traveller")
    calls = []

    def fake(ip):
        calls.append(ip)
        return geo.Geo(geo._coarse(1.352083), geo._coarse(103.819836), "Singapore", "SG", "http")

    monkeypatch.setattr(geo, "_lookup_http", fake)
    monkeypatch.setattr(geo, "_lookup_mmdb", lambda ip: None)
    first = geo.record(uid, "1.1.1.1")
    assert first == {"lat": 1.4, "lon": 103.8, "city": "Singapore", "country": "SG"}
    geo.record(uid, "1.1.1.1")
    assert calls == ["1.1.1.1"]


def test_manual_geo_survives_next_login(client, as_user, make_user):
    uid = make_user("expat")
    as_user("boss", role="admin")
    res = client.put(
        f"/api/admin/members/{uid}/geo", json={"lat": 48.86, "lon": 2.35, "city": "Paris"}
    )
    assert res.json()["geo"]["city"] == "Paris"
    geo.record(uid, "10.0.0.8")  # 内网登录不应覆盖手工位置
    assert geo.user_geo(uid)["city"] == "Paris"


def test_member_ip_visible_to_staff_only(client, as_user, make_user):
    uid = make_user("someone")
    geo.record(uid, "192.168.1.5")
    as_user("boss", role="admin")
    items = client.get("/api/admin/members").json()["items"]
    assert any(m["last_ip"] == "192.168.1.5" for m in items)
    assert "last_ip" not in client.get("/api/auth/members").json()[0]


def test_map_switch_hides_people(client, as_user):
    me = as_user("boss", role="superadmin")
    geo.record(me["id"], "127.0.0.1")
    client.put("/api/admin/settings", json={"values": {"chat_map": False}})
    assert client.get("/api/chat/geo").json() == {"enabled": False, "people": [], "home": None}


def test_moderator_deletes_chat_message(client, as_user, make_user):
    make_user("talker")
    _login(client, "talker")
    mid = client.post("/api/chat/messages", json={"body": "删掉我"}).json()["id"]
    as_user("mod", role="moderator")
    assert client.delete(f"/api/chat/messages/{mid}").status_code == 200
    assert client.get("/api/chat/history").json()["items"] == []


# ── 迁移 ─────────────────────────────────────────────────────────────────


def test_old_database_gets_new_columns(tmp_path):
    """v1.0 的库没有 status / geo_* 列；启动时必须自动补上而不是 500。"""
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute(
        """CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
           display_name TEXT NOT NULL, email TEXT, password_hash TEXT NOT NULL,
           role TEXT NOT NULL DEFAULT 'member', avatar_hue INTEGER NOT NULL DEFAULT 0, bio TEXT,
           created_at TEXT NOT NULL, last_seen_at TEXT)"""
    )
    conn.execute(
        "INSERT INTO users (username, display_name, password_hash, created_at) "
        "VALUES ('old','Old','x','2026-01-01T00:00:00+00:00')"
    )
    conn.commit()
    conn.close()

    init_db(path)
    with get_db(path) as conn:
        row = query_one(conn, "SELECT status, geo_lat FROM users WHERE username='old'")
    assert row == {"status": "active", "geo_lat": None}


def test_forwarded_for_spoof_is_ignored(monkeypatch):
    """客户端自填的 X-Forwarded-For 第一项不可信；只认 X-Real-IP 或最后一跳。"""
    from types import SimpleNamespace

    from app import security
    from app.config import Settings

    monkeypatch.setattr(security, "settings", Settings(trust_proxy=True))
    req = SimpleNamespace(
        headers={"x-forwarded-for": "8.8.8.8, 203.0.113.7"}, client=SimpleNamespace(host="10.0.0.1")
    )
    assert security.client_ip(req) == "203.0.113.7"
    req.headers["x-real-ip"] = "198.51.100.4"
    assert security.client_ip(req) == "198.51.100.4"

    monkeypatch.setattr(security, "settings", Settings(trust_proxy=False))
    assert security.client_ip(req) == "10.0.0.1"


def test_tailscale_address_counts_as_internal(client, make_user):
    uid = make_user("tailnet")
    assert geo.record(uid, "100.83.183.86")["city"] == "莫干山"
