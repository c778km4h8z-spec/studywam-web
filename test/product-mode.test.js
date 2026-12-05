import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PRODUCT_MODES,
  normalizeProductMode,
  publicProductModeState,
} from "../shared/productMode.ts";
import { createAppSettingsHandler } from "../cloudflare/compat/app-settings.ts";
import { createUsageHandler } from "../cloudflare/compat/check-usage.js";
import { createAskClaudeHandler } from "../cloudflare/compat/ask-claude.js";
import { createCloudBackupHandler as nativeCloudBackupFactory } from "../cloudflare/api/handlers/cloud-backup.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
import { createManualPaymentHandler } from "../cloudflare/compat/manual-payment.js";

process.env.DEEPSEEK_API_KEY = "test-deepseek-key";

function bodyOf(response) {
  return JSON.parse(response.body);
}

function post(body) {
  return {
    httpMethod: "POST",
    headers: { authorization: "Bearer test-token" },
    body: JSON.stringify(body),
  };
}

test("全站模式打开后全部免费，关闭后恢复原免费套餐", async () => {
  let mode = PRODUCT_MODES.allFree;
  let rpcCalls = 0;
  const paidOnlyCalls = [];
  const originalEntitlement = {
    free_limit: 3,
    used_count: 1,
    unlocked: false,
    plan_key: "free",
    quota_limit: 3,
    quota_used: 1,
    model_usage: {},
  };
  const client = {
    from(table) {
      if (table === "payment_orders") {
        paidOnlyCalls.push(table);
        return {
          select() { return this; },
          eq() { return this; },
          not() { return this; },
          limit() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      }
      assert.equal(table, "usage_entitlements");
      paidOnlyCalls.push(table);
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: originalEntitlement, error: null }; },
      };
    },
    rpc(name) {
      if (name === "max_gift_project_entitlement") return { abortSignal: async () => ({ data: originalEntitlement, error: null }) };
      rpcCalls += 1;
      throw new Error("全免费 peek 不应扣额度");
    },
  };
  const handler = createUsageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: "user-1" }),
    unlimitedMode: false,
    getProductMode: async () => mode,
  });

  const allFree = bodyOf(await handler(post({ peek: true, modelKey: "default" })));
  assert.equal(allFree.productMode, PRODUCT_MODES.allFree);
  assert.equal(allFree.accessMode, "site_free");
  for (const key of ["basePlanKey", "currentPlanKey", "storedPlanKey", "effectivePlanKey", "planKey"]) assert.equal(allFree[key], "max", key);
  assert.equal(allFree.quotaLimit, null);
  assert.equal(allFree.quota.limit, null);
  assert.equal(allFree.quota.remaining, null);
  assert.deepEqual(allFree.allowedModels, ["default"]);
  assert.equal(allFree.features.wrongBook, true);
  assert.equal(allFree.features.cloudBackup, true);
  assert.equal(allFree.canUploadImages, true);
  assert.equal(allFree.canStoreWrongBookImages, true);
  assert.equal(rpcCalls, 0);
  assert.deepEqual(paidOnlyCalls, [], "all-free 不应读取付费权益或预支订单");

  mode = PRODUCT_MODES.subscriptions;
  const restored = bodyOf(await handler(post({ peek: true, modelKey: "default" })));
  assert.equal(restored.productMode, PRODUCT_MODES.subscriptions);
  assert.equal(restored.planKey, "free");
  assert.equal(restored.quotaLimit, 3);
  assert.equal(restored.quotaUsed, 1);
  assert.equal(restored.features.wrongBook, false);
  assert.equal(restored.features.cloudBackup, true, "Text cloud sync is free (2026-10-17)");
  assert.equal(restored.features.wrongBook, false);
  assert.deepEqual(
    paidOnlyCalls.sort(),
    ["payment_orders", "usage_entitlements"],
    "paid mode 应读取两条 effective entitlement 数据源",
  );
});

test("管理员接口只能写入白名单模式，并可双向切换", async () => {
  let storedMode = PRODUCT_MODES.subscriptions;
  const handler = createAppSettingsHandler({
    getClient: () => ({}),
    requireAdmin: async () => ({ id: "admin-1" }),
    getMode: async () => storedMode,
    setMode: async (_client, nextMode) => {
      storedMode = nextMode;
      return storedMode;
    },
  });

  const enabled = bodyOf(await handler(post({ action: "setProductMode", mode: "all_free" })));
  assert.equal(enabled.mode, PRODUCT_MODES.allFree);
  assert.equal(enabled.allFree, true);
  assert.equal(enabled.subscriptionsVisible, false);

  const disabled = bodyOf(await handler(post({ action: "setProductMode", mode: "subscriptions" })));
  assert.equal(disabled.mode, PRODUCT_MODES.subscriptions);
  assert.equal(disabled.allFree, false);
  assert.equal(disabled.subscriptionsVisible, true);

  const invalid = await handler(post({ action: "setProductMode", mode: "anything" }));
  assert.equal(invalid.statusCode, 400);
  assert.equal(bodyOf(invalid).reason, "invalid_product_mode");

  const deniedHandler = createAppSettingsHandler({
    getClient: () => ({}),
    requireAdmin: async () => {
      const error = new Error("这个账号没有管理员权限");
      error.statusCode = 403;
      error.reason = "admin_required";
      throw error;
    },
  });
  const denied = await deniedHandler(post({ action: "getAdminState" }));
  assert.equal(denied.statusCode, 403);
  assert.equal(bodyOf(denied).reason, "admin_required");
});

test("全免费 AI 只走标准模型且不调用额度 RPC", async () => {
  let providerCalls = 0;
  const handler = createAskClaudeHandler({
    getClient: () => ({
      async rpc() {
        assert.fail("全免费模式不应调用额度 RPC");
      },
    }),
    requireUser: async () => ({ id: "user-1" }),
    unlimitedMode: false,
    getProductMode: async () => PRODUCT_MODES.allFree,
    fetchImpl: async (_url, options) => {
      providerCalls += 1;
      const providerBody = JSON.parse(options.body);
      assert.equal(providerBody.model, "deepseek-flash");
      return {
        ok: true,
        status: 200,
        async json() {
          return { choices: [{ message: { content: "先说说你会哪一步。" } }] };
        },
      };
    },
  });

  const request = {
    subject: "math",
    mode: "solve",
    messages: [{ role: "user", content: "题目：x + 1 = 2" }],
    modelKey: "default",
  };
  const firstQuestion = await handler(post(request));
  const firstQuestionBody = bodyOf(firstQuestion);
  assert.equal(firstQuestion.statusCode, 200);
  assert.equal(firstQuestionBody.usage.accessMode, "site_free");
  assert.equal(firstQuestionBody.usage.productMode, PRODUCT_MODES.allFree);
  assert.equal(providerCalls, 1);

  const advanced = await handler(post({ ...request, modelKey: "sonnet" }));
  assert.equal(advanced.statusCode, 400);
  assert.equal(bodyOf(advanced).reason, "invalid_model_key");
  assert.equal(providerCalls, 1);
});

test("全免费模式开放云备份 status，但付款提交在服务端暂停", async () => {
  const cloudClient = {
    async rpc(name) {
      assert.equal(name, "study_backup_prune_history");
      return { data: 0, error: null };
    },
    from(table) {
      if (table === "study_records") {
        return {
          select() { return this; },
          eq() { return this; },
          is() { return this; },
          order() { return this; },
          range() { return this; },
          then(resolve, reject) {
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          },
        };
      }
      if (table === "study_backup_sync_state") {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      }
      assert.fail(`全免费云备份不应读取 ${table}`);
    },
  };
  const cloudHandler = legacyFixtureAdapter(nativeCloudBackupFactory)({
    getClient: () => cloudClient,
    requireUser: async () => ({ id: "user-1" }),
    getProductMode: async () => PRODUCT_MODES.allFree,
  });
  const status = await cloudHandler(post({ action: "status" }));
  const statusBody = bodyOf(status);
  assert.equal(status.statusCode, 200);
  assert.equal(statusBody.enabled, true);
  assert.equal(statusBody.readOnly, false);
  assert.equal(statusBody.productMode, PRODUCT_MODES.allFree);

  const paymentHandler = createManualPaymentHandler({
    getClient: () => ({}),
    getRepository: () => ({}),
    requireUser: async () => ({ id: "user-1" }),
    getProductMode: async () => PRODUCT_MODES.allFree,
  });
  const payment = await paymentHandler(post({ action: "submitPayment", planKey: "plus" }));
  assert.equal(payment.statusCode, 409);
  assert.equal(bodyOf(payment).reason, "payments_paused");
});

test("全免费界面隐藏订阅入口，模型选择入口已全局移除，管理员开关仍保留", async () => {
  const [appSource, myPageSource, adminZoneSource, entitlementProviderSource] = await Promise.all([
    readAppFile(),
    readFile(new URL("../src/account/MyPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/account/AdminZone.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/account/EntitlementProvider.tsx", import.meta.url), "utf8"),
  ]);
  // 订阅页由 /subscription route 挂载，App 这边只准备 props，不自己渲染一份。
  assert.match(appSource, /const subscriptionRouteProps = buildSubscriptionRouteProps\(/);
  assert.match(await readSource("src/app/runtime/routes/subscription.ts"), /export function buildSubscriptionRouteProps\(/);
  assert.doesNotMatch(appSource, /<SubscriptionPage/);
  assert.doesNotMatch(await readAppHostSources(), /ModelPicker|msc-desktop-model-picker/);
  assert.match(myPageSource, /!allFreeMode && <section className="my-section">/);
  // 管理员开关在「我的」页「后台管理」行打开的管理员区组件里（管理员页面不做英文）；入口和面板都只对管理员渲染。
  assert.match(myPageSource, /\{isAdmin && <SettingsRow icon=\{ShieldCheck\} label=\{accountCopy\.admin\}/);
  assert.match(myPageSource, /\{detail === "admin" && isAdmin && \(\s*<AdminZone/);
  assert.match(adminZoneSource, /checked=\{allFreeMode\}/);
  assert.match(adminZoneSource, /aria-label="切换内测免费模式"/);
  assert.match(myPageSource, /accountCopy\.allFreeStatus/);
  assert.match(entitlementProviderSource, /<MaxGiftProvider entitlement=\{entitlement\} enabled=\{!allFreeMode && !isAdmin && Boolean\(accessToken\)\}/);
  assert.doesNotMatch(myPageSource, /当前只显示标准模型/);
});

test("移动端视口、滚动条和底部操作面板保持独立", async () => {
  const [htmlSource, mainSource, viewportLockSource, themeSource] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/main.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pwa/viewportLock.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8"),
  ]);

  assert.match(htmlSource, /viewport-fit=cover/);
  assert.match(htmlSource, /interactive-widget=overlays-content/);
  assert.doesNotMatch(htmlSource, /maximum-scale=/);
  assert.doesNotMatch(htmlSource, /user-scalable=no/);
  assert.match(mainSource, /installViewportLock\(\)/);
  assert.match(viewportLockSource, /"gesturestart", "gesturechange", "gestureend"/);
  // Focusing a field under 16px makes iOS zoom the page (history search, 2026-10-17): touch screens keep fields at 16px+.
  assert.match(themeSource, /@media \(hover: none\) and \(pointer: coarse\) \{\s*input:not\(\[type="checkbox"\]\)[^}]*textarea, select \{ font-size: max\(16px, 1em\) !important; \}/);
    assert.match(themeSource, /--msc-dock-clearance:/);
  assert.match(themeSource, /\.msc-action-menu-layer/);
  assert.match(themeSource, /\.msc-conversation-scroll::-webkit-scrollbar/);
});

test("未知或损坏的数据库设置安全回退到原订阅模式", () => {
  assert.equal(normalizeProductMode(undefined), PRODUCT_MODES.subscriptions);
  assert.deepEqual(publicProductModeState("broken"), {
    mode: PRODUCT_MODES.subscriptions,
    allFree: false,
    subscriptionsVisible: true,
    label: "订阅套餐",
  });
});
