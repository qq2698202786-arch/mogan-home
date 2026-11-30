/**
 * 云海：留言墙的主视图。每条留言（文字 / 照片 / 语音 / 视频）是一朵飘过的云。
 *
 * 动画只改 transform（合成层），不触发布局；一个 rAF 驱动所有云。
 * 三个景深层：远景小而慢、略模糊，近景大而快——加上鼠标视差，得到纵深感。
 * 页面隐藏或离开视图时停止动画；prefers-reduced-motion 时云静止不动。
 */

import { avatar, esc, fromNow } from "./ui.js";

const KIND_ICON = { image: "📷", video: "🎬", audio: "🎙", text: "" };
const LAYERS = [
  { scale: 0.74, speed: 9 },
  { scale: 0.88, speed: 14 },
  { scale: 1.0, speed: 21 },
];

/** 由 id 派生的稳定伪随机数：同一条留言每次刷新都出现在差不多的位置 */
function seeded(id, salt) {
  let x = (id * 2654435761 + salt * 40503) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
}

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// 莫干山三层山脊（viewBox 1200×200）
const RIDGES = `
  <svg class="sky__ridges" viewBox="0 0 1200 200" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 120 C120 70 210 110 300 86 S470 40 560 78 760 60 840 92 1010 50 1200 84 V200 H0Z"/>
    <path d="M0 150 C90 118 180 140 270 122 S430 92 540 128 700 110 790 134 980 100 1200 130 V200 H0Z"/>
    <path d="M0 176 C140 156 260 170 380 160 S600 146 720 166 940 152 1200 168 V200 H0Z"/>
  </svg>`;

function cloudContent(p) {
  const name = p.user_name || p.guest_name || "访客";
  const hue = p.avatar_hue ?? 200;
  let media = "";
  if (p.kind === "image" && p.media_url) {
    media = `<div class="cloud__thumb"><img src="${esc(p.media_url)}" alt="" loading="lazy" decoding="async" /></div>`;
  } else if (p.kind === "video" && p.media_url) {
    media = `<div class="cloud__thumb"><video src="${esc(p.media_url)}#t=0.1" muted preload="metadata" playsinline></video>
      <div class="cloud__play"><span>▶</span></div></div>`;
  } else if (p.kind === "audio") {
    media = `<div class="cloud__wave" aria-hidden="true">${"<i></i>".repeat(11)}</div>`;
  }
  const text = p.text ? `<div class="cloud__text">${esc(p.text)}</div>` : "";
  return `
    <div class="cloud__inner">
      <div class="cloud__body">
        <div class="cloud__who">${avatar(name, hue, 18)}<span>${esc(name)}</span>${p.mood ? `<span>· ${esc(p.mood)}</span>` : ""}</div>
        ${media}
        ${text || (media ? "" : '<div class="cloud__text">…</div>')}
        <div class="cloud__meta">
          ${KIND_ICON[p.kind] ? `<span>${KIND_ICON[p.kind]}</span>` : ""}
          <span class="cloud__likes" data-liked="${p.liked}">♥ <b data-count>${p.likes ?? 0}</b></span>
          <span>${esc(fromNow(p.created_at))}</span>
        </div>
      </div>
    </div>`;
}

/**
 * @param {HTMLElement} root `.sky` 容器
 * @param {{onOpen:(post)=>void}} options
 */
export function createSky(root, { onOpen } = {}) {
  root.insertAdjacentHTML(
    "beforeend",
    `<div class="sky__stars" aria-hidden="true"></div><div class="sky__orb" aria-hidden="true"></div>
     <div class="sky__layer sky__layer--0"></div><div class="sky__layer sky__layer--1"></div>${RIDGES}
     <div class="sky__layer sky__layer--2"></div>`,
  );
  const layers = [0, 1, 2].map((i) => root.querySelector(`.sky__layer--${i}`));
  const clouds = new Map(); // id → state
  let W = root.clientWidth;
  let H = root.clientHeight;
  let raf = 0;
  let last = performance.now();
  let mouseX = 0.5;
  let mouseY = 0.5;
  let running = true;

  function place(state, fresh) {
    const { post } = state;
    const depth = state.depth;
    const likesBoost = Math.min(0.16, (post.likes || 0) * 0.025);
    state.scale = LAYERS[depth].scale + likesBoost;
    state.speed = LAYERS[depth].speed * (0.75 + seeded(post.id, 3) * 0.5);
    // 纵向车道：远景偏上、近景偏下，避免全部挤在同一高度
    const band = [0.04, 0.2, 0.36][depth];
    state.yRatio = band + seeded(post.id, 2) * 0.34;
    state.x = fresh ? W * (0.2 + seeded(post.id, 5) * 0.6) : seeded(post.id, 1) * (W + 300) - 150;
    state.phase = seeded(post.id, 4) * Math.PI * 2;
    state.bob = 5 + seeded(post.id, 6) * 7;
  }

  function makeCloud(post, { launch = false } = {}) {
    const el = document.createElement("div");
    el.className = "cloud" + (launch ? " cloud--launch" : "");
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", `${post.user_name || post.guest_name || "访客"}：${post.text || post.kind}`);
    el.innerHTML = cloudContent(post);
    // 新放飞的云永远在近景，保证看得见
    const depth = launch ? 2 : Math.floor(seeded(post.id, 7) * 3);
    const state = { post, el, depth, hover: false, w: 220 };
    place(state, launch);
    el.addEventListener("mouseenter", () => { state.hover = true; });
    el.addEventListener("mouseleave", () => { state.hover = false; });
    el.addEventListener("click", () => onOpen?.(state.post));
    el.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        onOpen?.(state.post);
      }
    });
    layers[depth].appendChild(el);
    requestAnimationFrame(() => { state.w = el.offsetWidth || 220; });
    clouds.set(post.id, state);
    position(state, performance.now());
    return state;
  }

  function position(s, now) {
    const t = now / 1000;
    const par = (s.depth + 1) * 10;
    const x = s.x + (mouseX - 0.5) * -par;
    const y = s.yRatio * H + Math.sin(t * 0.6 + s.phase) * s.bob + (mouseY - 0.5) * -par * 0.5;
    s.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${s.scale.toFixed(3)})`;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const still = reduceMotion();
    for (const s of clouds.values()) {
      if (!still && !s.hover) {
        s.x += s.speed * dt;
        if (s.x > W + 40) s.x = -s.w * s.scale - 40;
      }
      position(s, still ? 0 : now);
    }
    raf = requestAnimationFrame(frame);
  }

  const onMouse = (evt) => {
    const rect = root.getBoundingClientRect();
    mouseX = (evt.clientX - rect.left) / rect.width;
    mouseY = (evt.clientY - rect.top) / rect.height;
  };
  root.addEventListener("pointermove", onMouse);
  const ro = new ResizeObserver(() => {
    W = root.clientWidth;
    H = root.clientHeight;
  });
  ro.observe(root);
  const onVisibility = () => {
    if (document.hidden) {
      running = false;
      cancelAnimationFrame(raf);
    } else if (!running) {
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);
  raf = requestAnimationFrame(frame);

  return {
    setPosts(posts) {
      for (const s of clouds.values()) s.el.remove();
      clouds.clear();
      // 最新的排在最前；最多 48 朵，再多天空就成了雾
      posts.slice(0, 48).forEach((p) => makeCloud(p));
    },
    add(post, opts) {
      if (clouds.has(post.id)) return false;
      makeCloud(post, opts);
      return true;
    },
    remove(ids) {
      for (const id of ids) {
        const s = clouds.get(id);
        if (!s) continue;
        clouds.delete(id);
        s.el.classList.add("cloud--leave");
        setTimeout(() => s.el.remove(), 650);
      }
    },
    update(id, patch) {
      const s = clouds.get(id);
      if (!s) return;
      Object.assign(s.post, patch);
      const count = s.el.querySelector("[data-count]");
      if (count) count.textContent = String(s.post.likes ?? 0);
      const likes = s.el.querySelector(".cloud__likes");
      if (likes && patch.liked !== undefined) likes.dataset.liked = String(patch.liked);
      s.scale = LAYERS[s.depth].scale + Math.min(0.16, (s.post.likes || 0) * 0.025);
    },
    get(id) {
      return clouds.get(id)?.post;
    },
    get size() {
      return clouds.size;
    },
    destroy() {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      root.removeEventListener("pointermove", onMouse);
    },
  };
}
