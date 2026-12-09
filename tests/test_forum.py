"""论坛：分类、主题、回复、权限。"""

from __future__ import annotations

from app.db import get_db, insert


def _category(name="架构", slug="arch"):
    with get_db() as conn:
        cur = conn.execute(
            "INSERT INTO forum_categories (slug, name, description, sort) VALUES (?,?,?,0)",
            (slug, name, "测试分类"),
        )
        return int(cur.lastrowid)


def test_categories_list_with_counts(client, clean_db):
    cid = _category()
    with get_db() as conn:
        insert(
            conn,
            """INSERT INTO forum_threads
               (category_id, author_id, title, body, last_reply_at, created_at)
               VALUES (?,NULL,'标题','正文','2026-01-01T00:00:00+00:00',
                       '2026-01-01T00:00:00+00:00')""",
            (cid,),
        )
    res = client.get("/api/forum/categories")
    assert res.status_code == 200
    assert res.json()["items"][0]["thread_count"] == 1


def test_create_thread_requires_login(client, clean_db):
    cid = _category()
    res = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "标题", "body": "正文"}
    )
    assert res.status_code == 401


def test_create_thread_and_read_detail(client, clean_db, as_user):
    as_user("f1", display_name="发帖人")
    cid = _category()
    res = client.post(
        "/api/forum/threads",
        json={"category_id": cid, "title": "如何校验卡片？", "body": "正文内容"},
    )
    assert res.status_code == 201, res.text
    tid = res.json()["id"]

    detail = client.get(f"/api/forum/threads/{tid}")
    assert detail.status_code == 200
    assert detail.json()["thread"]["title"] == "如何校验卡片？"
    assert detail.json()["thread"]["author_name"] == "发帖人"


def test_views_increment_on_detail_read(client, clean_db, as_user):
    as_user("f2")
    cid = _category()
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "浏览数", "body": "b"}
    ).json()["id"]

    first = client.get(f"/api/forum/threads/{tid}").json()["thread"]["views"]
    second = client.get(f"/api/forum/threads/{tid}").json()["thread"]["views"]
    assert second == first + 1


def test_reply_updates_count_and_last_reply(client, clean_db, as_user):
    as_user("f3")
    cid = _category()
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "回复测试", "body": "b"}
    ).json()["id"]

    res = client.post(f"/api/forum/threads/{tid}/replies", json={"body": "第一条回复"})
    assert res.status_code == 201
    detail = client.get(f"/api/forum/threads/{tid}").json()
    assert detail["thread"]["reply_count"] == 1
    assert len(detail["replies"]) == 1
    assert detail["replies"][0]["body"] == "第一条回复"


def test_locked_thread_rejects_replies(client, clean_db, as_user):
    as_user("f4", role="admin")
    cid = _category()
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "锁定", "body": "b"}
    ).json()["id"]

    assert client.post(f"/api/forum/threads/{tid}/lock").json()["locked"] is True
    res = client.post(f"/api/forum/threads/{tid}/replies", json={"body": "还能回吗"})
    assert res.status_code == 403


def test_only_admin_can_pin_and_lock(client, clean_db, as_user):
    as_user("f5", role="member")
    cid = _category()
    tid = client.post(
        "/api/forum/threads", json={"category_id": cid, "title": "普通", "body": "b"}
    ).json()["id"]
    assert client.post(f"/api/forum/threads/{tid}/pin").status_code == 403
    assert client.post(f"/api/forum/threads/{tid}/lock").status_code == 403


def test_thread_filter_by_category_and_search(client, clean_db, as_user):
    as_user("f6")
    c1 = _category("分类一", "c1")
    c2 = _category("分类二", "c2")
    client.post("/api/forum/threads", json={"category_id": c1, "title": "地理网格", "body": "a"})
    client.post("/api/forum/threads", json={"category_id": c2, "title": "遥感云", "body": "b"})

    only_c1 = client.get("/api/forum/threads?category=c1").json()["items"]
    assert len(only_c1) == 1 and only_c1[0]["title"] == "地理网格"

    found = client.get("/api/forum/threads?q=遥感").json()["items"]
    assert len(found) == 1 and found[0]["title"] == "遥感云"


def test_thread_with_unknown_category_is_404(client, clean_db, as_user):
    as_user("f7")
    res = client.post(
        "/api/forum/threads", json={"category_id": 9999, "title": "不存在的分类", "body": "y"}
    )
    assert res.status_code == 404


def test_missing_thread_is_404(client, clean_db):
    assert client.get("/api/forum/threads/424242").status_code == 404


def test_empty_title_rejected(client, clean_db, as_user):
    as_user("f8")
    cid = _category()
    res = client.post("/api/forum/threads", json={"category_id": cid, "title": "x", "body": "y"})
    assert res.status_code == 422  # 标题至少 2 字


# 1×1 透明 PNG
_TINY_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc`\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


def test_forum_image_upload_requires_login(client, clean_db):
    res = client.post("/api/forum/media", files={"file": ("a.png", _TINY_PNG, "image/png")})
    assert res.status_code == 401


def test_forum_image_upload_rejects_svg_and_muted(client, clean_db, as_user):
    user = as_user("f9")
    bad = client.post(
        "/api/forum/media",
        files={"file": ("x.svg", b"<svg onload=alert(1)/>", "image/svg+xml")},
    )
    assert bad.status_code == 415

    with get_db() as conn:
        conn.execute("UPDATE users SET status = 'muted' WHERE id = ?", (user["id"],))
    muted = client.post("/api/forum/media", files={"file": ("a.png", _TINY_PNG, "image/png")})
    assert muted.status_code == 403


def test_forum_image_upload_and_serve(client, clean_db, as_user):
    as_user("f10")
    res = client.post("/api/forum/media", files={"file": ("shot.png", _TINY_PNG, "image/png")})
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["url"].startswith("/media/")
    assert body["bytes"] == len(_TINY_PNG)

    fetched = client.get(body["url"])
    assert fetched.status_code == 200
    assert fetched.content == _TINY_PNG
