# DS-Bot 0.2.4 借鉴实施

2026-10-30。用户授权执行全部七项。基线 StudyWAM main b2bf1f6b050582be4f15468aed167bed11a94b56；上游 Fei2411/DS-Bot v0.2.4 f823773b07ec6ca29d60b31c31af30218a68000d。只移植相关纯逻辑与设计，不引入 DSH、Electron、本地文件数据库或浏览器控制依赖。既有后台恢复、计费和搜索继续复用。

## 执行与分工

| 批次 | 执行者 | 分支 | 内容 |
| --- | --- | --- | --- |
| A | Codex 子任务 | codex/dsbot-fold | 长消息预览与展开 |
| B | Codex 子任务 | codex/dsbot-context | 长对话保留原话 |
| C | Codex 子任务 | codex/dsbot-memory | 后台记忆整理、学习方法建议卡 |
| D | Codex 子任务 | codex/dsbot-side | 旁支追问 |
| E | Codex 子任务 | codex/dsbot-layout | 侧栏宽度、窄屏布局、插话与状态 |

所有子任务先读 AGENTS.md；从本清单提交建立独立工作区。不跑完整 verify、全量测试、构建或浏览器；不调用付费模型、不访问生产数据、不改密钥或生产开关、不执行线上迁移。使用现有 node_modules。子任务只做一次中文本地提交，主 agent 统一检查并通过 GitHub 连接器发布；需要未执行迁移的批次只能本地提交。每批实施记录写 docs/DSBOT_024_<批次>_RESULT.md，主 agent 更新本清单和 ROADMAP，避免争写。安卓影响必须记录，新增持久化存储等未经两端验收的改动不得发布。

## A 长消息折叠

- 文件：新建 shared/messageFold.ts、src/ui/FoldableMessage.tsx、src/copy/messageFold.ts、对应样式与 test/message-fold.test.ts；接入 src/ui/WorkingLineTranscript.tsx 和 src/teammates/TeammateChat.tsx 的正文渲染。与 E 的 TeammateChat 修改重叠，由主 agent 解决并复验。
- 上游参考 ds-bot/src/client/fold.js 与 test/fold.test.js。移植时注明来源、改写为 TS；主 agent 统一登记许可来源。
- 长学生消息与群聊回复显示可展开预览，普通老师回复只在极长时折叠；正在生成的回复不折叠。不改变消息原文、复制文本、引用文本和历史。代码块、LaTeX、表情不得截坏；找不到安全切点时用纯文本预览或暂不折叠。附件单独保留。
- 验收：边界长度、空白、中文和表情、代码块、行内/块公式、展开收回、流式状态及恢复正文。尽量保留全文渲染器原有附件/工具/引用结构。
- 测试：新增 message-fold；原 transcript-behavior、teammates-group、teammate-diagrams；必要时 typecheck:app。不要改现有业务断言来通过测试。

## B 长对话保留原话

- 文件：src/ai/historyContext.ts、shared/historySummary.ts、src/ai/historyRequest.ts、src/teammates/discussionArchive.ts（确有需要才动）；新建独立保留原话模块与 test/history-verbatim.test.ts。
- 参考 steward.js 的 checkpointText、CHECKPOINT_PROMPT 和 parts.js 的预算规则。现有第一题、最新对话原样保留；为被摘要覆盖的学生原话增加明确预算，优先新近消息，保持时间顺序、不重复已有第一题/尾部。超过单条预算不要硬截公式/条件，整条跳过并明确省略。总请求预算不得超限，图片不重复上传，失败回退保持可回答。
- 摘要遵守最新纠正优先、已拒绝选项、未完成事项准确记录；摘要不得把剩余工作擅自完成。群聊仅带当前对话有权看到的原话。
- 测试：新增 history-verbatim；原 history-context、conversation-context-window、context-summary-api、teammate-discussion-archive；必要时 typecheck:app。不得增加模型调用次数或修改计费。

## C 对话后记忆整理与学习建议

- 依照 docs/STUDENT_ECOSYSTEM_PLAN.md S8、4.7 做完真正接线，参考 ds-bot/src/host/memory.js 的 parseReview、reviewEntries、looksSecret 与 learning.js 的“仅从证据提议、拒绝后不重复”。技能在本产品表达为可复用的学习方法建议，经用户确认后写入现有记忆；不生成或修改项目 AGENTS.md。
- 文件：计划中 cloudflare/api/memory/review.ts、reviewPrompt.ts、freeModelUsage.ts、cloudflare/api/ai/openrouter.ts、d1/0016_memory_review.sql；接线 handlers/conversations.ts、jobs/consumer.ts、types.ts；必要时新建独立路由/共享协议、学习建议组件，挂到 MemoryRouteView/MemoryPage。服务端路由注册 routes.ts 可与 D 冲突，由主 agent 处理。不要改其它批次文件。
- 严格按既有 memory generate/reference 开关、账号权限和 fence；免费模型预算先原子占后调用、每日每人 10 次/全站 950 次、800 告警、429 当日停止、延迟重排最多6次；不发图片/网址/敏感消息。游标只在可确认处理后前进，重复队列不能重复记忆，用户写的记忆与删除墓碑不覆盖/复活。失败可恢复，账号删除覆盖新增数据。新增开关默认关闭，迁移未执行不得推送。
- 学习建议必须展示内容与原因、接受/拒绝；接受复用记忆权限，拒绝可持久化去重；账号隔离、删除清理、没有重复计费。已有记忆整理自动更新范围依原计划，新的“方法建议”仅在同意后保存。
- 测试：新建 memory-review、memory-review-usage、learning-proposals（可拆分点名）；原 learning-memory、memory-settings-server、learning-memory-d1-lifecycle；必要时 typecheck:cloudflare、typecheck:app。模型用替身，数据库用现有 D1 测试设施。完整实现、迁移和启用说明均须交付，生产开关不动。

### R3 坏答案处理（2026-11-02）

- 做法：模型答案 `parseReview` 失败时仍整份不用。同一段内容（同一 `last_ordinal` 起点、同一终点 ordinal）第一次失败：把 `target_ordinal` 写成失败标记 `-终点-2`，然后照旧 `release`，不推进。第二次同一段再失败：`finish(终点)` 把 `last_ordinal` 推进到这段终点，不写入任何记忆 / 建议 / 考试 / 任务，并 `console.warn("memory_review_segment_abandoned", { reason, failures: 2, fromOrdinal, toOrdinal, messages })`，只有序号与条数，不含学生原文。`free_model_usage.failures` 原本每次失败都记，未重复计。放弃后 `finish` 照常排下一批，新内容照常整理。
- 用了哪一列：`target_ordinal`（0016 已有，未改表结构）。不用 `retries`：排程 SQL 在有新消息时会 `retries=0`，会丢掉失败记录；`target_ordinal` 不会被排程、`release`、`cancel` 重置。它只在保存了 `response` 时才被读取，负值标记不会与「已保存答案的终点」混淆；保存新答案时会被正数覆盖。
- 测试：`test/memory-review.test.ts` 新增 1 条（第一次不推进、第二次推进且零写入、日志无原文、推进后的新内容照常整理）；相关五个测试文件共 98 条通过；`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify。
- 风险：若第二次失败时这一段已因新消息变长（终点变了），按「第一次失败」重新计，直到窗口被 6000 字 / 100 条封顶后终点稳定，所以最多多几次重试；模型调用失败、限流不计入。不改计费、开关与其它行为。

## D 旁支追问

- 新建 shared/sideChat.ts、cloudflare/api/handlers/side-chat.ts、src/sideChat/*、src/copy/sideChat.ts，注册 routes.ts；用新组件接入 src/solve/SolvePage.tsx。可读取 AuthContext，不在 App.tsx 堆逻辑。
- 参考 side.js/side-model.js。老师私聊从打开时的正文快照回答追问；连续追问带同一旁支已完成消息，不写入主对话、不调用工具、不改变主任务、记忆、学习评分或计划；群聊暂不提供（与上游一致）。快照必须按令牌和字符预算限制，账号/会话变化立即隔离并取消请求。错误保留问题可重试；停止和卸载取消；不能显示虚假已保存/已完成。
- 使用现有授权、权益、模型路由与预扣/结算/失败退款，不能做免费旁路。保存如需实现优先复用现有账号隔离设施，记录两端验证门槛，不擅自改主对话存储契约。若无安全持久化方式，明确交付当前会话内旁支并记录限制；不能牺牲权限/计费赶工。
- 测试：side-chat API（权限、预算、计费失败、禁止工具）、side-chat-client（快照稳定、取消、隔离、失败重试）；回归 solve-page-render、router-host、study-turn-matrix。必要时 app/cloudflare 类型检查。

## E 侧栏与插话

- 文件：src/app/AppShell.tsx、src/desktop-shell.css、新建 src/app/workspaceLayout.ts 与测试；保留 main 已实现主页双栏与功能页导航，仅补拖动宽度、最小聊天宽度、空间不足时优先收辅助面板。参考 frame-layout.js，避免 frame-watch.js 的 DSH 私有 DOM 查找。
- 不新增浏览器持久化格式；宽度可在当前应用会话记住。键盘可操作的拖动条，窄屏无横向溢出，抽屉关闭和焦点返回、减少动画保持。
- 插话：src/teammates/queuedDraft.ts、TeammateChat.tsx、src/copy/teammates.ts，必要时 roundRunner/roundService 的小范围独立协议。当前模型回复无法凭空读到网络请求发出后的文本；插话只能在下一次模型请求前读入。把新消息排队/送达/已纳入下一轮的真实状态展示清楚；允许撤回排队消息恢复草稿；纠正优先于剩余旧讨论。不要将“服务端收到”冒充模型已阅读；无证据就显示等待。
- 测试：workspace-layout；原 home-workspace-navigation、app-shell-nav-a11y、teammate-queued-draft、teammates-group、teammate-round-runner；必要时 typecheck:app。不改计费，旧任务停止结果不再合入。

## 总验收

逐批看 diff、定向测试、类型检查、git diff --check；合入前用 git merge-tree 核对干净。来源与 Apache LICENSE/NOTICE 更新到 third_party/ai-teammates/SOURCES.md。涉及数据库迁移批次完成后停留本地，提供迁移顺序/前置检查/回滚和启用方式；其余在满足发布门槛后开 PR。不要把纯模块、未挂载组件或只写计划当成已实现。


## 2026-10-30 最终实施与发布记录

| 批次 | 审查与交付 | 状态 |
| --- | --- | --- |
| B 原话保留 | [#275](https://github.com/c778km4h8z-spec/studywam/pull/275)，main `60f3567d` | 已合并 |
| A 长文折叠 | [#276](https://github.com/c778km4h8z-spec/studywam/pull/276)，main `3a61294e` | 已合并 |
| D 旁支追问 | [#277](https://github.com/c778km4h8z-spec/studywam/pull/277)，main `acedac40` | 已合并；仅当前页面会话保留 |
| E 侧栏与插话 | [#278](https://github.com/c778km4h8z-spec/studywam/pull/278)，main `12d93cd6` | 已合并 |
| C 记忆整理与学习方法建议 | 本地 `codex/dsbot-complete-local`，原子预算/租约/检查点、提议接受拒绝、管理员用量及删除清理全部接线 | 本地完成，0016迁移与生产配置未授权，未推送/启用 |

主 agent 看过关键 diff，确认 CSS 和组件实际加载、旁支真实取消、群聊暂停只在当前发言完成后生效，公开轮次响应不暴露内部暂停标记；用 git merge-tree 检查整合无冲突。五项安全批整合的29份定向文件共279/279通过；C与已整合代码的12份定向文件132/132通过，补充样式/提议边界25/25通过。app/cloudflare/tests三套类型及diff检查通过。修正了新增测试标准库/参数类型、路由计数、CSS圆角与未定义变量、免费用量实际950次上限显示。未运行完整verify、全量测试、生产构建、浏览器或真机，未调用真实模型。

合并 main 将按现有 Workers Builds 配置触发自动构建；本轮没有可用的 Cloudflare 部署记录接口，未核验 Worker 版本/线上资源，不把合并视为已经上线。安卓共享UI需下次APK打包，手势/安全区/日夜仍需真机验收。没有新增浏览器持久化格式。C的代码、迁移和回滚说明在本地结果记录与交付补丁中；按AGENTS规定，在用户授权并先执行 d1/0016_memory_review.sql 前不推送。生产密钥、开关和付费调用均未修改。

R3 主 agent 审核补修（2026-11-02，Claude）：原实现要求两次失败的终点相同才算「同一段」。重试只会在学生又写了新内容之后发生，第二次窗口总是更长、终点不同，因此几乎永远认不出第二次失败。改为按起点判断：从同一 `last_ordinal` 起第二次失败时，放弃到**第一次失败那段的终点**为止，之后的新内容留给下一次整理。新增「更长窗口重试」测试；五个文件 99/99 通过，`typecheck:cloudflare`、`typecheck:tests` 通过。
