# App 拆分与首屏体积计划

> R2 · 2026-09-16 · 基线 HEAD `cc364e5`（分支 `cloudflare-migration`），`npm run verify` 1141/1141。
> 写给执行者（Codex / DeepSeek）。**分三批执行，每批结束停下等用户确认**（见 §2.3），一步一个提交。
> **R3 · 2026-09-17 现场变化：** 全部 JS/JSX 已迁移为 TS/TSX（`src/App.jsx` → `src/App.tsx`，共 50 个文件），原 §10 的改名和 §11 的迁移已经完成。
> 下文 **「App.jsx 行号」均指基线 `cc364e5` 的 App.jsx**；现在的 `App.tsx` 加了类型声明，行号整体后移约 250 行，开工前按函数名重新定位。其余步骤不变。
> R2 根据评审修订：编辑器加载的三种状态与输入法切换、依赖读取时机、源码断言的保护范围、体积与 PWA 的测量口径、TypeScript 与 SM-2 描述。

---

## 0. 两个问题，两种解法

构建时 `App-*.js` 为 1,422 kB（gzip 410 kB，Vite 构建日志数字）。用 sourcemap 做的**近似归因**（附录 A，统计的是压缩后代码的字符数，不是 gzip 字节）：

| 来源 | 压缩后字符数（近似） | 占比 |
|---|---|---|
| `mathlive`（公式可视化编辑器） | ~669 KB | ~50% |
| `katex`（公式渲染） | ~235 KB | ~17% |
| `src/App.jsx` 本身 | ~47 KB | ~3.5% |
| 其余业务代码 | ~400 KB | ~30% |

这张表只用来**找出大头**，不能当作各模块的下载字节。§4.4 规定了正式验收要测的数字。

结论：

1. **首屏体积**的主因是 `mathlive` 被静态引入。它只在 `src/ui/VisualMathEditor.tsx` 里用到，而这个编辑器只出现在「讲题页展开题目编辑」「重做页编辑题目」两处。改成按需加载是 Phase 1，和拆 App.jsx 无关，可以单独上线。
2. **App 过长**（基线 App.jsx 3197 行，现 App.tsx 约 3460 行）是可维护性问题。拆开它几乎不减包体，但能让补测试、并行修改变得可行。这是 Phase 2–6。

---

## 1. 约束

1. **App 仍然是「挂在路由之上的运行时宿主」。** `RouteContent.tsx` 注释写明：会话、进行中的 AI 请求、后台任务都活在 App 里，页面切换不能把它们卸载。拆出的 hook 必须**仍由 App 调用**，不能挪进路由组件。
2. **依赖的读取时机与 effect 关系不变**（详见 §8.1）。「代码几乎没改」不等于「读取依赖的时机没改」。
3. **先原样搬，再改类型。** 先把代码原样剪切到新文件（只改 import 和传参方式），跑通检查；类型收紧放到后续提交，或者不做。
4. **不加新的 memo。** 不顺手包 `useCallback` / `useMemo`，也不新增同步用的 ref、不改变已有 ref 的更新时机。App 里已有专门防闭包过期的 ref（如 `entriesRef`，约 783 行注释）。
5. **行为不变的范围：** 编辑内容、业务结果、用户可见文案、数据格式（本地存储、云端 payload、历史字段、SM-2 计算结果）都不变。**唯一允许的可见变化是 Phase 1 新增的编辑器加载态**，其行为按 §4.1 定义。不自行新增产品文案。
6. **行为优先于整齐。** 遇到依赖环或读取时机无法在不改行为的前提下理顺时，**允许把少量连接代码留在 App**，不要为了完成清单或达到行数目标而改运行顺序。
7. 新文件用 `.ts` / `.tsx`。仓库 `tsconfig` 是 `strict: true`、`checkJs: false`：`checkJs: false` 只是不报告 JS 文件里的类型错误，**不是关闭类型推断**，JS 导出仍可能带有推断类型或 JSDoc 类型。优先沿用已有推断；确实表达不了的边界才用宽类型，并写注释说明原因。不为过类型检查改运行逻辑。
8. 不 push、不部署，除非用户明确要求。

---

## 2. 通用检查与节奏

### 2.1 每个提交前

```bash
npm run verify
git diff --check
```

- 测试数只增不减；不许用 `skip` / `todo` 绕过。
- 测试因「代码换了文件」失败时，按 §3.1 的规则改读取范围，**不改断言要保护的东西**。
- 提交说明写清：搬了什么、从哪到哪、依赖读取时机是否变化（应为「无」）、是否有行为变化。

### 2.2 「测试全绿」不等于「行为没变」

源码正则断言只能说明「某段文字在某处存在 / 不存在」，不能证明 App 仍然正确连接了它、副作用顺序也没变。凡是本计划标为**高风险**的步骤，必须补**行为测试**（隔离数据 + 模拟依赖，实际调用拆出的 hook 或函数），不能只靠源码断言和测试数量。

### 2.3 三批执行，批间停下

| 批次 | 内容 | 结束时交给用户 |
|---|---|---|
| 第一批 | Phase 0 + Phase 1 | §4.4 的前后测量、§4.3 的浏览器与离线验收记录 |
| 第二批 | Phase 2 + Phase 3 | 新增单元测试清单、浏览器验收记录 |
| 第三批 | Phase 4 → 5 → 6 | 每个 hook 的依赖说明（§8.1）、行为测试、浏览器验收记录 |

Phase 4 里**每个 hook 单独开工**：先写依赖说明，再搬，不要照着行号清单连续推进。

### 2.4 立即停下、回报用户的情况

- 需要改文案、数据格式或 SM-2 才能继续；
- 某个测试只有改变其保护含义才能通过；
- 拆出的 hook 需要由路由组件调用（违反约束 1）；
- 依赖读取时机或 effect 顺序无法保持；
- 单个新文件超过 800 行。

---

## 3. Phase 0 — 护栏（不改产品代码）

### 3.1 源码断言：先分类，再换读取范围

有 14 个测试文件直接读取 App 源码（现为 `readFile("../src/App.tsx")`）做正则断言（清单见附录 B）。代码搬出 App 后：
- 正向断言（`assert.match`）会失败，至少会提醒你；
- **反向断言（`assert.doesNotMatch`）会继续通过，但已经失去保护作用。**

扩大读取范围只能解决一部分问题。**不要统一替换。** 新增 `test/helpers/appSources.ts`，提供三个读取函数：

```ts
/** 只读 App 文件本身（App.tsx 存在则读它，否则读 App.jsx）。 */
export async function readAppFile(): Promise<string>;
/** App 文件 + src/app/runtime/ 下所有源码：整个「App 宿主」。 */
export async function readAppHostSources(): Promise<string>;
/** 读任意源码文件，用于断言已经搬到功能目录的实现。 */
export async function readSource(path: string): Promise<string>;
```

然后**逐条**判断每个断言保护的是什么，按下表选择读取范围：

| 断言原本要保护什么 | 读取 | 例子 |
|---|---|---|
| App 文件本身不直接承担某项职责 | `readAppFile()` | App 不直接渲染 `<Routes>` |
| 整个宿主都不能出现某类实现 | `readAppHostSources()` | 宿主里不创建 `createCloudStudySync`、不出现 `ModelPicker` |
| 某项实现存在于某处 | `readSource(具体文件)` | 历史图片保存调用了 `historyImageId(` |
| App 正确调用 / 连接了某功能 | 源码断言**不够**：保留 App 侧的调用断言，并补行为测试 | 删除错题后写云端墓碑、删图片 |

- 分类结果写成表格，放进本步提交说明（每条断言一行：文件、行号、原意、选择的读取函数、理由）。
- 本步只改读取方式，不搬产品代码；结束时所有测试结果不变。
- 以后搬代码时，按这张表更新对应断言；新搬出的高风险逻辑，按 §2.2 补行为测试。
- JS 测试文件可以直接 import TS 辅助函数（仓库测试用 `node --experimental-strip-types` 运行，例如 `test/cloud-study-sync.test.js` 就是 JS 测试引入 TS 模块）。

### 3.2 测量脚本与基线

新增 `scripts/bundle-attribution.mjs`（附录 A），同时记录 §4.4 要求的基线数字，写进提交说明。不改 `vite.config.js`，生产构建默认仍不带 sourcemap；测量用的构建输出到临时目录。

---

## 4. Phase 1 — 公式编辑器按需加载

### 4.1 三种状态的行为定义

新增 `src/ui/LazyVisualMathEditor.tsx`，对外 props 与 `VisualMathEditor` 完全相同。`ExplainPage.tsx`、`RedoPreparation.tsx` 改为从它引入，调用处的 props 不变。`VisualMathEditor.tsx` 本身不改（`import "mathlive"` 与 `mathlive/fonts.css` 随之进入按需加载的 chunk）。

| 状态 | 显示 | 必须满足 |
|---|---|---|
| **加载中** | 普通 `<textarea>`，沿用相同的 `id`、`value`、`onChange`（回传 `event.target.value`）、`disabled`、`aria-label`、`placeholder`、`autoFocus`，class 复用现有输入框样式 | 用户可以立即输入；不新增提示文案 |
| **加载完成** | 换成真实编辑器，**但只在安全时换**（见下） | 已输入内容不丢 |
| **加载失败** | 继续显示同一个 `<textarea>` | 已输入内容不丢；不拖垮整页；不新增产品文案 |

**安全切换规则（防止光标、选区与输入法状态被打断）：**
- 不要用 `<Suspense>` 在加载完成时直接替换控件。改用组件内部状态：挂载时（或首次渲染时）发起 `import("./VisualMathEditor.tsx")`，模块就绪后记下「可以升级」。
- **只有在 textarea 没有焦点时才切换。** textarea 有焦点时（包括中文输入法正在组合、光标在文字中间），保持 textarea，等它失焦（`blur`）后再切换。切换不得主动抢焦点。
- 如果 textarea 从未获得焦点（例如用户还没点进去），模块就绪后立即切换。
- `autoFocus` 的场景（重做页）：textarea 会先获得焦点，于是用户在这次编辑期间一直使用 textarea，失焦后才升级。这是接受的加载态行为。
- 这样实现后，编辑器切换不会发生在输入过程中；光标、选区和组合输入状态不需要跨控件迁移。

**加载失败：**
- 现在只有最外层的 `src/app/AppErrorBoundary.tsx`（在 `main.tsx` 里包住整个应用）。按上面的写法用 `import()` 自己管理状态，就可以在 `.catch` 里把状态设为「失败」，继续显示 textarea，不会触发任何错误边界。
- 如果仍然选用 `React.lazy`，必须在编辑器外面加一个**局部**错误边界，fallback 渲染同一个 textarea（可以复用 `AppErrorBoundary` 的写法，但不能让错误冒泡到整页）。
- 失败时 `console.error` 记录原因，不向用户显示新文案。刷新页面会重新尝试加载。

**预加载（可选，减少 textarea 出现的时间）：** 在 `ExplainPage` 和 `RedoPreparation` 挂载时就发起 `import()`，不必等编辑区展开。这不影响首页：这两个页面本身不在首屏。

### 4.2 受影响的测试

以下测试会渲染到这两个页面：`test/chat-explain-route-render.test.ts`、`test/solve-page-render.test.js`、`test/latex-rendering.test.ts`、`test/nav-tabs.test.js`、`test/router-host.test.js`，以及浏览器夹具 `test/browser/redo-preparation.tsx`。

- SSR 下组件处于「加载中」，渲染的是 textarea。只查 `aria-label` / `id` 的断言应原样通过。
- 如果断言依赖 mathlive 渲染出的内部结构，改为断言 textarea 的等价属性，**并**在浏览器验收里确认加载完成后真实编辑器的结构不变。
- 为 `LazyVisualMathEditor` 新增组件测试：加载中显示 textarea 且可输入；有焦点时模块就绪不切换、失焦后切换；加载失败保持 textarea 与内容。可以把 `import` 函数作为可注入参数，便于测试模拟成功、延迟、失败。

### 4.3 浏览器验收（本阶段必须全部做）

使用生产构建（`npm run build` 后 `npx vite preview`，或 netlify dev 指向构建产物），在独立的测试浏览器配置里（不要用日常 Chrome 资料）：

1. **慢速加载 + 中文输入：** DevTools 网络设为 Slow 3G，打开讲题页展开题目编辑。模块加载完成前，开始用中文输入法输入，**在还没选字时**等待模块加载完成。确认：组合输入不被打断、选字结果正确、控件没有在输入中途替换。
2. **光标在中间：** 同样慢速条件下，先输入一段文字，把光标移到中间，等待模块就绪。确认：控件没有替换，光标位置不变；点到页面别处失焦后才换成编辑器，内容一致。
3. **重做页 autoFocus：** 点「编辑题目」，确认 textarea 获得焦点、可以直接输入；失焦后换成编辑器，内容一致。
4. **加载失败：** DevTools 里屏蔽编辑器 chunk 的请求（Network request blocking），打开编辑区。确认：textarea 可用、已输入内容保留、页面其余部分正常、控制台有错误记录、没有新的用户文案。
5. **正常网络：** 编辑器正常出现，可输入公式，内容回传正确（题目文字、讲题请求内容与改动前一致）。
6. **离线（PWA）：** 见 §4.5。

### 4.4 体积验收：分开记录，不能只看 App 文件变小

**构建证据**（改动前后各一份）：
- 首屏入口涉及的每个 JS 文件：实际字节数（`fs.statSync().size`）与 gzip 字节数（`zlib.gzipSync(buffer).length`）。
- **静态依赖链：** 用 `npx vite build --manifest --outDir <临时目录>` 生成 `.vite/manifest.json`，从入口（`index.html`）沿 `imports`（静态）遍历，确认包含 mathlive 的 chunk **不在**静态链上，只出现在某处的 `dynamicImports` 里。这一步防止「mathlive 只是挪到了另一个仍在首屏加载的文件」。
- 附录 A 脚本的近似归因，只作为辅助说明。
- 「App 从约 1,422 kB 降到约 700 kB」只是预期，以实测为准。

**浏览器证据**（相同网络条件、清空缓存、新的浏览器配置）：
- 打开首页，不进入讲题页：记录 Network 里加载了哪些脚本，确认没有编辑器 chunk 被**请求执行**。
- 进入讲题页展开编辑：确认编辑器 chunk 这时才被请求（或在预加载时被请求）。

**区分两个指标：** 「首屏必须下载并执行的代码」会减少；但 Service Worker 安装时会在后台预缓存所有匹配的构建产物，编辑器 chunk 仍可能在首次访问时被后台下载。所以**首次访问的总下载量不一定减少**，提交说明里要如实写明这两个数字，不能混成一个。

### 4.5 离线验收（隔离实验）

现有 `vite.config.js` 的 `workbox.globPatterns` 是 `**/*.{js,css,html,woff,woff2,ttf,otf}`，不是「所有产物」。编辑器 chunk 与 mathlive 字体理论上都在匹配范围内，但要实测：

1. 新的测试浏览器配置，打开生产构建的应用首页。**不要打开公式编辑器。**
2. 等 Service Worker 安装完成、预缓存结束（DevTools → Application → Service Workers / Cache Storage）。
3. 在 Cache Storage 里确认：编辑器 chunk、`mathlive/fonts.css` 对应的 CSS、编辑器实际用到的字体文件都在缓存清单里。
4. 切换为离线，**第一次**打开讲题页的公式编辑器：确认脚本、样式、字体都能加载（Network 面板显示来自 Service Worker），能输入公式，内容回传正确。
5. 不再以「precache 条目数增加了几个」作为验收条件。

### 4.6 不在本计划内

`katex`（约 235 KB）用于所有对话里的公式渲染，首屏就要用，暂不拆。

---

## 5. Phase 2 — 搬出纯函数和常量（零行为变化）

每个小步一个提交。新文件都用 `.ts`，加参数与返回值类型。

### 5.1 SM-2 → `src/study/sm2.ts`（与测试同一个提交）

- 搬：`sm2Update`（189–203 行）、`MASTERED_INTERVAL_DAYS`（187 行）。App.tsx 改为 import。
- 新增 `test/sm2.test.ts`。它目前**没有任何单元测试**，所以测试的预期值**以搬迁前的原实现为准**：先把原函数原样复制进测试文件作为「参考实现」，对输入组合逐一比较新旧输出完全相等，再补几条可读的具体断言。不要凭印象改写算法。
- 输入组合：`quality` 取 0–5；搬迁前的 `repetition` 取 0、1、2、5；`interval` 取 1、6、15；`easiness` 取 1.3、1.4、2.5、2.8。
- 可读断言（都以**搬迁前**的 `repetition` 为条件）：
  - `quality < 3`：`repetition` 变为 0，`interval` 变为 1。
  - `quality ≥ 3` 且原 `repetition` 为 0：`interval` 为 1；为 1：`interval` 为 6。
  - `quality ≥ 3` 且原 `repetition ≥ 2`：`interval = Math.round(原 interval × 原 easiness)`——原代码先算 interval、再更新 easiness，这是现有行为，不要「修」。
  - 任何情况下更新后的 `easiness ≥ 1.3`。

### 5.2 学科与分类常量 → `src/study/subjects.ts`

- 搬：`CATEGORIES`、`UNCLASSIFIED_TOPIC`、`UNFILLED_REASON`、`BASE_CHAPTERS`、`CHEM_CHAPTERS`、`PHYS_CHAPTERS`、`BIO_CHAPTERS`、`SUBJECTS`、`SUBJECT_LABELS`、`SUBJECT_ORDER`、`DEFAULT_SOLVE_SUBJECT`、`DEFAULT_SUBJECT`、`SCIENCE_SUBJECTS`、`FLASHCARD_SUBJECTS`，保留原注释。
- `test/solve-batch-lifecycle.test.ts` 断言的 `defaultSolveSubject: DEFAULT_SOLVE_SUBJECT,` 是 App 里的**使用处**，不受影响。

### 5.3 日期工具 → `src/study/dates.ts`（✅ 2026-09-17 已完成）

用户决定立即修复 UTC 日期问题，这一步已提前完成：`todayISO`、`addDays`、`daysUntil`、`formatShort` 已搬到 `src/study/dates.ts`，并改为按设备本地时区计算（原实现在东八区凌晨「今天」差一天，且 `addDays` 总是少一天）。测试见 `test/study-dates.test.ts`。执行第二批时跳过本步。

### 5.4 错题统计 → `src/report/wrongBookStats.ts`

- 搬：`REPORT_TOP_LIMIT`、`cleanLabel`、`topicLabelFor`、`reasonLabelFor`、`isUnclassifiedTopic`、`isUnfilledReason`、`rankedCounts`、`topWithRest`、`percentFor`、`statsFor`（265–385 行）。
- 新增 `test/wrong-book-stats.test.ts`：用一组固定错题（含未分类、未填原因、已掌握、到期、未来到期）调用 `statsFor`，对输出做完整 `deepEqual`，`chart` 用固定颜色对象。
- 如果 `statsFor` 读取「今天」，测试里固定系统时间（`node:test` 的 mock timers 或等价方法）。**不要为了测试给函数加参数**，除非确认所有调用处行为不变，并在提交说明里写明。

### 5.5 历史图片辅助 → `src/history/historyImages.ts`

- 搬：`makeLocalId`、`restoreHistoryMessages`、`persistedImageStateFromSession`、`buildHistoryMessageRecords`、`persistHistoryMessageImages`（386–442 行）。
- `test/repository-contracts.test.js` 中断言这些调用**存在**的条目，按 §3.1 改为 `readSource("src/history/historyImages.ts")`；断言 App **调用了**它们的条目，保留在 App 侧。

---

## 6. Phase 3 — 搬出 App 里的组件

| 组件 | 现在位置 | 新文件 |
|---|---|---|
| `UsageBlockedNotice` | 443 行 | `src/account/UsageBlockedNotice.tsx` |
| `ClassificationEditor` | 463 行 | `src/wrongBook/ClassificationEditor.tsx` |
| `WrongBookEntryCard` | 564 行 | `src/wrongBook/WrongBookEntryCard.tsx` |
| `ReportRankingList` | 693 行 | `src/report/ReportRankingList.tsx` |

- 这些组件现在**通过 props 传给路由页面**（如 `wrongBookRouteProps.WrongBookEntryCard`），本阶段仍然这样传，不改路由组件的 props 形状。
- 可选（单独提交）：`ReportRankingList` 只给按需加载的 `ReportPage` 用。改成 `ReportPage.tsx` 直接 import、App 不再传，它就能离开 App chunk。
- 迁成 `.tsx` 时给 props 写 interface，遵守约束 7。
- `test/latex-rendering.test.ts` 的 `["src/App.tsx", /<MathText text=\{entry\.problem\}/]` 改指向 `src/wrongBook/WrongBookEntryCard.tsx`。
- 浏览器验收（§7）：错题本列表、分类编辑、卡片展开、报告排行。

---

## 7. 浏览器验收方法（Phase 1、3、4、5、6）

1. 起服务：`npx netlify dev --port 8888`（只起 vite 的话云函数会 404，见 `LOCAL-VERIFICATION.md`）。Phase 1 的体积与离线验收用生产构建（§4.3–§4.5）。
2. 使用独立的测试浏览器配置，不接管日常 Chrome。
3. **合成夹具**（不登录、不调 AI），1280 与 390 宽度 × 日间与夜间，确认无报错、无横向滚动：
   `test/browser/session-end.html`、`review-queue.html`、`explain-context.html`、`new-device.html`、`support-surfaces.html`、`self-claim.html`、`reading-position.html`、`redo-preparation.html`、`active-session.html`。已有的 `*-driver.ts` 可以直接运行（需要本机装 Chrome）。
4. **真实页面冒烟**（不创建真实订单、不调用付费 AI）：做题、聊天、讲题、错题本、学习卡片、复习、报告、我的、备份与恢复，每页确认能打开、控制台无错误。
5. 提交说明记录：宽度 × 主题、看了哪些页面、结果。截图放临时目录，不提交进仓库。

---

## 8. Phase 4 — 领域动作拆成 hook（第三批，高风险）

### 8.1 每个 hook 开工前，先写依赖说明

把下面这张表填好，放进该步提交说明，再动代码：

| 项 | 要写清楚的内容 |
|---|---|
| **立即读取** | 调用 hook、构造参数对象时就会被读取的值。这些值在调用位置**必须已经初始化**。 |
| **延迟读取** | 只在事件处理函数或异步回调执行时才读取的值。它们在原代码里读的是「那一次渲染的闭包值」还是「ref 的最新值」？搬迁后必须保持同样的读法。 |
| **通过 ref 读取** | 已有的 ref（如 `entriesRef`、`explainRef`）：由谁更新、在渲染的哪个时刻更新。搬迁后更新时机不变。 |
| **effect** | 搬迁的每个 `useEffect` / `useLayoutEffect`：依赖数组（逐字保留）、相对其他 effect 的执行顺序、清理函数的时机。 |
| **状态归属** | 搬进 hook 的 `useState` 是否仍然只有一个拥有者，挂载 / 卸载时机是否不变（hook 仍由 App 调用，所以应该不变）。 |
| **调用位置** | hook 在 App 里的调用位置，以及为什么这个位置满足「立即读取」的全部依赖。 |

**必须分清的两种写法：**

```js
// 只创建回调：回调真正执行时才读取 solve
const save = () => solve.session;

// 调用 hook 时构造参数对象：此刻就会读取 solve
const actions = useHistoryPersistence({ solve });
// 如果这一行在 const solve = ... 之前，会直接抛 ReferenceError（暂时性死区）
```

原来在 App 里的一个处理函数只是「延迟读取」`solve`；拆成 hook 后如果改成把 `solve` 作为参数传入，就变成了「立即读取」，调用位置必须在 `solve` 声明之后。

**遇到依赖环**（A 的参数需要 B 的返回值，B 的参数又需要 A）：优先把少量连接代码留在 App，不要为了拆开而新增同步 ref、改 ref 的更新时机，或者调整 hook 顺序。

### 8.2 写法

参照已有的 `useSolveSession({ ...deps })`：

```ts
// src/<feature>/use<Feature>Actions.ts
export type WrongBookActionDeps = {
  // 只列这个 hook 真正用到的依赖，逐个显式传入；不要整个 runtime 对象塞进来
};
export default function useWrongBookActions(deps: WrongBookActionDeps) {
  // 原样搬来的处理函数
  return { addEntry, deleteEntry /* … */ };
}
```

App 在 §8.1 确定的位置调用并解构出同名函数，后面的代码一行不改。

### 8.3 拆分清单

行号以基线 `cc364e5` 为准，开工时重新定位。**顺序是建议，不是指令**：每一步都以 §8.1 的依赖说明为准，发现不能按此顺序时停下说明。

| 步骤 | 新 hook | 搬出内容（App.jsx 行号） | 放在 | 风险与行为测试 |
|---|---|---|---|---|
| 4.1 | `useAppNavigation` | `routeAccess`、「我的」滚动位置的两个 effect、`handleTabChange`、`routeGateMessage`（924–1010） | `src/app/runtime/` | `useLayoutEffect` 时机不变 |
| 4.2 | `useStudyBackupActions` | `backupBusy/Notice/Error`、`backupImportRunRef`、`acknowledgeHistoryPrune`、`handleHistoryPruneExport`、`handleExportStudyBackup`、`handleImportStudyBackup`、`handleRestorePreMigrationSnapshot`（864–867、1011–1239） | `src/backup/` | **高风险。** state 与动作原本相隔很远，先确认合并后状态归属不变。行为测试：导入进行中切换账号不写入新账号；导入进行中又发起新导入时旧结果被丢弃；导入读取的是确认那一刻的最新集合（ref）；成功才调 `markNewDeviceImportImported`，失败不调 |
| 4.3 | `useHistoryPersistence` | `persistChatHistory`、`persistHistorySnapshot`（1252–1379）、`persistExplainHistory`（1438–1505） | `src/history/` | 这些函数被 `useChatThread` / `useSolveSession` / `useExplainSession` 的参数使用，所以 hook 必须在它们之前调用；核对这几个函数里对 `solve` / `explain` 的读取是不是延迟读取。如果不是，留在 App |
| 4.4a | `useWrongBookActions`（新增 / 编辑） | `rememberCustomChapter`、`addCustomChapter`、`addEntry`、`addManualWrongBookEntry`、`addGeneratedPracticeQuestion`、`saveExplainMissedPoint`、`saveClassification`、`saveEntryStuckPoint`、`confirmEntryStuckPoint`、`clearEntryStuckPoint`、`saveWrongBookContent`、`renameWrongBookEntry`（1567–1735、1897–2063） | `src/wrongBook/` | **高风险。** 行为测试：保存图片失败时不写半条记录；卡点确认 / 清除 / 编辑后 `updatedAt` 更新；题目内容改动后 AI 卡点失效 |
| 4.4b | `useWrongBookActions`（复习 / 删除） | `updateReview`、`finishRedoReview`、`deleteEntry`、`resetAll`（2064–2183） | 同上 | **高风险。** 行为测试：删除后写入云端墓碑、删除本地图片、删除云端错题图，且本地存储写失败时都不执行；复习评分结果与 `sm2Update` 一致；`window.confirm` 取消时什么都不做 |
| 4.5 | `useFlashcardActions` | `addFlashcard`、`updateCardReview`、`deleteFlashcard`、`toggleReveal`、`openGeneratedPractice`（2184–2256） | `src/flashcards/` | 复习评分与 `sm2Update` 一致 |
| 4.6 | `useHistoryActions` | `continueHistorySession`（1538–1566）、`isHistoryLinked`、`historyImageIdsForSession`（1736–1761）、`handleAddHistoryToWrongBook`（1849–1896）、`handleDeleteHistory`、`handleRenameHistory`、`handleClearHistory`（2363–2428） | `src/history/` | 依赖 `addEntry`、`solve`、`explain`；确认哪些是立即读取 |
| 4.7 | `useExplainNavigation` | 讲题上下文注入 effect（1762–1848）、`explainRef` 等 ref（1531–1537）、`openExplain*` 五个函数（2296–2362） | `src/explain/` | ref 的声明与 effect 原本相隔很远：确认 `explainRef.current = explain` 的更新时机不变；effect 依赖数组逐字搬 |
| 4.8 | `useReviewRuntime` | `canReviewWrongBook`、`canReviewCards`、`reviewModel`、`cardsById`、`useReviewQueueController` 调用、`startReviewWrong`、`resetSolveFromRoute`（2257–2295） | `src/review/` | 依赖 4.4b、4.5 的返回值（立即读取），调用位置在它们之后 |
| 4.9 | `useStudyViewModel` | 2445–2550 的派生数据：`subjectEntries`、各类 stats、卡片分组、历史分组、`lastStoppedSession`、`handleLastStoppedAction` | `src/app/runtime/` | 纯 `useMemo`，依赖数组逐字搬 |

每步都做浏览器验收（§7）。4.2、4.4a、4.4b 各自单独提交。

---

## 9. Phase 5 — 路由 props 组装与侧边栏

- 2551–3054 的 `accountRouteProps` … `reviewRouteProps`（约 500 行）搬到 `src/app/runtime/routeRuntime.ts`，每个路由一个纯函数：
  ```ts
  export function buildBackupRouteProps(ctx: BackupRouteContext): ComponentProps<typeof BackupRoute>
  ```
  返回类型直接使用 `RouteContent.tsx` 里 `RouteRuntime` 的对应项，少传字段会在类型检查时报错。
- 这些对象里的箭头函数（如 `onBack: () => navigateToTab("mine")`）是延迟读取，搬迁后仍应在回调里读取，不要提前求值。
- `activeSessionMenu`（2707 行）搬成组件 `src/app/runtime/ActiveSessionMenu.tsx`。
- `sidebarSession`（3072 行）搬成纯函数 `src/app/runtime/sidebarSession.ts`，补单元测试（有队列 / 无队列 / 等待学生 / 有时长 / 全空返回 `null`），保留原注释（不能用墙钟差冒充学习时长）。它依赖 `solve` 与 `questionQueue`，调用位置保持在两者之后。
- 相关源码断言按 §3.1 的分类更新：例如 `test/product-mode.test.js` 的 `const subscriptionRouteProps = {` 属于「App 正确连接了订阅页」，改为同时断言 App 调用了 `buildSubscriptionRouteProps` 且该函数存在。

---

## 10. Phase 6 — 收尾（改名已完成）

- `App.jsx` → `App.tsx` 与全部 JS/JSX 迁移已于 2026-09-17 完成，类型检查通过，未放宽 tsconfig。
- 本阶段只剩：Phase 2–5 做完后，全量浏览器验收（§7），并确认 `App.tsx` 里为类型声明加的本地类型（如 `StoredHistorySession`、`WrongBookEntry`）随拆分搬到对应功能目录或共享类型里，不在多处重复定义。
- **行数目标（≤ 600）只是参考。** 如果为了保持依赖顺序，把部分连接代码留在了 App 导致超出，说明原因即可，不要为了达标隐藏依赖或改变运行顺序。

---

## 11. TypeScript 迁移之后的遗留（不在本计划内）

JS→TS 迁移已完成。迁移后仍然偏大的文件，需要各自另立拆分计划：

| 文件 | 行数（2026-09-17） |
|---|---|
| `src/solve/SolvePage.tsx` | 1523 |
| `src/explain/ExplainPage.tsx` | 766 |
| `src/payment/PaymentGate.tsx` | 714 |

---

## 12. 成功标准

- **首屏：** 包含 mathlive 的 chunk 不在入口的静态依赖链上；首页加载时浏览器没有请求它。首屏 JS 的实际字节数与 gzip 字节数前后对比已记录；首次访问的总下载量（含 Service Worker 后台预缓存）也已如实记录。
- **编辑器：** 加载中、加载完成、加载失败三种状态符合 §4.1；§4.3 的中文输入、光标、失败、离线验收全部通过。
- **结构：** App 改为 `App.tsx`；本计划新建的文件都不超过 800 行；App 行数目标见 §10。
- **测试：** `sm2Update`、`statsFor`、`sidebarSession`、`LazyVisualMathEditor` 有单元测试；4.2、4.4a、4.4b 有行为测试；源码断言都已按 §3.1 分类，读取范围与保护意图一致。
- `npm run verify` 与 `git diff --check` 全绿，测试数只增不减；每批都有浏览器验收记录。
- 除 §4.1 定义的加载态外，编辑内容、业务结果、文案、数据格式均无变化。

---

## 附录 A — `scripts/bundle-attribution.mjs`

按 sourcemap 把一个构建产物的**压缩后字符数**近似归到源文件或 npm 包，用于找出体积大头。它不计算 gzip，也不按 UTF-8 字节统计；正式数字按 §4.4 测量。已在基线上跑过，得出 §0 的表。

```js
// 用法：node scripts/bundle-attribution.mjs <构建产物 .js 路径>（同目录需要有 .js.map）
// 输出的是压缩后代码的近似字符数归因，不是 gzip 字节。实际文件字节与 gzip 字节在末尾单独给出。
import fs from "node:fs";
import zlib from "node:zlib";

const jsPath = process.argv[2];
if (!jsPath) throw new Error("用法：node scripts/bundle-attribution.mjs dist/assets/App-xxxx.js");
const buffer = fs.readFileSync(jsPath);
const code = buffer.toString("utf8");
const map = JSON.parse(fs.readFileSync(`${jsPath}.map`, "utf8"));
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeSegment(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    let digit = B64.indexOf(char);
    const more = digit & 32;
    digit &= 31;
    value += digit << shift;
    if (more) {
      shift += 5;
    } else {
      values.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

const lines = code.split("\n");
const charsBySource = new Map();
let sourceIndex = 0; // sourcemap 里 source 下标是跨行累计的相对值
map.mappings.split(";").forEach((lineMappings, lineIndex) => {
  const line = lines[lineIndex] || "";
  let column = 0; // 生成列每行从 0 开始累计
  const segments = [];
  for (const raw of lineMappings.split(",")) {
    if (!raw) continue;
    const values = decodeSegment(raw);
    column += values[0];
    if (values.length > 1) sourceIndex += values[1];
    segments.push({ column, source: values.length > 1 ? map.sources[sourceIndex] : "(unmapped)" });
  }
  segments.forEach((segment, index) => {
    const end = index + 1 < segments.length ? segments[index + 1].column : line.length;
    charsBySource.set(segment.source, (charsBySource.get(segment.source) || 0) + Math.max(0, end - segment.column));
  });
});

const groupName = (source) => {
  const npm = source.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  return npm ? `npm:${npm[1]}` : source.replace(/^(\.\.\/)+/, "");
};
const grouped = new Map();
for (const [source, chars] of charsBySource) {
  const key = groupName(source);
  grouped.set(key, (grouped.get(key) || 0) + chars);
}
console.log(`file bytes ${(buffer.length / 1024).toFixed(0)} KB · gzip ${(zlib.gzipSync(buffer).length / 1024).toFixed(0)} KB · chars ${(code.length / 1024).toFixed(0)} KB`);
console.log("approximate minified characters by source:");
[...grouped]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 40)
  .forEach(([name, chars]) => console.log(`${(chars / 1024).toFixed(1).padStart(8)} KB  ${name}`));
```

## 附录 B — 读 App 源码的测试清单（基线，分类在 Phase 0 完成）

| 文件 | 读取次数 | 已知断言类型（仅供参考，以 §3.1 逐条分类为准） |
|---|---|---|
| `test/desktop-layout.test.ts` | 3 | 含反向 `totalTurns` |
| `test/feature-runtime-ownership.test.ts` | 1 | 大量反向「应该已经迁出 App」 |
| `test/account-runtime-boundary.test.js` | 1 | 反向：无 `createCloudStudySync`、无 `<Routes>` |
| `test/router-host.test.js` | 1 | 反向：App 不直接渲染各页面 |
| `test/product-mode.test.js` | 1 | 正向 `subscriptionRouteProps`；反向 `ModelPicker` |
| `test/nav-tabs.test.js` | 1 | 正向 `paid: Boolean(...)`；反向 `ModelPicker` |
| `test/repository-contracts.test.js` | 1 | 正向：历史图片与错题保存相关调用 |
| `test/solve-batch-lifecycle.test.ts` | 1 | 正向：默认学科、`solveSubject` |
| `test/explain-session-history.test.ts` | 1 | 正向：讲题历史接线 |
| `test/wrong-book-delete-actions.test.ts` | 1 | 删除动作 |
| `test/wrong-book-image-route-boundary.test.ts` | 1 | 图片权限边界 |
| `test/wrong-book-layout.test.js` | 1 | 错题卡片布局 |
| `test/study-api.test.js` | 1 | 正向 `onRetry={retryEntitlement}` |
| `test/latex-rendering.test.ts` | 1 | 路径表，Phase 3 改指向 |
| `test/review-queue-explain-entry.test.ts`、`test/transcript-behavior.test.ts` | 0 | 只在注释里提到 |

## 2026-09-22 实施记录

用户已授权连续执行三批，批间不再等待确认；需要人工介入的验收列为待办，不部署。
来源为远端 `cloudflare-migration` 的 `41ff503f1a680ef385beeeda2d805c4a101d786c`，完整 770 文件按 Git blob SHA 验证后建立本地快照，未取得远端历史。

### 第一批

- 源码护栏的范围见 `APP_SPLIT_ASSERTIONS.md`；新增精确文件 / App / App 宿主读取器，负向 owner 和模型选择器约束覆盖整个宿主。
- 两处编辑器使用同一按需加载包装器。普通 textarea 立即可输入；仅在失焦且组合输入结束后升级；失败保留原控件；升级不抢焦点。原 VisualMathEditor 未改动。
- 新增 5 项 mounted React 行为测试。两项 SSR 原本依赖真实编辑器内部 DOM 的测试改查等价 textarea 字段和内容；没有减少测试。
- `TZ=Asia/Shanghai npm run verify` **退出 0，1347 / 1347**；四套 TypeScript 检查与生产构建通过。构建使用合成 Supabase URL / key，不连接真实账户；原基线两项日期测试依赖东八区，本轮未修改其产品逻辑或绕过测试。
- 生产 Chromium 138 完整应用：1280 / 390 × 日 / 夜，讲题页可编辑、无横向溢出、无 pageerror；首屏未请求编辑器模块，进入编辑后请求。模拟 composition 事件与中间选区在延迟加载期间保留；失败仍可编辑；预缓存后离线首次打开成功（脚本、CSS、KaTeX 字体均在缓存中）。中文字体使用隔离测试字体；截图留临时目录。
- **人工待办**：操作系统真实中文输入法、手机真机。自动组合输入事件不等于真实输入法验收；重做 autoFocus 已覆盖组件测试，后续完整应用回归继续覆盖入口。
- 测量见 `app-split-evidence/batch1-bundle.json`，`scripts/bundle-attribution.ts` 可复现：入口和已登录 App 的静态 JS 合计 2,050,289 → 1,245,659 字节；gzip 596,588 → 376,411 字节。App 自身 1,205,594 → 400,837 字节。mathlive 位于动态编辑器模块，已不在静态 imports 闭包。
- Workbox 预缓存 98 / 3749.08 KiB → 101 / 3749.42 KiB：首次访问后台缓存总量没有下降。上述数据不是实际用户延迟基准。
- 测量脚本使用 TS，遵守现行仓库新增文件约定；不修改生产 sourcemap 设置。

### 第二批

- 原样搬出 SM-2、科目常量、错题统计、历史图片辅助、UsageBlockedNotice 与 ReportRankingList；类型随所属功能迁到 study/history，不复制运行逻辑。App 3330 → 2845 行（以当前源码快照计）。
- 日期工具、ClassificationEditor、WrongBookEntryCard 已在其他计划完成，本批跳过；保留当前书本章节统计，不回退到旧计划里的题型统计。
- SM-2 新增旧实现差分测试，288 种质量/进度输入完全一致；补具体间隔与最低 ease 断言。统计使用固定日期与混合数据做完整 deepEqual，另覆盖合并“其余类型”、空分母与标签。
- 历史图片实现断言改读 `history/historyImages.ts`；App 仍保留调用和图片写入桥的断言。
- `TZ=Asia/Shanghai npm run verify` **退出 0，1351 / 1351**；四套类型检查与生产构建通过。`git diff --check` 通过。
- 生产完整应用 1280 / 390 × 日 / 夜共 44 个路径组合通过：做题、聊天、讲题、书架、未整理错题/卡片、复习、报告、历史、我的、备份。检查了实际内容挂载、无横向溢出、无 console.error/pageerror；全部后端响应使用合成夹具，无真实账户或模型调用。记录见 `app-split-evidence/batch2-browser.json`。

### 第三批

- 完成领域动作、导航、备份、三种历史 writer、讲题上下文、复习和派生数据拆分；13 个路由 builder 使用既有 RouteRuntime 类型。侧栏摘要为纯函数，会话菜单为展示组件。App 2845 → 961 行（相对最初 3330 行减少约 71%）。
- 开工前依赖说明见 `APP_SPLIT_DEPENDENCIES.md`。所有 hook 仍由 App 无条件调用；原 state/ref/effect 的 owner、声明顺序与依赖数组保持。49 个迁出函数体经 Babel 规范化对照 A2 完全一致。
- 保留 `finishRedoReview`、`saveGeneratedCardsToNotebook`、`openGeneratedPractice`、`openExplainFromReview` 这四处晚声明依赖与跨功能桥，以及 ref 在原位置的赋值；不为 600 行参考目标引入同步 ref 或调整 hook 顺序。
- 增加 29 项行为测试：备份账号/并发/回滚与最新集合、错题图片保存与删除失败、卡点评分与失效、三种历史写入的 owner/上下文守卫、卡片 SM-2 与保存结果、侧栏摘要。测试加载真实函数，仅替换 I/O；原源码护栏分别检查精确实现和 App 接线，负向 owner 约束扩展到全部迁出的宿主模块。
- 最终 `TZ=Asia/Shanghai npm run verify` **退出 0，1380 / 1380**；四套 TypeScript 检查、生产构建、`git diff --check` 通过。测试夹具最初存在字段类型错误，修正后完整重跑；未放宽产品类型检查。
- 完整生产应用 1280 / 390 × 日 / 夜：11 条路径共 44 组合通过，另 4 组合验证错题列表 → 去重做 → 编辑题目自动聚焦 → 修改并完成预览。均无 console.error/pageerror、页面无横向溢出。结果见 `app-split-evidence/batch3-browser.json`。中文字体使用测试替代字体，部分衬线标题字形不足；不视为线上字体视觉验收。
- 执行方式差异：用户授权三批连续完成；第三批按每个 hook 的依赖说明逐步搬迁和类型检查后集中做整应用回归，并合并为一个本地批次提交，未分别建立 4.2 / 4.4a / 4.4b 提交。真实中文输入法及手机硬件验收继续列为人工待办。
