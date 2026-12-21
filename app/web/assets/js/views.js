/**
 * 视图层。每个 render* 负责：拉数据 → 生成 HTML → 绑定交互。
 * 没有虚拟 DOM：直接操作 DOM 反而更直观，页面复杂度也不支持引入框架。
 *
 * 带动画或长连接的视图（首页地球、云海、聊天地图）必须在 ctx.onLeave 里
 * 释放资源，否则切页后 rAF 与 WebSocket 会继续在后台跑。
 */

import { api, ApiError, can, onAppEvent } from "./api.js";
import { createEarth } from "./earth.js";
import { createRichEditor } from "./editor.js";
import { createSky } from "./sky.js";
import { renderStory } from "./story.js";
import { mountHomeGallery } from "./gallery.js";
export { renderFeed, renderPost } from "./feed.js";
import { c, hrefAttrs, html, imageUrl, list, rich, text } from "./content.js";
import {
  avatar, backLink, clock, closeModal, crumbs, empty, esc, fromNow, mdLite, openImageLightbox, openModal,
  replaceRoute, skeleton, toast, val,
} from "./ui.js";
import {
  attachEditableMentionPicker,
  attachMentionPicker,
  mentionsMe,
  renderMentionsText,
} from "./mentions.js";

// 注意参数顺序：调用点统一写成 $("#id", root)，所以 selector 在前。
const $ = (sel, root = document) => root.querySelector(sel);

/** 列表摘要：把 Markdown 标记抹掉，避免 `**` 与反引号露在列表里 */
function excerpt(text, max = 110) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_>#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function fail(node, err) {
  const message = err instanceof ApiError ? err.detail : "加载失败，请稍后重试";
  node.innerHTML = `<div class="empty">${esc(message)}</div>`;
}

/** 页头：英文眉题 + 中文标题。参数须是已转义的 HTML（字面量或 content.js 的 text/html）。 */
function pageHead(en, title, desc = "", actions = "") {
  return `
    <div class="page-head">
      <div>
        <div class="eyebrow">${en}</div>
        <h1>${title}</h1>
        ${desc ? `<p>${desc}</p>` : ""}
      </div>
      ${actions ? `<div class="page-head__actions">${actions}</div>` : ""}
    </div>`;
}

/** 管理台可改的页头：<page>.eyebrow / .title / .desc */
const contentHead = (page, actions = "") =>
  pageHead(
    text(`${page}.eyebrow`),
    html(`${page}.title`, { em: "serif-em grad-text" }),
    html(`${page}.desc`),
    actions,
  );

const BTN_CLASS = { primary: "btn btn--primary", ghost: "btn btn--ghost", default: "btn" };

/** 数字滚动到目标值：首页统计的"活着"的感觉 */
function countUp(node, target) {
  const end = Number(target) || 0;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || end === 0) {
    node.textContent = String(end);
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 900);
    node.textContent = String(Math.round(end * (1 - Math.pow(1 - k, 3))));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const loginLink = (ctx, root, id = "need-login") => {
  $(`#${id}`, root)?.addEventListener("click", (evt) => {
    evt.preventDefault();
    ctx.openAuth?.();
  });
};

// ── 首页 ────────────────────────────────────────────────────────────────
export async function renderHome(root, _params, ctx) {
  const heroImage = imageUrl(c("home.hero_image"));
  // 功能卡片图标底色按位置轮换，卡片数量由管理台决定
  const ICON_BG = ["", "background:var(--bamboo-soft)", "background:color-mix(in srgb,var(--violet) 14%,transparent)"];
  root.innerHTML = `
    <section class="hero">
      <div>
        <div class="eyebrow">${text("home.eyebrow")}</div>
        <h1 class="hero__title">${html("home.title")}
          <span class="hero__en">${text("home.title_en")}</span></h1>
        <p class="hero__lead">${html("home.lead")}</p>
        <div class="hero__actions">
          ${list("home.actions")
            .map((a) => `<a class="${BTN_CLASS[a.style] || "btn"}" ${hrefAttrs(a.href)}>${esc(a.label)}</a>`)
            .join("")}
        </div>
      </div>
      ${
        heroImage
          ? `<div class="hero__globe hero__globe--image"><img src="${esc(heroImage)}" alt="" /></div>`
          : `<div class="hero__globe" id="home-globe">
               <span class="pill hero__globe-caption" id="home-globe-caption"><span class="pill__dot"></span>${text("home.globe_loading")}</span>
             </div>`
      }
    </section>
    <div class="hero__side" id="home-stats">${skeleton(1)}</div>

    <div class="section-title"><h2>${text("home.features_title")}</h2></div>
    <div class="feature-grid">
      ${list("home.features")
        .map((f, i) => {
          const img = imageUrl(f.image);
          return `
      <a class="feature" ${hrefAttrs(f.href)}>
        <span class="feature__arrow">↗</span>
        <div class="feature__icon${img ? " feature__icon--image" : ""}" style="${ICON_BG[i % ICON_BG.length]}">${
          img ? `<img src="${esc(img)}" alt="" />` : esc(f.icon)
        }</div>
        <h3>${esc(f.title)}</h3>
        <p>${rich(f.desc)}</p>
      </a>`;
        })
        .join("")}
    </div>

    <div class="section-title">
      <h2>${text("home.updates_title")}</h2>
      <span>${text("home.updates_en")}</span>
      <a class="btn btn--ghost btn--sm" style="margin-left:auto" href="/feed.xml" target="_blank" rel="noopener">RSS</a>
    </div>
    <div class="list" id="home-updates">${skeleton(3)}</div>

    <div class="section-title"><h2>${text("home.community_title")}</h2><span>${text("home.community_en")}</span></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px" id="home-community">
      <div class="card">${skeleton(2)}</div>
      <div class="card">${skeleton(2)}</div>
    </div>

    <div id="home-gallery" class="home-gallery-anchor"></div>

    <div class="section-title"><h2>${text("about.team_title")}</h2><span>${text("about.team_en")}</span></div>
    <div id="home-members" class="member-grid">${skeleton(2)}</div>
  `;

  // 站内「直达攻坚营影像」按钮若用户已在首页，点击时直接平滑滚动
  root.querySelectorAll('a[href="#/?focus=gallery"]').forEach((a) => {
    a.addEventListener("click", (evt) => {
      const target = $("#home-gallery", root);
      if (target) {
        evt.preventDefault();
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });

  // 地球：首页用紧凑模式（小圆点 + 飞线），不显示气泡；管理台设置了主视觉图片时不画地球
  const globeBox = $("#home-globe", root);
  if (globeBox) {
    const earth = createEarth(globeBox, { projection: "globe", compact: true, arcs: true });
    ctx.onLeave = () => earth.destroy();
    const caption = $("#home-globe-caption", root);
    api
      .chatGeo()
      .then((g) => {
        if (!g.enabled) {
          caption.textContent = c("home.globe_fallback");
          return;
        }
        earth.setHome(g.home);
        earth.setPeople(g.people);
        const cities = new Set(g.people.map((p) => p.geo?.city).filter(Boolean));
        caption.innerHTML =
          `<span class="pill__dot"></span>${text("home.globe_caption", { members: g.people.length, cities: cities.size })}`;
      })
      .catch(() => {
        caption.textContent = c("home.globe_fallback");
      });
  }

  try {
    const stats = await api.stats();
    ctx.stats = stats;
    const box = $("#home-stats", root);
    box.innerHTML = ["members", "updates", "threads", "wall"]
      .map(
        (k) =>
          `<div class="stat"><div class="stat__num">0</div><div class="stat__label"><small>${text(`home.stat_${k}_en`)}</small>${text(`home.stat_${k}`)}</div></div>`,
      )
      .join("");
    [stats.members, stats.updates, stats.threads, stats.wall].forEach((n, i) =>
      countUp(box.querySelectorAll(".stat__num")[i], n),
    );
    ctx.paintOnline?.(stats.online);
  } catch {
    $("#home-stats", root).innerHTML = empty("概况加载失败");
  }

  try {
    const { items } = await api.updates({ limit: 5 });
    $("#home-updates", root).innerHTML = items.length
      ? items
          .map(
            (u) => `
        <a class="row row--link" href="#/updates/${encodeURIComponent(u.slug)}">
          <div style="flex:1;min-width:0">
            <div class="row__meta">
              ${u.version ? `<span class="tag tag--bamboo">${esc(u.version)}</span>` : ""}
              <span>${esc(fromNow(u.published_at || u.created_at))}</span>
              ${(u.tags || []).slice(0, 2).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
            </div>
            <div class="row__title">${esc(u.title)}</div>
            <div class="row__desc">${esc(u.summary)}</div>
          </div>
          <div class="muted" style="align-self:center;font-size:18px">→</div>
        </a>`,
          )
          .join("")
      : empty(c("home.updates_empty"));
  } catch (err) {
    fail($("#home-updates", root), err);
  }

  try {
    const [articles, shorts] = await Promise.all([
      api.posts({ tab: "article", limit: 4 }),
      api.posts({ tab: "short", limit: 4 }),
    ]);
    $("#home-community", root).innerHTML = `
      <div class="card">
        <div class="panel-title"><h3>${text("home.threads_title")}</h3><a class="small muted" href="#/feed?tab=article">全部 →</a></div>
        ${
          articles.items.length
            ? articles.items
                .map(
                  (t) => `
          <a class="row row--link" href="#/feed/p/${t.id}" style="padding:12px 4px">
            <div style="flex:1;min-width:0">
              <div class="row__title" style="font-size:14.5px">${esc(t.title || excerpt(t.body, 48))}</div>
              <div class="row__meta" style="margin:3px 0 0">
                <span>${esc(t.author_name || "成员")}</span>
                <span>${t.reply_count || 0} 回复</span>
                <span>${esc(fromNow(t.last_reply_at || t.created_at))}</span>
              </div>
            </div>
          </a>`,
                )
                .join("")
            : `<div class="muted small">${text("home.threads_empty")}</div>`
        }
      </div>
      <div class="card">
        <div class="panel-title"><h3>最新动态</h3><a class="small muted" href="#/feed?tab=short">全部 →</a></div>
        ${
          shorts.items.length
            ? shorts.items
                .map(
                  (p) => `
          <a href="#/feed/p/${p.id}" style="display:flex;gap:10px;padding:11px 0;border-top:1px solid var(--line)">
            ${avatar(p.author_name || "成员", p.avatar_hue || 200, 26, p.avatar_url)}
            <div style="min-width:0">
              <div class="small" style="font-weight:600">${esc(p.author_name || "成员")}
                <span class="muted" style="font-weight:400">${(p.media || []).length ? `· ${p.media.length} 个附件` : ""}</span></div>
              <div style="font-size:14px;line-height:1.6">${esc((p.body || "").slice(0, 60))}${(p.body || "").length > 60 ? "…" : ""}</div>
            </div>
          </a>`,
                )
                .join("")
            : `<div class="muted small">${text("home.clouds_empty")}</div>`
        }
      </div>`;
  } catch {
    $("#home-community", root).innerHTML = "";
  }

  // 专题影像墙（紧接在「社区里正在发生」下方）
  const focusGallery = new URLSearchParams(location.hash.split("?")[1] || "").get("focus") === "gallery";
  mountHomeGallery($("#home-gallery", root), { focus: focusGallery });

  // 原「关于」页的团队成员名录并入首页底部
  try {
    const roleLabel = { superadmin: "超级管理员", admin: "管理员", moderator: "版主", member: "成员" };
    const members = await api.members();
    $("#home-members", root).innerHTML = members.length
      ? members
          .map(
            (m) => `
        <div class="member-card">
          ${avatar(m.display_name, m.avatar_hue ?? 200, 40, m.avatar_url)}
          <div style="min-width:0">
            <div style="font-size:14px;font-weight:650">${esc(m.display_name)}</div>
            <div class="small muted">${roleLabel[m.role] || "成员"}${m.geo_city ? ` · 📍 ${esc(m.geo_city)}` : ""}</div>
          </div>
        </div>`,
          )
          .join("")
      : empty("暂无成员");
  } catch {
    $("#home-members", root).innerHTML = "";
  }
}

// ── 动态详情 ────────────────────────────────────────────────────────────
export async function renderUpdate(root, params) {
  root.innerHTML = `
    ${crumbs({ href: "#/", label: "首页" }, "动态", "update-crumb")}
    <article class="post-detail" id="update-body">${skeleton(3)}</article>`;
  try {
    const u = await api.update(params.slug);
    $("#update-crumb", root).textContent = u.title;
    $("#update-body", root).innerHTML = `
      <div class="row__meta">
        ${u.version ? `<span class="tag tag--bamboo">${esc(u.version)}</span>` : ""}
        <span>${esc(fromNow(u.published_at || u.created_at))}</span>
        <span>${esc(u.author || "")}</span>
      </div>
      <h1>${esc(u.title)}</h1>
      <p class="muted" style="font-size:15px">${esc(u.summary)}</p>
      <div class="post-body">${mdLite(u.body || "")}</div>
      ${
        (u.tags || []).length
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap">${u.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>`
          : ""
      }`;
    document.title = `${u.title} · ${c("site.name")}`;
  } catch (err) {
    fail($("#update-body", root), err);
  }
}

// ── 留言墙：云海 ────────────────────────────────────────────────────────
const KIND_LABEL = { text: "文字", image: "照片", audio: "语音", video: "视频" };
const WALL_VIEW_KEY = "mogan.wall.view";

const BOARD_TAB_KEY = "mogan.board.tab";
const KIND_ICON = { image: "📷", video: "🎬", audio: "🎙", text: "" };
const PAGE = 100;

/** 说话人：成员按显示名；访客单独标注，避免与同名成员混在一组 */
const speakerOf = (p) =>
  p.user_name ? { key: `u:${p.author_id ?? p.user_name}`, name: p.user_name, guest: false }
    : { key: `g:${p.guest_name || "访客"}`, name: p.guest_name || "访客", guest: true };

/** 搜索命中高亮：先按原文切分再逐段转义，绝不把未转义的文本拼进 HTML */
function markText(text, q) {
  const raw = String(text || "");
  if (!q) return esc(raw);
  const lower = raw.toLowerCase();
  const needle = q.toLowerCase();
  let out = "";
  let i = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, i)) {
    out += esc(raw.slice(i, at)) + `<mark>${esc(raw.slice(at, at + needle.length))}</mark>`;
    i = at + needle.length;
  }
  return out + esc(raw.slice(i));
}

export async function renderWall(root, _params, ctx) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let view = localStorage.getItem(WALL_VIEW_KEY) || (reduce ? "grid" : "sky");
  let tab = localStorage.getItem(BOARD_TAB_KEY) || "latest";

  root.innerHTML = `
    ${contentHead(
      "wall",
      `<div class="segmented" id="wall-view" role="group" aria-label="视图">
         <button data-view="sky" aria-pressed="${view === "sky"}">☁️ 云海</button>
         <button data-view="grid" aria-pressed="${view === "grid"}">▦ 列表</button>
       </div>`,
    )}
    <div class="wall-layout">
      <div class="wall-stage" data-view="${view}">
        <div class="wall-stage__main">
          <section class="sky" id="sky" ${view === "sky" ? "" : "hidden"} aria-label="留言云海">
            <div class="sky__hint">${text("wall.hint")}</div>
            <span class="pill sky__count" id="sky-count">—</span>
          </section>
          <section class="wall-grid" id="wall-grid" ${view === "grid" ? "" : "hidden"}>${skeleton(3)}</section>
        </div>

        <aside class="board" id="board" aria-label="留言板">
          <div class="board__head">
            <div>
              <h3>${text("wall.board_title")} <small>${text("wall.board_en")}</small></h3>
              <div class="small muted" id="board-stat">—</div>
            </div>
            <span class="board__live" title="实时更新"><span class="pill__dot"></span>LIVE</span>
          </div>
          <div class="board__search">
            <span aria-hidden="true">⌕</span>
            <input class="input input--sm" id="board-q" type="search" placeholder="${text("wall.board_search")}" autocomplete="off" />
          </div>
          <div class="segmented board__tabs" id="board-tabs" role="tablist">
            <button data-tab="latest" aria-pressed="${tab === "latest"}">${text("wall.tab_latest")}</button>
            <button data-tab="popular" aria-pressed="${tab === "popular"}">${text("wall.tab_popular")}</button>
            <button data-tab="people" aria-pressed="${tab === "people"}">${text("wall.tab_people")}</button>
          </div>
          <div class="board__list" id="board-list" role="list">${skeleton(3)}</div>
          <button class="btn btn--ghost btn--sm board__more" id="board-more" hidden>${text("wall.board_more")}</button>
        </aside>
      </div>

      <section class="composer" id="wall-composer">
        <div class="composer__top">
          ${avatar(ctx.user?.display_name || "客", ctx.user?.avatar_hue ?? 210, 38, ctx.user?.avatar_url)}
          <div style="flex:1;min-width:0">
            ${ctx.user ? "" : `<input class="input" id="wall-guest" placeholder="${text("wall.guest_placeholder")}" maxlength="24" style="margin-bottom:8px" />`}
            <textarea class="textarea" id="wall-text" placeholder="${text("wall.question")}" maxlength="600"></textarea>
          </div>
        </div>
        <div id="wall-attachment"></div>
        <div class="composer__foot">
          <div class="composer__tools">
            <button class="tool-btn" id="pick-photo-btn" type="button">📷 照片</button>
            <button class="tool-btn" id="pick-video-btn" type="button">🎞 视频</button>
            <button class="tool-btn" id="rec-audio" type="button">🎙 录音</button>
            <button class="tool-btn" id="rec-video" type="button">🎬 录像</button>
            <input type="file" id="pick-photo" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
            <input type="file" id="pick-video" accept="video/mp4,video/webm,video/quicktime" hidden />
          </div>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <div class="mood-chips" id="wall-moods">
              ${list("wall.moods")
                .map((m) => `<button class="mood" data-mood="${esc(m.label)}" aria-pressed="false">${esc(m.label)}</button>`)
                .join("")}
            </div>
            <span class="small muted" id="wall-count">0/600</span>
            <button class="btn btn--primary btn--sm" id="wall-submit">${text("wall.submit")}</button>
          </div>
        </div>
      </section>
    </div>`;

  const posts = new Map();
  const skyEl = $("#sky", root);
  const grid = $("#wall-grid", root);
  const stage = $(".wall-stage", root);
  const boardList = $("#board-list", root);
  const moreBtn = $("#board-more", root);
  let query = "";
  let linked = null; // 当前云 ↔ 留言板联动的留言 id
  let releaseTimer = 0;
  const fresh = new Set(); // 刚到的留言，留言板里闪一下

  // ── 云 ↔ 留言板 联动 ──────────────────────────────────────────────────
  const setLinked = (id, { scroll = false } = {}) => {
    linked = id;
    boardList.querySelectorAll(".board-item[aria-current]").forEach((n) => n.removeAttribute("aria-current"));
    if (id == null) return;
    const item = boardList.querySelector(`[data-board="${id}"]`);
    if (!item) return;
    item.setAttribute("aria-current", "true");
    if (scroll) {
      // 只滚动留言板自己，不带动整页
      const top = item.offsetTop - boardList.offsetTop;
      if (top < boardList.scrollTop || top + item.offsetHeight > boardList.scrollTop + boardList.clientHeight) {
        boardList.scrollTo({ top: top - boardList.clientHeight / 2 + item.offsetHeight / 2, behavior: "smooth" });
      }
    }
  };

  const open = (post) => {
    if (!post) return;
    setLinked(post.id, { scroll: true });
    sky.highlight(post.id);
    // 关掉详情后，这朵云再亮一会儿，方便在天空里找到它
    openCloud(posts.get(post.id) || post, ctx, actions, { onClose: () => release(2500) });
  };

  const sky = createSky(skyEl, {
    onOpen: open,
    onHover: (id) => {
      if (id != null) setLinked(id, { scroll: true });
      else if (!boardList.matches(":hover")) setLinked(null);
    },
  });

  /** 留言板指向一条留言：云发光并停下；点击时还把它所在航道滑到画面中央 */
  const point = (id, { focus = false } = {}) => {
    clearTimeout(releaseTimer);
    sky.highlight(id);
    if (focus) sky.focus(id);
    setLinked(id);
    if (view === "grid" && focus) {
      const card = grid.querySelector(`[data-card="${id}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
      card?.classList.add("wall-card--flash");
      setTimeout(() => card?.classList.remove("wall-card--flash"), 1600);
    }
  };
  const release = (delay = 0) => {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      sky.highlight(null);
      setLinked(null);
    }, delay);
  };

  const paintCount = () => {
    $("#sky-count", root).textContent = `☁️ ${sky.size} 朵云`;
  };

  // ── 留言板渲染 ────────────────────────────────────────────────────────
  const matches = (p) => {
    if (!query) return true;
    const sp = speakerOf(p);
    const hay = [p.text, sp.name, p.mood, KIND_LABEL[p.kind]].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(query.toLowerCase());
  };

  const itemHtml = (p, rank = 0) => {
    const sp = speakerOf(p);
    const snippet = p.text ? markText(p.text.slice(0, 80), query) + (p.text.length > 80 ? "…" : "") : `<span class="muted">（${KIND_LABEL[p.kind]}）</span>`;
    return `
      <button class="board-item ${fresh.has(p.id) ? "board-item--new" : ""}" data-board="${p.id}" role="listitem"
              ${linked === p.id ? 'aria-current="true"' : ""}>
        ${rank ? `<span class="board-item__rank" data-rank="${rank}">${rank <= 3 ? ["🥇", "🥈", "🥉"][rank - 1] : rank}</span>` : ""}
        ${avatar(sp.name, p.avatar_hue ?? 200, 30, p.avatar_url)}
        <span class="board-item__body">
          <span class="board-item__top">
            <b>${markText(sp.name, query)}</b>${sp.guest ? '<span class="tag">访客</span>' : ""}
            ${p.mood ? `<span class="board-item__mood">${markText(p.mood, query)}</span>` : ""}
            <time datetime="${esc(p.created_at)}">${esc(fromNow(p.created_at))}</time>
          </span>
          <span class="board-item__text">${KIND_ICON[p.kind] ? `<span aria-hidden="true">${KIND_ICON[p.kind]}</span> ` : ""}${snippet}</span>
        </span>
        <span class="board-item__likes" data-liked="${p.liked}">♥ ${p.likes ?? 0}</span>
      </button>`;
  };

  const renderBoard = () => {
    const all = [...posts.values()];
    const shown = all.filter(matches);
    const speakers = new Set(all.map((p) => speakerOf(p).key));
    $("#board-stat", root).textContent = query
      ? `找到 ${shown.length} / ${all.length} 条`
      : `共 ${all.length} 条 · 来自 ${speakers.size} 人`;

    if (!shown.length) {
      boardList.innerHTML = `<div class="board__empty">${query ? "没有匹配的留言。换个关键词试试？" : "还没有留言。"}</div>`;
      return;
    }
    if (tab === "people") {
      const groups = new Map();
      for (const p of shown) {
        const sp = speakerOf(p);
        if (!groups.has(sp.key)) groups.set(sp.key, { ...sp, hue: p.avatar_hue ?? 200, url: p.avatar_url, items: [], likes: 0 });
        const g = groups.get(sp.key);
        g.items.push(p);
        g.likes += p.likes || 0;
      }
      const ordered = [...groups.values()]
        .map((g) => ({ ...g, items: g.items.sort((a, b) => b.id - a.id) }))
        .sort((a, b) => b.items.length - a.items.length || b.items[0].id - a.items[0].id);
      boardList.innerHTML = ordered
        .map(
          (g, i) => `
        <details class="board-group" ${query || i < 4 ? "open" : ""}>
          <summary>
            ${avatar(g.name, g.hue, 26, g.url)}
            <b>${markText(g.name, query)}</b>${g.guest ? '<span class="tag">访客</span>' : ""}
            <span class="board-group__meta">${g.items.length} 条 · ♥ ${g.likes}</span>
          </summary>
          ${g.items.map((p) => itemHtml(p)).join("")}
        </details>`,
        )
        .join("");
    } else {
      const sorted =
        tab === "popular"
          ? shown.sort((a, b) => (b.likes || 0) - (a.likes || 0) || b.id - a.id)
          : shown.sort((a, b) => b.id - a.id);
      boardList.innerHTML = sorted.map((p, i) => itemHtml(p, tab === "popular" ? i + 1 : 0)).join("");
    }
  };

  // 悬停留言板 → 云发光；离开 → 稍后恢复；点击 → 云滑到中央并打开留言
  boardList.addEventListener("mouseover", (evt) => {
    const item = evt.target.closest("[data-board]");
    if (item && Number(item.dataset.board) !== linked) point(Number(item.dataset.board));
  });
  boardList.addEventListener("mouseleave", () => release(600));
  boardList.addEventListener("focusin", (evt) => {
    const item = evt.target.closest("[data-board]");
    if (item) point(Number(item.dataset.board));
  });
  boardList.addEventListener("click", (evt) => {
    const item = evt.target.closest("[data-board]");
    if (!item) return;
    const id = Number(item.dataset.board);
    point(id, { focus: true });
    open(posts.get(id));
  });

  $("#board-tabs", root).addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-tab]");
    if (!btn) return;
    tab = btn.dataset.tab;
    localStorage.setItem(BOARD_TAB_KEY, tab);
    root.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
    boardList.scrollTop = 0;
    renderBoard();
  });
  let searchTimer = 0;
  $("#board-q", root).addEventListener("input", (evt) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = evt.target.value.trim();
      boardList.scrollTop = 0;
      renderBoard();
    }, 150);
  });
  // 搜索框里回车：直接打开第一条结果
  $("#board-q", root).addEventListener("keydown", (evt) => {
    if (evt.key !== "Enter") return;
    const first = boardList.querySelector("[data-board]");
    if (first) first.click();
  });

  // ── 列表视图与通用动作 ────────────────────────────────────────────────
  const actions = {
    liked(id, res) {
      const post = posts.get(id);
      if (post) Object.assign(post, { liked: res.liked, likes: res.likes });
      sky.update(id, { liked: res.liked, likes: res.likes });
      const btn = grid.querySelector(`[data-like="${id}"]`);
      if (btn) {
        btn.dataset.liked = String(res.liked);
        btn.querySelector("[data-count]").textContent = res.likes;
      }
      renderBoard();
    },
    removed(id) {
      posts.delete(id);
      sky.remove([id]);
      grid.querySelector(`[data-card="${id}"]`)?.remove();
      if (linked === id) release();
      renderBoard();
      paintCount();
    },
  };

  const paintGrid = () => {
    const listed = [...posts.values()].sort((a, b) => b.id - a.id);
    grid.innerHTML = listed.length ? listed.map((p) => wallCard(p)).join("") : empty(c("wall.empty"));
  };
  grid.addEventListener("click", async (evt) => {
    const likeBtn = evt.target.closest("[data-like]");
    if (likeBtn) {
      evt.stopPropagation();
      await like(Number(likeBtn.dataset.like), ctx, actions, likeBtn);
      return;
    }
    const card = evt.target.closest("[data-card]");
    if (card && !evt.target.closest("audio,video")) open(posts.get(Number(card.dataset.card)));
  });

  $("#wall-view", root).addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-view]");
    if (!btn) return;
    view = btn.dataset.view;
    localStorage.setItem(WALL_VIEW_KEY, view);
    stage.dataset.view = view;
    root.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    skyEl.hidden = view !== "sky";
    grid.hidden = view !== "grid";
  });

  const arrive = (p, { launch = true } = {}) => {
    if (posts.has(p.id)) return;
    posts.set(p.id, p);
    sky.add(p, { launch });
    fresh.add(p.id);
    setTimeout(() => {
      fresh.delete(p.id);
      boardList.querySelector(`[data-board="${p.id}"]`)?.classList.remove("board-item--new");
    }, 2400);
    paintGrid();
    renderBoard();
    paintCount();
  };

  // 实时：新云飘进来（留言板同步插入并闪一下）、点赞改变热门排名、被隐藏的云散去
  const offs = [
    onAppEvent("wall.post", (p) => arrive(p)),
    onAppEvent("wall.like", ({ id, likes }) => {
      const post = posts.get(id);
      if (!post) return;
      post.likes = likes;
      sky.update(id, { likes });
      const count = grid.querySelector(`[data-like="${id}"] [data-count]`);
      if (count) count.textContent = likes;
      renderBoard();
    }),
    onAppEvent("wall.remove", ({ ids }) => ids.forEach((id) => actions.removed(id))),
  ];
  // 每分钟刷新一次"x 分钟前"
  const clockTimer = setInterval(() => {
    boardList.querySelectorAll("time[datetime]").forEach((t) => { t.textContent = fromNow(t.getAttribute("datetime")); });
  }, 60000);
  ctx.onLeave = () => {
    offs.forEach((off) => off());
    clearInterval(clockTimer);
    clearTimeout(releaseTimer);
    sky.destroy();
    composer.dispose();
  };

  const composer = wireComposer(root, ctx, (post) => {
    if (post.status !== "approved") {
      toast("已提交，审核通过后会飘上天空 ☁️");
      return;
    }
    toast("☁️ 已放飞");
    arrive(post);
  });

  // 分页：留言板与云海始终是同一批留言，"加载更多"两边一起追加
  const loadMore = async () => {
    const oldest = Math.min(...posts.keys());
    moreBtn.disabled = true;
    try {
      const { items } = await api.wall({ limit: PAGE, before: oldest });
      items.forEach((p) => posts.set(p.id, p));
      sky.addMany(items);
      paintGrid();
      renderBoard();
      paintCount();
      moreBtn.hidden = items.length < PAGE;
    } catch (err) {
      toast(err.detail || "加载失败", "error");
    } finally {
      moreBtn.disabled = false;
    }
  };
  moreBtn.addEventListener("click", loadMore);

  try {
    const { items } = await api.wall({ limit: PAGE });
    items.forEach((p) => posts.set(p.id, p));
    sky.setPosts(items);
    paintGrid();
    renderBoard();
    paintCount();
    moreBtn.hidden = items.length < PAGE;
    if (!items.length) {
      skyEl.insertAdjacentHTML("beforeend", '<div class="sky__empty"><div>天空还是空的<br><span class="small muted">写下第一句话，放飞第一朵云。</span></div></div>');
    }
  } catch (err) {
    fail(grid, err);
    fail(boardList, err);
  }
}

function wallCard(p) {
  const name = p.user_name || p.guest_name || "访客";
  const media =
    p.kind === "image" && p.media_url
      ? `<img src="${esc(p.media_url)}" alt="" loading="lazy" />`
      : p.kind === "audio" && p.media_url
        ? `<audio controls preload="none" src="${esc(p.media_url)}"></audio>`
        : p.kind === "video" && p.media_url
          ? `<video controls preload="metadata" playsinline src="${esc(p.media_url)}"></video>`
          : "";
  return `
    <article class="wall-card" data-card="${p.id}">
      <div class="wall-card__head">
        ${avatar(name, p.avatar_hue ?? 200, 26, p.avatar_url)}
        <span class="wall-card__name">${esc(name)}</span>
        ${p.mood ? `<span class="tag">${esc(p.mood)}</span>` : ""}
        <span class="wall-card__time">${esc(fromNow(p.created_at))}</span>
      </div>
      ${p.text ? `<div class="wall-card__text">${renderMentionsText(p.text)}</div>` : ""}
      ${media ? `<div class="wall-card__media">${media}</div>` : ""}
      <div class="wall-card__foot">
        <button class="like-btn" data-like="${p.id}" data-liked="${p.liked}">♥ <span data-count>${p.likes ?? 0}</span></button>
        ${p.kind !== "text" ? `<span class="small muted">${KIND_LABEL[p.kind]}</span>` : ""}
      </div>
    </article>`;
}

async function like(id, ctx, actions, btn) {
  if (!ctx.user) {
    toast("登录后才能点赞", "error");
    return ctx.openAuth?.();
  }
  try {
    const res = await api.likeWall(id);
    actions.liked(id, res);
    if (btn) {
      btn.classList.remove("is-pop");
      void btn.offsetWidth;
      btn.classList.add("is-pop");
    }
  } catch (err) {
    toast(err.detail || "操作失败", "error");
  }
}

/** 点开一朵云：完整内容 + 点赞 + （版主）审核 */
function openCloud(p, ctx, actions, { onClose } = {}) {
  if (!p) return;
  const name = p.user_name || p.guest_name || "访客";
  const media =
    p.kind === "image" && p.media_url
      ? `<img src="${esc(p.media_url)}" alt="${esc(p.text || "照片")}" />`
      : p.kind === "video" && p.media_url
        ? `<video controls autoplay playsinline src="${esc(p.media_url)}"></video>`
        : p.kind === "audio" && p.media_url
          ? `<audio controls autoplay src="${esc(p.media_url)}"></audio>`
          : "";
  const moderator = can(ctx.user, "content.moderate");
  openModal(
    `<div style="display:flex;gap:12px;align-items:center;margin-bottom:16px">
       ${avatar(name, p.avatar_hue ?? 200, 40, p.avatar_url)}
       <div><div style="font-weight:650">${esc(name)}${p.guest_name ? ' <span class="tag">访客</span>' : ""}</div>
       <div class="small muted">${esc(fromNow(p.created_at))}${p.mood ? ` · ${esc(p.mood)}` : ""}${p.kind !== "text" ? ` · ${KIND_LABEL[p.kind]}` : ""}</div></div>
     </div>
     ${media ? `<div class="cloud-detail__media">${media}</div>` : ""}
     ${p.text ? `<div class="cloud-detail__text">${renderMentionsText(p.text)}</div>` : ""}
     <div class="cloud-detail__foot">
       <button class="like-btn" id="cd-like" data-liked="${p.liked}">♥ <span data-count>${p.likes ?? 0}</span></button>
       ${
         moderator
           ? `<span style="margin-left:auto;display:flex;gap:6px">
                <button class="btn btn--sm" id="cd-hide">隐藏</button>
                <button class="btn btn--sm btn--danger" id="cd-del">删除</button></span>`
           : ""
       }
     </div>`,
    {
      wide: p.kind === "image" || p.kind === "video",
      onClose,
      onMount(view) {
        const likeBtn = $("#cd-like", view);
        likeBtn.addEventListener("click", async () => {
          await like(p.id, ctx, {
            liked: (id, res) => {
              actions.liked(id, res);
              likeBtn.dataset.liked = String(res.liked);
              likeBtn.querySelector("[data-count]").textContent = res.likes;
            },
          }, likeBtn);
        });
        const moderate = async (action) => {
          try {
            if (action === "delete") {
              if (!confirm("删除这条留言？媒体文件会一并删除。")) return;
              await api.deleteWall(p.id);
            } else {
              await api.moderateWall(p.id, "hidden");
            }
            actions.removed(p.id);
            closeModal();
            toast(action === "delete" ? "已删除" : "已隐藏");
          } catch (err) {
            toast(err.detail || "操作失败", "error");
          }
        };
        $("#cd-hide", view)?.addEventListener("click", () => moderate("hide"));
        $("#cd-del", view)?.addEventListener("click", () => moderate("delete"));
      },
    },
  );
}

/**
 * 放飞台：文字 + 一个附件（照片 / 视频文件 / 录音 / 录像）。
 * 附件先预览、可撤销，点「放飞」才上传——比"录完立刻上传"更不容易手滑。
 */
function wireComposer(root, ctx, onPosted) {
  const textarea = $("#wall-text", root);
  const detachMention = ctx.user ? attachMentionPicker(textarea) : null;
  const box = $("#wall-attachment", root);
  let mood = null;
  let attachment = null; // { file, kind, url, seconds }
  let recorder = null;
  let stream = null;

  const moodBox = $("#wall-moods", root);
  moodBox.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-mood]");
    if (!btn) return;
    const isSame = btn.getAttribute("aria-pressed") === "true";
    moodBox.querySelectorAll("[data-mood]").forEach((b) => b.setAttribute("aria-pressed", "false"));
    mood = isSame ? null : btn.dataset.mood;
    if (!isSame) btn.setAttribute("aria-pressed", "true");
  });
  textarea.addEventListener("input", () => {
    $("#wall-count", root).textContent = `${textarea.value.length}/600`;
  });

  const clearAttachment = () => {
    if (attachment?.url) URL.revokeObjectURL(attachment.url);
    attachment = null;
    box.innerHTML = "";
  };
  const stopStream = () => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };

  const showAttachment = (file, kind, seconds = 0) => {
    clearAttachment();
    const url = URL.createObjectURL(file);
    attachment = { file, kind, url, seconds };
    const preview =
      kind === "image"
        ? `<img class="attachment__thumb" src="${url}" alt="" />`
        : kind === "video"
          ? `<video class="attachment__thumb" src="${url}" muted playsinline></video>`
          : `<audio controls src="${url}"></audio>`;
    box.innerHTML = `
      <div class="attachment">
        ${preview}
        <div style="flex:1;min-width:0">
          <div class="small" style="font-weight:600">${{ image: "📷 照片", video: "🎬 视频", audio: "🎙 语音" }[kind]}</div>
          <div class="small muted">${(file.size / 1048576).toFixed(1)} MB${seconds ? ` · ${Math.round(seconds)} 秒` : ""} · 媒体留言需审核后上墙</div>
        </div>
        <button class="btn btn--ghost btn--sm" id="att-clear" aria-label="移除附件">✕</button>
      </div>`;
    $("#att-clear", box).onclick = clearAttachment;
  };

  const pick = (inputId, kind) => {
    const input = $(`#${inputId}`, root);
    input.onchange = () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) showAttachment(file, kind);
    };
    input.click();
  };
  $("#pick-photo-btn", root).onclick = () => pick("pick-photo", "image");
  $("#pick-video-btn", root).onclick = () => pick("pick-video", "video");

  async function record(kind) {
    if (!navigator.mediaDevices?.getUserMedia) return toast("浏览器不支持录音/录像", "error");
    if (!window.MediaRecorder) return toast("浏览器不支持 MediaRecorder", "error");
    try {
      stream = await navigator.mediaDevices.getUserMedia(
        kind === "audio" ? { audio: true } : { audio: true, video: { width: 640, height: 480 } },
      );
    } catch {
      return toast("未获得麦克风/摄像头权限", "error");
    }
    const mime = kind === "audio"
      ? (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "")
      : (MediaRecorder.isTypeSupported("video/webm") ? "video/webm" : "");
    if (!mime) {
      stopStream();
      return toast("当前浏览器不支持 webm 录制", "error");
    }
    const chunks = [];
    const started = performance.now();
    recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (evt) => { if (evt.data.size) chunks.push(evt.data); };
    recorder.onstop = () => {
      stopStream();
      const blob = new Blob(chunks, { type: mime });
      if (blob.size) showAttachment(new File([blob], `greeting.webm`, { type: mime }), kind, (performance.now() - started) / 1000);
      else box.innerHTML = "";
    };
    recorder.start();
    box.innerHTML = `
      <div class="attachment">
        <span class="recording-dot"></span>
        <div style="flex:1" class="small">正在${kind === "audio" ? "录音" : "录像"}… <span id="rec-time" class="mono">0s</span></div>
        <button class="btn btn--sm" id="rec-stop">完成</button>
        <button class="btn btn--sm btn--ghost" id="rec-cancel">取消</button>
      </div>`;
    const timer = setInterval(() => {
      const node = $("#rec-time", box);
      if (node) node.textContent = `${Math.round((performance.now() - started) / 1000)}s`;
      else clearInterval(timer);
    }, 500);
    $("#rec-stop", box).onclick = () => { clearInterval(timer); recorder.stop(); };
    $("#rec-cancel", box).onclick = () => {
      clearInterval(timer);
      recorder.onstop = null;
      recorder.stop();
      stopStream();
      box.innerHTML = "";
    };
  }
  $("#rec-audio", root).onclick = () => record("audio");
  $("#rec-video", root).onclick = () => record("video");

  const submit = $("#wall-submit", root);
  submit.addEventListener("click", async () => {
    const text = textarea.value.trim();
    const guest = $("#wall-guest", root)?.value.trim();
    if (!text && !attachment) return toast("写点什么，或附上一张照片 / 一段视频", "error");
    submit.disabled = true;
    try {
      let post;
      if (attachment) {
        const form = new FormData();
        form.append("file", attachment.file);
        form.append("text", text);
        form.append("mood", mood || "");
        if (attachment.seconds) form.append("seconds", String(attachment.seconds.toFixed(1)));
        if (guest) form.append("guest_name", guest);
        submit.textContent = "上传中…";
        post = await api.postWallMedia(form);
      } else {
        post = await api.postWall({ text, mood, guest_name: guest || null });
      }
      textarea.value = "";
      $("#wall-count", root).textContent = "0/600";
      clearAttachment();
      onPosted(post);
    } catch (err) {
      toast(err.detail || "发布失败", "error");
    } finally {
      submit.disabled = false;
      submit.textContent = "放飞 ↑";
    }
  });

  return {
    dispose() {
      detachMention?.();
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      stopStream();
      clearAttachment();
    },
  };
}

// ── 论坛 ────────────────────────────────────────────────────────────────
export async function renderForum(root, _params, ctx) {
  root.innerHTML = `
    ${contentHead("forum", `<button class="btn btn--primary" id="new-thread">${text("forum.new")}</button>`)}
    <div class="cat-grid" id="cats">${skeleton(2)}</div>
    <div class="section-title"><h2>${text("forum.latest_title")}</h2><span>${text("forum.latest_en")}</span>
      <input class="input input--sm" id="forum-q" placeholder="${text("forum.search")}" style="margin-left:auto;max-width:240px" />
    </div>
    <div class="list" id="recent">${skeleton(3)}</div>`;

  $("#new-thread", root).addEventListener("click", () => openThreadComposer(ctx));

  try {
    const { items } = await api.categories();
    $("#cats", root).innerHTML = items.length
      ? items
          .map(
            (c) => `
        <a class="cat" href="#/forum/c/${encodeURIComponent(c.slug)}">
          <h3>${esc(c.name)}</h3>
          <p>${esc(c.description || "")}</p>
          <div class="cat__foot"><span>${c.thread_count} 主题</span><span>${c.reply_count} 回复</span></div>
        </a>`,
          )
          .join("")
      : empty(c("forum.cats_empty"));
  } catch (err) {
    fail($("#cats", root), err);
  }

  let timer = null;
  $("#forum-q", root).addEventListener("input", (evt) => {
    clearTimeout(timer);
    timer = setTimeout(() => loadThreads($("#recent", root), { q: evt.target.value.trim() }), 260);
  });
  await loadThreads($("#recent", root), {});
}

async function loadThreads(target, params) {
  try {
    const { items } = await api.threads({ ...params, limit: 30 });
    target.innerHTML = items.length
      ? items
          .map(
            (t) => `
        <a class="row row--link" href="#/forum/t/${t.id}">
          ${avatar(t.author_name || "匿名", t.avatar_hue ?? 200, 34, t.avatar_url)}
          <div style="flex:1;min-width:0">
            <div class="row__meta">
              ${t.pinned ? '<span class="tag tag--bamboo">置顶</span>' : ""}
              ${t.locked ? '<span class="tag">已锁定</span>' : ""}
              <span>${esc(t.category_name)}</span>
              <span>${esc(t.author_name || "匿名")}</span>
              <span>${esc(fromNow(t.last_reply_at || t.created_at))}</span>
            </div>
            <div class="row__title">${esc(t.title)}</div>
            <div class="row__desc">${esc(excerpt(t.body))}</div>
          </div>
          <div style="text-align:right;flex-shrink:0;align-self:center">
            <div style="font-size:18px;font-weight:700;font-variant-numeric:tabular-nums">${t.reply_count}</div>
            <div class="small muted">回复</div>
          </div>
        </a>`,
          )
          .join("")
      : empty(params.q ? "没有找到相关讨论。" : "这个话题下还没有讨论。");
  } catch (err) {
    fail(target, err);
  }
}

export async function renderCategory(root, params, ctx) {
  root.innerHTML = `
    ${crumbs({ href: "#/forum", label: "论坛" }, "分类", "cat-name")}
    <div class="page-head">
      <div><div class="eyebrow">Category</div><h1 id="cat-title">加载中…</h1><p id="cat-desc"></p></div>
      <button class="btn btn--primary" id="new-thread">${text("forum.new")}</button>
    </div>
    <div class="list" id="threads">${skeleton(3)}</div>`;

  $("#new-thread", root).addEventListener("click", () => openThreadComposer(ctx, params.slug));

  try {
    const { items } = await api.categories();
    const cat = items.find((c) => c.slug === params.slug);
    if (cat) {
      $("#cat-title", root).textContent = cat.name;
      $("#cat-desc", root).textContent = cat.description || "";
      $("#cat-name", root).textContent = cat.name;
      document.title = `${cat.name} · 论坛`;
    }
  } catch { /* 分类信息拿到不拿得到，都不影响列表 */ }
  await loadThreads($("#threads", root), { category: params.slug });
}

export async function renderThread(root, params, ctx) {
  root.innerHTML = `${crumbs({ href: "#/forum", label: "论坛" }, "主题")}
    <div id="thread-body">${skeleton(3)}</div>`;

  const moderator = can(ctx.user, "content.moderate");
  try {
    const { thread, replies } = await api.thread(params.id);
    document.title = `${thread.title} · 论坛`;
    // 拿到主题后，返回按钮指向它所在的分类
    const catHref = thread.category_slug ? `#/forum/c/${encodeURIComponent(thread.category_slug)}` : "#/forum";
    $(".crumbs", root).outerHTML = crumbs(
      { href: catHref, label: thread.category_slug ? thread.category_name || "分类" : "论坛" },
      thread.title,
    );
    $("#thread-body", root).innerHTML = `
      <article class="post-detail">
        <div class="row__meta">
          ${thread.pinned ? '<span class="tag tag--bamboo">置顶</span>' : ""}
          ${thread.locked ? '<span class="tag">已锁定</span>' : ""}
          <span>${esc(thread.category_name)}</span>
          <span>${thread.views} 次浏览</span>
          <span>${esc(fromNow(thread.created_at))}</span>
          ${
            moderator
              ? `<span style="margin-left:auto;display:flex;gap:6px">
                   <button class="btn btn--xs" data-mod="pin">${thread.pinned ? "取消置顶" : "置顶"}</button>
                   <button class="btn btn--xs" data-mod="lock">${thread.locked ? "解锁" : "锁定"}</button>
                   <button class="btn btn--xs btn--danger" data-mod="delete">删除主题</button>
                 </span>`
              : ""
          }
        </div>
        <h1>${esc(thread.title)}</h1>
        <div style="display:flex;align-items:center;gap:8px">
          ${avatar(thread.author_name || "匿名", thread.avatar_hue ?? 200, 26, thread.avatar_url)}
          <span class="small">${esc(thread.author_name || "匿名")}</span>
        </div>
        <div class="post-body">${mdLite(thread.body)}</div>
      </article>
      <div class="thread-replies">
        <div class="section-title"><h2>${replies.length} 条回复</h2><span>Replies</span></div>
        <div id="replies" class="card">
          ${
            replies.length
              ? replies
                  .map(
                    (r) => `
            <div class="reply" data-reply="${r.id}">
              ${avatar(r.author_name || "匿名", r.avatar_hue ?? 200, 32, r.avatar_url)}
              <div class="reply__body">
                <div class="reply__head"><span class="reply__name">${esc(r.author_name || "匿名")}</span><span>${esc(fromNow(r.created_at))}</span>
                  ${moderator ? `<span class="reply__tools"><button class="btn btn--xs btn--danger" data-del-reply="${r.id}">删除</button></span>` : ""}
                </div>
                <div class="reply__text">${mdLite(r.body)}</div>
              </div>
            </div>`,
                  )
                  .join("")
              : '<div class="muted small" style="padding:6px 0">还没有回复，来说第一句。</div>'
          }
        </div>
        <div style="margin-top:20px">
          ${
            thread.locked
              ? '<div class="empty">该主题已锁定，不能回复。</div>'
              : ctx.user
                ? `<div class="card"><div class="field"><label>回复</label>
                     <div id="reply-editor"></div>
                   </div>
                   <div style="display:flex;justify-content:flex-end;margin-top:12px">
                     <button class="btn btn--primary" id="reply-submit">发布回复</button>
                   </div></div>`
                : '<div class="empty"><a href="#/forum" id="need-login">登录</a> 后参与讨论。</div>'
          }
        </div>
      </div>`;

    loginLink(ctx, root);

    // 点击正文或回复里的内联图片放大预览
    root.addEventListener("click", (evt) => {
      if (evt.target.matches(".post-body img.md-img, .reply__text img.md-img")) {
        openImageLightbox(evt.target.getAttribute("src"), evt.target.getAttribute("alt") || "");
      }
    });

    const uploadForumImg = async (file) => {
      const form = new FormData();
      form.append("file", file);
      const res = await api.uploadForumImage(form);
      return res.url;
    };

    const replyHost = $("#reply-editor", root);
    const replyEditor = replyHost
      ? createRichEditor(replyHost, {
          placeholder: "写下你的回复…支持标题、列表、表格、代码块、@提及，或 Ctrl+V 粘贴截图",
          minHeight: 140,
          uploadImage: uploadForumImg,
          attachMention: attachEditableMentionPicker,
        })
      : null;
    if (replyEditor) {
      ctx.onLeave = () => replyEditor.destroy();
    }

    $("#reply-submit", root)?.addEventListener("click", async () => {
      const body = replyEditor ? replyEditor.getMarkdown() : "";
      if (!body) return toast("回复不能为空", "error");
      try {
        await api.reply(thread.id, body);
        replyEditor?.destroy();
        toast("回复已发布");
        await renderThread(root, params, ctx);
      } catch (err) {
        toast(err.detail || "发布失败", "error");
      }
    });

    root.querySelectorAll("[data-mod]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const action = btn.dataset.mod;
        try {
          if (action === "delete") {
            if (!confirm("删除主题会连同全部回复一起删除，确定？")) return;
            await api.deleteThread(thread.id);
            toast("主题已删除");
            // 替换而不是新增历史：否则「返回」会回到这个已删除的主题
            replaceRoute("#/forum");
            return;
          }
          await (action === "pin" ? api.pinThread(thread.id) : api.lockThread(thread.id));
          await renderThread(root, params, ctx);
        } catch (err) {
          toast(err.detail || "操作失败", "error");
        }
      }),
    );
    root.querySelectorAll("[data-del-reply]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!confirm("删除这条回复？")) return;
        try {
          await api.deleteReply(Number(btn.dataset.delReply));
          toast("回复已删除");
          await renderThread(root, params, ctx);
        } catch (err) {
          toast(err.detail || "操作失败", "error");
        }
      }),
    );
  } catch (err) {
    fail($("#thread-body", root), err);
  }
}

async function openThreadComposer(ctx, presetCategory) {
  if (!ctx.user) return ctx.openAuth?.();
  let categories = [];
  try {
    categories = (await api.categories()).items;
  } catch {
    return toast("分类加载失败", "error");
  }
  if (!categories.length) return toast("还没有分类，请联系管理员", "error");

  openModal(
    `<h2>发布主题</h2>
     <p class="modal__sub">标题说清问题，正文给出复现路径或背景。</p>
     <div style="display:flex;flex-direction:column;gap:14px">
       <div class="field"><label for="t-cat">分类</label>
         <select class="select" id="t-cat">
           ${categories.map((c) => `<option value="${c.id}" ${c.slug === presetCategory ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
         </select>
       </div>
       <div class="field"><label for="t-title">标题</label>
         <input class="input" id="t-title" maxlength="120" placeholder="例如：GeoCard 的 bbox 为什么要求 4~6 个数字？" />
       </div>
        <div class="field"><label>正文</label>
          <div id="t-editor"></div>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
        <button class="btn" data-close>取消</button>
        <button class="btn btn--primary" id="t-submit">发布</button>
      </div>`,
    {
      wide: true,
      onMount(view) {
        const uploadForumImg = async (file) => {
          const form = new FormData();
          form.append("file", file);
          const res = await api.uploadForumImage(form);
          return res.url;
        };
        const editor = createRichEditor(view.querySelector("#t-editor"), {
          placeholder: "写下正文…支持标题、列表、表格、代码块、@提及，或直接拖入 / Ctrl+V 粘贴截图",
          minHeight: 220,
          uploadImage: uploadForumImg,
          attachMention: attachEditableMentionPicker,
        });
        view.querySelector("[data-close]").onclick = () => {
          editor.destroy();
          closeModal();
        };
        view.querySelector("#t-submit").addEventListener("click", async () => {
          const title = val(view, "#t-title");
          const body = editor.getMarkdown();
          if (title.length < 2) return toast("标题太短", "error");
          if (!body) return toast("正文不能为空", "error");
          try {
            const created = await api.createThread({
              category_id: Number(val(view, "#t-cat")),
              title,
              body,
            });
            editor.destroy();
            closeModal();
            toast("主题已发布");
            location.hash = `#/forum/t/${created.id}`;
          } catch (err) {
            toast(err.detail || "发布失败", "error");
          }
        });
      },
    },
  );
}

// ── 聊天室：地图 + 对话 ─────────────────────────────────────────────────
const CHAT_MODE_KEY = "mogan.chat.mode";
const CHAT_PROJ_KEY = "mogan.chat.projection";

export async function renderChat(root, _params, ctx) {
  if (!ctx.user) {
    root.innerHTML = `
      ${pageHead(text("chat.eyebrow"), html("chat.title", { em: "serif-em grad-text" }), html("chat.login_desc"))}
      <div class="empty"><a href="#" id="need-login">登录</a> 后进入聊天室</div>`;
    loginLink(ctx, root);
    return;
  }

  let geoInfo = { enabled: false, people: [], home: null };
  try {
    geoInfo = await api.chatGeo();
  } catch { /* 地图失败不影响聊天 */ }
  let mode = geoInfo.enabled ? localStorage.getItem(CHAT_MODE_KEY) || "map" : "list";
  let projection = localStorage.getItem(CHAT_PROJ_KEY) || "flat";
  const moderator = can(ctx.user, "content.moderate");

  root.innerHTML = `
    ${contentHead(
      "chat",
      `${
        geoInfo.enabled
          ? `<div class="segmented" id="chat-mode" role="group" aria-label="视图">
               <button data-mode="map" aria-pressed="${mode === "map"}">🌏 地图</button>
               <button data-mode="list" aria-pressed="${mode === "list"}">💬 对话</button>
             </div>`
          : ""
      }
       <span class="pill" id="chat-status"><span class="pill__dot"></span>连接中…</span>`,
    )}
    <div class="chat-layout">
      <section class="chat-main" id="chat-main" data-mode="${mode}">
        <div class="earth-stage" id="earth-stage">
          <div class="earth-legend" id="earth-legend">${text("chat.legend")}</div>
          <div class="earth-tools">
            <div class="segmented" id="chat-proj" role="group" aria-label="投影">
              <button data-proj="flat" aria-pressed="${projection === "flat"}">平面</button>
              <button data-proj="globe" aria-pressed="${projection === "globe"}">地球</button>
            </div>
          </div>
          <div class="earth-empty" id="earth-empty" hidden>${html("chat.map_empty")}</div>
        </div>
        <div class="chat-log" id="chat-log">${skeleton(3)}</div>
        <form class="chat-input" id="chat-form">
          ${avatar(ctx.user.display_name, ctx.user.avatar_hue, 34, ctx.user.avatar_url)}
          <textarea class="textarea" id="chat-text" rows="1" placeholder="${text("chat.placeholder")}"
                    style="min-height:40px;max-height:120px;padding:8px 6px"></textarea>
          <button class="btn btn--primary" type="submit">发送</button>
        </form>
      </section>
      <aside class="chat-side">
        <div class="card">
          <div class="panel-title"><h3>${text("chat.people_title")}</h3><span class="small muted" id="people-count">—</span></div>
          <div class="people-list" id="people-list"><div class="small muted">—</div></div>
        </div>
        <div class="card">
          <div class="panel-title"><h3>${text("chat.ssh_title")}</h3><span class="tag tag--bamboo">SSH</span></div>
          <p class="small muted" style="margin-bottom:10px">${html("chat.ssh_desc")}</p>
          <div class="code-block" id="ssh-cmd">读取中…</div>
          <div class="small muted" style="margin-top:10px">主机指纹（首次连接请核对）</div>
          <div class="code-block" id="ssh-fp" style="font-size:10.5px">—</div>
        </div>
      </aside>
    </div>`;

  const main = $("#chat-main", root);
  const log = $("#chat-log", root);
  const statusPill = $("#chat-status", root);
  const stage = $("#earth-stage", root);
  const peopleBox = $("#people-list", root);
  const roster = new Map(geoInfo.people.map((p) => [p.id, p]));

  // ── 地图 ──
  let earth = null;
  if (geoInfo.enabled) {
    earth = createEarth(stage, { projection, onPersonClick: (p) => highlight(p.id) });
    earth.setHome(geoInfo.home);
    earth.setPeople(geoInfo.people);
  } else {
    stage.remove();
  }

  const paintPeople = () => {
    const list = [...roster.values()].sort((a, b) => ((a.last?.created_at || "") < (b.last?.created_at || "") ? 1 : -1));
    $("#people-count", root).textContent = list.length ? `${list.length} 人` : "";
    $("#earth-empty", root)?.toggleAttribute("hidden", list.length > 0);
    peopleBox.innerHTML = list.length
      ? list
          .map(
            (p) => `
        <button class="person" data-person="${p.id}">
          ${avatar(p.display_name, p.avatar_hue ?? 200, 30, p.avatar_url)}
          <span style="min-width:0">
            <span class="person__name">${esc(p.display_name)}${p.id === ctx.user.id ? ' <span class="tag tag--sky">我</span>' : ""}</span><br>
            <span class="person__where">📍 ${esc(p.geo?.city || "未知城市")}${p.geo?.country ? ` · ${esc(p.geo.country)}` : ""}</span>
          </span>
        </button>`,
          )
          .join("")
      : `<div class="small muted">${geoInfo.enabled ? "成员登录后会按所在城市出现在这里。" : "地图功能已由管理员关闭。"}</div>`;
  };
  const highlight = (id) => {
    if (mode !== "map") setMode("map");
    earth?.focus(id);
  };
  peopleBox.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-person]");
    if (btn) highlight(Number(btn.dataset.person));
  });
  paintPeople();

  const setMode = (next) => {
    mode = next;
    main.dataset.mode = next;
    localStorage.setItem(CHAT_MODE_KEY, next);
    root.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === next)));
    if (next === "list") log.scrollTop = log.scrollHeight;
  };
  $("#chat-mode", root)?.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-mode]");
    if (btn) setMode(btn.dataset.mode);
  });
  $("#chat-proj", root)?.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-proj]");
    if (!btn || !earth) return;
    projection = btn.dataset.proj;
    localStorage.setItem(CHAT_PROJ_KEY, projection);
    root.querySelectorAll("[data-proj]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.proj === projection)));
    earth.setProjection(projection);
  });

  // ── 对话列表 ──
  const paint = (msg) => {
    const mine = msg.author_id === ctx.user.id;
    const pingMe = !mine && mentionsMe(msg.body, ctx.user);
    return `
      <div class="msg ${mine ? "msg--mine" : ""} ${pingMe ? "msg--mention-me" : ""}" data-mid="${msg.id}">
        ${avatar(msg.display_name, msg.avatar_hue ?? (mine ? ctx.user.avatar_hue : 190), 34, msg.avatar_url)}
        <div>
          <div class="msg__head">
            <span class="msg__name">${esc(msg.display_name)}</span>
            <span class="msg__time">${esc(clock(msg.created_at))}</span>
            ${msg.geo?.city ? `<span class="msg__where">📍 ${esc(msg.geo.city)}</span>` : ""}
            ${msg.source === "ssh" ? '<span class="msg__src">ssh</span>' : ""}
          </div>
          <div class="msg__body">${renderMentionsText(msg.body, ctx.user)}</div>
        </div>
        ${moderator ? `<button class="btn btn--xs btn--danger msg__del" data-del-msg="${msg.id}" title="删除消息">删除</button>` : ""}
      </div>`;
  };
  const append = (msg) => {
    log.querySelector(".chat-empty")?.remove();
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.insertAdjacentHTML("beforeend", paint(msg));
    if (atBottom) log.scrollTop = log.scrollHeight;
  };
  log.addEventListener("click", async (evt) => {
    const btn = evt.target.closest("[data-del-msg]");
    if (!btn || !confirm("删除这条消息？所有人都会看不到它。")) return;
    try {
      await api.deleteChat(Number(btn.dataset.delMsg));
    } catch (err) {
      toast(err.detail || "删除失败", "error");
    }
  });

  try {
    const { items } = await api.chatHistory("lobby");
    log.innerHTML = items.length ? items.map(paint).join("") : '<div class="muted small chat-empty">还没有消息，说第一句吧。</div>';
    log.scrollTop = log.scrollHeight;
  } catch (err) {
    fail(log, err);
  }

  api
    .chatSshInfo()
    .then((info) => {
      const cmd = $("#ssh-cmd", root);
      if (!cmd) return;
      if (info.enabled) {
        cmd.textContent = info.command;
        cmd.insertAdjacentHTML("afterend", '<button class="copy-btn" id="copy-cmd">复制命令</button>');
        $("#copy-cmd", root).onclick = async () => {
          try {
            await navigator.clipboard.writeText(info.command);
            toast("命令已复制");
          } catch {
            toast("复制失败，请手动选择", "error");
          }
        };
        $("#ssh-fp", root).textContent = info.fingerprint || "（未启用）";
      } else {
        cmd.textContent = "SSH 接入未启用";
      }
    })
    .catch(() => {});

  // ── WebSocket ──
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let socket = null;
  let retry = 0;
  let closedByUs = false;
  const connect = () => {
    socket = new WebSocket(`${proto}://${location.host}/ws/chat`);
    socket.addEventListener("open", () => {
      retry = 0;
      statusPill.innerHTML = '<span class="pill__dot"></span>已连接';
    });
    socket.addEventListener("message", (evt) => {
      const data = JSON.parse(evt.data);
      if (data.type === "message") {
        const msg = data.message;
        append(msg);
        if (msg.author_id && msg.geo) {
          const known = roster.get(msg.author_id) || { id: msg.author_id, display_name: msg.display_name, avatar_hue: msg.avatar_hue, avatar_url: msg.avatar_url };
          known.geo = msg.geo;
          known.last = { body: msg.body, created_at: msg.created_at, source: msg.source };
          roster.set(msg.author_id, known);
          paintPeople();
        }
        earth?.say(msg);
      } else if (data.type === "presence") {
        const p = data.message;
        roster.set(p.id, { ...(roster.get(p.id) || {}), ...p });
        earth?.upsertPerson(roster.get(p.id));
        paintPeople();
      } else if (data.type === "delete") {
        log.querySelector(`[data-mid="${data.message.id}"]`)?.remove();
        earth?.removeMessage(data.message.id);
      } else if (data.type === "error") {
        toast(data.message, "error");
      }
    });
    socket.addEventListener("close", (evt) => {
      if (closedByUs) return;
      if (evt.code === 4401) {
        statusPill.textContent = "未登录";
        return;
      }
      statusPill.textContent = "已断开，重连中…";
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 600 * retry);
    });
    socket.addEventListener("error", () => socket.close());
  };
  connect();
  ctx.onLeave = () => {
    closedByUs = true;
    socket?.close();
    earth?.destroy();
  };

  const form = $("#chat-form", root);
  const input = $("#chat-text", root);
  const detachChatMention = attachMentionPicker(input);
  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    detachChatMention?.();
    prevLeave?.();
  };
  const send = () => {
    const body = input.value.trim();
    if (!body) return;
    if (ctx.user.status === "muted") return toast("你已被管理员禁言，暂时不能发言", "error");
    if (socket?.readyState !== WebSocket.OPEN) return toast("连接已断开，正在重连", "error");
    socket.send(JSON.stringify({ body }));
    input.value = "";
    input.style.height = "auto";
  };
  form.addEventListener("submit", (evt) => {
    evt.preventDefault();
    send();
  });
  input.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter" && !evt.shiftKey && !evt.isComposing) {
      evt.preventDefault();
      send();
    }
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  });
  input.focus();
}

// ── 广播 ────────────────────────────────────────────────────────────────
export async function renderBroadcast(root, _params, ctx) {
  root.innerHTML = `
    ${contentHead(
      "broadcast",
      can(ctx.user, "broadcast.manage") ? '<button class="btn btn--primary" id="new-broadcast">📢 新建广播</button>' : "",
    )}
    <div class="broadcast-layout">
      <section id="bc-list">${skeleton(3)}</section>
      <aside class="card" id="bc-subs">
        <div class="panel-title"><h3>${text("broadcast.subs_title")}</h3></div>
        ${skeleton(1)}
      </aside>
    </div>`;

  $("#new-broadcast", root)?.addEventListener("click", () => openBroadcastComposer(ctx));

  try {
    const { items } = await api.broadcasts({ limit: 30 });
    $("#bc-list", root).innerHTML = items.length
      ? items.map(broadcastCard).join("")
      : empty(c("broadcast.empty"));
  } catch (err) {
    fail($("#bc-list", root), err);
  }

  await loadSubscriptions(root, ctx);
}

const DELIVERY_LABELS = {
  sent: "已送达",
  partial: "部分送达",
  skipped: "已跳过",
  failed: "投递失败",
  draft: "草稿",
};

function broadcastCard(b) {
  const levelLabel = { info: "通知", important: "重要", urgent: "紧急" }[b.level] || "通知";
  const levelTag = { urgent: "tag--clay", important: "tag--amber" }[b.level] || "tag--sky";
  return `
    <article class="broadcast-item" data-level="${esc(b.level)}">
      <div class="row__meta">
        <span class="tag ${levelTag}">${levelLabel}</span>
        <span>${esc(fromNow(b.sent_at || b.created_at))}</span>
        <span>${esc(b.author_name || "系统")}</span>
      </div>
      <h3>${esc(b.title)}</h3>
      <p>${esc(b.body)}</p>
      <div class="broadcast-item__foot">
        ${(b.channels || []).map((c) => `<span class="tag">${esc(c)}</span>`).join("")}
        <span>投递：${esc(DELIVERY_LABELS[b.status] || b.status)}</span>
      </div>
    </article>`;
}

async function loadSubscriptions(root, ctx) {
  const box = $("#bc-subs", root);
  if (!box) return;
  if (!ctx.user) {
    box.innerHTML = `
      <div class="panel-title"><h3>我的订阅</h3></div>
      <p class="small muted">登录后可订阅短信或企业微信推送。</p>
      <button class="btn btn--sm" id="sub-login" style="margin-top:12px">登录</button>`;
    $("#sub-login", box).onclick = () => ctx.openAuth?.();
    return;
  }
  try {
    const { items } = await api.subscriptions();
    box.innerHTML = `
      <div class="panel-title"><h3>我的订阅</h3></div>
      <p class="small muted" style="margin-bottom:8px">站内通知始终开启。</p>
      ${
        items.length
          ? items
              .map(
                (s) => `
        <div class="sub-row">
          <div class="sub-row__info">
            <div class="sub-row__name">${esc(s.name)}</div>
            <div class="small muted">${
              s.configured
                ? `已配置${s.subscribed && s.target ? " · " + esc(s.target) : ""}`
                : "网关未配置，需管理员在后台填写后才能投递"
            }</div>
          </div>
          <button class="switch" role="switch" aria-checked="${s.subscribed}"
                  data-sub="${esc(s.channel_key)}" ${s.configured ? "" : "disabled"}
                  title="${s.configured ? "订阅 / 退订" : "通道尚未配置，暂不可订阅"}"></button>
        </div>`,
              )
              .join("")
          : '<p class="small muted">暂无可用通道。管理员可在后台添加短信或 Webhook 通道。</p>'
      }`;

    box.querySelectorAll("[data-sub]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const key = btn.dataset.sub;
        const on = btn.getAttribute("aria-checked") === "true";
        if (!on) {
          const target = prompt("请输入接收地址（手机号或 Webhook URL）：");
          if (!target) return;
          try {
            await api.setSubscription({ channel_key: key, target, enabled: true });
            toast("已订阅");
            await loadSubscriptions(root, ctx);
          } catch (err) {
            toast(err.detail || "订阅失败", "error");
          }
        } else {
          try {
            await api.setSubscription({ channel_key: key, enabled: false });
            toast("已退订");
            await loadSubscriptions(root, ctx);
          } catch (err) {
            toast(err.detail || "操作失败", "error");
          }
        }
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="panel-title"><h3>我的订阅</h3></div><div class="small muted">${esc(err.detail || "加载失败")}</div>`;
  }
}

function openBroadcastComposer(ctx) {
  openModal(
    `<h2>新建广播</h2>
     <p class="modal__sub">发送后不可撤回；短信与企业微信仅在通道配置完成后才会真正投递。</p>
     <div style="display:flex;flex-direction:column;gap:14px">
       <div class="field"><label for="b-title">标题</label><input class="input" id="b-title" maxlength="120" /></div>
       <div class="field"><label for="b-body">正文</label><textarea class="textarea" id="b-body" style="min-height:120px"></textarea></div>
       <div class="form-row">
         <div class="field"><label for="b-level">级别</label>
           <select class="select" id="b-level">
             <option value="info">通知</option><option value="important">重要</option><option value="urgent">紧急</option>
           </select>
         </div>
         <div class="field"><label for="b-channels">通道（多选）</label>
           <select class="select" id="b-channels" multiple size="3">
             <option value="inapp" selected>站内</option>
             <option value="webhook">Webhook / IM</option>
             <option value="sms">短信</option>
           </select>
         </div>
       </div>
     </div>
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="b-submit">立即发送</button>
     </div>`,
    {
      onMount(view) {
        view.querySelector("[data-close]").onclick = () => closeModal();
        view.querySelector("#b-submit").addEventListener("click", async () => {
          const title = val(view, "#b-title");
          const body = val(view, "#b-body");
          const channels = [...view.querySelector("#b-channels").selectedOptions].map((o) => o.value);
          if (!title || !body) return toast("标题与正文都不能为空", "error");
          if (!channels.length) return toast("至少选择一个通道", "error");
          try {
            const res = await api.createBroadcast({
              title, body,
              level: val(view, "#b-level"),
              channels,
              send_now: true,
            });
            closeModal();
            toast(res.status === "sent" ? "广播已发送" : `广播状态：${res.status}`);
            await renderBroadcast(document.getElementById("view"), {}, ctx);
          } catch (err) {
            toast(err.detail || "发送失败", "error");
          }
        });
      },
    },
  );
}

// ── 关于 ────────────────────────────────────────────────────────────────
export async function renderAbout(root, _params, ctx) {
  const roleLabel = { superadmin: "超级管理员", admin: "管理员", moderator: "版主", member: "成员" };
  root.innerHTML = `
    ${contentHead("about")}
    ${imageUrl(c("about.banner")) ? `<img class="about-banner" src="${esc(imageUrl(c("about.banner")))}" alt="" />` : ""}
    <div id="about-story"></div>
    <div class="about-layout">
      <section>
        <div class="section-title" style="margin-top:0"><h2>${text("about.team_title")}</h2><span>${text("about.team_en")}</span></div>
        <div id="members" class="member-grid">${skeleton(2)}</div>
      </section>
      <aside>
        <div class="section-title" style="margin-top:0"><h2>${text("about.stack_title")}</h2><span>${text("about.stack_en")}</span></div>
        <div class="card">
          <p class="small" style="line-height:1.9">${html("about.stack_text")}</p>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:14px">
            ${list("about.stack_tags").map((t) => `<span class="tag">${esc(t.label)}</span>`).join("")}
          </div>
          <div style="margin-top:16px;display:flex;flex-direction:column;gap:8px">
            ${list("about.links").map((l) => `<a class="btn btn--sm" ${hrefAttrs(l.href)}>${esc(l.label)}</a>`).join("")}
          </div>
        </div>
      </aside>
    </div>`;

  // 故事时间线：滚动监听与观察器要在离开页面时释放
  ctx.onLeave = renderStory($("#about-story", root));

  try {
    const members = await api.members();
    $("#members", root).innerHTML = members.length
      ? members
          .map(
            (m) => `
        <div class="member-card">
          ${avatar(m.display_name, m.avatar_hue ?? 200, 40, m.avatar_url)}
          <div style="min-width:0">
            <div style="font-size:14px;font-weight:650">${esc(m.display_name)}</div>
            <div class="small muted">${roleLabel[m.role] || "成员"}${m.geo_city ? ` · 📍 ${esc(m.geo_city)}` : ""}</div>
          </div>
        </div>`,
          )
          .join("")
      : empty("暂无成员");
  } catch (err) {
    fail($("#members", root), err);
  }
}

// ── 娱乐中心（已挂载开源网页游戏与联机大厅） ────────────────────────────
export async function renderGames(root, params, ctx) {
  if (!ctx.user) {
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h1>娱乐中心</h1>
          <p>团队联机对战与开源休闲街机，仅向已登录成员开放。</p>
        </div>
      </div>
      <div class="empty">
        <p style="margin-bottom:14px">登录后即可进入娱乐中心与大家联机。</p>
        <button class="btn btn--primary" id="games-login">登录</button>
      </div>`;
    $("#games-login", root).onclick = () => ctx.openAuth();
    return;
  }

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>娱乐中心</h1>
        <p>置顶推荐莫干山地信实验室 3D 联机实景园区，下方挂载多人局域网棋牌与经典街机。</p>
      </div>
      <div class="segmented" id="games-filter" role="group" aria-label="游戏分类">
        <button type="button" data-cat="all" aria-pressed="true">全部</button>
        <button type="button" data-cat="multiplayer" aria-pressed="false">多人联机</button>
        <button type="button" data-cat="solo" aria-pressed="false">单人休闲</button>
      </div>
    </div>
    <div id="games-stage" hidden></div>
    <div id="games-hero" hidden></div>
    <div id="games-list" class="games-grid">${skeleton(3)}</div>`;

  let allItems = [];
  let activeCat = "all";
  const stageBox = $("#games-stage", root);
  const heroBox = $("#games-hero", root);
  const listBox = $("#games-list", root);
  const filterBox = $("#games-filter", root);

  const openStage = (game) => {
    heroBox.hidden = true;
    listBox.hidden = true;
    filterBox.hidden = true;
    stageBox.hidden = false;
    stageBox.innerHTML = `
      <div class="game-stage">
        <div class="game-stage__bar">
          ${backLink({ href: "#/games", label: "娱乐中心" })}
          <div class="game-stage__title">
            <strong>${esc(game.title)}</strong>
            <span class="small muted">${esc(game.subtitle)}</span>
          </div>
          <div class="game-stage__actions">
            <button type="button" class="btn btn--sm" id="game-fs">全屏</button>
            <a class="btn btn--sm btn--primary" href="${esc(game.url)}" target="_blank" rel="noopener">新窗口打开 ↗</a>
          </div>
        </div>
        <iframe class="game-stage__frame" id="game-iframe" src="${esc(game.url)}"
                title="${esc(game.title)}"
                allow="fullscreen; pointer-lock; autoplay; gamepad; clipboard-read; clipboard-write"
                allowfullscreen></iframe>
      </div>`;
    $("#game-fs", stageBox).onclick = () => {
      const frame = $("#game-iframe", stageBox);
      if (frame?.requestFullscreen) frame.requestFullscreen().catch(() => {});
    };
  };

  const openSetupModal = (game) => {
    openModal(
      `<h2>${esc(game.title)}</h2>
       <p class="modal__sub">${esc(game.subtitle)}</p>
       <p style="font-size:14px;line-height:1.7;color:var(--ink-2)">${esc(game.setup_hint || "服务尚未启动。")}</p>
       ${game.id === "cs16" ? `<div class="code-panel" style="margin-top:14px">
         <div class="small muted" style="margin-bottom:6px">宿主机接线目录与启动命令</div>
         <code class="mono">cd /home/mgearth/mogan-games/cs16-web &amp;&amp; ./start.sh</code>
       </div>` : ""}
       <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
         ${game.id === "cs16" ? `<a class="btn btn--sm" href="${esc(game.url)}" target="_blank" rel="noopener">尝试直接访问 :27016 ↗</a>` : ""}
         <button type="button" class="btn btn--sm btn--primary" data-close>知道了</button>
       </div>`,
      {
        onMount(view) {
          view.querySelector("[data-close]").onclick = () => closeModal();
        },
      },
    );
  };

  const paintList = () => {
    const shown = activeCat === "all" ? allItems : allItems.filter((g) => g.category === activeCat);
    if (!shown.length) {
      heroBox.hidden = true;
      listBox.innerHTML = empty("该分类下暂无可用游戏");
      return;
    }

    const featured = shown.find((g) => g.featured);
    const gridItems = featured ? shown.filter((g) => g !== featured) : shown;

    if (featured) {
      heroBox.hidden = false;
      const chips = (featured.features || [])
        .map((f) => `<span class="game-hero__chip">${esc(f)}</span>`)
        .join("");
      const coverDay = featured.cover_day || "";
      const coverDisco = featured.cover_disco || "";
      heroBox.innerHTML = `
        <section class="card game-hero" aria-label="置顶推荐">
          <div class="game-hero__body">
            <div>
              <div class="game-hero__top">
                <span class="tag game-hero__pin">置顶 · 实景 3D 园区</span>
                <span class="tag">${esc(featured.mode_label)}</span>
                <span class="game-status game-status--ok">
                  <span class="game-live-dot"></span>
                  ${esc(featured.status_label)}
                </span>
              </div>
              <h2 class="game-hero__title">${esc(featured.title)}</h2>
              <div class="game-hero__sub">${esc(featured.subtitle)}</div>
              <p class="game-hero__desc">${esc(featured.description)}</p>
              ${chips ? `<div class="game-hero__chips">${chips}</div>` : ""}
            </div>
            <div class="game-hero__foot">
              <div class="game-hero__actions">
                <button type="button" class="btn btn--primary" data-play="${esc(featured.id)}">进入实验室</button>
                <a class="btn" href="${esc(featured.url)}" target="_blank" rel="noopener">新窗口打开 ↗</a>
              </div>
              <span class="game-hero__src mono">${esc(featured.upstream)}</span>
            </div>
          </div>
          ${coverDay ? `
          <div class="game-hero__media">
            <img id="game-hero-img" src="${esc(coverDay)}" alt="${esc(featured.title)}" loading="eager" />
            <div class="game-hero__media-bar">
              <span class="game-hero__media-badge">1 方块 = 1 米 · 实时联机</span>
              ${coverDisco ? `
              <div class="game-hero__switch" role="group" aria-label="园区预览视角">
                <button type="button" class="is-active" data-cover="${esc(coverDay)}">晴昼全景</button>
                <button type="button" data-cover="${esc(coverDisco)}">迪斯科模式</button>
              </div>` : ""}
            </div>
          </div>` : ""}
        </section>`;
      heroBox.querySelectorAll("[data-play]").forEach((btn) => {
        btn.onclick = () => {
          location.hash = `#/games/${encodeURIComponent(btn.dataset.play)}`;
        };
      });
      const heroImg = $("#game-hero-img", heroBox);
      heroBox.querySelectorAll("[data-cover]").forEach((btn) => {
        btn.onclick = () => {
          if (heroImg) heroImg.src = btn.dataset.cover;
          heroBox.querySelectorAll("[data-cover]").forEach((b) => b.classList.toggle("is-active", b === btn));
        };
      });
    } else {
      heroBox.hidden = true;
      heroBox.innerHTML = "";
    }

    listBox.innerHTML = gridItems
      .map((g) => {
        const isOnline = g.status === "online";
        const statusCls = isOnline ? "game-status--ok" : "game-status--warn";
        const primaryAction = !isOnline
          ? `<button type="button" class="btn btn--sm" data-setup="${esc(g.id)}">查看接入说明</button>`
          : g.embeddable
            ? `<button type="button" class="btn btn--sm btn--primary" data-play="${esc(g.id)}">开始游戏</button>
               <a class="btn btn--sm" href="${esc(g.url)}" target="_blank" rel="noopener" title="新窗口打开">↗</a>`
            : `<a class="btn btn--sm btn--primary" href="${esc(g.url)}" target="_blank" rel="noopener">新窗口开黑 ↗</a>`;
        return `
          <article class="card game-card">
            <div class="game-card__head">
              <span class="tag">${esc(g.mode_label)}</span>
              <span class="game-status ${statusCls}">${esc(g.status_label)}</span>
            </div>
            <h3 class="game-card__title">${esc(g.title)}</h3>
            <div class="game-card__sub">${esc(g.subtitle)}</div>
            <p class="game-card__desc">${esc(g.description)}</p>
            <div class="game-card__foot">
              <span class="game-card__src mono">${esc(g.upstream)}</span>
              <div class="game-card__btns">${primaryAction}</div>
            </div>
          </article>`;
      })
      .join("");

    listBox.querySelectorAll("[data-play]").forEach((btn) => {
      btn.onclick = () => {
        // 进入游戏走路由（#/games/<id>）：浏览器「返回」回到大厅，而不是离开娱乐页
        location.hash = `#/games/${encodeURIComponent(btn.dataset.play)}`;
      };
    });
    listBox.querySelectorAll("[data-setup]").forEach((btn) => {
      btn.onclick = () => {
        const game = allItems.find((x) => x.id === btn.dataset.setup);
        if (game) openSetupModal(game);
      };
    });
  };

  filterBox.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-cat]");
    if (!btn) return;
    activeCat = btn.dataset.cat;
    filterBox.querySelectorAll("[data-cat]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.cat === activeCat));
    });
    paintList();
  });

  try {
    const res = await api.games();
    if (!res.enabled) {
      filterBox.hidden = true;
      listBox.innerHTML = empty("管理员已在「站点设置」中关闭娱乐中心");
      return;
    }
    allItems = res.items || [];
    paintList();
    if (params.id) {
      const game = allItems.find((x) => x.id === params.id);
      if (game && game.status === "online" && game.embeddable) {
        openStage(game);
        document.title = `${game.title} · 娱乐中心`;
      } else {
        // 游戏不存在 / 未上线 / 不能内嵌：回到大厅，且不留下一条无效的历史记录
        if (game && game.status !== "online") openSetupModal(game);
        else if (game) toast("这个游戏需要在新窗口打开，请点卡片上的 ↗");
        else toast("没有找到这个游戏", "error");
        replaceRoute("#/games");
      }
    }
  } catch (err) {
    fail(listBox, err);
  }
}
