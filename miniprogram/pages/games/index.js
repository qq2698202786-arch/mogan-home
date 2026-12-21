const api = require("../../utils/api");

Page({
  data: {
    user: null,
    enabled: true,
    loading: false,
    error: "",
    items: [],
    featured: null,
    filtered: [],
    category: "all",
    voxelMode: "day",
  },

  async onShow() {
    const u = await getApp().refreshUser();
    this.setData({ user: u });
    if (u) this.loadGames();
  },

  onPullDownRefresh() {
    this.loadGames().finally(() => wx.stopPullDownRefresh());
  },

  async loadGames() {
    this.setData({ loading: true, error: "" });
    try {
      const res = await api.games();
      const raw = (res.items || []).map((g) => ({
        ...g,
        cover_day: g.cover_day ? api.absUrl(g.cover_day) : "",
        cover_disco: g.cover_disco ? api.absUrl(g.cover_disco) : "",
      }));
      const featured = raw.find((g) => g.featured) || null;
      this.setData({
        enabled: Boolean(res.enabled),
        items: raw,
        featured,
      });
      this.applyFilter();
    } catch (err) {
      this.setData({ enabled: false, error: err.detail || "娱乐中心加载失败" });
    } finally {
      this.setData({ loading: false });
    }
  },

  applyFilter() {
    const { items, featured, category } = this.data;
    const rest = items.filter((g) => !featured || g.id !== featured.id);
    const filtered = rest.filter((g) => category === "all" || g.category === category);
    this.setData({ filtered });
  },

  setCategory(e) {
    this.setData({ category: e.currentTarget.dataset.cat });
    this.applyFilter();
  },

  setVoxelMode(e) {
    this.setData({ voxelMode: e.currentTarget.dataset.mode });
  },

  goLogin() {
    wx.switchTab({ url: "/pages/me/index" });
  },

  launchGame(e) {
    const id = e.currentTarget.dataset.id;
    const game = this.data.items.find((g) => g.id === id);
    if (!game) return;
    if (game.status !== "online") {
      wx.showModal({
        title: game.title,
        content: `当前状态：${game.status_label || "服务未启动"}。\n${game.description || ""}`,
        showCancel: false,
      });
      return;
    }
    const url = api.buildGameHandoffUrl(game.url);
    wx.navigateTo({
      url: `/pages/game-play/index?title=${encodeURIComponent(game.title)}&url=${encodeURIComponent(url)}`,
    });
  },

  copyGameLink(e) {
    const id = e.currentTarget.dataset.id;
    const game = this.data.items.find((g) => g.id === id);
    if (!game) return;
    const url = api.absUrl(game.url);
    wx.setClipboardData({
      data: url,
      success() {
        wx.showToast({ title: "已复制游戏链接", icon: "success" });
      },
    });
  },
});
