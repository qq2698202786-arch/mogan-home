const api = require("../../utils/api");

function decoratePost(p) {
  const media = (p.media || []).map((m) => ({
    ...m,
    media_url: api.absUrl(m.media_url),
    thumb_url: api.absUrl(m.thumb_url || m.media_url),
  }));
  return {
    ...p,
    initial: (p.author_name || "莫").slice(0, 1),
    time_text: api.fromNow(p.created_at),
    excerpt: api.plainExcerpt(p.body, 110),
    images: media.filter((m) => m.kind === "image"),
    videos: media.filter((m) => m.kind === "video"),
    commentsOpen: false,
    commentsLoading: false,
    replies: [],
    replyDraft: "",
  };
}

Page({
  data: {
    user: null,
    activeTab: "all",
    activeCategory: "",
    categories: [],
    categoryNames: ["不限话题"],
    items: [],
    hasMore: false,
    loading: false,
    error: "",
    // 发布弹窗
    composeOpen: false,
    composeMode: "short",
    composeCatIdx: 0,
    composeTitle: "",
    composeBody: "",
    composeMedia: [],
    submitting: false,
  },

  onLoad() {
    this.loadFeed(false);
  },

  async onShow() {
    const app = getApp();
    const u = await app.refreshUser();
    this.setData({
      user: u ? { ...u, initial: (u.display_name || u.username || "我").slice(0, 1) } : null,
    });
  },

  onPullDownRefresh() {
    this.loadFeed(false).finally(() => wx.stopPullDownRefresh());
  },

  onShareAppMessage(res) {
    const ds = (res && res.target && res.target.dataset) || {};
    if (ds.id) {
      return {
        title: ds.title || "莫干地球之家 · 动态分享",
        path: `/pages/post/index?id=${ds.id}`,
      };
    }
    return {
      title: "莫干地球之家 · 动态广场",
      path: "/pages/feed/index",
    };
  },

  async loadFeed(append = false) {
    if (this.data.loading) return;
    this.setData({ loading: true, error: "" });
    try {
      const prev = this.data.items;
      const before = append && prev.length ? prev[prev.length - 1].id : undefined;
      const res = await api.posts({
        tab: this.data.activeTab,
        category: this.data.activeCategory || undefined,
        before,
        limit: 25,
      });
      const cats = res.categories || [];
      const nextItems = (res.items || []).map(decoratePost);
      this.setData({
        categories: cats,
        categoryNames: ["不限话题", ...cats.map((c) => `#${c.name}`)],
        items: append ? prev.concat(nextItems) : nextItems,
        hasMore: Boolean(res.has_more),
      });
    } catch (err) {
      this.setData({ error: err.detail || "动态加载失败，请在「我的」检查后端地址" });
    } finally {
      this.setData({ loading: false });
    }
  },

  onTabTap(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.activeTab) return;
    this.setData({ activeTab: tab });
    this.loadFeed(false);
  },

  onTopicTap(e) {
    const slug = e.currentTarget.dataset.slug || "";
    this.setData({ activeCategory: slug });
    this.loadFeed(false);
  },

  loadMore() {
    this.loadFeed(true);
  },

  openPostDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/post/index?id=${id}` });
  },

  previewPostImage(e) {
    const postId = Number(e.currentTarget.dataset.postId);
    const current = e.currentTarget.dataset.url;
    const post = this.data.items.find((x) => x.id === postId);
    const urls = post ? post.images.map((m) => m.media_url) : [current];
    wx.previewImage({ current, urls });
  },

  async toggleLike(e) {
    if (!this.data.user) return this.goMeLogin();
    const id = Number(e.currentTarget.dataset.id);
    const idx = this.data.items.findIndex((x) => x.id === id);
    if (idx < 0) return;
    try {
      const res = await api.likePost(id);
      this.setData({
        [`items[${idx}].liked`]: res.liked,
        [`items[${idx}].likes`]: res.likes,
      });
    } catch (err) {
      wx.showToast({ title: err.detail || "操作失败", icon: "none" });
    }
  },

  // ── 行内下拉评论（不跳转二级页） ──────────────────────────────────────
  async toggleComments(e) {
    const id = Number(e.currentTarget.dataset.id);
    const idx = this.data.items.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const willOpen = !this.data.items[idx].commentsOpen;
    this.setData({ [`items[${idx}].commentsOpen`]: willOpen });
    if (!willOpen) return;

    this.setData({ [`items[${idx}].commentsLoading`]: true });
    try {
      const detail = await api.post(id);
      const replies = (detail.replies || []).map((r) => ({
        ...r,
        time_text: api.fromNow(r.created_at),
      }));
      this.setData({
        [`items[${idx}].replies`]: replies,
        [`items[${idx}].reply_count`]: replies.length,
        [`items[${idx}].locked`]: Boolean(detail.post && detail.post.locked),
      });
    } catch (err) {
      wx.showToast({ title: err.detail || "评论加载失败", icon: "none" });
    } finally {
      this.setData({ [`items[${idx}].commentsLoading`]: false });
    }
  },

  onReplyInput(e) {
    const id = Number(e.currentTarget.dataset.id);
    const idx = this.data.items.findIndex((x) => x.id === id);
    if (idx >= 0) this.setData({ [`items[${idx}].replyDraft`]: e.detail.value });
  },

  async submitInlineReply(e) {
    if (!this.data.user) return this.goMeLogin();
    const id = Number(e.currentTarget.dataset.id);
    const idx = this.data.items.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const text = (this.data.items[idx].replyDraft || "").trim();
    if (!text) return;
    try {
      const created = await api.replyPost(id, text);
      const next = this.data.items[idx].replies.concat({
        ...created,
        time_text: api.fromNow(created.created_at),
      });
      this.setData({
        [`items[${idx}].replies`]: next,
        [`items[${idx}].reply_count`]: next.length,
        [`items[${idx}].replyDraft`]: "",
      });
    } catch (err) {
      wx.showToast({ title: err.detail || "评论失败", icon: "none" });
    }
  },

  goMeLogin() {
    wx.switchTab({ url: "/pages/me/index" });
  },

  // ── 发布弹窗 ────────────────────────────────────────────────────────────
  openCompose() {
    if (!this.data.user) {
      wx.showToast({ title: "请先在「我的」登录", icon: "none" });
      wx.switchTab({ url: "/pages/me/index" });
      return;
    }
    this.setData({
      composeOpen: true,
      composeMode: this.data.activeTab === "article" ? "article" : "short",
      composeTitle: "",
      composeBody: "",
      composeMedia: [],
    });
  },

  closeCompose() {
    this.setData({ composeOpen: false });
  },

  noop() {},

  setComposeMode(e) {
    this.setData({ composeMode: e.currentTarget.dataset.mode });
  },

  onComposeCatChange(e) {
    this.setData({ composeCatIdx: Number(e.detail.value) || 0 });
  },

  onComposeTitle(e) {
    this.setData({ composeTitle: e.detail.value });
  },

  onComposeBody(e) {
    this.setData({ composeBody: e.detail.value });
  },

  pickComposeMedia() {
    const remain = 9 - this.data.composeMedia.length;
    if (remain <= 0) return;
    wx.chooseMedia({
      count: remain,
      mediaType: ["image", "video"],
      sourceType: ["album", "camera"],
      success: async (res) => {
        wx.showLoading({ title: "上传中…" });
        const added = [];
        for (const f of res.tempFiles || []) {
          try {
            const up = await api.uploadPostMedia(f.tempFilePath);
            added.push({
              ...up,
              thumb_url: api.absUrl(up.thumb_url || up.media_url),
            });
          } catch (err) {
            wx.showToast({ title: err.detail || "上传失败", icon: "none" });
          }
        }
        wx.hideLoading();
        if (added.length) {
          this.setData({ composeMedia: this.data.composeMedia.concat(added) });
        }
      },
    });
  },

  removeComposeMedia(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const copy = this.data.composeMedia.slice();
    copy.splice(idx, 1);
    this.setData({ composeMedia: copy });
  },

  async submitCompose() {
    if (this.data.submitting) return;
    const mode = this.data.composeMode;
    const catIdx = this.data.composeCatIdx;
    const cat = catIdx > 0 ? this.data.categories[catIdx - 1] : null;
    const payload = { kind: mode, category_id: cat ? cat.id : null };

    if (mode === "article") {
      payload.title = (this.data.composeTitle || "").trim();
      payload.body = (this.data.composeBody || "").trim();
      if (payload.title.length < 2) return wx.showToast({ title: "标题至少 2 个字", icon: "none" });
      if (!payload.body) return wx.showToast({ title: "请填写正文", icon: "none" });
    } else {
      payload.body = (this.data.composeBody || "").trim();
      payload.media = this.data.composeMedia.map((m) => ({
        media_path: m.media_path,
        thumb_path: m.thumb_path || null,
        kind: m.kind,
        media_mime: m.media_mime || null,
        media_bytes: m.media_bytes || null,
      }));
      if (!payload.body && !payload.media.length) {
        return wx.showToast({ title: "请填写内容或附加照片", icon: "none" });
      }
    }

    this.setData({ submitting: true });
    try {
      await api.createPost(payload);
      wx.showToast({ title: "已发布", icon: "success" });
      this.setData({ composeOpen: false });
      this.loadFeed(false);
    } catch (err) {
      wx.showToast({ title: err.detail || "发布失败", icon: "none" });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
