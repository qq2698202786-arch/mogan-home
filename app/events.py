"""进程内事件总线。

用途：把"有人发了留言 / 新动态 / 广播 / 聊天消息"推送给所有在线订阅者。
WebSocket 与 SSE 都从这里取事件，SSH 聊天室也订阅同一个总线——
**一条总线，三种终端**，避免三套推送逻辑各自演化。

局限（写清楚，不假装是消息队列）：
  · 只在单进程内有效。多副本部署时需要换成 Redis pub/sub 或 NATS，
    接口保持不变（publish/subscribe 两个方法），替换成本很低。
  · 不保证投递。慢消费者队列满了会丢事件——前端靠"重新拉取列表"兜底，
    这对门户场景是可接受的；如果你需要严格不丢，改用持久化队列。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from typing import Any

logger = logging.getLogger(__name__)

#: 每个订阅者的缓冲上限。超过就丢最旧的，保证慢客户端不拖垮发布方。
QUEUE_SIZE = 256


class EventBus:
    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._lock = asyncio.Lock()

    async def publish(self, event: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self._subscribers)
        for queue in targets:
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                # 慢消费者：丢掉最旧的一条再放新的，避免整个广播被阻塞
                with contextlib.suppress(asyncio.QueueEmpty):
                    queue.get_nowait()
                with contextlib.suppress(asyncio.QueueFull):
                    queue.put_nowait(event)

    @contextlib.asynccontextmanager
    async def subscription(self) -> AsyncIterator[asyncio.Queue[dict[str, Any]]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=QUEUE_SIZE)
        async with self._lock:
            self._subscribers.add(queue)
        try:
            yield queue
        finally:
            async with self._lock:
                self._subscribers.discard(queue)

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)


bus = EventBus()


async def emit(kind: str, payload: dict[str, Any]) -> None:
    """发布一个事件。kind 用于前端分流，例如 'wall.post'。"""
    await bus.publish({"type": kind, "payload": payload})
