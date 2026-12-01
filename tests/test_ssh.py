"""SSH 终端聊天室：真实 TCP 连接验证。

这是本系统最特殊的一块，必须用真实 socket 测——认证、PTY、行编辑、
消息落库任何一环断了，网页测试都发现不了。
"""

from __future__ import annotations

import asyncio
import socket

import asyncssh
import pytest

from app.db import get_db, query_all
from app.services import sshchat


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


async def _read_until(proc, needle: str, timeout: float = 6.0) -> str:
    """持续读取直到出现目标字符串（终端输出是流式的，不能一次读完）。"""
    buffer = ""
    deadline = asyncio.get_event_loop().time() + timeout
    while asyncio.get_event_loop().time() < deadline:
        try:
            chunk = await asyncio.wait_for(proc.stdout.read(2048), timeout=0.5)
        except TimeoutError:
            continue
        if not chunk:
            break
        buffer += chunk
        if needle in buffer:
            return buffer
    return buffer


@pytest.mark.asyncio
async def test_ssh_login_banner_and_message(clean_db, make_user):
    make_user(username="sshuser", password="password123", display_name="终端用户")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="sshuser",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn:
            proc = await conn.create_process(term_type="xterm", term_size=(80, 24))
            banner = await _read_until(proc, "终端聊天室")
            assert "终端聊天室" in banner
            assert "终端用户" in banner

            proc.stdin.write("终端里说一句话\r")
            echoed = await _read_until(proc, "终端里说一句话")
            assert "终端里说一句话" in echoed

            # 落库且来源为 ssh
            with get_db() as g:
                rows = query_all(
                    g,
                    "SELECT body, source, display_name FROM chat_messages ORDER BY id DESC LIMIT 1",
                )
            assert rows and rows[0]["body"] == "终端里说一句话"
            assert rows[0]["source"] == "ssh"
            assert rows[0]["display_name"] == "终端用户"
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_ssh_rejects_wrong_password(clean_db, make_user):
    make_user(username="sshbad", password="password123")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        with pytest.raises(asyncssh.PermissionDenied):
            async with asyncssh.connect(
                "127.0.0.1",
                port,
                username="sshbad",
                password="wrong-password",
                known_hosts=None,
                login_timeout=8,
            ):
                pass
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_ssh_help_command_and_cross_source_history(clean_db, make_user):
    make_user(username="sshhelp", password="password123", display_name="帮忙")
    from app.db import insert
    from app.security import iso, now_utc

    with get_db() as g:
        insert(
            g,
            """INSERT INTO chat_messages (room, author_id, display_name, body, source, created_at)
               VALUES ('lobby', NULL, '网页来客', '来自网页的消息', 'web', ?)""",
            (iso(now_utc()),),
        )

    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="sshhelp",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn:
            proc = await conn.create_process(term_type="xterm", term_size=(80, 24))
            # 登录时应回放历史，包括网页来源的消息
            banner = await _read_until(proc, "来自网页的消息")
            assert "来自网页的消息" in banner

            proc.stdin.write("/help\r")
            helped = await _read_until(proc, "/history")
            assert "/history" in helped
    finally:
        server.close()
        await server.wait_closed()


def test_host_key_is_generated_once(clean_db):
    """主机密钥必须持久化：否则每次重启客户端都会报"主机密钥已更改"。"""
    first = sshchat.make_host_key()
    second = sshchat.make_host_key()
    assert first.export_public_key() == second.export_public_key()
    assert sshchat.fingerprint().startswith("SHA256:")


@pytest.mark.asyncio
async def test_quit_closes_only_that_session(clean_db, make_user):
    """回归用例：/quit 曾经抛 SystemExit，把整个 uvicorn 进程带走了。

    任何一个 SSH 用户敲 /quit 都能让门户下线——这类缺陷必须在测试里钉死：
    退出后必须还能建立新连接。
    """
    make_user(username="quitter", password="password123", display_name="退出者")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="quitter",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn:
            proc = await conn.create_process(term_type="xterm", term_size=(80, 24))
            await _read_until(proc, "终端聊天室")
            proc.stdin.write("/quit\r")
            out = await _read_until(proc, "再见")
            assert "再见" in out

        # 服务仍然接受新连接（如果进程被杀，这里会连接失败）
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="quitter",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn2:
            proc2 = await conn2.create_process(term_type="xterm", term_size=(80, 24))
            again = await _read_until(proc2, "终端聊天室")
            assert "终端聊天室" in again
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_two_ssh_sessions_see_each_other(clean_db, make_user):
    """两个终端会话之间要能互相看到消息（真实多用户场景）。"""
    make_user(username="alice", password="password123", display_name="甲")
    make_user(username="bob", password="password123", display_name="乙")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with (
            asyncssh.connect(
                "127.0.0.1",
                port,
                username="alice",
                password="password123",
                known_hosts=None,
                login_timeout=8,
            ) as c1,
            asyncssh.connect(
                "127.0.0.1",
                port,
                username="bob",
                password="password123",
                known_hosts=None,
                login_timeout=8,
            ) as c2,
        ):
            p1 = await c1.create_process(term_type="xterm", term_size=(80, 24))
            p2 = await c2.create_process(term_type="xterm", term_size=(80, 24))
            await _read_until(p1, "终端聊天室")
            await _read_until(p2, "终端聊天室")

            p1.stdin.write("甲说的话\r")
            seen = await _read_until(p2, "甲说的话")
            assert "甲说的话" in seen
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_typing_is_echoed_before_enter(clean_db, make_user):
    """回归：asyncssh 默认的行编辑器会把输入攒到回车，用户打字时什么都看不见。"""
    make_user(username="typer", password="password123", display_name="打字员")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="typer",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn:
            proc = await conn.create_process(term_type="xterm", term_size=(80, 24))
            await _read_until(proc, "打字员")
            # 逐个字符发送、不按回车：每个字都应立刻回显（含中文与多码点表情）
            for ch in ["h", "i", "你", "👍🏽"]:
                proc.stdin.write(ch)
                echoed = await _read_until(proc, ch, timeout=3)
                assert ch in echoed, f"{ch!r} 没有实时回显"
            # 退格删掉整个 👍🏽（两个码点、两列宽），而不是只删肤色留下半个表情
            proc.stdin.write("\x7f")
            erased = await _read_until(proc, "\b\b  \b\b", timeout=3)
            assert "\b\b  \b\b" in erased
            # 方向键转义序列不应被当成文字；ZWJ 家庭表情整体保留
            proc.stdin.write("\x1b[A👨‍👩‍👧\r")
            await _read_until(proc, "👨‍👩‍👧", timeout=3)
            await asyncio.sleep(0.3)
            with get_db() as g:
                rows = query_all(g, "SELECT body FROM chat_messages ORDER BY id DESC LIMIT 1")
            assert rows[0]["body"] == "hi你👨‍👩‍👧"
    finally:
        server.close()
        await server.wait_closed()


def test_pop_grapheme_handles_emoji_sequences():
    cases = {
        "a👍🏽": ("a", "👍🏽"),
        "x👨‍👩‍👧": ("x", "👨‍👩‍👧"),
        "y🇨🇳": ("y", "🇨🇳"),
        "z❤️": ("z", "❤️"),
        "中文": ("中", "文"),
        "é": ("", "é"),
    }
    for text, expected in cases.items():
        assert sshchat.pop_grapheme(text) == expected, text
    assert sshchat.display_width("👍🏽") == 2
    assert sshchat.display_width("文") == 2
    assert sshchat.display_width("❤️") == 2
    assert sshchat.display_width("a") == 1


@pytest.mark.asyncio
async def test_banner_uses_crlf_and_enter_shows_stamped_message(clean_db, make_user):
    """回归：字符画用裸 \\n 换行，raw 终端里逐行右移、MOGAN 变成乱码；
    回车后输入行应被替换成"时间 名字: 内容"，并出现新的空输入行。"""
    import re

    make_user(username="stamp", password="password123", display_name="记时")
    port = _free_port()
    server = await sshchat.start_server("127.0.0.1", port)
    try:
        async with asyncssh.connect(
            "127.0.0.1",
            port,
            username="stamp",
            password="password123",
            known_hosts=None,
            login_timeout=8,
        ) as conn:
            proc = await conn.create_process(term_type="xterm", term_size=(40, 24))
            banner = await _read_until(proc, "记时\x1b[0m › ")
            art = banner[: banner.index("终端聊天室")]
            assert re.search(r"(?<!\r)\n", art) is None, "字符画里不能有裸 \\n"
            assert "|_|  |_|\\___/ \\___/_/ \\_\\_| \\_|" in art

            # 输入超过一行宽（40 列）：回车时要上移光标把折行部分一起清掉
            long = "这是一条足够长的消息会在终端里折行显示出来"
            proc.stdin.write(long + "\r")
            out = await _read_until(proc, f"{long}\r\n\x1b[36m记时\x1b[0m › ", timeout=4)
            assert "\r\x1b[1A\x1b[J" in out
            after = out[out.index("\x1b[J") :]
            assert re.search(r"\d\d:\d\d:\d\d\x1b\[0m \x1b\[32m记时", after), after
            assert after.rstrip().endswith("›")
    finally:
        server.close()
        await server.wait_closed()


def test_format_stamp_is_local_and_dated_when_old():
    from datetime import UTC, datetime

    assert sshchat.settings.timezone == "Asia/Shanghai"  # 默认时区（未设 MOGAN_TZ）
    now = datetime(2026, 12, 1, 3, 0, tzinfo=UTC)  # 上海 11:00
    assert sshchat.format_stamp("2026-12-01T02:30:05+00:00", now) == "10:30:05"
    assert sshchat.format_stamp("2026-11-30T15:59:00+00:00", now) == "11-30 23:59"
    assert sshchat.format_stamp(None, now) == "--:--:--"
    assert sshchat.text_width("记时 › ab") == 2 * 2 + 3 + 2
