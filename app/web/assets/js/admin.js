/**
 * 管理台（#/admin）。
 *
 * 设计取向：这是运营/维护者每天要用的页面，密度优先于留白。
 * 六个分区各自独立加载，一个分区失败不影响其他分区。
 */

import { api, ApiError } from "./api.js";
import { closeModal, esc, fromNow, openModal, skeleton, toast, val } from "./ui.js";

const $ = (sel, root = document) => root.querySelector(sel);

const SECTIONS = [
  { key: "overview", label: "概览" },
  { key: "updates", label: "产品动态" },
  { key: "wall", label: "留言审核" },
  { key: "forum", label: "论坛管理" },
  { key: "broadcast", label: "广播与通道" },
  { key: "members", label: "成员" },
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

const errText = (err) => (err instanceof ApiError ? err.detail : "操作失败");

export async function renderAdmin(root, _params, ctx) {
  if (!ctx.user || ctx.user.role !== "admin") {
    root.innerHTML = `
      <div class="page-head"><div><h1>管理台</h1><p>只有管理员可以进入。</p></div></div>
      <div class="empty">${
        ctx.user
          ? "当前账号不是管理员。如需权限，请联系现有管理员在「成员」中调整。"
          : '<a href="#" id="admin-login" style="color:var(--bamboo)">登录</a> 后进入管理台'
      }</div>`;
    $("#admin-login", root)?.addEventListener("click", (evt) => {
      evt.preventDefault();
      ctx.openAuth?.();
    });
    return;
  }

  const active = new URLSearchParams(location.hash.split("?")[1] || "").get("tab") || "overview";

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>管理台</h1>
        <p>内容审核、动态发布、通道配置与成员管理。所有操作即时生效。</p>
      </div>
      <span class="pill">@${esc(ctx.user.username)} · 管理员</span>
    </div>
    <div class="admin-layout">
      <nav class="admin-tabs" id="admin-tabs">
        ${SECTIONS.map(
          (s) =>
            `<button data-tab="${s.key}" aria-current="${s.key === active}">${s.label}${
              s.key === "wall" ? '<span class="admin-tabs__badge" id="badge-wall" hidden></span>' : ""
            }</button>`,
        ).join("")}
      </nav>
      <section id="admin-panel">${skeleton(3)}</section>
    </div>`;

  const panel = $("#admin-panel", root);

  const goto = (key) => {
    history.replaceState(null, "", `#/admin?tab=${key}`);
    root.querySelectorAll("[data-tab]").forEach((b) =>
      b.setAttribute("aria-current", String(b.dataset.tab === key)),
    );
    panel.innerHTML = skeleton(3);
    PANELS[key](panel, ctx);
  };

  $("#admin-tabs", root).addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-tab]");
    if (btn) goto(btn.dataset.tab);
  });

  // 待审数量红点
  api
    .adminOverview()
    .then((o) => {
      const badge = $("#badge-wall", root);
      if (badge && o.wall_pending > 0) {
        badge.textContent = String(o.wall_pending);
        badge.hidden = false;
      }
      ctx.adminOverview = o;
    })
    .catch(() => {});

  goto(active);
}

// ── 概览 ────────────────────────────────────────────────────────────────
const PANELS = {
  async overview(panel) {
    try {
      const o = await api.adminOverview();
      const todo = [
        { label: "待审核留言", n: o.wall_pending, tab: "wall", hint: "访客与音视频留言需要人工确认" },
        { label: "动态草稿", n: o.update_drafts, tab: "updates", hint: "草稿不会出现在前台" },
        { label: "通道未配置", n: o.channels_unconfigured, tab: "broadcast", hint: "未配置的通道投递时会被跳过" },
        { label: "投递异常", n: o.broadcast_issues, tab: "broadcast", hint: "failed / partial 的广播" },
      ];
      panel.innerHTML = `
        <div class="admin-stats">
          ${[
            ["成员", o.members, `${o.admins} 名管理员`],
            ["动态", o.updates, `${o.update_drafts} 篇草稿`],
            ["主题", o.threads, ""],
            ["留言", o.wall_approved, `${o.wall_pending} 条待审`],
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
        <div class="section-title" style="margin-top:32px"><h2>待办</h2></div>
        <div class="list">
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
        <p class="small muted" style="margin-top:18px">
          提示：管理台所有接口都要求管理员身份；前台页面不会出现这些按钮。
        </p>`;
      panel.querySelectorAll("[data-goto]").forEach((row) => {
        row.addEventListener("click", () => {
          const btn = document.querySelector(`[data-tab="${row.dataset.goto}"]`);
          btn?.click();
        });
      });
    } catch (err) {
      panel.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
    }
  },

  // ── 产品动态 ──────────────────────────────────────────────────────────
  async updates(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>产品动态</h2>
        <button class="btn btn--primary btn--sm" id="new-update">新建动态</button>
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
                      <button class="btn btn--sm" data-toggle="${u.id}" data-status="${u.status}">
                        ${u.status === "published" ? "下架" : "发布"}
                      </button>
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

  // ── 留言审核 ──────────────────────────────────────────────────────────
  async wall(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>留言审核</h2>
        <div class="tabs" id="wall-filter" style="width:auto;margin:0">
          <button data-filter="pending" aria-selected="true">待审</button>
          <button data-filter="approved" aria-selected="false">已通过</button>
          <button data-filter="hidden" aria-selected="false">已隐藏</button>
        </div>
      </div>
      <div id="wall-rows">${skeleton(2)}</div>`;

    const box = $("#wall-rows", panel);
    let all = [];
    let filter = "pending";

    const paint = () => {
      const items = all.filter((p) => p.status === filter);
      box.innerHTML = items.length
        ? `<table class="admin-table">
            <thead><tr><th>内容</th><th>作者</th><th>类型</th><th>时间</th><th class="right">操作</th></tr></thead>
            <tbody>
              ${items
                .map(
                  (p) => `
                <tr>
                  <td style="max-width:420px">
                    <div class="admin-table__text">${esc((p.text || "（无文字）").slice(0, 120))}</div>
                    ${p.media_url ? `<a class="small" href="${esc(p.media_url)}" target="_blank" rel="noopener" style="color:var(--bamboo)">查看${p.kind === "video" ? "视频" : "语音"}</a>` : ""}
                  </td>
                  <td class="small">${esc(p.user_name || p.guest_name || "访客")}</td>
                  <td><span class="tag">${p.kind === "text" ? "文字" : p.kind === "audio" ? "语音" : "视频"}</span></td>
                  <td class="small muted">${esc(fromNow(p.created_at))}</td>
                  <td class="right admin-actions">
                    ${
                      p.status !== "approved"
                        ? `<button class="btn btn--sm" data-set="${p.id}" data-status="approved">通过</button>`
                        : ""
                    }
                    ${
                      p.status !== "hidden"
                        ? `<button class="btn btn--sm" data-set="${p.id}" data-status="hidden">隐藏</button>`
                        : ""
                    }
                    <button class="btn btn--sm btn--danger" data-del="${p.id}">删除</button>
                  </td>
                </tr>`,
                )
                .join("")}
            </tbody>
          </table>`
        : `<div class="empty">${
            filter === "pending" ? "没有待审留言，很好。" : "这里还没有内容。"
          }</div>`;

      box.querySelectorAll("[data-set]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api.moderateWall(Number(btn.dataset.set), btn.dataset.status);
            toast(btn.dataset.status === "approved" ? "已通过，前台可见" : "已隐藏");
            await reload();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      });
      box.querySelectorAll("[data-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("删除这条留言？媒体文件会保留在磁盘上。")) return;
          try {
            await api.deleteWall(Number(btn.dataset.del));
            toast("已删除");
            await reload();
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      });
    };

    const reload = async () => {
      try {
        const res = await api.wall({ limit: 200, include_pending: true });
        all = res.items;
        paint();
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };

    $("#wall-filter", panel).addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-filter]");
      if (!btn) return;
      filter = btn.dataset.filter;
      $("#wall-filter", panel)
        .querySelectorAll("[data-filter]")
        .forEach((b) => b.setAttribute("aria-selected", String(b.dataset.filter === filter)));
      paint();
    });

    await reload();
  },

  // ── 论坛管理 ──────────────────────────────────────────────────────────
  async forum(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar"><h2>论坛管理</h2></div>
      <div id="forum-table">${skeleton(2)}</div>`;
    const box = $("#forum-table", panel);

    const reload = async () => {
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
                    <td class="small">${esc(t.category_name)}</td>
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

        const hit = async (url, okMsg) => {
          try {
            await fetch(url, { method: "POST", credentials: "same-origin" });
            toast(okMsg);
            await reload();
          } catch (err) {
            toast(errText(err), "error");
          }
        };
        box.querySelectorAll("[data-pin]").forEach((b) =>
          b.addEventListener("click", () => hit(`/api/forum/threads/${b.dataset.pin}/pin`, "已更新置顶")),
        );
        box.querySelectorAll("[data-lock]").forEach((b) =>
          b.addEventListener("click", () => hit(`/api/forum/threads/${b.dataset.lock}/lock`, "已更新锁定")),
        );
        box.querySelectorAll("[data-del]").forEach((b) =>
          b.addEventListener("click", async () => {
            if (!confirm("删除主题会连同全部回复一起删除，确定？")) return;
            try {
              await api.deleteThread(Number(b.dataset.del));
              toast("已删除");
              await reload();
            } catch (err) {
              toast(errText(err), "error");
            }
          }),
        );
      } catch (err) {
        box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
      }
    };
    await reload();
  },

  // ── 广播与通道 ────────────────────────────────────────────────────────
  async broadcast(panel) {
    panel.innerHTML = `
      <div class="admin-toolbar">
        <h2>广播与通道</h2>
        <button class="btn btn--sm" id="new-channel">新增通道</button>
      </div>
      <div id="channels">${skeleton(2)}</div>
      <div class="section-title"><h2>投递记录</h2></div>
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
                <td class="small muted mono" style="max-width:280px;overflow:hidden;text-overflow:ellipsis">
                  ${esc(JSON.stringify(c.config || {}))}
                </td>
                <td class="right admin-actions">
                  ${
                    c.key === "inapp"
                      ? '<span class="small muted">内建通道</span>'
                      : `<button class="btn btn--sm" data-cfg="${esc(c.key)}">配置</button>
                         <button class="btn btn--sm" data-test="${esc(c.key)}">测试</button>
                         <button class="btn btn--sm btn--danger" data-del="${esc(c.key)}">删除</button>`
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
                res.status === "sent"
                  ? `测试成功：${res.detail || "已送达"}`
                  : `未发送：${res.detail || res.status}`,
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

    $("#new-channel", panel).addEventListener("click", () => openChannelEditor(null, reloadChannels));
    await Promise.all([reloadChannels(), reloadHistory()]);
  },

  // ── 成员 ──────────────────────────────────────────────────────────────
  async members(panel, ctx) {
    panel.innerHTML = `<div class="admin-toolbar"><h2>成员</h2></div><div id="members-table">${skeleton(2)}</div>`;
    const box = $("#members-table", panel);
    try {
      const { items } = await api.adminMembers();
      box.innerHTML = `<table class="admin-table">
        <thead><tr><th>成员</th><th>用户名</th><th>角色</th><th>最近活跃</th><th class="right">操作</th></tr></thead>
        <tbody>
          ${items
            .map(
              (m) => `
            <tr>
              <td><div class="admin-table__title">${esc(m.display_name)}</div>
                  <div class="small muted mono">#${m.id}</div></td>
              <td class="mono small">${esc(m.username)}</td>
              <td><span class="tag ${m.role === "admin" ? "tag--bamboo" : ""}">${m.role === "admin" ? "管理员" : "成员"}</span></td>
              <td class="small muted">${m.last_seen_at ? esc(fromNow(m.last_seen_at)) : "—"}</td>
              <td class="right admin-actions">
                <button class="btn btn--sm" data-role="${m.id}" data-current="${m.role}">
                  ${m.role === "admin" ? "降为成员" : "设为管理员"}
                </button>
                ${m.id === ctx.user.id ? "" : `<button class="btn btn--sm btn--danger" data-del="${m.id}">移除</button>`}
              </td>
            </tr>`,
            )
            .join("")}
        </tbody></table>`;

      box.querySelectorAll("[data-role]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const next = btn.dataset.current === "admin" ? "member" : "admin";
          try {
            await api.setMemberRole(Number(btn.dataset.role), next);
            toast("角色已更新");
            await PANELS.members(panel, ctx);
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      });
      box.querySelectorAll("[data-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("移除该成员？其发布的主题与留言会保留。")) return;
          try {
            await api.deleteMember(Number(btn.dataset.del));
            toast("已移除");
            await PANELS.members(panel, ctx);
          } catch (err) {
            toast(errText(err), "error");
          }
        });
      });
    } catch (err) {
      box.innerHTML = `<div class="empty">${esc(errText(err))}</div>`;
    }
  },
};

// ── 编辑器 ──────────────────────────────────────────────────────────────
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
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="u-save">${editing ? "保存" : "创建"}</button>
     </div>`,
    {
      wide: true,
      onMount(view) {
        view.querySelector("[data-close]").onclick = () => view.querySelector(".modal__close").click();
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
            view.querySelector(".modal__close").click();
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
         <div class="field"><label for="c-key">标识（小写字母开头）</label>
           <input class="input" id="c-key" value="${esc(channel?.key || "")}" ${editing ? "readonly" : ""} placeholder="wecom" /></div>
         <div class="field"><label for="c-name">显示名</label>
           <input class="input" id="c-name" value="${esc(channel?.name || "")}" placeholder="企业微信" /></div>
       </div>
       <div class="form-row">
         <div class="field"><label for="c-kind">类型</label>
           <select class="select" id="c-kind" ${editing ? "disabled" : ""}>
             <option value="im" ${channel?.kind === "im" ? "selected" : ""}>IM / Webhook</option>
             <option value="sms" ${channel?.kind === "sms" ? "selected" : ""}>短信</option>
           </select></div>
         <div class="field"><label for="c-enabled">状态</label>
           <select class="select" id="c-enabled">
             <option value="1" ${channel?.enabled !== false ? "selected" : ""}>启用</option>
             <option value="0" ${channel?.enabled === false ? "selected" : ""}>停用</option>
           </select></div>
       </div>
       <div class="field">
         <label for="c-config">配置 JSON</label>
         <textarea class="textarea mono" id="c-config" style="min-height:150px">${esc(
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
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="c-save">保存</button>
     </div>`,
    {
      wide: true,
      onMount(view) {
        view.querySelector("[data-close]").onclick = () => view.querySelector(".modal__close").click();
        view.querySelectorAll("[data-tpl]").forEach((link) => {
          link.addEventListener("click", (evt) => {
            evt.preventDefault();
            view.querySelector("#c-config").value = templates[link.dataset.tpl];
          });
        });
        view.querySelector("#c-save").addEventListener("click", async () => {
          let config;
          try {
            config = JSON.parse(view.querySelector("#c-config").value || "{}");
          } catch {
            return toast("配置不是合法 JSON", "error");
          }
          const payload = {
            key: val(view, "#c-key"),
            name: val(view, "#c-name"),
            kind: val(view, "#c-kind") || channel?.kind || "im",
            config,
            enabled: val(view, "#c-enabled") === "1",
          };
          if (!/^[a-z][a-z0-9_-]{1,31}$/.test(payload.key)) {
            return toast("标识需以小写字母开头，2–32 位", "error");
          }
          if (!payload.name) return toast("请填写显示名", "error");
          try {
            await api.upsertChannel(payload);
            view.querySelector(".modal__close").click();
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