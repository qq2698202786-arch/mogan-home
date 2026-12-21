Page({
  data: {
    title: "游戏",
    url: "",
  },

  onLoad(options) {
    const title = decodeURIComponent(options.title || "娱乐中心");
    const url = decodeURIComponent(options.url || "");
    wx.setNavigationBarTitle({ title });
    this.setData({ title, url });
  },

  onWebError() {
    wx.showModal({
      title: "无法在 web-view 中直接打开",
      content:
        "微信个人/测试号在真机上会拦截 web-view。你可以在开发者工具勾选「不校验合法域名」预览，或复制链接在手机浏览器中打开。",
      confirmText: "复制链接",
      success: (res) => {
        if (res.confirm && this.data.url) {
          wx.setClipboardData({ data: this.data.url });
        }
      },
    });
  },
});
