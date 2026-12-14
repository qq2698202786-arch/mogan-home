"""娱乐中心（#/games）接口与静态游戏挂载测试。"""

from __future__ import annotations

from app.services import sitecfg


def test_games_requires_login(client, clean_db):
    res = client.get("/api/games")
    assert res.status_code == 401


def test_games_returns_mounted_catalog_when_logged_in(client, clean_db, as_user):
    as_user("player1")
    res = client.get("/api/games")
    assert res.status_code == 200
    data = res.json()
    assert data["enabled"] is True
    ids = {item["id"] for item in data["items"]}
    assert {"mahjong", "doudizhu", "guandan", "cs16", "scribblers", "tosios", "moganshan-voxel", "2048", "tetris", "hextris"} <= ids


def test_games_respects_admin_site_switch(client, clean_db, as_user):
    as_user("player2")
    sitecfg.update({"games_enabled": False}, actor_id=None)
    res = client.get("/api/games")
    assert res.status_code == 200
    assert res.json() == {"enabled": False, "items": []}


def test_static_mounted_games_are_served(client, clean_db):
    for slug in ("moganshan-voxel", "2048", "tetris", "hextris"):
        res = client.get(f"/games/{slug}/")
        assert res.status_code == 200, slug
        assert "<html" in res.text.lower() or "<!doctype" in res.text.lower()


def test_moganshan_voxel_v2_assets_and_controls(client, clean_db):
    index = client.get("/games/moganshan-voxel/")
    assert index.status_code == 200
    for marker in ('id="btn-cam"', 'id="btn-build"', 'data-time="disco"', 'id="avatar-bar"', 'id="hotbar"'):
        assert marker in index.text, marker
    for asset in ("explorer.js", "meta.json", "world.bin.gz", "vendor/three.min.js"):
        res = client.get(f"/games/moganshan-voxel/{asset}")
        assert res.status_code == 200, asset
        assert len(res.content) > 0, asset


# ── 反代 forward_auth 校验门 /api/games/gate ─────────────────────────────


def test_gate_rejects_anonymous(client, clean_db):
    assert client.get("/api/games/gate").status_code == 401


def test_gate_allows_logged_in_member(client, clean_db, as_user):
    as_user("gamer1")
    res = client.get("/api/games/gate")
    assert res.status_code == 204
    assert res.content == b""


def test_gate_closed_when_games_disabled(client, clean_db, as_user):
    as_user("gamer2")
    sitecfg.update({"games_enabled": False}, actor_id=None)
    assert client.get("/api/games/gate").status_code == 403


def test_gate_rejects_banned_member(client, clean_db, as_user):
    from app.db import get_db

    as_user("gamer3")
    with get_db() as conn:
        conn.execute("UPDATE users SET status = 'banned' WHERE username = 'gamer3'")
    assert client.get("/api/games/gate").status_code == 401


# ── 在线探测：经反代暴露时直连本机服务端口 ───────────────────────────────


def _patch_settings(monkeypatch, **changes):
    import dataclasses

    from app.routers import games as games_router

    monkeypatch.setattr(games_router, "settings", dataclasses.replace(games_router.settings, **changes))


def _probes(monkeypatch):
    from app.routers import games as games_router

    seen = []

    async def fake_alive(host, port, timeout=0.25):
        seen.append((host, port))
        return True

    monkeypatch.setattr(games_router, "_tcp_alive", fake_alive)
    return seen


def test_proxied_game_urls_probe_local_service_ports(client, clean_db, as_user, monkeypatch):
    _patch_settings(
        monkeypatch,
        games_probe_host="127.0.0.1",
        game_scribblers_url="/arcade/scribblers/",
        game_tosios_url="https://192.168.100.138:8443/",
        game_cs16_url="http://192.168.100.138:27016/",
        game_tabletop_url="/arcade/tabletop/",
    )
    seen = _probes(monkeypatch)
    as_user("gamer4")
    items = {i["id"]: i for i in client.get("/api/games").json()["items"]}
    assert items["scribblers"]["url"] == "/arcade/scribblers/"
    assert items["tosios"]["url"] == "https://192.168.100.138:8443/"
    assert items["cs16"]["url"] == "http://192.168.100.138:27016/"
    assert items["mahjong"]["url"] == "/arcade/tabletop/?game=sichuan"
    assert items["doudizhu"]["url"] == "/arcade/tabletop/?game=doudizhu"
    assert items["guandan"]["url"] == "/arcade/tabletop/?game=guandan"
    assert all(i["status"] == "online" for i in items.values())
    # 麻将、斗地主与掼蛋是同一个服务，只探测一次
    assert sorted(seen) == [("127.0.0.1", 8091), ("127.0.0.1", 8092), ("127.0.0.1", 8093), ("127.0.0.1", 27016)]


def test_tabletop_games_are_embeddable_multiplayer_and_offline_without_service(
    client, clean_db, as_user, monkeypatch
):
    from app.routers import games as games_router

    async def down(host, port, timeout=0.25):
        return False

    monkeypatch.setattr(games_router, "_tcp_alive", down)
    as_user("gamer6")
    items = {i["id"]: i for i in client.get("/api/games").json()["items"]}
    for gid in ("mahjong", "doudizhu", "guandan"):
        assert items[gid]["category"] == "multiplayer"
        assert items[gid]["embeddable"] is True
        assert items[gid]["status"] == "offline"


def test_probe_defaults_to_url_host_when_probe_host_unset(client, clean_db, as_user, monkeypatch):
    _patch_settings(monkeypatch, games_probe_host="", game_tosios_url="http://10.1.2.3:9000/")
    seen = _probes(monkeypatch)
    as_user("gamer5")
    client.get("/api/games")
    assert ("10.1.2.3", 9000) in seen
    assert ("testserver", 8091) in seen


# ── 静态单人游戏：不加载外部资源、界面为中文 ─────────────────────────────


def _static_game_files(slug):
    from app.config import settings

    root = settings.web_dir / "games" / slug
    return root, [p for p in root.rglob("*") if p.suffix in {".html", ".js"} and "vendor" not in p.parts]


def test_static_games_do_not_load_or_report_to_outside_hosts():
    """游戏与门户同源：外部脚本等于能以登录成员身份操作门户，也会把使用情况发给第三方。"""
    import re

    loads = re.compile(
        r"""<(?:script|img|iframe)\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?//"""
        r"""|<link\b[^>]*\bhref\s*=\s*["']?(?:https?:)?//"""
        r"""|\.src\s*=\s*["'](?:https?:)?//"""
        r"""|\$\.(?:get|post|ajax|getJSON|getScript)\(\s*["'](?:https?:)?//"""
        r"""|google-analytics|googlesyndication""",
        re.I,
    )
    for slug in ("moganshan-voxel", "2048", "tetris", "hextris"):
        for path in _static_game_files(slug)[1]:
            found = loads.findall(path.read_text("utf-8"))
            assert not found, f"{path.name}: {found}"


def test_static_games_are_in_chinese():
    import re

    english = {
        "moganshan-voxel": ["New Game", "Game Over"],
        "2048": ["New Game", "Try again", "Keep going", "How to play", "You win", "Game over!"],
        "tetris": ["Press Space", "<p>score", "<p>rows"],
        "hextris": ["HIGH SCORE", "GAME OVER", "Game Paused", "HOW TO PLAY", "arrow keys", "'Play!'", "SHARE MY"],
    }
    for slug, phrases in english.items():
        root, files = _static_game_files(slug)
        index = (root / "index.html").read_text("utf-8")
        assert 'lang="zh-CN"' in index and 'charset="utf-8"' in index, slug
        # 去掉 // 行注释（保留 https://），只检查玩家能看到的文字
        text = re.sub(r"(?<!:)//.*", "", "\n".join(p.read_text("utf-8") for p in files))
        assert [p for p in phrases if p in text] == [], slug
