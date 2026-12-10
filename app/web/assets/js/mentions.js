/**
 * @提及（前端）：成员候选缓存、输入自动补全、芯片渲染、顶栏收件箱。
 *
 * 约定：
 *   · 底层文本始终写入唯一且不可变的 @username（例如 @lin），避免重名 display_name 歧义；
 *   · 选择器同时按 username 与 display_name 过滤（输入 @林 或 @lin 均可命中）；
 *   · 展示时将已识别的 @username 渲染为当前 display_name 芯片，悬停提示 @username。
 */

import { api } from "./api.js";
import { avatar, closeModal, esc, fromNow, openModal, toast } from "./ui.js";

const MENTION_RE = /(^|[^A-Za-z0-9_.\-])@([A-Za-z0-9_.\-]{2,32})/g;
const TRIGGER_RE = /(?:^|[\s([{"'（【「，。！？、；：])@([^\s@]{0,32})$/;

let candidateList = [];
let candidateMap = new Map(); // lowercase username → candidate
let activeUser = null;
let loadedForUserId = null;
let loadedAt = 0;
let pendingLoad = null;
const CANDIDATE_TTL_MS = 60_000;

export function setMentionUser(user) {
  activeUser = user || null;
  if (!activeUser) {
    candidateList = [];
    candidateMap = new Map();
    loadedForUserId = null;
    loadedAt = 0;
    pendingLoad = null;
  }
}

export async function ensureMentionCandidates(user = activeUser, { force = false } = {}) {
  if (user !== undefined) activeUser = user || null;
  if (!activeUser) return [];
  const fresh =
    !force &&
    loadedForUserId === activeUser.id &&
    candidateList.length > 0 &&
    Date.now() - loadedAt < CANDIDATE_TTL_MS;
  if (fresh) return candidateList;
  if (pendingLoad) return pendingLoad;
  const uid = activeUser.id;
  pendingLoad = (async () => {
    try {
      const { items } = await api.mentionCandidates();
      if (activeUser && activeUser.id === uid) {
        candidateList = items || [];
        candidateMap = new Map(candidateList.map((u) => [String(u.username || "").toLowerCase(), u]));
        loadedForUserId = uid;
        loadedAt = Date.now();
      }
    } catch {
      /* 拉取失败不影响正常发帖/聊天 */
    } finally {
      pendingLoad = null;
    }
    return candidateList;
  })();
  return pendingLoad;
}

export function getMentionCandidates() {
  return candidateList;
}

export function mentionsMe(rawText, user = activeUser) {
  if (!rawText || !user?.username) return false;
  const me = String(user.username).toLowerCase();
  MENTION_RE.lastIndex = 0;
  let match;
  while ((match = MENTION_RE.exec(String(rawText))) !== null) {
    const cleaned = match[2].replace(/\.+$/, "");
    if (cleaned.toLowerCase() === me) return true;
  }
  return false;
}

function replaceMentionsInEscaped(escapedText, user = activeUser) {
  if (!escapedText || !escapedText.includes("@")) return escapedText;
  const me = user?.username ? String(user.username).toLowerCase() : "";
  return escapedText.replace(MENTION_RE, (full, prefix, rawUser) => {
    const cleaned = rawUser.replace(/\.+$/, "");
    const trail = rawUser.slice(cleaned.length);
    if (cleaned.length < 2) return full;
    const key = cleaned.toLowerCase();
    const hit = candidateMap.get(key);
    const isMe = Boolean(me && key === me);
    // 已加载成员表时只高亮真实存在的账号；未登录或尚未加载时保持轻柔的高亮反馈
    if (candidateMap.size > 0 && !hit && !isMe) return full;
    const label = hit ? hit.display_name : isMe && user?.display_name ? user.display_name : cleaned;
    const cls = isMe ? "mention mention--me" : "mention";
    return `${prefix}<span class="${cls}" title="@${esc(cleaned)}">@${esc(label)}</span>${trail}`;
  });
}

/** 纯文本（聊天消息、气泡、留言墙）转义并高亮 @提及 */
export function renderMentionsText(rawText, user = activeUser) {
  return replaceMentionsInEscaped(esc(rawText || ""), user);
}

/**
 * 在已经过 esc() 与行内 Markdown 处理的 HTML 中高亮 @提及，
 * 跳过 <code>...</code> 与 <a ...>...</a> 内部，避免破坏代码或链接。
 */
export function renderMentionsInHtml(html, user = activeUser) {
  if (!html || !html.includes("@")) return html;
  return html
    .split(/(<code\b[^>]*>[\s\S]*?<\/code>|<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>)/g)
    .map((part, idx) => (idx % 2 === 1 ? part : replaceMentionsInEscaped(part, user)))
    .join("");
}

// ── 输入框 @ 自动补全浮层 ────────────────────────────────────────────────

let sharedMenu = null;
let activePicker = null;

function getMenu() {
  if (sharedMenu && document.body.contains(sharedMenu)) return sharedMenu;
  sharedMenu = document.createElement("div");
  sharedMenu.className = "mention-menu";
  sharedMenu.setAttribute("role", "listbox");
  sharedMenu.hidden = true;
  document.body.appendChild(sharedMenu);
  return sharedMenu;
}

function closeMenu() {
  if (sharedMenu) sharedMenu.hidden = true;
  activePicker = null;
}

/** 仅更新高亮项并滚动到可视区，避免重建 innerHTML 重置滚动条 */
function syncActiveItem(menu, selectedIdx) {
  if (!menu) return;
  let activeBtn = null;
  menu.querySelectorAll("[data-idx]").forEach((btn) => {
    const isAct = Number(btn.dataset.idx) === selectedIdx;
    btn.classList.toggle("is-active", isAct);
    btn.setAttribute("aria-selected", String(isAct));
    if (isAct) activeBtn = btn;
  });
  if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
    activeBtn.scrollIntoView({ block: "nearest" });
  }
}

function positionMenu(el, menu) {
  const rect = el.getBoundingClientRect();
  const menuW = Math.min(280, Math.max(220, rect.width * 0.65));
  menu.style.width = `${menuW}px`;
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuW - 12));
  const menuH = Math.min(260, menu.scrollHeight || 220);
  const spaceAbove = rect.top;
  const spaceBelow = window.innerHeight - rect.bottom;
  // 聊天框靠底：优先弹在上方，否则弹在下方
  const top =
    spaceAbove > menuH + 14 || spaceAbove > spaceBelow
      ? Math.max(10, rect.top - menuH - 8)
      : Math.min(window.innerHeight - menuH - 10, rect.bottom + 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

/**
 * 为任意 <textarea>/<input> 挂载 @ 成员选择器。
 * 请在输入框自己的 Enter 提交监听之前调用，以保证回车选人不会误发送消息。
 */
export function attachMentionPicker(el) {
  if (!el || !activeUser) return () => {};
  ensureMentionCandidates();

  let matches = [];
  let selected = 0;
  let triggerStart = -1;
  let triggerEnd = -1;

  const isOpen = () => activePicker === el && sharedMenu && !sharedMenu.hidden;

  const renderList = () => {
    const menu = getMenu();
    if (!matches.length) {
      closeMenu();
      return;
    }
    menu.innerHTML = matches
      .map(
        (u, i) => `
      <button type="button" class="mention-menu__item ${i === selected ? "is-active" : ""}"
              role="option" aria-selected="${i === selected}" data-idx="${i}">
        ${avatar(u.display_name, u.avatar_hue ?? 200, 26, u.avatar_url)}
        <span class="mention-menu__who">
          <span class="mention-menu__name">${esc(u.display_name)}</span>
          <span class="mention-menu__user">@${esc(u.username)}</span>
        </span>
      </button>`,
      )
      .join("");
    menu.hidden = false;
    activePicker = el;
    positionMenu(el, menu);
    menu.scrollTop = 0;
    menu.querySelectorAll("[data-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (evt) => {
        evt.preventDefault();
        pick(Number(btn.dataset.idx));
      });
    });
    syncActiveItem(menu, selected);
  };

  const pick = (idx) => {
    const chosen = matches[idx];
    if (!chosen || triggerStart < 0) return;
    const before = el.value.slice(0, triggerStart);
    const after = el.value.slice(triggerEnd);
    const insert = `@${chosen.username} `;
    el.value = before + insert + after;
    const caret = before.length + insert.length;
    el.focus();
    el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    closeMenu();
  };

  const update = async () => {
    if (!activeUser) return closeMenu();
    const pos = el.selectionStart ?? el.value.length;
    const head = el.value.slice(0, pos);
    const m = head.match(TRIGGER_RE);
    if (!m) {
      if (isOpen()) closeMenu();
      return;
    }
    const query = m[1] || "";
    triggerStart = pos - query.length - 1;
    triggerEnd = pos;
    const list = await ensureMentionCandidates();
    const q = query.toLowerCase();
    matches = list.filter((u) => {
      if (!q) return true;
      return (
        String(u.username || "").toLowerCase().includes(q) ||
        String(u.display_name || "").toLowerCase().includes(q)
      );
    });
    selected = 0;
    renderList();
  };

  const onKeyDown = (evt) => {
    if (!isOpen()) return;
    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      selected = (selected + 1) % matches.length;
      syncActiveItem(sharedMenu, selected);
    } else if (evt.key === "ArrowUp") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      selected = (selected - 1 + matches.length) % matches.length;
      syncActiveItem(sharedMenu, selected);
    } else if (evt.key === "Enter" || evt.key === "Tab") {
      if (evt.isComposing) return;
      evt.preventDefault();
      evt.stopImmediatePropagation();
      pick(selected);
    } else if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      closeMenu();
    }
  };

  const onBlur = () => {
    if (isOpen()) setTimeout(() => { if (activePicker === el) closeMenu(); }, 120);
  };

  el.addEventListener("input", update);
  el.addEventListener("click", update);
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("blur", onBlur);

  return () => {
    el.removeEventListener("input", update);
    el.removeEventListener("click", update);
    el.removeEventListener("keydown", onKeyDown);
    el.removeEventListener("blur", onBlur);
    if (activePicker === el) closeMenu();
  };
}

/** 为 contenteditable 富文本编辑区挂载 @ 成员选择器（插入不可编辑芯片，落库时还原为 @username） */
export function attachEditableMentionPicker(el) {
  if (!el || !activeUser) return null;
  ensureMentionCandidates();

  let matches = [];
  let selected = 0;
  let replaceRange = null;

  const isOpen = () => activePicker === el && sharedMenu && !sharedMenu.hidden;

  const positionAtRange = (menu, range) => {
    const rect = range?.getBoundingClientRect?.();
    const anchor = rect && (rect.width || rect.height) ? rect : el.getBoundingClientRect();
    const menuW = 248;
    menu.style.width = `${menuW}px`;
    const left = Math.max(12, Math.min(anchor.left, window.innerWidth - menuW - 12));
    const menuH = Math.min(260, menu.scrollHeight || 220);
    const top =
      anchor.bottom + menuH + 12 > window.innerHeight
        ? Math.max(10, anchor.top - menuH - 8)
        : anchor.bottom + 8;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };

  const pick = (idx) => {
    const chosen = matches[idx];
    if (!chosen || !replaceRange) return;
    const isMe = activeUser?.username && String(chosen.username).toLowerCase() === String(activeUser.username).toLowerCase();
    const chip = document.createElement("span");
    chip.className = isMe ? "mention mention--me" : "mention";
    chip.contentEditable = "false";
    chip.dataset.mention = chosen.username;
    chip.title = `@${chosen.username}`;
    chip.textContent = `@${chosen.display_name}`;
    const space = document.createTextNode("\u00A0");

    el.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(replaceRange);
    const r = sel.getRangeAt(0);
    r.deleteContents();
    r.insertNode(space);
    r.insertNode(chip);
    r.setStartAfter(space);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    closeMenu();
  };

  const renderList = () => {
    const menu = getMenu();
    if (!matches.length) {
      closeMenu();
      return;
    }
    menu.innerHTML = matches
      .map(
        (u, i) => `
      <button type="button" class="mention-menu__item ${i === selected ? "is-active" : ""}"
              role="option" aria-selected="${i === selected}" data-idx="${i}">
        ${avatar(u.display_name, u.avatar_hue ?? 200, 26, u.avatar_url)}
        <span class="mention-menu__who">
          <span class="mention-menu__name">${esc(u.display_name)}</span>
          <span class="mention-menu__user">@${esc(u.username)}</span>
        </span>
      </button>`,
      )
      .join("");
    menu.hidden = false;
    activePicker = el;
    positionAtRange(menu, replaceRange);
    menu.scrollTop = 0;
    menu.querySelectorAll("[data-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (evt) => {
        evt.preventDefault();
        pick(Number(btn.dataset.idx));
      });
    });
    syncActiveItem(menu, selected);
  };

  const update = async () => {
    if (!activeUser) return closeMenu();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) {
      if (isOpen()) closeMenu();
      return;
    }
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== 3 || !el.contains(node)) {
      if (isOpen()) closeMenu();
      return;
    }
    const head = (node.nodeValue || "").slice(0, range.startOffset).replace(/\u00A0/g, " ");
    const m = head.match(TRIGGER_RE);
    if (!m) {
      if (isOpen()) closeMenu();
      return;
    }
    const query = m[1] || "";
    const rep = document.createRange();
    rep.setStart(node, range.startOffset - query.length - 1);
    rep.setEnd(node, range.startOffset);
    replaceRange = rep;

    const list = await ensureMentionCandidates();
    const q = query.toLowerCase();
    matches = list.filter((u) => {
      if (!q) return true;
      return (
        String(u.username || "").toLowerCase().includes(q) ||
        String(u.display_name || "").toLowerCase().includes(q)
      );
    });
    selected = 0;
    renderList();
  };

  const onKeyUp = (evt) => {
    if (evt.key === "ArrowDown" || evt.key === "ArrowUp" || evt.key === "Enter" || evt.key === "Tab" || evt.key === "Escape") {
      return;
    }
    update();
  };

  const onKeyDown = (evt) => {
    if (!isOpen()) return;
    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      selected = (selected + 1) % matches.length;
      syncActiveItem(sharedMenu, selected);
    } else if (evt.key === "ArrowUp") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      selected = (selected - 1 + matches.length) % matches.length;
      syncActiveItem(sharedMenu, selected);
    } else if (evt.key === "Enter" || evt.key === "Tab") {
      if (evt.isComposing) return;
      evt.preventDefault();
      evt.stopImmediatePropagation();
      pick(selected);
    } else if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      closeMenu();
    }
  };

  const onBlur = () => {
    if (isOpen()) setTimeout(() => { if (activePicker === el) closeMenu(); }, 120);
  };

  el.addEventListener("input", update);
  el.addEventListener("keyup", onKeyUp);
  el.addEventListener("click", update);
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("blur", onBlur);

  return {
    trigger() {
      el.focus();
      document.execCommand("insertText", false, "@");
      update();
    },
    destroy() {
      el.removeEventListener("input", update);
      el.removeEventListener("keyup", onKeyUp);
      el.removeEventListener("click", update);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("blur", onBlur);
      if (activePicker === el) closeMenu();
    },
  };
}

// ── 顶栏 @ 提及收件箱 ────────────────────────────────────────────────────

export async function openMentionInbox({ onUnreadChange } = {}) {
  openModal(
    `<div class="mention-inbox__head">
       <div>
         <h2>@ 提到我的</h2>
         <p class="modal__sub" style="margin-bottom:0">聊天室、论坛与留言墙里提到你的消息。</p>
       </div>
       <button class="btn btn--sm" id="mention-read-all">全部已读</button>
     </div>
     <div class="mention-inbox__list" id="mention-list"><div class="small muted" style="padding:20px;text-align:center">读取中…</div></div>`,
    {
      wide: false,
      async onMount(view) {
        const listEl = view.querySelector("#mention-list");
        const readAllBtn = view.querySelector("#mention-read-all");

        const render = (items, unread) => {
          onUnreadChange?.(unread);
          readAllBtn.disabled = unread === 0;
          if (!items.length) {
            listEl.innerHTML = '<div class="empty" style="padding:32px 16px">还没有人 @ 你。</div>';
            return;
          }
          listEl.innerHTML = items
            .map(
              (m) => `
            <button type="button" class="mention-item ${m.read ? "" : "mention-item--unread"}"
                    data-mention-id="${m.id}" data-target="${esc(m.target_url)}">
              ${avatar(m.actor_name, m.actor_hue ?? 200, 32, m.actor_avatar_url)}
              <span class="mention-item__body">
                <span class="mention-item__top">
                  <b>${esc(m.actor_name)}</b>
                  <span class="tag">${esc(m.source_label)}</span>
                  <time>${esc(fromNow(m.created_at))}</time>
                </span>
                <span class="mention-item__preview">${esc(m.preview)}</span>
              </span>
              ${m.read ? "" : '<span class="mention-item__dot" aria-label="未读"></span>'}
            </button>`,
            )
            .join("");
        };

        try {
          const data = await api.mentions({ limit: 50 });
          render(data.items || [], data.unread || 0);
        } catch (err) {
          listEl.innerHTML = `<div class="empty">${esc(err.detail || "加载失败")}</div>`;
        }

        readAllBtn.addEventListener("click", async () => {
          try {
            const res = await api.readAllMentions();
            onUnreadChange?.(res.unread ?? 0);
            listEl.querySelectorAll(".mention-item--unread").forEach((el) => {
              el.classList.remove("mention-item--unread");
              el.querySelector(".mention-item__dot")?.remove();
            });
            readAllBtn.disabled = true;
            toast("已全部标记为已读");
          } catch (err) {
            toast(err.detail || "操作失败", "error");
          }
        });

        listEl.addEventListener("click", async (evt) => {
          const item = evt.target.closest("[data-mention-id]");
          if (!item) return;
          const id = Number(item.dataset.mentionId);
          const target = item.dataset.target || "#/";
          if (item.classList.contains("mention-item--unread")) {
            try {
              const res = await api.readMention(id);
              onUnreadChange?.(res.unread ?? 0);
            } catch { /* 跳转优先 */ }
          }
          closeModal();
          if (location.hash !== target) location.hash = target;
        });
      },
    },
  );
}
