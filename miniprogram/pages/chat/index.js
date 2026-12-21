const api = require("../../utils/api");

function shapeMsg(m, meId) {
  return {
    ...m,
    initial: (m.display_name || "莫").slice(0, 1),
    time_text: api.fromNow(m.created_at),
    isMe: Boolean(meId && Number(m.author_id) === Number(meId)),
  };
}

Page({
  data: {
    user: null,
    connected: false,
    messages: [],
    draft: "",
    lastAnchor: "",
  },

  socket: null,

  async onShow() {
    const u = await getApp().refreshUser();
    this.setData({ user: u });
    if (u) this.connect();
  },

  onHide() {
    this.disconnect();
  },

  onUnload() {
    this.disconnect();
  },

  goLogin() {
    wx.switchTab({ url: "/pages/me/index" });
  },

  disconnect() {
    if (this.socket) {
      try {
        this.socket.close();
      } catch { /* ignore */ }
      this.socket = null;
    }
    this.setData({ connected: false });
  },

  async connect() {
    this.disconnect();
    const meId = this.data.user && this.data.user.id;
    try {
      const hist = await api.chatHistory("lobby");
      const list = (hist.items || []).map((m) => shapeMsg(m, meId));
      this.setData({ messages: list, lastAnchor: "chat-bottom" });
    } catch { /* fallback to ws hello */ }

    const url = api.wsUrl("/ws/chat");
    const sock = wx.connectSocket({ url });
    this.socket = sock;

    sock.onOpen(() => {
      this.setData({ connected: true });
    });

    sock.onClose(() => {
      this.setData({ connected: false });
    });

    sock.onMessage((res) => {
      let msg;
      try {
        msg = JSON.parse(res.data || "{}");
      } catch {
        return;
      }
      if (msg.type === "hello" && Array.isArray(msg.history)) {
        this.setData({
          messages: msg.history.map((m) => shapeMsg(m, meId)),
          lastAnchor: "chat-bottom",
        });
      } else if (msg.type === "message" && msg.data) {
        if (this.data.messages.some((x) => x.id === msg.data.id)) return;
        this.setData({
          messages: this.data.messages.concat(shapeMsg(msg.data, meId)),
          lastAnchor: "chat-bottom",
        });
      } else if (msg.type === "delete" && msg.data) {
        this.setData({
          messages: this.data.messages.filter((x) => x.id !== msg.data.id),
        });
      }
    });
  },

  onInput(e) {
    this.setData({ draft: e.detail.value });
  },

  async send() {
    const body = (this.data.draft || "").trim();
    if (!body) return;
    if (this.socket && this.data.connected) {
      this.socket.send({
        data: JSON.stringify({ type: "say", body }),
      });
      this.setData({ draft: "" });
      return;
    }
    try {
      const m = await api.sendChatHttp(body, "lobby");
      const meId = this.data.user && this.data.user.id;
      this.setData({
        messages: this.data.messages.concat(shapeMsg(m, meId)),
        draft: "",
        lastAnchor: "chat-bottom",
      });
    } catch (err) {
      wx.showToast({ title: err.detail || "发送失败", icon: "none" });
    }
  },
});
