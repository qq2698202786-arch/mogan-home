/**
 * 管理台（#/admin）。
 *
 * 设计取向：这是运营/维护者每天要用的页面，密度优先于留白。
 * 入口只对管理员 / 超级管理员开放；分区再按权限出现，做不了的按钮锁定。
 * 每个分区各自加载，一个分区失败不影响其他分区；真正的权限校验在服务端。
 */

import { api, ApiError, can } from "./api.js";
import { avatar, closeModal, esc, fromNow, openModal, skeleton, toast, val } from "./ui.js";

const $ = (sel, root = document) => root.querySelector(sel);

const SECTIONS = [
  { key: "overview", label: "概览", ico: "◎", perm: "console" },
  { key: "gallery", label: "影像墙", ico: "🖼", perm: "content.moderate" },
  { key: "wall", label: "留言审核", ico: "☁", perm: "content.moderate" },
  { key: "forum", label: "论坛管理", ico: "✎", perm: "content.moderate" },
  { key: "chat", label: "聊天记录", ico: "✉", perm: "content.moderate" },
  { key: "updates", label: "产品动态", ico: "✦", perm: "updates.manage" },
  { key: "broadcast", label: "广播与通道", ico: "📢", perm: "broadcast.manage" },
  { key: "members", label: "成员与权限", ico: "👥", perm: "members.view" },
  { key: "content", label: "页面内容", ico: "❖", perm: "console" },
  { key: "settings", label: "站点设置", ico: "⚙", perm: "console" },
  { key: "audit", label: "操作日志", ico: "≡", perm: "audit.view" },
];

const STATUS_LABEL = {
  draft: "草稿",
  published: "已发布",
  pending: "待审核",
  approved: "已通过",
  hidden: "已隐藏",
  sent: "已送达",
  partial: "部分送达",
  skipped: "已跳过",
  failed: "投递失败",
};
const ROLE_LABEL = { superadmin: "超级管理员", admin: "管理员", moderator: "版主", member: "成员" };
const ROLE_SCOPE = {
  superadmin: "拥有全部权限：站点设置、投递通道密钥、任免管理员。",
  admin: "可以管理内容、页面文案与图片、动态、广播与普通成员 / 版主；站点设置、通道配置与管理员任免由超级管理员负责。",
  moderator: "可以在前台就地隐藏 / 删除内容；管理台仅管理员可用。",
};
const roleTag = (role) => `<span class="role-tag role-tag--${esc(role)}">${role === "superadmin" ? "♛ " : ""}${ROLE_LABEL[role] || esc(role)}</span>`;
const ACCOUNT_LABEL = { active: "正常", muted: "禁言", banned: "停用" };
const KIND_LABEL = { text: "文字", image: "照片", audio: "语音", video: "视频" };

const errText = (err) => (err instanceof ApiError ? err.detail : "操作失败");

export async function renderAdmin(root, _params, ctx) {
  if (!can(ctx.user, "console")) {
    root.innerHTML = `
      <div class="page-head"><div><div class="eyebrow">Console</div><h1>管理台</h1><p>只有管理员与超级管理员可以进入。</p></div></div>
      <div class="empty">${
        ctx.user
          ? "当前账号没有管理权限。如需权限，请联系管理员在「成员与权限」中调整。"
          : '<a href="#" id="admin-login">登录</a> 后进入管理台'
      }</div>`;
    $("#admin-login", root)?.addEventListener("click", (evt) => {
      evt.preventDefault();
      ctx.openAuth?.();
    });
    return;
  }

  const sections = SECTIONS.filter((s) => can(ctx.user, s.perm));
  const requested = new URLSearchParams(location.hash.split("?")[1] || "").get("tab");
  const active = sections.some((s) => s.key === requested) ? requested : "overview";

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="eyebrow">Console · 管理台</div>
        <h1>管理台</h1>
        <p>内容审核、页面内容、成员权限、站点开关与操作日志。所有操作即时生效，并记录在日志中。</p>
        <p class="small muted" style="margin-top:6px">你的身份：${roleTag(ctx.user.role)} ${esc(ROLE_SCOPE[ctx.user.role] || "")}</p>
      </div>
      <span class="pill">${avatar(ctx.user.display_name, ctx.user.avatar_hue, 20, ctx.user.avatar_url)} @${esc(ctx.user.username)} · ${ROLE_LABEL[ctx.user.role]}</span>
    </div>
    <div class="admin-layout">
      <nav class="admin-tabs" id="admin-tabs">
        ${sections
          .map(
            (s) =>
              `<button data-tab="${s.key}" aria-current="${s.key === active}"><span class="ico">${s.ico}</span>${s.label}${
                s.key === "wall" ? '<span class="admin-tabs__badge" id="badge-wall" hidden></span>' : ""
              }</button>`,
          )
          .join("")}
      </nav>
      <section class="admin-panel" id="admin-panel">${skeleton(3)}</section>
    </div>`;

  const panel = $("#admin-panel", root);

  // 首次进入时保留链接里的其他参数（如 &page=home），切换分区后丢弃
  let initialQuery = location.hash.split("?")[1] || "";
  const goto = (key) => {
    const query = key === requested && initialQuery ? initialQuery : `tab=${key}`;
    initialQuery = "";
    // 保留 history.state：里面有路由盖的站内序号（「← 返回」靠它判断）
    history.replaceState(history.state, "", `#/admin?${query}`);
    root.querySelectorAll("[data-tab]").forEach((b) =>
      b.setAttribute("aria-current", String(b.dataset.tab === key)),
    );
    panel.innerHTML = skeleton(3);
    PANELS[key](panel, ctx, goto);
  };

  $("#admin-tabs", root).addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-tab]");
    if (btn) goto(btn.dataset.tab);
  });

  refreshBadge(root);
  goto(active);
}

function refreshBadge(root = document) {
  api
    .adminOverview()
    .then((o) => {
      const badge = $("#badge-wall", root);
      if (!badge) return;
      badge.textContent = String(o.wall_pending);
      badge.hidden = !(o.wall_pending > 0);
    })
    .catch(() => {});
}

/** 近 14 天活跃度：单一序列柱状图，一种色相；悬停显示当天数值 */
function activityChart(rows) {
  const byDay = new Map(rows.map((r) => [r.day, r.n]));
  const days = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    days.push([d, byDay.get(d) || 0]);
  }
  const max = Math.max(1, ...days.map(([, n]) => n));
  const total = days.reduce((s, [, n]) => s + n, 0);
  return `
    <div class="activity" role="img" aria-label="近 14 天共 ${total} 条新内容">
      ${days
        .map(
          ([d, n]) =>
            `<div class="activity__bar" data-zero="${n === 0}" style="height:${n === 0 ? 2 : Math.max(6, (n / max) * 100)}%"
                  title="${d.slice(5)}：${n} 条"></div>`,
        )
        .join("")}
    </div>
    <div class="activity__axis"><span>${days[0][0].slice(5)}</span><span>共 ${total} 条</span><span>今天</span></div>`;
}

const auditRows = (items) =>
  items.length
    ? items
        .map(
          (a) => `
      <div class="audit-row">
        <span class="small muted" style="min-width:72px">${esc(fromNow(a.created_at))}</span>
        <span style="font-weight:600">${esc(a.actor_name)}</span>
        <span class="audit-row__action">${esc(a.action)}</span>
        <span class="small muted" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.detail || a.target || "")}</span>
      </div>`,
        )
        .join("")
    : '<div class="small muted">还没有操作记录。</div>';

// ── 各分区 ──────────────────────────────────────────────────────────────
const PANELS = {
  async gallery(panel) {
    let sections = [];
    let activeSlug = "";

    const renderSectionItems = async (sec) => {
      const box = $("#adm-gal-items", panel);
      if (!box) return;
      box.innerHTML = skeleton(3);
      try {
        const res = await api.gallerySectionItems(sec.slug, { kind: "all", limit: 200 });
        const items = (res.items || []).filter((x) => !x.legacy);
        if (!items.length) {
          box.innerHTML = `<div class="empty">「${esc(sec.title)}」还没有上传影像，使用上方批量上传按钮添加照片或视频。</div>`;
          return;
        }
        const selected = new Set();
        let lastIdx = -1;
        const otherSections = sections.filter((s) => s.id !== sec.id);

        box.innerHTML = `
          <div class="adm-gal-batch" id="adm-gal-batch">
            <div class="adm-gal-batch__left">
              <span class="adm-gal-batch__count" id="adm-gal-sel-count">已选 0 / ${items.length} 项</span>
              <button type="button" class="btn btn--sm btn--ghost" id="adm-gal-sel-all">全选本页</button>
              <button type="button" class="btn btn--sm btn--ghost" id="adm-gal-sel-unpinned">只选未置顶</button>
              <button type="button" class="btn btn--sm btn--ghost" id="adm-gal-sel-invert">反选</button>
              <button type="button" class="btn btn--sm btn--ghost" id="adm-gal-sel-clear" disabled>取消选择</button>
            </div>
            <div class="adm-gal-batch__right">
              ${
                otherSections.length
                  ? `<select class="select select--sm" id="adm-gal-move-target" style="width:auto" disabled>
                       ${otherSections.map((s) => `<option value="${s.id}">${esc(s.icon ? `${s.icon} ` : "")}${esc(s.title)}</option>`).join("")}
                     </select>
                     <button type="button" class="btn btn--sm" id="adm-gal-batch-move" disabled>移动到专题</button>`
                  : ""
              }
              <button type="button" class="btn btn--sm btn--danger" id="adm-gal-batch-del" disabled>批量删除</button>
            </div>
          </div>
          <div class="small muted" style="margin:0 0 10px">点击缩略图或左上角复选框可多选，按住 Shift 点击可连选区间${res.total > items.length ? `（当前显示前 ${items.length} / 共 ${res.total} 项）` : ""}。</div>
          <div class="adm-gal-grid">
            ${items
              .map(
                (it, idx) => `
              <div class="adm-gal-card" data-item="${it.id}" data-idx="${idx}" data-pinned="${it.pinned}">
                <div class="adm-gal-thumb" data-toggle-card="${it.id}" data-idx="${idx}">
                  <img src="${esc(it.thumb_url)}" alt="" loading="lazy" />
                  <label class="adm-gal-check" title="选择此项">
                    <input type="checkbox" class="adm-gal-cb" data-cb-id="${it.id}" data-idx="${idx}" />
                  </label>
                  <span class="adm-gal-kind">${it.kind === "video" ? "▶ 视频" : "照片"}</span>
                  ${it.pinned === 2 ? `<span class="adm-gal-pin adm-gal-pin--hero">置顶主图</span>` : it.pinned === 1 ? `<span class="adm-gal-pin">首页精选</span>` : ""}
                </div>
                <div class="adm-gal-meta">
                  <div class="adm-gal-title" title="${esc(it.title)}">${esc(it.title || "未命名")}</div>
                  <div class="adm-gal-btns">
                    ${it.kind === "image" ? `<button type="button" class="btn btn--sm btn--ghost" data-pin="${it.id}" data-val="${it.pinned === 2 ? 1 : 2}">${it.pinned === 2 ? "取消主图" : "设为主图"}</button>` : ""}
                    <button type="button" class="btn btn--sm btn--ghost" data-pin="${it.id}" data-val="${it.pinned >= 1 ? 0 : 1}">${it.pinned >= 1 ? "取消精选" : "首页精选"}</button>
                    <button type="button" class="btn btn--sm btn--ghost" data-del-item="${it.id}" style="color:var(--danger)">删除</button>
                  </div>
                </div>
              </div>`,
              )
              .join("")}
          </div>`;

        const syncSelectionUI = () => {
          const n = selected.size;
          const countEl = $("#adm-gal-sel-count", box);
          if (countEl) {
            countEl.textContent = `已选 ${n} / ${items.length} 项`;
            countEl.classList.toggle("is-active", n > 0);
          }
          const delBtn = $("#adm-gal-batch-del", box);
          if (delBtn) {
            delBtn.disabled = n === 0;
            delBtn.textContent = n > 0 ? `批量删除 (${n})` : "批量删除";
          }
          const moveBtn = $("#adm-gal-batch-move", box);
          const moveSel = $("#adm-gal-move-target", box);
          if (moveBtn) {
            moveBtn.disabled = n === 0;
            moveBtn.textContent = n > 0 ? `移动 (${n})` : "移动到专题";
          }
          if (moveSel) moveSel.disabled = n === 0;
          const clrBtn = $("#adm-gal-sel-clear", box);
          if (clrBtn) clrBtn.disabled = n === 0;
          box.querySelectorAll(".adm-gal-card").forEach((card) => {
            const id = Number(card.dataset.item);
            const on = selected.has(id);
            card.classList.toggle("is-selected", on);
            const cb = card.querySelector(".adm-gal-cb");
            if (cb) cb.checked = on;
          });
        };

        const toggleIdx = (idx, shiftKey) => {
          const id = items[idx]?.id;
          if (!id) return;
          const targetOn = !selected.has(id);
          if (shiftKey && lastIdx >= 0 && lastIdx < items.length) {
            const [lo, hi] = idx < lastIdx ? [idx, lastIdx] : [lastIdx, idx];
            for (let i = lo; i <= hi; i++) {
              if (targetOn) selected.add(items[i].id);
              else selected.delete(items[i].id);
            }
          } else if (targetOn) {
            selected.add(id);
          } else {
            selected.delete(id);
          }
          lastIdx = idx;
          syncSelectionUI();
        };

        box.querySelectorAll("[data-toggle-card]").forEach((thumb) => {
          thumb.addEventListener("click", (evt) => {
            evt.preventDefault();
            toggleIdx(Number(thumb.dataset.idx), evt.shiftKey);
          });
        });

        $("#adm-gal-sel-all", box).onclick = () => {
          items.forEach((it) => selected.add(it.id));
          syncSelectionUI();
        };
        $("#adm-gal-sel-unpinned", box).onclick = () => {
          selected.clear();
          items.forEach((it) => {
            if (!it.pinned) selected.add(it.id);
          });
          syncSelectionUI();
        };
        $("#adm-gal-sel-invert", box).onclick = () => {
          items.forEach((it) => {
            if (selected.has(it.id)) selected.delete(it.id);
            else selected.add(it.id);
          });
          syncSelectionUI();
        };
        $("#adm-gal-sel-clear", box).onclick = () => {
          selected.clear();
          lastIdx = -1;
          syncSelectionUI();
        };

        $("#adm-gal-batch-del", box).onclick = async () => {
          const ids = [...selected];
          if (!ids.length) return;
          if (!confirm(`确定批量删除选中的 ${ids.length} 项影像？磁盘文件也会一并清理且不可恢复。`)) return;
          const btn = $("#adm-gal-batch-del", box);
          btn.disabled = true;
          btn.textContent = "删除中…";
          try {
            const resDel = await api.batchDeleteGalleryItems(ids);
            toast(`已批量删除 ${resDel.deleted} 项影像`);
            await loadAll(sec.slug);
          } catch (err) {
            toast(errText(err), "error");
            syncSelectionUI();
          }
        };

        $("#adm-gal-batch-move", box)?.addEventListener("click", async () => {
          const ids = [...selected];
          const selEl = $("#adm-gal-move-target", box);
          const targetId = Number(selEl?.value || 0);
          const targetSec = otherSections.find((s) => s.id === targetId);
          if (!ids.length || !targetId || !targetSec) return;
          if (!confirm(`将选中的 ${ids.length} 项影像移动到「${targetSec.title}」？`)) return;
          const btn = $("#adm-gal-batch-move", box);
          btn.disabled = true;
          btn.textContent = "移动中…";
          try {
            const resMove = await api.batchMoveGalleryItems(ids, targetId);
            toast(`已移动 ${resMove.moved} 项影像到「${targetSec.title}」`);
            await loadAll(sec.slug);
          } catch (err) {
            toast(errText(err), "error");
            syncSelectionUI();
          }
        });

        box.querySelectorAll("[data-pin]").forEach((btn) => {
          btn.onclick = async () => {
            try {
              await api.patchGalleryItem(Number(btn.dataset.pin), { pinned: Number(btn.dataset.val) });
              toast("已更新展示权重");
              await loadAll(sec.slug);
            } catch (err) {
              toast(errText(err), "error");
            }
          };
        });
        box.querySelectorAll("[data-del-item]").forEach((btn) => {
          btn.onclick = async () => {
            if (!confirm("确定删除这项影像？磁盘文件也会一并清理。")) return;
            try {
              await api.deleteGalleryItem(Number(btn.dataset.delItem));
              toast("已删除");
              await loadAll(sec.slug);
            } catch (err) {
              toast(errText(err), "error");
            }
          };
        });
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    const loadAll = async (keepSlug = "") => {
      try {
        const res = await api.gallery();
        sections = res.sections || [];
      } catch (err) {
        panel.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
        return;
      }
      activeSlug = keepSlug && sections.some((s) => s.slug === keepSlug) ? keepSlug : sections[0]?.slug || "";
      const sec = sections.find((s) => s.slug === activeSlug) || sections[0];

      panel.innerHTML = `
        <div class="panel-title">
          <h3>首页专题影像墙</h3>
          <button type="button" class="btn btn--sm btn--primary" id="adm-gal-new-sec">＋ 新建专题</button>
        </div>
        <p class="small muted" style="margin:0 0 12px">支持按专题批量上传照片/视频（自动生成缩略图与视频封面），并自由指定「首页置顶主图」与「首页精选」。</p>
        <div class="adm-gal-secs">
          ${sections
            .map(
              (s) => `
            <button type="button" class="pill-btn${s.slug === activeSlug ? " is-active" : ""}" data-pick-sec="${esc(s.slug)}">
              ${esc(s.icon ? `${s.icon} ` : "")}${esc(s.title)} (${s.total_count})
            </button>`,
            )
            .join("")}
        </div>
        ${
          sec
            ? `<div class="card adm-gal-upload" style="margin:12px 0">
                 <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                   <div>
                     <strong>批量上传到「${esc(sec.title)}」</strong>
                     <div class="small muted">支持多选 JPG / PNG / WebP / MP4 / WebM，自动分批上传不限数量</div>
                   </div>
                   <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                     <select class="select" id="adm-gal-pin" style="width:auto">
                       <option value="0">仅进相册</option>
                       <option value="1">加入首页精选</option>
                       <option value="2">首张设为置顶主图</option>
                     </select>
                     <label class="btn btn--primary btn--sm" for="adm-gal-files">选择文件并上传</label>
                     <input type="file" id="adm-gal-files" accept="image/*,video/*" multiple hidden />
                   </div>
                 </div>
                 <div class="small muted" id="adm-gal-status" style="margin-top:6px"></div>
               </div>
               <div id="adm-gal-items"></div>`
            : `<div class="empty">还没有影像专题</div>`
        }`;

      panel.querySelectorAll("[data-pick-sec]").forEach((b) => {
        b.onclick = () => loadAll(b.dataset.pickSec);
      });

      panel.querySelector("#adm-gal-new-sec")?.addEventListener("click", () => {
        openModal(
          `<h2>新建影像专题</h2>
           <div style="display:flex;flex-direction:column;gap:10px;margin-top:12px">
             <div class="field"><label for="gs-slug">标识（英文/数字）</label><input class="input" id="gs-slug" placeholder="例如：annual-2026" /></div>
             <div class="field"><label for="gs-title">专题名称</label><input class="input" id="gs-title" placeholder="例如：2026 年度大会" /></div>
             <div class="field"><label for="gs-icon">图标（可选 emoji）</label><input class="input" id="gs-icon" placeholder="📸" maxlength="8" /></div>
             <div class="field"><label for="gs-badge">角标文案</label><input class="input" id="gs-badge" placeholder="重点专题" maxlength="24" /></div>
             <div class="field"><label for="gs-desc">简介</label><input class="input" id="gs-desc" placeholder="一句话说明专题内容" /></div>
           </div>
           <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
             <button type="button" class="btn" id="gs-cancel">取消</button>
             <button type="button" class="btn btn--primary" id="gs-save">创建</button>
           </div>`,
          {
            onMount(view) {
              view.querySelector("#gs-cancel").onclick = closeModal;
              view.querySelector("#gs-save").onclick = async () => {
                const payload = {
                  slug: val(view, "#gs-slug"),
                  title: val(view, "#gs-title"),
                  icon: val(view, "#gs-icon"),
                  badge: val(view, "#gs-badge"),
                  description: val(view, "#gs-desc"),
                };
                if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(payload.slug)) {
                  return toast("标识需为小写字母/数字开头", "error");
                }
                if (!payload.title) return toast("请填写专题名称", "error");
                try {
                  await api.createGallerySection(payload);
                  closeModal();
                  toast("专题已创建");
                  await loadAll(payload.slug);
                } catch (err) {
                  toast(errText(err), "error");
                }
              };
            },
          },
        );
      });

      const fileInput = $("#adm-gal-files", panel);
      if (fileInput && sec) {
        fileInput.addEventListener("change", async () => {
          const picked = [...(fileInput.files || [])];
          fileInput.value = "";
          if (!picked.length) return;

          const status = $("#adm-gal-status", panel);
          const pickLabel = panel.querySelector('label[for="adm-gal-files"]');
          const pinVal = $("#adm-gal-pin", panel)?.value || "0";

          // Build small chunks: videos or files > 8 MB upload 1-by-1; images pack up to 5 files / ~15 MB per batch.
          const MAX_BATCH_FILES = 5;
          const MAX_BATCH_BYTES = 15 * 1024 * 1024;
          const isHeavy = (f) =>
            (f.type || "").startsWith("video/") ||
            /\.(mp4|webm|mov)$/i.test(f.name || "") ||
            (f.size || 0) > 8 * 1024 * 1024;

          const chunks = [];
          let cur = [];
          let curBytes = 0;
          for (const f of picked) {
            if (isHeavy(f)) {
              if (cur.length) {
                chunks.push(cur);
                cur = [];
                curBytes = 0;
              }
              chunks.push([f]);
              continue;
            }
            if (cur.length >= MAX_BATCH_FILES || (cur.length > 0 && curBytes + (f.size || 0) > MAX_BATCH_BYTES)) {
              chunks.push(cur);
              cur = [];
              curBytes = 0;
            }
            cur.push(f);
            curBytes += f.size || 0;
          }
          if (cur.length) chunks.push(cur);

          fileInput.disabled = true;
          if (pickLabel) pickLabel.style.pointerEvents = "none";

          let uploaded = 0;
          const failed = [];
          let heroAssigned = false;

          for (let ci = 0; ci < chunks.length; ci++) {
            const batch = chunks[ci];
            status.textContent = `正在分批上传 ${uploaded} / ${picked.length}（第 ${ci + 1} / ${chunks.length} 批）…`;
            const fd = new FormData();
            for (const f of batch) fd.append("files", f);
            const batchPin = pinVal === "2" ? (heroAssigned ? "1" : "2") : pinVal;
            fd.append("pinned", batchPin);
            try {
              const res = await api.uploadGalleryItems(sec.id, fd);
              uploaded += res.count || batch.length;
              if (pinVal === "2" && (res.count || 0) > 0) heroAssigned = true;
            } catch (err) {
              // If a multi-file batch failed, retry individually so one bad file does not block the rest.
              if (batch.length > 1) {
                for (const single of batch) {
                  const sfd = new FormData();
                  sfd.append("files", single);
                  sfd.append("pinned", pinVal === "2" ? (heroAssigned ? "1" : "2") : pinVal);
                  try {
                    const sres = await api.uploadGalleryItems(sec.id, sfd);
                    uploaded += sres.count || 1;
                    if (pinVal === "2" && (sres.count || 0) > 0) heroAssigned = true;
                  } catch (serr) {
                    failed.push(`${single.name}（${errText(serr)}）`);
                  }
                }
              } else {
                failed.push(`${batch[0].name}（${errText(err)}）`);
              }
            }
          }

          fileInput.disabled = false;
          if (pickLabel) pickLabel.style.pointerEvents = "";

          if (failed.length) {
            toast(`已上传 ${uploaded} / ${picked.length} 项（${failed.length} 项失败）`, "error");
            await loadAll(sec.slug);
            const nextStatus = $("#adm-gal-status", panel);
            if (nextStatus) {
              nextStatus.textContent = `部分文件上传失败：${failed.slice(0, 5).join("；")}${failed.length > 5 ? ` 等 ${failed.length} 项` : ""}`;
            }
          } else {
            toast(`已成功上传 ${uploaded} 项影像`);
            await loadAll(sec.slug);
          }
        });
      }

      if (sec) await renderSectionItems(sec);
    };

    await loadAll();
  },
  async overview(panel, ctx, goto) {
    try {
      const o = await api.adminOverview();
      const todo = [
        { label: "待审核留言", n: o.wall_pending, tab: "wall", hint: "访客与图片 / 音视频留言需要人工确认", perm: "content.moderate" },
        { label: "动态草稿", n: o.update_drafts, tab: "updates", hint: "草稿不会出现在前台", perm: "updates.manage" },
        { label: "通道未配置", n: o.channels_unconfigured, tab: "broadcast", hint: "未配置的通道投递时会被跳过", perm: "broadcast.manage" },
        { label: "投递异常", n: o.broadcast_issues, tab: "broadcast", hint: "failed / partial 的广播", perm: "broadcast.manage" },
        { label: "禁言 / 停用的成员", n: o.muted + o.banned, tab: "members", hint: "定期复核，避免误伤", perm: "members.view" },
      ].filter((t) => can(ctx.user, t.perm));
      panel.innerHTML = `
        <div class="admin-stats">
          ${[
            ["成员", o.members, `${o.superadmins} 超级管理员 · ${o.admins} 管理员 · ${o.moderators} 版主`],
            ["天上的云", o.wall_approved, `${o.wall_images} 照片 · ${o.wall_av} 音视频`],
            ["论坛", o.threads, `${o.replies} 条回复`],
            ["今日聊天", o.chat_today, `累计 ${o.chat_total} · ${o.located} 人在地图上`],
          ]
            .map(
              ([label, value, sub]) => `
            <div class="admin-stat">
              <div class="admin-stat__label">${esc(label)}</div>
              <div class="admin-stat__value">${esc(value)}</div>
              <div class="admin-stat__sub">${esc(sub)}</div>
            </div>`,
            )
            .join("")}
        </div>
        <div class="admin-two">
          <div class="admin-box">
            <h3>待办</h3>
            ${todo
              .map(
                (t) => `
              <div class="admin-todo" data-goto="${t.tab}">
                <div style="flex:1">
                  <div class="admin-todo__label">${esc(t.label)}</div>
                  <div class="small muted">${esc(t.hint)}</div>
                </div>
                <div class="admin-todo__n" data-zero="${t.n === 0}">${t.n}</div>
                <span class="muted">→</span>
              </div>`,
              )
              .join("")}
          </div>
          <div style="display:flex;flex-direction:column;gap:18px">
            <div class="admin-box"><h3>近 14 天新内容</h3>${activityChart(o.activity || [])}</div>
            ${
              can(ctx.user, "audit.view")
                ? `<div class="admin-box"><h3 style="display:flex;justify-content:space-between">最近操作 <a class="small muted" href="#" data-goto="audit">全部 →</a></h3>${auditRows(o.recent_audit || [])}</div>`
                : ""
            }
          </div>
        </div>`;
      panel.querySelectorAll("[data-goto]").forEach((row) => {
        row.addEventListener("click", (evt) => {
          evt.preventDefault();
          goto(row.dataset.goto);
        });
      });
    } catch (err) {
      panel.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
    }
  },

  // ── 留言审核 ──────────────────────────────────────────────────────────
  async wall(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>留言审核</h2>
        <div class="admin-toolbar__group">
          <div class="tabs" id="wall-filter">
            <button data-filter="pending" aria-selected="true">待审 <span data-c="pending"></span></button>
            <button data-filter="approved" aria-selected="false">已通过 <span data-c="approved"></span></button>
            <button data-filter="hidden" aria-selected="false">已隐藏 <span data-c="hidden"></span></button>
          </div>
          <select class="select select--sm" id="wall-kind" style="width:auto">
            <option value="">全部类型</option>
            ${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
          </select>
          <input class="input input--sm" id="wall-q" placeholder="搜索内容或作者" style="width:180px" />
        </div>
      </div>
      <div id="wall-rows">${skeleton(2)}</div>
      <div id="wall-batch"></div>`;

    const box = $("#wall-rows", panel);
    const batchBox = $("#wall-batch", panel);
    const filters = { status: "pending", kind: "", q: "" };
    const selected = new Set();
    let items = [];

    const paintBatch = () => {
      if (!selected.size) {
        batchBox.innerHTML = "";
        return;
      }
      batchBox.innerHTML = `
        <div class="batch-bar">
          <span class="small" style="flex:1">已选 ${selected.size} 条</span>
          ${filters.status !== "approved" ? '<button class="btn btn--sm" data-batch="approve">全部通过</button>' : ""}
          ${filters.status !== "hidden" ? '<button class="btn btn--sm" data-batch="hide">全部隐藏</button>' : ""}
          <button class="btn btn--sm btn--danger" data-batch="delete">删除</button>
          <button class="btn btn--sm btn--ghost" data-batch="clear">取消</button>
        </div>`;
    };

    const paint = () => {
      box.innerHTML = items.length
        ? `<table class="admin-table">
            <thead><tr><th><input type="checkbox" class="check" id="wall-all" aria-label="全选" /></th>
              <th>内容</th><th>作者</th><th>类型</th><th>时间</th><th class="right">操作</th></tr></thead>
            <tbody>
              ${items
                .map(
                  (p) => `
                <tr data-selected="${selected.has(p.id)}">
                  <td><input type="checkbox" class="check" data-pick="${p.id}" ${selected.has(p.id) ? "checked" : ""} aria-label="选择" /></td>
                  <td style="max-width:440px">
                    <div style="display:flex;gap:12px;align-items:center">
                      ${
                        p.kind === "image" && p.media_url
                          ? `<a href="${esc(p.media_url)}" target="_blank" rel="noopener"><img class="admin-thumb" src="${esc(p.media_url)}" alt="" loading="lazy" /></a>`
                          : p.media_url
                            ? `<a class="admin-thumb" href="${esc(p.media_url)}" target="_blank" rel="noopener" title="打开媒体">${p.kind === "video" ? "🎬" : "🎙"}</a>`
                            : ""
                      }
                      <div class="admin-table__text">${esc((p.text || "（无文字）").slice(0, 140))}</div>
                    </div>
                  </td>
                  <td class="small">${esc(p.user_name || p.guest_name || "访客")}${p.guest_name ? ' <span class="tag">访客</span>' : ""}</td>
                  <td><span class="tag">${KIND_LABEL[p.kind] || p.kind}</span></td>
                  <td class="small muted">${esc(fromNow(p.created_at))}</td>
                  <td class="right admin-actions">
                    ${p.status !== "approved" ? `<button class="btn btn--sm" data-set="${p.id}" data-action="approve">通过</button>` : ""}
                    ${p.status !== "hidden" ? `<button class="btn btn--sm" data-set="${p.id}" data-action="hide">隐藏</button>` : ""}
                    <button class="btn btn--sm btn--danger" data-set="${p.id}" data-action="delete">删除</button>
                  </td>
                </tr>`,
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="empty">${filters.status === "pending" && !filters.q && !filters.kind ? "没有待审留言，很好。☁️" : "这里还没有内容。"}</div>`;
      paintBatch();
    };

    const run = async (ids, action) => {
      if (action === "delete" && !confirm(`删除 ${ids.length} 条留言？媒体文件会一并删除。`)) return;
      try {
        const res = await api.wallBatch(ids, action);
        toast({ approve: "已通过，前台可见", hide: "已隐藏", delete: "已删除" }[action] + `（${res.affected} 条）`);
        ids.forEach((id) => selected.delete(id));
        refreshBadge();
        await reload();
      } catch (err) {
        toast(errText(err), "error");
      }
    };

    box.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-set]");
      if (btn) run([Number(btn.dataset.set)], btn.dataset.action);
    });
    box.addEventListener("change", (evt) => {
      if (evt.target.id === "wall-all") {
        items.forEach((p) => (evt.target.checked ? selected.add(p.id) : selected.delete(p.id)));
        paint();
        return;
      }
      const pick = evt.target.closest("[data-pick]");
      if (!pick) return;
      const id = Number(pick.dataset.pick);
      if (pick.checked) selected.add(id);
      else selected.delete(id);
      pick.closest("tr").dataset.selected = String(pick.checked);
      paintBatch();
    });
    batchBox.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-batch]");
      if (!btn) return;
      if (btn.dataset.batch === "clear") {
        selected.clear();
        paint();
      } else {
        run([...selected], btn.dataset.batch);
      }
    });

    const reload = async () => {
      try {
        const res = await api.adminWall(filters);
        items = res.items;
        panel.querySelectorAll("[data-c]").forEach((n) => {
          const c = res.counts[n.dataset.c] || 0;
          n.textContent = c ? String(c) : "";
        });
        paint();
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    $("#wall-filter", panel).addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-filter]");
      if (!btn) return;
      filters.status = btn.dataset.filter;
      selected.clear();
      $("#wall-filter", panel)
        .querySelectorAll("[data-filter]")
        .forEach((b) => b.setAttribute("aria-selected", String(b.dataset.filter === filters.status)));
      reload();
    });
    $("#wall-kind", panel).addEventListener("change", (evt) => {
      filters.kind = evt.target.value;
      reload();
    });
    let timer = null;
    $("#wall-q", panel).addEventListener("input", (evt) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        filters.q = evt.target.value.trim();
        reload();
      }, 250);
    });

    await reload();
  },

  // ── 论坛管理 ──────────────────────────────────────────────────────────
  async forum(panel, ctx) {
    const manageCats = can(ctx.user, "forum.manage");
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>论坛管理</h2>
        ${manageCats ? '<button class="btn btn--sm" id="new-cat">＋ 新建分类</button>' : ""}
      </div>
      <div id="cat-table">${skeleton(1)}</div>
      <div class="section-title" style="margin-top:28px"><h2>主题</h2></div>
      <div id="forum-table">${skeleton(2)}</div>`;

    let categories = [];

    const reloadCats = async () => {
      const box = $("#cat-table", panel);
      try {
        categories = (await api.categories()).items;
        box.innerHTML = `<table class="admin-table">
          <thead><tr><th>分类</th><th>标识</th><th>排序</th><th>主题 / 回复</th><th class="right">${manageCats ? "操作" : ""}</th></tr></thead>
          <tbody>${categories
            .map(
              (c) => `<tr>
                <td><div class="admin-table__title">${esc(c.name)}</div><div class="small muted">${esc(c.description || "")}</div></td>
                <td class="mono small">${esc(c.slug)}</td>
                <td class="mono small">${c.sort}</td>
                <td class="small">${c.thread_count} / ${c.reply_count}</td>
                <td class="right admin-actions">${
                  manageCats
                    ? `<button class="btn btn--sm" data-edit-cat="${c.id}">编辑</button>
                       <button class="btn btn--sm btn--danger" data-del-cat="${c.id}" ${c.thread_count ? 'title="分类下还有主题"' : ""}>删除</button>`
                    : ""
                }</td>
              </tr>`,
            )
            .join("")}</tbody></table>`;
        box.querySelectorAll("[data-edit-cat]").forEach((b) =>
          b.addEventListener("click", () =>
            openCategoryEditor(categories.find((c) => c.id === Number(b.dataset.editCat)), reloadCats),
          ),
        );
        box.querySelectorAll("[data-del-cat]").forEach((b) =>
          b.addEventListener("click", async () => {
            if (!confirm("删除这个分类？")) return;
            try {
              await api.deleteCategory(Number(b.dataset.delCat));
              toast("分类已删除");
              await reloadCats();
            } catch (err) {
              toast(errText(err), "error");
            }
          }),
        );
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    const reloadThreads = async () => {
      const box = $("#forum-table", panel);
      try {
        const { items } = await api.threads({ limit: 100 });
        box.innerHTML = items.length
          ? `<table class="admin-table">
              <thead><tr><th>主题</th><th>分类</th><th>回复</th><th>状态</th><th class="right">操作</th></tr></thead>
              <tbody>
                ${items
                  .map(
                    (t) => `
                  <tr>
                    <td><a class="admin-table__title" href="#/forum/t/${t.id}">${esc(t.title)}</a>
                      <div class="small muted">${esc(t.author_name || "匿名")} · ${esc(fromNow(t.created_at))}</div>
                    </td>
                    <td><select class="select select--sm" data-move="${t.id}">
                      ${categories.map((c) => `<option value="${c.id}" ${c.id === t.category_id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
                    </select></td>
                    <td class="mono">${t.reply_count}</td>
                    <td>
                      ${t.pinned ? '<span class="tag tag--bamboo">置顶</span>' : ""}
                      ${t.locked ? '<span class="tag tag--clay">已锁定</span>' : ""}
                    </td>
                    <td class="right admin-actions">
                      <button class="btn btn--sm" data-pin="${t.id}">${t.pinned ? "取消置顶" : "置顶"}</button>
                      <button class="btn btn--sm" data-lock="${t.id}">${t.locked ? "解锁" : "锁定"}</button>
                      <button class="btn btn--sm btn--danger" data-del="${t.id}">删除</button>
                    </td>
                  </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>`
          : '<div class="empty">还没有主题。</div>';

        const hit = async (fn, okMsg) => {
          try {
            await fn();
            toast(okMsg);
            await reloadThreads();
          } catch (err) {
            toast(errText(err), "error");
          }
        };
        box.querySelectorAll("[data-pin]").forEach((b) =>
          b.addEventListener("click", () => hit(() => api.pinThread(Number(b.dataset.pin)), "已更新置顶")),
        );
        box.querySelectorAll("[data-lock]").forEach((b) =>
          b.addEventListener("click", () => hit(() => api.lockThread(Number(b.dataset.lock)), "已更新锁定")),
        );
        box.querySelectorAll("[data-move]").forEach((s) =>
          s.addEventListener("change", () =>
            hit(() => api.moveThread(Number(s.dataset.move), Number(s.value)), "已移动到新分类"),
          ),
        );
        box.querySelectorAll("[data-del]").forEach((b) =>
          b.addEventListener("click", () => {
            if (!confirm("删除主题会连同全部回复一起删除，确定？")) return;
            hit(() => api.deleteThread(Number(b.dataset.del)), "已删除");
          }),
        );
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    $("#new-cat", panel)?.addEventListener("click", () => openCategoryEditor(null, reloadCats));
    await reloadCats();
    await reloadThreads();
  },

  // ── 聊天记录 ──────────────────────────────────────────────────────────
  async chat(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>聊天记录</h2>
        <input class="input input--sm" id="chat-q" placeholder="搜索消息或发言人" style="width:220px" />
      </div>
      <p class="small muted" style="margin:-8px 0 14px">删除后会从所有在线的网页与地图上同时消失；终端里已经打印出的行无法撤回。</p>
      <div id="chat-table">${skeleton(2)}</div>`;
    const box = $("#chat-table", panel);
    let q = "";
    const reload = async () => {
      try {
        const { items } = await api.adminChat({ q, limit: 200 });
        box.innerHTML = items.length
          ? `<table class="admin-table">
              <thead><tr><th>时间</th><th>发言人</th><th>内容</th><th>来源</th><th class="right">操作</th></tr></thead>
              <tbody>${items
                .map(
                  (m) => `<tr>
                    <td class="small muted" style="white-space:nowrap">${esc(fromNow(m.created_at))}</td>
                    <td class="small" style="font-weight:600">${esc(m.display_name)}</td>
                    <td class="admin-table__text" style="max-width:460px">${esc(m.body)}</td>
                    <td><span class="tag ${m.source === "ssh" ? "tag--bamboo" : ""}">${esc(m.source)}</span></td>
                    <td class="right admin-actions"><button class="btn btn--sm btn--danger" data-del="${m.id}">删除</button></td>
                  </tr>`,
                )
                .join("")}</tbody></table>`
          : '<div class="empty">没有消息。</div>';
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };
    box.addEventListener("click", async (evt) => {
      const btn = evt.target.closest("[data-del]");
      if (!btn || !confirm("删除这条消息？")) return;
      try {
        await api.deleteChat(Number(btn.dataset.del));
        toast("已删除");
        await reload();
      } catch (err) {
        toast(errText(err), "error");
      }
    });
    let timer = null;
    $("#chat-q", panel).addEventListener("input", (evt) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        q = evt.target.value.trim();
        reload();
      }, 250);
    });
    await reload();
  },

  // ── 产品动态 ──────────────────────────────────────────────────────────
  async updates(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>产品动态</h2>
        <button class="btn btn--primary btn--sm" id="new-update">＋ 新建动态</button>
      </div>
      <div id="updates-table">${skeleton(2)}</div>`;

    const reload = async () => {
      const box = $("#updates-table", panel);
      try {
        const { items } = await api.updates({ limit: 100, include_drafts: true });
        box.innerHTML = items.length
          ? `<table class="admin-table">
              <thead><tr><th>标题</th><th>版本</th><th>状态</th><th>更新时间</th><th class="right">操作</th></tr></thead>
              <tbody>
                ${items
                  .map(
                    (u) => `
                  <tr>
                    <td>
                      <div class="admin-table__title">${esc(u.title)}</div>
                      <div class="small muted">${esc(u.slug)}</div>
                    </td>
                    <td class="mono">${esc(u.version || "—")}</td>
                    <td><span class="tag ${u.status === "published" ? "tag--bamboo" : ""}">${STATUS_LABEL[u.status] || u.status}</span></td>
                    <td class="small muted">${esc(fromNow(u.updated_at || u.created_at))}</td>
                    <td class="right admin-actions">
                      <button class="btn btn--sm" data-edit="${u.id}">编辑</button>
                      <button class="btn btn--sm" data-toggle="${u.id}">${u.status === "published" ? "下架" : "发布"}</button>
                      <button class="btn btn--sm btn--danger" data-del="${u.id}">删除</button>
                    </td>
                  </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>`
          : '<div class="empty">还没有动态。点右上角「新建动态」发布第一篇。</div>';

        box.querySelectorAll("[data-edit]").forEach((btn) => {
          const item = items.find((i) => i.id === Number(btn.dataset.edit));
          btn.addEventListener("click", () => openUpdateEditor(item, reload));
        });
        box.querySelectorAll("[data-toggle]").forEach((btn) => {
          const item = items.find((i) => i.id === Number(btn.dataset.toggle));
          btn.addEventListener("click", async () => {
            try {
              await api.patchUpdate(item.id, {
                title: item.title,
                summary: item.summary,
                body: item.body,
                version: item.version,
                tags: item.tags || [],
                status: item.status === "published" ? "draft" : "published",
              });
              toast(item.status === "published" ? "已转为草稿" : "已发布");
              reload();
            } catch (err) {
              toast(errText(err), "error");
            }
          });
        });
        box.querySelectorAll("[data-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!confirm("删除后无法恢复，确定删除这篇动态？")) return;
            try {
              await api.deleteUpdate(Number(btn.dataset.del));
              toast("已删除");
              reload();
            } catch (err) {
              toast(errText(err), "error");
            }
          });
        });
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    $("#new-update", panel).addEventListener("click", () => openUpdateEditor(null, reload));
    await reload();
  },

  // ── 广播与通道 ────────────────────────────────────────────────────────
  async broadcast(panel, ctx) {
    const config = can(ctx.user, "channels.manage");
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>广播与通道</h2>
        ${config ? '<button class="btn btn--sm" id="new-channel">＋ 新增通道</button>' : '<span class="tag" title="通道配置含密钥，由超级管理员维护">配置只读 · 超级管理员维护</span>'}
      </div>
      <div id="channels">${skeleton(2)}</div>
      <div class="section-title" style="margin-top:28px"><h2>投递记录</h2></div>
      <div id="bc-history">${skeleton(2)}</div>`;

    const reloadChannels = async () => {
      const box = $("#channels", panel);
      try {
        const { items } = await api.channels();
        box.innerHTML = `<table class="admin-table">
          <thead><tr><th>通道</th><th>类型</th><th>状态</th><th>配置</th><th class="right">操作</th></tr></thead>
          <tbody>
            ${items
              .map(
                (c) => `
              <tr>
                <td><div class="admin-table__title">${esc(c.name)}</div>
                    <div class="small muted mono">${esc(c.key)}</div></td>
                <td class="small">${esc(c.kind)}</td>
                <td>
                  ${c.enabled ? '<span class="tag tag--bamboo">启用</span>' : '<span class="tag">停用</span>'}
                  ${c.kind !== "inapp" && !c.configured ? '<span class="tag tag--clay">未配置</span>' : ""}
                </td>
                <td class="small muted mono" style="max-width:260px;overflow:hidden;text-overflow:ellipsis">
                  ${config ? esc(JSON.stringify(c.config || {})) : "（已隐藏）"}
                </td>
                <td class="right admin-actions">
                  ${
                    c.key === "inapp"
                      ? '<span class="small muted">内建通道</span>'
                      : `${config ? `<button class="btn btn--sm" data-cfg="${esc(c.key)}">配置</button>` : ""}
                         <button class="btn btn--sm" data-test="${esc(c.key)}">测试</button>
                         ${config ? `<button class="btn btn--sm btn--danger" data-del="${esc(c.key)}">删除</button>` : ""}`
                  }
                </td>
              </tr>`,
              )
              .join("")}
          </tbody></table>`;

        box.querySelectorAll("[data-cfg]").forEach((btn) => {
          const channel = items.find((c) => c.key === btn.dataset.cfg);
          btn.addEventListener("click", () => openChannelEditor(channel, reloadChannels));
        });
        box.querySelectorAll("[data-test]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            toast("正在测试…");
            try {
              const res = await api.testChannel(btn.dataset.test);
              toast(
                res.status === "sent" ? `测试成功：${res.detail || "已送达"}` : `未发送：${res.detail || res.status}`,
                res.status === "sent" ? "info" : "error",
              );
            } catch (err) {
              toast(errText(err), "error");
            }
          });
        });
        box.querySelectorAll("[data-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!confirm(`删除通道 ${btn.dataset.del}？订阅记录会一并清除。`)) return;
            try {
              await api.deleteChannel(btn.dataset.del);
              toast("已删除");
              await reloadChannels();
            } catch (err) {
              toast(errText(err), "error");
            }
          });
        });
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    const reloadHistory = async () => {
      const box = $("#bc-history", panel);
      try {
        const { items } = await api.broadcasts({ limit: 20 });
        box.innerHTML = items.length
          ? `<table class="admin-table">
              <thead><tr><th>标题</th><th>级别</th><th>通道</th><th>状态</th><th>时间</th></tr></thead>
              <tbody>${items
                .map(
                  (b) => `<tr>
                    <td class="admin-table__title">${esc(b.title)}</td>
                    <td class="small">${esc({ info: "通知", important: "重要", urgent: "紧急" }[b.level] || b.level)}</td>
                    <td class="small">${(b.channels || []).map((c) => `<span class="tag">${esc(c)}</span>`).join("")}</td>
                    <td><span class="tag ${b.status === "failed" ? "tag--clay" : b.status === "sent" ? "tag--bamboo" : ""}">${STATUS_LABEL[b.status] || b.status}</span></td>
                    <td class="small muted">${esc(fromNow(b.sent_at || b.created_at))}</td>
                  </tr>`,
                )
                .join("")}</tbody></table>`
          : '<div class="empty">还没有广播记录。</div>';
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    $("#new-channel", panel)?.addEventListener("click", () => openChannelEditor(null, reloadChannels));
    await Promise.all([reloadChannels(), reloadHistory()]);
  },

  // ── 成员与权限 ────────────────────────────────────────────────────────
  async members(panel, ctx) {
    const manage = can(ctx.user, "members.manage");
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>成员与权限</h2>
        <div class="admin-toolbar__group">
          <input class="input input--sm" id="m-q" placeholder="搜索用户名 / 显示名 / 邮箱" style="width:210px" />
          <select class="select select--sm" id="m-role" style="width:auto">
            <option value="">全部角色</option>
            ${Object.entries(ROLE_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
          </select>
          <select class="select select--sm" id="m-status" style="width:auto">
            <option value="">全部状态</option>
            ${Object.entries(ACCOUNT_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
          </select>
          ${manage ? '<button class="btn btn--primary btn--sm" id="m-new">＋ 新建成员</button>' : ""}
        </div>
      </div>
      <div id="members-table">${skeleton(2)}</div>`;
    const box = $("#members-table", panel);
    const filters = { q: "", role: "", status: "" };
    let items = [];
    let assignable = [];

    const reload = async () => {
      try {
        ({ items, assignable = [] } = await api.adminMembers(filters));
        box.innerHTML = items.length
          ? `<table class="admin-table">
          <thead><tr><th>成员</th><th>角色</th><th>状态</th><th>位置 / 登录地址</th><th>贡献</th><th>最近活跃</th><th class="right">${manage ? "操作" : ""}</th></tr></thead>
          <tbody>
            ${items
              .map((m) => {
                const self = m.id === ctx.user.id;
                const lock = !manage || self || !m.manageable;
                // 只列出可授予的角色；当前角色即使不可授予也要显示出来
                const roleOpts = Object.keys(ROLE_LABEL).filter((k) => k === m.role || assignable.includes(k));
                return `
            <tr>
              <td><div style="display:flex;gap:10px;align-items:center">${avatar(m.display_name, m.avatar_hue, 30, m.avatar_url)}
                  <div><div class="admin-table__title" style="white-space:nowrap">${esc(m.display_name)}${self ? ' <span class="tag tag--sky">我</span>' : ""}</div>
                  <div class="small muted mono">@${esc(m.username)}${m.email ? ` · ${esc(m.email)}` : ""}</div></div></div></td>
              <td>${
                lock
                  ? `${roleTag(m.role)}${manage && !self ? '<div class="small muted" style="margin-top:3px">🔒 需更高权限</div>' : ""}`
                  : `<select class="select select--sm" data-role="${m.id}">
                ${roleOpts.map((k) => `<option value="${k}" ${m.role === k ? "selected" : ""}>${ROLE_LABEL[k]}</option>`).join("")}
              </select>`
              }</td>
              <td><select class="select select--sm" data-status="${m.id}" ${lock ? "disabled" : ""}>
                ${Object.entries(ACCOUNT_LABEL).map(([k, v]) => `<option value="${k}" ${m.status === k ? "selected" : ""}>${v}</option>`).join("")}
              </select></td>
              <td class="small">${m.geo_city ? `📍 ${esc(m.geo_city)}${m.geo_source === "manual" ? ' <span class="tag">手工</span>' : ""}` : '<span class="muted">未定位</span>'}
                <div class="small muted mono">${esc(m.last_ip || "—")}</div></td>
              <td class="small muted" style="white-space:nowrap">☁ ${m.wall_count} · ✎ ${m.forum_count} · ✉ ${m.chat_count}</td>
              <td class="small muted">${m.last_seen_at ? esc(fromNow(m.last_seen_at)) : "—"}</td>
              <td class="right admin-actions">${
                manage && (self || m.manageable)
                  ? `<button class="btn btn--sm" data-geo="${m.id}">位置</button>
                     <button class="btn btn--sm" data-reset="${m.id}">重置口令</button>
                     ${self ? "" : `<button class="btn btn--sm btn--danger" data-del="${m.id}">移除</button>`}`
                  : ""
              }</td>
            </tr>`;
              })
              .join("")}
          </tbody></table>`
          : '<div class="empty">没有符合条件的成员。</div>';
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    const patch = async (id, payload, okMsg, select) => {
      try {
        await api.patchMember(id, payload);
        toast(okMsg);
      } catch (err) {
        toast(errText(err), "error");
      }
      if (select) await reload();
    };

    box.addEventListener("change", (evt) => {
      const role = evt.target.closest("[data-role]");
      if (role) return patch(Number(role.dataset.role), { role: role.value }, `角色已改为${ROLE_LABEL[role.value]}`, role);
      const status = evt.target.closest("[data-status]");
      if (status) {
        const next = status.value;
        if (next === "banned" && !confirm("停用后该成员会被立即登出，且不能再登录（网页与 SSH）。确定？")) {
          reload();
          return;
        }
        patch(Number(status.dataset.status), { status: next }, `状态已改为${ACCOUNT_LABEL[next]}`, status);
      }
    });
    box.addEventListener("click", async (evt) => {
      const reset = evt.target.closest("[data-reset]");
      const del = evt.target.closest("[data-del]");
      const geoBtn = evt.target.closest("[data-geo]");
      if (reset) {
        if (!confirm("生成一个临时口令？该成员所有设备会被登出。")) return;
        try {
          const res = await api.resetPassword(Number(reset.dataset.reset));
          openModal(`<h2>临时口令</h2>
            <p class="modal__sub">只显示这一次。请通过可信渠道转交，并提醒对方登录后立即修改。</p>
            <div class="code-block" style="font-size:16px;text-align:center;letter-spacing:.06em">${esc(res.password)}</div>`);
        } catch (err) {
          toast(errText(err), "error");
        }
      } else if (del) {
        if (!confirm("移除该成员？其发布的主题与留言会保留。")) return;
        try {
          await api.deleteMember(Number(del.dataset.del));
          toast("已移除");
          await reload();
        } catch (err) {
          toast(errText(err), "error");
        }
      } else if (geoBtn) {
        openGeoEditor(items.find((m) => m.id === Number(geoBtn.dataset.geo)), reload);
      }
    });

    let timer = null;
    $("#m-q", panel).addEventListener("input", (evt) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        filters.q = evt.target.value.trim();
        reload();
      }, 250);
    });
    $("#m-role", panel).addEventListener("change", (evt) => { filters.role = evt.target.value; reload(); });
    $("#m-status", panel).addEventListener("change", (evt) => { filters.status = evt.target.value; reload(); });
    $("#m-new", panel)?.addEventListener("click", () => openMemberCreator(reload, assignable));
    await reload();
  },

  // ── 站点设置 ──────────────────────────────────────────────────────────
  async settings(panel, ctx) {
    const editable = can(ctx.user, "settings.manage");
    panel.innerHTML = `
      <div class="admin-toolbar"><h2>站点设置</h2>${editable ? "" : '<span class="tag">只读</span>'}</div>
      <div id="settings-list">${skeleton(2)}</div>
      <div class="section-title" style="margin-top:30px"><h2>角色与权限</h2><span>由服务端定义，这里只做展示</span></div>
      <div id="perm-matrix">${skeleton(1)}</div>`;
    const list = $("#settings-list", panel);

    const paint = (items) => {
      list.innerHTML = items
        .map(
          (s) => `
        <div class="setting-row">
          <div class="setting-row__info">
            <div class="setting-row__label">${esc(s.label)} ${s.overridden ? '<span class="tag tag--sky">已在管理台修改</span>' : '<span class="tag">环境变量默认</span>'}</div>
            <div class="small muted">${esc(s.hint)}</div>
          </div>
          <button class="switch" role="switch" aria-checked="${s.value}" data-setting="${esc(s.key)}" ${editable ? "" : "disabled"}
                  aria-label="${esc(s.label)}"></button>
        </div>`,
        )
        .join("");
    };
    try {
      paint((await api.adminSettings()).items);
    } catch (err) {
      list.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
    }
    list.addEventListener("click", async (evt) => {
      const sw = evt.target.closest("[data-setting]");
      if (!sw || sw.disabled) return;
      const next = sw.getAttribute("aria-checked") !== "true";
      try {
        const res = await api.saveSettings({ [sw.dataset.setting]: next });
        paint(res.items);
        toast("设置已保存，立即生效");
      } catch (err) {
        toast(errText(err), "error");
      }
    });

    try {
      const { roles, permissions } = await api.adminRoles();
      $("#perm-matrix", panel).innerHTML = `<table class="admin-table perm-matrix">
        <thead><tr><th>权限</th>${roles.map((r) => `<th>${esc(r.label)}</th>`).join("")}</tr></thead>
        <tbody>${Object.entries(permissions)
          .map(
            ([key, label]) => `<tr><td><div class="admin-table__title">${esc(label)}</div><div class="small muted mono">${esc(key)}</div></td>
              ${roles.map((r) => (r.permissions.includes(key) ? '<td class="perm-yes">✓</td>' : '<td class="perm-no">—</td>')).join("")}</tr>`,
          )
          .join("")}</tbody></table>`;
    } catch (err) {
      $("#perm-matrix", panel).innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
    }
  },

  // ── 页面内容 ──────────────────────────────────────────────────────────
  async content(panel, ctx) {
    const editable = can(ctx.user, "content.edit");
    panel.innerHTML = `
      <div class="admin-toolbar"><h2>页面内容</h2>${editable ? "" : '<span class="tag">只读</span>'}</div>
      <div id="content-body">${skeleton(3)}</div>`;
    const body = $("#content-body", panel);

    let pages;
    try {
      pages = (await api.adminContent()).pages;
    } catch (err) {
      body.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      return;
    }

    const clone = (v) => JSON.parse(JSON.stringify(v));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const requested = new URLSearchParams(location.hash.split("?")[1] || "").get("page");
    let current = pages.some((p) => p.key === requested) ? requested : pages[0].key;
    let fields = [];
    let draft = {};

    const load = (key) => {
      current = key;
      fields = pages.find((p) => p.key === key).fields;
      draft = Object.fromEntries(fields.map((f) => [f.key, clone(f.value)]));
      paint();
    };
    const dirtyKeys = () => fields.filter((f) => !same(draft[f.key], f.value)).map((f) => f.key);
    const fieldTag = (f) =>
      !same(draft[f.key], f.value)
        ? '<span class="tag tag--bamboo">未保存</span>'
        : f.overridden
          ? '<span class="tag tag--sky">已修改</span>'
          : "";

    const mediaThumb = (value, kind) => {
      const src = /^(\/media\/|https:\/\/)/.test(value || "") ? value : "";
      if (!src) return `<span class="small muted">无${kind === "video" ? "视频" : "图片"}</span>`;
      return kind === "video"
        ? `<video src="${esc(src)}" muted preload="metadata" playsinline></video>`
        : `<img src="${esc(src)}" alt="" />`;
    };

    const mediaInput = (value, attrs, kind) => {
      const src = /^(\/media\/|https:\/\/)/.test(value || "") ? value : "";
      const noun = kind === "video" ? "视频" : "图片";
      return `
        <div class="content-image" data-kind="${kind}">
          <div class="content-image__thumb">${mediaThumb(src, kind)}</div>
          <div class="content-image__controls">
            <input class="input input--sm" ${attrs} value="${esc(value)}" placeholder="/media/… 或 https://…" ${editable ? "" : "disabled"} />
            ${
              editable
                ? `<div style="display:flex;gap:6px">
                     <button class="btn btn--sm" type="button" data-upload="${kind}">上传${noun}</button>
                     ${value ? '<button class="btn btn--sm btn--ghost" type="button" data-clear-image>移除</button>' : ""}
                   </div>`
                : ""
            }
          </div>
        </div>`;
    };

    /** 多图：最多 max 张，每张单独上传或粘贴地址；空位在保存时自动丢弃。 */
    const imagesInput = (f, value, attrs, ctx) => {
      const max = f.max_items || 6;
      const items = Array.isArray(value) ? value : [];
      const dis = editable ? "" : "disabled";
      const ctxAttrs = ctx
        ? `data-key="${esc(ctx.key)}" data-index="${ctx.index ?? 0}" data-sub="${esc(ctx.sub)}"`
        : "";
      return `
        <div class="content-images" data-kind="images">
          ${items
            .map(
              (src, j) => `
            <div class="content-image" data-kind="image">
              <div class="content-image__thumb">${mediaThumb(src, "image")}</div>
              <div class="content-image__controls">
                <span class="small muted">第 ${j + 1} 张</span>
                <input class="input input--sm" ${attrs} data-slot="${j}" value="${esc(src)}" placeholder="/media/… 或 https://…" ${dis} />
                ${editable
                  ? `<div style="display:flex;gap:6px">
                       <button class="btn btn--sm" type="button" data-upload="image">上传图片</button>
                       <button class="btn btn--sm btn--ghost" type="button" data-clear-image>移除</button>
                     </div>`
                  : ""}
              </div>
            </div>`,
            )
            .join("")}
          <div class="content-images__foot">
            ${editable && items.length < max
              ? `<button class="btn btn--sm" type="button" data-add-image ${ctxAttrs}>＋ 添加图片</button>`
              : ""}
            <span class="small muted">${items.length} / ${max} 张</span>
          </div>
        </div>`;
    };

    const scalarInput = (f, value, attrs, ctx = null) => {
      const dis = editable ? "" : "disabled";
      if (f.kind === "para") {
        const rows = Math.min(8, Math.max(2, String(value).split("\n").length + 1));
        return `<textarea class="textarea" rows="${rows}" ${attrs} ${dis}>${esc(value)}</textarea>`;
      }
      if (f.kind === "images") return imagesInput(f, value, attrs, ctx);
      if (f.kind === "image" || f.kind === "video") return mediaInput(value, attrs, f.kind);
      if (f.kind === "select") {
        const names = { primary: "主按钮", default: "普通", ghost: "文字按钮", normal: "普通", milestone: "里程碑" };
        return `<select class="select select--sm" ${attrs} ${dis}>${f.options
          .map((o) => `<option value="${esc(o)}" ${o === value ? "selected" : ""}>${esc(names[o] || o)}</option>`)
          .join("")}</select>`;
      }
      const ph = f.kind === "link" ? 'placeholder="#/wall、/feed.xml 或 https://…"' : "";
      return `<input class="input" ${attrs} value="${esc(value)}" ${ph} ${dis} />`;
    };

    const listEditor = (f) => {
      const items = draft[f.key] || [];
      return `
        <div class="content-list">
          ${items
            .map(
              (item, i) => `
            <div class="content-list__item">
              <div class="content-list__head">
                <span class="small muted">第 ${i + 1} 条${
                  [item.year, item.title || item.label].filter(Boolean).length
                    ? ` · ${esc([item.year, item.title || item.label].filter(Boolean).join(" · "))}`
                    : ""
                }</span>
                ${
                  editable
                    ? `<span class="content-list__ops">
                         <button class="btn btn--sm btn--ghost" type="button" data-move="-1" data-key="${esc(f.key)}" data-index="${i}" ${i === 0 ? "disabled" : ""} aria-label="上移">↑</button>
                         <button class="btn btn--sm btn--ghost" type="button" data-move="1" data-key="${esc(f.key)}" data-index="${i}" ${i === items.length - 1 ? "disabled" : ""} aria-label="下移">↓</button>
                         <button class="btn btn--sm btn--ghost" type="button" data-remove data-key="${esc(f.key)}" data-index="${i}" aria-label="删除">✕</button>
                       </span>`
                    : ""
                }
              </div>
              <div class="content-list__fields">
                ${f.item
                  .map(
                    (sub) => `
                  <label class="field ${["para", "image", "images", "video"].includes(sub.kind) ? "content-list__wide" : ""}">
                    <span class="small muted">${esc(sub.label)}</span>
                    ${scalarInput(sub, item[sub.key] ?? "", `data-key="${esc(f.key)}" data-index="${i}" data-sub="${esc(sub.key)}"`, { key: f.key, index: i, sub: sub.key })}
                  </label>`,
                  )
                  .join("")}
              </div>
            </div>`,
            )
            .join("")}
          ${
            editable
              ? `<button class="btn btn--sm" type="button" data-add="${esc(f.key)}" ${items.length >= (f.max_items || 24) ? "disabled" : ""}>＋ 添加一条</button>
                 <span class="small muted">${items.length} / ${f.max_items || 24}</span>`
              : ""
          }
        </div>`;
    };

    const fieldRow = (f) => `
        <div class="content-field" data-field="${esc(f.key)}">
          <div class="content-field__label">
            <span>${esc(f.label)} ${fieldTag(f)}</span>
            ${editable && !same(draft[f.key], f.default) ? `<button class="btn btn--sm btn--ghost" type="button" data-reset="${esc(f.key)}">恢复默认</button>` : ""}
          </div>
          ${f.hint ? `<div class="small muted">${esc(f.hint)}</div>` : ""}
          ${f.kind === "list" ? listEditor(f) : scalarInput(f, draft[f.key] ?? "", `data-key="${esc(f.key)}"`)}
        </div>`;

    const PREVIEW = { site: "#/", home: "#/", wall: "#/wall", forum: "#/forum", chat: "#/chat", broadcast: "#/broadcast", about: "#/about" };

    function paint() {
      body.innerHTML = `
        <div class="content-pages">
          <div class="segmented" role="group" aria-label="页面">
            ${pages.map((p) => `<button type="button" data-page="${esc(p.key)}" aria-pressed="${p.key === current}">${esc(p.label)}</button>`).join("")}
          </div>
          <a class="btn btn--sm btn--ghost" href="${PREVIEW[current] || "#/"}" target="_blank" rel="noopener">查看页面 ↗</a>
        </div>
        <p class="small muted" style="margin:10px 0 16px">
          修改后点「保存」立即生效，已打开的页面会自动刷新。标题与说明里可以用 <code class="mono">*强调*</code>、<code class="mono">\`代码\`</code>，直接换行即换行。
        </p>
        <div class="content-form">${fields.map(fieldRow).join("")}</div>
        ${
          editable
            ? `<div class="content-savebar">
                 <span class="small muted" id="content-dirty"></span>
                 <button class="btn btn--sm btn--ghost" type="button" id="content-discard">放弃修改</button>
                 <button class="btn btn--primary btn--sm" type="button" id="content-save">保存</button>
               </div>`
            : ""
        }
        <input type="file" id="content-file" hidden />`;
      paintDirty();
    }

    function paintDirty() {
      const n = dirtyKeys().length;
      const label = $("#content-dirty", body);
      if (label) label.textContent = n ? `${n} 项未保存` : "没有未保存的修改";
      const save = $("#content-save", body);
      if (save) save.disabled = n === 0;
      const discard = $("#content-discard", body);
      if (discard) discard.disabled = n === 0;
    }

    /** 只重绘一个字段（输入时不整页重绘，否则光标会丢） */
    function repaintField(key) {
      const f = fields.find((x) => x.key === key);
      const node = body.querySelector(`[data-field="${CSS.escape(key)}"]`);
      if (f && node) node.outerHTML = fieldRow(f);
      paintDirty();
    }

    function setValue(el, value) {
      const { key, index, sub, slot } = el.dataset;
      if (sub !== undefined && slot !== undefined) {
        const item = draft[key][Number(index)];
        if (!Array.isArray(item[sub])) item[sub] = [];
        item[sub][Number(slot)] = value;
      } else if (sub !== undefined) draft[key][Number(index)][sub] = value;
      else if (slot !== undefined) draft[key][Number(slot)] = value;
      else draft[key] = value;
    }

    // 输入：直接改草稿，只刷新"未保存"标记，不重绘输入框
    body.addEventListener("input", (evt) => {
      const el = evt.target.closest("[data-key]");
      if (!el || el.tagName === "BUTTON") return;
      setValue(el, el.value);
      const f = fields.find((x) => x.key === el.dataset.key);
      const tagHost = el.closest("[data-field]")?.querySelector(".content-field__label > span");
      if (tagHost && f) tagHost.innerHTML = `${esc(f.label)} ${fieldTag(f)}`;
      paintDirty();
    });

    let uploadTarget = null;
    let uploadKind = "image";
    const UPLOAD_ACCEPT = {
      image: "image/jpeg,image/png,image/webp,image/gif",
      video: "video/mp4,video/webm,video/quicktime",
    };
    body.addEventListener("change", async (evt) => {
      // 图片 / 视频地址手动改完后只刷新缩略图。不能重绘整个字段：change 在失焦时触发，
      // 此时用户往往刚点进下一个输入框，整段重绘会把那个框换掉，刚敲的字就丢了
      const el = evt.target.closest("[data-key]");
      const box = el?.closest(".content-image");
      if (box) {
        box.querySelector(".content-image__thumb").innerHTML = mediaThumb(el.value.trim(), box.dataset.kind);
        return;
      }
      if (evt.target.id !== "content-file") return;
      const file = evt.target.files?.[0];
      evt.target.value = "";
      const target = uploadTarget;
      uploadTarget = null;
      if (!file || !target) return;
      const form = new FormData();
      form.append("file", file);
      const want = uploadKind;
      const noun = want === "video" ? "视频" : "图片";
      if (!file.type.startsWith(`${want}/`)) {
        toast(`这里需要${noun}文件`, "error");
        return;
      }
      toast(`${noun}上传中…`);
      try {
        const { url } = await api.uploadContentMedia(form);
        setValue(target, url);
        repaintField(target.dataset.key);
        toast(`${noun}已上传，记得点「保存」`);
      } catch (err) {
        toast(errText(err), "error");
      }
    });

    body.addEventListener("click", async (evt) => {
      const btn = evt.target.closest("button");
      if (!btn || btn.disabled) return;

      if (btn.dataset.page) {
        if (btn.dataset.page === current) return;
        if (dirtyKeys().length && !window.confirm("当前页面有未保存的修改，确定离开？")) return;
        history.replaceState(history.state, "", `#/admin?tab=content&page=${btn.dataset.page}`);
        load(btn.dataset.page);
      } else if (btn.dataset.reset) {
        const f = fields.find((x) => x.key === btn.dataset.reset);
        draft[f.key] = clone(f.default);
        repaintField(f.key);
      } else if (btn.dataset.add) {
        const f = fields.find((x) => x.key === btn.dataset.add);
        draft[f.key] = [...(draft[f.key] || []), Object.fromEntries(f.item.map((s) => [s.key, s.default ?? ""]))];
        repaintField(f.key);
      } else if (btn.dataset.move) {
        const arr = draft[btn.dataset.key];
        const i = Number(btn.dataset.index);
        const j = i + Number(btn.dataset.move);
        [arr[i], arr[j]] = [arr[j], arr[i]];
        repaintField(btn.dataset.key);
      } else if (btn.hasAttribute("data-remove")) {
        draft[btn.dataset.key].splice(Number(btn.dataset.index), 1);
        repaintField(btn.dataset.key);
      } else if (btn.hasAttribute("data-add-image")) {
        const { key, index, sub } = btn.dataset;
        const item = draft[key][Number(index)];
        const arr = Array.isArray(item[sub]) ? item[sub] : (item[sub] = []);
        if (arr.length >= 6) return;
        arr.push("");
        repaintField(key);
        const next = body.querySelector(
          `[data-key="${CSS.escape(key)}"][data-index="${index}"][data-slot="${arr.length - 1}"]`,
        );
        if (next) next.focus();
      } else if (btn.hasAttribute("data-clear-image")) {
        const input = btn.closest(".content-image").querySelector("[data-key]");
        if (input.dataset.slot !== undefined) {
          const { key, index, sub, slot } = input.dataset;
          draft[key][Number(index)][sub].splice(Number(slot), 1);
          repaintField(key);
        } else {
          setValue(input, "");
          repaintField(input.dataset.key);
        }
      } else if (btn.hasAttribute("data-upload")) {
        uploadTarget = btn.closest(".content-image").querySelector("[data-key]");
        uploadKind = btn.dataset.upload || "image";
        const picker = $("#content-file", body);
        picker.accept = UPLOAD_ACCEPT[uploadKind];
        picker.click();
      } else if (btn.id === "content-discard") {
        load(current);
      } else if (btn.id === "content-save") {
        // 与默认值相同就发 null：服务端删掉覆盖，以后默认文案更新时会跟着变
        const values = Object.fromEntries(
          dirtyKeys().map((k) => {
            const f = fields.find((x) => x.key === k);
            return [k, same(draft[k], f.default) ? null : draft[k]];
          }),
        );
        btn.disabled = true;
        try {
          const res = await api.saveContent(values);
          pages = res.pages;
          load(current);
          toast(res.changed.length ? `已保存 ${res.changed.length} 项，立即生效` : "没有需要保存的修改");
        } catch (err) {
          toast(errText(err), "error");
          paintDirty();
        }
      }
    });

    load(current);
  },

  // ── 操作日志 ──────────────────────────────────────────────────────────
  async audit(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>操作日志</h2>
        <select class="select select--sm" id="audit-filter" style="width:auto">
          <option value="">全部操作</option>
          <option value="wall.">留言审核</option>
          <option value="forum.">论坛</option>
          <option value="chat.">聊天</option>
          <option value="member.">成员</option>
          <option value="update.">产品动态</option>
          <option value="settings.">设置</option>
          <option value="content.">页面内容</option>
        </select>
      </div>
      <div id="audit-table">${skeleton(2)}</div>`;
    const box = $("#audit-table", panel);
    const reload = async (action = "") => {
      try {
        const { items } = await api.audit({ action, limit: 300 });
        box.innerHTML = items.length
          ? `<table class="admin-table">
              <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>说明</th></tr></thead>
              <tbody>${items
                .map(
                  (a) => `<tr>
                    <td class="small muted" style="white-space:nowrap" title="${esc(a.created_at)}">${esc(fromNow(a.created_at))}</td>
                    <td class="small" style="font-weight:600">${esc(a.actor_name)}</td>
                    <td><span class="audit-row__action">${esc(a.action)}</span></td>
                    <td class="small mono muted">${esc(a.target || "—")}</td>
                    <td class="small admin-table__text" style="max-width:360px">${esc(a.detail || "")}</td>
                  </tr>`,
                )
                .join("")}</tbody></table>`
          : '<div class="empty">还没有操作记录。</div>';
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };
    $("#audit-filter", panel).addEventListener("change", (evt) => reload(evt.target.value));
    await reload();
  },
};

// ── 编辑器 ──────────────────────────────────────────────────────────────
function modalFoot(saveId, label = "保存") {
  return `<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:20px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="${saveId}">${label}</button>
     </div>`;
}

function bindClose(view) {
  view.querySelector("[data-close]").onclick = () => closeModal();
}

function openMemberCreator(onSaved, assignable = ["member"]) {
  openModal(
    `<h2>新建成员</h2>
     <p class="modal__sub">关闭公开注册时，这是开通账号的唯一入口。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="form-row">
         <div class="field"><label for="n-user">用户名</label><input class="input" id="n-user" autocomplete="off" /></div>
         <div class="field"><label for="n-name">显示名</label><input class="input" id="n-name" /></div>
       </div>
       <div class="form-row">
         <div class="field"><label for="n-pass">初始口令（至少 8 位）</label><input class="input" id="n-pass" type="text" autocomplete="off" /></div>
         <div class="field"><label for="n-role">角色</label>
           <select class="select" id="n-role">${assignable.map((k) => `<option value="${k}">${ROLE_LABEL[k] || k}</option>`).join("")}</select></div>
       </div>
       <div class="field"><label for="n-email">邮箱（可选）</label><input class="input" id="n-email" type="email" /></div>
     </div>
     ${modalFoot("n-save", "创建")}`,
    {
      onMount(view) {
        bindClose(view);
        view.querySelector("#n-save").addEventListener("click", async () => {
          const payload = {
            username: val(view, "#n-user"),
            display_name: val(view, "#n-name"),
            password: view.querySelector("#n-pass").value,
            role: val(view, "#n-role"),
            email: val(view, "#n-email") || null,
          };
          if (!payload.username || !payload.display_name) return toast("请填写用户名与显示名", "error");
          try {
            await api.createMember(payload);
            closeModal();
            toast("成员已创建");
            onSaved?.();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      },
    },
  );
}

function openGeoEditor(member, onSaved) {
  openModal(
    `<h2>校正地图位置</h2>
     <p class="modal__sub">用于走 VPN 或在外地的同事。手工位置不会被之后的登录覆盖；清空则恢复按登录地址自动定位。坐标会粗化到 0.1°。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="field"><label for="g-city">城市名</label><input class="input" id="g-city" value="${esc(member?.geo_city || "")}" placeholder="例如：新加坡" /></div>
       <div class="form-row">
         <div class="field"><label for="g-lat">纬度</label><input class="input" id="g-lat" inputmode="decimal" value="${member?.geo_lat ?? ""}" placeholder="1.3" /></div>
         <div class="field"><label for="g-lon">经度</label><input class="input" id="g-lon" inputmode="decimal" value="${member?.geo_lon ?? ""}" placeholder="103.8" /></div>
       </div>
     </div>
     <div style="display:flex;justify-content:space-between;gap:8px;margin-top:20px">
       <button class="btn btn--ghost" id="g-clear">清除手工位置</button>
       <span style="display:flex;gap:8px"><button class="btn" data-close>取消</button><button class="btn btn--primary" id="g-save">保存</button></span>
     </div>`,
    {
      onMount(view) {
        bindClose(view);
        const save = async (payload) => {
          try {
            await api.setMemberGeo(member.id, payload);
            closeModal();
            toast("位置已更新");
            onSaved?.();
          } catch (err) {
            toast(errText(err), "error");
          }
        };
        view.querySelector("#g-clear").onclick = () => save({ lat: null, lon: null, city: null });
        view.querySelector("#g-save").onclick = () => {
          const lat = Number(val(view, "#g-lat"));
          const lon = Number(val(view, "#g-lon"));
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || val(view, "#g-lat") === "" || val(view, "#g-lon") === "") {
            return toast("请填写有效的经纬度", "error");
          }
          save({ lat, lon, city: val(view, "#g-city") || null });
        };
      },
    },
  );
}

function openCategoryEditor(cat, onSaved) {
  const editing = Boolean(cat);
  openModal(
    `<h2>${editing ? "编辑分类" : "新建分类"}</h2>
     <p class="modal__sub">标识用于链接（#/forum/c/标识），只能用小写字母、数字、- 与 _。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="form-row">
         <div class="field"><label for="c-name">名称</label><input class="input" id="c-name" maxlength="40" value="${esc(cat?.name || "")}" /></div>
         <div class="field"><label for="c-slug">标识</label><input class="input mono" id="c-slug" maxlength="40" value="${esc(cat?.slug || "")}" placeholder="ops" /></div>
         <div class="field" style="max-width:110px;min-width:90px"><label for="c-sort">排序</label><input class="input" id="c-sort" type="number" value="${cat?.sort ?? 0}" /></div>
       </div>
       <div class="field"><label for="c-desc">说明</label><input class="input" id="c-desc" maxlength="200" value="${esc(cat?.description || "")}" /></div>
     </div>
     ${modalFoot("c-save")}`,
    {
      onMount(view) {
        bindClose(view);
        view.querySelector("#c-save").addEventListener("click", async () => {
          const payload = {
            name: val(view, "#c-name"),
            slug: val(view, "#c-slug"),
            sort: Number(val(view, "#c-sort") || 0),
            description: val(view, "#c-desc") || null,
          };
          if (!payload.name) return toast("请填写名称", "error");
          if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(payload.slug)) return toast("标识格式不正确", "error");
          try {
            if (editing) await api.updateCategory(cat.id, payload);
            else await api.createCategory(payload);
            closeModal();
            toast("已保存");
            onSaved?.();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      },
    },
  );
}

function openUpdateEditor(item, onSaved) {
  const editing = Boolean(item);
  openModal(
    `<h2>${editing ? "编辑动态" : "新建动态"}</h2>
     <p class="modal__sub">草稿只在管理台可见；发布后立刻出现在首页与 RSS。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="field"><label for="u-title">标题</label>
         <input class="input" id="u-title" maxlength="120" value="${esc(item?.title || "")}" /></div>
       <div class="form-row">
         <div class="field"><label for="u-version">版本号</label>
           <input class="input" id="u-version" maxlength="40" placeholder="v1.2.0" value="${esc(item?.version || "")}" /></div>
         <div class="field"><label for="u-tags">标签（逗号分隔）</label>
           <input class="input" id="u-tags" placeholder="SDK, GeoMCP" value="${esc((item?.tags || []).join(", "))}" /></div>
       </div>
       <div class="field"><label for="u-summary">一句话摘要</label>
         <input class="input" id="u-summary" maxlength="300" value="${esc(item?.summary || "")}" /></div>
       <div class="field"><label for="u-body">正文（支持标题、代码块、粗体）</label>
         <textarea class="textarea" id="u-body" style="min-height:200px">${esc(item?.body || "")}</textarea></div>
       <div class="field"><label for="u-status">状态</label>
         <select class="select" id="u-status">
           <option value="draft" ${item?.status === "draft" ? "selected" : ""}>草稿</option>
           <option value="published" ${item?.status === "published" ? "selected" : ""}>发布</option>
         </select></div>
     </div>
     ${modalFoot("u-save", editing ? "保存" : "创建")}`,
    {
      wide: true,
      onMount(view) {
        bindClose(view);
        view.querySelector("#u-save").addEventListener("click", async () => {
          const payload = {
            title: val(view, "#u-title"),
            summary: val(view, "#u-summary"),
            body: val(view, "#u-body"),
            version: val(view, "#u-version") || null,
            status: val(view, "#u-status"),
            tags: val(view, "#u-tags")
              .split(/[,，]/)
              .map((t) => t.trim())
              .filter(Boolean),
          };
          if (!payload.title || !payload.summary) return toast("标题与摘要不能为空", "error");
          try {
            if (editing) await api.patchUpdate(item.id, payload);
            else await api.createUpdate(payload);
            closeModal();
            toast(editing ? "已保存" : "已创建");
            onSaved?.();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      },
    },
  );
}

function openChannelEditor(channel, onSaved) {
  const editing = Boolean(channel);
  const templates = {
    generic: '{\n  "url": "https://example.com/hook",\n  "format": "generic"\n}',
    feishu: '{\n  "url": "https://open.feishu.cn/open-apis/bot/v2/hook/xxx",\n  "format": "feishu"\n}',
    sms: '{\n  "url": "https://sms.example.com/send",\n  "method": "POST",\n  "token": "替换为网关令牌",\n  "body": {\n    "phone": "{target}",\n    "content": "【莫干地球】{title}：{body}"\n  }\n}',
  };
  openModal(
    `<h2>${editing ? "配置通道" : "新增通道"}</h2>
     <p class="modal__sub">凭证只保存在服务端数据库，前台成员看不到。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="form-row">
         <div class="field"><label for="ch-key">标识（小写字母开头）</label>
           <input class="input" id="ch-key" value="${esc(channel?.key || "")}" ${editing ? "readonly" : ""} placeholder="wecom" /></div>
         <div class="field"><label for="ch-name">显示名</label>
           <input class="input" id="ch-name" value="${esc(channel?.name || "")}" placeholder="企业微信" /></div>
       </div>
       <div class="form-row">
         <div class="field"><label for="ch-kind">类型</label>
           <select class="select" id="ch-kind" ${editing ? "disabled" : ""}>
             <option value="im" ${channel?.kind === "im" ? "selected" : ""}>IM / Webhook</option>
             <option value="sms" ${channel?.kind === "sms" ? "selected" : ""}>短信</option>
           </select></div>
         <div class="field"><label for="ch-enabled">状态</label>
           <select class="select" id="ch-enabled">
             <option value="1" ${channel?.enabled !== false ? "selected" : ""}>启用</option>
             <option value="0" ${channel?.enabled === false ? "selected" : ""}>停用</option>
           </select></div>
       </div>
       <div class="field">
         <label for="ch-config">配置 JSON</label>
         <textarea class="textarea mono" id="ch-config" style="min-height:150px">${esc(
           channel ? JSON.stringify(channel.config || {}, null, 2) : templates.generic,
         )}</textarea>
         <span class="field__hint">
           可选模板：
           <a href="#" data-tpl="generic">通用 Webhook</a> ·
           <a href="#" data-tpl="feishu">飞书</a> ·
           <a href="#" data-tpl="sms">短信网关</a>
         </span>
       </div>
     </div>
     ${modalFoot("ch-save")}`,
    {
      wide: true,
      onMount(view) {
        bindClose(view);
        view.querySelectorAll("[data-tpl]").forEach((link) => {
          link.addEventListener("click", (evt) => {
            evt.preventDefault();
            view.querySelector("#ch-config").value = templates[link.dataset.tpl];
          });
        });
        view.querySelector("#ch-save").addEventListener("click", async () => {
          let config;
          try {
            config = JSON.parse(view.querySelector("#ch-config").value || "{}");
          } catch {
            return toast("配置不是合法 JSON", "error");
          }
          const payload = {
            key: val(view, "#ch-key"),
            name: val(view, "#ch-name"),
            kind: val(view, "#ch-kind") || channel?.kind || "im",
            config,
            enabled: val(view, "#ch-enabled") === "1",
          };
          if (!/^[a-z][a-z0-9_-]{1,31}$/.test(payload.key)) {
            return toast("标识需以小写字母开头，2–32 位", "error");
          }
          if (!payload.name) return toast("请填写显示名", "error");
          try {
            await api.upsertChannel(payload);
            closeModal();
            toast("已保存");
            onSaved?.();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      },
    },
  );
}
