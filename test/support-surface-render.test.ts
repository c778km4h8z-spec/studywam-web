import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";
import { renderToHtml as renderWithoutRouter } from "./support-route-render.ts";

// These pages now contain real recovery links. Render under the same Router
// boundary as main.tsx, so useLocation and Link receive their app context.
const renderToHtml = (element: React.ReactElement) => renderWithoutRouter(React.createElement(MemoryRouter, null, element));

const noop = () => {};

async function loadSupportPages(vite: Awaited<ReturnType<typeof createServer>>) {
  const [{ default: MyPage }, { default: BackupPage }, { default: SubscriptionPage }, { default: AuthScreen }, { AuthProvider }] = await Promise.all([
    vite.ssrLoadModule("/src/account/MyPage.tsx"),
    vite.ssrLoadModule("/src/backup/BackupPage.tsx"),
    vite.ssrLoadModule("/src/subscription/SubscriptionPage.tsx"),
    vite.ssrLoadModule("/src/auth/AuthScreen.tsx"),
    vite.ssrLoadModule("/src/auth/AuthContext.tsx"),
  ]);
  return { MyPage, BackupPage, SubscriptionPage, AuthScreen, AuthProvider };
}

test("我的页保留账户、订阅、历史、报告和退出入口；备份、反馈与学习档案在设置页（2026-10-16 拆分）", async () => {
  // 学习档案入口由 53394fbb（PR #179）有意加入设置页；固定开关以覆盖该设计。
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
    define: { "import.meta.env.VITE_STUDENT_PLAN_ENABLED": JSON.stringify("true") },
  });
  try {
    const { MyPage, AuthProvider } = await loadSupportPages(vite);
    const render = (view: "mine" | "settings") => renderToHtml(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(MyPage, {
          view,
          user: { id: "support-user", email: "student@example.test" },
          entitlement: { planKey: "free", effectivePlanKey: "free" },
          orders: [],
          cloudBackup: { entitled: false, status: null, statusLoading: false },
          onOpenSubscription: noop,
          onOpenBackup: noop,
          onOpenHistory: noop,
          onOpenReport: noop,
          onSignOut: noop,
        }),
      ),
    );

    const rendered = await render("mine"), settings = await render("settings");
    assert.match(rendered, /我的/);
    assert.match(rendered, /管理订阅与补充包/);
    assert.match(rendered, /学习历史/);
    assert.match(rendered, /学习报告/);
    assert.match(rendered, /退出登录/);
    assert.match(rendered, /aria-label="打开设置"/);
    assert.doesNotMatch(rendered, /导入导出备份|意见反馈/);
    assert.match(settings, /设置/);
    assert.match(settings, /导入导出备份/);
    assert.match(settings, /意见反馈/);
    assert.match(settings, /注销账号/);
    assert.match(settings, /学习档案/);
  } finally {
    await vite.close();
  }
});

test("已订阅但未购买补充包时不显示额外用量进度", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { MyPage, AuthProvider } = await loadSupportPages(vite);
    const rendered = await renderToHtml(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(MyPage, {
          user: { id: "paid-without-topup", email: "student@example.test" },
          entitlement: {
            accessMode: "subscription",
            planKey: "pro",
            effectivePlanKey: "pro",
            planLabel: "Pro",
            quotaLimit: 400,
            quotaUsed: 0,
            remaining: 400,
            remainingPercent: 100,
            topupBalance: 0,
            topupGranted: 0,
            topupRemainingPercent: null,
          },
          orders: [],
          cloudBackup: { entitled: true, status: null, statusLoading: false },
          onOpenSubscription: noop,
          onOpenBackup: noop,
          onOpenHistory: noop,
          onOpenReport: noop,
          onRefreshOrders: noop,
          onSignOut: noop,
        }),
      ),
    );

    assert.doesNotMatch(rendered, /额外用量剩余百分比/);
    assert.doesNotMatch(rendered, /额外用量<\/span>/);
  } finally {
    await vite.close();
  }
});

test("备份页同时给出本地导出、合并导入、云状态和图片隐私边界", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { BackupPage } = await loadSupportPages(vite);
    const rendered = await renderToHtml(
      React.createElement(BackupPage, {
        counts: { entries: 2, flashcards: 3, history: 4, images: 1 },
        imageBytesLabel: "120 KB",
        busy: "",
        notice: "",
        error: "",
        onExport: noop,
        onImport: noop,
        onRestoreMigrationSnapshot: noop,
        cloudBackup: {
          entitled: true,
          optIn: true,
          status: {
            counts: { mistake: 2, flashcard: 3, history: 4 },
            total: 9,
            lastSyncAt: "2026-09-14T00:00:00.000Z",
          },
          statusLoading: false,
          syncing: false,
          pendingCount: 0,
          permanentCount: 0,
          payloadTooLargeCount: 0,
          onToggle: noop,
          onSync: noop,
          imageCloudEntitled: false,
        },
      }),
    );

    assert.match(rendered, /导出备份文件/);
    assert.match(rendered, /选择备份文件/);
    assert.match(rendered, /自动保存书本、错题、学习卡片和做题记录到云端/);
    assert.match(rendered, /已备份/);
    assert.match(rendered, /不包含密码、登录凭证、订阅、额度或付款订单/);
    assert.match(rendered, /Plus 同步完整文字、消息顺序和学习状态，不上传图片/);
    assert.match(rendered, /图片保存实际发给 AI 的版本/);
  } finally {
    await vite.close();
  }
});

test("订阅页在本地开发权益下仍渲染完整方案信息，而不会创建订单", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { SubscriptionPage, AuthProvider } = await loadSupportPages(vite);
    const rendered = await renderToHtml(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(SubscriptionPage, {
          entitlement: { accessMode: "local_unlimited", planKey: "max", effectivePlanKey: "max" },
          onActivated: noop,
          onEntitlementChanged: noop,
        }),
      ),
    );

    assert.match(rendered, /选择适合你的 StudyWAM/);
    assert.match(rendered, /免费/);
    // On sale: Free and Pro (internal key "max", shown as Pro since 2026-10-23); legacy Plus/Pro are not listed.
    assert.match(rendered, />Pro</);
    assert.match(rendered, /¥<!-- -->49\.9/);
    assert.doesNotMatch(rendered, /Plus|旧版|Legacy|\bMax\b/);
    assert.match(rendered, /本地开发模式已开放全部模型和功能/);
    assert.doesNotMatch(rendered, /正在建立订单/);
  } finally {
    await vite.close();
  }
});

test("账号入口在配置或未配置时都渲染可操作的首屏，不留下白屏", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { AuthScreen, AuthProvider } = await loadSupportPages(vite);
    const rendered = await renderToHtml(
      React.createElement(AuthProvider, null, React.createElement(AuthScreen)),
    );

    assert.match(rendered, /登录 StudyWAM|账号服务暂时不可用/);
    assert.match(rendered, /邮箱|请稍后再试/);
    assert.match(rendered, /<svg class="study-mascot" width="64" height="64"/);
    assert.match(rendered, /aria-label="StudyWAM 的小便条伙伴"/);
  } finally {
    await vite.close();
  }
});
