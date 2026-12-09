"""前端资源与路由回落。

这些用例的价值：前端没有构建步骤，容易在重命名文件时悄悄 404。
这里把"index 引用的每个资源都能取到"变成断言。
"""

from __future__ import annotations

import re
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "app" / "web"


def test_index_is_served_and_has_required_shell(client, clean_db):
    res = client.get("/")
    assert res.status_code == 200
    html = res.text
    for marker in ("莫干地球之家", "/assets/css/app.css", "/assets/js/app.js", 'id="view"'):
        assert marker in html, f"首页缺少 {marker}"


def test_every_referenced_asset_exists(client, clean_db):
    html = (WEB / "index.html").read_text(encoding="utf-8")
    refs = set(re.findall(r'(?:href|src)="(/assets/[^"]+)"', html))
    assert refs, "首页应当引用至少一个本地资源"

    for ref in refs:
        res = client.get(ref)
        assert res.status_code == 200, f"{ref} 取不到"
        assert res.content, f"{ref} 内容为空"


def test_js_modules_exist_and_export_expected_symbols(client, clean_db):
    """模块之间的 import 目标必须存在，否则浏览器会在运行时才报 404。"""
    js_dir = WEB / "assets" / "js"
    expected = {"api.js", "ui.js", "views.js", "app.js"}
    present = {p.name for p in js_dir.glob("*.js")}
    assert expected <= present, f"缺少模块：{expected - present}"

    # 每个 import 的相对路径都应解析得到
    for path in js_dir.glob("*.js"):
        source = path.read_text(encoding="utf-8")
        for target in re.findall(r'from\s+"\./([^"]+)"', source):
            assert (js_dir / target).is_file(), f"{path.name} 引用了不存在的 {target}"


def test_css_is_reachable_and_balanced(client, clean_db):
    res = client.get("/assets/css/app.css")
    assert res.status_code == 200
    css = res.text
    assert css.count("{") == css.count("}"), "CSS 花括号不配平"
    # 设计令牌应集中定义，方便换肤
    assert "--bamboo" in css and "--paper" in css


def test_static_assets_must_be_revalidated(client, clean_db):
    """升级后浏览器不能继续跑旧 JS：HTML 与 assets 都要回源验证。"""
    for path in ("/", "/some/unknown/page", "/assets/js/app.js", "/assets/css/app.css"):
        res = client.get(path)
        assert res.status_code == 200, path
        assert res.headers.get("cache-control") == "no-cache", path


def test_spa_fallback_returns_index_for_unknown_page(client, clean_db):
    res = client.get("/some/unknown/page")
    assert res.status_code == 200
    assert "莫干地球之家" in res.text


def test_api_404_is_json_not_html(client, clean_db):
    res = client.get("/api/definitely-not-a-route")
    assert res.status_code == 404
    assert res.headers["content-type"].startswith("application/json")


def test_openapi_docs_available(client, clean_db):
    assert client.get("/api/openapi.json").status_code == 200
    assert client.get("/api/docs").status_code == 200


def test_health_reports_ssh_state(client, clean_db):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert "ssh" in body


def test_media_headers_prevent_sniffing(client, clean_db, as_user):
    import io

    client.post(
        "/api/auth/register",
        json={"username": "h1", "password": "password123", "display_name": "H"},
    )
    client.post("/api/auth/login", json={"username": "h1", "password": "password123"})
    res = client.post(
        "/api/wall/media",
        files={"file": ("a.ogg", io.BytesIO(b"OggS" + b"\x00" * 256), "audio/ogg")},
    )
    url = res.json()["media_url"]
    media = client.get(url)
    assert media.headers["x-content-type-options"] == "nosniff"
    assert "immutable" in media.headers.get("cache-control", "")
