/**
 * 接口封装。
 *
 * 约定：所有函数成功时返回解析后的数据，失败时抛 ApiError（带 status 与 detail）。
 * 统一在这里处理"未登录"和"服务端 5xx"，让视图层只管 happy path。
 */

export class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `请求失败（${status}）`);
    this.status = status;
    this.detail = detail;
  }
}

async function request(path, { method = "GET", body, form, signal } = {}) {
  const init = { method, headers: {}, credentials: "same-origin", signal };
  if (form) {
    init.body = form;
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError(0, "网络不可达，请检查连接");
  }

  if (res.status === 204) return null;

  const type = res.headers.get("content-type") || "";
  const payload = type.includes("application/json")
    ? await res.json().catch(() => null)
    : await res.text();

  if (!res.ok) {
    const detail =
      (payload && payload.detail) ||
      (typeof payload === "string" && payload.slice(0, 200)) ||
      `HTTP ${res.status}`;
    throw new ApiError(res.status, detail);
  }
  return payload;
}

const qs = (params) => {
  const usable = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return usable.length ? "?" + new URLSearchParams(usable).toString() : "";
};

export const api = {
  // 账户
  me: () => request("/api/auth/me"),
  login: (username, password) => request("/api/auth/login", { method: "POST", body: { username, password } }),
  register: (payload) => request("/api/auth/register", { method: "POST", body: payload }),
  logout: () => request("/api/auth/logout", { method: "POST" }),
  members: () => request("/api/auth/members"),

  // 概览
  stats: () => request("/api/stats"),

  // 动态
  updates: (params) => request("/api/updates" + qs(params)),
  update: (slug) => request(`/api/updates/${encodeURIComponent(slug)}`),
  createUpdate: (payload) => request("/api/updates", { method: "POST", body: payload }),
  patchUpdate: (id, payload) => request(`/api/updates/${id}`, { method: "PATCH", body: payload }),
  deleteUpdate: (id) => request(`/api/updates/${id}`, { method: "DELETE" }),

  // 留言墙
  wall: (params) => request("/api/wall" + qs(params)),
  postWall: (payload) => request("/api/wall", { method: "POST", body: payload }),
  postWallMedia: (form) => request("/api/wall/media", { method: "POST", form }),
  likeWall: (id) => request(`/api/wall/${id}/like`, { method: "POST" }),
  moderateWall: (id, status) => request(`/api/wall/${id}`, { method: "PATCH", body: { status } }),
  deleteWall: (id) => request(`/api/wall/${id}`, { method: "DELETE" }),

  // 论坛
  categories: () => request("/api/forum/categories"),
  threads: (params) => request("/api/forum/threads" + qs(params)),
  thread: (id) => request(`/api/forum/threads/${id}`),
  createThread: (payload) => request("/api/forum/threads", { method: "POST", body: payload }),
  reply: (id, body) => request(`/api/forum/threads/${id}/replies`, { method: "POST", body: { body } }),

  // 广播
  broadcasts: (params) => request("/api/broadcast/messages" + qs(params)),
  channels: () => request("/api/broadcast/channels"),
  subscriptions: () => request("/api/broadcast/subscriptions"),
  setSubscription: (payload) => request("/api/broadcast/subscriptions", { method: "PUT", body: payload }),
  createBroadcast: (payload) => request("/api/broadcast/messages", { method: "POST", body: payload }),
  sendBroadcast: (id) => request(`/api/broadcast/messages/${id}/send`, { method: "POST" }),
  upsertChannel: (payload) => request("/api/broadcast/channels", { method: "POST", body: payload }),
  testChannel: (key) => request(`/api/broadcast/channels/${key}/test`, { method: "POST" }),

  // 管理台
  adminOverview: () => request("/api/admin/overview"),
  adminMembers: () => request("/api/admin/members"),
  setMemberRole: (id, role) => request(`/api/admin/members/${id}`, { method: "PATCH", body: { role } }),
  deleteMember: (id) => request(`/api/admin/members/${id}`, { method: "DELETE" }),
  deleteThread: (id) => request(`/api/forum/threads/${id}`, { method: "DELETE" }),
  deleteChannel: (key) => request(`/api/broadcast/channels/${key}`, { method: "DELETE" }),

  // 聊天
  chatHistory: (room = "lobby") => request(`/api/chat/history?room=${room}`),
  chatSshInfo: () => request("/api/chat/ssh"),
};

/** 订阅服务端事件流（SSE）。返回一个可关闭的句柄。 */
export function subscribeEvents(kinds, onEvent) {
  const url = "/api/stream?kinds=" + encodeURIComponent(kinds.join(","));
  const source = new EventSource(url, { withCredentials: true });
  for (const kind of kinds) {
    source.addEventListener(kind, (evt) => {
      try {
        onEvent(kind, JSON.parse(evt.data));
      } catch {
        /* 单条事件解析失败不应中断整个订阅 */
      }
    });
  }
  return source;
}