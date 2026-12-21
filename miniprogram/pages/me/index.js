const api = require("../../utils/api");
const config = require("../../utils/config");

Page({
  data: {
    user: null,
    username: "",
    password: "",
    loggingIn: false,
    broadcasts: [],
    mentions: [],
    unreadMentions: 0,
    presets: config.PRESETS,
    apiBase: config.getApiBase(),
    apiBaseInput: config.getApiBase(),
  },

  async onShow() {
    const base = config.getApiBase();
    const u = await getApp().refreshUser();
    this.setData({
      apiBase: base,
      apiBaseInput: base,
      user: u ? { ...u, initial: (u.display_name || u.username || "我").slice(0, 1) } : null,
    });
    this.loadExtras();
  },

  async loadExtras() {
    try {
      const b = await api.broadcasts();
      this.setData({ broadcasts: (b.items || []).slice(0, 5) });
    } catch { /* ignore */ }

    if (!this.data.user) {
      this.setData({ mentions: [], unreadMentions: 0 });
      return;
    }
    try {
      const m = await api.mentions();
      this.setData({
        mentions: (m.items || []).slice(0, 6),
        unreadMentions: m.unread || 0,
      });
    } catch { /* ignore */ }
  },

  onUser(e) {
    this.setData({ username: e.detail.value });
  },

  onPass(e) {
    this.setData({ password: e.detail.value });
  },

  async doLogin() {
    if (this.data.loggingIn) return;
    const username = (this.data.username || "").trim();
    const password = this.data.password || "";
    if (!username || !password) {
      return wx.showToast({ title: "请输入用户名和口令", icon: "none" });
    }
    this.setData({ loggingIn: true });
    try {
      const res = await api.loginToken(username, password);
      api.setToken(res.token);
      const u = res.user;
      getApp().globalData.user = u;
      this.setData({
        user: { ...u, initial: (u.display_name || u.username || "我").slice(0, 1) },
        password: "",
      });
      wx.showToast({ title: `欢迎，${u.display_name}`, icon: "success" });
      this.loadExtras();
    } catch (err) {
      wx.showToast({ title: err.detail || "登录失败", icon: "none" });
    } finally {
      this.setData({ loggingIn: false });
    }
  },

  async doLogout() {
    try {
      await api.logout();
    } catch { /* ignore */ }
    api.setToken("");
    getApp().globalData.user = null;
    this.setData({ user: null, mentions: [], unreadMentions: 0 });
    wx.showToast({ title: "已退出", icon: "none" });
  },

  async markAllMentions() {
    await api.readAllMentions();
    this.setData({ unreadMentions: 0 });
    wx.showToast({ title: "已全部标记已读", icon: "success" });
  },

  pickPreset(e) {
    const url = e.currentTarget.dataset.url;
    config.setApiBase(url);
    this.setData({ apiBase: url, apiBaseInput: url });
    wx.showToast({ title: "已切换后端地址", icon: "success" });
    this.onShow();
  },

  onApiInput(e) {
    this.setData({ apiBaseInput: e.detail.value });
  },

  saveApiBase() {
    const val = (this.data.apiBaseInput || "").trim();
    if (!/^https?:\/\//i.test(val)) {
      return wx.showToast({ title: "请填写 http:// 或 https:// 开头地址", icon: "none" });
    }
    config.setApiBase(val);
    this.setData({ apiBase: val });
    wx.showToast({ title: "已保存后端地址", icon: "success" });
    this.onShow();
  },
});
