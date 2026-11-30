"""产品动态：草稿隔离、发布、RSS。"""

from __future__ import annotations

import pytest

PAYLOAD = {
    "title": "测试版本发布",
    "summary": "一句话摘要",
    "body": "正文 **加粗** 与 `代码`",
    "version": "v9.9.9",
    "tags": ["测试"],
    "status": "published",
}


def test_public_reads_published_without_login(client, clean_db, as_user):
    as_user("admin1", role="admin")
    res = client.post("/api/updates", json=PAYLOAD)
    assert res.status_code == 201, res.text
    client.post("/api/auth/logout")

    listing = client.get("/api/updates")
    assert listing.status_code == 200
    assert len(listing.json()["items"]) == 1

    slug = listing.json()["items"][0]["slug"]
    detail = client.get(f"/api/updates/{slug}")
    assert detail.status_code == 200
    assert detail.json()["version"] == "v9.9.9"


def test_draft_is_hidden_from_public(client, clean_db, as_user):
    as_user("admin2", role="admin")
    draft = dict(PAYLOAD, status="draft", title="草稿不应外泄")
    res = client.post("/api/updates", json=draft)
    assert res.status_code == 201
    slug = res.json()["slug"]

    client.post("/api/auth/logout")
    assert client.get("/api/updates").json()["items"] == []
    assert client.get(f"/api/updates/{slug}").status_code == 404


def test_only_admin_can_publish(client, clean_db, as_user):
    as_user("member1", role="member")
    assert client.post("/api/updates", json=PAYLOAD).status_code == 403


def test_anonymous_cannot_publish(client, clean_db):
    assert client.post("/api/updates", json=PAYLOAD).status_code == 401


def test_slug_conflict_returns_409(client, clean_db, as_user):
    as_user("admin3", role="admin")
    first = client.post("/api/updates", json=dict(PAYLOAD, slug="fixed-slug"))
    assert first.status_code == 201
    second = client.post("/api/updates", json=dict(PAYLOAD, slug="fixed-slug"))
    assert second.status_code == 409


def test_patch_publishes_draft_and_sets_published_at(client, clean_db, as_user):
    as_user("admin4", role="admin")
    created = client.post("/api/updates", json=dict(PAYLOAD, status="draft")).json()
    assert created["published_at"] is None

    res = client.patch(f"/api/updates/{created['id']}", json=dict(PAYLOAD, status="published"))
    assert res.status_code == 200
    assert res.json()["published_at"] is not None
    # 发布后匿名可读
    client.post("/api/auth/logout")
    assert client.get(f"/api/updates/{created['slug']}").status_code == 200


def test_tags_roundtrip_as_list(client, clean_db, as_user):
    as_user("admin5", role="admin")
    res = client.post("/api/updates", json=dict(PAYLOAD, tags=["联邦", "下推"]))
    assert res.json()["tags"] == ["联邦", "下推"]


def test_rss_feed_lists_only_published(client, clean_db, as_user):
    as_user("admin6", role="admin")
    client.post("/api/updates", json=dict(PAYLOAD, title="已发布"))
    client.post("/api/updates", json=dict(PAYLOAD, title="草稿", status="draft"))

    res = client.get("/feed.xml")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("application/rss+xml")
    assert "已发布" in res.text
    assert "草稿" not in res.text


def test_delete_removes_update(client, clean_db, as_user):
    as_user("admin7", role="admin")
    created = client.post("/api/updates", json=PAYLOAD).json()
    assert client.delete(f"/api/updates/{created['id']}").status_code == 200
    assert client.get(f"/api/updates/{created['slug']}").status_code == 404


@pytest.mark.asyncio
async def test_publishing_emits_realtime_event(clean_db, make_user):
    """发布动态要能触发实时事件（首页"新版本发布"提示依赖它）。

    回归点：这两个路由原本是同步函数，在同步上下文里拿不到事件循环，
    于是 emit 被静默跳过——通知永远不生效，而且不报错。
    """
    import asyncio

    import httpx

    from app.events import bus
    from app.main import create_app

    make_user(username="evt", password="password123", role="admin")
    app = create_app()
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        await client.post("/api/auth/login", json={"username": "evt", "password": "password123"})

        async with bus.subscription() as queue:
            res = await client.post("/api/updates", json=PAYLOAD)
            assert res.status_code == 201, res.text
            event = await asyncio.wait_for(queue.get(), timeout=2)

    assert event["type"] == "update.published"
    assert event["payload"]["title"] == PAYLOAD["title"]
