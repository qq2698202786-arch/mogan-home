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


def test_moganshan_voxel_v2_assets_and_controls(client, clean_db, as_user):
    as_user("voxel_check")
    catalog = client.get("/api/games").json()["items"]
    assert catalog[0]["id"] == "moganshan-voxel"
    assert catalog[0]["featured"] is True
    assert catalog[0]["category"] == "multiplayer"

    index = client.get("/games/moganshan-voxel/")
    assert index.status_code == 200
    for marker in (
        'id="btn-cam"',
        'id="btn-build"',
        'id="btn-online"',
        'id="roster-panel"',
        'data-time="disco"',
        'id="avatar-bar"',
        'id="hotbar"',
    ):
        assert marker in index.text, marker
    for asset in ("explorer.js", "meta.json", "world.bin.gz", "cover-day.jpg", "cover-disco.jpg", "vendor/three.min.js"):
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
    assert all(i["status"] == "online" for k, i in items.items() if k != "liars-bar")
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


# ── 莫干山地信实验室多人联机 WebSocket（/ws/voxel） ─────────────────────


def test_voxel_ws_rejects_anonymous(client, clean_db):
    import pytest
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws/voxel"):
            pass
    assert exc.value.code == 4401


def test_voxel_ws_multiplayer_sync_disco_and_admin_reset(client, clean_db, make_user):
    from app.security import COOKIE_NAME, create_session

    uid_a = make_user("alice", "pass1234", role="member", display_name="爱丽丝")
    uid_b = make_user("boss", "pass1234", role="admin", display_name="管理员")
    tok_a = create_session(uid_a)
    tok_b = create_session(uid_b)

    with client.websocket_connect("/ws/voxel", headers={"cookie": f"{COOKIE_NAME}={tok_a}"}) as ws_a:
        hello_a = ws_a.receive_json()
        assert hello_a["type"] == "hello"
        assert hello_a["me"]["display_name"] == "爱丽丝"
        assert hello_a["me"]["is_admin"] is False
        assert hello_a["players"] == []
        assert hello_a["disco"] is False

        # /api/games 实时显示 1 人在园区内
        voxel_card = client.get("/api/games", headers={"cookie": f"{COOKIE_NAME}={tok_a}"}).json()["items"][0]
        assert voxel_card["online_count"] == 1
        assert "1 人" in voxel_card["status_label"]

        with client.websocket_connect("/ws/voxel", headers={"cookie": f"{COOKIE_NAME}={tok_b}"}) as ws_b:
            hello_b = ws_b.receive_json()
            assert hello_b["type"] == "hello"
            assert hello_b["me"]["is_admin"] is True
            assert len(hello_b["players"]) == 1
            assert hello_b["players"][0]["name"] == "爱丽丝"

            join_ev = ws_a.receive_json()
            assert join_ev["type"] == "join"
            assert join_ev["player"]["name"] == "管理员"

            # 角色位姿同步
            ws_a.send_json({"type": "state", "x": 320.5, "y": 6.0, "z": 348.2, "yaw": 1.2, "pitch": 0.1, "fly": False, "skin": "geo", "held": 23, "speed": 4.2})
            st_ev = ws_b.receive_json()
            assert st_ev["type"] == "state"
            assert st_ev["player"]["skin"] == "geo"
            assert st_ev["player"]["held"] == 23

            # 协同建造：基岩保护 + 合法方块广播
            ws_a.send_json({"type": "block", "x": 100, "y": 1, "z": 100, "blockId": 0})
            err_ev = ws_a.receive_json()
            assert err_ev["type"] == "error"

            ws_a.send_json({"type": "block", "x": 320, "y": 7, "z": 345, "blockId": 23})
            blk_ev = ws_b.receive_json()
            assert blk_ev == {"type": "block", "x": 320, "y": 7, "z": 345, "blockId": 23, "by": "爱丽丝"}

            # 全园共享迪斯科开关
            ws_a.send_json({"type": "disco", "active": True})
            disco_ev = ws_b.receive_json()
            assert disco_ev == {"type": "disco", "active": True, "by": "爱丽丝"}

            # 普通成员无权重置园区
            ws_a.send_json({"type": "reset"})
            deny_ev = ws_a.receive_json()
            assert deny_ev["type"] == "error"
            assert "管理员" in deny_ev["message"]

            # 管理员可以重置整个园区并广播给所有人
            ws_b.send_json({"type": "reset"})
            assert ws_b.receive_json() == {"type": "reset", "by": "管理员"}
            assert ws_a.receive_json() == {"type": "reset", "by": "管理员"}

        # 管理员离开后，爱丽丝收到 leave 事件
        leave_ev = ws_a.receive_json()
        assert leave_ev["type"] == "leave"

    # 持久化验证：重新建一块并断线重连，新连接能在 hello.edits 里看到
    with client.websocket_connect("/ws/voxel", headers={"cookie": f"{COOKIE_NAME}={tok_a}"}) as ws_a2:
        hello_a2 = ws_a2.receive_json()
        assert hello_a2["edits"] == []
        assert hello_a2["disco"] is True
        ws_a2.send_json({"type": "block", "x": 321, "y": 8, "z": 345, "blockId": 13})
        ws_a2.send_json({"type": "ping"})
        assert ws_a2.receive_json()["type"] == "pong"

    with client.websocket_connect("/ws/voxel", headers={"cookie": f"{COOKIE_NAME}={tok_b}"}) as ws_b2:
        hello_b2 = ws_b2.receive_json()
        assert [321, 8, 345, 13] in hello_b2["edits"]
