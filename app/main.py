"""莫干地球之家 · 应用入口。

结构：
    app/main.py          ← 你在这里
    app/routers/*.py     ← 每个业务域一个文件，新增功能只需加路由
    app/services/*.py    ← 可复用的业务能力（媒体、投递、聊天、SSH）
    app/web/             ← 无构建步骤的前端（HTML + CSS + ES 模块）

启动：
    python -m app.main                 # 开发
    uvicorn app.main:app --host 0.0.0.0 --port 8088
"""

from __future__ import annotations

import contextlib
import logging
from collections.abc import AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import settings
from .db import init_db
from .routers import admin, auth, broadcast, chat, feed, forum, gallery, games, liars_bar, mentions, posts, updates, voxel, wall
from .services import content as site_content
from .services import media as media_service

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("mogan")


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """启动/关闭钩子。

    用 lifespan 而不是 on_event：后者在新版 FastAPI 已弃用，
    而且这里需要"启动失败不致命"的语义（SSH 端口被占用时网页照常可用）。
    """
    init_db()
    logger.info("数据库就绪：%s", settings.db_path)

    if settings.ssh_enabled:
        from .services import sshchat

        try:
            app.state.ssh_server = await sshchat.start_server()
            shown_host, shown_port = settings.ssh_display()
            logger.info(
                "SSH 聊天室已启动（监听 %s:%s）：ssh -p %s <用户名>@%s",
                settings.ssh_host,
                settings.ssh_port,
                shown_port,
                shown_host,
            )
        except Exception as exc:
            logger.warning("SSH 聊天室未能启动（%s），网页功能不受影响", exc)
            app.state.ssh_server = None

    try:
        yield
    finally:
        server = getattr(app.state, "ssh_server", None)
        if server is not None:
            server.close()
            with contextlib.suppress(Exception):
                await server.wait_closed()


class RevalidatingStaticFiles(StaticFiles):
    """静态前端一律要求回源验证。

    前端没有构建步骤，文件名里没有内容 hash：浏览器若按启发式缓存，
    升级后可能继续跑旧 JS（管理台看不到新字段，正是这样踩过一次）。
    no-cache = 允许缓存，但每次使用前必须用 ETag 回源确认；未变时只有 304。
    """

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        description="面向平台开发团队的内部门户：产品动态、留言墙、技术论坛、聊天室与广播。",
        version="1.2.0",
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        lifespan=lifespan,
    )

    for module in (auth, admin, updates, wall, forum, posts, gallery, broadcast, chat, feed, mentions, games, voxel, liars_bar):
        app.include_router(module.router)

    # ── 媒体 ────────────────────────────────────────────────────────────
    @app.get("/media/{filename}", include_in_schema=False)
    def serve_media(filename: str) -> FileResponse:
        path = media_service.resolve_media(filename)
        return FileResponse(
            path,
            media_type=media_service.mime_for(filename),
            headers={
                # 内容是随机文件名 + 不可变，可以长缓存
                "Cache-Control": "public, max-age=31536000, immutable",
                # 防止上传的媒体被当作脚本执行
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; media-src 'self'; img-src 'self'",
            },
        )

    # ── 页面内容（公开只读；管理台在 /api/admin/content 修改） ──────────
    @app.get("/api/content", tags=["content"])
    def page_content() -> dict:
        return {"values": site_content.values()}

    # ── 健康检查 ────────────────────────────────────────────────────────
    @app.get("/health", include_in_schema=False)
    def health() -> dict:
        return {
            "status": "ok",
            "app": settings.app_name,
            "ssh": bool(getattr(app.state, "ssh_server", None)),
        }

    # ── 外置静态游戏包（Manifest-not-payload：例如 /data/games/liars-bar/） ──
    @app.get("/games/liars-bar", include_in_schema=False)
    def liars_bar_redirect() -> RedirectResponse:
        return RedirectResponse(url="/games/liars-bar/", status_code=302)

    @app.api_route("/games/liars-bar/{file_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def serve_liars_bar(file_path: str) -> FileResponse:
        base = (settings.data_dir / "games" / "liars-bar").resolve()
        rel = (file_path or "index.html").lstrip("/")
        if not rel or rel.endswith("/"):
            rel = f"{rel}index.html"
        target = (base / rel).resolve()
        try:
            target.relative_to(base)
        except ValueError as exc:
            raise HTTPException(404, "未找到") from exc
        if not target.is_file():
            raise HTTPException(404, "骗子酒馆静态资源包尚未部署")
        is_immutable = rel.startswith(("assets/", "vo-qwen/", "draco/", "models/", "chars/"))
        cache = "public, max-age=31536000, immutable" if is_immutable else "no-cache"
        return FileResponse(target, headers={"Cache-Control": cache})

    # ── 静态前端与挂载的开源小游戏 ──────────────────────────────────────
    assets = settings.web_dir / "assets"
    if assets.is_dir():
        app.mount("/assets", RevalidatingStaticFiles(directory=assets), name="assets")
    games_dir = settings.web_dir / "games"
    if games_dir.is_dir():
        app.mount("/games", RevalidatingStaticFiles(directory=games_dir, html=True), name="games")

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(
            settings.web_dir / "index.html",
            headers={"Cache-Control": "no-cache"},
        )

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        """API 返回 JSON，页面请求返回 JSON 即可（前端统一按 JSON 处理错误）。"""
        if request.url.path.startswith("/api/"):
            return JSONResponse(
                {"detail": exc.detail, "status": exc.status_code},
                status_code=exc.status_code,
                headers=getattr(exc, "headers", None),
            )
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str) -> Response:
        """未知路径回落到首页（前端用 hash 路由，不需要服务端路由表）。"""
        if full_path.startswith(("api/", "media/", "assets/", "games/")):
            raise HTTPException(404, "未找到")
        return FileResponse(
            settings.web_dir / "index.html",
            headers={"Cache-Control": "no-cache"},
        )

    return app


app = create_app()
