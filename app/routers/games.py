"""娱乐中心（#/games）：已挂载开源网页游戏目录与多人联机服务健康探测。

设计原则：
  · 静态单人经典游戏直接随 /games/<slug>/ 提供，零额外后端开销；
  · 多人联机服务（麻将、斗地主与掼蛋 / Scribble.rs / TOSIOS / Web CS 1.6）作为宿主机/同网段独立服务挂载，
    接口通过极速并发 TCP 探测返回真实在线状态，未部署或待补资源包时优雅提示；
  · 仅向已登录成员开放，且支持管理台「站点设置 → 娱乐中心」实时开关。
"""

from __future__ import annotations

import asyncio
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..config import settings
from ..security import require_user
from ..services import sitecfg
from ..services.liars_bar import hub as liars_bar_hub
from ..services.voxel import hub as voxel_hub

router = APIRouter(prefix="/api/games", tags=["games"])


def _resolve_service_url(request: Request, explicit_url: str, port: int) -> tuple[str, str, int]:
    """返回 (前端访问 URL, 探测主机, 探测端口)。

    设置了 MOGAN_GAMES_PROBE_HOST 时，探测直连该主机上的服务端口：经反代暴露的
    URL（相对路径 /arcade/... 或反代端口）探到的只是反代本身，不能说明游戏在线。
    """
    raw = (explicit_url or "").strip()
    if settings.games_probe_host:
        if raw:
            return raw, settings.games_probe_host, port
        host = request.url.hostname or "127.0.0.1"
        return f"{request.url.scheme or 'http'}://{host}:{port}/", settings.games_probe_host, port
    if raw:
        parsed = urlparse(raw)
        host = parsed.hostname or request.url.hostname or "127.0.0.1"
        p = parsed.port or (443 if parsed.scheme == "https" else 80)
        return raw, host, p
    host = request.url.hostname or "127.0.0.1"
    scheme = request.url.scheme or "http"
    return f"{scheme}://{host}:{port}/", host, port


async def _tcp_alive(host: str, port: int, timeout: float = 0.25) -> bool:
    if not host or port <= 0:
        return False
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=timeout)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
        return True
    except Exception:
        return False


@router.get("/gate", status_code=204, include_in_schema=False)
def gate(_user: dict = Depends(require_user)) -> Response:
    """反代 forward_auth 的校验目标：已登录成员且娱乐中心开启 → 204。

    Caddy 把 /arcade/* 与游戏独立端口的每个请求（含 WebSocket 握手）连同 Cookie
    先发到这里；未登录 401、已关闭 403，游戏服务本身无需认识门户账号。
    """
    if not sitecfg.get("games_enabled"):
        raise HTTPException(status_code=403, detail="娱乐中心已关闭")
    return Response(status_code=204)


@router.get("")
async def list_games(request: Request, _user: dict = Depends(require_user)) -> dict:
    enabled = sitecfg.get("games_enabled")
    if not enabled:
        return {"enabled": False, "items": []}

    cs_url, cs_host, cs_port = _resolve_service_url(request, settings.game_cs16_url, settings.game_cs16_port)
    sc_url, sc_host, sc_port = _resolve_service_url(
        request, settings.game_scribblers_url, settings.game_scribblers_port
    )
    to_url, to_host, to_port = _resolve_service_url(request, settings.game_tosios_url, settings.game_tosios_port)
    tt_url, tt_host, tt_port = _resolve_service_url(
        request, settings.game_tabletop_url, settings.game_tabletop_port
    )

    cs_ok, sc_ok, to_ok, tt_ok = await asyncio.gather(
        _tcp_alive(cs_host, cs_port),
        _tcp_alive(sc_host, sc_port),
        _tcp_alive(to_host, to_port),
        _tcp_alive(tt_host, tt_port),
    )

    voxel_online = voxel_hub.online_count()
    liars_ready = (settings.data_dir / "games" / "liars-bar" / "index.html").is_file()
    liars_online = liars_bar_hub.online_count()
    items = [
        {
            "id": "moganshan-voxel",
            "featured": True,
            "title": "莫干山地信实验室",
            "subtitle": "Mogan Geospatial Information Lab · 多人实景漫游与协同建造",
            "category": "multiplayer",
            "mode_label": "多人联机 · 3D 实景体素",
            "description": "基于莫干山地信实验室实景 3D 数据体素化的 Minecraft 风格校园世界（1 方块 = 1 米）。直接进入即可与在线成员一起逛楼、开启全园迪斯科派对或协作改造地标。",
            "features": [
                "多人同屏角色 & 瞬移",
                "第一 / 第三人称切换",
                "全园共享迪斯科派对",
                "创意建造实时协同",
            ],
            "cover_day": "/games/moganshan-voxel/cover-day.jpg",
            "cover_disco": "/games/moganshan-voxel/cover-disco.jpg",
            "online_count": voxel_online,
            "url": "/games/moganshan-voxel/",
            "embeddable": True,
            "status": "online",
            "status_label": f"在线 · {voxel_online} 人在园区内" if voxel_online > 0 else "在线 · 实时联机",
            "upstream": "莫干山地信实验室实景 3D + Three.js (MIT)",
            "accent": "sky",
        },
        {
            "id": "liars-bar",
            "title": "骗子酒馆 · Liar's Bar",
            "subtitle": "3D 第一人称心理博弈 · 真人联机 / AI 补位",
            "category": "multiplayer",
            "mode_label": "多人牌桌 · 2–4 人 + AI",
            "description": "第一人称 3D 隐藏信息牌桌，轮流声明出牌、抓谎翻牌与左轮轮盘。直接绑定莫干地球之家账号建房开桌，空位由六位性格各异的 AI 角色补齐，也支持随时单人开玩。",
            "url": "/games/liars-bar/",
            "embeddable": True,
            "status": "online" if liars_ready else "setup_required",
            "status_label": (
                f"在线 · {liars_online} 人在酒馆"
                if liars_ready and liars_online > 0
                else ("在线 · 联机 / 单人" if liars_ready else "待部署资源包")
            ),
            "upstream": "huhu2008/liars-bar (MIT)",
            "setup_hint": (
                "通过 deploy/liars-bar/build.sh 构建静态资源包并解压到 /data/games/liars-bar/ 后即可自动上线，无需重启服务。"
            ),
            "accent": "amber",
        },
        {
            "id": "mahjong",
            "title": "四川麻将 · 血战到底",
            "subtitle": "换三张 · 定缺 · 刮风下雨",
            "category": "multiplayer",
            "mode_label": "多人棋牌 · 4 人",
            "description": "建房后把房间号或邀请链接发给同事即可入座，空位由电脑补齐；断线自动托管，随时可以回到牌桌。",
            "url": f"{tt_url}?game=sichuan",
            "embeddable": True,
            "status": "online" if tt_ok else "offline",
            "status_label": "在线 · 实时联机" if tt_ok else "服务未启动",
            "upstream": "solitern/DeskPark (MIT)",
            "accent": "bamboo",
        },
        {
            "id": "doudizhu",
            "title": "斗地主",
            "subtitle": "经典叫分 · 炸弹与春天翻倍",
            "category": "multiplayer",
            "mode_label": "多人棋牌 · 3 人",
            "description": "三人联机或与电脑练习，自带记牌器；建房后把房间号或邀请链接发给同事，空位由电脑补齐。",
            "url": f"{tt_url}?game=doudizhu",
            "embeddable": True,
            "status": "online" if tt_ok else "offline",
            "status_label": "在线 · 实时联机" if tt_ok else "服务未启动",
            "upstream": "solitern/DeskPark (MIT)",
            "accent": "clay",
        },
        {
            "id": "guandan",
            "title": "掼蛋",
            "subtitle": "两副牌 2v2 升级 · 逢人配 · 进贡接风",
            "category": "multiplayer",
            "mode_label": "多人棋牌 · 4 人 2v2",
            "description": "四人组队对家配合，支持从 2 / 8 / Q 打起、逢人配与进贡还贡；建房发链接即可入座，空位由电脑补齐。",
            "url": f"{tt_url}?game=guandan",
            "embeddable": True,
            "status": "online" if tt_ok else "offline",
            "status_label": "在线 · 实时联机" if tt_ok else "服务未启动",
            "upstream": "solitern/DeskPark (MIT)",
            "accent": "sky",
        },
        {
            "id": "cs16",
            "title": "CS 1.6 网页联机版",
            "subtitle": "Counter-Strike 1.6 · Xash3D WASM",
            "category": "multiplayer",
            "mode_label": "多人 FPS · 最多 16 人",
            "description": "浏览器直连局域网经典 CS 1.6（de_dust2 / cs_mansion），支持内置切图器与满金开局，无需安装客户端。",
            "url": cs_url,
            "embeddable": False,
            "status": "online" if cs_ok else "setup_required",
            "status_label": "在线 · 点击开黑" if cs_ok else "已接线 · 待放入资源包",
            "upstream": "Elkhan-Isayev/cs16-web + Xash3D FWGS",
            "setup_hint": (
                "服务端套件已就位在宿主机 /home/mgearth/mogan-games/cs16-web/。"
                "将合法的 valve/ 与 cstrike/ 打包为 valve.zip（或载入 yohimik/cs-web-server 镜像）后"
                "执行 ./start.sh 启动 :27016，此处将自动切换为在线状态。"
            ),
            "accent": "sky",
        },
        {
            "id": "scribblers",
            "title": "你画我猜 · Scribble.rs",
            "subtitle": "多人实时涂鸦猜词大厅",
            "category": "multiplayer",
            "mode_label": "多人派对 · 2–16 人",
            "description": "开源无广告 Skribbl.io，建房发链接即可开玩，支持自定义中文词库与手机/电脑混合联机。",
            "url": sc_url,
            "embeddable": True,
            "status": "online" if sc_ok else "offline",
            "status_label": "在线 · 实时联机" if sc_ok else "服务未启动",
            "upstream": "scribble-rs/scribble.rs (BSD-3)",
            "accent": "bamboo",
        },
        {
            "id": "tosios",
            "title": "TOSIOS · 像素枪战",
            "subtitle": "多人实时 .io 俯视角射击",
            "category": "multiplayer",
            "mode_label": "多人竞技 · 死斗 / 团战",
            "description": "快节奏多人 .io 射击游戏，支持 WASD + 鼠标瞄准及移动端摇杆，即开即打、零等待。",
            "url": to_url,
            "embeddable": True,
            "status": "online" if to_ok else "offline",
            "status_label": "在线 · 实时联机" if to_ok else "服务未启动",
            "upstream": "halftheopposite/TOSIOS (MIT)",
            "accent": "amber",
        },
        {
            "id": "2048",
            "title": "2048",
            "subtitle": "经典数字合成益智",
            "category": "solo",
            "mode_label": "单人休闲 · 键盘 / 触屏",
            "description": "原版开源 2048，方向键滑动合并方块，离线本地秒开，适合摸鱼五分钟。",
            "url": "/games/2048/",
            "embeddable": True,
            "status": "online",
            "status_label": "本地即玩",
            "upstream": "gabrielecirulli/2048 (MIT)",
            "accent": "sky",
        },
        {
            "id": "tetris",
            "title": "俄罗斯方块 · Tetris",
            "subtitle": "极简高速经典方块",
            "category": "solo",
            "mode_label": "单人街机 · 方向键 / 空格",
            "description": "轻量 Canvas 经典俄罗斯方块，零延迟响应，支持实时帧率与分数统计。",
            "url": "/games/tetris/",
            "embeddable": True,
            "status": "online",
            "status_label": "本地即玩",
            "upstream": "jakesgordon/javascript-tetris (MIT)",
            "accent": "bamboo",
        },
        {
            "id": "hextris",
            "title": "六边形消除 · Hextris",
            "subtitle": "快节奏旋转三消街机",
            "category": "solo",
            "mode_label": "单人街机 · 左右方向键",
            "description": "受俄罗斯方块启发的快节奏六边形色块消除游戏，考验手速与空间预判。",
            "url": "/games/hextris/",
            "embeddable": True,
            "status": "online",
            "status_label": "本地即玩",
            "upstream": "Hextris/hextris (GPLv3)",
            "accent": "clay",
        },
    ]

    return {"enabled": True, "items": items}
