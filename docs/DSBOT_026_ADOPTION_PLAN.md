# DS-Bot 0.2.6 借鉴（2026-11-02）

上游 Fei2411/DS-Bot `v0.2.6` `5c514ad70d5f3fd1c3b72b2e76e530bef50989d7`（Apache-2.0），对照 StudyWAM main `f211054b`。
Codex 先做了对照，主 agent 核对了每一处引用的代码；结论与分批如下。0.2.4 那一轮见 `DSBOT_024_ADOPTION_PLAN.md`（A、B、D、E 已上线，C 已随 #288 合并，默认关闭）。

## 分工表

| 批次 | 内容 | 执行者 | 分支 | 状态 |
|---|---|---|---|---|
| R1 | 记忆注入：放不下的长记忆跳过，继续放后面的短记忆 | Claude（Haiku 子 agent） | `claude/dsbot026-memory-budget` | 已合并（#316） |
| R2 | 历史搜索索引失败后可补建 | Claude（Sonnet 子 agent） | `claude/dsbot026-history-reindex` | 已合并（#317） |
| R3 | 记忆整理遇到坏答案不再反复重读（#288 内） | Claude（Sonnet 子 agent） | `codex/dsbot-memory-review-handoff` | 已随 #288 合并（`170df85c`） |
| R4 | 群聊排队插话：刷新后恢复 | 待定 | — | 只登记，先出设计 |

## R1 记忆注入预算

- 核实：`shared/learningMemory.ts` `renderMemoriesForPrompt` 遇到第一条超出剩余预算的记忆就 `break`。例：预算 5 字，第一条 10 字、第二条 4 字，结果一条都不注入。
- 规则：排序不变（学生手写在前，当前学科与通用在前，同组新到旧）。按这个顺序逐条尝试，放不下的跳过、继续检查后面的条目；不截断半条。`overflowNote` 的 total / listed 仍是全部条数 / 实际注入条数。短编号（m1、m2…）按实际注入顺序连续。
- 参考上游 `ds-bot/src/host/memory.js` 264–280 行，思路移植，不复制代码。
- 验收：优先级顺序保持；预算恰好用完；长短混排时跳过长的、放入短的；全部放不下时为空并提示省略数；编号连续。
- 测试：`rg -l "renderMemoriesForPrompt|learningMemory" test`（不含 json、`test/browser/`），新增用例写进 `test/learning-memory.test.ts` 或新文件；`typecheck:app`、`typecheck:cloudflare`。
- 实施记录（Claude Haiku 子 agent，分支 `claude/dsbot026-memory-budget`）：
  - 做了什么：`shared/learningMemory.ts` `renderMemoriesForPrompt` 的 `break` 改为 `continue`，放不下的整条跳过、继续尝试后面更短的；排序、不截断半条、`m${n}` 按注入顺序编号、`overflowNote(ordered.length, used.length)` 均未改。函数上方注释改为「放不下的整条跳过，继续尝试后面更短的，不截断半条」。
  - 测试：`test/learning-memory.test.ts` 新增 6 条（预算 5 时 10 字长条跳过、4 字短条注入为 m1；优先级顺序保持；长的学生手写跳过后 AI 条目照常放入；预算恰好用完；全部放不下时无条目且 overflowNote 为 `(2, 0)`；长短混排编号连续）。该文件原先没有 `renderMemoriesForPrompt` 的用例，新用例即本批的主要覆盖。文件共 15 条，全部通过。
  - 相关测试：`rg -l "renderMemoriesForPrompt|learningMemory" test`（不含 json、`test/browser/`）共 13 个文件，合计 131 条全部通过。其中 `test/learning-memory-injection.test.ts`、`test/memory-recall.test.ts` 的既有断言在改后仍成立。
  - 类型与格式：`npm run typecheck:app`、`npm run typecheck:cloudflare` 通过；`git diff --check` 通过。未跑 `npm run verify`、`npm test`、总 typecheck、构建、浏览器。
  - 与计划的差异：计划说「测试用例在 `test/learning-memory.test.ts`」，但该文件原本不测渲染函数，新用例直接加在该文件末尾，没有新建文件。
  - 风险：去掉 `break` 后，较长的记忆会让位给后面较短的低优先级记忆，即一条长的学生手写可能不注入，而短的 AI 记忆注入；这是本条规则的预期行为，需要审核时确认。

## R2 历史搜索索引补建

- 核实：`cloudflare/api/handlers/conversations.ts` 保存成功后写索引，失败只 `console.warn`，以后没有新同步就一直搜不到。索引行带 `revision`（`cloudflare/api/history/index.ts` `indexConversation`），对话表也有 `revision`，**补建不需要迁移**。
- 规则：
  1. 索引写失败时，投一条补建任务到现有任务队列（与其他后台任务同一队列与消费者），载荷只有 userId、conversationId、revision。
  2. 消费者：对话已删除（墓碑）或账号被封 / 隔离（fence）就放弃；当前对话 revision 比任务的新，就以当前版本为准；索引里已有同版本或更新的就跳过；否则从存储读出对话正文重建索引。重试走队列现有的重试与死信。
  3. 只为本人账号建索引（userId 来自任务，读取正文按 userId 校验归属）。
  4. 不改保存流程的结果：保存成功照旧返回成功。
- 参考上游 `ds-bot/src/host/chat-index.js` 「索引是可从原始会话重建的派生数据」的思路，不照搬本地 SQLite。
- 验收：索引写失败时会投任务；任务能补建；删除后的对话不复活；旧版本任务不覆盖新版本索引；他人账号不受影响；队列不可用时保存仍成功。
- 测试：`rg -l "indexConversation|history_index|historySearch|conversations\.ts|jobs/consumer" test`（不含 json、`test/browser/`），新增 `test/history-reindex.test.ts`；`typecheck:cloudflare`、`typecheck:tests`。

### 实施记录（Claude Sonnet 子 agent）

- 做法：新增 `cloudflare/api/history/reindex.ts`。保存路径（普通对话与同学对话两处）改调 `indexConversationOrQueueRebuild`：索引写失败照旧 `console.warn("history_index_failed")`，再向 `STUDY_JOBS` 投 `{ family: "history_reindex", userId, conversationId, revision }`；队列未绑定或投递失败只记 `history_reindex_enqueue_failed`，保存结果不变。`jobs/consumer.ts` 新增该任务类型的校验（userId 须为 UUID，只许四个字段）和分发；`runHistoryReindex` 依次判断：开关关闭 → 放弃；R2 删除标记 → 放弃；账号 fence（`study_domain_account_fences`，表不存在视为未隔离）→ 放弃；对话行不存在 → 放弃；索引里该对话最大 revision 不低于当前行 revision → 跳过；否则按 `userId/` 前缀校验对象归属、校验哈希与文档，以当前行 revision 调 `indexConversation`（主 agent 审核时由 `max(当前行, 任务)` 改为只用当前行）（其 SQL 已保证旧版本不覆盖新版本）；写完再查一次删除标记，若期间被删则清掉刚写的行。任何异常都抛出，交给队列现有重试与死信。
- 顺带：`HISTORY_SQL.indexedRevision`（带 `user_id = ?1`）；`conversationDeletionKey` 从处理器内联函数抽到 `reindex.ts` 共用；`types.ts` 与 `dead-letter-consumer.ts` 登记新类型（死信里按「新类型人工查看」只记日志，不含 userId）。
- 测试：新增 `test/history-reindex.test.ts` 8 项（失败会投任务且载荷仅标识符；任务能补建；删除后不复活；已 fence 账号不建；旧任务不覆盖新版本且当前版本为准；他人账号不受影响、他人对象键被拒；队列抛错 / 未绑定时保存仍 200；失败交队列重试、缺失 / 开关关闭放弃、非法载荷被拒）。相关既有测试 14 个文件加新测试与 `cloudflare-worker.test.js` 共 190 项全过；`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。未跑 `npm run verify`、构建、浏览器。
- 与清单差异 / 假设：无迁移、不改 `wrangler.jsonc`。索引里没有任何行的对话（如全是图片、无文字）每次任务都会重读一次，成本很小，未做特殊处理。消费者测试通过 `run` 注入点验证分发后的行为，`runJob` 里真实的 Supabase 客户端装配没有单独测试。teammates 文档同样补建。
- 安卓影响：无（纯服务端）。

## R3 记忆整理的坏答案（#288 内）

- 核实：`cloudflare/api/memory/reviewJob.ts` 中 `parseReview` 失败后 `release()` 不推进 `last_ordinal`；学生再发两条后，会把同一段连同新内容再发给模型。一段坏内容永远过不去，每次都消耗免费模型额度。
- 决定（主 agent，采纳 Codex 意见）：**不**照搬上游「跳过坏项、保存其余」。仍然整份答案不合格就整份不用（与用户记忆保护、墓碑规则一致）。但同一段内容连续失败 2 次后推进游标、放弃这一段，并记一条诊断（只记计数与原因，不记内容）；之后的新内容照常整理。
- 验收：第一次失败不推进；同一段第二次失败推进且不写入任何记忆；新内容照常；诊断不含学生原文。
- 测试：`test/memory-review.test.ts`、`test/memory-review-usage.test.ts`、`test/learning-proposals.test.ts`；`typecheck:cloudflare`。

## R4 群聊排队插话的恢复（只登记）

- 核实：`src/teammates/TeammateChat.tsx` 排队的插话只在组件状态与 ref 里，刷新或关闭页面就丢。
- 需要先定：存在哪里（本机按账号隔离，还是云端）、图片怎么处理、撤回与重复发送、多设备竞争。涉及存储，按 AGENTS.md 要写安卓影响并双端验证。先由主 agent 出设计，用户确认后再做。

## 不借鉴

- 群聊多人同时开工、取消固定接力次数：StudyWAM 按回合顺序推进，并限制老师参与、搜索次数与计费，改并行会影响上下文先后、停止、费用和恢复。
- 「只剩确认消息时停下」：现有回合边界已够，留作以后增强群聊自主接力时参考。
- 折叠消息复制代码块、长消息中间 @名字、连续中文搜记忆：StudyWAM 没有对应问题（无代码块复制按钮；提及识别扫描整条；记忆不按空格分词搜索）。
- 其余桌面端、文件夹权限、子代理、Office、语音、macOS / Linux 条目与网页产品无关。
