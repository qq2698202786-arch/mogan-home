/**
 * 关于页 · 我们的故事：把一条时间线讲成一个故事。
 *
 * 内容全部来自管理台「页面内容 → 关于 → 故事」，这里只管怎么讲：
 *   · 叙事节奏 —— 条目上填了「章节」就先插入一段章节过场，读者在这里换一口气；
 *   · 视觉引导 —— 中轴线随滚动"生长"，顶部章节导航条同步显示进度与当前位置；
 *   · 动画     —— 每一幕进入视野时才浮现（只动 opacity / transform）；
 *   · 多媒体   —— 图片可点开大图；视频按需加载，滚出视野自动暂停；
 *                 没有图片的里程碑配一张年份"海报"，避免整页都是字；
 *   · 交互     —— 导航条点击跳转，←/→ 在条目间移动。
 *
 * prefers-reduced-motion 时不做任何浮现与平滑滚动，内容一次性全部显示。
 * 返回清理函数：离开页面时断开观察器、移除滚动监听。
 */

import { c, hrefAttrs, html, list, rich, text } from "./content.js";
import { esc, openModal } from "./ui.js";

const mediaUrl = (src) => (/^(\/media\/|https:\/\/)/.test(src || "") ? src : "");
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pad = (n) => String(n).padStart(2, "0");

function mediaHtml(item, i) {
  const img = mediaUrl(item.image);
  const video = mediaUrl(item.video);
  const caption = item.caption ? `<figcaption>${esc(item.caption)}</figcaption>` : "";
  if (video) {
    return `
      <figure class="story__media story__media--video">
        <video src="${esc(video)}" ${img ? `poster="${esc(img)}"` : ""} controls playsinline preload="metadata"
               aria-label="${esc(item.caption || item.title)}"></video>
        ${caption}
      </figure>`;
  }
  if (img) {
    return `
      <figure class="story__media">
        <button class="story__zoom" type="button" data-zoom="${i}" aria-label="查看大图：${esc(item.caption || item.title)}">
          <img src="${esc(img)}" alt="${esc(item.caption || item.title)}" loading="lazy" />
          <span class="story__zoom-hint" aria-hidden="true">⤢</span>
        </button>
        ${caption}
      </figure>`;
  }
  if (item.style === "milestone") {
    // 没有图片的里程碑：用年份本身做一张"海报"
    return `
      <div class="story__art" aria-hidden="true">
        <span class="story__art-year">${esc(item.year)}</span>
        <span class="story__art-dots"></span>
      </div>`;
  }
  return "";
}

export function renderStory(host) {
  const items = list("about.story");
  if (!items.length) {
    host.innerHTML = "";
    return () => {};
  }

  let chapterNo = 0;
  let side = 0;
  const body = items
    .map((item, i) => {
      const chapter = item.chapter
        ? `
        <div class="story__chapter reveal">
          <span class="story__chapter-no">Chapter ${pad(++chapterNo)}</span>
          <h3>${esc(item.chapter)}</h3>
        </div>`
        : "";
      const cls = [
        "story__item",
        "reveal",
        side++ % 2 ? "story__item--right" : "story__item--left",
        item.style === "milestone" ? "story__item--milestone" : "",
      ].join(" ");
      return `${chapter}
        <article class="${cls}" id="story-${i}" data-index="${i}" aria-labelledby="story-${i}-title">
          <span class="story__node" aria-hidden="true"></span>
          <div class="story__year">${esc(item.year)}</div>
          <div class="story__card">
            ${mediaHtml(item, i)}
            <div class="story__text">
              ${item.style === "milestone" ? '<span class="story__badge">★ 里程碑</span>' : ""}
              <h3 id="story-${i}-title">${esc(item.title)}</h3>
              ${item.body ? `<div class="story__body">${rich(item.body)}</div>` : ""}
            </div>
          </div>
        </article>`;
    })
    .join("");

  const cta = c("about.story_cta");
  host.innerHTML = `
    <section class="story" aria-labelledby="story-title">
      <header class="story__head reveal">
        <div class="eyebrow">${text("about.story_eyebrow")}</div>
        <h2 class="story__title" id="story-title">${html("about.story_title", { em: "serif-em grad-text" })}</h2>
        ${c("about.story_intro") ? `<p class="story__intro">${html("about.story_intro")}</p>` : ""}
        <span class="story__cue" aria-hidden="true">向下滚动，从头讲起 ↓</span>
      </header>

      <nav class="story__rail" aria-label="时间线导航">
        <div class="story__rail-track" aria-hidden="true"><span class="story__rail-fill"></span></div>
        <ol class="story__rail-list">
          ${items
            .map(
              (item, i) =>
                `<li><button type="button" data-goto="${i}" title="${esc(item.title)}">${esc(item.year)}</button></li>`,
            )
            .join("")}
        </ol>
      </nav>

      <div class="story__line">
        <div class="story__spine" aria-hidden="true"><span class="story__spine-fill"></span></div>
        ${body}
      </div>

      ${
        c("about.story_outro") || cta
          ? `<footer class="story__outro reveal">
               ${c("about.story_outro") ? `<p>${html("about.story_outro")}</p>` : ""}
               ${cta ? `<a class="btn btn--primary" ${hrefAttrs(c("about.story_cta_href"))}>${esc(cta)}</a>` : ""}
             </footer>`
          : ""
      }
    </section>`;

  const section = host.querySelector(".story");
  const line = section.querySelector(".story__line");
  const spineFill = section.querySelector(".story__spine-fill");
  const railFill = section.querySelector(".story__rail-fill");
  const railList = section.querySelector(".story__rail-list");
  const railButtons = [...section.querySelectorAll("[data-goto]")];
  const articles = [...section.querySelectorAll(".story__item")];
  const still = reduceMotion();
  const observers = [];

  // ── 浮现：进入视野时加 is-in；只浮现一次 ──────────────────────────────
  if (!still && "IntersectionObserver" in window) {
    section.classList.add("story--animate");
    const reveal = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("is-in");
            reveal.unobserve(e.target);
          }
        }
      },
      { threshold: 0.15, rootMargin: "0px 0px -8% 0px" },
    );
    section.querySelectorAll(".reveal").forEach((el) => reveal.observe(el));
    observers.push(reveal);
  }

  // ── 当前一幕：视口正中那一条点亮，导航条跟着走 ──────────────────────────
  let active = -1;
  const setActive = (i) => {
    if (i === active) return;
    active = i;
    articles.forEach((a) => a.classList.toggle("is-active", Number(a.dataset.index) === i));
    railButtons.forEach((b) => {
      const on = Number(b.dataset.goto) === i;
      if (on) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
      b.classList.toggle("is-past", Number(b.dataset.goto) < i);
    });
    // 导航条横向滚动，让当前年份保持可见（不动页面的纵向滚动）
    const btn = railButtons[i];
    if (btn && railList.scrollWidth > railList.clientWidth) {
      const target = btn.offsetLeft - railList.clientWidth / 2 + btn.offsetWidth / 2;
      railList.scrollTo({ left: target, behavior: still ? "auto" : "smooth" });
    }
  };
  if ("IntersectionObserver" in window) {
    const focusIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number(e.target.dataset.index));
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    articles.forEach((a) => focusIo.observe(a));
    observers.push(focusIo);

    // 视频滚出视野就暂停，免得在看不见的地方继续出声
    const videoIo = new IntersectionObserver((entries) => {
      for (const e of entries) if (!e.isIntersecting && !e.target.paused) e.target.pause();
    });
    section.querySelectorAll("video").forEach((v) => videoIo.observe(v));
    observers.push(videoIo);
  }

  // ── 进度：中轴线与导航条随滚动"生长" ─────────────────────────────────
  let raf = 0;
  const paintProgress = () => {
    raf = 0;
    const rect = line.getBoundingClientRect();
    const mid = window.innerHeight * 0.5;
    const p = Math.max(0, Math.min(1, (mid - rect.top) / Math.max(1, rect.height)));
    spineFill.style.transform = `scaleY(${p.toFixed(4)})`;
    railFill.style.transform = `scaleX(${p.toFixed(4)})`;
    section.classList.toggle("story--started", p > 0);
  };
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(paintProgress);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  paintProgress();

  // ── 交互：跳转、键盘、看大图 ──────────────────────────────────────────
  const goto = (i) => {
    const el = articles[i];
    if (!el) return;
    el.classList.add("is-in"); // 跳过去时不必等浮现动画
    el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
    setActive(i);
  };
  section.addEventListener("click", (evt) => {
    const go = evt.target.closest("[data-goto]");
    if (go) {
      goto(Number(go.dataset.goto));
      return;
    }
    const zoom = evt.target.closest("[data-zoom]");
    if (zoom) {
      const item = items[Number(zoom.dataset.zoom)];
      openModal(
        `<figure class="story__lightbox">
           <img src="${esc(mediaUrl(item.image))}" alt="${esc(item.caption || item.title)}" />
           <figcaption><strong>${esc(item.year)} · ${esc(item.title)}</strong>${item.caption ? `<span>${esc(item.caption)}</span>` : ""}</figcaption>
         </figure>`,
        { wide: true },
      );
    }
  });
  railList.addEventListener("keydown", (evt) => {
    if (evt.key !== "ArrowRight" && evt.key !== "ArrowLeft") return;
    evt.preventDefault();
    const from = Number(document.activeElement?.dataset?.goto ?? Math.max(0, active));
    const next = Math.max(0, Math.min(items.length - 1, from + (evt.key === "ArrowRight" ? 1 : -1)));
    railButtons[next].focus();
    goto(next);
  });

  return () => {
    observers.forEach((o) => o.disconnect());
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onScroll);
    if (raf) cancelAnimationFrame(raf);
    section.querySelectorAll("video").forEach((v) => v.pause());
  };
}
