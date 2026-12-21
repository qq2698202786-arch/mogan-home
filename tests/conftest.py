"""测试夹具。

关键点：在导入 app 之前设置环境变量，因为 config.settings 是模块级单例。
用临时数据目录与独立端口，避免污染开发数据、也避免 SSH 端口冲突。
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

_TMP = tempfile.mkdtemp(prefix="mogan-test-")
# 必须强制覆盖而不是 setdefault：如果开发者先 source 了包含 MOGAN_DATA_DIR
# 的环境脚本，setdefault 会让测试直接跑在开发库上并清空它（本项目真实踩过）。
os.environ["MOGAN_DATA_DIR"] = _TMP
os.environ.setdefault("MOGAN_SSH_ENABLED", "false")  # 测试不启动真实 SSH 服务
os.environ.setdefault("MOGAN_WALL_REVIEW", "true")
# 测试里不需要 24 万次迭代；生产默认不变（下调仅为了测试速度）
os.environ.setdefault("MOGAN_PBKDF2_ROUNDS", "1000")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from app.db import get_db, init_db  # noqa: E402
from app.main import create_app  # noqa: E402
from app.security import hash_password, iso, now_utc  # noqa: E402


@pytest.fixture()
def client():
    from fastapi.testclient import TestClient

    init_db()
    app = create_app()
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def clean_db():
    """每个用例前清空业务表，保证用例之间互不影响。"""
    init_db()
    from app.services import voxel as voxel_service

    voxel_service.hub.reset_runtime_for_tests()
    with get_db() as conn:
        for table in (
            "gallery_items",
            "gallery_sections",
            "post_likes",
            "post_replies",
            "post_media",
            "posts",
            "voxel_edits",
            "mentions",
            "audit_log",
            "site_settings",
            "site_content",
            "geo_cache",
            "wall_likes",
            "wall_posts",
            "forum_replies",
            "forum_threads",
            "forum_categories",
            "updates",
            "chat_messages",
            "broadcast_deliveries",
            "broadcast_messages",
            "broadcast_subscriptions",
            "broadcast_channels",
            "sessions",
            "users",
        ):
            conn.execute(f"DELETE FROM {table}")  # noqa: S608 - 表名来自固定常量
    yield


@pytest.fixture()
def make_user(clean_db):
    def _make(username="tester", password="password123", role="member", display_name=None):
        with get_db() as conn:
            cur = conn.execute(
                """INSERT INTO users
                   (username, display_name, password_hash, role, avatar_hue, created_at)
                   VALUES (?,?,?,?,?,?)""",
                (
                    username,
                    display_name or username.title(),
                    hash_password(password),
                    role,
                    200,
                    iso(now_utc()),
                ),
            )
            return int(cur.lastrowid)

    return _make


@pytest.fixture()
def as_user(client, make_user):
    """登录并返回带 cookie 的 client。"""

    def _login(username="tester", password="password123", role="member", display_name=None):
        make_user(username=username, password=password, role=role, display_name=display_name)
        res = client.post("/api/auth/login", json={"username": username, "password": password})
        assert res.status_code == 200, res.text
        return res.json()

    return _login
