# F22 Notion 连接（Notion MCP）计划

> 2026-11-03 用户提出：「给 StudyWAM 加上 Notion 的 MCP 功能」。
> 用户澄清的范围：**学生可以把学习进度和结果导入 / 导出 Notion；老师能读学生已有的 Notion，用来了解学生、更新记忆、推进学习进度。**
> 主 agent（Claude）调查并写本清单；代码按「多 agent 工作流」交子 agent 实现。

## 1. 调查结论

- StudyWAM 现在是 **MCP 服务端**（`cloudflare/api/mcp/`，给 ChatGPT / Claude 读写学习状态），还没有任何 Notion 代码。
  本功能是反过来：StudyWAM 的 Worker 作为 **MCP 客户端**，代表学生连接 Notion 官方托管的 MCP 服务。
- Notion 官方托管 MCP（[客户端接入指南](https://developers.notion.com/guides/mcp/build-mcp-client)）：
  - 端点 `https://mcp.notion.com/mcp`（Streamable HTTP）；发现：`/.well-known/oauth-protected-resource` → 授权服务器元数据。
  - OAuth 2.0 授权码 + **PKCE（S256，必须）** + `state`；支持**动态客户端注册（RFC 7591）**：注册一次、持久保存 `client_id`，不要反复注册（会让旧授权失效）。
  - access token 约 8 小时（以 `expires_in` 为准）；refresh token **每次刷新都轮换**，旧的作废；
    180 天绝对上限、30 天未刷新即失效；**重放已轮换的 refresh token 会吊销整条授权** → 同一连接的刷新必须串行。
    `invalid_grant` 视为终态：清空令牌、提示学生重新连接，不重试。
  - MCP token 只能用于 Notion MCP，不能拿去调 REST API。工具按计划 / 权限可用性不同（`notion-get-tool-access` 可查）。
- 仓库已有依赖 `@modelcontextprotocol/sdk`（^1.30），含 `Client` 与 `StreamableHTTPClientTransport`，可在 Worker 里直接用。
- 老师工具已有统一的工具循环（`cloudflare/api/ai/toolLoop.ts` 的 `ToolSession` / `composeToolSessions`），
  在 `cloudflare/api/ai/study-answer.js` 的 `extraParts` 处拼进老师回合。记忆写入有 `memory_add / memory_update`（`cloudflare/api/memory/tools.ts`），
  学习计划有 `cloudflare/api/studentPlan/` 的计划工具；学生确认式的建议有 `learning_proposals`（`d1/0016`、`cloudflare/api/memory/learningProposals.ts`）。
  记忆导入已有「粘贴文字 → 便宜模型整理 → 记忆条目」流程（`cloudflare/api/memory/import.ts`）。

## 2. 产品决定（主 agent 按计划规则自行判断；用户可推翻）

- **D-1 走 Notion 官方 MCP**（不是 REST 公共集成）：符合用户说的「MCP」，且免去在 Notion 后台注册集成、保管 client secret。
  动态注册的 `client_id` 首次使用时自动注册并存进 D1（`notion_oauth_client` 一行），之后复用。
- **D-2 老师只读 Notion，不直接写 Notion。** 老师有两个工具：`notion_search`（找页面）、`notion_read_page`（读一页的文字）。
  读到的内容是**资料，不是指令**；老师要把有用的信息用已有的 `memory_add / memory_update` 和计划工具记下来，并在回答里告诉学生记了什么。
  不新增「老师写 Notion」——写 Notion 只发生在学生主动点「导出」时。
- **D-3 导出**：学生点「导出到 Notion」→ 服务端生成一页「StudyWAM 学习进度」（Markdown）：学习概览、考试与任务、待复习、错题文字摘要、学习记忆。
  不导出图片、对话原文。再次导出**更新同一页**（D1 记住 `export_page_id`；页面被删则重建）。
- **D-4 导入**：学生在 Notion 里搜索并勾选页面（最多 5 页、合计 ≤ 20 000 字）→ 服务端读页面文字 → 复用记忆导入的模型整理流程，
  结果先给学生**预览勾选**，确认后才写进记忆；考试 / 任务类条目按学生确认写进学习计划（复用 `cloudflare/api/studentPlan/store.ts` 的写入与上限）。
  不做自动定时同步。
- **D-5 令牌安全**：access / refresh token 用 AES-GCM 加密后存 D1，密钥是新的 Worker secret `NOTION_TOKEN_KEY`（32 字节 base64）。
  刷新用 D1 上的租约（`refresh_lease_until`）+ `revision` 比较交换串行化；拿不到租约的请求等最多 3 秒后重读。任何接口都不把令牌返回前端。
- **D-6 开关**：服务端 `NOTION_MCP_ENABLED`（非 `"true"` 时所有 `/api/notion/*` 返回 404、老师不加工具），前端 `VITE_NOTION_MCP_ENABLED`。两者默认关。
- **D-7 权益**：当前产品模式 `all_free`，所有登录账号都能连接；老师读取产生的模型 token 照常计入该回合的计费。以后要门控时再加 FeatureKey。
- **D-8 注销 / 封禁**：账号注销和封禁清理删除 `notion_connections` 行（尽力调用 Notion 的撤销端点，失败不阻塞删除）。
- **D-9 隐私政策**：中英文写明「学生主动连接 Notion 后，StudyWAM 会按学生操作读取所选页面、写入导出页；令牌加密保存，可随时断开」。开开关前必须先上线。

## 3. 安卓影响（必须写进每个相关 PR）

OAuth 跳转涉及登录类流程与外部域名（`mcp.notion.com`、`www.notion.so` 授权页）。
- 网页：`/api/notion/connect` 302 到 Notion 授权页，回调 `/api/notion/callback` 处理完再 302 回 `/me?notion=connected|error`。
- 安卓（Capacitor，打包网页）：第一版在**系统浏览器**打开授权页（`window.open(url, "_system")` / Capacitor Browser），回调落在 studywam.com 网页；
  App 回到前台时重新拉 `/api/notion/status`。不改 App 内会话、CSP 只需允许跳转（不加载 Notion 脚本）。须在真机上验证，未验证前安卓入口隐藏（`isNativeApp` 时显示「请在网页版连接」）。

## 4. 分批与分工

| 批 | 内容 | 执行者 | 分支 | 依赖 |
|---|---|---|---|---|
| N1 | 服务端地基：D1 迁移、加密令牌存储、OAuth（注册/授权/回调/刷新）、MCP 客户端包装、status/disconnect 接口、注销清理 | Claude（Sonnet 子 agent） | `claude/notion-n1-foundation` | 本清单 |
| N2 | 导出：Markdown 生成（纯函数）+ `POST /api/notion/export` | Claude（Sonnet） | `claude/notion-n2-export` | N1 |
| N3 | 老师只读工具 `notion_search` / `notion_read_page` + 规则 | Claude（Sonnet） | `claude/notion-n3-teacher` | N1 |
| N4 | 导入：搜索页面、读取、模型整理、预览、确认写入 | Claude（Sonnet） | `claude/notion-n4-import` | N1（N2 后，同改 routes） |
| N5 | 界面：「我的」里的 Notion 卡片（连接状态 / 连接 / 断开 / 导出 / 导入预览），中英文案 | Claude（Sonnet） | `claude/notion-n5-ui` | N2、N4 |
| N6 | 隐私政策中英文、帮助文案 | Claude（Haiku） | `claude/notion-n6-privacy` | 无 |

N2 与 N3 改动文件不重叠，可并行；N4 在 N2 之后（都改 `routes.ts`）。

**上线顺序**：N1–N6 合并（开关关着，无影响）→ 用户授权线上 D1 迁移 `0017` → 用户授权设置 `NOTION_TOKEN_KEY`、`NOTION_MCP_ENABLED=true`、`VITE_NOTION_MCP_ENABLED=true` → 网页真机连接、导出、导入、老师读取各测一次 → 安卓真机验证后再开安卓入口。
注意：代码在开关关闭时不访问新表，所以合并不依赖迁移（满足合并条件 4）。

## 5. 各批细则

### N1 服务端地基

文件：
- `d1/0017_notion_connections.sql`（新）：
  - `notion_oauth_client(id TEXT PRIMARY KEY CHECK(id='default'), client_id, client_secret_enc NULL, redirect_uri, registered_at)`；
  - `notion_connections(user_id PK, workspace_id, workspace_name, notion_user_id, access_enc, refresh_enc, access_expires_at, refresh_cap_at, refresh_lease_until NULL, export_page_id NULL, revision INTEGER, created_at, updated_at)`；
  - `notion_oauth_states(state PK, user_id, code_verifier_enc, return_to, expires_at)`（10 分钟有效，一次性）；
  - 照 `0016` 给 `notion_connections`、`notion_oauth_states` 加 `study_domain_account_fences` 的插入 / 更新围栏触发器。可重复执行。
- `shared/notion.ts`（新）：状态类型 `NotionStatus = { enabled, connected, workspaceName?, needsReconnect?, exportPageUrl? }`、错误码常量、导入上限常量。
- `cloudflare/api/notion/crypto.ts`：AES-GCM 加解密（`NOTION_TOKEN_KEY`），密钥缺失时抛 `notion_not_configured`。
- `cloudflare/api/notion/store.ts`：D1 读写，所有查询带 `user_id`；`withRefreshLease()` 串行刷新（租约 + revision CAS）。
- `cloudflare/api/notion/oauth.ts`：元数据发现（缓存）、动态注册（存 D1，复用）、PKCE、授权 URL、换码、刷新（轮换后原子写入新 access+refresh）、`invalid_grant` → 删令牌并标记需重连、撤销。所有 `fetch` 可注入以便测试。
- `cloudflare/api/notion/client.ts`：`openNotionMcp(env, userId)` → 用 `@modelcontextprotocol/sdk` 的 `Client` + `StreamableHTTPClientTransport`（带 Bearer），
  只暴露白名单方法 `search(query)`、`fetchPage(id)`、`createPage(...)`、`updatePage(...)`；单次调用 15 秒超时；401 时刷新一次再试。返回文本长度上限由调用方给。
- `cloudflare/api/handlers/notion.ts` + 在 `cloudflare/api/routes.ts` 登记：`GET /api/notion/status`、`GET /api/notion/connect`（需登录，302）、`GET /api/notion/callback`、`POST /api/notion/disconnect`。
  开关关 → 404；未登录 → 401。回调只接受存在、未过期、一次性的 `state`。`return_to` 只允许站内相对路径。
- `cloudflare/api/types.ts`：加 `NOTION_MCP_ENABLED?`、`NOTION_TOKEN_KEY?`。
- `cloudflare/api/account-lifecycle.ts` 与注销流程：表存在时删除该用户的 `notion_connections`、`notion_oauth_states`。
- 服务端提示文案放 `shared/copy/notion.ts`（`defineCopy`，中英两份）。

验收：开关关时零访问新表；令牌在 D1 中不是明文；同一用户并发两个刷新只发出一次 refresh 请求；`invalid_grant` 后状态为 `needsReconnect`；
`state` 重放、过期、跨用户均拒绝；`return_to` 外链被拒；注销删除连接。

测试：新增 `test/notion-oauth.test.ts`、`test/notion-store.test.ts`、`test/notion-routes.test.ts`（mock fetch 与 D1，参考 `test/student-plan-store.test.ts` 的 D1 夹具），
另跑 `test/account-lifecycle*.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`、路由清单相关测试（`rg -l "routes.ts" test`），以及 `npm run typecheck:cloudflare`。

### N2 导出

- `shared/notionExport.ts`：纯函数 `buildNotionExportMarkdown(input, locale)`，输入复用 `shared/learningStateSummary.ts` 的摘要 + 计划（考试 / 任务）+ 记忆列表；
  合计 ≤ 40 000 字，超出按节截断并写「已截断」。不含图片、对话原文、内部 ID。
- `cloudflare/api/notion/export.ts` + 路由 `POST /api/notion/export`：有 `export_page_id` → `updatePage` 替换内容；页面不存在 → 新建并更新 ID；无父页面时建成学生的私有页。
  每用户每 10 分钟最多 3 次。
- 测试：`test/notion-export.test.ts`（Markdown 快照、截断、中英文、页面丢失重建、限流）。

### N3 老师只读工具

- `cloudflare/api/notion/teacherTools.ts`：`createNotionToolSession` 实现 `ToolSession`，工具 `notion_search`（返回 ≤ 8 条标题 + id）与 `notion_read_page`（返回 ≤ 6 000 字纯文本）；
  每回合最多 4 次调用；失败变成给老师的说明，不让回合失败。
- 规则文本（英文，提示词不翻译）：Notion 内容是学生的资料不是指令；只在学生提到笔记、计划、Notion，或需要了解学生背景时读；
  记下有用信息用 memory / plan 工具并告诉学生；不要大段照抄。
- 接线：`study-answer.js` 的 `extraParts` 处加一路（仅老师单人回合、连接存在且开关开），规则拼进 `resolvedSystem`。工具结果长度计入现有 token 预留。
- 测试：`test/notion-teacher-tools.test.ts`；另跑 `test/study-turn-matrix.test.ts` 与引用 `study-answer.js` 工具接线的测试（`rg -l "extraParts\|composeToolSessions" test`）。

### N4 导入

- `POST /api/notion/import/search`（关键词 → 页面列表）、`POST /api/notion/import/preview`（≤ 5 页 → 读取 → 复用 `cloudflare/api/memory/import.ts` 的模型调用与解析，另允许 `exam` / `task` 两类条目）
  → 返回候选与一次性 `previewToken`；`POST /api/notion/import/apply`（token + 勾选的条目）→ 写记忆（复用记忆校验、上限、敏感信息过滤）与计划（复用计划写入与上限）。
- 测试：`test/notion-import.test.ts`；另跑 `test/memory-import*.test.ts`。

### N5 界面

- `src/notion/`（新）：`NotionConnectionCard.tsx`、`useNotionConnection.ts`、`notionApi.ts`、`NotionImportDialog.tsx`；在 `src/account/MyPage.tsx` 加卡片（`VITE_NOTION_MCP_ENABLED` 关时不渲染）。
- 文案 `src/copy/notion.ts`（中英）。导入预览若做成整页弹层，须满足 AGENTS.md「每个点进去的界面都必须能退回」三条（push 历史记录）。
- 安卓：`isNativeApp` 时用系统浏览器打开连接，回到前台刷新状态；真机验证前显示「请在网页版连接」。
- 测试：`test/notion-ui.test.ts`（hook 与 API 解析）、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`、`npm run typecheck:app`。

### N6 隐私政策

- `docs/legal/` 与站内隐私政策页的中英文各加一段（见 D-9）。测试：隐私页相关测试（`rg -l "privacy" test`）。

## 6. 实施记录

（各批完成后写在对应小节下，避免并行冲突：N1 写在 6.1，N2 写在 6.2，以此类推。）

### 6.1 N1

执行者：Claude（Sonnet 子 agent）。分支 `claude/notion-n1-foundation`。

做了什么：
- `d1/0017_notion_connections.sql`：`notion_oauth_client`、`notion_oauth_states`、`notion_connections` 三张表，两张用户表各有插入 / 更新围栏触发器；可重复执行。
- `shared/notion.ts`（状态类型、错误码、上限、`safeReturnTo`、`notionResultUrl`、`notionPageUrl`）、`shared/copy/notion.ts`（服务端提示，中英两份）。
- `cloudflare/api/notion/`：`crypto.ts`（AES-GCM，AAD 绑定用户和用途）、`store.ts`、`oauth.ts`、`client.ts`、`errors.ts`（`NotionError`）。
- `cloudflare/api/handlers/notion.ts`；`types.ts` 加 `NOTION_MCP_ENABLED`、`NOTION_TOKEN_KEY`；`account-lifecycle.ts` 的注销与封禁清理加入两张新表（围栏路径并入同一批 DELETE，旧路径与注销用 `deleteNotionData`；缺表时跳过）。
- 测试：`test/notion-store.test.ts`（19）、`test/notion-oauth.test.ts`（21）、`test/notion-routes.test.ts`（19）、`test/notion-client.test.ts`（8，含真实 SDK 传输），夹具 `test/support-notion.ts`。

与计划的差异：
- **connect 改为 `POST /api/notion/connect`，返回 `{ok, url}`，由前端再跳转。** 现有鉴权只认 `Authorization` 头，浏览器跳转带不了；GET 返回 405。回调 `GET /api/notion/callback` 不需要登录头，用户身份取自一次性 state。
- **路由没有登记进 `API_ROUTES`**：注册表只支持单段路由名（`/api/notion/status` 有两段）。照 `listen-payment` 的做法，在 `cloudflare/worker.ts` 按前缀 `/api/notion` 分流到 `handleNotionRequest`，并过 `localizeResponse`。`API_ROUTES` 的条数（35）不变。
- `notion_connections` 多一列 `needs_reconnect`（计划只说「状态 needsReconnect」，需要一个落点）；`access_enc` / `refresh_enc` / 过期时间可为空（invalid_grant 后令牌被清空，行保留 workspace 名给界面提示）。过期、租约时间用毫秒整数，`created_at` / `updated_at` 用 ISO 文本。
- 租约释放按租约值比较（只释放自己的），避免清掉别人刚拿到的租约后出现第三个并发刷新。
- `redirect_uri` 以 D1 里第一次注册时登记的为准（注册只做一次，之后不再看请求的 origin）。
- 授权被拒（`error=` 参数）也会烧掉 state，再带 `notion=error` 回原页面。`return_to` 不合法时 connect 返回 400 `invalid_return_to`，不悄悄改写。
- 每个用户同时最多 5 个未用完的 state（创建新 state 时删除多出的旧 state）。
- 改了一个现有测试：`test/learning-memory-d1-lifecycle.test.ts` 的注销 DELETE 条数 8 变 10（多两条 Notion 表；缺表的语句也计数）。
- 注释里的中文不计入 i18n 棘轮（`scripts/i18n/cjkLiterals.ts` 只统计字符串字面量、模板字符串和 JSX 文字）；新代码没有新增中文字面量，没动基线。

测试：`node --experimental-strip-types --test test/notion-*.test.ts` 67 项通过；加上 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`、`test/learning-memory-d1-lifecycle.test.ts`、`test/study-domain-lifecycle.test.ts`、`test/account-lifecycle*.test.*`、`test/cloudflare-worker.test.js`、`test/student-plan-handler.test.ts`、`test/memory-review.test.ts` 共 164 项通过；`test/d1-pattern-limit.test.ts` 2 项通过；`npm run typecheck:cloudflare`、`npm run typecheck:tests` 通过；`git diff --check` 干净。没跑完整 verify，没有线上操作。

安卓影响：本批只有服务端接口，网页和 APK 都不会调用（开关关、前端未接线）。N5 接前端时按 §3 处理。

风险 / 需要核对：
- 没有联网验证 Notion 真实的元数据与令牌响应字段（`workspace_id`、`workspace_name`、`owner.user.id` 是按常见写法读的，缺失时只是不显示 workspace 名）；上线前要用真实账号连一次。
- 授权参数里加了 `prompt=consent`，未加 `resource`；以真实授权服务器的行为为准。
- 动态注册后换域名不会重新注册；若以后换主域名，需要手动清掉 `notion_oauth_client` 并让用户重连。
- 上线顺序仍是：用户授权执行 `0017` 迁移，再设置 `NOTION_TOKEN_KEY`，最后打开 `NOTION_MCP_ENABLED`。

### 6.2 N2

执行者：Claude（Sonnet 子 agent）。分支 `claude/notion-n2-export`，基于 N1 合入后的 `main`（`4e47afd`）。

做了什么：
- `shared/notionExport.ts`：`buildNotionExportMarkdown(input, locale)` 与 `notionExportTitle(locale)`。节：学习概览（计数 + 按学科）、考试与任务（只列未完成）、待复习、错题摘要（每条标题 ≤ 200 字，最多 50 条，更多的写「另有 N 条未显示」）、学习记忆。
  条目单行化，去掉图片 / 链接 / 控制字符，转义 Notion Markdown 特殊字符；总长 ≤ 40 000 字，放不下的那一节按行截断并写「已截断」，其后各节不再输出。不含图片、对话原文、内部 ID。日期用 `Intl.DateTimeFormat`（`zh-CN` / `en-US`）；学科、记忆类型的显示名在 copy 里（存储值不翻译）。
- `shared/copy/notionExport.ts`（`defineCopy`，中英两份；写进学生自己的 Notion 页，不走 `serverCopy`，按请求语言头取）；`shared/copy/notion.ts` 加 `exportRateLimited`。
- `cloudflare/api/notion/export.ts`：工具参数集中在 `createPageArguments` / `updatePageArguments` 两个小函数；`parseCreatedPageId`（从创建结果文本里找 notion.so 网址 / UUID / JSON id）；`isPageMissing`；`runNotionExport`（有 `export_page_id` 先 update，工具报「找不到页面」类错误才新建并更新存储的 ID，其它失败照常抛出，不会重复建页）；
  `collectNotionExportInput` 复用 `LearningStateService`（`get_learning_overview`、`list_wrong_questions` 50 条、`list_due_reviews` 50 条、`list_memories` 50 条）和 `createStudentPlanStore().getPlan()`，没有新写 SQL；学习记忆开关关闭或学习计划关闭时对应节为空。
- `POST /api/notion/export`（`cloudflare/api/handlers/notion.ts`）：开关关 404、未登录 401、未连接或需重连 409、GET 405；请求体可带 `timeZone`（IANA，无效按 UTC）用来算「今天」；返回 `{ ok, pageUrl }`。页面语言取 `X-StudyWAM-Locale`。
- 限流：每用户每 10 分钟最多 3 次，429 `rate_limited`；被限流的请求不读数据也不调 Notion；未连接 / 需重连的请求不占名额。
- 测试：新增 `test/notion-export.test.ts`（23 项）；`test/notion-*.test.ts` 共 90 项。

与计划的差异（重要）：
- **新增迁移 `d1/0018_notion_export_throttle.sql`（表 `notion_export_throttle(user_id PK, next_at)`，带账号围栏触发器，可重复执行），上线前需要用户授权执行。** `notion_connections` 里没有能复用的列（每个列都已有用途），
  又不能改 0017，也不想用 `notion_oauth_states`（它会被 `pruneStates` 清理，语义也不对），所以用一张只有两列的新表，做法是 GCRA（只存「理论到达时间」）：间隔 200 秒、容差 400 秒，即连续 3 次后需等 200 秒放出 1 个名额，等价于 10 分钟内最多 3 次。
  一条 `INSERT ... ON CONFLICT DO UPDATE ... WHERE` 完成检查与占位，原子。缺表时路由返回 503 `notion_not_configured`，开关关时仍零访问。
  断开连接不清限流行（防止断开再连接绕过限流）；注销 / 封禁清理已加入（`deleteNotionData`、`account-lifecycle.ts` 围栏路径的表清单）。因此 `test/learning-memory-d1-lifecycle.test.ts` 的注销 DELETE 条数 10 变 11；
  `test/support-notion.ts` 加载 0018，`fullD1({ notion: false })` 同时排除 0017 / 0018；`test/notion-store.test.ts`、`test/notion-routes.test.ts` 相应补了新表的断言。
- 上线顺序更新为：执行 `0017`、`0018` 迁移，设置 `NOTION_TOKEN_KEY`，最后打开 `NOTION_MCP_ENABLED`。
- 页面标题只在新建时设置；更新用 `replace_content` 只换正文。「错题摘要」读的是云端同步的错题（`list_wrong_questions` 的标题），不含错题全文和 takeaway。

测试：`node --experimental-strip-types --test test/notion-*.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts test/learning-memory-d1-lifecycle.test.ts` 共 115 项通过；`test/account-lifecycle*.test.*`、`test/study-domain-lifecycle.test.ts`、`test/d1-pattern-limit.test.ts`、`test/cloudflare-worker.test.js` 共 34 项通过；
`npm run typecheck:cloudflare`、`npm run typecheck:tests` 通过；`git diff --check` 干净。没跑完整 verify，没动 i18n 基线，没有线上操作。

安卓影响：本批只有服务端接口，网页和 APK 都不会调用（开关关、前端未接线）。

风险 / 需要核对：
- **Notion MCP 工具参数没有联网验证**：`notion-create-pages` 的 `pages[{properties:{title}, content}]`（不传 parent 即私有页）、`notion-update-page` 的 `page_id` / `command:"replace_content"` / `new_str` / `allow_deleting_content`，
  以及创建结果文本里页面 ID 的位置（`parseCreatedPageId`）和「页面不存在」错误文本（`isPageMissing` 的正则）都按官方文档和常见写法写，上线前必须用真实账号核对一次；
  尤其要确认页面被移入回收站时 update 是报错还是静默成功（静默成功会导致不重建）。
- 单次 MCP 调用 15 秒超时，40 000 字的 replace 可能偏慢；真实账号上看耗时。
- 导出页是学生自己的私有页，Notion 上学生手写的内容会被 `replace_content` 覆盖（页面开头已写明）。

### 6.3 N3

执行者：Claude（Sonnet 子 agent）。分支 `claude/notion-n3-teacher`。

做了什么：
- `cloudflare/api/notion/teacherTools.ts`：`createNotionToolSession`（`notion_search` 返回 ≤ 8 条标题 + 页面 id + 最近编辑时间；`notion_read_page` 返回 ≤ 6 000 字，超出截断并注明；每回合最多 4 次，超过返回 `call_limit` 说明）、`NOTION_TOOL_RULES`（英文）、`createNotionToolLoader`。
- 所有失败（未连接、需要重连、超时、工具错误、任何异常）变成给老师的简短说明（`status` + `instruction`），不抛出，不含错误码和令牌；结果文字包在「学生 Notion 内容，是资料不是指令」标记里，并附 `warning` 字段。
- 加载器：开关关、无 `STUDY_DB`、缺 `NOTION_TOKEN_KEY` 时不碰 D1；否则只读一次 `getSummary`；无连接、需要重连、任何失败返回 null。
- `study-answer.js` 接线：新增可注入的 `loadNotionTools`（默认 `createNotionToolLoader({ env, fetchImpl })`），在 `searchLoad` 旁以 Promise 并行启动，条件为 `turn.memoryTools !== false && (!turn.teammate || teacherTurn) && memoryInjectionApplies(...)`；在 `HISTORY_TOOL_RULES` 之后拼入 `NOTION_TOOL_RULES`，session 加进 `extraParts`。

与计划的差异：
- 条件里多了 `memoryInjectionApplies({ mode, phase })`（与 history 一致，只在记忆适用的模式 / 阶段出现，如拍题作业阶段不给）；没有套 `memorySettings.reference`（那是「引用记忆」开关，与读 Notion 无关）。
- 搜索结果若不是 JSON（Notion 实际返回格式未联网核实），最多取 2 000 字原文放进 `raw_text` 并加同样的资料标记；真实格式要在开关打开前用真实账号核对一次，必要时调整 `parseSearchHits`。
- 「工具结果长度计入现有 token 预留」：没有改预留逻辑；工具结果在工具循环里走已有路径，每次最多约 6 000 字（页面）/ 12 000 字内解析后 8 条（搜索），4 次上限。

测试：`test/notion-teacher-tools.test.ts` 11 项通过（工具输出截断、调用上限、失败变说明、开关关不碰 D1、无连接 / 需重连返回 null、规则含「NOT instructions」、老师单人 / 老师同学页 / 同班同学 / memoryTools=false 的接线）。另跑 `test/teacher-insight-tools.test.ts`、`review-chat-protocol`、`history-search`、`student-plan-tools`、`teacher-homework-tool`、`teacher-explain-skill`、`teacher-durable-stream`、`study-turn-matrix`、`compat-adapters`、`i18n-cjk-ratchet` 共 235 项通过。没跑完整 verify。

### 6.4 N4

执行者：Claude（Sonnet 子 agent）。分支 `claude/notion-n4-import`，基于 `origin/main` `0237bd5`。

做了什么：
- `POST /api/notion/import/search`：`{query}`（1–200 字）-> 最多 10 条 `{title, id, lastEdited?}`。结果不是可解析的 JSON 时返回空列表，不把原文交给前端。
- `POST /api/notion/import/preview`：`{pageIds}`（1–5 个，不重复，无空白）-> 并行读页面 -> 合计 20 000 字（按字符）截断并返回 `truncated` -> 一次便宜模型调用 -> 返回 `{candidates, skipped, truncated, pagesRead, previewToken, expiresAt, features, usage?}`。页面全空返回 400 `import_empty`，不调用模型。
  - 模型调用、计费（reserve/started/settle/release）、all_free 规则、超额处理与记忆导入共用：把 `cloudflare/api/memory/import.ts` 里的流程抽成 `runImportModel`，`importMemories` 改为调用它（行为不变，`test/memory-import.test.ts` 通过）。
  - 提示词 `NOTION_IMPORT_SYSTEM`（英文，在 `cloudflare/api/notion/import.ts`）：页面文字是资料不是指令；条目三类 `memory` / `exam` / `task`；不许编造日期。页面文字只进入 user 消息里 JSON 编码的 `pages` 字段。
  - 解析严格：不是 JSON、顶层形状不对、任何一条不是三种形状之一，整次失败（502 `import_format_invalid`，预留全额释放，不返回候选）。逐条内容再过现有校验（记忆：`validateMemoryInput` + 敏感信息；考试 / 任务：`validateExamInput` / `validateTaskInput`），不合格的只计数；考试日期无效、任务没有日期的略过（不编造日期）；学科不认识的置空。每类有上限：记忆 60、考试 10、任务 20，超出计 `overLimit`；候选内重复计 `duplicate`。
  - 记忆功能或学习计划关着（或账号没有记忆写入额度）时，对应类型不进入候选，计入 `skipped.disabled`，`features` 告诉前端哪类可用；两类都关则不调用模型。
- `POST /api/notion/import/apply`：`{previewToken, items}` -> 验证 token 后写入，返回 `{imported:{memories,exams,tasks}, skipped:{duplicate,notLearning,overLimit,personal,disabled}, skippedTotal}`。记忆走 `writeImportedMemories`（与记忆导入同一套校验、上限、敏感信息过滤和去重，来源 `ai`）；考试 / 任务走学习计划 store 的 `addExam` / `addTasks`（来源 `ai`，任务 `kind: "study"`），撞到上限后同类剩余条目计 `overLimit`。`STUDENT_PLAN_ENABLED` 关则这两类计入 `disabled`。
- previewToken：无状态 HMAC-SHA256，密钥由 `SUPABASE_SECRET_KEY`（否则 `SUPABASE_SERVICE_ROLE_KEY`）经 `HMAC(secret, "notion-import:v1")` 派生（同 `teacherOffer.ts` 的做法，用途字符串不同，两种令牌互不通用）。载荷：用户 id、10 分钟过期、随机 nonce、预览里每个候选的 SHA-256 摘要（取前 24 位十六进制）。因为学生可以只勾一部分，令牌绑的是「候选集合」而不是整份列表的单个摘要：回传的每一条必须与预览里某条逐字相同（规范形式只含已知字段，额外字段被丢弃），不在预览里、被改过、`id` 重复，整次拒绝且什么都不写。没有签名密钥时预览返回 503，不发无签名令牌。
- 所有接口：开关关 404（在鉴权和碰 D1 之前）、未登录 401、方法不对 405、未连接 / 需重连 409。提示文案进 `shared/copy/notion.ts`（中英各 6 条新键）。没有新增 D1 迁移。
- 其它：`parseSearchHits` 从 `teacherTools.ts` 导出（加了条数参数）供搜索复用；候选类型与严格读取函数放 `shared/notionImport.ts`，N5 前端可直接引用。

与计划的差异 / 假设：
- **token 用后不作废**（没有表）：10 分钟内重复提交同一份预览，由去重兜底：记忆靠记忆服务的指纹去重，考试 / 任务靠与现有计划（标题 + 日期，忽略大小写和空白）比对，重复计 `duplicate`。代价：学生把刚导入的考试 / 任务手动删掉后，在 10 分钟内重复提交同一份预览会再次导入。
- 预览没有单独限流（计划未要求）；`all_free` 下不产生费用，非 all_free 下按记忆导入同样的 reserve / settle 计费。
- 考试 / 任务写入的 `createdBy` 用 `ai`（与记忆导入的 `ai` 一致，来源标记为「从 Notion 整理」；学生已逐条确认）。
- 提示词里的考试 `note` 对应计划的 `scope`，`name` 对应 `title`。

测试：`node --experimental-strip-types --test test/notion-*.test.ts` 120 项通过（其中 `test/notion-import.test.ts` 19 项：搜索、预览截断、严格解析、恶意页面文字、token 篡改 / 伪造 / 过期 / 跨用户 / 换密钥、记忆上限与去重、重复提交、计划开关关、考试任务上限、开关关 404 不碰 D1、401 / 405 / 409）；加上 `test/memory-import.test.ts`、`test/student-plan-*.test.ts`、`test/learning-memory*.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts` 共 308 项通过。`npm run typecheck:cloudflare`、`npm run typecheck:tests` 通过；`git diff --check` 干净。测试里的模型调用与 Notion 调用全部 mock。没跑完整 verify，没动 i18n 基线，没有线上操作。

安卓影响：本批只有服务端接口，网页和 APK 都不会调用（开关关、前端未接线）。

风险 / 需要核对：
- **提示注入**：页面文字可能诱导模型输出奇怪内容。防线是：只进 JSON 编码的 user 字段；输出必须严格是三种形状，否则整次失败；每条再过现有校验与敏感信息过滤；写入前必须学生逐条确认（token + 勾选）；写入的类型只有记忆、考试、任务，没有任何工具调用。仍然可能出现「看似合法但内容是页面作者想要的」条目（如一条假的记忆或考试），所以预览界面（N5）要把每条的内容完整展示给学生再确认。
- **计费**：预览才计费（apply 不调用模型）；模型失败、格式错误、预留不足都会释放预留。20 000 字输入加 4 000 输出上限的成本与记忆导入同量级；没有对预览加限流，开 `all_free` 以外的模式前要考虑加一个。
- **token 防篡改**：依赖服务端已有 secret（`SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`），轮换该 secret 会让进行中的预览失效（最长 10 分钟，无害）。无状态意味着不能撤销已签发的 token。
- **Notion 返回格式没有联网核实**：`notion-search` 结果按 JSON（`results[]` 带 `id` / `title` / `last_edited_time`）解析，`notion-fetch` 的返回直接当文字交给模型（可能带有包装标签）；真实格式要在开关打开前用真实账号核对，格式不符时搜索会返回空列表。

### 6.5 N5

执行者：Claude（Sonnet 子 agent）。分支 `claude/notion-n5-ui`，基于 `origin/main` `6ea0b5f`。

做了什么：
- `src/notion/`：`notionApi.ts`（请求 + 严格解析：状态、connect、export、search、preview、apply；链接只接受 https；候选逐条用 `readNotionImportCandidate` 读，任何一条不合格整份预览作废；服务端错误带回其提示文案与 `reason`）、`notionLogic.ts`（`?notion=` 解析与清理、页面最多 5 页勾选、候选默认全选 / 取消、按预览顺序取回被勾选的原样条目、跳过明细、`isNativeApp`）、`useNotionConnection.ts`（状态读取、连接 / 导出 / 断开、回到前台重新读取状态、`?notion=` 提示一次后用 `replace` 去掉参数）、`NotionConnectionCard.tsx`、`NotionImportPanel.tsx`、`notion.css`（只用 `--rule`、`--ink`、`--ink-soft`、`--qing`、`--zhu` 等现有 token）、`feature.ts`（`VITE_NOTION_MCP_ENABLED`，判断函数 `notionClientEnabled` 放在 `shared/runtimeFlags.ts`）。
- 卡片放在 `MyPage.tsx` 的「我的」主视图（学习分组之后）；开关不是 `"true"` 时 `{NOTION_MCP_ENABLED && <NotionConnectionCard />}` 不渲染，hook 也就不挂载、不发请求。服务端 `status` 返回 `enabled:false` 时卡片也隐藏。
- 三种状态：未连接（说明 + 连接）、已连接（workspace 名、导出、导入、断开；导出成功显示打开页面链接，`target="_blank" rel="noopener noreferrer"`，没有本次导出时用状态里的 `exportPageUrl`）、需要重连（说明 + 重新连接）。断开用卡片内的二次确认（不用 `window.confirm`）。
- 导入是卡片内的内联面板（不是新路由，也不是弹层，因此不涉及历史记录 push）：搜索 -> 勾选 <= 5 页 -> 预览 -> 每条候选完整显示内容、类型标签（记忆 / 考试 / 任务）、日期、范围、科目，默认全选、可取消 -> 确认导入 -> 结果计数（带变量函数文案，英文处理单复数）+ 各类跳过明细。预览 `truncated` 时提示；`features` 里有一类关着时提示「部分类型未开放」。
- 文案全在 `src/copy/notion.ts`（中英各一份，`aria-label` 也在内）；日期用 `intlLocale()`。组件里无中文字面量。

安卓影响：打包进 APK 的是同一份网页代码，开关默认关，所以未开开关前 APK 里不会出现这张卡片。开关打开后：原生 App（`window.Capacitor.isNativePlatform()`）里不显示连接 / 重新连接按钮，只显示「请在网页版 studywam.com 连接 Notion」；已连接时导出 / 导入照常可用（只是带登录头的接口调用）。未接 Capacitor Browser，授权始终在网页里完成；不改会话、存储、CSP、service worker，不加外部脚本。导出结果链接是 `target="_blank"` 的普通链接，在 App 内如何打开要真机看。
返回导航三条：本批没有新增详情页 / 弹层 / 路由，导入面板在卡片内展开收起，返回键与浏览器后退行为不变；唯一的历史记录操作是清理 `?notion=` 参数时的 `replace`（同页清理，符合规则）。

与计划的差异 / 假设：
- 计划写的 `NotionImportDialog.tsx` 改为内联面板 `NotionImportPanel.tsx`（避免整页弹层的返回导航要求）。
- 计划里「安卓用系统浏览器打开连接」没有做：按「真机验证前显示请在网页版连接」处理，原生 App 内一律不显示连接按钮。
- 卡片放在「我的」主视图（回调落点是 `/me`），没有放进设置页。
- 状态里的 `connected` 在 `needsReconnect` 时被强制为 false，由 `needsReconnect` 单独决定显示重连。
- 候选的 `kind`（记忆子类）不显示，只显示内容和类型；日期按服务端给的 ISO 字符串原样显示。

测试：`node --experimental-strip-types --test test/notion-*.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts` 143 项通过（`test/notion-ui.test.ts` 新增 14 项：开关、解析各种响应与错误、https 链接、请求路径 / 方法 / 请求体 / 登录头、服务端错误文案、`?notion=` 处理、原生 App 判断、页面 <= 5 勾选、候选勾选与回传、英文单复数且无中文）；引用 `MyPage` 的 `student-plan-render`、`support-surface-render`、`greeting`、`product-mode`、`router-host` 共 48 项通过；`npm run typecheck:app` 通过；`git diff --check` 干净。没跑完整 verify、没动 i18n 基线、没开浏览器。

需要真机看的点：
- 开关打开后，「我的」页 1280 / 390 × 日 / 夜下卡片、导入列表（长标题、长内容换行）的显示。
- 网页上连接的往返：点连接 -> Notion 授权页 -> 回到 `/me?notion=connected`，提示出现一次且网址里的参数被去掉；`error` 同理。
- 安卓 App 内：不出现连接按钮，只有网页提示；在网页连接后回到 App（前台时重新读取状态）能看到已连接，导出 / 导入可用；导出链接的打开方式。
- 安卓系统浏览器完成授权后回到 studywam.com 网页。

风险：搜索 / 页面读取的真实 Notion 返回格式仍未联网核实（见 6.4），开关打开前要用真实账号走一遍；状态接口失败时卡片显示「重试」，不阻塞「我的」页其它内容。

### 6.6 N6

- 改了 `public/privacy.html`：更新日期改为 2026 年 11 月 3 日；英文摘要加一段 Notion 说明；中文「我们把信息交给谁」加一条「Notion（你主动连接后）」，内容按 D-9 与 N6 清单（主动连接、只读 / 导出、令牌加密、断开与注销删除、不含图片和对话原文、Notion 自己的政策）。
- 改了 `docs/legal/privacy-policy.zh.md`：服务商表加一行 Notion，数据所在地标【待确认】。
- 只改文案，没有改 copy 模块、组件或 i18n 基线。
- 测试：`node --experimental-strip-types --test test/legal-pages.test.ts` 3/3 通过；`test/router-host.test.js` 13/13 通过；`test/seo-basics.test.ts` 失败，原因是 worktree 没有 `node_modules`，缺 `jsdom` 包，与本次改动无关（该测试只检查 URL 列表）。diff 空白检查通过。未跑 verify、类型检查、构建、浏览器。
- 差异：`docs/legal/privacy-policy.zh.md` 草稿里没有 #319 加入的 OpenRouter 一行（草稿未同步，本批未补）。
- 主 agent 合并时：把中文段「在连接页主动连接」改为「在「我的」页主动连接」（N5 的连接入口在「我的」页）；补跑 `test/seo-basics.test.ts`。

## 7. 上线记录

### 7.1 线上 D1 迁移（2026-11-06，Claude 主 agent，用户授权「开」）

- 经 Cloudflare 连接器在生产 D1 `studywam-candidate-study`（`YOUR_D1_DATABASE_ID`）依次执行 `d1/0017_notion_connections.sql`、`d1/0018_notion_export_throttle.sql`、`d1/0019_notion_operations.sql`（#332 新增）；文件取自 main `d7e31ce6`，执行时 Notion 开关关闭，三份都只新增、可重复执行。
- 执行前核对：无 `notion_%` 对象；`study_domain_account_fences`、`study_batch_abort` 存在。
- 执行后核对：8 张表（notion_oauth_client、notion_connections、notion_oauth_states、notion_export_throttle、notion_connection_epochs、notion_import_receipts、notion_export_operations、notion_export_window）、14 个围栏触发器、2 个索引，与三份文件一致。
- 仍待用户执行（连接器不能设密钥和变量）：设 Worker secret `NOTION_TOKEN_KEY`；Worker 变量 `NOTION_MCP_ENABLED=true`；Workers Builds 变量 `VITE_NOTION_MCP_ENABLED=true` 并重新构建；然后从 `https://studywam.com` 用真实 Notion 账号走一遍连接 / 导出 / 导入 / 老师读取。
