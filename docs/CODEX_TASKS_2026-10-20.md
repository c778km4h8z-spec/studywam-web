# 交给 Codex 的任务（2026-10-20）

> 开工前先读 `AGENTS.md` 和 `docs/CODEX_HANDOFF_2026-10-18.md` 的「A. 工作节奏」：不跑 verify，只跑点名的测试；一项一个分支、一个 PR；推送非 `main` 分支，不合并。中文提交信息，不加署名行。
> 线上操作（wrangler、D1、Worker 变量、读写线上数据）**每一步都要用户在对话里单独授权**。
> 主 agent 已开的 PR（都没合并，按顺序合）：#130 → #131 → #132 → #133（D1 第二段 2a–2b），#134 → H2 的 PR（老师历史对话）。

## C1. F15 H3：联机房间写进成员的历史索引（先合 #134 和 H2 的 PR）

- 计划：`docs/TEACHER_HISTORY_PLAN.md` §3 H3，实现以 H2 的 `cloudflare/api/history/index.ts` 为准。
- 房间每存一条消息（真人或 AI），写进**每位真人成员**的 `conversation_text_index`：
  - `conversation_id = "room:<roomId>"`，`kind = 'room'`，标题用房间名；
  - 只在 `historySearchEnabled(env)` 时写，失败不影响房间。
  - 找到 Worker 侧能拿到 env 的写入点（`cloudflare/api/multiplayer/roomObject.ts` / `roomCore.ts` 的消息落库处）。房间索引是「追加」不是「整体重写」，要另写追加语句，保证每条只写一次（主键已经是 `(user_id, conversation_id, message_id)`）。
- 提示词：`cloudflare/api/teammates/prompt.ts` 的 `MULTIPLAYER` 段。`earlierMessagesOmitted > 0` 而且有 history_search 时，先搜，而不是请大家补充；没有工具时保持现在的说法。
- 房间被删除或过期时，是否删除索引：**保留**，它也是成员自己的历史。注销和封禁清理已经整户删除。
- 测试：`test/history-search.test.ts`（新增房间追加的用例）、`test/multiplayer-room-core.test.ts`、`test/multiplayer-room-object.test.ts`、`test/multiplayer-round.test.ts`；`typecheck:cloudflare`、`git diff --check`。

实施记录（2026-10-20）：房间持久化并广播消息后，按当前真人 cast 追加各成员的文字索引；开关关闭不访问 D1，失败不阻断房间，重复消息和迟到写入幂等。联机提示词在有历史工具时先搜省略的讨论。四文件首轮 93 项中 91 通过，2 项新测试断言错误，修正后定向复跑 room-core/object 58/58；Cloudflare 类型检查与 diff 检查通过。H3 详细记录与真机点见 `TEACHER_HISTORY_PLAN.md` §5。未跑完整 verify、全量测试、构建或浏览器；没有进行线上迁移或开关操作。

## C2. F15 H2 补充：队友文档进索引、旧对话补索引

- 队友文档（`tm:` 开头，`handlers/conversations.ts` 的 `teammatesAction` 提交成功处）：按文档结构取消息文字（见 `shared/teammatesCloud.ts` 的 `validateTeammatesDocument`），`kind = 'teammates'`，写法同 H2。
- 补索引脚本 `scripts/d1/backfill-conversation-index.ts`：分页读 Supabase `study_conversations`，从 R2 取正文，校验哈希后调用 `indexConversation`。要求可重复执行，只打印统计，不打印内容。参照 `scripts/d1/copy-learning-memories.ts` 的写法和授权提示。**对线上执行要用户授权。**
- 测试：`test/history-search.test.ts`、`test/teammates-cloud-server.test.ts`，以及脚本在本地 sqlite 上的往返测试。

实施记录（2026-10-20）：`tm:<session>:<segment>` 成功确认且非重放提交后，只索引合法 segment 消息文字；roster 私密配置和 head 元数据均不索引。历史开关关闭不访问 D1，索引失败不影响会话提交。新增可注入的补索引脚本：Supabase 复合 keyset 分页、账号与哈希路径检查、4 MiB 有界 R2 读取、字节 SHA-256 与文档校验、按现有 revision 写入，统计无正文及坏数据；缺失/坏数据最终非零。两项在线确认参数在任何连接之前检查。脚本仅以本地 fixture/sqlite 验证，**未执行线上回填**。

与原清单差异：现有 D1 HTTP 适配器逐条提交 `batch`，没有 Worker 的事务性。在线脚本因此额外要求 `--confirm-index-writes-frozen`，操作前须分别授权暂停历史开关、排空在途写入、只运行一个回填进程；失败时保持冻结并重跑，确认后再单独授权恢复开关。Supabase 分页是扫描而非一致快照，目录并发变化后可能需要再扫描。点名三文件首轮 19/19；新增版本防退与分页边界断言后，直接受影响两文件定向复跑 17/17。最后一轮三文件 21 项中 20 过、1 项新测试时区期望写错；更正后只复跑该文件 11/11，最终 21 项均有通过记录。Cloudflare 与 tests 各自类型检查、diff 检查通过。日志位于 `/tmp/studywam-c2-*.log`。未跑完整 verify、全量测试、构建或浏览器。

## C3. D1 第二段 2c：书本资料（接着分支 `codex/d1-2c-materials-wip` 做）

- 主 agent 已写了大部分代码：`cloudflare/api/studyDomain/materials.ts`（23 个 SQL 函数的 D1 版，对外保持 RPC 形状不变）、`d1/0006_notebook_materials.sql`，`lifecycle.ts`、`materials.ts`、`scheduled.ts`、`cloud-backup.ts` 已接线。
- 还差：
  1. `test/notebook-materials-lifecycle-review.test.ts` 第 21 项失败（「Immediate obsolete cleanup claims the unreferenced asset before deleting R2 bytes」，`claim >= 0` 断言）。这项可能检查了源码文字，先确认原因再改。
  2. 新增 `test/study-materials-d1.test.ts`：PGlite（`supabase_notebook_materials.sql`）和 D1 对照，参照 `test/study-domain-mcp.test.ts` 的写法，覆盖准备、重复、20 份上限、预约、2 GiB、完成、回滚、清理、各种删除、移动、留存、清扫。
  3. 测试用的 D1 要打开外键（`PRAGMA foreign_keys = ON`），和线上 D1 一致；`test/support-d1.ts` 打开后要回归其他 study-domain 测试。
  4. 实施记录写进 `docs/D1_MIGRATION_PLAN.md` §9「第二段 2c」。账号注销 / 封禁时清 D1 资料的接线留给 2e。
- 测试：`test/notebook-materials*.test.ts`、`test/notebook-material-recognition-*.test.ts`、`test/scheduled-maintenance.test.ts`、`test/study-domain-*.test.ts`；两项 typecheck。

**C3 实施记录（2026-10-20，本地）**：WIP 的 D1 材料存储及调用接线保留。修正账号清扫被活 Auth marker 固定前缀挡住的漏洞；新建真实 Postgres/SQLite 资料契约与 CAS 注入测试；D1 测试夹具开启外键；生命周期源码检查跟随 `store.rpc` 而保留原 claim 顺序断言。首轮新契约因布尔/void 归一化 2/9，修后 9/9；增独立预期时一次索引错位，定向修后 12/12；CAS 定向 13/13。限定 22 文件 349/349，唯一用例 350；Cloudflare 类型一次通过，tests 类型首轮夹具类型过宽失败、收窄后通过；diff 检查通过。实施细节与边界见 `D1_MIGRATION_PLAN.md` §9 第二段 2c。未跑 verify、全量测试、构建、浏览器或线上命令。

## C4. D1 第二段 2d、2e

- 按 `docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md` §3（识别计费跨库桥，最难，§3 的四步顺序和「未知不重试」必须守住）和 §4、§5 表里的 2d、2e 行实施。
- 识别相关的 SQL 函数照 2c 的方式，在 `studyDomain/` 里做 RPC 形状的 D1 版。
- 2e 要把各存储的 `deleteUser`、`handlers/account-status.ts` 的记录计数接进注销和封禁流程，并在线上 D1 预检：`changes()` 和 INSTEAD OF 触发器的行为（2b-2 风险）。

**C4 本地实施记录（2026-10-20，待审）**：2d 识别队列已迁到 D1 学习表与独立的 S scan 账单窄回执；2e 已接账号生命周期、15 表冻结门禁、D1 历史/记忆迟到写 fence，以及离线默认的复制/核对/反向和 REST 事务预检脚本。线上 D1 DDL、S gate、复制/核对/反向、`active_source`、Worker 变量、预检和付费模型均未在本分支执行；每一步另获用户授权。具体语义、命令条件、测试与保守限制见 `D1_MIGRATION_PLAN.md` §9 第二段 2d、2e。
