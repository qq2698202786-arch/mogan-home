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
