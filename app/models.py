"""请求/响应模型。

集中在一处的好处：前端只要看这个文件就知道字段名，后端改字段时类型检查会
立刻报错。所有可选字段都用 None 默认，避免"空字符串 vs 缺失"的二义性。
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

Level = Literal["info", "important", "urgent"]
WallKind = Literal["text", "image", "audio", "video"]
Role = Literal["member", "moderator", "admin", "superadmin"]
AccountStatus = Literal["active", "muted", "banned"]
PostStatus = Literal["pending", "approved", "hidden"]


# ── 账户 ─────────────────────────────────────────────────────────────────


class RegisterIn(BaseModel):
    username: str = Field(min_length=2, max_length=32)
    password: str = Field(min_length=8, max_length=128)
    display_name: str = Field(min_length=1, max_length=32)
    email: str | None = Field(default=None, max_length=120)

    @field_validator("username")
    @classmethod
    def _username_charset(cls, v: str) -> str:
        allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.")
        if not set(v) <= allowed:
            raise ValueError("用户名只能包含字母、数字、下划线、点和连字符")
        return v


class LoginIn(BaseModel):
    username: str
    password: str


class ProfileIn(BaseModel):
    """个人中心：修改自己的显示名与签名。用户名是登录标识，不在此修改。"""

    display_name: str | None = Field(default=None, min_length=1, max_length=32)
    bio: str | None = Field(default=None, max_length=200)


class UserOut(BaseModel):
    id: int
    username: str
    display_name: str
    role: str
    avatar_hue: int
    #: 自定义头像地址（/media/<文件名>）；为空时前端用显示名首字生成头像
    avatar_url: str | None = None
    bio: str | None = None
    status: str = "active"
    #: 前端据此决定显示哪些管理入口；真正的校验始终在服务端
    permissions: list[str] = Field(default_factory=list)


# ── 产品动态 ─────────────────────────────────────────────────────────────


class UpdateIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    summary: str = Field(min_length=1, max_length=300)
    body: str = Field(default="", max_length=20000)
    version: str | None = Field(default=None, max_length=40)
    tags: list[str] = Field(default_factory=list, max_length=8)
    status: Literal["draft", "published"] = "draft"
    slug: str | None = Field(default=None, max_length=80)


# ── 留言墙 ───────────────────────────────────────────────────────────────


class WallTextIn(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    mood: str | None = Field(default=None, max_length=16)
    guest_name: str | None = Field(default=None, max_length=24)


class WallModerateIn(BaseModel):
    status: PostStatus


# ── 论坛 ─────────────────────────────────────────────────────────────────


class ThreadIn(BaseModel):
    category_id: int
    title: str = Field(min_length=2, max_length=120)
    body: str = Field(min_length=1, max_length=20000)


class ReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=20000)


# ── 广播 ─────────────────────────────────────────────────────────────────


class BroadcastIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=4000)
    level: Level = "info"
    channels: list[str] = Field(default_factory=lambda: ["inapp"])
    send_now: bool = False


class SubscriptionIn(BaseModel):
    channel_key: str
    target: str | None = Field(default=None, max_length=200)
    enabled: bool = True


class ChannelIn(BaseModel):
    """管理员新增/修改投递通道。"""

    key: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,31}$")
    name: str = Field(min_length=1, max_length=40)
    kind: Literal["inapp", "im", "sms"]
    config: dict = Field(default_factory=dict)
    enabled: bool = True


# ── 聊天 ─────────────────────────────────────────────────────────────────


class ChatIn(BaseModel):
    body: str = Field(min_length=1, max_length=1000)
    room: str = Field(default="lobby", max_length=32)


# ── 管理台 ───────────────────────────────────────────────────────────────


class MemberPatchIn(BaseModel):
    role: Role | None = None
    status: AccountStatus | None = None
    display_name: str | None = Field(default=None, min_length=1, max_length=32)


class MemberCreateIn(RegisterIn):
    role: Role = "member"


class GeoIn(BaseModel):
    """手工校正成员位置。lat/lon 都为空表示清除，回到按 IP 解析。"""

    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    city: str | None = Field(default=None, max_length=40)


class WallBatchIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=200)
    action: Literal["approve", "hide", "delete"]


class CategoryIn(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$")
    name: str = Field(min_length=1, max_length=40)
    description: str | None = Field(default=None, max_length=200)
    sort: int = 0


class SettingsIn(BaseModel):
    values: dict[str, bool]


class ContentIn(BaseModel):
    #: 键 → 新值；null 表示恢复默认。类型与长度由 services/content.py 按字段校验
    values: dict[str, Any]
