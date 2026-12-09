/**
 * 论坛所见即所得富文本编辑器（WYSIWYG，零外部依赖）。
 *
 * 设计原则：
 *   · 编辑时所见即所得（飞书 / Word 风格），不暴露 ** / ## 语法符号；
 *   · 提交时序列化为干净的 Markdown 落库，复用 mdLite 渲染，天然免疫存储型 XSS，
 *     同时与现有论坛帖子、全文搜索、@提及 100% 兼容；
 *   · 支持上传图片、拖拽插图与 Ctrl+V 粘贴截图（经 /api/forum/media 存到 data/media）；
 *   · 点击正文图片可切换 50% / 75% / 100% 宽度或删除。
 */

import { esc, mdLite, toast } from "./ui.js";

const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

let sharedImgBar = null;
let selectedImg = null;
let selectedImgOnChange = null;

function ensureImgBar() {
  if (sharedImgBar && document.body.contains(sharedImgBar)) return sharedImgBar;
  sharedImgBar = document.createElement("div");
  sharedImgBar.className = "rt-imgbar";
  sharedImgBar.hidden = true;
  sharedImgBar.innerHTML = `
    <button type="button" data-size="50%">50%</button>
    <button type="button" data-size="75%">75%</button>
    <button type="button" data-size="100%">100%</button>
    <button type="button" data-del="1" class="rt-imgbar__danger">删除</button>`;
  sharedImgBar.addEventListener("mousedown", (e) => e.preventDefault());
  sharedImgBar.addEventListener("click", (evt) => {
    const btn = evt.target.closest("button");
    if (!btn || !selectedImg) return;
    const notify = selectedImgOnChange;
    if (btn.dataset.del) {
      selectedImg.remove();
      clearSelectedImg();
    } else if (btn.dataset.size) {
      selectedImg.style.width = btn.dataset.size;
      selectedImg.dataset.width = btn.dataset.size;
    }
    notify?.();
  });
  document.body.appendChild(sharedImgBar);
  return sharedImgBar;
}

function clearSelectedImg() {
  selectedImg?.classList.remove("is-selected");
  selectedImg = null;
  selectedImgOnChange = null;
  if (sharedImgBar) sharedImgBar.hidden = true;
}

/** 将编辑器 DOM 干净地序列化为 Markdown 文本 */
export function htmlToMarkdown(root) {
  const walk = (node) => {
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();

    // @提及芯片还原为不可变的 @username
    if (tag === "span" && node.dataset.mention) {
      return `@${node.dataset.mention}`;
    }
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n---\n\n";
    if (tag === "img") {
      const src = node.getAttribute("src") || "";
      if (!src) return "";
      const rawAlt = (node.getAttribute("alt") || "图片").replace(/[\[\]|]/g, "").trim() || "图片";
      const w = node.dataset.width || node.style.width || "";
      const widthTag = /^(?:50|75|100)%$/.test(w) && w !== "100%" ? `|${w}` : "";
      return `\n![${rawAlt}${widthTag}](${src})\n\n`;
    }

    const inner = [...node.childNodes].map(walk).join("");
    if (tag === "strong" || tag === "b") {
      const trimmed = inner.trim();
      return trimmed ? `**${trimmed}**` : "";
    }
    if (tag === "em" || tag === "i") {
      const trimmed = inner.trim();
      return trimmed ? `*${trimmed}*` : "";
    }
    if (tag === "del" || tag === "s" || tag === "strike") {
      const trimmed = inner.trim();
      return trimmed ? `~~${trimmed}~~` : "";
    }
    if (tag === "code" && node.parentElement?.tagName.toLowerCase() !== "pre") {
      return inner ? `\`${inner.replace(/`/g, "'")}\`` : "";
    }
    if (tag === "pre") {
      const code = (node.textContent || "").replace(/\r\n/g, "\n").replace(/\n$/, "");
      return `\n\`\`\`\n${code}\n\`\`\`\n\n`;
    }
    if (tag === "a") {
      const href = (node.getAttribute("href") || "").trim();
      const label = inner.trim() || href;
      if (!/^https?:\/\//i.test(href)) return label;
      return `[${label}](${href})`;
    }
    if (tag === "h2") return inner.trim() ? `## ${inner.trim()}\n\n` : "";
    if (tag === "h3") return inner.trim() ? `### ${inner.trim()}\n\n` : "";
    if (tag === "h4") return inner.trim() ? `#### ${inner.trim()}\n\n` : "";
    if (tag === "blockquote") {
      const lines = inner.trim().split("\n").filter((l, idx, arr) => l.trim() || (idx > 0 && idx < arr.length - 1));
      return lines.length ? lines.map((l) => `> ${l.trim()}`).join("\n") + "\n\n" : "";
    }
    if (tag === "ul") {
      const lines = [...node.children]
        .filter((el) => el.tagName.toLowerCase() === "li")
        .map((li) => {
          const cb = li.querySelector('input[type="checkbox"]');
          const text = [...li.childNodes]
            .filter((n) => n !== cb)
            .map(walk)
            .join("")
            .replace(/\n+/g, " ")
            .trim();
          if (cb) return `- [${cb.checked ? "x" : " "}] ${text}`;
          return text ? `- ${text}` : "";
        })
        .filter(Boolean);
      return lines.length ? lines.join("\n") + "\n\n" : "";
    }
    if (tag === "ol") {
      const lines = [...node.children]
        .filter((el) => el.tagName.toLowerCase() === "li")
        .map((li, idx) => {
          const text = walk(li).replace(/\n+/g, " ").trim();
          return text ? `${idx + 1}. ${text}` : "";
        })
        .filter(Boolean);
      return lines.length ? lines.join("\n") + "\n\n" : "";
    }
    if (tag === "table") {
      const trs = [...node.querySelectorAll("tr")];
      if (!trs.length) return "";
      const rows = trs
        .map((tr) =>
          [...tr.children].map((cell) => walk(cell).replace(/\|/g, "\\|").replace(/\n+/g, " ").trim() || " "),
        )
        .filter((r) => r.length);
      if (!rows.length) return "";
      const cols = Math.max(...rows.map((r) => r.length));
      const pad = (r) => Array.from({ length: cols }, (_, i) => r[i] ?? " ");
      const head = pad(rows[0]);
      const sep = Array.from({ length: cols }, () => "---");
      const body = rows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`).join("\n");
      return `| ${head.join(" | ")} |\n| ${sep.join(" | ")} |${body ? "\n" + body : ""}\n\n`;
    }
    if (tag === "p" || tag === "div") {
      const trimmed = inner.replace(/\u00A0/g, " ").trim();
      return trimmed ? `${trimmed}\n\n` : "";
    }
    return inner;
  };

  return [...root.childNodes]
    .map(walk)
    .join("")
    .replace(/\u00A0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 挂载一个所见即所得富文本编辑器。
 *
 * @param {HTMLElement} host 容器节点
 * @param {object} options
 *   placeholder?: string
 *   minHeight?: number
 *   initialMarkdown?: string
 *   uploadImage?: (file: File) => Promise<string>  // 返回 /media/... URL
 *   attachMention?: (editableEl: HTMLElement) => { trigger: () => void, destroy: () => void } | null
 */
export function createRichEditor(
  host,
  {
    placeholder = "写下正文…支持标题、列表、表格、代码块，或直接 Ctrl+V 粘贴截图",
    minHeight = 180,
    initialMarkdown = "",
    uploadImage = null,
    attachMention = null,
  } = {},
) {
  const hasUpload = typeof uploadImage === "function";
  const hasMention = typeof attachMention === "function";

  host.innerHTML = `
    <div class="rt-editor">
      <div class="rt-toolbar" role="toolbar" aria-label="富文本格式工具栏">
        <button type="button" class="rt-btn" data-cmd="h2" title="二级标题">H2</button>
        <button type="button" class="rt-btn" data-cmd="h3" title="三级标题">H3</button>
        <button type="button" class="rt-btn" data-cmd="p" title="正文段落">正文</button>
        <span class="rt-sep" aria-hidden="true"></span>
        <button type="button" class="rt-btn" data-cmd="bold" title="粗体 (Ctrl+B)"><b>B</b></button>
        <button type="button" class="rt-btn" data-cmd="italic" title="斜体 (Ctrl+I)"><i>I</i></button>
        <button type="button" class="rt-btn" data-cmd="strikeThrough" title="删除线"><s>S</s></button>
        <span class="rt-sep" aria-hidden="true"></span>
        <button type="button" class="rt-btn" data-cmd="quote" title="引用块">❝</button>
        <button type="button" class="rt-btn" data-cmd="insertUnorderedList" title="无序列表">• 列表</button>
        <button type="button" class="rt-btn" data-cmd="insertOrderedList" title="有序列表">1. 列表</button>
        <button type="button" class="rt-btn" data-cmd="task" title="待办清单">☑ 清单</button>
        <span class="rt-sep" aria-hidden="true"></span>
        <button type="button" class="rt-btn" data-cmd="inlineCode" title="行内代码">\`代码\`</button>
        <button type="button" class="rt-btn" data-cmd="codeblock" title="代码块">&lt;/&gt;</button>
        <button type="button" class="rt-btn" data-cmd="link" title="插入链接 (Ctrl+K)">🔗</button>
        <button type="button" class="rt-btn" data-cmd="table" title="插入可编辑表格">⊞ 表格</button>
        ${hasUpload ? '<button type="button" class="rt-btn" data-cmd="image" title="上传或粘贴图片">🖼 插图</button>' : ""}
        ${hasMention ? '<button type="button" class="rt-btn" data-cmd="mention" title="@ 成员">@ 成员</button>' : ""}
        <input type="file" class="rt-file" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
      </div>
      <div class="rt-surface post-body" contenteditable="true" role="textbox" aria-multiline="true"
           data-placeholder="${esc(placeholder)}" style="min-height:${minHeight}px"></div>
      <div class="rt-foot">
        <span class="rt-status">所见即所得编辑</span>
        <span class="rt-hint">${hasUpload ? "支持 Ctrl+V 粘贴截图 / 拖入图片 · 点击图片可缩放" : "支持 Ctrl+B / Ctrl+I / Ctrl+K 快捷键"}</span>
      </div>
    </div>`;

  const shell = host.querySelector(".rt-editor");
  const toolbar = host.querySelector(".rt-toolbar");
  const surface = host.querySelector(".rt-surface");
  const statusEl = host.querySelector(".rt-status");
  const fileInput = host.querySelector(".rt-file");

  let savedRange = null;
  let uploading = 0;

  const mentionHandle = hasMention ? attachMention(surface) : null;

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && surface.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    surface.focus();
    if (!savedRange) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  };

  const updateStatus = () => {
    const plain = (surface.textContent || "").trim();
    const imgs = surface.querySelectorAll("img").length;
    surface.classList.toggle("is-empty", !plain && imgs === 0);
    if (uploading > 0) {
      statusEl.textContent = "图片上传中…";
    } else {
      statusEl.textContent = `${plain.length} 字${imgs ? ` · ${imgs} 张图` : ""}`;
    }
  };

  const updateToolbarState = () => {
    toolbar.querySelectorAll("[data-cmd]").forEach((btn) => {
      const cmd = btn.dataset.cmd;
      let active = false;
      try {
        if (["bold", "italic", "strikeThrough", "insertUnorderedList", "insertOrderedList"].includes(cmd)) {
          active = document.queryCommandState(cmd);
        }
      } catch {
        /* 浏览器不支持时忽略 */
      }
      btn.classList.toggle("is-active", active);
    });
  };

  const insertHtml = (html) => {
    restoreSelection();
    document.execCommand("insertHTML", false, html);
    saveSelection();
    updateStatus();
  };

  const handleImageFile = async (file) => {
    if (!hasUpload || !file) return;
    if (file.type && !ALLOWED_IMAGE_MIMES.has(file.type.toLowerCase())) {
      toast("只支持 JPG / PNG / WebP / GIF 图片", "error");
      return;
    }
    uploading += 1;
    updateStatus();
    try {
      const url = await uploadImage(file);
      if (!url) return;
      const alt = esc((file.name || "截图").replace(/\.[^.]+$/, ""));
      insertHtml(`<p><img class="md-img" src="${esc(url)}" alt="${alt}" /></p><p><br></p>`);
    } catch (err) {
      toast(err?.detail || err?.message || "图片上传失败", "error");
    } finally {
      uploading = Math.max(0, uploading - 1);
      updateStatus();
    }
  };

  toolbar.addEventListener("mousedown", (evt) => {
    if (evt.target.closest("[data-cmd]")) evt.preventDefault();
  });

  toolbar.addEventListener("click", (evt) => {
    const btn = evt.target.closest("[data-cmd]");
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    restoreSelection();

    if (cmd === "h2" || cmd === "h3" || cmd === "p") {
      document.execCommand("formatBlock", false, cmd.toUpperCase());
    } else if (cmd === "quote") {
      document.execCommand("formatBlock", false, "BLOCKQUOTE");
    } else if (cmd === "task") {
      insertHtml('<ul><li class="md-task"><input type="checkbox" /> 待办事项</li></ul><p><br></p>');
    } else if (cmd === "inlineCode") {
      const sel = window.getSelection()?.toString() || "code";
      insertHtml(`<code>${esc(sel)}</code>&nbsp;`);
    } else if (cmd === "codeblock") {
      const sel = window.getSelection()?.toString() || "// 在此粘贴代码";
      insertHtml(`<pre><code>${esc(sel)}</code></pre><p><br></p>`);
    } else if (cmd === "link") {
      const url = prompt("输入链接地址（https://…）：", "https://");
      if (url && /^https?:\/\//i.test(url.trim())) {
        const label = window.getSelection()?.toString() || url.trim();
        insertHtml(`<a href="${esc(url.trim())}" target="_blank" rel="noopener">${esc(label)}</a>`);
      } else if (url) {
        toast("链接请以 http:// 或 https:// 开头", "error");
      }
    } else if (cmd === "table") {
      insertHtml(
        '<div class="md-table-wrap"><table><thead><tr><th>列 1</th><th>列 2</th><th>列 3</th></tr></thead>' +
          "<tbody><tr><td>内容</td><td>内容</td><td>内容</td></tr></tbody></table></div><p><br></p>",
      );
    } else if (cmd === "image") {
      fileInput.click();
    } else if (cmd === "mention") {
      mentionHandle?.trigger?.();
    } else {
      document.execCommand(cmd, false);
    }
    saveSelection();
    updateStatus();
    updateToolbarState();
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) handleImageFile(file);
  });

  surface.addEventListener("input", () => {
    saveSelection();
    updateStatus();
    updateToolbarState();
  });
  surface.addEventListener("keyup", () => {
    saveSelection();
    updateToolbarState();
  });
  surface.addEventListener("mouseup", () => {
    saveSelection();
    updateToolbarState();
  });
  surface.addEventListener("keydown", (evt) => {
    if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === "k") {
      evt.preventDefault();
      const url = prompt("输入链接地址（https://…）：", "https://");
      if (url && /^https?:\/\//i.test(url.trim())) {
        const label = window.getSelection()?.toString() || url.trim();
        insertHtml(`<a href="${esc(url.trim())}" target="_blank" rel="noopener">${esc(label)}</a>`);
      }
    }
  });

  // 粘贴处理：优先识别剪贴板图片；纯文字/富文本以纯文本安全插入，避免外部脏样式污染
  surface.addEventListener("paste", (evt) => {
    const items = [...(evt.clipboardData?.items || [])];
    const imgItem = items.find((it) => it.type.startsWith("image/"));
    if (imgItem && hasUpload) {
      evt.preventDefault();
      const file = imgItem.getAsFile();
      if (file) handleImageFile(file);
      return;
    }
    const plain = evt.clipboardData?.getData("text/plain");
    if (plain !== undefined) {
      evt.preventDefault();
      document.execCommand("insertText", false, plain);
      saveSelection();
      updateStatus();
    }
  });

  // 拖拽上传图片
  const onDragOver = (evt) => {
    if (!hasUpload) return;
    if ([...(evt.dataTransfer?.types || [])].includes("Files")) {
      evt.preventDefault();
      shell.classList.add("is-dragover");
    }
  };
  const onDragLeave = () => shell.classList.remove("is-dragover");
  const onDrop = (evt) => {
    if (!hasUpload) return;
    shell.classList.remove("is-dragover");
    const file = [...(evt.dataTransfer?.files || [])].find((f) => f.type.startsWith("image/"));
    if (file) {
      evt.preventDefault();
      handleImageFile(file);
    }
  };
  surface.addEventListener("dragover", onDragOver);
  surface.addEventListener("dragleave", onDragLeave);
  surface.addEventListener("drop", onDrop);

  // 点击正文内联图片弹出缩放/删除条
  surface.addEventListener("click", (evt) => {
    if (evt.target.tagName === "IMG") {
      clearSelectedImg();
      selectedImg = evt.target;
      selectedImgOnChange = updateStatus;
      selectedImg.classList.add("is-selected");
      const bar = ensureImgBar();
      const rect = selectedImg.getBoundingClientRect();
      bar.hidden = false;
      bar.style.left = `${Math.max(10, Math.min(rect.left, window.innerWidth - 220))}px`;
      bar.style.top = `${Math.max(10, rect.top - 42)}px`;
    } else if (evt.target.tagName !== "INPUT") {
      clearSelectedImg();
    }
  });

  const onDocMouseDown = (evt) => {
    if (sharedImgBar && !sharedImgBar.hidden && !sharedImgBar.contains(evt.target) && evt.target !== selectedImg) {
      clearSelectedImg();
    }
  };
  document.addEventListener("mousedown", onDocMouseDown);

  if (initialMarkdown) {
    surface.innerHTML = mdLite(initialMarkdown);
  }
  updateStatus();

  return {
    el: surface,
    getMarkdown() {
      return htmlToMarkdown(surface);
    },
    isEmpty() {
      return !htmlToMarkdown(surface);
    },
    clear() {
      surface.innerHTML = "";
      clearSelectedImg();
      updateStatus();
    },
    focus() {
      surface.focus();
    },
    destroy() {
      mentionHandle?.destroy?.();
      document.removeEventListener("mousedown", onDocMouseDown);
      clearSelectedImg();
    },
  };
}
