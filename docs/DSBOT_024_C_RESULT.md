# DS-Bot 0.2.4 C：对话后记忆整理与学习方法建议

2026-10-30，Codex，分支 `codex/dsbot-memory`。本批为**本地完成、默认关闭、等待生产迁移与隐私确认**。没有执行线上迁移、改生产变量/密钥、调用真实模型、推送、开 PR 或合并。主 agent 统一更新 ROADMAP、来源许可与路由注册。

## 已完成的接线

- 普通对话与队友对话：完整对话收到正确提交回执、历史文本索引成功后排 `memory_review`；至少两条新学生消息，按账号/对话去重，延迟十分钟。队友 roster/head 不进入整理，AI 同学只标成同学，不修改 MateState。
- 队列 consumer 实际调用整理器；持续活跃最多延后六次。预算等待/429 延迟十二小时，重新发送成功才 ack，避免原队列 `max_retries=3` 消耗在正常等待上。发送失败重试旧任务。超过预计交付时间一小时且没有有效租约的任务，可由下一次确认保存重新发送**同一 token**，保留已保存响应及逐项检查点。
- 整理器读取游标之后最多 100 条、6,000 字消息，按共同词/新近顺序选最多 3,000 字现有记忆，加入当前学习档案/考试/任务和最近拒绝的方法。超长单条整条省略，敏感消息整条丢弃，图片/HTML/网址移除；档案与旧记忆等所有上下文字符串也过滤。
- 免费 OpenRouter 通道独立于学习回合与计费，限定 `:free` 后缀、非流式、45 秒超时、`provider.data_collection="deny"`、完整 JSON；无付费回退。调用与请求实现均可注入替身。
- 每人每日十次、全站每日 950 次，在**同一个 D1 batch** 中同时占额并记录 `call_started`；任一守卫失败全部回滚。800 次的告警持久化去重。429 记 `rate_limited` 并阻止当天新占额，**保留真实占额次数，不把 requests 虚增至 950**；次日新行自然恢复。普通失败单独计入 failures。
- 独立 `lease_id` 与 token 限定任务所有权；模型响应、输入证据窗口、编号记忆快照持久化。各项现有记忆服务/学习计划服务的实际写入，与 `cursor.applied` 在同一 D1 事务提交，重投不重复应用。对 AI 记忆修改/删除额外在写事务中比较原内容和时间，保护用户抢先编辑。现有用户来源、条数限制、账号围栏、删除墓碑仍由既有服务执行。
- 学习方法卡挂在 `MemoryRouteView` 的真实记忆页：内容、原因、接受/拒绝、失败重试。新增 preference 及 preference 修改一律成为建议。仅接受后通过现有记忆服务保存为 `source=ai, kind=preference`；写记忆与 accepted 状态原子提交。拒绝内容的规范化指纹持久去重，已接受内容也不重复提议。每人最多二十张待处理卡。
- 提议接受使用可恢复的独立租约，接受/拒绝竞争只有一个结果；保存失败或墓碑阻止保存时卡片保留。账户 key 卸载时终止读写，StrictMode 重建 AbortController，晚到旧账户响应不能修改当前卡片。
- 管理员 `AdminZone` 挂载今日请求/失败/限流与最近七日用量，七日均值超过 700 展示评估提示。接口验证管理员身份，普通用户不能读取全站数据。
- 注销和到期封禁清理三张账号表（游标、个人每日用量、提议，含已拒绝/已接受），保留不含个人信息的全站统计。0016 未安装时只跳过明确的缺表错误，不阻止注销；其余失败保留现有可重试 503 流程。

路由交给主 agent 注册：`cloudflare/api/handlers/memory-review.ts` 导出 `handleMemoryReviewRequest`，路由名 `memory-review`，POST actions `list`、`answer`、`usage`。当前工作区原先已有的 routes.ts 两行未提交 diff 保留，未放进 C 提交。

## 与原计划的合理收窄

- 新整理器额外要求 `LEARNING_MEMORY_STORE=d1`；supabase/readonly 都关闭。这样复用现有服务时，业务写入和检查点可以真正原子提交，不跨 D1/Supabase 留下重放窗口；未修改原有记忆服务/RPC 契约。
- 429 以独立熔断字段停止当天调用，不采用计划中把 requests 设为 950 的做法，管理员可以看到真实占额数。上游可能已收到但没有返回的网络中断仍占一次额，不能保证其真实计费/执行结果。
- 提供方失败或格式不完整保持原游标；同一 `call_started` 尝试不重发模型，下一次确认保存可建立新尝试。响应已保存后的数据库错误则恢复该 JSON，继续未完成项，不调用模型。
- 拒绝去重为规范化文本指纹，加最近五十条拒绝内容提示。不同措辞的语义相同建议仍依赖模型遵守提示；没有另加相似度模型调用。
- 内存、考试、任务容量等已知规则拒绝属于已处理/跳过；数据库异常则不推进该项检查点。结构非法整份拒绝；内容敏感或证据不是新学生原话的单项丢弃。

## 0016 迁移与启用顺序

> 2026-11-02 补记：用户确认 `d1/0016_memory_review.sql` 已于 **2026-10-31** 在线上 `studywam-candidate-study` 执行（执行时未写记录）。主 agent 所在环境没有 Cloudflare 凭证，未能自行核对；如需核对：`npx wrangler d1 execute studywam-candidate-study --remote --command "SELECT name FROM sqlite_master WHERE name IN ('memory_review_cursor','free_model_usage','memory_review_user_usage','learning_proposals')"` 应返回 4 行。代码已随 #288 合入 main（`170df85c`，含 R3 坏答案处理），功能仍默认关闭（`MEMORY_REVIEW_ENABLED` 未设）；下面第 3 步起的密钥、变量和开关仍需用户逐项授权。

1. **先保持 `MEMORY_REVIEW_ENABLED` 未设置或 `false`。** 只有字面量 `true` 启用；没有修改 wrangler 默认变量。确认既有 D1 迁移已按顺序应用，尤其 0004 的 `study_batch_abort`、0008 的账号围栏、0010/0011 的历史索引、0013 的记忆围栏和 0015 的档案/考试/任务。确认 D1 记忆切换已完成，不在 readonly 阶段。
2. 经用户明确授权，由迁移执行者先核对目标数据库 `studywam-candidate-study`（绑定 STUDY_DB），备份，再执行 **`d1/0016_memory_review.sql`**，随后才能推送本批代码。迁移仅新增表/触发器，与当前 Worker 兼容；所有 CREATE 均可重复执行。若库中已存在此前草稿 0016 表，必须先比较列定义，不能依赖 CREATE IF NOT EXISTS 自动补列。
3. 迁移后核对四表 `memory_review_cursor`、`free_model_usage`、`memory_review_user_usage`、`learning_proposals`；核对游标含 `lease_id/lease_until/response/lines/entries/call_started/target_ordinal/applied/retries`，提议含 `accept_token/accept_until/status`；核对三张账号表各两个 fence insert/update 触发器；核对联合主键、提议 `(user_id,fingerprint)` 唯一约束。只读核对示例：

   ```sql
   SELECT name,type FROM sqlite_master WHERE name LIKE 'memory_review_%' OR name LIKE 'learning_proposals%' OR name='free_model_usage';
   PRAGMA table_info(memory_review_cursor);
   PRAGMA table_info(learning_proposals);
   PRAGMA index_list(learning_proposals);
   ```

4. 主 agent 注册上述路由、统一登记 DS-Bot v0.2.4（`f823773b07ec6ca29d60b31c31af30218a68000d`）`src/host/memory.js` 的 looksSecret/reviewEntries/parseReview/reviewSystem 结构及 `src/host/learning.js` 的证据提议/拒绝去重设计，保留 Apache LICENSE/NOTICE。
5. 发布前准备并由用户确认隐私政策文本，写明对话后记忆整理将经过清洗的学生对话发送到 OpenRouter 及其模型提供方，说明用途与 generate/reference 关闭方法。核实免费模型提供方不训练输入、实际免费额度与重置时区；代码按 UTC 日统计，不能把未核实的提供方重置时间当作事实。
6. 经用户另行授权设置 Worker 密钥 `OPENROUTER_API_KEY` 与变量 `MEMORY_REVIEW_MODEL=<经核实的型号>:free`；`LEARNING_MEMORY_ENABLED=1` 或账号 allowlist、`LEARNING_MEMORY_STORE=d1`、`HISTORY_SEARCH_ENABLED=true`、STUDY_DB/STUDY_JOBS 绑定均须就绪。已有 plan 开关 `STUDENT_PLAN_ENABLED=true` 才应用考试/任务/画像；不设置则仍整理记忆与方法建议。
7. 完成下面网页/安卓验收后，经用户另行授权才设置 `MEMORY_REVIEW_ENABLED=true`。后台每次重新确认当前账户与 generate/reference、权益，模型返回后及逐项应用前再次检查设置；学生不扣学习额度。管理员观察 `memory_review` token/变更日志、`free_model_daily_high` 和七日统计。七日平均 >700 时由维护者记录到 ROADMAP 再请用户决定资源方案。

## 回滚与恢复

- 先把 `MEMORY_REVIEW_ENABLED=false`，不改现有学习记忆功能、账号开关或模型计费路由；已排任务到达后不再调用模型。不要删除 0016 表，保留游标和逐项检查点，避免回滚复活用户已删内容。
- 如需退回旧 Worker，新增表与旧代码兼容；旧 consumer 可能 ack 不认识的任务。恢复新版/开关后，下一次确认保存可重新发送超时一小时、无有效租约的原 token，保存 JSON 的任务继续应用，不重新调用模型；预算延迟中的任务保留未来 pending_until，不会被正常保存重复排队。
- 临时 provider 故障/非法 JSON 没有前进游标，后续保存重试；预算不足/429 自动延迟再检查次日名额。接受请求崩溃的卡片租约两分钟后可再接受，已成功接受或拒绝永远不重复写入。
- 不提供破坏性的 DROP 回滚。若确要删新数据，需要用户另行授权、停消费者并备份后按账号清理；不能删既有 learning_memories 或重置墓碑来恢复本功能。

## 验证与尚未验收

模型均为注入替身，数据库均为本地 node:sqlite/D1 或既有 PGlite 测试设施，UI 是 JSDOM/React StrictMode 真实挂载，没有浏览器驱动或远端数据。

最终定向测试范围：`memory-review`、`memory-review-usage`、`learning-proposals`、`learning-memory`、`memory-settings-server`、`learning-memory-d1-lifecycle`、`history-search`、`conversation-cloud`、`cloudflare-queue`、`i18n-copy`、`i18n-cjk-ratchet`。最终 123/123 通过。`typecheck:app`、`typecheck:cloudflare` 与新增测试的 `typecheck:tests` 通过，`git diff --check` 通过。没有跑完整 verify、全量测试、构建或浏览器。

安卓影响：没有新增本地持久化格式；卡片和管理员页属于打包进 APK 的网页 UI，下一次安卓打包才包含。本批新增服务端个人持久化表与第三方文本处理链路，因此**未做两端完整验收前不得启用/发布此功能**。仍需网页与安卓完整应用（1280/390、日夜）检查布局/交互，真机检查账户切换及失败恢复，并在获授权后小范围检查真实免费模型 JSON/隐私路由。上述检查与生产迁移/政策确认均未声称完成。
