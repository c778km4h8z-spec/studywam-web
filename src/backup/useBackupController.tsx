import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { useEntitlement } from "../account/EntitlementProvider.tsx";
import { useCloudSyncRuntime } from "../cloud/useCloudSyncController.tsx";
import {
  normalizeCloudBackupStatus,
  readCloudBackupPreference,
  readCloudBackupStatusCache,
  removeCloudBackupStatusCache,
  writeCloudBackupPreference,
  writeCloudBackupStatusCache,
} from "../account/runtimeStorage.ts";
import { cancelBackupStatusRequest } from "./backupStatusRuntime.ts";
import { backupCopy } from "../copy/backup.ts";

const BackupControllerContext = createContext<any>(null);

function staleBackupError() {
  const error: any = new Error("stale backup runtime");
  error.code = "stale_backup_runtime";
  return error;
}

export function useBackupController() {
  const { accessToken, user } = useAuth() as any;
  const entitlement = useEntitlement();
  const cloud = useCloudSyncRuntime();
  const userId = String(user?.id || "").trim();
  const [status, setStatus] = useState(() => readCloudBackupStatusCache(userId));
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [optIn, setOptIn] = useState(() => readCloudBackupPreference(userId));
  const [syncing, setSyncing] = useState(false);
  const runtimeRef = useRef<any>({ userId, version: 0 });
  const statusRequestRef = useRef(0);
  const syncRunRef = useRef<any>(null);

  useEffect(() => {
    const run = { userId, version: runtimeRef.current.version + 1 };
    runtimeRef.current = run;
    statusRequestRef.current += 1;
    if (syncRunRef.current) {
      syncRunRef.current.controller?.abort();
      syncRunRef.current = null;
    }
    setOptIn(readCloudBackupPreference(userId));
    setStatus(userId ? readCloudBackupStatusCache(userId) : null);
    setStatusError("");
    setStatusLoading(false);
    setSyncing(false);
    return () => {
      if (runtimeRef.current === run) runtimeRef.current = { userId: "", version: run.version + 1 };
    };
  }, [userId]);

  const isCurrentRuntime = useCallback((run: any) => runtimeRef.current === run, []);
  const entitled = entitlement.cloudBackupEntitled;
  const expired = Boolean(
    !entitled
    && (entitlement.entitlement?.effectivePlanKey || entitlement.entitlement?.planKey) === "free"
    && status?.everAvailable
  );
  const readable = entitled || expired;

  const refreshCloudBackupStatus = useCallback(async () => {
    if (!accessToken || !userId) return null;
    const runtime = runtimeRef.current;
    const requestId = statusRequestRef.current + 1;
    statusRequestRef.current = requestId;
    setStatusLoading(true);
    setStatusError("");
    try {
      const result = await cloud.getStatus();
      if (!isCurrentRuntime(runtime) || requestId !== statusRequestRef.current) return result;
      if (!result?.ok || !result.counts || typeof result.counts !== "object") {
        throw new Error("cloud_backup_status_invalid");
      }
      const nextStatus = normalizeCloudBackupStatus(result, { everAvailable: true });
      setStatus(nextStatus);
      writeCloudBackupStatusCache(userId, nextStatus);
      return nextStatus;
    } catch (error: any) {
      if (!isCurrentRuntime(runtime) || requestId !== statusRequestRef.current) return null;
      // A free account receiving this business 403 means “not entitled”, not
      // that the cloud controller is broken. Keep the existing UI semantics.
      if (error?.reason === "cloud_backup_plan_required") {
        setStatus(null);
        setStatusError("");
        removeCloudBackupStatusCache(userId);
        return null;
      }
      if (error?.name !== "AbortError") setStatusError(backupCopy.syncFailed);
      throw error;
    } finally {
      if (isCurrentRuntime(runtime) && requestId === statusRequestRef.current) setStatusLoading(false);
    }
  }, [accessToken, cloud.getStatus, isCurrentRuntime, userId]);

  const cancelCloudBackupStatus = useCallback(() => {
    cancelBackupStatusRequest(statusRequestRef, setStatusLoading);
  }, []);

  const handleCloudBackupToggle = useCallback((enabled: boolean) => {
    if (!entitled || !userId || runtimeRef.current.userId !== userId) return;
    const nextEnabled = Boolean(enabled);
    setOptIn(nextEnabled);
    writeCloudBackupPreference(userId, nextEnabled);
  }, [entitled, userId]);

  const handleManualCloudSync = useCallback(async () => {
    if (!entitled || !optIn || syncing || !accessToken || !userId) return;
    const runtime = runtimeRef.current;
    const controller = new AbortController();
    const run = { runtime, controller };
    syncRunRef.current = run;
    setSyncing(true);
    setStatusError("");
    try {
      cloud.retryFailed();
      await cloud.flush();
      if (!isCurrentRuntime(runtime) || syncRunRef.current !== run) return;
      const syncState = cloud.controller.getState();
      await refreshCloudBackupStatus();
      if (!isCurrentRuntime(runtime) || syncRunRef.current !== run) return;
      const hasPermanentFailure = (syncState?.permanentCount || 0) > (syncState?.payloadTooLargeCount || 0);
      if (syncState?.lastError || hasPermanentFailure) setStatusError(backupCopy.syncFailed);
    } catch (error: any) {
      if (isCurrentRuntime(runtime) && syncRunRef.current === run && error?.name !== "AbortError") {
        setStatusError(backupCopy.syncFailed);
      }
    } finally {
      if (syncRunRef.current === run) {
        syncRunRef.current = null;
        if (isCurrentRuntime(runtime)) setSyncing(false);
      }
    }
  }, [accessToken, cloud, entitled, isCurrentRuntime, optIn, refreshCloudBackupStatus, syncing, userId]);

  return {
    status,
    statusLoading,
    statusError,
    setStatusError,
    optIn,
    syncing,
    entitled,
    expired,
    readable,
    syncState: cloud.state,
    refreshCloudBackupStatus,
    cancelCloudBackupStatus,
    handleCloudBackupToggle,
    handleManualCloudSync,
  };
}

export function BackupControllerProvider({ children }: { children: ReactNode }) {
  const value = useBackupController();
  return <BackupControllerContext.Provider value={value}>{children}</BackupControllerContext.Provider>;
}

export function useBackupRuntime() {
  const value = useContext(BackupControllerContext);
  if (!value) throw new Error("useBackupRuntime must be used inside BackupControllerProvider");
  return value;
}
