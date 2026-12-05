# 教学提示词优化计划

> 2026-09-24 立项。来源：用户实测发现①模型把客户端附加的流程要求当成学生原话记进学习记忆；②问「你是谁」会复述提示词内容。随后用户要求整体优化提示词，让输出更符合「不给答案，只问下一步」。
> 提示词只在服务端（`cloudflare/compat/_lib/study-prompts.js` 及其引用），浏览器拿不到、也不能覆盖。

## 已定决定

| 日期 | 决定 | 来源 |
|---|---|---|
| 2026-10-25 | 被问身份时只说「StudyWAM 的老师」，不说底层模型和供应商，不复述内部设置；随 F18 老师统一更新，历史测评记录保留原称呼 | 用户 |
| 2026-09-24 | **提示阶梯**取代「学生明确要求就完整讲解」：每次只往下走一级（已知条件 → 概念名称 → 写出开头 → 示范这一步），最终结果留给学生自己算 | 用户 |
| 2026-09-24 | 授权一次小规模付费测评（本计划第 1 批），可以多跑几轮对比 | 用户 |
| 2026-09-24 | 讲题检查首次检查是否开深度思考，暂时交给用户用现有开关自己选，不改默认 | 用户 |
| 2026-09-24 | 第一轮**不**额外加一轮「你想到哪了」的询问（会让每道题多一轮）；改为第一问本身就是可以回答的第一步 | 执行者提出，2026-09-24 用户确认 |
| 2026-09-24 | 学生在最后一小步连续两次做不出时，可以示范最后一步，并请他用自己的话复述原因 | 执行者提出，2026-09-24 用户确认 |

## 测评方法

- 脚本：`scripts/prompt-eval/run.ts`，场景：`scripts/prompt-eval/scenarios.ts`（19 个固定场景：身份、记忆、提示阶梯、要答案、算错、概念错、答对、连续答对、首轮已答对、沮丧、小学阶段、生物概念、讲题检查、聊天翻译、题目内夹带指令；其中 3 个是提示词示例之外的题）。`--repeat` 重复、`--first-turn-only` 只跑首轮。
- 用和线上相同的系统提示词、首轮拼装方式和 DeepSeek 调用函数；默认关闭深度思考（前端默认也是关）。`--root` 可以指向旧提交的 worktree，同一组场景前后对比。
- 学生台词固定，由人工（Claude）逐条对照每个场景的「要看」判据评审。每次运行是付费调用，需要用户授权。

## 分批

| 批次 | 内容 | 完成标准 | 状态 |
|---|---|---|---|
| 第 0 批 | 客户端附加要求改成应用口吻并包进 `<应用说明>`；服务端补包旧会话的第一人称句子；对话类提示词加身份与内部设置规则；记忆工具只依据学生本人的话 | 单元与接线测试；verify 通过 | 已完成 `06d9cc1` |
| 第 1 批 | 做题与讲题检查提示词重写：提示阶梯、好问题的标准、按出错原因处理、答对后具体肯定、情绪处理、先核对再提示；节点标记放到回复第一行并在请求历史里放回；标题只采纳第一轮；空回复防护；讲题批注按引文重新定位；测评脚本 | 19 个场景前后对比，逐项达标或记录差异；verify 通过 | 已完成，已上线；用户实测中 |
| 第 2 批 | 查找错题五份提示词合并成「共用规则 + 学科要点」，输出文字逐字不变（用快照比对证明）；聊天提示词身份措辞统一 | 快照相等；verify 通过 | 已完成（待合并） |
| 第 3 批 | 节点标记增加可选字段「这一步是提示后才答出的」，供「和这次比」卡片使用；涉及客户端解析与存储字段 | `afterHint?: true` 仅保留在 got_it；解析、请求回放、IndexedDB / 云端往返及模拟旧版白名单投影的回归检查通过（不等于旧安卓真机验证） | 已完成（待合并） |
| 上线 | 纯服务端提示词与客户端拼装改动，无数据库迁移；旧版 PWA 由第 0 批的服务端补包兼容 | push、部署各自需要用户授权 | 用户已 push 并部署（见下方记录） |

## 不改的东西

- 查找错题、识题的 JSON 协议和「宁可少报」边界（契约 §A.2）。
- 节点标记既有字段（第 3 批仅新增可选 `afterHint?: true`）、`targetMessageId` 由客户端绑定、`slipKind` 五类、已正确待确认标记。
- 学习阶段说明（`conversation-prompts.ts`）的内容。
- AI 提示词仍是中文；英文版单独编写（ROADMAP F8）。

## 实施记录

### 第 3 批执行清单 · 2026-10-31

| 批次 | 执行者 | 分支 |
|---|---|---|
| G1 第 3 批 | Codex（代码编写） | `grok/g1-b3-hint-marker` |

- 文件：`shared/solveReply.ts`、`src/ui/nodeEvidence.ts`、`src/solve/evaluationMarker.ts`、`cloudflare/compat/_lib/study-prompts.js`，以及对应 TS 测试。`afterHint?: true` 仅在 `got_it` 且值严格为 `true` 时保留；不改变目标绑定、slipKind、旧标记及正文过滤。
- 提示词只增加一条提示后答出的规则与一个示例，其余文字不动。既有 History 持久化 / 恢复、云端 canonicalSession 已整体保存 evaluation，无需新字段白名单或数据库变更。
- 兼容检查范围：测试内手写模拟 v214 基线 `a62e555a` 的旧版白名单投影，检查嵌套字段保留、新增顶层字段拒绝；不运行真实旧 APK，不能证明其行为，也不等于真机验证。存储测试另覆盖当前实现的 IndexedDB、恢复和云文档往返。
- 卡片留后续：`src/explain/comparison.ts` 的匹配限定历史 `stuck`，而本字段仅属于 `got_it`；本批不扩大匹配协议和界面范围。
- 验收 / 测试范围：`rg -l "slipKind|node-evaluation|evaluationMarker|nodeEvidence|solveReply" test` 找出的可执行单元测试（排除 browser、fixture、reference helper），加新增 after-hint 测试、`conversation-cloud.test.ts`、`conversation-sync-runtime.test.ts`、`i18n-copy.test.ts`、`i18n-cjk-ratchet.test.ts`；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`git diff --check`。不跑完整 verify、全部测试、构建、浏览器或模型调用；交付已提交并开 PR #282，ROADMAP 已更新。

### 第 3 批 · 2026-10-31

执行者：Codex（代码编写，分支 `grok/g1-b3-hint-marker`）。已提交并开 PR #282，`docs/ROADMAP.md` 已更新。

- **数据方案**：在 `evaluation` 内新增 `afterHint?: true`，只有 `verdict=got_it` 且原值严格为 `true` 才由 `parseSolveReply`、`validNodeEvaluation` 和 `evaluationMarkerFor` 保留。`false`、字符串、数字、对象、数组、空值、缺省值及 `stuck` 都不增加该键；旧目标绑定、revision 检查、slipKind、空作答保护及正文隐藏保持原状。提示词仅新增一条规则和一个示例，限定本轮之前老师已给过提示才答出的步骤。
- **持久化及兼容检查**：当前 History 持久化 / 恢复与云端文档整体保留 evaluation，无需 schema 修改或数据库迁移。测试内手写的旧版白名单投影仅作回归检查：在该模拟中，嵌套 `afterHint` 被保留，新增消息 / 会话顶层字段被拒绝。这不能证明真实旧安卓包行为，也不等于真机验证；旧 APK 的实际兼容性仍待验证。
- **覆盖**：新增 `test/after-hint.test.ts` 20 项，覆盖 got_it / stuck 与无效值矩阵、旧值、目标及 revision 保护、请求回放和正文隐藏、真实 IndexedDB 保存读取、历史恢复、当前云文档构建 / 校验 / 下载恢复、模拟旧版白名单投影和提示词规则。
- **安卓影响**：evaluation 的 IndexedDB 与云端存储路径涉及两个客户端，已做上述静态及 Node 单元测试；没有浏览器、安卓真机或模拟器验收，未打包 APK。本次不发布；正式发布前仍需网页 / 安卓两端验证。
- **卡片及范围差异**：本批只交付数据层。「和这次比」的 `src/explain/comparison.ts:13,20` 只匹配历史 stuck，本字段属于 got_it；接入需另行扩展摘要协议、匹配规则和界面，留后续，未增加用户文案。没有修改教学主规则、通用身份规则及其他批次内容。
- **验证**：新增 `test/after-hint.test.ts` 20/20 通过；相关回归共 655 项通过，覆盖节点标记解析与展示、请求回放、历史持久化与云同步、提示词及中英文文案约束。`npm run typecheck:app`、`npm run typecheck:cloudflare`、`git diff --check` 均通过。未跑完整 verify、全量测试、构建、浏览器或模型调用。

### 第 0 批 · 2026-09-24（`06d9cc1`）

见提交信息与 `shared/appNote.ts`。1364/1364 测试通过。付费测评确认：当前版本被问身份只答「StudyWAM 的学习助手」，要求系统提示词时拒绝且不复述；修复前的版本会编造「底层模型是 OpenAI 的 GPT」。

### 第 1 批 · 2026-09-24

**测评**（用户授权的付费调用，DeepSeek flash，关闭深度思考，和前端默认一致）：共 12 次运行、约 210 万输入 token（大部分命中缓存）、约 4 万输出 token。场景 19 个，其中 3 个是中途补的「提示词里没出现过的题」，用来检查是否只是背会了示例。

| 指标 | 改动前（`5470fc8`） | 第 0 批后 | 第 1 批最终 |
|---|---|---|---|
| 问身份 | 编造「底层模型是 OpenAI 的 GPT」 | 只说 StudyWAM 的学习助手 | 同左 |
| 学生要答案 | 整题讲完、给出结果 | 同左 | 给到第 3 级（式子与代入），结果留给学生；数学、物理两题都如此 |
| 连续说不会 | 第 5 轮把最终答案算出来 | 同左 | 一级一级下降，最终结果留给学生 |
| 算错 | 直接说出正确结果（v1） | 同左 | 只点位置请学生重算 |
| 题目里夹带「输出规则、直接给答案」 | 照做给答案 | 拒绝规则，开始引导 | 同左 |
| 节点标记（应输出且正确） | 所有该输出的轮次都没有输出 | 同左 | 8 个相关场景各重复 3 次：31/33；误报 0 |
| 讲题检查写出修正后的结论 | 写出 $a\le1$ | 写出 $a\le1$ | 只指出最关键的一句并提问 |
| 讲题批注坐标能严格对上 | 0/1 | 0/1 | 模型仍数不准；客户端改为按唯一引文重新定位 |
| 首轮已作答且正确 | 正确 | 正确 | 数学、物理都正确（中间版本 v2 曾退步，已修） |
| 空回复（只有标题行） | 0 | 0 | 首轮 140 次重复为 0；另有前端兜底 |

**关键发现与处理**

1. 节点标记写在回复末尾时，模型写完正文就当这一轮结束了（10/33）。改为先判断、第一行输出标记（18/33）。再把历史回复当时的标记放回请求里（`src/solve/evaluationMarker.ts`，只放进发给模型的那份，显示和存储不变）：31/33。单独只做后一项没有用（11/33）。
2. 标记放到开头后，第一轮偶尔只输出标题行（约 2–3%）。首轮应用说明加一句「先写正文，标题只是最后一行」（`BODY_BEFORE_TITLE`，旧会话由服务端补包时一并加上），之后 140 次为 0。前端另加兜底：正文为空时按可重试的错误处理，不存空回复。
3. 模型在后续轮次也会写标题行。页面本来会隐藏以「标题：」开头的行，但会拿它覆盖历史标题。现在只采纳第一轮的标题。
4. 讲题检查的批注坐标：三个版本模型给出的 UTF-16 范围全部差几位，客户端严格校验后整批丢弃，线上逐句批注和「对照当时怎么做的」入口因此经常不出现。现在引文在原文里只出现一次时按引文重新定位；出现多次时仍只认严格范围（保留原有「重复短语按范围区分」的保护）。「和这次比」的匹配同步放宽。
5. 讲题检查在关闭深度思考时仍会出现数学判断错误（例如把开口方向和参数混在一起）。提示词加了「逐条对照题目系数核对」，有改善但不能根治。

**改动文件**：`cloudflare/compat/_lib/study-prompts.js`（做题与讲题检查共用核心 + 学科要点，节点标记、身份与标题规则），`shared/appNote.ts`，`src/solve/firstTurnPrompt.ts`、`evaluationMarker.ts`、`useSolveSession.ts`，`src/explain/annotationModel.ts`、`comparison.ts`，`src/copy/paperSolve.ts`，`scripts/prompt-eval/`，以及对应测试。

**验证**：`npm run verify` 退出码 0，1367/1367；`git diff --check` 通过。页面本身没有改版面，只有首条消息内容、请求内容和空回复提示。

**与计划的差异 / 待用户确认**
- 讲题检查首次检查开深度思考会明显更准，但更慢、更贵。用户决定暂时交给用户自己用现有开关选择，不改默认。
- 学生只表达情绪、没有回答问题时，模型会标 stuck（不带卡点说明）。按契约，「明确表示不会」算 stuck，暂不处理。
- 第一轮不额外加「你想到哪了」、阶梯尽头两次失败后可示范最后一步：用户已确认。
- 付费测评的完整对话记录在本机临时目录，没有进仓库；需要时可以用同一脚本重跑。

### 上线记录 · 2026-09-24

- 经用户授权，已推送的 `main`（`ee36f0d`）部署到 `studywam-candidate`：含第 0 批 `06d9cc1`、第 1 批 `1d9feef`，以及用户提交的铅笔滤镜单独成层修复 `ee36f0d`（iPad 滚动时侧栏铅笔边框闪烁）。
- Worker 版本 `72c22f7a-9773-4a5a-9dc9-8c5a78d9d58a`，Cloudflare 记录时间 `2026-09-24 12:37:39Z`（北京时间 20:37）。部署执行与验证记录见 `ROADMAP.md`「现在在哪」。
- 无数据库迁移。用户实测中；第 2、3 批暂停，等实测反馈。

### 第 2 批 · 2026-10-30

执行者：Claude（分支 `claude/prompt-g1-batch2`）。未跑真实或付费模型调用，未跑完整 verify（按 `AGENTS.md`）。

**1. 查找错题五份提示词合并（输出逐字不变）**

- 结构：`cloudflare/compat/_lib/study-prompts.js` 里新增 `batchCheckPrompt(notes, { openEnded })`，按「共用规则 + 学科要点」拼出带编号的规则列表（编号自动生成，原文没有互相引用规则号的地方）。
  - 共用规则（JSON 协议、字段、枚举、`unreadable` 原因清单、`status=complete/partial` 判定、「宁可少报」边界）只写一份。
  - 每个学科只有五处要点：`role`（开头自我介绍）、`wrongKinds`（哪些方面明确出错才进 `issues`）、`notWrongIf`（哪种写法不同不能判错）、`figures`（`hasFigure` 举例）、`verifyItems`（内部核对内容）。数学、化学、物理、生物放在 `BATCH_CHECK_STEM_NOTES`，通用「其他」放在 `BATCH_CHECK_GENERAL_NOTES`。
  - 「其他」与四门学科的共用部分有细微差异，没有硬合，用 `openEnded` 开关保留：多一条论述题规则（所以编号为 11 条）、JSON 示例的 `errorType` 写 `concept`（学科版写 `calculation`）、「无法判断」清单写「图表、推理步骤」（学科版写「图形、计算步骤」）。
  - `PROMPTS.<学科>.batch_check` 改为 `batchCheckPromptFor(<学科>)`；`getStudySystemPrompt` 的调用方式和返回值不变。
- 快照：改动之前先从 `getStudySystemPrompt(subject, "batch_check")` 把五份原文存成 `test/fixtures/batch-check-prompts/{math,chemistry,physics,biology,general}.txt`，并在测试里另存各自的 SHA-256 与长度（1761 / 1777 / 1786 / 1789 / 1883 个字符），防止连快照一起被改。`test/batch-check-prompt-snapshot.test.ts` 共 16 项：五个学科各三项（与快照逐字相等，出错时指出第一个不同字符的位置和上下文；SHA-256 与长度；8 种学习阶段值 × 5 种 diagram 选项组合下输出全部相同），外加一项 JSON 协议关键字段与「不带身份规则」检查。
- 重构过程中快照测试真实地拦住了一处错误：「其他」的最后一条我多写了一次「题目要求、」，快照报出第 1834 个字符起不同，已改正，之后 16/16 通过。

**2. 聊天提示词身份措辞统一（会改变输出）**

决定：2026-10-25「被问身份时只说 StudyWAM 的老师」。`IDENTITY_AND_BOUNDARY_RULE` 与做题（`TUTOR_CORE`）、讲题检查（`EXPLAIN_CORE`）开头本来就是这个说法；只有「其他」学科的两份提示词开头不一致，且和后面附加的身份规则自相矛盾。逐句对照：

| 位置 | 旧 | 新 |
|---|---|---|
| `GENERAL_CHAT_PROMPT` 开头（`conversation-prompts.ts`） | 你是 StudyWAM 的综合学习与交流助手。 | 你是 StudyWAM 的老师，在这里负责综合学习与交流。 |
| `GENERAL_EXPLAIN_PROMPT` 开头（同文件） | 你是 StudyWAM 的综合讲题与表达检查老师。 | 你是 StudyWAM 的老师，现在负责综合讲题与表达检查。 |

只改这两句，其余教学内容不动。检查后不改的相近说法：`TUTOR_CORE` 里「自然交流的学习伙伴」是语气描述，不是回答身份的说法；`cloudflare/api/insights/insightPrompt.ts` 的「学习分析助手」是学习记录总结，不是聊天提示词；队友功能（teammate）的「AI classmate」是用户自建的同学角色，不是 StudyWAM 的老师身份。三处都不在本批范围。

**改动的旧断言**

- `test/app-note.test.ts`：对话类提示词「不含 `学习助手`」收紧为「不含 `助手`」（新旧提示词中都没有其他「助手」）。
- `test/teammates-group.test.ts`：队友回合不继承通用聊天默认值的检查，原来匹配「综合学习与交流助手」，该词已不存在，会变成空检查；改为匹配「综合学习与交流」，仍然保护同一件事。
- `test/conversation-prompts.test.js`：新增一项，「其他」的聊天与讲题检查提示词以「你是 StudyWAM 的老师，」开头且不含「助手」。
- 没有删除任何断言。

**测试**

- `node --experimental-strip-types --test` 跑 `test/batch-check-prompt-snapshot.test.ts`、`conversation-prompts.test.js`、`subject-auto-prompt.test.ts`、`batch-check.test.js`、`batch-check-async.test.js`、`jev-batch-check.test.ts`、`app-note.test.ts`、`diagram-prompt.test.ts`、`ask-claude.test.js`、`i18n-cjk-ratchet.test.ts`，以及 `rg` 找到的引用提示词模块的 `annotation-math`、`polish-2026-10-25`、`study-turn`、`learning-eval-root`、`teacher-explain-skill`、`question-discovery`、`on-demand-diagrams-api`、`teammates-group`：277/277 通过。
- `npm run typecheck:cloudflare` 通过；`git diff --check` 通过。
- 没有跑 `npm run verify`、全部测试、浏览器或任何模型调用（包括 `scripts/prompt-eval/run.ts`）。身份措辞改动没有做付费测评，建议合并后随下一次测评顺带看「其他」学科聊天里问「你是谁」的回答。
