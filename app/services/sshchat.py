"""SSH 终端聊天室。

设计：
    ssh -p 2222 <用户名>@<主机>

用门户的**同一套账号口令**认证（不另建一套用户体系）。连上后进入行编辑器，
输入的文字经 chat.post_message 落库并广播——和网页聊天室是同一个房间，
只是终端不同。

为什么自己实现行编辑而不是用 readline：
  SSH 连上来时客户端已把终端设为 raw 模式，服务端拿到的就是逐字节流。
  自带的行编辑（退格、Ctrl-U、Ctrl-D）不复杂，而且可以精确控制回显，
  避免"字符打两遍"这种经典问题。

安全：
  · 只走密码认证，公钥认证未启用（避免用户上传任意公钥）；
  · 用户名不存在时同样走一次口令校验，减少时序差异带来的账号枚举；
  · 限流：同一连接每秒最多 5 条，防止刷屏拖垮广播总线。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import unicodedata
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from typing import Any

import asyncssh

from ..config import settings
from ..db import get_db, query_one
from ..security import verify_password
from . import chat, geo, mentions

logger = logging.getLogger(__name__)

BANNER = r"""
  __  __  ___   ___   _   _   _
 |  \/  |/ _ \ / __| /_\ | \ | |
 | |\/| | (_) | (_ |/ _ \|  \| |
 |_|  |_|\___/ \___/_/ \_\_| \_|   莫干地球之家 · 终端聊天室
"""

HELP = """可用命令：
  /help            显示本帮助
  /who             查看最近发言的人
  /history [n]     显示最近 n 条消息（默认 20）
  /quit 或 Ctrl-D  离开
其余输入直接作为消息发送，回车发出。"""

RESET = "\x1b[0m"
DIM = "\x1b[2m"
GREEN = "\x1b[32m"
CYAN = "\x1b[36m"
YELLOW = "\x1b[33m"
PROMPT_SEP = " › "


def _zone() -> tzinfo:
    """显示用时区。找不到时区数据库（精简镜像可能没有 tzdata）时，
    上海退回固定 +08:00，其他退回本机时区，而不是让会话报错。"""
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(settings.timezone)
    except Exception:  # ZoneInfoNotFoundError / ValueError 等
        if settings.timezone in ("Asia/Shanghai", "Asia/Chongqing", "PRC"):
            return timezone(timedelta(hours=8))
        return datetime.now().astimezone().tzinfo or UTC


def format_stamp(created_at: str | None, now: datetime | None = None) -> str:
    """消息时间戳：今天的只显示 时:分:秒，更早的带上 月-日。"""
    if not created_at:
        return "--:--:--"
    try:
        dt = datetime.fromisoformat(created_at)
    except ValueError:
        return created_at[11:19]
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    zone = _zone()
    local = dt.astimezone(zone)
    today = (now or datetime.now(UTC)).astimezone(zone).date()
    return local.strftime("%H:%M:%S" if local.date() == today else "%m-%d %H:%M")


def text_width(text: str) -> int:
    """整段文本在终端上占的列数（按字素簇计算宽字符与表情）。"""
    total = 0
    rest = text
    while rest:
        rest, cluster = pop_grapheme(rest)
        total += display_width(cluster)
    return total

ZWJ = "\u200d"


def _is_extend(ch: str) -> bool:
    """不单独占位、附着在前一个字符上的码点：组合符、变体选择符、肤色、标签字符。"""
    cp = ord(ch)
    return bool(
        unicodedata.combining(ch)
        or ch in "\ufe0e\ufe0f" + ZWJ
        or 0x1F3FB <= cp <= 0x1F3FF  # 肤色修饰
        or 0xE0020 <= cp <= 0xE007F  # 旗帜标签序列
    )


def _is_regional(ch: str) -> bool:
    return 0x1F1E6 <= ord(ch) <= 0x1F1FF  # 两个区域指示符组成一面国旗


def pop_grapheme(text: str) -> tuple[str, str]:
    """删掉末尾一个"用户眼里的字符"，返回 (剩余, 被删部分)。

    不能简单 text[:-1]：👍🏽 是两个码点、👨‍👩‍👧 是五个、🇨🇳 是两个，
    逐码点删会留下半个表情，终端上显示成乱码方块。
    """
    i = len(text)
    while i > 0 and _is_extend(text[i - 1]):
        i -= 1
    if i > 0:
        i -= 1
    if i > 0 and _is_regional(text[i]) and _is_regional(text[i - 1]):
        i -= 1
    # ZWJ 序列：连接符前面的整个字符一起删
    while i > 0 and text[i - 1] == ZWJ:
        i -= 1
        while i > 0 and _is_extend(text[i - 1]):
            i -= 1
        if i > 0:
            i -= 1
    return text[:i], text[i:]


def display_width(cluster: str) -> int:
    """一个字符簇在终端里占几列：中日韩文字与表情占 2 列，其余 1 列。"""
    if not cluster or all(_is_extend(c) for c in cluster):
        return 0
    if "\ufe0f" in cluster or any(unicodedata.east_asian_width(c) in "WF" for c in cluster):
        return 2
    return 1


class SSHServer(asyncssh.SSHServer):
    """认证：用户名 + 门户口令。"""

    def begin_auth(self, username: str) -> bool:
        self._username = username
        return True

    def password_auth_supported(self) -> bool:
        return True

    def validate_password(self, username: str, password: str) -> bool:
        user = _lookup_user(username)
        if user is None:
            # 走一次等价耗时的哈希校验，避免"用户不存在时立刻返回"的时序特征
            verify_password(password, "pbkdf2_sha256$240000$AAAAAAAAAAAAAAAAAAAAAA==$AAAA")
            return False
        # 先校验口令再看状态：停用账号与口令错误对外表现一致，不泄露账号是否存在
        return verify_password(password, user["password_hash"]) and user["status"] != "banned"


def _lookup_user(username: str) -> dict[str, Any] | None:
    with get_db() as conn:
        return query_one(
            conn,
            "SELECT id, username, display_name, password_hash, status "
            "FROM users WHERE username = ?",
            (username,),
        )


class ChatSession:
    """单个 SSH 连接的状态与 IO。"""

    def __init__(self, process: asyncssh.SSHServerProcess, user: dict[str, Any]) -> None:
        self.process = process
        self.user = user
        self.buffer = ""
        self.queue: asyncio.Queue[dict[str, Any]] | None = None
        self._windows: list[float] = []
        self._closed = False
        self._escape = 0  # 0 普通 / 1 收到 ESC / 2 处于 CSI 序列中
        self._last_cr = False

    # ── 输出 ────────────────────────────────────────────────────────────
    def write(self, text: str) -> None:
        """终端处于 raw 模式，裸 \\n 只换行不回车，多行文字会逐行向右"错位"
        （MOGAN 字符画就是这样乱掉的）。这里统一把换行规范成 \\r\\n。"""
        if not self._closed:
            self.process.stdout.write(text.replace("\r\n", "\n").replace("\n", "\r\n"))

    def _prompt_text(self) -> str:
        return f"{CYAN}{self.user['display_name']}{RESET}{PROMPT_SEP}"

    def prompt(self) -> None:
        self.write("\r\n" + self._prompt_text())

    def _clear_input(self, buffer: str | None = None) -> None:
        """抹掉当前输入行（含因过长而折行的部分），光标回到该行行首。"""
        typed = self.buffer if buffer is None else buffer
        try:
            cols = int(self.process.get_terminal_size()[0]) or 80
        except Exception:  # 无 PTY 时取不到窗口大小
            cols = 80
        used = text_width(self.user["display_name"] + PROMPT_SEP) + text_width(typed)
        # 恰好写满一行时终端延迟换行，光标仍在上一行行尾
        rows_up = (used - 1) // cols if used else 0
        self.write("\r" + (f"\x1b[{rows_up}A" if rows_up else "") + "\x1b[J")

    def line_in(self, text: str) -> None:
        """收到别人消息时，先清掉当前输入行，打印消息，再恢复输入行。"""
        self._clear_input()
        self.write(text + "\r\n")
        self.write(self._prompt_text() + self.buffer)

    def render_message(self, msg: dict[str, Any], *, self_echo: bool = False) -> str:
        stamp = format_stamp(msg.get("created_at"))
        name = msg.get("display_name") or "?"
        # 只有终端来源才加标记；网页来源不加，避免输出多余的空样式序列
        suffix = f"{DIM} · ssh{RESET}" if msg.get("source") == "ssh" else ""
        color = GREEN if self_echo or name == self.user["display_name"] else YELLOW
        body = str(msg.get("body") or "")
        me_key = (self.user.get("username") or "").lower()
        mentioned_me = False

        def _highlight(match: Any) -> str:
            nonlocal mentioned_me
            raw = match.group(1)
            cleaned = raw.rstrip(".")
            trail = raw[len(cleaned) :]
            if me_key and cleaned.lower() == me_key:
                mentioned_me = True
                return f"\x1b[1;35m@{cleaned}{RESET}{trail}"
            return match.group(0)

        rendered_body = mentions.MENTION_RE.sub(_highlight, body)
        should_bell = mentioned_me and not self_echo and msg.get("author_id") != self.user["id"]
        bell = "\a" if should_bell else ""
        return f"{bell}{DIM}{stamp}{RESET} {color}{name}{RESET}{suffix}: {rendered_body}"

    # ── 生命周期 ────────────────────────────────────────────────────────
    async def run(self) -> None:
        # 不需要 set_echo(False)：行编辑器已关闭，服务端本就不会自动回显，回显全由 _read_input 负责
        self.write(BANNER)
        name = self.user["display_name"]
        self.write(f"{DIM}已以 {name} 身份加入 #lobby。输入 /help 查看命令。{RESET}\r\n")

        for msg in chat.recent("lobby", 12):
            self.write(self.render_message(msg) + "\r\n")
        self.prompt()

        async with chat_bus() as queue:
            self.queue = queue
            reader = asyncio.create_task(self._read_input())
            pusher = asyncio.create_task(self._push_messages())
            try:
                done, pending = await asyncio.wait(
                    {reader, pusher}, return_when=asyncio.FIRST_COMPLETED
                )
                for task in pending:
                    task.cancel()
                for task in done:
                    # 只吞普通异常；BaseException（如 KeyboardInterrupt）必须继续上抛
                    with contextlib.suppress(Exception):
                        task.result()
            finally:
                for task in (reader, pusher):
                    task.cancel()
                self._closed = True
                # 连接断开时把残留任务收干净，避免"Task was destroyed"噪音
                for task in (reader, pusher):
                    with contextlib.suppress(BaseException):
                        await task

    def _erase(self, removed: str) -> None:
        """在终端上抹掉刚删掉的字符：按显示宽度退格，宽字符要退两格。"""
        rest = removed
        widths = []
        while rest:
            rest, cluster = pop_grapheme(rest)
            widths.append(display_width(cluster))
        cols = sum(widths)
        if cols:
            self.write("\b" * cols + " " * cols + "\b" * cols)

    async def _read_input(self) -> None:
        """逐键处理（服务端关闭了 asyncssh 自带的行编辑器，见 start_server）。

        每个可见字符立即回显，所以用户看到的就是正在输入的内容；
        asyncssh 以 utf-8 增量解码，多字节的中文与表情不会被拆成半个。
        """
        while not self._closed:
            data = await self.process.stdin.read(256)
            if not data:
                return
            if isinstance(data, bytes):
                data = data.decode("utf-8", "replace")
            echo = []
            for ch in data:
                # 方向键等转义序列（ESC [ A …）整段忽略，否则 "[A" 会被当成文字
                if self._escape == 1:
                    self._escape = 2 if ch in "[O" else 0
                    continue
                if self._escape == 2:
                    if "\x40" <= ch <= "\x7e":
                        self._escape = 0
                    continue
                if ch == "\x1b":
                    self._escape = 1
                    continue
                # 有的终端回车发 "\r\n"：吞掉紧跟在 \r 后面的 \n，避免多出一个空行
                if ch == "\n" and self._last_cr:
                    self._last_cr = False
                    continue
                self._last_cr = ch == "\r"

                # 控制键之前先把攒着的回显写出去，保证屏幕顺序与按键顺序一致
                if echo and ch in "\r\n\x03\x04\x15\x7f\b":
                    self.write("".join(echo))
                    echo = []
                if ch == "\x04":  # Ctrl-D
                    return
                if ch == "\x03":  # Ctrl-C
                    self.write("^C\r\n")
                    self.buffer = ""
                    self.prompt()
                    continue
                if ch in "\r\n":
                    if await self._submit():
                        return
                    continue
                if ch in ("\x7f", "\b"):
                    if self.buffer:
                        self.buffer, removed = pop_grapheme(self.buffer)
                        self._erase(removed)
                    continue
                if ch == "\x15":  # Ctrl-U 清行
                    self._erase(self.buffer)
                    self.buffer = ""
                    continue
                if ch < " ":
                    continue
                if len(self.buffer) >= 1000:  # 与网页端同一上限，超出的字不再接收
                    continue
                self.buffer += ch
                echo.append(ch)
            if echo:
                self.write("".join(echo))

    async def _submit(self) -> bool:
        """处理一行输入，返回 True 表示本次会话应当结束。"""
        typed = self.buffer
        text = typed.strip()
        self.buffer = ""
        if not text:
            self.prompt()
            return False
        if text.startswith("/"):
            should_quit = await self._command(text)
            if not should_quit:
                self.prompt()
            return should_quit
        if not self._allow():
            self.write(f"\r\n{DIM}发送太快了，请稍等一秒。{RESET}")
            self.prompt()
            return False
        # 每条消息都重读状态：会话期间被禁言 / 停用，下一条立即生效
        fresh = _lookup_user(self.user["username"])
        if fresh is None or fresh["status"] == "banned":
            self.write(f"\r\n{DIM}账号已停用，会话结束。{RESET}\r\n")
            return True
        if fresh["status"] == "muted":
            self.write(f"\r\n{DIM}你已被管理员禁言，暂时不能发言。{RESET}")
            self.prompt()
            return False

        payload = chat.post_message(
            room="lobby",
            display_name=self.user["display_name"],
            body=text,
            source="ssh",
            author_id=self.user["id"],
        )
        # 回车后把输入行替换成带时间戳的正式消息，显示在上方；下面是新的空输入行。
        # 自己发的消息由本地回显，不再从总线重复收到。
        self._clear_input(typed)
        self.write(self.render_message(payload["message"], self_echo=True) + "\r\n")
        self.write(self._prompt_text())
        await chat.publish_message(payload["message"])
        return False

    def _allow(self) -> bool:
        now = time.monotonic()
        self._windows = [t for t in self._windows if now - t < 1.0]
        if len(self._windows) >= 5:
            return False
        self._windows.append(now)
        return True

    async def _command(self, text: str) -> bool:
        """执行斜杠命令，返回 True 表示退出会话。

        这里**绝对不能** raise SystemExit：这个协程跑在 uvicorn 的事件循环里，
        BaseException 冒泡到 loop 会直接终止整个进程——任何一个用户敲 /quit
        都能把门户关掉。只能用普通返回值表达"结束本次会话"。
        """
        name, _, arg = text.partition(" ")
        if name in ("/quit", "/exit", "/q"):
            self.write("\r\n再见。\r\n")
            return True
        if name == "/help":
            self.write("\r\n" + HELP + "\r\n")
            return False
        if name == "/who":
            names = chat.who_spoke_recently()
            self.write("\r\n" + (", ".join(names) if names else "（暂无）") + "\r\n")
            return False
        if name == "/history":
            try:
                limit = max(1, min(int(arg.strip() or 20), 100))
            except ValueError:
                limit = 20
            self.write("\r\n")
            for msg in chat.recent("lobby", limit):
                self.write(self.render_message(msg) + "\r\n")
            return False
        self.write(f"\r\n{DIM}未知命令 {name}，输入 /help 查看帮助。{RESET}\r\n")
        return False

    async def _push_messages(self) -> None:
        if self.queue is None:  # 防御：正常流程里 run() 一定先设置好
            return
        while not self._closed:
            event = await self.queue.get()
            if event.get("type") != "chat.message":
                continue
            msg = event.get("payload") or {}
            if msg.get("source") == "ssh" and msg.get("author_id") == self.user["id"]:
                continue  # 自己发的已本地回显
            self.line_in(self.render_message(msg))


def chat_bus():
    """从事件总线取一个订阅（单独函数便于将来替换为 Redis）。"""
    from ..events import bus

    return bus.subscription()


async def handle_process(process: asyncssh.SSHServerProcess) -> None:
    """SSH 会话入口。"""
    # encoding='utf-8' 已在 create_server 指定，这里拿到的就是 str
    username = process.get_extra_info("username")
    if isinstance(username, bytes):
        username = username.decode("utf-8", "replace")
    user = _lookup_user(username) if username else None
    if user is None:
        # 正常情况下走不到这里：认证阶段已经拒绝。留作防御。
        process.stdout.write("账号不存在。\r\n")
        process.exit(1)
        return

    peer = process.get_extra_info("peername")
    if peer:
        # 终端用户同样出现在聊天室地图上
        with contextlib.suppress(Exception):
            await asyncio.to_thread(geo.record, user["id"], str(peer[0]))

    session = ChatSession(process, user)
    try:
        await session.run()
    except (SystemExit, asyncio.CancelledError):
        pass
    finally:
        with contextlib.suppress(Exception):
            process.exit(0)


def make_host_key() -> asyncssh.SSHKey:
    """首次启动生成并持久化主机密钥；重启后指纹不变，客户端不会报"主机密钥已更改"。"""
    path = settings.ssh_host_key
    if path.exists():
        return asyncssh.read_private_key(str(path))
    key = asyncssh.generate_private_key("ssh-ed25519")
    key.write_private_key(str(path))
    with contextlib.suppress(OSError):
        path.chmod(0o600)
    logger.info("generated SSH host key at %s", path)
    return key


async def start_server(host: str | None = None, port: int | None = None) -> asyncssh.SSHAcceptor:
    """启动 SSH 服务。host/port 可覆盖配置，便于测试用临时端口。"""
    return await asyncssh.create_server(
        SSHServer,
        host or settings.ssh_host,
        port if port is not None else settings.ssh_port,
        server_host_keys=[make_host_key()],
        process_factory=handle_process,
        encoding="utf-8",
        # 关掉 asyncssh 自带的行编辑器：它会把输入攒到回车才交给我们，
        # 再加上我们关了回显，用户打字时屏幕上什么都看不见。
        # 逐键处理与回显由 ChatSession._read_input 自己完成。
        line_editor=False,
    )


def fingerprint() -> str:
    """主机密钥指纹，用于在网页上提示用户核对（防止中间人）。"""
    try:
        key = make_host_key()
    except Exception:
        return ""
    import base64
    import hashlib

    raw = key.export_public_key()
    digest = hashlib.sha256(raw).digest()
    return "SHA256:" + base64.b64encode(digest).decode().rstrip("=")
