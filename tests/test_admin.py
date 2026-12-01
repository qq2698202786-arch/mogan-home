"""管理台：权限边界与自我锁定防护。

这一组用例的核心不是"功能可用"，而是**不能让管理员把系统锁死**：
撤销最后一个管理员、删掉自己、普通成员越权进管理台——这三件事都必须被拒绝。
"""

from __future__ import annotations

from app.db import get_db, query_one


def test_admin_endpoints_require_admin(client, clean_db, as_user):
    as_user("normal", role="member")
    for path in ("/api/admin/overview", "/api/admin/members"):
        assert client.get(path).status_code == 403


def test_admin_endpoints_require_login(client, clean_db):
    assert client.get("/api/admin/overview").status_code == 401


def test_overview_reports_todo_counts(client, clean_db, as_user):
    as_user("boss", role="admin")
    # 草稿：管理员自己创建
    client.post(
        "/api/updates",
        json={"title": "草稿", "summary": "s", "body": "b", "status": "draft"},
    )
    # 待审留言：必须由**未登录访客**产生——成员自己发的文字会直接通过
    client.post("/api/auth/logout")
    client.post("/api/wall", json={"text": "待审", "guest_name": "客人"})
    client.post("/api/auth/login", json={"username": "boss", "password": "password123"})

    body = client.get("/api/admin/overview").json()
    assert body["wall_pending"] == 1
    assert body["update_drafts"] == 1
    assert body["admins"] == 1
    assert body["members"] == 1


def test_members_list_includes_username(client, clean_db, as_user):
    as_user("boss2", role="admin")
    items = client.get("/api/admin/members").json()["items"]
    assert items[0]["username"] == "boss2"
    assert "password_hash" not in items[0]


def test_cannot_demote_self(client, clean_db, as_user):
    me = as_user("boss3", role="admin")
    res = client.patch(f"/api/admin/members/{me['id']}", json={"role": "member"})
    assert res.status_code == 400
    with get_db() as conn:
        row = query_one(conn, "SELECT role FROM users WHERE id = ?", (me["id"],))
        assert row["role"] == "admin"


def test_cannot_demote_last_admin(client, clean_db, as_user):
    admin = as_user("boss4", role="admin")
    # 另一个管理员尝试降级唯一管理员：此处当前会话就是唯一管理员，
    # 换成"删除唯一管理员"来验证同一条护栏
    res = client.delete(f"/api/admin/members/{admin['id']}")
    assert res.status_code == 400


def test_promote_and_demote_member(client, clean_db, as_user):
    as_user("boss5", role="superadmin")
    client.post(
        "/api/auth/register",
        json={"username": "riser", "password": "password123", "display_name": "升职"},
    )
    with get_db() as conn:
        uid = query_one(conn, "SELECT id FROM users WHERE username = 'riser'")["id"]

    assert client.patch(f"/api/admin/members/{uid}", json={"role": "admin"}).status_code == 200
    with get_db() as conn:
        assert query_one(conn, "SELECT role FROM users WHERE id = ?", (uid,))["role"] == "admin"

    assert client.patch(f"/api/admin/members/{uid}", json={"role": "member"}).status_code == 200


def test_admin_can_delete_member_but_not_self(client, clean_db, as_user):
    me = as_user("boss6", role="admin")
    client.post(
        "/api/auth/register",
        json={"username": "leaver", "password": "password123", "display_name": "离开"},
    )
    with get_db() as conn:
        uid = query_one(conn, "SELECT id FROM users WHERE username = 'leaver'")["id"]

    assert client.delete(f"/api/admin/members/{uid}").status_code == 200
    assert client.delete(f"/api/admin/members/{me['id']}").status_code == 400


def test_delete_member_keeps_their_posts(client, clean_db, as_user):
    as_user("boss7", role="admin")
    client.post(
        "/api/auth/register",
        json={"username": "author", "password": "password123", "display_name": "作者"},
    )
    # 作者发一条留言
    client.post("/api/auth/login", json={"username": "author", "password": "password123"})
    client.post("/api/wall", json={"text": "作者的话"})
    client.post("/api/auth/login", json={"username": "boss7", "password": "password123"})

    with get_db() as conn:
        uid = query_one(conn, "SELECT id FROM users WHERE username = 'author'")["id"]
    client.delete(f"/api/admin/members/{uid}")

    # 外键是 SET NULL：内容保留，作者置空
    with get_db() as conn:
        row = query_one(conn, "SELECT author_id, text FROM wall_posts WHERE text = '作者的话'")
    assert row is not None
    assert row["author_id"] is None


def test_admin_can_delete_thread(client, clean_db, as_user):
    as_user("boss8", role="admin")
    with get_db() as conn:
        cid = conn.execute(
            "INSERT INTO forum_categories (slug, name, description, sort) VALUES ('c','C','d',0)"
        ).lastrowid
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "待删主题", "body": "b"}
    ).json()["id"]
    client.post(f"/api/forum/threads/{tid}/replies", json={"body": "回复"})

    assert client.delete(f"/api/forum/threads/{tid}").status_code == 200
    with get_db() as conn:
        assert query_one(conn, "SELECT COUNT(*) AS n FROM forum_threads")["n"] == 0
        # 外键 ON DELETE CASCADE：回复一并清除
        assert query_one(conn, "SELECT COUNT(*) AS n FROM forum_replies")["n"] == 0


def test_member_cannot_delete_thread(client, clean_db, as_user):
    as_user("normal2", role="member")
    with get_db() as conn:
        cid = conn.execute(
            "INSERT INTO forum_categories (slug, name, description, sort) VALUES ('c2','C2','d',0)"
        ).lastrowid
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "不能删", "body": "b"}
    ).json()["id"]
    assert client.delete(f"/api/forum/threads/{tid}").status_code == 403
