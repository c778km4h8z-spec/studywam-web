# 联机发图实施清单（2026-10-18）

基线：`main 57f8cce0`（#101、#102 已合并）。当前分支 `codex/room-images` 合入未验证快照 `wip/room-images-snapshot a33de35a`；远端尚无完成版 `feat/room-images`。产品规则以 `ROOM_COMPOSER_PLAN.md` §4 和 `CODEX_HANDOFF_2026-10-18.md` C1 为准。

## 1. 完成快照并保留主线功能

- 文件：`src/multiplayer/RoomView.tsx`、`useRoom.ts`、`useRoomImages.ts`、`roomImages.ts`、`RoomMessageImages.tsx`、`multiplayerApi.ts`、`roomState.ts`。
- 解决合并冲突：`useRoom(roomId, ownerId, auth, { remember })` 与快照的图片 hook 都要保留，不能回退 #97 的记忆开关。
- 发送顺序为压缩、依次上传、`say`；失败保留草稿和图片，成功过的上传在重试时复用。重连发送要保留图片 id。
- 修复待上传时编辑/粘贴草稿可能在成功后被统一清空的问题：采用已有组件支持的禁用方式，或只清理本次发送快照，不能吞掉新输入。
- 图片缓存按房间/上传者/图片隔离，退出时释放 URL；测试必须覆盖真实 hook 的重连/挂载行为，不能只测试发送帮助函数。
- 文案双语；无权限只能查看图片。保留已有语音、@、滚动跟随和安全区布局。

## 2. 服务端与安全边界

- 文件：`cloudflare/api/handlers/multiplayer-rooms.ts`、`cloudflare/api/multiplayer/{roomCore,roomObject,roomImages}.ts`，必要时 `roomClient.ts`；`shared/multiplayerProtocol.ts`、`multiplayerRound.ts`、`shared/copy/serverMultiplayer.ts`。
- key 只能为 `${userId}/multiplayer-images/${roomId}/${imageId}`；图片 UUID 严格校验。`say` 用发送者自己的 key 做 `head`，不能借用他人或其他房间的 key。
- 上传/读取均验证当前成员，离开/被移除后不能读；关闭房间可读不可上传；跨房间及篡改上传者不能越权。
- 上传权限与现有学习回合一致，包括全站免费模式；403 `images_locked` 保持业务原因。媒体类型与现有队友图片一致，单张不超过 1.5 MB，每条不超过 4 张。
- 房主关闭不删除；过期 purge 删除消息图片，R2 每批最多 1000；失败记日志且不阻止清房间。检查已离开成员和已上传未发送图片的清理，不可因 cast 删成员而丢失已知上传者。需要内部登记接口时，只走 namespace，不暴露公网，不改绑定。
- 快照额外加了每人每房间 100 张的存储上限（计划未要求）：不得静默扩大产品限制；如保留作为安全保护，记录理由、限制如何触发及风险，并保证用户有明确双语错误提示。
- 验收：上述成员、路径、类型、大小、数量、清理边界分别有回归用例。

## 3. AI 看图与额度

- 只发送触发本轮真人消息的图片；历史图片以数量占位，不重复发原图。
- 主人返回 `images_locked` 时同一发言只重试一次纯文字，提示数据明确有 N 张不可见图片；计费与每人 15 次/整房 60 次上限不重复增加。
- 读取失败的图片跳过，不能因旧图导致整轮失败。保持现有私有记忆与工具限制。
- 验收：触发图片、历史图片占位、一次降级及失败不循环均有用例。

## 4. 本 PR 的验证与交付

只跑：
```sh
node --experimental-strip-types --test test/multiplayer-room-core.test.ts test/multiplayer-rooms.test.ts test/multiplayer-round.test.ts test/multiplayer-client.test.ts test/multiplayer-room-object.test.ts test/follow-log.test.ts test/design-tokens.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts
npm run typecheck:app
npm run typecheck:tests
npm run typecheck:cloudflare
git diff --check
```

禁止完整 verify、npm test、全部 test/*、四套合跑、构建、浏览器、截图、线上读写、生产配置/迁移、付费调用。不改 `wrangler.jsonc`。

实施记录写进 `ROOM_COMPOSER_PLAN.md` §6 PR 2；更新 `ROADMAP.md`「现在在哪」与交接清单 C1 状态。只提交并推送 `codex/room-images`，中文提交信息、不加署名、不推 main、不合并、不删除远端分支。子任务不建 PR、不嵌套派 agent，由主 agent 审核、`git merge-tree` 检查后建 PR。需要真机验收的点沿用计划 §4.7。
