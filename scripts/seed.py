# ruff: noqa: E501
# 说明：本文件是演示数据，长句是刻意的中文文案——按 100 列硬折行反而难读。
#!/usr/bin/env python3
"""初始化演示数据。

用途：让门户第一次打开就不是空壳——有管理员、有分类、有几条动态与留言。
生产部署时**不要**直接跑这个脚本（口令是公开的），请用 `--no-demo-users`
只初始化分类与通道。

用法：
    python scripts/seed.py                    # 完整演示数据
    python scripts/seed.py --admin admin --password '强口令'
    python scripts/seed.py --categories-only
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.db import dump_json, get_db, init_db, insert, query_all, query_one
from app.security import hash_password, iso, now_utc

CATEGORIES = [
    ("architecture", "架构与协议", "GeoMCP 协议、GeoCard 契约、联邦与下推设计", 1),
    ("engineering", "工程实践", "SDK、部署、性能、踩坑记录", 2),
    ("data", "数据与算法", "数据接入、模型、精度与可复现性", 3),
    ("random", "随便聊聊", "生活、读书、山里的天气", 4),
]

CHANNELS = [
    ("inapp", "站内通知", "inapp", {}, 1),
    ("webhook", "企业微信 / 钉钉 / 飞书", "im", {"format": "generic"}, 0),
    ("sms", "短信", "sms", {"method": "POST"}, 0),
]

UPDATES = [
    {
        "slug": "2026-11-geomcp-1-1-1",
        "version": "v1.1.1",
        "title": "GeoMCP 1.1.1：三语言 SDK 与符合性认证的基础",
        "summary": "Python / TypeScript / Rust 三套 SDK 对齐同一份 GeoCard 契约，13 个一致性向量成为可验证的公开承诺。",
        "tags": ["SDK", "GeoMCP", "认证"],
        "body": """本次发布把"契约"从文档变成了可执行的东西。

## 三语言对齐
Python、TypeScript、Rust 三套 SDK 都校验同一份 `schemas/geocard.schema.json`。
TS 内置逐字节副本并由测试断言一致；Rust 用 `include_str!` 在编译期嵌入。

## 符合性向量
`contracts/conformance/vectors.json` 的 13 个向量 + `mocks/` 的标准响应，
现在同时被三套 SDK 的测试复用。任何一方偏离契约，CI 立刻失败。

## 错误码分段
负数留给 JSON-RPC 保留段，2xxx 留给应用层。测试断言两段不相交——
混淆会让客户端无法区分"协议层失败"与"业务拒绝"。""",
    },
    {
        "slug": "2026-10-oge-node",
        "version": "v1.1.0",
        "title": "OGE 作为 GeoNode 接入：能力可发现、执行可回调",
        "summary": "数据、算子、算力全部映射为 GeoCard；节点只广播描述，计算仍发生在 OGE。",
        "tags": ["OGE", "接入", "联邦"],
        "body": """把 OGE 接进生态，关键是**内核一行都不用改**。

## 为什么能不改内核
GeoCard 的 `type` 是已发布的 7 值枚举，OGE 的数据、算子、算力恰好落进
`data` / `skill` / `compute`——不需要扩枚举。

## 实测修正的三处
1. 业务成功码是 `20000`，而 `200` 与 `0` 恰恰是失败码；
2. 影像是四角经纬度，不是 `bbox`；
3. `process/info` 需要 `tk`，不是匿名端点。

这三条只有真的打一次线上接口才会发现。""",
    },
    {
        "slug": "2026-09-federation-pushdown",
        "version": "v1.0.8",
        "title": "下推执行与健康感知路由",
        "summary": "请求去数据属主那里执行，注册中心只描述；节点不可达时明确降级而不是静默消失。",
        "tags": ["联邦", "下推"],
        "body": """数据不动，请求travel。

## 一个刻意的选择
节点不健康时，我们**不把它从搜索结果里抹掉**，而是标记 `stale` 并附带
观测时间。隐藏的失败比可见的失败危险得多——调用方会以为"没有这个数据"，
而不是"这个节点挂了"。""",
    },
]

WALL = [
    ("从莫干山的第一行代码算起，这个项目已经三年了。愿它长成一棵能遮阴的树。", "感慨", "林"),
    ("第一次用 ssh 进聊天室的时候愣了一下——原来终端也可以有人情味。", "分享", "周"),
    ("希望明年这个时候，全球南方的节点能连成一片。", "加油", None),
    ("提个建议：论坛能不能支持贴长日志？现在的代码块看长了有点累。", "提问", "陈"),
]


def seed(admin: str, password: str, demo_users: bool, categories_only: bool) -> None:
    init_db()
    now = iso(now_utc())

    with get_db() as conn:
        # 分类
        for slug, name, desc, sort in CATEGORIES:
            if not query_one(conn, "SELECT id FROM forum_categories WHERE slug = ?", (slug,)):
                conn.execute(
                    "INSERT INTO forum_categories (slug, name, description, sort) VALUES (?,?,?,?)",
                    (slug, name, desc, sort),
                )

        # 通道
        for key, name, kind, config, enabled in CHANNELS:
            if not query_one(conn, "SELECT id FROM broadcast_channels WHERE key = ?", (key,)):
                conn.execute(
                    "INSERT INTO broadcast_channels (key, name, kind, config, enabled) VALUES (?,?,?,?,?)",
                    (key, name, kind, dump_json(config), enabled),
                )

        if categories_only:
            print("已初始化分类与通道。")
            return

        # 管理员
        admin_row = query_one(conn, "SELECT id FROM users WHERE username = ?", (admin,))
        if admin_row is None:
            admin_id = insert(
                conn,
                """INSERT INTO users (username, display_name, password_hash, role, avatar_hue, bio, created_at)
                   VALUES (?,?,?,'superadmin',168,?,?)""",
                (admin, "管理员", hash_password(password), "门户维护者", now),
            )
            # 不回显口令：容器里 seed 由 bootstrap 调用，口令来自环境变量，打印出来就进了日志
            print(f"已创建管理员 {admin}")
        else:
            admin_id = admin_row["id"]
            print(f"管理员 {admin} 已存在，跳过")

        # 演示成员
        member_ids = []
        if demo_users:
            # 演示位置让聊天室地图第一次打开就有人。source='seed' 表示"演示值"：
            # 成员真正登录后会被按 IP 解析的位置覆盖（与手工校正的 manual 不同）。
            for uname, dname, hue, bio, (lat, lon, city, country) in [
                ("lin", "林", 150, "做协议的那一个", (30.3, 120.2, "杭州", "中国")),
                ("zhou", "周", 210, "前端 / 设计", (39.9, 116.4, "北京", "中国")),
                ("chen", "陈", 24, "数据接入", (48.1, 11.6, "慕尼黑", "德国")),
            ]:
                row = query_one(conn, "SELECT id FROM users WHERE username = ?", (uname,))
                if row:
                    member_ids.append(row["id"])
                    continue
                mid = insert(
                    conn,
                    """INSERT INTO users (username, display_name, password_hash, role, avatar_hue, bio, created_at,
                                          geo_lat, geo_lon, geo_city, geo_country, geo_source, geo_at)
                       VALUES (?,?,?,'member',?,?,?,?,?,?,?,'seed',?)""",
                    (uname, dname, hash_password("demo12345"), hue, bio, now, lat, lon, city, country, now),
                )
                member_ids.append(mid)
            print("已创建演示成员：lin / zhou / chen（口令 demo12345）")

        # 动态
        for item in UPDATES:
            if query_one(conn, "SELECT id FROM updates WHERE slug = ?", (item["slug"],)):
                continue
            insert(
                conn,
                """INSERT INTO updates
                   (slug, version, title, summary, body, tags, status, published_at, author_id, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,'published',?,?,?,?)""",
                (
                    item["slug"],
                    item["version"],
                    item["title"],
                    item["summary"],
                    item["body"],
                    dump_json(item["tags"]),
                    now,
                    admin_id,
                    now,
                    now,
                ),
            )

        # 留言
        if not query_all(conn, "SELECT id FROM wall_posts LIMIT 1"):
            # WALL 第三列是署名。署名恰好是演示成员的显示名时，记在该成员名下——
            # 早期版本把它们都存成了同名"访客"留言，界面上于是出现两个"林"：
            # 一个是成员，一个带访客标记，留言板按人分组时被拆成两组。
            members_by_name = {}
            for mid in member_ids:
                row = query_one(conn, "SELECT display_name FROM users WHERE id = ?", (mid,))
                if row:
                    members_by_name[row["display_name"]] = mid
            for index, (text, mood, signed) in enumerate(WALL):
                if signed in members_by_name:
                    author, guest = members_by_name[signed], None
                elif signed:
                    author, guest = None, signed  # 没有演示成员（--no-demo-users）时仍以访客署名
                else:
                    # 按顺序分配而不是随机：同样的种子数据每次初始化都一致，便于截图与文档对得上
                    author, guest = (member_ids[index % len(member_ids)] if member_ids else None), None
                insert(
                    conn,
                    """INSERT INTO wall_posts (author_id, guest_name, kind, text, mood, status, created_at)
                       VALUES (?,?,'text',?,?,'approved',?)""",
                    (author, guest if author is None else None, text, mood, now),
                )

        # 论坛主题
        cats = {
            r["slug"]: r["id"] for r in query_all(conn, "SELECT id, slug FROM forum_categories")
        }
        if not query_all(conn, "SELECT id FROM forum_threads LIMIT 1") and member_ids:
            threads = [
                (
                    "architecture",
                    "GeoCard 的 type 为什么限定 7 个值？",
                    (
                        "有人问过能不能加自定义 type。我的理解是：枚举本身是契约的一部分，"
                        "扩它等于改已发布标准（Java 侧也用同一份 schema）。\n\n"
                        "但模型层我们是**刻意宽松**的——`load_geocard(validate=False)` "
                        "要能读畸形卡片做检视，强制枚举会把这个逃生口堵死。"
                    ),
                ),
                (
                    "engineering",
                    "Rust SDK 在这台机器上链接失败的排查记录",
                    (
                        "报错是 `xcrun: invalid active developer path`。编译是成功的，"
                        "**只有链接失败**。\n\n"
                        "```\ncc: error: xcrun: missing at "
                        "/Library/Developer/CommandLineTools/usr/bin/xcrun\n```\n\n"
                        "最后用工具链自带的 `ld64.lld` + 一个参数翻译 wrapper 解决。细节写在 "
                        "`scripts/verify-rust.sh` 里。"
                    ),
                ),
                (
                    "data",
                    "OGE 目录的分页字段：pageNum 与 pageNumber",
                    (
                        "两个接口用了不同的拼写，这不是笔误是历史命名。统一成任一个都会 400。\n\n"
                        "建议所有调用点都走 `list_data_products` / `search_process_results`，"
                        "不要在业务代码里手拼。"
                    ),
                ),
            ]
            for slug, title, body in threads:
                tid = insert(
                    conn,
                    """INSERT INTO forum_threads
                       (category_id, author_id, title, body, last_reply_at, created_at)
                       VALUES (?,?,?,?,?,?)""",
                    (
                        cats[slug],
                        member_ids[threads.index((slug, title, body)) % len(member_ids)],
                        title,
                        body,
                        now,
                        now,
                    ),
                )
                insert(
                    conn,
                    """INSERT INTO forum_replies (thread_id, author_id, body, created_at) VALUES (?,?,?,?)""",
                    (tid, admin_id, "补充得好，已加进文档。", now),
                )
                conn.execute("UPDATE forum_threads SET reply_count = 1 WHERE id = ?", (tid,))

        # 聊天：几句开场白，地图视图里每个人头顶都有一个气泡
        if member_ids and not query_all(conn, "SELECT id FROM chat_messages LIMIT 1"):
            lines = [
                (member_ids[0], "林", "GeoCard 契约今天合进主干了，大家拉一下。"),
                (member_ids[1], "周", "新的地图视图上线啦，看看你在哪儿 👀"),
                (member_ids[2], "陈", "慕尼黑这边早上好，OGE 的数据接入跑通了。"),
            ]
            for author_id, name, body in lines:
                insert(
                    conn,
                    """INSERT INTO chat_messages (room, author_id, display_name, body, source, created_at)
                       VALUES ('lobby',?,?,?,'web',?)""",
                    (author_id, name, body, now),
                )

        # 广播
        if not query_all(conn, "SELECT id FROM broadcast_messages LIMIT 1"):
            insert(
                conn,
                """INSERT INTO broadcast_messages
                   (author_id, title, body, level, channels, status, created_at, sent_at)
                   VALUES (?,?,?,?,?, 'sent', ?, ?)""",
                (
                    admin_id,
                    "门户上线，欢迎回家",
                    (
                        "莫干地球之家正式启用。留言墙、论坛、终端聊天室都已开放，"
                        "订阅广播可以接收短信或企业微信通知。"
                    ),
                    "important",
                    dump_json(["inapp"]),
                    now,
                    now,
                ),
            )

    print("初始化完成。")


def main() -> None:
    parser = argparse.ArgumentParser(description="初始化莫干地球之家数据库")
    parser.add_argument("--admin", default="admin", help="管理员用户名")
    parser.add_argument("--password", default="mogan-earth-2026", help="管理员口令")
    parser.add_argument("--no-demo-users", action="store_true", help="不创建演示成员")
    parser.add_argument("--categories-only", action="store_true", help="只建分类与通道")
    args = parser.parse_args()

    if len(args.password) < 8:
        raise SystemExit("口令至少 8 位")
    seed(args.admin, args.password, not args.no_demo_users, args.categories_only)


if __name__ == "__main__":
    main()
