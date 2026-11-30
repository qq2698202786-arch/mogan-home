"""广播投递适配器。

设计要点：**通道是可插拔的适配器，不是 if/else**。新增一个通道（企业微信、
邮件、钉钉……）只需：

    1. 继承 BroadcastProvider，实现 async send()
    2. 在 PROVIDERS 里注册

就完成接入，不需要改路由、数据库或前端。这是"易拓展"的关键。

一条重要原则：**未配置的通道必须报 skipped，而不是悄悄当成功**。
短信没有网关、Webhook 没有地址时，如果返回 sent，运营会以为通知已经发出去了——
这是最危险的一类假成功。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, ClassVar

import httpx

from ..config import settings
from ..db import get_db, load_json, query_all, query_one
from ..events import emit

logger = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(8.0, connect=5.0)


@dataclass(frozen=True)
class DeliveryResult:
    status: str  # sent | failed | skipped
    detail: str = ""


class BroadcastProvider:
    """投递通道基类。"""

    key: ClassVar[str] = ""
    kind: ClassVar[str] = "inapp"

    def __init__(self, config: dict[str, Any], name: str = "") -> None:
        self.config = config
        self.name = name or self.key

    async def send(self, message: dict[str, Any], target: str | None) -> DeliveryResult:
        raise NotImplementedError

    #: 是否具备投递所需的最小配置
    def configured(self) -> bool:
        return True


class InAppProvider(BroadcastProvider):
    """站内广播：写一条实时事件，前端弹出通知条。"""

    key = "inapp"
    kind = "inapp"

    async def send(self, message: dict[str, Any], target: str | None) -> DeliveryResult:
        await emit(
            "broadcast",
            {
                "id": message["id"],
                "title": message["title"],
                "body": message["body"],
                "level": message["level"],
            },
        )
        return DeliveryResult("sent", "站内已推送")


class WebhookProvider(BroadcastProvider):
    """通用 Webhook，兼容钉钉 / 飞书 / Slack 的文本消息格式。

    配置示例：
        {"url": "https://open.feishu.cn/...", "format": "feishu", "secret": "可选"}
    """

    key = "webhook"
    kind = "im"

    #: 各平台文本消息的包装格式不同，统一在这里转换
    _BUILDERS: ClassVar[dict[str, Callable[[str, str], dict[str, object]]]] = {
        "feishu": lambda t, b: {
            "msg_type": "text",
            "content": {"text": f"{t}\n{b}"},
        },
        "dingtalk": lambda t, b: {
            "msgtype": "text",
            "text": {"content": f"{t}\n{b}"},
        },
        "slack": lambda t, b: {"text": f"*{t}*\n{b}"},
        "generic": lambda t, b: {"title": t, "text": b},
    }

    def configured(self) -> bool:
        return bool(self.config.get("url"))

    async def send(self, message: dict[str, Any], target: str | None) -> DeliveryResult:
        url = target or self.config.get("url")
        if not url:
            return DeliveryResult("skipped", "未配置 Webhook 地址（config.url 为空）")
        fmt = str(self.config.get("format", "generic")).lower()
        build = self._BUILDERS.get(fmt, self._BUILDERS["generic"])

        payload = build(message["title"], message["body"])
        headers = {"Content-Type": "application/json"}
        if token := self.config.get("token"):
            headers["Authorization"] = f"Bearer {token}"

        try:
            async with httpx.AsyncClient(timeout=TIMEOUT) as client:
                resp = await client.post(url, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            return DeliveryResult("failed", f"网络错误：{exc.__class__.__name__}")
        if resp.status_code >= 300:
            return DeliveryResult("failed", f"HTTP {resp.status_code}")
        return DeliveryResult("sent", f"HTTP {resp.status_code}")


class SmsProvider(BroadcastProvider):
    """短信：通过可配置的 HTTP 网关发送。

    这里刻意不绑定某一家短信服务商——各家签名、模板、参数名都不一样。
    运营在后台填 url / method / body 模板即可对接任意网关：

        {"url": "https://sms.example.com/send", "method": "POST",
         "token": "xxx",
         "body": {"phone": "{target}", "content": "【莫干地球】{title}：{body}"}}

    占位符：{target} 手机号、{title} 标题、{body} 正文。
    """

    key = "sms"
    kind = "sms"

    def configured(self) -> bool:
        return bool(self.config.get("url")) and bool(self.config.get("body"))

    async def send(self, message: dict[str, Any], target: str | None) -> DeliveryResult:
        if not target:
            return DeliveryResult("skipped", "订阅者未填写手机号")
        if not self.configured():
            return DeliveryResult("skipped", "短信网关未配置（config.url / body 为空）")

        url = str(self.config["url"])
        method = str(self.config.get("method", "POST")).upper()
        template = self.config.get("body") or {}

        def render(value: Any) -> Any:
            if isinstance(value, str):
                return (
                    value.replace("{target}", target)
                    .replace("{title}", str(message["title"]))
                    .replace("{body}", str(message["body"]))
                )
            if isinstance(value, dict):
                return {k: render(v) for k, v in value.items()}
            if isinstance(value, list):
                return [render(v) for v in value]
            return value

        payload = render(template)
        headers = {"Content-Type": "application/json"}
        if token := self.config.get("token"):
            headers["Authorization"] = f"Bearer {token}"

        try:
            async with httpx.AsyncClient(timeout=TIMEOUT) as client:
                resp = await client.request(method, url, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            return DeliveryResult("failed", f"网络错误：{exc.__class__.__name__}")
        if resp.status_code >= 300:
            return DeliveryResult("failed", f"HTTP {resp.status_code}")
        return DeliveryResult("sent", f"HTTP {resp.status_code}")


PROVIDERS: dict[str, type[BroadcastProvider]] = {
    p.key: p for p in (InAppProvider, WebhookProvider, SmsProvider)
}

#: 通道"种类"到默认实现的映射。
#:
#: 必须区分 key 与 kind：key 是运营自定义的标识（如 "wecom"、"hook"），
#: kind 才是协议种类（inapp / im / sms）。只按 kind 查表会让自定义通道
#: 落到"未知类型"，只按 key 查表则要求 key 必须叫 webhook/sms。
KIND_DEFAULT: dict[str, type[BroadcastProvider]] = {
    "inapp": InAppProvider,
    "im": WebhookProvider,
    "sms": SmsProvider,
}


def provider_class(row: dict[str, Any]) -> type[BroadcastProvider] | None:
    """先认 key（内置通道），再按 kind 回落（自定义通道）。"""
    return PROVIDERS.get(row["key"]) or KIND_DEFAULT.get(row["kind"])


def _provider_for(row: dict[str, Any]) -> BroadcastProvider | None:
    cls = provider_class(row)
    if cls is None:
        # 数据库里有未知通道类型：不静默忽略，交给调用方记为 failed
        return None
    return cls(load_json(row.get("config"), {}), name=row.get("name") or row["key"])


def list_channels() -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = query_all(conn, "SELECT * FROM broadcast_channels ORDER BY id")
    for row in rows:
        row["config"] = load_json(row.get("config"), {})
        row["enabled"] = bool(row["enabled"])
        provider = _provider_for(row)
        row["configured"] = bool(provider and provider.configured())
        row["kind_of_provider"] = provider.kind if provider else "unknown"
    return rows


def subscribers_of(channel_key: str) -> list[dict[str, Any]]:
    with get_db() as conn:
        return query_all(
            conn,
            """SELECT s.user_id, s.target, u.display_name
               FROM broadcast_subscriptions s JOIN users u ON u.id = s.user_id
               WHERE s.channel_key = ?""",
            (channel_key,),
        )


async def dispatch(message: dict[str, Any], channel_keys: list[str]) -> list[dict[str, Any]]:
    """把一条广播投递到多个通道，返回每个通道的结果。

    单通道失败不会中断其他通道——广播的价值在于"至少有一条送到"。
    """
    results: list[dict[str, Any]] = []
    with get_db() as conn:
        rows = {row["key"]: row for row in query_all(conn, "SELECT * FROM broadcast_channels")}

    for key in channel_keys:
        row = rows.get(key)
        if row is None:
            results.append({"channel_key": key, "status": "failed", "detail": "通道不存在"})
            continue
        if not row["enabled"]:
            results.append({"channel_key": key, "status": "skipped", "detail": "通道已停用"})
            continue

        provider = _provider_for(row)
        if provider is None:
            results.append(
                {"channel_key": key, "status": "failed", "detail": f"未知的通道类型 {row['kind']}"}
            )
            continue

        if not provider.configured():
            results.append(
                {"channel_key": key, "status": "skipped", "detail": "通道未完成配置，未发送"}
            )
            continue

        targets = subscribers_of(key)
        if not targets and provider.kind != "inapp":
            results.append({"channel_key": key, "status": "skipped", "detail": "没有订阅者"})
            continue

        # 站内通道面向所有登录用户，只需发一次；外部通道按订阅者逐个发
        attempts = targets if provider.kind != "inapp" else [None]
        outcomes: list[DeliveryResult] = []
        for sub in attempts:
            target = sub["target"] if sub else None
            try:
                outcomes.append(await provider.send(message, target))
            except Exception as exc:
                logger.exception("channel %s delivery crashed", key)
                outcomes.append(DeliveryResult("failed", exc.__class__.__name__))

        failed = [o for o in outcomes if o.status == "failed"]
        sent = [o for o in outcomes if o.status == "sent"]
        if failed and not sent:
            status = "failed"
        elif failed:
            status = "partial"
        elif sent:
            status = "sent"
        else:
            status = "skipped"

        detail_bits = [o.detail for o in outcomes if o.detail]
        # 同一通道内大量订阅者时，只展示前几条理由，避免日志爆炸
        detail = "; ".join(dict.fromkeys(detail_bits[:3]))
        if len(outcomes) > 1:
            detail = f"{sent.__len__()}/{len(outcomes)} 成功" + (f"；{detail}" if detail else "")

        results.append({"channel_key": key, "status": status, "detail": detail})

    return results


def send_test(channel_key: str) -> dict[str, Any]:
    """后台"测试通道"用：给管理员自己发一条，验证配置是否正确。"""
    with get_db() as conn:
        row = query_one(conn, "SELECT * FROM broadcast_channels WHERE key = ?", (channel_key,))
    if row is None:
        return {"channel_key": channel_key, "status": "failed", "detail": "通道不存在"}
    provider = _provider_for(row)
    if provider is None:
        return {"channel_key": channel_key, "status": "failed", "detail": "未知通道类型"}

    message = {
        "id": 0,
        "title": "【测试】莫干地球之家广播通道验证",
        "body": f"这是一条来自 {settings.app_name} 的测试消息，收到即表示通道配置正确。",
        "level": "info",
    }
    import asyncio

    result = asyncio.run(provider.send(message, None))
    return {"channel_key": channel_key, "status": result.status, "detail": result.detail}
