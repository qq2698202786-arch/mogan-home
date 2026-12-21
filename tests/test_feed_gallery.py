"""统一动态广场 (/api/posts) 与首页专题影像墙 (/api/gallery) 测试。"""

from __future__ import annotations

import io


def _png_bytes() -> bytes:
    return b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def _mp4_bytes() -> bytes:
    return b"\x00\x00\x00\x18ftypisom" + b"\x00" * 64


def test_posts_short_article_replies_likes_and_filters(client, clean_db, as_user, make_user):
    # 匿名只能看，不能发
    assert client.post("/api/posts", json={"kind": "short", "body": "hi"}).status_code == 401

    as_user("alice", role="admin", display_name="林澈")
    make_user("bob", role="member", display_name="陈墨")

    # 建话题分类（复用 forum_categories）
    cat = client.post(
        "/api/admin/forum/categories",
        json={"slug": "tech", "name": "技术架构", "description": "架构讨论", "sort": 1},
    )
    assert cat.status_code == 201, cat.text
    cat_id = cat.json()["id"]

    # 上传附件并发布短动态（含 @bob）
    up = client.post(
        "/api/posts/media",
        files={"file": ("shot.png", io.BytesIO(_png_bytes()), "image/png")},
    )
    assert up.status_code == 201, up.text
    media_info = up.json()

    s_res = client.post(
        "/api/posts",
        json={
            "kind": "short",
            "body": "攻坚营联调顺利！ @bob",
            "category_id": cat_id,
            "media": [
                {
                    "media_path": media_info["media_path"],
                    "thumb_path": media_info["thumb_path"],
                    "kind": "image",
                    "media_mime": media_info["media_mime"],
                    "media_bytes": media_info["media_bytes"],
                }
            ],
        },
    )
    assert s_res.status_code == 201, s_res.text
    short_id = s_res.json()["id"]
    assert len(s_res.json()["media"]) == 1

    # 发布长文
    a_res = client.post(
        "/api/posts",
        json={
            "kind": "article",
            "title": "体素化管线复盘",
            "body": "## 方案\n从 4.2GB 压到 264KB。",
            "category_id": cat_id,
        },
    )
    assert a_res.status_code == 201, a_res.text
    art_id = a_res.json()["id"]

    # 分栏与话题筛选
    assert len(client.get("/api/posts?tab=all").json()["items"]) == 2
    assert len(client.get("/api/posts?tab=short").json()["items"]) == 1
    assert len(client.get("/api/posts?tab=article").json()["items"]) == 1
    assert len(client.get("/api/posts?tab=media").json()["items"]) == 1
    assert len(client.get("/api/posts?category=tech").json()["items"]) == 2

    # 短动态也能点赞与回复
    like1 = client.post(f"/api/posts/{short_id}/like")
    assert like1.status_code == 200 and like1.json()["liked"] is True and like1.json()["likes"] == 1
    like2 = client.post(f"/api/posts/{short_id}/like")
    assert like2.json()["liked"] is False and like2.json()["likes"] == 0

    rep = client.post(f"/api/posts/{short_id}/replies", json={"body": "赞！收到了"})
    assert rep.status_code == 201, rep.text

    detail = client.get(f"/api/posts/{short_id}").json()
    assert detail["post"]["reply_count"] == 1
    assert len(detail["replies"]) == 1

    # 置顶与删除
    assert client.post(f"/api/posts/{art_id}/pin").json()["pinned"] is True
    assert client.delete(f"/api/posts/{short_id}").status_code == 204
    assert client.get(f"/api/posts/{short_id}").status_code == 404


def test_posts_migrates_legacy_wall_and_forum(client, clean_db, as_user):
    as_user("boss", role="admin", display_name="管理员")
    cat = client.post(
        "/api/admin/forum/categories",
        json={"slug": "general", "name": "综合讨论", "sort": 1},
    ).json()

    # 往旧接口写一条留言墙 + 一条论坛帖 + 一条回复
    assert client.post("/api/wall", json={"text": "历史云朵消息"}).status_code == 201
    t = client.post(
        "/api/forum/threads",
        json={"category_id": cat["id"], "title": "历史论坛帖", "body": "正文内容"},
    )
    assert t.status_code == 201
    tid = t.json()["id"]
    assert client.post(f"/api/forum/threads/{tid}/replies", json={"body": "历史回复"}).status_code == 201

    # 拉取 /api/posts 时自动幂等迁移
    feed = client.get("/api/posts").json()
    assert len(feed["items"]) == 2
    by_thread = client.get(f"/api/posts/by-thread/{tid}")
    assert by_thread.status_code == 200
    pid = by_thread.json()["post_id"]
    detail = client.get(f"/api/posts/{pid}").json()
    assert detail["post"]["title"] == "历史论坛帖"
    assert len(detail["replies"]) == 1


def test_gallery_sections_batch_upload_pin_and_delete(client, clean_db, as_user):
    # 默认自带 攻坚营 / 莫干足迹 / 实验室日常
    res = client.get("/api/gallery")
    assert res.status_code == 200
    slugs = [s["slug"] for s in res.json()["sections"]]
    assert "gongjianying" in slugs

    # 匿名和普通成员不能管理影像墙
    assert client.post("/api/gallery/sections", json={"slug": "x", "title": "X"}).status_code == 401
    as_user("member1", role="member")
    assert client.post("/api/gallery/sections", json={"slug": "x", "title": "X"}).status_code == 403

    # 管理员建专题 + 批量上传照片和视频
    as_user("admin1", role="admin")
    sec_res = client.post(
        "/api/gallery/sections",
        json={"slug": "sprint2", "title": "二期攻坚", "icon": "🚀", "badge": "新专题", "featured": True},
    )
    assert sec_res.status_code == 201, sec_res.text
    sec_id = sec_res.json()["id"]

    up = client.post(
        f"/api/gallery/sections/{sec_id}/upload",
        data={"pinned": "2", "taken_date": "2026.12"},
        files=[
            ("files", ("hero.png", io.BytesIO(_png_bytes()), "image/png")),
            ("files", ("team.png", io.BytesIO(_png_bytes()), "image/png")),
            ("files", ("clip.mp4", io.BytesIO(_mp4_bytes()), "video/mp4")),
        ],
    )
    assert up.status_code == 201, up.text
    uploaded = up.json()["items"]
    assert len(uploaded) == 3
    assert uploaded[0]["pinned"] == 2
    assert uploaded[1]["pinned"] == 1
    assert uploaded[2]["kind"] == "video"

    # 概览与分栏筛选
    ov = client.get("/api/gallery").json()["sections"]
    s2 = next(s for s in ov if s["slug"] == "sprint2")
    assert s2["photo_count"] == 2 and s2["video_count"] == 1 and s2["hero"]["id"] == uploaded[0]["id"]

    # 把第二张设为主图会自动降级原主图
    p2 = client.patch(f"/api/gallery/items/{uploaded[1]['id']}", json={"pinned": 2})
    assert p2.status_code == 200 and p2.json()["pinned"] == 2
    items_res = client.get("/api/gallery/sections/sprint2/items?kind=image").json()
    assert items_res["total"] == 2
    pins = {it["id"]: it["pinned"] for it in items_res["items"]}
    assert pins[uploaded[1]["id"]] == 2 and pins[uploaded[0]["id"]] == 1

    # 删除单条与删除专题
    assert client.delete(f"/api/gallery/items/{uploaded[2]['id']}").status_code == 204
    assert client.delete(f"/api/gallery/sections/{sec_id}").status_code == 204


def test_gallery_batch_move_and_batch_delete(client, clean_db, as_user):
    from app.config import settings

    # 权限校验：匿名 401，普通成员 403
    assert client.post("/api/gallery/items/batch-delete", json={"ids": [1]}).status_code == 401
    assert client.post("/api/gallery/items/batch-move", json={"ids": [1], "section_id": 1}).status_code == 401
    as_user("m1", role="member")
    assert client.post("/api/gallery/items/batch-delete", json={"ids": [1]}).status_code == 403
    assert client.post("/api/gallery/items/batch-move", json={"ids": [1], "section_id": 1}).status_code == 403

    as_user("admin2", role="admin")
    secs = client.get("/api/gallery").json()["sections"]
    sec_a = next(s for s in secs if s["slug"] == "gongjianying")
    sec_b = next(s for s in secs if s["slug"] == "mogan")

    # 目标专题先放一张主图
    up_b = client.post(
        f"/api/gallery/sections/{sec_b['id']}/upload",
        data={"pinned": "2"},
        files=[("files", ("b_hero.png", io.BytesIO(_png_bytes()), "image/png"))],
    )
    assert up_b.status_code == 201
    b_hero_id = up_b.json()["items"][0]["id"]

    # 源专题放 3 张（含 1 张主图）
    up_a = client.post(
        f"/api/gallery/sections/{sec_a['id']}/upload",
        data={"pinned": "2"},
        files=[
            ("files", ("a1.png", io.BytesIO(_png_bytes()), "image/png")),
            ("files", ("a2.png", io.BytesIO(_png_bytes()), "image/png")),
            ("files", ("a3.png", io.BytesIO(_png_bytes()), "image/png")),
        ],
    )
    assert up_a.status_code == 201
    items_a = up_a.json()["items"]
    assert len(items_a) == 3

    # 批量移动前 2 张到 sec_b：源主图自动降为 pinned=1，不覆盖 sec_b 原主图
    mv = client.post(
        "/api/gallery/items/batch-move",
        json={"ids": [items_a[0]["id"], items_a[1]["id"]], "section_id": sec_b["id"]},
    )
    assert mv.status_code == 200, mv.text
    assert mv.json()["moved"] == 2

    sec_b_items = client.get(f"/api/gallery/sections/{sec_b['slug']}/items").json()["items"]
    assert len(sec_b_items) == 3
    b_pins = {it["id"]: it["pinned"] for it in sec_b_items}
    assert b_pins[b_hero_id] == 2
    assert b_pins[items_a[0]["id"]] == 1

    # 批量删除刚移过去的两张，确认数据库与磁盘文件一并清理
    media_files = [
        items_a[0]["media_url"].removeprefix("/media/"),
        items_a[1]["media_url"].removeprefix("/media/"),
    ]
    for fn in media_files:
        assert (settings.media_dir / fn).is_file()

    dl = client.post(
        "/api/gallery/items/batch-delete",
        json={"ids": [items_a[0]["id"], items_a[1]["id"], 999999]},
    )
    assert dl.status_code == 200, dl.text
    assert dl.json()["deleted"] == 2
    for fn in media_files:
        assert not (settings.media_dir / fn).exists()

    # sec_b 只剩原主图，sec_a 还剩第 3 张
    assert client.get(f"/api/gallery/sections/{sec_b['slug']}/items").json()["total"] == 1
    assert client.get(f"/api/gallery/sections/{sec_a['slug']}/items").json()["total"] == 1


def test_gallery_upload_no_50_file_cap(client, clean_db, as_user):
    as_user("admin3", role="admin")
    secs = client.get("/api/gallery").json()["sections"]
    sec = next(s for s in secs if s["slug"] == "lab")

    files = [("files", (f"img_{i:02d}.png", io.BytesIO(_png_bytes()), "image/png")) for i in range(55)]
    res = client.post(f"/api/gallery/sections/{sec['id']}/upload", data={"pinned": "0"}, files=files)
    assert res.status_code == 201, res.text
    assert res.json()["count"] == 55
    assert client.get("/api/gallery/sections/lab/items").json()["total"] == 55


def test_bearer_token_auth_and_webview_handoff_for_miniprogram(client, clean_db, make_user):
    make_user("mpuser", password="password123", role="member", display_name="小程序成员")
    res = client.post("/api/auth/token", json={"username": "mpuser", "password": "password123"})
    assert res.status_code == 200, res.text
    data = res.json()
    token = data["token"]
    assert data["user"]["username"] == "mpuser"

    # 清空浏览器 Cookie，纯 Bearer Token 调用受保护接口
    client.cookies.clear()
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/auth/me", headers=headers).json()["username"] == "mpuser"
    p = client.post("/api/posts", headers=headers, json={"kind": "short", "body": "来自微信小程序"})
    assert p.status_code == 201, p.text

    # WebSocket /ws/chat 支持 ?token= 握手
    with client.websocket_connect(f"/ws/chat?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and hello["me"]["display_name"] == "小程序成员"

    # <web-view> 游戏免登桥接：拒绝外链跳转，允许 /games/ 并种下 Cookie
    bad = client.get(f"/api/auth/webview-handoff?token={token}&next=https://evil.example", follow_redirects=False)
    assert bad.status_code == 400
    ok = client.get(f"/api/auth/webview-handoff?token={token}&next=/games/moganshan-voxel/", follow_redirects=False)
    assert ok.status_code == 302
    assert ok.headers["location"] == "/games/moganshan-voxel/"
    assert "mogan_session=" in (ok.headers.get("set-cookie") or "")

    # Bearer 登出销毁会话
    assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert client.get("/api/auth/me", headers=headers).json() is None
