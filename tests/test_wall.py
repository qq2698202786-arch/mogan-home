"""留言墙：访客留言、审核流、点赞、媒体上传。"""

from __future__ import annotations

import io


def test_member_text_post_is_approved_immediately(client, clean_db, as_user):
    as_user("w1")
    res = client.post("/api/wall", json={"text": "大家好", "mood": "感慨"})
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["status"] == "approved"
    assert body["text"] == "大家好"
    assert body["user_name"] == "W1"


def test_guest_needs_a_name(client, clean_db):
    res = client.post("/api/wall", json={"text": "路过"})
    assert res.status_code == 400

    res = client.post("/api/wall", json={"text": "路过", "guest_name": "路人"})
    assert res.status_code == 201
    assert res.json()["guest_name"] == "路人"


def test_guest_posts_are_pending_by_default(client, clean_db):
    res = client.post("/api/wall", json={"text": "访客留言", "guest_name": "客人"})
    assert res.json()["status"] == "pending"
    # 未审核的内容不出现在公开列表
    assert client.get("/api/wall").json()["items"] == []


def test_admin_can_moderate_and_public_then_sees_it(client, clean_db, as_user):
    guest = client.post("/api/wall", json={"text": "待审", "guest_name": "客人"}).json()

    as_user("wadmin", role="admin")
    pending = client.get("/api/wall/pending")
    assert len(pending.json()["items"]) == 1

    res = client.patch(f"/api/wall/{guest['id']}", json={"status": "approved"})
    assert res.status_code == 200

    client.post("/api/auth/logout")
    items = client.get("/api/wall").json()["items"]
    assert len(items) == 1 and items[0]["text"] == "待审"


def test_hidden_post_disappears(client, clean_db, as_user):
    as_user("w2", role="admin")
    post = client.post("/api/wall", json={"text": "会被隐藏"}).json()
    client.patch(f"/api/wall/{post['id']}", json={"status": "hidden"})
    client.post("/api/auth/logout")
    assert client.get("/api/wall").json()["items"] == []


def test_like_toggles_and_is_idempotent_per_user(client, clean_db, as_user):
    as_user("w3")
    post = client.post("/api/wall", json={"text": "点赞测试"}).json()

    first = client.post(f"/api/wall/{post['id']}/like").json()
    assert first == {"liked": True, "likes": 1}
    second = client.post(f"/api/wall/{post['id']}/like").json()
    assert second == {"liked": False, "likes": 0}


def test_like_requires_login(client, clean_db, as_user):
    as_user("w4")
    post = client.post("/api/wall", json={"text": "x"}).json()
    client.post("/api/auth/logout")
    assert client.post(f"/api/wall/{post['id']}/like").status_code == 401


def test_member_cannot_moderate(client, clean_db, as_user):
    as_user("w5")
    post = client.post("/api/wall", json={"text": "x"}).json()
    assert client.patch(f"/api/wall/{post['id']}", json={"status": "hidden"}).status_code == 403


def test_media_upload_audio_creates_pending_post(client, clean_db, as_user_factory=None):
    """用 OggS 魔数的假音频验证上传链路与审核状态。"""
    # 需要登录
    client.post(
        "/api/auth/register",
        json={"username": "w6", "password": "password123", "display_name": "W6"},
    )
    client.post("/api/auth/login", json={"username": "w6", "password": "password123"})

    fake_ogg = b"OggS" + b"\x00" * 512
    res = client.post(
        "/api/wall/media",
        files={"file": ("voice.ogg", io.BytesIO(fake_ogg), "audio/ogg")},
        data={"text": "一段语音", "mood": "加油"},
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["kind"] == "audio"
    assert body["status"] == "pending"  # 音视频先审后发
    assert body["media_url"].startswith("/media/")

    # 媒体可被取回
    media = client.get(body["media_url"])
    assert media.status_code == 200
    assert media.content == fake_ogg


def _signup(client, username="wmedia"):
    client.post(
        "/api/auth/register",
        json={"username": username, "password": "password123", "display_name": username.upper()},
    )
    client.post("/api/auth/login", json={"username": username, "password": "password123"})


def test_media_rejects_unsupported_type(client, clean_db):
    _signup(client, "w7")
    res = client.post(
        "/api/wall/media",
        files={"file": ("evil.html", io.BytesIO(b"<script>"), "text/html")},
    )
    assert res.status_code == 415


def test_media_rejects_content_type_mismatch(client, clean_db):
    """声明 audio/ogg 但内容不是 Ogg：说明有人伪造 MIME，直接拒绝。"""
    _signup(client, "w8")
    res = client.post(
        "/api/wall/media",
        files={"file": ("fake.ogg", io.BytesIO(b"<html>nope</html>"), "audio/ogg")},
    )
    assert res.status_code == 415


def test_media_path_traversal_is_blocked(client, clean_db):
    assert client.get("/media/..%2F..%2Fetc%2Fpasswd").status_code == 404


def test_list_reports_review_and_guest_flags(client, clean_db):
    body = client.get("/api/wall").json()
    assert body["allow_guest"] is True
    assert body["require_review"] is True
