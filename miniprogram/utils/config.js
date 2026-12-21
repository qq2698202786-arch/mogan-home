/**
 * 后端地址配置：支持在「我的 → 后端环境」里一键切换。
 *
 * 微信开发者工具预览：勾选「详情 → 本地设置 → 不校验合法域名」即可直连本地或内网。
 * 正式体验版 / 上线：请切换到已备案的阿里云 HTTPS 公网域名。
 */

const STORAGE_KEY = "mogan_api_base";

const PRESETS = [
  { key: "local", label: "本机开发", url: "http://10.66.66.6:8088" },
  { key: "lan", label: "办公室 .138", url: "https://192.168.100.138" },
];

const DEFAULT_BASE = PRESETS[0].url;

function getApiBase() {
  try {
    const saved = wx.getStorageSync(STORAGE_KEY);
    if (saved && typeof saved === "string") return saved.replace(/\/+$/, "");
  } catch { /* ignore */ }
  return DEFAULT_BASE;
}

function setApiBase(url) {
  const clean = String(url || "").trim().replace(/\/+$/, "");
  if (!clean) return;
  wx.setStorageSync(STORAGE_KEY, clean);
}

module.exports = {
  PRESETS,
  DEFAULT_BASE,
  getApiBase,
  setApiBase,
};
