/**
 * 页面内容：管理台可改的文案与图片。
 *
 * 默认值只在服务端（app/services/content.py）维护一份；这里只负责取值与渲染。
 * 启动时拉一次 /api/content，管理员保存后服务端推送 site.content 事件，
 * 已打开的页面重新拉取并重绘。
 */

import { esc } from "./ui.js";

let store = {};

export async function loadContent() {
  const res = await fetch("/api/content", { credentials: "same-origin" });
  if (!res.ok) throw new Error(`content ${res.status}`);
  store = (await res.json()).values || {};
  return store;
}

/** 原始值（字符串或列表）；缺失时返回 fallback */
export const c = (key, fallback = "") => store[key] ?? fallback;

/** 列表字段 */
export const list = (key) => (Array.isArray(store[key]) ? store[key] : []);

/** 纯文本，已转义；{name} 占位符按 vars 替换 */
export function text(key, vars) {
  let value = String(c(key));
  if (vars) value = value.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return esc(value);
}

/**
 * 带行内标记的文本 → 安全 HTML。先整体转义，再还原两种标记：
 *   *强调*  → <em class=emClass>（标题里用于渐变高亮）
 *   `代码`  → <code class="mono">
 * 换行 → <br>。转义在前，所以运营写的 < > 永远不会变成标签。
 */
export function rich(value, { em = "" } = {}) {
  const emOpen = em ? `<em class="${em}">` : "<em>";
  return esc(String(value ?? ""))
    .replace(/`([^`\n]+)`/g, '<code class="mono">$1</code>')
    .replace(/\*([^*\n]+)\*/g, `${emOpen}$1</em>`)
    .replace(/\n/g, "<br>");
}

export const html = (key, opts) => rich(c(key), opts);

/**
 * 链接属性。站外链接新窗口打开；服务端已拒绝 javascript: 等协议，
 * 这里再兜一层，防止旧数据或手工改库。
 */
export function hrefAttrs(href) {
  const safe = /^(#\/|\/|https?:\/\/)/.test(href || "") ? href : "#/";
  const external = /^https?:\/\//.test(safe) || /^\/(api|feed|media)\b/.test(safe);
  return `href="${esc(safe)}"${external ? ' target="_blank" rel="noopener"' : ""}`;
}

/** 图片地址：只放行本站媒体与 https */
export const imageUrl = (src) => (/^(\/media\/|https:\/\/)/.test(src || "") ? src : "");
