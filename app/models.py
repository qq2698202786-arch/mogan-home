"""请求/响应模型。

集中在一处的好处：前端只要看这个文件就知道字段名，后端改字段时类型检查会
立刻报错。所有可选字段都用 None 默认，避免"空字符串 vs 缺失"的二义性。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

Level = Literal["info", "important", "urgent"]
WallKind = Literal["text", "audio", "video"]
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


class UserOut(BaseModel):
    id: int
    username: str
    display_name: str
    role: str
    avatar_hue: int
    bio: str | None = None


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
