import useStudyBackupActions from "../../../backup/useStudyBackupActions.ts";
import useAppNavigation from "../useAppNavigation.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useBackupRuntime } from "../../../backup/useBackupController.tsx";
import { useCloudSyncRuntime } from "../../../cloud/useCloudSyncController.tsx";

import { formatStorageBytes } from "../../../localStudyStorage.ts";

import { useTabNavigator } from "../../routeGuards.tsx";

import { entryImageIds } from "../../../study/studyData.ts";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type BackupRouteContext = {
  notebooks: StudyDataRuntime["notebooks"];
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  historySessions: StudyDataRuntime["historySessions"];
  localStorageStats: StudyDataRuntime["localStorageStats"];
  backupBusy: ReturnType<typeof useStudyBackupActions>["backupBusy"];
  backupNotice: ReturnType<typeof useStudyBackupActions>["backupNotice"];
  backupError: ReturnType<typeof useStudyBackupActions>["backupError"];
  cloudBackupEntitled: ReturnType<typeof useEntitlement>["cloudBackupEntitled"];
  cloudBackupExpired: ReturnType<typeof useBackupRuntime>["expired"];
  cloudBackupOptIn: ReturnType<typeof useBackupRuntime>["optIn"];
  cloudBackupStatus: ReturnType<typeof useBackupRuntime>["status"];
  cloudBackupStatusLoading: ReturnType<typeof useBackupRuntime>["statusLoading"];
  cloudBackupSyncing: ReturnType<typeof useBackupRuntime>["syncing"];
  cloudBackupStatusError: ReturnType<typeof useBackupRuntime>["statusError"];
  cloudSyncState: ReturnType<typeof useCloudSyncRuntime>["state"];
  handleCloudBackupToggle: ReturnType<typeof useBackupRuntime>["handleCloudBackupToggle"];
  handleManualCloudSync: ReturnType<typeof useBackupRuntime>["handleManualCloudSync"];
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  wrongBookImageCloudEntitled: ReturnType<typeof useEntitlement>["wrongBookImageCloudEntitled"];
  handleExportStudyBackup: ReturnType<typeof useStudyBackupActions>["handleExportStudyBackup"];
  handleImportStudyBackup: ReturnType<typeof useStudyBackupActions>["handleImportStudyBackup"];
  handleRestorePreMigrationSnapshot: ReturnType<typeof useStudyBackupActions>["handleRestorePreMigrationSnapshot"];
  navigateToTab: ReturnType<typeof useTabNavigator>;
};

export function buildBackupRouteProps({
  notebooks, entries, flashcards, historySessions, localStorageStats, backupBusy, backupNotice, backupError, cloudBackupEntitled, cloudBackupExpired, cloudBackupOptIn, cloudBackupStatus, cloudBackupStatusLoading, cloudBackupSyncing, cloudBackupStatusError, cloudSyncState, handleCloudBackupToggle, handleManualCloudSync, handleTabChange, wrongBookImageCloudEntitled, handleExportStudyBackup, handleImportStudyBackup, handleRestorePreMigrationSnapshot, navigateToTab
}: BackupRouteContext): RouteRuntime["backup"] {
  return {
    counts: {
      notebooks: notebooks.length,
      entries: entries.length,
      flashcards: flashcards.length,
      history: historySessions.length,
      images: entries.filter((entry) => entryImageIds(entry).length > 0).length,
    },
    imageBytesLabel: formatStorageBytes(localStorageStats?.imageBytes || 0),
    busy: backupBusy,
    notice: backupNotice,
    error: backupError,
    cloudBackup: {
      entitled: cloudBackupEntitled,
      expired: cloudBackupExpired,
      optIn: cloudBackupOptIn,
      status: cloudBackupStatus,
      statusLoading: cloudBackupStatusLoading,
      syncing: cloudBackupSyncing,
      statusError: cloudBackupStatusError,
      pendingCount: cloudSyncState.pendingCount,
      permanentCount: cloudSyncState.permanentCount,
      payloadTooLargeCount: cloudSyncState.payloadTooLargeCount,
      lastError: cloudSyncState.lastError,
      onToggle: handleCloudBackupToggle,
      onSync: handleManualCloudSync,
      onOpenSubscription: () => handleTabChange("subscription"),
      imageCloudEntitled: wrongBookImageCloudEntitled,
    },
    onExport: handleExportStudyBackup,
    onImport: handleImportStudyBackup,
    onRestoreMigrationSnapshot: handleRestorePreMigrationSnapshot,
    onBack: () => navigateToTab("mine"),
  };
}
