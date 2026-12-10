/**
 * 点阵地球：聊天室地图与首页地球共用的渲染器。
 *
 * 结构：一块 <canvas> 画陆地点阵、飞线与涟漪；其上一层 DOM 叠加图钉与消息气泡。
 * 气泡用 DOM 而不是画在 canvas 上，是因为文字要可选中、可换行、跟随主题变色，
 * 而且数量有限（每人最多一个），DOM 的开销可以忽略。
 *
 * 两种投影：
 *   flat  —— 等距圆柱投影，所有人同时可见，适合"看大家在说什么"；
 *   globe —— 正射投影的可拖拽地球，有人说话时自动转过去。
 *
 * 陆地数据来自 earth-data.js（Natural Earth 1:110m，1° 位图），无任何外部请求。
 */

import { EARTH } from "./earth-data.js";
import { clock, esc } from "./ui.js";
import { renderMentionsText } from "./mentions.js";

const D2R = Math.PI / 180;
const FLAT_TOP = 78;
const FLAT_BOTTOM = -56;
const FRESH_MS = 15000;
const MAX_FULL = 6;
const MAX_VISIBLE = 14;
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ── 陆地位图 ─────────────────────────────────────────────────────────────
let landBits = null;
function isLand(lat, lon) {
  if (!landBits) {
    const raw = atob(EARTH.bits);
    landBits = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) landBits[i] = raw.charCodeAt(i);
  }
  const r = Math.min(EARTH.rows - 1, Math.max(0, Math.floor(90 - lat)));
  const c = Math.min(EARTH.cols - 1, Math.max(0, Math.floor(lon + 180)));
  const i = r * EARTH.cols + c;
  return (landBits[i >> 3] >> (i & 7)) & 1;
}

/** 球面上近似等面积分布的陆地点（高纬度不会挤成一团） */
function globeDots(step) {
  const out = [];
  for (let lat = -84; lat <= 84; lat += step) {
    const n = Math.max(1, Math.round((360 * Math.cos(lat * D2R)) / step));
    for (let i = 0; i < n; i += 1) {
      const lon = -180 + ((i + 0.5) * 360) / n;
      if (isLand(lat, lon)) out.push([lat * D2R, lon * D2R]);
    }
  }
  return out;
}

function flatDots(step) {
  const out = [];
  for (let lat = FLAT_TOP - step / 2; lat > FLAT_BOTTOM; lat -= step) {
    for (let lon = -180 + step / 2; lon < 180; lon += step) {
      if (isLand(lat, lon)) out.push([lat, lon]);
    }
  }
  return out;
}

const hueColor = (hue, l = 52) => `hsl(${hue ?? 200} 62% ${l}%)`;

function cssVar(el, name, fallback) {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v || fallback;
}

/**
 * @param {HTMLElement} stage 容器（需有尺寸）
 * @param {object} options
 *   projection: "flat" | "globe"
 *   compact: 图钉只画小圆点、不显示气泡（首页地球）
 *   arcs: 画从"家"到每个人的飞线
 *   onPersonClick(person)
 */
export function createEarth(stage, options = {}) {
  const opts = { projection: "flat", compact: false, arcs: false, ...options };
  stage.dataset.projection = opts.projection;

  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const overlay = document.createElement("div");
  overlay.className = "earth-overlay";
  stage.append(canvas, overlay);
  const ctx = canvas.getContext("2d");

  const people = new Map(); // id → person
  const ripples = [];
  let home = null;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let flatCache = null;
  let palette = {};
  let raf = 0;
  let last = performance.now();
  let destroyed = false;

  // 地球姿态
  let lam0 = 112 * D2R; // 初始让亚洲朝向观众（中心经度）
  let phi0 = 22 * D2R;
  let target = null; // { lam, phi }
  let dragging = null;
  let idleUntil = 0;

  const dotsGlobe = globeDots(2.2);
  const dotsFlat = flatDots(2);

  // ── 尺寸与主题 ─────────────────────────────────────────────────────────
  function readPalette() {
    palette = {
      dot: cssVar(stage, "--map-dot", "rgba(36,66,120,.22)"),
      sky: cssVar(stage, "--sky", "#3478f6"),
      green: cssVar(stage, "--bamboo", "#0c9a78"),
      violet: cssVar(stage, "--violet", "#7a5cff"),
      ocean: cssVar(stage, "--map-ocean", "rgba(52,120,246,.05)"),
      dark: document.documentElement.getAttribute("data-theme") === "dark",
    };
    flatCache = null;
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    W = Math.max(1, rect.width);
    H = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    flatCache = null;
  }

  // ── 投影 ───────────────────────────────────────────────────────────────
  function flatFrame() {
    const span = FLAT_TOP - FLAT_BOTTOM;
    const scale = Math.min(W / 360, H / span) * 0.96;
    return { scale, x0: (W - 360 * scale) / 2, y0: (H - span * scale) / 2 };
  }

  function globeFrame() {
    // 半径留出余量：外圈辉光是 1.28R，必须完整落在画布内，否则会被裁成方形
    return { R: Math.min(W, H) * 0.38, cx: W / 2, cy: H / 2 };
  }

  /** 返回屏幕坐标与可见性；altitude 用于飞线（>1 表示离开地表） */
  function project(lat, lon, altitude = 1) {
    if (opts.projection === "flat") {
      const f = flatFrame();
      const la = Math.max(FLAT_BOTTOM, Math.min(FLAT_TOP, lat));
      const lift = (altitude - 1) * 60 * f.scale; // 平面地图上的"飞线"向上拱起
      return { x: f.x0 + (lon + 180) * f.scale, y: f.y0 + (FLAT_TOP - la) * f.scale - lift, z: 1, visible: true };
    }
    const { R, cx, cy } = globeFrame();
    const phi = lat * D2R;
    const dl = lon * D2R - lam0;
    const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(dl);
    const x = R * altitude * Math.cos(phi) * Math.sin(dl);
    const y = R * altitude * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(dl));
    // 只画朝向观众的半球；背面的飞线段直接隐藏，避免从球后"探出头"
    const visible = cosc > 0;
    return { x: cx + x, y: cy - y, z: cosc, visible };
  }

  // ── 绘制 ───────────────────────────────────────────────────────────────
  function drawFlatBase() {
    if (flatCache && flatCache.width === canvas.width) return flatCache;
    const off = document.createElement("canvas");
    off.width = canvas.width;
    off.height = canvas.height;
    const c = off.getContext("2d");
    c.scale(dpr, dpr);
    const f = flatFrame();
    // 经纬网：极淡，给地图一点"仪器感"
    c.strokeStyle = palette.ocean;
    c.lineWidth = 1;
    for (let lon = -150; lon <= 180; lon += 30) {
      const x = f.x0 + (lon + 180) * f.scale;
      c.beginPath();
      c.moveTo(x, f.y0);
      c.lineTo(x, f.y0 + (FLAT_TOP - FLAT_BOTTOM) * f.scale);
      c.stroke();
    }
    for (let lat = -30; lat <= 60; lat += 30) {
      const y = f.y0 + (FLAT_TOP - lat) * f.scale;
      c.beginPath();
      c.moveTo(f.x0, y);
      c.lineTo(f.x0 + 360 * f.scale, y);
      c.stroke();
    }
    c.fillStyle = palette.dot;
    const r = Math.max(0.8, f.scale * 0.62);
    c.beginPath();
    for (const [lat, lon] of dotsFlat) {
      const x = f.x0 + (lon + 180) * f.scale;
      const y = f.y0 + (FLAT_TOP - lat) * f.scale;
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, Math.PI * 2);
    }
    c.fill();
    flatCache = off;
    return off;
  }

  function drawGlobe() {
    const { R, cx, cy } = globeFrame();
    // 大气辉光
    const halo = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.28);
    halo.addColorStop(0, palette.dark ? "rgba(90,140,255,0.28)" : "rgba(80,140,255,0.22)");
    halo.addColorStop(1, "rgba(80,140,255,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.28, 0, Math.PI * 2);
    ctx.fill();
    // 球体
    const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
    if (palette.dark) {
      body.addColorStop(0, "#1b2a55");
      body.addColorStop(1, "#0a1124");
    } else {
      body.addColorStop(0, "#ffffff");
      body.addColorStop(1, "#dfe9fb");
    }
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // 陆地点：按"朝向观众的程度"分 4 档透明度批量填充，避免逐点改 globalAlpha
    const buckets = [[], [], [], []];
    const sinP = Math.sin(phi0);
    const cosP = Math.cos(phi0);
    for (const [phi, lam] of dotsGlobe) {
      const dl = lam - lam0;
      const cphi = Math.cos(phi);
      const cosc = sinP * Math.sin(phi) + cosP * cphi * Math.cos(dl);
      if (cosc <= 0.02) continue;
      const x = cx + R * cphi * Math.sin(dl);
      const y = cy - R * (cosP * Math.sin(phi) - sinP * cphi * Math.cos(dl));
      buckets[Math.min(3, Math.floor(cosc * 4))].push(x, y, cosc);
    }
    const base = Math.max(0.9, R / 190);
    buckets.forEach((pts, i) => {
      if (!pts.length) return;
      ctx.globalAlpha = 0.35 + i * 0.22;
      ctx.fillStyle = i >= 2 ? (palette.dark ? "#8fb4ff" : "#4b74c9") : palette.dot;
      ctx.beginPath();
      for (let k = 0; k < pts.length; k += 3) {
        const r = base * (0.55 + 0.45 * pts[k + 2]);
        ctx.moveTo(pts[k] + r, pts[k + 1]);
        ctx.arc(pts[k], pts[k + 1], r, 0, Math.PI * 2);
      }
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    // 边缘高光
    ctx.strokeStyle = palette.dark ? "rgba(140,180,255,0.25)" : "rgba(52,120,246,0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();
  }

  /** 大圆插值：home → person，抬高中段形成"飞线" */
  function drawArcs(now) {
    if (!opts.arcs || !home) return;
    const t = now / 1000;
    for (const p of people.values()) {
      if (Math.abs(p.lat - home.lat) < 0.5 && Math.abs(p.lon - home.lon) < 0.5) continue;
      const a = toVec(home.lat, home.lon);
      const b = toVec(p.lat, p.lon);
      const omega = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      if (omega < 1e-3) continue;
      const steps = 40;
      const pts = [];
      for (let i = 0; i <= steps; i += 1) {
        const s = i / steps;
        const k1 = Math.sin((1 - s) * omega) / Math.sin(omega);
        const k2 = Math.sin(s * omega) / Math.sin(omega);
        const v = [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
        const lat = Math.asin(v[2]) / D2R;
        const lon = Math.atan2(v[1], v[0]) / D2R;
        const alt = 1 + Math.sin(Math.PI * s) * Math.min(0.32, omega * 0.22);
        pts.push(project(lat, lon, alt));
      }
      const grad = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[steps].x, pts[steps].y);
      grad.addColorStop(0, palette.green);
      grad.addColorStop(1, hueColor(p.hue, 60));
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 6]);
      ctx.lineDashOffset = reduceMotion() ? 0 : -t * 18;
      ctx.beginPath();
      let pen = false;
      for (const q of pts) {
        if (!q.visible) { pen = false; continue; }
        if (pen) ctx.lineTo(q.x, q.y);
        else ctx.moveTo(q.x, q.y);
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawRipples(now) {
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      const r = ripples[i];
      const age = (now - r.t0) / 1600;
      if (age >= 1) { ripples.splice(i, 1); continue; }
      const q = project(r.lat, r.lon);
      if (!q.visible) continue;
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = 1 - age;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(q.x, q.y, 8 + age * 46, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function placePins() {
    const groups = new Map();
    for (const p of people.values()) {
      const key = `${p.lat.toFixed(1)},${p.lon.toFixed(1)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const spread = opts.compact ? 7 : 26;
    for (const list of groups.values()) {
      list.sort((a, b) => a.id - b.id);
      list.forEach((p, i) => {
        // 同城多人：按黄金角螺旋错开，避免图钉完全重叠
        const ang = i * 2.399963;
        const rad = i === 0 ? 0 : spread * Math.sqrt(i);
        const q = project(p.lat, p.lon);
        const x = q.x + Math.cos(ang) * rad;
        const y = q.y + Math.sin(ang) * rad;
        p.sx = x;
        p.sy = y;
        p.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        const hidden = !q.visible || q.z < 0.08;
        if (p.hidden !== hidden) {
          p.hidden = hidden;
          p.el.dataset.hidden = String(hidden);
        }
        // 背面边缘的图钉略微缩小，增强立体感
        if (opts.projection === "globe" && !opts.compact) {
          p.el.style.opacity = hidden ? "0" : String(Math.min(1, 0.35 + q.z));
        } else {
          p.el.style.opacity = "";
        }
      });
    }
    declutter();
  }

  /**
   * 气泡避让：按新旧顺序摆放，最新的留在图钉正上方；与已摆放气泡重叠的
   * 往上抬（--lift），并由 CSS 画一条细引线连回图钉。同城或邻近城市
   * （莫干山 / 杭州）在平面图上只差几个像素，不避让就会叠成一团。
   */
  function declutter() {
    if (opts.compact) return;
    const ranked = [...people.values()]
      .filter((p) => p.bubbleEl && !p.bubbleEl.hidden && !p.hidden)
      .sort((a, b) => a.rank - b.rank);
    const placed = [];
    for (const p of ranked) {
      const w = p.bw || 180;
      const h = p.bh || 56;
      const left = p.sx - w / 2;
      const base = p.sy - 26; // 气泡底边（含尾巴）距图钉中心的默认高度
      let lift = 0;
      for (let k = 0; k < 24; k += 1) {
        const bottom = base - lift;
        const top = bottom - h;
        const hit = placed.find((r) => left < r.r && left + w > r.l && top < r.b && bottom > r.t);
        if (!hit) break;
        lift += bottom - (hit.t - 8);
      }
      placed.push({ l: left, r: left + w, t: base - lift - h, b: base - lift });
      if (p.lift !== lift) {
        p.lift = lift;
        p.bubbleEl.style.setProperty("--lift", `${lift.toFixed(0)}px`);
        p.bubbleEl.classList.toggle("bubble--lifted", lift > 0);
      }
    }
  }

  function measure(p) {
    if (!p.bubbleEl || p.bubbleEl.hidden) return;
    p.bw = p.bubbleEl.offsetWidth;
    p.bh = p.bubbleEl.offsetHeight + 8;
  }

  function frame(now) {
    if (destroyed) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    if (opts.projection === "globe") {
      if (target) {
        let d = target.lam - lam0;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        lam0 += d * Math.min(1, dt * 3.2);
        phi0 += (target.phi - phi0) * Math.min(1, dt * 3.2);
        if (Math.abs(d) < 0.002 && Math.abs(target.phi - phi0) < 0.002) target = null;
      } else if (!dragging && now > idleUntil && !reduceMotion()) {
        // 自西向东自转：地表从左（西）向右（东）移动，即视点中心经度递减。
        // 写成 += 会让地球倒着转（东→西）。
        lam0 -= dt * (opts.compact ? 0.12 : 0.06);
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (opts.projection === "flat") {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(drawFlatBase(), 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else {
      drawGlobe();
    }
    drawArcs(now);
    drawRipples(now);
    placePins();
    raf = requestAnimationFrame(frame);
  }

  // ── 人与气泡 ───────────────────────────────────────────────────────────
  function pinHtml(p) {
    if (opts.compact) {
      return `<span class="pin__dot" style="background:${hueColor(p.hue)};width:12px;height:12px;left:-6px;top:-6px;border-width:2px" title="${esc(p.name)}${p.city ? " · " + esc(p.city) : ""}"></span>`;
    }
    const initial = esc(String(p.name || "?").trim().charAt(0).toUpperCase());
    return `
      <span class="pin__dot" style="background:${hueColor(p.hue)}" title="${esc(p.name)}${p.city ? " · " + esc(p.city) : ""}">${initial}</span>
      <span class="pin__label">${esc(p.name)}${p.city ? ` · ${esc(p.city)}` : ""}</span>`;
  }

  function upsertPerson(raw) {
    const geo = raw.geo;
    if (!geo || geo.lat == null || geo.lon == null) return null;
    let p = people.get(raw.id);
    if (!p) {
      const el = document.createElement("div");
      el.className = "pin";
      el.style.setProperty("--pin-color", hueColor(raw.avatar_hue));
      overlay.appendChild(el);
      p = { id: raw.id, el, bubbleEl: null, last: null, hidden: false };
      people.set(raw.id, p);
      el.addEventListener("click", () => {
        focus(p.id);
        opts.onPersonClick?.(p);
      });
    }
    p.name = raw.display_name;
    p.hue = raw.avatar_hue ?? p.hue ?? 200;
    p.lat = geo.lat;
    p.lon = geo.lon;
    p.city = geo.city || null;
    if (raw.last && (!p.last || raw.last.created_at >= p.last.created_at)) p.last = raw.last;
    const bubble = p.bubbleEl;
    p.el.innerHTML = pinHtml(p);
    if (bubble) p.el.appendChild(bubble);
    return p;
  }

  function renderBubble(p, fresh) {
    if (opts.compact || !p.last) return;
    if (!p.bubbleEl) {
      p.bubbleEl = document.createElement("div");
      p.bubbleEl.className = "bubble";
      p.el.appendChild(p.bubbleEl);
    } else if (fresh) {
      // 重新触发弹出动画
      p.bubbleEl.style.animation = "none";
      void p.bubbleEl.offsetWidth;
      p.bubbleEl.style.animation = "";
    }
    p.bubbleEl.innerHTML = `
      <div class="bubble__name" style="color:${hueColor(p.hue, 44)}">${esc(p.name)}
        <time>${esc(clock(p.last.created_at))}${p.last.source === "ssh" ? " · ssh" : ""}</time></div>
      <div class="bubble__text">${renderMentionsText(p.last.body)}</div>`;
    p.el.classList.add("pin--talking");
  }

  /** 按最近发言排序：最新 6 条完整显示，其后的缩成一行，再往后隐藏 */
  function refreshBubbles() {
    if (opts.compact) return;
    const ranked = [...people.values()]
      .filter((p) => p.last)
      .sort((a, b) => (a.last.created_at < b.last.created_at ? 1 : -1));
    const now = Date.now();
    // 窄屏（手机）上地图只有几百像素宽：少放几个完整气泡，其余缩成一行或隐藏
    const narrow = W < 640;
    const maxFull = narrow ? 2 : MAX_FULL;
    const maxVisible = narrow ? 4 : MAX_VISIBLE;
    ranked.forEach((p, i) => {
      if (!p.bubbleEl) renderBubble(p, false);
      const el = p.bubbleEl;
      const age = now - new Date(p.last.created_at).getTime();
      el.hidden = i >= maxVisible;
      el.classList.toggle("bubble--fresh", age < FRESH_MS);
      el.classList.toggle("bubble--stale", i >= maxFull);
      p.el.classList.toggle("pin--talking", !el.hidden);
      p.el.style.zIndex = String(1000 - i);
      p.rank = i;
      measure(p);
    });
  }

  function setPeople(list) {
    const keep = new Set();
    for (const raw of list || []) {
      const p = upsertPerson(raw);
      if (p) keep.add(p.id);
    }
    for (const [id, p] of people) {
      if (!keep.has(id)) {
        p.el.remove();
        people.delete(id);
      }
    }
    refreshBubbles();
  }

  /** 一条新消息：在发言人头顶弹出气泡、泛起涟漪；地球模式下转过去。 */
  function say(msg) {
    if (!msg.author_id) return false; // 作者已被删除的历史消息没有位置可放
    const known = people.get(msg.author_id);
    const p = upsertPerson({
      id: msg.author_id,
      display_name: msg.display_name,
      avatar_hue: msg.avatar_hue ?? known?.hue,
      geo: msg.geo || (known && { lat: known.lat, lon: known.lon, city: known.city }),
    });
    if (!p) return false;
    p.last = { body: msg.body, created_at: msg.created_at, source: msg.source, id: msg.id };
    renderBubble(p, true);
    refreshBubbles();
    ripples.push({ lat: p.lat, lon: p.lon, t0: performance.now(), color: hueColor(p.hue, 58) });
    if (opts.projection === "globe") focus(p.id);
    return true;
  }

  function removeMessage(id) {
    for (const p of people.values()) {
      if (p.last && p.last.id === id && p.bubbleEl) {
        p.bubbleEl.remove();
        p.bubbleEl = null;
        p.last = null;
        p.el.classList.remove("pin--talking");
      }
    }
  }

  function focus(id) {
    const p = people.get(id);
    if (!p || opts.projection !== "globe") return;
    target = { lam: p.lon * D2R, phi: Math.max(-50, Math.min(50, p.lat * 0.7)) * D2R };
    idleUntil = performance.now() + 6000;
  }

  function setProjection(value) {
    opts.projection = value;
    stage.dataset.projection = value;
    flatCache = null;
  }

  // ── 交互：拖拽旋转地球 ─────────────────────────────────────────────────
  const onDown = (evt) => {
    if (opts.projection !== "globe") return;
    dragging = { x: evt.clientX, y: evt.clientY, lam: lam0, phi: phi0 };
    target = null;
    canvas.setPointerCapture?.(evt.pointerId);
  };
  const onMove = (evt) => {
    if (!dragging) return;
    const { R } = globeFrame();
    lam0 = dragging.lam - (evt.clientX - dragging.x) / R;
    phi0 = Math.max(-70 * D2R, Math.min(70 * D2R, dragging.phi + (evt.clientY - dragging.y) / R));
  };
  const onUp = () => {
    dragging = null;
    idleUntil = performance.now() + 3000;
  };
  canvas.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);

  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);
  const mo = new MutationObserver(() => readPalette());
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-skin"] });
  const ticker = setInterval(refreshBubbles, 5000);

  readPalette();
  resize();
  raf = requestAnimationFrame(frame);

  return {
    setPeople,
    upsertPerson: (p) => { upsertPerson(p); refreshBubbles(); },
    say,
    removeMessage,
    focus,
    setProjection,
    setHome(geo) { home = geo && geo.lat != null ? geo : null; },
    get size() { return people.size; },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      clearInterval(ticker);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      canvas.remove();
      overlay.remove();
    },
  };
}

function toVec(lat, lon) {
  const p = lat * D2R;
  const l = lon * D2R;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}
