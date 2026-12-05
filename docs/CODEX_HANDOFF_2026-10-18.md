# 交接给 Codex（2026-10-18 夜）

> 用户决定把剩下的工作交给 Codex。开工前请先读 `AGENTS.md`，所有规则以它为准，其次才是本文件。
> 基线是 **`main 083766b`**：#92–#100 已经合并。#101（本文件）和 #102（D1 第 2 批）在等用户合并。
> 第一句话请你自己执行：`git fetch origin && git log --oneline -5 origin/main`，确认基线有没有变化。

---

## A. 工作节奏（用户明确要求，必须遵守）

用户不希望再出现「做完一批就跑测试和 verify，一等 50 分钟」。照下面的节奏做：

- **绝不跑 `npm run verify`、`npm test`、全部 `test/*`、`npm run typecheck`（四套合跑）、`npm run build`。** 完整 verify 交给合并后的 Cloudflare Workers Builds。确实需要跑时先问用户，用户同意才跑，每次同意只算那一次。
- **每批只跑点名的测试文件**：`node --experimental-strip-types --test test/<相关>.test.ts …`，再按改动范围跑一两条单独的类型检查（`npm run typecheck:app` / `typecheck:tests` / `typecheck:cloudflare`），以及 `git diff --check`。整套应该几分钟跑完；超过十分钟就说明选的范围太大，要缩小。
- **不跑浏览器驱动、不截全站截图**，用户点名要求时才做。界面效果写进「需要真机看的点」，交给用户验收。
- **一批一次提交**：测试通过就提交、推送分支，然后**直接做下一批**，中间不停下来等确认。只有本文件写了「停下」的地方才停。
- 改动互不重叠的任务，可以在不同的 git worktree 里并行做；会改到同一批文件的，按顺序做。
- 测试失败时，先修那几项，修完只重跑那几个文件，不要扩大成全量。
- 提交信息用中文，**不加署名行**。推送非 `main` 分支、开 PR 可以；**不得推 `main`，不得合并 PR**，合并由用户来做，合并就会自动部署。
- 以下动作**每一次都要用户授权**：线上数据库迁移、新建 D1、修改 `wrangler.jsonc` 或 Worker 变量、读写线上数据、付费的模型调用、删除远端分支。禁止强制推送。
- 汇报要短，包括：分支、提交号、跑了哪些测试、通过数、和计划不一样的地方、风险、需要真机看的点。并写明「没跑完整 verify」。

## B. 状态总表

| # | 事项 | 状态 | 分支 / 提交 | 计划文件 |
| --- | --- | --- | --- | --- |
| 1 | 修复 `main` 构建 | 已合并（#92） | — | — |
| 2 | 设置「外观」 | 已合并（#93） | — | `docs/APPEARANCE_SETTINGS_PLAN.md` |
| 3 | 平板成员抽屉避开安全区 | 已合并（#94） | — | — |
| 4 | 记忆页分区分块 + 两个开关 | 已合并（#95、#97） | — | `docs/MEMORY_PAGE_REDESIGN_PLAN.md` |
| 5 | 群聊「回到最新内容」、联机语音 | 已合并（#96） | — | `docs/ROOM_COMPOSER_PLAN.md` PR 1 |
| 6 | ROADMAP + D1 计划 | 已合并（#98） | — | `docs/D1_MIGRATION_PLAN.md` |
| 7 | @ 接着回答（队友群聊 / 做题页）+ 服务器回合可停止 | 已合并（#99） | — | `docs/MENTION_FOLLOW_UP_PLAN.md` PR A |
| 8 | D1 学习记忆第 1 批（存储层，默认走 Supabase） | 已合并（#100） | — | D1 计划 §4 / §9 |
| 9 | D1 学习记忆第 2 批 | **PR #102 待合并** | `feat/d1-learning-memory-2` `334d1c72` | D1 计划 §4 / §9 |
| 10 | 本交接清单 | **PR #101 待合并** | `docs/codex-handoff-2026-10-18` | 本文件 |
| 11 | **联机房间发图** | **代码与限定验证完成，待审核建 PR / 合并**，见 §C1 | `codex/room-images`，含快照 `a33de35a` | ROOM_COMPOSER_PLAN §6 PR 2 |
| 12 | **D1 学习记忆第 3 批上线** | 未开始，需要授权 | — | §C3 |
| 13 | **D1 第二段：学习记录** | 未开始 | — | §C4 |
| 14 | **@ 接着回答：联机房间** | 代码与限定验证完成，待主 agent 审核建 PR（#104 已合并） | `codex/room-mention-follow-up` | 最终 121 项与 app/tests/cloudflare 通过；MENTION_FOLLOW_UP_PLAN §7 PR B、§C5 |
| 15 | 部署记录 | 等用户提供版本号 | — | §C6 |

## C. 待做事项

### C1. 联机房间发图（ROOM_COMPOSER_PLAN §4，PR 2）

**现状（2026-10-18 更新）**：`codex/room-images` 已在 `main 57f8cce0` 上合入快照 `wip/room-images-snapshot a33de35a` 并补齐缺口。保留历史快照祖先及主线记忆开关。代码与限定验证完成，交给主 agent 审核、检查合入情况并建 PR；没有合并或部署。完整实施记录见 `ROOM_COMPOSER_PLAN.md` §6 PR 2，具体检查清单见 `ROOM_IMAGES_CODEX.md`。

已完成：
- 先压缩、依次上传、再 `say`，失败保留草稿且复用成功上传；上传时禁用编辑/语音/图片粘贴，重连携带同一组图片 ID，切房后的旧上传不会发到新房间。图片缓存按房间/上传者/图片隔离，换房/换账号/卸载释放 URL。
- 服务端成员、上传权限（含全站免费模式）、路径/UUID、类型、1.5MB、每条 4 张边界均有回归用例。当前免费套餐的 `canUploadImages` 本身为 true；不新增房间套餐限制。关闭可读不可上传；离开/移除后不可读。
- 只把触发消息图片交给 AI，历史图片用数量占位；图片读取失败跳过，`images_locked` 只降级一次且小时计数不重复。
- 过期清理包含已离开上传者与未发送的上传；通过 namespace 内部的持久登记与写后确认，完成确认失败补偿删除晚到的 R2 对象；purge 在外部 R2 await 前写持久标记、关闭写入口，清空后保留最小 `purged` 标记，拒绝迟到的上传/票据复活房间。分页列举，删除每批最多 1000。移除快照计划外的每人每房间 100 张限制。

验证：点名的 9 个测试文件最终合计 **136 项通过**（core 36 / handler 26 / round 17 / client 23 / object 11 / follow 4 / design 11 / i18n 5 / CJK 3）；app/tests/cloudflare 三条类型检查和 `git diff --check` 通过。修正新增测试失败后仅重跑受影响文件，未跑完整 verify、构建、浏览器、截图、线上操作或付费调用，未改 wrangler/迁移。

剩余：主 agent 审核并开 PR；用户合并后按 §4.7 双账号真机验收互发/粘贴、权限、AI 看图、手机/平板输入栏、iOS 语音与过期 R2 清理。R2 删除/补偿失败只日志、不阻止清房，属于 best effort，不能保证故障时没有遗留图片。`wip/room-images-snapshot` 留着；删除远端分支仍需用户授权。

### C2. D1 学习记忆第 2 批（PR #102）

已经完成，等用户合并。Codex 不需要做什么，有评审意见时在原分支上修改即可。内容：调用方统一走存储层；注销和封禁时清理 D1；墓碑定时清理；`scripts/d1/` 下的复制、核对、反向复制脚本，没有 `--confirm-online` 就拒绝连线上。验证情况：子任务 139 项通过，主 agent 抽查 31 项通过。

### C3. D1 学习记忆第 3 批：上线（**每一步都要用户单独授权，逐步来问**）

步骤和命令以 `docs/D1_MIGRATION_PLAN.md` §9「第 3 批上线步骤草稿」为准（#102 合并后可以在 `main` 上看到），摘要如下：

1. `npx wrangler d1 create studywam-candidate-study`；`npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0001_learning_memories.sql`。
2. 在 `wrangler.jsonc` 里加 `d1_databases` 绑定 `STUDY_DB`，开 PR，由用户合并部署。`LEARNING_MEMORY_STORE` 先不设置。核对线上行为没有变化，定时任务日志里出现 `learningMemoryTombstones`。
3. 只读估算 Supabase 中 `learning_memories` 的行数、体积，以及单个用户最多有多少行。
4. （可选）在预览库上做并发写烟测。第 1 批记录过：本地 `node:sqlite` 测不出 D1 的并发竞争。
5. 把 `LEARNING_MEMORY_STORE` 改成 `readonly`，确认记忆页提示「暂时无法保存」。
6. 准备一个只对这个库有权限的 API token，以及 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`CF_ACCOUNT_ID`、`CF_D1_DATABASE_ID`、`CF_API_TOKEN` 这几个变量，然后：
   - 先跑 `verify-learning-memories.ts --confirm-online`，这一步只看重复指纹；如果有重复，要先由用户决定怎么处理。
   - 再跑 `copy-learning-memories.ts --confirm-online`。
   - 最后再跑一次 `verify`，必须输出 `RESULT: identical`。
7. 把变量改成 `d1`，核对增、改、删、撤销、清除，MCP `list_memories`，以及封禁导出。`wrangler tail` 里不应该出现 `learning_memory_d1_unbound`。
8. 回滚顺序：`readonly` → `reverse-learning-memories.ts --confirm-online` → `verify` → 改回 `supabase`。
9. 用完删除 token。Supabase 旧表保留 30 天，之后删除要另行授权。提交号、Worker 版本号和时间，都记进计划 §9 和 ROADMAP。

### C4. D1 第二段：学习记录（D1_MIGRATION_PLAN §5）

- **第 1 批只做确认和设计，做完后停下来交给用户确认。**
  - 计划 §2.2 列出的 Supabase 函数要逐个确认，看哪些在事务里引用了 `study_records`：`put_notebook_study_settings`、`cleanup_notebook_study_settings`、`commit_notebook_study_conversation`、`notebook_material_assert_book`、`begin_notebook_material_tombstone_delete`、`write_mcp_learning_state`、`prepare_mcp_review`、`grade_mcp_review`、`protect_mcp_review_version`、三个版本的 `purge_banned_learning_data`、`current_account_active` 策略。这份清单是脚本扫描出来的，可能多也可能少。
  - 每个函数要写清楚：读写了哪些字段、需要和哪些表保持原子性、迁走之后由谁执行、失败时怎么补偿。
  - Worker 里引用它的地方：`cloudflare/api/backup/store.ts`、`records.ts`、`handlers/account-status.ts:63`、`mcp/learningState.ts:42`、`mcp/widgets.ts:104`、`notebookStudy/settings.ts:48`。
- 用户确认之后，按计划做第 2–4 批。存储层的写法照学习记忆的 `d1Store.ts`、`storeSelection.ts` 和契约测试来做。

### C5. @ 接着回答：联机房间（MENTION_FOLLOW_UP_PLAN §5，PR B）

2026-10-18 实施状态：#104 已合并，基线 `ce5b4839`，分支 `codex/room-mention-follow-up` 已完成跟进、cap 持久化 / 广播 / 同主人每小时提醒去重、确认式 UI 及真实 DO / hook / 组件测试；最终七文件 121 项、app/tests/cloudflare 独立类型检查与 diff 检查通过。初次 mock / 测试 lib 兼容问题已修，仅重跑受影响文件。完整记录与日志见 MENTION_FOLLOW_UP_PLAN §7 PR B，执行清单 ROOM_MENTION_FOLLOW_UP_CODEX.md。主 agent 审核后建 PR，未合并 / 部署，无线上读取，Worker 版本待核实。

- **依赖已满足**：C1 的 #104 已合并，从 `main ce5b4839` 建 `codex/room-mention-follow-up`，保留图片、重连及 purge 防护。
- 复用 PR A 已经合并的 `followUpSpeakers` 和 `withFollowUp`（在 `shared/teammateRound.ts` 里），以及 `RoundState.followUp`。
- 规则：
  - 当前这条消息没有 @ 任何人时，取同一个人的上一条真人消息，那条消息 @ 过的 AI（包括老师，老师按房主的 AI 计算）排在最前，并且**不受在线和安静的过滤**。所以房主离线时，老师也能接着回答。
  - 总人数仍然不超过 `ROOM_ROUND_DEFAULT_SPEAKERS`（3）。
- 上限可调：
  - 每位成员可以设置自己的 AI「每小时最多替别人回答几次」：1–200，或者不限，默认 15。存在 Durable Object 的 `cap:<userId>`。新增 ClientFrame `{type:"cap", perHour:number|null}`；`welcome` 帧带上 `caps`；有变化时广播。
  - 房主的设置同时管老师。
- 用完提醒：广播 `{type:"notice", reason:"owner_cap", speaker, ownerId, perHour}` 给全房间，同一位主人每小时只提醒一次。文案键见计划 §5.2。
- **以下两点作为本次实施假设，PR 描述里要写明供审阅**：
  1. 用户原话是「房主可以改」，这里推广成每位成员管自己的 AI，因为扣的是各自的额度。
  2. 选「不限」时，仍然受整个房间每小时 60 次（`ROOM_AI_TURNS_PER_HOUR`）的安全上限约束。如果要连这个也放开，要另外问用户。
- 测试见计划 §5.3。

### C6. 部署记录

- 2026-10-18 晚，Workers Builds 截图里的状态：
  - Ready：#92 `1ffaeddb`、#93 `9a1b0694`、#95 `3248c9f2`、#96 `24a2a643`；
  - 当时 #97 在构建中，#100 在排队；
  - 其余 PR 的构建因为紧接着有新提交而被跳过，属于正常情况；
  - #91 失败，已由 #92 修复。
- **#97 比 #96 晚结束**，所以中间几分钟，线上可能跑的是不含 #96 的旧提交。#100 部署完成后就会恢复。
- 用户提供 Version History 里带 `main` 标记的版本号之后，把 #92–#100 的提交号、Worker 版本号和时间记进 ROADMAP「现在在哪」。

## D. 需要用户真机验收的点（汇总，各 PR 的原始清单在对应计划和 PR 描述里）

- **外观**（#93）：
  - 设置页在 1280 / 390 宽度 × 日 / 夜下的布局，390 宽度时按钮组应换到标题下方；
  - 字号选小或大时，各页正文的排版；
  - 手动切换日夜时有过渡；
  - iOS 上选「减少动效」后，动画确实停了。
- **成员抽屉**（#94）：iPad 竖屏和横屏、Safari 和主屏幕 App 下，标题和关闭按钮都完整可见；成员多时滚动，标题栏保持不动。
- **记忆页**（#95、#97）：
  - 三栏布局，390 宽度时摘要换行；
  - 展开和收起、读屏朗读、删除后的焦点位置；
  - 两个开关的焦点和读屏；
  - 关掉「参考记忆」后，做题、书本、队友页里 AI 不再提记忆；
  - 只关「记下新内容」时，不再新增记忆，但仍会参考已有记忆。
- **群聊**（#96）：
  - 往上翻看旧消息时不会被拽回底部；
  - 「回到最新内容」按钮的位置不挡住内容；
  - 手机宽度下，联机输入栏加上语音按钮后仍放得下；iOS 上语音输入可用；
  - 跳到 @ 我的消息后，位置能保持住。
- **@ 接着回答**（#99）：
  - 做题页 @ 一位队友后，下一句不 @，看他会不会接着回答；
  - 服务器回合进行中能看到「停止本轮」，点了能停下来；
  - 做题页输入框占位文字是「@队友来一起思考」；
  - 上一句只 @老师（老师不是群成员）、下一句不 @，看老师会不会接着回答。

## E. 已知风险与没解决的问题

- **D1**：
  - 真实的并发写入表现只能在预览库上测；
  - d1 模式下每次写入都会多读一次 Supabase（`assertAccountActive`），上线后再评估要不要去掉；
  - 复制会把时间从微秒截到毫秒，核对时只比较到秒；
  - D1 HTTP 适配器的 `batch` 不是原子的，复制只用幂等的 upsert，中途失败重跑即可；
  - 回滚时，如果某个用户已经在 Supabase Auth 里删掉了，外键会让回写失败，脚本会停下，只报出短 id。
- **记忆开关**（#97）：「参考记忆」关闭时，顺带去掉了旧版老师笔记 `teacherMemory`。这是子任务自己的判断，用户还没确认，要保留的话在 `shared/memorySettings.ts` 的 `stripMemoryFromInput` 里删掉一行即可。
- **@ 接着回答**（#99）：「这句是不是接着问我」完全靠提示词让模型判断，实际效果要在真机上观察。

## F. 暂缓（用户决定，不要做）

- Supabase 完全退役，包括账号、付款和其余的表。路线见 D1 计划 §8。
- Google Drive 备份。用户要做时只做「备份到用户自己的 Drive」，不当主存储，到时另写计划。

## G. 环境备注

- 主 agent 云端会话里的 `.claude/worktrees/*` 只存在于那个容器里，Codex 看不到，只能依靠远端分支。
- Node 22 自带 `node:sqlite`，D1 的测试桩 `test/support-d1.ts` 依赖它。
- 测试命令统一用 `node --experimental-strip-types --test <文件…>`。
