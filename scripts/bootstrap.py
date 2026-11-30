#!/usr/bin/env python3
"""容器首次启动的初始化（每次启动都会跑，但只有空库才会动手）。

为什么不直接在 Dockerfile 里跑 seed.py：数据在挂载卷里，镜像构建时卷还不存在；
而且同一个镜像要能用于"全新部署"和"已有数据的升级"两种场景。

规则：
  · 建表 / 补列：每次都做（幂等，升级镜像后老库自动补新列）；
  · 库里已有成员：什么都不做，绝不覆盖任何口令；
  · 空库：
      - 设置了 MOGAN_ADMIN_PASSWORD → 用它创建管理员；
      - 没设置 → 生成随机口令，写入数据卷里的 initial-admin-password（0600），
        并在日志里打印一次。登录后请立即修改，然后删掉这个文件。
  · MOGAN_DEMO_DATA=true 才创建演示成员（lin/zhou/chen，公开口令）——默认关闭。

环境变量：MOGAN_ADMIN_USER（默认 admin）、MOGAN_ADMIN_PASSWORD、MOGAN_DEMO_DATA。
"""

from __future__ import annotations

import os
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import settings
from app.db import get_db, init_db, query_one

PASSWORD_FILE = "initial-admin-password"  # noqa: S105 - 文件名，不是口令


def _truthy(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes", "on"}


def bootstrap(env: dict[str, str] | None = None) -> str:
    """返回本次做了什么：'existing' | 'created' | 'created-generated'。"""
    env = dict(os.environ if env is None else env)
    init_db()
    with get_db() as conn:
        row = query_one(conn, "SELECT COUNT(*) AS n FROM users")
    if row and row["n"]:
        print(f"[bootstrap] 已有 {row['n']} 名成员，跳过初始化")
        return "existing"

    from scripts.seed import seed  # 延迟导入：已有数据时不需要

    admin = env.get("MOGAN_ADMIN_USER") or "admin"
    password = env.get("MOGAN_ADMIN_PASSWORD") or ""
    generated = not password
    if generated:
        password = secrets.token_urlsafe(12)
    if len(password) < 8:
        raise SystemExit("[bootstrap] MOGAN_ADMIN_PASSWORD 至少 8 位")

    seed(admin, password, _truthy(env.get("MOGAN_DEMO_DATA")), False)

    if not generated:
        print(f"[bootstrap] 已创建管理员 {admin}（口令来自 MOGAN_ADMIN_PASSWORD）")
        return "created"

    path = settings.data_dir / PASSWORD_FILE
    path.write_text(password + "\n", encoding="utf-8")
    path.chmod(0o600)
    bar = "=" * 64
    print(
        f"\n{bar}\n  莫干地球之家 · 首次启动\n"
        f"  管理员：{admin}\n  初始口令：{password}\n"
        f"  （同时保存在数据卷 {path}，登录并修改口令后请删除该文件）\n{bar}\n",
        flush=True,
    )
    return "created-generated"


if __name__ == "__main__":
    bootstrap()
