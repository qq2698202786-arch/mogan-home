"""SQLite 访问层。

为什么不用 ORM：本系统表结构稳定、查询简单，ORM 带来的抽象成本大于收益，
而直接 SQL 让"维护便捷"这件事真正成立——运维打开 sqlite3 就能看懂数据。
若将来需要换库，只需替换本文件里的 4 个函数与 schema.sql。

并发：每请求一条连接（WAL 模式），不做连接池。SQLite 的写锁是全库级，
但本站写操作稀疏（发帖/留言），不需要更复杂的方案。
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .config import settings

SCHEMA_FILE = Path(__file__).resolve().parent / "schema.sql"


def _connect(path: Path | str | None = None) -> sqlite3.Connection:
    target = str(path or settings.db_path)
    conn = sqlite3.connect(target, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


@contextmanager
def get_db(path: Path | str | None = None) -> Iterator[sqlite3.Connection]:
    """事务性连接：正常退出提交，异常回滚。"""
    conn = _connect(path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


#: 给已有数据库补列。`CREATE TABLE IF NOT EXISTS` 对已存在的表什么都不做，
#: 所以 schema.sql 里新增的列必须在这里登记一次，老库启动时才会自动补上。
#: 只允许"加列 + 默认值"这种向后兼容的变更；改类型、删列请写一次性脚本。
ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("users", "status", "TEXT NOT NULL DEFAULT 'active'"),
    ("users", "avatar_file", "TEXT"),
    ("users", "last_ip", "TEXT"),
    ("users", "geo_lat", "REAL"),
    ("users", "geo_lon", "REAL"),
    ("users", "geo_city", "TEXT"),
    ("users", "geo_country", "TEXT"),
    ("users", "geo_source", "TEXT"),
    ("users", "geo_at", "TEXT"),
]


def _migrate(conn: sqlite3.Connection) -> None:
    for table, column, ddl in ADDED_COLUMNS:
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        if existing and column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def init_db(path: Path | str | None = None) -> None:
    """建表并补列（幂等）。schema.sql 全部使用 IF NOT EXISTS。

    顺序很重要：先给老表补列，再跑 schema——否则 schema 里引用新列的
    索引会在老库上报 "no such column"。
    """
    sql = SCHEMA_FILE.read_text(encoding="utf-8")
    with get_db(path) as conn:
        _migrate(conn)
        conn.executescript(sql)
        _ensure_superadmin(conn)


def _ensure_superadmin(conn: sqlite3.Connection) -> None:
    """v1.2 起管理员分为"超级管理员"与"管理员"。老库里没有超级管理员时，
    把最早创建的一名未停用管理员升为超级管理员，其余管理员保持为普通管理员，
    以免升级后无人能修改站点设置、任免管理员。幂等：已有超级管理员就什么都不做。"""
    if conn.execute("SELECT 1 FROM users WHERE role = 'superadmin' LIMIT 1").fetchone():
        return
    row = conn.execute(
        """SELECT id, username FROM users WHERE role = 'admin' AND status <> 'banned'
           ORDER BY created_at, id LIMIT 1"""
    ).fetchone()
    if row is None:
        return
    from datetime import UTC, datetime

    conn.execute("UPDATE users SET role = 'superadmin' WHERE id = ?", (row["id"],))
    conn.execute(
        """INSERT INTO audit_log (actor_id, actor_name, action, target, detail, created_at)
           VALUES (NULL, '系统', 'member.role', ?, ?, ?)""",
        (
            f"user:{row['id']}",
            f"{row['username']}：admin → superadmin（升级时自动指定）",
            datetime.now(UTC).replace(microsecond=0).isoformat(),
        ),
    )


# ── 查询辅助 ─────────────────────────────────────────────────────────────


def query_all(
    conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] | dict[str, Any] = ()
) -> list[dict[str, Any]]:
    return [dict(row) for row in conn.execute(sql, params).fetchall()]


def query_one(
    conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] | dict[str, Any] = ()
) -> dict[str, Any] | None:
    row = conn.execute(sql, params).fetchone()
    return dict(row) if row else None


def insert(
    conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] | dict[str, Any] = ()
) -> int:
    return int(conn.execute(sql, params).lastrowid or 0)


def execute(
    conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] | dict[str, Any] = ()
) -> int:
    return conn.execute(sql, params).rowcount


# ── JSON 文本字段 ────────────────────────────────────────────────────────


def load_json(value: Any, default: Any) -> Any:
    """把库里存成 TEXT 的 JSON 读回来。

    数据可能是历史遗留的非法 JSON（例如手工改过库），此时返回 default
    而不是抛异常——列表页不应因为一条坏记录而整体 500。
    """
    if value is None or value == "":
        return default
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def dump_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
