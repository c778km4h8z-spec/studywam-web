import { useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { EntitlementProvider, useEntitlement } from "../account/EntitlementProvider.tsx";
import { StudyDataProvider, useStudyData } from "../study/StudyDataProvider.tsx";
import { BackupControllerProvider, useBackupRuntime } from "../backup/useBackupController.tsx";
import { useConversationSync } from "../cloud/useConversationSync.ts";
import { useTeammatesSync } from "../cloud/useTeammatesSync.ts";
import {
  CloudSyncControllerProvider,
  useCloudSyncRuntime,
  useWrongBookImageSyncController,
} from "../cloud/useCloudSyncController.tsx";
import { shellCopy } from "../copy/shell.ts";

function CloudSyncBindings({ children }: { children: ReactNode }) {
  const { accessToken, user, refreshSession, clearSession } = useAuth() as any;
  const entitlement = useEntitlement();
  const data = useStudyData();
  const backup = useBackupRuntime();
  const cloud = useCloudSyncRuntime();
  const userId = String(user?.id || "").trim();
  const handleWrongBookImageError = useCallback((error: any) => {
    backup.setStatusError(
      error?.message || shellCopy.imageSyncFailed
    );
  }, [backup.setStatusError]);
  const enabled = Boolean(
    accessToken
    && data.ready
    && data.historyReady
    && backup.readable
    && (backup.expired || backup.optIn)
  );
  const readOnly = Boolean(backup.expired && !backup.entitled);
  const conversationPlan = entitlement.entitlement?.effectivePlanKey || entitlement.entitlement?.planKey;
  const teammateWritable = Boolean(
    entitlement.isAdmin || entitlement.entitlement?.unlocked
    || ["plus", "pro", "max", "lifetime"].includes(conversationPlan),
  );

  const conversationWritable = Boolean(entitlement.isAdmin || entitlement.entitlement?.unlocked
    || entitlement.entitlement?.features?.cloudBackup || entitlement.productMode === "all_free");

  useConversationSync({
    enabled: Boolean(accessToken && data.ready && data.historyReady && (conversationWritable ? backup.optIn : backup.expired)),
    ownerId: userId, accessToken,
    images: entitlement.wrongBookImageCloudEntitled,
    writable: conversationWritable,
    getSession: refreshSession, onAuthFailure: clearSession,
    sessions: data.historySessions, refresh: data.refreshLocalStudyData, cloud,
  });
  // Teammate conversations, pictures and the roster follow the same plan gate (docs/TEAMMATE_CLOUD_PLAN.md).
  useTeammatesSync({
    enabled: Boolean(accessToken && data.ready && data.historyReady && (teammateWritable ? backup.optIn : backup.expired)),
    ownerId: userId, accessToken, images: Boolean(entitlement.wrongBookImageCloudEntitled), writable: teammateWritable,
    getSession: refreshSession, onAuthFailure: clearSession,
  });

  useEffect(() => {
    cloud.configure({
      userId: userId || null,
      accessToken: accessToken || "",
      getAccessToken: () => accessToken || "",
      getSession: refreshSession,
      onAuthFailure: clearSession,
      readOnly,
      enabled,
      readLocalRecords: data.readLocalRecords,
      applyRemoteRecords: data.applyCloudRemoteRecords,
    });
  }, [accessToken, clearSession, cloud.configure, data.applyCloudRemoteRecords, data.readLocalRecords, enabled, readOnly, refreshSession, userId]);

  // Keep one long-lived controller for this account. The delayed stop absorbs
  // StrictMode's development-only effect replay while real account teardown is
  // still handled by CloudSyncControllerProvider.destroy().
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (!enabled) {
      cloud.stop();
      return undefined;
    }
    void cloud.start();
    return () => {
      const timer = setTimeout(() => {
        if (stopTimerRef.current !== timer) return;
        stopTimerRef.current = null;
        cloud.stop();
      }, 0);
      stopTimerRef.current = timer;
    };
  }, [accessToken, cloud.start, cloud.stop, enabled, readOnly, userId]);

  useWrongBookImageSyncController({
    enabled: Boolean(
      accessToken
      && userId
      && data.ready
      && entitlement.wrongBookImageCloudEntitled
      && backup.optIn
    ),
    userId,
    accessToken,
    entries: data.entries,
    getSession: refreshSession,
    onAuthFailure: clearSession,
    onRestored: data.markRestoredEntryIds,
    onError: handleWrongBookImageError,
  });

  return children;
}

export default function AccountRuntimeProviders({ children }: { children: ReactNode }) {
  return (
    <EntitlementProvider>
      <CloudSyncControllerProvider>
        <StudyDataProvider>
          <BackupControllerProvider>
            <CloudSyncBindings>{children}</CloudSyncBindings>
          </BackupControllerProvider>
        </StudyDataProvider>
      </CloudSyncControllerProvider>
    </EntitlementProvider>
  );
}
