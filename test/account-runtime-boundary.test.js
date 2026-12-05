import { readAppFile, readAppHostSources } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHistoryStoreGuard } from "../src/history/useHistoryStore.ts";
import { finalizeAccountRun } from "../src/account/accountRunLifecycle.ts";
import { finalizePaymentOrdersRun } from "../src/account/paymentOrdersRuntime.ts";
import { cancelBackupStatusRequest } from "../src/backup/backupStatusRuntime.ts";
import {
  DRAFT_KEYS,
  normalizeCloudBackupStatus,
  readCloudBackupPreference,
  readCloudBackupStatusCache,
  readDraft,
  readEntitlementCache,
  writeCloudBackupPreference,
  writeCloudBackupStatusCache,
  writeDraft,
  writeEntitlementCache,
} from "../src/account/runtimeStorage.ts";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function withLocalStorage(storage, callback) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  try {
    return callback();
  } finally {
    if (originalDescriptor) Object.defineProperty(globalThis, "localStorage", originalDescriptor);
    else delete globalThis.localStorage;
  }
}

test("logout/login 切换账号时 account runtime cache 和 draft 不串号", () => {
  withLocalStorage(memoryStorage(), () => {
    writeDraft("user-a", DRAFT_KEYS.problemText, "A 的草稿");
    writeCloudBackupPreference("user-a", false);
    writeCloudBackupStatusCache("user-a", { counts: { history: 1 }, total: 1 });
    writeEntitlementCache("user-a", {
      ok: true,
      planKey: "pro",
      effectivePlanKey: "pro",
      topupBalance: 0,
      topupGranted: 0,
      topupRemainingPercent: 100,
      allowedModels: [],
      features: { cloudBackup: true },
    });

    assert.equal(readDraft("user-b", DRAFT_KEYS.problemText), "");
    assert.equal(readCloudBackupPreference("user-b"), true);
    assert.equal(readCloudBackupStatusCache("user-b"), null);
    assert.equal(readEntitlementCache("user-b"), null);

    assert.equal(readDraft("user-a", DRAFT_KEYS.problemText), "A 的草稿");
    assert.equal(readCloudBackupPreference("user-a"), false);
    assert.equal(readCloudBackupStatusCache("user-a")?.total, 1);
    assert.equal(readEntitlementCache("user-a")?.planKey, "pro");
    assert.equal(readEntitlementCache("user-a")?.topupRemainingPercent, null);
  });
});

test("云状态保留书本数量，旧状态默认零，缓存往返按账号隔离", () => {
  const legacy = normalizeCloudBackupStatus({ counts: { mistake: 2, flashcard: 3, history: 4 } });
  assert.deepEqual(legacy.counts, { notebook: 0, mistake: 2, flashcard: 3, history: 4 });
  assert.equal(legacy.total, 9);
  withLocalStorage(memoryStorage(), () => {
    writeCloudBackupStatusCache("user-a", { counts: { notebook: 1, mistake: 2, flashcard: 3, history: 4 } });
    assert.equal(readCloudBackupStatusCache("user-b"), null);
    assert.equal(readCloudBackupStatusCache("user-a").counts.notebook, 1);
    assert.equal(readCloudBackupStatusCache("user-a").total, 10);
    writeCloudBackupStatusCache("user-b", { counts: { notebook: 7 }, total: 12 });
    assert.equal(readCloudBackupStatusCache("user-b").counts.notebook, 7);
    assert.equal(readCloudBackupStatusCache("user-b").total, 12);
    assert.equal(readCloudBackupStatusCache("user-a").counts.notebook, 1);
    assert.equal(readCloudBackupStatusCache("user-a").total, 10);
  });
});

test("历史运行时 generation guard 会让旧账号的异步完成失效", () => {
  const guard = createHistoryStoreGuard("user-a");
  const firstGeneration = guard.nextGeneration();
  const currentGeneration = guard.nextGeneration();

  assert.equal(guard.ownerId, "user-a");
  assert.equal(guard.isCurrent(firstGeneration), false);
  assert.equal(guard.isCurrent(currentGeneration), true);
});

test("payment order 请求结束后只有 current run 清除 loading", () => {
  const currentRun = { id: "current" };
  const paymentRunRef = { current: currentRun };
  let loading = true;
  let checkedBeforeRefClear = false;

  finalizePaymentOrdersRun({
    run: currentRun,
    paymentRunRef,
    isCurrent: (run) => {
      checkedBeforeRefClear = paymentRunRef.current === run;
      return checkedBeforeRefClear;
    },
    setLoading: (nextLoading) => {
      loading = nextLoading;
    },
  });

  assert.equal(checkedBeforeRefClear, true);
  assert.equal(loading, false);
  assert.equal(paymentRunRef.current, null);

  const staleRun = { id: "stale" };
  const activeRun = { id: "active" };
  paymentRunRef.current = activeRun;
  loading = true;

  finalizePaymentOrdersRun({
    run: staleRun,
    paymentRunRef,
    isCurrent: (run) => paymentRunRef.current === run,
    setLoading: (nextLoading) => {
      loading = nextLoading;
    },
  });

  assert.equal(loading, true);
  assert.equal(paymentRunRef.current, activeRun);
});

test("payment activation 替换旧 entitlement run 后 syncing 最终归零", () => {
  const oldRun = { id: "initial-load" };
  const paymentActivationRun = { id: "payment-activation" };
  const usageRunRef = { current: paymentActivationRun };
  let entitlementSyncing = true;

  finalizeAccountRun({
    run: oldRun,
    runRef: usageRunRef,
    isCurrent: (run) => usageRunRef.current === run,
    setLoading: (loading) => {
      entitlementSyncing = loading;
    },
  });

  assert.equal(entitlementSyncing, true);
  assert.equal(usageRunRef.current, paymentActivationRun);

  finalizeAccountRun({
    run: paymentActivationRun,
    runRef: usageRunRef,
    isCurrent: (run) => usageRunRef.current === run,
    setLoading: (loading) => {
      entitlementSyncing = loading;
    },
  });

  assert.equal(entitlementSyncing, false);
  assert.equal(usageRunRef.current, null);
});

test("离开备份页会立即使 status 请求失效并清除 loading", () => {
  const requestRef = { current: 4 };
  let loading = true;
  const inFlightRequestId = requestRef.current + 1;
  requestRef.current = inFlightRequestId;

  cancelBackupStatusRequest(requestRef, (nextLoading) => {
    loading = nextLoading;
  });

  assert.equal(requestRef.current, inFlightRequestId + 1);
  assert.equal(inFlightRequestId === requestRef.current, false);
  assert.equal(loading, false);
});

test("account runtime 持有 controller 生命周期，App 不再创建云同步 controller", async () => {
  const [app, runtime, cloud] = await Promise.all([
    readAppFile(),
    readFile(new URL("../src/app/AccountRuntimeProviders.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/cloud/useCloudSyncController.tsx", import.meta.url), "utf8"),
  ]);
  const cloudSync = await readFile(new URL("../src/cloudStudySync.ts", import.meta.url), "utf8");

  assert.doesNotMatch(await readAppHostSources(), /createCloudStudySync/);
  assert.match(runtime, /<EntitlementProvider>/);
  assert.match(runtime, /<StudyDataProvider>/);
  assert.match(runtime, /<BackupControllerProvider>/);
  assert.match(runtime, /<CloudSyncBindings>/);
  assert.match(runtime, /accessToken:\s*accessToken\s*\|\|\s*""/);
  assert.match(cloud, /controller\.destroy\(\)/);
  assert.match(cloudSync, /tokenChanged/);
  assert.match(cloud, /setTimeout\(/);
  // Phase 3 引入了 React Router，但路由只能住在 app/AppRouter + app/routeGuards：
  // account runtime 和云同步控制器不认识 location，App 也只透过适配器拿 tab。
  assert.doesNotMatch(`${runtime}\n${cloud}`, /react-router-dom|BrowserRouter|<Routes|useNavigate|useLocation/);
  // App 只透过 app/routeGuards 的适配器拿 tab，不直接依赖 Router（注释不算数）。
  assert.doesNotMatch(app, /from "react-router-dom"/);
  assert.doesNotMatch(app, /<Routes[\s/>]|<Route[\s/>]|<BrowserRouter[\s/>]/);
});
