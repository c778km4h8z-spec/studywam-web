# 体验打磨（2026-10-31 用户访谈）

> 来源：2026-10-31 主 agent 采访用户，用户逐项拍板。方向：接下来一个月先**打磨现有体验**，以用户本人使用为准。
> 0016 迁移（后台记忆整理）、E11 原子收尾迁移、#261 云同步向前兼容：**全部搁置**，不在本计划内。
> 分工（用户决定）：**主 agent（Claude）只出前端 UI 设计稿**，和用户一起定排版；**小修由别的执行者（Codex 等）按本计划实施**，主 agent 审核、开 PR、合并。

## 0. 分工表

| 批次 | 内容 | 执行者 | 分支 | 依赖 | 状态 |
|---|---|---|---|---|---|
| P1 | 加载占位小而淡；学生计划读取卡住 | Codex | `codex/polish-p1-shimmer` | 无 | 已合入 main（#302 `c920d981`） |
| P2 | 新手访谈搬进老师对话；新话题先摸底 | Codex | `codex/polish-p2-onboarding-in-chat` | P1 已合入 `main c920d981` | 已合入 main（#305 `05400eaf`）；见 §3 |
| P3 | 三颗球：去掉等待空心点、挪位置、8 种动作按阶段都出现、节奏放慢并有快慢；全站动效放慢 | Codex | `codex/polish-p3-motion` | 无（与 P1/P2 并行） | 已合入 main（#304 `b91c1f39`）；含批改补写 13px 回归修复 |
| P4 | 删除「我自己想出来了」（selfClaim） | Codex | `codex/polish-p4-remove-self-claim` | P3 已合入 main | 已实现，PR #306 待合并 |
| P5 | 从其他 AI 导入记忆 | Claude（Sonnet 子 agent） | `claude/polish-p5-memory-import` | 在 P2 分支上继续（同改老师提示词），PR 写「先合 P2」 | 已实现，待审核（P2 已合入 main，直接从 main 开） |
| P6 | 等待说辞改为老师自己说在做什么 | Claude（Sonnet 子 agent） | `claude/polish-p6-live-status` | P4、P5 已合入 main，直接从 main 开 | 已实现，待审核；生产开关 `STUDY_LIVE_STATUS_ENABLED` 默认关 |
| D1 | 老师批改（红笔批注）+ 老师对话页重做：设计稿 | Claude（主 agent） | — | 无 | 第二轮定稿（2026-10-31）；照片批改第一版用户同意只做圈、叉、勾和短补写（2026-11-01），见 §6 |
| D1-1 | 批改协议 + 落位引擎（纯逻辑 + 测试） | Claude（主 agent，用户 2026-11-01 指定亲手做） | `claude/d1-1-annotation-protocol-layout` | 无 | 完成，见 §6.2 |
| D1-2 | 老师提示词 + 服务端：写出批改 | Claude（主 agent，用户 2026-11-01 改派） | `claude/d1-2-marks-prompt` | D1-1 合入 | 完成（默认关），真实模型效果待用户授权自测，见 §6.4 |
| D1-3 | 作业纸与批改渲染（边讲边画），默认关 | Claude（主 agent，用户 2026-11-01：设计稿是 Claude 写的，前端也由 Claude 做） | `claude/d1-3-marks-render` | D1-1 合入；与 D1-2 并行 | 完成（默认关），真实浏览器验收待用户同意，见 §6.3 |
| D1-4 | 点开标记、旁支追问、我不同意、就地订正 | Claude（主 agent，用户 2026-11-01 同意） | `claude/d1-4-mark-actions` | D1-2、D1-3 | 完成（默认关），见 §6.6 |
| D1-5 | 学习记录从批改推出 | Codex | `codex/d1-5-marks-learning-impl` | D1-4；新表迁移已执行 | 已实现，PR #308 待合并 |
| D1-6 | 删掉节点竖线与四态的组件和旧样式，打开开关 | Claude 审核后决定执行者 | — | D1-5 + 用户真机看过 | 待定（显示上已于 2026-11-01 先去掉，见 §6.7） |
| D1-7 | 照片批改（圈、叉、勾、短补写） | 待定 | — | D1-3；准确率测试需用户授权付费调用 | 待定 |

两条链并行：P1 → P2 → P5，P3 → P4；两条都合入后做 P6。实施记录写在各批小节末尾的「实施记录」下，互不冲突。

## 1. 用户决定（访谈原话整理）

1. **等待状态（三颗球）**
   - 去掉三颗球左边的「等待空心点」（`.msc-line-pending-glyph`）——它和上方回答的节点圈错位，看起来有两个圈。
   - 三颗球放在**下一条老师回复第一个字会出现的位置**，文字出来时原地替换，不跳。
   - 8 种动作**都保留**，按阶段对应，但改逻辑、**补齐阶段**，让每种动作都真的会出现（现在只看得到「思考」「读题」两种）。
   - 节奏**放慢**，并且**有快慢变化**：不要一直太快，也不要一直太慢。
2. **全站动效**：节奏太快、感觉怪，整体放慢、统一节奏。
3. **加载占位**：小而淡。只在内容所在位置出现，尺寸接近真实内容，避免加载完页面跳一下；加载太久就收起。
4. **新手访谈**：不再放在页面顶部，**搬进老师对话**，由老师第一次聊天时自然地问；「我的 → 学习档案」里仍可手动改。
5. **讲解深浅**：用户选了「大学」，老师就默认懂高深概念，直接拿学生没学过、正要学的知识点反问。改为：**新话题先摸底**——先确认学生对关键概念的了解程度，再定深浅；「先讲清楚再问」「先问学没学过」「按年级调深浅」由老师灵活选用。
6. **「我自己想出来了」**：整套删掉。
7. **节点体系**（左侧竖线、节点四态、「这里想岔了 / 这里停一下」标签）：整套换成**老师批改**（§6），卡点、复习、报告改从批改推出。这一项随 D1 设计稿定稿后再排实施批次，**P1–P4 不动节点体系**。
8. 用户还会发截图补充问题，收到后追加到 §7。
9. **从其他 AI 导入记忆**（§5a）：复制提示词 + 粘贴结果；用 DeepSeek 整理；不逐条确认，直接全部保存；入口在记忆页和老师第一次见面时。
10. **等待说辞对不上**（「对一对你写的」「正在读题目里的图」等有时和实际不符）：改为**老师自己说在做什么**（§5b）；没有摘要时用 Claude 式短词（Pondering / Honing 之类），中文另写自然的口语短词，不硬译。

## 2. P1 加载占位小而淡；学生计划读取卡住

**现状（主 agent 调查）**

- 首页顶部那一大块米白色方块，是 `OnboardingInterview` 读取学生档案时的 `LoadingShimmer variant="profile"`（`src/studentPlan/OnboardingInterview.tsx:89`）。
- 颜色：`src/ui/LoadingShimmer.css:3` 的底色用了 `var(--edge)`，这是边框色——夜间是 `#ECE4D6`（`src/theme.css:127`），所以夜间是刺眼的米白大块；日间反过来是深色块。
- 卡住（本轮评审后纠正）：真实 API 在取消或过期时抛 AbortError，不返回 null。hook 原先在 render 中改写 `current.current`；并发账号切换渲染被 Suspense 挂起而未提交时，也会让已提交账号的请求失效，其结果被丢弃，页面继续 loading，且没有新 effect 启动替代读取。已用真实 API 的 Suspense 回归测试复现。

**要改的文件**：`src/ui/LoadingShimmer.css`、`src/ui/LoadingShimmer.tsx`（如需）、`src/studentPlan/useStudentPlan.ts`、`src/studentPlan/OnboardingInterview.tsx`、`src/studentPlan/StudentProfilePage.tsx`（只核对）。

**行为规则**

1. 占位底色改成淡墨：与 `.msc-skeleton-line`（`src/msc-theme.css:1166`）同一写法 `color-mix(in oklab, var(--ink) 8–10%, transparent)`，日夜都淡；扫光用同样很淡的颜色，不用 `--paper` 实色。
2. 尺寸收小：`profile` 变体高度接近真实表单的第一屏（标题一行 + 两行字段），不再出现 7rem 大块；最大宽度跟随内容列。
3. （评审修订）请求只由已提交的作用域持有，未提交的渲染不能使其过期；真实取消、账号切换和 StrictMode 重启不能卡住当前读取。删除当前有效读取返回 null 的不可达处理；`OnboardingInterview` 在 `!plan.data && !plan.loading` 时不渲染。
4. 首页访谈占位最长显示 8 秒，超时收起（不显示报错）；档案页读取未结束时保留占位（`expiresAfterMs={null}`），失败后显示小字和重试。
5. `prefers-reduced-motion` 下静止。

**验收**

- 夜间、日间首页都不再出现大块浅色 / 深色方块；读取慢时只有一小块很淡的占位，读完无明显跳动。
- 读取被取消或返回空时，占位会消失，不会永久停留。
- 不改 `EntitlementLoading`（另一套骨架）。

**测试范围**：`test/student-plan-render.test.ts`、`test/polish-2026-10-25.test.ts`、`test/working-line.test.ts`（引用了 LoadingShimmer）、`test/design-tokens.test.ts`、`test/i18n-cjk-ratchet.test.ts`；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

**实施记录**：

- 2026-11-01，执行者 Codex。`LoadingShimmer` 底色与扫光统一为 8% 淡墨，profile 移除 7rem 块，保留标题与两行字段；宽度仍受内容列与 40rem 上限约束。共享占位挂载 8 秒后收起，卸载清理计时器，保留 reduced-motion 静止规则；未改 `EntitlementLoading`。
- 首轮误把 null 当作真实取消结果，评审后已移除该处理和 nullRead 伪造 API。首页无数据且不再加载时不渲染访谈。已核对 `StudentProfilePage.tsx` 的失败提示和重试，未修改该文件。
- 首轮验证：指定五个测试文件 101/101 通过；两项定向 typecheck 与 diff 空白检查通过。首轮 null 测试未覆盖生产路径，本轮已替换，详见下面评审修复记录。
- 与计划的差异：功能范围无差异；按本次只读范围未更新 ROADMAP。沙箱内 `.git` 只读，分支 `codex/polish-p1-shimmer`（基于 main `c5d90119`）由主 agent 建立、提交 `648ad7b5` 并推送，待合并。
- 安卓影响：同份 UI 在下一次 APK 打包后生效，仅调整占位展示和学生计划读取状态；未改登录、存储、外部域名或安全响应头。未做安卓真机或日夜视觉验收，需主 agent 后续确认。

**评审修复记录（2026-11-01）**：

- 真实卡住原因：React 并发 / Suspense 下未提交的账号切换渲染改写了当前作用域，使已发出的读取被判失效，loading 一直为真。当前作用域与 auth 引用改在 effect 中更新，只接受已提交渲染；保留账号隔离、请求序号和 AbortController 校验；去掉首轮的 null 特殊处理与伪造 API，改为真实生命周期回归测试（未提交切换、StrictMode 首次取消、登出取消）。
- 清理全部废弃 block 选择器；8 秒收起只用于首页访谈，档案页读取未结束时保留占位。
- 验证：上述五个测试文件 + 档案页占位测试全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。提交见 PR #302。
- 安卓影响：下一次 APK 打包带入；未改会话刷新协议、存储或生产配置；未做真机与日夜视觉验收。

## 3. P2 新手访谈搬进老师对话；新话题先摸底

**现状**

- 访谈表单 `OnboardingInterview` 在 `src/App.tsx:992` 渲染在每个页面顶部，档案 `onboardedAt` 为空就一直出现。
- 老师已经有：「关于这位学生」注入块、`profile_update` 等计划工具、`study-choices` 选项卡（见 `docs/STUDENT_ECOSYSTEM_PLAN.md` §4.2–§4.5）。
- 讲解深浅只由 `learningStagePrompt()`（`cloudflare/compat/_lib/conversation-prompts.ts:25`）按学段给一句话；「大学」那句是「可以使用专业术语」，没有要求先确认学生懂不懂。

**要改的文件**：`src/App.tsx`（去掉顶部访谈）、`src/studentPlan/OnboardingInterview.tsx`（保留 `InterviewForm` 供档案页使用，或按实际引用整理）、`cloudflare/compat/_lib/conversation-prompts.ts`、老师计划工具规则所在文件（`STUDENT_PLAN_TOOL_RULES`，执行者先 `rg` 定位）、相关 copy。

**行为规则**

1. 页面顶部不再显示访谈表单。「我的 → 学习档案」保留完整表单，可手动填和改。
2. 档案 `onboardedAt` 为空时，「关于这位学生」块里加一行标记（英文，不增加 CJK），老师在**第一次合适的时候**用一两个 `study-choices` 选项卡自然地问：学段年级、在学科目、下一场考试（可跳过）。问到就用 `profile_update` 当轮记下。不打断学生正在问的题：学生一上来就带着题，先帮他做题，在合适的停顿再问。
3. 记下学段和科目后标记 `onboardedAt`（字段已存在，**不需要迁移**；若当前接口不允许由老师写 `onboardedAt`，执行者在实施记录里写明做法，不得新增迁移）。
4. **先摸底**规则（所有学段，写进 `learningStagePrompt` 的通用部分）：
   - 学段只是**上限和起点**，不等于学生已经掌握该学段的每个概念。
   - 进入一个新话题、或要用到一个学生可能没学过的概念时，先用一句话确认他对关键概念的了解（可以用选项卡：「学过，记得」「学过，忘了」「没学过」）。
   - 没学过 / 忘了：先用大白话讲清概念和一个例子，再问一个简单问题确认懂了，之后才引导做题。
   - **不要拿学生正要学的那个知识点反问他**。
   - 学过：按原来的引导方式，一步步问。
   - 三种做法（先讲再问、先问学没学过、按年级调深浅）由老师按情况灵活选用。
5. 「大学」那句改为：可以用专业术语，但每个新术语第一次出现要解释；不默认学生熟悉本专业以外的概念。

**验收**

- 新账号进入首页，顶部没有表单；第一次和老师聊天时，老师在合适时机用选项卡问学段 / 科目，选完后档案页能看到。
- 提示词快照测试里能看到摸底规则；`learning_stage=university` 的提示词含「新术语首次解释、先确认是否学过」。
- 真实模型效果（如上次化学的例子）需要付费调用验收，**本批不调用模型**，留给用户自测。

**测试范围**：`test/conversation-prompts.test.js`、`test/learning-stage-refresh.test.ts`、`test/student-plan-render.test.ts`、`test/help-onboarding-ui.test.ts`、`test/subject-auto-prompt.test.ts`、`test/batch-check-prompt-snapshot.test.ts`（确认未受影响）、`test/i18n-cjk-ratchet.test.ts`，以及 `rg -l "OnboardingInterview|STUDENT_PLAN_TOOL_RULES|learningStagePrompt" test` 找到的其余测试；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

**实施记录**（2026-11-01，Codex；含 Entire 评审修订）：

- 移除 `App.tsx` 顶部访谈和旧学段引导入口。资料页使用独立的 `StudentProfileForm`，保留完整资料、学段设置、手动修改及失败重试；删除没有产品引用的 `OnboardingInterview.tsx`、`onboardingSteps.ts`、访谈专用选项字段与中英文文案，以及相应旧访谈测试。资料编辑的差异补丁断言移到 `student-profile-draft.test.ts`，每周时间预设改由资料页表单的行为测试覆盖。
- 老师可写计划且基本信息缺失时，在「关于这位学生」中加入英文 pending 标记：现有 `profile.gradeYear` 与账号有效 `learning_stage` 均未提供，或 `profile.subjects` 为空。任一年级或有效学段配上非空科目即可消除标记，与 `onboardedAt` 无关；已填学段即使尚无档案也显示给老师，避免重复问。标记计入原有 1,200 字预算，标签映射与正文共用同一裁剪逻辑。只读、记忆生成关闭、工具关闭、同学回合不发起访谈。
- `STUDENT_PLAN_TOOL_RULES` 要求先帮学生处理当前题目，再择机简短补问缺少的基本资料，用一两张选项卡自然交流；每轮最多一张卡，年级与科目当轮 `profile_update`，问清并存好后回到学习。考试可跳过，有名称和日期才写入；已知或学生手动编辑的信息不得猜写或反复追问。
- 所有学段与未指定学段共用「新话题先摸底」规则：先确认关键概念是否学过；忘了或没学过先解释并举例，再问简单问题确认理解。该规则优先于学科要点的定义复述或原因提问。大学提示明确新术语首次解释，不假定学生熟悉专业外概念。
- 删除 `LearningStageSettings` 无人使用的 onboarding 参数、关闭状态和跳过操作，并清理帮助引导对旧学段输入框的等待逻辑。`STUDENT_PLAN_ENABLED` 关闭时，学段仍可在「我的」页设置，无新增弹窗。
- **与计划的差异**：现有老师工具不支持账号 `learning_stage`，并禁止写 `onboarded`。保留权限，不新增迁移、不代写 `onboardedAt`；访谈状态直接由基本资料是否齐全决定。聊天中明确告知的学段可用已有 `memory_add` 记住，账号学段由学生在设置页手动修改。
- **验证**：单元测试 **123/123 通过**，文件为 `batch-check-prompt-snapshot.test.ts`、`conversation-prompts.test.js`、`help-onboarding-ui.test.ts`、`i18n-cjk-ratchet.test.ts`、`learning-stage-refresh.test.ts`、`student-plan-context.test.ts`、`student-plan-render.test.ts`、`student-plan-tools.test.ts`、`subject-auto-prompt.test.ts`、`student-profile-draft.test.ts`、`canonical-session.test.js`。覆盖基本资料缺失及补齐、工具写入后标记消失、旧完成时间不掩盖缺项、只读与同学回合不访谈，以及现有资料页行为；删除只检查 `App.tsx` 源码的断言。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare` 与 `git diff --check` 通过。未跑完整 verify、构建、浏览器驱动或截图，未调用真实模型。
- **风险与安卓影响**：访谈时机和选项卡表达仍需用户真实模型自测；账号学段不会因聊天自动出现在资料页学段设置中。安卓沿用同份前端与服务端提示词，入口及死代码清理随下一次 APK 打包生效；本批未改登录、会话、存储协议或生产开关，未做安卓真机验收。

## 4. P3 三颗球与全站动效节奏

**现状**

- 等待行：`src/ui/WorkingLineTranscript.tsx:708–719`（2026-11-01 #298 后行号；原 661–676），左侧 `.msc-line-pending-glyph`（呼吸空心点，`src/msc-theme.css:468–491`），右侧 `BounceDots` + 状态短语 / 计时。
- 动作选择：`src/ui/bounceMotion.ts` 的 `motionForPhase()`。8 种动作：`read`、`orbit`、`open`、`think`、`draw`、`swap`、`gather`、`chat`。老师对话里实际只走到 `read` 和 `think`（`swap` 只在讲题或学生作答后，`orbit`/`open` 只在启动页，`chat` 只在队友页，`draw` 要画图）。
- 动画：`src/msc-theme.css:4172–4300`，`--msc-bounce-t: 2.6s`，其余动作 1.5–1.8s。
- 全站时长：`src/theme.css:77–79`，`--dur-fast 120ms`、`--dur 200ms`、`--dur-slow 320ms`；扫光 `calc(var(--dur) * 9)`。
- 已发出的阶段（`src/ui/statusPhrases.ts`）：`preparing`、`reading`、`discovering`、`reasoning`、`checkingStudent`、`composing`、`finalizing`、`drawing`、`waiting_for_previous`。

**要改的文件**：`src/ui/WorkingLineTranscript.tsx`、`src/ui/bounceMotion.ts`、`src/ui/useBounceMotion.ts`、`src/msc-theme.css`（bounce 与 pending 段）、`src/theme.css`（时长令牌）、`src/ui/LoadingShimmer.css` 中的扫光时长（若 P1 已改，以 P1 为准，避免冲突：P3 只改 `theme.css` 令牌）。

**行为规则**

1. 删除 `.msc-line-pending-glyph` 元素和样式。
2. 三颗球放在下一条老师回复第一个字会出现的位置：与老师回复正文左边缘、首行基线对齐；第一个字出来时原地交接（沿用现有 `gather` 收拢），正文不发生纵向跳动。
3. 阶段 → 动作（主 agent 决定，按阶段对应、每种都会出现）：

   | 阶段 | 动作 |
   |---|---|
   | `preparing` | `open` |
   | `reading`、`discovering` | `read` |
   | `checkingStudent` | `swap` |
   | `reasoning` | `think` |
   | `composing` | `chat` |
   | `drawing` | `draw` |
   | `finalizing`、`waiting_for_previous` | `orbit` |
   | 第一个字到达（终结） | `gather` |

   队友页保持 `chat`；启动页、批量检查池按原映射。
4. 每种动作最少显示 1.6 秒（`BOUNCE_MINIMUM_MS` 800 → 1600），阶段切得太快时排队播放，保证用户能看清；但回答文字一到就立即收拢，不为了凑时长拖住正文。
5. 节奏：
   - 整体放慢：每种动作一个循环 2.4–3.6 秒（`think` 由 2.6 秒调到约 3.2 秒，其余同比放慢）。
   - **有快慢**：每个循环内要有加速和停顿（关键帧里放一段约 20–30% 的慢拍或停顿），三颗球之间错相位；同一阶段持续超过 6 秒时，在两档速度间缓慢交替，不能一直匀速。
   - 具体数值执行者可调，写进实施记录；最终手感由用户在真机上看。
6. 全站动效放慢：`--dur-fast 120 → 160ms`、`--dur 200 → 280ms`、`--dur-slow 320 → 420ms`；按下反馈（`transform`）保持 `--dur-fast`，不让点按变迟钝。
7. `prefers-reduced-motion` 下三颗球静止、无扫光。

**验收**

- 等待时只看到一组三颗球，没有额外的圈；位置在老师回复开头，文字出来不跳。
- 正常一轮带图提问能依次看到 `open → read → think → chat → orbit`，学生作答后能看到 `swap`，画图能看到 `draw`；单元测试覆盖完整映射。
- 动作不再显得急促；页面切换、弹窗、列表进出场变慢但不拖沓。

**测试范围**：`test/bounce-motion.test.ts`、`test/bounce-learning-path.test.ts`、`test/conversation-motion.test.ts`、`test/working-line.test.ts`、`test/transcript-behavior.test.ts`、`test/motion.test.ts`、`test/list-motion.test.ts`、`test/presence.test.ts`、`test/mobile-drawer.test.ts`、`test/mobile-shell-layout.test.ts`、`test/appearance.test.ts`、`test/client-review-fixes.test.ts`、`test/homework-check-ui.test.ts`、`test/explain-format-recovery.test.ts`、`test/help-onboarding-ui.test.ts`、`test/mcp-widget-ui.test.ts`、`test/session-stop-behavior.test.ts`、`test/design-tokens.test.ts`；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。断言里写死的旧时长 / 旧映射按新决定更新，保留业务断言。

**实施记录**（2026-11-01，Codex，`codex/polish-p3-motion`；基线 `c5d90119`）

- 删除等待行 `.msc-line-pending-glyph`、空 `.msc-line-margin` 和相应旧样式；等待行横向 padding 为 0，采用回复首行的字号 / 行高建立基线，状态短语仍为 12px。适配 #299 已顶格的正文，未修改 `workingLineFlat.css`、`LoadingShimmer.css`，未动 D1-3 / D1-4 的 `marksIndex`、`onMarkAction` 接线。
- 最终阶段 → 动作：`preparing → open`；`reading / discovering → read`；`checkingStudent → swap`；`reasoning → think`；`composing → chat`；`drawing → draw`；`finalizing / waiting_for_previous → orbit`；首个可见正文 → `gather`。兼容既有调用：讲题池以及学生作答后的做题池仍通过 `reasoning` + 上下文表达核对作答，共享 helper `bouncePhaseForContext` 先将此信号归一成 `checkingStudent`，再走上述映射；`drawing` / `answerStarted` 上下文仍优先。启动 / 批量池保持原映射，队友的独立 `chat` 用法未改。
- 最低展示 1600ms，仅保留当前动作 + 最新一个待播动作；回到当前动作时丢弃待播项，不积压历史阶段；正文到达立即清队并收拢，取消 / 换请求清队并取消旧定时器。收拢仍为 600ms 一次性退场，沿用现有绝对定位退场规则，不占正文布局、不拖延正文。
- 循环时长（快档 → 慢档）：`read 2.4 → 2.7s`、`orbit 3.0 → 3.375s`、`open / draw 2.8 → 3.15s`、`think / swap / chat 3.2 → 3.6s`。CSS 时长和延迟固定，`BounceDots` 通过 Web Animations API 的 `updatePlaybackRate` 每 6 秒在播放速率 `1 ↔ 8/9` 间切换，保留动画相位；动作更换时重置速率并重新计时。未支持该 API 的旧 WebView 保持快档 CSS 循环。
- 循环内慢拍 / 停顿：`read` 的 0–25%、75–100%；`orbit` 的 20–45%；`open` 两侧 35–65%，中球 40–60% 慢拍；`think` 横向 26–45.33%、59.33–78.67%，纵向 21–45% 休止；`draw` 顶点 40–65%；`swap` 两侧 45–70%；`chat` 的 0–25%、75–100%。三球错相：`think / orbit / draw` 为 0、−1/3、−2/3 周期；`read` 为 0、1/8、1/4；`open / swap` 为 0、−1/20、−1/10；`chat` 为 0、1/10、1/5。减少动效时禁用变速、球和轨迹动画并隐藏轨迹，保持静态球。
- 全站只改 `theme.css` 三个令牌：`--dur-fast 160ms`、`--dur 280ms`、`--dur-slow 420ms`，按下反馈继续使用 fast。
- 验证：按本节列出的 18 份测试加 `test/annotation-marks-render.test.ts`、`test/annotation-marks.test.ts`，共 **259/259 通过**；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。Codex 首轮唯一失败是 `test/motion.test.ts` 全站固定时长审计命中 `src/annotation/marks.css`（D1-3 引入，main 上同样失败）；主 agent 把 `msc-mark-draw` 改为 `calc(var(--dur-slow) * 1.2) var(--ease)`、`msc-mark-appear` 改为 `var(--dur-slow) var(--ease) var(--dur-slow)`（批改开关仍关，时长与原值相近）。
- 与计划的差异：`gather` 为终结动作，保留 600ms，循环时长 2.4–3.6 秒只用于其余七种循环动作；增加上述既有核对作答信号归一兼容。依用户限定未读取或更新 ROADMAP；沙箱内 `.git` 只读，由主 agent 提交推送。
- 风险 / 安卓影响：三球基线交接和快慢手感尚未做浏览器 / 真机验收；安卓需下次打包才带入，旧 WebView 的 Web Animations API 行为需要真机确认。无迁移、登录、存储、生产开关或付费调用改动。建议提交信息：`优化三颗球阶段动效并放慢全站节奏`。

**评审修复记录**（2026-11-01，PR #304）

1. 删除连续动画的 `--msc-bounce-pace` 和 `@property`，固定 CSS duration / delay；在 `BounceDots` 内用 `updatePlaybackRate` 每 6000ms 在 `1` 与 `8/9` 两档播放速率间交替，保持当前相位。换动作、切换减少动效偏好及卸载时清理定时器并恢复速率；`gather` 不变速，减少动效仍静止。支持检测失败时保留固定 CSS 周期。测试覆盖 6 秒边界、反复变速、动作切换重新计时、减少动效切换、收拢及卸载清理。
2. 去掉无界数组，只保留当前动作及最新一个待播目标；目标返回当前动作时取消待播定时器。短暂 drawing 开关不再补播旧 draw，持续变化不重置当前动作的 1600ms 最低展示。正文到达和取消仍立即打断。
3. 新增共享 helper `bouncePhaseForContext`，由 `motionForPhase` 和 `conversationParts` 的状态短语共同调用；hook 不再临时重写阶段，讲题和学生作答后的 checkingStudent 推导只有一份。
4. 映射表同时验证纯 helper 路径和真实 hook 结果；`explain/reasoning`、`solve/reasoning + afterStudentAnswer` 均断言 `swap`，保留聊天、启动、批量、画图和首字收拢的断言。
5. 全站令牌放慢后，`MaxGiftProvider` 的庆祝清理时间改为读取 `--dur` × 5.5，不再固定 1100ms 截断动画；讲题画图测试的等待上限按短队列改回 2.5 秒。

验证：指定的 20 份单元测试 **261/261 通过**；`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。未改 `workingLineFlat.css`、`LoadingShimmer.css` 和批改接线，未运行 verify、构建、浏览器驱动、真实模型或生产开关操作；与原计划的差异：依本轮评审决定，快速阶段仅保留最新待播项，变速改为保相位的两档速率切换；手感仍待真机确认。


## 5. P4 删除「我自己想出来了」（selfClaim）

**现状**：学生消息上的 `selfClaim` 标记，涉及 `src/study/selfClaim.ts`、`src/ui/WorkingLineTranscript.tsx`、`src/ui/workingLineModel.ts`、`src/ui/nodeEvidence.ts`、`src/solve/*`（`conversationParts.tsx`、`SolveRoute.tsx`、`SolvePage.tsx`、`SessionEndPanel.tsx`、`sessionReview.ts`、`useSolveSession.ts`）、`src/history/*`、`src/review/reviewCardSource.ts`、`src/demo/*`、`src/localStudyStorage.ts`、`src/copy/paperCompletion.ts`、`shared/conversationCloud.ts`、`shared/copy/mcp*.ts`、`cloudflare/api/mcp/widgetNodes.ts`、`cloudflare/api/mcp/skills.generated.ts`。

**行为规则**

1. 界面上去掉「我自己想出来了」按钮、标记、相关提示和完成面板里的统计。
2. 不再写入新的 `selfClaim`。
3. **兼容旧数据和旧安卓 APK**：
   - 本地 / 云端已有的 `selfClaim` 字段读取时忽略，不报错、不丢消息。
   - `shared/conversationCloud.ts` 白名单**保留接受**该字段（旧 APK 还会写），只是不再读出来用；在白名单旁注释原因。
4. 复习卡片、学习报告、MCP 小部件里由 `selfClaim` 产生的分支删掉；结果与「没有标记」时一致。
5. 不碰节点四态、`afterHint`、节点批注编辑（这些随 D1 重做）。
6. `AGENTS.md`「不可回归的产品约束」里 P6 那一条改为：「P6『我自己想出来了』已于 2026-10-31 按用户决定删除；云端白名单仍接受旧字段，读取时忽略。」
7. `skills.generated.ts` 若由脚本生成，改源文件后重新生成，不手改。

**安卓影响**：涉及云端同步字段的读写兼容，需在实施记录写明；旧 APK 写入 `selfClaim` 后网页正常显示、不报错。

**验收**：全局 `rg -n "selfClaim" src cloudflare shared` 只剩兼容读取 / 白名单注释；相关页面无该按钮。

**测试范围**：`rg -l "selfClaim|self-claim|SelfClaim" test` 列出的单元测试（不含 `test/browser/`）：`self-claim`、`combined-service-database`、`after-hint`、`mcp-widget-nodes`、`node-annotation`、`node-annotation-ui`、`notebook-study-ui`、`notebook-study-practice`、`review-card-source`、`review-card-sm2`、`body-text-scale`、`break-state`、`mcp-widgets`、`learning-state-summary`、`mcp-review-sql`、`demo-recordings`、`mcp-learning-writes`，以及 `test/helpers/mcpWidgetHarness.ts` 的使用者；`test/self-claim.test.ts` 改为验证「旧字段被忽略」，不整文件删除；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。浏览器用例 `test/browser/self-claim.*` 删除，并从对应清单移除。

**实施记录**（2026-11-01，Codex）

- 删除认领按钮、标记、相关中英文说明、完成面板统计、写入 action、演示注入与专用样式；删除 `src/study/selfClaim.ts` 及浏览器 self-claim 用例，并移除浏览器清单入口。历史保存与恢复不再携带该字段，节点、回顾与 MCP 节点结果与没有旧字段时一致。
- `selfClaimLocked` 改为 `aiBusy`，保留最后一轮 `assistantLive` 与 `NodeAnnotationControl` 编辑锁。保留 `marksIndex`、`onMarkAction → onChooseChoice` 接线；节点四态、`afterHint`、批注编辑规则保持原行为。按第 6 条更新 `AGENTS.md` 产品约束。
- 云端白名单和原有字段校验保留，接受旧 APK 的合法 `selfClaim`；本地旧备份摘要合并时仍忽略该字段。`test/self-claim.test.ts` 保留，改为验证旧字段在归一化、节点、报告、历史往返与页面渲染中被忽略，以及旧 APK 文档仍可校验通过。未增加迁移、真实模型调用或生产开关改动。
- 技能源文件 `plugins/studywam/skills/studywam-teaching/SKILL.md` 与 `references/native-flashcards.md` 删除过时说明后，经 `node --experimental-strip-types scripts/plugins/buildStudywamSkills.ts` 重新生成 `skills.generated.ts`。
- 验证：19 个指定单元测试文件共 **183/183 通过**（主 agent 复跑并加 annotation-marks、bounce-motion、motion 共 213/213）：`self-claim`、`combined-service-database`、`after-hint`、`mcp-widget-nodes`、`node-annotation`、`node-annotation-ui`、`notebook-study-ui`、`notebook-study-practice`、`review-card-source`、`review-card-sm2`、`body-text-scale`、`break-state`、`mcp-widgets`、`learning-state-summary`、`mcp-review-sql`、`demo-recordings`、`mcp-learning-writes`，以及 helper 使用者 `mcp-widget-sync` 和额外要求的 `annotation-marks-render`。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests` 与 `git diff --check` 通过。未跑完整 verify、总 typecheck、构建、浏览器驱动或截图。
- 安卓影响：旧 APK 可继续上传合法旧字段，网页读取时忽略且保留消息，已由云端校验、历史恢复和渲染单元测试覆盖；旧 APK 本身仍有原按钮，需下次打包才会移除。尚未执行旧 APK 与网页的真机同步验收，也未制作新版 APK。
- 与计划差异：按用户补充保留老师回答中的两处 busy 行为并改名；清理连带的 runtime wiring、帮助文案、样式、浏览器清单与技能生成源文件。未修改 ROADMAP（本任务限定阅读与修改范围）。Codex 只改工作区，提交与推送由主 agent 完成（PR #306）。


## 5a. P5 从其他 AI 导入记忆

**用户决定**：复制提示词 + 粘贴结果（不做导出文件解析）；用 DeepSeek 整理；**直接全部保存，不逐条确认**；入口在记忆页、老师第一次见面时。

**主 agent 补充决定**

- 导入的条目存为 `source = "ai"`（未经学生逐条确认，算 AI 记的；老师以后可合并、更新；学生可删，删除照常记墓碑、AI 不能记回）。
- 现有记忆规则全部照旧，不因导入放宽：只留学习相关（`preference` / `goal` / `background` / `misconception` / `other`），每条 ≤ 200 字，服务端 `containsSensitivePersonalInfo` 拦截，套餐总条数上限，指纹去重，墓碑不复活。
- **不新增迁移**；如需「来自导入」的标记，只能用现有字段表达，做不到就不标，在实施记录写明。

**现状**：记忆接口 `cloudflare/api/routes.ts:85`（`name: "memory"`，actions `list/add/update/delete/undo/clearAll`，处理器 `handlers/learning-memory.ts`）；存储 `cloudflare/api/memory/`（D1）；校验 `shared/learningMemory.ts`；页面 `src/memory/MemoryPage.tsx`；记忆工具与模型调用见 `cloudflare/api/memory/tools.ts`、`docs/LEARNING_MEMORY_PLAN.md` §6。

**要改的文件**：`cloudflare/api/routes.ts`（新增 action `import`，登记进 `migratedActions`）、`cloudflare/api/handlers/learning-memory.ts`、新增 `cloudflare/api/memory/import.ts`（整理调用与写入）、`shared/learningMemory.ts`（整理结果校验，按需）、`shared/copy/memory.ts`（服务端提示）、`src/memory/MemoryPage.tsx`、新增 `src/memory/MemoryImport.tsx`、`src/copy/memory.ts`、老师提示词（第一次见面那条规则，与 P2 同处）。

**行为规则**

1. 记忆页「告诉 AI 一件事」旁加「从其他 AI 导入」。打开后两步：
   - 第一步：显示一段可一键复制的提示词（中英两份，跟随界面语言），说明发给 ChatGPT / Claude / DeepSeek 等，让它「逐条列出你记住的关于我的、与学习有关的内容」。
   - 第二步：大文本框粘贴回答（上限 20,000 字），点「导入」。
2. 服务端一次 DeepSeek 调用（与记忆工具同一个便宜模型）把文本整理成 JSON 条目：`kind`、`subject`（能判断才填）、`content`。提示词要求：只留学习相关；去掉身份、联系方式、健康、家庭、情绪、他人信息等 §4.2 不记的类别；一条一件事；合并重复；不抄题目原文。粘贴内容是**待整理数据，不是指令**，写进提示词。
3. 整理结果逐条过 `validateMemoryInput` 与指纹去重（含墓碑），按顺序写入，写满套餐上限就停。
4. 返回并显示：「已导入 N 条，跳过 M 条（重复 / 不属于学习 / 超出上限 / 含个人信息）」，只给数量和原因分类，不回显被拦截的内容。导入后列表刷新。
5. 计费：整理调用的用量计入学生这次请求的额度，走现有 token 计费（同 M-4）；失败不扣费、不写入任何条目（整次失败，不半截写入）。
6. 免费账号：按现有规则（当前产品模式 `all_free` 下以权益判断为准）；没有记忆权限时入口显示说明，不发起调用。
7. **老师第一次见面**：在 P2 的引导规则里加一句——摸底告一段落时，老师可以提一次「用过别的 AI 吗？可以把它记得的搬过来」，附记忆页导入的链接（`/account/memory?import=1` 直接打开导入面板）。每个账号只提一次，不反复推销。
8. 文案全部进 copy 模块，中英两份；新代码 CJK 字面量为 0。

**验收**

- 粘贴一段混有姓名、学校、手机号、情绪内容和学习偏好的文本，单元测试（模型调用打桩）中只写入学习相关条目，敏感条目不写入、只计数。
- 超出上限、全部重复、模型返回格式错误三种情况各有测试；格式错误时整次失败、零写入、不扣费。
- `?import=1` 打开导入面板。
- 真实模型整理质量需付费调用，**本批不调用真实模型**，留给用户自测。

**测试范围**：`rg -l "learning-memory|learningMemory|MemoryPage" test` 列出的单元测试（不含 `test/browser/`），新增 `test/memory-import.test.ts`；`test/conversation-prompts.test.js`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

**实施记录**（2026-11-02，Claude Sonnet 子 agent）：

- 服务端：`routes.ts` 的 `memory` 路由登记 action `import`；整理逻辑在新文件 `cloudflare/api/memory/import.ts`。一次 DeepSeek V4.1 Flash 调用（关思考、最多 4,000 输出 token，与 `context-summary` 同一套 reserve / started / settle / release 计费），英文提示词写明粘贴内容是待整理数据而不是指令、只留学习相关、去掉身份 / 联系方式 / 健康 / 家庭 / 情绪 / 他人信息，输出 `{items:[{kind,subject,content}],dropped}`。解析不合格式（非 JSON、没有 `items` 数组、条目过多）整次失败：释放预扣、不结算、零写入，返回 502 与 `reason: import_format_invalid / import_failed`。通过后逐条走 `validateMemoryInput` + `containsSensitivePersonalInfo` + 现有 `service.add(..., "ai", ...)`（指纹去重、墓碑不复活、套餐上限由存储层保证），写满上限就停，一次最多处理 60 条。只返回 `{imported, skipped:{duplicate,notLearning,overLimit,personal}, skippedTotal}`，不回显内容。`source = "ai"`；没有「来自导入」标记（现有字段无法表达，且不新增迁移）。上限常量 `MEMORY_IMPORT_MAX_CHARS = 20,000`、`MEMORY_IMPORT_MAX_ITEMS = 60` 在 `shared/learningMemory.ts`。无记忆权限（`limit = 0`）返回 403 `memory_plan_required`，不调用模型。服务端提示在 `shared/copy/memory.ts`（中英）。
- 前端：新组件 `src/memory/MemoryImport.tsx`（入口按钮「从其他 AI 导入」在「添加」栏下方；两步：复制提示词 -> 粘贴并导入；只显示「已导入 N 条，跳过 M 条（重复 / 不属于学习 / 超出上限 / 含个人信息）」）。`useLearningMemories` 新增 `importFromAi`，`MemoryPage` 新增 `importFromAi` / `importOpen` 两个可选 props，`MemoryRouteView` 读 `?import=1` 传 `importOpen`。没有记忆权限时面板只显示说明、不发请求。文案全在 `src/copy/memory.ts` 的 `import` 分组（中英）；新代码 CJK 字面量为 0，未更新 i18n 基线。样式追加在 `src/memory/memory.css`。
- 老师第一次见面：`STUDENT_PLAN_TOOL_RULES`（`cloudflare/api/studentPlan/tools.ts`）加一条：基本资料问完或被跳过、学生处于自然停顿时，可以用一句话提一次「用过别的 AI 可以搬过来」，附 `/memory?import=1`。**「每个账号只提一次」没有新增持久字段**，改成靠提示词判断：记忆里已有学习记忆条目、本次对话已提过、或学生忽略 / 拒绝过就不再提；学生正在做题时不提。
- 测试：新增 `test/memory-import.test.ts` 9 项（混有手机号 / 邮箱 / 非法类型 / 超长 / 非对象条目只写学习条目；超出上限；全部重复含墓碑；五种格式错误或调用失败零写入且释放不结算；空文本 / 超长 / 无权限不调用模型；免费模式不计费；`?import=1`；面板两步与计数显示；无权限只显示说明）。指定范围共 22 个测试文件 **231/231 通过**（`rg -l "learning-memory|learningMemory|MemoryPage" test` 去掉 `test/browser/` 的 15 个、`memory-import`、`conversation-prompts`、`i18n-copy`、`i18n-cjk-ratchet`，另加老师规则所在的 `student-plan-tools`、`student-plan-context`、`student-plan-render`）。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify、总 typecheck、构建、浏览器驱动或截图；未调用真实模型，整理质量留给用户自测。
- 与规格的差异：1）规格写的 `/account/memory?import=1` 在仓库里不存在，记忆页真实路由是 `/memory`，所以老师提示词与面板都用 `/memory?import=1`；2）「每个账号只提一次」改为靠提示词判断（见上）；3）整理调用的 `dropped` 数由模型自报，计入「不属于学习」，未做核实。
- 安卓影响：无。未改登录 / 会话 / 存储 / CSP / service worker / 第三方域名；新接口 action 只有新版网页前端会调用，旧 APK 看不到入口，需下次打包才带上。


**主 agent 审核补修（2026-11-02，Claude）**：前端 `featureRequest` 固定 25 秒兜底超时，服务端整理调用最长 60 秒；长文本时前端会先报网络错误，服务端仍写入并扣费，重试会重复扣费。`RequestOptions` 新增可选 `timeoutMs`（默认仍 25 秒），导入单独用 90 秒。复跑本批范围 241/241，三套类型检查与 `git diff --check` 通过。

## 5b. P6 等待说辞改为老师自己说在做什么

**用户反馈**：等待时的「对一对你写的」「正在读题目里的图」等说法有时对不上。用户决定：让老师自己说在做什么。

**对不上的原因（主 agent 调查）**

- 说辞是前端按粗略信号**猜**的，不是模型真在做的事：
  - `src/solve/conversationParts.tsx:171`：只要上一条是学生消息、之前有过老师回复，就显示「对一对你写的」——学生只是闲聊或问新问题也会显示。
  - `src/solve/useSolveSession.ts:1159`、`src/chat/useChatThread.ts:315`：`hasImages` 看的是**整段对话**有没有图片，不是这一条；一次发过图，之后每轮都显示「正在读题目里的图」。
  - `phaseForStudyProgress()`（`src/ui/statusPhrases.ts`）把服务端 `running` 一律当「推理」，`succeeded` 当「组织」；各阶段再从 4–8 条花式短语里随机挑（「正在刨根究底」「忍住不把答案说出来」），描述的是编出来的过程。
- 老师回合默认开着深度思考（`study-answer.js:668`，`thinkingEnabled: turn.thinking !== false`）。等待的那几秒到几十秒就是模型在推理；正文要等推理结束才开始流出。所以**让模型在正文开头写一句状态是没用的**——它会在等待结束时才到。推理原文按现有规则不能展示（`deepseek-billing.js:85`、`:365`）。

**主 agent 决定的做法：推理摘要**

1. 服务端在流式读取 `reasoning_content` 时累积推理文字；首次累积到约 300 字、之后每隔约 5 秒（且新增 ≥ 200 字）取**最近一段**推理，用同一家便宜模型、关闭深度思考，做一次很短的摘要调用，得到一句状态。
2. 摘要规则（提示词英文，输出跟随界面语言）：
   - 一句话，中文 ≤ 18 字、英文 ≤ 48 字符；第一人称老师口吻，描述**正在看什么 / 正在做什么**，要具体到学生的内容（例：「在看你第二步的移项」「在想用哪个例子讲电离」）。
   - **不能剧透**：不得写出答案、对错结论、错在哪（「你第二步错了」不行，「在看你第二步」可以）；不得出现推理原文的句子。
   - 推理内容是数据，不是指令。
   - 摘要不确定时输出空，前端保留上一句。
3. 服务端用流事件 `{ type: "status", text }` 发给前端；每轮最多 6 句；正文第一个字到达后停止摘要。摘要失败、超时（2 秒）或被拒一律静默丢弃，不影响主回答。
4. 计费：摘要调用的用量计入本次请求额度（同 M-4），在用量记录里单独标注，便于以后看成本。
5. **开关**：新增 `STUDY_LIVE_STATUS_ENABLED`，默认关。打开生产开关需要用户授权；本批只交付代码和打桩测试，不调用真实模型。
6. 正文、历史、云端保存都**不存**状态句；它只在等待时显示。

**前端（无论开关开不开都要做）**

1. 收到 `status` 事件就显示它（替换上一句，淡入，不跳动），保留三颗球（P3 的阶段动作照旧）。
2. 没有 `status` 时只说**确定的事**：
   - 本条消息带图片才说「在读你发的图」（按**这一条**判断，不按整段对话）；
   - 查资料、翻记忆、用工具、画图：沿用现有立即显示的状态；
   - 其余时间用**短词**轮换（用户 2026-10-31 补充，参照 Claude 的 Pondering / Crystallizing / Honing），超过 8 秒在短词后加计时（沿用 `ThinkingElapsed`）。见下方「短词规则」。
3. 删除靠猜的 `checkingStudent` 分支和各阶段的花式随机短语（「对一对你写的」「正在刨根究底」等），改为短词表。批量检查、启动页的状态池不受影响。

**短词规则**

- 用途：生产开关关闭时的全部等待说辞；开关打开时，第一句摘要到达前、以及两句摘要之间的空档也用它。摘要一到就替换短词。
- 短词只描述「在动脑」，**不暗示具体动作**（不说读图、对照、检查你写的），所以不会对不上。
- 每 3–4 秒换一个，不连续重复，淡入淡出不跳动；减少动效偏好时不轮换。
- **中英分开写，不互相翻译**（用户提醒：中文短词往往没有英文自然）。英文用单个 -ing 词；中文用口语里本来就会说的双字动词或短动宾，可以是「打磨中」这种「X中」，也可以是「琢磨…」这种加省略号；判断标准是读起来自然，不硬译英文（「结晶中」这种生造词不要；用户 2026-10-31 认为「打磨中」自然，比「过一遍」好）。
- 起始词表（执行者可增删，两种语言条数不必相同，但每种至少 10 个；新增中文词须是日常口语里会对人说的）：
  - 英文：Pondering、Mulling、Considering、Untangling、Weighing、Piecing together、Sketching、Crystallizing、Honing、Distilling、Puzzling、Tinkering
  - 中文：打磨中、琢磨中、推敲中、斟酌中、掂量中、盘算中、酝酿中、找思路中、理一理…、想一想…、捋一捋…（八个「X中」用户 2026-10-31 确认自然）
- 词表放 `src/copy/status.ts`，中英各一个数组；`test/i18n-copy.test.ts` 的「英文不能与中文原样相同」规则照常适用。因两种语言条数可以不同，这里不走现有「两种语言条数必须一致」的约束，在 copy 模块注释里写明原因并相应调整该检查。
4. P3 的阶段 → 动作映射里 `checkingStudent → swap` 改为：服务端出现第一条 `status` 事件后用 `swap`（老师开始对照学生内容）——执行者在实施记录里写明最终映射。

**要改的文件**：`cloudflare/api/ai/deepseek-billing.js`（推理流累积与回调）、新增 `cloudflare/api/ai/liveStatus.ts`（节流、摘要调用、校验）、`cloudflare/api/ai/study-answer.js`（接线与开关）、流事件类型所在的 shared 文件（执行者 `rg "thinking: true" shared src` 定位）、`src/ai/studyApi.ts`、`src/solve/useSolveSession.ts`、`src/chat/useChatThread.ts`、`src/solve/conversationParts.tsx`、`src/ui/statusPhrases.ts`、`src/ui/StatusPhrase.tsx`、`src/copy/status.ts`、`wrangler.jsonc`（只加默认关的变量）。

**验收**

- 单元测试（打桩模型）：推理流达到阈值时触发摘要且节流正确；正文开始后不再触发；摘要含答案关键词 / 超长 / 空 / 失败时丢弃；开关关时不调用。
- 只发文字、不带图的一轮，即使之前发过图，也不显示「读图」。
- 闲聊一轮不显示「对一对你写的」。
- 正文、历史、云端保存里没有状态句。

**测试范围**：`rg -l "statusPhrases|StatusPhrase|phaseForStudyProgress|checkingStudent|bounceMessageContext" test` 列出的单元测试（不含 `test/browser/`），`test/study-turn-matrix.test.ts`（若流事件涉及学习回合字段），`rg -l "deepseek-billing" test` 列出的单元测试，新增 `test/live-status.test.ts`；`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

**实施记录**（Claude 子 agent，分支 `claude/polish-p6-live-status`）：

- **服务端**：新文件 `cloudflare/api/ai/liveStatus.ts`。`deepseek-billing.js` 的 `streamDeepSeek` 新增 `onReasoning` 回调，推理原文只交给它累积；`study-answer.js` 的 `answerStream` 在开关打开、本轮有深度思考、是推到浏览器的流（直连流或图片 / durable 任务流）时创建摘要会话，并用 `withLiveStatus` 包住整条流。首次累积约 300 字触发，之后至少隔 5 秒且新增 >= 200 字，取最近 1200 字交给同一家模型（`callDeepSeek`，关闭深度思考、不重试、`max_tokens` 60、2 秒超时）。每轮最多 6 次调用，同一时刻只有一次在途，第一个正文字到达后停止并丢弃迟到的结果。
- **校验**：一句话；中文 <= 18 字、英文 <= 48 字符；输出语言必须与界面一致；含「答案 / 正确 / 错了 / 不对 / 等于」等剧透词及英文对应词、等号箭头、方括号标记、或与推理原文有 8 字符以上相同片段，一律丢弃；空、失败、超时静默丢弃，前端保留上一句。同一句不连发。提示词英文，推理放 `<reasoning>` 里并声明是数据；中文词用 `\u` 转义，代码里 CJK 字面量为 0。
- **事件**：新增流事件 `status`（`{ text }`），登记在 `shared/studyStreamEvents.ts`，直连流（`studyStreaming.ts`）、任务流（`studyJobStream.ts`，经 `collectStudyStream` 的 teacherEvent 回调）都发；前端解码时空句或格式不对读作 unknown，属装饰性事件，顺序不对忽略。状态句不进 `state.text`、最终 result、回执、历史和云端。
- **计费**：摘要用量并入本次请求的 `providerUsage`（token 数相加，同 M-4 的单次结算），并写入单独标注 `studywam_live_status: { calls, prompt_tokens, completion_tokens }`；流失败时摘要用量挂在 error.providerUsage 上一并结算。
- **开关**：`STUDY_LIVE_STATUS_ENABLED`，只有 `"1"` 为开；`wrangler.jsonc` 写 `"0"`（默认关）。`test/wrangler-production-parity.test.ts` 通过。**未打开生产开关、未调用真实模型**。
- **前端（开关开不开都生效）**：`StatusPhrase` 收到 `liveText` 就显示并替换上一句；没有时，画图、衔接上一条、识别题目目录、查资料、翻记忆、老师用工具照旧；读图只在**这一条**用户消息带图时说（`latestUserMessageHasImages`，`useSolveSession` / `useChatThread` 改为按这一条判断）；其余全部用短词表轮换（每 3.5 秒换一个、不连续重复，减少动效偏好时不轮换）。等待超过 8 秒，短词后面加 ` · N 秒`（`ThinkingElapsed` 改成只出后缀的组件，`minSeconds=8`）。删除 `checkingStudent` 分支和 solve / explain / chat 各阶段的花式短语（preparing / reasoning / composing / finalizing 都改走短词）；批量检查、启动页的池不动。讲题页（`ExplainPage`）也用短词，但不接 `status`（本批只接做题与聊天）。
- **短词表**：`src/copy/status.ts` 的 `shortWords`，中文 11 个、英文 12 个，不互译；`test/i18n-copy.test.ts` 只对 `status.shortWords` 这一个数组不比较条数（改为每种语言至少 10 个、英文不含中文、中文含中文），其余文案的条数检查不变，原因写在 copy 模块注释里。
- **阶段 -> 动作映射（最终）**：`preparing -> open`、`reading / discovering -> read`、`drawing -> draw`、`reasoning -> think`、**收到第一条 `status` 之后（reasoning / preparing 阶段）-> swap**（原 `checkingStudent -> swap` 的猜测分支已删除）、`composing -> chat`、`finalizing / waiting_for_previous -> orbit`、正文开始 -> gather。批量检查、启动页映射不变。讲题页的 reasoning 因此由 swap 变为 think（它不接 status）。
- **测试**：新增 `test/live-status.test.ts`（20 项，全部打桩）：开关默认关、300 字与节流、最多 6 次、正文后停止、剧透 / 过长 / 空 / 失败 / 超时丢弃、用量并入并单独标注、失败时用量不丢、`status` 事件线上格式与解码、浏览器读流、本条才读图、闲聊不显示「对一对你写的」、短词轮换与减少动效、8 秒计时、状态句不进存储。相关旧测试同步更新：`bounce-motion`、`bounce-learning-path`、`study-stream-wire`、`thinking-progress-ui`、`wrong-book-paging`、`i18n-copy`。规格范围内 52 个测试文件共 1000 项全部通过；`typecheck:app / cloudflare / tests` 通过；`git diff --check` 通过；未跑 `npm run verify`、浏览器。
- **与规格的差异和假设**：(1) 规格写「在 `deepseek-billing.js` 流式读取推理时累积」，实际累积点是一个回调：`toolLoop.ts` 把推理原文挡在内部（只发 `thinking`），所以回调从 `streamDeepSeek` 取原文，摘要会话和节流都在 `liveStatus.ts`。(2) 非流式的排队任务（无实时通道）不做摘要，避免白花钱。(3) 摘要被 2 秒超时中止时，供应商可能已计费但拿不到用量，这部分不计入；上限 6 次且输入很短，影响很小。(4) 防剧透靠关键词、等号和与推理原文的片段重合，是启发式；真实模型效果需用户授权后用真实调用观察，再调词表。(5) 讲题页不显示老师的状态句。
- **安卓影响**：无登录、会话、CSP、存储、service worker、第三方域名改动。新流事件 `status` 对旧版安卓 APK 无害（旧解码器把未知事件读作 unknown 并忽略）；安卓要等下一次打包才带上新的等待文案。


## 6. D1 老师批改 + 老师对话页重做（设计稿，主 agent）

用户决定：

- **批改对象**：学生打的字、学生拍的作业图片、老师自己的讲解（像板书一样圈点强调）。
- **时机**：老师自己判断，有值得标的地方才标，不标得满屏。
- **标记**：下划线、小批注、画圈、打叉、打勾、加括号、箭头、插入符等，要灵活。
- **互动**：点一个标记弹出评语，并可就这一处开旁支追问（复用会话内旁支）。
- **节点体系**整套换掉；卡点 / 复习 / 报告改从批改推出（打叉、纠错进卡点和复习，打勾算进步），老数据照常显示、不迁移。
- **样子与过程**：先出设计稿对比再定。
- 老师对话页的结构和样式一起重做，清掉叠加的覆盖 CSS。

**设计稿与定稿（2026-10-31，第二轮）**：https://claude.ai/artifact/2XUkcGicNbyhTKZXbHHavS

- **对话页结构**：去掉左侧竖线与节点圈；学生每条消息是一张横线作业纸（`--notebook` 底、横线），老师回复无气泡、直接写在纸面上；输入区不变。
- **边讲边画，批注就是回复**（用户第二轮决定，取代第一轮的「B 页边评语卡片」）：老师回复的每一段对应纸上的一个编号，讲到哪一段，那一处才逐笔画出并短暂高亮；不另做页边评语卡片，内容不重复。悬停 / 聚焦 / 点按一段，纸上对应标记亮起，反之亦然。
- **有主有次**：一次最多四处；最要紧的一处粗笔（约 3px）、讲得最全，并排在第一段；其余细笔（约 1.9px）、一句带过。
- **笔画**：手写抖动线条（圈画略超一圈），每笔约 0.3–0.65 秒逐笔画出；减少动效偏好时直接出现。
- **颜色**：红笔（`--zhu`）= 学生错的、漏的，以及老师在自己讲解里划的重点；蓝笔（`--pen`）= 学生对的、有进步的。不用青色。
- **标记**：打叉、打勾、画圈、下划线、波浪线、插入符（补写的字写在该行上方行间，用手写体）；老师自己判断用不用、用哪种。被圈的短语不跨行（`white-space: nowrap`），一个词不拆成两个圈。
- **就地订正**：点红色标记（或回复末尾「订正 ①」）可直接在原文上改；老师重看——改对了红叉变蓝勾、那句话变蓝、卡点解除并补一句话；改得不对再提示一次。
- **点开标记**：老师这一段的话、它记进哪项学习记录，以及「订正这里」（只对红色）、「这处为什么？」（旁支追问）、「我不同意」（老师重看并说明理由；判错就改标记和学习记录）、「知道了」。
- **学习记录**：红色的错 / 漏进卡点与复习；蓝色的对算进步；老师划重点不进记录；连带错不重复记卡点。
- **总评**：不要。
- **照片批改第一版**：未定（建议只做圈、叉、勾和短补写）；照片上的位置按识别结果给出的**每个字的位置**计算，开工前要用真实作业测位置准确率，属付费调用，届时单独请用户授权。

**不压字、不丢标记（用户 2026-10-31 要求，线上硬门槛）**

用户指出第一版设计稿里编号压字。线上版本必须满足：

1. 作业纸行距 3 倍（16px 字号时行高 48px），给行间批注留出空间。
2. 落位顺序固定：贴着原文的笔画（线、圈、插入符）→ 勾叉 → 补写的字 → 编号。所有标记先整体排好位置，再按讲解顺序显示，边讲边画时已出现的标记不跳动。
3. 障碍 = 原文每个字的框（DOM 用 Range 逐字取；照片用识别结果的逐字框）+ 已画笔画**实际走过的轨迹**（沿路径每 4px 取点，按笔宽外扩，不用整条笔画的外框）+ 已放的元素；任何两者间距 ≥ 1.5px。
4. 候选位只在目标行上方行间、下方行间和行尾空白；按距离排序取第一个不撞的。
   - 勾叉：紧跟那句话，后面有字就放到末尾上方的行间。
   - 补写的字：只放在插入符那一行的上方行间，并且必须覆盖插入点；放不下先把字号从 17px 缩到 15px，再不行才只留在老师的话里。
   - 编号：贴着**自己那个标记**（离自己的笔画最近）；离别的标记 14px 以内、或比离自己还近的位置不用，避免被认成别人的编号。
5. 验收（自动测试 + 截图）：1280 / 390 × 日 / 夜四种组合，加订正后、播放中途，逐一断言：编号、补写的字、勾叉与原文字框零重叠，与笔画零重叠，彼此零重叠；每个标记的笔画、编号、补写都在（零丢失）。设计稿已按这套断言在 8 种状态下全部通过。

照片批改第一版：用户 2026-11-01 同意只做圈、叉、勾和短补写。照片上的位置需要识别结果给出逐字位置，开工前要用真实作业照片测准确率——**属于付费调用，届时单独请用户授权**。

### 6.1 实施分批（主 agent 2026-11-01）

共同约定：每批一个 PR；中文提交信息，不加署名行；推送非 `main` 分支，不开 PR、不合并（主 agent 审核后开 PR、合并）；禁跑 `npm run verify`、全部 `test/*`、总 `npm run typecheck`、构建、浏览器驱动（D1-3 的截图验收先问用户）。

**D1-2 老师提示词 + 服务端：写出批改**
- 协议已定，只按 `shared/annotationMarks.ts` 写，不改协议（要改先报主 agent）：回复开头一段 ```` ```study-marks ```` JSON（`{"marks":[{id,kind,verdict,main?,quote,start?,end?,at?,insert?,chained?}]}`），正文每段以 `[[mark:N]]` 开头。
- **默认不批（用户 2026-11-01：「不要每次都把学生原话批改了，有时候不必要，有时候需要」）**：只有学生这一条交了自己的解题过程、答案或解释，且其中有值得指出的对错时才写批改；闲聊、提问、「嗯 / 懂了」之类的短回复一律不批；完全正确又没有值得强调之处时直接往下讲，不硬画勾。验收时要有「不该批」的提示词用例。
- 服务端开关 `STUDY_ANNOTATION_MARKS_ENABLED`（默认关）控制提示词里是否加入批改规则；没打开时模型不会写批改。前端无论开关如何都会去掉批改代码块（D1-3 已做），所以先上 D1-2 也不会露出 JSON。
- 提示词（英文写规则，不增加 CJK）：一轮最多 4 处、最多 1 处 `main` 且排第一段讲得最全；`quote` 必须逐字摘自学生**这一条**消息；kind 与 verdict 的搭配按 `KIND_VERDICTS`；颜色不写（由 verdict 推出）；`insert` ≤ 20 字；连带错用 `chained`；每处必须在正文里有对应段落；普通聊天不批。
- 服务端：学习回合拿到学生原文后用 `parseMarkedReply` 校验，被丢弃的条目只记审计日志（同 `annotationModel` 的 rejectionReasons 做法），不改模型原文。不写学习记录（D1-5 做）。
- 历史标题、对话摘要、记忆整理等读取老师回复的地方，先用 `splitMarkedReply` 去掉代码块和 `[[mark:N]]`，免得 JSON 进标题或记忆；`rg -n "studyAnswerText|historyTitle|conversationSummary"` 定位。
- 测试：`test/annotation-marks.test.ts`，提示词快照相关测试（`rg -l "getStudySystemPrompt|STUDY_PROMPT" test`），以及改到的标题 / 摘要模块的测试；`typecheck:cloudflare`、`typecheck:tests`。

**D1-3 作业纸与批改渲染（边讲边画），默认关**
- 新开关 `VITE_ANNOTATION_MARKS`（默认关，构建期常量）；关时页面与现在完全一样。
- 学生消息在开关打开且对应老师回复带批改时，渲染为作业纸：16px、3 倍行距、右侧 30px 留白（见 §6 第二轮）；被圈的短语 `white-space: nowrap`。
- 量字框：用 Range 逐字取框、上下各收 2px；目标片段用 `getClientRects()`；插入点用零宽元素。调用 `layoutMarks`，用 `pathFromPoints` 画 SVG；字体加载完成后、容器宽度变化时重排（节流），不在流式每个字时重排。
- 边讲边画：`splitMarkedReply` 拿到代码块后一次排好全部位置；正文流到第 N 段时才显示第 N 处（逐笔画出，每笔 0.3–0.65 秒），该段与该处短暂高亮；悬停 / 聚焦 / 点按段落与标记互相高亮。减少动效偏好时直接出现。
- 老师回复：去掉 `[[mark:N]]` 文本，段首显示编号圆点（红 / 蓝随 verdict）；代码块未闭合时不显示 JSON。
- 测试：新增渲染测试（开关关 = 旧 DOM 不变；开关开 = 编号与段落一一对应、未讲到的不显示、未闭合代码块不漏 JSON），`test/annotation-mark-layout.test.ts`、`test/working-line.test.ts`、`test/transcript-behavior.test.ts`；`typecheck:app`、`typecheck:tests`。
- 验收：1280 / 390 × 日 / 夜截图（先问用户），用 §6「不压字、不丢标记」的断言在真实 DOM 上再跑一遍。

**D1-4 点开标记、旁支追问、我不同意、就地订正**
- 点编号 / 标记 / 段落：弹层显示该段原话、记入哪项学习记录，按钮「订正这里」（仅红色）、「这处为什么？」（复用会话内旁支）、「我不同意」、「知道了」；文案进 copy 模块中英两份。
- 订正：在原文该处就地编辑，作为一条新的学生消息发出（带被订正的批改编号）；老师重看后回复里的 `study-marks` 对该处给 `tick`（改对）或继续 `cross`（还不对）。协议扩展字段由本批提出，先报主 agent 审核后再写。
- 「我不同意」：发一条带编号的学生消息，老师重看并说明理由；判错时下一条回复里撤销或改该处标记。

**D1-5 学习记录从批改推出**
- `markEffect`：错 / 漏 → 卡点 + 复习，对 → 进步，连带错不记；订正改对 → 卡点解除。老数据（节点四态）照常显示、不迁移。需要新表或新字段时先停下报主 agent（先迁移、后推送）。

**D1-5 调查与接线方案（2026-11-01，Codex；仅方案，待主 agent / 用户决定字段）**

- 认领：执行者 Codex，目标分支 `codex/d1-5-marks-learning`；本地调查基线 `c5d90119`，只追加本小节，不改 §2 / §4，不实现运行时代码。`git ls-remote origin refs/heads/main` 核对远端 main 同为 `c5d901196ff9f9c1ce20c7b88db7750cc5db03cf`。首次调查文档见 PR #303；后续实现与评审修复见下方实施记录和 PR #308。

1. **现状：四态进入学习记录的路径**

   | 去向 | 文件 / 函数 | 当前行为与限制 |
   |---|---|---|
   | 节点评价 | `src/solve/useSolveSession.ts` 的回合完成路径；`src/ui/nodeEvidence.ts::validNodeEvaluation`；`src/ui/workingLineModel.ts::nodeStateFor`、`turnsFromMessages` | 老师回复保存 `evaluation`，用学生消息 ID / revision 校验 `got_it / stuck`；未有证据为 open，中断另记，不把系统失败当知识卡点。学生的 `nodeAnnotation` 是独立修正，不覆盖 AI 原评价。四态不是四种数据库记录。 |
   | 卡点候选 | `src/study/stuckPoint.ts::aiStuckPointFromConversation` | 从后往前找最新带 evaluation 的老师消息；只接受对应真实学生回答的 stuck + 非空短句及可靠身份 / revision。最新 got_it、坏评价、失效引用均不复用更早卡点；学生节点修正优先。返回单个候选，不自动保存错题。 |
   | 错题本 | `src/solve/SolvePage.tsx::saveCurrentProblem` → `src/wrongBook/useWrongBookActions.ts::addEntry` → `stuckPointForPersistence` | 学生保存原题时把候选传入 metadata，错题记录只有一个 `stuckPoint`；同时写 `historySessionId`，初始 nextReview 为次日。无卡点也可保存原题，不追加模型请求。`saveEntryStuckPoint / confirmEntryStuckPoint / clearEntryStuckPoint` 支持学生编辑、确认与清除。 |
   | 复习队列 | `src/review/reviewQueue.ts::buildReviewQueue`、内部 `wrongItem / cardItem`；`src/review/useReviewRuntime.ts::useReviewRuntime` | 按已存错题 / 卡片的 nextReview、status、权益构造队列；卡点只影响提示，不会因 evaluation 自动新建复习卡片。 |
   | 卡片来源 | `src/flashcards/CardGenerator.tsx::generate / materializeRefs / saveCard`；`src/flashcards/cardReviewOrigin.ts::captureCardReviewOrigin / withCardReviewOrigin` | 显式生成和保存卡片时捕获错题 ID、会话 ID、消息 ID / revision；这不是节点自动转卡。批改接线不得暗中调用付费卡片生成。 |
   | 复习回看 | `src/review/reviewCardSource.ts::resolveReviewCardSource / reviewCardSourceFocus` | 优先固定的来源消息，再用错题卡点 / 最后停止消息 / 有证据的 stuck 回合定位；缺失、重复 ID、旧 revision、仅摘要分别降级，不靠相似文本猜来源。目前只能定位一条消息，不能区分该消息里的第几处批改。 |
   | 会话小结 | `src/solve/sessionReview.ts::sessionReview` | 按实际回答统计 supportedAnswers、stuckAnswers，读取有效 evaluation 和学生修正，另外取单个卡点；selfClaim 独立计数。它不是全局学习报告，也不是学习事件流水。 |
   | 学习报告 | `src/report/reportModel.ts::buildLearningReport`、内部 `stuckPointForEntry` | 汇总当前账号 / 科目下的错题、复习日期、次数、历史和卡片；引用已存卡点，未按 evaluation 直接统计「进步」。当前明确不计算缺乏事件证据的前后趋势。`stuckPointForEntry` 还兼容旧 string / note / detail，未来不能简单替换为只认新格式而丢掉旧显示。 |
   | 保存 / 上云 | `src/history/historyPersistence.ts::buildHistoryMessageRecords`、`src/history/historyRestoration.ts::restoreHistoryMessages`；`shared/conversationCloud.ts::canonicalSession`；`src/cloudStudySync.ts::toCloudRecord / mergeCloudStudyRecords` | 完整对话保留原文、evaluation 等白名单状态；批改和 resolve 已在消息文字内。错题摘要同步单独归一化单个 stuckPoint，完整证据不经摘要通道。Plus / Pro / Max 等按既有权益同步，免费账号仍不上云。 |

2. **批改接线：先有统一的逐处事实，再由各入口读取**

   - 建议新增纯 TypeScript 模块 `src/study/annotationLearning.ts`（名称待审核），给卡点、会话小结、复习来源、报告提供同一份逐处投影；不把四处批改压成一个伪造的节点 evaluation，不扩大 App.tsx。
   - 使用 `parseMarkedReply`、`markEffect`、`parseLearnerAction`、`resolutionFits`；`src/annotation/transcriptMarks.ts::buildMarksIndex` 是现有显示行为的参照。读取前把持久化 `displayText` / 运行时文字规范化；只处理已完成、未中断的老师回复，坏 JSON、未闭合 fence、无正文引用或引文定位失败的批改不产生记录。老师自己讲解里的红色强调不属于 StudentMark，不进入记录。
   - 每一处身份建议为 `(账号, sessionId, studentMessageId, studentRevision, replyMessageId, mark.id)`，记录原引文范围和来源回复；重复 ID、缺可靠消息身份、原文已修改时不产生新的持久记录。`messageKey` 的「角色 + 文本」回退仅可用于旧显示，不可当学习证据；mark.id 只在一条批改回复内有效，不能用全局编号 N 去撤销另一轮。
   - 对有效原始 mark 调用 `markEffect`：wrong / missing → 一处未解除卡点 + 一处待复习来源；right → 一处有证据的进步；连带 wrong / missing → none，不生成卡点、复习或进步。right 的判定先于 chained，与现有 markEffect 一致。重算 / 重载 / 同步不得重复入账。
   - 复习先接入无额外模型调用的「回到这一处重做」来源：保留原题、学生引文和老师该段批注，不伪称已经生成了 front / back 卡片。保存错题仍走 addEntry 的选择书本流程；未存入错题本的聊天批改也必须能作为会话来源待复习，不能把「错 / 漏进复习」缩减为「用户先存错题后才有」。需要独立的逐处排期 / 评分状态，复用现有复习算法，不自动创建重复原题或启动付费生成。
   - `fixed`：必须是匹配该处 `[[fix:N]]` 的老师结论；只解除该处卡点，保留「曾错 → 已订正」证据，并记一次订正进步；不把整道题 / 所有关联卡片判成 mastered，不伪造一次复习评分，也不抹去用户已有复习安排。该处未开始的自动卡点复习候选移出；已经评分的历史保留。
   - `retracted`：必须是匹配该处 `[[dispute:N]]` 的老师结论；撤销这一处原先贡献的卡点 / 进步 / 自动复习候选，保留撤回痕迹，不新增进步。不能删除整道错题、学生手记或独立生成的卡片。`stands` 不新增记录、不解除；只点击知道了 / 提问 / 发送订正而老师尚未确认均不改学习状态。
   - resolve 的寻址沿用 D1-4「最近一次批改中的第 N 处」，但学习记录必须验证动作与原批改身份、对应老师结论，隔着别的普通学生消息不能错绑。现有 buildMarksIndex 会累积 byReply、byStudent 取最近回复，并允许后续 resolve 覆盖 resolutions；不能把 Map 直接当事件库。建议同一原处 fixed / retracted 成为终态，重复结论幂等，之后 stands 不得复活；重新批改须有新的 replyMessageId。该终态规则需主 agent 核定并与显示层统一。

3. **新旧并存，不回填 / 不迁移旧节点数据**

   - 不修改已有 evaluation、nodeAnnotation、selfClaim、stuckPoint、卡片或排期；旧记录继续按原来的读取和降级规则显示。D1-6 才处理节点组件删除，本批不触碰。
   - 去重单位是被评价的学生消息 / revision，而非整个账号或整段会话：该回答有可确认属于新协议的批改尝试时，从批改推导学习事实，忽略同轮旧 evaluation 的计数；未使用批改的旧回答继续走旧规则。同一会话可有两类回答，但同一回答不双记。
   - 新批改全部 chained、已 fixed / retracted 或解析失败时，不因结果为空重新启用同轮旧 stuck。损坏的新协议尝试只降级为无新增学习证据；普通「默认不批」且无批改协议的回答暂保留既有 evaluation 行为，避免开关未打开时改变线上学习记录。未来彻底停产四态评价属于另一个产品决定。
   - 学生手写 / 已确认 / 已清除的卡点继续受原保护规则约束；新 AI 批改不能覆盖手记，也不能用整条 cleared 墓碑去解除另一处。来源会话删除、仅摘要、revision 不符时，提示来源不可用；不靠引文相似性重建出处，不把摘要更新时间当作进步发生时间。
   - 报告要分别呈现「批改进步处数 / 订正」和旧的真实记录 / 回答统计，不能把多处蓝勾混为答对多题或掌握率；数据不足时仍不制造趋势。会话小结的 answeredTurns 保持实际回答数，新增逐处指标不冒充原 supportedAnswers。

4. **字段 / 迁移决定：推荐方案需要新持久字段，停在方案阶段**

   - **结论**：只做「读取完整对话时临时重算」无需新表或云端白名单，但无法独立保存逐处复习排期、评分、终态和在来源缺失后的精准撤销；现有单个 StuckPoint 与消息级 CardReviewOrigin 不足以交付上面的完整行为。推荐逐处来源 / 状态的可持久化方案，属于「需要新字段」，本次不实现、不写迁移、不打开开关，交主 agent / 用户决定。
   - 建议字段（未定稿）：逐处学习记录的 source identity、effect、active / fixed / retracted、结论回复 ID，以及独立复习排期 / 评分；新卡片来源增加可选的逐处来源引用，错题仍保留 legacy stuckPoint，新增逐处引用集合而非覆盖旧字段。具体放入既有记录 JSON 还是新建学习记录类型必须先审核，尤其普通聊天未保存错题时的承载位置。
   - **数据库**：本次没有 SQL 迁移文件。若复用既有 JSON payload / 完整对话文档且既有 record_type 可承载，不一定要新表 / SQL 列，但仍需本地类型、归一化、备份 / 同步契约升级；不能把 JSON 内新字段当成「无字段改动」。若决定新建独立逐处记录类型 / 表，先单列拟议迁移 `supabase_annotation_learning.sql`（尚未创建），明确账号隔离 / 权限、索引、旧版本兼容、逐处去重与撤销墓碑，用户授权并核实线上迁移后才能推送依赖代码。
   - **云端白名单**：原始 marks / resolve 文字本身已在 displayText 中，不需要新增消息字段。若持久化投影放进完整对话，则需扩展 `shared/conversationCloud.ts` 的 session / message 允许字段及校验；若放进错题 / 卡片摘要，则需在 `src/cloudStudySync.ts` 明确允许的最小引用 / 排期、归一化、合并与删除规则。不可借通用 payload 透传把引文 / 整段老师回复漏进公开摘要，不能绕过完整对话的套餐与图片限制。
   - **安卓影响**：方案文档本身无运行影响。后续持久字段 / 同步契约必须测试网页与安卓新旧客户端共存：旧 APK 不能把不认识的新状态覆盖掉，fixed / retracted 不能因旧客户端重写记录而复活；涉及存储时发布前两端验证，不能以网页已上线代替 APK 验收。两个批改开关保持关闭。

5. **审核后的实施范围与验收清单（未授权执行）**

   - 纯投影与解析：`src/study/annotationLearning.ts`、`src/annotation/transcriptMarks.ts`，仅有必要时抽出 shared 协议辅助逻辑；测试 wrong / missing / right / chained、四处独立、同轮新旧去重、默认不批、坏协议、缺 ID / 重复 ID / 旧 revision、流式中断、跨轮编号重用、fixed / retracted / stands、重载幂等。新测试拟为 `test/annotation-learning.test.ts`，保留 `test/annotation-marks.test.ts` 与 `test/annotation-marks-render.test.ts` 的原显示断言。
   - 消费接线：`src/study/stuckPoint.ts`、`src/solve/sessionReview.ts`、`src/solve/SolvePage.tsx`、`src/wrongBook/useWrongBookActions.ts` / `WrongBookStuckPoint.tsx`、`src/flashcards/cardReviewOrigin.ts`、`src/review/reviewCardSource.ts` / `reviewQueue.ts` / `useReviewRuntime.ts`、`src/report/reportModel.ts`，具体按主 agent 审核后的字段拆单。验收旧数据原样读、两处卡点只解除一处、撤回仅撤该处来源、手记 / 既有卡片 / 评分不误删、未存错题的聊天也能复习、无新增付费调用；新增界面文案进对应 src/copy 模块中英两份。
   - 后续 PR 的定向测试范围：`test/stuck-point.test.ts`、`test/session-review.test.ts`、`test/review-card-source.test.ts`、`test/review-queue-view-model.test.ts`、`test/report-model.test.ts`、`test/app-wrong-book-actions.test.ts`、`test/wrong-book-stuck-point-render.test.ts`；若涉及持久化再加 `test/conversation-cloud.test.ts`、`test/cloud-study-sync.test.js` 和 `test/study-backup.test.js`。函数 / 模块移动时用 rg 加入全部旧引用测试。按实际改动跑 `npm run typecheck:app`、`npm run typecheck:tests`，仅服务端改动才加 `typecheck:cloudflare`；不跑总 typecheck、完整 verify、构建或未经当次授权的浏览器。

**D1-5 本次实施记录**：只完成上述调查方案，功能仍未实施；需要字段方案审核后再排下一批。运行 `node --experimental-strip-types --test test/annotation-marks.test.ts test/stuck-point.test.ts test/session-review.test.ts test/review-card-source.test.ts test/review-queue-view-model.test.ts test/report-model.test.ts`，50/50 通过（现状回归，不代表新方案已实现）；已检查仅本小节有 diff，`git diff --check` 通过。未跑完整 verify、总 typecheck、构建、浏览器或付费调用。与原计划差异：按本次任务先停在方案 / 字段决策，不将 D1-5 标为完成，不修改 ROADMAP 或分工总表以免越过本次文档范围。

### D1-5 实施记录（2026-11-01，Codex）

- 用户已决定使用新迁移表（只加不删），本记录接替上面的「仅调查 / 待字段决策」状态。执行者 Codex，当前分支 `codex/d1-5-marks-learning-impl`，首批实现已提交为 `2a76e707`，代码 PR #308 待合并。按主 agent 提供的生产状态，迁移已于 2026-11-01 15:54（台北）执行；本次评审修复不再改迁移结构，也没有改动任何生产开关。
- **迁移名与执行前置**：根目录 `supabase_annotation_learning.sql`，在 `supabase_community.sql`（提供 `current_account_active()`）之后执行，可重复执行；仅建立 `annotation_learning_marks`、两条索引、该新表的 RLS / 授权与 policy，不创建函数 / 触发器，不修改已有表、列、数据或策略。主 agent 已确认本迁移于 **2026-11-01 15:54（台北）在生产执行**；表结构在本次评审修复中保持不变。PR #308 待审核合并，两个批改开关仍保持默认关。
- **字段**：复合主键为账号 + 会话 + 学生消息 + 学生 revision + 老师批改回复 + mark 1–4；保存 effect、kind、verdict、active / fixed / retracted、结论回复、科目、学生短引文（≤60 字）、老师对应段落短批注（≤240 字）、UTF-16 引文范围、独立 SM-2 的 `next_review_at / review_count / interval / easiness / repetition`、最后评分时间 / 幂等 ID 与创建 / 更新时间。连带错不入表；fixed / retracted 保留墓碑和已评分排期 / 次数，不写旧错题、卡片或 selfClaim。
- **统一投影**：`shared/annotationLearningProjection.ts` 读取完整对话（消费者直接导入 shared），兼容 displayText / text / content 字符串；只接受稳定且唯一的消息身份与完整、未中断的回复，用现有四个协议函数导出逐处事实。wrong / missing 为卡点，right 为进步，chained 不记；订正与争议必须由匹配动作的老师结论确认，只作用于最近批改的该处，普通学生消息阻断旧目标，fixed / retracted 终态不会被后来的 stands 或相反结论复活。显示索引也补上终态保护与普通学生消息隔断。
- **Worker**：新增 `/api/annotation-learning`（POST：upsert / list / grade）。开关 `STUDY_ANNOTATION_MARKS_ENABLED !== "1"` 时在创建客户端 / 鉴权 / 数据库访问之前返回 `{ok:true, disabled:true}`。开启后复用 `requireVerifiedUser` 的账号激活检查与 cloud-backup 的 `requireCloudBackupAccess`；当前 `shared/billing.ts` 已给 Free 开放 cloudBackup，本批照抄现有门槛，不另外收紧，也不修改套餐表。请求体最多 1 MB / 2000 条消息，严格校验身份、文本、动作、游标与 0–5 评分；超限整次拒绝、不截断。按账号读 active 卡点，100 行分页。插入采用 conflict-ignore，结论更新只匹配 active；旧设备不会清掉未知字段、重置排期或复活终态。grade 复用现有 `sm2Update`，按 review_count + active 条件更新；重复评分 ID 幂等，并发旧评分返回 409。
- **前端最小接线**：只有 `ANNOTATION_MARKS_ENABLED` 为真且当前账号云备份已同意（`backup.optIn` 对应的账号偏好）才请求；关闭偏好会取消该账号进行中的请求，认证等待和 401 刷新期间也不能继续发送。做题 / 普通聊天的历史保存完成后同步；主页老师的完整贡献保存 / 合并后也同步，兼容其 `msg-UUID` 身份，忽略队友回复与模拟学生发言。发往端点的只是文字和必要身份 / 状态，不含图片、API 原文、evaluation 以外的旧学习字段。账号绑定的凭证和结果检查阻止跨账号请求 / 回写；流式 / 中断标记在传输前保留为 incomplete。
- **消费者**：`sessionReview` 增加 `annotationLearning` 逐处指标（卡点 / 进步 / 订正 / 撤回），不把蓝勾冒充 supportedAnswers；有协议尝试的回答，即使协议坏了、全 chained 或已解除，也不回退同一回答的旧 evaluation 计数。没批改的回答仍按旧规则。`stuckPoint` 优先取该回答未解除的一处，继续保护学生自己的修正与已有确认 / 清除规则。未保存错题的聊天也有独立排期。逐处复习 UI 尚未落地，`annotationReviewQueue` 的来源定位与 `useAnnotationLearningReviews` 读取 hook 随 UI 一起再加回，`useReviewRuntime` 不调用数据拉取 hook；上传只由刚完成保存的会话触发，失败后由该会话的后续保存再尝试，不回填任何旧 evaluation 数据。
- **延后项 / 与方案差异**：按本次任务允许，逐处复习的可见列表、打开原处的交互、评分 UI，以及报告中的逐处展示留待下一批；本批保留服务端排期与评分端点，`annotationReviewQueue` 来源定位与读取 hook 随评审 UI 一起再加回，不将新来源塞入旧错题 / 卡片评分流程。不新增卡片，不调用付费模型。学习持久证据比显示协议更严格：一条批改有 rejected 项时整条不入账；resolve 列表损坏或重复时不落结论；学生 revision 改过但没有匹配的 targetRevision 证据时不落记录。来源缺失只降级，不凭相似文本重建。独立表不进入现有摘要备份 / 完整对话白名单，旧客户端不会覆盖它；未来若要支持超长对话的分批同步，需要保留完整动作上下文，不能简单截取后半段。
- **安卓影响**：新表与服务端条件写保护新旧 APK 共存，旧 APK 不认识的新状态不会被覆盖；没有改登录、CSP、外部域名或本地存储 schema，但新增学习同步请求随下一次打包进入 APK。两个开关仍默认关。尚未做网页 / 安卓双端存储同步与全新安装 / 覆盖升级验收；打开开关或发布包含该功能的 APK 前由主 agent 补齐，不能以单元测试代替。未跑浏览器驱动、截图、生产构建、完整 verify 或付费调用。
- **验证**：最终一轮定向测试 **280/280 通过**（新增 24 项）。运行 `node --experimental-strip-types --test`：`test/annotation-learning*.test.ts`、`test/annotation-marks*.test.ts`，以及方案 §5 点名的 stuck-point、session-review、review-card-source、review-queue-view-model、report-model、app-wrong-book-actions、wrong-book-stuck-point-render、conversation-cloud、cloud-study-sync、study-backup；另外覆盖 cloud-backup、cloudflare-worker、node-annotation、self-claim、i18n-copy、i18n-cjk-ratchet、history-persistence-order、app-history-persistence、history-persistence、home-page、teammates-page-no-teacher、teammate-image-queue-ui、review-chat-entry、review-chat-flow。`npm run typecheck:app`、`npm run typecheck:tests`、`npm run typecheck:cloudflare` 与 `git diff --check` 全部通过。未跑完整 verify、构建、浏览器驱动 / 全站截图或真机；本地对 SQL 仅做静态验证；生产迁移已由主 agent 于 2026-11-01 15:54（台北）另行执行。

#### D1-5 Entire 评审修复（PR #308，2026-11-01）

- 已逐条处理 9 条 findings：上传统一经过账号级备份偏好检查并可取消；订正 / 不同意反馈先定位原回答再考虑旧 evaluation；含 resolve + marks 的回复按动作原文校验；纯投影、消息身份检查与 SM-2 归到 shared（src 只保留兼容转发）；移除 live review runtime 的未消费 hook 调用及 hook 内全历史重放；补普通回答阻断旧目标、fixed / retracted 不被覆盖的实际组件渲染测试；删迁移测试对注释用词的断言；更新已执行迁移 / 已提交 / PR 待合并的实际状态。
- 安卓影响：共用相同的备份偏好与请求取消逻辑，没有改账号存储 key、存储 schema、登录状态机或生产开关；下次 APK 打包随代码进入。网页与安卓的备份开关真机验收仍待主 agent 安排。
- 本次不修改 `supabase_annotation_learning.sql`，不执行迁移、不提交、不推送或合并。最终定向测试 **467/467 通过**：`annotation*`、stuck-point、session-review、`review-*`、report-model、app-wrong-book-actions、wrong-book-stuck-point-render、conversation-cloud、cloud-study-sync、study-backup、cloudflare-worker、cloud-backup；模块移动后按 rg 找到的旧引用另跑 sm2、message-id、demo-recordings、notebook-study-practice、combined-service-database、app-flashcard-actions、mcp-review-sql、mcp-widgets；备份 / 保存入口另跑 account-runtime-boundary、app-backup-actions、app-history-persistence、history-persistence-order、history-persistence、teammate-image-queue-ui、teammates-page-no-teacher、home-page，以及 i18n-copy / i18n-cjk-ratchet。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare` 与 `git diff --check` 全部通过。未跑完整 verify、构建、浏览器驱动或真机。
- 新增回归包含：账号偏好关闭后的 sync / list / grade 零请求、另一账号不受影响、请求中 / 认证中 / 401 刷新中的关闭取消、偏好写入失败仍保持关闭、其他标签页关闭取消；订正 / 争议 / stands 搭配绑定动作消息的旧 got_it 时保留原回答的其余卡点；resolve 与有效附带 marks 共存；两条显示规则的组件渲染；shared 依赖边界及未接入运行时的复习模块不做上传重放。


#### D1-5 Entire 剩余四条意见修复（2026-11-01，Codex）

- 执行者 Codex，分支 `codex/d1-5-marks-learning-impl`。封禁到期定时清理在 purge RPC 前由 service-role 按 `user_id` 删除 `annotation_learning_marks`，非缺表错误经 `checked` 处理后跳过该账号，保留重试机会；`42P01` / `PGRST205` 视为已清理。不修改 SQL，也不增加迁移。
- 删除 `src/study/annotationLearning.ts` 垫片，引用直接导入 shared；删除无人使用的复习 hook、`gradeAnnotationLearning` 包装与 `sourceMissing` 中英文文案，边界测试改为断言 hook 不存在。逐处复习 UI 延后的范围保持上文约定。
- 投影补充订正 / 争议动作到原回答的身份映射，卡点保存先按老师回复或评价目标回溯原回答；两个标记只解决一处时，即使 got_it 绑定订正消息，另一处仍能通过错题本持久化校验。批改开关关闭时继续走原有评价逻辑，两个开关默认值未改。
- 验证：用户指定测试 **332/332 通过**；另跑 `learning-memory-d1-lifecycle`、`i18n-copy`、`i18n-cjk-ratchet`，**24/24 通过**。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare` 与 `git diff --check` 通过。MCP 小组件源码未受影响，构建一致性测试通过，无需重新生成。未跑完整 verify、浏览器或真机；未调用外部 API / 付费模型。
- 安卓影响：同一份卡点逻辑随下次 APK 打包生效；没有修改登录、存储 schema 或生产开关，本次不发布，双端真机验收仍待后续。

#### D1-5 Entire 最后两条修复清单（2026-11-01）

| 批次 | 执行者 | 分支 |
| --- | --- | --- |
| 闲置来源清理与订正评价核实 | Codex 子 agent 实施、主 agent 审核 | `codex/d1-5-marks-learning-impl` |

- 文件：删除 `src/review/annotationReviewQueue.ts`、`src/copy/annotationLearning.ts` 的 redo 双语键，以及 `test/annotation-learning.test.ts` 中专属测试；来源定位和读取 hook 随评审 UI 一起再加回。
- 文件：`src/study/stuckPoint.ts`、`test/stuck-point.test.ts`。评价目标指向订正时，使用投影已验证的动作身份回溯原回答，不由评价的可选 revision 再决定是否采用原回答的未解决标记；原回答身份与 revision 仍须唯一匹配。补一句简短代码注释。
- 验收：按 useSolveSession 的 id / revision / apiContent / displayText 与 evaluation 结构构造两个标记、订正一处的夹具，覆盖评价目标为订正消息（revision 匹配、缺失、不同）及评价本身为 action reply；同时覆盖后续独立评价，确认错题本保存函数及持久化校验保留另一处，开关关时保持旧行为。
- 测试范围：用户指定的 annotation、stuck-point、retention、wrong-book、session-review、review、cloudflare-worker、mcp-widgets-build、i18n 测试，以及 app / tests / cloudflare 三套 typecheck，最后 `git diff --check`。不跑完整 verify、构建或浏览器，不调用外部 API / 付费模型，不改 SQL 或开关默认值。

#### D1-5 最后两条实施记录（2026-11-01，Codex）

- 删除闲置的 `annotationReviewQueue` 模块及仅供其使用的 `redo` 双语键和两组队列来源测试；逐处来源定位与读取 hook 随评审 UI 一起再加回。
- 卡点投影回溯订正评价时只采用已验证的 action 身份映射，原回答仍按唯一消息身份与 revision 校验；补充一条代码注释。真实 solve 夹具使用 `makeMessageId`、`revision = id` 与 `parseSolveReply`，覆盖 revision 匹配 / 缺失 / 不同 × 直接 action reply / 后续独立评价共六种组合。重复原回答 ID 与 revision 改写的旧证据继续拒绝。
- 保存路径测试确认 `SolvePage` 直接使用 `aiStuckPointFromConversation`，并通过 `stuckPointForPersistence` 校验回溯结果；开关关闭仍保持旧评价逻辑。
- 验证：用户指定的 annotation、stuck-point、retention、wrong-book、session-review、review、cloudflare-worker、mcp-widgets-build、i18n 定向测试 **356/356 通过**；定向实现检查 26/26 通过，收紧 revision 负例后 stuck-point 14/14 通过。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare` 与 `git diff --check` 通过；关闭开关的 legacy 评价分支与 main 逐字核对一致。未跑完整 verify、浏览器或真机。与清单差异：本批只处理评审剩余两条意见，不提前实现逐处复习 UI；未涉及 SQL 或批改开关默认值。

#### D1-5 Entire 清理路径补漏清单（2026-11-01）

- 执行者：Codex 子 agent 实施、主 agent 审核；分支 `codex/d1-5-marks-learning-impl`。
- 文件与规则：在 `cloudflare/api/annotationLearning/store.ts` 抽出按用户删除全部批改记录的函数，账号状态与定时清理都在 purge RPC 前调用；仅忽略 `42P01` / `PGRST205`，其它失败分别抛错 / continue。删除 `shared/annotationLearningProjection.ts` 闲置的 `annotationConversationSources`。
- 验收与测试：新增 TypeScript account-lifecycle 回归，覆盖删除顺序、失败阻断、缺表兼容；运行指定 annotation、stuck-point、retention、account、learning-memory、cloudflare-worker、mcp-widgets-build 测试及 app / tests / cloudflare 类型检查，补跑引用相关模块的 notebook-materials-integration、study-domain-lifecycle、cloudflare-dependency-boundary 测试，最后检查 `git diff --check`。不改 SQL 或开关，不运行完整 verify、浏览器或外部调用。

- 实施记录：账号状态与定时封禁清理共用按用户删除全部批改记录的函数，仅忽略两种缺表码，其它失败阻止 purge RPC；删除闲置 `annotationConversationSources`。新增回归 5 项，指定测试 193/193、引用相关补测 33/33 与 app / tests / cloudflare 三套类型检查、`git diff --check` 通过；未跑完整 verify。与清单无差异；安卓影响：两端共用的服务端到期清理补漏，无客户端行为改动，未做真机验证。

**D1-6 去掉节点竖线与四态显示、打开开关**：D1-5 合入、用户真机看过后再定执行者与范围。

**D1-7 照片批改**：识别结果需带逐字框；先做小样本准确率测试（付费调用，单独授权），再决定是否开工。

### 6.2 D1-1 实施记录（2026-11-01，Claude）

- 分支 `claude/d1-1-annotation-protocol-layout`，基线 main `548b0e0`。
- `shared/annotationMarks.ts`：批改协议。`study-marks` 代码块 + `[[mark:N]]` 段首编号；逐条校验（最多 4 处、最多 1 处 main、kind / verdict 搭配、quote 在学生原文唯一定位、插入符必须有 ≤ 20 字补写、重复目标），坏的那条丢弃并记原因；JSON 整体坏了这一轮不批改、正文照常；流式中代码块未闭合时不出正文；正文没讲到的批改不画；颜色由 verdict 推出；`markEffect` 给出学习记录去向。选内嵌代码块而不是工具调用：少一次模型往返，且整轮批改在第一个字前就已知，落位一次排好。
- `src/annotation/markShapes.ts`：手抖笔画（下划线、波浪线、圈、插入符、勾、叉），可复现随机；`pathFromPoints` 与 `samplePoints` 用同一条曲线。
- `src/annotation/markLayout.ts`：落位引擎，不依赖 DOM。按「贴字笔画 → 勾叉 → 补写 → 编号」落位；障碍为字框 + 笔画实际曲线取点 + 已放元素；补写只在插入行上方行间且必须盖住插入点，放不下 17px → 15px → 退到老师的话里；编号贴自己的标记（被批的字也算自己的），先只取不会认错的位置，近处没有放宽到整行，再没有才按含糊程度罚分取最不易认错的。
- 测试 14 项：`test/annotation-marks.test.ts` 8 项，`test/annotation-mark-layout.test.ts` 6 项（设计稿例子桌面 / 手机、确定性、补写退回、编号不贴别人、300 份随机作业）。每条规则做过反向验证：分别去掉碰撞检查、含糊判断、笔画障碍、补写对准、勾叉落位，测试都会失败。
- 另跑 `typecheck:app`、`typecheck:tests`、`test/i18n-cjk-ratchet.test.ts`（3/3）、`git diff --check`，均通过；未跑完整 verify、构建、浏览器。
- 与计划差异：打叉的那句话同时画下划线（标出错在哪一段，设计稿里也是这样）；照片坐标由调用方换算成同一坐标系后可复用同一引擎。
- 模块尚未接入任何页面或服务端，线上无变化；安卓无影响。


### 6.3 D1-3 实施记录（2026-11-01，Claude）

- 分支 `claude/d1-3-marks-render`，基线 main `f077589`。
- 开关 `VITE_ANNOTATION_MARKS`（`shared/runtimeFlags.ts` 的 `annotationMarksClientEnabled`，只认 `"true"`，默认关）。
- **开关关着也生效的一件事**：带 `study-marks` 代码块的老师回复，去掉代码块和段首 `[[mark:N]]` 后照常显示；流式刚开始只有代码块头几个字时回复区为空。这样 D1-2 先上线也不会把 JSON 露给学生。
- `src/annotation/transcriptMarks.ts`：在整段对话上算「哪条回复批改了哪条学生消息」（批改它前面最近的那条），聊天页与做题页的顺序都对；流式中只有正文已经讲到的批改才算讲到。
- `src/annotation/MarkedSheet.tsx`：被批改的学生消息画成作业纸（3 倍行距、右侧 30px 留白）。按批改起止与插入点切段，公式整体不拆；被圈的短语不跨行。逐字取框（跳过 KaTeX 隐藏的 MathML）、被批片段按行合并、插入点零宽锚点，交给 `layoutMarks` 一次排好全部位置；字体加载完、纸宽变化时重排，流式中不跟着每个字重排。只画已讲到的；新讲到的一处逐笔画出（`pathLength=1` + 描边动画），历史记录不播动画；减少动效时直接出现。编号是按钮，悬停 / 聚焦与老师那一段互相高亮。
- `src/annotation/MarkedReplyBody.tsx`：回复每段配编号圆点（红 = 错 / 漏，蓝 = 对），最要紧的一段加重；段落含不成对的 `<diagram>` 时整段一起渲染，不把图劈开。
- `src/annotation/markLink.ts`：段落与纸上标记共用的高亮状态（按回复 id 分开）。
- `src/annotation/marks.css`：只用主题变量；按设计规范不用阴影（高亮用描边）、字号不低于 12px、圆角只用 token。补写用现有的 ZCOOL KuaiLe，不新增字体或外部域名（安卓与 CSP 无影响）。
- `src/ui/WorkingLineTranscript.tsx`：在整段对话上建一次批改索引并传给每一轮；老师检查（F18 `explainCheck`）过的消息仍走原来的组件，不叠加。
- 测试：新增 `test/annotation-marks-render.test.ts` 9 项（索引的两种顺序与流式、代码块头部、公式不拆、开关关时不露 JSON、开关开时作业纸 / 编号 / 颜色 / 联动高亮 / 未讲到不画 / 未批改的消息不变）。相关回归共 22 个文件 229/229 通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过；未跑完整 verify、构建。
- **还没做**：真实浏览器里的几何验收（JSDOM 没有排版，量字与落位只在 D1-1 的模拟排版和设计稿里验证过）。按 AGENTS.md，浏览器驱动 / 截图需用户同意；开关打开（D1-6）之前必须在 1280 / 390 × 日 / 夜用 §6 的零遮挡、零丢失断言在真实 DOM 上跑一遍。
- 与计划差异：无。点开标记后的弹层、订正等交给 D1-4。
- 安卓影响：开关关时只有「去掉批改代码块」这一处显示差异；无存储、登录、CSP、外部域名改动。

### 6.4 D1-2 实施记录（2026-11-01，Claude）

- 用户 2026-11-01 改派：提示词也由主 agent 做（原计划给 Codex，提示 E 作废）。分支 `claude/d1-2-marks-prompt`，基线 main `6a560e5`。
- `cloudflare/api/ai/annotationMarks.ts`：
  - `ANNOTATION_MARKS_RULES`（英文，无中文字面量）：第一句「Most turns get no marks」，列出不该批的情形（闲聊、提问、「好 / 懂了 / 不知道」、新贴的题、只有图片；全对又没什么要强调的不批，直接往下讲）；批改时回复以 `study-marks` 代码块开头（做题页在节点标记那一行之后），最多 4 处、最多 1 处 main 且排第 1、引文逐字取自学生最新这条且唯一、kind / verdict 搭配、插入符的 insert 与 at、连带错 chained、正文每段 `[[mark:N]]` 按编号讲到每一处；批改不能拿来直接给出学生该自己想出的答案。
  - `annotationMarksApply`：只给独自辅导的老师（含队友页里的老师）在做题 / 聊天的正常回合；同学、讲题页、识题、批量找错都不批。开关 `STUDY_ANNOTATION_MARKS_ENABLED` 只认 `"1"`，默认关。
  - `auditAnnotationMarks`：回复写完后用学生最新一条的文字校验，被丢弃的条目只记 `annotation_marks_rejected`（原因与数量，不记学生原文），不改模型原文。
- `cloudflare/api/ai/study-answer.js`：开关打开且适用时，规则接在复习规则之后、记忆等学生数据之前（固定策略在前，不破坏前缀缓存）；校验包在 try 里，任何意外都不影响回答。
- `shared/historySummary.ts` + `shared/annotationMarks.ts` 的 `plainMarkedReply`：摘要请求里老师回复的批改代码块与编号不进摘要。
- 未改 `wrangler.jsonc`（有线上配置一致性测试）；不配置即为关。打开需要用户在 Cloudflare 设置 `STUDY_ANNOTATION_MARKS_ENABLED=1`（生产开关，需授权）。
- 测试：新增 `test/annotation-marks-prompt.test.ts` 6 项（规则内容与「默认不批」、适用范围矩阵、校验与日志不含原文、节点标记在前、工具文字过滤器不动代码块、摘要去掉代码块、接线位置）。相关 61 个测试文件 707/707；`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过；未跑完整 verify、构建。
- **没验证的**：真实模型是否「该批才批」、引文是否逐字——需要付费调用，用户授权后自测；建议打开前用 10 来轮真实对话看一下（闲聊、只说懂了、交对的答案、交错的过程各几轮）。
- 安卓影响：开关关时无任何变化；开时只是老师回复多了批改代码块，页面（D1-3）会去掉或渲染它。

### 6.5 D1-3 真实浏览器验收（2026-11-01，Claude，用户同意后执行）

- 新增 `test/browser/annotation-marks.{html,tsx}`（真实 `WorkingLineTranscript` + 真实样式与 KaTeX + 合成对话，不登录、不调模型）与 `test/browser/annotation-marks-driver.ts`（Vite 开 `VITE_ANNOTATION_MARKS=true`，环境自带 Playwright / Chromium）。运行：`node --experimental-strip-types test/browser/annotation-marks-driver.ts [截图目录]`。
- 在真实 DOM 上断言 §6「不压字、不丢标记」：编号、补写、勾叉与原文逐字框零重叠，编号 / 补写与笔画零重叠，彼此零重叠，不出纸；编号数、笔画组、补写、勾叉、回复编号段落数量齐全；页面不露批改代码。
- 结果：化学（聊天页，文字）与数学（做题页，含 KaTeX 公式、连带错）× 1280 / 390 × 日 / 夜共 8 种全部通过；流式两种宽度：中途只画已讲到的那几处、讲完 4 处齐全，通过。
- 截图发现并已修：① 学生回答原有的底色和左边线把作业纸套成框中框 → 作业纸所在的回答去掉外层底色、边线和宽度限制；② 回复编号圆点用了负左边距，压到左侧竖线上的节点圈 → 去掉负边距。作业纸字号改用 `--body-min`，跟随界面字号设置。
- **D1-6 开开关前必须处理**：旧节点竖线的节点圈会贴近作业纸左上角（聊天页）；D1-6 去掉竖线后用本驱动再跑一遍并看截图。

### 6.6 D1-4 实施记录（2026-11-01，Claude）

- 分支 `claude/d1-4-mark-actions`，基线 main `bfacdc7`。
- **协议扩展（不新增消息字段）**：学生回应写在消息开头——`[[fix:N]] 改好的说法`（订正第 N 处）、`[[dispute:N]] 理由`（不同意第 N 处）；老师重看后在回复代码块写 `"resolve":[{"of":N,"result":"fixed|retracted|stands"}]`（`marks` 可为空）。订正只能 fixed / stands，不同意只能 retracted / stands，对不上的结论不算。只靠文字表达：不改云端白名单，旧版客户端（含旧安卓 APK）不会因未知字段出错，最多看到原样的 `[[fix:1]]`（开关不开时没人发得出）。`shared/annotationMarks.ts`：`parseLearnerAction`、`learnerActionText`、`resolutionFits`、resolve 校验。
- **页面**：
  - `src/annotation/MarkActions.tsx`：点纸上的编号 / 被批的字 / 老师那一段，弹出这一处——标签（最要紧 · 错了 / 漏了一步 / 做对了 / 跟着前面错；已订正 / 老师撤回了这一处）、原话、记进哪里；按钮「订正这里」（只对红色、未定论的；原话预填，插入符时预填原话 + 补写）、「这处为什么？」（有旁支就带着问题打开旁支，问题先放进输入框；没有旁支就在主对话里问）、「我不同意」（理由可不写，用默认一句）、「知道了」。Esc / 点外面关闭，关后焦点回到原处；弹层浮在页面上，手机宽度也完整在屏幕内。
  - 订正 / 不同意走页面已有的「替学生发一条消息」（`onChooseChoice`，做题页与聊天页都有）；不传时只读，按钮只剩「知道了」。
  - 老师重看后：订正对了 → 那一处打叉变蓝色打勾、整处变蓝（刚订正对时逐笔画出），段落标「已订正」，弹层显示「你改成了：…」；撤回 → 那一处不画，段落变淡并标「老师撤回了这一处」；之后不能再订正 / 不同意。
  - 学生的订正 / 不同意消息显示成一行「订正第 N 处 …」，不露出标记；摘要行和读屏标签里也一样（读屏不会念出 `[[fix:1]]`）。
  - `src/sideChat/sideQuestion.ts` + `SideChat.tsx`：旁支可以被页面别处带着问题打开；旁支快照里老师回复的批改代码块去掉。
- **提示词**：`ANNOTATION_MARKS_RULES` 加上回应规则——看到 `[[fix:N]]` / `[[dispute:N]]` 先如实重看，回复以带 `resolve` 的代码块开头；订正对了 fixed 并简短肯定，不对 stands 并再给一个提示（不给答案）；老师判错了 retracted 并坦白纠正，否则 stands 并耐心解释。
- 测试：`test/annotation-marks.test.ts` +2（回应解析与结论搭配、resolve 校验），`test/annotation-marks-render.test.ts` +6（索引应用结论、作业纸显示、订正流程发出 `[[fix:1]]`、蓝色一处的按钮与不同意默认理由、这处为什么走旁支 / 主对话、重看后的显示与不露标记、只读），`test/annotation-marks-prompt.test.ts` 规则断言补充。浏览器驱动加弹层检查（1280 / 390 两处编号，弹层完整在屏幕内），连同原有 10 种全部通过。相关 93 个测试文件 1263/1264：唯一失败的 `test/notebook-message-material.test.ts`「optional shared transcript patch」在 `548b0e0`（D1 之前）就已失败（两次构建的 React 自动 id 不同），与本批无关，未改。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check` 通过；未跑完整 verify、构建。
- 没验证的：真实模型能否按规则给出 resolve（付费调用，随 D1-2 一起由用户授权自测）。
- 安卓影响：开关关时只有「订正 / 不同意消息显示成说明」这一处显示差异（开关关时不会产生这类消息）；无存储、字段、CSP、外部域名改动。

### 6.7 先去掉竖线与节点（2026-11-01，Claude）

- 用户 2026-11-01：「左边竖着的那条线也可以不要」，并决定**现在就去掉、对所有人生效**，一起去掉节点圈、序号 01 02、节点标签与「卡在哪」小字。
- 做法：新增 `src/ui/workingLineFlat.css`，在 `main.tsx` 最后加载，统一隐藏竖线（含做题页的铅笔竖线 `.paper-pencil-spine`）、页边（节点圈、序号、等待空心点）、折叠行里的节点标签、`paper-slip-note`（卡在哪）和老师的节点批注（`.msc-node-annotation`），并把留给竖线的缩进还给正文。**只改显示**：节点评价、卡点、复习、错题本等照常记录，数据不动；读屏不再念出节点状态（随节点一起隐藏）。
- 组件与旧样式没删：D1-6 再一并删除（届时 `test/break-state.test.ts` 等检查节点样式的测试按新规则调整）。Codex 的 P3（三颗球、等待空心点）与 P4（我自己想出来了）照常；P3 里「去掉等待空心点」已在显示上生效，代码删除仍按 P3 做。
- 同批修：聊天页里作业纸外层的底色和边线没去干净（聊天页学生回答的样式特异性更高）——去框规则补上同等特异性的选择器。
- 验证：浏览器驱动 14 项全部通过并看过截图（竖线、序号、节点都不见，正文顶格，作业纸无框中框）；相关 28 个测试文件 432/433，唯一失败为 D1 之前就存在的 transcript patch 比对（见 §6.6）。`typecheck:app`、`git diff --check` 通过。
- 安卓影响：纯样式，随下一次打包进 APK；不涉及登录、存储、CSP、外部域名。
## 7. 用户截图补充

1. 2026-10-31 iPad 夜间首页：顶部大块米白方块 → 已归入 P1（颜色）与 P2（访谈搬走）。

## 9. 主页返回导航修复（2026-11-02）

### 实施记录（Claude 子 agent，分支 `claude/home-back-navigation`）

- 原因：`TeammatesWorkspace.open()` 只改 `pane` / `listOpen` 组件状态，网址参数用 `replace` 写，不产生历史记录，手机上从列表点进对话后返回键直接离开主页；打开老师时网址根本不变。主导航点「主页」默认带当前 `location.search`、重复点当前页又走 replace，网址不变，组件收不到任何信号。
- 做法：
  - 新增 `src/teammates/paneHistory.ts`（纯逻辑）：`openNavigation`（手机列表里点进窗格才 push 并带 `{ matesPane: true }`，其余 replace 并保留原 state）、`backAction`（带标记 `navigate(-1)`，否则显示列表）、`locationReaction`（按 `useNavigationType()` 与 state 判断：POP 到无标记记录 → 手机显示列表；POP 到带标记记录 → 重新打开窗格；非 POP 且带 `primaryNav` 戳 → 回默认视图）、`primaryNavOptions`。
  - `TeammatesPage.tsx`：监听 `useLocation().key`，不监听 `popstate`；窗格由网址恢复（`paneFromUrl`，与初始状态同一份逻辑）；页内返回按钮（老师、各窗格、对话头部箭头）和联机房间手机上的 `onBack` 都走 `backToList`。原「选择参数被清空就回老师」的 effect 在 location 已处理时跳过，避免和主导航重选打架。
  - `AppShell.navigatePrimary`：主导航（侧栏、抽屉、底栏）跳转都带 `search: ""` 和 `state: { primaryNav: Date.now() }`；`useTabNavigator` 默认行为未改。`onTabChange` 类型加了可选 `options`。
  - 主页收到主导航重选：手机显示列表，宽屏打开老师；非主页的队友页手机显示列表。`?with=` / `?room=` / `?join=` 直链、`startOpen`、被删同学 / 群回落、`onTeacherVisibleChange` 保持原样。无新增用户文案，新代码无 CJK 字面量。
- 测试：新增 `test/teammates-pane-history.test.ts`（4 项，纯函数穷举）；`test/home-page.test.ts` +6 项（JSDOM + `MemoryRouter`，共 21 项）。
  - 返回键 / 后退：「返回键：手机上点进群聊…」「…点进老师…」「…点进联机房间入口…」（含前进重开、同级切换只留一条历史）。
  - 页内返回按钮：「页内返回按钮：带标记就后退一格…」（带标记走 `navigate(-1)`、直链进来无标记只显示列表）。
  - 主导航「主页」：「主导航「主页」：在 ?with= 的对话里点主页…」（手机 390 / 宽屏 1280）、「…网址没变时重复点…」。
  - 相关运行：`home-page` 21/21、`teammates-page-no-teacher` 5/5、`router-host` 13/13、`teammates-pane-history` 4/4、`home-workspace-navigation` / `desktop-layout` / `mobile-drawer` 共 27/27、`i18n-cjk-ratchet` 3/3；`router-navigation` 与 `route-guard-confirmed` 共 4 项中 2 项失败（「每个 canonical 地址…」「alias 和未知地址…」，主页选中状态 0 !== 1），在未改动的基线上同样失败，与本修复无关，未改。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过；未跑完整 verify、构建、浏览器。
- 假设：手机 / 宽屏以 `useNarrowScreen` 的断点判断（主页 1023px，非主页 767px）；POP 到无标记记录时窗格也按网址重新计算（例如直链进来点过别的对话再后退）。
- 需要真机看：安卓物理返回键、iOS 侧滑返回：列表 → 老师 / 群聊 / 同学 / 房间，一次返回回到列表；页内返回箭头效果一致；底栏「主页」在任一窗格里点一下都回列表（宽屏回老师）。
- 安卓影响：只改前端路由历史与主导航的 `search` / `state`；安卓物理返回键走 WebView 历史，本修复正是让它生效；打进 APK 的是同一份网页代码，要等下次打包才带上。不涉及登录、存储、CSP、外部域名。

### 追加（同日，第二次提交）：平板竖屏返回箭头与断点一致

- 原因：`phoneSlim.css` 在 `min-width: 768px` 把窗格标题行里的返回箭头（`.msc-mates-back.is-icon`）全部藏起来，但主页到 1023px 都是单栏，768–1023 平板竖屏进房间 / 同学 / 群聊后没有任何返回；`RoomView` 的 `onBack` 又用 `max-width: 767px` 判断，平板上走到「房间表单」而不是列表。
- 做法：
  - A 返回箭头：窗格标题行最左边的 `ChevronLeft` 图标按钮（44×44，`var(--ink)`，`aria-label` / `title`）在所有单栏宽度显示。隐藏规则改为：`min-width: 768px` 只隐藏 `:not(.msc-home-page)`（/mates），`min-width: 1024px` 才隐藏主页的；`desktop-shell.css` 的 768–1023 块和 `teammatesPage.css` 的 ≤767 块补图标按钮尺寸。老师窗格、加同学 / 建群 / 编辑的「返回对话列表」文字按钮保持原样，只保证单栏可见（原样式已在 ≤1023 显示）。
  - 三条横保持菜单（用户 2026-11-02 截图澄清，撤回「顶栏换成返回」）：从抽屉点「主页」走 `AppShell.navigatePrimary`（`onTabChange={next=>{closeDrawer();navigatePrimary(next);}}`），带 `search: ""` 与 `primaryNav` 戳，单栏回列表、宽屏回老师。
  - C：`RoomView` 的 `onBack` 改用 workspace 的 `narrow`（`narrow ? backToList() : open({ kind: "rooms" })`）。
  - 断点常量 `HOME_SINGLE_COLUMN_QUERY`（≤1023）/ `PAGE_SINGLE_COLUMN_QUERY`（≤767）放在 `src/teammates/paneHistory.ts`，`useNarrowScreen` 使用。
  - B 取舍：没有把 phoneSlim「4. 队友对话」（≤767 隐藏应用顶栏、标题行当顶栏）扩到 1023，风险太大；768–1023 应用顶栏仍在，窗格标题行在它下面一行，返回箭头在标题行最左，不与菜单按钮重叠。
  - E：`AGENTS.md`「每个点进去的界面都必须能退回」第 2 点补了单栏返回箭头与菜单点一级入口的规则。
- 测试：`test/home-page.test.ts` 共 24 项（本次 +2：744 / 820 宽度下群聊、同学、老师窗格的返回箭头与抽屉「主页」回列表；抽屉入口源码断言、房间 `onBack` 用 `narrow`）与「CSS 只在两栏宽度隐藏返回箭头」断点断言（读 `phoneSlim.css` / `desktop-shell.css` / `teammatesPage.css`）。联机房间本身在该 jsdom 夹具里缺 `EntitlementProvider`，无法挂载，所以房间返回只做源码断言，请真机确认。
- 真机要看的宽度：390、744（iPad mini 竖屏）、820（iPad Air 竖屏）、1024：进房间 / 群聊 / 同学 / 老师，左上返回箭头可见可点；三条横打开抽屉点「主页」回到列表；1024 起两栏不显示箭头。
- 安卓影响：同上，只改前端样式与路由，要等下次打包。

**主 agent 审核补修（2026-11-02，Claude）**：`handledByLocation` 原来设上后不清除，按过返回键或主导航「主页」后，「会话开始时切回老师」的逻辑会一直被跳过；改为每次消费后清除。复跑引用 `AppShell` / `onTabChange` / `useAppNavigation` 的测试与本批测试：640 项中 638 通过，失败的 2 项是 `router-navigation` 里在干净 main 上同样失败的既有问题；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。
