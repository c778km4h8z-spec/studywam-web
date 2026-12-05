# App 源码护栏分类

2026-09-22。行号是第一批工作树的位置。只迁移对应断言的读取范围，不以扩大拼接掩盖 App 连接缺失。循环生成的断言按源代码调用点列出，其循环中的每个成员沿用同一保护范围。异步保存/删除等另做真实行为测试。

| 文件:行 | 断言 / 原意 | 读取范围 | 理由 |
|---|---|---|---|
| desktop-layout.test.ts:174 | assert.ok(block.length > 0, "找不到 sidebarSession 计算"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:175 | assert.doesNotMatch(block, /updatedAt\s*-\s*createdAt\|Date\.now\(\)\s*-/, "不得用墙钟差算学习时长"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:176 | assert.match(block, /activeDurationLabel\(solve\.activeDurationMs\)/, "侧边栏时长必须来自活动计时器"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:177 | assert.match(block, /durationLabel/, "应把有观测值的活动时长传给侧边栏"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:360 | assert.doesNotMatch(block, /totalTurns/, "旧的混合维度的字段不该再出现"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:363 | assert.doesNotMatch(await readAppHostSources(), /totalTurns/, "App 里不该再拼 totalTurns"); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| desktop-layout.test.ts:364 | assert.match(app, /problemsDone/, "应分别传题目维度"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| desktop-layout.test.ts:365 | assert.match(app, /problemsTotal/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| wrong-book-image-route-boundary.test.ts:127 | assert.doesNotMatch(code(source), /cloudWrongBookImages\|syncWrongBookCloudImages\|saveWrongBookImage/, \`${name} 不该直接碰云端图片\`); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| wrong-book-image-route-boundary.test.ts:128 | assert.doesNotMatch(code(source), /addEventListener\(\s*"online"/, \`${name} 不该自己注册 online 监听\`); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| router-host.test.js:91 | assert.doesNotMatch(source, /URLSearchParams\|searchParams\|params\.get\(/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:92 | assert.doesNotMatch(source, /payment-claim\|claimToken\|activationCode/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:149 | assert.doesNotMatch(code(app), /tab === "mine"\s*\?\s*<MyPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:150 | assert.doesNotMatch(code(app), /tab === "backup"[\s\S]*?<BackupPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:151 | assert.doesNotMatch(code(app), /tab === "subscription"[\s\S]*?<SubscriptionPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:152 | assert.doesNotMatch(code(app), /tab === "history"[\s\S]*?<HistoryPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:153 | assert.doesNotMatch(code(app), /tab === "report"[\s\S]*?<ReportPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:155 | assert.doesNotMatch(code(app), /<WrongBookPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:156 | assert.doesNotMatch(code(app), /<FlashcardsPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:157 | assert.doesNotMatch(code(app), /import WrongBookPage from/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:158 | assert.doesNotMatch(code(app), /import FlashcardsPage from/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:160 | assert.doesNotMatch(code(app), /<ChatPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:161 | assert.doesNotMatch(code(app), /<ExplainPage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:162 | assert.doesNotMatch(code(app), /import ChatPage from/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:163 | assert.doesNotMatch(code(app), /import ExplainPage from/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:165 | assert.doesNotMatch(code(app), /<SolvePage/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:166 | assert.doesNotMatch(code(app), /import SolvePage from/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:175 | await assert.rejects(read("../src/app/AppLegacyWorkspace.jsx"), "AppLegacyWorkspace 应该已经删除"); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:182 | assert.doesNotMatch(app, residue, \`App.jsx 不该再出现 ${residue}\`); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:186 | assert.equal((code(app).match(/<AppShell/g) \|\| []).length, 1); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:187 | assert.equal((code(app).match(/<RouteContent/g) \|\| []).length, 1); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:198 | assert.match(app, /const chatThread = useChatThread\(\{/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:199 | assert.match(app, /const explain = useExplainSession\(\{/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:202 | assert.doesNotMatch(code(source), /useChatThread\|useExplainSession\|useState/, \`${name} 不该自己持有 runtime\`); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:215 | assert.match(app, call); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:244 | assert.doesNotMatch(app, forbidden, \`App.jsx 不该再出现 ${forbidden}\`); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:256 | assert.match(app, /const tab = useRouteTab\(\);/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:257 | assert.match(app, /const navigateToTab = useTabNavigator\(\);/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:258 | assert.doesNotMatch(app, /const \[tab, setTab\] = useState/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:260 | assert.doesNotMatch(code(app), /setTab\(/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:261 | assert.doesNotMatch(code(app), /\btabRef\b/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| router-host.test.js:276 | assert.doesNotMatch(source, /"\/(chat\|cards\|account\|wrong-book\|subscription\|backup\|history\|reports\|admin)"/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| repository-contracts.test.js:42 | assert.match(app, /buildHistoryMessageRecordList/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:43 | assert.match(app, /persistHistoryMessageImages/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:44 | assert.match(app, /historyImageId\(/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:45 | assert.match(app, /dataUrlToBlob\(/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:46 | assert.match(app, /selectWrongBookImagesForPersistence/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:48 | assert.match(app, /addEntry: addManualWrongBookEntry,/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:49 | assert.match(app, /canStoreImages: true/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:50 | assert.match(app, /deleteWrongBookImages\(historyOwnerId, imageIds\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| repository-contracts.test.js:51 | assert.match(app, /deleteWrongBookImages\(historyOwnerId, newImageIds\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| product-mode.test.js:239 | assert.match(appSource, /const subscriptionRouteProps = \{/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| product-mode.test.js:240 | assert.doesNotMatch(appSource, /<SubscriptionPage/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| product-mode.test.js:241 | assert.doesNotMatch(await readAppHostSources(), /ModelPicker\|msc-desktop-model-picker/); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| solve-batch-lifecycle.test.ts:219 | assert.match(app, /defaultSolveSubject: DEFAULT_SOLVE_SUBJECT,/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| solve-batch-lifecycle.test.ts:220 | assert.match(app, /defaultSubject: DEFAULT_SUBJECT,/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| solve-batch-lifecycle.test.ts:222 | assert.match(app, /const solveSubject = solve\.conversation\.length > 0 \? solve\.activeSubject : subject;/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| solve-batch-lifecycle.test.ts:234 | assert.match(source, /previous\.includes\(id\) \? previous : \[\.\.\.previous, id\]/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:36 | assert.doesNotMatch(hostCode, new RegExp(declaration.replace(/[[\]]/g, "\\$&")), \`${declaration} 应该已经迁出 App\`); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| feature-runtime-ownership.test.ts:40 | assert.doesNotMatch(hostCode, new RegExp(\`\\b${ref}\\b\`), \`${ref} 应该已经迁出 App\`); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| feature-runtime-ownership.test.ts:54 | assert.equal((appCode.match(/historyType: HISTORY_TYPES\.chat/g) \|\| []).length, 1); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:55 | assert.equal((appCode.match(/historyType: HISTORY_TYPES\.solve/g) \|\| []).length, 1); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:57 | assert.doesNotMatch(appCode, /historyType: HISTORY_TYPES\.explain/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:58 | assert.match(app, /buildExplainHistorySession\(\{/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:63 | assert.match(app, /solve\.getActiveSessionId\(\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:64 | assert.match(app, /solve\.linkActiveSessionToEntry\(entryId, imageIds, subjectKey\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:65 | assert.match(app, /solve\.completeActiveSession\(\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:66 | assert.match(app, /solve\.renameActiveSession\(id, nextTitle\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:68 | assert.match(app, /explain\.renameActiveSession\(id, nextTitle\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:69 | assert.match(app, /explain\.resume\(\{ \.\.\.session, persistedMessageImageIds \}, restoredMessages\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:72 | assert.match(app, /chatThread\.resume\(\{ \.\.\.session, persistedMessageImageIds \}, restoredMessages(?: as [\w[\]]+)?\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:78 | assert.match(app, new RegExp(\`const ${props} = \\{\`), \`${props} 应该存在\`); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:80 | assert.ok((app.match(/^\s{4}actions: \{$/gm) \|\| []).length >= 5, "五个 route props 都应该有 actions"); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:82 | assert.doesNotMatch(hostCode, /createContext\|appActions\|AppContext/); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| feature-runtime-ownership.test.ts:87 | assert.match(app, /const tab = useRouteTab\(\);/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:88 | assert.match(app, /<RouteContent/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| feature-runtime-ownership.test.ts:89 | assert.doesNotMatch(hostCode, /AppLegacyWorkspace\|tabRef\|renderRouteContent/); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| feature-runtime-ownership.test.ts:99 | assert.doesNotMatch(source, /wrangler\|cloudflare\|\bQueues\b/i); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| study-api.test.js:47 | assert.match(app, /onRetry=\{retryEntitlement\}/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| nav-tabs.test.js:37 | assert.doesNotMatch(await readAppHostSources(), /ModelPicker\|msc-desktop-model-picker\|handleSolveModelChange\|handleChatModelChange\|handleExplainModelChange/); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| nav-tabs.test.js:44 | assert.doesNotMatch(source, /ModelPicker\|handleModelChange\|handleSolveModelChange\|handleChatModelChange\|handleExplainModelChange/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| nav-tabs.test.js:55 | assert.match(appSource, /paid: Boolean\(entitlement\?\.features\?\.aiCardGeneration\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| nav-tabs.test.js:56 | assert.match(appSource, /paid: Boolean\(entitlement\?\.features\?\.aiPracticeGeneration\)/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| nav-tabs.test.js:60 | assert.doesNotMatch(source, /PRACTICE_CREDIT_COST\|CARD_CREDIT_COST\|charged_credits\|消耗\s*\$?\{/); | readAppFile → readSource(迁出文件) | 当前实现仍在 App；第二/三批随对应实现搬迁，App 侧保留调用断言 |
| account-runtime-boundary.test.js:177 | assert.doesNotMatch(await readAppHostSources(), /createCloudStudySync/); | readAppHostSources | 整个宿主禁用重复 owner / 旧实现，搬迁后仍检查运行时目录 |
| account-runtime-boundary.test.js:190 | assert.doesNotMatch(app, /from "react-router-dom"/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |
| account-runtime-boundary.test.js:191 | assert.doesNotMatch(app, /<Routes[\s/>]\|<Route[\s/>]\|<BrowserRouter[\s/>]/); | readAppFile | 保护 App 路由宿主边界或装配调用；实现移出时另补精确文件读取 |

补充：wrong-book-delete-actions 的 VM 提取执行属于行为检查，随删除函数迁移到精确实现文件；notebook-picker 中新增的 App 断言随笔记本动作分组迁移。persistExplainHistory 的基础消息 id 反向断言必须改读完整的持久化文件，禁止空切片通过。

第三批落点：App 宿主范围现在包括 `src/app/runtime/` 递归目录及 8 个按所属功能存放的 App 动作 hook（精确名单在 `test/helpers/appSources.ts`）。合法会话 owner 不在负向扫描范围内。路由正向断言同时检查 App builder 调用和对应 route 文件；历史 writer / 删除 / 备份断言读取精确迁出模块；讲题基础消息 id 检查整个 writer 文件，不能依靠空切片通过。
