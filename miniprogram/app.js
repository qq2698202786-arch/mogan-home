const api = require("./utils/api");

App({
  globalData: {
    user: null,
  },

  onLaunch() {
    this.refreshUser();
  },

  async refreshUser() {
    const token = api.getToken();
    if (!token) {
      this.globalData.user = null;
      return null;
    }
    try {
      const me = await api.me();
      this.globalData.user = me || null;
      return this.globalData.user;
    } catch {
      this.globalData.user = null;
      return null;
    }
  },
});
