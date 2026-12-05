# 交给 Codex 的任务（2026-10-19）

> 开工前先读 `AGENTS.md`，再读 `docs/CODEX_HANDOFF_2026-10-18.md` 的「A. 工作节奏」：不跑 verify，只跑点名的测试；一项一个分支、一个 PR；推送非 `main` 分支，不合并。
> 挪动代码或改名后，用 grep 找出引用旧位置的测试一并跑（AGENTS.md 已写入这条）。
> 本文件中的线上操作（wrangler、D1、Worker 变量、读写线上数据）**每一步都要用户在对话里单独授权**，没有授权不得执行。

## T1. D1 第二段第 1 批：按 C1 范围重写设计（做完停下，交用户确认）

- 用户已在 2026-10-19 决定采用 **C1**：学习领域整体搬到 D1，计费、付款、账号留在 Supabase。范围和要求见 `docs/D1_MIGRATION_PLAN.md` §5.0。
- 在分支 `codex/d1-records-design` 的设计文档（`docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md`）基础上，先合入最新的 `main`，再重写：
  1. 逐表核对搬迁范围，补上漏掉的、剔除不该搬的，每张表写明理由；
  2. 每个原有 SQL 函数在 D1 里由谁执行、怎样保证原子性；
  3. 计费交界处的设计：识别预扣、结算、退回、恢复，引用现有 reserve / settle / receipt 代码；
  4. 原设计里的硬性要求全部保留：JSONB 等价与 100KiB 语义、微秒精度、复习保护标记、冻结覆盖所有写入口、数据库层的旧 RPC 写入闸门、回滚前先排空、删除栅栏；
  5. 批次划分：每个 PR 写明文件、行为、验收标准和点名的测试。
- 只改文档，开 PR，然后**停下等用户确认**，不进入实现。

## T2. D1 第一段第 3 批：学习记忆上线（逐步授权）

- 步骤见 `docs/D1_MIGRATION_PLAN.md` §9 的「第 3 批上线步骤草稿」。**用户每次只放行一步。**
- 第 1 步（用户授权后才做）：
  1. `npx wrangler d1 create studywam-candidate-study`；
  2. `npx wrangler d1 execute studywam-candidate-study --remote --file=d1/0001_learning_memories.sql`；
  3. 在新的非 `main` 分支上，往 `wrangler.jsonc` 加 `d1_databases` 绑定 `STUDY_DB`，然后开 PR。**不设置** `LEARNING_MEMORY_STORE`。
- 每一步做完，把输出（database_id、命令输出、PR 链接）交给用户，然后停下。

## T3. 队友私下去问别人时，把学生称作「我这边学生」，还自称教过学生

**现象**（截图：私聊「Hazel ↔ Annie」）：Annie 去问 Hazel：「在吗？我这边学生下周考 P3，正在证 (z1z2)* = z1* z2*。我让她直接设 z = r e^{iθ}…但她说没听懂。」Annie 把自己当成了家教，把学生叫作「学生」。另外，`e^{iθ}` 没有公式分隔符，显示成了原始的 LaTeX。

**原因**：`cloudflare/api/teammates/prompt.ts` 的 `CLASSMATE_ASKING` 只要求 `ask.text` 是「自包含、60 词以内的问题」，没有规定以什么身份提问、怎么称呼学生、公式怎么写。

**做法**：
- 在 `CLASSMATE_ASKING` 里补充规则：发起私问的人是学生的**同学**，代表自己和学生去问。称呼学生用名字，或者「我同学 / my friend」，**不能**用「我的学生 / my student」。不能声称自己教过或讲解过学生没有发生过的内容；只能如实转述学生的原话或卡点，而且只能用讨论里真实出现过的内容。
- `ask.text` 里的数学要和可见回复一样，用行内 LaTeX 分隔符书写。
- 看一下私聊里显示 `ask.text` 的那条消息用的是什么渲染方式（MathText / DiagramText），确认带分隔符的公式能正常渲染。
- `TEACHER_ASKING`（老师被问、或老师去问别人）也一样：被问的一方是同学时，称呼学生的规则不变。

**测试**：在 prompt 的快照或包含检查里断言新规则存在，可以放在 `test/teammates.test.ts` 或现有的 prompt 测试里。`test/teammate-request.test.ts`、`test/teammate-private.test.ts`。**不调用付费模型。**
**真机**：让一位队友在私聊里去问另一位，看问话里怎么称呼学生，公式能不能正常显示。

**实施记录（2026-10-19，`codex/t3-private-ask-persona`，待父审核）**：在 `CLASSMATE_ASKING` 加入同学/同伴身份、真实姓名或 my friend/my classmate 称呼、不得称 my student；对过去话语、尝试和讲解的转述只能使用讨论里真实出现的细节，不得编造早先讲解、学生原话或理解，同时允许当前回合提出新解释。在 `TEACHER_ASKING` 加入教师身份、真实姓名或中性 the learner 称呼，以及相同的过往事实约束。两者的 `ask.text` 和可见回复都要求用 `$...$` 行内数学分隔符，状态 JSON 中正确转义 LaTeX 反斜杠，原有 60 词限制与私问协议保留。渲染调查确认 `TeammateChat.tsx` 把消息传给 `DiagramText`，`TeammatesPage.tsx` 以 `renderText={text => <MathText text={text} />}` 传入数学渲染器；没有改 UI。`test/teammates.test.ts` 新增两类提示词规则包含检查；三文件首次 32/32，历史事实约束收窄后首次队友测试因大小写敏感断言失败，调整断言后该文件 13/13。两次 Cloudflare 类型检查与最终 `git diff --check` 均退出 0。未调用模型；真实私聊措辞和公式显示仍待真机验收。日志：`/tmp/studywam-t3-tests-20261019.log`、`/tmp/studywam-t3-narrow-tests-20261019.log`、`/tmp/studywam-t3-narrow-tests-rerun-20261019.log`、`/tmp/studywam-t3-typecheck-cloudflare-20261019.log`、`/tmp/studywam-t3-narrow-typecheck-cloudflare-20261019.log`。

## T4. 联机房间里老师画图连续失败

**现象**（截图：联机「刷题组」）：
1. 老师想画「读数次数 n 和平均值不确定度」的关系，结果显示「这张图暂时无法可靠画出，先看文字版：…」。
2. 学生说「老师你画图失败了」，老师回复「我重新画一张：横轴读数次数 n，纵轴…看图两条…」，但**消息里根本没有图**，文字却在说「看图」。

**主 agent 初步判断**（已更正）：
- **函数图像和数据曲线其实已经支持**：图表类型 `plot` 可以画函数 `fns`、数据曲线 `series` 和标注点 `points`，见 `shared/diagramSpec.ts` 第 7–10 行和第 248–284 行，提示词里也有示例。之前写的「没有曲线类型」是错的。
- 失败更可能是 plot 的校验太严，模型写的内容没有通过。疑点有三个：
  - 表达式**只认变量 `x`**（`diagramSpec.ts` 第 110 行）。老师按「读数次数 n」写成 `0.05/sqrt(n)`，就会被判为 `invalid_expression`。
  - 坐标轴标签最多 12 个字（第 282 行），「平均值的不确定度 / cm」这样的标签过长。
  - 作图范围里有发散点或无定义区间时，采样点不够（`insufficient_*_samples`、`undersampled`）。
- 校验失败时：带了 `alt` 就显示兜底卡片（第一次）；没带 `alt` 的，图被整块删掉，文字却还在说「看图」（第二次）。

**做法**：
1. 先核实：用测试桩还原一次「图被校验拒绝、又没有替代文字」的情况，确认最终文字里有没有任何占位。如果没有，就改成**总是留下兜底卡片**：「这张图暂时无法可靠画出」，加上可以重画的入口。不能悄悄删掉，否则文字会指向一张不存在的图。
2. 在图表提示词里（`shared/copy/diagram.ts` 的 `diagramPromptSuffix`，以及老师、队友的图表段落）写清楚 plot 的硬性要求：自变量一律写成 `x`，坐标轴标签要短，作图范围要避开发散点。再加一条规则：消息里没有真正给出 diagram 块时，不要说「看图」「如图」。
3. 联机路径：确认房间消息的保存和显示（`roomCore` 写入、`RoomView` 用 `DiagramText` 渲染）不会丢掉合法的 diagram 块。可以写一个房间回合带合法 diagram 的测试。
4. 曲线图的可靠性改进放在 T5。T4 只做兜底卡片、提示词里写明能画哪些图和这些限制、核对联机路径这三件事。
5. 可选：Worker 日志里会打 `[study-diagram]` 审计日志（`diagramAudit`，带 code 和 reasons）。用户提供出问题那个时间点的日志后，可以确认具体是哪条校验没通过。

**测试**：`test/diagram-message.test.ts`、`test/diagram-reliability.test.ts`、`test/diagram-prompt.test.ts`、`test/diagram-kinds.test.ts`、`test/diagram-flow.test.ts`、`test/multiplayer-round.test.ts`、`test/multiplayer-client.test.ts`。另外跑 `npm run typecheck:app`、`typecheck:cloudflare`、`git diff --check`。
**真机**：在联机房间里请老师画一条曲线，确认不会再出现「文字说看图、却没有图」。

**实施记录（2026-10-19，`codex/t4-diagram-fallback`）**：先用新回归在旧投影器复现缺 alt 的已闭合失败图被整个删掉（首次 8/9，唯一失败为新回归）。现将失败图统一投影为仅含位置、`rejected:true`、安全 alt 的 descriptor；空 alt 可通过严格云校验、canonical 持久化及 restore 往返，非法原始 JSON 不入历史。未闭合 pending 仍不持久化，图数与长度上限不变。中英通用图表提示词及老师/同学图表段补充 plot 的 `x` 唯一表达式变量、`fns`/`series`/`points` 用法、短标签、避开奇点/无定义区间，以及无实际 `<diagram>` 块不声称“看图”。联机房间失败卡在可写 open 状态提供手动重画：使用当前仍在房间的 AI 名字点名，追加请求至现有草稿并聚焦，保留附件；超过输入上限时保留原草稿并显示长度提示。断线、关闭、提交和历史 AI 已离房时不提供入口，不自动发送或调用模型。核对 `readReply` → `finishRoomTurn` 的图块文本、`RoomCore.append` 原文写入以及 `RoomView` 的 `DiagramText` 显示；合法 plot 与失败卡均有挂载测试。

点名七文件最终 **85/85**：首轮因新测试语法、fixture 身份字段、规范化图块的精确字符串断言、图卡 CSS 选择器写错而失败；修正后只定向重跑受影响文件，`diagram-message` / `diagram-prompt` / `multiplayer-round` 41/41，`multiplayer-client` 29/29，其余三文件首轮 15/15。客户端第一次定向重跑还因测试 Vite 读取云环境 Supabase 变量而在 90 秒超时；夹具显式置空两项公开环境变量后，新挂载测试又因焦点断言抢在下一动画帧之前失败，改为等待一帧后通过。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests` 各自通过，`git diff --check` 通过。日志见 `/tmp/studywam-t4-repro.log`、`/tmp/studywam-t4-tests-first.log`、`/tmp/studywam-t4-tests-narrow.log`、`/tmp/studywam-t4-tests-client-rerun.log`、`/tmp/studywam-t4-tests-client-final.log`、`/tmp/studywam-t4-typecheck-{app,cloudflare}.log`、`/tmp/studywam-t4-typecheck-tests-final.log` 与 `/tmp/studywam-t4-diffcheck.log`，均记录真实退出码。与计划差异：按执行清单补了手动联机重画入口；T5 的表达式别名、定义域处理与自动重画仍属后续，未调用付费模型或查生产日志。待双账号真机检查失败卡、现有附件草稿及合法曲线在手机/iPad 的显示。未跑完整 verify、构建或浏览器。

**构建修复记录（2026-10-19）**：逐项复现两份 teaching-reply 测试的 46 项失败（82 项中失败 14，145 项中失败 32）。其中 10 项暴露产品不一致：conversation live/stop 仍把闭合空 alt 失败卡标成 `displayOnly`，导致停止、保存和恢复丢卡，而 T4 的 final/raw 历史投影已保留它（4 项逐切分保存、聊天/讲题各 3 项挂载停止/恢复检查）。现仅移除这处标记，保留安全临时标题、旧 `displayOnly` 读兼容及 pending 不持久化。其余 36 项是旧期望：冻结 oracle / 5b 差异 2 项、挂载 final 2 项、四种传输的坏 JSON 4 项、聊天/讲题隔离 8 项、闭合/纯失败图 16 项、evaluation-enabled 4 项。冻结参考显式保留 T4 前丢弃空 alt 的行为，测试单列用户批准的 T4 差异，精确检查位置、`rejected:true`、`alt:""`、单卡、无原始 JSON 及 restore 往返；保留切分、DOM、顺序和标题检查，并新增旧 `displayOnly` 恢复回归与 evaluation 开关全快照比较。已停止任务恢复后拒绝重启时保留失败卡，可重试失败任务的原行为继续单独检查。

Node 24、清除两项公开 Supabase 环境变量后，两份点名测试 **228/228**（chat 83、isolation 145，新增 1 项）；diagram-message / teaching-reply-equivalence / teaching-reply-boundary / diagram-reliability **104/104**；`rg` 找到的另 11 份直接引用测试 **184/184**（diagram-nested-stream、diagram-forbid、diagram-delimiters、diagram-bounds、history-practice-forbid、history-node-evaluation、explain-first-stream、multiplayer-round、on-demand-diagrams-api、on-demand-diagrams-history、practice-forbid-backup）。子测试计数由逐文件追加 `--test-isolation=none --test-reporter=tap` 核对；`typecheck:tests` 和 `git diff --check` 通过。未跑完整 verify、全部测试、构建或浏览器，未提交、推送或部署。

## T5. 函数 / 数据曲线图更不容易画失败（用户 2026-10-19 要求）

用户要求「新增曲线图」，但曲线图其实已经有了（`plot`），问题出在画的时候经常过不了校验。这项任务的目标，是让物理、数学里常见的「y 随 x 变化」的图能稳定画出来。**先做 T4。**

1. **先确认失败原因**：请用户在 Cloudflare Workers Logs 里，按出问题的时间段搜 `[study-diagram]`。`diagramAudit` 会打印 code 和 reasons，看清是哪条规则拒绝的。拿不到日志的话，就用 T4 截图里的场景（n 从 1 到 9，Δx/√n）构造几种模型可能的写法来复现。
2. **放宽变量名**：表达式里只出现一个未知标识符（比如 `n`、`t`、`m`）时，当作 `x` 处理；横轴标签默认就用这个变量名。出现多个未知标识符时，仍然拒绝。改 `shared/diagramSpec.ts` 的 `parseExpr` / `normalizeExpr`，`diagramSampling` 不用动。
3. **标签过长时缩短而不是失败**：坐标轴标签和曲线标签超长时，按字符截断并加省略号，不要让整张图失败。前提是不能截断 id 这类必须完全一致的字段（见 `str` 的 `exact` 参数）。
4. **发散点和定义域**：作图范围里有不可计算的点（比如 1/x 在 0 附近，sqrt 碰到负数）时，自动收窄到能稳定采样的连续区间，或者分段画。实在采样不够才判为失败。不能画出错误的竖线。
5. **离散数据**：像「读数次数 n = 1…9」这种只取整数的量，提示词里引导模型用 `series` 加 `markers` 画数据点，或者用 `fns` 配合 `domain`，不要用连续曲线去假装离散的数据。
6. **第 6 条暂缓：上线后根据 [study-diagram] 失败率再决定**（2026-10-19 用户明确决定，本次不增加模型调用）。原可选方案：**校验失败后自动修正一次**（可选，先评估成本）：服务端校验失败时，把失败的 `field:reason` 交给模型，要求它只重写这一个 diagram 块。按次计费的规则不变。这一步会多产生一次模型调用，**做之前先请用户确认**。

**测试**：`test/diagram-kinds.test.ts`、`test/diagram-bounds.test.ts`、`test/diagram-reliability.test.ts`、`test/diagram-message.test.ts`、`test/diagram-prompt.test.ts`。新增用例：
- 变量 n、t 被当作 x；多个未知标识符时拒绝；
- 标签截断；
- 1/x、sqrt(x-1) 的定义域收窄；
- 截图里的 Δx/√n 例子能画出来。

另外跑 `npm run typecheck:app`、`typecheck:cloudflare`、`git diff --check`。
**真机**：在做题、聊天、联机里各请 AI 画一条随 n 或 t 变化的曲线，比如误差随读数次数的变化、v-t 图。

## 实施记录

2026-10-19 T5 第 1–5 条，`codex/t5-plot-reliability`：离线复现 `0.05/sqrt(n)` 原先被拒、`sqrt(x-1)` 在 `[-99,1.01]` 有限采样不足；没有查询线上 `[study-diagram]` 日志，不能把复现原因当成线上审计结果。表达式允许一个单字母自变量，保留原始 `expr` 与学生角色证据；混合变量、未知函数和程序仍拒绝。全图函数变量一致时默认横轴用该字母，显式轴名不变。两套初次采样均不足时，利用已有 401 个点选最长连续有限区段、每侧最多 20 次二分、最多重采样一次并运行原可靠性评估；只在原可见定义域内收窄，少于 0.0001 或无有限区段仍拒绝。每个修复函数相对原一次验证最多额外 40 次边界求值与 801 次重采样；`diagramSampling.ts` 的 2001 常量仅描述未修复函数的单次采样加评估，模块和 renderer 阈值均未改。有限探针不能证明任意函数在整个区间数学正确；原 x 轴范围与标注保持不变。既有 `1/x` 断线及高频曲线拒绝回归保留。中英老师/同学绘图规则补充离散 `n=1…9` 用 `series`、`markers:true`、`smooth:false`，`fns`/`domain` 仅用于连续模型。长标签原已裁剪，本批只补轴/曲线标签、原文 forbid 和 exact id 的回归。

点名六文件首轮 84/86；修正单个端点采样的浮点坐标与混叠奇点误修复后，只重跑失败的 `diagram-bounds`、`diagram-reliability` 两文件，最终 27/27，通过的其余四文件首轮 59/59。`typecheck:app`、`typecheck:cloudflare` 通过；`typecheck:tests` 首次因新增测试的联合类型报错，修正后通过；`git diff --check` 通过。日志为 `/tmp/studywam-t5-tests-{first,final-narrow}.log`、`/tmp/studywam-t5-typecheck-{app,cloudflare,tests,tests-rerun}.log`，均保留真实 EXIT_CODE。与最初计划的差异：只有两套有限采样都不足才修复，避免把高频奇点曲线裁成伪可靠小段；中间单个有效点若经二分有足够连续宽度仍可修复。第 6 条自动修正按用户决定暂缓，上线后再看失败率；没有自动/付费模型调用。做题、聊天、联机的真实模型输出及手机/iPad 显示待验收。未跑完整 verify、构建或浏览器。
