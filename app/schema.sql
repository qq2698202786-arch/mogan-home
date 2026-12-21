-- 莫干地球之家 · 数据库结构（唯一事实来源）
--
-- 设计约定：
--   1. 全表使用 TEXT 存 ISO-8601 时间（UTC）。SQLite 没有时区类型，
--      统一 UTC 字符串可以避免"本地时间 vs 服务器时间"的经典事故。
--   2. 结构化字段（tags / channels / config）存 JSON 文本，读写经由
--      db.py 的 json 辅助函数。MySQL/Postgres 迁移时改为 jsonb 即可。
--   3. 所有外键显式声明，SQLite 需 PRAGMA foreign_keys=ON 才生效（见 db.py）。
--   4. 不使用 AUTOINCREMENT 之外的特性，便于后续换库。

PRAGMA foreign_keys = ON;

-- ── 成员与登录 ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE,
    display_name  TEXT    NOT NULL,
    email         TEXT,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'member',   -- member | moderator | admin | superadmin
    status        TEXT    NOT NULL DEFAULT 'active',   -- active | muted | banned
    avatar_hue    INTEGER NOT NULL DEFAULT 0,
    avatar_file   TEXT,                               -- 自定义头像文件名（data/media 下）；空表示用首字头像
    bio           TEXT,
    created_at    TEXT    NOT NULL,
    last_seen_at  TEXT,
    -- 最近一次登录（网页 / WebSocket / SSH）的来源地址与解析出的城市级位置。
    -- 坐标在写入时就已粗化到 0.1°（约 10 km），库里不保存更精确的位置。
    last_ip       TEXT,
    geo_lat       REAL,
    geo_lon       REAL,
    geo_city      TEXT,
    geo_country   TEXT,
    geo_source    TEXT,                                -- lan | mmdb | http | manual
    geo_at        TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    expires_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ── 产品动态 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS updates (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    slug         TEXT    NOT NULL UNIQUE,
    version      TEXT,
    title        TEXT    NOT NULL,
    summary      TEXT    NOT NULL,
    body         TEXT    NOT NULL,
    tags         TEXT    NOT NULL DEFAULT '[]',
    status       TEXT    NOT NULL DEFAULT 'draft',     -- draft | published
    published_at TEXT,
    author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_updates_status ON updates(status, published_at DESC);

-- ── 留言墙 ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wall_posts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    guest_name    TEXT,                                -- 允许访客/外部伙伴留言
    kind          TEXT    NOT NULL DEFAULT 'text',     -- text | image | audio | video
    text          TEXT,
    media_path    TEXT,                                -- 相对 data/media 的文件名
    media_mime    TEXT,
    media_bytes   INTEGER,
    media_seconds REAL,
    mood          TEXT,
    status        TEXT    NOT NULL DEFAULT 'pending',  -- pending | approved | hidden
    likes         INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wall_status ON wall_posts(status, created_at DESC);

CREATE TABLE IF NOT EXISTS wall_likes (
    post_id    INTEGER NOT NULL REFERENCES wall_posts(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (post_id, user_id)
);

-- ── 技术论坛 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS forum_categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT,
    sort        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS forum_threads (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id   INTEGER NOT NULL REFERENCES forum_categories(id) ON DELETE CASCADE,
    author_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title         TEXT    NOT NULL,
    body          TEXT    NOT NULL,
    pinned        INTEGER NOT NULL DEFAULT 0,
    locked        INTEGER NOT NULL DEFAULT 0,
    views         INTEGER NOT NULL DEFAULT 0,
    reply_count   INTEGER NOT NULL DEFAULT 0,
    last_reply_at TEXT,
    created_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_cat ON forum_threads(category_id, pinned DESC, last_reply_at DESC);

CREATE TABLE IF NOT EXISTS forum_replies (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id  INTEGER NOT NULL REFERENCES forum_threads(id) ON DELETE CASCADE,
    author_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replies_thread ON forum_replies(thread_id, created_at);

-- ── 聊天室（Web 与 SSH 共用同一条消息流）────────────────────────────────
CREATE TABLE IF NOT EXISTS chat_messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    room         TEXT    NOT NULL DEFAULT 'lobby',
    author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    display_name TEXT    NOT NULL,
    body         TEXT    NOT NULL,
    source       TEXT    NOT NULL DEFAULT 'web',       -- web | ssh
    created_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room, id DESC);

-- ── 广播系统 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS broadcast_channels (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    key     TEXT    NOT NULL UNIQUE,                   -- inapp | webhook | sms
    name    TEXT    NOT NULL,
    kind    TEXT    NOT NULL,                          -- inapp | im | sms
    config  TEXT    NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS broadcast_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    level      TEXT    NOT NULL DEFAULT 'info',        -- info | important | urgent
    channels   TEXT    NOT NULL DEFAULT '["inapp"]',
    status     TEXT    NOT NULL DEFAULT 'draft',       -- draft | sent | partial | failed
    created_at TEXT    NOT NULL,
    sent_at    TEXT
);

CREATE TABLE IF NOT EXISTS broadcast_deliveries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL REFERENCES broadcast_messages(id) ON DELETE CASCADE,
    channel_key TEXT   NOT NULL,
    status     TEXT    NOT NULL,                       -- sent | failed | skipped
    detail     TEXT,
    created_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS broadcast_subscriptions (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_key TEXT   NOT NULL,
    target     TEXT,                                   -- 手机号 / webhook / IM 账号
    verified   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (user_id, channel_key)
);

-- ── 管理：审计日志 / 运行时设置 / IP 定位缓存 ─────────────────────────────
-- 审计日志只追加不修改：谁、在什么时候、对什么、做了什么。
CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name  TEXT    NOT NULL,                      -- 冗余：成员被删后日志仍可读
    action      TEXT    NOT NULL,                      -- 例如 wall.approve / member.ban
    target      TEXT,                                  -- 例如 wall:12 / user:3
    detail      TEXT,
    created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_log(id DESC);

-- 管理台可改的开关。未出现的键回落到环境变量（config.py）。
CREATE TABLE IF NOT EXISTS site_settings (
    key         TEXT    PRIMARY KEY,
    value       TEXT    NOT NULL,                      -- JSON
    updated_at  TEXT    NOT NULL,
    updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- 页面内容（文案与图片）。只存被管理台改过的字段；默认值在 services/content.py。
CREATE TABLE IF NOT EXISTS site_content (
    key         TEXT    PRIMARY KEY,
    value       TEXT    NOT NULL,                      -- JSON
    updated_at  TEXT    NOT NULL,
    updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS geo_cache (
    ip          TEXT    PRIMARY KEY,
    lat         REAL,
    lon         REAL,
    city        TEXT,
    country     TEXT,
    source      TEXT    NOT NULL,
    resolved_at TEXT    NOT NULL
);

-- ── @提及通知（聊天室 / 论坛 / 留言墙共用）────────────────────────────────
CREATE TABLE IF NOT EXISTS mentions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name   TEXT    NOT NULL,
    source_type  TEXT    NOT NULL,                     -- chat | thread | reply | wall
    source_id    INTEGER NOT NULL,
    target_url   TEXT    NOT NULL,
    preview      TEXT    NOT NULL,
    read_at      TEXT,
    created_at   TEXT    NOT NULL,
    UNIQUE(recipient_id, source_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_mentions_recipient ON mentions(recipient_id, read_at, id DESC);

-- ── 莫干山地信实验室 3D 体素园区协同建造记录 ───────────────────────────────
CREATE TABLE IF NOT EXISTS voxel_edits (
    x          INTEGER NOT NULL,
    y          INTEGER NOT NULL,
    z          INTEGER NOT NULL,
    block_id   INTEGER NOT NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (x, y, z)
);

-- ── 统一动态广场（合并原留言墙短动态 + 原论坛长文讨论）────────────────────
CREATE TABLE IF NOT EXISTS posts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kind          TEXT    NOT NULL DEFAULT 'short',     -- short | article
    author_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    guest_name    TEXT,
    category_id   INTEGER REFERENCES forum_categories(id) ON DELETE SET NULL,
    title         TEXT,
    body          TEXT    NOT NULL DEFAULT '',
    mood          TEXT,
    pinned        INTEGER NOT NULL DEFAULT 0,
    locked        INTEGER NOT NULL DEFAULT 0,
    status        TEXT    NOT NULL DEFAULT 'approved',  -- approved | pending | hidden
    views         INTEGER NOT NULL DEFAULT 0,
    likes         INTEGER NOT NULL DEFAULT 0,
    reply_count   INTEGER NOT NULL DEFAULT 0,
    last_reply_at TEXT,
    legacy_source TEXT    UNIQUE,                       -- wall:<id> | thread:<id>
    created_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts(status, pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_cat ON posts(category_id, created_at DESC);

CREATE TABLE IF NOT EXISTS post_media (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    kind          TEXT    NOT NULL,                     -- image | audio | video
    media_path    TEXT    NOT NULL,
    thumb_path    TEXT,
    media_mime    TEXT,
    media_bytes   INTEGER,
    media_seconds REAL,
    sort          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_post_media_post ON post_media(post_id, sort, id);

CREATE TABLE IF NOT EXISTS post_replies (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    author_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body          TEXT    NOT NULL,
    legacy_source TEXT    UNIQUE,                       -- reply:<id>
    created_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_post_replies_post ON post_replies(post_id, id ASC);

CREATE TABLE IF NOT EXISTS post_likes (
    post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (post_id, user_id)
);

-- ── 首页专题影像墙（板块 + 照片/视频条目）─────────────────────────────────
CREATE TABLE IF NOT EXISTS gallery_sections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT    NOT NULL UNIQUE,
    title       TEXT    NOT NULL,
    icon        TEXT    NOT NULL DEFAULT '',
    badge       TEXT    NOT NULL DEFAULT '',
    description TEXT    NOT NULL DEFAULT '',
    featured    INTEGER NOT NULL DEFAULT 0,
    sort        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS gallery_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    section_id  INTEGER NOT NULL REFERENCES gallery_sections(id) ON DELETE CASCADE,
    kind        TEXT    NOT NULL DEFAULT 'image',       -- image | video
    title       TEXT    NOT NULL DEFAULT '',
    caption     TEXT    NOT NULL DEFAULT '',
    taken_date  TEXT    NOT NULL DEFAULT '',
    media_path  TEXT    NOT NULL,
    thumb_path  TEXT,
    media_mime  TEXT,
    media_bytes INTEGER,
    width       INTEGER,
    height      INTEGER,
    duration    REAL,
    pinned      INTEGER NOT NULL DEFAULT 0,             -- 0=album | 1=highlight | 2=hero spotlight
    sort        INTEGER NOT NULL DEFAULT 0,
    source_key  TEXT    UNIQUE,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gallery_items_sec ON gallery_items(section_id, pinned DESC, sort ASC, id DESC);
