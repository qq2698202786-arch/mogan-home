/**
 * 视图工具：转义、时间、头像、提示、弹窗、轻量 Markdown。
 *
 * 安全：所有用户内容必须经过 esc() 或 mdLite()（内部先转义），
 * 绝不把外部字符串直接拼进 innerHTML。
 */

import { renderMentionsInHtml } from "./mentions.js";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

/** 相对时间：刚刚 / 3 分钟前 / 昨天 / 日期 */
export function fromNow(iso) {
  if (!iso) return "";
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const diff = (Date.now() - then.getTime()) / 1000;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 172800) return "昨天";
  if (diff < 2592000) return `${Math.floor(diff / 86400)} 天前`;
  return then.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function clock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/**
 * 头像：有自定义头像时用图片，否则用用户名首字 + 后端给的色相。
 * 色相保证同一个人颜色稳定，自定义头像则覆盖它。
 */
export function avatar(name, hue = 0, size = 30, url = null) {
  if (url) {
    return `<span class="avatar avatar--image" style="width:${size}px;height:${size}px"><img src="${esc(url)}" alt="${esc(name)}" loading="lazy" decoding="async" /></span>`;
  }
  const ch = String(name || "?").trim().charAt(0).toUpperCase();
  const bg = `hsl(${hue} 34% 42%)`;
  return `<span class="avatar" style="background:${bg};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">${esc(ch)}</span>`;
}

/**
 * 轻量 Markdown：标题、段落、围栏代码、行内代码、粗体、链接。
 *
 * 仍然先整体转义再套结构，所以不存在注入风险。
 * 输出是**块级** HTML（<p>/<h2>/<pre>），调用方不要再用 <p> 包裹。
 */
export function mdLite(text) {
  const raw = esc(text || "");

  // 行内元素：代码 → 粗体 → 链接 → @提及 → 换行
  const inline = (line) =>
    renderMentionsInHtml(
      line
        .replace(/`([^`\n]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>'),
    ).replace(/\n/g, "<br>");

  const out = [];
  let para = [];
  let code = null; // 非 null 表示正处于围栏代码块内

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inline(para.join("\n"))}</p>`);
      para = [];
    }
  };
  const flushCode = () => {
    if (code !== null) {
      out.push(`<pre>${code.join("\n")}</pre>`);
      code = null;
    }
  };

  for (const line of raw.split("\n")) {
    if (line.trim().startsWith("```")) {
      if (code === null) {
        flushPara();
        code = [];
      } else {
        flushCode();
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      flushPara();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    para.push(line);
  }
  flushCode();
  flushPara();
  return out.join("");
}

// ── 提示 ────────────────────────────────────────────────────────────────
export function toast(message, kind = "info") {
  const host = document.getElementById("toasts");
  if (!host) return;
  const node = document.createElement("div");
  node.className = "toast" + (kind === "error" ? " toast--error" : "");
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => node.remove(), 3200);
}

// ── 弹窗 ────────────────────────────────────────────────────────────────
let closeCurrent = null;

export function closeModal() {
  if (closeCurrent) {
    closeCurrent();
    closeCurrent = null;
  }
}

/**
 * 打开一个模态框。
 * @param {string} html 内部 HTML（调用方负责转义动态内容）
 * @param {{wide?: boolean, onMount?: (root: HTMLElement) => void, onClose?: () => void}} options
 */
export function openModal(html, options = {}) {
  closeModal();
  const host = document.getElementById("modal-host");
  host.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="modal ${options.wide ? "modal--wide" : ""}" style="position:relative">
        <button class="modal__close" aria-label="关闭">×</button>
        ${html}
      </div>
    </div>`;

  const backdrop = host.firstElementChild;
  const close = () => {
    host.innerHTML = "";
    document.removeEventListener("keydown", onKey);
    closeCurrent = null;
    options.onClose?.();
  };
  const onKey = (evt) => {
    if (evt.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (evt) => {
    if (evt.target === backdrop) close();
  });
  backdrop.querySelector(".modal__close").addEventListener("click", close);

  closeCurrent = close;
  if (options.onMount) options.onMount(backdrop);
  return { close, root: backdrop };
}

export function fieldError(container, message) {
  if (!container) return;
  container.innerHTML = message ? `<div class="form-error">${esc(message)}</div>` : "";
}

/** 表单取值小工具 */
export const val = (root, selector) => root.querySelector(selector)?.value?.trim() ?? "";
export const int = (root, selector) => Number(root.querySelector(selector)?.value || 0);

/** 空状态 */
export const empty = (text) => `<div class="empty">${esc(text)}</div>`;

/** 骨架屏 */
export const skeleton = (rows = 3) => Array.from({ length: rows }, () => '<div class="skeleton"></div>').join("");