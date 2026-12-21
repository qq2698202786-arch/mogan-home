/**
 * 应用外壳：路由、状态、登录、主题、实时通知。
 *
 * 路由是 hash 式的（#/wall），好处是刷新与直接分享都不需要服务端配合，
 * 部署到任何静态主机或反向代理后面都能工作。
 */

import { api, ApiError, can, emitAppEvent, subscribeEvents } from "./api.js";
import { avatar, backLink, canGoBack, closeModal, esc, openModal, previousIs, toast } from "./ui.js";
import { c, hrefAttrs, imageUrl, list, loadContent, text } from "./content.js";
import * as views from "./views.js";
import { renderAdmin } from "./admin.js";
import { openProfileCenter } from "./profile.js";
import {
  ensureMentionCandidates,
  openMentionInbox,
  setMentionUser,
} from "./mentions.js";

// ── 状态 ────────────────────────────────────────────────────────────────
const state = {
  user: null,
  stats: null,
  unreadMentions: 0,
  eventSource: null,
  /** 离开当前视图时的清理钩子（例如关闭 WebSocket） */
  onLeave: null,
};

const viewRoot = document.getElementById("view");

// ── 主题与四套皮肤（对齐莫干地球设计规范：简约黑 / 商务蓝 / 深空黑 / 简约白）──
const THEME_KEY = "mogan.theme";
const SKIN_KEY = "mogan.skin";
const VALID_SKINS = new Set(["dark", "business", "deepspace", "light"]);

const DEFAULT_ORB_SVG = `<svg class="brand__orb" viewBox="0 0 32 32" aria-hidden="true">
  <defs>
    <radialGradient id="mgBrandOrb" cx="38%" cy="32%" r="68%">
      <stop offset="0%" stop-color="#8ae6ff"/>
      <stop offset="55%" stop-color="#2f7cff"/>
      <stop offset="100%" stop-color="#06192f"/>
    </radialGradient>
  </defs>
  <circle cx="16" cy="16" r="13.5" fill="url(#mgBrandOrb)" stroke="rgba(138,230,255,.55)" stroke-width="1"/>
  <ellipse cx="16" cy="16" rx="13" ry="5" fill="none" stroke="rgba(255,255,255,.35)" stroke-width=".9" transform="rotate(-18 16 16)"/>
  <circle cx="16" cy="16" r="6.5" fill="none" stroke="rgba(255,255,255,.28)" stroke-width=".9"/>
</svg>`;

function applySkin(skin) {
  const key = VALID_SKINS.has(skin) ? skin : "dark";
  const theme = key === "light" ? "light" : "dark";
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  if (key === "business" || key === "deepspace") {
    root.setAttribute("data-skin", key);
  } else {
    root.removeAttribute("data-skin");
  }
  try {
    localStorage.setItem(SKIN_KEY, key);
    localStorage.setItem(THEME_KEY, theme);
  } catch { /* ignore storage errors */ }
  document.querySelectorAll("#skin-menu [data-skin-choice]").forEach((btn) => {
    btn.setAttribute("aria-checked", String(btn.dataset.skinChoice === key));
  });
}

function initTheme() {
  let savedSkin = null;
  let savedTheme = null;
  try {
    savedSkin = localStorage.getItem(SKIN_KEY);
    savedTheme = localStorage.getItem(THEME_KEY);
  } catch { /* ignore */ }
  const initial = VALID_SKINS.has(savedSkin) ? savedSkin : savedTheme === "light" ? "light" : "dark";
  applySkin(initial);

  const toggle = document.getElementById("theme-toggle");
  const menu = document.getElementById("skin-menu");
  if (!toggle) return;

  if (!menu) {
    toggle.addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applySkin(next);
    });
    return;
  }

  const setOpen = (open) => {
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };

  toggle.addEventListener("click", (evt) => {
    evt.stopPropagation();
    setOpen(menu.hidden);
  });

  menu.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-skin-choice]");
    if (!btn) return;
    applySkin(btn.dataset.skinChoice);
    setOpen(false);
  });

  document.addEventListener("click", (evt) => {
    if (!menu.hidden && !evt.target.closest("#skin-pick")) setOpen(false);
  });
  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape" && !menu.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });
}

// ── 页面外壳：品牌、导航、页脚（内容来自管理台） ─────────────────────────
const NAV_ROUTES = ["home", "feed", "chat", "broadcast"];

const baseTitle = () => `${c("site.name", "莫干地球之家")} · ${c("site.name_en", "Mogan Earth Home")}`;

function paintShell() {
  document.getElementById("brand-name").textContent = c("site.name", "莫干地球之家");
  document.getElementById("brand-sub").textContent = c("site.name_en", "Mogan Earth Home");
  const seal = document.getElementById("brand-seal");
  const logo = imageUrl(c("site.logo"));
  seal.classList.toggle("brand__seal--image", Boolean(logo));
  seal.innerHTML = logo ? `<img src="${esc(logo)}" alt="" />` : DEFAULT_ORB_SVG;
  document.getElementById("meta-description").setAttribute("content", c("site.description"));
  document.querySelector(".brand")?.setAttribute("aria-label", `${c("site.name")} · 返回首页`);

  for (const key of NAV_ROUTES) {
    const link = document.querySelector(`#nav a[data-route="${key}"]`);
    if (link) link.innerHTML = `${text(`nav.${key}`)}<small>${text(`nav.${key}_en`)}</small>`;
  }

  document.getElementById("footer-credit").innerHTML = text("site.footer", { year: new Date().getFullYear() });
  document.getElementById("footer-links").innerHTML = list("site.footer_links")
    .map((l) => `<span aria-hidden="true">·</span><a ${hrefAttrs(l.href)}>${esc(l.label)}</a>`)
    .join("");
}

// ── 顶栏 ────────────────────────────────────────────────────────────────
function paintOnline(count) {
  const node = document.getElementById("online-count");
  if (node && count !== undefined) node.textContent = String(count);
}

function paintMentions() {
  const slot = document.getElementById("mention-slot");
  if (!slot) return;
  if (!state.user) {
    slot.innerHTML = "";
    return;
  }
  const n = state.unreadMentions || 0;
  slot.innerHTML = `
    <button class="icon-btn mention-bell" id="mention-btn" title="@ 提到我的" aria-label="@ 提到我的">
      <span aria-hidden="true" style="font-weight:750;font-size:14.5px;line-height:1">@</span>
      ${n > 0 ? `<span class="mention-bell__badge">${n > 99 ? "99+" : n}</span>` : ""}
    </button>`;
  document.getElementById("mention-btn").onclick = () =>
    openMentionInbox({
      onUnreadChange(next) {
        state.unreadMentions = next;
        paintMentions();
      },
    });
}

async function syncGamesNav() {
  const link = document.getElementById("nav-games");
  const mobLink = document.getElementById("mob-nav-games");
  if (!state.user) {
    if (link) link.hidden = true;
    if (mobLink) mobLink.classList.add("is-locked");
    return;
  }
  try {
    const res = await api.games();
    if (link) link.hidden = !res?.enabled;
    if (mobLink) mobLink.classList.toggle("is-locked", !res?.enabled);
  } catch {
    if (link) link.hidden = true;
  }
}

async function syncMentionsForUser() {
  setMentionUser(state.user);
  syncGamesNav();
  if (!state.user) {
    state.unreadMentions = 0;
    paintMentions();
    return;
  }
  paintMentions();
  try {
    const [, data] = await Promise.all([
      ensureMentionCandidates(state.user),
      api.mentions({ unread_only: true, limit: 1 }),
    ]);
    state.unreadMentions = data?.unread ?? 0;
  } catch {
    /* 不阻塞主流程 */
  }
  paintMentions();
}

function paintUser() {
  // 管理入口只对管理员 / 超级管理员出现；版主与普通成员看不到这个导航项
  const adminLink = document.getElementById("nav-admin");
  if (adminLink) adminLink.hidden = !can(state.user, "console");
  paintMentions();

  const slot = document.getElementById("user-slot");
  if (!state.user) {
    slot.innerHTML = `<button class="btn btn--sm" id="login-entry">登录</button>`;
    document.getElementById("login-entry").onclick = () => openAuth("login");
    return;
  }
  const u = state.user;
  const roleBadge =
    u.role !== "member"
      ? `<span class="user-pill__role">${{ superadmin: "SUPER", admin: "ADMIN" }[u.role] || "MOD"}</span>`
      : "";
  slot.innerHTML = `
    <button class="user-pill" id="user-menu" type="button" title="${esc(u.display_name)} (@${esc(u.username)})">
      ${avatar(u.display_name, u.avatar_hue, 26, u.avatar_url)}
      <span class="user-pill__name">${esc(u.display_name)}</span>
      ${roleBadge}
    </button>`;
  document.getElementById("user-menu").onclick = () =>
    openProfileCenter(state.user, {
      onChange(user) {
        state.user = user;
        paintUser();
        route();
      },
      onChangePassword: openPasswordForm,
      onLogout() {
        state.user = null;
        state.unreadMentions = 0;
        setMentionUser(null);
        syncGamesNav();
        paintUser();
        startEvents();
        toast("已退出");
        route();
      },
    });
}

function openPasswordForm() {
  openModal(
    `<h2>修改口令</h2>
     <p class="modal__sub">修改后所有设备都需要重新登录。</p>
     <div style="display:flex;flex-direction:column;gap:12px">
       <div class="field"><label for="p-old">原口令</label><input class="input" type="password" id="p-old" autocomplete="current-password" /></div>
       <div class="field"><label for="p-new">新口令（至少 8 位）</label><input class="input" type="password" id="p-new" autocomplete="new-password" /></div>
     </div>
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px">
       <button class="btn" data-close>取消</button>
       <button class="btn btn--primary" id="p-submit">确认修改</button>
     </div>`,
    {
      onMount(view) {
        view.querySelector("[data-close]").onclick = () => view.querySelector(".modal__close").click();
        view.querySelector("#p-submit").addEventListener("click", async () => {
          const oldPwd = view.querySelector("#p-old").value;
          const newPwd = view.querySelector("#p-new").value;
          try {
            const res = await fetch("/api/auth/password", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ old_password: oldPwd, new_password: newPwd }),
            });
            const data = await res.json();
            if (!res.ok) throw new ApiError(res.status, data.detail);
            toast("口令已更新，请重新登录");
            state.user = null;
            paintUser();
            closeModal();
          } catch (err) {
            toast(err.detail || "修改失败", "error");
          }
        });
      },
    },
  );
}

// ── 登录 / 注册 ─────────────────────────────────────────────────────────
const AUTH_EYE_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>`;
const AUTH_EYE_OFF_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94"/><path d="M1 1l22 22"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a21.6 21.6 0 0 1-3.17 4.49"/></svg>`;
const AUTH_ORBIT_SVG = `<svg width="84" height="84" viewBox="0 0 88 88" fill="none" aria-hidden="true"><circle cx="44" cy="44" r="34" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="3 4"/><circle cx="44" cy="44" r="22" stroke="currentColor" stroke-opacity="0.35"/><ellipse cx="44" cy="44" rx="34" ry="13" transform="rotate(-24 44 44)" stroke="currentColor" stroke-opacity="0.58"/><circle cx="44" cy="44" r="5" fill="currentColor"/><circle cx="72" cy="31" r="3" fill="var(--bamboo)"/></svg>`;

function openAuth(mode = "login") {
  const initialMode = mode === "register" ? "register" : "login";
  const isLogin = initialMode === "login";
  openModal(
    `<div class="auth-split">
       <aside class="auth-split__brand">
         <div class="auth-split__id">
           <span class="auth-mark" aria-hidden="true">莫</span>
           <span>莫干地球之家</span>
         </div>
         <div class="auth-split__visual">
           <div class="auth-split__orbit">${AUTH_ORBIT_SVG}</div>
           <h3>一个账号，<br/>连通网页与终端。</h3>
           <p>登录后即可发布动态、参与地图聊天室、进入娱乐中心，并与微信小程序和 SSH 共享同一身份。</p>
         </div>
         <div class="auth-split__meta">
           <span class="auth-split__coord"><span class="auth-split__dot"></span>30.6°N · 119.9°E MOGANSHAN</span>
           <span>网页 · 小程序 · SSH 终端通用</span>
         </div>
       </aside>
       <section class="auth-split__form">
         <div class="auth-split__head">
           <h2 id="auth-heading">${isLogin ? '欢迎回家 <span class="serif-em muted">Welcome</span>' : '加入莫干地球 <span class="serif-em muted">Join us</span>'}</h2>
           <p class="auth-split__sub" id="auth-sub">${isLogin ? "使用你的团队门户账号继续" : "创建新成员账号，即刻进入客厅"}</p>
         </div>
         <div class="auth-utabs" role="tablist">
           <button type="button" role="tab" aria-selected="${isLogin}" data-tab="login">登录</button>
           <button type="button" role="tab" aria-selected="${!isLogin}" data-tab="register">新成员注册</button>
         </div>
         <div id="auth-login" style="display:${isLogin ? "block" : "none"}">
           <div class="auth-stack">
             <div class="field">
               <label for="l-user">用户名</label>
               <input class="input auth-input" id="l-user" placeholder="输入门户用户名" autocomplete="username" />
             </div>
             <div class="field">
               <label for="l-pass">口令 <span class="auth-hint">Enter 登录</span></label>
               <div class="auth-pass-wrap">
                 <input class="input auth-input auth-input--pass" type="password" id="l-pass" placeholder="输入登录口令" autocomplete="current-password" />
                 <button type="button" class="auth-eye" data-eye="#l-pass" aria-label="显示或隐藏口令">${AUTH_EYE_SVG}</button>
               </div>
             </div>
             <div class="auth-err" id="l-err" role="alert"></div>
             <button type="button" class="btn btn--primary auth-cta" id="l-submit">登录门户</button>
           </div>
         </div>
         <div id="auth-register" style="display:${!isLogin ? "block" : "none"}">
           <div class="auth-stack">
             <div class="field">
               <label for="r-user">用户名 <span class="auth-hint">字母数字，2–32 位</span></label>
               <input class="input auth-input" id="r-user" placeholder="例如 linche" autocomplete="username" />
             </div>
             <div class="field">
               <label for="r-name">显示名</label>
               <input class="input auth-input" id="r-name" placeholder="同事看到的名字" />
             </div>
             <div class="field">
               <label for="r-pass">口令 <span class="auth-hint">至少 8 位</span></label>
               <div class="auth-pass-wrap">
                 <input class="input auth-input auth-input--pass" type="password" id="r-pass" placeholder="设置登录口令" autocomplete="new-password" />
                 <button type="button" class="auth-eye" data-eye="#r-pass" aria-label="显示或隐藏口令">${AUTH_EYE_SVG}</button>
               </div>
             </div>
             <div class="auth-err" id="r-err" role="alert"></div>
             <button type="button" class="btn btn--primary auth-cta" id="r-submit">注册并登录</button>
           </div>
         </div>
         <div class="auth-split__foot">
           <span>忘记口令？请联系团队管理员重置</span>
           <span class="mono">TLS · HTTPS</span>
         </div>
       </section>
     </div>`,
    {
      className: "modal--auth",
      onMount(view) {
        const tabs = view.querySelectorAll("[data-tab]");
        const heading = view.querySelector("#auth-heading");
        const sub = view.querySelector("#auth-sub");
        const loginBox = view.querySelector("#auth-login");
        const regBox = view.querySelector("#auth-register");
        const lErr = view.querySelector("#l-err");
        const rErr = view.querySelector("#r-err");

        const setErr = (el, msg) => {
          if (!el) return;
          el.textContent = msg || "";
          el.classList.toggle("is-show", Boolean(msg));
        };

        tabs.forEach((tab) => {
          tab.addEventListener("click", () => {
            const name = tab.dataset.tab;
            const toLogin = name === "login";
            tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
            loginBox.style.display = toLogin ? "block" : "none";
            regBox.style.display = toLogin ? "none" : "block";
            heading.innerHTML = toLogin
              ? '欢迎回家 <span class="serif-em muted">Welcome</span>'
              : '加入莫干地球 <span class="serif-em muted">Join us</span>';
            sub.textContent = toLogin ? "使用你的团队门户账号继续" : "创建新成员账号，即刻进入客厅";
            setErr(lErr, "");
            setErr(rErr, "");
            view.querySelector(toLogin ? "#l-user" : "#r-user")?.focus();
          });
        });

        view.querySelectorAll("[data-eye]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const input = view.querySelector(btn.dataset.eye);
            if (!input) return;
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            btn.innerHTML = show ? AUTH_EYE_OFF_SVG : AUTH_EYE_SVG;
            input.focus();
          });
        });

        const afterAuth = async (user) => {
          state.user = user;
          await syncMentionsForUser();
          paintUser();
          startEvents();
          view.querySelector(".modal__close")?.click();
          toast(`欢迎，${user.display_name}`);
          route();
        };

        const lSubmit = view.querySelector("#l-submit");
        lSubmit.addEventListener("click", async () => {
          const username = view.querySelector("#l-user").value.trim();
          const password = view.querySelector("#l-pass").value;
          if (!username || !password) {
            setErr(lErr, "请填写用户名和口令");
            return toast("请填写用户名和口令", "error");
          }
          setErr(lErr, "");
          lSubmit.disabled = true;
          lSubmit.textContent = "登录中…";
          try {
            await afterAuth(await api.login(username, password));
          } catch (err) {
            const msg = err.detail || "登录失败";
            setErr(lErr, msg);
            toast(msg, "error");
            lSubmit.disabled = false;
            lSubmit.textContent = "登录门户";
          }
        });

        const rSubmit = view.querySelector("#r-submit");
        rSubmit.addEventListener("click", async () => {
          const payload = {
            username: view.querySelector("#r-user").value.trim(),
            display_name: view.querySelector("#r-name").value.trim(),
            password: view.querySelector("#r-pass").value,
          };
          if (!payload.username || !payload.display_name || !payload.password) {
            setErr(rErr, "请填写完整信息");
            return toast("请填写完整", "error");
          }
          setErr(rErr, "");
          rSubmit.disabled = true;
          rSubmit.textContent = "注册中…";
          try {
            await api.register(payload);
            await afterAuth(await api.login(payload.username, payload.password));
          } catch (err) {
            const msg = err.detail || "注册失败";
            setErr(rErr, msg);
            toast(msg, "error");
            rSubmit.disabled = false;
            rSubmit.textContent = "注册并登录";
          }
        });

        view.querySelector(isLogin ? "#l-user" : "#r-user")?.focus();
        loginBox.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter") lSubmit.click();
        });
        regBox.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter") rSubmit.click();
        });
      },
    },
  );
}

// ── 路由 ────────────────────────────────────────────────────────────────
async function redirectRoute(targetHash) {
  location.replace(targetHash);
}

async function resolveLegacyThread(root, params) {
  try {
    const res = await api.postByThread(params.id);
    if (res?.post_id) {
      location.replace(`#/feed/p/${res.post_id}`);
      return;
    }
  } catch {
    /* 若历史主题未同步，回退到旧渲染 */
  }
  return views.renderThread(root, params, { user: state.user, openAuth });
}

const ROUTES = [
  { re: /^\/?$/, view: views.renderHome, nav: "home" },
  { re: /^\/updates\/([^/]+)$/, view: views.renderUpdate, nav: "home", keys: ["slug"] },
  { re: /^\/feed$/, view: views.renderFeed, nav: "feed" },
  { re: /^\/feed\/p\/(\d+)$/, view: views.renderPost, nav: "feed", keys: ["id"] },
  { re: /^\/wall$/, view: () => redirectRoute("#/feed?tab=short"), nav: "feed" },
  { re: /^\/forum$/, view: () => redirectRoute("#/feed?tab=article"), nav: "feed" },
  { re: /^\/forum\/c\/([^/]+)$/, view: (_r, p) => redirectRoute(`#/feed?category=${encodeURIComponent(p.slug)}`), nav: "feed", keys: ["slug"] },
  { re: /^\/forum\/t\/(\d+)$/, view: resolveLegacyThread, nav: "feed", keys: ["id"] },
  { re: /^\/chat$/, view: views.renderChat, nav: "chat" },
  { re: /^\/games$/, view: views.renderGames, nav: "games" },
  // 正在玩的游戏有自己的地址：浏览器 / 手势「返回」回到大厅，而不是直接离开娱乐页
  { re: /^\/games\/([^/]+)$/, view: views.renderGames, nav: "games", keys: ["id"] },
  { re: /^\/broadcast$/, view: views.renderBroadcast, nav: "broadcast" },
  { re: /^\/about$/, view: () => redirectRoute("#/?focus=gallery"), nav: "home" },
  { re: /^\/admin$/, view: renderAdmin, nav: "admin" },
];

function currentPath() {
  // 去掉 query（如 #/admin?tab=wall）：路由只认路径，参数由视图自己读
  const raw = location.hash.replace(/^#/, "").split("?")[0];
  return raw || "/";
}

function paintNav(name) {
  document.querySelectorAll("#nav a").forEach((a) => {
    if (a.dataset.route === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  const mobKey = name === "broadcast" || name === "admin" ? "more" : name;
  document.querySelectorAll("#mob-tabbar [data-mob-route]").forEach((el) => {
    if (el.dataset.mobRoute === mobKey) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
}

// ── 移动端「更多」底部抽屉 ───────────────────────────────────────────────
function closeMobMore() {
  const sheet = document.getElementById("mob-more-sheet");
  const btn = document.getElementById("mob-more-btn");
  if (sheet) sheet.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function openMobMore() {
  const sheet = document.getElementById("mob-more-sheet");
  const body = document.getElementById("mob-more-body");
  const btn = document.getElementById("mob-more-btn");
  if (!sheet || !body) return;

  const curSkin = (() => {
    try { return localStorage.getItem(SKIN_KEY) || "dark"; } catch { return "dark"; }
  })();
  const u = state.user;
  const skins = [
    ["dark", "简约黑", "#000000", "#2ee0ff"],
    ["business", "商务蓝", "#041224", "#3d93ff"],
    ["deepspace", "深空黑", "#050a14", "#38bdf8"],
    ["light", "简约白", "#f3f6f7", "#166078"],
  ];

  body.innerHTML = `
    <div class="mob-sheet__group">
      ${
        u
          ? `<button type="button" class="mob-sheet__item" id="mob-open-profile">
               ${avatar(u.display_name, u.avatar_hue, 32, u.avatar_url)}
               <span class="mob-sheet__txt"><strong>${esc(u.display_name)}</strong><small>@${esc(u.username)} · 个人资料与口令</small></span>
               <span class="muted">→</span>
             </button>`
          : `<button type="button" class="mob-sheet__item" id="mob-open-login">
               <span class="mob-sheet__ico">👤</span>
               <span class="mob-sheet__txt"><strong>登录 / 注册</strong><small>用莫干地球门户账号登录</small></span>
               <span class="muted">→</span>
             </button>`
      }
      <a class="mob-sheet__item" href="#/broadcast" id="mob-go-broadcast">
        <span class="mob-sheet__ico">📢</span>
        <span class="mob-sheet__txt"><strong>广播通知</strong><small>团队公告与订阅渠道</small></span>
        <span class="muted">→</span>
      </a>
      <a class="mob-sheet__item" href="#/?focus=gallery" id="mob-go-gallery">
        <span class="mob-sheet__ico">🔥</span>
        <span class="mob-sheet__txt"><strong>攻坚营影像墙</strong><small>时空智能攻坚营与团队相册</small></span>
        <span class="muted">→</span>
      </a>
      ${
        can(u, "console")
          ? `<a class="mob-sheet__item" href="#/admin" id="mob-go-admin">
               <span class="mob-sheet__ico">⚙</span>
               <span class="mob-sheet__txt"><strong>管理台</strong><small>影像墙、动态、成员与站点设置</small></span>
               <span class="muted">→</span>
             </a>`
          : ""
      }
    </div>
    <div class="mob-sheet__label">皮肤主题</div>
    <div class="mob-skin-grid">
      ${skins
        .map(
          ([k, label, bg, accent]) => `
        <button type="button" class="mob-skin-btn${curSkin === k ? " is-active" : ""}" data-mob-skin="${k}">
          <span class="skin-sw" style="background:${bg}"><b style="background:${accent}"></b></span>
          <span>${label}</span>
        </button>`,
        )
        .join("")}
    </div>`;

  body.querySelector("#mob-open-profile")?.addEventListener("click", () => {
    closeMobMore();
    document.getElementById("user-menu")?.click();
  });
  body.querySelector("#mob-open-login")?.addEventListener("click", () => {
    closeMobMore();
    openAuth("login");
  });
  body.querySelectorAll("a.mob-sheet__item").forEach((a) => {
    a.addEventListener("click", () => closeMobMore());
  });
  body.querySelectorAll("[data-mob-skin]").forEach((b) => {
    b.addEventListener("click", () => {
      applySkin(b.dataset.mobSkin);
      body.querySelectorAll("[data-mob-skin]").forEach((x) =>
        x.classList.toggle("is-active", x.dataset.mobSkin === b.dataset.mobSkin),
      );
    });
  });

  sheet.hidden = false;
  if (btn) btn.setAttribute("aria-expanded", "true");
}

function initMobNav() {
  document.getElementById("mob-more-btn")?.addEventListener("click", () => {
    const sheet = document.getElementById("mob-more-sheet");
    if (sheet?.hidden) openMobMore();
    else closeMobMore();
  });
  document.getElementById("mob-more-close")?.addEventListener("click", closeMobMore);
  document.getElementById("mob-more-sheet")?.addEventListener("click", (evt) => {
    if (evt.target.id === "mob-more-sheet") closeMobMore();
  });
  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") closeMobMore();
  });
}

/**
 * 给当前历史记录盖上站内序号 mgIdx 与上一页路径 mgPrev，供返回按钮判断。
 * 历史栈是线性的：某条记录之前的记录永远不变，所以 mgPrev 在前进 / 后退 / 刷新后依然准确。
 */
let lastIdx = -1;
let lastPath = null;
function stampHistory(path) {
  const current = history.state;
  if (current && Number.isInteger(current.mgIdx)) {
    lastIdx = current.mgIdx; // 前进 / 后退 / 刷新回到已有记录
  } else {
    lastIdx += 1;
    try {
      history.replaceState({ ...(current || {}), mgIdx: lastIdx, mgPrev: lastPath }, "", location.href);
    } catch { /* 极少数环境禁用 history API：退化为始终直接跳转 */ }
  }
  lastPath = path;
}

/** 返回按钮：上一页正是按钮写的目的地才 history.back()，否则按 href 直接去目的地 */
function onBackClick(evt) {
  const link = evt.target.closest?.("a[data-back]");
  if (!link || evt.defaultPrevented || evt.button !== 0) return;
  if (evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return; // 新标签页打开等，交给浏览器
  const back = link.dataset.back === "any" ? canGoBack() : previousIs(link.getAttribute("href"));
  if (back) {
    evt.preventDefault();
    history.back();
  }
}

async function route() {
  const path = currentPath();
  stampHistory(path);

  // 离开上一个视图：清理定时器/连接
  if (typeof state.onLeave === "function") {
    try { state.onLeave(); } catch { /* 忽略清理异常 */ }
  }
  state.onLeave = null;

  const matched = ROUTES.map((r) => ({ r, m: path.match(r.re) })).find((x) => x.m);

  if (!matched) {
    viewRoot.innerHTML = `
      <div class="page-head"><div><h1>页面不存在</h1><p>链接可能已经失效。</p></div></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        ${canGoBack() ? backLink({ href: "#/", label: "上一页", anyPrevious: true }) : ""}
        <a class="btn" href="#/">回到首页</a>
      </div>`;
    paintNav("");
    return;
  }

  const { r, m } = matched;
  const params = {};
  (r.keys || []).forEach((key, index) => {
    params[key] = decodeURIComponent(m[index + 1] ?? "");
  });

  paintNav(r.nav);
  // 聊天室是"整屏应用"式布局，底部留白收紧，让对话区吃满高度
  viewRoot.classList.toggle("main--chat", r.nav === "chat");
  document.title = baseTitle();
  viewRoot.innerHTML = "";

  const ctx = {
    user: state.user,
    stats: state.stats,
    paintOnline,
    openAuth,
    set onLeave(fn) { state.onLeave = fn; },
    get onLeave() { return state.onLeave; },
  };

  try {
    await r.view(viewRoot, params, ctx);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      openAuth();
    } else {
      viewRoot.innerHTML = `<div class="empty">${esc(err.detail || err.message || "出错了")}</div>`;
    }
  }

  window.scrollTo(0, 0);
}

// ── 实时通知 ────────────────────────────────────────────────────────────
function startEvents() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  const kinds = ["broadcast", "update.published", "wall.post", "wall.like", "wall.remove", "post.created", "site.content", "mention"];
  state.eventSource = subscribeEvents(kinds, (kind, payload) => {
    if (kind === "broadcast") {
      showBanner(payload);
      toast(`📢 ${payload.title}`);
    } else if (kind === "mention") {
      state.unreadMentions = (state.unreadMentions || 0) + 1;
      paintMentions();
      toast(`@ ${payload.actor_name} 在${payload.source_label || "门户"}提到了你`);
    } else if (kind === "site.content") {
      // 管理员改了页面内容：重新拉取并重绘。管理台自己不重绘，免得打断正在编辑的表单
      loadContent()
        .then(() => {
          paintShell();
          if (!currentPath().startsWith("/admin")) route();
        })
        .catch(() => {});
      return;
    } else if (kind === "update.published") {
      toast(`新版本发布：${payload.title}`);
      if (currentPath() === "/") route();
    }
    // 其余事件转交给当前视图（留言墙会让新云飘进来、点赞的云长大）
    emitAppEvent(kind, payload);
  });
}

function showBanner(payload) {
  const host = document.getElementById("view");
  if (!host) return;
  const existing = document.getElementById("live-banner");
  existing?.remove();
  const node = document.createElement("div");
  node.id = "live-banner";
  node.className = "banner";
  node.dataset.level = payload.level || "info";
  node.innerHTML = `<strong>${esc(payload.title)}</strong><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(payload.body)}</span>
    <button class="btn btn--sm btn--ghost" aria-label="关闭">×</button>`;
  node.querySelector("button").onclick = () => node.remove();
  host.insertBefore(node, host.firstChild);
  setTimeout(() => node.remove(), 20000);
}

// ── 启动 ────────────────────────────────────────────────────────────────
async function boot() {
  initTheme();
  initMobNav();
  try {
    await loadContent();
  } catch { /* 与页面同源，失败极少见；此时文案为空但功能照常可用 */ }
  paintShell();

  try {
    state.user = await api.me();
  } catch {
    state.user = null;
  }
  await syncMentionsForUser();
  paintUser();

  try {
    const stats = await api.stats();
    state.stats = stats;
    paintOnline(stats.online);
  } catch { /* 概况失败不阻塞 */ }

  window.addEventListener("hashchange", route);
  document.addEventListener("click", onBackClick);
  await route();
  startEvents();

  // 每 60 秒刷新在线数（轻量，不需要 WS）
  setInterval(async () => {
    try {
      const stats = await api.stats();
      paintOnline(stats.online);
    } catch { /* 忽略 */ }
  }, 60000);
}

boot();