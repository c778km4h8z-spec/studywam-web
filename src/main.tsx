// 字体的 @font-face 带 90 多段 unicode-range，约占主 CSS 的一半；单独异步加载，
// 不阻塞首屏。font-display: swap 本来就先用系统字体，到位后再替换。
void import("./fonts.css");
import "./community/community.css";
import AccountAccessGate from "./community/AccountAccessGate.tsx";
import React, { lazy, Suspense } from "react";
import { BrowserRouter, useLocation } from "react-router-dom";
import ReactDOM from "react-dom/client";
import AuthScreen from "./auth/AuthScreen.tsx";
import { AuthProvider, useAuth } from "./auth/AuthContext.tsx";
import PwaUpdatePrompt from "./pwa/PwaUpdatePrompt.tsx";
import { installViewportLock } from "./pwa/viewportLock.ts";
import { installKeyboardViewportSync } from "./pwa/keyboardViewport.ts";
import { installStandaloneLaunch } from "./pwa/standaloneLaunch.ts";
// Copying a rendered formula puts its TeX ($G\alpha$) on the clipboard instead of the hidden MathML text plus the
// visible glyphs ("G α Gα"), so pasting it back into a question or chat renders the same formula again.
import "katex/contrib/copy-tex";
import AppErrorBoundary from "./app/AppErrorBoundary.tsx";
import BrandLoadingState from "./app/BrandLoadingState.tsx";
import AccountRuntimeProviders from "./app/AccountRuntimeProviders.tsx";
import AppRouter from "./app/AppRouter.tsx";
import { CanonicalPathRoutes } from "./app/routeGuards.tsx";
import StatusPhrase from "./ui/StatusPhrase.tsx";
import { isChatgptOAuthAuthorizationRequest } from "../shared/chatgptSubmission.ts";
import { applyDocumentLocale } from "./i18n/locale.ts";
import "./appearance/appearance.ts";
import "./index.css";
import "./app-base.css";
import "./theme.css";
import "./msc-theme.css";

import "./desktop-shell.css";
import "./account/learning-stage.css";
import "./payment/payment.css";
import "./auth/auth.css";
import "./subscription/subscription.css";
import "./focus.css";
import "./ui/actionMenu.css";
import "./paper.css";
import "./paper-shell.css";
import "./app/navDrawer.css";
import { HELP_CENTER_ENABLED } from "./help/helpFeature.ts";
import { HelpOnboardingProvider } from "./help/OnboardingProvider.tsx";

const PublicHelp = lazy(() => import("./help/PublicHelp.tsx"));

const ChatgptEntry = lazy(() => import("./chatgpt/ChatgptEntry.tsx"));

const PaymentClaimPage = lazy(() => import("./payment/PaymentClaimPage.tsx"));

applyDocumentLocale();
// Before the router reads the address: a home-screen launch opens on the solve page.
installStandaloneLaunch();
const removeViewportLock = installViewportLock();
if (import.meta.hot) import.meta.hot.dispose(removeViewportLock);

const removeKeyboardViewportSync = installKeyboardViewportSync();
if (import.meta.hot) import.meta.hot.dispose(removeKeyboardViewportSync);

const params = new URLSearchParams(window.location.search);
const isAuthorizationPage = isChatgptOAuthAuthorizationRequest(window.location.pathname, params);
const isClaimPage = params.has("payment-claim");

// 兼容旧书签，但不再让管理员入口通过明文 URL 参数暴露在地址栏、历史和日志里。
// replaceState 不会新增一条历史记录；真正的管理员判断仍在服务端完成。
if (params.has("payment-admin")) {
  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("payment-admin");
  window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
}

function AppEntryContent() {
  const { loading, session, recoveryMode } = useAuth();
  const { pathname } = useLocation();

  // 一次性取码链接本身由高强度随机令牌保护，不强制在新标签页重复登录。
  if (isClaimPage) return <PaymentClaimPage />;

  if (HELP_CENTER_ENABLED && pathname === "/help" && !session && !recoveryMode) return <PublicHelp />;

  if (loading) {
    return <BrandLoadingState message={shellCopy.loadingApp} />;
  }

  if (recoveryMode) return <AuthScreen />;
  if (!session) return <AuthScreen />;
  if (isAuthorizationPage || params.has("studywam-authorize") || params.has("studywam-record") || params.has("studywam-connections")) return <ChatgptEntry key={session.user.id} />;
  // 账号切换时重建 account runtime 和 App，避免旧账号的内存态在权益请求完成前
  // 短暂泄露到新账号界面；每个账号的权益缓存由 EntitlementProvider 按 user.id 分开读取。
  return (
    <AccountAccessGate key={session.user.id}>
      <AccountRuntimeProviders key={session.user.id}>
        {HELP_CENTER_ENABLED ? <HelpOnboardingProvider key={session.user.id} userId={session.user.id}>
          <AppRouter key={session.user.id} />
        </HelpOnboardingProvider> : <AppRouter key={session.user.id} />}
      </AccountRuntimeProviders>
    </AccountAccessGate>
  );
}

// CanonicalPathRoutes 要在登录判断之前就生效：存成旧地址的书签不能一直停在
// 一个之后会解析到别的页面的地址上。它只发 <Navigate replace>，并保留
// query 和 hash，所以 ?payment-claim=… 不会在取码页读到之前被抹掉。
function AppEntry() {
  return (
    <>
      {!isAuthorizationPage && <CanonicalPathRoutes />}
      <AppEntryContent />
    </>
  );
}

// 恢复登录状态那一屏保持品牌文案不变；这一屏是主界面代码块还在下载
// （冷启动、刚发版、PWA 被系统回收后重开），慢起来才明显，所以先显示同一句，
// 超过 2 秒还没好才显示启动阶段文案。
function RouteLoading() {
  return (
    <BrandLoadingState
      phase="loading"
      message={(
        <StatusPhrase
          pool="boot"
          phase="loading"
          lead={shellCopy.loadingApp}
          srLabel={shellCopy.loadingApp}
          startAfterMs={2000}
        />
      )}
    />
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AuthProvider>
      <AppErrorBoundary>
        <Suspense fallback={<RouteLoading />}>
          <BrowserRouter>
            <AppEntry />
          </BrowserRouter>
        </Suspense>
        <PwaUpdatePrompt />
      </AppErrorBoundary>
    </AuthProvider>
  </React.StrictMode>
);

import "./paper-solve.css";
import "./paper-polish.css";
import "./layout-refresh.css";
import "./app/phoneSlim.css";
// 最后加载：对话去掉竖线与节点（2026-11-01），要压过前面所有对话样式。
import "./ui/workingLineFlat.css";
import { shellCopy } from "./copy/shell.ts";
