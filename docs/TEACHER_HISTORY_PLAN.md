# 老师记住联机内容，并能搜索历史对话（ROADMAP F15）

> 2026-10-20 用户反馈：「联机房间的内容好像没有被老师记住」「我认为老师要有能搜索自己历史对话的能力」。
> 本计划只授权代码实现和本地验证。新建 D1 表（线上迁移）、打开生产开关，每一次都要用户单独授权（AGENTS.md）。

## 1. 现状（主 agent 调查，基线 `main 019742e5`）

- **房间里的内容进不了长期记忆**。房间回合请求带 `memoryTools: false`（`shared/multiplayerRound.ts` 的 `roomTaskBody`），老师在房间里没有 `memory_add` 等工具，所以不会记下任何东西。房间消息只存在房间自己的 Durable Object 里，按 7 天或 90 天过期；不进主人的对话目录，也不进记忆。
- **同一个房间里，老师也会忘掉前面的内容**。每一轮只带最近 40–60 条、最多 16,000 字（`roomTurnInput`）。更早的部分被省略，提示词只告诉老师「请大家补充前面的讨论」。
- **老师没有搜索历史对话的能力**，单人聊天也一样。老师只有记忆工具：记忆是 AI 提炼的一句话，不是对话原文。完整对话存在 R2，是整份 JSON（P4），`study_conversations` 只有指针，没有任何文字索引。

## 2. 决定（主 agent 按用户原话判断；有异议时改）

1. **房间里主人的老师可以记记忆**：老师用的是主人的账号和记忆，这和用户 2026-10-19 的决定一致（房间就是借用老师的记忆来帮大家学）。规则是只记关于主人的事，**不记**别的成员。主人的「生成记忆」开关照常生效。队友在房间里仍然没有记忆工具。
2. **历史对话搜索**：老师新增一个工具「搜索这位学生的历史对话」，按关键词返回最近的几段原文（对话标题、日期、几句上下文），做题、聊天、讲题、联机的老师都能用。
3. **索引放在 D1**：新建一张按消息存的文字索引表，在对话同步提交时写入。这是新数据，不依赖 F14 的搬迁开关，和学习记忆一样直接放在 `STUDY_DB`。
   - 只索引已经同步到云端的对话（2026-10-17 起文字同步对所有套餐开放）。只存在本机的对话搜不到。
   - 图片不进索引。
4. **联机房间也进索引**：房间消息写进**每位真人成员**的索引（大家都在场，这也是他们自己的历史）。这样老师在房间里也能搜到同一房间前面被省略的内容，在单人聊天里也能搜到以前的联机。用户说过联机都是熟人，不另做隐私开关。
5. **注销和封禁**：索引属于学习数据，账号注销、封禁清理时一起删除（不可回归约束）。
6. **费用**：搜索在 D1 里完成，不调用额外的模型。工具结果会让这一轮多一次模型往返，按现有规则计入本轮用量，和记忆搜索一样。每次回答最多搜 3 次。

## 3. 分批

### H1：房间里主人的老师可以使用记忆工具（不需要线上迁移）

- `shared/multiplayerRound.ts`：`roomTaskBody` 只给 `teacher` 发言人去掉 `memoryTools: false`，队友仍然是 `false`；更新文件头注释。
- `cloudflare/api/teammates/prompt.ts` 的 `MULTIPLAYER` 段补规则：有记忆工具时，读写的是 multiplayer.owner 的记忆；只记关于 owner 的事，不记其他成员，也不把其他成员说的话当成 owner 的情况。
- 测试：`test/multiplayer-round.test.ts`（老师可用、队友不可用）、提示词包含新规则的断言（`test/teammates.test.ts` 或现有提示词测试）、`test/study-turn-matrix.test.ts`。

### H2：历史对话索引与搜索工具（需要一次线上 D1 迁移，代码默认关闭）

- `d1/00xx_conversation_text_index.sql`：
  - 表 `conversation_text_index(user_id, conversation_id, message_id, ordinal, role, kind, title, at, text)`，主键 `(user_id, conversation_id, message_id)`，按 `(user_id, at)` 建索引。
  - 每条消息最多存 2,000 字，超出部分截断。
- 写入：`handlers/conversations.ts` 提交成功后，按会话整体重写这个会话的索引行（同一个 batch 里先删后插）。普通会话和队友文档都写。写入失败只记日志，不影响同步结果。
- 搜索：
  - `cloudflare/api/history/` 新增搜索服务：把关键词拆开，按 `user_id` 限定后用 `instr` 匹配（中文分词不可靠，先用子串匹配），按时间倒序返回最多 8 段，每段带前后各一条消息。
  - 新增工具 `history_search`，并入 `composeToolSessions`；提示词说明什么时候搜、怎样引用（「你上次在 …… 说过」），不要复述整段。
- 开关：`HISTORY_SEARCH_ENABLED=true` 且绑定了 `STUDY_DB` 才有这个工具和写入。线上迁移经用户授权后再打开。
- 旧对话补索引：脚本 `scripts/d1/backfill-conversation-index.ts`，分页读 `study_conversations` 和 R2 正文写入索引，可重复执行，只打印统计。对线上执行要用户授权。
- 注销 / 封禁：`account-lifecycle.ts` 删除这个用户的索引行。
- 测试：索引写入（含重写、截断、只限本人）、搜索（中英文关键词、多关键词、排序、上下文、跨账号隔离、SQL 都带 user_id）、工具调用次数上限、开关关闭时不出现工具、删号清理。

### H3：联机房间写进成员的索引

- 房间每存一条消息（真人或 AI），由 Worker 写进每位真人成员的索引，`kind = 'room'`，标题用房间名。写入失败不影响房间。
- 房间回合的提示词：`earlierMessagesOmitted > 0` 而且有搜索工具时，先用 `history_search` 找前面的内容，而不是请大家补充。
- 测试：`test/multiplayer-*.test.ts` 中写索引的路径；提示词分支。

## 4. 验证

- 每批只跑点名的测试，加 `typecheck:app`、`typecheck:cloudflare`、`git diff --check`；不跑完整 verify。
- 真机：联机房间里和老师聊一件关于自己的事 → 回到单人聊天，问老师「我们在房间里说过什么」，看能不能记得（H1 靠记忆，H2/H3 靠搜索）。

## 5. 实施记录

### H1（2026-10-20，主 agent 实施）

- `roomTaskBody`：只有 `teacher` 发言人的请求不再带 `memoryTools: false`，队友仍然带。服务端照原逻辑给老师回合完整的记忆工具（`study-answer.js` 的 `teacherTurn`），主人的「参考 / 生成记忆」开关照常生效。老师提示词里本来就有「长期事实用记忆工具记」（`TEACHER_MEMORY`），有工具时自动出现。
- `MULTIPLAYER` 提示词补规则：记忆只读写 multiplayer.owner 的，只记关于主人的事，不记其他成员，也不把别人说自己的话当成主人的情况。
- 测试：`multiplayer-round` 25（新增老师可用、队友不可用和提示词规则两处断言）、`multiplayer-client` 29、`multiplayer-room-core` 44、`multiplayer-room-object` 12、`multiplayer-rooms` 26、`study-turn-matrix` 33、`teammates` 13、`teammate-request` 11，全部通过。另跑了 `typecheck:app`、`typecheck:cloudflare` 和 `git diff --check`。没有跑完整 verify。
- 风险：房间里老师调用记忆工具时，这一轮会多一次模型往返（按现有规则计入主人用量）。真机要看老师会不会把别的成员的情况记到主人名下。


### H2（2026-10-20，主 agent 实施；代码默认关闭）

- `cloudflare/api/history/index.ts`：
  - **写索引**：`indexableConversation` 取每条消息的文字，最多 2,000 字，标题取标题、原题或第一句。`indexConversation` 在一个 batch 里按会话重写，带 revision，旧提交不会覆盖新索引。
  - **搜索**：`historyTerms` 按空格和标点拆成最多 4 个关键词，中文没有空格时整段算一个；`searchHistory` 要求所有关键词都出现在同一条消息里，按时间倒序最多返回 8 段，每段带前后各一条。
  - **工具和规则**：工具 `history_search` 每次回答最多搜 3 次；提示词 `HISTORY_TOOL_RULES` 说明什么时候搜、怎么引用，用英文写，和队友提示词一致，不增加 CJK。
  - **删除**：`deleteUserHistory` 遇到表还没建好时直接跳过，因为线上迁移前 `STUDY_DB` 已经为学习记忆绑定了，不能因此卡住注销。
- `d1/0010_conversation_text_index.sql`：表和两个索引，可重复执行。
- 接线：
  - `handlers/conversations.ts`：普通会话提交成功、且不是重放时写索引。失败只记日志。队友文档（`tm:`）由下面的 C2 补充接入。
  - `ai/study-answer.js`：新增可注入的 `loadHistoryTools`。条件和记忆一致：账号的「参考记忆」开着、模式属于做题 / 讲题 / 聊天、不是队友回合、请求没有 `memoryTools: false`。工具和联网搜索一起走 `streamWithStudyTools`，只有联网工具按次计费、过滤链接。
  - `account-lifecycle.ts`：注销、封禁清理时，删学习记忆后接着删索引，都在删 Auth 之前。
  - `types.ts`：新增 `HISTORY_SEARCH_ENABLED`。
- 测试：
  - 新增 `test/history-search.test.ts`，9 项：索引内容、中英文搜索、多关键词、排序、上下文、跨账号隔离、新旧版本重写、多批插入、工具上限、错误参数、开关、删号（含表还没建好）、SQL 都带 user_id、提交接线（开关关闭不写、表缺失不影响同步），以及回答接线（老师和队友页的老师有工具；同学、`memoryTools:false`、参考记忆关闭时都没有；开关关闭时提示词不变）。
  - `learning-memory-d1-lifecycle` 的注销顺序断言改为两次 D1 删除（记忆、索引）再删 Auth，12/12。
  - 回归：memory-settings-server 5、companion-memory 6、teammate-diagrams 5、web-search-integration 32、teammates-group 13、memory-teacher 3、conversation-cloud 15、account-lifecycle 7、account-self-deletion 2、study-turn-matrix 33、teammates-cloud-server 3、combined-p4-search 11、multiplayer-round 25、i18n-cjk-ratchet 3、i18n-copy 5，全部通过。
  - `typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没有跑完整 verify。
- 与计划的差异：队友文档的索引和旧对话补索引脚本没做，交给 Codex（`docs/CODEX_TASKS_2026-10-20.md`）。
- 上线步骤（每一步要用户授权）：
  1. `npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0010_conversation_text_index.sql`；
  2. Worker 变量设 `HISTORY_SEARCH_ENABLED=true`；
  3. 以后的同步会自动写索引。旧对话要跑补索引脚本，才能搜到。

### H2 补充（2026-10-20，C2 本地实施；线上未回填）

- 队友文档只有经 `validateTeammatesDocument` 验证的 segment 会按完整 `tm:<session>:<segment>` ID 写入 `kind=teammates`。只取非空 `message.text`、角色及消息 ID；单条 2,000 字、标题 60 字，日期规整为 UTC。`tm:roster` 的私密配置、记忆，以及 `tm:head` 元数据都不进入索引。仅成功确认、非重放的提交索引；开关关闭不访问 D1，失败不影响提交。
- `scripts/d1/backfill-conversation-index.ts` 用 Supabase `(user_id, conversation_id)` keyset 分页扫描目录，按账号、哈希核对 R2 路径，有界读最多 4 MiB，核对字节 SHA-256 后分别验证普通会话或队友文档，再用原 revision 索引。输出仅计数；缺失、坏路径、坏哈希、坏文档或写失败时非零退出。扫描期间目录变化不是一致快照，必要时重复扫描。
- **上线仍待逐步授权**：先授权暂停 `HISTORY_SEARCH_ENABLED` 并等待在途索引写入排空，确认只有一个回填进程；再单独授权线上脚本调用。命令需同时带 `--confirm-online --confirm-index-writes-frozen`，具体环境变量和可选页大小见脚本文件头。现有 D1 HTTP 适配器会把 `batch` 分成多次请求；线上回填不能声称原子写入，中断可能留下部分索引。失败须保持写入冻结并重跑/核对；完成后恢复开关也需单独授权。此处只完成本地代码与测试，没有执行任何线上命令。

### H3（2026-10-20，C1 实施；代码受 H2 开关控制）

- `RoomCore.append` 成功存储消息和元数据、广播后，通过可注入回调把当前 cast 与真人/AI 消息交给 `roomObject`。它只在 `HISTORY_SEARCH_ENABLED=true` 且有 `STUDY_DB` 时调用追加索引；读取 cast 或 D1 写入失败只记日志，不阻断消息或 AI 排程。重发的同一 `clientId` 不重复调用。
- 每位当前真人成员各写一行；包括离线成员，排除已离开成员。`conversation_id=room:<roomId>`、`kind=room`、标题取房间名，序号和时间取消息本身，真人/AI 对应 user/assistant。仅索引文字，最多 2,000 字；也按 H2 补丁写入 `text_folded`。主键冲突直接忽略，不覆盖迟到的旧行，也不重写同房间或其他会话。房间关闭、删除或过期后保留个人历史，账号注销/封禁仍按 H2 整户清理。
- 联机提示词在较早消息被省略且有 `history_search` 时先搜相关内容，并把结果当记录；工具不可用或没有相关结果时仍请大家补充。
- 点名四文件首轮 93 项、91 通过、2 项新增测试断言失败：重发会回送给发送者、SQLite 查询行使用 null 原型。修正后定向复跑受影响的 room-core/object 两文件 58/58 通过；history-search 和 multiplayer-round 首轮均通过。`typecheck:cloudflare` 与 `git diff --check` 通过。未跑完整 verify、全量测试、构建或浏览器。
- 真机待验：双账号房间中（包括一人离线时）聊一件可辨认的事，再在各自单人聊天里问老师；另看房间较早消息被省略时老师能否搜回。上线前仍需 H2 的 D1 迁移与生产开关逐项授权。

#### H2 补丁：非英文字母大小写（2026-10-20，PR #150，来自 pi-free 每日审查 VERIFIED.md 第 15 条）

- 问题：关键词用 JS `toLowerCase()`，SQL 用 SQLite `lower()`，后者只转英文字母，搜 `δ` 找不到 `Δ`、搜 `é` 找不到 `É`。
- `d1/0011_conversation_text_index_folded.sql`：给索引表加可空列 `text_folded`（只有一条 `ALTER TABLE`，不删表、不丢行；重复执行会报 duplicate column 且不改任何东西）。
- 写索引时同时写 `foldHistoryText(text)`（`normalize("NFC").toLowerCase()`）；关键词同样折叠；搜索比对 `coalesce(text_folded, lower(text))`。迁移前写的旧行 `text_folded` 为空，暂时只按英文字母忽略大小写，该会话下次同步时补上。
- 上线顺序：先在线上执行 `npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0011_conversation_text_index_folded.sql`，再合并 #150。新列可空，迁移后仍在运行的旧代码照常写入。
- 测试：`history-search` 11 项（新增 Δ/δ、Θ/θ、Δδ 用 δδ 搜、É/é、分解形式的 é、英文大小写、旧行退回、迁移重复执行），`typecheck:cloudflare`、`git diff --check` 通过。没跑完整 verify。

#### H3 兼容主线 Unicode 搜索（2026-10-20，PR #136 更新）

- 合入 #150 后，房间追加索引也写入 `text_folded`，与普通会话同样按 NFC 与 Unicode 小写折叠。测试 fixture 顺序执行 `0010`、`0011`，并验证房间消息 `Δ`/`É` 可由 `δ`/`é` 搜到。保留原有按成员隔离、幂等及开关断言。
- 此次兼容验证：`history-search` 与 `multiplayer-room-object` 合计 25/25，通过 `typecheck:cloudflare` 和 `git diff --check`；未跑完整 verify、全量测试、构建或浏览器。无线上操作。

#### H2/C2 兼容主线 Unicode 搜索（2026-10-20，PR #139 更新）

- C2 队友 segment 实时写入与旧文档补索引复用 `indexConversation`，因此按 0011 迁移后的 `text_folded` 列写入折叠文字。补索引和队友服务端测试 fixture 都先执行 0010 再执行 0011；补索引用旧队友文档中的 `Δ`/`É` 验证 `δ`/`é` 能搜回。
- PR 仍依赖 C1/#136，先按线上授权完成 0011 迁移及 #150 合入，再合 #136、#139；这次只更新本地兼容代码与测试，没有执行线上迁移或补索引。
- 主线付款路由测试夹具同时带入已审的类型修正（仅测试，不改付款服务逻辑）；点名 `history-search`、`teammates-cloud-server`、`d1-history-backfill`、`listen-payment-routing` 合计 39/39，`typecheck:cloudflare`、`typecheck:tests` 通过。未跑完整 verify、全量测试、构建或浏览器。
