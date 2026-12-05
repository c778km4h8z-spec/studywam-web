# 学习记忆与学习记录迁到 Cloudflare D1（ROADMAP F14）

> 2026-10-18 用户决定：先把**学习记忆**和**学习记录**从 Supabase 迁到 Cloudflare D1，账号和其他表这次不动。
> 本计划只授权**代码实现和本地验证**。以下每一次都要用户单独授权（AGENTS.md）：新建 D1 数据库、改 `wrangler.jsonc`、改 Worker 变量、读写线上数据、推送 `main`。

## 1. 目标与决定

- **为什么迁**（用户，2026-10-18）：省钱、突破 Supabase 额度；读写离 Worker 更近；数据集中到一处，少依赖 Supabase。
- **存哪**：两类数据都放 **D1**（Cloudflare 的 SQLite）。新增一个绑定 `STUDY_DB`，数据库名 `studywam-candidate-study`。
- **顺序**：
  - **第一段**：学习记忆（`learning_memories`）。它相对独立，先做。
  - **第二段**：学习领域整体搬迁（2026-10-19 用户决定 C1，见 §5）：学习记录、书本学习、完整对话目录、书本资料与识别、MCP 写回 / 复习一起搬；计费、付款、账号留在 Supabase。
- **不动的**：登录（Supabase Auth）、权益与付款、笔记本资料、社区、联机房间元数据、对话目录（`study_conversations`）。Supabase 完全退役是以后的事，路线见 §8，目前暂缓。

## 2. 现状（主 agent 调查，基线 `main 4935ae8`）

### 2.1 学习记忆

- 表和规则在 `supabase_learning_memory.sql`：
  - 列：`id, user_id, source, kind, subject, content, evidence(jsonb), status, deleted_by, fingerprint, previous_content, previous_fingerprint, created_at, updated_at, last_used_at`。CHECK 约束见文件第 9–30 行。
  - 函数：`learning_memory_add / update / delete / undo / clear_all / lock / purge_tombstones`。
  - 行为：按套餐限条数、按指纹去重、删除后不会被 AI 记回（墓碑）、AI 不能改用户自己写的记忆、三种撤销、全部清除、墓碑定时清空。
- 调用方：
  - `cloudflare/api/memory/service.ts`：已经通过 `store(client)` 抽象出存储层，默认是 `createSupabaseMemoryStore`；
  - `cloudflare/api/memory/injection.ts`；
  - `cloudflare/api/handlers/account-status.ts:40`（计数）；
  - `cloudflare/api/mcp/learningState.ts:98`（MCP 读取）；
  - 封禁清理 `purge_banned_learning_data`（`supabase_learning_memory.sql`、`supabase_community.sql`、`supabase_practice_generation.sql` 里各有一版）；
  - 注销账号时靠 `auth.users` 的级联删除。
- **浏览器从不直接读写这张表**（`src/` 里没有任何查询），RLS 只是兜底。迁到 D1 后由 Worker 按 `user_id` 限定访问。

### 2.2 学习记录

- 表在 `supabase_cloud_backup*.sql`。约束：`enforce_study_record_limits`（单条 ≤ 100 KiB，每个用户每种类型 ≤ 5000 条），以及 CAS 写入 `study_backup_compare_and_set` 和历史修剪 `study_backup_prune_history`。
- Worker 里的调用方：
  - `cloudflare/api/backup/store.ts`、`records.ts`；
  - `handlers/account-status.ts:63`；
  - `mcp/learningState.ts:42`、`mcp/widgets.ts:104`；
  - `notebookStudy/settings.ts:48`。
- **在 Supabase 函数里引用 `study_records` 的地方**（第二段要逐个改写）：
  - 书本学习：`put_notebook_study_settings`、`cleanup_notebook_study_settings`、`commit_notebook_study_conversation`；
  - 书本资料：`notebook_material_assert_book`、`begin_notebook_material_tombstone_delete`；
  - MCP：`write_mcp_learning_state`、`prepare_mcp_review`、`grade_mcp_review`、`protect_mcp_review_version`；
  - 封禁清理：`purge_banned_learning_data`（三个文件里各一版）；
  - 账号状态：`current_account_active` 的 restrictive 策略。
  - 这份清单来自脚本扫描，可能多列或漏列，第二段第 1 批要逐个确认。

### 2.3 D1 的约束（实施前用 Cloudflare 文档复核数字）

- **没有 RLS**：每条查询必须带 `user_id`，由契约测试守住（§6）。
- **没有存储过程**：原来 SQL 函数里的逻辑改成 Worker 代码，用 `db.batch([...])` 保证原子性（batch 在 D1 里是一个事务）。
  - 「检查上限再插入」写成一条 `INSERT ... SELECT ... WHERE (SELECT count(*) ...) < ?`，避免两步之间有竞争。
- 没有 `jsonb`：`evidence`、`payload` 存成 TEXT 形式的 JSON，读的时候再解析。
- 时间统一存成 ISO 8601 字符串（UTC），和现在 API 返回的格式一致。

## 3. 切换方式：短暂冻结写入 → 复制 → 切换（不做双写）

双写需要两边生成同一个 id，现有 SQL 函数不接受外部传入的 id，要改就得做线上迁移。所以改用更简单、更好核对的方式。每个存储都由一个 Worker 变量控制：

| 变量 | 取值 | 含义 |
| --- | --- | --- |
| `LEARNING_MEMORY_STORE` | `supabase`（默认）/ `readonly` / `d1` | `readonly`：读 Supabase，所有写入返回 503。AI 的记忆工具这一轮跳过，记忆页提示「暂时无法保存」 |
| `STUDY_RECORDS_STORE` | 同上 | `readonly` 时云备份同步失败后自动重试，现有的 CAS 流程本来就能重试 |

上线步骤（每一步都要用户授权）：

1. 新建 D1 数据库并执行建表脚本；`wrangler.jsonc` 加上 `STUDY_DB` 绑定；部署代码，变量保持 `supabase`，行为不变。
2. 变量改成 `readonly`。
3. 运行复制脚本（Supabase → D1），然后运行核对脚本，比较每个用户的条数、每条的 `content`/`payload` 哈希和状态。
4. 核对通过后，变量改成 `d1`。
5. Supabase 里的旧表保留 30 天，只读，作为回滚依据。回滚步骤：变量改成 `readonly` → 用反向复制脚本把 D1 里的新改动写回 Supabase → 变量改回 `supabase`。
6. 用户确认之后，再删除 Supabase 的旧表和旧函数。这是一份单独的迁移，需要单独授权。

## 4. 第一段：学习记忆

### 第 1 批：D1 存储层（只在本地做）

- `d1/0001_learning_memories.sql`：表、索引、CHECK 约束，和 Postgres 版逐条对应，活跃记录的指纹按用户唯一。
- `cloudflare/api/memory/d1Store.ts`：实现和 `createSupabaseMemoryStore` 相同的接口：
  - `list / evidence / add / update / delete / undo / clearAll / touch / purgeTombstones`；
  - 行为照 SQL 函数原样实现：上限、指纹去重与防复活、AI 不能修改用户自己的记忆、撤销、全部清除。
- `cloudflare/api/memory/storeSelection.ts`：按 `LEARNING_MEMORY_STORE` 选择存储；`readonly` 时写入抛出 503。
- 账号是否可用：原来由 RLS 的 `current_account_active` 兜底，改到 D1 以后要在 Worker 里检查。复用 `account-status` 现有的判断，不另写规则。
- 测试：
  - `test/support-d1.ts`：用 Node 内置的 `node:sqlite` 模拟 D1 的 `prepare / bind / all / first / run / batch`；
  - `test/memory-store-contract.test.ts`：同一套用例分别跑 PGlite（Supabase 版）和 D1 版，两边结果必须一致；
  - 每条 SQL 都要带 `user_id`，用静态检查守住。

### 第 2 批：调用方切换与脚本（只在本地做）

- `account-status` 的计数、`mcp/learningState` 的读取都改为通过存储层。
- 注销账号：`account-lifecycle.ts` 增加删除 D1 数据这一步。
- 封禁清理：定时任务（`jobs/scheduled.ts`）对被封账号也要清 D1。墓碑清理同样加进定时任务。
- `scripts/d1/copy-learning-memories.ts`、`verify-learning-memories.ts`、`reverse-learning-memories.ts`：分页、可重复执行（按 id upsert）、只打印统计、不打印内容。这几个脚本要在用户授权后才能对线上执行。
- 测试：注销和封禁时 D1 被清理；脚本在本地 PGlite 和 sqlite 之间往返复制后内容一致。

### 第 3 批：上线（需要授权，步骤见 §3）

- 部署记录、核对结果和切换时间写进本节的实施记录和 ROADMAP。

## 5. 第二段：学习领域整体迁移（2026-10-19 用户决定 C1）

### 5.0 决定与边界

- **背景**：第 1 批设计（分支 `codex/d1-records-design`，`docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md`）查明，`study_records` 和书本、资料识别、完整对话、MCP 写回 / 复习都在同一个 Postgres 事务里读写。只搬学习记录，就得引入一整套跨库协调（操作日志、账号写入门闩、恢复器），这是方案 B。
- 用户比较了三个方案后选 **C1**：A 是暂缓，B 是只搬学习记录并接受跨库协调，C2 是连计费、付款一起搬、完全不留跨库。C1 的做法是**把学习领域整体搬到 D1，计费、付款和账号留在 Supabase**。
- **搬到 D1**：
  - 学习记录：`study_records`、`study_backup_sync_state`；
  - 书本学习：`notebook_study_settings`、`notebook_study_conversation_placement`；
  - 完整对话目录：`study_conversations`、`study_conversation_receipts`、`study_conversation_search_metadata`；
  - 书本资料：`notebook_materials`、`notebook_material_assets`、`notebook_material_retention`、`notebook_material_account_sweeps`，以及识别的 `notebook_material_recognition_jobs`、`notebook_material_recognition_pages`；
  - MCP 学习写回和复习：`study_mcp_learning_writes`、`study_mcp_review_grants`。
  - 以上清单由主 agent 从 SQL 静态扫描得出，设计批要逐表核对，补上漏掉的、剔除不该搬的。
- **留在 Supabase**：
  - 登录（Auth）；
  - 计费与权益：`token_usage_ledger`、`usage_entitlements`、`entitlement_grants`、加油包等；
  - 付款与订单；
  - 封禁与账号状态（`account_restrictions`）；
  - MCP 登录令牌：`study_mcp_tokens`、`study_mcp_codes`、`study_mcp_refresh_tokens`，属于身份类数据；
  - 其他领域：批量找错、卡片生成、练习生成、社区、联机房间元数据、错题图片配额等。
- **跨库点只剩计费，做法是照搬现有模式**：资料识别在 Supabase 预扣额度时用幂等 key，然后在 D1 推进页面状态，最后在 Supabase 结算或退回。这和学习回合调 AI 的「预扣 → 调模型 → 结算」以及 receipt 恢复是同一套模式，**不再新建通用的跨库门闩协议**。
- 其余会碰到 Supabase 的地方都只是**只读检查**（账号状态、权益），或者**按顺序执行、可以重试的清理**（封禁、注销），这些不需要跨库事务。
- **计费、付款要不要以后也搬，等 C1 完成后用户再决定。**

### 第 1 批：按 C1 范围重写设计（做完停下，交用户确认）

- 在 `codex/d1-records-design` 的核对结果基础上重写设计文档：
  - 逐表确认搬迁范围；
  - 列出每个原有 SQL 函数在 D1 里由谁执行、怎样保证原子性（用 D1 batch 加条件写）；
  - 写清计费交界处的预扣、结算、退回和恢复，并引用现有 reserve / settle / receipt 代码。
- 沿用设计里已经确认的硬性要求：JSONB 的结构等价与 100KiB 大小语义、微秒时间精度、复习保护标记、冻结要覆盖所有写入入口、数据库层的旧 RPC 写入闸门、回滚前先排空、注销 / 封禁的删除栅栏。
- 给出批次划分。每个 PR 都写明文件、行为、验收标准和点名的测试。

### 第 2 批起：按第 1 批确认的划分执行

### 最后一批：上线（需要授权，步骤同 §3，冻结范围覆盖整个学习领域）

## 6. 每批的验证

- 跑和改动相关的测试：契约测试、`memory-*`、`learning-memory*`、`backup*`、`account-*`、`mcp-*`、`notebook-study*`；再跑 `npm run typecheck:cloudflare`、`typecheck:tests`、`git diff --check`。
- 不跑 `npm run verify`、全部测试、构建和浏览器；需要时先问用户。
- 必须守住的规则（AGENTS.md「不可回归」）：401 才刷新会话、403 保留业务原因；注销和封禁时一并删除；同一浏览器内按账号隔离。

## 7. 风险

- **D1 单库容量与性能**：上线前要拿 Supabase 的实际行数和体积估算一遍（只读查询，需要授权）。
- **复制期间冻结写入**：学习记忆冻结时 AI 少记几条，影响可以接受；学习记录冻结时同步会延后，要选人少的时段做。
- **第二段跨库**：书本和 MCP 原本靠单个 Postgres 事务保证一致，拆开后要加补偿逻辑。这是整个迁移里风险最高的部分，所以单独停下来让用户确认。

## 8. Supabase 完全退役路线（暂缓，2026-10-18 用户决定先不做）

1. **本计划**：学习记忆和学习记录迁到 D1。
2. 其余数据按领域逐个迁到 D1：笔记本与书本资料、社区、联机房间元数据、对话目录、批量找错题和卡片生成任务等。每个领域都按「冻结 → 复制 → 核对 → 切换 → 保留回滚」来做。
3. 最后迁付款、权益、计费和账号。账号先调研三种方案：自己实现、Better Auth + D1、第三方服务（例如 Clerk）。
   - 已知条件：Supabase 的密码哈希是 bcrypt，可以导出继续用，用户不用重设密码；登录会话无法迁移，所有人要重新登录一次；邮件模板要改到新的发信服务。
   - 规模参考：仓库里有 61 份 `supabase_*.sql`，代码引用的表和函数约 89 个。

## 9. 实施记录

（每批完成后在这里写：做了什么、测试数、与计划的差异。）

### 第一段第 1 批（学习记忆的 D1 存储层，2026-10-18，只在本地）

**做了什么**

- `d1/0001_learning_memories.sql`：SQLite 方言的表、CHECK、索引，可重复执行。比 Postgres 版多一条**部分唯一索引**（同一用户的有效指纹唯一），因为 D1 没有咨询锁，用数据库本身兜底并发重复。
- `cloudflare/api/memory/d1Store.ts`：`createD1MemoryStore(db)`，接口同 `MemoryStore`，另有 `purgeTombstones(olderThanDays = 30)`。所有 SQL 集中在导出的 `D1_MEMORY_SQL`，每条都带 `user_id`。
  - `add` 是一条条件 INSERT（无重复有效指纹、AI 不得记回墓碑、有效条数 < 上限）加一条回读，放在同一个 `db.batch` 里；没插入时再查一次原因（顺序同 SQL 函数：duplicate → forgotten → limit_reached）。
  - `update / remove / undo` 先读行再判断（not_found → forbidden → unchanged → duplicate → forgotten 等，顺序同 SQL 函数），写入语句本身再带一遍条件（状态、旧指纹、角色、重复），0 行生效就重读重判，最多 3 次，仍冲突抛 `MemoryStoreError`。唯一索引冲突映射成 `duplicate`。
  - `touch` 每 50 个 id 一批（D1 单条语句最多 100 个绑定参数）；`purgeTombstones` 先按用户分页取出需要清理的 user_id，再逐用户 UPDATE，所以没有任何一条 SQL 缺 `user_id`。
- `cloudflare/api/memory/storeSelection.ts`：`learningMemoryStoreMode(env)`（缺省、空值、无法识别的值都当 `supabase`）和 `selectMemoryStore(env, client, options)`。
  - `readonly`：读走 Supabase，写入抛 `MemoryStoreError`（记忆接口已把它映射成 503 `memory_unavailable`），`touch` 静默跳过；注入器在 readonly 下这一轮不带记忆工具。
  - `d1`：写入前先调 `assertAccountActive`（见下），`clearAll` 不拦。
- 接线：`handlers/learning-memory.ts` 和 `memory/injection.ts` 的默认 store 改为 `selectMemoryStore(env, client)`；变量缺省时返回的就是原来的 `createSupabaseMemoryStore`，行为不变。`CloudflareEnv` 增加 `STUDY_DB?`、`LEARNING_MEMORY_STORE?` 和 `D1DatabaseLike` 类型。**没有改 `wrangler.jsonc`**。

**测试（共 56 项通过，相关文件见下）**

- `test/support-d1.ts`：用 `node:sqlite` 模拟 D1（`prepare/bind/all/first/run`，`batch` 用事务包住，返回 `meta.changes`）。
- `test/memory-store-contract.test.ts`（11 项）：8 个场景同时跑 PGlite（真实 SQL 函数 + `createSupabaseMemoryStore`）和 D1，逐项比较去掉 id / 时间戳后的结果必须完全一致，场景覆盖增、改、删、三种撤销、上限（含降级超限与负上限）、去重、防复活、AI 改 / 删学生记忆被拒、全部清除、墓碑清理、`touch`（含超过一批参数）、跨用户隔离；另有一项对 D1 单独写死预期（防止两边一起错）、一项表约束测试、一项静态检查（`D1_MEMORY_SQL` 每条与实际执行过的每条 SQL 都含 `user_id`，源码里所有 `prepare` 都来自该表）。
- `test/memory-store-selection.test.ts`（5 项）：三种取值、无法识别的值、d1 缺绑定。

**与计划的差异和假设**

1. **账号是否可用**：现成判断是 `cloudflare/api/supabase.ts` 的 `assertAccountActive(client, userId)`（查 `account_restrictions.banned`）。核实结果：Worker 用 service_role，**原来 Supabase 路径的 RLS 本来就没有拦过 Worker**，真正的拦截点是各入口的 `requireVerifiedUser` / `requireAuthenticatedUser`，它们已经调用 `assertAccountActive`。所以 D1 路径沿用入口检查，另外在 d1 模式的 `add / update / remove / undo` 前再调一次作为兜底（多一次 Supabase 读，可在第 2 批评估是否去掉）。读取和 `clearAll` 不加。没有另写规则。
2. **`d1` 但没有 `STUDY_DB`**：我选择退回 **readonly**（记日志 `learning_memory_d1_unbound`），而不是退回 Supabase。理由：切换之后 Supabase 里是旧数据，退回去写会造成两边分叉、回滚时丢学生数据；readonly 只会让 AI 暂时少记几条、记忆页提示暂时无法保存。
3. **Postgres 与 SQLite 的差异**：
   - id 由 Worker 用 `crypto.randomUUID()` 生成（Postgres 用 `gen_random_uuid()`），列类型为 TEXT；`user_id` 没有外键（D1 不能引用 Supabase 的 `auth.users`），删号靠第 2 批显式删除。
   - 时间是 UTC ISO 字符串（毫秒精度、`Z` 结尾）；Postgres 返回 `+00:00` 形式或 Date，契约测试因此不比较时间戳。
   - `evidence` 在表里是 TEXT，store 读出时解析成数组，返回的行形状与 `to_jsonb(row)` 一致（含 `user_id / fingerprint / previous_*` 等全部列）。
   - 并发：Postgres 靠按用户串行的锁；D1 靠条件写 + 唯一索引 + 重读重试。D1 的真实并发竞争无法在本地的 `node:sqlite` 里复现，只验证了单连接下的语义；上线前建议在预览库上做一次并发写烟测（需要授权）。
   - 墓碑清理：Postgres 函数是全局一条 UPDATE，D1 版按用户逐个清理，结果条数相同。
4. **没做**（属于第 2 批）：`account-status` 计数、`mcp/learningState` 读取、注销和封禁时清 D1、定时任务里的墓碑清理、复制 / 核对 / 反向脚本。`learning-memory.ts` 的 `exportMemories`（`account-status.ts`）仍直接查 Supabase。

**第 2 批要注意**

- 第 2 批改调用方时要用同一个 `selectMemoryStore`，而不是各处直接 `from("learning_memories")`；`readonly` 下封禁清理也要决定是否清 D1。
- 复制脚本要按 id 原样写入（`id`、时间戳、`deleted_*`、`previous_*`、`fingerprint` 都要保留），时间戳在复制时规整成 `Z` 结尾的 ISO 字符串，否则墓碑清理的字符串比较会错。
- 复制时 Supabase 里若有「同用户重复的有效指纹」，唯一索引会拒绝；脚本要先报告这类行。

### 第一段第 2 批（调用方切换、注销 / 封禁清理、复制与核对脚本，2026-10-18，只在本地）

**做了什么**

- 存储层接口（`MemoryStore`）加两个读方法，Supabase 与 D1 两个实现都有，并进契约测试：
  - `listPage(userId, { subject?, offset, limit })`：MCP `list_memories` 用，按 id 排序，多取一条判断还有没有；
  - `exportPage(userId, offset, limit)`：封禁账号导出用，只含有效记录、按创建时间。
  - D1 版另有 `deleteUser(userId)`：硬删除该用户全部行（含墓碑），注销和封禁清理用。
- 调用方改动：
  - `handlers/account-status.ts` 的 `exportMemories` 改为 `selectMemoryStore(env, client).exportPage(...)`。
  - `mcp/learningState.ts` 的 `list_memories` 改为 `this.memories.listPage(...)`；构造函数多一个可选的第四个参数（缺省是 Supabase 版，所以原有测试和调用不变），`mcp/server.ts` 传入 `selectMemoryStore(env, client)`。
  - 三种模式：`supabase` 与 `readonly` 都读 Supabase 且查询和原来逐字相同，`d1` 只读 D1。
- 注销（`account-lifecycle.ts` 的 `deleteOwnedAccount`）：`env.STUDY_DB` 存在就删 D1 记忆，**不看当前模式**。放在所有 R2 / Storage 清理之后、`auth.admin.deleteUser` 之前。
- 封禁清理：
  - `purgeBannedMemoriesD1(client, db, userId, now)`：先重读 `account_restrictions`，按 `purge_banned_learning_data` 的条件（已封禁、`delete_after` 已到、未清理或清理后又被封）判断，到期才删 D1。
  - 两个触发点都在 Supabase 清理函数**之前**调用：用户登录时发现到期（`accountRestriction` 新增第 5 个可选参数 `studyDb`，`account-status` 在有绑定时才多传，保持原来的参数个数）；定时任务（`compat/account-retention-scheduled.ts` 新增可选回调 `purgeExtraData`，`jobs/scheduled.ts` 在有 `STUDY_DB` 时传入）。
- 墓碑清理：`runCloudflareMaintenance` 在有 `STUDY_DB` 时多一项 `learningMemoryTombstones`（`purgeTombstones()`），没有绑定时不出现。Supabase 那一项（`learning_memory_purge_tombstones`）原样保留。
- 脚本（`scripts/d1/`，全部 TS，无中文）：
  - `learningMemories.ts`：共用引擎。两端都是 `MemoryEndpoint`（`page` 按 id 分页、`upsert` 按 id 整行覆盖）；时间规整成 `Z` 结尾 ISO；重复有效指纹检测；复制；核对。
  - `adapters.ts`：`postgresEndpoint`（任何有 `query(sql, params)` 的对象，测试用 PGlite）、`supabaseClientEndpoint`（service_role 客户端）、`d1Endpoint`（任何 `D1DatabaseLike`，测试用 node:sqlite）、`createD1HttpDatabase`（Cloudflare REST API，`fetch` 可注入）。
  - `copy-learning-memories.ts`、`verify-learning-memories.ts`、`reverse-learning-memories.ts`：各自导出可注入的函数，命令行入口通过 `online.ts` 连线上；没有 `--confirm-online` 直接拒绝（有测试），文件头写明运行时机、命令和需要的授权。
  - 复制：先扫一遍同用户重复的有效指纹，有就**整体中止、一行都不写**（`--skip-duplicates` 才只复制每组最早的一条）；先写非有效行、再写有效行（避免两次复制之间指纹从旧行换到新行时撞唯一索引）；全部列原样保留。
  - 核对：先报告重复指纹，再比每用户条数、缺少 / 多出的行、每行 `content+status+fingerprint` 的 SHA-256，另比一份其余字段（来源、类型、学科、证据、`deleted_by`、`previous_*`、`deleted_at`、`created_at`，时间只比到秒）。两边都是墓碑、只有一边被 30 天清理清空的，只算提示项。输出只有统计和 8 位短 id，不含内容。有差异时退出码为 1。
  - 回滚：与复制同一个引擎，方向相反。

**测试**

- 相关测试共 139 项全部通过（`memory-store-contract` 12、`memory-store-selection`、`learning-memory*`、新增 `learning-memory-d1-lifecycle` 12、新增 `d1-memory-scripts` 7、`account-self-deletion`、`account-lifecycle`、`account-deletion-sql`、`account-runtime-boundary`、`scheduled-maintenance`、`mcp-learning-state`、`mcp-learning-write*`、`notebook-materials-integration`、`companion-memory`、`compat-adapters`），另跑了 `i18n-cjk-ratchet`（3 项通过）。`npm run typecheck:cloudflare`、`npm run typecheck:tests`、`git diff --check` 通过。没有跑 `npm run verify`、全部测试、构建和浏览器，没有任何 `wrangler` 命令和线上读写。
- 契约测试新增一个场景：`listPage` 与 `exportPage` 在 PGlite 和 D1 上结果一致。
- `learning-memory-d1-lifecycle`：三种模式注销都清 D1 且顺序在删 Auth 之前；D1 失败时 503 且不删 Auth、重试成功；封禁清理的六种情形（到期、未到期、已清理、清理后又被封、已解封、无记录）；登录触发和定时触发的先后与失败重试；墓碑清理有 / 没有绑定；导出和 MCP 在三种模式下各读各的库、D1 读失败不当成空结果。
- `d1-memory-scripts`：PGlite 与 sqlite 往返（墓碑、`previous_*`、证据、`last_used_at`、已清空内容的墓碑、同指纹跨用户）；源头改动后再次复制收敛；重复指纹报告与中止 / 跳过；核对能发现内容、状态、`previous_*`、缺行、多行、条数不同，输出里没有内容；回滚往返一致，回滚后 Supabase 的真实函数仍按墓碑拒绝 AI 记回。
- 脚本的类型检查：`tsconfig.tests.json` 会顺着测试的 import 检查到 `learningMemories.ts`、`adapters.ts` 和三个脚本；只有 `online.ts`（命令行才用）不在其中，单独跑了一次 `tsc --ignoreConfig`（同样的严格选项）通过。

**与计划的差异和假设**

1. 计划写「`account-status` 的计数」，实际 `account-status.ts` 里只有记忆**导出**（没有计数），所以加的是 `exportPage`，没有 `count`。
2. 导出时原来「表不存在就当没有记忆」的容错只保留给 `supabase` 默认模式；`readonly` 与 `d1` 读失败会返回错误，不把读不到当成「没有记忆」。
3. 注销时 D1 失败的处理：照这个流程里其他清理步骤，`reject(503, "deletion_incomplete", accountServerCopy.deleteIncomplete)`，此时 Auth 还没删，用户可以重试。假设 `begin_account_deletion` 可重复调用（流程里其他步骤失败也是这样重试的）。
4. 封禁清理里 D1 先、Supabase 后：D1 失败则这个账号本轮跳过，不盖 `purged_at`，下一轮重试；反过来先清 Supabase 会盖章，D1 就永远不会再被清。代价是封禁被撤销的极小窗口：因此 D1 删除前重读限制记录。
5. 第 1 批留下的「d1 模式下每次写入多一次 `assertAccountActive`（多一次 Supabase 读）」**没有去掉**：切换后仍是兜底，是否去掉留给上线后评估。
6. Supabase REST 返回的时间有微秒精度，规整成毫秒，所以复制后 `created_at` 可能比原值少最后三位。核对对时间只比到秒。
7. D1 HTTP 适配器的 `batch` 是逐条执行（REST 接口没有带参数的事务），不是原子的；复制只发幂等的 upsert，中途失败重跑即可。Supabase 与 Postgres 端也是逐行 upsert。
8. 没有 `--dry-run`：核对脚本本身就是只读的，复制前先跑一次核对即可看到重复指纹和差异。

**风险**

- D1 `readonly` 阶段如果定时任务清掉了 D1 副本里满 30 天的墓碑，而 Supabase 那份还没清，核对会把它记为「提示项」而不是失败。
- 回滚时若某用户已在 Supabase Auth 中被删除，外键会让写回失败，脚本会停下（只报短 id）。
- 并发写入的真实表现仍只能在预览库上冒烟测试（第 1 批已提出）。

**第 3 批上线步骤草稿（每一步都要用户单独授权）**

1. 新建 D1：`npx wrangler d1 create studywam-candidate-study`；建表：`npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0001_learning_memories.sql`（可重复执行）。
2. 改 `wrangler.jsonc`：加 `d1_databases` 绑定 `STUDY_DB`（数据库名与 id 来自上一步）。变量 `LEARNING_MEMORY_STORE` 保持未设置。通过 PR 合并 `main` 部署（部署即推送 `main`，由用户合并）；核对：记忆页、AI 记忆、MCP、封禁导出行为不变；定时任务日志里出现 `learningMemoryTombstones`（此时 D1 是空的，是无害的）。
3. 只读查询估算体积（授权后）：Supabase 里 `learning_memories` 的行数、总字节、最大单用户行数；D1 的容量上限数字实施前再对照 Cloudflare 文档。
4. 预览库并发写烟测（可选，需要授权）。
5. 把 `LEARNING_MEMORY_STORE` 改成 `readonly`（Worker 变量），核对记忆页提示「暂时无法保存」、AI 这轮不带记忆工具。
6. 创建仅限这个数据库的 Cloudflare API token（D1 编辑），准备 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`CF_ACCOUNT_ID`、`CF_D1_DATABASE_ID`、`CF_API_TOKEN`，依次运行：
   - `node --experimental-strip-types scripts/d1/verify-learning-memories.ts --confirm-online`（此时 D1 为空，只看重复指纹报告；有重复要先由用户决定怎么处理）；
   - `node --experimental-strip-types scripts/d1/copy-learning-memories.ts --confirm-online`；
   - 再运行核对脚本，要求 `RESULT: identical`（退出码 0）。
7. `LEARNING_MEMORY_STORE` 改成 `d1`；核对：新增 / 修改 / 删除 / 撤销 / 清除、MCP `list_memories`、封禁导出；`wrangler tail` 里没有 `learning_memory_d1_unbound`。
8. 回滚：改回 `readonly` → `reverse-learning-memories.ts --confirm-online` → 核对脚本 → 改回 `supabase`。
9. 用完删除 API token；Supabase 旧表保留 30 天后另行授权删除；部署记录（提交号、Worker 版本号、时间）写进本节和 ROADMAP。

### 第一段第 3 批（学习记忆上线到 D1，2026-10-19，用户一次性授权 T2）

时间都是台北时间（UTC+8）。

| 步骤 | 时间 | 结果 |
| --- | --- | --- |
| 1. 建库建表 | 18:40 | D1 `studywam-candidate-study`，database_id `YOUR_D1_DATABASE_ID`（区域 ENAM）。执行 `d1/0001_learning_memories.sql` 成功：表 `learning_memories`，4 个索引（`user_status`、`user_fingerprint`、`user_active_fingerprint` 唯一、`tombstones`） |
| 2. 绑定 PR | 18:41 合并 | PR #126（合并提交 `4bdc5fff`），只加 `d1_databases` 的 `STUDY_DB`，不设 `LEARNING_MEMORY_STORE`。`memory-store-selection` + `scheduled-maintenance` 7/7、`typecheck:cloudflare`、`git diff --check` 通过。18:55 这次构建失败：46 项 teaching-reply 测试失败，是 #124/#125 带进来的，与本 PR 无关。用户 #127 修复后，19:29 构建成功（`0a26f1d3`，包含 `4bdc5fff`），线上版本 `237aa1ac-cb4b-493a-b613-781ba7897a1d`，绑定比原来只多 `STUDY_DB` |
| 3. 体积 | 18:42 | Supabase `learning_memories`：11 条（9 条有效、2 条墓碑），2 个用户，单个用户最多 8 条，行文本约 4.4 KB，整表 112 KiB，没有重复的有效指纹。远低于 D1 单库上限 |
| 4. readonly | 19:36:22 | 版本 `58c49729-e05f-431e-9ad7-f86abdeea632`（通过 Cloudflare API 改 settings，其余绑定全部 inherit；前后对比只多 `LEARNING_MEMORY_STORE=readonly`）。浏览器里新增返回 503（19:37:47，提示「学习记忆暂时不可用」），读取正常 |
| 5. 复制核对 | 19:38:40–19:38:48 | 第一次 verify：Supabase 11 条 / D1 0 条，没有重复指纹。copy：读 11 条、写 11 条（2 条墓碑先写），跳过 0 条。第二次 verify：两边都 11 条，各项差异都是 0，**`RESULT: identical`** |
| 6. 切到 d1 | 19:38:59 | 版本 `5f5b2886-2352-424b-b43d-0e1838381f8c`（前后对比只把变量从 `readonly` 改成 `d1`）。测试账号：19:39 增、19:40 改、19:40 删、读取都正常；撤销用接口测：19:47 undo update 恢复了内容，19:48 undo add 把记录删掉了。写入都落到 D1，Supabase 冻结后 0 条改动 |

- **冻结时长**：readonly 从 19:36:22 到 19:38:59，约 2 分 37 秒。
- **tail**（19:36:20–19:49:16）：没有出现 `learning_memory_d1_unbound`，`/api/memory` 没有 5xx（切换后 21 次请求）。另外 `/api/conversations` 在 19:40:58、19:42:33、19:44:26、19:46:33、19:48:41 各有一次 500，大约每 2 分钟一次，日志为空。这个接口不经过记忆存储层，和本次切换无关，待另查。
- **撤销没有界面入口**：前端只在 AI 改了记忆后显示「记忆已更新」，记忆页只有添加和全部清除。`undo` 只能通过 `POST /api/memory` 调用；`forget` 只恢复 AI 删的记忆。
- **变量持久性**：Workers Builds 部署命令带 `--keep-vars`，`LEARNING_MEMORY_STORE` 不在 `wrangler.jsonc` 里，所以后续自动部署会保留 `d1`。
- **回滚**：变量改成 `readonly` → `reverse-learning-memories.ts --confirm-online` → `verify-learning-memories.ts --confirm-online`（要求 identical） → 变量改回 `supabase`。Supabase 旧表保留 30 天，删表另行授权。
- 待办：删掉本次用的 Cloudflare API token（§9 草稿第 9 步）；查 `/api/conversations` 的 500。

### 第二段 2a（云备份记录的 D1 存储层，2026-10-19，只在本地，主 agent 亲自实现）

按 `docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md`（用户 2026-10-19 确认）§5 的 2a 行实施。默认 `supabase` 模式行为不变；不碰 `LEARNING_MEMORY_STORE`、`wrangler.jsonc`、线上 D1 和生产变量。

- **存储接口**：新增 `cloudflare/api/backup/types.ts` 的 `BackupStore`（读记录、CAS、同步时间、历史修剪、分页拉取、状态）。`store.ts` 的同步规则（合并、重试、失败原因）一行没改，只把原来直接调 Supabase 的部分收进 `createSupabaseBackupStore`。`pushRecords` 等函数的第一个参数既可以是 Supabase 客户端（旧调用方和测试照旧），也可以是选好的存储。
- **D1 实现** `cloudflare/api/backup/d1Store.ts` 和建表脚本 `d1/0002_study_records.sql`：
  - 每条 SQL 都带 `user_id`，契约测试静态检查。
  - **CAS 用内部 `revision` 列**：每次写入加 1，条件更新只比较 id + revision，一条语句就是原子的。和 Postgres 的整行快照比较等价，而且以后 MCP、书本等写入方也会改 revision，不需要比较 JSON 文本。
  - 5,000 条上限：插入语句本身带 `count < 5000` 条件，另有触发器兜底（已存在的 local_id 放行，与 Postgres 一致）。身份列不可变也由触发器保证。
  - 100 KiB 上限按 Postgres 的 `octet_length(payload::text)` 计算：`d1Encoding.ts` 照 jsonb 的打印格式（键按字节长度再按字节排序、`", "` 和 `": "` 分隔、数字不用科学计数法）算字节数，和 PGlite 逐字节对照。payload 按 jsonb 键序存成紧凑 JSON，读回来的键序和 Postgres 一样，方便 2e 的复制核对按哈希比较。
  - 时间统一存成定宽 UTC 微秒字符串 `YYYY-MM-DDTHH:MM:SS.ffffffZ`：同一时刻不同时区写法得到同一字符串，微秒差异保留，字符串顺序就是时间顺序。小数超过 6 位时照 Postgres 用 rint（四舍六入五成双）取整。
  - 历史修剪：保留最新 30 条，墓碑时间取 `max(修剪时间, 记录时间截到毫秒 + 1 ms)`，与 SQL 函数一致；每行按 revision 条件更新，修剪期间被改过的行跳过。
  - Postgres 存不了的值（NUL 字符、孤立代理项、超出 0001–9999 年的时间）照样拒绝，返回 503，客户端保留待同步项。
- **模式选择** `cloudflare/api/backup/storeSelection.ts`，变量 `STUDY_RECORDS_STORE`：
  - 未设置或 `supabase`：现状。
  - `readonly`：读 Supabase；推送直接 503（`cloud_backup_readonly`），拉取和状态照常，但不写同步时间、不修剪历史。
  - `d1`：读写 `STUDY_DB`，每次推送先检查一次账号是否被封（`assertAccountActive`），不是每条记录查一次。
  - 取值不认识，或 `d1` 但没绑定 `STUDY_DB`：一律 503，不退回 Supabase（设计 §4 第三项；和学习记忆的做法不同，是有意的）。
  - `handlers/cloud-backup.ts` 改为经 `selectBackupStore` 取存储。书本删除后的清理（书本设置、资料）仍走 Supabase，属于 2b/2c。

**与设计的差异**
1. 设计写的是 `d1/0002_study_domain.sql` 一次建好 15 张表。本批只建云备份的两张表，文件名改为 `0002_study_records.sql`。其余 13 张表在 2b–2d 各自的建表脚本里建，和用它们的代码、测试一起交付，免得先建出没人测过的表。
2. CAS 用 revision，而不是在 D1 里比较整行快照，理由见上。

**测试**
- 新增 `test/study-domain-store-contract.test.ts`，12 项：同一组场景分别跑 PGlite（Supabase 版 SQL + 适配器）和 D1，经 `pushRecords`、`pullRecords`、`backupStatus`、`pruneCloudHistoryRecords` 比较结果。覆盖：插入、更新、旧编辑跳过、墓碑、账号隔离、游标和偏移分页、过期快照不生效、100 KiB 边界（102400 通过、102401 失败，而紧凑 JSON 都没超）、5,000 条上限（含满额时更新已有记录）、历史保留 30 条和未来时钟、状态统计、SQL 都带 user_id、时间与 PG 逐个对照（含时区、微秒、取整、跨秒进位、非法日期）、jsonb 文本与 PG 逐字节对照、触发器兜底、封禁检查、没有 revision 的快照不覆盖、删号清理。
- 新增 `test/study-domain-selection.test.ts`，6 项：模式解析、未知取值或未绑定返回 503 且不碰 Supabase、readonly 不写、supabase 模式调用不变、d1 模式只写 D1、经 handler 的端到端读写。
- 回归：`cloud-backup.test.js` 11、`cloud-backup-cas-sql` 23、`notebook-backup` 9、`cloud-sync-reliability` 25、`mcp-widget-sync` 2、`notebook-study-contract` 11、`combined-service-database` 2、`notebook-materials-integration` 21、`notebook-server-sync` 8、`product-mode.test.js` 7、`i18n-cjk-ratchet` 3，全部通过。
- `npm run typecheck:cloudflare`、`npm run typecheck:tests`、`git diff --check` 通过。没有跑 `npm run verify`、全部测试、构建和浏览器。

**风险与下一步**
- 在 2b–2e 完成之前，**不能把 `STUDY_RECORDS_STORE` 设成 `d1`**：书本设置、MCP、账号状态等仍从 Supabase 的 `study_records` 读。
- D1 返回给客户端的行时间写法从 `…+00:00` 变成 `…ffffffZ`。服务端的 `mergeNotebookAwarePush`、`isLater` 用 `Date.parse` 比较。`src/` 里按字符串相等比较的时间（如 `notebookMaterialDeletion.ts`）都是 payload 里的字段，D1 原样保存，不受影响（按 grep 核对，未在真机验证）。
- 下一批：2b（会话 / 书本 / MCP 的同库契约）。

### 第二段 2b-1（书本学习设置与书本归属检查，2026-10-19，只在本地，主 agent 亲自实现）

设计里的 2b 一个 PR 要改书本设置、会话和 MCP 三块，审阅起来太大，所以拆成三个按顺序的 PR：2b-1 书本设置（本批）、2b-2 会话（含 placement、回执、搜索元数据）、2b-3 MCP 写回与复习。每个都建在前一个的分支上。

- `cloudflare/api/studyDomain/notebooks.ts`：`NotebookStudyStore` 接口（书本行、读设置、写设置、清理设置），有 Supabase 和 D1 两个实现。`selectNotebookStudyStore` 和云备份共用 `STUDY_RECORDS_STORE`：书本行和它的设置一起搬，各模式的语义同 2a，readonly 拒绝写入。
- D1 实现：
  - 写设置是一条 `INSERT … SELECT … WHERE EXISTS(有效书本) ON CONFLICT … WHERE 更新时间更晚`，检查和写入不会和墓碑写入交错，相当于 Postgres 的行锁。
  - 没写入时再查一次书本：书本仍有效就是「旧写入」，返回成功（与 `put_notebook_study_settings` 一致）；书本无效就是 `notebook_not_found`。
  - 清理只删「此刻是墓碑」的书本的设置，恢复后的书本和它的新设置不受迟到的清理影响。
- `d1/0003_notebook_study_settings.sql`：书本 id 规则用 GLOB 和长度表达（SQLite 没有正则），brief 最多 500 字。书本学习会话的 placement 表随 2b-2 建。
- 调用方：
  - `notebookStudy/settings.ts` 的 `requireOwnedNotebook`、`readNotebookStudySettings`、`deleteNotebookStudySettings` 改为接受 Supabase 客户端或存储。
  - 设置接口、做题时载入书本上下文（`context.ts`）、云备份删书后的清理，都改为经 `selectNotebookStudyStore` 取存储。
  - 资料和识别（`materials.ts`、`recognition*.ts`）里的 `requireOwnedNotebook` 仍传 Supabase 客户端，在 2c、2d 换。

**测试**
- 新增 `test/study-domain-notebooks.test.ts`，6 项：
  - 三组 PGlite / D1 对照：后写者胜（含同一时间、旧写入、跨账号）；墓碑拒写、清理、恢复后迟到清理不删；归属检查。
  - SQL 都带 user_id；建表约束（id 规则、500 字）；readonly、未知模式、未绑定。
- PGlite 的 supabase-js 适配器移到 `test/support-study-domain.ts`，两份契约测试共用；数组参数改为传 Postgres 数组。
- 回归：`study-domain-store-contract` 12、`study-domain-selection` 6、`notebook-materials-integration` 21、`notebook-study-billing` 16、`notebook-study-contract` 11、`notebook-study-injection` 5、`study-turn-matrix` 33、`cloud-backup.test.js` 11，全部通过。
- `typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没有跑完整 verify。

**风险**：D1 返回的设置 `updatedAt` 写法是 `…ffffffZ`；前端只检查它是字符串，写入时自己生成时间。

### 第二段 2b-2（完整对话目录：指针、回执、书本 placement、搜索元数据，2026-10-19，只在本地，主 agent 亲自实现）

先合 2b-1。默认 `supabase` 模式行为不变。

- `cloudflare/api/studyDomain/conversations.ts`：`ConversationStore`（列表、读取、placement、搜索元数据、提交）。
  - Supabase 实现照旧调用三个 SQL 函数（`commit_study_conversation` 和它的书本、搜索元数据两个包装）。
  - D1 实现把同样的步骤放进**一个 batch**：正文指针 CAS、操作回执、placement、搜索元数据同成同败。
- **batch 内的条件中止**（设计 §2 的要求）：新增视图 `study_batch_abort` 和一个 INSTEAD OF 触发器。
  - 写法是 `INSERT INTO study_batch_abort SELECT '<原因>' WHERE <条件不成立>`。条件不成立时触发器按原因 `RAISE(ABORT)`，整个 batch 回滚。
  - 已在 node:sqlite 上验证：`changes()` 取的是紧前那条 UPDATE 的影响行数，中止会撤销前面的写入。
  - 原因清单只放在一个触发器里，用 CASE 区分。实测 SQLite 同一事件的多个触发器后建的先跑，顺序靠不住，所以不拆成多个。以后新增原因时，迁移里 DROP 再重建这个触发器。
- 和 SQL 函数逐项对应：
  - 参数校验，以及回执重放和 `operation_reused`。
  - `expected_revision` 不符返回 `conversation_conflict` 和当前版本。
  - placement 的「换书时重置模式」「没书却有模式时报错」，换到的书必须有效（同一 batch 内检查 `study_records`）。
  - 搜索元数据：沿用 Postgres 的全部校验、按消息哈希合并和大小上限；没有元数据的提交不建空 sidecar，已有 sidecar 时按当前消息版本过滤后重写。
  - 函数里报错的情况在 D1 里同样返回 503（`feature_storage_unavailable`），和 `checked()` 处理 RPC 错误的结果一致。
- placement 和搜索元数据只会被同一会话的提交修改，而这些提交都由指针 CAS 串行化：读取之后如果有别的提交先落地，本次 batch 的 CAS 会失败并重读。所以这两张表不再另加版本条件。
- `d1/0004_study_conversations.sql`：四张表，加上中止视图和触发器。
- 调用方：`handlers/conversations.ts` 的列表、读取、提交，以及队友文档的三个动作，都改为经 `selectConversationStore`。placement 换书时的归属检查经 `selectNotebookStudyStore`。

**与 Postgres 的差异**
- 更新时间用 Worker 时钟，只有毫秒精度（`clock_timestamp()` 是微秒）。同一毫秒内的两次提交在列表里按 id 排序。
- 搜索元数据条目按 messageId 的码位顺序排列，Postgres 按库的排序规则（collation）。messageId 是小写和数字时两者一样。
- 队友文档的筛选用 `substr(id,1,3) = 'tm:'`，因为 SQLite 的 LIKE 对 ASCII 不区分大小写。

**测试**
- 新增 `test/study-domain-conversations.test.ts`，9 项：
  - 四组 PGlite / D1 对照：CAS、回执重放、复用操作 id、冲突、非法提交、跨账号；列表排序、队友筛选、分页；placement 全部分支（含删书后历史链接保留）；搜索元数据合并、过滤、六种非法输入、与 placement 同时提交。
  - 并发同版本只有一个成功；中止时指针、回执、placement 都不留；未知中止原因也会中止；SQL 都带 user_id；readonly 与未知模式。
  - 经 handler 在 d1 模式下两台设备同步、恢复、续写、过期设备被拒，Supabase 一次都不碰。
- 2b-1 的书本测试原来的夹具缺字段，书本没写进去，场景是空跑的。已补齐字段，并断言夹具全部写入（单独一个提交，在 2b-1 分支上）。
- PGlite 适配器补了 `like`、`not like` 和多个 `order`。
- 回归：conversation-cloud 15、combined-p4-search 11、combined-p4-search-sql 12、combined-service-database 2、chatgpt-integration 4、chatgpt-worker 1、conversation-sync-runtime 1、notebook-study-contract 11、teammates-cloud 5、teammates-cloud-server 3、teammates-cloud-sync 5，以及 study-domain 其余三份，全部通过。
- `typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没有跑完整 verify。

**风险**
- `changes()` 和 INSTEAD OF 触发器在真实 D1 上的行为只在本地 node:sqlite（SQLite 3.50.4）验证过。上线前（2e 的预检）要在线上 D1 的临时表上跑一遍。
- 账号注销和封禁时清理这四张表的 `deleteUser` 已写好，在 2e 接入。

### 第二段 2b-3（MCP 读写与复习卡，2026-10-19，只在本地，主 agent 亲自实现）

先合 2b-2。默认 `supabase` 模式行为不变。

- `cloudflare/api/studyDomain/mcp.ts`：`McpLearningStore`，提供读页、读卡、写回、复习准备、复习评分。
  - Supabase 实现保留原来的查询和三个 RPC（含超时）。
  - D1 实现照 SQL 函数逐步实现，记录写入和回执放在同一个 batch，失败时用 2b-2 的中止视图回滚。
- 写回（`write_mcp_learning_state`）：
  - 允许的字段、`operation_id` 回执重放、`operation_reused`。
  - 书本、分节检查：书本按读到的 revision 在 batch 内复核，相当于 Postgres 的 `FOR SHARE`。
  - 新记录的确定性 id，以及服务端写的初始复习字段（按时区算日期）。
  - 卡点：按 `expectedUpdatedAt` 比较版本，「已清除」不能复活，时间至少 +1 ms。
  - 5,000 条上限和 100 KiB 上限被触发时，和 Postgres 一样是存储错误（503），不是业务原因。
- 复习卡（`prepare_mcp_review` / `grade_mcp_review`）：
  - 绑定字段一致性检查；没用过的授权可以轮换 token，评过分的只回放。
  - 评分时先核对整份授权，再回放旧回执；5 分钟过期。
  - 评分补丁校验：恰好六个字段、整数范围、`reviewCount + 1`、真实日期、mastered 规则。时间至少 +2 ms。
- 账号检查：原来在 Postgres 里查 `auth.users` 和 `account_restrictions`，账号留在 Supabase，所以 D1 模式下由 Worker 只读查询 Supabase（`supabaseAccountUsable`：`auth.admin.getUserById` + 封禁 / 删除中标记）。
- **评分保护**：`d1/0005_study_mcp.sql` 建了等价触发器。被复习卡评过分的卡片，浏览器同步用更旧版本（或时间相同但内容不同的版本）覆盖时会被静默跳过（`RAISE(IGNORE)`），云备份 CAS 看到 0 行，按冲突重读。设计 §4 要求保护标记与评分同事务、迁移时复制旧的成功评分，这里由同一 batch 写回执，复制在 2e 做。
- 读页：Supabase 的 `payload->>key` 在 D1 用 `json_type` + `json_extract` 还原成同样的文本语义（数字、布尔都转成文本，JSON null 是 NULL），`stuckPoint` 还原成对象。
- 调用方：`mcp/learningState.ts`、`learningWrites.ts`、`widgets.ts` 改为经存储读写，构造函数多一个可选参数，默认还是 Supabase。`mcp/server.ts` 用 `selectMcpLearningStore(env, client)` 选一次，三个服务共用。

**与 Postgres 的差异**
- D1 模式的复习卡多两次 Supabase 只读查询（用户是否存在、是否封禁 / 删除中）。
- 读页排序按 SQLite 的二进制顺序。id 是字母、数字、短横线时，和 Postgres 的排序规则一致。

**测试**
- 新增 `test/study-domain-mcp.test.ts`，7 项：
  - 三组 PGlite / D1 对照，含绝对断言，避免空跑：写回 13 种情况和卡点 5 种情况；复习 14 步（准备、轮换、复用、四种非法补丁、评分、回放、跨账号）、评分保护、封禁；读页（thin、筛选、分页）和 `LearningStateService` 的 7 个工具输出。
  - 只在 D1 上测的：授权过期、卡片删除后用原授权回放、守卫失败不留回执、SQL 都带 user_id、readonly 和未知模式。
- PGlite 适配器补了 PostgREST 列语法（`alias:payload->>key`）和 `abortSignal`，`postgresStudyDb` 可以先跑一段前置 SQL。
- 回归：mcp-learning-state 6、mcp-learning-writes 19、mcp-learning-write-gate 3、mcp-review-sql 11、mcp-widgets 10、mcp-widget-sync 2、mcp-plugin-skills 5、chatgpt 5、combined-service-database 2、learning-memory-d1-lifecycle 12、conversation-cloud 15，以及 study-domain 其余四份，全部通过。
- `typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没有跑完整 verify。

**剩下的（2c–2e）**：书本资料与 R2 生命周期（2c）、识别计费跨库桥（2d）、冻结、复制、清理、回滚工具（2e）。账号状态的记录计数（`handlers/account-status.ts`）和各存储的 `deleteUser` 也在 2e 接入。

### 第二段 2c（书本资料与 R2 生命周期，2026-10-20，本地完成）

- 基于 `codex/d1-2c-materials-wip` 完成 `d1/0006_notebook_materials.sql`、`studyDomain/materials.ts` 的 23 个同名 RPC 契约，以及资料上传、生命周期、定时维护和云备份调用点的 D1 存储选择。资料对象仍在私有 R2；账号、权益和 Auth 判定仍由 Supabase 提供。未执行线上迁移、切换开关或部署。
- 修正迟到账号清扫：原 D1 先取 `5 × limit` 个 marker 再查 Auth，大量仍存在的账号会永久挡住后面的已删除账号。现在按 `(not_before, user_id)` 稳定游标翻页，逐页核对 Auth，直到收齐 `limit` 个候选或读完；最终删除再次检查 Auth。保留相同时间戳跨页与活账号不可删的回归。
- 新增 `test/study-materials-d1.test.ts`，真实加载 Postgres 的 `supabase_notebook_materials.sql` 和 SQLite 的 `0002`–`0006`，逐场景比较 RPC 返回值与持久材料、对象、留存、清扫状态，并断言固定业务预期。覆盖准备/重复/书本隔离/20 份、路径与单件/2 GiB 配额、预约/完成/CAS/回滚/24 小时清理、普通/封禁/失权/书本墓碑/遗弃删除、移动的重复与合并额度及分节清空、失权 90 天首次计时与恢复、Auth 删除后清扫，以及外键拒绝孤儿对象。D1 额外注入预约前版本号变化，确认重试且没有部分对象记录。`test/support-d1.ts` 统一启用外键。
- `notebook-materials-lifecycle-review` 旧源码断言从 `client.rpc` 改为实际的 `store.rpc`，仍检查先 claim 后删 R2、`p_before: null` 和结果严格 `=== true`；没有删除业务断言。
- 首轮资料新测试 2/9：七项差异是 SQLite 布尔值 `0/1`、Postgres `void` 空串的夹具归一化；修后 9/9。补固定预期时一次测试索引写错，定向修后 12/12；再补 CAS 后 13/13。`typecheck:tests` 首轮因故障注入传入只有 `store` 的夹具被强转为完整 `Backend` 而失败，收窄 helper 参数到 `Pick<Backend, "store">` 后通过。
- 指定 22 个测试文件首轮 349/349；新增 CAS 项定向 13/13，唯一用例 350。`typecheck:cloudflare`、`typecheck:tests` 和 `git diff --check` 通过，日志在 `/tmp/studywam-c3-*.log`；未跑完整 verify、全量测试、构建或浏览器。

**后续（2d–2e）**：资料识别的跨库计费桥留 2d；账号注销/封禁时调用各 D1 存储的 `deleteUser`、账号状态计数、冻结复制与切换/回滚工具留 2e。上线所需 D1 迁移和开关仍逐项等待用户授权。

### 第二段 2d、2e（C4，2026-10-20，本地实现；线上未执行）

- 2d：`d1/0007_notebook_material_recognition.sql` 保存估价、同意、图片来源、租约、调用世代、模型回执与结算投影；`studyDomain/recognition.ts` 接回既有识别入口和引擎。Supabase 的 `supabase_notebook_material_recognition_billing_bridge.sql`（须在既有 `supabase_account_deletion.sql` 与 provider-token ledger 之后执行）只注册不可变 scan 账单回执并调用原 ledger 的预扣、开始、记录、结算、释放函数；新预扣与 `begin_account_deletion` 共用 Auth 身份行的锁顺序，服务角色没有 receipt 表写权限。`scan:<page>:<call_generation>` 在租约变化时保持不变。S 是费用权威，D1 先持久完整模型结果，再向 S 记录、结算，再更新 D1；未知开始/结果不自动重调。readonly 的普通读继续用 S；内部队列收尾凭 `study_domain_runtime.active_source` 选 S 或 D1，切换该持久标记是单独授权的线上步骤。
- 2e：`d1/0008` 账号 fence；先执行主线 `0011_conversation_text_index_folded.sql`，再以 `0012_history_account_fence.sql` 保护历史迟到写，`0013_learning_memory_account_fence.sql` 保护记忆迟到写。删号永久 fence，封禁 fence 带 `banned_at` 版本，解封可撤销。注销先冻结身份和 D1 写入，未决扫描费用对账或保持 503，删 R2/学习元数据后才删 Auth。房间旧 cast 的已删成员索引写入被 IGNORE，同一批其他成员仍可写。`supabase_study_domain_write_gate.sql` 默认 open，冻结后数据库触发器挡住旧 RPC/直写；已接受的扫描付费发布与预扣释放限行放行；续费触发器在 frozen 时跳过旧 retention 写入。
- `scripts/d1/{copy,verify,reverse}-study-domain.ts` 固定 15 表，使用 `STUDY_PG_URL` 的独立 postgres owner 连接读取原 JSONB `::text` 和微秒时间；D1 HTTP 分页及幂等 upsert，反向先按主键清旧 S 多余行，再复制，防同业务键新主键碰撞与墓碑/授权复活。JSONB 比较保留数字词法，忽略无意义空白；对象键顺序或等价数字词法不同会保守报差异，绝不因 JS 浮点舍入误报相同。D1 独有 `study_records.payload_bytes` 从原 JSONB 文本 UTF-8 计算，`study_records` 与 `notebook_materials` 的 D1 revision 是投影字段，反向不伪造 PG 列。迁移 HTTP `batch()` 是逐条提交，只用于可重放 upsert；识别业务 CAS 必须经 Worker 原生 D1 binding batch。
- 三个在线 CLI 默认拒绝连接；每次分别取得授权后才可传 `--confirm-online --confirm-{copy|verify|reverse} --queues-drained --confirm-learning-writes-frozen`。操作员须先独立授权并确认 Worker 已 readonly、全部学习写/PUT/cleanup 排空、S gate frozen；脚本检查两端识别 unknown/在途、scan ledger（含旧未注册 key）、pending asset/material、D1 `active_source`，未知非零退出。队列在途和 Worker 实际配置无法仅从数据库完整观察，两个确认旗标是人工核对声明。复制成功的逐表数量和差异 0 仍不是切换授权；改变 `active_source`、Worker 变量、执行 DDL、复制/反向每步另问。需要在线容量/参数上限和 R2 状态核对后才能决定切换；本批没有执行任何线上脚本、DDL、开关或模型调用。
- `scripts/d1/study-domain-preflight.ts` 只在另获本次预检授权、环境密钥可用时，以单次 REST `/query` 多语句在 `codex_c4_probe_*` 临时对象检查零行 CAS、触发器 ABORT 的整体回滚，并逐个尝试清理。它验证 REST 多语句事务，不代表 Worker 原生 `db.batch()` 并发语义。本地 SQLite 测了原子/非原子适配器和清理失败；线上尚未执行。
- 本地限定测试按文件去重 303/303：2d 原识别 SQL/引擎/集成/API、原 token billing、跨库失败注入及真实 PG scan bridge 共 180；2e 新迁移/门禁/生命周期/预检与账号、定时、记忆、MCP、资料删除、历史/房间直接受影响回归共 123。首轮 API、部分新用例和夹具类型失败已修复，原始失败与复跑的 `EXIT_CODE` 均留 `/tmp/studywam-c4-*.log`；`typecheck:cloudflare`、`typecheck:tests`、diff 检查通过。未运行完整 verify、全量测试、构建或浏览器。用户已对上述 REST 临时对象预检给出「密钥配好后执行」的单次授权；本地缺 CF 凭证，所以该线上命令仍未执行，其他线上步骤仍逐项另获授权。

### 第二段上线准备：只走 HTTPS 的复制通道与 0014（2026-10-20，只在临时库演练；线上未执行）

**为什么做**：10:56 的第一次切库卡在复制这一步。复制脚本要用 Postgres TCP（5432/6543）直连，box 只放行 HTTPS，Albert 的 Mac 上 Shadowrocket 又会掐断数据库连接，最后 11:11 解冻回滚。

**做了什么**
- `scripts/d1/studyDomainRest.ts`：新增一个 Supabase 读取端，走 PostgREST（`/rest/v1`，service_role），复制和核对都加 `--source=rest` 就能用。
  - 每列都按 `列::text` 取，拿到的是 Postgres 自己的文本输出。再换成 pg 通道原来的形状：时间 → `to_char(... 'UTC' ... .US"Z")`，`integer[]` → `array_to_json`，然后过同一个 `fromPg`。
  - 排序：整表分页读进内存（`Content-Range` 锁定行数，读的过程中行数变了就报错），再按 UTF-8 字节排序，和 `::text COLLATE "C"` 一致。这个读取端只读，put/remove 会直接报错。
  - 预检 `assertStudyCutoverReadyRest` 和 pg 版条件相同：闸门 frozen、四类在途任务为 0、扫描回执都已登记，再加上共用的 D1 半边（`assertD1CutoverReady` 是从原函数拆出来的）。`session_user='postgres'` 在 HTTPS 下查不到，换成「密钥必须是 service_role」，service_role 有 BYPASSRLS。
  - `--rehearsal`：只能对临时 D1 用（写死拒绝线上库 id）。它跳过 Supabase 闸门检查，跳过 service_role 读不了的表，并在输出里列出来。
  - 不是演练时，只要有任何一张表读不了，开始前就报 `supabase_rest_forbidden`，不会复制一半。
- D1 写入：`copyStudyDomain` 发现目标端有 `putMany` 时，按 50 行或 1 MB 一批发出，upsert SQL 和顺序都不变。`createD1HttpDatabase({ atomicBatch: true })` 把一批作为一次 `{batch}` 请求发出，D1 按单个事务执行。学习记忆脚本没传这个参数，行为不变。D1 报错现在会带上 D1 自己的错误文字（不含参数）。
- **`d1/0014_d1_glob_pattern_limit.sql`（新发现的阻断）**：真实 D1 限制 LIKE/GLOB 模式最长 50 字节。0002/0003/0004 的时间检查用了 107 字节的 GLOB，导致线上 `study_records`、`notebook_study_settings`、`study_conversations` 的**任何插入都会失败**（`LIKE or GLOB pattern too complex`）。测试用的 node:sqlite 没有这个限制，所以之前没发现。
  - 0014 把这条规则拆成三个短模式，加上原有的 `length=27`，规则完全等价。
  - 三张表的重建方式：先把行暂存，删表，用原定义重建（只改检查条件），再把行、索引、触发器原样恢复（顺序与线上 sqlite_master 相同）。
  - 线上这三张表现在是 0 行，`active_source='supabase'`。
- 测试：`test/study-domain-rest-source.test.ts`（PGlite 上对比 pg 通道和 REST 通道：逐行、逐列类型、排序都一致；失败时一律拒绝；预检；atomicBatch）和 `test/d1-pattern-limit.test.ts`（最终 schema 里没有超过 50 字节的模式；0014 保留行、索引和触发器，时间规则正反例都对）。D1 相关测试 20 个文件共 147 项通过，四套 typecheck 通过；没跑完整 verify。

**演练（临时库 `studywam-cutover-rehearsal`，从线上 Supabase 只读复制）**
- 临时库按 0001–0008、0010–0013 建好后，schema 和线上 D1 完全相同（19 表 / 24 索引 / 39 触发器 / 1 视图，内容 hash 相同）。第一次复制就撞上上面的 GLOB 报错。加上 0014 后：
  - 逐行写入：复制 1039 秒，核对 28 秒。
  - 批量写入（清空后重跑）：复制 57 秒，核对 27 秒，合计 84 秒。
- 13 张表 `different=0`：study_records 373、study_backup_sync_state 15、study_conversations 141、study_conversation_receipts 3882、placement 1、search_metadata 3，其余 7 张 0 行。
- 独立核对：用 Supabase MCP（postgres 身份）按 pg 通道原来的格式和 C 排序，算出 6 张非空表的 md5，和临时 D1 里的行算出的 md5 逐表一致。
- `study_mcp_learning_writes`、`study_mcp_review_grants` 两张表 service_role 没有 SELECT 权限（这是有意的权限边界，见 2026-10-14 审查），所以演练跳过了它们。线上这两张表都是 0 行。
- 临时库演练后已删除。

**切库当天还缺的授权**：PostgREST 读不到 `study_mcp_learning_writes`、`study_mcp_review_grants`、`study_domain_write_gate`。需要用户同意在冻结窗口里临时 `GRANT SELECT ... TO service_role`，复制核对完立即 `REVOKE`。另外 0014 要先在线上 D1 执行。
