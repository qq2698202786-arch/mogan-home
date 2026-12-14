# 麻将 / 斗地主 / 掼蛋（DeskPark 门户版）

娱乐中心的「四川麻将 · 血战到底」、「斗地主」与「掼蛋」来自开源项目
[solitern/DeskPark](https://github.com/solitern/DeskPark)（MIT），规则引擎与牌桌界面未改动。
固定的上游提交写在 `build.sh` 里，门户所需的改动都在 `deskpark.patch`：

- 相对路径，可挂在反代子路径下；内嵌时不写浏览器历史，门户「返回」直接回娱乐中心
- 只开放 `doudizhu,guandan,sichuan`（网页用 `VITE_GAMES`，服务端用 `GAMES`）；`?game=<id>` 时大厅只显示这一种
- 昵称取门户显示名（最多 12 字）
- 去掉外部大模型功能：不收集 API Key，转发接口默认关闭，CSP 只允许同源连接
- 修复：离开未打完的牌桌后新建房间，会被带回旧房间变成观战

## 构建

```sh
deploy/tabletop/build.sh <空的工作目录> <输出 tabletop.tgz>   # 需要 Node ≥ 20 与外网
```

升级上游：改 `COMMIT`，`deskpark.patch` 打不上时重新生成。

## 运行

- 解压到 `/opt/mogan-arcade/tabletop`，安装 `mogan-tabletop.service`（只监听 127.0.0.1:8093）
- 反代把 `/arcade/tabletop/` 去前缀转发到 8093，并先经 `GET /api/games/gate` 校验登录（含 WebSocket）
- 门户环境变量：`MOGAN_GAME_TABLETOP_URL=/arcade/tabletop/`（结尾斜杠必需）、`MOGAN_GAMES_PROBE_HOST=127.0.0.1`

房间只在内存里：重启服务会中断进行中的牌局。
