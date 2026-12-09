/**
 * 云海：留言墙的主视图。每条留言（文字 / 照片 / 语音 / 视频）是一朵飘过的云。
 *
 * 动画只改 transform（合成层），不触发布局；一个 rAF 驱动所有云。
 *
 * 可点性是第一约束，其次才是好看：
 *   · 所有云在同一个容器里，容器本身不接收指针事件——早期版本按景深分了三个
 *     铺满整个天空的图层，最上层的空白图层挡住了下面两层所有云的点击；
 *   · 云按"航道"排布：同一航道速度相同、等距排开，永远不会互相追尾叠在一起；
 *     相邻航道像砌砖一样错开半个间距。航道放不下时多出来的云在画面外轮转进场；
 *   · 指针进入天空，所有云减速；悬停在某朵云上，它所在的整条航道停下
 *     （只停一朵会被后面同速的云追上盖住），并把它提到最前面。
 * 景深仍然保留：不同航道大小、速度、透明度不同，加上鼠标视差。
 * 页面隐藏或离开视图时停止动画；prefers-reduced-motion 时云静止不动。
 */

import { avatar, esc, fromNow } from "./ui.js";
import { renderMentionsText } from "./mentions.js";

const KIND_ICON = { image: "📷", video: "🎬", audio: "🎙", text: "" };
const DEPTHS = [
  { scale: 0.78, speed: 10 },
  { scale: 0.9, speed: 15 },
  { scale: 1.0, speed: 21 },
];
const SPACING = 310; // 同航道两朵云的最小间距（未缩放像素）
const MARGIN = 300; // 画面左右之外的"候场区"
const LANE_GAP = 112; // 航道之间的最小垂直间距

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
    media = `<div class="cloud__thumb"><img data-src="${esc(p.media_url)}" alt="" decoding="async" /></div>`;
  } else if (p.kind === "video" && p.media_url) {
    media = `<div class="cloud__thumb"><video data-src="${esc(p.media_url)}#t=0.1" muted preload="metadata" playsinline></video>
      <div class="cloud__play"><span>▶</span></div></div>`;
  } else if (p.kind === "audio") {
    media = `<div class="cloud__wave" aria-hidden="true">${"<i></i>".repeat(11)}</div>`;
  }
  const text = p.text ? `<div class="cloud__text">${renderMentionsText(p.text)}</div>` : "";
  return `
    <div class="cloud__inner">
      <div class="cloud__body">
        <div class="cloud__who">${avatar(name, hue, 18, p.avatar_url)}<span>${esc(name)}</span>${p.mood ? `<span>· ${esc(p.mood)}</span>` : ""}</div>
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
export function createSky(root, { onOpen, onHover } = {}) {
  root.insertAdjacentHTML(
    "beforeend",
    `<div class="sky__stars" aria-hidden="true"></div><div class="sky__orb" aria-hidden="true"></div>
     ${RIDGES}<div class="sky__clouds"></div>`,
  );
  const container = root.querySelector(".sky__clouds");
  const clouds = new Map(); // id → state
  let lanes = [];
  let W = root.clientWidth;
  let H = root.clientHeight;
  let raf = 0;
  let last = performance.now();
  let mouseX = 0.5;
  let mouseY = 0.5;
  let pointerInside = false;
  let pace = 1; // 指针在天空里时缓慢降到 0.3
  let running = true;

  // ── 航道 ────────────────────────────────────────────────────────────────
  function buildLanes() {
    const top = H * 0.05;
    const bottom = H * 0.62; // 再往下是山脊与底部提示
    const count = Math.max(3, Math.min(6, Math.floor((bottom - top) / LANE_GAP) + 1));
    const step = (bottom - top) / Math.max(1, count - 1);
    // 景深交错：远、近、中……让相邻航道大小不同，层次更明显
    const order = [0, 2, 1, 2, 0, 1];
    lanes = Array.from({ length: count }, (_, j) => {
      const d = DEPTHS[order[j % order.length]];
      return {
        index: j,
        depth: order[j % order.length],
        y: top + j * step,
        scale: d.scale,
        speed: d.speed,
        loop: W + MARGIN * 2,
        hoverHold: false, // 指针停在本航道的某朵云上
        boardHold: false, // 留言板正在指向本航道的某朵云
        shift: 0, // 尚未完成的平滑位移（focus 时把目标云移到画面中央）
        members: [],
      };
    });
  }

  /** 把一条航道上的云等距排开；相邻航道错开半个间距 */
  function layoutLane(lane) {
    const gap = SPACING * lane.scale;
    lane.loop = Math.max(W + MARGIN * 2, lane.members.length * gap);
    const spacing = lane.loop / Math.max(1, lane.members.length);
    const offset = (lane.index % 2) * spacing * 0.5;
    lane.members.forEach((s, i) => {
      s.x = -MARGIN + ((offset + i * spacing) % lane.loop);
    });
  }

  function assignLanes(states) {
    lanes.forEach((l) => { l.members = []; });
    // 最新的留言依次分到各航道，保证每条航道都有新内容
    states.forEach((s, i) => {
      const lane = lanes[i % lanes.length];
      s.lane = lane;
      lane.members.push(s);
      applyLaneStyle(s);
    });
    lanes.forEach(layoutLane);
  }

  function applyLaneStyle(s) {
    const lane = s.lane;
    s.scale = lane.scale + Math.min(0.12, (s.post.likes || 0) * 0.02);
    s.el.dataset.depth = String(lane.depth);
    // 越靠下、越近的航道越靠前；悬停时由 CSS 提到最前
    s.el.style.zIndex = String(10 + lane.depth * 10 + lane.index);
  }

  // ── 云 ──────────────────────────────────────────────────────────────────
  function makeCloud(post, { launch = false } = {}) {
    const el = document.createElement("div");
    el.className = "cloud" + (launch ? " cloud--launch" : "");
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", `${post.user_name || post.guest_name || "访客"}：${post.text || post.kind}`);
    el.innerHTML = cloudContent(post);
    const state = {
      post,
      el,
      x: 0,
      lane: null,
      scale: 1,
      phase: seeded(post.id, 4) * Math.PI * 2,
      bob: 3 + seeded(post.id, 6) * 4,
      w: 220,
      offscreen: false,
      mediaLoaded: false,
    };
    requestAnimationFrame(() => { state.w = el.offsetWidth || 220; });
    const hold = (on) => {
      if (state.lane) state.lane.hoverHold = on;
      el.classList.toggle("cloud--front", on);
      onHover?.(on ? state.post.id : null);
    };
    el.addEventListener("pointerenter", () => hold(true));
    el.addEventListener("pointerleave", () => hold(false));
    el.addEventListener("focus", () => hold(true));
    el.addEventListener("blur", () => hold(false));
    el.addEventListener("click", () => onOpen?.(state.post));
    el.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        onOpen?.(state.post);
      }
    });
    container.appendChild(el);
    clouds.set(post.id, state);
    return state;
  }

  /** 新放飞的云：放进云最少的近景航道，落在画面内最大的空档中间 */
  function insertLive(state) {
    const candidates = [...lanes].sort(
      (a, b) => a.members.length - b.members.length || b.depth - a.depth,
    );
    const lane = candidates[0];
    state.lane = lane;
    applyLaneStyle(state);
    const xs = lane.members.map((m) => m.x).filter((x) => x > -MARGIN && x < W).sort((a, b) => a - b);
    const edges = [-MARGIN / 2, ...xs, W - 160];
    let best = { gap: -1, at: W * 0.4 };
    for (let i = 1; i < edges.length; i += 1) {
      const gap = edges[i] - edges[i - 1];
      if (gap > best.gap) best = { gap, at: edges[i - 1] + gap / 2 - 110 };
    }
    state.x = Math.max(0, best.at);
    lane.members.push(state);
    lane.loop += SPACING * lane.scale; // 腾出位置，循环回来时不会和别人撞上
  }

  /** 航道循环区间 [lo, lo+loop)：云从右侧出画后回到左侧候场区 */
  function wrap(lane, x) {
    const lo = W + MARGIN - lane.loop;
    return lo + ((((x - lo) % lane.loop) + lane.loop) % lane.loop);
  }

  function loadMedia(s) {
    s.mediaLoaded = true;
    s.el.querySelectorAll("[data-src]").forEach((m) => {
      m.src = m.dataset.src;
      m.removeAttribute("data-src");
    });
  }

  function position(s, now) {
    // 完全在画面外的云：隐藏且跳过变换——云多到几百朵时这是主要开销
    const off = s.x > W + 40 || s.x + s.w * s.scale < -40;
    if (off !== s.offscreen) {
      s.offscreen = off;
      s.el.style.visibility = off ? "hidden" : "";
    }
    if (off) return;
    if (!s.mediaLoaded) loadMedia(s);
    const t = now / 1000;
    const par = (s.lane.depth + 1) * 8;
    const x = s.x + (mouseX - 0.5) * -par;
    const y = s.lane.y + Math.sin(t * 0.6 + s.phase) * s.bob + (mouseY - 0.5) * -par * 0.5;
    s.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${s.scale.toFixed(3)})`;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const still = reduceMotion();
    pace += ((pointerInside ? 0.3 : 1) - pace) * Math.min(1, dt * 4);
    for (const lane of lanes) {
      let dx = 0;
      if (lane.shift) {
        // focus：整条航道一起平移，间距不变，目标云滑到画面中央
        const step = Math.abs(lane.shift) < 0.5 ? lane.shift : lane.shift * Math.min(1, dt * 5);
        lane.shift -= step;
        dx += step;
      }
      if (!still && !lane.hoverHold && !lane.boardHold) dx += lane.speed * pace * dt;
      if (!dx) continue;
      for (const s of lane.members) s.x = wrap(lane, s.x + dx);
    }
    for (const s of clouds.values()) if (s.lane) position(s, still ? 0 : now);
    raf = requestAnimationFrame(frame);
  }

  const onMouse = (evt) => {
    const rect = root.getBoundingClientRect();
    mouseX = (evt.clientX - rect.left) / rect.width;
    mouseY = (evt.clientY - rect.top) / rect.height;
  };
  const onEnter = () => { pointerInside = true; };
  const onLeave = () => {
    pointerInside = false;
    lanes.forEach((l) => { l.hoverHold = false; });
  };
  root.addEventListener("pointermove", onMouse);
  root.addEventListener("pointerenter", onEnter);
  root.addEventListener("pointerleave", onLeave);

  const relayout = () => {
    const ordered = [...clouds.values()].sort((a, b) => b.post.id - a.post.id);
    buildLanes();
    assignLanes(ordered);
  };
  const ro = new ResizeObserver(() => {
    const changed = Math.abs(root.clientWidth - W) > 4 || Math.abs(root.clientHeight - H) > 4;
    W = root.clientWidth;
    H = root.clientHeight;
    if (changed && W > 0 && H > 0) relayout();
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
  buildLanes();
  raf = requestAnimationFrame(frame);

  return {
    setPosts(posts) {
      for (const s of clouds.values()) s.el.remove();
      clouds.clear();
      // 全部上天（与右侧留言板一一对应）；航道放不下的在画面外轮转，同屏不会是一团雾
      posts.forEach((p) => makeCloud(p));
      relayout();
    },
    /** 追加更早的留言（"加载更多"）：排到各航道队尾，不打乱正在飘的云 */
    addMany(posts) {
      for (const post of posts) {
        if (clouds.has(post.id)) continue;
        const state = makeCloud(post);
        const lane = [...lanes].sort((a, b) => a.members.length - b.members.length)[0];
        state.lane = lane;
        applyLaneStyle(state);
        const gap = SPACING * lane.scale;
        const minX = lane.members.length ? Math.min(...lane.members.map((m) => m.x)) : -MARGIN;
        lane.loop += gap;
        state.x = minX - gap;
        lane.members.push(state);
      }
    },
    /** 把某朵云所在航道平移到让它居中；返回是否找到 */
    focus(id) {
      const s = clouds.get(id);
      if (!s || !s.lane) return false;
      const lane = s.lane;
      const target = W / 2 - (s.w * s.scale) / 2;
      // 走最短的一边（循环航道上向左或向右都能到）
      let delta = (target - (s.x + lane.shift)) % lane.loop;
      if (delta > lane.loop / 2) delta -= lane.loop;
      if (delta < -lane.loop / 2) delta += lane.loop;
      lane.shift += delta;
      return true;
    },
    /** 留言板指向的云：发光、置前、所在航道停下；null 取消 */
    highlight(id) {
      for (const s of clouds.values()) {
        const on = s.post.id === id;
        if (s.el.classList.contains("cloud--linked") !== on) s.el.classList.toggle("cloud--linked", on);
      }
      lanes.forEach((l) => { l.boardHold = false; });
      const s = id == null ? null : clouds.get(id);
      if (s?.lane) s.lane.boardHold = true;
    },
    add(post, opts) {
      if (clouds.has(post.id)) return false;
      const state = makeCloud(post, opts);
      insertLive(state);
      return true;
    },
    remove(ids) {
      for (const id of ids) {
        const s = clouds.get(id);
        if (!s) continue;
        clouds.delete(id);
        if (s.lane) s.lane.members = s.lane.members.filter((m) => m !== s);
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
      if (s.lane) applyLaneStyle(s);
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
      root.removeEventListener("pointerenter", onEnter);
      root.removeEventListener("pointerleave", onLeave);
    },
  };
}
