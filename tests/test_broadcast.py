"""广播：发布、投递回执、订阅、通道配置。

这些用例的重点不是"能发出去"，而是**未配置时必须报 skipped 而不是 sent**——
假成功会让运营以为通知已经送达。
"""

from __future__ import annotations

from app.db import get_db, query_all, query_one


def _seed_inapp():
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('inapp','站内','inapp','{}',1)"""
        )


def test_channels_are_public_but_config_is_admin_only(client, clean_db, as_user):
    _seed_inapp()
    public = client.get("/api/broadcast/channels").json()["items"]
    assert public[0]["key"] == "inapp"
    assert "config" not in public[0]

    as_user("badmin", role="superadmin")
    admin_view = client.get("/api/broadcast/channels").json()["items"]
    assert "config" in admin_view[0]


def test_only_admin_can_create_broadcast(client, clean_db, as_user):
    _seed_inapp()
    as_user("bmember", role="member")
    res = client.post(
        "/api/broadcast/messages",
        json={"title": "标题", "body": "正文", "channels": ["inapp"]},
    )
    assert res.status_code == 403


def test_broadcast_inapp_sends_and_records_delivery(client, clean_db, as_user):
    _seed_inapp()
    as_user("badmin2", role="admin")
    res = client.post(
        "/api/broadcast/messages",
        json={
            "title": "全站通知",
            "body": "今晚维护",
            "level": "important",
            "channels": ["inapp"],
            "send_now": True,
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["status"] == "sent"
    assert body["deliveries"][0]["channel_key"] == "inapp"
    assert body["deliveries"][0]["status"] == "sent"

    detail = client.get(f"/api/broadcast/messages/{body['id']}").json()
    assert detail["message"]["status"] == "sent"
    assert detail["message"]["sent_at"] is not None
    assert len(detail["deliveries"]) == 1


def test_unconfigured_channel_reports_skipped_not_sent(client, clean_db, as_user):
    """短信通道没配网关：必须 skipped。这条是防"假成功"的核心用例。"""
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('sms','短信','sms','{"method":"POST"}',1)"""
        )
    as_user("badmin3", role="admin")
    res = client.post(
        "/api/broadcast/messages",
        json={"title": "短信测试", "body": "x", "channels": ["sms"], "send_now": True},
    )
    body = res.json()
    assert body["status"] == "skipped"
    assert body["deliveries"][0]["status"] == "skipped"
    assert "未完成配置" in body["deliveries"][0]["detail"]


def test_channel_without_subscribers_is_skipped(client, clean_db, as_user):
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('hook','Webhook','im','{"url":"http://127.0.0.1:9/x"}',1)"""
        )
    as_user("badmin4", role="admin")
    res = client.post(
        "/api/broadcast/messages",
        json={"title": "无订阅者", "body": "x", "channels": ["hook"], "send_now": True},
    )
    assert res.json()["deliveries"][0]["status"] == "skipped"
    assert "没有订阅者" in res.json()["deliveries"][0]["detail"]


def test_unknown_channel_rejected_at_creation(client, clean_db, as_user):
    _seed_inapp()
    as_user("badmin5", role="admin")
    res = client.post(
        "/api/broadcast/messages",
        json={"title": "x", "body": "y", "channels": ["nope"], "send_now": True},
    )
    assert res.status_code == 400


def test_cannot_resend_already_sent_broadcast(client, clean_db, as_user):
    _seed_inapp()
    as_user("badmin6", role="admin")
    created = client.post(
        "/api/broadcast/messages",
        json={"title": "只发一次", "body": "x", "channels": ["inapp"], "send_now": True},
    ).json()
    assert client.post(f"/api/broadcast/messages/{created['id']}/send").status_code == 409


def test_draft_is_not_listed_publicly(client, clean_db, as_user):
    _seed_inapp()
    as_user("badmin7", role="admin")
    client.post(
        "/api/broadcast/messages",
        json={"title": "草稿广播", "body": "x", "channels": ["inapp"], "send_now": False},
    )
    client.post("/api/auth/logout")
    assert client.get("/api/broadcast/messages").json()["items"] == []


def test_subscription_requires_target_for_external_channel(client, clean_db, as_user):
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('sms2','短信','sms','{}',1)"""
        )
    as_user("sub1")
    res = client.put("/api/broadcast/subscriptions", json={"channel_key": "sms2", "enabled": True})
    assert res.status_code == 400

    ok = client.put(
        "/api/broadcast/subscriptions",
        json={"channel_key": "sms2", "target": "13800000000", "enabled": True},
    )
    assert ok.status_code == 200

    subs = client.get("/api/broadcast/subscriptions").json()["items"]
    assert subs[0]["subscribed"] is True
    assert subs[0]["target"] == "13800000000"


def test_unsubscribe_removes_row(client, clean_db, as_user):
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('sms3','短信','sms','{}',1)"""
        )
    as_user("sub2")
    client.put(
        "/api/broadcast/subscriptions",
        json={"channel_key": "sms3", "target": "13900000000", "enabled": True},
    )
    client.put("/api/broadcast/subscriptions", json={"channel_key": "sms3", "enabled": False})
    with get_db() as conn:
        assert query_one(conn, "SELECT COUNT(*) AS n FROM broadcast_subscriptions")["n"] == 0


def test_admin_can_upsert_and_delete_channel(client, clean_db, as_user):
    as_user("badmin8", role="superadmin")
    payload = {
        "key": "wecom",
        "name": "企业微信",
        "kind": "im",
        "config": {"url": "https://example.invalid/hook", "format": "feishu"},
        "enabled": True,
    }
    assert client.post("/api/broadcast/channels", json=payload).status_code == 201
    # 幂等：再提交一次是更新
    assert client.post("/api/broadcast/channels", json=payload).status_code == 201
    with get_db() as conn:
        assert len(query_all(conn, "SELECT * FROM broadcast_channels WHERE key='wecom'")) == 1
    assert client.delete("/api/broadcast/channels/wecom").status_code == 200


def test_inapp_channel_cannot_be_deleted(client, clean_db, as_user):
    _seed_inapp()
    as_user("badmin9", role="superadmin")
    assert client.delete("/api/broadcast/channels/inapp").status_code == 400


def test_test_endpoint_reports_skipped_for_unconfigured(client, clean_db, as_user):
    with get_db() as conn:
        conn.execute(
            """INSERT INTO broadcast_channels (key, name, kind, config, enabled)
               VALUES ('sms4','短信','sms','{}',1)"""
        )
    as_user("badmin10", role="admin")
    res = client.post("/api/broadcast/channels/sms4/test")
    assert res.status_code == 200
    assert res.json()["status"] == "skipped"
