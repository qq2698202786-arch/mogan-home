"""页面内容：各页面上展示给访客的文案与图片，管理台可改。

为什么做成"登记表"而不是自由键值：
  · 默认值集中在这里，代码里没有第二份——前端只认接口返回的值；
  · 每个字段都有类型与长度上限，管理台据此自动生成表单，服务端据此校验；
  · 未登记的键一律拒绝，避免前端拼错键名时悄悄存进一条永远用不到的数据。

存储：`site_content` 只保存"被改过"的字段（JSON）。恢复默认 = 删掉那一行，
所以代码里改了默认文案，没被运营改过的页面会自动跟着更新。

字段类型：
  text   单行纯文本
  para   多行文本，支持 *强调* 与 `代码` 两种行内标记，换行即换行
  image  图片地址（/media/… 上传所得，或 https:// 外链）；空 = 不显示
  video  视频地址（/media/… 上传的 MP4 / WebM / MOV，或 https:// 外链）；空 = 不显示
  images 多张图片（最多 max_items 张）；多于一张时前台按轮播展示
  link   链接（#/站内路由、/站内路径、http(s)://）
  select 固定选项之一
  list   若干条目，每条由若干子字段组成
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException

from ..db import dump_json, get_db, load_json, query_all
from ..security import iso, now_utc

TEXT_MAX = 200
PARA_MAX = 2000
LIST_MAX = 24


@dataclass(frozen=True)
class Field:
    key: str
    label: str
    kind: str = "text"
    default: Any = ""
    hint: str = ""
    options: tuple[str, ...] = ()  # select 的可选值
    item: tuple[Field, ...] = ()  # list 的子字段
    max_len: int | None = None
    max_items: int = LIST_MAX  # list 最多几条

    def public(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "key": self.key,
            "label": self.label,
            "kind": self.kind,
            "hint": self.hint,
            "default": self.default,
        }
        if self.options:
            out["options"] = list(self.options)
        if self.item:
            out["item"] = [f.public() for f in self.item]
            out["max_items"] = self.max_items
        if self.kind == "images":
            out["max_items"] = self.max_items
        return out


@dataclass(frozen=True)
class Page:
    key: str
    label: str
    fields: tuple[Field, ...] = field(default_factory=tuple)


F = Field
BTN_STYLES = ("primary", "default", "ghost")
STORY_STYLES = ("normal", "milestone")

PAGES: tuple[Page, ...] = (
    Page(
        "site",
        "全站 · 顶栏与页脚",
        (
            F("site.name", "站点名称", default="莫干地球之家"),
            F("site.name_en", "站点英文名", default="Mogan Earth Home"),
            F(
                "site.seal",
                "印章字",
                default="莫",
                max_len=2,
                hint="Logo 圆章里的字；上传了 Logo 图片时不显示",
            ),
            F("site.logo", "Logo 图片", "image", hint="可选。建议正方形，留空则显示印章字"),
            F(
                "site.description",
                "页面描述（搜索引擎）",
                "para",
                default="莫干地球平台开发团队门户：产品动态、留言墙、技术论坛、终端聊天室与广播。",
            ),
            F("nav.home", "导航 · 首页", default="首页"),
            F("nav.home_en", "导航 · 首页（英文）", default="Home"),
            F("nav.feed", "导航 · 动态", default="动态"),
            F("nav.feed_en", "导航 · 动态（英文）", default="Feed"),
            F("nav.wall", "导航 · 留言墙", default="留言墙"),
            F("nav.wall_en", "导航 · 留言墙（英文）", default="Clouds"),
            F("nav.forum", "导航 · 论坛", default="论坛"),
            F("nav.forum_en", "导航 · 论坛（英文）", default="Forum"),
            F("nav.chat", "导航 · 聊天室", default="聊天室"),
            F("nav.chat_en", "导航 · 聊天室（英文）", default="Live"),
            F("nav.broadcast", "导航 · 广播", default="广播"),
            F("nav.broadcast_en", "导航 · 广播（英文）", default="News"),
            F("nav.about", "导航 · 关于", default="关于"),
            F("nav.about_en", "导航 · 关于（英文）", default="Team"),
            F(
                "site.footer",
                "页脚署名",
                default="© {year} 莫干地球 · 全球地理信息与可持续发展研究院",
                hint="{year} 会替换为当前年份",
            ),
            F(
                "site.footer_links",
                "页脚链接",
                "list",
                default=[
                    {"label": "团队成员", "href": "#/about"},
                    {"label": "RSS 订阅", "href": "/feed.xml"},
                    {"label": "接口文档", "href": "/api/docs"},
                ],
                item=(F("label", "文字"), F("href", "链接", "link")),
            ),
        ),
    ),
    Page(
        "home",
        "首页",
        (
            F("home.eyebrow", "眉题", default="Mogan Earth · Team Portal"),
            F(
                "home.title",
                "主标题",
                "para",
                default="让每一个节点，\n都有人*回应*。",
                hint="用 *两个星号* 包住的字会高亮",
            ),
            F("home.title_en", "主标题英文", default="Every node on Earth, answered by someone."),
            F(
                "home.lead",
                "导语",
                "para",
                default=(
                    "这里是莫干地球平台开发团队的公共客厅。技术在这里讨论，进展在这里同步，"
                    "想法与情绪都可以化作一朵云——无论你从浏览器，还是从终端 `ssh` 进来。"
                ),
                hint="用 `反引号` 包住的字显示为代码样式",
            ),
            F(
                "home.actions",
                "主按钮",
                "list",
                default=[
                    {"label": "✦ 进入动态广场", "href": "#/feed", "style": "primary"},
                    {"label": "🌏 进入地图聊天室", "href": "#/chat", "style": "default"},
                    {"label": "🔥 直达攻坚营影像 ↓", "href": "#/?focus=gallery", "style": "ghost"},
                ],
                item=(
                    F("label", "按钮文字"),
                    F("href", "链接", "link"),
                    F("style", "样式", "select", default="default", options=BTN_STYLES),
                ),
            ),
            F(
                "home.hero_image",
                "主视觉图片",
                "image",
                hint="可选。设置后替换右侧的旋转地球",
            ),
            F("home.globe_loading", "地球说明 · 加载中", default="团队分布加载中…"),
            F(
                "home.globe_caption",
                "地球说明",
                default="{members} 位成员 · {cities} 座城市",
                hint="{members}、{cities} 会替换为实际数字",
            ),
            F("home.globe_fallback", "地球说明 · 地图关闭时", default="Mogan Earth"),
            F("home.stat_members", "统计 · 成员", default="团队成员"),
            F("home.stat_members_en", "统计 · 成员（英文）", default="Members"),
            F("home.stat_updates", "统计 · 动态", default="版本动态"),
            F("home.stat_updates_en", "统计 · 动态（英文）", default="Releases"),
            F("home.stat_threads", "统计 · 主题", default="技术主题"),
            F("home.stat_threads_en", "统计 · 主题（英文）", default="Threads"),
            F("home.stat_wall", "统计 · 留言", default="天上的云"),
            F("home.stat_wall_en", "统计 · 留言（英文）", default="Clouds"),
            F("home.features_title", "功能区标题", default="三种方式，和团队保持连接"),
            F(
                "home.features",
                "功能卡片",
                "list",
                default=[
                    {
                        "icon": "✦",
                        "image": "",
                        "title": "动态广场 · Feed",
                        "desc": "短动态、照片音视频与长文技术讨论合一，一个时间流串联全团队。",
                        "href": "#/feed",
                    },
                    {
                        "icon": "🌏",
                        "image": "",
                        "title": "聊天室 · Live Map",
                        "desc": "消息以气泡出现在同事所在的城市，网页与 SSH 终端实时互通。",
                        "href": "#/chat",
                    },
                    {
                        "icon": "🔥",
                        "image": "",
                        "title": "攻坚营与影像墙 · Gallery",
                        "desc": "时空智能攻坚营实景照片、现场视频与团队足迹，首页直接浏览。",
                        "href": "#/?focus=gallery",
                    },
                ],
                item=(
                    F("icon", "图标（emoji）", max_len=8),
                    F("image", "图标图片", "image", hint="可选，设置后替换 emoji"),
                    F("title", "标题"),
                    F("desc", "说明", "para"),
                    F("href", "链接", "link"),
                ),
            ),
            F("home.updates_title", "动态区标题", default="最新产品动态"),
            F("home.updates_en", "动态区英文", default="Release notes"),
            F(
                "home.updates_empty",
                "动态为空时",
                default="还没有发布动态。管理员可在管理台发布第一条。",
            ),
            F("home.community_title", "社区区标题", default="社区里正在发生"),
            F("home.community_en", "社区区英文", default="Happening now"),
            F("home.threads_title", "活跃讨论标题", default="活跃讨论"),
            F("home.threads_empty", "讨论为空时", default="还没有讨论，去开第一贴。"),
            F("home.clouds_title", "最新留言标题", default="天上的云"),
            F("home.clouds_empty", "留言为空时", default="天空还是空的，去放飞第一朵云。"),
        ),
    ),
    Page(
        "wall",
        "留言墙",
        (
            F("wall.eyebrow", "眉题", default="Message Clouds · 留言墙"),
            F(
                "wall.title",
                "标题",
                "para",
                default="每一句话，都是一朵*云*",
                hint="*星号* 包住的字会高亮",
            ),
            F(
                "wall.desc",
                "说明",
                "para",
                default="文字、照片、语音或视频——写下想对团队说的话，它会化作一朵云飘过莫干山。点一朵云，或在右侧留言板里找到它。",
            ),
            F("wall.hint", "云海提示", default="✦ 悬停让云停下 · 点击展开"),
            F("wall.question", "输入框提问", default="此刻想对团队说点什么？"),
            F("wall.guest_placeholder", "访客称呼提示", default="你的称呼（访客留言需填写）"),
            F(
                "wall.moods",
                "心情标签",
                "list",
                default=[{"label": m} for m in ("感慨", "加油", "提问", "分享", "感谢")],
                item=(F("label", "标签", max_len=16),),
            ),
            F("wall.submit", "发送按钮", default="放飞 ↑"),
            F("wall.empty", "列表为空时", default="天空还是空的，成为第一朵云吧。"),
            F("wall.board_title", "留言板标题", default="留言板"),
            F("wall.board_en", "留言板英文", default="Board"),
            F("wall.board_search", "留言板搜索提示", default="搜索内容、说话人、心情…"),
            F("wall.tab_latest", "「最新」标签", default="🕒 最新"),
            F("wall.tab_popular", "「热门」标签", default="🔥 热门"),
            F("wall.tab_people", "「按人」标签", default="👥 按人"),
            F("wall.board_more", "加载更多按钮", default="加载更早的留言"),
        ),
    ),
    Page(
        "forum",
        "论坛",
        (
            F("forum.eyebrow", "眉题", default="Engineering Forum · 技术论坛"),
            F("forum.title", "标题", "para", default="技术论坛"),
            F(
                "forum.desc",
                "说明",
                "para",
                default="架构讨论、踩坑记录、接口约定。提问请给出复现路径，回答请给出来源。",
            ),
            F("forum.new", "发帖按钮", default="＋ 发布主题"),
            F("forum.latest_title", "列表标题", default="最近讨论"),
            F("forum.latest_en", "列表英文", default="Latest threads"),
            F("forum.search", "搜索框提示", default="搜索标题或正文…"),
            F("forum.cats_empty", "分类为空时", default="还没有分类，请管理员在管理台创建。"),
        ),
    ),
    Page(
        "chat",
        "聊天室",
        (
            F("chat.eyebrow", "眉题", default="Live · #lobby"),
            F("chat.title", "标题", "para", default="聊天室"),
            F(
                "chat.desc",
                "说明",
                "para",
                default="网页与终端共用同一个房间。地图上的每一个气泡，都来自一位同事此刻所在的城市。",
            ),
            F(
                "chat.login_desc",
                "未登录时说明",
                "para",
                default="需要登录后进入；也支持从终端 ssh 接入。",
            ),
            F("chat.legend", "地图图例", default="城市级位置 · 来自登录地址"),
            F(
                "chat.map_empty",
                "地图为空时",
                "para",
                default="还没有人出现在地图上。\n成员登录后会按所在城市出现在这里。",
            ),
            F(
                "chat.placeholder",
                "输入框提示",
                default="说点什么…（Enter 发送，Shift+Enter 换行）",
            ),
            F("chat.people_title", "侧栏 · 成员标题", default="在地图上"),
            F("chat.ssh_title", "侧栏 · SSH 标题", default="从终端接入"),
            F(
                "chat.ssh_desc",
                "侧栏 · SSH 说明",
                "para",
                default="使用门户账号口令登录，进入后输入 `/help`。",
            ),
        ),
    ),
    Page(
        "broadcast",
        "广播",
        (
            F("broadcast.eyebrow", "眉题", default="Broadcast · 广播"),
            F("broadcast.title", "标题", "para", default="广播"),
            F(
                "broadcast.desc",
                "说明",
                "para",
                default="面向团队的通知。站内即时到达；短信与企业微信需先订阅并配置通道。",
            ),
            F("broadcast.subs_title", "订阅栏标题", default="我的订阅"),
            F("broadcast.empty", "广播为空时", default="还没有广播。"),
        ),
    ),
    Page(
        "about",
        "关于",
        (
            F("about.eyebrow", "眉题", default="About · 关于"),
            F("about.title", "标题", "para", default="关于这个*家*"),
            F(
                "about.desc",
                "说明",
                "para",
                default="莫干地球平台由一群人共同构建。这里记录他们，也记录我们自己。",
            ),
            F("about.banner", "横幅图片", "image", hint="可选。显示在标题下方，建议宽图"),
            F("about.story_eyebrow", "故事 · 眉题", default="Our Story · 我们的故事"),
            F(
                "about.story_title",
                "故事 · 标题",
                "para",
                default="从莫干山的*第一行代码*，\n到连接世界的节点",
                hint="*星号* 包住的字会高亮",
            ),
            F(
                "about.story_intro",
                "故事 · 引言",
                "para",
                default=(
                    "一个项目的历史不只是一串日期。往下滚动，"
                    "沿着时间线看看我们是怎么一步步走到今天的——每一章都有它的转折。"
                ),
            ),
            F(
                "about.story",
                "故事 · 时间线",
                "list",
                hint="按时间顺序排列。填了「章节」的条目前会插入一段章节过场，用来控制叙事节奏",
                max_items=40,
                default=[
                    {
                        "year": "2023",
                        "chapter": "第一章 · 起点",
                        "title": "莫干山上的第一行代码",
                        "body": (
                            "一个朴素的问题：*地理数据能不能像网页一样，彼此发现、互相连接？*\n"
                            "第一行代码在莫干山写下，后来的一切都从这里长出来。"
                        ),
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "milestone",
                    },
                    {
                        "year": "2026.09",
                        "chapter": "第二章 · 联邦",
                        "title": "数据不动，请求出发",
                        "body": (
                            "下推执行与健康感知路由（v1.0.8）：请求去数据属主那里执行，"
                            "注册中心只做描述。节点不可达时明确标记为 `stale`，而不是悄悄消失——"
                            "*可见的失败，比隐藏的失败安全。*"
                        ),
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "normal",
                    },
                    {
                        "year": "2026.10",
                        "chapter": "",
                        "title": "OGE 作为 GeoNode 接入",
                        "body": (
                            "数据、算子、算力全部映射为 GeoCard，OGE 内核一行未改（v1.1.0）。"
                            "真正打一次线上接口，才发现了文档里没写的三处差异。"
                        ),
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "normal",
                    },
                    {
                        "year": "2026.11",
                        "chapter": "第三章 · 契约",
                        "title": "三种语言，一份契约",
                        "body": (
                            "GeoMCP 1.1.1：Python / TypeScript / Rust 三套 SDK "
                            "校验同一份 GeoCard 契约，"
                            "13 个一致性向量成为可验证的公开承诺。"
                        ),
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "milestone",
                    },
                    {
                        "year": "2026.11",
                        "chapter": "",
                        "title": "莫干地球之家上线",
                        "body": (
                            "团队有了自己的公共客厅：留言墙、技术论坛、地图聊天室，"
                            "以及可以从终端 `ssh` 进来的房间。"
                        ),
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "normal",
                    },
                    {
                        "year": "下一站",
                        "chapter": "第四章 · 远方",
                        "title": "让全球南方的节点连成一片",
                        "body": "这是写在留言墙上的一个愿望，也是下一章的标题。",
                        "images": [],
                        "video": "",
                        "caption": "",
                        "style": "normal",
                    },
                ],
                item=(
                    F("year", "时间", max_len=16, hint="如 2026、2026.09、下一站"),
                    F("chapter", "章节（可选）", max_len=40),
                    F("title", "标题"),
                    F("body", "正文", "para"),
                    F(
                        "images",
                        "图片（最多 6 张）",
                        "images",
                        max_items=6,
                        hint="多于 1 张时前台轮播：左右箭头切换，不操作时每 2 秒自动下一张",
                    ),
                    F(
                        "video",
                        "视频",
                        "video",
                        hint="MP4 / WebM；同时设置图片时，图片作为视频封面",
                    ),
                    F("caption", "图片 / 视频说明"),
                    F("style", "样式", "select", default="normal", options=STORY_STYLES),
                ),
            ),
            F(
                "about.story_outro",
                "故事 · 结语",
                "para",
                default="故事还在继续。\n下一页，由你来写。",
            ),
            F("about.story_cta", "故事 · 结尾按钮文字", default="在留言墙写下你的一页 →"),
            F("about.story_cta_href", "故事 · 结尾按钮链接", "link", default="#/wall"),
            F("about.team_title", "成员区标题", default="团队成员"),
            F("about.team_en", "成员区英文", default="The team"),
            F("about.stack_title", "侧栏标题", default="技术底座"),
            F("about.stack_en", "侧栏英文", default="Stack"),
            F(
                "about.stack_text",
                "侧栏正文",
                "para",
                default=(
                    "门户后端 FastAPI + SQLite，前端无构建步骤（原生 ES 模块）。"
                    "终端聊天室基于 asyncssh，与网页共用同一条消息总线。"
                    "地图使用内置的 Natural Earth 点阵，不依赖任何第三方瓦片服务。"
                ),
            ),
            F(
                "about.stack_tags",
                "侧栏标签",
                "list",
                default=[
                    {"label": t}
                    for t in ("FastAPI", "SQLite", "asyncssh", "WebSocket", "SSE", "Canvas")
                ],
                item=(F("label", "标签", max_len=32),),
            ),
            F(
                "about.links",
                "侧栏链接",
                "list",
                default=[
                    {"label": "接口文档", "href": "/api/docs"},
                    {"label": "RSS 订阅产品动态", "href": "/feed.xml"},
                ],
                item=(F("label", "文字"), F("href", "链接", "link")),
            ),
        ),
    ),
)

FIELDS: dict[str, Field] = {f.key: f for page in PAGES for f in page.fields}

# ── 校验 ─────────────────────────────────────────────────────────────────

# 链接只允许站内路由、站内路径或 http(s)。javascript: / data: 这类会在点击时执行代码
_LINK_RE = re.compile(r"^(#/[^\s]*|/[^/\s][^\s]*|/|https?://[^\s]+)$")
# 图片：只允许本站上传的媒体或 https 外链（http 外链在 https 站点会被浏览器拦截）
_IMAGE_RE = re.compile(r"^(/media/[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif)|https://[^\s\"'<>]+)$")
_VIDEO_RE = re.compile(r"^(/media/[A-Za-z0-9_-]+\.(?:mp4|webm|mov)|https://[^\s\"'<>]+)$")


def _clean_scalar(f: Field, value: Any, where: str) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, f"{where}：应为文本")
    value = value.replace("\r\n", "\n").strip()
    limit = f.max_len or (PARA_MAX if f.kind == "para" else TEXT_MAX)
    if len(value) > limit:
        raise HTTPException(400, f"{where}：不能超过 {limit} 字")
    if f.kind in ("text", "link", "image", "video", "select") and "\n" in value:
        raise HTTPException(400, f"{where}：不能换行")
    if f.kind == "link" and value and not _LINK_RE.match(value):
        raise HTTPException(400, f"{where}：链接须以 #/、/ 或 http(s):// 开头")
    if f.kind == "image" and value and not _IMAGE_RE.match(value):
        raise HTTPException(400, f"{where}：图片须为上传的图片或 https:// 地址")
    if f.kind == "video" and value and not _VIDEO_RE.match(value):
        raise HTTPException(400, f"{where}：视频须为上传的 MP4 / WebM / MOV 或 https:// 地址")
    if f.kind == "select" and value not in f.options:
        raise HTTPException(400, f"{where}：可选值为 {' / '.join(f.options)}")
    return value


def _clean_images(f: Field, value: Any, where: str) -> list[str]:
    """多图字段：数组、最多 max_items 张、逐张校验地址；空串视为"还没填"，丢掉。"""
    if not isinstance(value, list):
        raise HTTPException(400, f"{where}：应为图片列表")
    if len(value) > f.max_items:
        raise HTTPException(400, f"{where}：最多 {f.max_items} 张")
    out: list[str] = []
    for i, raw in enumerate(value, 1):
        if not isinstance(raw, str):
            raise HTTPException(400, f"{where}：第 {i} 张应为图片地址")
        src = raw.replace("\r", "").replace("\n", "").strip()
        if not src:
            continue
        if not _IMAGE_RE.match(src):
            raise HTTPException(400, f"{where}：第 {i} 张须为上传的图片或 https:// 地址")
        out.append(src)
    return out


def clean(f: Field, value: Any) -> Any:
    """按字段类型校验并规范化；不合法时抛 400，信息里带上字段名。"""
    if f.kind != "list":
        return _clean_scalar(f, value, f.label)
    if not isinstance(value, list):
        raise HTTPException(400, f"{f.label}：应为列表")
    if len(value) > f.max_items:
        raise HTTPException(400, f"{f.label}：最多 {f.max_items} 条")
    out = []
    for i, raw in enumerate(value, 1):
        if not isinstance(raw, dict):
            raise HTTPException(400, f"{f.label} 第 {i} 条：格式不对")
        unknown = set(raw) - {sub.key for sub in f.item}
        if unknown:
            raise HTTPException(400, f"{f.label} 第 {i} 条：未知字段 {', '.join(sorted(unknown))}")
        item = {}
        for sub in f.item:
            where = f"{f.label} 第 {i} 条 · {sub.label}"
            if sub.kind == "images":
                item[sub.key] = _clean_images(sub, raw.get(sub.key, sub.default), where)
            else:
                item[sub.key] = _clean_scalar(sub, raw.get(sub.key, sub.default), where)
        out.append(item)
    return out


# ── 读写 ─────────────────────────────────────────────────────────────────


def _normalize_legacy(f: Field, value: Any) -> Any:
    """兼容旧数据：多图字段上线前，列表项里的图片存成单个 image 字段。

    读出来时折叠成 images 列表（旧键丢掉），这样前端和管理台只认一种形状；
    下次保存就会写成新结构。默认值本身就是新结构，所以只影响被改过的页面。
    """
    if f.kind != "list" or not isinstance(value, list):
        return value
    image_fields = [s for s in f.item if s.kind == "images"]
    if not image_fields:
        return value
    out = []
    for raw in value:
        if not isinstance(raw, dict):
            out.append(raw)
            continue
        item = dict(raw)
        legacy = item.pop("image", None)
        for sub in image_fields:
            if not item.get(sub.key):
                item[sub.key] = [legacy] if legacy else []
        out.append(item)
    return out


def _overrides() -> dict[str, Any]:
    with get_db() as conn:
        rows = query_all(conn, "SELECT key, value FROM site_content")
    return {
        r["key"]: _normalize_legacy(FIELDS[r["key"]], load_json(r["value"], None))
        for r in rows
        if r["key"] in FIELDS
    }


def values() -> dict[str, Any]:
    """前端用：所有字段的当前值（改过的取改过的，否则取默认）。"""
    overrides = _overrides()
    return {key: overrides.get(key, f.default) for key, f in FIELDS.items()}


def snapshot() -> list[dict[str, Any]]:
    """管理台用：按页面分组的字段定义 + 当前值 + 是否改过。"""
    overrides = _overrides()
    return [
        {
            "key": page.key,
            "label": page.label,
            "fields": [
                {
                    **f.public(),
                    "value": overrides.get(f.key, f.default),
                    "overridden": f.key in overrides,
                }
                for f in page.fields
            ],
        }
        for page in PAGES
    ]


def update(changes: dict[str, Any], actor_id: int | None) -> list[str]:
    """changes: {key: 新值 | None}；None 表示恢复默认。全部校验通过才写入。"""
    unknown = [k for k in changes if k not in FIELDS]
    if unknown:
        raise HTTPException(400, f"未知内容项：{', '.join(unknown)}")
    cleaned = {k: (None if v is None else clean(FIELDS[k], v)) for k, v in changes.items()}

    overrides = _overrides()
    now = iso(now_utc())
    changed = []
    with get_db() as conn:
        for key, value in cleaned.items():
            f = FIELDS[key]
            # 与默认值相同就当作"恢复默认"，以后默认文案更新时这里会跟着变
            if value is None or value == f.default:
                if key in overrides:
                    conn.execute("DELETE FROM site_content WHERE key = ?", (key,))
                    changed.append(key)
                continue
            if overrides.get(key) == value:
                continue
            conn.execute(
                """INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?,?,?,?)
                   ON CONFLICT(key) DO UPDATE SET value=excluded.value,
                     updated_at=excluded.updated_at, updated_by=excluded.updated_by""",
                (key, dump_json(value), now, actor_id),
            )
            changed.append(key)
    return changed
