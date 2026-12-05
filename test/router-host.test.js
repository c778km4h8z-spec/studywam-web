import { readAppFile, readAppHostSources } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (relative) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const [
  main,
  appRouter,
  routePages,
  routeGuards,
  routePolicy,
  app,
  appShell,
  packageJson,
  viteConfig,
  wranglerConfig,
  wrongBookRoute,
  cardsRoute,
  routeContent,
  reviewRoute,
  chatRoute,
  explainRoute,
  solveRoute,
  lazyRoutes,
] = await Promise.all([
    read("../src/main.tsx"),
    read("../src/app/AppRouter.tsx"),
    read("../src/app/routePages.tsx"),
    read("../src/app/routeGuards.tsx"),
    read("../src/app/routePolicy.ts"),
    readAppFile(),
    read("../src/app/AppShell.tsx"),
    read("../package.json"),
    read("../vite.config.js"),
    read("../wrangler.jsonc"),
    read("../src/wrongBook/WrongBookRoute.tsx"),
    read("../src/flashcards/CardsRoute.tsx"),
    read("../src/app/RouteContent.tsx"),
    read("../src/review/ReviewRoute.tsx"),
    read("../src/chat/ChatRoute.tsx"),
    read("../src/explain/ExplainRoute.tsx"),
    read("../src/solve/SolveRoute.tsx"),
    read("../src/app/lazyRoutes.ts"),
  ]);

test("React Router 是唯一新增的 routing 依赖", () => {
  const manifest = JSON.parse(packageJson);
  assert.ok(manifest.dependencies["react-router-dom"], "缺少 react-router-dom");
  for (const forbidden of [
    "next",
    "@tanstack/react-router",
    "@tanstack/router",
    "zustand",
    "redux",
    "@reduxjs/toolkit",
    "wouter",
  ]) {
    assert.equal(manifest.dependencies[forbidden], undefined, `不该引入 ${forbidden}`);
    assert.equal(manifest.devDependencies[forbidden], undefined, `不该引入 ${forbidden}`);
  }
});

test("BrowserRouter 挂在 Suspense 之内、AppEntry 之外，AuthProvider 仍在最外层", () => {
  assert.match(main, /<BrowserRouter>\s*<AppEntry \/>\s*<\/BrowserRouter>/);
  assert.match(main, /<Suspense fallback=\{<RouteLoading \/>\}>\s*<BrowserRouter>/s);
  assert.match(main, /<AuthProvider>\s*<AppErrorBoundary>/s);
  assert.ok(
    main.indexOf("<AuthProvider>") < main.indexOf("<BrowserRouter>"),
    "AuthProvider 必须在 BrowserRouter 外层",
  );
});

test("PaymentClaim 仍在普通应用 route 之前处理，且 query 不会被提前清掉", () => {
  // 取码判断来自进入时的原始 URL，并且排在 loading / 登录判断之前。
  assert.match(main, /const isClaimPage = params\.has\("payment-claim"\);/);
  const claimIndex = main.indexOf("if (isClaimPage) return <PaymentClaimPage />;");
  assert.ok(claimIndex > 0, "缺少取码页分支");
  assert.ok(claimIndex < main.indexOf("if (loading)"), "取码页必须排在 loading 之前");
  assert.ok(claimIndex < main.indexOf("if (!session)"), "取码页必须排在登录判断之前");
  // 入口规范化只发 <Navigate replace>，并且带着 search / hash 一起走。
  assert.match(routeGuards, /<Navigate to=\{routeTargetFor\(to, \{ \.\.\.location,/);
  assert.match(routePolicy, /search: location\.search \|\| "",/);
  assert.match(routePolicy, /hash: location\.hash \|\| "",/);
  // Router 层既不读取也不搬运激活码，它只是原样带着 query 走。
  for (const source of [code(routeGuards), code(appRouter)]) {
    assert.doesNotMatch(source, /URLSearchParams|searchParams|params\.get\(/);
    assert.doesNotMatch(source, /payment-claim|claimToken|activationCode/);
  }
});

test("AccountAccessGate 仍在 account runtime 外层，三层都按 session.user.id 重建", () => {
  assert.match(
    main,
    /<AccountAccessGate key=\{session\.user\.id\}>\s*<AccountRuntimeProviders key=\{session\.user\.id\}>\s*\{HELP_CENTER_ENABLED \? <HelpOnboardingProvider key=\{session\.user\.id\} userId=\{session\.user\.id\}>\s*<AppRouter key=\{session\.user\.id\} \/>\s*<\/HelpOnboardingProvider> : <AppRouter key=\{session\.user\.id\} \/>\}\s*<\/AccountRuntimeProviders>\s*<\/AccountAccessGate>/,
  );
  assert.ok(
    main.indexOf("<AccountAccessGate") < main.indexOf("<AccountRuntimeProviders"),
    "AccountAccessGate 必须包在 AccountRuntimeProviders 外面",
  );
});

test("每个页面都由独立 Router route mount，App 只是它们上面的 runtime host", () => {
  assert.match(appRouter, /<RouteAccessGuard \/>/);
  assert.match(appRouter, /<App \/>/);
  assert.match(routeContent, /const ACCOUNT_ROUTE_PATH = pathForTab\("mine"\);/);
  assert.match(routeContent, /const SETTINGS_ROUTE_PATH = pathForTab\("settings"\);/);
  assert.match(routeContent, /const BACKUP_ROUTE_PATH = pathForTab\("backup"\);/);
  assert.match(routeContent, /const SUBSCRIPTION_ROUTE_PATH = pathForTab\("subscription"\);/);
  assert.match(routeContent, /const HISTORY_ROUTE_PATH = pathForTab\("history"\);/);
  assert.match(routeContent, /const REPORTS_ROUTE_PATH = pathForTab\("report"\);/);
  assert.match(routeContent, /const MEMORY_ROUTE_PATH = pathForTab\("memory"\);/);
  assert.match(routeContent, /const NOTEBOOKS_ROUTE_PATH = pathForTab\("notebooks"\);/);
  assert.match(routeContent, /const REVIEW_ROUTE_PATH = pathForTab\("review"\);/);
  assert.match(routeContent, /const CHAT_ROUTE_PATH = pathForTab\("chat"\);/);
  assert.match(routeContent, /const EXPLAIN_ROUTE_PATH = pathForTab\("explain"\);/);
  assert.match(routeContent, /const SOLVE_ROUTE_PATH = pathForTab\("solve"\);/);
  assert.match(routeContent, /<Route path=\{NOTEBOOKS_ROUTE_PATH\} element=\{<NotebookRoute \{\.\.\.runtime\.notebooks\} \/>} \/>/);
  assert.match(routeContent, /<Route path=\{`\$\{NOTEBOOKS_ROUTE_PATH\}\/\:id`} element=\{<NotebookRoute \{\.\.\.runtime\.notebooks\} \/>} \/>/);
  // 旧错题和卡片视图保留为书本内的两个内容段，不再占用独立路由。
  // 做题页之外的学习页按需加载（lazyRoutes.ts），仍由 RouteContent 的独立 route 挂载。
  assert.match(routeContent, /import \{ ChatRoute, ExplainRoute, NotebookRoute, ReviewRoute \} from "\.\/lazyRoutes\.ts";/);
  assert.match(routeContent, /const TEAMMATES_ROUTE_PATH = pathForTab\("teammates"\);/);
  assert.match(lazyRoutes, /import\("\.\.\/teammates\/TeammatesPage\.tsx"\)/);
  assert.match(lazyRoutes, /import\("\.\.\/notebooks\/NotebookRoute\.tsx"\)/);
  assert.match(wrongBookRoute, /export default function WrongBookRoute\(\{ actions, \.\.\.props \}/);
  assert.match(cardsRoute, /export default function CardsRoute\(\{ actions, \.\.\.props \}/);
  assert.match(lazyRoutes, /import\("\.\.\/review\/ReviewRoute\.tsx"\)/);
  assert.match(reviewRoute, /export default function ReviewRoute\(props(?::\s*ReviewRouteProps)?\)/);
  assert.match(lazyRoutes, /import\("\.\.\/chat\/ChatRoute\.tsx"\)/);
  assert.match(lazyRoutes, /import\("\.\.\/explain\/ExplainRoute\.tsx"\)/);
  assert.match(chatRoute, /export default function ChatRoute\(\{ actions, \.\.\.props \}/);
  assert.match(explainRoute, /export default function ExplainRoute\(\{ actions, \.\.\.props \}/);
  // F20 H1：「/」渲染主页（老师对话 + 队友列表）；SolveRoute 只作为类型留在这里，由 HomePage 渲染。
  assert.match(routeContent, /import HomePage from "\.\.\/home\/HomePage\.tsx";/);
  assert.match(routeContent, /import type SolveRoute from "\.\.\/solve\/SolveRoute\.tsx";/);
  assert.match(routeContent, /<Route path=\{SOLVE_ROUTE_PATH\} element=\{<HomePage solve=\{runtime\.solve\} onTeacherVisibleChange=\{runtime\.onTeacherVisibleChange\} \/>\} \/>/);
  // /teammates 转到 /，查询串和 hash 一起带走（邀请链接、?with=）。
  assert.match(routeContent, /<Route path=\{TEAMMATES_ROUTE_PATH\} element=\{<TeammatesRedirect \/>\} \/>/);
  assert.match(routeContent, /<Navigate to=\{\{ pathname: SOLVE_ROUTE_PATH, search, hash \}\} replace \/>/);
  assert.match(solveRoute, /export default function SolveRoute\(\{ actions, \.\.\.props \}/);
  assert.match(routePages, /export function AccountRoute\(props(?::\s*RouteProps)?\)/);
  assert.match(routePages, /export function BackupRoute\(\{ onBack, \.\.\.props \}(?::\s*BackRouteProps)?\)/);
  assert.match(routePages, /export function SubscriptionRoute\(\{ onBack, \.\.\.props \}(?::\s*BackRouteProps)?\)/);
  assert.match(routePages, /export function MemoryRoute\(\{ onBack, \.\.\.props \}(?::\s*BackRouteProps)?\)/);
  assert.match(routePages, /export function HistoryRoute\(\{ onBack, \.\.\.props \}(?::\s*BackRouteProps)?\)/);
  assert.match(routePages, /export function ReportsRoute\(\{ onBack, \.\.\.props \}: ReportsRouteProps\)/);
  assert.match(routePages, /const \[reportScienceView, setReportScienceView\] = useState\(false\);/);
  assert.match(routePages, /const \[showAllTopicTypes, setShowAllTopicTypes\] = useState\(false\);/);
  assert.match(routePages, /const \[showAllReasonDetails, setShowAllReasonDetails\] = useState\(false\);/);
  // App 把 runtime 直接交给 route 表，中间不再隔一层 render callback。
  assert.match(
    app,
    /<RouteContent\s*runtime=\{\{\s*account:\s*accountRouteProps,\s*backup:\s*backupRouteProps,\s*subscription:\s*subscriptionRouteProps,\s*history:\s*historyRouteProps,\s*report:\s*reportRouteProps,\s*memory:\s*memoryRouteProps,\s*notebooks:\s*notebookRouteProps,\s*review:\s*reviewRouteProps,\s*chat:\s*chatRouteProps,\s*explain:\s*explainRouteProps,\s*solve:\s*solveRouteProps,\s*onTeacherVisibleChange:\s*setTeacherVisible,\s*\}\}/s,
  );
  assert.doesNotMatch(code(app), /tab === "mine"\s*\?\s*<MyPage/);
  assert.doesNotMatch(code(app), /tab === "backup"[\s\S]*?<BackupPage/);
  assert.doesNotMatch(code(app), /tab === "subscription"[\s\S]*?<SubscriptionPage/);
  assert.doesNotMatch(code(app), /tab === "history"[\s\S]*?<HistoryPage/);
  assert.doesNotMatch(code(app), /tab === "report"[\s\S]*?<ReportPage/);
  // Phase 5：错题本和学习卡片不能同时存在 route 实例和 legacy 实例。
  assert.doesNotMatch(code(app), /<WrongBookPage/);
  assert.doesNotMatch(code(app), /<FlashcardsPage/);
  assert.doesNotMatch(code(app), /import WrongBookPage from/);
  assert.doesNotMatch(code(app), /import FlashcardsPage from/);
  // Phase 6：聊天和讲题检查同样不能同时存在 route 实例和 legacy 实例。
  assert.doesNotMatch(code(app), /<ChatPage/);
  assert.doesNotMatch(code(app), /<ExplainPage/);
  assert.doesNotMatch(code(app), /import ChatPage from/);
  assert.doesNotMatch(code(app), /import ExplainPage from/);
  // Phase 7：做题页同样不能同时存在 route 实例和 legacy 实例。
  assert.doesNotMatch(code(app), /<SolvePage/);
  assert.doesNotMatch(code(app), /import SolvePage from/);
  // route guard 只做 UX 拦截，不认识任何具体页面。
  for (const page of ["SolvePage", "ChatPage", "ExplainPage", "WrongBookPage", "FlashcardsPage"]) {
    assert.doesNotMatch(code(routeGuards), new RegExp(page), `${page} 不该出现在 route guard 里`);
  }
});

test("Phase 8：迁移期的 compatibility layer 已经整体移除", async () => {
  // legacy host 本身连同它的 tab 分支一起消失了。
  await assert.rejects(read("../src/app/AppLegacyWorkspace.jsx"), "AppLegacyWorkspace 应该已经删除");
  for (const residue of [
    /AppLegacyWorkspace/,
    /tabRef/,
    /renderRouteContent/,
    /tab === "(mine|backup|subscription|history|report|log|cards|chat|solve|explain)"\s*\?\s*null/,
  ]) {
    assert.doesNotMatch(app, residue, `App.jsx 不该再出现 ${residue}`);
    assert.doesNotMatch(appRouter, residue, `AppRouter.jsx 不该再出现 ${residue}`);
  }
  // route 表只有一份，也没有第二个 shell。
  assert.equal((code(app).match(/<AppShell/g) || []).length, 1);
  assert.equal((code(app).match(/<RouteContent/g) || []).length, 1);
  assert.doesNotMatch(code(appRouter), /<Routes>|<Route /);
  // 权益或新鲜书本准入还没回来时仍然显示同一个可重试 loading。
  assert.match(
    app,
    /\{tab !== "help" && \(!entitlement \|\| notebookAdmissionPending\) \? \(\s*<EntitlementLoading error=\{entitlementLoadError\} onRetry=\{retryEntitlement\} \/>\s*\) : tab !== "help" && !ready \? \(/,
  );
});

test("Chat / Explain 的 runtime 活在 route 之上，不随 route 卸载", () => {
  // 两份 runtime 都由 App 这一层持有：route 只是视图。
  assert.match(app, /const chatThread = useChatThread\(\{/);
  assert.match(app, /const explain = useExplainSession\(\{/);
  // route 组件自己不得再建一份 runtime，否则离开页面会丢会话。
  for (const [name, source] of [["ChatRoute", chatRoute], ["ExplainRoute", explainRoute]]) {
    assert.doesNotMatch(code(source), /useChatThread|useExplainSession|useState/, `${name} 不该自己持有 runtime`);
  }
});

test("每个 feature 的 runtime 都活在 route 之上，且只有一个 owner", () => {
  // 四份 runtime 都由 App 这一层持有：route 只是视图。
  // F20 H5b：查找错题成了老师的工具，结果挂在老师回复上，不再有单独的批量检查 controller。
  for (const call of [
    /const chatThread = useChatThread\(\{/,
    /const explain = useExplainSession\(\{/,
    /const questionQueue = useQuestionQueue\(\);/,
    /const solve = useSolveSession\(\{/,
  ]) {
    assert.match(app, call);
  }
  assert.doesNotMatch(code(app), /useBatchCheckController/);
  // 每个 hook 只被调用一次，不会出现第二份 controller / 第二份轮询。
  for (const hook of ["useChatThread", "useExplainSession", "useQuestionQueue", "useSolveSession"]) {
    assert.equal(
      (code(app).match(new RegExp(`${hook}\\(`, "g")) || []).length,
      1,
      `${hook} 只能有一个调用点`,
    );
  }
  // route 组件自己不得再建一份 runtime。
  for (const [name, source] of [["ChatRoute", chatRoute], ["ExplainRoute", explainRoute], ["SolveRoute", solveRoute]]) {
    assert.doesNotMatch(
      code(source),
      /useChatThread|useExplainSession|useSolveSession|useBatchCheckController|useQuestionQueue|useState|useEffect/,
      `${name} 不该自己持有 runtime`,
    );
  }
  // 也没有偷偷多出一个 /practice。
  assert.doesNotMatch(code(appRouter), /PRACTICE_ROUTE_PATH|"\/practice"/);
});

test("URL 只有一个写入方：App 不再写 history，也不再监听 popstate", () => {
  for (const forbidden of [
    /window\.history\.pushState/,
    /window\.history\.replaceState/,
    /addEventListener\("popstate"/,
    /window\.location\.pathname/,
  ]) {
    assert.doesNotMatch(app, forbidden, `App.jsx 不该再出现 ${forbidden}`);
  }
  // 入口规范化整个交给 Router：main.jsx 不再自己解析地址或改写 history 做导航。
  assert.match(main, /<CanonicalPathRoutes \/>/);
  assert.doesNotMatch(main, /pathForTab|tabForPath|initialTabForPath|isKnownPath/);
  assert.doesNotMatch(main, /window\.history\.pushState/);
  // main.jsx 里仅剩的一处 replaceState 是敏感参数清理，不是应用内导航。
  assert.match(main, /params\.has\("payment-admin"\)/);
  assert.equal((main.match(/history\.replaceState/g) || []).length, 1);
});

test("tab 由 Router location 推导，方向是单向的", () => {
  assert.match(app, /const tab = useRouteTab\(\);/);
  assert.match(app, /const navigateToTab = useTabNavigator\(\);/);
  assert.doesNotMatch(app, /const \[tab, setTab\] = useState/);
  // 没有反向同步：App 不写 tab，也不再保留一份 tab 镜像。
  assert.doesNotMatch(code(app), /setTab\(/);
  assert.doesNotMatch(code(app), /\btabRef\b/);
  assert.match(routeGuards, /export function useRouteTab\(\): AppTab \{\s*const \{ pathname \} = useLocation\(\);\s*return tabForPath\(pathname\);/);
});

test("routeConfig 仍是唯一的 path 表：Router 和两处导航都不自带路径字面量", () => {
  assert.match(routePolicy, /ROUTE_CONFIG\.map\(\(route\) => route\.path\)/);
  assert.match(routePolicy, /route\.aliases \|\| \[\]/);
  assert.match(routeGuards, /ALIAS_ROUTES\.map/);
  assert.match(routeGuards, /CANONICAL_ROUTE_PATHS\.map/);
  // 侧边栏和抽屉 共用同一个 route config 和同一个选中判断。
  assert.match(appShell, /PRIMARY_NAV_ITEMS\.map/);
  // 两处导航都通过 routeConfig 的统一归属解析深链，而不是只对 account
  // 子页做特殊判断；否则 /chat、/wrong-book、/cards 会失去主入口高亮。
  assert.equal(appShell.match(/primaryTabForRoute\(tab\)/g)?.length, 1);
  for (const source of [code(appShell), code(appRouter), code(routeContent)]) {
    assert.doesNotMatch(source, /"\/(chat|cards|account|wrong-book|subscription|backup|history|reports|admin)"/);
  }
});

test("client route guard 只是 UX 拦截，授权仍然在服务端", () => {
  assert.match(routeGuards, /UX gate only/);
  // admin 的判断来自 EntitlementProvider 的服务端状态，不是本地推断。
  assert.match(routeGuards, /isAdmin,\s*isAdminReady,/);
  assert.doesNotMatch(routeGuards, /localStorage|sessionStorage/);
  assert.doesNotMatch(routePolicy, /localStorage|sessionStorage/);
});

test("PWA 与 SPA fallback 策略没有被 Router 改动", () => {
  assert.match(viteConfig, /registerType: "autoUpdate"/);
  assert.match(viteConfig, /injectRegister: false/);
  assert.match(viteConfig, /pwaRecoveryPlugin\(\)/);
  assert.match(viteConfig, /manifest: false/);
  assert.match(viteConfig, /skipWaiting: true/);
  assert.match(viteConfig, /clientsClaim: false/);
  assert.match(viteConfig, /runtimeCaching: \[\]/);
  assert.match(viteConfig, /navigateFallbackDenylist:/);
  assert.match(viteConfig, /\/\^\\\/api\\\//);
  assert.match(viteConfig, /\/\^\\\/oauth\\\//);
  assert.match(viteConfig, /\/\^\\\/\\\.well-known\\\//);
  const denylistSource = viteConfig.match(/navigateFallbackDenylist:\s*\[([\s\S]*?)^\s*\],/m)?.[1];
  assert.ok(denylistSource, "缺少 NavigationRoute denylist");
  const denylist = denylistSource
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter((line) => line.startsWith("/"))
    .map((literal) => {
      const closingSlash = literal.lastIndexOf("/");
      return new RegExp(literal.slice(1, closingSlash), literal.slice(closingSlash + 1));
    });
  for (const path of [
    "/api/notion/callback",
    "/api/notion/callback?code=sample&state=sample",
    "/oauth/authorize",
    "/oauth/token",
    "/oauth/revoke-all",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
  ]) {
    assert.ok(denylist.some((pattern) => pattern.test(path)), `${path} 必须绕过 SPA fallback`);
  }
  assert.ok(!denylist.some((pattern) => pattern.test("/account")), "/account 应由 SPA fallback 处理");
  assert.match(viteConfig, /\/\^\\\/\\\.netlify\\\/functions\\\//);
  assert.match(viteConfig, /\/\^\\\/privacy\(\?:\\\.html\)\?\(\?:\[\/\?\]\|\$\)\//);
  assert.match(viteConfig, /\/\^\\\/terms\(\?:\\\.html\)\?\(\?:\[\/\?\]\|\$\)\//);
  // deep link 刷新仍然回到 SPA entry。
  assert.match(wranglerConfig, /"not_found_handling": "single-page-application"/);
});
