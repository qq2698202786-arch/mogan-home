"""页面内容：公开可读、只有管理员能改、类型与链接严格校验、可恢复默认。"""

from __future__ import annotations

import io

from app.db import dump_json, get_db
from app.security import iso, now_utc
from app.services import content


def test_public_content_has_every_field_with_defaults(client, clean_db):
    values = client.get("/api/content").json()["values"]
    assert set(values) == set(content.FIELDS)
    assert values["home.title"] == content.FIELDS["home.title"].default
    assert isinstance(values["home.features"], list) and values["home.features"]


def test_only_content_editors_can_write(client, clean_db, as_user):
    assert client.put("/api/admin/content", json={"values": {"wall.hint": "x"}}).status_code == 401
    as_user("mod", role="moderator")
    # 版主没有管理台权限，读也读不到
    assert client.get("/api/admin/content").status_code == 403
    assert client.put("/api/admin/content", json={"values": {"wall.hint": "x"}}).status_code == 403

    as_user("boss", role="admin")
    assert client.get("/api/admin/content").status_code == 200


def test_admin_edits_and_restores_default(client, clean_db, as_user):
    as_user("boss", role="admin")
    res = client.put(
        "/api/admin/content",
        json={
            "values": {
                "home.title": "  新标题\n第二行  ",
                "wall.moods": [{"label": "开心"}, {"label": "求助"}],
            }
        },
    )
    assert res.status_code == 200, res.text
    assert sorted(res.json()["changed"]) == ["home.title", "wall.moods"]

    values = client.get("/api/content").json()["values"]
    assert values["home.title"] == "新标题\n第二行"
    assert values["wall.moods"] == [{"label": "开心"}, {"label": "求助"}]

    fields = {
        f["key"]: f
        for page in client.get("/api/admin/content").json()["pages"]
        for f in page["fields"]
    }
    assert fields["home.title"]["overridden"] is True
    assert fields["wall.hint"]["overridden"] is False

    # null = 恢复默认；与默认值相同也视为恢复默认
    res = client.put(
        "/api/admin/content",
        json={"values": {"home.title": None, "wall.moods": content.FIELDS["wall.moods"].default}},
    )
    assert sorted(res.json()["changed"]) == ["home.title", "wall.moods"]
    values = client.get("/api/content").json()["values"]
    assert values["home.title"] == content.FIELDS["home.title"].default


def test_edit_is_audited(client, clean_db, as_user):
    as_user("boss", role="admin")
    client.put("/api/admin/content", json={"values": {"wall.hint": "悬停看看"}})
    actions = [row["action"] for row in client.get("/api/admin/audit").json()["items"]]
    assert "content.update" in actions


def test_rejects_unknown_keys_and_bad_values(client, clean_db, as_user):
    as_user("boss", role="admin")
    bad = [
        {"nope.key": "x"},
        {"wall.hint": 3},
        {"wall.hint": "两\n行"},
        {"wall.hint": "长" * 201},
        {"home.actions": [{"label": "x", "href": "javascript:alert(1)", "style": "primary"}]},
        {"home.actions": [{"label": "x", "href": "#/", "style": "rainbow"}]},
        {"home.actions": [{"label": "x", "href": "#/", "style": "primary", "onclick": "y"}]},
        {"site.logo": "http://example.com/a.png"},
        {"site.logo": "/media/../secret.key"},
        {"wall.moods": "感谢"},
    ]
    for values in bad:
        res = client.put("/api/admin/content", json={"values": values})
        assert res.status_code == 400, (values, res.text)
    # 一批里有一项不合法，整批都不写
    res = client.put(
        "/api/admin/content", json={"values": {"wall.hint": "ok", "site.logo": "javascript:x"}}
    )
    assert res.status_code == 400
    assert (
        client.get("/api/content").json()["values"]["wall.hint"]
        == content.FIELDS["wall.hint"].default
    )


def test_image_upload_returns_media_url(client, clean_db, as_user):
    as_user("boss", role="admin")
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    res = client.post(
        "/api/admin/content/image", files={"file": ("logo.png", io.BytesIO(png), "image/png")}
    )
    assert res.status_code == 201, res.text
    url = res.json()["url"]
    assert url.startswith("/media/") and url.endswith(".png")
    assert client.put("/api/admin/content", json={"values": {"site.logo": url}}).status_code == 200
    assert client.get(url).status_code == 200

    audio = client.post(
        "/api/admin/content/image",
        files={"file": ("a.ogg", io.BytesIO(b"OggS" + b"\x00" * 32), "audio/ogg")},
    )
    assert audio.status_code == 415


# ── 关于页：故事时间线 ─────────────────────────────────────────────────────


def _story_item(**over):
    item = {
        "year": "2027",
        "chapter": "",
        "title": "新的一章",
        "body": "正文",
        "images": [],
        "video": "",
        "caption": "",
        "style": "normal",
    }
    item.update(over)
    return item


def test_story_defaults_are_public_and_well_formed(client, clean_db):
    story = client.get("/api/content").json()["values"]["about.story"]
    assert len(story) >= 3
    sub_keys = {f.key for f in content.FIELDS["about.story"].item}
    for item in story:
        assert set(item) == sub_keys
        assert item["style"] in content.STORY_STYLES
    # 默认值本身必须能通过校验，否则管理员原样保存会报错
    assert content.clean(content.FIELDS["about.story"], story) == story


def test_story_accepts_media_and_rejects_bad_video(client, clean_db, as_user):
    as_user("boss", role="admin")
    ok = [
        _story_item(video="/media/abcDEF_12-x.mp4", images=["/media/poster.jpg"], style="milestone"),
        _story_item(video="https://cdn.example.com/clip.webm"),
    ]
    res = client.put("/api/admin/content", json={"values": {"about.story": ok}})
    assert res.status_code == 200, res.text
    assert client.get("/api/content").json()["values"]["about.story"] == ok

    for bad in (
        _story_item(video="http://example.com/a.mp4"),  # 非 https
        _story_item(video="/media/a.ogg"),  # 不是视频容器
        _story_item(video="javascript:alert(1)"),
        _story_item(style="flashy"),
        _story_item(year="很久很久以前，在莫干山脚下的某一个下午"),  # 超过 16 字
    ):
        res = client.put("/api/admin/content", json={"values": {"about.story": [bad]}})
        assert res.status_code == 400, (bad, res.text)


def test_story_has_its_own_item_cap(client, clean_db, as_user):
    as_user("boss", role="admin")
    assert content.FIELDS["about.story"].max_items == 40
    many = [_story_item(title=f"第 {i} 条") for i in range(40)]
    assert (
        client.put("/api/admin/content", json={"values": {"about.story": many}}).status_code == 200
    )
    too_many = [*many, _story_item()]
    assert (
        client.put("/api/admin/content", json={"values": {"about.story": too_many}}).status_code
        == 400
    )
    # 其他列表仍是默认上限
    assert content.FIELDS["home.features"].max_items == content.LIST_MAX


def test_story_images_accepts_six_and_rejects_more(client, clean_db, as_user):
    as_user("boss", role="admin")
    six = [f"/media/pic_{i}.jpg" for i in range(6)]
    res = client.put("/api/admin/content", json={"values": {"about.story": [_story_item(images=six)]}})
    assert res.status_code == 200, res.text
    assert client.get("/api/content").json()["values"]["about.story"][0]["images"] == six

    # 空串只是"还没填"，存的时候丢掉，不占名额
    res = client.put(
        "/api/admin/content",
        json={"values": {"about.story": [_story_item(images=["", "/media/pic_0.jpg", ""])]}},
    )
    assert res.status_code == 200, res.text
    saved = client.get("/api/content").json()["values"]["about.story"][0]["images"]
    assert saved == ["/media/pic_0.jpg"]

    for bad in (
        six + ["/media/pic_6.jpg"],  # 超过 6 张
        ["javascript:alert(1)"],  # 不是图片地址
        ["/media/notes.pdf"],  # 后缀不对
        ["http://example.com/a.jpg"],  # 非 https 外链
        "not-a-list",  # 不是数组
    ):
        res = client.put(
            "/api/admin/content", json={"values": {"about.story": [_story_item(images=bad)]}}
        )
        assert res.status_code == 400, (bad, res.text)


def test_legacy_single_image_is_read_as_images(client, clean_db, as_user):
    """升级前只存了单个 image：读出来要折成 images，并且能原样再保存。"""
    legacy = [
        {
            "year": "2024",
            "chapter": "",
            "title": "旧条目",
            "body": "",
            "image": "/media/oldpic.jpg",
            "video": "",
            "caption": "旧图",
            "style": "normal",
        }
    ]
    with get_db() as conn:
        conn.execute(
            "INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?,?,?,?)",
            ("about.story", dump_json(legacy), iso(now_utc()), None),
        )
    item = client.get("/api/content").json()["values"]["about.story"][0]
    assert item["images"] == ["/media/oldpic.jpg"]
    assert "image" not in item

    # 管理台拿到的也是规范化后的结构；原样保存不能因为"未知字段 image"报错
    as_user("boss", role="admin")
    page = next(p for p in client.get("/api/admin/content").json()["pages"] if p["key"] == "about")
    field = next(f for f in page["fields"] if f["key"] == "about.story")
    assert field["value"][0]["images"] == ["/media/oldpic.jpg"]
    res = client.put("/api/admin/content", json={"values": {"about.story": field["value"]}})
    assert res.status_code == 200, res.text


def test_media_upload_accepts_video_and_image_but_not_audio(client, clean_db, as_user):
    as_user("boss", role="admin")
    mp4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64
    res = client.post(
        "/api/admin/content/media", files={"file": ("clip.mp4", io.BytesIO(mp4), "video/mp4")}
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["kind"] == "video" and body["url"].endswith(".mp4")
    story = [_story_item(video=body["url"])]
    assert (
        client.put("/api/admin/content", json={"values": {"about.story": story}}).status_code == 200
    )

    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    res = client.post(
        "/api/admin/content/media", files={"file": ("p.png", io.BytesIO(png), "image/png")}
    )
    assert res.status_code == 201 and res.json()["kind"] == "image"

    res = client.post(
        "/api/admin/content/media",
        files={"file": ("a.ogg", io.BytesIO(b"OggS" + b"\x00" * 32), "audio/ogg")},
    )
    assert res.status_code == 415


def test_media_upload_requires_content_edit(client, clean_db, as_user):
    as_user("mod", role="moderator")
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    res = client.post(
        "/api/admin/content/media", files={"file": ("p.png", io.BytesIO(png), "image/png")}
    )
    assert res.status_code == 403
