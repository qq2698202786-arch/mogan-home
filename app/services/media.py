"""媒体存取：照片 / 语音 / 视频寄语。

两条纪律：
  1. **不信任客户端的文件名**。落盘用随机名，原始名只存进数据库供展示。
  2. **不信任 Content-Type**。浏览器给的 MIME 可以伪造，所以按"扩展名白名单 +
     魔数嗅探"双重判断，并且只服务于白名单内的类型（防止被当成任意文件托管）。
"""

from __future__ import annotations

import json
import secrets
import shutil
import subprocess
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


def probe_media(path: Path) -> tuple[int | None, int | None, float | None]:
    """用 ffprobe 读取宽高与时长；ffprobe 不存在或测试假字节流时静默返回 None。"""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not path.is_file():
        return None, None, None
    try:
        out = subprocess.check_output(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height:stream_side_data=rotation",
                "-show_entries",
                "format=duration",
                "-of",
                "json",
                str(path),
            ],
            text=True,
            timeout=10,
            stderr=subprocess.DEVNULL,
        )
        info = json.loads(out)
        streams = info.get("streams") or []
        s = streams[0] if streams else {}
        w = int(s["width"]) if s.get("width") else None
        h = int(s["height"]) if s.get("height") else None
        for sd in s.get("side_data_list") or []:
            if "rotation" in sd and abs(int(sd["rotation"])) in (90, 270) and w and h:
                w, h = h, w
        raw_dur = (info.get("format") or {}).get("duration")
        dur = round(float(raw_dur), 2) if raw_dur else None
        return w, h, dur
    except Exception:
        return None, None, None


def generate_thumbnail(filename: str, kind: str, *, max_width: int = 720) -> str | None:
    """为图片或视频生成轻量 JPEG 缩略图/封面图，落盘于 data/media/，失败时返回 None。"""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or kind not in {"image", "video"}:
        return None
    src = settings.media_dir / Path(filename).name
    if not src.is_file():
        return None
    thumb_name = f"th_{secrets.token_urlsafe(12)}.jpg"
    dst = settings.media_dir / thumb_name
    try:
        cmd = [ffmpeg, "-y", "-v", "error"]
        if kind == "video":
            cmd += ["-ss", "2"]
        cmd += [
            "-i",
            str(src),
            "-frames:v",
            "1",
            "-vf",
            f"scale='min({max_width},iw)':-2",
            "-q:v",
            "5",
            str(dst),
        ]
        subprocess.run(cmd, check=True, timeout=20, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if dst.is_file() and dst.stat().st_size > 0:
            return thumb_name
    except Exception:
        # 视频不足 2 秒时回退到第 0 秒再试一次
        if kind == "video":
            try:
                subprocess.run(
                    [
                        ffmpeg,
                        "-y",
                        "-v",
                        "error",
                        "-i",
                        str(src),
                        "-frames:v",
                        "1",
                        "-vf",
                        f"scale='min({max_width},iw)':-2",
                        "-q:v",
                        "5",
                        str(dst),
                    ],
                    check=True,
                    timeout=20,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                if dst.is_file() and dst.stat().st_size > 0:
                    return thumb_name
            except Exception:
                pass
    if dst.is_file():
        dst.unlink(missing_ok=True)
    return None


def ingest_local_file(src_path: Path) -> SavedMedia:
    """把本机已有照片或视频安全拷入 data/media/（用于批量导入活动影像）。"""
    ext = src_path.suffix.lstrip(".").lower()
    if ext == "jpeg":
        ext = "jpg"
    mime = MIME_BY_EXT.get(ext)
    if not mime or ext not in {"jpg", "png", "webp", "gif", "mp4", "webm", "mov"}:
        raise ValueError(f"不支持的媒体格式：{src_path.name}")
    payload = src_path.read_bytes()
    if not payload or not _sniff_ok(payload[:64], ext):
        raise ValueError(f"文件头校验未通过：{src_path.name}")
    name = f"{secrets.token_urlsafe(16)}.{ext}"
    dst = settings.media_dir / name
    dst.write_bytes(payload)
    kind = "video" if ext in {"mp4", "webm", "mov"} else "image"
    return SavedMedia(filename=name, mime=mime, bytes=len(payload), kind=kind)
