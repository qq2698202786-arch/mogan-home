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

    #: 终端聊天室显示时间用的时区（库里一律存 UTC）。容器默认是 UTC，所以单独配置
    timezone: str = os.environ.get("MOGAN_TZ", "Asia/Shanghai")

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
    #: 页面上展示给用户的 SSH 地址与端口。容器里监听的是 0.0.0.0、端口也可能被
    #: 映射成别的值，直接展示监听地址会让人去连 0.0.0.0。留空时自动推断。
    ssh_public_host: str = os.environ.get("MOGAN_SSH_PUBLIC_HOST", "")
    ssh_public_port: int = _int("MOGAN_SSH_PUBLIC_PORT", 0)

    def ssh_display(self) -> tuple[str, int]:
        """(主机, 端口)：显式配置 > 监听地址（非通配时）> PUBLIC_URL 的主机名。"""
        from urllib.parse import urlparse

        host = self.ssh_public_host
        if not host:
            # 这里是"判断是否通配"，不是绑定——S104 不适用
            wildcard = self.ssh_host in {"0.0.0.0", "::", ""}  # noqa: S104
            fallback = urlparse(self.public_url).hostname or "127.0.0.1"
            host = fallback if wildcard else self.ssh_host
        return host, self.ssh_public_port or self.ssh_port

    #: 是否允许公开注册（内部团队门户默认允许）
    allow_registration: bool = _bool("MOGAN_ALLOW_REGISTRATION", True)

    #: 部署在反向代理后面时，信任 X-Forwarded-* 头
    trust_proxy: bool = _bool("MOGAN_TRUST_PROXY", False)

    #: 聊天室地图：按登录 IP 解析城市级位置。三种来源按顺序尝试：
    #:   1. 内网 / 本机地址 → 视为"在办公室"，落在 geo_home；
    #:   2. MaxMind GeoLite2-City.mmdb（需 pip install maxminddb）→ 完全离线；
    #:   3. HTTP 接口模板（如 https://ipwho.is/{ip}）→ **会把成员 IP 发给第三方**，
    #:      默认关闭，启用前请确认符合团队的隐私要求。
    #: 都没有配置时，公网 IP 的成员只是不出现在地图上，聊天不受影响。
    geoip_db: str = os.environ.get("MOGAN_GEOIP_DB", "")
    geoip_url: str = os.environ.get("MOGAN_GEOIP_URL", "")
    #: 内网用户在地图上的位置："纬度,经度,名称"。默认莫干山。
    geo_home: str = os.environ.get("MOGAN_GEO_HOME", "30.56,119.87,莫干山")

    #: 娱乐中心（#/games）开关与多人联机游戏服务端口 / 自定义地址
    games_enabled: bool = _bool("MOGAN_GAMES_ENABLED", True)
    game_cs16_port: int = _int("MOGAN_GAME_CS16_PORT", 27016)
    game_cs16_url: str = os.environ.get("MOGAN_GAME_CS16_URL", "")
    game_scribblers_port: int = _int("MOGAN_GAME_SCRIBBLERS_PORT", 8091)
    game_scribblers_url: str = os.environ.get("MOGAN_GAME_SCRIBBLERS_URL", "")
    game_tosios_port: int = _int("MOGAN_GAME_TOSIOS_PORT", 8092)
    game_tosios_url: str = os.environ.get("MOGAN_GAME_TOSIOS_URL", "")
    #: 麻将、斗地主与掼蛋共用的桌游服务（构建与部署见 deploy/tabletop/）
    game_tabletop_port: int = _int("MOGAN_GAME_TABLETOP_PORT", 8093)
    game_tabletop_url: str = os.environ.get("MOGAN_GAME_TABLETOP_URL", "")
    #: 在线探测打到哪台主机的服务端口（MOGAN_GAME_*_PORT）。游戏经反代暴露时
    #: （URL 是 /arcade/... 或反代端口）设为 127.0.0.1；留空则沿用 URL 的主机与端口。
    games_probe_host: str = os.environ.get("MOGAN_GAMES_PROBE_HOST", "").strip()

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.media_dir.mkdir(parents=True, exist_ok=True)


settings = Settings()
settings.ensure_dirs()
