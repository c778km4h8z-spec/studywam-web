# 记忆页改版：分区分块 + 两个开关（参考 Claude 的 Memory 设置）

> 2026-10-18 用户提出，附三张 Claude「Memory」设置截图：上面两个开关，下面按分区排列的记忆块。
> 每一行是「标题 / 摘要 / 更新日期」，点开后是里面的条目。
> 分两批、两个 PR，顺序执行。第 2 批在第 1 批的分支上继续，PR 里写「先合第 1 批」。无数据库迁移。

## 1. 用户决定（2026-10-18）

- **分区**：上面最大的一块是**老师的记忆**，也就是现有的学习记忆，分「你」和「学科」两区。下面加**队友**区，每位队友一行。
- **书本不单独存记忆**。在书本里学习时直接用老师的记忆：按这本书的学科挑相关的记忆来读，也可以写入新的记忆。
  - 如果书本里能和队友一起学，队友用自己的记忆。
  - 队友的记忆和老师的记忆分开存。
- **两个开关**都做：「参考记忆」和「从对话中记下新内容」。

## 2. 调查结论（主 agent，2026-10-18）

- 老师的记忆存在 `learning_memories` 表里，类型和规则见 `shared/learningMemory.ts`。
  - 每条最多 200 字，有类别（`preference / goal / background / misconception / other`）和学科（`math / physics / chemistry / biology / general` 或 `null`）。
  - `evidence[].companionId` 表示「只属于某个 AI 角色」的相处记忆。老师和同学都可能有这种记忆，过滤规则是 `memoryVisibleToCompanion`。
- 队友自己的印象存在名单的 `member.state.memory` 里（`shared/mateState.ts`）。每位最多 12 条字符串，跟着名单同步。现在由 `src/memory/CompanionMemories.tsx` 列在记忆页下面。
- **书本学习已经符合用户的设想，不用改**。书本回合和做题、讲题、聊天走同一个 `cloudflare/api/ai/study-answer.js`：
  - 按 `subject` 注入老师的记忆，并带上记忆工具，包括记下、修改、删除和 `memory_search`；
  - `notebookContext` 只是额外加上书本内容。
- **书本里目前不能和队友一起学**：`src/notebookStudy/` 里没有任何队友相关代码。所以「队友在书本里用自己的记忆」现在不适用，这次不做。
- 2026-10-17 的决定（`docs/MEMORY_TEACHER_PLAN.md`）：队友可以用只读的 `memory_search` 搜老师的记忆，自己的印象另外存在名单 state 里。这次保持不变，和「分开存」不冲突。
- 账号级设置有先例可循：学段存在 `user_metadata.learning_stage`。
  - 浏览器写法见 `src/account/LearningStageSettings.tsx`：先 `supabase.auth.updateUser({ data })`，再 `refreshSession()`，因为服务端读的是 JWT 里的 `user_metadata`。
  - 服务端读法见 `cloudflare/api/ai/study-answer.js:286` 的 `user.user_metadata?.learning_stage`。
  - 两个开关照这个方式做，**不迁移**。

## 3. 第 1 批：记忆页改成分区分块（纯前端）

### 3.1 新建 `src/memory/memoryBlocks.ts`（纯函数）

- `groupTeacherMemories(memories: LearningMemory[]): { you: MemoryBlock[]; subjects: MemoryBlock[] }`
- `MemoryBlock = { key: string; memories: LearningMemory[]; updatedAt: string }`。块内按 `updatedAt` 倒序，块的 `updatedAt` 取块内最新一条。
- 分块规则：每条记忆**只进一个块**。
  - `subject` 是 `math / physics / chemistry / biology` 的，不管类别，都进「学科」区对应学科的块，key 就是学科名。
  - `subject` 是 `null` 或 `general` 的，按类别进「你」区：
    - `preference` 进「偏好」块（key `preference`）；
    - `goal` 和 `background` 进「背景与目标」块（key `profile`）；
    - `misconception` 和 `other` 进「其他」块（key `other`）。
- 空块不返回。「你」区固定按 偏好 → 背景与目标 → 其他 排序，「学科」区固定按 数学 → 物理 → 化学 → 生物 排序。
- 带 `companionId` 的记忆：
  - `companionId === "teacher"` 照常分进老师的块；
  - `companionId` 是队友 id 的，**不进老师区**，用 `teammateScopedMemories(memories, teammateId)` 取出来，放进对应队友的块（见 3.3）。

### 3.2 `src/memory/MemoryPage.tsx` 版面

- 从上到下：标题 → 一句说明 → **开关的位置**（第 1 批先留空：接受一个可选的 `settings?: ReactNode` 属性放在说明下面，第 2 批再填）→「老师的记忆」大标题，带用量 → 「你」区 → 「学科」区 → 「队友」区 → 底部添加栏 → 全部清除。
- **每一块是一行**：左边块名，中间摘要，右边「更新于 …」。
  - 摘要是块内前几条内容用「；」连起来，单行显示，超出部分用 CSS 省略号截断，不调模型。
  - 日期用 `Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric" })`，不写死 `"zh-CN"`。
- 点一行（`button`，`aria-expanded`）**就地展开**，下面列出这一块的条目。条目沿用现有的 `MemoryRow`：编辑、删除、原话、来源链接、相处范围都不变。
  - 同一时间只展开一块；再点一下收起。
  - 键盘可以操作，焦点环可见。
- 添加栏移到列表下面（参照截图底部的输入框），行为不变：添加的记忆 `subject: null`，按现有默认类别进对应的块。
- loading / disabled / error / 免费 / 降级 / 已满这几种状态和提示保持现状，只调整位置。
- 删除最后一条导致这一块消失时，焦点落回分区标题，沿用现有的 `keepFocus` 思路。

### 3.3 队友区（改 `src/memory/CompanionMemories.tsx`）

- 每位队友一行，样式和老师的块一样：名字 / 摘要 / 右侧空着。名单 state 没有逐条时间，不显示日期。
- 一位队友的块里有两类条目：
  1. 名单 `state.memory` 里的字符串，删除沿用 `forgetRosterMemory`；
  2. 只属于这位队友的学习记忆（3.1 的 `teammateScopedMemories`），用 `MemoryRow` 显示，可编辑和删除。
- 两类都没有的队友不显示。所有队友都没有记忆时显示现有的 `companionsEmpty`。
- `CompanionMemories` 需要拿到第 2 类数据和操作函数：由 `MemoryPage` 通过 props 传进去，或者把渲染挪进 `MemoryPage`，实施者选改动更小的做法，并写进实施记录。

### 3.4 文案（`src/copy/memory.ts`，中英两份）

新增键（已有的键不改名）：

| 键 | 中文 | English |
| --- | --- | --- |
| teacherTitle | 老师的记忆 | Teacher's memory |
| teacherIntro | 做题、聊天、讲题和书本学习的老师共用这些记忆，按学科挑相关的来参考。 | Shared by your teacher across solving, chat, explanations and notebooks; the relevant ones are picked by subject. |
| youTitle | 你 | You |
| subjectsTitle | 学科 | Subjects |
| teammatesTitle | 队友 | Teammates |
| blockPreference / blockProfile / blockOther | 偏好 / 背景与目标 / 其他 | Preferences / Background & goals / Other |
| blockUpdated | (date) => `更新于 ${date}` | (date) => `Updated ${date}` |
| expandBlock | (name) => `展开「${name}」` | (name) => `Show ${name}` |
| collapseBlock | (name) => `收起「${name}」` | (name) => `Hide ${name}` |

学科名沿用现有的 `copy.subjects`。`companionsIntro` 改成只讲队友：「每位队友自己记下的，只在和他们一起学时使用，和老师的记忆分开。」/ "What each teammate noted on their own, used only when you study with them, kept apart from your teacher's memory."

### 3.5 样式（`src/memory/memory.css`）

- 行用横线分隔，用 `var(--rule)`，参照截图。三栏在 1280px 下是 `名字 | 摘要 | 日期`；390px 下名字和日期在一行，摘要换到下一行。
- 遵守 `test/design-tokens.test.ts`：只用已定义的 token，不写 box-shadow，圆角只用 `--radius*`，字号 ≥ 12px。

### 3.6 第 1 批测试范围

- 新增 `test/memory-blocks.test.ts`，覆盖：
  - 每条只进一个块；学科优先于类别；`general` 和 `null` 进「你」区；
  - 空块不出现；两个区的固定顺序；块内倒序和块的更新时间；
  - 队友范围的记忆不进老师区。
- 更新 `test/memory-page.test.ts`：现有断言大多针对一张平铺列表。保留这些行为的覆盖（用量、添加、清除确认、上限、免费 / 降级、未开放 / 失败、加入和更新时间、相处范围与原话），改为先展开对应的块再断言。新增一项：点块名展开、再点收起，`aria-expanded` 跟着正确切换。
- 跑：`node --experimental-strip-types --test test/memory-blocks.test.ts test/memory-page.test.ts test/companion-memory.test.ts test/design-tokens.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，再跑 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。

## 4. 第 2 批：两个开关（账号级，不迁移）

### 4.1 新建 `shared/memorySettings.ts`

- `MemorySettings = { reference: boolean; generate: boolean }`，默认 `{ reference: true, generate: true }`，和现在的行为一致。
- 存在 `user_metadata.memory_settings` 里，值是 `{ reference: boolean, generate: boolean }`。
- `parseMemorySettings(metadata: unknown): MemorySettings`：缺字段或类型不对时用默认值。
- `effectiveMemorySettings(s)`：`reference === false` 时 `generate` 也当作 `false`。不参考旧记忆就不往里写，避免重复写入。

### 4.2 服务端：`cloudflare/api/ai/study-answer.js`（只在现有记忆分支上加判断）

- 从 `user.user_metadata` 解析设置。
- `reference` 关闭时，这一轮不调用 `loadPromptMemories`，相当于 `promptMemories = null`：不注入老师的记忆，没有任何记忆工具，包括队友的只读搜索。
  - 预取分支同样要遵守：设置关闭时丢掉预取结果，不能带上记忆。
- `generate` 关闭、`reference` 开启时：
  - 老师回合的工具换成只读的 `searchTools`，记忆正文用不带写入规则的版本（参照现有队友只读分支的 `searchText ?? contextText`），也不追加 `toolRules`；
  - 学生在记忆页手动添加、修改、删除不受影响。
- 队友回合：
  - `reference` 关闭时，`turn.teammate.state` 里的 `memory` 不进提示词（只去掉 `memory`，`level`、`learner`、`focus` 保留）；
  - `generate` 关闭时，提示词里不要求输出新的 remember 项。具体看 `cloudflare/api/teammates/prompt.ts` 的 `teammatePrompt`，加一个选项。

### 4.3 队友印象的写入

- `shared/teammateRoster.ts:168` 附近按发言者应用 `applyMateState` 的函数加一个选项 `{ remember?: boolean }`。为 `false` 时忽略 `update.remember`，其他字段照常更新。
- 浏览器端和服务器回合合并处的调用方都按 `effectiveMemorySettings(...).generate` 传值：
  - 浏览器端从会话用户的 `user_metadata` 读；
  - 服务器从回合主人的 `user_metadata` 读，读不到时用默认值。
- 用 `grep -rn "<该函数名>" src shared cloudflare` 找到所有调用方，并全部列进实施记录。

### 4.4 界面

- 新建 `src/memory/MemorySettingsToggles.tsx`，放进第 1 批留的 `settings` 位置。两行，每行「标题 + 一句说明 + 开关」。
  - 开关用原生 `<input type="checkbox" role="switch">` 加样式，带 `aria-describedby`。
- 保存时先 `supabase.auth.updateUser({ data: { memory_settings } })`，再 `refreshSession()`，写法照 `LearningStageSettings`。
  - 保存中开关不可点；失败时恢复原值，并显示错误。
- 「参考记忆」关闭时，「从对话中记下」显示为关闭且不可点，说明里写原因。
- 文案（`src/copy/memory.ts`）：

| 键 | 中文 | English |
| --- | --- | --- |
| settingReference | 参考记忆 | Use memory |
| settingReferenceHint | 老师和队友回答时参考记下的内容，需要时搜索更早的记忆。 | Your teacher and teammates use what they've noted, and search older memories when needed. |
| settingGenerate | 从对话中记下新内容 | Remember from conversations |
| settingGenerateHint | 学习时把值得长期记住的偏好、目标和易错点记下来。 | Note lasting preferences, goals and common mistakes while you study. |
| settingGenerateNeedsReference | 打开「参考记忆」后才能使用。 | Turn on "Use memory" first. |
| settingSaveFailed | 保存失败，请稍后重试 | Couldn't save. Try again later. |

### 4.5 第 2 批测试范围

- 新增 `test/memory-settings.test.ts`，覆盖：解析的默认值和非法值；`effectiveMemorySettings`；开关组件的保存、失败回滚、依赖禁用（照 `memory-page.test.ts` 用 vite ssrLoadModule + support-dom）。
- 服务端：在 `test/memory-teacher.test.ts` 里补用例，或新建 `test/memory-settings-server.test.ts`。覆盖：reference 关闭时没有注入也没有工具；generate 关闭时老师只有只读搜索、没有写入规则；队友 state 去掉 memory；预取不绕过设置。参照该文件现有的桩写法。
- 名单：在 `test/teammate-roster.test.ts` 补一项，`remember: false` 时不追加记忆。
- 跑：`node --experimental-strip-types --test test/memory-settings.test.ts test/memory-teacher.test.ts test/teammate-roster.test.ts test/memory-page.test.ts test/study-turn-matrix.test.ts test/compat-adapters.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，如果新建了服务端测试文件也一起跑。再跑 `npm run typecheck:app`、`npm run typecheck:tests`、`npm run typecheck:cloudflare`、`git diff --check`。

## 5. 两批共同的约束

- 不跑 `npm run verify`、全部测试、`npm run typecheck`（四套合跑）、构建、浏览器和截图，也不跑 `npm run i18n:baseline`。
- 新代码一律用 TS/TSX。界面文案只放在 copy 模块里。`src/App.tsx` 不改。
- 需要真机看的点：1280 / 390 宽度 × 日 / 夜下的记忆页；展开和收起；开关的焦点与读屏；关掉开关后在做题、书本、队友页里确认 AI 不再参考或不再记下。

## 6. 实施记录

### 第 1 批

做了什么：
- 新增 `src/memory/memoryBlocks.ts`：`groupTeacherMemories`、`teammateScopedMemories`、`scopedTeammateIds`（均为纯函数）。
- `MemoryPage.tsx` 改成分区分块：标题 → 说明 → `settings` 位置（第 2 批填）→「老师的记忆」（「你」区、「学科」区）→「队友」区 → 添加栏 → 全部清除。每块是一个 `button`（`aria-expanded`、`aria-controls`），就地展开，同一时间只展开一块；块日期用 `Intl.DateTimeFormat(intlLocale(), ...)`。`MemoryRow` 未改行为，仅加 `export`。删除后焦点落回所在分区标题（`memory-teacher-title` / `memory-you-title` / `memory-subjects-title` / `memory-teammates-title`），分区标题 `tabIndex={-1}`。
- `memory.css` 加块行样式（1280 三栏，760 以下摘要换行）；`src/copy/memory.ts` 按 §3.4 加键，另加 `blockSummary`（摘要连接符，避免在代码里写死「；」），`companionsIntro` 按计划改写。`companionsTitle` 已无人使用，随之删除。

§3.3 的选择：把队友区的渲染挪进 `MemoryPage`（改动更小，因为队友范围的学习记忆要用 `MemoryRow` 和同一组操作函数）。`CompanionMemories.tsx` 改为只负责读名单的 hook `useTeammateNotes()`（返回队友及其印象、`forget`），`MemoryRouteView` 把结果以 `teammates` / `onForgetNote` 传给 `MemoryPage`。`MemoryPage` 不再有 `companions` 属性。

测试：新增 `test/memory-blocks.test.ts` 4 项；`test/memory-page.test.ts` 由 8 项变为 12 项（改写 5 项为先展开再断言，新增展开收起 `aria-expanded`、删除后焦点、队友区、`settings` 位置共 4 项）。六个测试文件合计 41 项全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify、i18n 基线未动。

与计划的差异和假设：
- 老师区判定：没有相处范围、范围含 `teacher`、或范围里没有任何队友 id 的，都算老师的记忆。范围同时含老师和队友的，只进老师区（标签里仍显示两个相处对象）。只属于队友的，进每位相关队友的块（同一条属于两位队友时两块各出现一次，删除是同一条）。
- 名单里已不存在、但仍有范围记忆的队友 id，也会显示一块，名字用 `companionName`，没有则「AI 队友」。
- 用量与「最近更新」仍按全部记忆（含队友范围）统计，因为上限是按总数算的；放在页头，未挪到「老师的记忆」标题旁。
- 块展开时摘要隐藏（`visibility: hidden`），避免和下面的条目重复。
- 条目里的日期（加入于 / 更新于）沿用原来的 `YYYY-MM-DD`，只有块行的日期用 `Intl`。
- 队友区在 `teammates` 属性未传且无范围记忆时不显示（旧页面行为是只有路由页才出现）。

### 第 2 批

做了什么：
- 新增 `shared/memorySettings.ts`：`MemorySettings`、`parseMemorySettings(metadata)`（参数是整个 `user_metadata`，读 `memory_settings`；缺字段、类型不对按默认值）、`effectiveMemorySettings`、`memorySettingsFromMetadata`（前两者合一），以及 `withoutTeammateMemory(messages)`（见下面「差异」第 1 条）。
- 服务端 `cloudflare/api/ai/study-answer.js`：在 `requireUser` 之后解析设置。
  - `reference` 关闭：不读记忆（`memoryLoad` 直接是 `null`，预取到的记忆丢弃；预取里的套餐检查结果照常采用），因此没有注入、没有任何记忆工具（含队友只读搜索），也不写「最近使用」。
  - `generate` 关闭、`reference` 开启：老师回合的工具换成 `searchTools`，记忆正文用 `searchText ?? contextText`，不追加 `toolRules`；`markUsed` 照常（仍在参考记忆）。
  - 队友回合：`reference` 关闭时去掉请求里的 `ownState.memory` 和 `teacherMemory`；`generate` 关闭时 `teammatePrompt` 带 `remember: false`。
- `cloudflare/api/teammates/prompt.ts`：`teammatePrompt` 加选项 `remember`（默认 true）。关闭时状态块规则改成「不要写 remember」，同伴的状态字段说明里去掉 `"remember" (array)`，老师的 MEMORY 段换成「只能读、不要记」的版本。
- `shared/teammateRoster.ts`：`applyRosterState(roster, speaker, update, groupId?, { remember? })`，`remember === false` 时丢掉 `update.remember`，其它字段照常更新。
- 界面：`src/memory/MemorySettingsToggles.tsx`（展示组件，`value` + `onSave`）、`src/memory/useMemorySettings.ts`（读 `user.user_metadata`、`updateUser` 后 `refreshSession`，写法同 `LearningStageSettings`）、`MemoryRouteView` 放进 `settings` 位置、`memory.css` 开关样式（沿用 `.my-mode-switch` 的写法）、`src/copy/memory.ts` 中英两份。保存中两个开关都不可点；失败恢复原值并显示 `settingSaveFailed`；`reference` 关闭时「记下新内容」显示为关闭、不可点、说明里追加 `settingGenerateNeedsReference`，并且账号里仍保留 `generate` 的原值（再打开参考后恢复）。

§4.3 `applyRosterState` 的全部调用方（`grep -rn applyRosterState src shared cloudflare`）：
1. `src/teammates/TeammateChat.tsx`：`writeState`（浏览器自己的回合）、私聊 `askPrivately` 的 `onState`、两处 `mergeServerRound`。按 `memorySettingsFromMetadata(user.user_metadata).generate` 经 `remember` 属性传入。
2. `src/teammates/serverRound.ts`：`mergeServerRound`（服务器回合并回名单的唯一写入处）和 `syncServerRounds`（`TeammatesPage` 的 `usePreviews` 调用，同样按会话用户的设置传值）。
3. `src/multiplayer/roomMemory.ts`：`mergeRoomMemory` / `storeRoomMemory`，由 `useRoom(roomId, ownerId, auth, { remember })` 传入，`RoomView` 的 `remember` 属性来自 `TeammatesPage`。关闭时仍把条目标记为已处理，之后再打开开关也不会补写。
4. `shared/teammateRoundSteps.ts`：`finishTurn`、`finishAsk`。这是服务器回合的工作副本 `job.roster`，不会写回账号的名单（回写只走 `mergeServerRound`），所以没有加选项；是否记下由第 2 条决定。

测试：新增 `test/memory-settings.test.ts` 8 项（解析、生效值、去队友记忆、开关保存 / 失败回滚 / 依赖禁用 / 已存值）、`test/memory-settings-server.test.ts` 5 项（默认不变、参考关闭无注入无工具含预取、预取不绕过、生成关闭只读、队友 state 去 memory）；`test/teammate-roster.test.ts` 补 2 项（`remember: false`、提示词）。指定的测试文件另加 `test/multiplayer-client.test.ts`、`test/mate-state.test.ts`、`test/teammate-round-steps.test.ts`（改到的调用方 / 函数），共 125 项全部通过；`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check` 通过。未跑完整 verify，i18n 基线未动。

与计划的差异和假设：
1. 计划写「去掉 `turn.teammate.state` 里的 `memory`」，但 `turn.teammate` 只是身份（`{version, id}`）。队友的印象其实由浏览器 / 服务器回合放在**最后一条用户消息的 JSON** 里（`ownState`，见 `shared/teammates.ts` 的 `teammateInput`）。所以服务端改为解析用户消息里的这个 JSON，去掉 `ownState.memory`，`level / learner / focus` 保留。顺带也去掉 `teacherMemory`（名单里老师的旧记事，同属「记忆」）。解析失败或没有这些字段的消息原样不动。
2. 服务器回合（队列任务）走的是同一个 `study-answer.js`，用户来自 `roundOwner` 的管理端 `getUserById`，所以读到的是数据库里最新的 `user_metadata`，不依赖 JWT。浏览器端读的是会话用户（保存后 `refreshSession` 才会更新），所以刚改开关的极短时间内两边可能不一致；影响只是多记 / 少记一次。
3. 开关组件做成展示组件（`value` + `onSave`），保存逻辑放在 `useMemorySettings`，这样测试不需要 supabase；计划里写的「组件自己保存」效果相同。
4. 额外加了 `settingsLabel`（区块的 `aria-label`，「记忆设置」/ "Memory settings"），不在 §4.4 的表里。
5. 未登录或没有 supabase 客户端时 `settings` 位置不渲染开关。
6. 学习回合请求字段没有改，`shared/studyTurn.ts` 与 `test/study-turn-matrix.test.ts` 不受影响。

需要真机 / 人眼看的点：1280 / 390 × 日 / 夜下开关的外观与焦点环；读屏读出标题、说明与开关状态；在设置页关掉「参考记忆」后到做题、书本、队友页确认 AI 不再提到记忆；只关「记下新内容」后确认不再新增记忆但仍会参考；关掉后到队友页确认队友印象不再增加。
