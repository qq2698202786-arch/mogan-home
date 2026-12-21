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

const SAFE_IMG_URL = /^(?:\/media\/[A-Za-z0-9._-]+|https?:\/\/[^\s"'<>]+)$/i;

/**
 * 轻量富文本 Markdown 渲染：标题、段落、引用、列表/清单、表格、分隔线、
 * 围栏代码、行内代码、粗体、斜体、删除线、链接、内联图片。
 *
 * 仍然先整体转义再套结构，且图片与链接地址都做白名单校验，不存在 XSS 注入风险。
 * 输出是**块级** HTML（<p>/<h2>/<pre>/<table> 等），调用方不要再用 <p> 包裹。
 */
export function mdLite(text, { transformInline } = {}) {
  const inline = (rawLine) => {
    const tokens = [];
    const hold = (html) => {
      tokens.push(html);
      return `\u0000T${tokens.length - 1}\u0000`;
    };
    let s = esc(rawLine || "");
    // 行内代码先占位，避免内部符号被后续规则误处理
    s = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${code}</code>`));
    // 内联图片：![说明](/media/xxx.png) 或 ![说明|50%](/media/xxx.png)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, altRaw, url) => {
      if (!SAFE_IMG_URL.test(url)) return full;
      const parts = altRaw.split("|");
      const width = parts.length > 1 && /^(?:50|75|100)%$/.test(parts[parts.length - 1].trim())
        ? parts.pop().trim()
        : "";
      const alt = parts.join("|").trim();
      const style = width ? ` style="width:${width}"` : "";
      return hold(`<img class="md-img" src="${url}" alt="${alt}" loading="lazy" decoding="async"${style} />`);
    });
    // 带文案的链接：[标题](https://...)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) =>
      hold(`<a href="${url}" target="_blank" rel="noopener">${label}</a>`),
    );
    // 裸链接
    s = s.replace(/(https?:\/\/[^\s<]+)/g, (url) =>
      hold(`<a href="${url}" target="_blank" rel="noopener">${url}</a>`),
    );
    s = s
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    s = renderMentionsInHtml(s);
    if (typeof transformInline === "function") s = transformInline(s);
    return s.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[Number(idx)]);
  };

  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块
    if (line.trim().startsWith("```")) {
      const code = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        code.push(esc(lines[i]));
        i += 1;
      }
      i += 1;
      out.push(`<pre><code>${code.join("\n")}</code></pre>`);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 分隔线
    if (/^-{3,}$/.test(line.trim())) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // 标题
    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // 引用块
    if (line.trim().startsWith(">")) {
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        q.push(inline(lines[i].replace(/^\s*>\s?/, "")));
        i += 1;
      }
      out.push(`<blockquote><p>${q.join("<br>")}</p></blockquote>`);
      continue;
    }

    // 表格
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*[-:]+[-|\s:]*$/.test(lines[i + 1])
    ) {
      const parseRow = (r) =>
        r.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${headers.map((c) => `<th>${c}</th>`).join("")}</tr></thead>` +
          `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }

    // 无序列表 / 待办清单
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*]\s+/, "");
        const task = rawItem.match(/^\[(x|X| )\]\s+(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x" ? "checked" : "";
          items.push(`<li class="md-task"><input type="checkbox" ${checked} disabled />${inline(task[2])}</li>`);
        } else {
          items.push(`<li>${inline(rawItem)}</li>`);
        }
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // 普通段落
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^-{3,}$/.test(lines[i].trim()) &&
      !/^(#{2,4})\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith(">") &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(inline(lines[i]));
      i += 1;
    }
    out.push(`<p>${para.join("<br>")}</p>`);
  }

  return out.join("");
}

/** 点击正文内联图片放大查看 */
export function openImageLightbox(src, alt = "") {
  if (!SAFE_IMG_URL.test(src || "")) return;
  const box = document.createElement("div");
  box.className = "img-lightbox";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.innerHTML = `<img src="${esc(src)}" alt="${esc(alt)}" />`;
  const close = () => {
    box.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (evt) => { if (evt.key === "Escape") close(); };
  box.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(box);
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
 * @param {{wide?: boolean, className?: string, onMount?: (root: HTMLElement) => void, onClose?: () => void}} options
 */
export function openModal(html, options = {}) {
  closeModal();
  const host = document.getElementById("modal-host");
  const cls = ["modal", options.wide ? "modal--wide" : "", options.className || ""].filter(Boolean).join(" ");
  host.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true">
      <div class="${cls}" style="position:relative">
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

// ── 返回 ────────────────────────────────────────────────────────────────
//
// 对齐莫干地球设计规范的返回按钮（参照 :9001 案例页 .sx-back）：
//   · 图标用 24 网格 1.75 线宽的 arrowL SVG，不用 "←" 字符；
//   · 文字写**目的地名称**（如「论坛」），title 写完整动作（「返回论坛」）。
//
// 行为：路由在每条历史记录上盖站内序号 mgIdx 与上一页路径 mgPrev（见 app.js
// stampHistory）。上一页正好就是按钮写的目的地时用 history.back()（保留滚动位置）；
// 否则直接跳到目的地——按钮写着哪里就去哪里。点击统一由 app.js 委托处理。

const hashPath = (hash) => String(hash || "").replace(/^#/, "").split("?")[0] || "/";

/** 上一条历史记录是否仍在本站内 */
export function canGoBack() {
  try {
    return Number(history.state?.mgIdx) > 0;
  } catch {
    return false;
  }
}

/** 上一条历史记录是否正是 href 指向的页面 */
export function previousIs(href) {
  try {
    return canGoBack() && history.state?.mgPrev === hashPath(href);
  } catch {
    return false;
  }
}

/** 规范图标 arrowL：24×24 网格、1.75 线宽、圆头圆角、跟随文字色 */
export const icoArrowL = (size = 14) =>
  `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>`;

/**
 * 返回按钮。label 是目的地名称；anyPrevious=true 时（如 404 页）不论上一页是哪里都后退。
 */
export function backLink({ href, label, title, anyPrevious = false }) {
  const mode = anyPrevious ? "any" : "parent";
  return `<a class="back-link" href="${esc(href)}" data-back="${mode}" title="${esc(title || `返回${label}`)}">${icoArrowL()}<span>${esc(label)}</span></a>`;
}

/**
 * 面包屑：上一级做成返回按钮，后面跟当前页（可截断的长标题）。
 * back = { href, label, id? }；here = 当前页文字，hereId 便于加载后回填。
 */
export function crumbs(back, here = "", hereId = "") {
  const id = hereId ? ` id="${esc(hereId)}"` : "";
  const tail = here
    ? `<span class="crumbs__sep" aria-hidden="true">/</span><span class="crumbs__here"${id}>${esc(here)}</span>`
    : "";
  return `<nav class="crumbs" aria-label="页面位置">${backLink(back)}${tail}</nav>`;
}

/** 替换当前历史记录并重新路由（删除后跳走时用：不留下一条会 404 的「上一页」） */
export function replaceRoute(hash) {
  history.replaceState(history.state, "", hash);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}