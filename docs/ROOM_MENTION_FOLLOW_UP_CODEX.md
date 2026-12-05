# 联机跟进回答与主人上限：实施清单

基线 `main ce5b4839`，#104 已合并；从这里新建 `codex/room-mention-follow-up`。按 `MENTION_FOLLOW_UP_PLAN.md` §5 PR B、交接 C5 执行。只做代码与本地限定检查，不改线上、SQL、wrangler、Worker变量，不调用付费模型。

## 1. 跟进规划

- 文件：`shared/multiplayerRound.ts`；复用 `shared/teammateRound.ts` 既有 `followUpSpeakers`、`withFollowUp`、`startRound` 和 `turnFlags`，不另造一套跟进状态。
- 只有当前消息未点名任何 AI、老师、真人且不是 @all 时，取**同一个 userId 紧邻的上一条真人消息**，不是房间任意人的上一句，也不跨过该人的未点名消息去找更旧的 @。
- `RoomCore.alarm` 调用规划时 history 包含当前 trigger，可能还包含后来的消息。用 trigger.seq 明确只取 `< trigger.seq` 的历史；可给 `planRoomRound` 的 message 参数加兼容的可选 seq，纯函数直接调用必须清楚约定“history 为当前消息之前”。不要用 text 相等去猜是否当前消息。
- 当前点名真人（包括自己）/AI/老师/@all 都不继承旧 followUp；原本“只点名其他真人则不调 AI”、显式 AI 点名优先等行为保留。
- 跟进候选只取当前 cast 里仍存在的 AI；老师按当前房主的 aiOwner。跟进者不受 quiet/offline 过滤，排最前，其余按旧排序补齐，默认/跟进选择总数 ≤3、去重；显式 @ 多人的原有行为不改。
- 传入 RoundState.followUp，现有 turnFlags 给任务 JSON 加 followUp:true，并保留 mayPass/最后无人说话时必须答规则；图片与 images_locked 一次降级不回退。
- 验收：同人/别人交错历史、排除当前及后续消息、上一句未@不追溯、老师/离线/安静、当前明确点名/@all、排序/去重/上限、任务JSON跟进标记。

## 2. 上限协议与 Durable Object

- 文件：`shared/multiplayerProtocol.ts`、必要的新共享 `shared/multiplayerCaps.ts`；`cloudflare/api/multiplayer/roomCore.ts`，必要时 `roomObject.ts`。
- 新 ClientFrame `{type:'cap',perHour:number|null}`；严格键校验，有限整数1–200，null不限，拒绝缺字段、字符串、小数、0、负数、>200、额外ownerId。服务端只允许当前socket身份改自己的 `cap:<userId>`，还要确认是当前cast成员，关闭/清理/被移除者不可改。
- welcome 新增 caps（兼容旧帧缺字段）；确认成功广播 `{type:'cap',ownerId,perHour}` 给全房间。未存值默认15；**null和undefined必须区分**，不能用 `??15` 把不限当默认。默认/范围/60次安全上限放共享常量或重导出，保持原服务端导出的常量兼容。
- 设置是每房间的该成员全部AI共同上限，房主同时管老师；仅计“替别人回答”，自己发消息仍只受房间60次上限。改值不重置已用次数，null不绕过整房60次，图片降级不重复计次。
- 超限跳过时广播 `{type:'notice',reason:'owner_cap',speaker,ownerId,perHour}`；perHour为实际有限上限。去重按原aiHour窗口，**同一主人每小时一次**，不同AI/同窗口改上限/DO重建不能重发；下一窗口能再提醒。持久保存已通知主人，不能只用内存Set。被跳过不增加任何计数。
- evict后当前成员不能再改设置；保留原成员自己的房间偏好直到purge可以，但welcome只暴露合理的房间状态。purge继续清除设置，保留#104最小purged标记。
- 验收：有效/非法帧、本人/他人/过期成员、存储/重建/广播、默认15/边界1及200/null、动态调低调高不清计数、老师用房主上限、自己消息不计owner cap、全房60不变、通知按主人和小时去重。

## 3. 前端确认、失败回滚与提示

- 文件：`src/multiplayer/{useRoom,roomState,RoomView,roomConnection}.ts(x)`（只改必要文件）；优先新建小组件 `RoomCapSettings.tsx`，不把复杂保存状态继续堆进RoomView。样式用现有类或 `multiplayer.css`。
- state接收caps/owner_cap，包括重连welcome恢复和旧帧兼容；自己的成员行显示数字输入+不限开关，其他成员没有可改入口。null的展示与默认15正确区分。
- 数字/开关保存须等本人的cap广播确认；socket发送false、server错误、断线/关闭/移除、确认超时、换房/换账号都要明确失败并回到最近确认值。不能仅凭 `send()` 返回true就显示保存成功；清除定时器，晚到的旧保存不能影响新房间/新账号。限制同一个hook并发保存，或用明确匹配保证不会相互确认错。
- owner_cap提示显示在房间可见消息区域，带AI名、主人昵称、实际上限，与原ai_quota/ai_failed区分。中英完整句子放 `src/copy/multiplayer.ts`，包括capLabel/capUnlimited/capReached/capSaveFailed及必要的保存/范围说明。不限说明全房60；房主设置也管老师。
- 显示真实业务语义，不展示协议/RPC等细节。复用字体/圆角/间距tokens；触控、可访问label、禁用态完整。不改i18n基线。
- 验收要测真实hook/小组件的确认成功、send失败、断线/超时回滚、远端更新、换房隔离和提示文本；使用现有node+jsdom+Vite SSR测试基础，不启动浏览器驱动。

## 4. 精确验证与交付

只跑以下点名范围：
```sh
node --experimental-strip-types --test test/multiplayer-round.test.ts test/multiplayer-room-core.test.ts test/multiplayer-client.test.ts test/multiplayer-room-object.test.ts test/design-tokens.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts
npm run typecheck:app
npm run typecheck:tests
npm run typecheck:cloudflare
git diff --check
```

失败只修/重跑受影响文件；输出保存 `/tmp/studywam-room-followup-*.log`，保留退出码。禁止verify、npm test、全部测试、四套typecheck合跑、构建、浏览器、截图、线上读写/迁移、wrangler/生产设置、模型调用。新代码TS/TSX，不改App/compat。

实施记录写 `MENTION_FOLLOW_UP_PLAN.md` §7 PR B，更新ROADMAP现在在哪及交接C5/状态表14。写明两个计划假设：每位成员各管自己的AI（不限于房主）；不限仍受全房60次。测试通过后一次中文提交，不加署名；命令级使用 `git -c user.email='300701595+298751352+c778km4h8z-spec@users.noreply.github.com' commit`，避免GH007，不改全局配置。

只推送 `codex/room-mention-follow-up`（显式ref，不推main、不强推、不合并），不开PR、不再派agent。回报分支、SHA、文件、最终不同测试数/各日志路径、差异/风险/真机点。主agent审核diff/实际行为与日志，`git merge-tree`检查后开PR。已合并#104不等于已核实生产Worker版本；无线上读取授权时不查版本、不编造部署记录。
