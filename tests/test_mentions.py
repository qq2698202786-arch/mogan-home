"""@提及功能：解析边界、聊天/论坛/留言墙触发、审核延迟触发、权限隐私与已读状态。"""

from __future__ import annotations

import asyncio

import pytest

from app.db import get_db, insert
from app.events import bus
from app.services import mentions
from app.services.sshchat import ChatSession


def test_extract_usernames_edge_cases():
    text = (
        "你好 @Lin，请和 @zhou.dev 一起看下，顺便 @lin 别重复；\n"
        "邮箱 foo@bar.com 不算，行内代码 `@ignored` 不算，\n"
        "```\n@fenced_user\n```\n"
        "句尾标点 @chen. 应该识别。"
    )
    assert mentions.extract_usernames(text) == ["lin", "zhou.dev", "chen"]


def test_mentions_endpoints_require_login(client, clean_db):
    assert client.get("/api/mentions").status_code == 401
    assert client.get("/api/mentions/candidates").status_code == 401
    assert client.post("/api/mentions/read-all").status_code == 401


def test_candidates_search_by_username_and_display_name(client, clean_db, make_user, as_user):
    make_user("lin", display_name="林同学")
    make_user("zhou", display_name="周工")
    banned_id = make_user("ghost", display_name="停用人")
    with get_db() as conn:
        conn.execute("UPDATE users SET status = 'banned' WHERE id = ?", (banned_id,))

    as_user("viewer", display_name="观察者")

    all_res = client.get("/api/mentions/candidates")
    assert all_res.status_code == 200
    usernames = {u["username"] for u in all_res.json()["items"]}
    assert {"lin", "zhou", "viewer"} <= usernames
    assert "ghost" not in usernames

    # 按中文显示名搜索
    by_name = client.get("/api/mentions/candidates", params={"q": "林"})
    assert [u["username"] for u in by_name.json()["items"]] == ["lin"]

    # 按用户名搜索
    by_user = client.get("/api/mentions/candidates", params={"q": "zho"})
    assert [u["username"] for u in by_user.json()["items"]] == ["zhou"]


def _login(client, username: str, password: str = "password123") -> None:
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200


def test_chat_mention_notifies_and_skips_self(client, clean_db, make_user, as_user):
    make_user("lin", display_name="林")
    as_user("sender", display_name="小王")

    # 同时 @ 别人和自己：只有 lin 收到通知，自己不收到
    res = client.post("/api/chat/messages", json={"body": "请 @lin 看下，顺便 @sender 自言自语"})
    assert res.status_code == 201
    msg_id = res.json()["id"]

    # sender 自己没有未读
    assert client.get("/api/mentions").json()["unread"] == 0

    # 切到 lin 查看通知
    _login(client, "lin")
    inbox = client.get("/api/mentions").json()
    assert inbox["unread"] == 1
    assert len(inbox["items"]) == 1
    item = inbox["items"][0]
    assert item["source_type"] == "chat"
    assert item["source_id"] == msg_id
    assert item["target_url"] == "#/chat"
    assert item["actor_name"] == "小王"
    assert item["read"] is False

    # 标记单条已读
    r = client.post(f"/api/mentions/{item['id']}/read")
    assert r.status_code == 200
    assert r.json()["unread"] == 0

    # 不能越权标记别人的通知
    as_user("other", display_name="路人")
    assert client.post(f"/api/mentions/{item['id']}/read").status_code == 404

    # 管理员删除聊天消息后，对应通知一并清理
    as_user("mod", role="moderator", display_name="版主")
    assert client.delete(f"/api/chat/messages/{msg_id}").status_code == 200
    _login(client, "lin")
    assert client.get("/api/mentions").json()["items"] == []


def test_forum_thread_and_reply_mentions(client, clean_db, make_user, as_user):
    make_user("lin", display_name="林")
    with get_db() as conn:
        cat_id = insert(
            conn,
            "INSERT INTO forum_categories (slug, name, description, sort) "
            "VALUES ('dev','开发','',1)",
        )

    as_user("alice", display_name="爱丽丝")
    t = client.post(
        "/api/forum/threads",
        json={"category_id": cat_id, "title": "关于 GeoCard", "body": "请 @lin 评审一下接口"},
    )
    assert t.status_code == 201
    tid = t.json()["id"]

    r = client.post(
        f"/api/forum/threads/{tid}/replies",
        json={"body": "补充一条，再提醒 @lin 看下第 2 点"},
    )
    assert r.status_code == 201

    _login(client, "lin")
    inbox = client.get("/api/mentions").json()
    assert inbox["unread"] == 2
    types = [i["source_type"] for i in inbox["items"]]
    assert types == ["reply", "thread"]
    assert all(i["target_url"] == f"#/forum/t/{tid}" for i in inbox["items"])

    # 全部已读
    res = client.post("/api/mentions/read-all")
    assert res.status_code == 200
    assert res.json()["unread"] == 0

    # 删除主题级联清理主题与回复产生的提及通知
    as_user("mod", role="moderator")
    assert client.delete(f"/api/forum/threads/{tid}").status_code == 200
    _login(client, "lin")
    assert client.get("/api/mentions").json()["items"] == []


def test_wall_mentions_immediate_and_on_approval(client, clean_db, make_user, as_user):
    make_user("lin", display_name="林")
    make_user("mod", role="moderator", display_name="版主")

    # 1. 登录成员文字留言直接通过 → 立即通知
    as_user("alice", display_name="爱丽丝")
    w1 = client.post("/api/wall", json={"text": "谢谢 @lin 昨晚一起排查！"})
    assert w1.status_code == 201
    assert w1.json()["status"] == "approved"

    _login(client, "lin")
    assert client.get("/api/mentions").json()["unread"] == 1

    # 2. 访客留言默认待审 → 未审前不通知；通过后通知；隐藏再通过不重复通知
    client.post("/api/auth/logout")
    w2 = client.post("/api/wall", json={"text": "外部伙伴向 @lin 问好", "guest_name": "访客甲"})
    assert w2.status_code == 201
    assert w2.json()["status"] == "pending"
    w2_id = w2.json()["id"]

    _login(client, "lin")
    assert client.get("/api/mentions").json()["unread"] == 1

    _login(client, "mod")
    assert client.patch(f"/api/wall/{w2_id}", json={"status": "approved"}).status_code == 200

    _login(client, "lin")
    assert client.get("/api/mentions").json()["unread"] == 2

    # 隐藏后再通过：UNIQUE 约束防止重复通知
    _login(client, "mod")
    assert client.patch(f"/api/wall/{w2_id}", json={"status": "hidden"}).status_code == 200
    assert client.patch(f"/api/wall/{w2_id}", json={"status": "approved"}).status_code == 200

    _login(client, "lin")
    assert client.get("/api/mentions").json()["unread"] == 2


@pytest.mark.asyncio
async def test_mention_emits_bus_event_with_recipient(clean_db, make_user):
    lin_id = make_user("lin", display_name="林")
    alice_id = make_user("alice", display_name="爱丽丝")

    async with bus.subscription() as q:
        created = await mentions.notify_mentions(
            text="hi @lin",
            actor_id=alice_id,
            actor_name="爱丽丝",
            source_type="chat",
            source_id=99,
            target_url="#/chat",
        )
        assert len(created) == 1
        evt = await asyncio.wait_for(q.get(), timeout=1.0)
        assert evt["type"] == "mention"
        assert evt["payload"]["recipient_id"] == lin_id
        assert evt["payload"]["actor_name"] == "爱丽丝"


def test_ssh_render_message_highlights_self_mention():
    session = ChatSession(
        process=None,  # type: ignore[arg-type]
        user={"id": 2, "username": "lin", "display_name": "林"},
    )
    rendered = session.render_message(
        {
            "author_id": 1,
            "display_name": "管理员",
            "body": "麻烦 @lin 看一下",
            "source": "web",
            "created_at": "2026-12-08T01:00:00+00:00",
        }
    )
    assert "\x1b[1;35m@lin\x1b[0m" in rendered
    assert rendered.startswith("\a")

    # 自己发的回显不响铃
    echo = session.render_message(
        {
            "author_id": 2,
            "display_name": "林",
            "body": "测试 @lin",
            "source": "ssh",
            "created_at": "2026-12-08T01:00:00+00:00",
        },
        self_echo=True,
    )
    assert not echo.startswith("\a")


def test_candidates_returns_all_active_members_beyond_eight(client, clean_db, make_user, as_user):
    from app.db import get_db

    for i in range(12):
        make_user(f"member{i:02d}", display_name=f"成员{i:02d}")
    banned_id = make_user("banned01", display_name="停用账号")
    with get_db() as conn:
        conn.execute("UPDATE users SET status = 'banned' WHERE id = ?", (banned_id,))

    as_user("viewer")
    res = client.get("/api/mentions/candidates")
    assert res.status_code == 200
    usernames = {u["username"] for u in res.json()["items"]}
    assert len(usernames) == 13
    assert "banned01" not in usernames

