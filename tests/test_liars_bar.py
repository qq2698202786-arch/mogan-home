"""骗子酒馆 · Liar's Bar 后端权威引擎、防作弊投影、Mogan Home 多人联机与静态挂载测试。"""

from __future__ import annotations

from app.config import settings
from app.services.liars_bar import (
    DECK_SIZE,
    apply_command,
    choose_ai_action,
    create_game,
    project_state_for_viewer,
    rotate_events_for_viewer,
)


def test_liars_bar_engine_and_anticheat_projection():
    state = create_game(["林澈", "陈墨", "鸦先生", "屠夫·大壮"], seed=42, bot_seats={2, 3})
    assert state["round"] == 1
    assert state["phase"] == "turn"
    assert state["targetRank"] in ("Q", "K", "A")
    # 牌张守恒：4 人 × 5 张 = 20
    assert sum(len(p["hand"]) for p in state["players"]) + len(state["deck"]) + len(state["discard"]) == DECK_SIZE

    # 座位 0 出 1 张牌
    first_card = state["players"][0]["hand"][0]["id"]
    s1, ev1, err1 = apply_command(state, {"t": "PLAY", "seat": 0, "cardIds": [first_card]})
    assert err1 is None
    assert s1["turnSeat"] == 1
    assert ev1[0]["t"] == "PLAYED" and ev1[0]["seat"] == 0

    # 防作弊旋转投影：座位 1 视角，自己在 0 号位，座位 0（旋转后为 3 号位）手牌与 pendingPlay 均不可见
    view1 = project_state_for_viewer(s1, viewer_seat=1)
    assert view1["rng"] == 0
    assert view1["turnSeat"] == 0  # 轮到自己
    assert view1["players"][0]["name"] == "陈墨"
    assert view1["players"][0]["hand"] == s1["players"][1]["hand"]
    # 其他座位手牌被替换为等长占位符，不暴露真实 ID
    real_seat0_ids = {c["id"] for c in s1["players"][0]["hand"]}
    shown_seat0_ids = {c["id"] for c in view1["players"][3]["hand"]}
    assert len(shown_seat0_ids) == len(real_seat0_ids)
    assert shown_seat0_ids.isdisjoint(real_seat0_ids)
    assert view1["pendingPlay"]["seat"] == 3
    assert view1["pendingPlay"]["cards"][0]["id"].startswith("__h_")

    # 事件也同步旋转
    rot_ev = rotate_events_for_viewer(ev1, viewer_seat=1, n=4)
    assert rot_ev[0]["seat"] == 3

    # 座位 1 发起质疑 → 翻牌 + 扣扳机 + round_end
    s2, ev2, err2 = apply_command(s1, {"t": "CHALLENGE", "seat": 1})
    assert err2 is None
    assert s2["phase"] in ("round_end", "game_end")
    assert s2["lastReveal"] is not None
    assert any(e["t"] == "REVEALED" for e in ev2)
    assert any(e["t"] == "SHOT" for e in ev2)

    # AI 能正常为机器人座位生成合法命令
    if s2["phase"] == "round_end":
        s3, _, err3 = apply_command(s2, {"t": "NEXT_ROUND"})
        assert err3 is None and s3["round"] == 2
        turn = s3["turnSeat"]
        ai_cmd = choose_ai_action(s3, turn, "raven")
        _, _, ai_err = apply_command(s3, ai_cmd)
        assert ai_err is None


def test_liars_bar_multiplayer_ws_with_mogan_home_ids(client, clean_db, make_user):
    make_user("alice", password="password123", role="member", display_name="林澈")
    make_user("bob", password="password123", role="member", display_name="陈墨")

    tok_a = client.post("/api/auth/token", json={"username": "alice", "password": "password123"}).json()["token"]
    tok_b = client.post("/api/auth/token", json={"username": "bob", "password": "password123"}).json()["token"]
    client.cookies.clear()

    # 未登录不能建房或看房间列表
    assert client.get("/api/liars-bar/rooms").status_code == 401
    assert client.post("/api/liars-bar/rooms", json={"max_players": 4}).status_code == 401

    # 林澈建 3 人房（自己选 fox）
    created = client.post(
        "/api/liars-bar/rooms",
        headers={"Authorization": f"Bearer {tok_a}"},
        json={"max_players": 3, "character_id": "fox"},
    )
    assert created.status_code == 201, created.text
    room_id = created.json()["room"]["roomId"]

    with (
        client.websocket_connect(f"/ws/liars-bar/{room_id}?token={tok_a}") as ws_a,
        client.websocket_connect(f"/ws/liars-bar/{room_id}?token={tok_b}&char=raven") as ws_b,
    ):
        # 各自收到大厅状态
        m_a1 = ws_a.receive_json()
        assert m_a1["t"] == "LOBBY"
        # bob 加入后双方收到包含两人的广播
        m_a2 = ws_a.receive_json()
        m_b1 = ws_b.receive_json()
        assert len(m_a2["room"]["members"]) == 2
        assert len(m_b1["room"]["members"]) == 2

        # 房间列表可见
        rooms = client.get("/api/liars-bar/rooms", headers={"Authorization": f"Bearer {tok_a}"}).json()["rooms"]
        assert any(r["roomId"] == room_id and r["humanCount"] == 2 for r in rooms)

        # 房主开桌（2 真人 + 1 AI 机器人）
        ws_a.send_json({"t": "START_GAME"})
        st_a = ws_a.receive_json()
        st_b = ws_b.receive_json()
        assert st_a["t"] == "STATE" and st_b["t"] == "STATE"
        assert st_a["game"]["players"][0]["name"] == "林澈"
        assert st_b["game"]["players"][0]["name"] == "陈墨"
        assert st_a["game"]["players"][1]["name"] == "陈墨"
        assert st_b["game"]["players"][2]["name"] == "林澈"
        assert len(st_a["game"]["players"]) == 3
        assert st_a["game"]["players"][2]["isBot"] is True

        # 座位 0（林澈）出 1 张牌，陈墨收到旋转后的 PLAYED 事件且轮到自己
        card_id = st_a["game"]["players"][0]["hand"][0]["id"]
        ws_a.send_json({"t": "PLAY", "cardIds": [card_id]})
        st_a2 = ws_a.receive_json()
        st_b2 = ws_b.receive_json()
        assert st_a2["isUpdate"] is True and st_b2["isUpdate"] is True
        assert st_b2["game"]["turnSeat"] == 0
        assert st_b2["events"][0]["t"] == "PLAYED" and st_b2["events"][0]["seat"] == 2

        # 陈墨质疑林澈
        ws_b.send_json({"t": "CHALLENGE"})
        st_a3 = ws_a.receive_json()
        st_b3 = ws_b.receive_json()
        assert st_a3["game"]["phase"] in ("round_end", "game_end")
        assert st_b3["game"]["lastReveal"] is not None
        assert any(e["t"] == "SHOT" for e in st_b3["events"])


def test_liars_bar_static_mount_and_games_catalog(client, clean_db, as_user):
    as_user("member1", role="member")
    liars_dir = settings.data_dir / "games" / "liars-bar"
    liars_dir.mkdir(parents=True, exist_ok=True)
    idx = liars_dir / "index.html"
    existed = idx.exists()
    old_bytes = idx.read_bytes() if existed else None
    try:
        idx.write_text("<!doctype html><title>Liars Bar</title>", encoding="utf-8")
        r = client.get("/games/liars-bar/")
        assert r.status_code == 200 and "Liars Bar" in r.text
        # 路径穿越必须拒绝（URL 编码避免 httpx 客户端提前归一化）
        assert client.get("/games/liars-bar/%2e%2e/%2e%2e/secret.key").status_code == 404

        games = client.get("/api/games").json()["items"]
        lb = next(g for g in games if g["id"] == "liars-bar")
        assert lb["status"] == "online"
        assert lb["url"] == "/games/liars-bar/"
    finally:
        if existed and old_bytes is not None:
            idx.write_bytes(old_bytes)
        elif idx.exists():
            idx.unlink()
