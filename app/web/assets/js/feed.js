/**
 * 统一动态广场（#/feed 与 #/feed/p/:id）——合并原留言墙短动态与原技术论坛长文。
 *
 * 布局与交互（Option C · X Stream + Topics + Simple Actions）：
 *   · 顶部分段：全部 / 短动态 / 长文 / 媒体；
 *   · 吸顶话题芯片（复用 forum_categories：#技术架构 / #莫干地信 等）；
 *   · 顶部快捷发帖条 + 右下角浮动「+」按钮：切「短动态 / 写长文」，支持多图/音视频上传、@提及与富文本 Markdown；
 *   · 每条动态统一支持：回复楼层 · 点赞 · 分享直达链接（极简交互，不堆转发/收藏噪音）。
 */

import { api, can, onAppEvent } from "./api.js";
import { createRichEditor } from "./editor.js";
import {
  attachEditableMentionPicker,
  attachMentionPicker,
  renderMentionsInHtml,
  renderMentionsText,
} from "./mentions.js";
import {
  avatar,
  backLink,
  closeModal,
  empty,
  esc,
  fromNow,
  mdLite,
  openImageLightbox,
  openModal,
  skeleton,
  toast,
} from "./ui.js";

const ROLE_TAG = { superadmin: "超管", admin: "管理", moderator: "版主" };

function plainExcerpt(md, limit = 140) {
  const s = (md || "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "[图]")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > limit ? s.slice(0, limit - 1) + "…" : s;
}

function readMinutes(md) {
  const chars = (md || "").replace(/\s+/g, "").length;
  return Math.max(1, Math.round(chars / 360));
}

function renderMediaBlock(mediaList) {
  if (!mediaList || !mediaList.length) return "";
  const images = mediaList.filter((m) => m.kind === "image");
  const audios = mediaList.filter((m) => m.kind === "audio");
  const videos = mediaList.filter((m) => m.kind === "video");
  let html = "";

  if (images.length) {
    const cls = images.length === 1 ? "xmedia-grid xmedia-grid--1" : "xmedia-grid";
    html += `<div class="${cls}">
      ${images
        .slice(0, 9)
        .map(
          (m) => `
        <button type="button" class="xmedia-img" data-zoom-src="${esc(m.media_url)}" aria-label="查看大图">
          <img src="${esc(m.thumb_url || m.media_url)}" alt="" loading="lazy" />
        </button>`,
        )
        .join("")}
    </div>`;
  }
  for (const a of audios) {
    html += `<div class="xmedia-audio"><audio controls preload="metadata" src="${esc(a.media_url)}"></audio></div>`;
  }
  for (const v of videos) {
    html += `<div class="xmedia-video"><video controls playsinline preload="metadata" poster="${esc(v.thumb_url || "")}" src="${esc(v.media_url)}"></video></div>`;
  }
  return html;
}

function postCardHtml(p, user) {
  const roleBadge = p.is_guest
    ? `<span class="xpost__badge xpost__badge--guest">访客</span>`
    : p.author_role && ROLE_TAG[p.author_role]
      ? `<span class="xpost__badge">${ROLE_TAG[p.author_role]}</span>`
      : "";
  const pinBadge = p.pinned ? `<span class="xpost__badge xpost__badge--pin">📌 置顶</span>` : "";
  const topicBadge = p.category_name
    ? `<button type="button" class="xpost__topic" data-pick-cat="${esc(p.category_slug || "")}">#${esc(p.category_name)}</button>`
    : "";
  const moodBadge = p.mood ? `<span class="xpost__mood">${esc(p.mood)}</span>` : "";

  let contentHtml = "";
  if (p.kind === "article") {
    contentHtml = `
      <a class="xarticle" href="#/feed/p/${p.id}">
        <div class="xarticle__head">
          <span class="xarticle__pill">📄 长文${p.category_name ? ` · ${esc(p.category_name)}` : ""}</span>
          <span class="muted small">${readMinutes(p.body)} 分钟阅读 · ${p.views || 0} 浏览</span>
        </div>
        <h3 class="xarticle__title">${esc(p.title || "无标题长文")}</h3>
        <p class="xarticle__excerpt">${esc(plainExcerpt(p.body, 150))}</p>
        <div class="xarticle__more">阅读全文 →</div>
      </a>`;
  } else {
    const bodyHtml = p.body
      ? `<div class="xpost__text">${renderMentionsText(p.body, user).replace(/\n/g, "<br />")}</div>`
      : "";
    contentHtml = `${bodyHtml}${renderMediaBlock(p.media)}`;
  }

  const canDel = Boolean(user && (user.id === p.author_id || can(user, "content.moderate")));

  return `
    <article class="xpost" data-post-id="${p.id}">
      <div class="xpost__av">${avatar(p.author_name, p.avatar_hue ?? 200, 38, p.avatar_url)}</div>
      <div class="xpost__main">
        <div class="xpost__meta">
          <strong class="xpost__author">${esc(p.author_name)}</strong>
          ${roleBadge}${pinBadge}${moodBadge}
          <a class="xpost__time" href="#/feed/p/${p.id}" title="${esc(p.created_at)}">${esc(fromNow(p.created_at))}</a>
        </div>
        ${contentHtml}
        ${p.kind === "short" && topicBadge ? `<div class="xpost__tags">${topicBadge}</div>` : ""}
        <div class="xpost__actions">
          <button type="button" class="xact" data-toggle-comments="${p.id}" aria-expanded="false" aria-label="展开评论">
            <span>💬</span><span data-reply-count="${p.id}">${p.reply_count || 0}</span>
          </button>
          <button type="button" class="xact${p.liked ? " is-liked" : ""}" data-like="${p.id}" aria-pressed="${Boolean(p.liked)}">
            <span>${p.liked ? "♥" : "♡"}</span><span data-like-count="${p.id}">${p.likes || 0}</span>
          </button>
          <button type="button" class="xact" data-share="${p.id}">
            <span>↗</span><span>分享</span>
          </button>
          ${canDel ? `<button type="button" class="xact xact--danger" data-del-post="${p.id}">删除</button>` : ""}
        </div>
        <div class="xcomments" data-comments-box="${p.id}" hidden></div>
      </div>
    </article>`;
}

function openComposeModal({ user, categories, initialMode = "short", defaultCategoryId = null, onCreated, openAuth }) {
  if (!user) {
    openAuth?.();
    return;
  }

  let mode = initialMode;
  let attachments = [];
  let richEditor = null;

  const catOptions = [
    `<option value="">不限话题</option>`,
    ...(categories || []).map(
      (c) => `<option value="${c.id}"${Number(defaultCategoryId) === Number(c.id) ? " selected" : ""}>#${esc(c.name)}</option>`,
    ),
  ].join("");

  openModal(
    `<div class="xcomp">
       <div class="xcomp__top">
         <div class="xcomp__seg" role="tablist">
           <button type="button" role="tab" data-mode="short" aria-selected="${mode === "short"}">短动态</button>
           <button type="button" role="tab" data-mode="article" aria-selected="${mode === "article"}">写长文</button>
         </div>
         <select class="input xcomp__cat" id="xc-cat" aria-label="选择话题">${catOptions}</select>
       </div>

       <div id="xc-short-pane"${mode === "short" ? "" : " hidden"}>
         <textarea class="textarea xcomp__area" id="xc-body" rows="4" maxlength="2000"
           placeholder="此刻有什么新进展？支持多图、音视频与 @同事…"></textarea>
         <div class="xcomp__uploads" id="xc-uploads"></div>
         <div class="xcomp__bar">
           <label class="btn btn--sm btn--ghost" for="xc-file">🖼 照片 / 🎙 语音 / 🎬 视频</label>
           <input type="file" id="xc-file" accept="image/*,audio/*,video/*" multiple hidden />
           <span class="small muted" id="xc-upload-hint">最多 9 个附件</span>
         </div>
       </div>

       <div id="xc-article-pane"${mode === "article" ? "" : " hidden"}>
         <div class="field" style="margin-bottom:10px">
           <label for="xc-title">长文标题</label>
           <input class="input" id="xc-title" maxlength="120" placeholder="例如：3D Tiles 体素化管线复盘与后续优化" />
         </div>
         <div class="field">
           <label>正文（支持 Markdown 与直接粘贴/上传插图）</label>
           <div id="xc-rich-host"></div>
         </div>
       </div>

       <div class="xcomp__foot">
         <button type="button" class="btn" id="xc-cancel">取消</button>
         <button type="button" class="btn btn--primary" id="xc-submit">发布</button>
       </div>
     </div>`,
    {
      wide: true,
      onMount(view) {
        const shortPane = view.querySelector("#xc-short-pane");
        const artPane = view.querySelector("#xc-article-pane");
        const bodyEl = view.querySelector("#xc-body");
        const uploadsEl = view.querySelector("#xc-uploads");
        const fileEl = view.querySelector("#xc-file");
        const hintEl = view.querySelector("#xc-upload-hint");
        const submitBtn = view.querySelector("#xc-submit");

        attachMentionPicker(bodyEl);

        const ensureRich = () => {
          if (richEditor) return;
          richEditor = createRichEditor(view.querySelector("#xc-rich-host"), {
            placeholder: "写下架构思路、复盘记录或团队分享…支持粘贴图片与 @提及",
            onUpload: async (file) => {
              const fd = new FormData();
              fd.append("file", file);
              const res = await api.uploadForumImage(fd);
              return res.url;
            },
          });
          if (richEditor.editable) attachEditableMentionPicker(richEditor.editable);
        };
        if (mode === "article") ensureRich();

        const paintUploads = () => {
          uploadsEl.innerHTML = attachments
            .map(
              (a, idx) => `
            <div class="xcomp__thumb">
              ${
                a.kind === "image"
                  ? `<img src="${esc(a.thumb_url || a.media_url)}" alt="" />`
                  : `<span class="xcomp__thumb-ico">${a.kind === "video" ? "🎬 视频" : "🎙 语音"}</span>`
              }
              <button type="button" class="xcomp__rm" data-rm="${idx}" aria-label="移除">×</button>
            </div>`,
            )
            .join("");
          uploadsEl.querySelectorAll("[data-rm]").forEach((btn) => {
            btn.onclick = () => {
              attachments.splice(Number(btn.dataset.rm), 1);
              paintUploads();
            };
          });
        };

        view.querySelectorAll("[data-mode]").forEach((btn) => {
          btn.addEventListener("click", () => {
            mode = btn.dataset.mode;
            view.querySelectorAll("[data-mode]").forEach((b) =>
              b.setAttribute("aria-selected", String(b.dataset.mode === mode)),
            );
            shortPane.hidden = mode !== "short";
            artPane.hidden = mode !== "article";
            if (mode === "article") ensureRich();
          });
        });

        fileEl.addEventListener("change", async () => {
          const picked = [...(fileEl.files || [])];
          fileEl.value = "";
          if (!picked.length) return;
          const room = 9 - attachments.length;
          if (room <= 0) return toast("最多只能附加 9 个媒体文件", "error");
          hintEl.textContent = "上传中…";
          for (const f of picked.slice(0, room)) {
            try {
              const fd = new FormData();
              fd.append("file", f);
              const res = await api.uploadPostMedia(fd);
              attachments.push(res);
              paintUploads();
            } catch (err) {
              toast(err.detail || `上传 ${f.name} 失败`, "error");
            }
          }
          hintEl.textContent = `已附 ${attachments.length} / 9 个文件`;
        });

        view.querySelector("#xc-cancel").onclick = closeModal;

        submitBtn.addEventListener("click", async () => {
          const catRaw = view.querySelector("#xc-cat").value;
          const category_id = catRaw ? Number(catRaw) : null;
          const payload = { kind: mode, category_id };

          if (mode === "article") {
            payload.title = view.querySelector("#xc-title").value.trim();
            payload.body = (richEditor ? richEditor.getMarkdown() : "").trim();
            if (payload.title.length < 2) return toast("长文标题至少 2 个字", "error");
            if (!payload.body) return toast("请填写长文正文", "error");
          } else {
            payload.body = bodyEl.value.trim();
            payload.media = attachments.map((a) => ({
              media_path: a.media_path,
              thumb_path: a.thumb_path || null,
              kind: a.kind,
              media_mime: a.media_mime || null,
              media_bytes: a.media_bytes || null,
            }));
            if (!payload.body && !payload.media.length) return toast("请写点内容或添加附件", "error");
          }

          submitBtn.disabled = true;
          submitBtn.textContent = "发布中…";
          try {
            const created = await api.createPost(payload);
            closeModal();
            toast(mode === "article" ? "长文已发布" : "动态已发布");
            onCreated?.(created);
          } catch (err) {
            toast(err.detail || "发布失败", "error");
            submitBtn.disabled = false;
            submitBtn.textContent = "发布";
          }
        });
      },
    },
  );
}

export async function renderFeed(root, _params, ctx) {
  const qs = new URLSearchParams(location.hash.split("?")[1] || "");
  let activeTab = ["all", "short", "article", "media"].includes(qs.get("tab")) ? qs.get("tab") : "all";
  let activeCategory = qs.get("category") || "";
  let query = qs.get("q") || "";
  let categories = [];
  let items = [];
  let hasMore = false;
  let loading = false;

  root.innerHTML = `
    <div class="xfeed-shell">
      <div class="xfeed-head">
        <div>
          <div class="eyebrow">Square · 动态广场</div>
          <h1>动态广场</h1>
        </div>
        <div class="xfeed-head__right">
          <input class="input xfeed-search" id="xf-search" type="search" placeholder="搜索动态或长文…" value="${esc(query)}" />
          <button type="button" class="btn btn--primary btn--sm" id="xf-new-btn">＋ 发布</button>
        </div>
      </div>

      <div class="xfeed-sticky">
        <div class="xfeed-tabs" id="xf-tabs" role="tablist">
          <button type="button" role="tab" data-tab="all" aria-selected="${activeTab === "all"}">全部</button>
          <button type="button" role="tab" data-tab="short" aria-selected="${activeTab === "short"}">短动态</button>
          <button type="button" role="tab" data-tab="article" aria-selected="${activeTab === "article"}">长文</button>
          <button type="button" role="tab" data-tab="media" aria-selected="${activeTab === "media"}">媒体</button>
        </div>
        <div class="xfeed-topics" id="xf-topics"></div>
      </div>

      <button type="button" class="xfeed-quick" id="xf-quick">
        ${avatar(ctx.user?.display_name || "我", ctx.user?.avatar_hue ?? 200, 34, ctx.user?.avatar_url)}
        <span class="xfeed-quick__input">${ctx.user ? "有什么新进展？发短动态或切换写长文…" : "登录后发布动态或长文讨论…"}</span>
        <span class="xfeed-quick__pill">短动态 / 长文</span>
      </button>

      <div class="xfeed-live" id="xf-live" hidden>
        <button type="button" class="btn btn--sm btn--primary" id="xf-live-btn">有新动态，点击刷新</button>
      </div>

      <div class="xfeed-list" id="xf-list">${skeleton(4)}</div>
      <div class="xfeed-more" id="xf-more" hidden>
        <button type="button" class="btn" id="xf-more-btn">加载更多动态</button>
      </div>

      <button type="button" class="xfab" id="xf-fab" aria-label="发动态或写长文" title="发动态 / 写长文">＋</button>
    </div>`;

  const listEl = root.querySelector("#xf-list");
  const topicsEl = root.querySelector("#xf-topics");
  const moreWrap = root.querySelector("#xf-more");
  const liveWrap = root.querySelector("#xf-live");

  const paintTopics = () => {
    const pills = [
      `<button type="button" class="xtopic${!activeCategory ? " is-active" : ""}" data-cat="">全部话题</button>`,
      ...categories.map(
        (c) => `<button type="button" class="xtopic${activeCategory === c.slug ? " is-active" : ""}" data-cat="${esc(c.slug)}">#${esc(c.name)}</button>`,
      ),
    ];
    topicsEl.innerHTML = pills.join("");
    topicsEl.querySelectorAll("[data-cat]").forEach((b) => {
      b.onclick = () => {
        activeCategory = b.dataset.cat;
        load(false);
      };
    });
  };

  const renderInlineComments = (box, postObj, repliesList, countEl) => {
    const isMod = can(ctx.user, "content.moderate");
    const listHtml = repliesList.length
      ? repliesList
          .map((r) => {
            const canDelR = Boolean(ctx.user && (ctx.user.id === r.author_id || isMod));
            return `
              <div class="xcmt" data-reply-id="${r.id}">
                ${avatar(r.author_name, r.avatar_hue ?? 200, 26, r.avatar_url)}
                <div class="xcmt__main">
                  <div class="xcmt__head">
                    <strong>${esc(r.author_name)}</strong>
                    <span class="muted small">${esc(fromNow(r.created_at))}</span>
                    ${canDelR ? `<button type="button" class="xact xact--danger" data-inline-del-reply="${r.id}">删除</button>` : ""}
                  </div>
                  <div class="xcmt__body">${renderMentionsText(r.body, ctx.user).replace(/\n/g, "<br />")}</div>
                </div>
              </div>`;
          })
          .join("")
      : `<div class="muted small xcmt__empty">还没有评论，来说一句吧。</div>`;

    const formHtml = postObj.locked
      ? `<div class="muted small" style="margin-top:8px">该动态已锁定，暂不能新增评论。</div>`
      : ctx.user
        ? `<div class="xcmt-form">
             <input class="input xcmt-input" type="text" placeholder="写下评论…支持 @同事" maxlength="1000" />
             <button type="button" class="btn btn--primary btn--sm xcmt-send">发送</button>
           </div>`
        : `<div class="xcmt-login"><button type="button" class="btn btn--sm btn--ghost xcmt-login-btn">登录后参与评论</button></div>`;

    box.innerHTML = `<div class="xcmt-list">${listHtml}</div>${formHtml}`;

    box.querySelectorAll("[data-inline-del-reply]").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("确定删除这条评论？")) return;
        const rid = Number(btn.dataset.inlineDelReply);
        try {
          await api.deletePostReply(rid);
          const next = repliesList.filter((x) => x.id !== rid);
          if (countEl) countEl.textContent = String(next.length);
          postObj.reply_count = next.length;
          renderInlineComments(box, postObj, next, countEl);
          toast("已删除评论");
        } catch (err) {
          toast(err.detail || "删除失败", "error");
        }
      };
    });

    box.querySelector(".xcmt-login-btn")?.addEventListener("click", () => ctx.openAuth?.());

    const inputEl = box.querySelector(".xcmt-input");
    const sendBtn = box.querySelector(".xcmt-send");
    if (inputEl && sendBtn) {
      attachMentionPicker(inputEl);
      const submit = async () => {
        const text = inputEl.value.trim();
        if (!text) return;
        sendBtn.disabled = true;
        try {
          const created = await api.replyPost(postObj.id, text);
          const next = [...repliesList, created];
          if (countEl) countEl.textContent = String(next.length);
          postObj.reply_count = next.length;
          renderInlineComments(box, postObj, next, countEl);
          box.querySelector(".xcmt-input")?.focus();
        } catch (err) {
          toast(err.detail || "评论失败", "error");
          sendBtn.disabled = false;
        }
      };
      sendBtn.onclick = submit;
      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          submit();
        }
      });
    }
  };

  const wireListEvents = () => {
    listEl.querySelectorAll("[data-toggle-comments]").forEach((btn) => {
      btn.onclick = async () => {
        const id = Number(btn.dataset.toggleComments);
        const box = listEl.querySelector(`[data-comments-box="${id}"]`);
        const countEl = btn.querySelector(`[data-reply-count="${id}"]`);
        if (!box) return;
        const willOpen = box.hidden;
        box.hidden = !willOpen;
        btn.setAttribute("aria-expanded", String(willOpen));
        btn.classList.toggle("is-open", willOpen);
        if (!willOpen) return;

        box.innerHTML = `<div class="muted small" style="padding:6px 0">加载评论中…</div>`;
        try {
          const detail = await api.post(id);
          const postObj = items.find((x) => x.id === id) || detail.post;
          postObj.locked = detail.post?.locked;
          const repliesList = detail.replies || [];
          if (countEl) countEl.textContent = String(repliesList.length);
          renderInlineComments(box, postObj, repliesList, countEl);
        } catch (err) {
          box.innerHTML = `<div class="muted small">${esc(err.detail || "评论加载失败")}</div>`;
        }
      };
    });
    listEl.querySelectorAll("[data-zoom-src]").forEach((btn) => {
      btn.onclick = () => openImageLightbox(btn.dataset.zoomSrc);
    });
    listEl.querySelectorAll("[data-pick-cat]").forEach((btn) => {
      btn.onclick = () => {
        activeCategory = btn.dataset.pickCat;
        load(false);
      };
    });
    listEl.querySelectorAll("[data-like]").forEach((btn) => {
      btn.onclick = async () => {
        if (!ctx.user) return ctx.openAuth?.();
        const id = Number(btn.dataset.like);
        try {
          const res = await api.likePost(id);
          btn.classList.toggle("is-liked", res.liked);
          btn.setAttribute("aria-pressed", String(res.liked));
          btn.firstElementChild.textContent = res.liked ? "♥" : "♡";
          const cnt = btn.querySelector(`[data-like-count="${id}"]`);
          if (cnt) cnt.textContent = String(res.likes);
        } catch (err) {
          toast(err.detail || "点赞失败", "error");
        }
      };
    });
    listEl.querySelectorAll("[data-share]").forEach((btn) => {
      btn.onclick = async () => {
        const url = `${location.origin}/#/feed/p/${btn.dataset.share}`;
        try {
          await navigator.clipboard.writeText(url);
          toast("已复制直达链接");
        } catch {
          toast(url);
        }
      };
    });
    listEl.querySelectorAll("[data-del-post]").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("确定删除这条动态？")) return;
        const id = Number(btn.dataset.delPost);
        try {
          await api.deletePost(id);
          items = items.filter((x) => x.id !== id);
          paintList();
          toast("已删除");
        } catch (err) {
          toast(err.detail || "删除失败", "error");
        }
      };
    });
  };

  const paintList = () => {
    if (!items.length) {
      listEl.innerHTML = empty(query ? `没有找到包含「${query}」的动态` : "还没有动态，点击右上角发布第一条吧。");
    } else {
      listEl.innerHTML = items.map((p) => postCardHtml(p, ctx.user)).join("");
      wireListEvents();
    }
    moreWrap.hidden = !hasMore;
  };

  const load = async (append = false) => {
    if (loading) return;
    loading = true;
    liveWrap.hidden = true;
    if (!append) listEl.innerHTML = skeleton(4);
    try {
      const before = append && items.length ? items[items.length - 1].id : undefined;
      const res = await api.posts({
        tab: activeTab,
        category: activeCategory || undefined,
        q: query || undefined,
        before,
        limit: 30,
      });
      categories = res.categories || [];
      paintTopics();
      items = append ? items.concat(res.items || []) : res.items || [];
      hasMore = Boolean(res.has_more);
      paintList();
    } catch (err) {
      listEl.innerHTML = empty(err.detail || "动态加载失败");
    } finally {
      loading = false;
    }
  };

  const triggerCompose = (mode) => {
    const curCat = categories.find((c) => c.slug === activeCategory);
    openComposeModal({
      user: ctx.user,
      categories,
      initialMode: mode || (activeTab === "article" ? "article" : "short"),
      defaultCategoryId: curCat ? curCat.id : null,
      openAuth: ctx.openAuth,
      onCreated: () => load(false),
    });
  };

  root.querySelectorAll("#xf-tabs [data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.tab;
      root.querySelectorAll("#xf-tabs [data-tab]").forEach((b) =>
        b.setAttribute("aria-selected", String(b.dataset.tab === activeTab)),
      );
      load(false);
    });
  });

  let searchTimer = 0;
  root.querySelector("#xf-search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = e.target.value.trim();
      load(false);
    }, 280);
  });

  root.querySelector("#xf-new-btn").onclick = () => triggerCompose();
  root.querySelector("#xf-quick").onclick = () => triggerCompose();
  root.querySelector("#xf-fab").onclick = () => triggerCompose();
  root.querySelector("#xf-more-btn").onclick = () => load(true);
  root.querySelector("#xf-live-btn").onclick = () => load(false);

  const off = onAppEvent("post.created", (post) => {
    if (!post || items.some((x) => x.id === post.id)) return;
    liveWrap.hidden = false;
  });
  ctx.onLeave = () => {
    clearTimeout(searchTimer);
    off();
  };

  await load(false);
}

export async function renderPost(root, params, ctx) {
  const postId = Number(params.id);
  root.innerHTML = `<div class="xfeed-shell">${skeleton(3)}</div>`;

  let data;
  try {
    data = await api.post(postId);
  } catch (err) {
    root.innerHTML = `<div class="xfeed-shell">${backLink({ href: "#/feed", label: "返回动态广场" })}${empty(err.detail || "动态不存在")}</div>`;
    return;
  }

  const p = data.post;
  let replies = data.replies || [];
  const isMod = can(ctx.user, "content.moderate");
  const canDel = Boolean(ctx.user && (ctx.user.id === p.author_id || isMod));

  const renderRepliesHtml = () => {
    if (!replies.length) return `<div class="muted small" style="padding:14px 0">还没有回复，来写第一条评论吧。</div>`;
    return replies
      .map((r) => {
        const canDelR = Boolean(ctx.user && (ctx.user.id === r.author_id || isMod));
        const bodyHtml = renderMentionsInHtml(mdLite(r.body), ctx.user);
        return `
          <div class="xreply" data-reply-id="${r.id}">
            ${avatar(r.author_name, r.avatar_hue ?? 200, 32, r.avatar_url)}
            <div class="xreply__main">
              <div class="xpost__meta">
                <strong>${esc(r.author_name)}</strong>
                <span class="xpost__time">${esc(fromNow(r.created_at))}</span>
                ${canDelR ? `<button type="button" class="xact xact--danger" style="margin-left:auto" data-del-reply="${r.id}">删除</button>` : ""}
              </div>
              <div class="prose xreply__body">${bodyHtml}</div>
            </div>
          </div>`;
      })
      .join("");
  };

  const bodyRendered =
    p.kind === "article"
      ? `<div class="prose">${renderMentionsInHtml(mdLite(p.body), ctx.user)}</div>`
      : p.body
        ? `<div class="xpost__text xpost__text--detail">${renderMentionsText(p.body, ctx.user).replace(/\n/g, "<br />")}</div>`
        : "";

  root.innerHTML = `
    <div class="xfeed-shell">
      <div class="xdetail-nav">
        ${backLink({ href: "#/feed", label: "返回动态广场" })}
        <div class="xdetail-mod">
          ${isMod ? `<button type="button" class="btn btn--sm btn--ghost" id="xd-pin">${p.pinned ? "取消置顶" : "置顶"}</button>` : ""}
          ${isMod ? `<button type="button" class="btn btn--sm btn--ghost" id="xd-lock">${p.locked ? "解锁" : "锁定"}</button>` : ""}
          ${canDel ? `<button type="button" class="btn btn--sm btn--ghost" id="xd-del" style="color:var(--danger)">删除</button>` : ""}
        </div>
      </div>

      <article class="card xdetail">
        <div class="xpost__meta" style="margin-bottom:12px">
          ${avatar(p.author_name, p.avatar_hue ?? 200, 40, p.avatar_url)}
          <div>
            <strong>${esc(p.author_name)}</strong>
            <div class="small muted">${esc(fromNow(p.created_at))}${p.category_name ? ` · #${esc(p.category_name)}` : ""} · ${p.views || 0} 浏览</div>
          </div>
          ${p.pinned ? `<span class="xpost__badge xpost__badge--pin" style="margin-left:auto">📌 置顶</span>` : ""}
        </div>
        ${p.title ? `<h1 class="xdetail__title">${esc(p.title)}</h1>` : ""}
        ${bodyRendered}
        ${renderMediaBlock(p.media)}
        <div class="xpost__actions" style="margin-top:16px;padding-top:12px;border-top:1px solid var(--line)">
          <span class="xact"><span>💬</span><span id="xd-reply-cnt">${replies.length}</span></span>
          <button type="button" class="xact${p.liked ? " is-liked" : ""}" id="xd-like">
            <span>${p.liked ? "♥" : "♡"}</span><span id="xd-like-cnt">${p.likes || 0}</span>
          </button>
          <button type="button" class="xact" id="xd-share"><span>↗</span><span>分享链接</span></button>
        </div>
      </article>

      <section class="card xreplies">
        <h3 style="margin:0 0 10px;font-size:15px">全部回复</h3>
        <div id="xd-replies">${renderRepliesHtml()}</div>
        ${
          p.locked
            ? `<div class="muted small" style="margin-top:12px">该动态已锁定，暂不能新增回复。</div>`
            : ctx.user
              ? `<div class="xreply-form">
                   <textarea class="textarea" id="xd-reply-input" rows="3" placeholder="写下你的回复…支持 @同事"></textarea>
                   <div style="display:flex;justify-content:flex-end;margin-top:8px">
                     <button type="button" class="btn btn--primary btn--sm" id="xd-reply-send">发送回复</button>
                   </div>
                 </div>`
              : `<div style="margin-top:12px"><button type="button" class="btn btn--sm btn--primary" id="xd-login">登录后参与回复</button></div>`
        }
      </section>
    </div>`;

  root.querySelectorAll("[data-zoom-src]").forEach((btn) => {
    btn.onclick = () => openImageLightbox(btn.dataset.zoomSrc);
  });

  const wireReplyDeletes = () => {
    root.querySelectorAll("[data-del-reply]").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("确定删除这条回复？")) return;
        const rid = Number(btn.dataset.delReply);
        try {
          await api.deletePostReply(rid);
          replies = replies.filter((r) => r.id !== rid);
          root.querySelector("#xd-replies").innerHTML = renderRepliesHtml();
          root.querySelector("#xd-reply-cnt").textContent = String(replies.length);
          wireReplyDeletes();
          toast("已删除回复");
        } catch (err) {
          toast(err.detail || "删除失败", "error");
        }
      };
    });
  };
  wireReplyDeletes();

  root.querySelector("#xd-like").onclick = async (e) => {
    if (!ctx.user) return ctx.openAuth?.();
    const btn = e.currentTarget;
    try {
      const res = await api.likePost(postId);
      btn.classList.toggle("is-liked", res.liked);
      btn.firstElementChild.textContent = res.liked ? "♥" : "♡";
      root.querySelector("#xd-like-cnt").textContent = String(res.likes);
    } catch (err) {
      toast(err.detail || "操作失败", "error");
    }
  };

  root.querySelector("#xd-share").onclick = async () => {
    const url = `${location.origin}/#/feed/p/${postId}`;
    try {
      await navigator.clipboard.writeText(url);
      toast("已复制直达链接");
    } catch {
      toast(url);
    }
  };

  root.querySelector("#xd-pin")?.addEventListener("click", async () => {
    await api.pinPost(postId);
    renderPost(root, params, ctx);
  });
  root.querySelector("#xd-lock")?.addEventListener("click", async () => {
    await api.lockPost(postId);
    renderPost(root, params, ctx);
  });
  root.querySelector("#xd-del")?.addEventListener("click", async () => {
    if (!confirm("确定删除这条动态？")) return;
    await api.deletePost(postId);
    toast("已删除");
    location.hash = "#/feed";
  });
  root.querySelector("#xd-login")?.addEventListener("click", () => ctx.openAuth?.());

  const replyInput = root.querySelector("#xd-reply-input");
  if (replyInput) {
    attachMentionPicker(replyInput);
    root.querySelector("#xd-reply-send").onclick = async (e) => {
      const text = replyInput.value.trim();
      if (!text) return toast("请输入回复内容", "error");
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const created = await api.replyPost(postId, text);
        replies.push(created);
        replyInput.value = "";
        root.querySelector("#xd-replies").innerHTML = renderRepliesHtml();
        root.querySelector("#xd-reply-cnt").textContent = String(replies.length);
        wireReplyDeletes();
        toast("已回复");
      } catch (err) {
        toast(err.detail || "回复失败", "error");
      } finally {
        btn.disabled = false;
      }
    };
  }
}
