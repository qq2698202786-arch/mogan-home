"""媒体存取：照片 / 语音 / 视频寄语。

两条纪律：
  1. **不信任客户端的文件名**。落盘用随机名，原始名只存进数据库供展示。
  2. **不信任 Content-Type**。浏览器给的 MIME 可以伪造，所以按"扩展名白名单 +
     魔数嗅探"双重判断，并且只服务于白名单内的类型（防止被当成任意文件托管）。
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException, UploadFile

from ..config import settings

#: 允许的媒体类型 → 扩展名。只开放寄语需要的格式，不做通用网盘。
ALLOWED: dict[str, str] = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "video/webm": "webm",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    # 照片：刻意不含 SVG——SVG 可以内嵌脚本，在同源下打开等于存储型 XSS
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
}

#: 扩展名 → 回源时使用的 Content-Type（不依赖客户端上报）
MIME_BY_EXT: dict[str, str] = {
    "webm": "video/webm",  # 语音与视频共用 webm 容器，这里按视频返回更通用
    "ogg": "audio/ogg",
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "wav": "audio/wav",
    "mp4": "video/mp4",
    "mov": "video/quicktime",
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "gif": "image/gif",
}

#: 各容器的魔数前缀
MAGIC: dict[str, tuple[bytes, ...]] = {
    "webm": (b"\x1a\x45\xdf\xa3",),
    "ogg": (b"OggS",),
    "mp3": (b"ID3", b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"),
    "m4a": (b"\x00\x00\x00", b"ftyp"),
    "wav": (b"RIFF",),
    "mp4": (b"\x00\x00\x00", b"ftyp"),
    "mov": (b"\x00\x00\x00", b"ftyp"),
    "jpg": (b"\xff\xd8\xff",),
    "png": (b"\x89PNG\r\n\x1a\n",),
    "gif": (b"GIF87a", b"GIF89a"),
    "webp": (b"RIFF",),
}


@dataclass(frozen=True)
class SavedMedia:
    filename: str
    mime: str
    bytes: int
    #: image | audio | video —— 按**客户端声明且通过嗅探**的类型判断，
    #: 不能按回源 MIME 判断：audio/webm 与 video/webm 回源都是 video/webm
    kind: str

    @property
    def url(self) -> str:
        return f"/media/{self.filename}"


def _sniff_ok(head: bytes, ext: str) -> bool:
    prefixes = MAGIC.get(ext)
    if not prefixes:
        return True
    # m4a/mp4/mov 的 ftyp 不在第 0 字节，这里退化为"头部包含 ftyp"
    if ext in {"m4a", "mp4", "mov"}:
        return b"ftyp" in head[:32]
    if ext == "webp":
        return head.startswith(b"RIFF") and head[8:12] == b"WEBP"
    return any(head.startswith(p) for p in prefixes)


async def save_upload(file: UploadFile, *, max_mb: int | None = None) -> SavedMedia:
    """保存上传的媒体。max_mb 用于单场景收紧上限（如头像 5 MB）。"""
    declared = (file.content_type or "").split(";")[0].strip().lower()
    if declared not in ALLOWED:
        raise HTTPException(415, f"不支持的媒体类型：{declared or '未知'}")

    ext = ALLOWED[declared]
    cap_mb = max_mb or settings.max_upload_mb
    limit = cap_mb * 1024 * 1024
    payload = await file.read()
    if not payload:
        raise HTTPException(400, "文件为空")
    if len(payload) > limit:
        raise HTTPException(
            413,
            f"文件超过 {cap_mb} MB 上限（当前 {len(payload) / 1048576:.1f} MB）",
        )
    if not _sniff_ok(payload[:64], ext):
        raise HTTPException(415, "文件内容与声明的类型不符")

    name = f"{secrets.token_urlsafe(16)}.{ext}"
    target: Path = settings.media_dir / name
    # 防御性检查：文件名由本函数生成，理论上不可能穿越，但代价为零
    if target.parent.resolve() != settings.media_dir.resolve():
        raise HTTPException(400, "非法路径")
    target.write_bytes(payload)

    kind = declared.split("/")[0]
    # 语音与视频都用 webm 容器时，MIME 按"是否视频"回落为通用值
    return SavedMedia(
        filename=name, mime=MIME_BY_EXT.get(ext, declared), bytes=len(payload), kind=kind
    )


def remove(filename: str | None) -> None:
    """删除留言时一并删掉媒体文件，否则磁盘只增不减。"""
    if not filename:
        return
    safe = Path(filename).name
    if safe != filename:
        return
    path = settings.media_dir / safe
    if path.is_file():
        path.unlink()


def resolve_media(filename: str) -> Path:
    """按文件名定位媒体；只允许 data/media 一层内的普通文件。"""
    safe = Path(filename).name
    if safe != filename:
        raise HTTPException(404, "未找到")
    path = settings.media_dir / safe
    if not path.is_file():
        raise HTTPException(404, "未找到")
    return path


def mime_for(filename: str) -> str:
    return MIME_BY_EXT.get(Path(filename).suffix.lstrip(".").lower(), "application/octet-stream")
