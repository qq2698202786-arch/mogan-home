"""运行配置。

原则：全部走环境变量 + 合理默认值，不引入 .env 解析依赖。
部署时只需复制 `deploy/mogan-home.env.example` 并按需修改。
"""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("MOGAN_DATA_DIR", ROOT / "data")).resolve()
MEDIA_DIR = DATA_DIR / "media"
WEB_DIR = Path(__file__).resolve().parent / "web"


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        raise SystemExit(f"环境变量 {name} 必须是整数，当前值: {raw!r}") from None


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _secret_key() -> str:
    """会话签名密钥。

    未显式配置时生成一次并落盘到 data/secret.key，这样重启不会把所有
    会话踢下线；同时避免把默认密钥带进生产（默认值只用于本机开发）。
    """
    env = os.environ.get("MOGAN_SECRET_KEY")
    if env:
        return env
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    path = DATA_DIR / "secret.key"
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    value = secrets.token_urlsafe(48)
    path.write_text(value, encoding="utf-8")
    path.chmod(0o600)
    return value


@dataclass(frozen=True)
class Settings:
    app_name: str = "莫干地球之家"
    #: 对外可访问地址，用于生成 RSS / 分享链接
    public_url: str = os.environ.get("MOGAN_PUBLIC_URL", "http://127.0.0.1:8088")
    host: str = os.environ.get("MOGAN_HOST", "127.0.0.1")
    port: int = _int("MOGAN_PORT", 8088)

    web_dir: Path = WEB_DIR
    data_dir: Path = DATA_DIR
    media_dir: Path = MEDIA_DIR
    db_path: Path = DATA_DIR / "mogan_home.db"
    secret_key: str = field(default_factory=_secret_key)

    #: 会话有效期（天）
    session_days: int = _int("MOGAN_SESSION_DAYS", 14)
    #: 上传上限（MB），语音/视频寄语
    max_upload_mb: int = _int("MOGAN_MAX_UPLOAD_MB", 64)
    #: 留言墙是否默认需要审核（对外门户建议开启）
    wall_require_review: bool = _bool("MOGAN_WALL_REVIEW", True)
    #: 是否允许未登录访客在留言墙留言（伙伴/外部朋友寄语）
    wall_allow_guest: bool = _bool("MOGAN_WALL_GUEST", True)

    #: SSH 聊天室
    ssh_enabled: bool = _bool("MOGAN_SSH_ENABLED", True)
    ssh_host: str = os.environ.get("MOGAN_SSH_HOST", "127.0.0.1")
    ssh_port: int = _int("MOGAN_SSH_PORT", 2222)
    ssh_host_key: Path = DATA_DIR / "ssh_host_key"

    #: 是否允许公开注册（内部团队门户默认允许）
    allow_registration: bool = _bool("MOGAN_ALLOW_REGISTRATION", True)

    #: 部署在反向代理后面时，信任 X-Forwarded-* 头
    trust_proxy: bool = _bool("MOGAN_TRUST_PROXY", False)

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.media_dir.mkdir(parents=True, exist_ok=True)


settings = Settings()
settings.ensure_dirs()
