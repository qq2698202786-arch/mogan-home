"""首页专题影像墙（板块 + 照片/视频批量管理）。

设计：
  · 首页展示各专题的精选视图（置顶主图 + 最多 6 张 4:3 精选照片 + 最多 4 条现场视频）；
  · 完整相册通过 `/api/gallery/sections/{slug}/items` 按需分页/筛选加载；
  · 管理员在管理台支持新建专题、批量上传照片/视频（自动生成轻量缩略图/视频封面）、
    以及一键设为「首页置顶主图 / 首页精选 / 仅相册」。
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from ..config import settings
from ..db import _ensure_default_gallery_sections, execute, get_db, insert, query_all, query_one
from ..security import iso, now_utc, require_perm
from ..services import audit
from ..services import content as site_content
from ..services import media as media_service

router = APIRouter(prefix="/api/gallery", tags=["gallery"])
_moderator = require_perm("content.moderate")


class SectionCreateIn(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")
    title: str = Field(min_length=1, max_length=40)
    icon: str = Field(default="", max_length=8)
    badge: str = Field(default="", max_length=24)
    description: str = Field(default="", max_length=200)
    featured: bool = False
    sort: int = 50


class SectionPatchIn(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=40)
    icon: str | None = Field(default=None, max_length=8)
    badge: str | None = Field(default=None, max_length=24)
    description: str | None = Field(default=None, max_length=200)
    featured: bool | None = None
    sort: int | None = None


class ItemPatchIn(BaseModel):
    title: str | None = Field(default=None, max_length=80)
    caption: str | None = Field(default=None, max_length=240)
    taken_date: str | None = Field(default=None, max_length=24)
    pinned: int | None = Field(default=None, ge=0, le=2)
    section_id: int | None = None
    sort: int | None = None


class BatchDeleteIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)


class BatchMoveIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    section_id: int


def _shape_item(row: dict) -> dict:
    thumb = row.get("thumb_path")
    media_path = row["media_path"]
    media_url = media_path if media_path.startswith(("http://", "https://", "/media/")) else f"/media/{media_path}"
    thumb_url = (
        (thumb if thumb.startswith(("http://", "https://", "/media/")) else f"/media/{thumb}")
        if thumb
        else media_url
    )
    return {
        "id": row["id"],
        "section_id": row["section_id"],
        "kind": row["kind"],
        "title": row.get("title") or "",
        "caption": row.get("caption") or "",
        "taken_date": row.get("taken_date") or "",
        "media_url": media_url,
        "thumb_url": thumb_url,
        "media_mime": row.get("media_mime"),
        "media_bytes": row.get("media_bytes"),
        "width": row.get("width"),
        "height": row.get("height"),
        "duration": row.get("duration"),
        "pinned": int(row.get("pinned") or 0),
        "sort": int(row.get("sort") or 0),
        "created_at": row.get("created_at") or "",
    }


def _legacy_story_items(section_id: int) -> list[dict]:
    """把原「关于 → 我们的故事」里已上传的图片/视频无缝映射为「莫干足迹」相册条目。"""
    vals = site_content.values()
    story = vals.get("about.story") or []
    out: list[dict] = []
    idx = 0
    for entry in story:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()
        caption = str(entry.get("caption") or entry.get("body") or "").strip()[:180]
        year = str(entry.get("year") or "").strip()
        video = str(entry.get("video") or "").strip()
        imgs = [str(x).strip() for x in (entry.get("images") or []) if str(x).strip()]
        if not imgs and entry.get("image"):
            imgs = [str(entry["image"]).strip()]
        if video:
            idx += 1
            out.append(
                {
                    "id": -idx,
                    "section_id": section_id,
                    "kind": "video",
                    "title": title or "团队记忆",
                    "caption": caption,
                    "taken_date": year,
                    "media_url": video,
                    "thumb_url": imgs[0] if imgs else video,
                    "duration": None,
                    "pinned": 1,
                    "sort": idx,
                    "legacy": True,
                }
            )
        for img in imgs:
            idx += 1
            out.append(
                {
                    "id": -idx,
                    "section_id": section_id,
                    "kind": "image",
                    "title": title or "团队记忆",
                    "caption": caption,
                    "taken_date": year,
                    "media_url": img,
                    "thumb_url": img,
                    "duration": None,
                    "pinned": 2 if idx == 1 else 1,
                    "sort": idx,
                    "legacy": True,
                }
            )
    return out


@router.get("")
def gallery_overview() -> dict:
    with get_db() as conn:
        _ensure_default_gallery_sections(conn)
        sections = query_all(
            conn,
            "SELECT * FROM gallery_sections ORDER BY featured DESC, sort ASC, id ASC",
        )
        all_items = query_all(
            conn,
            "SELECT * FROM gallery_items ORDER BY pinned DESC, sort ASC, id DESC",
        )

    by_sec: dict[int, list[dict]] = {}
    for item in all_items:
        by_sec.setdefault(int(item["section_id"]), []).append(_shape_item(item))

    out_sections: list[dict] = []
    for sec in sections:
        sid = int(sec["id"])
        items = by_sec.get(sid, [])
        if not items and sec["slug"] == "mogan":
            items = _legacy_story_items(sid)
        photos = [x for x in items if x["kind"] == "image"]
        videos = [x for x in items if x["kind"] == "video"]

        hero = next((p for p in photos if p["pinned"] == 2), None) or (photos[0] if photos else None)
        other_photos = [p for p in photos if hero is None or p["id"] != hero["id"]]
        pinned_photos = [p for p in other_photos if p["pinned"] >= 1]
        highlights = (pinned_photos + [p for p in other_photos if p not in pinned_photos])[:6]

        pinned_videos = [v for v in videos if v["pinned"] >= 1]
        featured_videos = (pinned_videos + [v for v in videos if v not in pinned_videos])[:4]

        out_sections.append(
            {
                "id": sid,
                "slug": sec["slug"],
                "title": sec["title"],
                "icon": sec["icon"],
                "badge": sec["badge"],
                "description": sec["description"],
                "featured": bool(sec["featured"]),
                "sort": int(sec["sort"]),
                "photo_count": len(photos),
                "video_count": len(videos),
                "total_count": len(items),
                "hero": hero,
                "highlights": highlights,
                "videos": featured_videos,
            }
        )
    return {"sections": out_sections}


@router.get("/sections/{slug}/items")
def section_items(
    slug: str,
    kind: Literal["all", "image", "video"] = "all",
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> dict:
    with get_db() as conn:
        _ensure_default_gallery_sections(conn)
        sec = query_one(conn, "SELECT * FROM gallery_sections WHERE slug = ?", (slug,))
        if sec is None:
            raise HTTPException(404, "影像专题不存在")
        where = ["section_id = ?"]
        params: list = [sec["id"]]
        if kind != "all":
            where.append("kind = ?")
            params.append(kind)
        total_row = query_one(
            conn,
            f"SELECT COUNT(*) AS n FROM gallery_items WHERE {' AND '.join(where)}",  # noqa: S608
            tuple(params),
        )
        rows = query_all(
            conn,
            f"SELECT * FROM gallery_items WHERE {' AND '.join(where)} "  # noqa: S608
            "ORDER BY pinned DESC, sort ASC, id DESC LIMIT ? OFFSET ?",
            (*params, limit, offset),
        )
    items = [_shape_item(r) for r in rows]
    total = int((total_row or {}).get("n", 0))
    if total == 0 and sec["slug"] == "mogan":
        legacy = _legacy_story_items(int(sec["id"]))
        if kind != "all":
            legacy = [x for x in legacy if x["kind"] == kind]
        total = len(legacy)
        items = legacy[offset : offset + limit]
    return {
        "section": {
            "id": sec["id"],
            "slug": sec["slug"],
            "title": sec["title"],
            "icon": sec["icon"],
            "badge": sec["badge"],
            "description": sec["description"],
        },
        "total": total,
        "items": items,
    }


@router.post("/sections", status_code=201)
def create_section(payload: SectionCreateIn, user: dict = Depends(_moderator)) -> dict:
    now = iso(now_utc())
    with get_db() as conn:
        if query_one(conn, "SELECT 1 FROM gallery_sections WHERE slug = ?", (payload.slug,)):
            raise HTTPException(409, "专题标识已存在")
        new_id = insert(
            conn,
            """INSERT INTO gallery_sections
               (slug, title, icon, badge, description, featured, sort, created_at)
               VALUES (?,?,?,?,?,?,?,?)""",
            (
                payload.slug,
                payload.title.strip(),
                payload.icon.strip(),
                payload.badge.strip(),
                payload.description.strip(),
                1 if payload.featured else 0,
                payload.sort,
                now,
            ),
        )
        row = query_one(conn, "SELECT * FROM gallery_sections WHERE id = ?", (new_id,))
    audit.record(user, "gallery.section.create", f"gallery_section:{new_id}", payload.title)
    return row or {}


@router.patch("/sections/{section_id}")
def patch_section(
    section_id: int, payload: SectionPatchIn, user: dict = Depends(_moderator)
) -> dict:
    with get_db() as conn:
        sec = query_one(conn, "SELECT * FROM gallery_sections WHERE id = ?", (section_id,))
        if sec is None:
            raise HTTPException(404, "影像专题不存在")
        updates, params = [], []
        for field in ("title", "icon", "badge", "description"):
            val = getattr(payload, field)
            if val is not None:
                updates.append(f"{field} = ?")
                params.append(val.strip())
        if payload.featured is not None:
            updates.append("featured = ?")
            params.append(1 if payload.featured else 0)
        if payload.sort is not None:
            updates.append("sort = ?")
            params.append(payload.sort)
        if updates:
            params.append(section_id)
            conn.execute(
                f"UPDATE gallery_sections SET {', '.join(updates)} WHERE id = ?",  # noqa: S608
                tuple(params),
            )
        row = query_one(conn, "SELECT * FROM gallery_sections WHERE id = ?", (section_id,))
    audit.record(user, "gallery.section.update", f"gallery_section:{section_id}")
    return row or {}


@router.delete("/sections/{section_id}", status_code=204)
def delete_section(section_id: int, user: dict = Depends(_moderator)) -> None:
    with get_db() as conn:
        sec = query_one(conn, "SELECT id, title FROM gallery_sections WHERE id = ?", (section_id,))
        if sec is None:
            raise HTTPException(404, "影像专题不存在")
        items = query_all(
            conn, "SELECT media_path, thumb_path FROM gallery_items WHERE section_id = ?", (section_id,)
        )
        execute(conn, "DELETE FROM gallery_sections WHERE id = ?", (section_id,))
    for it in items:
        media_service.remove(it["media_path"])
        media_service.remove(it["thumb_path"])
    audit.record(user, "gallery.section.delete", f"gallery_section:{section_id}", sec["title"])


@router.post("/sections/{section_id}/upload", status_code=201)
async def upload_section_items(
    section_id: int,
    files: list[UploadFile] = File(...),
    title: str = Form(""),
    caption: str = Form(""),
    taken_date: str = Form(""),
    pinned: int = Form(0),
    user: dict = Depends(_moderator),
) -> dict:
    if not files:
        raise HTTPException(400, "请选择至少一个照片或视频文件")
    if len(files) > 50:
        raise HTTPException(400, "单次批量上传最多 50 个文件")
    pin_val = max(0, min(2, int(pinned)))

    with get_db() as conn:
        sec = query_one(conn, "SELECT id, title FROM gallery_sections WHERE id = ?", (section_id,))
        if sec is None:
            raise HTTPException(404, "影像专题不存在")

    created: list[dict] = []
    now = iso(now_utc())
    for idx, f in enumerate(files):
        saved = await media_service.save_upload(f, max_mb=max(settings.max_upload_mb, 64))
        if saved.kind not in ("image", "video"):
            media_service.remove(saved.filename)
            raise HTTPException(415, "影像墙仅支持照片（JPG/PNG/WebP/GIF）与视频（MP4/WebM/MOV）")
        w, h, dur = media_service.probe_media(settings.media_dir / saved.filename)
        thumb = media_service.generate_thumbnail(saved.filename, saved.kind, max_width=720)
        item_title = title.strip() or (f.filename.rsplit(".", 1)[0][:48] if f.filename else "")
        item_pin = pin_val if (pin_val != 2 or idx == 0) else 1
        with get_db() as conn:
            if item_pin == 2:
                conn.execute(
                    "UPDATE gallery_items SET pinned = 1 WHERE section_id = ? AND pinned = 2",
                    (section_id,),
                )
            new_id = insert(
                conn,
                """INSERT INTO gallery_items
                   (section_id, kind, title, caption, taken_date, media_path, thumb_path,
                    media_mime, media_bytes, width, height, duration, pinned, sort, created_by, created_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    section_id,
                    saved.kind,
                    item_title,
                    caption.strip(),
                    taken_date.strip(),
                    saved.filename,
                    thumb,
                    saved.mime,
                    saved.bytes,
                    w,
                    h,
                    dur,
                    item_pin,
                    idx,
                    user["id"],
                    now,
                ),
            )
            row = query_one(conn, "SELECT * FROM gallery_items WHERE id = ?", (new_id,))
        if row:
            created.append(_shape_item(row))

    audit.record(
        user,
        "gallery.upload",
        f"gallery_section:{section_id}",
        f"上传 {len(created)} 项影像到 {sec['title']}",
    )
    return {"items": created, "count": len(created)}


@router.patch("/items/{item_id}")
def patch_item(item_id: int, payload: ItemPatchIn, user: dict = Depends(_moderator)) -> dict:
    with get_db() as conn:
        item = query_one(conn, "SELECT * FROM gallery_items WHERE id = ?", (item_id,))
        if item is None:
            raise HTTPException(404, "影像条目不存在")
        target_sec = payload.section_id if payload.section_id is not None else item["section_id"]
        if payload.section_id is not None:
            if not query_one(conn, "SELECT 1 FROM gallery_sections WHERE id = ?", (target_sec,)):
                raise HTTPException(404, "目标专题不存在")
        if payload.pinned == 2:
            conn.execute(
                "UPDATE gallery_items SET pinned = 1 WHERE section_id = ? AND pinned = 2 AND id <> ?",
                (target_sec, item_id),
            )
        updates, params = [], []
        for field in ("title", "caption", "taken_date"):
            val = getattr(payload, field)
            if val is not None:
                updates.append(f"{field} = ?")
                params.append(val.strip())
        for field in ("pinned", "section_id", "sort"):
            val = getattr(payload, field)
            if val is not None:
                updates.append(f"{field} = ?")
                params.append(val)
        if updates:
            params.append(item_id)
            conn.execute(
                f"UPDATE gallery_items SET {', '.join(updates)} WHERE id = ?",  # noqa: S608
                tuple(params),
            )
        row = query_one(conn, "SELECT * FROM gallery_items WHERE id = ?", (item_id,))
    audit.record(user, "gallery.item.update", f"gallery_item:{item_id}")
    return _shape_item(row or item)


@router.delete("/items/{item_id}", status_code=204)
def delete_item(item_id: int, user: dict = Depends(_moderator)) -> None:
    with get_db() as conn:
        item = query_one(
            conn, "SELECT id, media_path, thumb_path FROM gallery_items WHERE id = ?", (item_id,)
        )
        if item is None:
            raise HTTPException(404, "影像条目不存在")
        execute(conn, "DELETE FROM gallery_items WHERE id = ?", (item_id,))
    media_service.remove(item["media_path"])
    media_service.remove(item["thumb_path"])
    audit.record(user, "gallery.item.delete", f"gallery_item:{item_id}")


@router.post("/items/batch-delete")
def batch_delete_items(payload: BatchDeleteIn, user: dict = Depends(_moderator)) -> dict:
    ids = sorted({int(i) for i in payload.ids if int(i) > 0})
    if not ids:
        raise HTTPException(400, "请选择至少一项影像")
    placeholders = ",".join("?" for _ in ids)
    with get_db() as conn:
        rows = query_all(
            conn,
            f"SELECT id, media_path, thumb_path FROM gallery_items WHERE id IN ({placeholders})",  # noqa: S608
            tuple(ids),
        )
        if rows:
            del_ids = [int(r["id"]) for r in rows]
            del_ph = ",".join("?" for _ in del_ids)
            conn.execute(
                f"DELETE FROM gallery_items WHERE id IN ({del_ph})",  # noqa: S608
                tuple(del_ids),
            )
    for r in rows:
        media_service.remove(r["media_path"])
        media_service.remove(r["thumb_path"])
    deleted_ids = [int(r["id"]) for r in rows]
    audit.record(
        user,
        "gallery.item.batch_delete",
        f"gallery_items:{len(deleted_ids)}",
        f"批量删除 {len(deleted_ids)} 项影像",
    )
    return {"deleted": len(deleted_ids), "ids": deleted_ids}


@router.post("/items/batch-move")
def batch_move_items(payload: BatchMoveIn, user: dict = Depends(_moderator)) -> dict:
    ids = sorted({int(i) for i in payload.ids if int(i) > 0})
    if not ids:
        raise HTTPException(400, "请选择至少一项影像")
    placeholders = ",".join("?" for _ in ids)
    with get_db() as conn:
        sec = query_one(
            conn, "SELECT id, title FROM gallery_sections WHERE id = ?", (payload.section_id,)
        )
        if sec is None:
            raise HTTPException(404, "目标专题不存在")
        rows = query_all(
            conn,
            f"SELECT id, section_id, pinned FROM gallery_items WHERE id IN ({placeholders})",  # noqa: S608
            tuple(ids),
        )
        if rows:
            hit_ids = [int(r["id"]) for r in rows]
            hit_ph = ",".join("?" for _ in hit_ids)
            existing_hero = query_one(
                conn,
                f"SELECT id FROM gallery_items WHERE section_id = ? AND pinned = 2 AND id NOT IN ({hit_ph})",  # noqa: S608
                (payload.section_id, *hit_ids),
            )
            moved_heroes = [int(r["id"]) for r in rows if int(r["pinned"] or 0) == 2]
            if moved_heroes:
                demote = moved_heroes if existing_hero else moved_heroes[1:]
                if demote:
                    d_ph = ",".join("?" for _ in demote)
                    conn.execute(
                        f"UPDATE gallery_items SET pinned = 1 WHERE id IN ({d_ph})",  # noqa: S608
                        tuple(demote),
                    )
            conn.execute(
                f"UPDATE gallery_items SET section_id = ? WHERE id IN ({hit_ph})",  # noqa: S608
                (payload.section_id, *hit_ids),
            )
    moved_ids = [int(r["id"]) for r in rows]
    audit.record(
        user,
        "gallery.item.batch_move",
        f"gallery_section:{payload.section_id}",
        f"批量移动 {len(moved_ids)} 项影像到 {sec['title']}",
    )
    return {"moved": len(moved_ids), "section_id": payload.section_id, "ids": moved_ids}
