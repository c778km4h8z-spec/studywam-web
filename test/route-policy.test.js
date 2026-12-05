import test from "node:test";
import assert from "node:assert/strict";
import { matchRoutes } from "react-router-dom";
import {
  ALIAS_ROUTES,
  CANONICAL_ROUTE_PATHS,
  FEATURE_LOCKED_NOTICE,
  UNKNOWN_ROUTE_REDIRECT_PATH,
  noticeForDeniedRoute,
  redirectPathForDeniedRoute,
  resolveRoutePath,
  routeTargetFor,
  shouldReplaceNavigation,
} from "../src/app/routePolicy.ts";
import {
  ROUTE_CONFIG,
  isAccountAreaTab,
  routeDefinitionForTab,
} from "../src/app/routeConfig.ts";
import { pathForTab, routeAccessForTab, tabForPath } from "../src/navigation.ts";

// 这张表就是 CanonicalPathRoutes 渲染的那张表，按同一组常量派生，
// 所以这里测到的是真正的 React Router 匹配结果，不是复制品。
const ROUTER_TABLE = [
  ...ALIAS_ROUTES.map((alias) => ({ path: alias.from, id: `alias:${alias.to}` })),
  { path: "/notebooks/:id", id: "canonical:/notebooks/:id" },
  ...CANONICAL_ROUTE_PATHS.map((path) => ({ path, id: `canonical:${path}` })),
  { path: "*", id: "unknown" },
];

function matchId(pathname) {
  const matches = matchRoutes(ROUTER_TABLE, pathname);
  return matches ? matches[matches.length - 1].route.id : null;
}

/** 复刻应用的导航语义：Router 是唯一写 URL 的一方，这里只是在内存里重放。 */
function createHistory(initialPath = "/") {
  const stack = [initialPath];
  let index = 0;
  return {
    get path() {
      return stack[index];
    },
    get entries() {
      return stack.slice();
    },
    navigate(tab, { replace = false } = {}) {
      const nextPath = pathForTab(tab);
      if (shouldReplaceNavigation(stack[index], tab, replace)) {
        stack[index] = nextPath;
        return;
      }
      stack.splice(index + 1);
      stack.push(nextPath);
      index = stack.length - 1;
    },
    back() {
      if (index > 0) index -= 1;
    },
    forward() {
      if (index < stack.length - 1) index += 1;
    },
  };
}

const CANONICAL_EXPECTATIONS = [
  ["/", "solve"],
  ["/chat", "chat"],
  ["/teammates", "teammates"],
  ["/explain", "explain"],
  ["/notebooks", "notebooks"],
  ["/review", "review"],
  ["/account", "mine"],
  ["/settings", "settings"],
  ["/subscription", "subscription"],
  ["/backup", "backup"],
  ["/history", "history"],
  ["/reports", "report"],
  ["/memory", "memory"],
  ["/admin", "admin"],
];

test("canonical route 一览没有增减，direct URL 各自匹配到自己且不需要重定向", () => {
  assert.deepEqual(
    CANONICAL_ROUTE_PATHS.slice().sort(),
    CANONICAL_EXPECTATIONS.map(([path]) => path).sort(),
  );
  for (const [path, tab] of CANONICAL_EXPECTATIONS) {
    assert.equal(matchId(path), `canonical:${path}`, `${path} 应该匹配自己`);
    const resolved = resolveRoutePath(path);
    assert.equal(resolved.tab, tab, `${path} 应该解析成 ${tab}`);
    assert.equal(resolved.canonicalPath, path);
    assert.equal(resolved.isCanonical, true, `${path} 不该再被重定向`);
  }
});

test("刷新就是重新解析一次同一个地址：解析没有隐藏状态", () => {
  for (const [path] of CANONICAL_EXPECTATIONS) {
    assert.deepEqual(resolveRoutePath(path), resolveRoutePath(path));
  }
});

test("legacy alias 全部由 Router 重定向到 canonical，并落在同一个页面", () => {
  const expected = {
    "/solve": "/",
    "/me": "/account",
    "/mine": "/account",
    "/report": "/reports",
    "/wrong-book": "/notebooks",
    "/mistakes": "/notebooks",
    "/wrongbook": "/notebooks",
    "/cards": "/notebooks",
    "/flashcards": "/notebooks",
  };
  const actual = Object.fromEntries(ALIAS_ROUTES.map((alias) => [alias.from, alias.to]));
  assert.deepEqual(actual, expected);
  for (const [from, to] of Object.entries(expected)) {
    assert.equal(matchId(from), `alias:${to}`, `${from} 应该命中 alias 路由`);
    const resolved = resolveRoutePath(from);
    assert.equal(resolved.canonicalPath, to);
    assert.equal(resolved.isCanonical, false, `${from} 必须被重定向`);
    // alias 那一帧渲染的已经是目标页面，不会闪错内容。
    assert.equal(resolved.tab, tabForPath(to));
  }
});

test("未知路径落到默认页，而不是白屏或 404", () => {
  for (const unknown of ["/nope", "/practice", "/wrong-book/extra", "/admin/secret"]) {
    assert.equal(matchId(unknown), "unknown");
    const resolved = resolveRoutePath(unknown);
    assert.equal(resolved.canonicalPath, UNKNOWN_ROUTE_REDIRECT_PATH);
    assert.equal(resolved.isCanonical, false);
  }
  assert.equal(UNKNOWN_ROUTE_REDIRECT_PATH, "/");
});

test("W07 只新增统一复习地址：没有 /practice，其他 canonical route 保持不变", () => {
  assert.equal(CANONICAL_ROUTE_PATHS.includes("/practice"), false);
  assert.equal(ROUTE_CONFIG.length, CANONICAL_EXPECTATIONS.length);
});

test("重定向保留 query 和 hash —— 一次性取码链接不能在取码页读到之前被抹掉", () => {
  const claim = { search: "?payment-claim=tok-123&order=ord-9", hash: "#top" };
  assert.deepEqual(routeTargetFor("/", claim), {
    pathname: "/",
    search: "?payment-claim=tok-123&order=ord-9",
    hash: "#top",
  });
  // alias 入口同样要带着 query 走。
  assert.deepEqual(routeTargetFor(resolveRoutePath("/mistakes").canonicalPath, claim), {
    pathname: "/notebooks",
    search: "?payment-claim=tok-123&order=ord-9",
    hash: "#top",
  });
  assert.deepEqual(routeTargetFor("/account"), { pathname: "/account", search: "", hash: "" });
});

test("尾斜杠等宽松写法仍然会被规范化成唯一地址", () => {
  const resolved = resolveRoutePath("/chat/");
  assert.equal(resolved.tab, "chat");
  assert.equal(resolved.canonicalPath, "/chat");
  assert.equal(resolved.isCanonical, false);
});

test("锁定的功能页跳订阅页并给出提示；all-free 下订阅页跳回我的且不提示", () => {
  const locked = routeAccessForTab("notebooks", {
    features: {},
    allFreeMode: false,
    permissionsReady: true,
    isAdmin: false,
    adminReady: true,
  });
  assert.equal(locked.allowed, false);
  assert.equal(locked.reason, "feature");
  assert.equal(redirectPathForDeniedRoute(locked.redirectTab), "/subscription");
  assert.equal(noticeForDeniedRoute(locked.reason), FEATURE_LOCKED_NOTICE);

  const allFree = routeAccessForTab("subscription", {
    features: {},
    allFreeMode: true,
    permissionsReady: true,
    isAdmin: false,
    adminReady: true,
  });
  assert.equal(allFree.allowed, false);
  assert.equal(allFree.reason, "product_mode");
  assert.equal(redirectPathForDeniedRoute(allFree.redirectTab), "/account");
  assert.equal(noticeForDeniedRoute(allFree.reason), "");

  // all-free 时功能页不再上锁。
  assert.equal(routeAccessForTab("notebooks", {
    features: {},
    allFreeMode: true,
    permissionsReady: true,
    isAdmin: false,
    adminReady: true,
  }).allowed, true);
});

test("/admin 由服务端判定的 isAdmin 决定，权限没回来之前不放行也不误跳", () => {
  const base = { features: {}, allFreeMode: false, permissionsReady: true };
  const denied = routeAccessForTab("admin", { ...base, isAdmin: false, adminReady: true });
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "admin");
  assert.equal(redirectPathForDeniedRoute(denied.redirectTab), "/account");

  assert.equal(routeAccessForTab("admin", { ...base, isAdmin: true, adminReady: true }).allowed, true);
  // 还没问到服务端时保持 pending：App 渲染“正在验证管理员权限……”，不抢先跳转。
  assert.equal(routeAccessForTab("admin", { ...base, isAdmin: false, adminReady: false }).allowed, true);
  assert.equal(routeDefinitionForTab("admin").requiresAdmin, true);
});

test("权益还没到位时不锁页：一次网络抖动不该把付费用户挡在外面", () => {
  const pending = routeAccessForTab("notebooks", {
    features: null,
    allFreeMode: false,
    permissionsReady: false,
    isAdmin: false,
    adminReady: true,
  });
  assert.equal(pending.allowed, true);
});

test("重复点击当前页不叠加 history entry", () => {
  const history = createHistory("/chat");
  assert.equal(shouldReplaceNavigation("/chat", "chat"), true);
  assert.equal(shouldReplaceNavigation("/chat", "notebooks"), false);
  assert.equal(shouldReplaceNavigation("/chat", "notebooks", true), true);

  history.navigate("chat");
  history.navigate("chat");
  assert.deepEqual(history.entries, ["/chat"]);
  assert.equal(history.path, "/chat");
});

test("/chat → /notebooks → /account 之后 back back forward forward 走回同一条路径", () => {
  const history = createHistory("/");
  history.navigate("chat");
  history.navigate("notebooks");
  history.navigate("mine");
  assert.deepEqual(history.entries, ["/", "/chat", "/notebooks", "/account"]);

  const seen = [];
  const record = () => {
    const tab = tabForPath(history.path);
    seen.push({
      path: history.path,
      tab,
      // 侧边栏和 dock 的选中态来自同一个判断，所以只需要记一次。
      accountNavActive: isAccountAreaTab(tab),
    });
  };

  record();
  history.back();
  record();
  history.back();
  record();
  history.forward();
  record();
  history.forward();
  record();

  assert.deepEqual(seen.map((step) => step.path), [
    "/account", "/notebooks", "/chat", "/notebooks", "/account",
  ]);
  assert.deepEqual(seen.map((step) => step.tab), [
    "mine", "notebooks", "chat", "notebooks", "mine",
  ]);
  assert.deepEqual(seen.map((step) => step.accountNavActive), [
    true, false, false, false, true,
  ]);
  // back/forward 不制造新条目。
  assert.deepEqual(history.entries, ["/", "/chat", "/notebooks", "/account"]);
});

test("账号子页仍然让“我的”保持选中，返回后回到我的这一格", () => {
  for (const tab of ["mine", "settings", "subscription", "backup", "history", "report"]) {
    assert.equal(isAccountAreaTab(tab), true, `${tab} 应该点亮“我的”`);
  }
  for (const tab of ["solve", "chat", "teammates", "explain", "notebooks", "admin"]) {
    assert.equal(isAccountAreaTab(tab), false, `${tab} 不该点亮“我的”`);
  }

  const history = createHistory("/account");
  history.navigate("backup");
  assert.deepEqual(history.entries, ["/account", "/backup"]);
  history.back();
  assert.equal(history.path, "/account");
  assert.equal(isAccountAreaTab(tabForPath(history.path)), true);
});
