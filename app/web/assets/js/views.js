/**
 * 视图层。每个 render* 负责：拉数据 → 生成 HTML → 绑定交互。
 * 没有虚拟 DOM：直接操作 DOM 反而更直观，页面复杂度也不支持引入框架。
 */

import { api, ApiError } from "./api.js";
import {
  avatar, clock, empty, esc, fromNow, mdLite, openModal, skeleton, toast, val,
} from "./ui.js";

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

// ── 首页 ────────────────────────────────────────────────────────────────
export async function renderHome(root, _params, ctx) {
  root.innerHTML = `
    <section class="hero">
      <div>
        <div class="eyebrow">Mogan Earth · 开发团队门户</div>
        <h1 class="hero__title">让每一个节点，<br>都有人<em>回应</em>。</h1>
        <p class="hero__lead">
          这里是莫干地球平台开发团队的公共客厅。技术在这里讨论，进展在这里同步，
          想法与情绪都可以留在这里——无论你从浏览器，还是从终端 <code class="mono">ssh</code> 进来。
        </p>
        <div class="hero__actions">
          <a class="btn btn--primary" href="#/wall">去留言墙写一句</a>
          <a class="btn" href="#/chat">进入聊天室</a>
          <a class="btn btn--ghost" href="#/forum">看技术帖 →</a>
        </div>
      </div>
      <aside class="hero__side">
        <div>
          <div class="eyebrow" style="margin-bottom:14px">社区概况</div>
          <div class="stat-grid" id="home-stats">${skeleton(1)}</div>
        </div>
        <div id="home-side-broadcast"></div>
      </aside>
    </section>

    <div class="section-title">
      <h2>最新产品动态</h2>
      <span>按发布时间排序</span>
      <a class="btn btn--ghost btn--sm" style="margin-left:auto" href="/feed.xml" target="_blank" rel="noopener">RSS</a>
    </div>
    <div class="list" id="home-updates">${skeleton(3)}</div>

    <div class="section-title"><h2>社区里正在发生</h2></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px" id="home-community">
      <div class="card">${skeleton(2)}</div>
      <div class="card">${skeleton(2)}</div>
    </div>
  `;

  try {
    const stats = await api.stats();
    ctx.stats = stats;
    $("#home-stats", root).innerHTML = [
      [stats.members, "团队成员"],
      [stats.updates, "版本动态"],
      [stats.threads, "技术主题"],
      [stats.wall, "墙留言"],
    ]
      .map(
        ([n, label]) =>
          `<div><div class="stat__num">${esc(n ?? 0)}</div><div class="stat__label">${esc(label)}</div></div>`,
      )
      .join("");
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
      : empty("还没有发布动态。管理员可在「动态」页右上角发布第一条。");
  } catch (err) {
    fail($("#home-updates", root), err);
  }

  try {
    const [threads, wall] = await Promise.all([api.threads({ limit: 3 }), api.wall({ limit: 2 })]);
    $("#home-community", root).innerHTML = `
      <div class="card">
        <div class="panel-title"><h3>活跃讨论</h3><a class="small muted" href="#/forum">全部 →</a></div>
        ${
          threads.items.length
            ? threads.items
                .map(
                  (t) => `
          <a class="row row--link" href="#/forum/t/${t.id}" style="padding:12px 0">
            <div style="flex:1;min-width:0">
              <div class="row__title" style="font-size:15px">${esc(t.title)}</div>
              <div class="row__meta" style="margin:3px 0 0">
                <span>${esc(t.author_name || "匿名")}</span>
                <span>${t.reply_count} 回复</span>
                <span>${esc(fromNow(t.last_reply_at || t.created_at))}</span>
              </div>
            </div>
          </a>`,
                )
                .join("")
            : `<div class="muted small">还没有讨论，去开第一贴。</div>`
        }
      </div>
      <div class="card">
        <div class="panel-title"><h3>墙上的话</h3><a class="small muted" href="#/wall">全部 →</a></div>
        ${
          wall.items.length
            ? wall.items
                .map(
                  (p) => `
          <div style="padding:11px 0;border-top:1px solid var(--line)">
            <div class="row__meta" style="margin:0 0 4px">${avatar(p.user_name || p.guest_name || "访客", p.avatar_hue || 200, 20)}
              <span>${esc(p.user_name || p.guest_name || "访客")}</span></div>
            <div style="font-family:var(--font-display);font-size:14px;line-height:1.7">${esc((p.text || "").slice(0, 60))}${(p.text || "").length > 60 ? "…" : ""}</div>
          </div>`,
                )
                .join("")
            : `<div class="muted small">墙还是空的，去写第一句。</div>`
        }
      </div>`;
  } catch {
    $("#home-community", root).innerHTML = "";
  }
}

// ── 动态详情 ────────────────────────────────────────────────────────────
export async function renderUpdate(root, params) {
  root.innerHTML = `
    <div class="crumbs"><a href="#/">首页</a> <span>/</span> <span>动态</span></div>
    <article class="post-detail" id="update-body">${skeleton(3)}</article>`;
  try {
    const u = await api.update(params.slug);
    $("#update-body", root).innerHTML = `
      <div class="row__meta">
        ${u.version ? `<span class="tag tag--bamboo">${esc(u.version)}</span>` : ""}
        <span>${esc(fromNow(u.published_at || u.created_at))}</span>
        <span>${esc(u.author || "")}</span>
      </div>
      <h1>${esc(u.title)}</h1>
      <p class="muted" style="font-size:14.5px">${esc(u.summary)}</p>
      <div class="post-body">${mdLite(u.body || "")}</div>
      ${
        (u.tags || []).length
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap">${u.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>`
          : ""
      }`;
    document.title = `${u.title} · 莫干地球之家`;
  } catch (err) {
    fail($("#update-body", root), err);
  }
}

// ── 留言墙 ──────────────────────────────────────────────────────────────
export async function renderWall(root, _params, ctx) {
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>留言墙</h1>
        <p>写下想说的话、录一段语音或视频。对团队说的话，不必正式。</p>
      </div>
    </div>
    <div class="wall-layout">
      <section class="composer" id="wall-composer">
        <div class="composer__top">
          ${avatar(ctx.user?.display_name || "客", ctx.user?.avatar_hue ?? 210, 34)}
          <div style="flex:1;min-width:0">
            ${ctx.user ? "" : '<input class="input" id="wall-guest" placeholder="你的称呼（访客留言需填写）" maxlength="24" style="margin-bottom:8px" />'}
            <textarea class="textarea" id="wall-text" placeholder="写点什么… 支持多行" maxlength="600"></textarea>
          </div>
        </div>
        <div class="composer__foot">
          <div class="mood-chips" id="wall-moods">
            ${["感慨", "加油", "提问", "分享", "感谢"].map((m) => `<button class="mood" data-mood="${m}" aria-pressed="false">${m}</button>`).join("")}
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="small muted" id="wall-count">0/600</span>
            <button class="btn btn--sm" id="wall-record-audio" title="录一段语音">🎙 语音</button>
            <button class="btn btn--sm" id="wall-record-video" title="录一段视频">🎬 视频</button>
            <button class="btn btn--primary btn--sm" id="wall-submit">发布</button>
          </div>
        </div>
        <div id="wall-rec-state" class="small muted" style="margin-top:10px"></div>
      </section>

      <section class="wall-grid" id="wall-grid">${skeleton(3)}</section>
    </div>`;

  let mood = null;
  const moodBox = $("#wall-moods", root);
  moodBox.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-mood]");
    if (!btn) return;
    const isSame = btn.getAttribute("aria-pressed") === "true";
    moodBox.querySelectorAll("[data-mood]").forEach((b) => b.setAttribute("aria-pressed", "false"));
    if (isSame) {
      mood = null;
    } else {
      btn.setAttribute("aria-pressed", "true");
      mood = btn.dataset.mood;
    }
  });

  const textarea = $("#wall-text", root);
  textarea.addEventListener("input", () => {
    $("#wall-count", root).textContent = `${textarea.value.length}/600`;
  });

  $("#wall-submit", root).addEventListener("click", async () => {
    const text = textarea.value.trim();
    if (!text) return toast("写点什么再发布吧", "error");
    const guest = $("#wall-guest", root)?.value.trim();
    try {
      const post = await api.postWall({ text, mood, guest_name: guest || null });
      textarea.value = "";
      $("#wall-count", root).textContent = "0/600";
      toast(post.status === "approved" ? "已上墙" : "已提交，等待审核后展示");
      await loadWall(root, ctx);
    } catch (err) {
      toast(err.detail || "发布失败", "error");
    }
  });

  wireRecorder(root, ctx);
  await loadWall(root, ctx);
}

async function loadWall(root, ctx) {
  const grid = $("#wall-grid", root);
  if (!grid) return;
  try {
    const { items } = await api.wall({ limit: 60 });
    grid.innerHTML = items.length
      ? items.map((p) => wallCard(p, ctx)).join("")
      : empty("墙上还没有留言，成为第一个吧。");

    grid.querySelectorAll("[data-like]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!ctx.user) return toast("登录后才能点赞", "error");
        try {
          const res = await api.likeWall(Number(btn.dataset.like));
          btn.dataset.liked = String(res.liked);
          btn.querySelector("[data-count]").textContent = res.likes;
        } catch (err) {
          toast(err.detail || "操作失败", "error");
        }
      });
    });

    if (ctx.user?.role === "admin") {
      grid.querySelectorAll("[data-moderate]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api.moderateWall(Number(btn.dataset.moderate), btn.dataset.status);
            toast("已更新状态");
            await loadWall(root, ctx);
          } catch (err) {
            toast(err.detail || "操作失败", "error");
          }
        });
      });
    }
  } catch (err) {
    fail(grid, err);
  }
}

function wallCard(p, ctx) {
  const name = p.user_name || p.guest_name || "访客";
  const hue = p.avatar_hue ?? 200;
  const media =
    p.kind === "audio" && p.media_url
      ? `<audio controls preload="none" src="${esc(p.media_url)}"></audio>`
      : p.kind === "video" && p.media_url
        ? `<video controls preload="metadata" playsinline src="${esc(p.media_url)}"></video>`
        : "";
  const pending = p.status !== "approved";
  return `
    <article class="wall-card" style="${pending ? "opacity:.7;border-style:dashed" : ""}">
      <div class="wall-card__head">
        ${avatar(name, hue, 26)}
        <span class="wall-card__name">${esc(name)}</span>
        ${p.mood ? `<span class="tag">${esc(p.mood)}</span>` : ""}
        <span class="wall-card__time">${esc(fromNow(p.created_at))}</span>
      </div>
      ${p.text ? `<div class="wall-card__text">${esc(p.text)}</div>` : ""}
      ${media ? `<div class="wall-card__media">${media}</div>` : ""}
      <div class="wall-card__foot">
        <button class="like-btn" data-like="${p.id}" data-liked="${p.liked}" ${pending ? "disabled" : ""}>
          ♡ <span data-count>${p.likes ?? 0}</span>
        </button>
        ${p.kind !== "text" ? `<span class="small muted">${esc(p.kind === "audio" ? "语音" : "视频")}</span>` : ""}
        ${pending ? '<span class="tag tag--clay">待审核</span>' : ""}
        ${
          ctx.user?.role === "admin"
            ? `<span class="admin-actions" style="margin-left:auto;display:flex;gap:6px">
                 <button class="btn btn--sm" data-moderate="${p.id}" data-status="${pending ? "approved" : "hidden"}">${pending ? "通过" : "隐藏"}</button>
               </span>`
            : ""
        }
      </div>
    </article>`;
}

/** 语音/视频录制：MediaRecorder → 上传。 */
function wireRecorder(root, ctx) {
  const state = $("#wall-rec-state", root);
  let recorder = null;
  let chunks = [];
  let stream = null;

  const stopAll = () => {
    if (recorder && recorder.state !== "inactive") recorder.stop();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };

  async function start(kind) {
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
      stopAll();
      return toast("当前浏览器不支持 webm 录制", "error");
    }

    chunks = [];
    recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (evt) => { if (evt.data.size) chunks.push(evt.data); };
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: mime });
      stopAll();
      state.innerHTML = "";
      if (!blob.size) return;
      await upload(blob, kind, mime);
    };
    recorder.start();
    state.innerHTML = `<span class="recording-dot" style="display:inline-block;margin-right:7px"></span>正在${kind === "audio" ? "录音" : "录像"}…
      <button class="btn btn--sm" id="rec-stop" style="margin-left:10px">停止并上传</button>
      <button class="btn btn--sm btn--ghost" id="rec-cancel" style="margin-left:4px">取消</button>`;
    $("#rec-stop", root).onclick = () => recorder.stop();
    $("#rec-cancel", root).onclick = () => {
      recorder.onstop = null;
      stopAll();
      state.innerHTML = "";
    };
  }

  async function upload(blob, kind, mime) {
    const form = new FormData();
    const ext = "webm";
    form.append("file", new File([blob], `greeting.${ext}`, { type: mime }));
    form.append("text", $("#wall-text", root)?.value.trim() || "");
    form.append("mood", "");
    const guest = $("#wall-guest", root)?.value.trim();
    if (guest) form.append("guest_name", guest);
    state.textContent = "上传中…";
    try {
      const post = await api.postWallMedia(form);
      state.textContent = "";
      toast(post.status === "approved" ? "已上墙" : "已提交，等待审核后展示");
      await loadWall(root, ctx);
    } catch (err) {
      state.textContent = "";
      toast(err.detail || "上传失败", "error");
    }
  }

  $("#wall-record-audio", root).onclick = () => start("audio");
  $("#wall-record-video", root).onclick = () => start("video");
}

// ── 论坛 ────────────────────────────────────────────────────────────────
export async function renderForum(root, _params, ctx) {
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>技术论坛</h1>
        <p>架构讨论、踩坑记录、接口约定。提问请给出复现路径，回答请给出来源。</p>
      </div>
      <button class="btn btn--primary" id="new-thread">发布主题</button>
    </div>
    <div class="cat-grid" id="cats">${skeleton(2)}</div>
    <div class="section-title"><h2>最近讨论</h2></div>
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
      : empty("还没有分类，请管理员初始化。");
  } catch (err) {
    fail($("#cats", root), err);
  }

  await loadThreads(root, $("#recent", root), {});
}

async function loadThreads(root, target, params) {
  try {
    const { items } = await api.threads({ ...params, limit: 30 });
    target.innerHTML = items.length
      ? items
          .map(
            (t) => `
        <a class="row row--link" href="#/forum/t/${t.id}">
          <div style="flex:1;min-width:0">
            <div class="row__meta">
              ${t.pinned ? '<span class="tag tag--bamboo">置顶</span>' : ""}
              <span>${esc(t.category_name)}</span>
              <span>${esc(fromNow(t.last_reply_at || t.created_at))}</span>
            </div>
            <div class="row__title">${esc(t.title)}</div>
            <div class="row__desc">${esc(excerpt(t.body))}</div>
          </div>
          <div style="text-align:right;flex-shrink:0">
            <div class="mono" style="font-size:15px">${t.reply_count}</div>
            <div class="small muted">回复</div>
          </div>
        </a>`,
          )
          .join("")
      : empty("这个话题下还没有讨论。");
  } catch (err) {
    fail(target, err);
  }
}

export async function renderCategory(root, params, ctx) {
  root.innerHTML = `
    <div class="crumbs"><a href="#/forum">论坛</a> <span>/</span> <span id="cat-name">分类</span></div>
    <div class="page-head">
      <div><h1 id="cat-title">加载中…</h1><p id="cat-desc"></p></div>
      <button class="btn btn--primary" id="new-thread">发布主题</button>
    </div>
    <div class="list" id="threads">${skeleton(3)}</div>`;

  const reload = () => loadThreads(root, $("#threads", root), { category: params.slug });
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
  await reload();
}

export async function renderThread(root, params, ctx) {
  root.innerHTML = `<div class="crumbs"><a href="#/forum">论坛</a> <span>/</span> <span>主题</span></div>
    <div id="thread-body">${skeleton(3)}</div>`;

  try {
    const { thread, replies } = await api.thread(params.id);
    document.title = `${thread.title} · 论坛`;
    $("#thread-body", root).innerHTML = `
      <article class="post-detail">
        <div class="row__meta">
          ${thread.pinned ? '<span class="tag tag--bamboo">置顶</span>' : ""}
          <span>${esc(thread.category_name)}</span>
          <span>${thread.views} 次浏览</span>
          <span>${esc(fromNow(thread.created_at))}</span>
        </div>
        <h1>${esc(thread.title)}</h1>
        <div style="display:flex;align-items:center;gap:8px">
          ${avatar(thread.author_name || "匿名", thread.avatar_hue ?? 200, 24)}
          <span class="small">${esc(thread.author_name || "匿名")}</span>
        </div>
        <div class="post-body">${mdLite(thread.body)}</div>
      </article>
      <div class="section-title"><h2>${replies.length} 条回复</h2></div>
      <div id="replies">
        ${
          replies.length
            ? replies
                .map(
                  (r) => `
          <div class="reply">
            ${avatar(r.author_name || "匿名", r.avatar_hue ?? 200, 32)}
            <div class="reply__body">
              <div class="reply__head"><span class="reply__name">${esc(r.author_name || "匿名")}</span><span>${esc(fromNow(r.created_at))}</span></div>
              <div class="reply__text">${mdLite(r.body)}</div>
            </div>
          </div>`,
                )
                .join("")
            : '<div class="muted small" style="padding:14px 0">还没有回复。</div>'
        }
      </div>
      <div style="margin-top:26px">
        ${
          thread.locked
            ? '<div class="empty">该主题已锁定，不能回复。</div>'
            : ctx.user
              ? `<div class="field"><label for="reply-body">回复</label>
                   <textarea class="textarea" id="reply-body" placeholder="写下你的看法…支持 **粗体**、\`代码\`、\`\`\`代码块\`\`\`"></textarea>
                 </div>
                 <div style="display:flex;justify-content:flex-end;margin-top:10px">
                   <button class="btn btn--primary" id="reply-submit">发布回复</button>
                 </div>`
              : '<div class="empty"><a href="#/forum" id="need-login" style="color:var(--bamboo)">登录</a> 后参与讨论。</div>'
        }
      </div>`;

    $("#need-login", root)?.addEventListener("click", (evt) => {
      evt.preventDefault();
      ctx.openAuth?.();
    });

    $("#reply-submit", root)?.addEventListener("click", async () => {
      const body = $("#reply-body", root).value.trim();
      if (!body) return toast("回复不能为空", "error");
      try {
        await api.reply(thread.id, body);
        toast("回复已发布");
        await renderThread(root, params, ctx);
      } catch (err) {
        toast(err.detail || "发布失败", "error");
      }
    });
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
       <div class="field"><label for="t-body">正文</label>
         <textarea class="textarea" id="t-body" style="min-height:160px" placeholder="支持 **粗体**、\`行内代码\`、\`\`\`代码块\`\`\`"></textarea>
       </div>
       <div id="t-error"></div>
     </div>
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="t-submit">发布</button>
     </div>`,
    {
      wide: true,
      onMount(view) {
        view.querySelector("[data-close]").onclick = () => view.querySelector(".modal__close").click();
        view.querySelector("#t-submit").addEventListener("click", async () => {
          const title = val(view, "#t-title");
          const body = val(view, "#t-body");
          if (title.length < 2) return toast("标题太短", "error");
          if (!body) return toast("正文不能为空", "error");
          try {
            const created = await api.createThread({
              category_id: Number(val(view, "#t-cat")),
              title,
              body,
            });
            view.querySelector(".modal__close").click();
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

// ── 聊天室 ──────────────────────────────────────────────────────────────
export async function renderChat(root, _params, ctx) {
  if (!ctx.user) {
    root.innerHTML = `
      <div class="page-head"><div><h1>聊天室</h1><p>需要登录后进入；也支持从终端 ssh 接入。</p></div></div>
      <div class="empty"><a href="#" id="need-login" style="color:var(--bamboo)">登录</a> 后进入聊天室</div>`;
    $("#need-login", root).addEventListener("click", (evt) => {
      evt.preventDefault();
      ctx.openAuth?.();
    });
    return;
  }

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>聊天室 <span class="mono muted" style="font-size:14px">#lobby</span></h1>
        <p>网页与终端共用同一个房间，消息实时互通。</p>
      </div>
      <span class="pill" id="chat-status"><span class="pill__dot"></span>连接中…</span>
    </div>
    <div class="chat-layout">
      <section class="chat-main">
        <div class="chat-log" id="chat-log">${skeleton(3)}</div>
        <form class="chat-input" id="chat-form">
          <textarea class="textarea" id="chat-text" rows="1" placeholder="说点什么…（Enter 发送，Shift+Enter 换行）"
                    style="min-height:42px;max-height:120px;padding:9px 12px"></textarea>
          <button class="btn btn--primary" type="submit">发送</button>
        </form>
      </section>
      <aside class="chat-side">
        <div class="card">
          <div class="panel-title"><h3>从终端接入</h3></div>
          <p class="small muted" style="margin-bottom:10px">使用门户账号口令登录，进入后输入 <code class="mono">/help</code>。</p>
          <div class="code-block" id="ssh-cmd">读取中…</div>
          <div class="small muted" style="margin-top:10px">主机指纹（首次连接请核对）</div>
          <div class="code-block" id="ssh-fp" style="font-size:10.5px">—</div>
        </div>
        <div class="card">
          <div class="panel-title"><h3>在线</h3></div>
          <div class="small muted" id="chat-online">—</div>
        </div>
      </aside>
    </div>`;

  const log = $("#chat-log", root);
  const statusPill = $("#chat-status", root);
  const paint = (msg) => {
    const mine = msg.author_id === ctx.user.id;
    return `
      <div class="msg">
        ${avatar(msg.display_name, mine ? ctx.user.avatar_hue : 190, 34)}
        <div>
          <div class="msg__head">
            <span class="msg__name">${esc(msg.display_name)}</span>
            <span class="msg__time">${esc(clock(msg.created_at))}</span>
            ${msg.source === "ssh" ? '<span class="msg__src">ssh</span>' : ""}
          </div>
          <div class="msg__body">${esc(msg.body)}</div>
        </div>
      </div>`;
  };
  const append = (msg) => {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.insertAdjacentHTML("beforeend", paint(msg));
    if (atBottom) log.scrollTop = log.scrollHeight;
  };

  try {
    const { items, online } = await api.chatHistory("lobby");
    log.innerHTML = items.length ? items.map(paint).join("") : '<div class="muted small">还没有消息，说第一句吧。</div>';
    log.scrollTop = log.scrollHeight;
    $("#chat-online", root).textContent = `近 5 分钟 ${online} 人发过言`;
  } catch (err) {
    fail(log, err);
  }

  try {
    const info = await api.chatSshInfo();
    const cmd = $("#ssh-cmd", root);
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
      $("#ssh-fp", root).textContent = "—";
    }
  } catch { /* 忽略 */ }

  // WebSocket
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let socket = null;
  let retry = 0;
  const connect = () => {
    socket = new WebSocket(`${proto}://${location.host}/ws/chat`);
    socket.addEventListener("open", () => {
      retry = 0;
      statusPill.innerHTML = '<span class="pill__dot"></span>已连接';
    });
    socket.addEventListener("message", (evt) => {
      const data = JSON.parse(evt.data);
      if (data.type === "message") append(data.message);
    });
    socket.addEventListener("close", (evt) => {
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
  ctx.onLeave = () => socket?.close();

  const form = $("#chat-form", root);
  const input = $("#chat-text", root);
  const send = () => {
    const body = input.value.trim();
    if (!body) return;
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
    if (evt.key === "Enter" && !evt.shiftKey) {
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
    <div class="page-head">
      <div>
        <h1>广播</h1>
        <p>面向团队的通知。站内即时到达；短信与企业微信需先订阅并配置通道。</p>
      </div>
      ${ctx.user?.role === "admin" ? '<button class="btn btn--primary" id="new-broadcast">新建广播</button>' : ""}
    </div>
    <div style="display:grid;grid-template-columns:1fr 320px;gap:26px" id="bc-layout">
      <section id="bc-list">${skeleton(3)}</section>
      <aside class="card" id="bc-subs">
        <div class="panel-title"><h3>我的订阅</h3></div>
        ${skeleton(1)}
      </aside>
    </div>`;

  $("#new-broadcast", root)?.addEventListener("click", () => openBroadcastComposer(ctx));

  try {
    const { items } = await api.broadcasts({ limit: 30 });
    $("#bc-list", root).innerHTML = items.length
      ? items.map(broadcastCard).join("")
      : empty("还没有广播。");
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
  return `
    <article class="broadcast-item" data-level="${esc(b.level)}">
      <div class="row__meta">
        <span class="tag ${b.level === "urgent" ? "tag--clay" : ""}">${levelLabel}</span>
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
        view.querySelector("[data-close]").onclick = () => view.querySelector(".modal__close").click();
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
            view.querySelector(".modal__close").click();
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
export async function renderAbout(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>关于这个家</h1><p>莫干地球平台由一群人共同构建。这里记录他们，也记录我们自己。</p></div>
    </div>
    <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:34px">
      <section>
        <div class="section-title" style="margin-top:0"><h2>团队成员</h2></div>
        <div id="members" style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${skeleton(2)}</div>
      </section>
      <aside>
        <div class="section-title" style="margin-top:0"><h2>技术底座</h2></div>
        <div class="card">
          <p class="small" style="line-height:1.9">
            门户后端 FastAPI + SQLite，前端无构建步骤（原生 ES 模块）。
            终端聊天室基于 asyncssh，与网页共用同一条消息总线。
            所有接口带 OpenAPI 文档，可直接对接内部系统。
          </p>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:14px">
            ${["FastAPI", "SQLite", "asyncssh", "WebSocket", "SSE"].map((t) => `<span class="tag">${t}</span>`).join("")}
          </div>
          <div style="margin-top:16px;display:flex;flex-direction:column;gap:8px">
            <a class="btn btn--sm" href="/api/docs" target="_blank" rel="noopener">接口文档</a>
            <a class="btn btn--sm" href="/feed.xml" target="_blank" rel="noopener">RSS 订阅产品动态</a>
          </div>
        </div>
      </aside>
    </div>`;

  try {
    const members = await api.members();
    $("#members", root).innerHTML = members.length
      ? members
          .map(
            (m) => `
        <div class="card card--flat" style="border:1px solid var(--line);border-radius:var(--radius);padding:14px;display:flex;gap:10px;align-items:center">
          ${avatar(m.display_name, m.avatar_hue ?? 200, 34)}
          <div style="min-width:0">
            <div style="font-size:13.5px;font-weight:600">${esc(m.display_name)}</div>
            <div class="small muted">${m.role === "admin" ? "管理员" : "成员"}</div>
          </div>
        </div>`,
          )
          .join("")
      : empty("暂无成员");
  } catch (err) {
    fail($("#members", root), err);
  }
}