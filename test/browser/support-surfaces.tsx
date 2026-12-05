import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import MyPage from "../../src/account/MyPage.tsx";
import BackupPage from "../../src/backup/BackupPage.tsx";
import SubscriptionPage from "../../src/subscription/SubscriptionPage.tsx";
import AuthScreen from "../../src/auth/AuthScreen.tsx";
import { AuthProvider } from "../../src/auth/AuthContext.tsx";

type View = "my" | "backup" | "subscription" | "auth";

function Harness() {
  const [view, setView] = useState<View>("my");
  const [backupNotice, setBackupNotice] = useState("");
  const [subscriptionNotice, setSubscriptionNotice] = useState("");

  const open = (next: View) => setView(next);

  return (
    <AuthProvider>
      <div id="support-ready" data-view={view}>
        <nav className="msc-support-browser-nav" aria-label="支持面测试导航">
          <button type="button" data-view="my" onClick={() => open("my")}>我的</button>
          <button type="button" data-view="backup" onClick={() => open("backup")}>备份</button>
          <button type="button" data-view="subscription" onClick={() => open("subscription")}>订阅</button>
          <button type="button" data-view="auth" onClick={() => open("auth")}>账号</button>
        </nav>

        {view === "my" && (
          <MyPage
            user={{ id: "browser-support-user", email: "student@example.test" }}
            entitlement={{ planKey: "free", effectivePlanKey: "free" }}
            orders={[]}
            productMode={undefined}
            cloudBackup={{ entitled: false, status: null, statusLoading: false }}
            onProductModeChange={() => {}}
            onRefreshOrders={() => {}}
            onOpenSubscription={() => open("subscription")}
            onOpenBackup={() => open("backup")}
            onOpenHistory={() => setSubscriptionNotice("已打开历史")}
            onOpenReport={() => setSubscriptionNotice("已打开报告")}
            onOpenAdmin={() => {}}
            onSignOut={() => Promise.resolve()}
          />
        )}

        {view === "backup" && (
          <BackupPage
            counts={{ entries: 2, flashcards: 3, history: 4, images: 1 }}
            imageBytesLabel="120 KB"
            busy=""
            notice={backupNotice}
            error=""
            onExport={() => setBackupNotice("已生成备份文件")}
            onImport={() => setBackupNotice("已选择备份文件")}
            onRestoreMigrationSnapshot={() => setBackupNotice("已打开迁移恢复")}
            cloudBackup={{
              entitled: true,
              optIn: true,
              status: { counts: { mistake: 2, flashcard: 3, history: 4 }, total: 9, lastSyncAt: "2026-09-14T00:00:00.000Z" },
              statusLoading: false,
              syncing: false,
              pendingCount: 0,
              permanentCount: 0,
              payloadTooLargeCount: 0,
              onToggle: () => setBackupNotice("云备份开关已更新"),
              onSync: () => setBackupNotice("已请求同步"),
              imageCloudEntitled: false,
            }}
          />
        )}

        {view === "subscription" && (
          <SubscriptionPage
            entitlement={{ accessMode: "local_unlimited", planKey: "max", effectivePlanKey: "max" }}
            notice={subscriptionNotice}
            onActivated={() => setSubscriptionNotice("已激活")}
            onEntitlementChanged={() => setSubscriptionNotice("权益已更新")}
          />
        )}

        {view === "auth" && <AuthScreen />}
      </div>
    </AuthProvider>
  );
}

const params = new URLSearchParams(location.search);
document.querySelector(".msc-app")?.setAttribute("data-theme", params.get("theme") || "day");
const mount = document.querySelector("#mount");
if (!mount) throw new Error("缺少支持面验收挂载点");
createRoot(mount).render(<MemoryRouter><Harness /></MemoryRouter>);
