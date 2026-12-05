# 部署与进展日志（从 ROADMAP §0 移出）

2026-11-02 及更早的『现在在哪』条目原样移到这里；最新状态看 `ROADMAP.md` §0。

> 现在在哪补充（2026-10-30，DS-Bot 0.2.4）：长对话原话保留、长消息折叠、会话内旁支追问、侧栏调整和插话处理已通过 #275–#278 合入 main `12d93cd6`。安全批整合279/279、app/cloudflare/tests类型检查通过。后台记忆整理与学习方法建议也已完成本地接线，整合132/132通过；因0016迁移未执行，暂留本地、默认关闭、未推送。没有运行完整verify、生产构建或浏览器/真机，自动部署的Worker版本未核验。详见 [七项实施与发布记录](DSBOT_024_ADOPTION_PLAN.md#2026-10-30-最终实施与发布记录)。

> 现在在哪补充（2026-10-30 11:56 台北）：**main `cd9bc83c` 全量上线（含 F18–F21 老师线）**，Worker `deb4001e-5ffb-46f5-9516-6ddd6b568868`@100%，前端 `index-CzQWZ5zr.js`；vars = v225 的 31 项 + `AI_GATEWAY_ENABLED=true`、`AI_GATEWAY_ID=studywam`（`STUDY_DURABLE_STREAM_ENABLED=1` 与 #245 一致），AI 绑定保留；产品模式仍为 `all_free`，无一人付代码（#231 已撤）。回退：`npx wrangler versions deploy 611a342f-2878-4eea-90b5-b2434e01b17a@100% --name studywam-candidate -y`（需带 Workers Scripts Write 的令牌）。Workers Builds 触发器 deploy_command 已恢复为原命令并加 `--var AI_GATEWAY_ENABLED:true --var AI_GATEWAY_ID:studywam`，推 main 即部署。见第 0 节 2026-10-30 中午条目。

> 现在在哪补充（2026-10-30 16:31 台北）：**#273 老师首答失败修复已由 Workers Builds 自动上线**——main `4fafa303`，build `a0d36a5c` success，Worker `a61f264b-80c1-41c6-9c36-5c206ecea894`@100%（16:31:46 台北）；产品模式仍 `all_free`。回退：`npx wrangler versions deploy 5cac98f3-8e37-4305-b7c2-3097389aab36@100% --name studywam-candidate -y`（需临时 Workers Scripts Write 令牌）。见第 0 节同日条目。

2026-11-02 22:46 台北（#288 后台记忆整理上线并开开关，用户 t536u 授权「设置 OPENROUTER_API_KEY 和 MEMORY_REVIEW_MODEL；隐私政策写明第三方处理后再打开 MEMORY_REVIEW_ENABLED」，grokbot 执行）：#288 squash 合并为 `170df85c`（22:25），Workers Builds 随 #318 `49388510` 部署 `b6e52d26-61cf-47e7-83da-ad88e8711327`（线上 `/api/memory-review` 已存在）。Worker secret `OPENROUTER_API_KEY` 已设（值不入库）；plain_text `MEMORY_REVIEW_MODEL=google/gemma-4-31b-it:free`（代码只接受 `:free` 型号；OpenRouter 上存在、支持 `response_format`，带 `provider.data_collection=deny` 实测可用、0 费用；提供方 Google AI Studio，OpenRouter 标注不训练、保留 55 天）（settings PATCH → `8886b430`）。隐私政策 #319 `2fb9449d`（中英文写明 OpenRouter 第三方处理）由 Builds 部署 `750fa713-a609-4916-8a5f-a9425f26753d`（`--keep-vars` 保留上述变量），线上 /privacy 可见新段落。随后 settings PATCH `MEMORY_REVIEW_ENABLED=true` → 当前 100% `c778ac83-e142-42e2-9889-088475aeda80`（main tip `2fb9449d`，13 个 secret 名称仍在）。验收：studywam.com、/privacy、/login 200；`POST /api/memory-review` 未登录返回 401 `auth_required`（非 5xx），开关后日志无 error；登录态 `enabled:true` 待真机确认。产品模式仍 `all_free`。关开关：Worker settings 把 `MEMORY_REVIEW_ENABLED` 改成非 `true`（已排任务到达后不再调用模型；不要删 0016 表）。代码/配置回退（需临时 Workers Scripts Write）：开开关前 `npx wrangler versions deploy 750fa713-a609-4916-8a5f-a9425f26753d@100% --name studywam-candidate -y`；设密钥/变量前 `b6e52d26-61cf-47e7-83da-ad88e8711327`（回退后确认开关变量已关，避免下一轮 `--keep-vars`/settings 又带上）。

2026-11-02（Claude 主 agent）：P5 记忆导入 #312、主页返回导航 #313（AGENTS.md 新增「每个点进去的界面都必须能退回」）、路由清单测试修复 #315、DS-Bot 0.2.6 借鉴 R1 记忆预算 #316 与 R2 索引补建 #317 已合并；DS-Bot 0.2.4 批次 C 后台记忆整理 #288 已合并（`170df85c`，含 R3 坏答案处理；0016 迁移用户确认 10-31 已执行，功能默认关闭）。剩余：#261 云端对话向前兼容待安卓真机验收；R4 群聊插话恢复待设计；P6 等待说辞待派。各合并的 Worker 版本号未核验（无 Cloudflare 凭证）。详见 [`DSBOT_026_ADOPTION_PLAN.md`](DSBOT_026_ADOPTION_PLAN.md)、[`POLISH_2026-10-31_PLAN.md`](POLISH_2026-10-31_PLAN.md)。

2026-11-01（Codex，D1-5）：学习记录从批改推出已实现，首批提交 `2a76e707`，代码 PR #308 待合并，当前分支 `codex/d1-5-marks-learning-impl`。`supabase_annotation_learning.sql` 已于 **2026-11-01 15:54（台北）在生产库执行**，本次 Entire 评审修复保持表结构不变。两个批改开关仍默认关；账号级备份同意与取消保护已补齐，未消费的复习 hook 和全历史重放已移除。剩余评审意见已修复：补封禁清理新学习表，删除投影垫片、闲置复习队列及专属文案和测试；订正评价通过动作身份回溯原回答，补齐 revision 匹配、缺失或不同及直接 action reply / 后续评价的六组合回归，保存时保留其它未解决标记。最新指定测试 356/356 通过，三套类型检查通过。详见 [D1-5 实施记录](POLISH_2026-10-31_PLAN.md#d1-5-实施记录2026-11-01codex)。逐处复习 UI、报告展示与网页 / 安卓双端验收仍待后续。

2026-11-01（Codex，D1-5 评审补漏）：账号状态与定时封禁清理统一先删除该用户全部批改记录，再执行 purge RPC；删除闲置 `annotationConversationSources`。指定测试 193/193、引用相关补测 33/33 与三套类型检查通过，详见计划中的清理路径补漏实施记录。

2026-11-01（体验打磨与老师批改，交接见 [`HANDOFF_2026-11-01.md`](HANDOFF_2026-11-01.md)）：老师批改 D1-1～D1-4 已合并（#294–#298），前端 `VITE_ANNOTATION_MARKS` 与服务端 `STUDY_ANNOTATION_MARKS_ENABLED` 都默认关；对话左侧竖线、节点圈、序号、节点标签按用户决定对所有人去掉（#299，只改显示，学习记录照旧）。下一步：Codex 做 P1/P3（提示 A/B），D1-5 学习记录从批改推出（提示 F，先出方案）；真实模型试用批改需用户授权。#294–#300 的 Worker 版本号已补记（见下一条）；当前生产 `cd49edda`（#300，main `4e2ca2d8`）。

2026-11-01 17:28 台北（批改开关已开启，用户 t525u「开」授权，grokbot 执行）：Workers Builds 环境变量新增非密钥 `VITE_ANNOTATION_MARKS=true`（trigger `5c86e9c3`）；Worker plain_text `STUDY_ANNOTATION_MARKS_ENABLED=1`（settings PATCH → `80e2a4dd-ed7a-434d-804b-4a16ceba28ee`，12 个 secret 名称仍在）。手动 rebuild `f42bde1c` success → `d473539d-a836-42b7-8490-a1ab376c8862`；docs #310 合并后再部署 `12c057eb` → 当前 100% `58ba6923-3cea-46cf-b864-1356a0bab614`（main tip `e1f3f6ab`；`--keep-vars` 保留服务端开关）。验收：studywam.com、/login 200；前端 `index-BqyMdKts.js` 含 `VITE_ANNOTATION_MARKS:\`true\``；`POST /api/annotation-learning` 空体返回 `invalid_annotation_learning`（不再 `disabled:true`）；产品模式仍 `all_free`。关开关：Worker 去掉或把 `STUDY_ANNOTATION_MARKS_ENABLED` 改成非 `1`，Builds 把 `VITE_ANNOTATION_MARKS` 改回非 `true` 并 rebuild。代码版本回退（需临时 Workers Scripts Write）：开开关前 docs #309 产物 `npx wrangler versions deploy d40336fa-a26d-4bce-b991-4dd75ff44f19@100% --name studywam-candidate -y`（回退后仍应确认两个开关变量已关，避免下一轮 `--keep-vars`/settings 又带上）。仍待：逐处复习 UI / 评分界面 / 报告展示、网页与安卓双端验收。

2026-11-01 17:08 台北（部署记录：#304、#306、#308，grokbot 合并，Cloudflare API 只读核对）：3 次 build 全部 success，每次合并后 100% 版本即 main。

| PR | main 提交 | Build | Worker 版本 | 上线时间 |
|---|---|---|---|---|
| #304 B/P3：三颗球按阶段换动作、全站动效放慢、批改补写 13px 档 | `b91c1f39` | `758e1334` | `1ce0ba8a-cb60-4310-b8da-93984904b333` | 11-01 15:49 |
| #306 D/P4：删除「我自己想出来了」（selfClaim），旧安卓字段仍接受、读取时忽略 | `4baebd97` | `58d0952c` | `e1c4df78-afb9-442d-a118-ef064691109a` | 11-01 16:06 |
| #308 F/D1-5：学习记录从批改推出（新增独立表，开关关时无影响） | `9aa41844` | `1001c6ef` | `5e06d473-ad77-4fc9-a0f5-1a54fcb014b6` | 11-01 17:08 |

#308 依赖的迁移 `supabase_annotation_learning.sql`（只新增 `annotation_learning_marks` 表）合并前已核对在生产库：25 列、RLS 开、策略 `annotation_learning_read_own` + `account_must_be_active`、3 条索引、authenticated 仅 SELECT、0 行。合并前定向测试 23 个文件 161/161、`git diff --check`、`verify:deploy`（四套类型检查 + 构建，本地用占位公开变量）通过；未跑完整 verify。Entire CLI 登录不可用、PR 上无 Entire 评审结果，按 diff 人工审核。上线后 `POST /api/annotation-learning` 返回 `{"ok":true,"disabled":true}`（服务端开关未开，不碰库）。

当前生产：`5e06d473`@100%（main `9aa41844`），studywam.com、/login 200；产品模式仍 `all_free`；两个批改开关仍未设置（关）。回退 #308：`npx wrangler versions deploy e1c4df78-afb9-442d-a118-ef064691109a@100% --name studywam-candidate -y`；再回退 #306：`1ce0ba8a-cb60-4310-b8da-93984904b333`；回到 B/D 之前（#307）：`1c40b26f-fa1c-49e5-b88e-9adef70ec01e`（均需临时 Workers Scripts Write 令牌；回退代码不需要撤迁移，新表无人读写）。仍待：批改开关开启与真实模型试用（需用户授权）、D1-5 逐处复习 UI / 评分界面 / 报告展示、网页与安卓双端验收。

2026-11-01 14:25 台北（部署记录：#301–#305，grokbot 执行 Codex 提示 A、C、F 后合并，Cloudflare API 只读核对）：5 次 build 全部 success，每次合并后 100% 版本即 main。

| PR | main 提交 | Build | Worker 版本 | 上线时间 |
|---|---|---|---|---|
| #301 修订 Codex 提示 + 补记部署 | `c5d90119` | `0d4a339f` | v272 `71c51b5c-3fb4-4eab-ada1-a5dac5437a67` | 11-01 13:06 |
| #303 F：D1-5 学习记录方案（只文档） | `345dfb48` | `673804bc` | v273 `5450b06d-b7c4-4454-b83d-393e4df8a584` | 11-01 13:35 |
| #302 A/P1：加载占位淡墨小块、学生计划读取不卡 | `c920d981` | `810992ae` | v274 `9babf764-8c1a-49b6-8363-3c1f8d7b89f2` | 11-01 13:50 |
| #305 C/P2：新手访谈搬进老师对话、按缺少基本信息摸底 | `05400eaf` | `324474e4` | v275 `c5c4fd51-07b3-4600-b482-fb527eac2ec8` | 11-01 14:20 |

当前生产：v275 `c5c4fd51`@100%（main `05400eaf`），studywam.com 200（www 301 到主域）；两个批改开关仍未设置（关）。回退 #305：`npx wrangler versions deploy 9babf764-8c1a-49b6-8363-3c1f8d7b89f2@100% --name studywam-candidate -y`；再回退 #302：`npx wrangler versions deploy 5450b06d-b7c4-4454-b83d-393e4df8a584@100% --name studywam-candidate -y`（需临时 Workers Scripts Write 令牌）。B/P3 #304、D/P4 #306（叠在 #304 上）已审核、测试通过，按交接 §6 改到对话页须先经用户同意跑 `annotation-marks-driver` 再合并，暂未合并。D1-5 方案见 #303，需用户决定新增持久字段方式（迁移或云端白名单）后才开工。

2026-11-01 13:10 台北（部署记录补记：#290–#300，grokbot 用 Cloudflare API 只读核对）：每次合并 `main` 都由 Workers Builds 自动构建部署，#294–#300 的 7 次 build 全部 success（#290–#293 已在前面条目记过，这里只补版本号便于回退），对应版本如下（时间为台北）。

| PR | main 提交 | Build | Worker 版本 | 上线时间 |
|---|---|---|---|---|
| #290 | `74976a20` | — | v261 `a437d925` | 10-31 20:36 |
| #291 | `ab90249b` | — | v262 `9e7610a5` | 10-31 20:37 |
| #292 | `ced9e25b` | — | v263 `e4dc3ee1` | 10-31 20:55 |
| #293 | `548b0e02` | — | v264 `abbdcaf0-23f9-4ba9-9824-c0a44a46d347` | 10-31 21:20 |
| #294 D1-1 | `f077589b` | `7092755b` | v265 `c916eaaf-d1c8-47f2-8537-4a27042baafe` | 11-01 12:09 |
| #295 D1-3 | `6a560e5a` | `dcfbe3e4` | v266 `a93fa05a-124d-42f2-8222-d11cdad2f013` | 11-01 12:19 |
| #296 D1-2 | `fb56bc70` | `2a42470b` | v267 `eaafaa68-6eeb-4eca-835d-0fcbcd03c990` | 11-01 12:25 |
| #297 D1-3 验收 | `bfacdc78` | `b5915cd4` | v268 `3618964b-ed66-4d0a-ba8c-0d1b8dff02cb` | 11-01 12:35 |
| #298 D1-4 | `015f06a2` | `9c48351b` | v269 `f40b6c1c-6dd8-4eba-91ca-60c71c3b7373` | 11-01 12:47 |
| #299 去竖线 | `6f8c5a8b` | `1b8e9964` | v270 `b7ea668f-1640-4d3f-82dc-087c0091a673` | 11-01 12:54 |
| #300 交接文档 | `4e2ca2d8` | `3a1ff588` | v271 `cd49edda-69d4-4181-84de-6d7f2caac20f` | 11-01 12:59 |

当前生产：v271 `cd49edda`@100%（main `4e2ca2d8`），studywam.com 200；开关 `VITE_ANNOTATION_MARKS`、`STUDY_ANNOTATION_MARKS_ENABLED` 均未设置（关）；产品模式仍 `all_free`。回退到上一版（#299，代码与 #300 相同）：`npx wrangler versions deploy b7ea668f-1640-4d3f-82dc-087c0091a673@100% --name studywam-candidate -y`；撤掉 #299 去竖线：回 `f40b6c1c-6dd8-4eba-91ca-60c71c3b7373`；回到 D1 之前：回 `abbdcaf0-23f9-4ba9-9824-c0a44a46d347`（均需临时 Workers Scripts Write 令牌）。

2026-10-31 晚（用户访谈，体验打磨）：用户决定接下来一个月先打磨现有体验；0016、E11 原子收尾迁移、#261 全部搁置。小修 P1–P4（加载占位、新手访谈搬进老师对话与先摸底、三颗球与全站动效节奏、删除「我自己想出来了」）交给 Codex 等执行者，主 agent 只出「老师批改 + 对话页重做」设计稿。计划见 [`POLISH_2026-10-31_PLAN.md`](POLISH_2026-10-31_PLAN.md)。

2026-10-31 19:21 台北（E11 第 4 批：死信队列接上消费者，#287 → main `68610dea`）：用户 t480u「接上」授权。`wrangler.jsonc` 为 `studywam-candidate-jobs-dlq` 新增 consumer（`max_batch_size` 1、`max_retries` 0、不再设死信队列），#283 的死信收尾代码从此生效；主队列 consumer 配置不变（重试 3 次、间隔 30 秒、死信队列不变）。上线前用 Supabase、Cloudflare 连接器只读核实：`async_job_dead_letters` 表与约束齐全、0 行；两类任务所需列和 `billing_status`=`not_required` 约束都在，**无需迁移**；主队列与死信队列积压均为 0；未结束任务只有 5 条 batch_check（2026-09-07 起 running，provider 已开始、无预扣、无结果），死信到达时也只会标 needs_reconcile 并记人工核对，不退款、不扣费。Codex 实现并补 wrangler 配置断言；Entire 第 1 轮 Code review / Security review 无问题，Slop 2 条低危（注释批次号写成第 3 批；实施记录写「未部署」且漏列第 4 批未完成项），Codex 修复后第 2 轮三项均无问题。定向测试 76/76、`typecheck` 与构建通过（本地构建用占位公开 Supabase 变量），`wrangler deploy --dry-run` 通过。Workers Builds `3a2d5d6e` success → Worker `ff141d79-2f08-4eb3-98d0-e940bfe33e9c`@100%（19:21），对应 main tip `68610dea`；Cloudflare 显示死信队列已有 `studywam-candidate` consumer；studywam.com 200；产品模式仍 `all_free`；安卓无影响。回退：`npx wrangler versions deploy 05e19de1-bf86-46ea-964a-a09063a0bbb7@100% --name studywam-candidate -y`（需临时 Workers Scripts Write 令牌），并删掉 `wrangler.jsonc` 中的 DLQ consumer 项再部署，才能把 consumer 摘掉。仍待用户授权：带预扣、未开始任务的原子收尾 RPC（迁移），本地端到端验收，练习／卡片 running 任务自动收尾。Entire 试用额度剩 $93.95（本轮约 $2.68）。

2026-10-31 18:23 台北（PR 清理轮：#285、#282、#283 上线，#261 暂缓）：用户 t479u 要求处理全部未合 PR；按用户决定由 Entire 自动评审（Code review / Security review / Slop），Codex 修复，合并部署由 bot 完成。每个 PR 先合入 main，`typecheck` 与构建通过（本地构建用占位公开 Supabase 变量）后再跑相关单元测试，最后 squash 合并。三次合并均未改 `wrangler.jsonc`，无 SQL、迁移或新表，产品模式仍为 `all_free`。
- #285（ROADMAP 记录 #284，仅文档）→ main `6f13f438`；Workers Builds `f11e7d56` success → Worker `f8ef20e6-eba4-43a6-8042-f712905a9aa6`@100%（18:00）。
- #282 G1 第 3 批 afterHint → main `1644d0f9`。Entire 第 1 轮 Code review 与 Security review 无问题，Slop 中等：1 条中危（PROMPT_PLAN 记录与实际交付矛盾）、2 条低危（记录引用 /tmp 日志；「v214 兼容」测试手抄旧白名单）。Codex 修复（`8bcd5a99`）后第 2 轮 3 条全部已解决。相关测试 634/634；Builds `4cbfbdb5` success → Worker `bac202cc-e739-4aca-a798-1acccc1e09f7`@100%（18:12）。
- #283 E11 第 3 批死信消费者 → main `f2bf02a6`。代码仍不生效：DLQ 未注册 consumer，只有 `batch.queue` 等于死信队列名时才走该路径。Entire 第 1 轮 Security review 无问题，Slop 小，Code review 5 条：2 条中危（新执行在预扣窗口内被误判失败的竞态；重复的消息校验）和 3 条低危（硬编码 DLQ 名；`billing_status` 未写 `not_required`；未使用的 `terminateUnstarted` 注入点）。Codex 修复前 4 条（`4741739f`）：无回执的 running / needs_reconcile 改为只记人工核对；复用主消费者 `validMessage`；无预扣失败补写计费终态；共享 DLQ 常量并核对 wrangler 配置。另把 integration 测试中过时的路由数断言从 32 改为 33（main 上同样失败）。未使用的注入点保留。合 main 后 Entire 第 2 轮三项均为 canceled、无法重跑，改用 Codex 只读复审，结论为无中高危。定向测试 98/98。Builds `c5763711` success → Worker `fa4f21b2-e5ad-4e09-ad2b-4445d723cb95`@100%（18:23），对应 main tip `f2bf02a6`。studywam.com、/login 均返回 200。回退目标为 #282 版本：`npx wrangler versions deploy bac202cc-e739-4aca-a798-1acccc1e09f7@100% --name studywam-candidate -y`（需临时 Workers Scripts Write 令牌）。死信 consumer 配置、带预扣任务的原子收尾和线上表状态核实仍待用户另行授权。
- #261 云端对话向前兼容 CB1 未合并：改动涉及 IndexedDB 存储与同步，按 AGENTS.md 须网页与安卓双端验收。PR 列出的 6 步安卓真机验收（未知字段只读、全新安装、无 put / 冲突、网页续写、去掉字段后恢复同步、覆盖安装旧 APK）尚未进行，且与 main 有冲突。
- Entire 试用额度从 $100.00 剩到 $96.63（截至 18:23）。

2026-10-31 17:28 台北（队友页浏览器驱动修复上线，#284 → main `e6ad9199`）：仅改 `test/browser/` 下 page / group / cloud 驱动与共用 server/bootstrap、home-page 驱动及文档，未改产品代码。page 驱动改为等待列表行出现「正在回应…」（原判定为测试读取过早，非产品 bug）；group 驱动先展开折叠的记忆分块再验证原文、编辑、删除。本地验证：page 8/8、group 8/8、cloud 3/3、单元 27/27、类型检查通过（未跑完整 verify）。用户 t475u 批准合并部署；GitHub 无 CI 检查、mergeable clean，squash 合入。Workers Builds `1c2b6ebc-2e67-4ca5-9e16-6e014d12c333`（触发器 `5c86e9c3`，`verify:deploy` 含 typecheck:tests）success，17:28:33 结束 → Worker `3353f1b9-8d27-4718-9c94-bf1b4ae9f3fe`@100%（17:28:29），对应 main tip `e6ad9199`；studywam.com、/login 200，前端仍为 `index-ByvMD7De.js`（无前端改动，符合预期）；产品模式未改，仍 `all_free`。回退目标 `8e130f1c-9191-41ed-9c1e-c5e677dd978a`：`npx wrangler versions deploy 8e130f1c-9191-41ed-9c1e-c5e677dd978a@100% --name studywam-candidate -y`（需临时 Workers Scripts Write 令牌）。见 [TEAMMATE_DRIVERS_2026-10-31.md](TEAMMATE_DRIVERS_2026-10-31.md)。

2026-10-31 09:37 台北（SEO 基础上线，#280 → main `6c81fefd`）：新增 `public/sitemap.xml`（/、/privacy、/terms；/login 回首页不收录），线上 https://studywam.com/sitemap.xml 返回 `application/xml`；`public/robots.txt`（User-agent * / Allow / + `Sitemap: https://studywam.com/sitemap.xml`），Cloudflare 托管 robots（内容信号 search=yes,ai-train=no,use=reference）前置合并后仍在，Sitemap 行在其后，未改 CF 设置；index.html title「StudyWAM｜AI 引导做题、追问与讲题检查」+ description、canonical、og:*、twitter:card（og:image icon-512.png）。验证：seo-basics 5/5、定向 93/93、`verify:deploy` 通过；Workers Builds 自动部署 → Worker `dc253c3f-e14f-4d0e-9a36-7715b94d995f`@100%（09:36:59）；studywam.com 200，`product_mode`=all_free。回退目标 `c83489f4-d45e-429f-885f-12c5d234aecc`。见 [SEO_BASICS_PLAN.md](SEO_BASICS_PLAN.md)。

2026-10-30 16:31 台北（老师首答失败修复上线，#273 → main `4fafa303`）：根因——模型给了空 number_line 图被拒后降级显示无意义 alt「x」；模型把 present_choices 写进正文（含畸形 `<present_choices">`），`studyAnswerText` 只认 DSML/invoke/function_calls 故原文外漏；侧栏预览不去 LaTeX。修复：新增 `shared/teacherToolText.ts` 跨流式切分剥离正文工具标签，有效选项转入原 choices 链路（每答最多一张卡）；`cloudflare/api/ai/diagramRepair.ts` 无效图服务端自动修复一次（≤8s，用量并入本轮结算），仍失败则隐藏无意义 alt；侧栏预览清除 LaTeX/标签。验证：相关 94 文件 1432/1432、`verify:deploy` 通过；Workers Builds `a0d36a5c` success → Worker `a61f264b-80c1-41c6-9c36-5c206ecea894`@100%；studywam.com 与 /login 200，`product_mode`=all_free，测试账号化学对话非流式/流式 200，示意图正常、无工具原文外漏。回退目标 `5cac98f3-8e37-4305-b7c2-3097389aab36`。见 [FIRST_REPLY_FAILURE_FIX.md](FIRST_REPLY_FAILURE_FIX.md)。安卓界面随下次打包生效。

2026-10-30（Workers Builds 验证与测试修复，`fix/builds-autodeploy-tests`）：已修复 CAS 时间戳的时区依赖与设置页学习档案的过时断言，新增 `verify:deploy`（类型检查 + 构建）。两个文件在 UTC / Asia/Taipei 下各自单跑均通过（23/23、5/5）；ai-gateway 测试类型错误已修复，该文件 29/29，`npm run typecheck` 四套检查退出 0。用户本地完整 verify 又暴露 Symphony 重载测试不稳定，已将最后有效配置改为不同长度并补断言；该文件连续 10 次每次 8/8、全部退出 0，随后 `typecheck:symphony` 退出 0。Builds 受 20 分钟构建时限约束，构建命令已由主 agent 通过 Cloudflare API 改为 `npm run verify:deploy`（用户提供的完成状态）。用户已手工更新 AGENTS.md，本轮保持原样；未重跑完整 verify。本批仅测试、脚本与文档，未提交或推送；见 [B1 清单与实施记录](BUILDS_AUTODEPLOY_TESTS_FIX.md)。

2026-10-30（主页双栏导航，Codex）：按用户截图和补充说明，进入主页默认收起全局导航，原中间对话列表成为最左栏，右侧为当前对话；菜单临时展开全局导航，书架、我的仍为独立页面。代码与针对性验证完成；61 项相关测试、app 类型检查及 diff 检查通过，未跑完整 verify、构建或浏览器截图。安卓页面随下次 APK 打包生效。见 [HOME_TWO_PANE_PLAN.md](HOME_TWO_PANE_PLAN.md)。

2026-10-30 中午（main 全量上线，含老师线）：用户 11:46 说「上线最新的版本吧」。从 main `cd9bc83c` 用 `generateProductionConfig` + `npm run build`（Workers Builds 的全部 VITE 变量，含 `VITE_TURNSTILE_SITE_KEY`）构建，`wrangler versions upload` → `versions deploy` 100%，版本 `deb4001e-5ffb-46f5-9516-6ddd6b568868`（上一版 `611a342f`）。355d7f6b..cd9bc83c 无 D1 / Supabase 迁移，代码未新增 RPC 或表。上线前全量单元测试 5058/5060：失败两条为 `cloud-backup-cas-sql`（时间戳按本机时区 +08:00 输出，环境相关）与 `support-surface-render` 3903（设置页已有「学习档案」，测试断言过时），均不影响线上；`typecheck:cloudflare` 通过。验收：studywam.com、/login 200；Supabase CAPTCHA 关闭（不带 token 的密码登录成功），Turnstile 小组件域名含 studywam.com，二者不冲突；测试账号非流式、流式（durable 直连）对话 200 有回答，`general` 第一轮带科目指令时老师写出「科目：物理」和标题行（F21）；回复 `productMode: all_free`、`accessMode: site_free`；AI Gateway `studywam` 新增 5 条 deepseek-flash 200；部署后约 10 分钟 observability 54 条事件无错误、无 CPU 超限，tail 无 `ai_gateway_fallback`。临时部署令牌已删除。注意：触发器 build_command 跑 `npm run verify`，上面那条过时测试若在 CI 失败，自动部署会停在构建一步（不会上线坏版本），需修测试。

2026-10-30（今日新功能代码审查与修复）：主 agent 派两个只读审查子 agent 读 F20 / F21 当天合入的服务端与客户端改动，核实后修复：#263 服务端 4 项（同一回答第二次被拒的查错调用把清单覆盖成 failed；partial 且无看不清的题判为整次失败并退款，当天被拒任务换序号重提；提交超时返回 pending；预算 0 不等待）；#264 客户端 7 项（后续轮次隐藏科目行；老师窗格不可见时不计时、不轮询；缺图时带图题提示原图；轮询中途完成不被改回 pending；停止时保留查错与选项；查错卡住显示「再查一次」；切回老师不跳底）。#264 合并前用 `scripts/runTests.ts` 跑全量单元测试，修 `router-host` 两处过时正则后全过。线上仍待用户部署 main。

2026-10-29 深夜（F20 H7 截图打磨合入；云同步向前兼容 CB1 待安卓验收）：用户同意后跑本地完整应用截图（1280 / 390 × 日 / 夜，20 张），发现 8 项问题，#258 修复：去掉老师对话顶上的「老师 | 队友」切换（用户决定）、`general` 不显示学科名、查错清单嵌入样式与「点一道，接着讲」、空状态居中、队友栏顶部间距、等待卡片同宽、手机菜单与新建图标的铅笔滤镜把细线吃成点（关滤镜）、驱动选择器。云端对话向前兼容：用户选 B（只读保护），#261 已开、**待下次安卓打包两边验收后合并**；只对之后打的包有效，0.7.1 仍需升级。见 [CLOUD_FORWARD_COMPAT_PLAN.md](CLOUD_FORWARD_COMPAT_PLAN.md)。另有 teammates-group / cloud / page 三个浏览器驱动打开 `/teammates`（现转到主页），下次获准跑浏览器时一并修。

2026-10-29 晚（F21 科目自动判断全部合入；F20 死代码清理）：K1 #242、K2 #246、K3a + K3b #255（取代 #250）已合。老师对话不再显示科目行，新对话从 `general` 开始，第一轮由老师写出科目并写回会话；从错题重做仍用原学科；`check_homework` 在 `general` 会话里用老师填的学科（会话已有学科时以会话为准），任务 id 不含学科，不改扣费。#254 删除 F20 留下的首页模式切换样式、旧查错报错块与两个无人使用的文件。#255 合并结果全量单元测试 5000/5001（唯一失败为 `combined-service-worker` 并发跑时的资源竞争，单独串行 3/3 通过；`npm test` 本就串行跑该文件），四套类型检查通过。线上仍待用户手动部署 main；本地浏览器截图（1280 / 390 × 日 / 夜）在跑。

2026-10-29 晚（F20 代码全部合入 main，基线测试清零）：F20 主页（#237 H1、#239 H6）、提示词合并（#235 H3）、一个老师对话与查错技能（#252：H2 + H4 + H5 + H4b + H5b，取代 #236 / #238）已合入。H5 核实直播开关默认关、带图回合走队列，故 A11 把查错最终状态存进回复任务结果（无迁移）。用户 10-29 决定：现在上线 main、恢复推 main 即部署、查错两笔都扣、上线时打开 `STUDY_DURABLE_STREAM_ENABLED`（#245 写进 `wrangler.jsonc`）。基线失败 32 项已修（#247 G2，含 #190 引入的识题误走流式 bug；#249 G1，测试模拟跟上 #185 / #220），main 全量单元测试 4915/4915，#252 合并结果 4990/4990，四套类型检查与构建通过。F21：K1 #242、K2 #246 已合；K3a #250 与 K3b 待合。**线上仍是 v214 hotfix（`index-DdoVsnzC.js`），待用户手动部署 main**；安卓 0.7.1 打包的是 v214 时期网页，main 上线后带老师选项 / 查错清单的云端对话在旧 APK 上会校验失败，需要从 main 重新打包。

2026-10-29（F21 科目自动判断，清单）：用户提出科目不必由学生选。老师对话去掉科目行，新对话按「其他（general）」发出，提示词含全部学科要点；老师在标题行前写「科目：…」，客户端写回会话，存储标识符不变；书架 / 历史 / 报告的科目筛选保留。分 K1–K3，K2、K3 一起发布，见 [SUBJECT_AUTO_PLAN.md](SUBJECT_AUTO_PLAN.md)。

2026-10-29（F20 主页：顶部老师、下面队友，做题并进老师对话，清单）：用户决定主页换成队友页式的对话列表，第一行是老师、下面是群聊和队友；去掉「引导做题 / 查找错题 / 聊天」切换，引导做题合进老师对话，查找错题变成老师技能 `check_homework`；侧栏改为 主页 / 书架 / 我的。分 H1–H5 五批（H2、H4、H5 一起发布），见 [HOME_TEACHER_PLAN.md](HOME_TEACHER_PLAN.md)。

2026-10-29（审计五项修复）：新收藏独立保存原题图片；卡片保存使用最新集合，失败保留草稿；远端删题保守保留本机图缓存，避免并发编辑失图；聊天改名同步活动对话。主审合并后 10 份点名测试共 93/93，app 类型检查、新增两份测试严格类型检查、diff 检查通过。无迁移，未跑完整 verify / 构建 / 浏览器或安卓真机；安卓共享代码需下一次 APK 打包。用户本轮授权开 PR、合并和部署，发布状态见 [审计修复记录](AUDIT_FIX_2026-10-29.md)。

2026-10-28（复习可靠保存与防重，`fix/review-chat-recovery-2026-10-28`，接 PR #226）：修复下一项/最终小结保存失败后的恢复、已同步的外部评分重复写入、对话未落盘却返回成功。v1 本机检查点保留最小待写描述和稳定消息编号，失败可见并可重试，已保存评分不重复；数据变化及在途操作完成后协调当前项，保存回执严格验证真实成功与所属对话。相关六份测试 81/81、点名严格类型与 diff 检查通过；未跑完整 verify、构建、浏览器或真机。无迁移，不合并/部署，安卓需下次打包带入；#226 已压缩合入 main，#227 已同步该历史并解决冲突，业务代码保持原修复。见 [清单与实施记录](REVIEW_CHAT_RECOVERY_FIX_2026-10-28.md)。

2026-10-28（复习题目与对话绑定修复，`fix/review-chat-identity-2026-10-28`）：修复删除/外部已评分后刷新时旧题按钮误给下一题记分，以及读取下一项期间切换对话造成串写。按消息与题目的种类和编号校验身份，异步操作核对所属对话与代次；已保存评分的中断复习从下一项继续。新 19 条与原 flow 13 条共 32/32，通过点名模块及新测试的严格类型检查、diff 检查；原 main 反跑新测试有 15 条失败，证明覆盖缺陷。未跑完整 verify、构建、浏览器或安卓真机，无迁移，不合并/部署。安卓需下次打包带入；详见 [清单与实施记录](REVIEW_CHAT_IDENTITY_FIX_2026-10-28.md)。

2026-10-28（额度耗尽提示时机，`fix/quota-notice-after-reply`）：Q1 已完成。最后一轮回复结算后归一化可用额度；聊天、做题、重做及讲题在回复结束后直接于输入位置显示现有提示，回答保留，生成中保留停止入口；补充包、预支、无限额度、未知余额及恢复额度分别处理。指定三份测试 29/29、app 类型和 diff 检查通过；未跑完整 verify、构建、浏览器或截图。无迁移，未合并/部署；安卓共享页面下次打包生效。见 [清单与实施记录](QUOTA_NOTICE_AFTER_REPLY.md)。

2026-10-28（公开隐私政策与用户协议静态页，`cursor/privacy-terms-html-e326`，已变基到含 #223 的 main）：`/privacy` 与 `/terms` 增加不依赖 JavaScript 的 HTML（`public/privacy.html`、`public/terms.html`），供 Google 登录品牌验证抓取。正文按当前已上线的做法写成，写明使用 Google 登录时经 Supabase Auth 收到姓名、邮箱和头像，只用于建立账号和登录，不出售、不用于广告。未上线的自动内容审核没有写入。`docs/legal/` 草稿仍是草稿。F13 第 5 批（律师定稿、注册勾选、页脚链接、未成年人与退款独立页）没有完成。与 #223 的冲突只在本段：服务工作者保留 #223 的 `skipWaiting: true`、`clientsClaim: false` 和 `pwaRecoveryPlugin()`，同时不预缓存这两页，也不把 `/privacy`、`/terms` 换成应用外壳。同一份 HTML 已随 #222 合进 `release/all-free-max-on-v224`。本次只解决冲突，不改生产流量百分比。登录和会话没改。安卓要等下次打包才带上新的服务工作者；直接请求网址不经过已安装的服务工作者。未跑完整 verify。

2026-10-28（PWA 回退刷新恢复，`fix/pwa-sw-rollback-refresh`）：P1、P2 均已由主 agent 审核，并各自本地提交交付。恢复入口内联到主脚本前；新 worker 主动激活但不 claim，启动前已有更新和普通刷新发现的更新自动恢复，正常导航及健康会话显示横幅；资源失败优先用已激活的新 worker，仍有界回退。即使历史缓存 HTML 无恢复入口，浏览器发现并安装本次新 SW 后也会自动激活，后续导航或刷新可使用新 SW 预缓存；发现与安装无固定期限。P2 点名测试 51/51、app/tests 类型与 diff 检查通过；未跑完整 verify、构建、浏览器或安卓真机，未推送/部署。网页与安卓发布前验收待办；见[清单与实施记录](PWA_ROLLBACK_REFRESH_FIX.md)。

2026-10-27（内测全员 Max 能力修复，`fix/all-free-grants-max-capabilities`）：B1 已审核、本地提交完成。`all_free` 下登录用户获得 Max 功能、图片与服务端权限，原无限额度和付款/Gift 暂停规则保留；关闭后恢复真实套餐。17 个点名测试文件 152/152、app/cloudflare/tests 类型与 diff 检查通过，未跑完整 verify、构建、浏览器、安卓真机；无迁移，未推送/部署。安卓共享页面下次打包生效，详见 [修复清单与实施记录](ALL_FREE_MAX_CAPABILITIES_FIX.md)。

2026-10-27（F19 R3 入口和收尾，`claude/review-chat-r3-entry`，基线 R2 `046b04eb`）：侧栏去掉「复习」（剩 老师 / 队友 / 书架 / 我的，到期数挂在老师上）；`/review` 转到老师页并在对话里开始复习。撤掉 F18 U9（复习里的错题跳做题页、复习条、复习里的「我来讲」）和旧检查点恢复。首页、书架、书本页、聊天页、老师的「开始复习」都在老师对话里开始。书架加「到期复习」「已掌握」两个清单，只看和删。老师的选项和学生选了哪个存进对话（新字段 `choices`，本机和云端白名单），刷新后选过的显示「已选」、其他变灰。新测试 12/12，相关 139 个文件 1659 条里 1651 通过、8 条在 R2 上同样失败；三套类型检查、diff 检查、生产构建通过；`npm run verify` 在测试一步退出，4734 条里 18 条失败，与 R2 分支和当前 main 上同样的 18 条一致（没有新增）。R1 已随 #217 合入 main（`71bdb0f6`），R2 已随 #218 合入 main（`b9732e3b`），Review #21–#24 已随 #160 合入 main（`c14d09f7`）。本分支已 merge 这份 main，解决 squash 改写历史后的冲突；#219 仍未合并、未部署。未截图、未跑浏览器。安卓影响：旧版 App 下载带选项的云端对话时那一条同步失败，页面下次打包生效。见 [R3 实施记录](REVIEW_IN_CONVERSATION_PLAN.md)。

2026-10-28 Asia/Taipei（事故：新用户无法注册、老用户无法登录）：Supabase 开着 CAPTCHA，但线上前端包没编进 `VITE_TURNSTILE_SITE_KEY`（线上 `index-DdoVsnzC.js` 无 key），所有登录 / 注册请求不带 token，被 Supabase 以 `captcha_failed` 拒绝（用假账号直接请求 `/auth/v1/token` 复现）。修复：`src/auth/turnstile.ts` 在构建指向生产 Supabase 项目时回落到公开 site key（与安卓 0.7.1 打包的同一个），构建变量仍优先。分支 `hotfix/turnstile-site-key-2026-10-28`。另请在 Workers Builds 补回 `VITE_TURNSTILE_SITE_KEY` 构建变量。

2026-10-26 晚 Asia/Taipei（生产 hotfix：v214 基线 + Google 登录）：Albert 只要 Google、不做 Apple。从生产基线 `a62e555a` / 原 v214 开分支 `hotfix/oauth-google-on-v214`，cherry-pick #212 后隐藏 Apple 按钮（Codex）；分支 PR [#214](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/214) 与 tip 冲突未合进 tip。main tip 仅合 [#215](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/215) 隐藏 Apple（`ec8f1258`）。手动 wrangler 从 hotfix 树部署 Worker **v224** `29931cab-ba24-41af-b1c7-65b88708fc04` @100%（message `hotfix 7af4448d #214 oauth-google-on-v214`）。studywam.com 200，assets `index-B3C3utSe.js`。Apple Developer / Supabase Apple 仍关。回退：`wrangler versions deploy cf917b54-5dc4-42e3-8183-15eb8e8ad21c@100%`。

2026-10-26（F19 R2 对话里的复习，`claude/review-chat-r2-flow`，基线 R1 `aa17edf7`）：老师页对话里可以直接复习。页面放复习卡 / 错题（含图片），学生在输入框作答，老师照规则判断和引导；「会 / 模糊 / 不会」「会了 / 还要练」由学生点，评分用现有保存函数写进原字段（SM-2 不改），保存成功才出下一项。顶部一行「复习 2/5 · 先停」；先停存本机，下次接着来；做完一行小结。老师选项里的「现在复习」直接在对话里开始。复习消息带新字段 `review`，存进本机和云端历史（云端白名单已加）。新测试 13/13，相关 129 个文件 1576 条里 1570 通过、6 条在 R1 上同样失败；三套类型检查与 diff 检查通过。未跑完整 verify、浏览器、截图。安卓影响：旧版 App 下载带复习记录的云端对话时那一条同步失败，页面下次打包生效。见 [R2 实施记录](REVIEW_IN_CONVERSATION_PLAN.md)。

2026-10-26（网页 Google / Apple 登录，`feat/oauth-google-apple`，本地完成）：非管理员登录 / 注册页增加两种登录入口，保留邮箱密码与 OTP，不消耗 Turnstile 验证码；中英提示及禁用 / 取消错误映射齐全。指定 3 份测试文件、补充 2 份 i18n 文件、app 类型与 diff 检查通过。已推送分支并开 PR，不合并、不部署；未跑完整 verify 或浏览器。安卓影响：共享页面下次打包生效，原生 SDK 不在范围，网页 / 安卓真实登录尚未验收。见 [O1 清单与实施记录](OAUTH_GOOGLE_APPLE_PLAN.md)。

2026-10-25 19:01 Asia/Taipei（紧急回退：做题改老师 / F18 之前）：Albert 要求线上暂时回到「做题还没改成老师」的版本。核对 Version History 与部署记录后，切 100% 流量到 **v214** `cf917b54-5dc4-42e3-8183-15eb8e8ad21c`（#195 历史无限，main tip `a62e555a`）——紧挨 F18 U1 #192（v215 `191faa41` /「我来讲」导航合一）之前的一版；未从旧 tip 重新 build。部署 id `10ce47d7`（API Create Deployment，message 记 emergency rollback）。studywam.com 200，assets `index-KrLoRHst.js`（与 #195 一致，已不是 v223 的 `index-DPR2qh0d.js`）。回退前生产 v223 `cc34409d`（#209，main `1870d8cf`）。`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 未改。需要时再切回 v223：`wrangler versions deploy … cc34409d@100%`。详见 bot 结果 `/workspace/rollback-pre-teacher-result.md`。对话内带复习计划页仍待另开。

2026-10-25 17:45 Asia/Taipei（#209 UX 三处修复部署）：#209（思考等待去掉近黑闪条、提示词自称「StudyWAM 的老师」、重做条「退出复习」暂停后回老师聊天）已 squash 进 main `1870d8cf`；手动 `wrangler deploy --keep-vars` 上线（未用 Workers Builds）。生产版本 v223 `cc34409d-00c3-4b0d-97ac-67e3124c9476` 100% 流量；studywam.com 200，assets `index-DPR2qh0d.js`。上一版 v222 `0569f3d2`（#207 polish，main `a3d8e62e`，`index-0Y81YRAz.js`）。`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 均保持原值。功能代码由 Codex 编写；对话内用工具带复习（不进再做一次子页）仍待另开计划。见 [清单](UX_BUGS_TRIAGE_ABC.md)。

2026-10-25（A/B/C UX 修复，Codex，`fix/ux-bugs-triage-a-b-c`，已随 #209 合入并部署）：思考等待去掉黑条 shimmer、对话身份统一老师、重做条「退出复习」暂停后回 chat。点名测试 80/80、app 类型与 diff 检查通过；安卓页面需下次打包。见 [实施记录](TEACHER_UNIFY_PLAN.md) 与 [清单](UX_BUGS_TRIAGE_ABC.md)。

2026-10-25 15:41 Asia/Taipei（#207 打磨部署）：#207（老师名字只在顶部出现一次等 12 处细节）已在 main `a3d8e62e`；手动 `wrangler deploy --keep-vars` 上线（未用 Workers Builds）。生产版本 v222 `0569f3d2-98a3-4fcc-a1a3-a1385b088d4b` 100% 流量；studywam.com 200，assets `index-0Y81YRAz.js`。上一版 v221 `5f4bd6c7`（#204 present_choices，main `578b93b8`，`index-sd2PYCQM.js`）。`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 均保持原值。本轮仅部署，无新功能代码。

2026-10-25 13:12 Asia/Taipei（#204 present_choices 部署）：#204（系统 skill 工具 `present_choices`，老师自决调用，聊天下 2–4 按钮）已 squash 进 main `578b93b8`，手动 `wrangler deploy --keep-vars` 上线（未用 Workers Builds）。生产版本 v221 `5f4bd6c7-bb2c-4cff-88fa-b0e463843cf4` 100% 流量；studywam.com 200，assets `index-sd2PYCQM.js`。上一版 `333308ed`（#202 U10，main `38cad282`，`index-DH65eHSd.js`）。`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 均保持原值。功能代码由 Codex 编写；网页与安卓实际交互未验收。实施记录见 [TEACHER_TOOLS_PLAN.md](TEACHER_TOOLS_PLAN.md)。

2026-10-25（F17 `present_choices`，`cursor/teacher-present-choices-e0d6`）：从取消的 CloudAgent 草稿 `e8c22e98` 接续完成单人老师选择卡接线；随后 squash 合入 main 并部署，见上一条。Free、付费及权益读取失败的回合均可显示 2–4 个选择，点击只发送按钮原文；旧安卓客户端会跳过新事件，下次 APK 打包才有按钮。网页与安卓实际交互未验收。

2026-10-25 09:44 Asia/Taipei（F18 U10 部署）：#202（老师开场提复习 open_review）已 squash 进 main `38cad282`，手动 `wrangler deploy --keep-vars` 上线（未用 Workers Builds，同 #201）。生产版本 `333308ed-3e30-45c9-89de-4bc5fb81b2d7` 100% 流量；studywam.com 200，assets `index-DH65eHSd.js`。上一版 `2109e0e2`（#201 U9，main `b59fe18d`，`index-CC69FZFW.js`）。F18 U1–U10 全部合入上线。

2026-10-25（F18 U10，`cursor/teacher-unify-u10-open-review-81e3`，基线 main `b59fe18d`，#201、#200、#199、#198 已在 tip）：老师页还没开始对话、又有到期复习时，先说「今天有 N 项该复习了」，下面一个「开始复习」。不调模型、不扣额度。对话里老师查到到期复习时，回复下面也有「开始复习」。套餐不含复习时两处都不显示。相关测试 265/265；`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify，未截图。安卓影响：开场句和按钮是页面，下次打包生效；服务端多了一种按钮类型，合进 main 后才会发出，旧版 App 会跳过。见 [U10 实施记录](TEACHER_UNIFY_PLAN.md)。

2026-10-25（F18 U9，`cursor/teacher-unify-u9-review-no-jump-19ab`，基线 main `dbdf1cb8`，#198、#199、#200 已在 tip）：复习里的错题留在老师页重做，顶部仍是一行复习条。讲思路不再打开讲题页，由老师在这一页检查。记完一道错题，下一道错题直接打开；下一张是卡片，或这一轮做完，才回到复习页。相关测试 55/55；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify，未截图。安卓影响：只改页面，下次打包生效。见 [U9 实施记录](TEACHER_UNIFY_PLAN.md)。

2026-10-25（F18 U4，`cursor/teacher-unify-u4-byline-7baa`，基线 main `4c195c3a`，#198 已合入）：做题、聊天、讲题的纸面对话顶部，以及每段老师回复开头，显示同一个老师头像和名字。普通等待写成「{名字} 正在想…」。画图、识题、查资料、翻记忆和老师工具的状态句不变，「思考了 N 秒」保留。气泡样式未改。相关测试 584/584；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify，未截图。安卓影响：只改页面，下次打包生效。见 [U4 实施记录](TEACHER_UNIFY_PLAN.md)。

2026-10-24 晚（F18 U5 / U6 / U7 + 文案收尾，已随 #198 合入 main `4c195c3a`）：讲题检查成为老师技能。服务端新工具 `check_explanation`（引导做题、聊天里由老师自己调用，不问直接做，用量并进本轮结算只算一次，Free 不提供），首页「我来讲」改为快捷方式（带 `explainRequested`），批注画在学生消息上并存进本机和云端历史；侧栏改为 老师 / 队友 / 复习 / 书架 / 我的，首页加「聊天」入口；剩余「讲题检查」文案与帮助页改掉。主 agent 审核：相关 1240 条与 main 对照只有 4 条同样的旧失败，三套类型检查通过；未跑完整 verify、浏览器或真机。旧版 App / 网页下载带批注的云端对话时那一条会同步失败（与 nodeAnnotation 同类），安卓需重新打包。合入时记下的网页实测仍待用户用 Pro / Free 账号看一遍。

2026-10-24 晚（F18 改计划，`claude/teacher-unify-explain-skill`）：用户验收 U1–U3、U8 后指出，想要的是「讲题检查变成老师自己会用的技能」。第二步改写：原 U5（一排四种方式）、U6（讲题结果放进对话）作废，换成 U5 讲题技能·服务端、U6 讲题技能·前端；不问直接做，Free 不提供、老师照常回应，历史记录保留（D-9～D-11）。U7 改为只依赖 U1。只改了计划，未改代码（随后 U5 / U6 / U7 已完成，见上一条）。见 [TEACHER_UNIFY_PLAN.md](TEACHER_UNIFY_PLAN.md)。

2026-10-24 20:18（台北，F18 U1/U2/U8 合并并部署）：#192 U1、#194 U2、#193 U8 squash 合入 main（此前已合 #191 U3、#190 老师工具、#195 历史）。main tip `bddb73dd464c7acea81734fa271f99f4e268c3ec`；Worker 版本 v216 `419c0401-4e97-4bda-8156-b12c72abc121` 承载 100% 流量（Workers Builds 触发器为空，wrangler `--keep-vars` 手动部署，message `main bddb73dd #194+#193 F18 U2+U8`，未等 CI）。部署后 `https://studywam.com/` 返回 HTTP 200，`/assets/index-B1IdsuOe.js` 200，dist 与线上资产 35/35 一致；`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 均保持原值。未改额度与密钥。

2026-10-24（F18 U8，`cursor/f18-u8-teammates-no-teacher`，已变基到当前 main）：队友页列表去掉「老师」。打开页面和 `/teammates?with=teacher` 改为第一个群或第一个队友，没有则现有空状态。建群勾选老师、群里 @老师、私信、联机老师、设置页人设、已存的老师单独对话未改。导航、首页入口和讲题结果沿用已合并的 U1、U2，复习页沿用已合并的 U3。未跑完整 verify，未截图。安卓要等下次打包。实施记录见 [TEACHER_UNIFY_PLAN.md §8 U8](TEACHER_UNIFY_PLAN.md)。

2026-10-24（F18 U2，`cursor/f18-u2-explain-result`，已变基到当前 main）：讲题结果页只显示一次得分和结论，讲对的 / 漏掉的 / 下一步合成一张卡，追问框常驻底部，页标题改为「我来讲」。执行者 grokbot。导航与首页入口沿用已合并的 U1，复习页沿用已合并的 U3。未跑完整 verify，未跑截图。见 [TEACHER_UNIFY_PLAN.md §8 U2](TEACHER_UNIFY_PLAN.md)。

2026-10-24（F18 U1，`cursor/f18-u1-wo-lai-jiang-f932`，已合入当前 main）：讲题移出一级导航，侧栏剩 6 项；首页、结束页、书架错题卡入口改叫「我来讲」。有权益从首页跳到 `/explain` 并带上题目文字；Free 留在首页，按钮下显示 Pro 说明。`/explain` 仍可打开。未改讲题页内部（U2）和服务端。复习页沿用已合并的 U3（顶部不再打开空白题）。未跑完整 verify，未截图。见 [U1 实施记录](TEACHER_UNIFY_PLAN.md)。

2026-10-24（全员无限云端历史，Codex，`codex/history-unlimited-r2`）：完成 Free 正文同步、无限目录翻页、约 50 条安全正文缓存与按需打开、停用 30 条自动清理、持久单条删除；点名 219/219、备份窄回归 62/62 和 app/cloudflare/tests 类型检查通过。主 agent 审核完成，本批本地提交交付，未推送、未合并、未部署，未跑完整 verify、构建、浏览器和安卓真机。固定 Supabase 目录仍需后续数据源核对；当前保留既有存储选择器，新文档小摘要使用 R2 metadata。细节与风险见 [H1 清单与实施记录](HISTORY_UNLIMITED_R2.md)。

2026-10-24（#190 fix4 Start 确认后禁二次要约，`codex/teacher-tools-b1-b4`）：Pro 验收 Start 出确认条后仍再弹 Start/Not now；根因是 consent 回合仍广告 confirm-first 工具并再 signOffer。本批：consent 后从本回合 tools 移除 confirm-first、缓存 already_confirmed、禁止再 yield offer；toolConsent 强制 stream 以保住 soloTeacher。定向测试 111/111、app/cloudflare/tests 类型与 diff 检查通过；代码由 executor 在 Codex/pi-free 均失败后直写（pi-free 记为作者意图）。未 merge、未部署、未改生产流量；生产仍 aa2d6145@100%。见 [TEACHER_TOOLS_PLAN.md](TEACHER_TOOLS_PLAN.md#fix4-start-确认后禁二次要约2026-10-24)。

2026-10-24（F18 U3，`cursor/f18-u3-review-nav`）：复习进行中（active / paused）侧栏和抽屉高亮「复习」，不改路由表。重做准备页的复习条收成一行（第 N/M 项、暂停、跳过；保存成功是这一行里的小字，失败才单独提示并保留重试）。复习页顶部去掉空白讲题入口；列表和播放器里的讲题改叫「我来讲」；「已掌握」默认收起。评分、暂停、跳过、保存成功才往下走未改。定向测试与类型检查见 [U3 实施记录](TEACHER_UNIFY_PLAN.md#u3-实施记录)。未跑完整 verify，未截图，未做安卓真机。安卓影响：只改页面，下次打包生效。

2026-10-24（F18 计划，`claude/teacher-unify-plan`）：用户要求把闲置的讲题检查并进老师，并让做题页、队友页里的老师显示一致。截图核实现状后写成 [TEACHER_UNIFY_PLAN.md](TEACHER_UNIFY_PLAN.md)，分 U1–U10 三步：界面整理、并进老师、复习不跳页。§0 是给 Claude / Codex / grokbot 的写作规则（不写废话和术语）。讲题移出一级导航、侧栏 5 项（老师 / 队友 / 复习 / 书架 / 我的）、队友页去掉「老师」都已由用户确认。只写了计划和截图脚本 `test/browser/teacher-ui-audit-*.ts`，未改功能代码，未跑完整 verify。

2026-10-24（引导对齐 A1，`codex/onboarding-align-teacher-teammates`）：首轮四步改为做题方法、老师是谁、队友是什么、开做；帮助、队友和联机空态补齐认识层中英文说明。定向 31/31、app/tests 类型与 diff 检查通过；Vitest 未安装，指定 npx 命令离线报 `ENOTCACHED`，已用仓库 node:test 跑同三份文件。实现及主 agent 审核完成，本批本地提交交付；未推送、建 PR、合并或部署，未跑完整 verify、构建、浏览器与安卓真机。安卓共享文案需下次打包；见 [A1 清单与实施记录](ONBOARDING_ALIGN_A1.md)。

2026-10-24 16:26（台北，#187 引导对齐 A1 合并并部署）：首轮四步引导重写融入为 做题→老师→队友→开做（不另加第 5 步）；帮助新增「老师与队友」「联机」节，队友页 empty 写明「真人联机 ≠ AI 群聊」；联机不进首轮引导，未恢复全局记忆/摸底/锁死学习计划。PR #187 squash 合入 main `987a60a836fcb3a703e9efe508a5fe97d381bbdc`；Worker 版本 v205 `aa2d6145-06c7-4ac6-b8d1-d0fa5b956465` 承载 100% 流量（wrangler `--keep-vars` 手动部署，未等 CI）。部署后 `https://studywam.com/` 返回 HTTP 200，dist 与线上资产 35/35 一致；`STUDENT_PLAN_ENABLED`、`STUDY_MCP_*` 均保持原值。代码由 Codex 编写；未改额度与轨 B。

2026-10-24（老师工具化 B1+B4 durable 修复，PR #190，`codex/teacher-tools-b1-b4`）：Pro 验收发现回放丢失 stream/toolConsent、job 未转发老师事件及 DSML 可见投影缺口；本批由 Codex 修复，保留老师事件仅直播发送、不写 progress/DB；15 文件 214/214、app/cloudflare/tests 类型与 diff 检查通过。仍需 Pro / Free 网页重验（Chat 与 Solve、确认续跑及无 DSML）；B2 未实现。本分支未 merge、未部署、未改生产流量，见 [durable 接线修复](TEACHER_TOOLS_PLAN.md#durable-接线修复2026-10-24)。

2026-10-24（#190 模型跳过 tool_call 修复，`codex/teacher-tools-b1-b4`）：根因 (E)，模型从未调用洞察却口头编造记录不足与按钮缺失；Codex 收紧 confirm 规则并增加注册/跳过结构化日志与中英意图检测。8 文件 100/100、app/cloudflare/tests 类型与 diff 检查通过；即时流正文不适合追加纠正，未加硬护栏。待合前 Pro/Free 网页重验，未 merge、未部署、未改生产流量；见 [模型跳过 tool_call 护栏](TEACHER_TOOLS_PLAN.md#模型跳过-tool_call-护栏2026-10-24)。

2026-10-24（#190 fix3 服务端确认硬路径，`codex/teacher-tools-b1-b4`）：规则-only 两次仍未触发模型工具调用后，Codex 改为首轮模型前真实 preflight gather+signOffer，直接发送确认 offer 并注入真实 forModel；批量默认10，服务端缓存去重且保留 consent/DSML。八份定向测试107/107、app/cloudflare/tests 类型及 diff 检查通过；主 agent 审核完成，待 Pro/Free 网页重验。仅推送原 PR 分支，未 merge、未部署、未动生产流量/开关/密钥，无迁移；安卓共享服务端行为，实际交互待验。见 [fix3 清单与实施记录](TEACHER_TOOLS_PLAN.md#fix3-服务端确认硬路径清单2026-10-24)。

2026-10-24 16:16（台北，#185 额度改版合并并部署）：Free 改为任意连续 5 小时滑动窗 ≤20 点；Pro（内部 `max`）新购/新礼额度 3000 / 30 天，价格 ¥49.9、功能门控与补充包不变。合并前已在 Supabase（`universal-study-companion`）执行 `supabase_free_sliding_window_v1.sql`（迁移名 `free_sliding_window_v1`，执行前 Free 在途预扣 inflight=0）。PR #185 squash 合入 main `8cbc71f17131ea2b424bd9eff10cb0e29feabf3d`；Worker 版本 v204 `aa6e1b72-f132-42da-83fb-bd80ca792b2d` 承载 100% 流量（wrangler `--keep-vars` 手动部署，未等 CI）。部署后 `https://studywam.com/` 返回 HTTP 200，dist 与线上资产 35/35 一致；`STUDENT_PLAN_ENABLED`、`STUDY_MCP_WIDGETS_ENABLED`、`STUDY_MCP_LEARNING_WRITES_*` 均保持原值，客户端 `VITE_STUDENT_PLAN_ENABLED=true`。代码由 Codex 编写；登录后额度行为未真机验收。实施清单见 [轨 A 清单](QUOTA_REBALANCE_TRACK_A.md)。

2026-10-24（#183 KaTeX CSS 预算修复，`fix/katex-css-widget-budget`）：CSS loader 从共享解析器移至主站公式组件/编辑器，widget 原生 MathML 不再拉入 CSS 与字体；首次公式按需加载与 lazy/Presence 改动保留。widget 构建通过，HTML 473936 字节（462.83 KiB，≤512 KiB），15 份定向测试 218/218、app 类型与 diff 检查通过。代码由 Codex 编写；仅本地提交，未 push / 开 PR / 合并 / 部署，未跑完整 verify、生产构建、浏览器或安卓真机。见 [修复清单与实施记录](KATEX_CSS_WIDGET_BUDGET_FIX.md)。

2026-10-24（前端轻量性能批，`codex/frontend-perf-lazy-split`）：低频学生表面与提示按需加载、公式首次渲染时请求 KaTeX 样式、通用 surface 淡入减负及减少运动下的页面转场覆盖已完成实现与主 agent 审核，按本批一次中文本地提交交付。点名及补充测试 113/113、app 类型与 diff 检查通过；额外 motion 测试 1/2，失败为基线已存在的 LoadingShimmer 动画名单遗漏。未跑完整 verify、构建、浏览器或真机，未推送/部署；安卓影响与差异见 [前端轻量性能清单](FRONTEND_PERF_LAZY_SPLIT.md)。

2026-10-24（F16 S4 同批加载 shimmer）：学生档案 / 引导读取态与聊天等待区已接入令牌样式占位，减少动画时静止；八份定向测试 128/128、app/tests 类型检查通过。保留原有 S4 两提交，主 agent 审核完成，本批追加一次本地提交；未改开关或服务端，未推送 / 开 PR / 部署，未跑完整 verify、浏览器或安卓真机。见 [S4 实施记录](STUDENT_ECOSYSTEM_PLAN.md#s4-1)。

2026-10-24（F16 S4，`codex/f16-s4-student-context`）：服务端「关于这位学生」注入、同班共享块、计划工具和学习查询工具已完成并经 Codex 复核，待审未合。生产服务端开关跟随 S2 的 `STUDENT_PLAN_ENABLED`（生产已由 S2 开启，本轮未改）；客户端 `VITE_STUDENT_PLAN_ENABLED` 默认关闭。七个点名测试 158/158、`typecheck:cloudflare` 和 `typecheck:tests` 通过；未跑完整 verify、构建、浏览器或真机。仅更新文档，未推送、未合并、未部署；安卓影响为共享服务端行为，本轮未改 App 壳或登录 / 存储相关部分。实现与复核记录见 [STUDENT_ECOSYSTEM_PLAN.md §8 S4](STUDENT_ECOSYSTEM_PLAN.md#s4-1)。

2026-10-24 11:51（台北，F16 S3 上线）：#179（onboarding + 学生档案页）与 #180（studentPlan.css 圆角改 `var(--radius)`）squash 合入 main `09985564`；Workers Builds `856407e1-e9ce-43ac-a002-a4bc4e1a7db1` 成功，生产 v200 `a401c2a2` 100% 流量（前一版 v199 `2b0e0ac6`），studywam.com 返回 200。服务端 `STUDENT_PLAN_ENABLED` 仍为 true，客户端 `VITE_STUDENT_PLAN_ENABLED` 默认仍关，用户暂看不到引导/档案页。代码由 Codex 写。

2026-10-24（F16 S3，`codex/f16-s3-onboarding-profile`）：首次六步「认识一下」引导、学习档案设置页、客户端 API 与账号隔离状态已完成，`VITE_STUDENT_PLAN_ENABLED` 默认关闭，尚未开启。已完成定向单元/SSR/DOM 与类型检查；未跑完整 verify、浏览器或真机验收，仅本地提交，不推送、不建 PR、不部署。学段保存复用现有会话刷新，网页和安卓上线前仍需真机验证；S2 的 0015 迁移及生产开关本轮未处理。实施记录见 [STUDENT_ECOSYSTEM_PLAN.md §8 S3](STUDENT_ECOSYSTEM_PLAN.md#s3-1)。

2026-10-23（F16 计划，`claude/stoic-goldberg-v81050`）：用户提出「让老师第一次就完全认识学生，组织学习和计划，帮助通过考试、完成作业」。这一项恢复功能开发，取代 10-22 的暂停决定。计划只写了清单，未改代码：[STUDENT_ECOSYSTEM_PLAN.md](STUDENT_ECOSYSTEM_PLAN.md)。内容是学习档案、考试、任务存进 D1，加上首次引导、开场和摸底、老师每轮看到「关于这位学生」和当前时间、计划工具、选项卡、今天面板、对话后记忆整理（移植 DeepSeek-Bot）、本地通知和日历订阅，分 S1–S9 九批。§3 的 8 个决定用户已全部同意。D-4 改用 OpenRouter 免费模型（每天 1,000 次），管理员页盯每日用量。代码由 Codex、Claude、grokbot 共同完成，见 §5.0 分工表；S1、S2 由 Claude 开工。线上迁移 0015 / 0016 由 grokbot 执行，和开关一样逐项授权。

2026-10-23 事故（安卓 0.7.0-preview 登录不可用）：0.7.0 是第一个带上 10-17 网页登录 Turnstile 人机验证（PR #26）的安卓版，Capacitor App 里验证不通过，用户无法登录；0.6 早于该改动，不受影响。原因：安卓工程当时只在 Albert 的 Mac 上（现已推到 `android/local`），只看网页的审阅没考虑 App；发布检查只核对下载、sha256 和清单，没确认用户能登录；只有单元测试，没有端到端登录测试；`android:verify` 的失败被当成环境问题放过。已加防线：AGENTS.md「Clients」（涉及登录 / Turnstile / CSP / 存储 / service worker / 外部脚本的改动须写安卓影响、两端验证）、[RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md)（安卓硬门槛：全新安装与覆盖升级都要登录、发消息、重启后仍登录；verify 失败须修或逐条说明）、网页登录冒烟 `npm run smoke:login`（缺测试账号时跳过；线上 Turnstile 可能拦自动化浏览器，稳定自动跑需 staging 配置）。Turnstile 与会话的修复另行处理。

2026-10-23（E12 provider 开始合并 RPC，Albert 维护特批）：本地完成 durable 纯文字任务的预留写入、任务开始、账本开始合并为一次原子 RPC，缺函数按 isolate 缓存并安全回退原三步；图片、队友及其他旧路径保持。新增纯增量 `supabase_study_reply_provider_start.sql`，须先由用户授权迁移才有提速收益。50 份定向文件 570/570、Cloudflare/tests 类型与 diff 检查通过；未提交、推送、迁移、部署、访问生产或运行完整 verify/构建/浏览器。实施记录与风险见 [PERFORMANCE_PLAN.md](PERFORMANCE_PLAN.md)「durable provider 开始合并 RPC」。

2026-10-23（E12 durable 直连增量，叠加 PR-C，Albert 特批）：本地完成 stream 原子认领并直接执行、4 秒 Queue 兜底、断线执行托管及即时 thinking；原账务、持久化和 observer 恢复保持。`STUDY_DURABLE_STREAM_ENABLED` 默认关闭，未改配置，是否开启由 Albert 决定。70 文件共 1072 通过 / 3 项本地监听 EPERM，app/tests/cloudflare 类型与 diff 检查通过；预计首字约省 2–4 秒，待实测。未提交、推送、迁移、部署或运行完整 verify；平台存活窗口等风险见 [PERFORMANCE_PLAN.md](PERFORMANCE_PLAN.md) §2.8.11。

2026-10-22（E12 普通回答延迟修复，维护模式下 Albert 单独批准）：本地完成新任务直接提交、当前会话按 key 读取、普通提交独立查询并发、答案准备并发及单飞进度写入。计费围栏顺序保持，无迁移；82 个相关测试文件共 1041 通过、3 项 Worker 集成测试因本地监听 `EPERM` 无法运行，app/tests/cloudflare 类型与 diff 检查通过。未提交、推送、部署、访问生产或运行完整 verify；实现、收益推算与限制见 [PERFORMANCE_PLAN.md](PERFORMANCE_PLAN.md) §2.8.11。

2026-10-22（Review #21–#24，`fix/review-21-24`）：维护修复四项已在工作区完成：旧搜索来源元数据按客户端摘要验证后规范化保存；图片 finalize 失败保留对象和预留供重试；监听付款失败补 best-effort 审计和安全诊断；取消状态冲突返回 409 并刷新订单。点名测试 104/104、app/cloudflare/tests 三套类型检查及 diff 检查通过。无迁移与配置变更，未部署。2026-10-27 已并入当前 main，四项修复保留。详见 [REVIEW_21_24_FIXES.md](REVIEW_21_24_FIXES.md)。

2026-10-22（Review #20 / #25，`fix/review-20-25`）：修复 D1 模式下注销被「已结算但未发布」的识别页卡死（每次 503）的问题，并给 ask-claude、app-settings、manual-payment、check-usage 加请求体上限（超限 413）。保留未解决计费阻塞、付款凭证大小兼容与双语文案。相关测试 241/241、四套类型检查通过；Node 24 全量 `npm test` 4188/4192，剩余 4 项在 main 上同样失败（本机时区、浅克隆缺历史提交、组件构建摘要、symphony 环境），与本批无关。无迁移，未部署。详见 [REVIEW_20_25_FIXES.md](REVIEW_20_25_FIXES.md)。

2026-10-22（Jev 整页批改首过，默认关闭）：产品决定本批之后暂停 StudyWAM 功能开发，之后只做生产修复。整页找错题可以选 TypeSafe Jev 1.14（`jev-preview`）做首过；`JEV_BATCH_CHECK_ENABLED` 在仓库里是 `false`，缺 `TYPESAFE_API_KEY` 或调用失败时仍走原来的 deepseek。未改线上密钥或变量，未部署。见 [JEV_BATCH_CHECK_2026-10-22.md](JEV_BATCH_CHECK_2026-10-22.md)。

2026-10-22（E12 维护修复，队友后台回合延迟）：队列回合不再占用消费者轮询同队列的子任务，改为一次状态查询、未完成 2 秒后续跑，重跑复用原任务 ID；Durable Object 房间轮询不变。增加持久化 30 分钟等待上限。定向测试 20/20、CJK 3/3、两套类型检查通过；29 份现有回归文件中 28 份通过，客户端组件的 6 项因共享 Vite 缓存只读失败。详见 [PERFORMANCE_PLAN.md](PERFORMANCE_PLAN.md)「队友后台回合队列延迟修复」。本地完成，未提交、未上线，未跑完整 verify/构建/浏览器。

2026-10-22（#155 部署被 verify 挡住）：`8e2afe0d` 已在 main，Workers Builds 因学习回合结算重放测试仍按「一次调用最多失败两次」断言而失败，部署未发生。该错误文案是瞬态传输失败，有界重试到第三次成功是 #155 的预期行为；永久结算失败仍不重试。测试改为耗尽 3 次后保持 `finalization_pending`，下一次重放用同一 reservation key 结算成功。点名三文件 87/87，Cloudflare/tests 类型检查与 diff 检查通过；未跑完整 verify。合入该修复后才会重新跑 verify 并部署 #155。详见 [BATCH_CHECK_RELIABILITY_2026-10-21.md](BATCH_CHECK_RELIABILITY_2026-10-21.md) 末尾实施记录。

2026-10-21（整页批改可靠性，`codex/batch-check-reliability-2026-10-21`）：本地实现待父 agent 审核。计费幂等 RPC 对瞬态错误做有界短退避，并把安全 RPC/数据库/账本诊断保留到包装异常和批改日志；提交预扣与 Cloudflare worker 共用 medium + 32,000 输出配置，明确关闭空输出/截断的模型内重试。点名测试 160/160、新增 TS 测试复跑 5/5、Cloudflare/tests 类型检查与父 agent 执行的生产 build 通过；未调用模型、查线上数据、部署或运行完整 verify。同题 high/medium 的人工标注质量对比尚未测；调查边界、SQL 幂等依据及指标步骤见 [BATCH_CHECK_RELIABILITY_2026-10-21.md](BATCH_CHECK_RELIABILITY_2026-10-21.md)。

2026-10-21（账号删除与对话读取审查修复，`codex/fix-account-conversation-review-2026-10-21`）：代码验证完成，未合并/上线。到期封禁清理在初读与重读时均跳过正在删除的账号；pending recognition 返回稳定 503；封禁重读保留完整字段；无效旧会话文档在 GET/PUT 显式返回 503，不能被覆盖。七个点名测试报告 54/54 通过，Cloudflare/tests 类型检查与 diff 检查通过。未访问线上日志或改动线上数据；详见 [REVIEW_FIXES_2026-10-21.md](REVIEW_FIXES_2026-10-21.md)。

2026-10-20（F14 第二段 2c，`codex/c3-materials-contract`）：书本资料与 R2 生命周期的 D1 存储契约已在本地完成，修正迟到账号清扫的活 Auth marker 阻塞；真实 Postgres/SQLite 对照与定向回归共 350 个唯一用例通过，Cloudflare/tests 类型及 diff 检查通过。账号注销/封禁 D1 接线、识别跨库计费和上线迁移分别留 2e/2d/授权后的发布步骤；未执行线上动作。详见 [D1_MIGRATION_PLAN.md](D1_MIGRATION_PLAN.md) §9 第二段 2c。

2026-10-20（F14 第二段 2d、2e / C4，`codex/c4-recognition-lifecycle`，本地待审）：识别状态在 D1、scan 费用仍以 Supabase ledger 为权威；账号 fence、旧 S 写门禁和固定 15 表复制/核对/反向工具已写入分支。上线 DDL、容量与 REST 预检、冻结排空、复制、切换持久 `active_source` 和 Worker 变量都需分别授权；本记录不表示已发布。详见 [D1_MIGRATION_PLAN.md](D1_MIGRATION_PLAN.md) §9 第二段 2d、2e。

2026-10-20（F15 H2 补充 / C2，`codex/c2-teammates-history-backfill`）：队友 segment 文本在确认提交后进入历史索引；roster/head 不索引。旧对话补索引脚本已完成本地分页、R2 字节与文档校验、revision 防回退及计数/失败退出的定向验证。线上仍待 H2 迁移、索引开关与回填各步骤单独授权；回填期间须冻结实时索引写入并在失败后保持冻结重跑。见 [TEACHER_HISTORY_PLAN.md](TEACHER_HISTORY_PLAN.md) H2 补充。未执行线上回填。

2026-10-20（F15 H3 / C1，`codex/c1-room-history-index`）：联机房间的真人及 AI 文字消息按当前真人成员追加到各自的 D1 历史索引；省略较早讨论时，有 `history_search` 的老师先搜索。代码受 H2 开关控制，房间历史在房间删除后保留。点名四文件首轮 93 项中 2 项新断言失败，修正后定向复跑 58/58，Cloudflare 类型检查与 diff 检查通过；未跑完整 verify。上线仍待 H2 的 D1 迁移、生产开关逐项授权，双账号真机搜索待验；见 [TEACHER_HISTORY_PLAN.md](TEACHER_HISTORY_PLAN.md) H3。

2026-10-19 晚：**F14 第一段学习记忆已切到 D1**（T2）。D1 `studywam-candidate-study`（`YOUR_D1_DATABASE_ID`）；绑定 PR #126（`4bdc5fff`），#127 修好构建后 19:29 上线（`237aa1ac`）；19:36:22 readonly（`58c49729`）→ 复制 11 条（9 条有效）、核对 identical → 19:38:59 切到 d1（`5f5b2886`），冻结约 2 分 37 秒；增、改、删、撤销、读取都通过。详细记录与回滚步骤见 D1_MIGRATION_PLAN §9 第一段第 3 批。待办：删临时 API token、查 `/api/conversations` 间歇 500。

2026-10-19：F14 第二段改为 **C1 学习领域整体搬迁**（用户决定，见 D1_MIGRATION_PLAN §5.0）；第一段学习记忆代码已合并（#100、#102），上线第 1 步（建 D1 + 绑定）由用户授权后交 Codex / Grokbot 执行。新反馈与任务见 [CODEX_TASKS_2026-10-19.md](CODEX_TASKS_2026-10-19.md)。T3 私问身份与数学格式已完成并建 PR #123；T4 图表失败卡和联机手动重画已在 `codex/t4-diagram-fallback` 实施并通过点名验证，待真机验收。T5 曲线图第 1–5 条已在 `codex/t5-plot-reliability` 实施，待父审核及真实模型/真机验收；第 6 条自动重画暂缓，上线后按失败率再决定。

2026-10-19（T5 曲线图可靠性，`codex/t5-plot-reliability`）：单字母自变量保留原式、自动横轴名，有限采样稀疏时有界收窄定义域；中英提示词引导离散读数用点列。长标签原有裁剪加回归保障，`1/x` 断线和高频拒绝保留。六个点名文件最终 86/86、app/cloudflare/tests 独立类型检查及 diff 检查通过，首轮失败与定向复验见 [CODEX_TASKS_2026-10-19.md](CODEX_TASKS_2026-10-19.md) T5 实施记录。未查询生产日志、调用付费模型、运行完整 verify/构建/浏览器；做题、聊天、联机真实输出及手机/iPad 显示待验收。

2026-10-19（T4 图表失败可见性与联机重画，`codex/t4-diagram-fallback`，依赖 T3 PR #123）：无 alt 的闭合失败图保留安全失败卡并可经 canonical 历史往返；中英提示词和老师/同学图表规则明确 plot 变量、标签、定义区间及不能空说“看图”。联机 open 房间失败卡可将针对当前 AI 的重画请求追加至草稿并聚焦，不自动发送，保留已有文字和附件。七个点名文件最终 85/85，app/cloudflare/tests 独立类型检查及 diff 检查通过；首次失败和定向复验见 [CODEX_TASKS_2026-10-19.md](CODEX_TASKS_2026-10-19.md) T4 实施记录。未查生产日志、未调用付费模型，真机需双账号检查合法图/失败卡、断线和草稿附件。父已审核，未合并/部署；未跑完整 verify、构建或浏览器。

2026-10-19（T3 私问身份与数学格式，`codex/t3-private-ask-persona`）：同学私问以同伴身份发起，只用讨论中的真实姓名或 my friend / my classmate 指称学习者；老师私问时保留教师身份，用真实姓名或中性 the learner。对过往话语、尝试和讲解的转述只能使用讨论里的真实细节，当前回合仍可给出新解释；`ask.text` 数学使用 `$...$` 行内分隔符和有效 JSON 转义。三份点名测试首次 32/32；历史事实约束收窄后首次队友测试因断言大小写失败，调整后 13/13。Cloudflare 类型检查和 diff 检查通过。未调用付费模型，未跑完整 verify。代码待父审核及双账号真机确认私聊称呼和公式显示；实施细节见 [CODEX_TASKS_2026-10-19.md](CODEX_TASKS_2026-10-19.md) T3。

2026-10-19（联机连续追问，`codex/room-teacher-continuity`）：修正原「只看同一真人上一句」导致老师在无点名连续追问后消失的问题；同人较早点名可跨未点名句及队友回答继续继承，明确改叫或真人 / 所有人点名结束链。纯逻辑与 RoomCore 实际 `say` / `alarm` 回归已覆盖；指定四文件 93 项及三套独立类型检查通过，未跑完整 verify、构建或浏览器。PR #121 待合并及两账号真机验收，未部署；细节见 [ROOM_TEACHER_CONTINUITY_CODEX.md](ROOM_TEACHER_CONTINUITY_CODEX.md)。

2026-10-19（线上配置与 main 对齐，`fix/wrangler-config-parity-2026-10-19`）：核对线上 Worker 与 main 的差异。线上比 `wrangler.jsonc` 多出的 `R2_NOTEBOOK_MATERIALS` 桶和 `WEB_SEARCH_ENABLED`、`NOTEBOOK_STUDY_ENABLED`、`CONVERSATION_SEARCH_METADATA_ENABLED`、`STUDY_MCP_WIDGETS_ENABLED`、`STUDY_MCP_LEARNING_WRITES_MODE` 五个开关**不是从 main 丢的**：`wrangler.jsonc` 从来没写过它们（只有 a1e72438 留的「F11 remains off」注释）。2026-10-14 组合发布起，Workers Builds 的部署命令先跑 `docs/verification/combined-release-2026-10-14/build/generateProductionConfig.ts` 补桶，再用 `--keep-vars --var …` 传开关，所以每次从 main 自动部署（含 10-19 10:31 的 #119，版本 a6ca1bf3）都带着它们。隐患是 `npm run deploy:candidate` 手动部署会把它们去掉。本次把桶和五个开关按线上现值写回 `wrangler.jsonc`（值不变、线上行为不变），更新过期注释，新增 `test/wrangler-production-parity.test.ts`。另查 10-05 以来 main 的删除与合并冲突解决：删掉的书本 AI 课堂（3d3b4344）、旧队友设置（758b866f）、验收截图（f0223175）、联机每人每房 100 张图上限（e01745fa，ROOM_COMPOSER_PLAN 写明移除）均为有意；联网搜索 30 次/天、书本学习、对话搜索元数据代码都在 main，未发现意外丢失。部署命令里的生成脚本和 --var 仍可保留（与本文件不冲突）；CONTINUE.md 记的 `WEB_SEARCH_ENABLED:false` 已过时，线上是 true。

2026-10-19（讲题 Stop 恢复竞态）：恢复测试等待 Stop 的可见取消回执后再读取快照，避免检查请求完成与 tombstone 写入之间的时序竞态；延迟复现原断言失败，修复后延迟与正常路径均通过。实施记录见 [EXPLAIN_STOP_CI_RACE_2026-10-19.md](EXPLAIN_STOP_CI_RACE_2026-10-19.md)。

2026-10-19（#110 F6 聊天底部可见性，`codex/f6-chat-footer-clearance`，依赖 F3 PR #116，前序 F1/F2 PR #114/#115）：队友与联机日志里的“回到最新内容”按钮改为正常流独立占位；footer、附件/排队、输入框和后续内容变高时，原本跟随的消息继续贴底，用户上翻保持位置。四个点名文件39个唯一用例、app/tests独立类型检查和diff检查通过；测试夹具失败均已记录并仅重跑受影响文件。待父审核建PR及用户手机/iPad键盘、安全区、慢图/公式真机验收，未合并/部署；未跑完整verify、构建或浏览器。详见 [CODEX_FIXES_2026-10-19.md](CODEX_FIXES_2026-10-19.md) F6实施记录。

2026-10-19（#110 F3 第2–3步，`codex/f3-round-poll-budget`，依赖 F2 PR #115）：队友回合提交与状态查询改为30秒时间片、单次最多10秒；暂时性失败延迟恢复同一任务ID，终局拒绝/失败照旧，联机共享任务端口同步兼容。7个点名文件首轮92项通过，app/cloudflare/tests独立类型检查与diff检查通过；后续窄修定向复验见 [CODEX_FIXES_2026-10-19.md](CODEX_FIXES_2026-10-19.md) F3实施记录。真实线上请求日志尚缺，不能确定用户反馈的具体根因；未合并/部署，未跑完整verify、构建或浏览器。

2026-10-19（#110 F2 队友图文排队，`codex/f2-image-only-queue`，依赖 F1 PR #114）：只图与图文队列已贯穿图片存储、canonical 历史及 server/browser 两路径；停止/撤回/未送达失败完整并入后来草稿，超额草稿保留并在发送前拦截，已送达不重复恢复。忙时可选图，普通发送也分离冻结草稿，账号/会话切换取消旧延迟发送；保留 #111 身份/语言规则与只读私聊。55个点名唯一用例最终通过（含10项真实挂载），app/tests 独立类型与 diff 检查通过；未跑完整verify、构建或浏览器。待父审核建PR及手机/iPad慢网、停止/撤回和只图真机验收，未合并/部署；范围与首轮失败/定向重跑见 [CODEX_FIXES_2026-10-19.md](CODEX_FIXES_2026-10-19.md) F2实施记录。

2026-10-19（#110 F1 正文字号，`codex/f1-body-text-scale`）：阅读正文已按0.92 / 1 / 1.15统一缩放字号与固定行高；做题、聊天、讲题批注、队友/联机预览和书本对话覆盖及继承已检查，按钮/标签/元信息和移动输入16px保护保留。79个点名用例最终通过，app/tests独立类型检查与diff检查通过；未跑完整verify、构建或浏览器。代码待父审核建PR及用户三档字号×日夜真机验收，未合并/部署。范围和真实首轮失败/定向重跑见 [CODEX_FIXES_2026-10-19.md](CODEX_FIXES_2026-10-19.md) F1实施记录；剩余项执行见 [CODEX_FIXES_EXECUTION_2026-10-19.md](CODEX_FIXES_EXECUTION_2026-10-19.md)。

2026-10-18（全部做题与聊天选图预上传，`codex/study-image-preupload`，先合 #106）：完成普通聊天、做题首页/追问/重做、批量找错题、队友群聊/做题页队友和讲题的即时本地缩略图、准备模糊转圈、24 小时临时 R2 草稿与传输引用。上传失败保留输入和附件可重试，canonical 历史仍保存原图；临时输入不改变 P4 套餐，不提前调用模型/扣费。联机缩略图也按截图补齐模糊与居中转圈。仅做 app/tests/cloudflare 独立类型检查和 diff 检查，未运行测试、构建或浏览器；手机/iPad、慢网/断网/切账号及真实问答待验收。无迁移、无生产配置/读写或部署；#104/#105 已合并，Worker 部署状态未核实。实施记录见 [STUDY_IMAGE_PREUPLOAD_CODEX.md](STUDY_IMAGE_PREUPLOAD_CODEX.md)。

2026-10-18（联机选图后提前上传，`codex/image-preupload`）：按 [IMAGE_PREUPLOAD_CODEX.md](IMAGE_PREUPLOAD_CODEX.md) 完成选图/粘贴即准备与上传，显示压缩/上传/就绪/失败及单张重试；全部就绪且连接 open 时直接发送图片 ID。准备期间可继续输入、语音和删除，换房/换账号/关闭隔离旧操作，沿用套餐与 cap/remember 规则。app/tests 独立类型检查与 diffcheck 通过；本会话未授权新增或运行测试，已适配原有旧行为用例但未执行，真机交互待验收。其他学习入口继续由后续通用临时图片引用批次处理；本批没有迁移或部署。

2026-10-18 夜（联机 PR B）：#104 联机图片已合并（`ce5b4839`）；`codex/room-mention-follow-up` 完成联机 @ 跟进及每位成员自己的 AI 上限设置，#105 已合并，Worker 部署状态未核实。只继承同一真人上一句，老师可在房主离线 / 安静时跟进；默认 15、整数 1–200 或不限（仍受全房 60 次），全房提示按主人和滚动小时持久去重，前端等待广播确认并处理失败回滚。精确 7 文件最终 121 项、app/tests/cloudflare 独立类型检查与 diff 检查通过，未跑完整 verify；无迁移、无线上读写、未部署，Worker 版本未核实。实施记录见 MENTION_FOLLOW_UP_PLAN §7 PR B；两账号真机待验收。

2026-10-18 夜（交接）：剩余工作交给 Codex，清单见 [CODEX_HANDOFF_2026-10-18.md](CODEX_HANDOFF_2026-10-18.md)：联机发图 PR、D1 学习记忆第 2 批 PR 与第 3 批上线（需授权）、D1 第二段、联机 @ 接着回答（PR B）、部署记录。#99、#100 已合并。

2026-10-18 晚（今天合并的 PR 与新路线）：
- 已合并：#92 修复 `main` 构建（设计规范测试与 `typecheck:tests`）、#93 设置「外观」（[APPEARANCE_SETTINGS_PLAN.md](APPEARANCE_SETTINGS_PLAN.md)）、#94 平板成员抽屉避开安全区、#95 + #97 记忆页分区分块与两个开关（[MEMORY_PAGE_REDESIGN_PLAN.md](MEMORY_PAGE_REDESIGN_PLAN.md)）、#96 群聊「回到最新内容」与联机语音输入（[ROOM_COMPOSER_PLAN.md](ROOM_COMPOSER_PLAN.md) PR 1）。部署后的 Worker 版本待记录。
- 联机发图已完成代码与限定验证，待审核建 PR / 合并：ROOM_COMPOSER_PLAN §6 PR 2，分支 `codex/room-images`，保留 `a33de35a` 快照祖先；136 项相关测试、app/tests/cloudflare 类型检查通过。上传者登记与补偿清理、重连图片 ID、上传中草稿保护已补齐；未部署，真机验收待做。
- 进行中：@ 接着回答——没 @ 时上一轮被 @ 的人优先、可不开口，老师同样适用，联机房主可调整「别人的消息每小时最多 15 次」并在用完时提醒全房间；做题页队友栏改为 @ 提示，修复服务器回合无法停止（清单待写）。
- **新路线 F14**：学习记忆与学习记录从 Supabase 迁到 Cloudflare D1，计划见 [D1_MIGRATION_PLAN.md](D1_MIGRATION_PLAN.md)；先学习记忆，后学习记录。每一步上线（建库、绑定、变量、复制线上数据）都要用户授权。
- **暂缓**：Supabase 完全退役（账号、付款、其余表），路线见 D1_MIGRATION_PLAN §8；Google Drive 备份（只做用户自己 Drive 的导出备份，不做主存储），需要时另写计划。

2026-10-18 16:40（台北，PR #82、#71、#83 合并后自动部署）：用户决定只合并 #82（包含 #72–#81 全部提交，GitHub 已自动将 #72–#81 标为已合并，分支保留）和 #71。#82 合并提交 `230eb302b1d183a896bc997d448c3c165cbd7e61`（16:05），#71 合并提交 `b87bf7b5f904ea5d0c379747b38928e076801b48`（16:10）；这两次 Workers Builds 均因 `test/design-tokens.test.ts` 2 项失败（`src/multiplayer/multiplayer.css` 字号 11px、字面量 50% 圆角）而失败，线上一直保持旧版本 `1ebcfabc`，未受影响。修复 PR #83（字号 12px、圆角改 `var(--radius-own)`）经用户授权后合并，提交 `ffb1f2b74beb0c9800656caf4a1ab45a9ff1f905`（16:30），构建 `54c1ab32` 成功，Worker 版本 `3ae77611-a19a-4fd8-bd09-71b7612566f2`（#142）16:40 起承接 100% 流量。Durable Object：绑定 `MULTIPLAYER_ROOMS` → 类 `MultiplayerRoom`（SQLite，命名空间 `studywam-candidate_MultiplayerRoom`），迁移标签 `v1-multiplayer-rooms` 已生效。数据库：#78 的 `supabase_multiplayer_rooms.sql` 线上已执行——4 张表 `multiplayer_rooms` / `multiplayer_room_members` / `multiplayer_blocks` / `multiplayer_reports` 均在且启用 RLS，13 个联机函数均在，anon / authenticated 无表或函数权限；本次未执行任何 SQL。部署后检查：首页 200，未登录 `POST /api/ask-claude` 返回 401。部署命令未改（`WEB_SEARCH_ENABLED:true`）。回滚：`npx wrangler rollback 1ebcfabc-238a-4b64-95bf-96c4a671672b`。待办：按 `LOCAL-VERIFICATION.md` 第 19 节做两账号真机验收；举报处理 SQL 只在有举报时手动使用。

2026-10-18（队友回合后台完成 + 联机）：见 [MULTIPLAYER_PLAN.md](MULTIPLAYER_PLAN.md)。用户决定：直接做服务器跑整轮（B）；联机对所有人开放、只有房主的老师、真人 2–4 位每人最多带 2 位队友；保留期限与监管待定。B 分 5 批，不需要迁移和配置变更；**B1–B3 已完成**：回合调度状态机、请求组装、回合对象格式；B3 加上服务端接口 `/api/teammate-rounds` 和队列执行器，回合存 R2，按回合主人复用原有准入与计费，不迁移、不改配置。全部账号可用（用户确认）。**B4 已完成**：发送即交给服务器，离开或关掉 App 也会跑完，回来自动合并；服务器不可用时退回浏览器自己跑。**B5 已完成**（定时清理与卡住回合重排、真机验收见 `LOCAL-VERIFICATION.md` 第 18 节）。**B 全部完成**，待真机验收。用户决定：联机房间 Max 保留 90 天、免费 7 天，不做监管。**联机第 2 批已完成**（房间、邀请码、成员、举报、屏蔽、过期删除；接口 `/api/multiplayer-rooms`），**合并前需先在线上执行 `supabase_multiplayer_rooms.sql`**。迁移已执行。**第 3 批已完成**（每个房间一个 Durable Object：WebSocket、票据、消息编号与补发、在线状态、清空；`wrangler.jsonc` 已获授权新增绑定）。**第 4 批已完成**（房间里的 AI 按主人账号发言和计费，只有房主的老师，额度用完只影响自己的 AI，联机关闭记忆工具，状态块只发给主人）。**第 5 批已完成**（队友页「联机」一节：建房 / 加入 / 邀请链接、房间页、成员面板、举报与屏蔽、联机记忆合并）。**第 6 批已完成**（复查补上「别人的消息扣我的额度」上限：每位成员的 AI 因他人消息每小时最多 15 次；`LOCAL-VERIFICATION.md` 第 19 节真机验收与举报处理 SQL）。**联机全部完成，待真机验收。**

2026-10-18（联机真机反馈）：用户实测后提出 10 项问题，调查与决定见 [MULTIPLAYER_FOLLOWUP_CODEX.md](MULTIPLAYER_FOLLOWUP_CODEX.md)（T1–T10，交给 Codex 实施）：邀请码复制、成员面板浮层、@ 选人、队友安静开关、面板显示老师、离线成员规则、联机上下文封顶（费用）、平板父子页面、私聊图片破图（iOS IndexedDB Blob）、「没说完」提示词复查。 T1–T9 已完成（T1+T2+T8 见 MULTIPLAYER_PLAN.md「真机反馈修复 T1+T2+T8 实施记录」），等待真机验收；T10 不用改。

2026-10-18（截图清理触发器）：线上一直缺 `payment_orders_schedule_proof_cleanup`，被拒和过期订单的付款截图从未标记到期，定时维护（每 10 分钟）也就不会删除；审核通过的订单由应用当场删除，不受影响。单独抽成 `supabase_payment_proof_cleanup_trigger.sql`（不重跑旧的 release_closure），第 1 部分只影响以后的状态变化；第 2 部分回填已关闭订单为可选，执行后下一次维护会删除这些截图且无法恢复，由用户决定。

2026-10-18（线上约束对照）：导出线上付款与计费表的约束、索引、触发器，与仓库脚本逐条对照。只在线上存在的 6 条补进 `supabase_payment_prod_constraints_sync.sql`（订单号格式、币种格式、状态取值、拒绝理由长度、免费额度上限、加油包唯一索引）；其中加油包索引和订阅索引是同一个缺陷（把 rejected 算作进行中，一次被拒后永远买不了加油包），本脚本一并修正，需要在线上执行。反向：仓库里有、线上没有的是截图清理触发器 `payment_orders_schedule_proof_cleanup`（`supabase_payment_release_closure.sql`），按 docs/BUILD_RECOVERY_2026-09-28.md 不要整份重跑旧文件，是否单独补由用户决定。

2026-10-18（付款下单 `payment_rpc_failed`，已修复）：线上有一条仓库外加的唯一索引 `payment_orders_one_active_subscription_per_user` 把已拒绝（rejected）订单算作进行中，一笔被拒后该账号再也建不了单。PR #64 先补上数据库报错日志（`[payment] rpc failed`）定位到 23505；用户执行 `supabase_payment_active_order_index_fix.sql` 去掉 rejected，PR #65 让撞索引时按已有订单提示。另发现线上还有仓库外的检查 `payment_orders_order_id_format`（`^MSC-[0-9]{6}-[A-Z2-9]{6}$`，与代码一致）；这类线上直接加的约束应补进迁移脚本，避免再次出现「代码看不到的规则」。

2026-10-18（AI 上下文与成本任务 C，分支 `claude/context-teammates-c-2026-10-18`，含 B 的提交，需先合 #62）：队友讨论区改为「已归档摘要 + 最近原文」，超过 9 万字符时一次归档最旧的一批；请求 JSON 共享部分在前、角色资料在后。合成 200 条群聊里同一角色连续两轮开头相同的比例 14.7% → 77.8%，每轮请求约 47.7 万 → 5.7 万字符。无迁移。记录见 [CONTEXT_COST_PLAN.md](CONTEXT_COST_PLAN.md) 任务 C。

2026-10-18（AI 上下文与成本任务 B，分支 `claude/context-history-b-2026-10-18`）：做题和聊天每轮只发第一条题目、旧对话摘要和最近约 3.2 万 token 原文；摘要走新接口 `/api/context-summary`（flash、关思考、800 token、按量计费、失败全退）；旧图片只留最近两条；输出上限按模式 64K / 64K / 48K。合成 100 轮对话每轮历史从约 20 万降到约 4 万 token。无迁移。记录见 [CONTEXT_COST_PLAN.md](CONTEXT_COST_PLAN.md) 任务 B。

AI 上下文与成本任务 A（基线 `main 82b28c8`，分支 `codex/context-prefix-cache-a`，已推送草稿 PR #61）：固定角色、联网与记忆工具说明移到学生记忆和笔记本内容之前，合并队友重复规则。原候选完整测试 3691 项、四套类型检查通过，同步最新 main 后专项再次 25/25 通过；verify 在生产构建阶段因缺少前端 Supabase 配置退出 1，用户随后批准不等待完整 verify，按独立非 main 分支交付；草稿 [PR #61](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/61) 已创建；已保留并同步 main 新增的审计记录。真实缓存比例与回答质量未测。B、C 等 A 合并后另起 main 分支。计划、离线对比与外部配置要求见 [CONTEXT_COST_PLAN.md](CONTEXT_COST_PLAN.md)。

2026-10-17（全量审计，记录见 [AUDIT_2026-10-17_FULL.md](AUDIT_2026-10-17_FULL.md)）：第 1 批（PR #58）与用户决定（PR #59：30 天从权益生效起算、联网搜索按次扣额度）已合并。**暂缓（2026-10-17 用户决定，先放着）**：A4 学习洞察并发只预检不预扣、B6 删除生成中的卡片任务不计费——都只影响 AI 成本、需要新 RPC 与线上迁移，等账单出现异常再做；B5 监听付款到账通知可重放，先不做。下一批缺陷修复见审计记录「下一批」。

2026-10-17 06:12（台北，PR #22 合并后自动部署）：PR #22 合并提交 `16c3ba35239aac391a69f95a0ade0c667862d9f5`（队友像同学、语音与图片、随时 @老师、队友消息与图片上云）推送 `main` 后，Workers Builds `37820e5e-efe1-4f79-b4f8-76288f1772f8` 成功（`npm run verify` 通过），部署 `7c106f71-ed95-4380-aae2-9f2987ff1d54`，Worker 版本 `93405396-a6c6-40b7-91a1-3f978c16e5c5` 承载 100% 流量，Cloudflare 记录时间 `2026-10-16 22:12:58Z`。上一版本 `0a330065-d698-4ccf-9bd5-4aa4406c1d5b`（PR #20，`d3f21b7`）。部署后 `https://studywam.com/` 返回 HTTP 200；登录后功能未验收。回退：`npx wrangler rollback 0a330065-d698-4ccf-9bd5-4aa4406c1d5b --name studywam-candidate`。

2026-10-16 22:18（台北，PR #20 合并后自动部署）：PR #20 合并提交 `d3f21b777abc9c547f54c460d8b4bdb10f60650e`（主要页面排布重整 + 队友改版）推送 `main` 后，Workers Builds `1a1b7e2d-1431-4611-92bc-cee17f12413e` 成功（`npm run verify` 通过），部署 `501375ee-4a9b-416e-9912-7a04883ebd46`，Worker 版本 `0a330065-d698-4ccf-9bd5-4aa4406c1d5b` 承载 100% 流量，Cloudflare 记录时间 `2026-10-16 14:18:21Z`。上一版本 `b912dcee-6839-4c21-a9cd-a2c2af029f70`（PR #19，`6a9e10e`）。部署后 `https://studywam.com/` 返回 HTTP 200；登录后功能未验收。回退：`npx wrangler rollback b912dcee-6839-4c21-a9cd-a2c2af029f70 --name studywam-candidate`。

2026-10-17（全局老师、无限记忆与按需回忆、队友不忘事，分支 `claude/memory-teacher-2026-10-17`）：队友每次带完整对话（预算 50 万字）；学习记忆不设上限，每次只带常用的一部分，其余由 AI 用 `memory_search` 按需搜索，界面显示「回忆中…」和「查了记忆：…」；做题、聊天、讲题页和队友页的老师是同一位老师，共用学习记忆和人设，同学可只读搜索。按规则只跑相关测试与类型检查，完整 verify 交给 Cloudflare 构建。无迁移。记录见 [MEMORY_TEACHER_PLAN.md](MEMORY_TEACHER_PLAN.md)。

2026-10-17（示意图覆盖所有知识、主动画图与纠错图、回答语言由模型判断，PR #30；免费文字云同步、记忆统一、私信重做，分支 `claude/free-sync-messages-2026-10-17`）：示意图新增流程图、关系图、层级图、时间轴、韦恩图、对比表、示意简图；老师和队友主动画图，错图必须纠正；回答语言按学生判断；免费账号同步文字（图片不上云）、学习记忆 20 条，记忆页显示队友和老师记得的内容；私信改成独立只读的私信对话，私聊里「去问问 B」由 B 在私信里回答、再转述回来，群里传话即公开 @。按新规则只跑相关测试与类型检查，完整 verify 交给 Cloudflare 构建。无迁移。记录见 [FLOW_DIAGRAM_PLAN.md](FLOW_DIAGRAM_PLAN.md)、[FREE_SYNC_MESSAGES_PLAN.md](FREE_SYNC_MESSAGES_PLAN.md)。

2026-10-17（队友性别创建后锁定、提示词具体化，同一分支 `claude/teammates-gender-2026-10-17`）：性别只在新建时选（男 / 女 / 随机各 50%），之后编辑页只显示、保存也不改；同学提示词按「说话的样子 / 你是谁 / 每一轮 / 一起学 / 群聊 / 是否开口」重写，列出禁用的家教话术和七种情况的具体做法，老师新增「怎么教」七条。verify 实际退出 0（12 + 3573），5 组驱动与全站 112 页截图通过。未合并、未部署、无迁移。记录见 [TEAMMATE_GENDER_TURNS_PLAN.md](TEAMMATE_GENDER_TURNS_PLAN.md) 第 4 批。

2026-10-17（队友性别与群聊自主发言，完成，分支 `claude/teammates-gender-2026-10-17`）：新建队友可选男 / 女 / 随机，旧数据按 id 稳定推出；性别只影响头像发型和说话语气，不影响学习能力、不刻板、不暧昧。群聊发给全部或接着讨论时，每位发言者自己决定是否开口，跳过的人不留消息、实时条淡出；被点名的、请来的老师必须回答，本轮没人开口时最后一位必须回答。verify 实际退出 0（12 + 3572），5 组驱动与全站 112 页截图通过。未合并、未部署、无迁移。记录见 [TEAMMATE_GENDER_TURNS_PLAN.md](TEAMMATE_GENDER_TURNS_PLAN.md)。

2026-10-17（登录 / 注册 / 找回密码接入 Cloudflare Turnstile 第 1 期，完成代码，分支 `claude/turnstile-auth-2026-10-17`）：由 Supabase 原生 CAPTCHA 校验，四个 Auth 调用带一次性 token，`verifyOtp` / `updateUser` 不带；未配置 `VITE_TURNSTILE_SITE_KEY` 时行为不变；Worker 不改。**上线顺序**：先配 widget 和构建变量、合并部署前端，确认登录正常后再由用户在 Supabase 后台开启 CAPTCHA；回退方式是关闭 Supabase CAPTCHA。未合并、未部署、未改任何生产设置。记录见 [TURNSTILE_AUTH_PLAN.md](TURNSTILE_AUTH_PLAN.md)。

2026-10-17（队友与老师的形象、实时状态与动效，完成，分支 `claude/teammates-live-2026-10-17`）：每位队友有按 id 生成的手绘头像，老师形象固定；回应时显示本轮发言顺序和每人状态（想 / 看图 / 写 / 完成），对话里出现「请老师」「老师来了」「开始讨论」等事件，新消息有入场动画，列表显示「正在回应…」。verify 实际退出 0（12 + 3570），5 组驱动与全站 112 页截图通过。未合并、未部署、无迁移。记录见 [TEAMMATE_LIVE_PLAN.md](TEAMMATE_LIVE_PLAN.md)。

2026-10-16（队友消息与图片上云，完成，分支 `claude/teammates-voice-2026-10-16`）：队友名单、对话（分段，消息不限）和图片按 P4 套餐同步——免费不上云，Plus 存文字，Pro 及以上连图片；复用 `study_conversations` 与 R2，`tm:` 前缀对旧客户端隐藏，**不需要数据库迁移**，服务端随 Worker 上线。verify 实际退出 0（12 + 3568），5 组驱动（含双设备云同步）与全站 112 页截图通过。已随 PR #22 合并并部署（Worker `93405396`）。记录见 [TEAMMATE_CLOUD_PLAN.md](TEAMMATE_CLOUD_PLAN.md)。

2026-10-16（随时 @老师、队友主动问老师，完成，分支 `claude/teammates-voice-2026-10-16`）：任何队友对话里都能 @老师，老师不在的对话有「问老师」按钮；队友真想不出来时可以请老师，每轮最多一次，老师刚说过话不再请。verify 实际退出 0（12 + 3557），相关驱动与全站 112 页截图通过。已随 PR #22 合并并部署（Worker `93405396`）、无迁移。记录见 [TEAMMATE_TEACHER_CALL_PLAN.md](TEAMMATE_TEACHER_CALL_PLAN.md)。

2026-10-16（队友像同学、不限次数、语音与图片，完成，分支 `claude/teammates-voice-2026-10-16`）：队友回合不再套用通用助手提示词，不考学生、不讲课，学生听不懂时一起拆一小步；队友私聊、群聊、老师和做题页讨论都不限次数，消息全部保留；输入框加入语音输入和图片（本机单独存储，随对话删除）。verify 实际退出 0（12 + 3554），相关驱动与全站 112 页截图通过。已随 PR #22 合并并部署（Worker `93405396`）、无迁移。记录见 [TEAMMATE_VOICE_PLAN.md](TEAMMATE_VOICE_PLAN.md)。

2026-10-16（队友学习程度差异、动态困惑、队友互相讨论，完成，同一分支）：新队友随机成为学霸 / 中等 / 学渣，学生可以改；队友按学生状态自己决定何时提出困惑；群聊里「让他们接着讨论」让队友互相讨论、强的教弱的，学生旁观并适时被请来评判。verify 实际退出 0（12 + 3552），相关驱动与全站 112 页截图通过。未合并、未部署、无迁移。记录见 [TEAMMATE_DYNAMICS_PLAN.md](TEAMMATE_DYNAMICS_PLAN.md)。

2026-10-16（删除书本 AI 课堂与小林 / 小乔 / 小安预设，完成，同一分支）：课堂全部改到队友页；新队友先问「你想让我陪你学什么？」并长期记住陪学内容；老师「教学方式」改名「教学风格」。verify 实际退出 0（12 + 3549），相关驱动与全站 112 页截图通过。未合并、未部署、无迁移（线上无用户，旧课堂数据直接删除）。记录见 [CLASSROOM_REMOVAL_PLAN.md](CLASSROOM_REMOVAL_PLAN.md)。

2026-10-16（队友自由组群、长期记忆、自适应能力，完成，同一分支）：老师固定一位；群聊任选队友、可加不加老师；队友每次回答后自评水平、判断学生程度、记下长期记忆，下次带上；提示词按费曼法让队友在关键处卡住、请学生讲。verify 实际退出 0，相关驱动与全站 112 页截图通过。未合并、未部署、无迁移。记录见 [TEAMMATE_GROUPS_PLAN.md](TEAMMATE_GROUPS_PLAN.md)。

2026-10-16（队友页与可调队友名单，完成，同一分支）：导航新增「队友」整页（左侧对话列表、右侧对话，Grok 式），队友 0–5 位、名字与人设自定义；做题页与书本 AI 课堂都改用这份名单；「我的」拆出「设置」整页（齿轮进入）。五批 verify 实际退出 0，相关驱动与全站 112 页截图通过。未合并、未部署、无迁移；服务端校验与提示词需随前端一起上线。记录见 [TEAMMATES_PAGE_PLAN.md](TEAMMATES_PAGE_PLAN.md)。

2026-10-16（主要页面排布重整，分支 `claude/layout-redesign-2026-10-16`，未合并）：保留纸感，减少 AI 感——首页只留提问纸、问候语直述；AI 课堂分「讨论 / 同学 / 任务 / 记忆 / 设置」页签并固定输入框；「我的」改为设置式分组列表；聊天、讲题、复习、书架、报告、历史、记忆、订阅去掉说明句与寒暄标题、统一页头。每批 verify 实际退出 0，全站 96 页截图 0 处标记。记录见 [LAYOUT_REFRESH_PLAN.md](LAYOUT_REFRESH_PLAN.md)。

2026-10-16（PR #19 审查修复与前端优化，均在非 main 分支）：审查修复 8 项（长回复卡死、导入覆盖课堂、云端旧版兼容等，`0264db1`）；前端优化五批完成——AI 角色标识色与徽标、课堂对话前置、删除防御性文案（契约 §A.2 修订）、手机底部抽屉、书架/复习/聊天/讲题按需加载（首屏 JS gzip 598→546.5KB）、全站 96 页体检。每批 verify 实际退出 0。计划与实施记录见 [FRONTEND_POLISH_PLAN.md](FRONTEND_POLISH_PLAN.md)。未合并、未部署、无迁移；真机验收（抽屉安全区、键盘）未做。

2026-10-15 15:42 UTC（学习队友/每书 AI 课堂完成代码验收，交 PR19）：最终源码 `f89c921a9f7b7022218a479b67c1e9eb17b0c435` 完整 `npm run verify` 于15:38:22实际退出0：3591/3591，失败/取消/跳过均0，四套TypeScript与生产构建通过。MCP/PGlite和长讲题仅修测试夹具，保留所有原断言、真实回执协议和原时限；96项源码hash匹配。产品/浏览器/Worker输入与a93c5dd完全不变，22配置47图及Worker dry-run有效沿用；独立证据审计allGates=true。原14:26目标已超过；历史失败与负候选全保留，不扩功能。[交付与接手](AI_TEAMMATES_PROGRESS.md)、[验收](verification/ai-teammates/ACCEPTANCE.md)、[PR19](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/19)。15:41只读核对main仍f9813a5；仅非main分支推送，无新生产Worker版本。未合并/部署/生产变更/付费调用；真实模型、生产与物理设备验收仍未执行。

2026-10-13（十项组合云端验收完成，独立draft PR #17已交付）：在非main `codex/combined-acceptance-2026-10-13` 合入T1/T5/T2/T3/T7/T4、云同步、后台恢复、T6批次1–7与引用追问的十个固定源head。组合源码 `fab36a5ac0a30ba082b5f198ee478bd8abad491f` 完整verify真实0（3501/3501、四套类型、设计约束及构建），Worker dry-run0，938张新截图（926候选＋12本轮main基线）的组合/功能流程全部真实0。组合冲突与Stop/P4/取消/重放/200%问题已修复，失败历史完整保留；报告、精确SHA顺序、截图、独立审查与交付状态见 [组合验收](verification/combined/ACCEPTANCE.md) / [交付记录](verification/combined/DELIVERY.md)。此次独立分支已推送并创建 [draft PR #17](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/17) 供review，不合并、不改main、不部署；因此没有新Worker版本号。生产8份增量迁移/开关/资源与回退单列；Supabase全迁移取消、E3/E6暂停，未新增T6第8批。

2026-10-13（独立高优先级诊断修复 B，草稿验收中）：摘要云同步改为全量补拉、精确指纹确认、临时失败持续重试及服务端事务 CAS/原子历史裁剪，修复标题与书本数量缓存。方案、证据和迁移依赖见 `CLOUD_SYNC_FIX_PLAN.md`；与七项功能冲刺独立，不纳入 PR7–12/T6。只允许非 main 草稿分支；SQL、生产部署、付费模型及真机验收均未执行。

2026-10-13（独立高优先级诊断修复 A，本地完成、草稿交付）：模型执行迁入既有持久 Queue，前台只读观察增量进度；离开、断网与重载恢复同一任务，明确停止、账号/删除边界与历史异步写入受保护。终轮 verify 实际退出0（2479/2479、四套类型与构建），完整应用12+3模拟及独立审查通过，详见 `BACKGROUND_RECOVERY_FIX_PLAN.md`；与七项功能冲刺独立，不纳入 PR7–12/T6。只允许非 main 草稿分支；SQL、生产部署、付费模型及真机验收均未执行。

2026-10-13（dots / Codex 七项并行冲刺）：用户点名 T1 学习效果评测、T2 F10 复习卡片（从「暂停」恢复）、T3 登录前示例题、T4 F12 第 4 批、T5 C10/G1 联网搜索、T6 F11 书本学习空间、T7 F13 第 6 批。交接与规则见 `handoff/DOTS_SPRINT_2026-10-13.md`：用户不参与决策，执行者自行决定并记录；各分支不改本文件，合并后统一更新。

2026-10-11（F12 第 3 批迁移已执行；HARNESS 收敛完成）：
- **迁移**：用户约 11:15（台北）在生产 Supabase 执行 `supabase_mcp_learning_writes.sql`：preflight 14/14 true → 迁移 Success → verify 15/15 true；执行前核对三份文件 SHA-256 与 `F12_RELEASE_READINESS_2026-10-03.md` 一致。学习写回**仍关闭**，三个写回工具不可见、不可调用。
- **顺序问题**：F12 第 3 批代码已随 2026-10-10 晚推送 `main`（HARNESS 5a `cf02251`）自动上线，比迁移早约半天，违反「先迁移、后推送」。因写回门禁默认关闭，新 RPC 不会被调用，现有功能不受影响。
- **部署与配置核对（用户 2026-10-11 截图）**：Worker 设置中没有 `STUDY_MCP_LEARNING_WRITES_MODE`，写回门禁关闭。Version History 均为 Ready：`cf02251`（HARNESS 5a 推送）→ Worker 版本 `e531b801…`；PR #5 合并 `592afc6` → `137babb5…`；PR #6 合并 `3c5cc0e` → `5d7d5d9e…`（当前最新）。只记录了截图上的 8 位前缀。另见：`STUDY_TIMING_ENABLED` 已是 `1`，线上计时已开启。打开写回仍按原顺序逐项确认：测试账号名单 → 真实 ChatGPT / Claude 验收 → 全面开放。
- **A7 学习 harness 收敛完成**：5b / 5c / 5d 已经 PR #5、PR #6 合并进 `main` 并自动上线。Claude 复核：本机 `npm run verify` 实际退出 0（2382/2382、四套类型、构建）；hook 不再导入原始文本工具，`askClaude` 是唯一边界；本机完整应用做题、聊天各一轮正常。遗留：做题与聊天 / 讲题追问仍是两套图卡规则（D3-2 的决定），统一前需先定规则。真实模型、生产云历史、真机 PWA 未验收。

2026-10-11（学习 harness 收敛，第 5 批 5d 本地验收完成）：5c 独立提交后，收口原始文字工具与普通教学调用的 AST 守卫，扩展四投递 M2 隔离矩阵；讲题上下文统一请求边界，首轮 JSON 预览只机械搬迁。新增专项 169/169、既有讲题专项 53/53；完整 verify 实际退出 0（2382/2382、四套类型、构建）。本批独立八配置浏览器 24/24 流程、416 加强检查点通过，28 个受验文件哈希一致；记录见 `HARNESS_REPLY_PLAN.md` 5d 和 `verification/teaching-reply-5cd/BROWSER_QA.md`。5c / 5d 均已本地完成，保留现有图卡规则与严格本轮节点判定；未推送、未部署，真实模型、生产云历史及真机 PWA 未验收。

2026-10-11（学习 harness 收敛，第 5 批 5c 本地验收完成）：以已合并 5b 的最新远端 `main 592afc6` 在独立分支迁移聊天与讲题追问。用户决定清理内部文字标记、保留现有图卡规则；坏图失败卡、纯图过渡和两种重试行为均用兼容策略保留，做题 5b 默认路径不变。候选专项 82/82（24 夹具、3368 切分、28 挂载），完整 verify 实际退出 0（2213/2213、四套类型、构建），八配置完整应用 24/24 流程、416 加强检查点通过。记录见 `HARNESS_REPLY_PLAN.md` 5c 和 `verification/teaching-reply-5cd/`。本批仅本地提交；没有推送或部署，已获准的 5d 继续执行。5b 已于前一批另行授权合并 PR #5，本条与下方旧本地记录的时间状态分开。

2026-10-10（学习 harness 收敛，第 5 批 5b 本地完成）：以最新远端 5a `cf02251` 为基线，在独立分支新增共享教学回答投影器；`askClaude` 交付结构化快照与最终结果，做题删除自己的原始回答投影。保留原 40ms 交付、停止 / 失败 / 离开保存、严格本轮节点绑定、标题 / 转录及图卡行为，旧接口与聊天 / 讲题追问留到 5c。修改前基线 30/30、最终等价专项 66/66（27 夹具、2903 切分位置），API 新旧专项 64/64；完整 verify 实际退出 0（2129/2129、四套类型、构建）。完整应用八组中英 / 日夜 / 宽窄屏、24 条流程通过，记录见 `HARNESS_REPLY_PLAN.md` 的 5b 实施记录及 `verification/teaching-reply-5b/BROWSER_QA.md`。本批只本地提交，未推送、合并或部署；5c / 5d 尚未开始。

2026-10-10（学习 harness 收敛，第 5 批 5a 本地完成）：新增 `shared/studyStreamEvents.ts`，学习回合 7 个流式事件的名字、数据形状、编码 / 解码和心跳只在这里定义。纯文字 SSE、图片流和前端读流都改用它。传输字节不变：先在原代码上逐字节记录、再改代码，前后一致。新增 9 项测试，含一条守卫：生产代码不得绕过共用定义收发事件。verify 实际退出 0（2040/2040、四套类型、构建）；本机完整应用的思考进度和流式回答正常。只做本地提交，没有推送或部署。

2026-10-10（学习 harness 收敛，第 5 批方案确定）：第 5 批原设想是改服务端发给前端的数据格式，但 PWA 要等用户点「更新」才换新版，旧版前端没有可预期的淘汰时间。用户选方案 B：传输格式不变，在前端的网络边界（`askClaude`）用同一个处理器把原始回答拆成显示文字、图卡和节点评价，hook 不再接触原始文本。方案与分批（5a–5d）见 `HARNESS_REPLY_PLAN.md`。

2026-10-10（学习 harness 收敛，第 4 批本地完成）：compat 的 `ask-claude.js`（721 行）、`_lib/deepseek-billing.js`（1064 行）、`_lib/study-request.js`（136 行）都改为几十行以内的适配层：逻辑全部转到 `cloudflare/api/ai/`，只补旧协议默认值（`process.env` 凭证、管理端客户端）。学习回合现在只有一份答案处理器、一份模型调用层和一份消息校验。新增 6 项适配层测试，并限制适配文件的长度。删掉 72 项 compat 与原生重复运行的测试，明细见 `HARNESS_PLAN.md` 第 4 批。`AGENTS.md` 和 compat README 的 D1 说明改为最终写法。verify 实际退出 0（2031/2031、四套类型、构建）。线上受影响的只有批量找错题和图片任务的计费辅助函数，改由原生提供，已核实与原来一致。只做本地提交，没有推送或部署。第 5 批（内部数据分通道）开工前需另写方案，等用户确认 D3。

2026-10-10（学习 harness 收敛，第 3 批本地完成）：图片任务提交处也改用 `shared/studyTurn.ts` 的统一解析，删掉手写的重复校验；前端图片请求体改用统一构造。至此学习回合的四种投递方式共用同一套字段定义和校验，前端三种请求体由同一个函数生成。存进任务的参数形状与改动前完全一致，没有按原设计加 `schemaVersion`：重试恢复会逐键比较参数，多一个键会让发布前排队的任务对不上。调整写在 `HARNESS_PLAN.md` §3.2，新增 4 项测试锁定存储形状和对旧任务的兼容。verify 实际退出 0（2097/2097、四套类型、构建）。本机完整应用里，中英文带图续问各跑一遍，请求体与改动前一致。用户可见行为不变；只做本地提交，没有推送或部署。

2026-10-10（学习 harness 收敛，第 2 批本地完成）：新增 `shared/studyTurn.ts`，学习回合请求的字段表、解析校验、前端请求体都只在这里定义。原生答案处理器（纯文字入口和图片回放共用）删掉手写的解构和逐项校验，改为调用它；前端纯文字 SSE / JSON 请求体改用它。图片任务提交和前端图片请求体留到第 3 批。新增 11 项单元测试，矩阵守卫改为对照字段表。verify 实际退出 0（2092/2092、四套类型、构建）。本机完整应用里，做题、聊天、讲题检查在中英文下各跑一遍，请求体与改动前一致。用户可见行为不变；只做本地提交，没有推送或部署。

2026-10-10（学习 harness 收敛，第 1 批本地完成）：新增 `test/study-turn-matrix.test.ts`（23 项）。字段清单驱动：10 个学习回合字段各两种取值，走完纯文字 JSON / SSE、带图排队 / 流式四种投递方式，发给模型的请求和学生看到的回答必须一致；另有守卫，服务端新解析的请求字段必须登记。还覆盖内部数据不进正文、非法参数拒绝一致、前端四种请求体。`stream-deadline.test.ts` 补了带图流式 60 秒无活动的 2 项。矩阵其余格子的现有测试出处见 `HARNESS_PLAN.md` §3.3。逐个注入 6 种漏接（含重现 PR #4），确认测试都会失败。只改测试和文档；verify 实际退出 0（2081/2081、四套类型、构建）。同日用户撤销 9/26 执行规则第 2 条（§3）：产品项已基本完成，工程项可以按计划打磨。

2026-10-10（学习 harness 收敛，第 0 批本地完成）：用户确认 `HARNESS_PLAN.md` 的 D1 与 D2。D1：学习回合以原生 `cloudflare/api/ai/` 为正本，`AGENTS.md` 和 `cloudflare/compat/README.md` 已写入过渡说明。D2：第 0–1 批排在「按顺序做」第 7 项之前（表中 6a）。第 0 批只读盘点完成，字段清单和四处路径差异见计划附录 A、B；compat 的计费辅助函数线上仍在用，已核实与原生一致。本地 `main` `3de56fe` 的基线 verify 实际退出 1：1994 项中 7 项失败（6 项是仓库路径含空格时测试拼路径的写法问题，1 项是 10-03 合并遗留的发布分支断言），四套类型检查与构建通过。用户随后确认 D4（路径差异全部按建议）、D5（插队修复基线测试）、D6（继续在本地 `main` 上做），联网搜索登记为 C10、暂不排期。插队批只改测试，提交为 `17609f3`；修复后 verify 实际退出 0（2056/2056、四套类型、构建）。第 1 批开始；只做本地提交，没有推送或部署。

2026-10-10（按需绘图接通，云端独立批次，本地验收完成）：用户明确批准实现、启用、测试和发布；从最新 `main ca718e7` 在 `fix/on-demand-diagrams-2026-10-10` 工作。修复 Native 遗漏绘图开关/语言及普通教学回复缺少图校验，Wrangler runtime 配置 `DIAGRAM_ENABLED: "true"`；沿用现有按需提示词与渲染器，练习限制保留。新增 62 项，最终完整 verify 退出 0（2030/2030、四套类型、构建），Worker dry-run 与规定尺寸八组完整浏览器通过。验证和发布记录见 `DIAGRAM_PLAN.md` §11 的本地记录及发布附件、`verification/on-demand-diagrams/ACCEPTANCE.md`；真实模型与生产活动版本等未验收项目单列。

2026-10-10（节点元数据修复后续发布）：用户另行批准后，PR #3 已合并，远端 `main` 提交 `ca718e7fad3adbd1d0bea57d07b1227d75dc2b08`。Workers Builds `f4a60b43-788e-4212-bfd6-85d14af61dd9` 于 `2026-10-10 02:22:38 UTC` 成功，Worker 版本 `d12a84dd-785d-40c0-a444-2bbe5b2d194f`。GitHub 检查提供构建/版本证据，Active Deployment / 100% 流量及真实生产浏览器表现未在本执行环境核实；匿名生产读取受环境代理阻断。本批按需绘图以此已合并修复为基线。

2026-10-10（节点元数据泄露，云端独立分支，本地完成）：按用户授权仅修 `node-evaluation` 内部块的流式/最终显示、停止失败保留稿、历史保存/读取/恢复及续问边界，同时阻止内部标题提取。旧库不迁移、云 hash/CAS 与回执原字节保留；绘图提示词、开关、Native 参数及绘图逻辑未改。基线最新远端 `9f3b281`，分支 `fix/node-evaluation-leak-2026-10-10`。最终 verify 实际退出 0（1968/1968、四套类型、构建），82 项关键专项及 8 组完整应用浏览器通过；证据与限制见 `verification/node-evaluation/ACCEPTANCE.md`。本批不推送、不部署、不调用真实模型。

2026-10-09（用户授权发布，台北 20:31）：本次已验收代码快进并入远端 main，代码提交 `fd155d6f2b1ca7987d1ff0940002ec2bce42ea84`，基线 `b617e093`、验收来源 `cb32974`。Workers Builds `52f47d4c-19ca-4442-bcbd-df495c2c3cf6` 成功；主站 Worker `ab475844-bd47-4640-aeba-b19d79fda5fd` 于 `2026-10-09 12:31:06 UTC`（台北 20:31:06）部署，100% 流量。安全发布目录树省略新增文档图片并保留本机完整证据，运行/测试/配置逐 blob 一致；隔离发布树完整 verify 再次退出 0（1922/1922、四套类型、构建）。包含 R1、练习图标签过滤、图形/Explain 恢复及幂次显示，无生产迁移/权限/开关变更，图形开关仍默认关闭。真实模型、线上队列和真机门槛继续待验收，后续摘要/卷子增强及未验收 Android/MCP 草稿不在本次范围；发布证据见 `RELEASE_2026-10-09.md`。

2026-10-09（旧草稿核对与修复，本地完成）：按 `ACCURACY_EXPLAIN_RECOVERY_PLAN.md` 从已验收 `35002b5` 核对移植图形采样可靠性与 Explain 格式恢复，追加旧 completed 历史兼容及用户要求的幂次上标显示。保留响应式排版、练习答案过滤与编辑源文，补跨账号恢复边界；旧草稿与 Claude 并行目录保持只读。最终 verify 实际退出 0（1922/1922、四套类型、构建），44 项关键回归和浏览器重试各连续三次通过，完整应用中英桌面/手机日夜验收通过。记录见 `verification/accuracy-recovery/ACCEPTANCE.md`；有限采样及旧恢复原因缺失的边界见计划。本批仅本地提交，无推送或部署，真实模型、线上队列和真机未验收。

2026-10-09（用户确认，台北）：练习答案图标签过滤提交 `9d470b2` 已由用户在本地验收通道验收通过，本批完成。记录见 `verification/practice-forbid/ACCEPTANCE.md`。发布仍由用户操作，尚未推送或部署。

2026-10-09（练习答案图标签过滤，本地验收完成）：按 `PRACTICE_ANSWER_FORBID_PLAN.md` §3 的用户决定完成练习入口和错题重做的会话绑定、真实原生/compat Worker 与图片队列、流式/完成/停止/恢复投影、本机历史和两种云同步。新增 81 项回归；完整 verify 实际退出 0（1876/1876、四套类型、构建），完整应用中英桌面/手机日夜及中断/返回/重复操作通过，记录见计划 §7 和 `verification/practice-forbid/ACCEPTANCE.md`。仅本地提交；没有迁移、付费调用、PR、推送或部署。真实模型与真机门槛继续待验收。

2026-10-09（R1 验收与修复，本地）：Claude Code 验收结论为有条件通过，报告见 `verification/handoff-r1/ACCEPTANCE_REVIEW.md`。
- 已修：双击「重新画」重复计费、高频函数画错、手机图内字号过小、「正在画」多余的球、提示词恢复 §7 原文、lucide 图标、导航样式去重；按用户决定，电脑端复习页占满宽度。
- 门槛：verify 退出 0，1,795 项测试。
- 后续练习题答案批次已由用户确认并本地完成，见上方记录。
- 手机科目下拉等设计补稿；真实模型与真机门槛仍未验收。
- 无推送或部署。

2026-10-08（R1 七批及最终审查，本地验收完成）：图卡与化学排版、桌面最近记录、手机抽屉、七种实际阶段动作完成；最终修复嵌套图协议、可见坐标/平滑极值、空曲线采样、首次讲题及追问图的来源/历史恢复。完整 verify 实际退出 0：1,779 项测试、四套类型检查与构建通过。最终 25 个完整应用场景覆盖中英、桌面手机、日夜、放大关闭、重绘及历史返回，前批覆盖中断/取消/重复操作与减少动态效果。交付与限制见 `UI_UPGRADE_2026-10-08.md`；真实模型质量/速度与真机门槛未验收。无迁移、付费调用、生产开关、推送或部署。

2026-10-07（本地新设计升级，R1 实施中）：已实际读取用户本机 `ui新设计` 目录。当前基线为远端 main `b617e093`，独立分支执行 `handoff/README.md` 的七步：示意图校验与消息协议 → 图卡和 mhchem → 提示词与离线场景 → 最近记录 → 手机抽屉 → 七种进度动作。依据见 `DIAGRAM_PLAN.md`、`handoff/R1-01-diagram.md`、`handoff/R1-02-nav.md`、`handoff/R1-03-motion.md`。后续每周摘要 `LEARNING_DIGEST_PLAN.md` 与 F11 `NOTEBOOK_PROJECT_PLAN_ADDENDUM.md` 只登记，不实施生产迁移、权限、付费调用或开关；没有推送或部署。

2026-10-07（既有改动整合）：GitHub 开放 PR 实查为 0，远端独立批注/动效发布分支已被 main `45e9b2a` 包含；Claude 活跃 main `02d77f8`、安卓暂存区与历史来源已保存恢复快照并保护。本轮只提取九个前端打磨文件，1,640 项测试、四套类型、构建及 48 个完整应用中英日夜宽窄屏场景通过，并忽略本机设计迭代图片。新 MCP 写回迁移与宿主验收、安卓未发布刷新补修和真实数据/权益问题继续保留；独立 0.6 更新服务不变。范围、来源、图片策略和发布核对见 `MAIN_INTEGRATION_2026-10-07.md`。

2026-10-07（登录首页 Android 下载入口，本地验收完成）：从与实际首页资源一致的远端 `ea4140f` 隔离开发，只增加「下载 Android 版」、测试版 0.6 与 Android 7.0 以上 / 需要联网的中英提示，直连既有公开 APK。公开文件 HTTP 200、9,590,690 字节、SHA-256 `cc865434e493a93021d23ccdf56d2f169beac92c507ef5b775bd958c5512b10e`；APK 最低 API 24，无内置 ABI 原生库。全量 `npm run verify` 退出码 0（1640 项、四套类型检查、生产构建），diffcheck 通过；完整未登录应用中英 × 日夜 × 320 / 390 / 768 / 1280 共 16 组通过，键盘下载文件哈希一致。登录错误、注册校验 / 验证码与找回流程用本机模拟服务验收，未使用真实账号或模型。本次用户明确授权仅此下载入口的发布；原 Mac 未发布改动、Android 开发目录与未验收同步修复不在发布范围，未新增生产配置或迁移依赖。

2026-10-03（F13 第 2 批自助注销状态核实）：`supabase_account_deletion.sql` 已在线上执行（触发器 `archive_deleted_account_transactions` 存在；文件为单事务，有触发器即整份提交成功）；代码已推送（`3c76af63`，2026-09-27「支持普通用户自助注销并保留匿名交易流水」）。第 3 节表格第 3 项已同步为已推送，待真实账号验收。

2026-10-03（独立发布分支，本地完成）：用户明确确认只准备原有节点/回复修复、批注公式与四批动效，不含新学习写回。GitHub 连接器核实远端基线 `2827654`，独立 `release/annotation-motion-2026-10-03` 选择六个提交；原仓库完整 main `e2a5345` 和备份引用保留。新表/RPC/工具/门禁、插件 0.3 与本次 SQL/OAuth 扩展均排除，旧 MCP 与全部 SQL 对基线零改动；原生 Worker 在明确缺少新表/RPC的数据库中回归通过。最终全量 1640 项、旧 MCP 22 项、四套类型、合成公开配置构建、diffcheck；批注、节点切换、主题、弹窗/导航、对话各 8 组中英日夜宽窄 UI，英文复习/列表各 4 组、可见阅读锚点 0px 通过。证据和用户后续显式分支 refspec 流程见 `ANNOTATION_MOTION_RELEASE_2026-10-03.md`。无新增数据库迁移依赖，仍保留原基线环境依赖；未操作生产、推送或部署。
2026-10-03（F13 第 2 批自助注销状态核实）：`supabase_account_deletion.sql` 已在线上执行（触发器 `archive_deleted_account_transactions` 存在；文件为单事务，有触发器即整份提交成功）；代码已推送（`3c76af63`，2026-09-27「支持普通用户自助注销并保留匿名交易流水」）。第 3 节表格第 3 项已同步为已推送，待真实账号验收。

2026-10-03（独立发布分支，本地完成）：用户明确确认只准备原有节点/回复修复、批注公式与四批动效，不含新学习写回。GitHub 连接器核实远端基线 `2827654`，独立 `release/annotation-motion-2026-10-03` 选择六个提交；原仓库完整 main `e2a5345` 和备份引用保留。新表/RPC/工具/门禁、插件 0.3 与本次 SQL/OAuth 扩展均排除，旧 MCP 与全部 SQL 对基线零改动；原生 Worker 在明确缺少新表/RPC的数据库中回归通过。最终全量 1640 项、旧 MCP 22 项、四套类型、合成公开配置构建、diffcheck；批注、节点切换、主题、弹窗/导航、对话各 8 组中英日夜宽窄 UI，英文复习/列表各 4 组、可见阅读锚点 0px 通过。证据和用户后续显式分支 refspec 流程见 `ANNOTATION_MOTION_RELEASE_2026-10-03.md`。无新增数据库迁移依赖，仍保留原基线环境依赖；未操作生产、推送或部署。

2026-10-03（F12 受控新写回补修，本地）：用户授权补齐三个新写工具默认关闭、认证账号 allowlist 与独立显式 all 模式；严格配置失败关闭，工具发现与缓存调用一致，写前再次校验 token/账号/Max/scope，旧 11 个工具保持可用。新增 8 项，专项 40 项、全量 1666 项、四套类型、合成公开配置构建、diffcheck 与相关中英日夜宽窄屏 UI 8 组通过。未改 SQL、OAuth grants、wrangler/env 或真实名单，未生产调用、推送或部署。用户先确认迁移与关闭版发布，再独立确认测试名单、真实验收、全面开放；见 `F12_RELEASE_READINESS_2026-10-03.md`。

2026-10-03（F12 发布前准备，本地）：从合并后的 `2c18754` 收窄写回回执表权限，补齐 RPC schema reload、前后验只读 SQL、旧客户端与只停新写回的兼容验证；修正授权页双语范围、逐项同意/撤回及根路径、省略参数兼容，补齐日夜主题。新增 9 项，全量 1658 项、四套类型与合成公开配置构建、diffcheck、宽窄屏日夜中英 8 组及实际颜色/取消通过。精确生产动作、SQL 校验值、回滚和真实宿主门槛见 `F12_RELEASE_READINESS_2026-10-03.md`。保留 Mac 两修复和云端六提交；只本地提交，未执行生产 SQL/配置、付费调用或推送/部署。用户先迁移核对与配置确认，再决定推送；真实宿主逐项同意及同步未验收。

2026-10-03（Mac/云端本地合并）：Library 六提交 bundle 与完整 SHA-256 已核验，以普通 merge 保留云端六提交及 Mac `a668a9f` / `d4f1f43`；仅路线图文字冲突，公式安全 MathText 与云端动效同时保留。专项 38 项、实际全量 1649 项、四套类型检查与合成公开配置构建通过；公式与动效各 8 组中英日夜宽窄屏、可见阅读锚点 0px、写回账号隔离/权限/重试/墓碑通过。见 `MAC_CLOUD_MERGE_2026-10-03.md` 与本批独立截图。无额外开发，未推送/部署；生产 `supabase_mcp_learning_writes.sql` 未执行，用户须先迁移核对再发布。

2026-10-02（批注公式显示修复，本地）：橙色卡点与右侧轨迹接入现有安全 MathText；仅展示时兼容明确的旧裸上下标与公式，不改正负号或存储。修改批注与原批注预览同步覆盖，修正富文本嵌套和提示词示例；补强英文 stuckPoint 要求，历史原语言保留。新增 12 项回归，专项 29 项及完整应用 1280 / 390 日夜中英 8 组、历史重开 / 切语言通过；1628 项全量测试、四套类型检查与合成公开配置下的构建通过，见 `ANNOTATION_MATH_FIX_2026-10-02.md`。只读核对 9/18 三条旧计时样本，缺首 reasoning 和浏览器证据，保留识题→讲题；无迁移、未推送、未部署。

2026-09-30（节点批注与思考切换修复，本地完成）：做题 / 追问的对应回答下方新增「修改批注」，可取消红色节点、修改判断与文字、恢复老师批注；学生修正单独保存，历史、侧栏、回顾及后续请求保持一致，重试不覆盖。回复连接连续 60 秒无活动会退出等待，健康心跳保留思考预算；前后端读取 / 清理不再卡在取消流上。新增 17 项回归，1616 项测试、四套类型检查与构建通过；完整应用宽窄屏日夜中英文 8 组通过。无迁移、未推送；详见 `NODE_AND_STREAM_FIX_PLAN.md`，真实模型场景待发布后复测。前一批 F12 第 2b（`2827654`）用户已确认推送，Worker 版本未核对，平台真实导入仍待验收。

2026-10-02（云端续作）：开工 HEAD 与远端 main 均为 `2827654`，Mac 未推送的 `a668a9f` / `d4f1f43` 不在本环境，保留衔接约束。F13 第 3 批供应商研究已复核，接入因 P-8 及留存/可靠性决定暂缓；F12 第 3 批三个写回工具本地完成（1608 测试、四套类型检查与构建通过），迁移未执行、未发布；MOTION 四批本地完成（最新 1620 测试、四象限完整应用、零漂移、混合复习与列表验收），剩余当前路线均为人工门槛或其依赖。集中决定与进展见 `CLOUD_CONTINUATION_2026-10-02.md`。用户授权连续本地批次，人工门槛跳过；仍不推送/部署。图片延迟相关工作留到 10 月 3 日中国时间另行续作。
2026-09-30（F12 第 2b 批，DevDay 后插件兼容性维护，本地）：依据当前 OpenAI Plugins 文档补齐 11 个工具的可读中英标题、用途边界与参数说明；教学 skill 和参考材料随 MCP 提供静态目录、完整文件与 SHA-256，可供提交时 Scan Tools 导入。插件版本 `0.2.0`，保留现有文字／图片存档、回执、账号隔离和 Max 权限；1599 项测试、四套类型检查与构建通过，无迁移，未推送、未部署。真实平台 skill 导入与工具选择待用户发布后验收；实施记录与验收请求见 `AI_PLATFORM_PLAN.md` 第 2b 批。第 3 批写回、第 4 批界面及第 5a 批剩余准备继续按原计划执行。

2026-09-28（注册修复，本地）：已注册邮箱再次注册时不再停在收不到验证码的页面，改为回到登录页并提示直接登录或找回密码；1595 项测试通过，无迁移。线上那个邮箱的实际状态待用户只读查询确认，见 `ACCOUNT_RECOVERY_2026-09-28.md`。

2026-09-28（免费 Max 前端补修，本地）：恢复做题页 / 打开应用时按领取门槛自动弹出礼物（`7de0a0a` 收窄查询后丢失），领取后礼物盒保持打开；浏览器回归与 1594 项测试通过，无迁移，待用户推送。

2026-09-28（免费 Max 前端修复，基于 78b9f75，本地）：「我的」礼物盒可重新打开礼物弹窗，统一在弹窗领取；成功后拆盒与星星动画，再显示生效，减少动态效果时跳过。自动状态查询收窄为进入「我的」、订单页返回与窗口聚焦。1594 项测试及中英宽窄屏日夜完整应用回归通过，无新增迁移，待用户推送；实施记录见 `MAX_GIFT_PLAN.md`。

2026-09-28（账号修复跟进）：用户已在线上执行 `supabase_payment_expiry_query_hotfix.sql`。Codex 的领取阻塞说明与注册错误细分已合入本地 `a47793e`（1594 项测试、类型检查与构建通过，未推送）。遗留两项交给 Codex：① 选「以后再说」后「我的」页无法重新打开礼物卡、领取时没有拆礼物庆祝；② 礼物状态随每次切页重新请求，应改为只在打开「我的」、从订单页返回和窗口重新聚焦时查询。线上注册失败的原始错误仍待取得（`/auth/v1/signup` 的 `code` / `message`）。

2026-09-28（领取与注册提示修复，本地）：领取页补齐具体阻塞原因、精确订单处理 / 学习历史 / 反馈跳转；同账号过期记录经既有事务清理后重新检查，不绕过结算保护。注册页修复中英文错误误报，增加具体处理提示与脱敏问题信息。真实注册失败还缺原始 Auth 响应，不能视为线上已恢复。无新增数据库迁移，未推送；详见 `ACCOUNT_RECOVERY_2026-09-28.md`。

2026-09-28（部署排查）：Cloudflare 构建确认测试阶段超时；已本地修补 hook 测试的资源清理、隔离配置和错误输出，保留全部测试，云端仍待用户推送重试。线上付款维护另确认 `payment_orders_expiry_due` 在 API schema cache 中不可用，准备 `supabase_payment_expiry_query_hotfix.sql` 只补查询，不覆盖新权益函数；用户执行，尚未迁移。详情见 `BUILD_RECOVERY_2026-09-28.md`。

2026-09-28（用户追加，动效统一）：计划见 `MOTION_PLAN.md`，四批——动效变量与统一现有动效 → 页面切换与弹窗进出场 → 对话衔接 → 复习与列表小交互；不引入动画库，减少动态效果时全部关闭。尚未开始，每批确认后执行。另：`9b1629a` 已推送，但 `wrangler deployments list` 最新部署仍是 9/27 21:07（台北）的 `107cf2b4`，新版本待用户在 Workers Builds 确认后补录。

2026-09-28（界面审阅，本地）：免费 Max 弹窗改为独立的手绘礼物卡（铅笔礼物盒、朱蓝青配色、盒盖弹一下；减少动态效果时静止），文案压成一句主句加一行小字，「原套餐暂停」只对付费账号显示，领取后换成「Max 已经生效」；日期不再精确到分钟。全局审阅：删去 10 句不妥或重复的等待短句（如「对着题目发了会儿呆」「有没有蒙对的成分」），错误提示去掉「尚未启动模型」「流式」「校验」等术语，中文引用统一为「」、省略号统一为「…」；复习页空状态不再显示「今天先做这几道」和空列表残留，做题首页 0 项待复习时改写为「今天没有要复习的」，书架空时隐藏搜索、不重复说明，讲题检查去掉三处同义提示，订阅页最高档不再提示「可升级」、额外用量说明不再重复三遍。1584 项测试、类型检查与构建通过；无数据库迁移，待用户推送。

2026-09-27（用户追加，等待动效与思考进度）：等待状态的转圈改为朱蓝青三色小球碰撞弹跳（`20be0b2`，本地提交，1552 项测试、类型检查与构建通过）。另定：等待第一个字时显示真实思考进度、不显示思考内容，计划见 `THINKING_PROGRESS_PLAN.md`（2 批；回答后只在本次会话显示「思考了 N 秒」，讲题页不显示）。第 1 批服务端思考信号已本地提交（1561 项测试、类型检查与构建通过；推理原文不出服务端），第 2 批前端「思考中 · N 秒」与回答上方「思考了 N 秒」已本地提交（1565 项测试、类型检查与构建通过，完整应用与真实模型抽查通过）。两批均无数据库迁移，待用户推送。

2026-09-27（用户追加，免费 Max 月）：优先实施 `MAX_GIFT_PLAN.md`。免费账号用完免费额度后弹出领取，已有付费用户直接可领；每个账号最多一次正常 Max 30 天；付费剩余时间与额度暂停，期间购买按「赠送 → 原套餐剩余 → 新购套餐」接续。第 3 批追加管理员活动展示开关：只隐藏未领取用户的弹窗与入口，不禁止领取接口、不撤回既有权益，复用现有设置表，无新增迁移。第 1 批规则与第 2 批数据库、订单及领取界面已本地完成：服务端一次领取、真实消费门槛、额度池退款、原套餐恢复及新购套餐排队已接通。新增 16 项接口与数据库回归，中英完整应用 1280 / 390 日夜检查通过，验证记录见计划。不改变支付渠道放最后的安排。下一步由用户先执行 `supabase_max_gift.sql` 迁移，再推送并做真实账号验收；尚未迁移、未推送、未在线上开放领取。

2026-09-27（F13 自助注销）：第 2 批本地完成，普通用户可在「我的」先导出、二次确认后注销；远程校验身份、管理员保护、失败重试、账号本地清理及匿名交易流水保留已接通。1537 项测试、类型检查与构建通过，中英宽窄屏日夜 8 组检查通过。**先执行 `supabase_account_deletion.sql` 再由用户推送**，未迁移、未部署、未删除真实账号。用户决定支付宝与海外收款均放最后，不阻塞其他产品项；下一个开发项为 F13 第 3 批审核服务调研，结果先交用户确认。

2026-09-27（Review 验收后修正）：历史面板的角色标签与正文分行，并支持点击面板外收起；1534 项测试、类型检查、构建及中英 1280/390 日夜 8 组浏览器检查通过。仅本地提交，详见 `REVIEW_FLOW_PLAN.md`。

2026-09-27（Review 流程优化）：用户确认连续实施并逐批验收，计划见 `REVIEW_FLOW_PLAN.md`。第一批主流程 → 第二批 Explain 与历史 → 第三批本地恢复与收尾。第一批本地验收通过（1525 项测试、类型检查、构建；4 组完整流程与 12 组图片浏览器回归），第二批本地验收通过（1529 项测试；8 组 Explain/历史/中英按钮尺寸与 4 组主流程回归），第三批本地恢复与收尾已验收通过（1534 项测试、类型检查、构建；4 组刷新/草稿/图片/账号切换/存储失败/评分恢复，另 4 组主流程和 8 组 Explain 回归）。三批全部完成并逐批本地提交，由用户推送；iPad 语音、相机与系统回收仍待真机验收。

2026-09-27（用户最新分工）：LLM 负责实现、验证与本地提交，所有推送及部署由用户执行，包含纯文档提交；撤销同日早些时候的低风险自动推送授权，详见 AGENTS.md。此前 Redo 增强提交 `d865e6e` 在本次指示前已推送。

2026-09-27（Explain 反馈快捷操作修复，本地）：See full feedback 内 Ask about this / Explain this part again 原先只填写折叠区里的输入框，用户看不到反馈；现点击后同时展开追问区、滚动并聚焦输入框，仍由用户编辑后发送；反馈滚动区为底部导航保留余量，避免手机端输入框被遮挡。新增点击回归测试，覆盖预填、展开、焦点、滚动与不自动发送；完整应用中英文、1280 / 390 日夜共 8 组点击／焦点／可见位置回归通过；全量 1522/1522 测试、类型检查、生产构建与 git diff --check 通过。本批只提交，不推送、不部署。

2026-09-27（用户追加，Redo 历史背景与多模态回忆）：本批已完成。Redo 首轮把同账号、同题最近关联会话的文字作为模型历史背景；可包含已完成会话，只取可见文字且限制长度，不重复复制隐藏背景、不把旧答案展示成新回答。回忆区新增现有语音输入与独立手写过程图片上传；原题与本次作答分消息保存，继续沿用图片压缩、权限、数量和云同步规则；换题清空草稿图片并丢弃过期压缩回调。重做不再重新拆题。新增 3 项测试，全量 1521/1521、类型检查、构建和 diff 检查通过；完整应用 1280 / 1024 / 390 日夜两种来源共 12 组上传回归通过。无数据库迁移、无付费模型调用；语音真机与模型实际辅导效果待用户验收。风险判断：只扩展已授权的前端重做输入与上下文，无鉴权、计费、生产配置或存储格式改动，可回退；按低风险持续授权发布。按用户不必等待部署的要求，推送后由自动构建继续，最终 Worker 版本待补录。

2026-09-27（重做原图修复）：补齐 Review / Redo 从关联历史会话首条消息恢复原题图片，保留错题图片优先级、账号隔离和旧答案隐藏。新增 4 项测试，1518/1518 测试、全部类型检查、构建与 diff 检查通过；完整应用 1280 / 1024 / 390 日夜两种图片来源共 12 组浏览器回归通过，iPad 真机已由用户于 2026-09-27 验收通过。无数据库迁移。用户授权本次推送部署，并将 AGENTS.md 改为低风险改动可自动提交、推送及部署，有风险或影响不明时先确认。部署版本和提交号待发布后补录。

2026-09-26（用户追加，学习会话图片）：已部署 ChatGPT 题目附件写入 session assets 与 read_learning_session 返回实际 image 内容；复用 P4 / 私有 R2 / 原有权益与幂等回执，无数据库迁移。仅限学习会话，错题学习状态接口保持文字边界。实现与验证见 `AI_PLATFORM_PLAN.md` 末尾追加记录；代码提交 `ccc5aa7` 已发布，Worker `1c00b609-aa32-4a7f-9d60-c26063f697b6`（台北 12:09）；Cloudflare 完整检查 1511/1511 通过，线上入口与鉴权检查通过。真实 ChatGPT 附件与视觉验收待执行。

2026-09-26（部署方式）：核实到 Worker 连接了 GitHub，**每次推送 `main` 都会自动部署**（Workers Builds），用户决定保留。之前「推送不等于部署」的规则因此不成立：今天约 11:00 用户在 GitHub 网页修改 ROADMAP（`7c436d9`）时自动部署了 `6e648bfd`，其中已含 E11 回执代码，而 E11 迁移是之后才执行的，**中间可能有几分钟纯文字回答返回 503**，迁移后恢复。此后的自动部署：`de26bb69`（`e043d4c`）、`6ff22435`（`0c277a1`，台北 11:14，当前线上版本，代码与 Claude 手动部署的 `e6f77263` 相同）。AGENTS.md 已改为「推送即部署」：只改文档可直接推送；含代码或配置的推送要先经用户同意；依赖迁移的代码先迁移、后推送；每次含代码的推送都记录 Worker 版本号。纯文字回答已由用户确认正常。

2026-09-26 11:07（台北）：用户先在 Supabase SQL Editor 执行 `supabase_study_text_receipts.sql`、`supabase_study_admission.sql`，核对两张表和 7 个函数都在（先迁移、后部署）；随后经用户授权，由 Claude 部署已推送的 `main`（代码等同 `e043d4c`，本地只多一个文档提交 `0c277a1`）到 `studywam-candidate`，Worker 版本 `e6f77263-1f1c-4880-b19c-52e3462e9200`，Cloudflare 记录时间 `2026-09-26 03:07:41Z`（台北 11:07）。部署前 `npm run verify` 共 1509 项通过。部署后检查：首页 200，未登录请求 `/api/ask-claude` 返回 401，未授权请求 `/mcp` 返回 401。本次上线：F12 第 2 / 2a 批、E11 纯文字回执、E12 2.8b–2.8d（本地验签在用户切换 Supabase 签名密钥前自动退回远程校验；合并准入已启用）、A4 页面拆分、Koozhan 清理。待办：用户发一道纯文字题确认回答正常；在 ChatGPT 里自测 F12；E12 复测。

2026-09-26（阶段调整）：用户决定上架路径放缓，先由本人用 ChatGPT（开发者模式）测试，**先把地基打好，律师放到最后**。§3 改为两个阶段。**第一阶段（地基）**：F12 第 2 / 2a 批部署并自测 → E12 上线 → F13 自助注销 → F13 内容安全①② → F12 写回 → F12 对话界面 → 支付宝上线（用户操作）→ 评估 F11。**第二阶段（对外）**：法律页面与律师审阅 → 上架准备与提交 → 帮助中心 → 海外收款 → 登录页 → App 上架。

2026-09-26（上架）：用户指出学生不可能自己打开开发者模式、手动安装插件。F12 第 5 批由「面向海外」改为**上架 ChatGPT 应用目录与 Claude 连接器目录**：上架后学生在目录里点「连接」即可，不需要开发者模式，也不用另装技能。分两步：**5a 技术准备现在就可以做**（Claude 授权支持 CIMD、教学方法写进服务说明、工具标题、英文、审核用测试账号）；**5b 提交要等 F13 第 5 批法律页面上线**，所以关键路径是律师审阅法律文本。年龄限制：ChatGPT 上架应用须适合 13–17 岁、不得面向 13 岁以下；Claude 要求 18 岁以上。

2026-09-26（产品完整化）：用户要求把支付、原生 App、登录页、隐私协议、用户说明等补进路线图，新增 **F13**（`PRODUCT_COMPLETION_PLAN.md`，10 批）。已定：法律文本由 Claude 起草、律师审阅后定稿；收款主体暂为个人；App 先把网站包壳上架；**普通用户可以主动注销**（现在只有被封号账号能注销）；**建立内容安全系统**（现在没有任何自动检测，封号全靠人工）——先只检测不处罚、运行两周，再定自动限制的规则。第 1 批法律文本草稿已完成（`docs/legal/`，中文四份 + 审阅说明）。C3、F7 并入 F13。

2026-09-26（F12 原生卡片实验）：用户指定优先验证“StudyWAM 内容 → ChatGPT 原生卡片”，并自行人工验收。第 2a 批已补全错题文字读取后的宿主原生卡片流程，不新增卡片 API、不写复习状态；全量 1513 项、类型检查及构建通过。本地就绪，未推送／部署；真实原生卡片生成与翻面仍待用户验收，步骤见 `AI_PLATFORM_PLAN.md` 第 2a 批。

2026-09-26（F12）：第 2 批「读学习状态」本地完成，新增 7 个只读 MCP 工具，读取云端学习概览、书本、错题文字、待复习与未删除记忆；仅 Max 等价权益，逐次校验账号／权限。新增共用摘要模块供 F11 复用，不返回图片或附件地址，不修改学习状态。新增 9 项测试，全量 1512 项、四套类型检查及构建通过；本地 Worker HTTP、授权页完整入口检查通过，详情见 `AI_PLATFORM_PLAN.md` §8。尚未部署；下一批为 F12 第 3 批，先确认 Q3（AI 写回前是否先征得学生同意）。

2026-09-26（E11 收尾）：第 2 批纯文字回执接入本地完成，SSE / JSON 在计费前取得单次执行授权；已完成或状态不确定时，学生确认后才换新编号重新生成。新增 12 项测试；全量 1503 项、四套类型检查与构建通过，完整应用 16 组中英文／日夜／宽窄屏检查通过，结果见 `E11_IDEMPOTENCY_DLQ_PLAN.md`。未迁移、未部署；按最新排序完成本批后暂停 E11，第 3 批不启动。下一项仍是 F12 第 2 批。

2026-09-26（排序校准）：用户认为最近进展多是重构与可靠性工作。原因是产品线在等用户：F12 第 2 批等 Q1 / Q2，E12 上线等授权；执行顺序里又列着「下一步技术准备 E11、A4」。现已：F12 的 Q1、Q2 定下（P-9、P-10）；§3 改为明确的「按顺序做 / 暂停」两张表，下一步是 **F12 第 2 批（读学习状态）**；E11 完成当前第 2 批后暂停，A4 不再新开批次；新增执行规则——**产品项被卡住时停下来问用户，不自动转去做工程项**。另外核对到 F12 第 1 批已随 `12dc295` 上线，用户可以直接在 Claude 里连接。

2026-09-26（可靠性）：E11 第 1 批回执数据层本地完成。新增纯文字状态回执、死信记录两表及带执行凭证的数据库操作；只有尚未进入计费／模型调用阶段的过期执行可接管，旧回调不能覆盖新执行。取消旧稿的回执故障放行。24 小时回执保留与 90 天死信保留不变，包含封禁清理、注销级联与浏览器权限隔离。新增 10 项测试，全量 1491 项、四套类型检查及构建通过，见 `E11_IDEMPOTENCY_DLQ_PLAN.md`；尚未接入请求或消费者，未执行线上 SQL，不能宣称线上已有防重复保护。下一批为 E11 第 2 批纯文字接入。

2026-09-26（工程收敛）：用户授权连续完成 A4 第 1–4 批，现已全部本地完成。做题页 1414 → 827 行、讲题页 789 → 508 行、付款页 705 → 395 行，独立展示组件与页面状态分离，页面外观和业务流程不变。新增 11 项交互测试，全量 1481 项、四套类型检查与构建通过；完整应用 1280/390 × 日夜 × 中英文检查通过，支付四种状态共 32 组。计划与证据见 `PAGE_SPLIT_PLAN.md`；GitHub 凭据不可用，未推送、未部署。E12 仍在积累计时数据，F12 第 2 批 Q1/Q2 仍未决定。

2026-09-26（性能）：E12 第 2.8d 批本地完成——带图任务提交合并准入查询，执行时重新校验封号并预扣；保留任务预留 → 任务开始 → 账本开始 → 模型的顺序，失败仍按执行归属释放额度。状态查询继续检查封号，缺函数与关闭开关保留原流程。新增 15 项测试；1470 项测试、四套类型检查、构建与 Worker dry-run 通过。未推送、未迁移、未部署；下一批 2.8e 上线与复测，逐步单独授权。

2026-09-26（性能）：E12 第 2.8c 批本地完成——纯文字回答的账号 / 封号 / 产品模式 / 套餐准入 / 预扣 / 开始标记合并为一次数据库调用，保留开关关闭与缺函数回退。用户确认修复 SQL 对「过期基础权益 + 有效预支订单」的判断差异，144 组权益组合与 TypeScript 一致；1455 项测试、四套类型检查、构建及 Worker dry-run 通过。新迁移 `supabase_study_admission.sql` 未在线上执行，未部署；下一批 2.8d 带图任务。

2026-09-26（性能）：E12 第 2.8b 批本地完成（`PERFORMANCE_PLAN.md` §2.8.11）：指定白名单接口改用 `jose` 本地验签与公钥缓存，HS256 / 公钥服务故障仍回退远程身份校验；封号检查保留，付款 / 社区 / 管理员 / OAuth 继续严格校验。学习阶段保存后刷新会话。全量 1429 项测试、四套类型检查、构建通过，完整应用 1280 / 390 × 日夜检查通过。未部署、未修改 Supabase 签名设置；下一批是 2.8c 合并纯文字回答前的数据库调用。

2026-09-25 夜（台北，用户本机部署）：用户把已推送的 `main`（`7db09df`，Supabase 注册 / 找回密码邮件按账号语言显示中英文）部署到 `studywam-candidate`，Worker 版本 `80f0fd74-f5f9-4dc8-8df8-df120e6a5540`；无数据库变更。Supabase 邮件模板已由用户在后台替换，英文注册验证码邮件实测通过（邮件标题仍为中文，可在后台调整）。

2026-09-25 23:33 前（台北，用户本机部署）：用户把已推送的 `main`（`12dc295`，英文界面第 5–8 批 + 讲题页选题说明修复）部署到 `studywam-candidate`，Worker 版本 `6af55863-fd01-462f-9e53-1d290dc77b84`；部署后 `https://studywam.com/` 返回 HTTP 200（2026-09-25 15:33Z 核对）。`fbcc41b` 之后的 10 个提交不含 SQL 迁移。

2026-09-25（英文界面）：F8 第一步英文界面第 2–8 批全部完成并推送到 `main`（`ENGLISH_I18N_PLAN.md` 各批实施记录）：存储值与显示名分离、外壳与登录、做题与讲题、书架 / 错题 / 卡片 / 复习、我的与其余页面、服务端提示按请求语言返回（`X-StudyWAM-Locale`）、英文界面时 AI 用英文回答（教学提示词仍是中文，追加回答语言要求，协议不变）。写死中文基线 2,659 → 约 90（余下为协议值与发给模型的提示词）。已于 `12dc295` 部署（见上条）；真实模型的英文回答质量验收需要授权付费调用，Supabase 注册 / 找回密码邮件模板需在后台另配英文版。

2026-09-25（AI 平台接入）：用户把「接入 ChatGPT / Claude 原生应用」定为下一步最重要的方向，新增 **F12**（`AI_PLATFORM_PLAN.md`）：读学习状态、写回学习状态、对话里的界面三层都做；面向海外，先由用户本人试验；**仅 Max**。ChatGPT 真实验收（B4）用户已确认可用。DeepSeek 应用无法接入；Gemini 只能在 Spark 任务里接入且门槛很多，暂不做。F12 第 1 批（Claude 接入 + 仅 Max）本地完成，待授权部署。排序：E12 → F12 第 1–3 批 → F8（可与 F12 第 3–4 批并行）→ F12 第 4 批 → F11。

2026-09-25 13:54（台北）：经用户授权，把已推送的 `main`（`fbcc41b`，E12 第 2.8a 批：线上计时与日志保存）部署到 `studywam-candidate`，Worker 版本 `ec7464ff-373e-4fe7-beac-332b7527e3fa`，Cloudflare 记录时间 `2026-09-25 05:54:46Z`。`https://studywam.com/` 返回 HTTP 200；无数据库变更。改动前数据从此开始积累。

2026-09-25（性能）：用户把回答速度列为高优先级，新增 **E12**（`PERFORMANCE_PLAN.md` 第 2.8 批），**排在 F8 之前**：登录校验改为本地验签；封号、套餐权限、预扣、标记开始合并为一次数据库调用；打开线上被动计时，不要求手动测试。DeepSeek 自身首字速度暂不处理。环境：Supabase 新加坡、Free 套餐。同日 F11 的 Q3–Q8 全部按建议定下（`NOTEBOOK_PROJECT_PLAN.md` P-10～P-14）。尚未实现。

2026-09-25（规划）：用户提出把书本扩展为「书本学习空间」（借鉴 Claude / ChatGPT Project），新增 **F11**，已写计划 `NOTEBOOK_PROJECT_PLAN.md`。已定：只对 Max 开放、资料存云端、资料仅本人使用、排在 F8 之后。同日又定：永久权益与开发者同 Max、降级后只读并在退订 90 天后清理资料、有权益时书本默认显示「对话」（P-7～P-9）；§11 余下 5 个问题按批次答复（同日已全部答复）。尚未实现。

2026-09-24（英文界面）：F8 第一步英文界面第 1 批完成——语言切换（我的 / 登录页）、`src/copy/` 全部中英两份，以及保证以后新功能同步英文的三道检查（类型、英文质量、写死中文只减不增）。AGENTS.md 文案规则同步更新。下一批：第 2 批存储值与显示名分离。

2026-09-24（夜）：用户提出为现有 StudyWAM 全站增加英文语言，先做计划。已建立 `ENGLISH_LANGUAGE_PLAN.md`，覆盖界面、服务端文案、异步任务与英文教学反馈；F8 的英文语言版进入规划，海外支付、课程与部署区域仍按原有清单单独评估。尚未开始实现或部署英文版。

2026-09-24 20:37（台北）：经用户明确授权，将已推送的 `main`（`ee36f0d`）部署到 `studywam-candidate`。Worker 版本 `72c22f7a-9773-4a5a-9dc9-8c5a78d9d58a`，Cloudflare 记录时间 `2026-09-24 12:37:39Z`；`npm run verify`、`git diff --check` 通过，`https://studywam.com/` 返回 HTTP 200。此前部署 `9a19d5b` 后的五个提交都已在 GitHub `main`，没有待推送提交；这五个提交不含 SQL 迁移。部署记录显示 Worker cron 为 `*/10 * * * *`；六项维护日志仍待核对。

2026-09-24（晚）：教学提示词优化（G1，`PROMPT_PLAN.md`）。第 0 批修复「应用附加要求被记进学习记忆」「问身份复述提示词」（`06d9cc1`）；第 1 批用付费测评重写做题与讲题检查提示词（提示阶梯、节点标记可靠性、讲题批注定位，`1d9feef`），现已随 `main` 部署；无数据库变更。

2026-09-24（续）：纸感改版与审查后横线对齐修复已 push；`main` 快进到与 `cloudflare-migration` 相同的提交，此后以 `main` 为发布分支。用户已删除 Netlify 站点，本仓库随之移除 `netlify/` 旧入口、`netlify.toml`、`@netlify/functions` 与只测旧入口的用例（D4）。本轮部署已确认 Worker 配置 `*/10 * * * *` cron；六项维护日志仍待核对，Netlify 删除后 Worker 是唯一的定时维护来源。

2026-09-24：用户指定的纸感 UI 改版 P1–P8 已完成并随 `main` 部署，执行与差异记录见 `PAPER_REDESIGN_PLAN.md`；实现依据为更新交接、精确资产和画板源码。各页面按 320/390/1280/1440px 日夜检查，P7 完成 Luna max 审查；V2 设计规范已在保留原文的前提下追加纸感修订。真实设备、认证账号与模型行为仍按各专项验收边界执行。

2026-09-22：用户授权连续完成 A1–A3，并推进无需人工介入的 Netlify 迁移。A1–A3 本地完成（3330 → 961 行）；D4 的 32 个共用实现已迁出 Netlify，Worker 依赖闭包不再进入旧部署目录。最终 1382 项测试、四套类型检查、前端构建和 Worker dry-run 通过。实施记录见 `APP_SPLIT_PLAN.md`、`NETLIFY_RETIREMENT_PLAN.md`，总交接见 `OVERNIGHT_REPORT_2026-09-22.md`。尚未 push / 部署。

| 已完成 | 说明 |
|---|---|
| **E8 性能第 1 批（本地）** | 2026-09-18 基于 `0c6c516` 完成发送 / 保存 / 识题 / Worker body 计时、500 条内存导出与本地 p50/p95 汇总；待提交，未 push / 部署。E1 第 2 批需另行授权 |
| **E10 性能第 3 批（本地）** | 2026-09-19 讲题首轮与最终汇总增量显示、内部字段截留、首轮未完成恢复；完整应用四组尺寸/主题验收。未 push / 部署，实施记录见 `PERFORMANCE_PLAN.md` 第 3 批 |
| **Symphony 独立调度服务核心（本地）** | 2026-09-20 按 `docs/SYMPHONY_PLAN.md` 完成配置热加载、Linear 适配、工作区生命周期、Codex app-server 编排、重试/终态 reconcile、状态接口与专项测试。未提交 / 未部署；真实 Linear/Codex 接入待验收 |
| V2 主线 W00–W14 | Working Line、节点四态、卡点、复习、讲题批注、报告、三主入口、支持面 |
| P1–P5 | 讲题上下文、键盘修复、历史恢复、完整对话上云、图片问答性能 |
| P6、卡点上云、免费用户新设备提示 | `docs/studywam-v2/DATA_AMENDMENT_2026-09-16.md` |
| ChatGPT 教学集成 B 阶段（文本） | `docs/CHATGPT_TEXT_PREVIEW.md`，本地闭环通过 |
| JS/JSX → TS/TSX | `0bebded` |
| **真实环境验收 B1 / B2 / B5 / B6** | 2026-09-17 用户确认通过（跨设备对话、卡点、P6、新设备提示、真机、权益计费） |
| **日期按本地时区计算（原 C1）** | 2026-09-17 修复并提交：`src/study/dates.ts`、`test/study-dates.test.ts` |
| **书架与书本 第 0 批（设计稿）** | 2026-09-17 用户确认；画布 https://claude.ai/artifact/KWNcWAH9fUPP1h2fgbco4x |
| **书架与书本 第 1–5.6 批（F9 本地部分）** | 2026-09-18 全部完成并经 Claude 验收：数据层、同步备份、按钮体系、书架与书本页、存进书本弹层、两轮修正。`a8155de` 时 1262 项测试通过 |
| **F9 已部分上线** | 2026-09-18 约 19:23 部署到 `studywam-candidate`（`013c80a`，含第 1–5.5 批）；`supabase_notebooks.sql` 当晚补执行（先部署后迁移造成一段时间同步失败，经确认无用户数据受影响）。第 5.6 批界面收尾与「保护」构建检查尚未 push / 部署 |

---

