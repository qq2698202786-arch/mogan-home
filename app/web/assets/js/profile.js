/**
 * 个人中心：点顶栏头像打开。
 *
 * 能改的是「给人看的」资料：显示名、签名、头像；登录名不在这里改，
 * 它是终端登录与历史内容的锚点。改完通过 onChange 通知外壳重绘。
 */

import { api, can } from "./api.js";
import { avatar, closeModal, esc, openModal, toast } from "./ui.js";

const AVATAR_MAX_MB = 5;
const AVATAR_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const ROLE_LABEL = { superadmin: "超级管理员", admin: "管理员", moderator: "版主", member: "成员" };

/**
 * @param {object} user 当前用户（UserOut）
 * @param {{onChange?: (u: object) => void, onChangePassword?: () => void, onLogout?: () => void}} hooks
 */
export function openProfileCenter(user, { onChange, onChangePassword, onLogout } = {}) {
  if (!user) return;
  const role = ROLE_LABEL[user.role] || "成员";
  openModal(
    `<div class="profile-head">
       <button type="button" class="profile-avatar" id="avatar-pick" title="点击更换头像" aria-label="更换头像">
         ${avatar(user.display_name, user.avatar_hue, 76, user.avatar_url)}
         <span class="profile-avatar__mask">更换</span>
       </button>
       <input type="file" id="avatar-file" accept="${AVATAR_TYPES.join(",")}" hidden />
       <div style="min-width:0">
         <h2 style="margin:0">${esc(user.display_name)}</h2>
         <p class="modal__sub" style="margin:2px 0 0">@${esc(user.username)} · ${role}${user.status === "muted" ? " · 已禁言" : ""}</p>
         ${user.avatar_url
           ? '<button type="button" class="btn btn--xs btn--ghost" id="avatar-remove" style="margin-top:6px;padding:0">移除头像</button>'
           : '<span class="small muted">点左侧头像可更换（5 MB 以内）</span>'}
       </div>
     </div>
     <div class="field"><label for="pf-name">显示名</label><input class="input" id="pf-name" maxlength="32" value="${esc(user.display_name)}" /></div>
     <div class="field"><label for="pf-bio">个性签名</label><textarea class="textarea" id="pf-bio" maxlength="200" placeholder="一句话介绍自己（选填）">${esc(user.bio || "")}</textarea></div>
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:20px">
       <button class="btn btn--primary" id="pf-save">保存资料</button>
     </div>
     <div style="display:flex;flex-direction:column;gap:8px">
       ${can(user, "console") ? '<a class="btn btn--primary" href="#/admin" data-close>管理台 · Console</a>' : ""}
       <a class="btn" href="#/about" data-close>团队成员</a>
       <button class="btn" id="change-pwd">修改口令</button>
       <button class="btn btn--danger" id="logout">退出登录</button>
     </div>`,
    {
      onMount(view) {
        view.querySelectorAll("[data-close]").forEach((el) =>
          el.addEventListener("click", () => view.querySelector(".modal__close").click()),
        );

        const apply = (next, message) => {
          closeModal();
          toast(message);
          onChange?.(next);
        };

        const fileInput = view.querySelector("#avatar-file");
        view.querySelector("#avatar-pick").addEventListener("click", () => fileInput.click());
        fileInput.addEventListener("change", async () => {
          const file = fileInput.files?.[0];
          if (!file) return;
          if (!AVATAR_TYPES.includes(file.type)) {
            return toast("只支持 JPG / PNG / WebP / GIF", "error");
          }
          if (file.size > AVATAR_MAX_MB * 1024 * 1024) {
            return toast("头像不能超过 " + AVATAR_MAX_MB + " MB", "error");
          }
          const form = new FormData();
          form.append("file", file);
          try {
            apply(await api.uploadAvatar(form), "头像已更新");
          } catch (err) {
            toast(err.detail || "上传失败", "error");
          }
        });

        view.querySelector("#avatar-remove")?.addEventListener("click", async () => {
          try {
            apply(await api.removeAvatar(), "已恢复默认头像");
          } catch (err) {
            toast(err.detail || "操作失败", "error");
          }
        });

        view.querySelector("#pf-save").addEventListener("click", async () => {
          const display_name = view.querySelector("#pf-name").value.trim();
          const bio = view.querySelector("#pf-bio").value.trim();
          if (!display_name) return toast("显示名不能为空", "error");
          try {
            apply(await api.updateProfile({ display_name, bio }), "资料已保存");
          } catch (err) {
            toast(err.detail || "保存失败", "error");
          }
        });

        view.querySelector("#change-pwd").addEventListener("click", () => {
          closeModal();
          onChangePassword?.();
        });
        view.querySelector("#logout").addEventListener("click", async () => {
          await api.logout().catch(() => {});
          closeModal();
          onLogout?.();
        });
      },
    },
  );
}
