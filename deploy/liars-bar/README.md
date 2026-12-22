# 骗子酒馆 · Liar's Bar（莫干地球之家多人联机版）

娱乐中心的「骗子酒馆 · Liar's Bar」来自开源项目
[huhu2008/liars-bar](https://github.com/huhu2008/liars-bar)（MIT），采用 **Manifest-not-payload** 方式集成：
仓库只保留构建脚本、多人联机补丁和 FastAPI 权威牌桌服务，不向 Git 提交约 70 MB 的 3D 模型与语音资源包。

## 架构特点

- **服务端权威 + 防作弊**：牌桌状态机与 AI 补位运行在门户 FastAPI 进程内（`app/services/liars_bar.py` + `app/routers/liars_bar.py`，`/api/liars-bar/*` + `/ws/liars-bar/{room_id}`），零额外容器、零额外端口、无需改 Caddyfile。
- **绑定莫干地球之家账号**：自动复用网页 Cookie / 小程序 `?token=` 登录态，座位显示真实成员昵称，刷新自动重连回原座位。
- **防作弊视角投影**：每个客户端收到的牌局均按自己旋转到 0 号位，对手手牌与桌上未翻开的牌一律替换为等长占位符，绝不泄露真实牌面。
- **双模式兼容**：支持 2–4 人好友房联机（空位由 AI 自动补齐），也完整保留原版单人 AI 模式。

## 构建静态资源包（在有外网和 Node ≥ 20 的本机执行）

```bash
chmod +x deploy/liars-bar/build.sh
deploy/liars-bar/build.sh /tmp/liars-bar-build /tmp/liars-bar.tgz
```

## 部署到本机 / `.138` / 阿里云

无需重建容器或改反代，只需把 `liars-bar.tgz` 解压到门户数据目录的 `games/liars-bar/` 下即可自动上线：

- **本机开发**：
  ```bash
  mkdir -p data/games/liars-bar
  tar -xzf /tmp/liars-bar.tgz -C data/games/liars-bar
  ```
- **Docker 生产（`.138` / 阿里云，数据卷挂载 `/data`）**：
  ```bash
  docker run --rm --volumes-from mogan-home \
    -v /tmp/liars-bar.tgz:/bundle.tgz:ro \
    --entrypoint sh mogan-home:<sha> \
    -c 'mkdir -p /data/games/liars-bar && rm -rf /data/games/liars-bar/* && tar -xzf /bundle.tgz -C /data/games/liars-bar'
  ```

完成后刷新 `#/games`，「骗子酒馆 · Liar's Bar」会自动显示为 **在线 · 联机 / 单人**。
