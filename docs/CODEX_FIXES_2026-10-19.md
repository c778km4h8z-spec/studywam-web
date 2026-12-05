# 线上验收反馈修复（2026-10-19，交给 Codex）

> 用户在线上验收时反馈了三个问题，主 agent 已查到原因（基线 `main d11a4fc`）。
> 开工前请先读 `AGENTS.md`，以及 `docs/CODEX_HANDOFF_2026-10-18.md` 里「A. 工作节奏」一节：不跑 verify，只跑点名的测试，一项一个分支、一个 PR，推非 `main` 分支，不合并。
> F1、F2、F3、F6 改的文件基本不重叠，可以并行做；F4、F5 都改队友回合规则和提示词，要按顺序做，而且 F4 要等用户确认规则后才能开工。

## F1. 外观「正文字号」选小或选大，正文看起来没有变化

**原因**：#93 的外观设置只改了 `--body-min` 这一个 token，在 `src/theme.css:194–195`，而用户真正在读的正文大多写死了字号，比如：
- `src/paper-solve.css:48`：做题页的题目和讲解 `.msc-line-question, .msc-line-answer { font: 700 18px/28px }`
- `src/msc-theme.css:435`：聊天气泡 `.msc-bubble { font-size: 14.5px }`
- `src/explain/paperExplain.css`：讲题页的原题、批注、要点，第 5、15、27、28 行，分别是 17px 和 18px，行高都是 28px
- 用户截图里是做题页「队友」栏。`.msc-teammates-message` 用的是 `var(--body-min)`，理论上应该跟着变；但做题页可能还有别的规则覆盖了它，需要核实是哪一条

**做法**：
1. 在 `src/theme.css` 新增 `--text-scale`：`:root` 设为 `1`，`:root[data-text-size="small"]` 设为 `0.92`，`:root[data-text-size="large"]` 设为 `1.15`。`--body-min` 改成 `calc(15px * var(--text-scale))`，并删掉原来那两行固定的 14px 和 17px。
2. 把「阅读正文」的字号和行高都改成 `calc(原值 * var(--text-scale))`。范围包括：做题页的题目和讲解、聊天气泡与回复、讲题页的原题、批注和要点、队友和联机的消息、书本学习的对话正文。用 grep 找出这些地方，列进实施记录。按钮、标签、导航、元信息（12–13px）**不改**。
3. 先看 `test/design-tokens.test.ts` 能不能识别 `calc()`，特别是「字号地板 12px」那条：它需要按 scale 的最小值 0.92 算，保证正文仍然不低于 12px。如果测试解析不了 `calc`，就扩展测试，**不要绕过测试**。
4. 补一项测试，确认上面列出的正文选择器都引用了 `--text-scale`，免得以后新写的正文又写死字号。

**测试**：`test/design-tokens.test.ts`、`test/appearance.test.ts`，再加上新增的测试。跑 `npm run typecheck:app`、`git diff --check`。
**真机**：做题、聊天、讲题、队友、联机这几页，在三档字号和日 / 夜模式下各看一次。

## F2. 粘贴图片后，必须再输入文字才发得出去

**原因**（`src/teammates/TeammateChat.tsx`，用户截图里是做题页「队友」栏）：
- 空闲时允许只发图片：第 498 行的 `canSend` 会用 `copy.imageOnly` 当作问题。
- **一轮正在进行时**（`busy`），点发送走的是 `enqueue()`，在第 478–483 行。它只排队文字（`if (!text …) return`），**图片完全不进队列**。按钮的禁用条件也写成了 `busy ? !input.trim() : …`（第 627 行）。所以这时只放图片，按钮是灰的，发不出去。
- 联机房间 `src/multiplayer/RoomView.tsx` 第 102 行允许只发图片，不受影响。

**做法**：
1. 进行中排队时，把图片一起排进去：`queuedRef` 改成能同时存文字和图片，或者另外加一个 `queuedImagesRef`。当前发言人说完、发出排队消息时，图片也跟着发出去。只有图片、没有文字时，问题文字用 `copy.imageOnly`。
2. 如果排队失败或者被停止，文字和图片都要退回输入框，现在 `restoreQueued` 只退回文字。
3. 发送按钮在进行中也允许「只有图片」的情况。图片还在准备时，沿用 #107 的 `hasUnreadyDraftImages` 拦截。
4. 顺便核对另外四个入口能不能只发图片：做题页主输入框（`HomeComposer` / `SolvePage`）、聊天页（`useChatThread`）、讲题页（`ProblemEditorBar`）、私聊。有问题就一起修，没问题就在实施记录里写明已核对。

**测试**：如果仓库里没有能挂载 `TeammateChat` 的测试，就把排队逻辑抽成一个纯函数模块，单独测。至少覆盖：
- 进行中只放图片能排队；
- 文字和图片一起排队；
- 停止后两者都退回；
- 图片未就绪时不能发。

跑 `test/teammates.test.ts`、`test/teammate-mention-picker.test.ts`、新增的测试、`typecheck:app`、`git diff --check`。

## F3. 等了几分钟后显示「AI 暂时没有回应，检查网络后重试」

**已知情况**：
- 这句是兜底文案 `aiErrorsCopy.noResponse`（`src/copy/aiErrors.ts:79`）。只有失败原因不在 `byReason` 映射表里，或者根本没有原因代码时，才会显示它（`src/ai/studyApi.ts:788`）。
- 队友回合交给服务器跑以后，失败的回合由 `TeammateChat.tsx:285` 处理：`classroomError({reason: job.error})`。
- 服务端可能返回、但前端**没有对应文案**的代码，例如：
  - `study_job_invalid`：`shared/teammateRoundSteps.ts:89–90`，回复解析不了；
  - `round_state_invalid`：同一文件第 63 行。
- 「等了几分钟才失败」可能的原因：
  - 某一步的任务一直没完成，`waitFor` 最多会等 `ROUND_STEP_WAIT_MS = 13` 分钟（`cloudflare/api/teammates/roundService.ts:19`）；
  - 回合超过 15 分钟没有更新，被判为过期（`ROUND_STALE_MS`、`ROUND_MAINTENANCE_STALE_MS`）；
  - 队列消费者单次运行的时长超过 Cloudflare 的限制，被中途掐断。这一点要拿 Cloudflare 官方文档里的数字核对。

**做法**：
1. **先让原因看得见**：遇到不认识的代码时，在兜底文案后面附上代码，例如「AI 暂时没有回应，检查网络后重试（代码：study_job_invalid）」。文案用函数写，中英两份，放进 `src/copy/aiErrors.ts`。另外把服务端能产生的、和回合有关的代码都补上明确的文案。
2. **请用户提供线上日志**：Cloudflare 控制台 → Workers → `studywam-candidate` → Logs，按时间筛选，关键词用 `teammate_round` 或 `round`；也可以在用户授权后运行 `npx wrangler tail`。拿到日志后，按真正的原因修。
3. 核对队列消费者单次运行的时长：一个步骤里同步等待最多 13 分钟，是否超过了 Queue consumer 的时长限制（以 Cloudflare 文档为准）。如果超过，改成分段等待：这一次没等到结果，就重新排队，下一次接着等。`roundRunner` 里 `waitFor` 返回 `null` 的分支，看起来已经是为这种情况准备的，要确认它在每种路径下都会重新排队，不会让回合卡死。

**测试**：`test/teammate-round-steps.test.ts`、`test/teammate-round-runner.test.ts`、`test/teammate-round-service.test.ts`、`test/teammate-server-round-client.test.ts`、`test/i18n-copy.test.ts`，以及 `npm run typecheck:app`、`typecheck:cloudflare`、`git diff --check`。

## F4. 叫了名字但没写 @，系统不当作点名（**等用户定规则**）

**现象**（队友页群聊「小分队」）：学生发「Annie，我也下周考 p3，我和你单独复习吧」，消息里没有 @。结果三位队友都轮到发言，Thomas 也接了话。
**原因**：`shared/teammateRound.ts` 的 `namedSpeakers` 只认 `@名字`。`learnerNamed` 能识别不带 @ 的名字，但只用在私问的判断上。
**建议的规则**（主 agent 的建议，**开工前先请用户确认**）：
- 名字出现在消息**开头**、后面紧跟称呼用的标点（`，` `,` `:` `：` 或空格），比如「Annie，…」「Annie: …」，就按 @Annie 处理：这个人必须回答，其他人照常轮到，但可以不开口。
- 名字出现在句子中间，比如「我觉得 Annie 说得对」，**不算点名**。
- 改动放在 `namedSpeakers` 里，或者新加一个 `addressedSpeakers` 函数。群聊、做题页队友栏和联机房间共用这个规则；在联机房间里，叫真人的名字同样按「只叫了人」的规则处理。
- 测试：`test/teammate-round.test.ts`、`test/multiplayer-round.test.ts`。中英文名字、名字放在中间、名字是另一个名字的前缀（比如 Ann 和 Annie）这三种情况都要覆盖。

## F5. 队友把自己当成别人，还突然换了语言

**现象**：同一个群里，Hazel 的回复开头是「I'm Annie, so that pairing was meant for me — but I'm up for both of us doing P3, Hazel…」。她把自己当成了 Annie，还用英文回答，而学生一直在说中文。
**排查方向**：
1. 用测试桩还原这一轮发给 Hazel 的请求（`shared/teammates.ts` 的 `teammateInput` 加上 `cloudflare/api/teammates/prompt.ts`），看清楚「你是谁」在哪里、写得够不够突出。当讨论记录里别的发言人一直被点名时，模型容易把自己代入成那个人。
2. 检查 #99 加的 `followUp` 和「判断这句是不是接着问你」这段提示。它可能让不是被点名的人误以为自己是被叫的那个。
3. 回复语言：按 FLOW_DIAGRAM_PLAN 的规定，语言由模型按学生使用的语言判断。要确认队友的提示词里有没有说清楚「用学生最近一条消息的语言」；同时看看 Hazel 的人设里有没有写英文偏好。
**做法**：在提示词里明确写出说话人的身份，例如「You are <name> (id …). Never speak as or claim to be another participant.」，并补上回复语言的规则。再写一个离线测试，用 `test/teammate-request.test.ts` 那类快照测试，确认请求里有身份字段和语言规则。**不要调用付费模型**。效果需要真机观察。

## F6. 最后一条消息被底部操作区挡住

**现象**：第二张截图里，最后一条消息只露出头像的一角，被「让他们接着讨论 / 问老师」那一行和「回到最新内容」按钮盖住了。
**原因方向**：#96 把消息列表包进了 `.msc-teammates-log-wrap`（`src/teammates/teammates.css`），底部那一排快捷按钮可能浮在列表上方。另一种可能是：快捷按钮出现以后，列表区域变矮了，但没有自动滚到底，因为 `useFollowLog` 的 ResizeObserver 只观察了列表本身和它的直接子元素。
**做法**：
- 确认 footer 和快捷按钮在文档流里，不是覆盖在列表上的浮层。
- 列表底部留出足够的内边距；按钮的位置不能挡住最后一条消息。
- footer 高度变化时，如果用户原本就在底部，要继续保持贴底。
- 测试：`test/follow-log.test.ts` 补一项「外部高度变化后，仍然贴底」。

## 实施记录

### F1 — 正文字号（2026-10-19）

分支 `codex/f1-body-text-scale`，提交见本节所在提交；基线 `main fe9a5d66`。完成代码与限定验证，待父审核及用户真机验收，未合并或部署。

- `src/theme.css`：唯一 `--text-scale` 为小 / 中 / 大 `0.92 / 1 / 1.15`，`--body-min` 为 `15px * scale`（13.8 / 15 / 17.25px）。只在根节点计算一次，已有 `body-min` 正文不再乘比例。
- `src/paper-solve.css`：`.paper-solve-page .msc-line-question/.msc-line-answer` 的18px字体与28px固定行高、`.msc-line-list .msc-richtext p` 的28px行高、`.msc-line-problem` 的16px、`.paper-slip-note` 的15px/28px均随比例。`paper-slip-note` 是 `WorkingLineTranscript` 内 AI 的 stuckPoint 阅读正文，不是按钮。桌面 `.paper-question-card` 原题此前继承浏览器默认16px，现显式为16px乘比例，题目小标签仍由 `paper-meta` 自己的13px控制。
- `src/msc-theme.css`：`.msc-bubble` 的14.5px及 `--msc-question-size` 的17.5 / 18.5px乘比例。`.msc-line-answer/.msc-line-problem/.msc-line-feedback`、`.msc-redo-problem-copy` 与聊天 `.msc-line-chat-ask/.msc-line-reply/.msc-line-answer.is-chat` 已引用 `body-min`；单位行高1.6 / 1.7 / 1.75保留，不再额外乘比例。书本学习也走 `ChatPage → ChatMessages(transcriptMode="chat") → WorkingLineTranscript`，共享这套正文及富文本继承。
- `src/explain/paperExplain.css`：原题 `.msc-problem-bar-summary` 17px、`.msc-explain-annotated-source` 18px、`.msc-explain-annotation-comment` 17px、`.paper-explain-takeaway` 16px及各自28px固定行高同比缩放；历史 `.paper-explain-old-messages > article` 统一引用 `body-min`，28px固定行高同比缩放。标题、注释索引、角色标签不变。
- `src/teammates/teammates.css`：`.msc-teammates-message` 原本正确引用 `body-min`，流式 `.msc-teammates-preview` 从固定15px改为同一 token；内层富文本/私聊气泡继承正文，姓名13px、时间12px保持。联机 `RoomView` 的 AI/真人/待发消息复用相同 message 类；`.msc-room-thinking` 的13px是状态提示，不属于正文。
- 实际导入为 `main.tsx` 中 `theme → msc-theme → paper-solve → paper-polish → layout-refresh → phoneSlim`，`TeammateChat` 自带 `teammates.css`；已逐条检查后加载覆盖，纸面层没有覆盖队友正文的字号。`paper-polish.css`、`multiplayer.css`、`notebookStudy.css` 与输入样式无需修改。保留移动输入最小16px规则、按钮、标签、导航、标题和元信息的字号。
- `test/design-tokens.test.ts` 保留旧11/11.5px kicker/角标约束，新增 TypeScript 测试辅助解析器，按0.92真实计算 calc 中像素值并识别 font shorthand；对 `calc(12px * scale)`、简写内同值和11px简写补拒绝负例，未知 calc 不能静默绕过。`test/body-text-scale.test.ts` 固化正文像素值及固定/单位行高、聊天/书本/联机继承、后加载规则与控件/移动输入保护。

旧引用检索：`rg` 搜上述样式路径、选择器和 `--body-min`，命中 `active-session-layout`、`action-menu`、`appearance`、`desktop-layout`、`design-tokens`、`break-state`、`composer-autosize`、`mobile-shell-layout`、`product-mode`、`motion`、`self-claim`、`working-line`。逐条读断言后，`appearance` 旧 token 断言需更新；父审核同意额外点名 `working-line.test.ts`（正文/脊柱关系）及 `product-mode.test.js`（移动输入16px）。其余只断言不同按钮、几何、动效或状态，不扩测试范围。

验证：点名命令 `node --experimental-strip-types --test test/design-tokens.test.ts test/appearance.test.ts test/body-text-scale.test.ts test/working-line.test.ts test/product-mode.test.js` 共79项，首轮76通过 / 3失败 / 0跳过；失败均是新增契约查找假设（同选择器后续只有颜色、聊天经桥接组件、窄屏按钮字号），修正后只重跑 `body-text-scale.test.ts`，4/4通过，最终79个唯一用例通过。`npm run typecheck:app`、`npm run typecheck:tests` 与 `git diff --check` 通过。日志 `/tmp/studywam-f1-tests.log`、`/tmp/studywam-f1-body-retry.log`、`/tmp/studywam-f1-typecheck-app.log`、`/tmp/studywam-f1-typecheck-tests.log`、`/tmp/studywam-f1-diff-check.log` 均保留真实 `EXIT_CODE`；首轮失败未隐藏。

差异：增加了原题桌面侧栏与讲题历史正文，均属于阅读范围；执行清单两份随此首个修复分支提交。未跑完整 verify、全量测试、合并typecheck、构建、浏览器或截图；无生产读写、配置、迁移、付费调用或部署。仍需用户在做题/聊天/讲题/队友/联机/书本按三档字号、日夜模式检查长正文、公式与换行，以及手机/iPad输入框聚焦是否仍无意外缩放。


### F2 — 队友只发图片与忙时图文排队（2026-10-19）

分支 `codex/f2-image-only-queue`，基于 F1 `e04208a4`（PR #114，待合并）；本节所在提交为 F2。保留已合并 #111 的身份、语言与 follow-up 规则，不修改其它修复项。

- 新增 `src/teammates/queuedDraft.ts`：队列保存文字、完整压缩图片对象和冻结引用；只复制容器，保留已准备图片的对象身份与上传状态。忙时可选图、粘贴与删除，只图也可排队；排队提示包含图片数。聚合前校验未就绪、图片数量、2000 字文字长度，不足时原队列和当前草稿均保留；不同引用不能静默互相替换。
- `TeammateChat.tsx` 的队列取出、延迟发送、`run`、本地图片保存、canonical 消息、server handoff 和 browser fallback 均使用同一冻结 payload；只图沿用 `copy.imageOnly`。普通发送也在接受后摘出本次草稿，避免保存尚未结束时把同批图片再次排队；后来新增文字、图片和引用保持独立。尚未送达时失败/停止无损退回，已写入历史的内容不重复退回。服务器回合失败会让等待队列退回。
- 停止、撤回和未送达失败把图文合并在后来新增草稿之前，不裁剪；回退后允许草稿临时超过单次上限，但 `run`/`enqueue` 在写历史前明确提示并阻止超限发送。语音和 @ 插入也不再静默截断回退草稿。延迟发送保存 payload 并在停止/卸载取消，回调核对 payload 和原账号/会话；消费后到 delivered 前仅回退一次。
- 引用在入队时冻结并从当前引用中消费，下一轮不读取新草稿引用；失败回退在当前没有新引用时恢复原引用，后选引用不会被旧发送清空。未扩大只读队友间私聊权限，未持久化 token 或修改模型/计费。

四入口核对（只读调查，均无需改动）：`HomeComposer.tsx:90` 接受文字或图片，`SolvePage` 将首页发送交给 `runTurn`，`useSolveSession.ts` 首题接受原题图片并拦截未就绪图；`useChatThread.ts` 的 `send` 接受空文字加图片并生成图片文案；`ProblemEditorBar`/`ExplainPage` 的 recheck 允许原题仅图片（学生讲解文字仍按既有规则必填），`useExplainSession` 同样验证图片；真人与单位队友/老师私聊复用本次 `TeammateChat`，队友间 `dm:` 对话继续 `readOnly`。

旧引用检索：`rg` 搜 `queuedRef|takeQueued|restoreQueued|TeammateChat` 的测试引用，只有 `teammate-round.test.ts` 的 browser 回合模拟注释，无旧队列函数测试或队友挂载测试。父审核认可新增该文件到范围。新增纯语义 `teammate-queued-draft.test.ts` 8 项、真实组件挂载 `teammate-image-queue-ui.test.ts` 10 项，覆盖只图/图文、图片对象与引用冻结、准备/上传失败、数量/长度、无损回退、新草稿、canonical 图片计数及 server/browser 两路径、已送达不回退、server 失败、timer 已启动后的停止、容量拒绝及真实账号/会话重新挂载隔离。

验证最终 55 个唯一用例通过，0 跳过：`teammates` 12、`teammate-mention-picker` 3、`teammate-round` 14、新纯队列 8、真实挂载 10、`i18n-copy` 5、`i18n-cjk-ratchet` 3。首轮共50项45通过/5失败，失败均在新 UI 夹具：Router 在 DOM 建立前导入导致输入事件不触发、mock roster 缺 version 令 roundFits 回退、mock pending 错用 null；修正后只定向重跑 UI 文件，先4/5，补齐合法 roster 后5/5，补齐更明确场景后10/10。测试类型首轮因夹具 pending=null 失败，修正后通过；最终 app/tests 独立类型检查与 diff 检查通过。

日志：`/tmp/studywam-f2-tests.log`、`/tmp/studywam-f2-ui-retry.log`、`/tmp/studywam-f2-ui-retry-2.log`、`/tmp/studywam-f2-ui-retry-3.log`、`/tmp/studywam-f2-ui-final.log`、`/tmp/studywam-f2-typecheck-app.log`、`/tmp/studywam-f2-typecheck-app-final.log`、`/tmp/studywam-f2-typecheck-tests.log`、`/tmp/studywam-f2-typecheck-tests-retry.log`、`/tmp/studywam-f2-typecheck-tests-final.log`、`/tmp/studywam-f2-diff-check.log`，各保留真实 EXIT_CODE，失败未隐藏。

差异：为防同批图片重复发送，普通发送改为接受后立即分离草稿、未送达失败再完整恢复；增加引用冲突提示、忙时选图及超额回退草稿的非截断保护，均服务于图文排队完整性。未跑完整 verify、全量测试、合并 typecheck、构建、浏览器或截图；无生产读写、迁移、付费调用或部署。仍需手机/iPad 真机验收忙时粘贴/选图、慢网准备/失败重试、停止/撤回与超额回退后手动删减、切账号/会话，以及群聊和真人私聊只图发送。

### F3 第2–3步 — 队友回合轮询时间片（2026-10-19）

分支 `codex/f3-round-poll-budget`，基于 F2 `f0826f05`（PR #115，先合 #114）。第2步尚缺线上请求日志：用户上传的 `pr108-build-fail.log` 只是构建日志前段，不能由此认定线上回合的具体失败原因；本批只完成独立可证实的第3步及共享联机路径兼容。

- `roundService.ts` 把每次提交加轮询限制为30秒时间片；每次 submit/status 最多等10秒且不超过剩余时间片。status 仍按2秒间隔查看。挂起请求用清理 timer 的 `Promise.race` 及时返回；这只限制调用者等待，不取消已开始的底层请求。临时 submit 网络错误、明确5xx或超时标为可恢复；status 遇到同类故障返回未完成 `null`，已落盘的 failed response 则照旧作为终局结果。401/402/403等明确拒绝仍保留原因并结束。提交与轮询共用一个 deadline，长期缓存的联机端口会清理过期项，忙状态不留期限。
- `roundRunner.ts` 将可恢复 submit 异常与 null 结果延迟5秒重排；busy 仍延迟20秒。原 round、turn/private ask、jobId 不变；未知程序异常保留原失败处理。`RoomCore` 的同类异常延后 alarm，同一联机回合也复用 jobId。停止后结果不写回；CAS 失败者不额外排队，由胜者推进或队列 consumer 重试，原冲突语义不变。
- 真正防重复扣费还依赖 `cloudflare/compat/_lib/study-jobs.ts` 的 `existingOwnedJob`/`reconnectOwnedJob`：同一 owner+jobId 查回旧任务、校验 durable `request_hash`、遇到23505竞争后按原ID再查询；本批没有改这套计费/任务执行逻辑。12分钟模型任务预算、wrangler配置及生产变量均未改。

受影响测试检索命中 `teammate-round-steps`、`teammate-round-runner`、`teammate-round-service`、`teammate-server-round-client`、`i18n-copy`，共享端口另外命中 `multiplayer-room-core`、`multiplayer-room-object`，故将后两项加入点名范围。新增用例覆盖reply及private ask跨片同ID、busy/null、挂起submit/status、临时与终局失败、明确拒绝、停止/CAS原约束和联机重试。首轮7文件92项全部通过、0失败、0跳过；首轮之后的期限表清理与抛出式HTTP状态窄修仅定向重跑受影响文件，结果见 `/tmp/studywam-f3-service-retry.log`、`/tmp/studywam-f3-room-retry.log`。三个独立类型检查与diff检查日志见 `/tmp/studywam-f3-typecheck-{app,cloudflare,tests}.log`、`/tmp/studywam-f3-diff-check.log`；原始首轮测试日志 `/tmp/studywam-f3-tests.log` 均含真实 EXIT_CODE。

差异与局限：新增联机房间窄修，因为该路径共用 `studyTaskPorts`，否则新 submit 超时会被误记为失败。计时器仅终止当前等待，服务端已开始的请求可继续；原ID的持久任务去重负责避免另一次计费。没有真实线上请求日志，不能声称线上故障根因已定位或已真机验收。未跑完整 verify、全量测试、合并 typecheck、构建、浏览器/截图；无线上读写、迁移、wrangler、付费调用、生产配置或部署。

### F6 — 队友与联机聊天底部可见性（2026-10-19）

分支 `codex/f6-chat-footer-clearance`，基于 F3 `27e84f4b`（先合 F1 PR #114、F2 PR #115、F3 PR #116）。本节所在提交为 F6；待父审核和真机验收，未合并或部署。

- 调查确认 `.msc-teammates-foot` 及「让他们接着讨论 / 问老师」均在正常文档流中，消息区 `flex: 1`、`min-height: 0`、`overflow-y: auto` 已具备收缩条件；遮挡来自全局 `.msc-jump-to-latest` 的绝对定位（离容器底部10px、高42px，手机44px）。`teammates.css` 仅对日志容器的直接子按钮改为正常流、不可压缩、靠右的一行；按钮出现时为自己留出42/44px及小间距，消失时消息区重新扩展。全局其它聊天按钮样式不变，未向消息正文盲加底部 padding。`TeammateChat` 和 `RoomView` 均用同一日志容器结构；队友样式经 `TeammatesPage` 的 `TeammateChat` 导入，也用于联机视图。
- `useFollowLog` 记录上次有效消息区尺寸、内容高度和滚动位置。footer、安全区、附件/排队行或输入框高度先于 ResizeObserver 改变且触发 scroll 时，若原本跟随且未向上滚，就继续贴底；仅触发 ResizeObserver 的 footer 变化与消息/数学公式/图片后续长高同样贴底。真实向上滚动及显式 `setFollowing(false)` 保持原位，`jumpToLatest` 恢复跟随；观察器在依赖变化、条件隐藏和卸载时断开，新日志元素重新观察。初次零尺寸挂载不作为布局基线，避免把第一次用户上翻误判为尺寸变化。API 未变，两个入口无需改动。
- `test/follow-log.test.ts` 增加 ResizeObserver 夹具与实际挂载的滚动几何用例，覆盖 scroll 先于观察器、仅观察器触发、内容增长、同拍上翻、显式暂停、跳到最新、条件卸载/重挂及局部 CSS 级联；`teammate-image-queue-ui.test.ts` 的真实队友挂载与 `teammate-mention-picker.test.ts`、`design-tokens.test.ts` 同批复验。旧引用检索确认 `useFollowLog` 仅由 `TeammateChat` 和 `RoomView` 使用，按钮选择器仅有设计 token 测试引用；原清单提到的 `multiplayer-follow.test.ts` 在仓库中不存在，未声称运行。

验证：点名四文件最终39个唯一用例通过、0失败、0跳过（follow-log 13、另外三文件26）；app/tests 独立类型检查与 `git diff --check` 通过。初次 follow-log 因新增测试夹具使用 Node strip-types 不支持的 TypeScript 参数属性而启动失败，改为普通字段后只重跑该文件，12/12通过；随后新增「观察器先于滚动事件看见上翻」用例，首次测试未用 React `act` 冲刷状态而有1项断言失败，修正夹具后仅重跑 follow-log，13/13通过。首轮日志 `/tmp/studywam-f6-follow-initial.log`、首次重跑 `/tmp/studywam-f6-follow-retry.log`、新增用例首轮 `/tmp/studywam-f6-follow-final.log`、最终重跑 `/tmp/studywam-f6-follow-final-retry.log`，其余测试 `/tmp/studywam-f6-other-tests.log`，类型检查 `/tmp/studywam-f6-typecheck-app.log`、`/tmp/studywam-f6-typecheck-tests.log` 与最终 `/tmp/studywam-f6-typecheck-tests-final.log`，diff 检查 `/tmp/studywam-f6-diff-check.log`，均保留真实 `EXIT_CODE`。

差异与局限：无需扩展 hook API 或另加 footer ref，消息区自身的 ResizeObserver 已反映外部 footer 对其高度的影响；新增局部 CSS 占位解决真正的覆盖层。未跑完整 verify、全量测试、合并 typecheck、构建、浏览器或截图；无生产读写、迁移、wrangler、付费调用或部署。手机/iPad 真实键盘、安全区及慢加载图片/数学公式的最后一条完整可见性仍待用户真机验收。
