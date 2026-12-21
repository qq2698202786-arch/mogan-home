"""批量导入本地照片与视频到指定影像墙专题（幂等，自动生成缩略图/视频封面）。

用法：
    .venv/bin/python scripts/ingest-gallery.py \
        --dir /mnt/data/dev/moganhome/file_drops/2026-12/2026-12-20/photos \
        --section gongjianying
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.config import settings  # noqa: E402
from app.db import _ensure_default_gallery_sections, get_db, init_db, insert, query_one  # noqa: E402
from app.security import iso, now_utc  # noqa: E402
from app.services import media as media_service  # noqa: E402

# 攻坚营精选标注：source filename -> (pinned, sort, title, caption)
GONGJIANYING_CURATED: dict[str, tuple[int, int, str, str]] = {
    "51783e4deeab6f770c04b4cca55f25bd.jpg": (
        2,
        1,
        "时空智能攻坚营 · 全球服务突击队合影",
        "作战图与「把党旗插在攻坚一线」横幅前全员留念",
    ),
    "b8c2ede35ae6182d26362e53286e729f.jpg": (
        1,
        2,
        "核心突击小组合影 · 服务全球战使命",
        "揭榜挂帅小组在进度总榜前合影",
    ),
    "80433e53efc178374d12a612027fad16.jpg": (
        1,
        3,
        "莫干攻坚营 · 绿叶签到树",
        "每一片绿叶记录一位成员的攻坚承诺",
    ),
    "06211c537d9c76f73833e8265b3df74a.jpg": (
        1,
        4,
        "现场放叶签到 · 全员鼓掌见证",
        "成员依次走向签到树投下绿叶铭牌",
    ),
    "1cb2701c88b058dbc88cc3709410e461.jpg": (
        1,
        5,
        "启动部署会 · 莫干地球主屏汇报",
        "会议室全景部署，大屏展示莫干地球平台",
    ),
    "4a608e54e71f0479fea39cce546e4747.jpg": (
        1,
        6,
        "揭榜插旗 · 任务进度墙现场打卡",
        "对照核心里程碑逐项认领插上小红旗",
    ),
    "695fc4c5a0238535c568199f281d7975.jpg": (
        1,
        7,
        "攻坚长廊全景 · 把成果写在祖国大地",
        "走廊进度总榜与签到树实景",
    ),
    "5492c34bdd2960b9b63388707b895b6b.jpg": (
        0,
        10,
        "任务榜前热烈讨论与分工对齐",
        "团队在墙前核对交付节点",
    ),
    "6aade7b736309b90dc78fff23673bc9b.jpg": (
        0,
        11,
        "任务分解细节与红旗进度一览",
        "清晰呈现各条线核心指标与攻关项",
    ),
    "7cbd9be479d79aae8c82472245b94d46.jpg": (
        0,
        12,
        "全员集中研讨与方案评审",
        "多团队协同对齐目标",
    ),
    "4b31d52f21a7da653867d80a1fcae5b8.jpg": (
        0,
        13,
        "攻坚进度榜全貌",
        "按阶段、按模块透明公示进度",
    ),
    "f0f6d63f209db3a55202fd2cbdc511ed.jpg": (
        0,
        14,
        "走廊即时复盘与技术对焦",
        "随时驻足任务墙推进卡点",
    ),
    # 精选现场视频
    "6.mp4": (1, 20, "签到树放叶仪式 · 现场掌声", "攻坚营启动仪式现场实录"),
    "4.mp4": (1, 21, "攻坚营启动部署大会实录", "会议室全员部署发言"),
    "14.mp4": (1, 22, "成员依次上台认领绿叶", "全员鼓掌见证每一片绿叶落树"),
    "17.mp4": (1, 23, "投叶入树特写瞬间", "绿叶铭牌落入签到树"),
    "18.mp4": (0, 24, "全员鼓掌接力签到实况", "现场气氛热烈"),
    "36.mp4": (0, 25, "攻坚任务墙现场交流", "走廊进度墙前讨论"),
}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True, help="Source folder containing photos/videos")
    parser.add_argument("--section", default="gongjianying", help="Target gallery section slug")
    parser.add_argument("--date", default="2026.12", help="Default taken_date label")
    args = parser.parse_args()

    src_dir = Path(args.dir)
    if not src_dir.is_dir():
        raise SystemExit(f"目录不存在：{src_dir}")

    init_db()
    settings.media_dir.mkdir(parents=True, exist_ok=True)

    with get_db() as conn:
        _ensure_default_gallery_sections(conn)
        sec = query_one(conn, "SELECT * FROM gallery_sections WHERE slug = ?", (args.section,))
        if sec is None:
            raise SystemExit(f"专题不存在：{args.section}")
        sec_id = int(sec["id"])

    files = sorted(
        [p for p in src_dir.iterdir() if p.is_file() and p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".webm", ".mov"}],
        key=lambda p: (0 if p.name in GONGJIANYING_CURATED else 1, p.name),
    )

    imported = 0
    skipped = 0
    now = iso(now_utc())
    for idx, f in enumerate(files):
        source_key = f"{args.section}:{f.name}"
        with get_db() as conn:
            if query_one(conn, "SELECT 1 FROM gallery_items WHERE source_key = ?", (source_key,)):
                skipped += 1
                continue

        saved = media_service.ingest_local_file(f)
        w, h, dur = media_service.probe_media(settings.media_dir / saved.filename)
        thumb = media_service.generate_thumbnail(saved.filename, saved.kind, max_width=720)

        curated = GONGJIANYING_CURATED.get(f.name)
        if curated:
            pinned, sort, title, caption = curated
        else:
            pinned = 0
            sort = 100 + idx
            title = f"攻坚营现场视频 #{f.stem}" if saved.kind == "video" else f"攻坚营现场纪实 #{idx + 1:02d}"
            caption = "时空智能攻坚营现场记录"

        with get_db() as conn:
            if pinned == 2:
                conn.execute(
                    "UPDATE gallery_items SET pinned = 1 WHERE section_id = ? AND pinned = 2",
                    (sec_id,),
                )
            insert(
                conn,
                """INSERT INTO gallery_items
                   (section_id, kind, title, caption, taken_date, media_path, thumb_path,
                    media_mime, media_bytes, width, height, duration, pinned, sort, source_key, created_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    sec_id,
                    saved.kind,
                    title,
                    caption,
                    args.date,
                    saved.filename,
                    thumb,
                    saved.mime,
                    saved.bytes,
                    w,
                    h,
                    dur,
                    pinned,
                    sort,
                    source_key,
                    now,
                ),
            )
        imported += 1

    print(f"Done: section={args.section} imported={imported} skipped={skipped} total_files={len(files)}")


if __name__ == "__main__":
    main()
