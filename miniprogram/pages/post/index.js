const api = require("../../utils/api");

Page({
  data: {
    postId: 0,
    user: null,
    post: null,
    replies: [],
    draft: "",
    loading: true,
    error: "",
  },

  async onLoad(options) {
    const id = Number(options.id || 0);
    const u = await getApp().refreshUser();
    this.setData({ postId: id, user: u });
    if (id) this.loadDetail(id);
  },

  onShareAppMessage() {
    const p = this.data.post;
    return {
      title: (p && (p.title || api.plainExcerpt(p.body, 40))) || "莫干地球之家",
      path: `/pages/post/index?id=${this.data.postId}`,
    };
  },

  async loadDetail(id) {
    this.setData({ loading: true, error: "" });
    try {
      const res = await api.post(id);
      const p = res.post;
      const imgs = (p.media || [])
        .filter((m) => m.kind === "image")
        .map((m) => ({ ...m, media_url: api.absUrl(m.media_url) }));
      this.setData({
        post: {
          ...p,
          initial: (p.author_name || "莫").slice(0, 1),
          time_text: api.fromNow(p.created_at),
          images: imgs,
        },
        replies: (res.replies || []).map((r) => ({ ...r, time_text: api.fromNow(r.created_at) })),
      });
    } catch (err) {
      this.setData({ error: err.detail || "加载失败" });
    } finally {
      this.setData({ loading: false });
    }
  },

  previewImg(e) {
    const current = e.currentTarget.dataset.url;
    const urls = (this.data.post && this.data.post.images || []).map((i) => i.media_url);
    wx.previewImage({ current, urls });
  },

  async toggleLike() {
    if (!this.data.user) return wx.switchTab({ url: "/pages/me/index" });
    const res = await api.likePost(this.data.postId);
    this.setData({ "post.liked": res.liked, "post.likes": res.likes });
  },

  onInput(e) {
    this.setData({ draft: e.detail.value });
  },

  async sendReply() {
    const text = (this.data.draft || "").trim();
    if (!text) return;
    try {
      const created = await api.replyPost(this.data.postId, text);
      this.setData({
        replies: this.data.replies.concat({ ...created, time_text: api.fromNow(created.created_at) }),
        draft: "",
      });
    } catch (err) {
      wx.showToast({ title: err.detail || "评论失败", icon: "none" });
    }
  },
});
