# @ 接着回答：没 @ 时上一轮被 @ 的人优先（群聊、做题页队友栏、联机）

> 2026-10-18 用户提出。用户在做题页「队友」栏截图反馈三件事：
> - 不能选哪位队友回答，默认全体都答；
> - 一轮开始后无法中断；
> - 被 @ 过的人下一轮不 @ 就不再出来。
>
> 分两个 PR，按顺序做：
> - **PR A**：队友群聊和做题页队友栏。现在就做。
> - **PR B**：联机房间。等联机发图的 PR（`feat/room-images`）合并后，从最新的 `main` 开新分支做，因为两边都改 `roomCore`。
>
> 两个 PR 都不迁移数据库，也不改 `wrangler.jsonc`。

## 1. 现在的机制（主 agent 调查，基线 `main 4935ae8`）

- 队友群聊和做题页队友栏共用 `src/teammates/TeammateChat.tsx` 和 `shared/teammateRound.ts`。
  - `planSpeakers`：有 @ 时只有被 @ 的人回答；没有 @ 时 `target` 固定为 `"all"`（TeammateChat 第 119 行），所有队友都轮到。
  - 群聊里谁都可以不开口（`mayPassAt`），但本轮如果一直没人开口，最后一位必须回答。
- 老师不是群成员时，只有 @老师 才会出来，下一轮不 @ 就不出来（`namedSpeakers`、`calledIn`）。
- 联机房间用 `shared/multiplayerRound.ts` 的 `planRoomRound`：
  - 没有 @ 时最多 3 位 AI 轮流回答，只有主人在线的才出来，发消息的人自己的 AI 除外；
  - `roomAis` 里**没有老师**，所以老师只在被 @ 时才会出来，和房主在不在线无关；
  - 某位成员的 AI 回答别人的消息，每小时最多 15 次（`ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR`），整个房间每小时最多 60 次（`ROOM_AI_TURNS_PER_HOUR`）；
  - 超过上限的 AI 会被静默跳过，房间里的人看不到任何提示。
- **无法中断的原因**：现在每一轮是交给服务器跑的（`serverRound`），`stop()` 本来就会停掉服务器上的这一轮；但「停止本轮」按钮只在 `room.pending`（本机有待处理的回复）或 `round.asking` 时才显示（第 555、566 行），服务器在跑的时候这个按钮不出现。

## 2. 用户决定（2026-10-18）

1. 做题页队友栏改成 @ 机制，输入框占位文字改为「@队友来一起思考」。
2. 学生这句**没有 @ 任何人**时：
   - 上一轮被 @ 的人排在最前，并被告知「你上一轮被点名，判断这句是不是接着问你」，可以不开口；
   - 其余的人照现有规则轮到；
   - 之前从没有 @ 过人的，和现在一样全体都轮到。
   - 「一起想下一步」按钮保留，仍然是全体。
3. 老师也适用这条规则，包括不是群成员时。在联机房间里，**即使房主离线，老师也能这样接着回答**。
4. 联机房间里，老师回答别人的消息仍然受「每小时 15 次」限制。用完时**提醒房间里所有人**。
   - 房主可以修改这个上限：改成别的次数，或改成不限；费用都由房主承担。

## 3. 共用规则（PR A 实现，PR B 复用）

### 3.1 `shared/teammateRound.ts`

- 新增 `followUpSpeakers(previousText, ids, names, teacherName): RoundSpeaker[]`。
  - 用 `namedSpeakers` 找出上一条学生消息里被 @ 的人，顺序保持不变。
  - 上一条是 @所有人、或者没有 @ 任何人时，返回空。
  - 老师不在 `ids` 里时也可以返回 `"teacher"`。
- 只在当前这条消息**没有任何 @** 时使用：`namedSpeakers` 为空、不是 @所有人，在联机里也没有 @ 任何真人。
- `RoundState` 加 `followUp: RoundSpeaker[]`（`startRound` 接收这个参数，默认空数组）。
  - `selected = [...followUp, ...其余人里去掉这些人]`。
  - `validRoundState`（`shared/teammateRoundJob.ts:67`）要接受这个新字段，并且兼容没有这个字段的旧 state。
- `turnFlags`：当前发言人在 `followUp` 里时，带上 `followUp: true`。
- `mayPassAt`：`followUp` 里的人**可以不开口**，老师被叫进来时也一样。其余规则不变：被点名的人必须回答；本轮如果一直没人开口，最后一位必须回答。
  - 只有一位发言人时（例如私聊），仍然必须回答，不需要改。

### 3.2 请求与提示词

- `shared/teammates.ts` 的 `TeammateRequestExtra` 和 `teammateInput` 加 `followUp?: true`，写进请求 JSON。这个字段在消息 JSON 里，不在 `shared/studyTurn.ts` 的字段清单里，所以不用登记到 study-turn 矩阵。
- `cloudflare/api/teammates/prompt.ts` 加一段规则。这是 AI 提示词，不进 copy 模块，按现有风格用英文写：
  > When followUp is true, the learner @-named you in their previous message and named nobody this time. Decide whether this message continues their exchange with you: if it does, answer it; if it is clearly meant for someone else or for everyone, you may stay silent the usual way (only when mayPass is true).

## 4. PR A：队友群聊和做题页队友栏

### 4.1 `TeammateChat.tsx`

- 规划发言人时，`plan(question)` 之外再算 `followUp`。取「这一条之前最近一条学生消息」的文字，`from` 为学生本人；私聊时是提问的那一方。然后把 `followUp` 传给 `startRound`。
  - 预览当前输入（`planned`、`canSend`）时也用同样的规则，保证 @ 选人提示和发送按钮是否可用的判断一致。
- 服务器回合：这一轮由客户端规划好之后再交给服务器，所以 `followUp` 会随 `RoundState` 一起提交。要确认服务器那边（`shared/teammateRoundSteps.ts`）用 `turnFlags` 生成请求时能带上它。
- **停止按钮**：只要 `busy && round && !props.readOnly && !room?.pending`，就在 LiveStrip 旁边显示「停止本轮」，复用现有的 `.msc-teammates-stop-ask` 按钮和 `stop()`。这样服务器回合也能中断。`room.pending` 那一行保持不变。

### 4.2 文案 `src/copy/teammates.ts`

- 只在做题页队友栏用新的占位文字：`mentionPlaceholder`「@队友来一起思考」/ "@ a teammate to think together"。队友页群聊的 `placeholder` 保持不变。实施者看 `props.context === "solve"` 来区分。

### 4.3 PR A 测试范围

- `test/teammate-round.test.ts`（如果这个文件不存在，就加在覆盖 `planSpeakers` 的测试文件里，用 grep 找）：
  - `followUpSpeakers` 的各种情况：上一条 @ 了某人、上一条 @所有人、上一条没 @、上一条 @老师但老师不是成员；
  - 当前这条有 @ 时不使用 follow-up；
  - `selected` 的排序和去重；
  - `mayPassAt` 对 follow-up 的老师和队友都可以不开口，最后一位必须回答的规则不变；
  - `turnFlags` 带上 `followUp`。
- `test/teammate-round-steps.test.ts`：服务器回合的请求带上 `followUp`；旧 state 没有这个字段也能通过 `validRoundState`。
- `test/teammate-request.test.ts`：请求 JSON 里有 `followUp`。
- `test/teammates.test.ts` 或 `test/teammate-mention-picker.test.ts`：做题页显示新的占位文字；服务器回合进行中显示停止按钮，点了会调用 `stop`。
- 跑：
  ```
  node --experimental-strip-types --test test/teammate-round.test.ts test/teammate-round-steps.test.ts test/teammate-request.test.ts test/teammates.test.ts test/teammate-mention-picker.test.ts test/teammate-round-runner.test.ts test/teammate-round-service.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts
  ```
  如果某个文件不存在就去掉，并写进实施记录。再跑 `npm run typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check`。

## 5. PR B：联机房间（等 `feat/room-images` 合并后再做）

### 5.1 规划 `shared/multiplayerRound.ts`

- `planRoomRound`：当前消息没有任何 @ 时，取**同一个人**的上一条真人消息，算出 `followUp`。用 `namedSpeakers`，候选里额外加上 `"teacher"`。
  - follow-up 的人**不受在线和安静的过滤**：被 @ 过，说明学生想找他。老师算作房主的 AI，房主离线也照样可以出来。
  - follow-up 的人排在最前，其余人按现有规则补到 `ROOM_ROUND_DEFAULT_SPEAKERS` 个，总数不超过这个值。
  - `startRound` 传入 `followUp`。`aiOwner(cast, "teacher")` 要返回房主，现在怎么实现就保持怎么实现。

### 5.2 上限可调与提醒（`roomCore.ts` + 协议）

- 每位成员都可以给自己的 AI 设「每小时最多回答别人几次」：取值是 1–200 的整数，或者不限；默认 15。
  - 房主的设置同时管着老师。用户说的是「房主可以改」，这里推广到每位成员管自己的 AI，因为额度本来就是按主人账号算的。这个假设要写进 PR 描述。
  - 存在 Durable Object 的 `cap:<userId>` 里。
  - 新增 ClientFrame `{ type: "cap"; perHour: number | null }`，`null` 表示不限，要校验。
  - `welcome` 帧带上 `caps`；有变化时广播 `{ type: "cap"; ownerId; perHour }`。
- 整个房间每小时最多 60 次（`ROOM_AI_TURNS_PER_HOUR`）**保持不变**，作为成本的安全上限。所以「不限」的实际上限是全房间每小时 60 次，界面说明里要写清楚。
- 某位 AI 因为主人的上限被跳过时，**广播给全房间**：`{ type: "notice"; reason: "owner_cap"; speaker; ownerId; perHour }`。同一位主人在同一个小时里只广播一次。
- 前端 `RoomView` 要做两件事：
  - 成员面板里，自己那一行加上设置：一个数字输入框，加一个「不限」开关；
  - 收到 `owner_cap` 时在消息流里显示一条提示。
  - 文案放在 `src/copy/multiplayer.ts`，中英两份：
    - `capLabel`：每小时最多替别人回答 / Answers for others per hour
    - `capUnlimited`：不限（全房间每小时最多 60 次）/ No limit (60 per hour for the whole room)
    - `capReached(name, owner, n)`：`${name}（${owner} 的 AI）这一小时替别人回答的 ${n} 次已用完` / `${name} (${owner}'s AI) has used its ${n} answers for others this hour`
    - `capSaveFailed`：保存失败 / Couldn't save

### 5.3 PR B 测试范围

- `test/multiplayer-round.test.ts`：follow-up 的人排第一，包括老师；房主离线时老师照样出来；不受安静过滤；有 @ 时不使用 follow-up；总人数上限。
- `test/multiplayer-room-core.test.ts`：`cap` 帧的校验、保存和广播；按设置的上限跳过并广播 `owner_cap`，同一小时只广播一次；设为不限后只受 60 次的房间上限约束。
- `test/multiplayer-client.test.ts`：设置的保存和失败回滚；提示的显示。
- 再跑 `typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check`，以及 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`。

## 6. 共同约束

- 不跑 `npm run verify`、全部测试、四套类型检查合跑、构建、浏览器和截图，也不跑 `npm run i18n:baseline`。
- 新代码用 TS/TSX；界面文案只放在 copy 模块里；不改 `src/App.tsx` 和 `cloudflare/compat/`。
- 需要真机看：
  - 做题页队友栏：@ 一位队友后，下一句不 @，看他会不会接着回答；服务器回合进行中点「停止本轮」能不能停下来。
  - 联机房间：房主离线时，接着跟老师说话，老师会不会出来；上限用完时全房间都能看到提示。

## 7. 实施记录

### PR A

做了什么：
- `shared/teammateRound.ts`：新增 `followUpSpeakers`（上一条学生消息 @ 了谁，老师不是成员也算）和 `withFollowUp`（把他们排在最前并去重，PR B 可直接复用）；`RoundState` 加可选 `followUp`，`startRound` 接收（只在 `message` 模式保留）；`mayPassAt` 让 follow-up 的人可以不开口（最后一位仍必须回答；被点名、单人、resume 不变）；`turnFlags` 带 `followUp: true`。
- `validRoundState` 接受可选 `followUp`，旧 state 没有该字段照样通过。
- `shared/teammates.ts`：`TeammateRequestExtra` 和 `teammateInput` 加 `followUp`；`teammateRoundSteps` 本来就把 `turnFlags` 展开进请求，所以服务器回合自动带上。
- `cloudflare/api/teammates/prompt.ts`：`MAY_PASS` 段末尾加 followUp 英文规则。
- `TeammateChat.tsx`：发送与预览（`plan`）都按「这条没 @ 任何人 → 取这条之前最近一条学生消息（无 `from`）」算 follow-up；「一起想下一步」（`suggestedQuestion`）不用 follow-up，仍是全体；停止按钮条件改为 `round && busy && !readOnly && !room?.pending`；做题页（`context === "solve"`）占位文字用 `mentionPlaceholder`。
- `src/copy/teammates.ts`：`mentionPlaceholder` 中英。

测试：指定命令共 83 项全部通过（`multiplayer-round`、i18n 两个也通过）；新增 `followUpSpeakers`/`withFollowUp`/`mayPassAt`/`turnFlags`、服务器回合请求与旧 state 校验、`teammateInput` 带 `followUp` 的用例。`typecheck:app`/`tests`/`cloudflare`、`git diff --check` 通过。未跑完整 verify，未改 i18n 基线。

与计划的差异和假设：
- 没有写停止按钮和占位文字的组件渲染测试：仓库里没有渲染 `TeammateChat` 的测试基础设施，需真机看。
- follow-up 的人在「只有一位成员的私聊」里也可以不开口（只要本轮至少两位发言人，例如老师被带进来）；单人发言仍必须回答。
- 联机（`planRoomRound`）没有传 `followUp`，留给 PR B。

### PR B

2026-10-18，基线 `ce5b4839`（#104 已合并），分支 `codex/room-mention-follow-up`，按 [ROOM_MENTION_FOLLOW_UP_CODEX.md](ROOM_MENTION_FOLLOW_UP_CODEX.md) 完成代码，待主 agent 审核建 PR。

做了什么：
- `planRoomRound` 复用 `followUpSpeakers` / `withFollowUp`，按 trigger.seq 排除当前及后来的消息，只继承同一真人最近一句的点名；当前点名自己、别人、AI、老师或所有人都不继承。跟进者不受在线 / 安静限制（老师按房主归属），去重排前，默认最多 3 位，请求保留 `followUp` / `mayPass` 与最后一位必须回答规则。
- 新共享 `multiplayerCaps.ts` 统一默认 15、整数 1–200、null 不限及全房 60 次；原 roomCore 常量导出兼容。cap 请求严格校验，由当前连接身份及 cast 成员身份设置本人 `cap:<userId>`，成功持久化后向全房广播，welcome 只带当前成员已有设置。底层 WebSocket 作为稳定连接句柄，兼容 DO 休眠后重新生成的 wrapper，关闭 / 移除连接不可修改。
- 主人所有 AI 共用替别人回答的已用次数，房主包括老师；改上限不清次数，自己消息只受全房 60 次约束。`owner_cap` 提示广播全房，已提醒主人持久保存在原 `aiHour` 滚动窗口，换 AI、改值、重建 DO 均不重复提醒，下一窗口可再提示；跳过不计次，图片降级仍只计原来的一次。
- 小组件 `RoomCapSettings` 只在本人行显示，数字 / 不限、范围说明、房主老师说明均中英。hook 等匹配的本人广播才确认，发送失败、服务端错误、断线、关闭、移除、8 秒确认超时均回滚；换房 / 账号、组件卸载及旧定时器回调隔离。晚到权威值仍显示，hook 同时只允许一次保存。旧 socket 的 open/message/close 回调不能确认新保存或影响新连接心跳。
- `owner_cap` 在消息 log 内显示 AI 名、主人昵称、实际上限并参与跟随滚动，缺失昵称用通用成员文案；原额度 / 请求失败提示保持区分。保留 #104 图片上传、草稿、重连、purge 标记和 remember 开关。

验证：精确七文件最终不同用例 **121 项全部通过**（round 20、core 42、client 28、object 12、design 11、i18n-copy 5、i18n-cjk 3），无跳过。首轮 120 项仅新增 RoomView 测试的 GET mock 解析空 body 失败，修复后只重跑受影响的 client；随后增加真实 hook + 组件确认 / deadline 联动测试、旧连接回调断言及 TS 兼容修复，只重跑 client + core（70/70）。`typecheck:app` / `tests` / `cloudflare`、`git diff --check` 通过；未跑完整 verify、构建、浏览器或截图，未改 i18n 基线。

日志（各自末尾保留 `EXIT_CODE`）：`/tmp/studywam-room-followup-tests-1.log`（首轮退出 1）、`/tmp/studywam-room-followup-client-2.log`（退出 0）、`/tmp/studywam-room-followup-client-core-3.log`（退出 0）、`/tmp/studywam-room-followup-typecheck-app.log`、`/tmp/studywam-room-followup-typecheck-tests-2.log`、`/tmp/studywam-room-followup-typecheck-cloudflare.log`、`/tmp/studywam-room-followup-diff-check.log`（最终均退出 0）；首次 tests 类型检查日志 `...-typecheck-tests.log` 因新增测试使用项目 lib 不含的 findLast 退出 1，已替换为 filter / at，未改 tsconfig。

与计划的差异：增加共享上限模块和必要的 DO 稳定连接句柄、旧 socket 回调防护；真实 hook / 组件测试沿用 jsdom + Vite SSR，无浏览器驱动。无功能范围扩展、无迁移、无线上读写或付费调用。

实施假设（PR 描述需列出）：每位成员都管理自己的 AI，因为额度扣在各自主人的账号；null 不限只解除个人上限，仍受全房每小时 60 次约束。

真机待验收：两账号下老师在房主离线 / 安静时接着回答、上限提示全房可见且每主人每小时只一次；成员面板在手机 / iPad、日夜下的触控 / 输入 / 不限显示，保存期间断网和重连后的回滚与设置恢复；图片和记忆开关回归。仅推送非 main 分支，未合并 / 部署，Worker 版本未在线核实。

### PR B 后续修订：联机连续追问（2026-10-19）

上方 PR B 的「只继承同一真人上一句」是当时实现与验收记录，现按真实联机反馈修订为：当前句无点名时，从触发消息之前向前找同一真人最近一次明确点名；其间未点名追问、其他真人及 AI 回答不改变对象。新的明确 AI / 老师点名替换对象，明确点名真人（含自己）或 @所有人结束链。仍按当前房间归属、默认上限、在线 / 安静豁免和 `followUp` / `mayPass` 规则处理；普通队友群聊不变。复现、验证与限制见 [ROOM_TEACHER_CONTINUITY_CODEX.md](ROOM_TEACHER_CONTINUITY_CODEX.md) 实施记录。
