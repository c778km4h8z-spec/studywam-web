# 科目自动判断：老师对话不再让学生选科目（ROADMAP F21）

> 2026-10-29 建立。用户原话：「科目理论上也可以合并了，不必人类」。主 agent 判断：同意，但只去掉**选择**，不去掉**科目字段**。

## 1. 现状（main `0e3b7e8d`）

- 顶栏科目行 `SubjectRow`（`src/App.tsx` 的 `headerControls`）在主页（老师）、讲题、历史、报告上显示；选中的科目由 App 拥有（`subject`），老师对话开始那一刻锁定为 `activeSubject`（`src/solve/useSolveSession.ts` 第 100 行附近的注释），随请求发出（`shared/studyTurn.ts` 白名单），并存进会话、错题、卡片。
- 提示词：`cloudflare/compat/_lib/study-prompts.js` 的 `SOLVE_NOTES` 每科一段「本学科要点」；`general`（界面叫「其他」）那段写的是「可能来自经济、商业、语言……不限于数理化生」。查找错题每科有专用提示词（`PROMPTS[subject].batch_check`）。
- 存储：`subject` 是标识符（`math` / `chemistry` / `physics` / `biology` / `general`），章节表按科目分（`src/study/subjects.ts`）。**这些值不改、不翻译。**
- 标题：第一轮由客户端附上 `HISTORY_TITLE_INSTRUCTION`（`shared/appNote.ts`），模型在回复最后一行写「标题：……」，客户端用 `shared/historyTitle.ts` 的 `parseGeneratedHistoryTitle` 取出并从正文去掉。

## 2. 决定

| # | 决定 |
|---|---|
| K-D1 | 老师对话（主页的老师）不再显示科目行，新对话一律以 `subject: "general"` 发出。讲题、历史、报告、书架上的科目行 / 科目筛选**保留**（它们是看数据的筛选，不是对话的输入）。 |
| K-D2 | `general` 的做题提示词里放进**全部学科的要点**（数学、化学、物理、生物、其他），由老师按题目所属学科取用。四门学科各自的提示词不变（旧会话、书本学习还会用）。 |
| K-D3 | 科目由老师判断后写回：第一轮回复在标题行**之前**多写一行「科目：数学 / 化学 / 物理 / 生物 / 其他」。客户端解析后把会话的 `subject` 改成对应标识符（`math` 等），并从正文去掉这一行。解析不出或不在五个之内就保持 `general`。旧消息里没有这一行，照旧解析。 |
| K-D4 | 会话 `subject` 一旦从 `general` 改成具体学科就不再变；后续存错题、生成卡片、历史分组都用它。学生发来别的学科的新题时开新对话的现有规则不变。 |
| K-D5 | 查找错题工具 `check_homework`（F20 H4）在 `general` 会话里调用时，增加可选参数 `subject`（五个标识符之一，由老师填），用对应学科的查错提示词；不填用 `general` 的。 |
| K-D6 | 主页列表、`RecentHistory` 这类按当前科目过滤的老师历史，在主页上改为显示全部科目。 |

## 3. 分批

| 批 | 内容 | 依赖 | 执行者 | 分支 |
|---|---|---|---|---|
| K1 | 服务端提示词：`general` 做题要点合并全部学科（K-D2）；标题前加「科目」行的要求（K-D3，`shared/appNote.ts` 的指令文字） | — | Claude（sonnet 子 agent） | `claude/subject-k1-prompt` |
| K2 | 客户端解析「科目」行并写回会话（K-D3、K-D4） | K1（已合 #242） | Claude（sonnet 子 agent） | `claude/subject-k2-detect` |
| K3 | K3a：老师对话去掉科目行、新对话发 `general`、主页历史显示全部（K-D1、K-D6）；K3b：`check_homework` 的 `subject` 参数（K-D5） | K3a：K2（已合 #246）；K3b：F20 H 系列合入后 | Claude（sonnet 子 agent） | `claude/subject-k3-ui` |

**K3 必须在 K2 之后或与 K2 一起发布**：只有 K3 没有 K2，新会话会全部存成「其他」。K2 可以单独发布。K1 可以单独上线（只是多了一行科目，旧客户端会把它留在正文里——所以 K1 的「科目」行要求也要等 K2 一起发布，见 K1 规则 3）。

## 4. 每批的内容

### K1 服务端提示词

改哪些文件：`cloudflare/compat/_lib/study-prompts.js`、`shared/appNote.ts`、相关测试。

规则：

1. `SOLVE_NOTES.general` 改为：先一句「学生没有选学科，按题目所属学科取下面对应的要点」，再依次列出数学、化学、物理、生物四段（原文照搬 `SOLVE_NOTES` 里的四段），最后是原来的「其他学科」那段。四门学科自己的 `SOLVE_NOTES` 不变。
2. 在 `shared/appNote.ts` 新增**单独的**常量 `HISTORY_SUBJECT_INSTRUCTION`（不改 `HISTORY_TITLE_INSTRUCTION` 原文，旧消息补包要用它的原文）：要求在标题行之前另起一行，严格按「科目：数学 / 化学 / 物理 / 生物 / 其他」五选一输出，只看题目或话题本身，闲聊和看不出学科时写「其他」。导出一个与之配套的纯函数 `parseGeneratedSubject(text)`：返回 `{ subject: "math" | "chemistry" | "physics" | "biology" | "general" | null; text: 去掉该行后的正文 }`，只认紧挨标题行之前（或最后一行）的那一行。
3. K1 只定义常量和解析函数，**不在任何请求里使用**（K2 接上）。这样 K1 合入不改变线上任何行为。

验收：新提示词含五段要点；常量与解析函数的单测覆盖 五个科目、全角 / 半角冒号、行首空格、没有这一行、不在五个之内、出现在正文中间（不认）。

测试范围：`node --experimental-strip-types --test test/conversation-prompts.test.js test/app-note.test.ts test/history-title.test.ts test/study-turn.test.ts test/diagram-prompt.test.ts`（不存在的文件跳过），加 `rg` 找到的引用 `SOLVE_NOTES`、`HISTORY_TITLE_INSTRUCTION`、`appNote` 的测试；`npm run typecheck:app`；`npm run typecheck:cloudflare`；`git diff --check`。

### K2 客户端解析并写回

（2026-10-29 主 agent 改：K2 单独上线也有用——学生现在选「其他」时就会自动归到正确的学科，所以**不必等 K3**，也不必等 F20 H5；与 H5b 都改 `useSolveSession.ts`，先合的一方由主 agent 解决冲突。）

改哪些文件：`src/solve/firstTurnPrompt.ts`、`shared/teachingReply.ts`（做题回复解析：`hasVisibleAnswer`、`title` 都在这里产生）、`src/solve/useSolveSession.ts`、流式显示里隐藏标题行的那一处（用 `rg -n "标题" src shared` 找）、测试。

规则：

1. 只在**新会话的第一轮、且这一轮的 `subject` 是 `general`** 时，在 `solveFirstTurnNote` 里、`HISTORY_TITLE_INSTRUCTION` 之前加上 `HISTORY_SUBJECT_INSTRUCTION`；其他学科、后续轮次、重做、讲题都不加。`solveFirstTurnNote` 增加一个参数（例如 `askSubject`），调用方显式传。
2. 回复解析：在取标题之前先用 `shared/generatedSubject.ts` 的 `parseGeneratedSubject` 取出科目并从正文去掉（`parseGeneratedSubject` 不处理节点标记等内部标记，顺序照现有标题解析：先去内部标记，再取科目，再取标题）。解析结果多一个 `subject` 字段（五个标识符之一或 null）。
3. 流式显示中，科目行和标题行一样不能闪现给学生。
4. `useSolveSession`：只在第一轮（与现有 `reply.title` 同一个条件）且当前会话学科是 `general`、`reply.subject` 是四门具体学科之一时，把 `requestSession.subject`、`activeSubject` 改成它并持久化；`general` 或 null 不改。之后的轮次自然以新学科发出。历史、云同步沿用已有的 `subject` 字段，不新增字段。
5. 已经存进去的旧消息里没有科目行，解析结果照旧。

验收：「其他」会话第一轮发一道数学题，回复正文里看不到科目行，会话学科变成 `math`，历史里出现在数学下；选了数学的会话不加指令、不改学科；模型没写科目行时一切照旧。

测试范围：新建 `test/subject-detect-client.test.ts`；`node --experimental-strip-types --test test/subject-detect-client.test.ts test/generated-subject.test.ts test/subject-auto-prompt.test.ts test/teaching-reply-equivalence.test.ts test/node-evaluation-title.test.ts test/app-note.test.ts test/solve-page-render.test.js`，加 `rg` 找到的引用 `solveFirstTurnNote`、`teachingReply`、`hasVisibleAnswer`、`activeSubject` 的测试；`npm run typecheck:app`；`git diff --check`。

### K3 界面与查错参数

（2026-10-29 主 agent：拆成两半。K3a 只动 App 层，现在就做；K3b 改 `check_homework` 的参数，等 F20 的 H2 / H4 / H5 / H4b / H5b 合入后再做。）

#### K3a 老师对话去掉科目行（K-D1、K-D6）

改哪些文件：`src/App.tsx`（`headerControls`、传给 `useSolveSession` 的 `subject`）、`src/app/runtime/useStudyViewModel.ts`、`src/app/runtime/routes/solve.ts`（如需）、测试。**不改** `src/solve/useSolveSession.ts`、`src/solve/SolvePage.tsx`（F20 H5b 在改）。

规则：

1. 顶栏科目行在 `solve` 标签（主页的老师）上不再显示；讲题、历史、报告等页面照旧显示。
2. 新的老师对话一律以 `general` 开始：传给 `useSolveSession` 的 `subject` 在主页上固定为 `general`（App 自己的 `subject` 状态保留，继续给书架、历史、报告做筛选）。从错题重做、继续历史会话时，仍用那道题或那段会话自己的学科（现在就是这样，确认不被破坏）。`DEFAULT_SOLVE_SUBJECT`（`math`）不再用作新对话的初值，改为 `general`；用 `rg` 找全部引用，逐个确认。
3. 主页上按「当前学科」过滤的东西（例如 `useStudyViewModel` 里的 `lastStoppedSession`、`solveSubject` 的回退值），在主页上改为看全部学科；书架、历史页的筛选不变。
4. 已有的科目存储值、章节表不动。

验收：主页顶栏没有科目行；新开老师对话发的请求是 `subject: "general"`，第一轮带科目指令（K2），回复后会话学科变成老师判断的学科；从数学错题重做时请求仍是 `math`；历史页、书架的科目筛选照旧。

测试范围：新建 `test/subject-auto-ui.test.ts`；`node --experimental-strip-types --test test/subject-auto-ui.test.ts test/subject-detect-client.test.ts test/home-page.test.ts test/app-shell-nav-a11y.test.ts test/solve-route-render.test.ts test/solve-page-render.test.js test/history-route-render.test.ts test/wrong-book-route-render.test.ts test/i18n-cjk-ratchet.test.ts`，加 `rg` 找到的引用 `DEFAULT_SOLVE_SUBJECT`、`solveSubject`、`headerControls`、`SubjectRow`、`lastStoppedSession` 的测试；`npm run typecheck:app`；`git diff --check`。

#### K3b 查错参数（K-D5）

基线：F20 的 H 系列合入后的 main，加上 K3a（#250）。三者一起合。

改哪些文件：`cloudflare/api/studentPlan/homeworkTool.ts`（工具定义与执行）、`cloudflare/api/studentPlan/homeworkJobs.ts`（提交时的学科）、相关测试；`src/app/AppShell.tsx` 或主页样式（空的顶栏控件容器，见规则 4）。

规则：

1. `check_homework` 增加可选参数 `subject`，取值只能是 `math` / `chemistry` / `physics` / `biology` / `general`；工具说明写清：按作业所属学科填，看不出就不填。
2. 执行时：会话学科已经是具体学科时，**用会话学科**，忽略参数（会话学科比模型临时判断可靠）；会话学科是 `general` 时，用参数（合法才用），不填或不合法用 `general`。用这个学科选查错提示词、提交批量检查任务。
3. 确定性任务 id 的组成不变（用户 + 图片摘要 + 本地日期 + 次数），**不加学科**：同一组照片同一天只查一次。
4. K3a 之后主页顶栏的 `.msc-header-controls` 在老师对话上是空的：没有子节点时不占位（例如 `:empty { display: none }`，放在 `src/home/home.css` 或顶栏样式里，选影响面最小的），1280 / 390 都不留空白。
5. 不改扣费（用户 2026-10-29 决定：老师那一轮和查错各扣各的）。

验收：`general` 会话里老师填 `math` → 用数学查错提示词；`physics` 会话里老师填 `math` → 仍用物理；不填 → `general`；非法值 → `general`；同一组照片换参数不产生新任务；主页顶栏没有空白容器。

测试范围：`node --experimental-strip-types --test test/teacher-homework-tool.test.ts test/homework-check-ui.test.ts test/subject-auto-ui.test.ts test/home-page.test.ts test/app-shell-nav-a11y.test.ts test/design-tokens.test.ts test/i18n-cjk-ratchet.test.ts`，加 `rg` 找到的引用 `CHECK_HOMEWORK_TOOL`、`homeworkJobId`、`msc-header-controls` 的测试；`npm run typecheck:cloudflare`、`npm run typecheck:app`；`git diff --check`。

## 5. 不做

- 不改存储的科目标识符、章节表和错因值。
- 不去掉书架、历史、报告、讲题页的科目筛选。
- 不给旧会话补科目。

## 6. 发布与安卓

网页与服务端提示词改动；安卓下次打包。K2、K3 一起发布，K1 单独合入无行为变化。

## 7. 实施记录

（各批在下面写自己的小节。）

### K1 实施记录

执行者：Claude（sonnet 子 agent）　分支：`claude/subject-k1-prompt`（基于 main `f56e2c74`）

做了什么：

- `cloudflare/compat/_lib/study-prompts.js`：把四门学科的做题要点移到 `SOLVE_SUBJECT_NOTES`（原文不动），原 `general` 段移到 `GENERAL_ONLY_SOLVE_NOTE`（原文不动）；`SOLVE_NOTES` 由前者展开，`SOLVE_NOTES.general` = 「学生没有选学科，按题目所属学科取下面对应的要点。」+ 数学 + 化学 + 物理 + 生物 + 原 general 段，各段之间用换行连接。`solvePromptFor` 不变。
- `shared/appNote.ts`：新增 `export const HISTORY_SUBJECT_INSTRUCTION: string`。原文：「在标题行之前另起一行，严格按“科目：内容”格式输出学生这道题或这个话题所属的学科，只能从“数学 / 化学 / 物理 / 生物 / 其他”里选一个（例如：科目：物理）。只看题目或话题本身，闲聊或看不出学科时写“其他”，科目行不要添加其他内容。」`HISTORY_TITLE_INSTRUCTION`、旧指令补包表 `LEGACY_APP_INSTRUCTIONS` 都没动。
- 新文件 `shared/generatedSubject.ts`（与 `shared/historyTitle.ts` 同目录同风格）：`export type GeneratedSubject = "math" | "chemistry" | "physics" | "biology" | "general"`；`export function parseGeneratedSubject(value: unknown): { subject: GeneratedSubject | null; text: string }`。只认最后一个非空行，或最后一个非空行是「标题：」行时紧挨它之前的非空行（中间隔空行也算）；全角 / 半角冒号、行首行尾空格、`**` 加粗、值末尾句号都接受；值必须正好是 数学 / 化学 / 物理 / 生物 / 其他 之一，否则返回 `subject: null` 且 `text` 与输入完全相同。认出时 `text` 是去掉科目行后的正文（科目行在最后一行时再去掉结尾空白；后面接标题行时标题行原样保留，可直接交给 `parseGeneratedHistoryTitle`）。
- 没有任何请求使用这两样东西，没有改客户端；线上行为变化只有 `general` 的做题提示词（已用 md5 逐一核对：5 科 × 4 模式共 20 份提示词里，只有 `general` + `solve` 变了）。

测试：

- 新增 `test/generated-subject.test.ts`（7 项）：五科目、全角 / 半角冒号与空格与加粗、在标题行之前（含隔空行，并与 `parseGeneratedHistoryTitle` 串联）、在最后一行（含 `\r\n`）、没有科目行、值不在五个之内、出现在正文中间 / 开头 / 行内（不认）、只有科目行。
- 新增 `test/subject-auto-prompt.test.ts`（4 项）：`general` 做题提示词按顺序含说明 + 四段原文 + 原 general 段；四门学科的做题提示词只含自己的要点；`general` 的 chat / explain / batch_check 不含合并要点；`HISTORY_SUBJECT_INSTRUCTION` 内容、`HISTORY_TITLE_INSTRUCTION` 原文未变、不在 `LEGACY_APP_INSTRUCTIONS`、没有被首轮附注和综合对话使用。
- 命令：`node --experimental-strip-types --test test/conversation-prompts.test.js test/app-note.test.ts test/study-turn.test.ts test/diagram-prompt.test.ts test/generated-subject.test.ts test/subject-auto-prompt.test.ts`，加 `rg` 找到的引用 `SOLVE_NOTES` / `HISTORY_TITLE_INSTRUCTION` / `appNote` / `parseGeneratedHistoryTitle` / `getStudySystemPrompt` 的其余测试（`annotation-math`、`ask-claude`、`explain-context-overflow-recovery`、`explain-format-recovery`、`history-context`、`history`、`learning-eval-root`、`node-evaluation-title`、`on-demand-diagrams-api`、`polish-2026-10-25`、`question-discovery`、`quoted-reply*`、`teacher-explain-skill`、`teaching-reply-equivalence`），再加 `i18n-cjk-ratchet`、`compat-adapters`：共 342 项，340 通过，2 项失败，均为已知基线 `test/ask-claude.test.js`（pending Pro 的 solve / explain gate；免费用户 POST mode=explain），单独跑该文件同样 46/48，没有变多。
- `npm run typecheck:app`、`npm run typecheck:cloudflare`、`git diff --check` 通过。没跑 `npm run verify`、全部 `test/*`、全套 typecheck、构建、浏览器。

与清单的差异：

- 解析函数放在新文件 `shared/generatedSubject.ts`，不在 `shared/appNote.ts`；`appNote.ts` 只放常量。K2 从 `shared/generatedSubject.ts` 引入函数。科目表用未加引号的对象键，避免新文件里出现写死的中文字符串（CJK 棘轮要求新文件为 0，已跑 `test/i18n-cjk-ratchet.test.ts` 通过）。
- 没有改旧断言。`SOLVE_NOTES.general` 里保留的「不限于数理化生」原文按清单不改，所以合并后的提示词里这一句仍在最后一段。

给 K2 的提示：`parseGeneratedSubject` 不处理 `<node-evaluation>` 之类内部标记（标题解析里有这层保护）；如果科目行后面还可能跟内部标记，K2 要先按现有流程去掉标记再解析。

### K2 实施记录

执行者：Claude（sonnet 子 agent）　分支：`claude/subject-k2-detect`（基于 main `f22663ff`）

做了什么：

- `src/solve/firstTurnPrompt.ts`：`solveFirstTurnNote` 增加显式参数 `askSubject`（默认 false）；为 true 且不是重做时，在 `HISTORY_TITLE_INSTRUCTION` 之前加 `HISTORY_SUBJECT_INSTRUCTION`。新增 `firstTurnAsksSubject(messages)`：只看发出去的消息——恰好一条用户消息、且其文字里含科目指令——所以重试、断线恢复（恢复快照里没有 `requestOptions` 标记）得到同样结论。
- `src/solve/useSolveSession.ts`：第一轮 `askSubject = turnSubject === "general" && !redo`；`requestAssistantReply` 里 `detectSubject = turnSubject === "general" && firstTurnAsksSubject(base)`，只在这时给 `replyContext` 加 `detectSubject: true`。
- `shared/teachingReply.ts`：`TeachingReplyOptions` 增加 `detectSubject?: true`，`TeachingReplyResult` 增加 `subject`（未开启时恒为 null）。开启时流式与最终投影都隐藏科目行。
- `shared/studyAnswerText.ts`：`createStudyAnswerText` / `visibleStudyAnswer` 增加 `hideSubject` 选项（默认关，其他调用方行为不变，含服务端 `collectStudyStream`）。

解析顺序（`finish`）：科目行 -> 标题行 -> 题目原文转录 -> 节点标记（`parseSolveReply`）。`parseGeneratedSubject` 不认节点标记，所以保护方式与标题一致：只有「原文」和「去掉节点标记后的文字」认出同一个科目才算数；标记没收尾时它后面的「科目：」行不会产生科目。有效的节点标记原样留给 `parseSolveReply`。

流式隐藏：`hideSubject` 开启时，行首的「科目：」要等到整行出现才判断——值是五个科目之一就整行丢弃（含 `**科目：物理**`），不是就当普通正文显示；行首只有「科」「科目」「**科目」前缀时先缓冲。因此正文中间一行恰好是「科目：数学」时，在这类会话里也会被隐藏（与标题行同一做法）。

写回条件：同时满足 ① 这一轮带了科目指令（`detectSubject`：只有一条用户消息且含指令，与现有 `reply.title` 的第一轮条件一致）；② `turnSubject === "general"`；③ `reply.subject` 是 math / chemistry / physics / biology 之一。满足时 `turnSubject`（之后的历史写入、重试上下文都用它）、`activeSubjectRef`、`activeSubject` 改成它，随后 `save(nextConversation)` 以新学科持久化。`general` / null：不改。不新增存储字段。后续轮次自然以新学科发出，不再带指令。

测试：

- 新增 `test/subject-detect-client.test.ts`（10 项）：指令只在 general 新会话出现且在标题指令之前（redo、askSubject=false 不出现）；`firstTurnAsksSubject`；解析顺序与五个科目、半角冒号；节点标记（有效保留、未收尾不产生科目）；旧回复 / 其他学科 / 不在五个之内 / 正文中间不认；逐字符与多种分块的流式不闪现；只有科目行和标题行时无可见回答；用真实 `useSolveSession` 跑：general 第一轮回复数学后 `activeSubject` 变 math、历史写入 `subjectKey` 为 math、正文无科目行、后续轮发 math 且不再带指令、后续轮的科目行 / 标题不改变会话；回复「其他」/ 无科目行 / 未知科目保持 general；选了化学的会话不带指令、不改学科、旧式回复原样。
- 命令：`node --experimental-strip-types --test test/subject-detect-client.test.ts test/generated-subject.test.ts test/subject-auto-prompt.test.ts test/teaching-reply-equivalence.test.ts test/node-evaluation-title.test.ts test/app-note.test.ts test/solve-page-render.test.js test/i18n-cjk-ratchet.test.ts`，加 `rg` 找到的引用 `solveFirstTurnNote` / `teachingReply` / `hasVisibleAnswer` / `activeSubject` / `firstTurnPrompt` / `studyAnswerText` / `visibleStudyAnswer` 的测试（`combined-recovery-unmount`、`evaluation-marker`、`explain-first-stream`、`feature-runtime-ownership`、`learning-eval-root`、`node-evaluation-hooks`、`node-evaluation-text`、`on-demand-diagrams-history`、`solve-batch-lifecycle`、`study-api-reply`、`study-durable-reply-client`、`study-image-stream`、`study-turn-matrix`、`teacher-durable-stream`、`teaching-reply-boundary`、`teaching-reply-chat-equivalence`、`teaching-reply-isolation`、`teammate-diagrams`）和 `solve-practice-forbid`：共 557 项，556 通过，1 项失败，为已知基线 `study-api-reply`（离线记忆），没有变多。
- `npm run typecheck:app`、`git diff --check` 通过。没跑 `npm run verify`、全部 `test/*`、全套 typecheck、构建、浏览器。
- 没有改旧断言。一次 CJK 棘轮失败（`studyAnswerText.ts` 多了两个写死的中文字符串）已改成正则，基线未动。

与清单的差异：

- 清单写「`requestSession.subject` 和 `activeSubject` 改成它」：`SolveHistorySession` 没有 `subject` 字段，历史学科来自写入时传的 `subjectKey`（即 `turnSubject`），所以改的是 `turnSubject`、`activeSubjectRef`、`activeSubject`，效果等价，也符合「不新增存储字段」。
- 清单写「调用方显式传 `askSubject`」，另外多了 `firstTurnAsksSubject`：是否解析 / 隐藏科目行不用内存标记，而从已发出的第一条消息判断，这样重试和刷新后恢复的回复同样处理，不会把科目行漏给学生。
- 没有改 `shared/generatedSubject.ts`（不在改动范围）。

风险：

- 只有 K2 没有 K3 时，学生仍可选「其他」；这种会话第一轮会多一行科目指令，回复被解析后写回学科。与 F20 H5b 同改 `useSolveSession.ts`，先合的一方由主 agent 解决冲突（本批改动在 `requestAssistantReply` 的 `replyContext`、`reply.title` 附近和 `solveFirstTurnNote` 调用处）。
- 正文中间恰好有一行完整的「科目：数学」会在这类会话里被隐藏（极少见）。
- 科目行与标题行之间隔着正文、或科目行在标题行之后但不是最后一行时不认：行会被流式隐藏，但学科不写回。

### K3a 实施记录

执行者：Claude（sonnet 子 agent）　分支：`claude/subject-k3a-ui`（基于 main `15ffcb82`）

做了什么：

- `src/study/subjects.ts`：`DEFAULT_SOLVE_SUBJECT` 由 `"math"` 改为 `"general"`；新增 `showsSubjectRow(tab)`（顶栏科目行不显示的页面表：原来的十个页面加上 `solve`）。
- `src/App.tsx`：`headerControls` 改用 `showsSubjectRow(tab)`，`solve` 标签不再显示科目行，讲题、历史、报告、错题本、学习卡片照旧；App 自己的 `subject`（筛选）初值由 `DEFAULT_SOLVE_SUBJECT` 改为 `DEFAULT_SUBJECT`（同为 `math`，行为不变）；`useSolveSession` 和 `useBatchCheckController` 的 `subject` 改传 `solveStartSubject`；`useSolveSession` 的 `handleSubjectChange` 改传 `handleSolveSubjectChange`；`useStudyViewModel` 多传 `solveStartSubject`。
- 新文件 `src/app/runtime/useSolveStartSubject.ts`（不在清单的改动范围，但按 AGENTS.md「不继续扩大 App.tsx」放进独立小模块）：`solveStartSubject` 默认是 `DEFAULT_SOLVE_SUBJECT`（`general`）。`useSolveSession` 从错题重做 / 带错题入口继续（`startRedoFromScratch`、`resumeRedoSession`）时会调用 `deps.handleSubjectChange(那道题的学科)`，包装函数记下这个学科，于是第一轮 `turnSubject = deps.subject` 仍是那道题自己的学科；`solve.activeEntryId` 清空（新题、重置）后在渲染期间回到 `general`。包装函数同时照旧调用 App 的 `handleSubjectChange`，所以书架 / 历史的筛选跟随重做，和以前一样。
- `src/app/runtime/useStudyViewModel.ts`：`solveSubject` 的回退值由筛选的 `subject` 改为 `solveStartSubject`。`lastStoppedSession` 本来就没有按学科过滤（`findLastStoppedSolveSession(historySessions)` 看全部学科），不需要改，新测试把它钉住。`subjectSolveHistory` / `subjectExplainHistory` 仍按筛选，只给历史页用。
- `src/app/runtime/routes/solve.ts` 没有改（`solveSubject` 直接来自 view model）。没有改 `useSolveSession.ts`、`SolvePage.tsx`、`HomeComposer.tsx`。没有改任何科目存储值、章节表。

`DEFAULT_SOLVE_SUBJECT` 每处引用：

| 位置 | 处理 |
|---|---|
| `src/study/subjects.ts` 定义 | 改为 `"general"`，注释说明用途 |
| `src/App.tsx` 筛选 `useState(DEFAULT_SOLVE_SUBJECT)` | 改为 `DEFAULT_SUBJECT`（`math`）：这是书架 / 历史 / 报告 / 讲题的筛选初值，不能变成「其他」，行为不变 |
| `src/App.tsx` `defaultSolveSubject: DEFAULT_SOLVE_SUBJECT` | 保持写法，值随常量变成 `general`，即 `activeSubject` 的初值；`useSolveSession` 里 `defaultSubject`（`math`）仍是历史 / 重做缺学科时的兜底，不变 |
| `src/app/runtime/useSolveStartSubject.ts` | 新增，新对话起始学科 |
| `test/solve-batch-lifecycle.test.ts:220` 的正则 | 仍匹配，不用改 |
| `docs/` 里的提及 | 历史记录，不改 |

测试：

- 新增 `test/subject-auto-ui.test.ts`（8 项）：主页不渲染科目行、其他页面照旧（对照原来的隐藏表逐个 tab 检查）；App 里 `headerControls` 经 `showsSubjectRow`、筛选初值、`useSolveSession` / 批量检查传 `solveStartSubject`、讲题仍传筛选；常量；真实 `useSolveSession` 加 `useSolveStartSubject` 按 App 的接法跑：新对话请求 `subject: "general"` 且带科目指令、回复后变 `math` 且筛选不变；从化学错题重做请求仍是 `chemistry` 且不带科目指令、`resetSolve` 后下一次新对话回到 `general`；错题没有学科时回退 `math`；继续物理历史会话请求是 `physics` 且不带指令；`useStudyViewModel` 在四个筛选值下 `lastStoppedSession` 都是最新的那条、`solveSubject` 是 `general`、历史列表仍按筛选、对话进行中显示自己的学科。把 `solveStartSubject` 改成总返回 `general` 做过变异检查，重做两项会失败。
- 改了一处旧断言：`test/solve-batch-lifecycle.test.ts` 里「顶部显示用哪个学科」那条源码正则，由 `: subject;` 改为 `: solveStartSubject;`（主页没有科目行，不再跟着选择器走，是 K-D1 的直接结果）；其余断言不变。
- 命令：`node --experimental-strip-types --test test/subject-auto-ui.test.ts test/subject-detect-client.test.ts test/home-page.test.ts test/app-shell-nav-a11y.test.ts test/solve-route-render.test.ts test/solve-page-render.test.js test/history-route-render.test.ts test/wrong-book-route-render.test.ts test/i18n-cjk-ratchet.test.ts`，加 `rg` 找到的引用 `solveSubject` / `headerControls` / `SubjectRow` / `lastStoppedSession` / `useStudyViewModel` 的 `teacher-byline`、`solve-batch-lifecycle`、`teacher-explain-skill-client`、`polish-2026-10-25`、`teacher-due-review`、`bounce-learning-path`、`question-discovery-ui`，再加 `last-stopped`、`feature-runtime-ownership`：142 项全部通过。另跑了引用 `App.tsx` / `handleSubjectChange` 的 13 个测试文件（`combined-recovery-unmount`、`review-chat-*`、`teaching-reply-*`、`quoted-reply-hooks`、`teacher-tool-client-hooks`、`audit-history-images`、`solve-practice-forbid`、`sm2`、`sidebar-session`、`audit-cards-sync`）：254 项全部通过。
- 没有跑清单里列的已知基线失败文件（`web-search-integration`、`ask-claude`、`free-batch-check-entitlement`、`chatgpt-worker`、`combined-service-database`、`mcp-learning-writes`）：本批没有改服务端，它们不引用本批改动的文件。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、全部 `test/*`、全套 typecheck、构建、浏览器。

与清单的差异：

- 多了新文件 `src/app/runtime/useSolveStartSubject.ts` 和 `showsSubjectRow`（放在 `subjects.ts`），为的是不把新逻辑堆进 `App.tsx`，也让「科目行不显示」「重做用原学科」能不渲染整个 App 就测。
- 「从错题重做仍用原学科」不是自动成立：重做的第一轮取的是 `deps.subject`（原来靠 `handleSubjectChange` 把筛选改成那道题的学科），主页的 `subject` 固定成 `general` 后会被破坏。所以用包装函数记下重做 / 继续入口报上来的学科，没有改 `useSolveSession.ts`。
- 批量检查（主页的「查找错题」）也改传 `solveStartSubject`：主页没有科目行后，它不能再跟着看不见的筛选走。

风险与需要真机看的点：

- 主页的「查找错题」（`useBatchCheckController`）现在用 `general` 的查错提示词（K3b 才会给 `check_homework` 加 `subject` 参数；这条主页批量路径是否也要选学科，K3b 要一并决定）。它存下的错题学科因此是 `general`，以前默认是 `math`。
- 发布时若有在途的批量检查任务（保存的 durable 指针学科是旧的 `math`），`shouldRenderRecoveredJob` 会因学科不同而不显示它；只影响升级那一刻的恢复。
- `applyPageMessages` 新建的会话（书架 / 复习发起的老师对话）用 `deps.subject`，现在是 `general`，不走科目指令（没有 K2 的科目写回）。如果这类会话需要自动学科，要另外处理（K3b 或后续）。
- 顶栏 `.msc-header-controls` 在主页是空容器，手机 / 桌面顶栏高度、留白需要看一眼（1280 / 390 × 日 / 夜）。
- 本批没有改登录、存储、CSP 等。安卓影响：同一份网页代码，下次打包才带上；K3a 必须与 K2（已合 #246）一起发布。

合入 main（F20 H5b，#252）后的补记：

- H5b 删除了 `useBatchCheckController` 和 `useSolveSession` 的 `deps.batch`，主页「查找错题」入口不再是批量检查 controller，而是老师的 `check_homework` 工具。上面「风险」里的第 1、2 条（主页批量检查用 `general` 提示词、在途批量任务恢复）和「与清单的差异」里批量检查改传 `solveStartSubject` 一条随之失效。查错用哪个学科由 K3b 决定。
- `test/subject-auto-ui.test.ts`：去掉 `batch` 夹具和对 `useBatchCheckController` 调用的断言，改成断言 App 里不再有 `useBatchCheckController`；`useSolveSession` 传 `subject: solveStartSubject`、`handleSubjectChange: handleSolveSubjectChange`、讲题仍传筛选等 K3a 行为断言不变，仍是 8 项。

### K3b 实施记录

执行者：Claude（sonnet 子 agent）　分支：`claude/subject-k3b-homework`（基于 `claude/subject-k3a-ui` 的 `ad3ef720`，其中已含 main 的 F20 H5b）

做了什么：

- `cloudflare/api/studentPlan/homeworkTool.ts`：
  - `check_homework` 的参数由「无参数」改为一个可选的 `subject`（`enum`：`math` / `chemistry` / `physics` / `biology` / `general`，不在 `required` 里；`additionalProperties: false` 不变）。工具说明和老师规则 `HOMEWORK_TOOL_RULES` 写清「能从照片看出学科才填，看不出就不填」。
  - 新增 `homeworkSubjectFor(会话学科, 参数)`：会话学科是具体四科之一时用会话学科，忽略参数；会话是 `general`（或不认识的值）时，参数在五个之内才用，不填或不合法用 `general`。提交批量检查任务时 `body.subject` 取这个结果，批量检查自己按它选查错提示词。
  - 参数里除 `subject` 以外的字段仍是 `invalid_arguments`；`subject` 的值不合法不报错，当作没填。
  - 确定性任务 id（`homeworkJobId`：用户 + 图片摘要 + 本地日期 + 次数）没动，不含学科：同一组照片同一天只产生一个任务，后来换参数找到的是第一次的任务。
  - 不改扣费：提交、预留、结算、退款仍是批量检查自己的，工具没有碰。
- `cloudflare/api/studentPlan/homeworkJobs.ts`、`teacherTools.ts`：没有改（学科随 `body` 走，会话学科本来就是 `buildHomeworkTools` 的 `subject` 入参）。
- `src/paper-polish.css`：加 `.msc-app > .msc-main-column > .msc-header > .msc-header-controls:empty { display: none; }`。选这里是因为它最后加载、全宽度生效；手机的 `phoneSlim.css` 已有同样的 `:empty` 规则，宽屏没有。`AppShell` 里 `{headerControls}` 在 `showsSubjectRow` 为 false 时渲染 `false`，容器没有任何子节点，所以匹配 `:empty`。不影响 `home.css` 里「队友 / 小组打开时隐藏容器」那条规则。

测试：

- `test/teacher-homework-tool.test.ts`（35 项，原 33 项加 2 项）：
  - 改了两处旧断言：工具定义的 `properties` 由 `{}` 改为只有 `subject`（并断言 `enum`、不在 `required` 里）；两处原来用 `{ subject: ... }` 当「非法参数」的断言，改用 `{ chapter: ... }` / `{ subject: "math", extra: 1 }`——`subject` 现在是合法参数，其余字段仍被拒。
  - 新增「按会话学科 / 老师参数选学科」：`general` 会话里五个合法值各自生效，不填和 7 种非法值（`history`、`Math`、空串、`null`、数字、数组、对象）都是 `general`；`physics` 会话里老师填 `math` 仍是 `physics`，`math` 会话填 `general` 仍是 `math`，具体学科不填或乱填也不变；`homeworkSubjectFor` 直接测。
  - 新增「任务 id 不依赖学科」：三个会话学科 / 参数各不同的调用，同一组照片只提交一次。
- `test/subject-auto-ui.test.ts`（9 项，原 8 项加 1 项）：空顶栏控件容器 `:empty` 规则存在，`AppShell` 里容器只含 `headerControls` 槽位。
- 命令：`node --experimental-strip-types --test test/teacher-homework-tool.test.ts test/homework-check-ui.test.ts test/subject-auto-ui.test.ts test/home-page.test.ts test/app-shell-nav-a11y.test.ts test/design-tokens.test.ts test/i18n-cjk-ratchet.test.ts test/router-host.test.js test/subject-detect-client.test.ts test/solve-batch-lifecycle.test.ts`：139 项全部通过。`rg` 找到的引用 `CHECK_HOMEWORK_TOOL` / `homeworkJobId` / `msc-header-controls` 的测试只有 `teacher-homework-tool`、`home-page`、`subject-auto-ui`，都在内。
- `npm run typecheck:cloudflare`、`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、全部 `test/*`、全套 typecheck、构建、浏览器、模型调用。

与清单的差异：

- 清单写「`homeworkJobs.ts`（提交时的学科）」可能要改：实际不用，学科在工具层决定后放进 `body.subject`，`homeworkJobs.ts` 原样转交给批量检查的提交处理器。
- 清单规则 2 写「合法才用」：这里把非法值当作没填（不报 `invalid_arguments`），这样老师多填一个无效学科也不会白白丢掉一次查错，也不用多扣一次调用预算。
- 空容器规则放在 `paper-polish.css`，没有放 `home.css`：它不只对主页有意义，所有没有顶栏控件的页面都一样。

风险与需要真机看的点：

- 老师在 `general` 会话里自己填的学科可能判断错（例如把物理作业填成数学）；错的后果是用了另一科的查错提示词，结果页仍是整份清单，学生可以再问。会话已有具体学科时不会受影响。
- 查错用的学科不会写回会话学科（K2 的写回只看第一轮的科目行）。
- 宽屏主页顶栏现在空容器被隐藏，顶栏里只剩标题行；1280 / 390 × 日 / 夜需要真机看一眼，尤其是 `data-owns-heading` 的页面顶栏有没有多出空白或被整个收起。
- 本批没有改登录、存储、CSP 等。安卓影响：同一份网页代码，下次打包才带上；服务端部分随 Worker 发布。K3a、K3b 要一起发布。
