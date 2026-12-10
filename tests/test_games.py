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
    assert {"cs16", "scribblers", "tosios", "2048", "tetris", "hextris"} <= ids


def test_games_respects_admin_site_switch(client, clean_db, as_user):
    as_user("player2")
    sitecfg.update({"games_enabled": False}, actor_id=None)
    res = client.get("/api/games")
    assert res.status_code == 200
    assert res.json() == {"enabled": False, "items": []}


def test_static_mounted_games_are_served(client, clean_db):
    for slug in ("2048", "tetris", "hextris"):
        res = client.get(f"/games/{slug}/")
        assert res.status_code == 200, slug
        assert "<html" in res.text.lower() or "<!doctype" in res.text.lower()
