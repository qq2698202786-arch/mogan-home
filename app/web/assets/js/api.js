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
  updateProfile: (payload) => request("/api/auth/profile", { method: "PATCH", body: payload }),
  uploadAvatar: (form) => request("/api/auth/avatar", { method: "POST", form }),
  removeAvatar: () => request("/api/auth/avatar", { method: "DELETE" }),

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
  uploadForumImage: (form) => request("/api/forum/media", { method: "POST", form }),

  // 统一动态广场（合并留言墙 + 论坛）
  posts: (params) => request("/api/posts" + qs(params)),
  post: (id) => request(`/api/posts/${id}`),
  postByThread: (threadId) => request(`/api/posts/by-thread/${threadId}`),
  createPost: (payload) => request("/api/posts", { method: "POST", body: payload }),
  uploadPostMedia: (form) => request("/api/posts/media", { method: "POST", form }),
  likePost: (id) => request(`/api/posts/${id}/like`, { method: "POST" }),
  replyPost: (id, body) => request(`/api/posts/${id}/replies`, { method: "POST", body: { body } }),
  deletePost: (id) => request(`/api/posts/${id}`, { method: "DELETE" }),
  deletePostReply: (id) => request(`/api/posts/replies/${id}`, { method: "DELETE" }),
  pinPost: (id) => request(`/api/posts/${id}/pin`, { method: "POST" }),
  lockPost: (id) => request(`/api/posts/${id}/lock`, { method: "POST" }),

  // 首页专题影像墙
  gallery: () => request("/api/gallery"),
  gallerySectionItems: (slug, params) => request(`/api/gallery/sections/${encodeURIComponent(slug)}/items` + qs(params)),
  createGallerySection: (payload) => request("/api/gallery/sections", { method: "POST", body: payload }),
  patchGallerySection: (id, payload) => request(`/api/gallery/sections/${id}`, { method: "PATCH", body: payload }),
  deleteGallerySection: (id) => request(`/api/gallery/sections/${id}`, { method: "DELETE" }),
  uploadGalleryItems: (sectionId, form) => request(`/api/gallery/sections/${sectionId}/upload`, { method: "POST", form }),
  patchGalleryItem: (id, payload) => request(`/api/gallery/items/${id}`, { method: "PATCH", body: payload }),
  deleteGalleryItem: (id) => request(`/api/gallery/items/${id}`, { method: "DELETE" }),
  batchDeleteGalleryItems: (ids) => request("/api/gallery/items/batch-delete", { method: "POST", body: { ids } }),
  batchMoveGalleryItems: (ids, section_id) =>
    request("/api/gallery/items/batch-move", { method: "POST", body: { ids, section_id } }),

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
  adminRoles: () => request("/api/admin/roles"),
  adminMembers: (params) => request("/api/admin/members" + qs(params)),
  createMember: (payload) => request("/api/admin/members", { method: "POST", body: payload }),
  patchMember: (id, payload) => request(`/api/admin/members/${id}`, { method: "PATCH", body: payload }),
  setMemberRole: (id, role) => request(`/api/admin/members/${id}`, { method: "PATCH", body: { role } }),
  resetPassword: (id) => request(`/api/admin/members/${id}/password`, { method: "POST" }),
  setMemberGeo: (id, payload) => request(`/api/admin/members/${id}/geo`, { method: "PUT", body: payload }),
  deleteMember: (id) => request(`/api/admin/members/${id}`, { method: "DELETE" }),
  adminWall: (params) => request("/api/admin/wall" + qs(params)),
  wallBatch: (ids, action) => request("/api/admin/wall/batch", { method: "POST", body: { ids, action } }),
  deleteThread: (id) => request(`/api/forum/threads/${id}`, { method: "DELETE" }),
  pinThread: (id) => request(`/api/forum/threads/${id}/pin`, { method: "POST" }),
  lockThread: (id) => request(`/api/forum/threads/${id}/lock`, { method: "POST" }),
  moveThread: (id, categoryId) =>
    request(`/api/admin/forum/threads/${id}`, { method: "PATCH", body: { category_id: categoryId } }),
  deleteReply: (id) => request(`/api/forum/replies/${id}`, { method: "DELETE" }),
  createCategory: (payload) => request("/api/admin/forum/categories", { method: "POST", body: payload }),
  updateCategory: (id, payload) => request(`/api/admin/forum/categories/${id}`, { method: "PATCH", body: payload }),
  deleteCategory: (id) => request(`/api/admin/forum/categories/${id}`, { method: "DELETE" }),
  adminChat: (params) => request("/api/admin/chat" + qs(params)),
  adminSettings: () => request("/api/admin/settings"),
  saveSettings: (values) => request("/api/admin/settings", { method: "PUT", body: { values } }),
  adminContent: () => request("/api/admin/content"),
  saveContent: (values) => request("/api/admin/content", { method: "PUT", body: { values } }),
  uploadContentImage: (form) => request("/api/admin/content/image", { method: "POST", form }),
  uploadContentMedia: (form) => request("/api/admin/content/media", { method: "POST", form }),
  audit: (params) => request("/api/admin/audit" + qs(params)),
  deleteChannel: (key) => request(`/api/broadcast/channels/${key}`, { method: "DELETE" }),

  // 聊天
  chatHistory: (room = "lobby") => request(`/api/chat/history?room=${room}`),
  chatGeo: () => request("/api/chat/geo"),
  deleteChat: (id) => request(`/api/chat/messages/${id}`, { method: "DELETE" }),
  chatSshInfo: () => request("/api/chat/ssh"),

  // @提及
  mentions: (params) => request("/api/mentions" + qs(params)),
  mentionCandidates: (params) => request("/api/mentions/candidates" + qs(params)),
  readMention: (id) => request(`/api/mentions/${id}/read`, { method: "POST" }),
  readAllMentions: () => request("/api/mentions/read-all", { method: "POST" }),

  // 娱乐中心
  games: () => request("/api/games"),
};

/** 当前用户是否拥有某项权限（仅用于决定显示哪些按钮；服务端会再校验） */
export const can = (user, perm) => Boolean(user && (user.permissions || []).includes(perm));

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

/**
 * 应用内事件：app.js 收到 SSE 后在 window 上派发 `mogan:<kind>`，
 * 视图用 onAppEvent 订阅，返回取消函数——离开视图时调用，避免泄漏。
 */
export function onAppEvent(kind, handler) {
  const listener = (evt) => handler(evt.detail);
  window.addEventListener(`mogan:${kind}`, listener);
  return () => window.removeEventListener(`mogan:${kind}`, listener);
}

export function emitAppEvent(kind, payload) {
  window.dispatchEvent(new CustomEvent(`mogan:${kind}`, { detail: payload }));
}
