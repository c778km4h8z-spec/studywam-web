# 工程收尾清单（2026-11-08，Claude 主 agent）

来源：2026-11-08 现状审阅，用户回复「直接开始做，一直做到额度用光为止」。
本清单只含不需要账号、真机、迁移、付费调用或生产开关的工程项。

## 分工表

| 项 | 内容 | 执行者 | 分支 | 状态 |
|---|---|---|---|---|
| T1 | ROADMAP「现在在哪」瘦身，旧条目移到部署日志 | Claude（Haiku 子 agent） | `claude/roadmap-slim-2026-11-08` | 已合并 #342 |
| T2 | 宽屏题目侧栏收起时，对话第一条「题目」也被隐藏 | Claude（Haiku 子 agent） | `claude/opener-visible-when-sidebar-hidden` | 已合并 #343 |
| T3 | 长期「基线上同样失败」的测试 | Claude 主 agent | `claude/test-env-stability` | 见实施记录 |
| T4 | ROADMAP 里早已合进 main 却仍写「本地完成 / 未推送」的状态 | Claude 主 agent（小改） | `claude/roadmap-stale-status` | 已合并 #344 |
| T5 | 拆 `useSolveSession.ts`（1964 行） | — | — | 暂不做，见下方 T5 |

T1 与 T2 改动文件不重叠，可并行。

## T1 ROADMAP 瘦身

问题：`docs/ROADMAP.md` 763 行，§0「现在在哪」约 520 行流水日志（第 13–539 行），顶部还有 3 条「现在在哪补充」，读者很难一眼看清现状。

要改的文件：`docs/ROADMAP.md`、新建 `docs/DEPLOY_LOG.md`。

规则：
1. 新建 `docs/DEPLOY_LOG.md`，标题「# 部署与进展日志（从 ROADMAP §0 移出）」，一句说明：「2026-11-02 及更早的『现在在哪』条目原样移到这里；最新状态看 `ROADMAP.md` §0。」
2. 原样（逐字、不改写、不删减）移动：
   - ROADMAP 顶部三段以 `> 现在在哪补充` 开头的引用块（2026-10-30 的三条）；
   - §0 中从 `2026-11-02 22:46 台北（#288 …` 那一段开始，到 `## 1. 已定规则` 之前的全部内容（含其中的表格）。
   顺序保持不变：先放三段补充，再放 §0 旧条目。
3. ROADMAP §0 保留 2026-11-03 及以后的条目；在 `## 0. 现在在哪` 标题下、第一条条目前插入下面的「当前状态」小节和一行指向日志的链接（内容照抄）：

   ```markdown
   **当前状态（2026-11-08）**

   | 方面 | 状态 |
   |---|---|
   | 产品模式 | `all_free`，无人付费 |
   | 生产 | main 推送即由 Workers Builds 部署到 `studywam-candidate`；最近一次已核对上线：#336（Worker `7fddfea5`） |
   | 已合并、开关关闭 | F22 Notion（待设 `NOTION_TOKEN_KEY`、`NOTION_MCP_ENABLED`、`VITE_NOTION_MCP_ENABLED`） |
   | 等真机后合并 | #261 云端对话向前兼容、#321 群聊排队插话恢复（都涉及存储，需网页 + 安卓） |
   | 待真机验收 | F23 老师对话（安全区、安卓返回键、复习顶栏）、#336 休眠恢复、批改 UI、Notion 真实账号 |
   | 安卓 | 0.8.0-preview / code 10 在独立分支打包验证中 |
   | 工程收尾 | 见 [`ENGINEERING_CLEANUP_2026-11-08_PLAN.md`](ENGINEERING_CLEANUP_2026-11-08_PLAN.md) |

   更早的进展与部署记录（2026-11-02 及以前）见 [`DEPLOY_LOG.md`](DEPLOY_LOG.md)。
   ```
4. 不改 §1 及以后的任何内容。
5. 用 `rg -n "ROADMAP.md#" docs src test scripts` 检查是否有链接指向被移走段落内的锚点（锚点只来自标题，§0 内部条目没有标题，预计没有）；有则改指向 `DEPLOY_LOG.md`。

验收：
- `wc -l docs/ROADMAP.md` 明显变短（约 270 行以内）。
- 字数守恒：移出前后两份文件合起来，被移动的行一字不差。用 `git show HEAD~1:docs/ROADMAP.md` 与新文件做 diff 核对（`diff <(git show origin/main:docs/ROADMAP.md) <(cat docs/ROADMAP.md docs/DEPLOY_LOG.md)` 只应出现新增的状态表、标题行和移动造成的位置差）。
- `git diff --check` 通过。

测试范围：搜 `rg -l "ROADMAP" test` 找读取 ROADMAP 的测试，有就跑；否则只跑 `git diff --check`。

## T2 侧栏收起时显示「题目」

根因：`src/paper-solve.css` 在 `@media (min-width: 1024px)` 里写了
`.paper-solve-page .msc-line-item.is-opener { display: none; }`，
前提是右侧题目侧栏（`.paper-solve-sidebar`）会显示原题。但下面两种情况侧栏被收起，第一条「题目：……」两边都看不到：

1. `src/home/home.css`：`@media (min-width: 1024px) and (max-width: 1599px)` 主页老师收起侧栏。主页老师的气泡模式已由 `src/teacherThread/teacherBubbles.css` 单独显示第一条（#338），**主页「重做」模式**（`isRedo`，不是气泡）仍看不到。
2. `src/desktop-shell.css` ≥1024 的块：`.msc-app[data-workspace-auxiliary="false"] .paper-solve-sidebar { display: none; }`，普通做题页同样看不到。

（768–1023 没问题：`is-opener` 只在 ≥1024 隐藏。）

要改的文件：`src/home/home.css`、`src/desktop-shell.css`、新增测试 `test/opener-visible-when-sidebar-hidden.test.ts`。

规则：在上面两处「隐藏侧栏」的同一个媒体查询块里，紧跟着加一条让第一条重新显示的规则，`display: grid`（`.msc-line-item` 的默认值，见 `src/msc-theme.css` 的 `.msc-line-item`）：

- home.css：`.msc-home-page .msc-home-teacher .paper-solve-page .msc-line-item.is-opener { display: grid; }`
- desktop-shell.css：`.msc-app[data-workspace-auxiliary="false"] .paper-solve-page .msc-line-item.is-opener { display: grid; }`

选择器权重必须高于 `.paper-solve-page .msc-line-item.is-opener`（两条都更高），并且**不得**覆盖 `teacherBubbles.css` 里气泡模式的 `display: block`：气泡规则的权重是 `.msc-conversation-column.is-teacher-bubbles .msc-working-line.is-bubbles .msc-line-item.is-opener`（6 个类），新规则只有 4–5 个类，不会盖过它。第一条里的序号与节点圈仍由 `paper-solve.css` 第 57 行隐藏，不动。加一行英文注释说明原因（侧栏收起时原题只能在对话里看）。

测试 `test/opener-visible-when-sidebar-hidden.test.ts`（源码断言，照 `test/teacher-chat-space-layout.test.ts` 读 CSS 文件的写法）：
- home.css 的 1024–1599 块里同时有隐藏侧栏和 `.is-opener { display: grid; }`；
- desktop-shell.css 里 `data-workspace-auxiliary="false"` 同时隐藏侧栏和显示 `.is-opener`；
- paper-solve.css 仍在 ≥1024 隐藏 `.is-opener`（侧栏显示时不重复）。

测试范围：`node --experimental-strip-types --test test/opener-visible-when-sidebar-hidden.test.ts test/teacher-chat-space-layout.test.ts test/desktop-layout.test.ts test/design-tokens.test.ts test/paper-solve-navigation.test.ts`，以及 `rg -l "home.css|desktop-shell.css|paper-solve.css" test` 找到的其余测试；`git diff --check`。

安卓影响：只改样式，不碰登录、存储、CSP、service worker；随下一次打包带上。≥1024 宽度在安卓手机上基本不会出现（平板横屏会）。

需要真机 / 浏览器看的点：1280 宽主页「重做」、关掉辅助栏的做题页，第一条题目出现且不与侧栏重复。

## T3 长期失败的测试

调查记录（主 agent）：

- 2026-11-08 装依赖后单跑文档里记过「基线同样失败」的 `router-navigation`、`route-guard-confirmed`、`free-batch-check-entitlement`、`ask-claude`、`web-search-integration`、`design-tokens`：**全部通过**。以前的失败来自当时的环境（缺依赖或环境变量），或已被后来的提交修好。
- 全量单元测试结果见下方「实施记录」。

## T5 拆 `useSolveSession.ts`：暂不做（主 agent 判断）

- 现状：整个 hook 是一个约 1760 行的闭包，`requestAssistantReply` 一个函数约 430 行，`runTurn` 约 230 行，几十个 ref 在函数之间共享。
- 约 30 份测试直接读这个文件的源码文本做断言（`rg -l "solve/useSolveSession.ts" test`）。拆分时要逐份改检查位置，改动量大，也容易在不知不觉中削弱断言（AGENTS.md 禁止删断言绕过失败）。
- 对用户没有直接可见的收益，风险却集中在做题主流程（发送、停止、恢复、计费回退）上。
- 结论：现在不拆。以后要在这个文件里加较大的新功能时，先把那块新逻辑写成独立 hook 或纯函数模块，再从这里调用，不继续往里堆；真要拆时，先单独出一份计划，列清共享 ref 的归属和受影响的源码断言测试。

## 实施记录

### T1 实施记录（2026-11-08，Haiku 子 agent 实现，主 agent 审核）

- 分支 `claude/roadmap-slim-2026-11-08`，子 agent 提交 `d5c6db1`：`docs/ROADMAP.md` 763 → 278 行，新建 `docs/DEPLOY_LOG.md` 506 行。
- 主 agent 复核：`diff <(main 版 ROADMAP | sort) <(新 ROADMAP + DEPLOY_LOG | sort)` 中 `<` 行为 0，即原有行一行未丢；新增的只有状态表、标题、说明、链接与空行。`rg "ROADMAP.md#"` 无引用锚点。`git merge-tree` 与 main 无冲突。
- 主 agent 小改：§1 前补回分隔线 `---`（原分隔线随旧条目移进日志）；把本清单一并加入，让状态表里的链接有效。
- 测试：没有读取 ROADMAP 的测试；`git diff --check` 通过。

### T2 实施记录（2026-11-08，Haiku 子 agent 实现，主 agent 审核）

- 分支 `claude/opener-visible-when-sidebar-hidden`，子 agent 提交 `1a2bbb3`：`src/home/home.css`、`src/desktop-shell.css` 各加一条 `.msc-line-item.is-opener { display: grid; }` 和注释；新增 `test/opener-visible-when-sidebar-hidden.test.ts` 3 项源码断言。
- 调查补充：主页老师的气泡模式在 #338 已由 `teacherBubbles.css` 单独显示第一条，ROADMAP 记的「主页第一条看不到」那部分其实已经修好；本批补的是还剩的两处：主页「重做」模式在 1024–1599 下，以及 `data-workspace-auxiliary="false"` 的做题页。
- 主 agent 复核：新规则 5 个类，气泡规则 6 个类，气泡里的 `display: block` 不会被盖掉；序号与节点圈仍由 `paper-solve.css` 隐藏。复跑 7 个相关文件 82/82 通过（子 agent 另跑 `rg` 找到的相关文件 75/75、`typecheck:tests` 通过）。
- 未做浏览器 / 真机：需要看 1280 宽主页「重做」和关掉辅助栏的做题页，第一条题目出现，且不和侧栏重复。

### T3 实施记录（2026-11-08，主 agent）

在 main `e937b63` 上装好依赖后跑全量单元测试（`npm test`，只跑测试，不跑类型检查和构建；用户要求「直接开始做」，找出还红的测试就是本项内容）：**5762 项，5759 通过，3 项失败**。三项都已在 `claude/test-env-stability` 修好：

1. `test/chat-explain-route-render.test.ts`「/chat … 先给问候和输入框」：渲染出的占位符是 `告\x00\x00诉我你的灵感…`。不是产品 bug：`test/support-route-render.ts` 早有注释，React 18 流式渲染在这个 Node 版本（v22）上会在 UTF-8 缓冲区边界插入 NUL，所以留了 `synchronousSnapshot` 参数，但默认关着。哪条中文正好落在边界上就失败，文案一改就会换一条中招。改为默认开（流式渲染仍先跑一遍，用来加载懒加载路由），没有调用方显式传这个参数。用到这个函数的 10 份测试 87/87 通过。
2. `test/combined-p4-search-sql.test.ts`：用 `git show 816533ee…` 读历史提交里的文件，浅克隆（云端会话、只取 50 个提交）里没有这个对象，整份测试崩溃。两份历史文件改为照 `pr14-reply-recovery-storage` 的先例存进 `test/fixtures/frozen-816533ee-*.ts.txt`，并在 `frozen-816533ee.provenance.json` 记下原提交和 Git blob 哈希；测试读取时现场算 blob 哈希，必须与原对象一致，所以「执行真实不可变的历史对象」这一保证不变。12/12 通过；反向验证：夹具末尾加一行后测试以「must be the unmodified … blob」失败。
3. `test/mcp-widgets-build.test.ts`：仓库里提交的 `cloudflare/api/mcp/widgets.generated.ts` 过期了。小部件把全站主题 CSS 打包进去，#334 给 `theme.css` 加了弹簧动效变量，但没重新生成。线上不受影响：`prebuild` 每次构建前都会重新生成。已运行 `npm run mcp:widgets` 更新；`mcp-widgets-build` 1/1、`mcp-widgets` 10/10 通过，`typecheck:cloudflare` 通过。

另外：文档里以前记的「基线同样失败」测试，在本环境全部通过（见上方 T3）。`typecheck:tests`、`i18n-cjk-ratchet` 3/3、`git diff --check` 通过。没有改任何断言。
