# 群聊输入框补齐：回到底部、语音输入、发图与粘贴图片（参照做题页）

> 2026-10-18 用户提出：群聊里要能上传图片、粘贴图片、语音输入，还要有「点一下回到底部」的按钮，参照做题页。
> 两个 PR，按顺序做。第 2 个在第 1 个的分支上继续，PR 描述里写「先合第 1 个」。**不迁移数据库，不改 `wrangler.jsonc`。**

## 1. 用户决定（2026-10-18）

- 范围：**联机房间**补齐全部四项；**队友群聊**也补上「回到底部」。
- 「复制粘贴」= 截图后直接粘贴进输入框就能发图，和做题页一样。
- 联机房间里的图片，**房间里的 AI 能看到**，费用计入 AI 主人的额度，沿用「别人的消息每小时最多触发 15 次」的上限。
- **谁能发图：和队友页一样**，按账号现有的上传图片权限（`canUploadImages`）判断。没有权限的人能看别人发的图，自己不能发。

## 2. 现状（主 agent 调查）

| | 上传图片 | 粘贴图片 | 语音 | 回到底部 |
| --- | --- | --- | --- | --- |
| 队友群聊 `src/teammates/TeammateChat.tsx` | 有 | 有 | 有（`VoiceInputButton`） | 没有。已有 `following` 跟随逻辑（约 152–192 行） |
| 联机房间 `src/multiplayer/RoomView.tsx` | 没有 | 没有 | 没有 | 没有。第 50 行每来一条新消息就强制滚到底 |

- 做题页的「回到底部」在 `src/ui/ConversationScroll.tsx` 约 223–262 行：
  - 不在底部时显示 `.msc-jump-to-latest` 按钮（`ChevronDown`、`uiCopy.jumpToLatest`），点一下回到底部并恢复跟随；
  - 样式在 `src/msc-theme.css` 约 1685 行，依赖外层 `.msc-conversation-viewport` 定位。
- 队友页发图的写法：`readImagesAsCompressedBase64`（`src/images/imageCompression.ts`）、`imageFilesFromClipboard`、`maxImagesPerTurnForPlan`，见 `TeammateChat.tsx` 约 132–142 和 589–613 行。
- 学习回合里的图片块格式是 `{ type: "image", source: { type: "base64", media_type, data } }`，只统计最新一条用户消息里的图（`cloudflare/api/ai/study-answer.js` 约 121–142、277、326–331 行）。账号没有图片权限时，返回 403 `images_locked`。
- 房间的 AI 回合（`cloudflare/api/multiplayer/roomCore.ts` 的 `alarm`）：
  - 用 `roomTurnInput` 把讨论拼成一段文字，再用 `roomTaskBody`（`shared/multiplayerRound.ts:129`）交给主人账号的任务队列；
  - `images_locked` 不在 `QUOTA` 集合里，所以现在会被当成 `ai_failed`。
- 房间过期时，`purge()` 只清 Durable Object 的存储。
- 注销账号时会删掉 `R2_CONVERSATIONS` 里整个 `${userId}/` 前缀（`cloudflare/api/account-lifecycle.ts:74`）。

## 3. PR 1：回到底部 + 语音输入（只改前端）

### 3.1 抽一个可复用的跟随 hook 和按钮

- 新建 `src/ui/useFollowLog.ts`：`useFollowLog(ref, deps)` 返回 `{ atBottom, jumpToLatest, onScroll }`。
  - 距底部 < 80px 算作在底部，和 TeammateChat 现有阈值一致。
  - 只有在底部时，新内容才自动滚到底。用 ResizeObserver 观察容器和子元素，照搬 TeammateChat 现有的 `stick` 做法。
  - 不在底部时，`atBottom` 为 `false`。
- 新建 `src/ui/JumpToLatestButton.tsx`：复用 `.msc-jump-to-latest` 样式和 `uiCopy.jumpToLatest` 文案，带 `ChevronDown` 图标、`aria-label` 和 `title`；用 `Presence` / `MotionButton` 的方式参照 `ConversationScroll`。
- **不改 `ConversationScroll`**，做题页保持原样。

### 3.2 联机房间 `RoomView.tsx`

- 删掉第 50 行的强制滚到底，改用 `useFollowLog`。
  - 自己发出消息后要回到底部并恢复跟随。
  - `jumpToMention`（跳到 @ 我的消息）要先关闭跟随，免得马上被拽回底部。
- 消息列表外层包一个相对定位的容器，让按钮浮在列表右下角、输入框上方；也可以直接复用 `.msc-conversation-viewport` 的定位。
- 输入框旁边加 `VoiceInputButton`，写法照 TeammateChat 第 599 行：`value={input}`，`onChange` 截断到 `MULTIPLAYER_TEXT_MAX`，`label` 用文案键。

### 3.3 队友群聊 `TeammateChat.tsx`

- 现有的 `following` 和 `stick` 逻辑换成 `useFollowLog`，行为不变，再加上 `JumpToLatestButton`。
- 发送新消息后同样回到底部。

### 3.4 文案

- `src/copy/multiplayer.ts` 加 `voice`：「语音输入」/ "Voice input"。如果 `src/copy/teammates.ts` 的 `voice` 能直接引用，就复用它，不新增。
- 回到底部复用 `uiCopy.jumpToLatest`。

### 3.5 PR 1 测试范围

- 新增 `test/follow-log.test.ts`，覆盖：
  - 在底部时新内容会跟随；
  - 往上滚超过阈值后不再跟随，`atBottom` 为 `false`；
  - `jumpToLatest` 回到底部并恢复跟随。
  - 用 `test/support-dom.ts` 加 vite ssrLoadModule。jsdom 没有布局，用 `Object.defineProperty` 桩出 `scrollHeight`、`clientHeight`、`scrollTop`。
- 跑：
  ```
  node --experimental-strip-types --test test/follow-log.test.ts test/multiplayer-client.test.ts test/teammates.test.ts test/teammate-mention-picker.test.ts test/design-tokens.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts
  ```
  再跑 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。
- 需要人眼或真机看：手机和平板上翻看旧消息时不会被拽回去；按钮的位置不挡住输入框；iOS 上的语音输入。

## 4. PR 2：联机房间发图、粘贴图片，AI 能看到

### 4.1 协议 `shared/multiplayerProtocol.ts`

- 新类型 `RoomImage = { id: string; mediaType: string; uploaderId: string }`，`id` 由服务端生成，是 UUID。
- 真人消息加可选字段 `images?: RoomImage[]`，最多 `MAX_PAID_IMAGES_PER_TURN`（4）张。
- `ClientFrame` 的 `say` 加 `images?: string[]`，内容是已上传图片的 id。
  - 文字可以为空，但文字和图片不能同时为空。
  - `MULTIPLAYER_FRAME_MAX` 不用改：帧里只有 id。

### 4.2 上传和读取接口（`cloudflare/api/handlers/multiplayer-rooms.ts`）

- 新 action `uploadImage`：`{ roomId, mediaType, data(base64) }`。
  - 校验：调用者是房间成员，房间状态是 open，没有被移出；账号有上传图片权限，和队友页、做题页用同一个判断；`mediaType` 必须在 `TEAMMATE_IMAGE_MEDIA_TYPES` 里；解码后单张不超过 1.5MB，前端已经压缩过。
  - 存进 `R2_CONVERSATIONS`，key 是 `${userId}/multiplayer-images/${roomId}/${imageId}`。放在上传者的前缀下，**注销账号时会被现有的整前缀删除一起清掉**。`customMetadata` 写 `account_id` 和 `room_id`。
  - 返回 `{ id }`。
- 新 action `image`：`{ roomId, imageId, uploaderId }`，返回图片字节，`Content-Type` 用存储时的类型，加 `Cache-Control: private, max-age=3600`。
  - 只有房间当前成员能读。屏蔽对方不影响读图：屏蔽只决定界面上隐不隐藏这个人。
- 错误码沿用 handler 现有的风格。没有图片权限时返回 403 并带上业务原因，不能变成 401（AGENTS.md：403 必须保留业务权限错误）。

### 4.3 房间 Durable Object（`cloudflare/api/multiplayer/roomCore.ts`）

- `message()` 处理 `say`：
  - 校验 `images` 里每个 id 的格式，并用 R2 `head` 确认 `${senderId}/multiplayer-images/${roomId}/${id}` 存在；
  - 通过后写进消息的 `images`，`uploaderId` 等于发送者。
  - 需要用 R2 时，从 `roomObject.ts` 把 `env.R2_CONVERSATIONS` 作为端口传进 `RoomCore`，测试里用桩代替。
- `purge()`：清空存储之前，从所有消息里收集 `images`，用 `bucket.delete(keys)` 批量删除，每批最多 1000 个。删除失败只记日志，不能挡住 purge。
- 房主关闭房间（close）时不删图，因为房间仍然可读；过期时才删。

### 4.4 AI 看图（`shared/multiplayerRound.ts` + `roomCore.alarm`）

- 只把**触发这一轮的那条真人消息**（`round.trigger`）里的图片作为图片块交给 AI。`trigger` 要带上这条消息的 `images`。
  - 上下文里更早的图片在 `roomTurnInput` 的文字里写成 `[图片 ×N]` 这样的占位，这段占位放进 AI 提示的数据里，不算用户可见文案，也可以用英文。
- `roomTaskBody` 加可选参数 `images`。有图时，`messages[0].content` 改成 `[{ type: "text", text: input }, ...imageBlocks]`。
- `alarm` 在开始一轮时，从 R2 读出触发消息的图片，转成 base64 块。读不到就跳过那一张。
- 主人账号没有图片权限时，任务会返回 `images_locked`：同一轮**不带图重试一次**，文字里加一句「这条消息附了 N 张图片，你看不到」，同样放在提示数据里。重试仍然失败，才按现有规则跳过。
- 计费和上限不另外处理：图片随主人账号的这一轮计费，「每小时最多 15 次」照旧。

### 4.5 前端（`RoomView.tsx` 及独立模块）

- 新建 `src/multiplayer/roomImages.ts`：
  - `uploadRoomImage(api, roomId, image)`：调用 `multiplayerApi.ts` 现有的请求方式；
  - `roomImageUrl(...)`：取图片并转成 object URL，同一张图缓存起来，组件卸载时 `revoke`。
- 输入框：
  - 有 `canUploadImages` 时，显示上传按钮（`input type=file accept="image/*" multiple`）；
  - `onPaste` 用 `imageFilesFromClipboard`；
  - 压缩用 `readImagesAsCompressedBase64`，最多 `maxImagesPerTurnForPlan(planKey)` 张；
  - 待发送的图片显示缩略图，可以删掉，写法照 TeammateChat 的预览。
- 发送：先依次上传，拿到 id 后再发 `say`。上传失败时保留输入和图片，显示错误，可以重试。
- 消息里显示图片缩略图，点开看大图，复用现有的 `msc-image-preview-row` 或图片查看器。读取失败时显示占位，复用 `teammatesCopy` 里「图片没有同步」那类文案的写法，新增一个房间专用的键。
- 举报：`report` 不用改，举报处理是按房间去查的。

### 4.6 文案（`src/copy/multiplayer.ts` 和服务端 `shared/copy/`，中英两份）

- 前端：`attachImage` 添加图片 / Add image；`removeImage` 移除图片 / Remove image；`imageUploadFailed` 图片上传失败，请重试 / Couldn't upload the image. Try again.；`imageUnavailable` 图片暂时打不开 / Image unavailable；`imagesNotAllowed` 你的套餐暂不能在房间里发图 / Your plan can't send images in rooms yet。
- 服务端错误提示放在 `shared/copy/multiplayer*.ts`，没有就新建，用 `defineCopy`。

### 4.7 PR 2 测试范围

- `test/multiplayer-room-core.test.ts`：
  - `say` 带图：id 校验、R2 里不存在就拒绝、文字为空但有图可以发；
  - `purge` 会删图；
  - AI 回合带上触发消息的图片块；
  - 遇到 `images_locked` 不带图重试一次。
- `test/multiplayer-rooms.test.ts`（handler）：
  - `uploadImage`：成员、权限（403 带原因）、类型、大小；
  - `image`：非成员拒绝，读到的 `Content-Type` 正确。
- `test/multiplayer-round.test.ts`：`roomTaskBody` 带图片的格式，以及 `roomTurnInput` 里更早图片的占位。
- `test/multiplayer-client.test.ts`：`roomImages` 的缓存和 revoke；发送顺序是先上传再 `say`；上传失败时保留草稿。
- 跑：
  ```
  node --experimental-strip-types --test test/multiplayer-room-core.test.ts test/multiplayer-rooms.test.ts test/multiplayer-round.test.ts test/multiplayer-client.test.ts test/multiplayer-room-object.test.ts test/follow-log.test.ts test/design-tokens.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts
  ```
  再跑 `npm run typecheck:app`、`npm run typecheck:tests`、`npm run typecheck:cloudflare`、`git diff --check`。
- 需要真机看：两个账号在同一房间互相发图、粘贴截图；没有图片权限的账号只能看图、不能发；AI 能描述图里的内容；房间过期后 R2 里的图片被删除（线上用 Cloudflare 控制台核对）。

## 5. 两个 PR 共同的约束

- 不跑 `npm run verify`、全部测试、`npm run typecheck`（四套合跑）、构建、浏览器和截图，也不跑 `npm run i18n:baseline`。
- 新代码一律用 TS/TSX；界面文案只放在 copy 模块里；不改 `src/App.tsx`；不改 `cloudflare/compat/`。

## 6. 实施记录

### PR 1

做了什么：
- 新增 `src/ui/useFollowLog.ts`：`useFollowLog(ref, deps)` 返回 `{ atBottom, jumpToLatest, setFollowing, onScroll }`。距底部 < 80px 算在底部；只有跟随时新内容才滚到底（ResizeObserver 观察容器和子元素，逻辑照搬原 `stick`）。
- 新增 `src/ui/JumpToLatestButton.tsx`：复用 `.msc-jump-to-latest`、`uiCopy.jumpToLatest`、`Presence` / `MotionButton`。`ConversationScroll` 未改。
- `RoomView.tsx`：去掉强制滚到底，改用 hook；自己发送后 `setFollowing(true)`；`jumpToMention` 先 `setFollowing(false)`；消息列表外包 `.msc-teammates-log-wrap`（相对定位）放按钮；输入框旁加 `VoiceInputButton`。
- `TeammateChat.tsx`：`following` / `stick` 换成 hook，加按钮；发送（`run`）时 `setFollowing(true)`，「显示更早」时 `setFollowing(false)`。
- `teammates.css` 加 `.msc-teammates-log-wrap`；`copy/multiplayer.ts` 加 `voice`（中英）。
- 新增 `test/follow-log.test.ts`，4 个用例：跟随、上滑后不再跟随（含 79px 边界）、`jumpToLatest`、`setFollowing(false)`。

测试：`follow-log` / `multiplayer-client` / `teammates` / `teammate-mention-picker` / `design-tokens` / `i18n-copy` / `i18n-cjk-ratchet` 合计 51 项通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify，未改 i18n 基线。

与计划的差异和假设：
- hook 多返回一个 `setFollowing`，用来实现「跳到 @ 我的消息先关跟随」和「显示更早」。
- `multiplayer.ts` 新增了 `voice` 键，没有引用 `teammatesCopy.voice`（避免两个模块互相依赖，文案相同）。
- 房间的依赖里额外加了 `Object.keys(state.sending).length`，让「发送中」的气泡出现时也跟随。
- 按钮复用 `.msc-jump-to-latest` 原样式（右 12px、下 10px），没有为房间单独调位置。


### PR 2

2026-10-18，分支 `codex/room-images`：在 `main 57f8cce0` 上合入历史快照 `wip/room-images-snapshot a33de35a`，保留快照祖先与主线的 `useRoom(..., { remember })`。代码完成并通过限定验证，待主 agent 审核建 PR、用户合并；没有部署。

做了什么：
- 协议支持每条消息最多 4 张图片 UUID，允许纯图片消息；服务端只认发送者自己在当前房间的 R2 key，以 `head` 校验图片存在。上传/读取都校验当前成员；移除和离开后无法读取，关闭房间仍可读取、不可上传。单张上限 1,500,000 字节，JPEG/PNG/WebP/GIF 白名单提到 `shared/teammateImages.ts`，队友模块继续重导出同一份。
- 权限沿用有效权益的 `canUploadImages`，同时支持全站免费模式；拒绝仍是 403 `images_locked`。读取不要求上传权限。当前套餐规则里免费账号也有上传权限，未另加房间套餐限制。
- 前端压缩、依次上传再发 `say`；上传失败保留文字和图片，重试复用已成功的上传；上传期间禁用文字、语音、@ 选人、图片删除/添加与粘贴，避免吞掉新草稿。按房间/账号重置草稿，以代次校验阻止切房后的旧上传发送到新房间。重连继续携带原图片 ID；缓存按房间/上传者/图片隔离，切房、换账号、卸载都释放 object URL。
- AI 只读取触发消息的图片，历史图只保留数量占位；不可读取的图跳过并在提示数据注明不可见数量，纯图片读取失败也保留非空问题。`images_locked` 最多重试一次纯文字，附不可见图片数量；整房 60 次和替他人回答 15 次的计数只增加一次，记忆及工具规则保持原有行为。
- 过期时清理消息图片、离开/移除成员及未发送上传：只经 Durable Object namespace 的内部上传登记，写 R2 前持久登记上传者及待完成 ID，写完再确认登记仍存在；房间在写入期间清理/关闭，完成确认失败就补偿删除刚写入的对象。历史上传者不因 cast 更新丢失，purge 开始先持久写标记并关闭房间，再调用外部 R2；清空内容后保留最小永久 `purged` 标记，迟到的上传 begin/complete 和票据都无法复活房间。R2 list 遍历所有分页，delete 每批最多 1000。删除/列举失败记日志且继续清空房间内容。

验证（各文件最终结果合计 **136 项通过**）：`multiplayer-room-core` 36、`multiplayer-rooms` 26、`multiplayer-round` 17、`multiplayer-client` 23、`multiplayer-room-object` 11、`follow-log` 4、`design-tokens` 11、`i18n-copy` 5、`i18n-cjk-ratchet` 3。先跑 §4.7 点名的 9 个文件，修正新增测试的 Node 类型语法/测试夹具/当前权益假设后只重跑受影响文件。真实 hook/RoomView 挂载用例覆盖离线排队、重连 IDs、记忆开关、切房后的旧上传、失败草稿、StrictMode 缓存卸载；卡住 R2 list 后并发 begin/complete/ticket 均拒绝，清空后换新 core 仍拒绝；纯图片读取失败仍带不可见数量。R2 与网络均为本地桩。

`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check` 通过；最终按改动重跑 app/tests/cloudflare 对应类型检查。未跑完整 verify、全量测试、构建、浏览器或截图，未更新 i18n 基线，未做线上读写/付费调用，未改 `wrangler.jsonc` 或迁移。

与计划的差异和风险：
- 移除快照擅自增加的「每人每房间 100 张」限制，按原计划仅限制单张大小和单条数量；没有新增累计存储额度。
- 为清理未发送和已离开成员的图片，增加 namespace 内部的两阶段上传登记；不新增公网路由/绑定；房间 UUID 不复用，过期后保留一个永久布尔标记，避免已通过成员检查的迟到请求重建对象。R2 清理和补偿删除按计划是 best effort：删除失败会留日志，不能保证在 R2 故障时绝无遗留对象。
- 权限降级时保留已有图片草稿，并关闭后续添加入口；用户可移除图片再发纯文字。
- 双账号互发/粘贴、无上传权限时只看图、AI 实际识图、手机/平板输入栏与 iOS 语音、安全区及过期后 R2 对象删除仍需按 §4.7 真机验收。


### PR 3：选图后提前上传（2026-10-18）

按 `IMAGE_PREUPLOAD_CODEX.md` 在 `codex/image-preupload` 实施，基线 `main 4171e131`。选图/粘贴立即建立本地缩略图和附件状态，逐张压缩并上传；准备时保留文字、语音、@、继续选图及删除能力。失败可针对单张明确重试，已经压缩的图片不重复压缩，已经成功的图片保留 ID；全部就绪且房间连接 open 后才允许发送，发送直接引用 ID，进入原有重连队列。

作用域由账号与房间共同拥有，移除附件、清空、换房、换账号、关闭、被移除或卸载后迟到结果不会重新插入或显示错误；串行队列会跳过失效操作。每次操作固定原认证参数，会话刷新前后校验作用域，避免旧上传使用新账号凭证。服务端 `images_locked` 会关闭添加、粘贴和重试，保留删除；套餐、单条四张上限、cap 与 remember 行为沿用既有规则。未发送的远端对象交由既有房间过期清理，不新增删除接口。

验证结果与本批差异见 `IMAGE_PREUPLOAD_CODEX.md` 实施记录。本会话开发者指令未授权新增测试用例或运行测试，因此测试数为 0。已维护原有 RoomView 挂载用例，改为预上传、准备时可编辑、就绪门禁、明确重试、复用 ID、移除排队附件、换房及离线保留草稿断言，并在原有 jsdom helper 补 object URL 边界桩；未执行，不能宣称测试通过。`typecheck:app`、`typecheck:tests` 与 `git diff --check` 均通过（EXIT_CODE=0）。手机/平板连续选图、粘贴、输入、删除和重试，及真实双账号隔离仍待真机验收。
