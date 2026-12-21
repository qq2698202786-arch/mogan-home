/**
 * 首页专题影像墙（Layout A：宽幅置顶主图 + 4:3 横幅精选网格 + 现场视频条 + 完整相册抽屉 + 触控灯箱）。
 *
 * 紧接在首页「社区里正在发生」下方渲染，内容完全来自 /api/gallery（管理台支持批量上传与专题管理）。
 */

import { api } from "./api.js";
import { closeModal, esc, openModal, skeleton, toast } from "./ui.js";

function fmtDur(sec) {
  if (!sec || !Number.isFinite(Number(sec))) return "";
  const total = Math.max(0, Math.round(Number(sec)));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function openPhotoLightbox(items, startIdx, sectionTitle) {
  if (!items || !items.length) return;
  let idx = Math.max(0, Math.min(items.length - 1, startIdx));
  let touchX = 0;

  const renderBody = (view) => {
    const it = items[idx];
    const imgEl = view.querySelector("#glb-img");
    const titleEl = view.querySelector("#glb-title");
    const capEl = view.querySelector("#glb-cap");
    const cntEl = view.querySelector("#glb-count");
    const dlEl = view.querySelector("#glb-dl");
    if (imgEl) {
      imgEl.src = it.media_url;
      imgEl.alt = it.title || sectionTitle;
    }
    if (titleEl) titleEl.textContent = it.title || sectionTitle;
    if (capEl) capEl.textContent = [it.taken_date, it.caption].filter(Boolean).join(" · ");
    if (cntEl) cntEl.textContent = `${idx + 1} / ${items.length}`;
    if (dlEl) dlEl.href = it.media_url;
  };

  openModal(
    `<div class="glb">
       <div class="glb__head">
         <div class="glb__title-wrap">
           <strong id="glb-title"></strong>
           <span class="muted small" id="glb-count"></span>
         </div>
         <div class="glb__actions">
           <a class="btn btn--sm btn--ghost" id="glb-dl" href="#" target="_blank" rel="noopener">原图 ↗</a>
           <button type="button" class="btn btn--sm" id="glb-prev" aria-label="上一张">‹</button>
           <button type="button" class="btn btn--sm" id="glb-next" aria-label="下一张">›</button>
         </div>
       </div>
       <div class="glb__stage" id="glb-stage">
         <img id="glb-img" src="" alt="" />
       </div>
       <p class="glb__cap" id="glb-cap"></p>
     </div>`,
    {
      wide: true,
      onMount(view) {
        const step = (d) => {
          idx = (idx + d + items.length) % items.length;
          renderBody(view);
        };
        view.querySelector("#glb-prev").onclick = () => step(-1);
        view.querySelector("#glb-next").onclick = () => step(1);

        const stage = view.querySelector("#glb-stage");
        stage.addEventListener("touchstart", (e) => {
          touchX = e.changedTouches?.[0]?.clientX || 0;
        }, { passive: true });
        stage.addEventListener("touchend", (e) => {
          const dx = (e.changedTouches?.[0]?.clientX || 0) - touchX;
          if (Math.abs(dx) > 42) step(dx < 0 ? 1 : -1);
        }, { passive: true });

        const onKey = (e) => {
          if (!document.body.contains(view)) {
            document.removeEventListener("keydown", onKey);
            return;
          }
          if (e.key === "ArrowLeft") step(-1);
          else if (e.key === "ArrowRight") step(1);
        };
        document.addEventListener("keydown", onKey);
        renderBody(view);
      },
    },
  );
}

function openVideoLightbox(item, sectionTitle) {
  openModal(
    `<div class="glb">
       <div class="glb__head">
         <div class="glb__title-wrap">
           <strong>▶ ${esc(item.title || sectionTitle)}</strong>
           ${item.duration ? `<span class="muted small">${esc(fmtDur(item.duration))}</span>` : ""}
         </div>
         <a class="btn btn--sm btn--ghost" href="${esc(item.media_url)}" target="_blank" rel="noopener">原视频 ↗</a>
       </div>
       <div class="glb__stage glb__stage--video">
         <video src="${esc(item.media_url)}" poster="${esc(item.thumb_url || "")}" controls autoplay playsinline preload="metadata"></video>
       </div>
       ${item.caption ? `<p class="glb__cap">${esc([item.taken_date, item.caption].filter(Boolean).join(" · "))}</p>` : ""}
     </div>`,
    { wide: true },
  );
}

function openFullAlbumModal(section, initialKind = "all") {
  let activeKind = initialKind;
  let loadedItems = [];

  openModal(
    `<div class="gal-album">
       <div class="gal-album__head">
         <div>
           <h3>${esc(section.icon ? `${section.icon} ` : "")}${esc(section.title)} · 完整影像库</h3>
           <p class="small muted" style="margin:3px 0 0">${esc(section.description || `共 ${section.total_count} 项影像（照片 ${section.photo_count} · 视频 ${section.video_count}）`)}</p>
         </div>
       </div>
       <div class="gal-album__filters" id="gal-album-filters">
         <button type="button" class="pill-btn${activeKind === "all" ? " is-active" : ""}" data-kind="all">全部 (${section.total_count})</button>
         <button type="button" class="pill-btn${activeKind === "image" ? " is-active" : ""}" data-kind="image">照片 (${section.photo_count})</button>
         <button type="button" class="pill-btn${activeKind === "video" ? " is-active" : ""}" data-kind="video">视频 (${section.video_count})</button>
       </div>
       <div class="gal-album__grid" id="gal-album-grid">${skeleton(3)}</div>
     </div>`,
    {
      wide: true,
      onMount(view) {
        const grid = view.querySelector("#gal-album-grid");
        const load = async (kind) => {
          activeKind = kind;
          view.querySelectorAll("#gal-album-filters [data-kind]").forEach((b) =>
            b.classList.toggle("is-active", b.dataset.kind === kind),
          );
          grid.innerHTML = skeleton(3);
          try {
            const res = await api.gallerySectionItems(section.slug, { kind, limit: 200 });
            loadedItems = res.items || [];
            if (!loadedItems.length) {
              grid.innerHTML = `<div class="empty" style="grid-column:1/-1">该分类下暂无影像</div>`;
              return;
            }
            const photoOnly = loadedItems.filter((x) => x.kind === "image");
            grid.innerHTML = loadedItems
              .map((it) => {
                if (it.kind === "video") {
                  return `
                    <article class="gal-vcard" data-open-id="${it.id}">
                      <div class="gal-vcard__thumb">
                        <img src="${esc(it.thumb_url)}" alt="${esc(it.title)}" loading="lazy" />
                        <span class="gal-play" aria-hidden="true">▶</span>
                        ${it.duration ? `<span class="gal-dur">${esc(fmtDur(it.duration))}</span>` : ""}
                      </div>
                      <div class="gal-vcard__cap">${esc(it.title || "现场视频")}</div>
                    </article>`;
                }
                return `
                  <article class="gal-pcard" data-open-id="${it.id}">
                    <div class="gal-pcard__img">
                      <img src="${esc(it.thumb_url)}" alt="${esc(it.title)}" loading="lazy" />
                    </div>
                    <div class="gal-pcard__cap">${esc(it.title || section.title)}</div>
                  </article>`;
              })
              .join("");

            grid.querySelectorAll("[data-open-id]").forEach((card) => {
              card.addEventListener("click", () => {
                const id = Number(card.dataset.openId);
                const item = loadedItems.find((x) => x.id === id);
                if (!item) return;
                closeModal();
                if (item.kind === "video") {
                  openVideoLightbox(item, section.title);
                } else {
                  const pIdx = photoOnly.findIndex((x) => x.id === id);
                  openPhotoLightbox(photoOnly, pIdx >= 0 ? pIdx : 0, section.title);
                }
              });
            });
          } catch (err) {
            grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${esc(err.detail || "加载相册失败")}</div>`;
          }
        };

        view.querySelectorAll("#gal-album-filters [data-kind]").forEach((btn) => {
          btn.addEventListener("click", () => load(btn.dataset.kind));
        });
        load(activeKind);
      },
    },
  );
}

export async function mountHomeGallery(host, { focus = false } = {}) {
  if (!host) return;
  host.innerHTML = `<div class="card">${skeleton(3)}</div>`;

  let sections = [];
  try {
    const res = await api.gallery();
    sections = res.sections || [];
  } catch (err) {
    host.innerHTML = `<div class="empty">${esc(err.detail || "影像墙加载失败")}</div>`;
    return;
  }

  if (!sections.length) {
    host.innerHTML = "";
    return;
  }

  let activeSlug = sections[0].slug;

  const paint = () => {
    const sec = sections.find((s) => s.slug === activeSlug) || sections[0];
    const sectionPhotos = [sec.hero, ...(sec.highlights || [])].filter(Boolean);

    const tabsHtml = sections
      .map(
        (s) => `
      <button type="button" class="gal-tab${s.slug === sec.slug ? " is-active" : ""}${s.featured ? " gal-tab--featured" : ""}" data-sec="${esc(s.slug)}">
        ${s.icon ? `<span>${esc(s.icon)}</span>` : ""}<span>${esc(s.title)}</span>
        ${s.total_count ? `<small>${s.total_count}</small>` : ""}
      </button>`,
      )
      .join("");

    let bodyHtml = "";
    if (!sec.total_count) {
      bodyHtml = `<div class="empty" style="margin:0">「${esc(sec.title)}」专题还没有上传照片或视频。管理员可在管理台 → 影像墙中批量上传。</div>`;
    } else {
      const heroHtml = sec.hero
        ? `
          <article class="gal-hero" data-photo-idx="0">
            <div class="gal-hero__frame">
              <img src="${esc(sec.hero.media_url)}" alt="${esc(sec.hero.title || sec.title)}" loading="eager" />
              <span class="gal-hero__badge${sec.featured ? " gal-hero__badge--hot" : ""}">${esc(sec.badge || sec.title)}</span>
            </div>
            <div class="gal-hero__meta">
              <div class="gal-hero__text">
                <h3>${esc(sec.hero.title || sec.title)}</h3>
                ${sec.hero.caption || sec.description ? `<p>${esc(sec.hero.caption || sec.description)}</p>` : ""}
              </div>
              <button type="button" class="btn btn--sm gal-all-btn" id="gal-open-all">查看全部 ${sec.total_count} 项影像 →</button>
            </div>
          </article>`
        : "";

      const gridHtml = (sec.highlights || []).length
        ? `
          <div class="gal-grid">
            ${sec.highlights
              .map(
                (p, i) => `
              <article class="gal-pcard" data-photo-idx="${i + 1}">
                <div class="gal-pcard__img">
                  <img src="${esc(p.thumb_url)}" alt="${esc(p.title || sec.title)}" loading="lazy" />
                </div>
                <div class="gal-pcard__cap">${esc(p.title || sec.title)}</div>
              </article>`,
              )
              .join("")}
          </div>`
        : "";

      const videoHtml = (sec.videos || []).length
        ? `
          <div class="gal-reel">
            <div class="gal-reel__head">
              <span class="gal-reel__title">▶ ${esc(sec.title)}现场视频 <span class="muted small">· 共 ${sec.video_count} 条实录（按需播放）</span></span>
              <button type="button" class="btn btn--sm btn--ghost" id="gal-open-videos">全部视频 →</button>
            </div>
            <div class="gal-reel__grid">
              ${sec.videos
                .map(
                  (v, idx) => `
                <article class="gal-vcard" data-vid-idx="${idx}">
                  <div class="gal-vcard__thumb">
                    <img src="${esc(v.thumb_url)}" alt="${esc(v.title || "现场视频")}" loading="lazy" />
                    <span class="gal-play" aria-hidden="true">▶</span>
                    ${v.duration ? `<span class="gal-dur">${esc(fmtDur(v.duration))}</span>` : ""}
                  </div>
                  <div class="gal-vcard__cap">${esc(v.title || "现场视频")}</div>
                </article>`,
                )
                .join("")}
            </div>
          </div>`
        : "";

      bodyHtml = heroHtml + gridHtml + videoHtml;
    }

    host.innerHTML = `
      <section class="gal-section${sec.featured ? " gal-section--featured" : ""}" aria-labelledby="gal-heading">
        <div class="gal-head">
          <div class="gal-head__left">
            <h2 id="gal-heading">团队影像墙 · ${esc(sec.title)}</h2>
            ${sec.total_count ? `<span class="gal-count-pill">${sec.photo_count} 照片 · ${sec.video_count} 视频</span>` : ""}
          </div>
          <div class="gal-tabs" role="tablist">${tabsHtml}</div>
        </div>
        ${bodyHtml}
      </section>`;

    host.querySelectorAll("[data-sec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeSlug = btn.dataset.sec;
        paint();
      });
    });

    host.querySelectorAll("[data-photo-idx]").forEach((card) => {
      card.addEventListener("click", (evt) => {
        if (evt.target.closest("#gal-open-all")) return;
        const idx = Number(card.dataset.photoIdx);
        openPhotoLightbox(sectionPhotos, idx, sec.title);
      });
    });

    host.querySelectorAll("[data-vid-idx]").forEach((card) => {
      card.addEventListener("click", () => {
        const idx = Number(card.dataset.vidIdx);
        const vid = (sec.videos || [])[idx];
        if (vid) openVideoLightbox(vid, sec.title);
      });
    });

    host.querySelector("#gal-open-all")?.addEventListener("click", (evt) => {
      evt.stopPropagation();
      openFullAlbumModal(sec, "all");
    });
    host.querySelector("#gal-open-videos")?.addEventListener("click", () => {
      openFullAlbumModal(sec, "video");
    });
  };

  paint();

  if (focus) {
    requestAnimationFrame(() => {
      host.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
}

export { toast };
