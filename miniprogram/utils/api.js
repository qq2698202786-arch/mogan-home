const { getApiBase } = require("./config");

const TOKEN_KEY = "mogan_session_token";

function getToken() {
  try {
    return wx.getStorageSync(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function setToken(token) {
  if (token) wx.setStorageSync(TOKEN_KEY, token);
  else wx.removeStorageSync(TOKEN_KEY);
}

function absUrl(path) {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBase();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function wsUrl(path) {
  const base = getApiBase().replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
  const tok = getToken();
  const sep = path.includes("?") ? "&" : "?";
  return `${base}${path}${tok ? `${sep}token=${encodeURIComponent(tok)}` : ""}`;
}

function buildGameHandoffUrl(gamePath) {
  const base = getApiBase();
  const tok = getToken();
  if (!gamePath) return base;
  if (/^https?:\/\//i.test(gamePath)) return gamePath;
  const rel = gamePath.startsWith("/") ? gamePath : `/${gamePath}`;
  if (tok && (rel.startsWith("/games/") || rel.startsWith("/arcade/"))) {
    return `${base}/api/auth/webview-handoff?token=${encodeURIComponent(tok)}&next=${encodeURIComponent(rel)}`;
  }
  return `${base}${rel}`;
}

function request(path, { method = "GET", data } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { "Content-Type": "application/json" };
    const tok = getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    wx.request({
      url: absUrl(path),
      method,
      data,
      header: headers,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
          return;
        }
        const detail = (res.data && res.data.detail) || `请求失败 (${res.statusCode})`;
        reject({ status: res.statusCode, detail });
      },
      fail(err) {
        reject({ status: 0, detail: err.errMsg || "网络不可达，请检查后端地址或域名校验设置" });
      },
    });
  });
}

function uploadFile(path, filePath, name = "file") {
  return new Promise((resolve, reject) => {
    const headers = {};
    const tok = getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    wx.uploadFile({
      url: absUrl(path),
      filePath,
      name,
      header: headers,
      success(res) {
        let data = {};
        try {
          data = JSON.parse(res.data || "{}");
        } catch {
          data = {};
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(data);
        } else {
          reject({ status: res.statusCode, detail: data.detail || `上传失败 (${res.statusCode})` });
        }
      },
      fail(err) {
        reject({ status: 0, detail: err.errMsg || "上传失败" });
      },
    });
  });
}

function fromNow(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days} 天前`;
  return String(iso).slice(0, 10);
}

function plainExcerpt(md, limit = 110) {
  const s = String(md || "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "[图]")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > limit ? s.slice(0, limit - 1) + "…" : s;
}

module.exports = {
  getToken,
  setToken,
  absUrl,
  wsUrl,
  buildGameHandoffUrl,
  fromNow,
  plainExcerpt,

  // Auth
  me: () => request("/api/auth/me"),
  loginToken: (username, password) =>
    request("/api/auth/token", { method: "POST", data: { username, password } }),
  logout: () => request("/api/auth/logout", { method: "POST" }),

  // Unified Feed (动态广场)
  posts: (params = {}) => {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    return request(`/api/posts${qs ? `?${qs}` : ""}`);
  },
  post: (id) => request(`/api/posts/${id}`),
  createPost: (payload) => request("/api/posts", { method: "POST", data: payload }),
  uploadPostMedia: (filePath) => uploadFile("/api/posts/media", filePath, "file"),
  likePost: (id) => request(`/api/posts/${id}/like`, { method: "POST" }),
  replyPost: (id, body) => request(`/api/posts/${id}/replies`, { method: "POST", data: { body } }),
  deletePost: (id) => request(`/api/posts/${id}`, { method: "DELETE" }),
  deletePostReply: (replyId) => request(`/api/posts/replies/${replyId}`, { method: "DELETE" }),

  // Arcade (娱乐中心)
  games: () => request("/api/games"),

  // Chat (聊天室)
  chatHistory: (room = "lobby") => request(`/api/chat/history?room=${encodeURIComponent(room)}`),
  sendChatHttp: (body, room = "lobby") =>
    request("/api/chat/messages", { method: "POST", data: { body, room } }),

  // Broadcast & Mentions
  broadcasts: () => request("/api/broadcast/messages"),
  mentions: () => request("/api/mentions?limit=20"),
  readAllMentions: () => request("/api/mentions/read-all", { method: "POST" }),
};
