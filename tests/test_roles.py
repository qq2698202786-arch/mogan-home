"""超级管理员 / 管理员 的分级。"""

from app.db import get_db, init_db, query_one

MAP_OFF = {"values": {"chat_map": False}}


def _role(uid):
    with get_db() as conn:
        return query_one(conn, "SELECT role FROM users WHERE id = ?", (uid,))["role"]


def test_admin_permissions_exclude_super_only(client, as_user):
    me = as_user("plain", role="admin")
    perms = set(me["permissions"])
    assert {"members.manage", "broadcast.manage", "updates.manage"} <= perms
    assert not perms & {"settings.manage", "channels.manage", "admins.manage"}

    assert client.put("/api/admin/settings", json=MAP_OFF).status_code == 403
    channel = {"key": "wecom", "name": "企业微信", "kind": "im", "config": {}, "enabled": True}
    assert client.post("/api/broadcast/channels", json=channel).status_code == 403
    assert client.delete("/api/broadcast/channels/wecom").status_code == 403


def test_super_has_everything(client, as_user):
    me = as_user("root", role="superadmin")
    assert {"settings.manage", "channels.manage", "admins.manage"} <= set(me["permissions"])
    assert client.put("/api/admin/settings", json=MAP_OFF).status_code == 200


def test_admin_grants_only_lower_roles(client, as_user, make_user):
    as_user("plain", role="admin")
    uid = make_user("newbie")
    assert client.patch(f"/api/admin/members/{uid}", json={"role": "moderator"}).status_code == 200
    for role in ("admin", "superadmin"):
        assert client.patch(f"/api/admin/members/{uid}", json={"role": role}).status_code == 403
    assert _role(uid) == "moderator"

    base = {"username": "made", "display_name": "Made", "password": "password123"}
    assert client.post("/api/admin/members", json={**base, "role": "admin"}).status_code == 403
    assert client.post("/api/admin/members", json={**base, "role": "member"}).status_code == 201


def test_admin_cannot_touch_peers_or_supers(client, as_user, make_user):
    peer = make_user("peer", role="admin")
    boss = make_user("boss", role="superadmin")
    as_user("plain", role="admin")
    for uid in (peer, boss):
        url = f"/api/admin/members/{uid}"
        assert client.patch(url, json={"status": "banned"}).status_code == 403
        assert client.patch(url, json={"display_name": "x"}).status_code == 403
        assert client.post(f"{url}/password").status_code == 403
        assert client.put(f"{url}/geo", json={"lat": 1, "lon": 1}).status_code == 403
        assert client.delete(url).status_code == 403
    assert _role(peer) == "admin" and _role(boss) == "superadmin"


def test_members_list_marks_manageable_rows(client, as_user, make_user):
    make_user("peer", role="admin")
    make_user("mod", role="moderator")
    as_user("plain", role="admin")
    data = client.get("/api/admin/members").json()
    assert data["assignable"] == ["member", "moderator"]
    flags = {m["username"]: m["manageable"] for m in data["items"]}
    assert flags == {"plain": False, "peer": False, "mod": True}


def test_super_appoints_and_removes_admins(client, as_user, make_user):
    as_user("root", role="superadmin")
    uid = make_user("riser")
    assert client.patch(f"/api/admin/members/{uid}", json={"role": "admin"}).status_code == 200
    assert client.patch(f"/api/admin/members/{uid}", json={"role": "superadmin"}).status_code == 200
    # 另有一名超级管理员（自己）在，降级对方是允许的
    assert client.patch(f"/api/admin/members/{uid}", json={"role": "admin"}).status_code == 200
    assert client.delete(f"/api/admin/members/{uid}").status_code == 200


def test_upgrade_promotes_earliest_admin(clean_db, make_user):
    first = make_user("founder", role="admin")
    second = make_user("helper", role="admin")
    init_db()
    assert _role(first) == "superadmin"
    assert _role(second) == "admin"
    init_db()  # 幂等
    assert _role(second) == "admin"
    with get_db() as conn:
        log = query_one(conn, "SELECT actor_name, detail FROM audit_log WHERE action='member.role'")
    assert log["actor_name"] == "系统" and "founder" in log["detail"]
