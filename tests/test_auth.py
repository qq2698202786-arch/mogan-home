"""账户与会话。"""

from __future__ import annotations

from app.db import get_db, query_one
from app.security import hash_password, verify_password


def test_register_login_and_me(client, clean_db):
    res = client.post(
        "/api/auth/register",
        json={"username": "alice", "password": "password123", "display_name": "爱丽丝"},
    )
    assert res.status_code == 201, res.text
    assert res.json()["username"] == "alice"

    res = client.post("/api/auth/login", json={"username": "alice", "password": "password123"})
    assert res.status_code == 200
    assert res.json()["display_name"] == "爱丽丝"

    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "alice"


def test_register_rejects_duplicate_and_bad_username(client, clean_db):
    payload = {"username": "bob", "password": "password123", "display_name": "Bob"}
    assert client.post("/api/auth/register", json=payload).status_code == 201
    assert client.post("/api/auth/register", json=payload).status_code == 409

    bad = dict(payload, username="bad name")
    assert client.post("/api/auth/register", json=bad).status_code == 422


def test_register_rejects_short_password(client, clean_db):
    res = client.post(
        "/api/auth/register",
        json={"username": "carol", "password": "short", "display_name": "C"},
    )
    assert res.status_code == 422


def test_login_wrong_password_is_401_and_does_not_reveal_user(client, as_user):
    as_user("dave")
    res = client.post("/api/auth/login", json={"username": "dave", "password": "wrong-pass"})
    assert res.status_code == 401
    # 用户不存在时返回同样的 401，避免账号枚举
    res2 = client.post("/api/auth/login", json={"username": "nobody", "password": "wrong-pass"})
    assert res2.status_code == 401
    assert res.json()["detail"] == res2.json()["detail"]


def test_me_is_null_when_anonymous(client, clean_db):
    assert client.get("/api/auth/me").json() is None


def test_logout_invalidates_session(client, as_user):
    as_user("erin")
    assert client.get("/api/auth/me").json()["username"] == "erin"
    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").json() is None


def test_password_hash_roundtrip_and_salt(client):
    a = hash_password("password123")
    b = hash_password("password123")
    assert a != b, "相同口令应产生不同哈希（随机盐）"
    assert verify_password("password123", a)
    assert not verify_password("password124", a)
    assert not verify_password("password123", "garbage")


def test_change_password_requires_old_and_kills_sessions(client, as_user):
    as_user("frank")
    res = client.post(
        "/api/auth/password",
        json={"old_password": "wrong", "new_password": "newpassword1"},
    )
    assert res.status_code == 400

    res = client.post(
        "/api/auth/password",
        json={"old_password": "password123", "new_password": "newpassword1"},
    )
    assert res.status_code == 200
    # 改密后旧会话应当失效
    assert client.get("/api/auth/me").json() is None

    assert (
        client.post(
            "/api/auth/login", json={"username": "frank", "password": "newpassword1"}
        ).status_code
        == 200
    )


def test_members_list_hides_password_hash(client, as_user):
    as_user("grace")
    res = client.get("/api/auth/members")
    assert res.status_code == 200
    item = res.json()[0]
    assert "password_hash" not in item
    assert "username" not in item


def test_expired_session_is_rejected(client, as_user, monkeypatch):
    as_user("heidi")
    with get_db() as conn:
        conn.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00+00:00'")
    assert client.get("/api/auth/me").json() is None
    # 过期会话应被顺手清理
    with get_db() as conn:
        assert query_one(conn, "SELECT COUNT(*) AS n FROM sessions")["n"] == 0


# ── 个人中心：资料与头像 ─────────────────────────────────────────────────


def test_profile_update_changes_display_name_and_bio(client, as_user):
    as_user("ivan")
    res = client.patch("/api/auth/profile", json={"display_name": "伊万", "bio": "写代码的"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["display_name"] == "伊万"
    assert body["bio"] == "写代码的"

    me = client.get("/api/auth/me").json()
    assert me["display_name"] == "伊万"
    # 登录名是锚点，不随显示名变化
    assert me["username"] == "ivan"


def test_profile_rejects_blank_name_and_anonymous(client, as_user):
    assert client.patch("/api/auth/profile", json={"display_name": "谁"}).status_code == 401

    as_user("judy")
    assert client.patch("/api/auth/profile", json={"display_name": "   "}).status_code == 400
    assert client.patch("/api/auth/profile", json={}).status_code == 400


def test_avatar_upload_replace_and_remove(client, as_user):
    as_user("kate")
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    res = client.post("/api/auth/avatar", files={"file": ("a.png", png, "image/png")})
    assert res.status_code == 200, res.text
    url = res.json()["avatar_url"]
    assert url.startswith("/media/")
    assert client.get(url).status_code == 200

    # 换一张：旧文件应被删除，地址随之变化
    res2 = client.post("/api/auth/avatar", files={"file": ("b.png", png + b"1", "image/png")})
    assert res2.status_code == 200
    assert res2.json()["avatar_url"] != url
    assert client.get(url).status_code == 404

    # 移除：回到首字头像
    res3 = client.delete("/api/auth/avatar")
    assert res3.status_code == 200
    assert res3.json()["avatar_url"] is None


def test_avatar_rejects_non_image(client, as_user):
    as_user("liam")
    svg = client.post("/api/auth/avatar", files={"file": ("x.svg", b"<svg/>", "image/svg+xml")})
    assert svg.status_code == 415
    txt = client.post("/api/auth/avatar", files={"file": ("x.txt", b"hello", "text/plain")})
    assert txt.status_code == 415


def test_members_list_exposes_avatar_url_not_file(client, as_user):
    as_user("mona")
    items = client.get("/api/auth/members").json()
    assert items and "avatar_file" not in items[0]
    assert items[0]["avatar_url"] is None
