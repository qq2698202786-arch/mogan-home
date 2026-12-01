"""Docker 部署：首次启动初始化、SSH 展示地址、镜像构建清单。

镜像本身在 CI 里构建；这里验证不需要 Docker 也能出错的部分——
尤其是 bootstrap 绝不能在已有数据时覆盖口令。
"""

from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path

from app.config import settings
from app.db import get_db, query_one
from app.security import verify_password
from scripts.bootstrap import PASSWORD_FILE, bootstrap

ROOT = Path(__file__).resolve().parent.parent


def _admin_hash():
    with get_db() as conn:
        return query_one(conn, "SELECT password_hash FROM users WHERE username='admin'")


def test_bootstrap_uses_given_password_and_skips_demo(clean_db):
    assert bootstrap({"MOGAN_ADMIN_PASSWORD": "given-pass-123"}) == "created"
    assert verify_password("given-pass-123", _admin_hash()["password_hash"])
    with get_db() as conn:
        assert query_one(conn, "SELECT COUNT(*) AS n FROM users")["n"] == 1


def test_bootstrap_never_touches_existing_data(clean_db):
    bootstrap({"MOGAN_ADMIN_PASSWORD": "first-pass-123"})
    before = _admin_hash()["password_hash"]
    assert bootstrap({"MOGAN_ADMIN_PASSWORD": "second-pass-456"}) == "existing"
    assert _admin_hash()["password_hash"] == before


def test_bootstrap_generates_password_file(clean_db, capsys):
    path = settings.data_dir / PASSWORD_FILE
    path.unlink(missing_ok=True)
    assert bootstrap({}) == "created-generated"
    password = path.read_text(encoding="utf-8").strip()
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    assert verify_password(password, _admin_hash()["password_hash"])
    assert password in capsys.readouterr().out
    path.unlink()


def test_bootstrap_demo_flag(clean_db):
    bootstrap({"MOGAN_ADMIN_PASSWORD": "given-pass-123", "MOGAN_DEMO_DATA": "true"})
    with get_db() as conn:
        assert query_one(conn, "SELECT COUNT(*) AS n FROM users")["n"] == 4


def test_ssh_display_never_shows_wildcard():
    s = replace(settings, ssh_host="0.0.0.0", public_url="https://home.example.org")  # noqa: S104
    assert s.ssh_display() == ("home.example.org", 2222)
    s = replace(s, ssh_public_host="ssh.example.org", ssh_public_port=22022)
    assert s.ssh_display() == ("ssh.example.org", 22022)
    s = replace(settings, ssh_host="100.83.183.86", ssh_public_host="", ssh_public_port=0)
    assert s.ssh_display()[0] == "100.83.183.86"


def test_dockerfile_copies_existing_paths():
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    for src in re.findall(r"^COPY\s+(\S+)\s+\S+$", dockerfile, flags=re.M):
        assert (ROOT / src).exists(), f"Dockerfile 引用了不存在的 {src}"
    ignored = (ROOT / ".dockerignore").read_text(encoding="utf-8").split()
    for needed in ("app", "scripts", "deploy", "requirements.txt"):
        assert needed not in ignored, f".dockerignore 排除了镜像需要的 {needed}"


def test_compose_env_names_exist_in_config():
    """compose 里传的 MOGAN_* 变量必须是应用真正读取的，拼错会被静默忽略。"""
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    passed = set(re.findall(r"^\s+(MOGAN_[A-Z_]+):", compose, flags=re.M))
    known = set(
        re.findall(r"MOGAN_[A-Z_]+", (ROOT / "app" / "config.py").read_text(encoding="utf-8"))
    )
    known |= set(
        re.findall(
            r"MOGAN_[A-Z_]+", (ROOT / "scripts" / "bootstrap.py").read_text(encoding="utf-8")
        )
    )
    assert passed and passed <= known, f"未被读取的变量：{passed - known}"


def test_mirror_build_args_are_wired():
    """被墙网络的唯一出路是构建参数；Dockerfile 默认值与 compose 传参必须一致。"""
    dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert "ARG PYTHON_IMAGE=python:3.12-slim" in dockerfile
    assert "FROM ${PYTHON_IMAGE}" in dockerfile
    assert '${PIP_MIRROR:+--index-url "$PIP_MIRROR"}' in dockerfile
    assert "PYTHON_IMAGE: ${PYTHON_IMAGE:-python:3.12-slim}" in compose
    assert "PIP_MIRROR: ${PIP_MIRROR:-}" in compose


def test_demo_wall_posts_belong_to_demo_members(clean_db):
    """回归：署名为演示成员的示例留言曾被存成同名访客，界面上出现两个"林"。"""
    bootstrap({"MOGAN_ADMIN_PASSWORD": "given-pass-123", "MOGAN_DEMO_DATA": "true"})
    with get_db() as conn:
        clash = query_one(
            conn,
            """SELECT COUNT(*) AS n FROM wall_posts w
               JOIN users u ON u.display_name = w.guest_name""",
        )
    assert clash["n"] == 0
