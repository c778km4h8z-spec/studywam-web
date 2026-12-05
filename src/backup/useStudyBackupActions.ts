

import type { StudyDataRuntime } from "../study/runtimeTypes.ts";

import { useState, useRef } from "react";

import { notebooksCopy } from "../copy/notebooks.ts";

import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  createAccountStorageAdapter,
  writeAccountStorageValue,
} from "../account/localAccountStorage.ts";

import { markNewDeviceImportImported } from "./newDeviceRecovery.ts";

import { useAuth } from "../auth/AuthContext.tsx";

import { useCloudSyncRuntime } from "../cloud/useCloudSyncController.tsx";

import { LocalStudyStorageError, formatStorageBytes } from "../localStudyStorage.ts";
import {
  LocalStudyMigrationError,
  getLatestPreMigrationSnapshot,
  restorePreMigrationSnapshot,
  withUpdatedAt,
} from "../localStudyMigration.ts";
import { buildLocalCloudRecords } from "../cloudStudySync.ts";

import {
  StudyBackupError,
  createStudyBackup,
  downloadStudyBackup,
  mergeStudyBackupData,
  parseStudyBackupFile,
  persistStudyBackupLocalData,
  restoreStudyBackupRecords,
  studyBackupSummary,
  type BackupEntry,
  type BackupFlashcard,
} from "../studyBackup.ts";

import { migrateEntry } from "../study/studyData.ts";
import { backupCopy } from "../copy/backup.ts";
import { intlLocale } from "../i18n/locale.ts";

// 日历日按设备本地时区计算，见 study/dates.ts 的说明。

export type StudyBackupActionsDeps = {
  historyPruneNoticeKey: StudyDataRuntime["historyPruneNoticeKey"];
  setHistoryPruneAcknowledged: StudyDataRuntime["setHistoryPruneAcknowledged"];
  setHistoryPruneTotal: StudyDataRuntime["setHistoryPruneTotal"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  scheduleHistoryDeletionTombstones: StudyDataRuntime["scheduleHistoryDeletionTombstones"];
  refreshLocalStudyData: StudyDataRuntime["refreshLocalStudyData"];
  notebooks: StudyDataRuntime["notebooks"];
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  customChaptersBySubject: StudyDataRuntime["customChaptersBySubject"];
  isCurrentOwner: StudyDataRuntime["isCurrentOwner"];
  historyPruneAcknowledged: StudyDataRuntime["historyPruneAcknowledged"];
  replaceStudyCollections: StudyDataRuntime["replaceStudyCollections"];
  user: ReturnType<typeof useAuth>["user"];
  historyOwnerRef: React.MutableRefObject<string>;
  notebooksRef: React.MutableRefObject<StudyDataRuntime["notebooks"]>;
  entriesRef: React.MutableRefObject<StudyDataRuntime["entries"]>;
  flashcardsRef: React.MutableRefObject<StudyDataRuntime["flashcards"]>;
  customChaptersBySubjectRef: React.MutableRefObject<StudyDataRuntime["customChaptersBySubject"]>;
  cloudRuntime: Pick<ReturnType<typeof useCloudSyncRuntime>, "schedule">;
};

export default function useStudyBackupActions({
  historyPruneNoticeKey, setHistoryPruneAcknowledged, setHistoryPruneTotal, historyOwnerId, scheduleHistoryDeletionTombstones, refreshLocalStudyData, notebooks, entries, flashcards, customChaptersBySubject, isCurrentOwner, historyPruneAcknowledged, replaceStudyCollections, user, historyOwnerRef, notebooksRef, entriesRef, flashcardsRef, customChaptersBySubjectRef, cloudRuntime
}: StudyBackupActionsDeps) {
  const [backupBusy, setBackupBusy] = useState("");
  const [backupNotice, setBackupNotice] = useState("");
  const [backupError, setBackupError] = useState("");
  const backupImportRunRef = useRef(0);

  const acknowledgeHistoryPrune = async () => {
    try {
      localStorage.setItem(historyPruneNoticeKey(user?.id), "done");
    } catch {}
    setHistoryPruneAcknowledged(true);
    setHistoryPruneTotal(0);
    await refreshLocalStudyData();
  };

  const handleHistoryPruneExport = async () => {
    // 导出失败就停在提示上，不要把还没备份成功的历史删掉。
    if (!(await handleExportStudyBackup())) return;
    await acknowledgeHistoryPrune();
  };
  const handleExportStudyBackup = async () => {
    setBackupBusy("export");
    setBackupError("");
    setBackupNotice("");
    try {
      const backup = await createStudyBackup({
        notebooks,
        // 备份入口按备份记录的出口类型收，集合在这里已经迁过格式
        entries: entries as BackupEntry[],
        flashcards: flashcards as BackupFlashcard[],
        customChaptersBySubject,
        historyOwnerId,
      });
      const fileBytes = downloadStudyBackup(backup);
      const missingImages = backup.warnings?.missingImageCount || 0;
      setBackupNotice(
        backupCopy.exported(formatStorageBytes(fileBytes), missingImages)
      );
      return true;
    } catch (error) {
      setBackupError((error as { message?: string })?.message || backupCopy.exportFailed);
      return false;
    } finally {
      setBackupBusy("");
    }
  };

  const handleImportStudyBackup = async (file: File) => {
    const importOwnerId = String(user?.id || "").trim();
    const importRunId = backupImportRunRef.current + 1;
    backupImportRunRef.current = importRunId;
    const importIsCurrent = () => (
      Boolean(importOwnerId)
      && backupImportRunRef.current === importRunId
      && historyOwnerRef.current === historyOwnerId
      && isCurrentOwner()
    );
    setBackupBusy("import");
    setBackupError("");
    setBackupNotice("");
    let rollbackLocalData = null;
    let importDataSnapshot = null;
    try {
      const backup = await parseStudyBackupFile(file);
      if (!importIsCurrent()) return;
      const summary = studyBackupSummary(backup);
      const confirmed = window.confirm(
        notebooksCopy.backupImportConfirm(summary)
      );
      if (!confirmed) return;
      if (!importIsCurrent()) return;

      const compatibleBackup = {
        ...backup,
        data: {
          ...backup.data,
          entries: backup.data.entries.map((entry) => withUpdatedAt(migrateEntry(entry), backup.exportedAt)) as BackupEntry[],
          flashcards: backup.data.flashcards.map((card) => withUpdatedAt(card, backup.exportedAt)) as BackupFlashcard[],
        },
      };
      importDataSnapshot = {
        notebooks: notebooksRef.current,
        entries: entriesRef.current,
        flashcards: flashcardsRef.current,
        customChaptersBySubject: customChaptersBySubjectRef.current,
      };
      const merged = mergeStudyBackupData(
        // 合并入口按备份记录的出口类型收；集合在这之前已经迁过一遍格式
        importDataSnapshot as Parameters<typeof mergeStudyBackupData>[0],
        compatibleBackup
      );
      rollbackLocalData = persistStudyBackupLocalData(
        merged,
        createAccountStorageAdapter(importOwnerId)
      );
      if (!importIsCurrent()) return;
      let restored;
      try {
        restored = await restoreStudyBackupRecords(compatibleBackup, importOwnerId, {
          prune: historyPruneAcknowledged,
          canStoreImages: true,
        });
      } catch (error) {
        const dataUnchanged = !importDataSnapshot
          || (entriesRef.current === importDataSnapshot.entries
            && notebooksRef.current === importDataSnapshot.notebooks
            && flashcardsRef.current === importDataSnapshot.flashcards
            && customChaptersBySubjectRef.current === importDataSnapshot.customChaptersBySubject);
        // A later same-account edit owns its newer snapshot. Rolling back the
        // import's old localStorage snapshot in that case would erase the edit.
        if (importIsCurrent() && dataUnchanged) rollbackLocalData();
        rollbackLocalData = null;
        throw error;
      }
      if (!importIsCurrent()) return;

      // IndexedDB restore is asynchronous. If the user edited a collection
      // while it was in flight, rebase the backup onto those newest arrays
      // before replacing React state or scheduling the cloud snapshot.
      const dataChangedDuringRestore = importDataSnapshot
        && (entriesRef.current !== importDataSnapshot.entries
          || notebooksRef.current !== importDataSnapshot.notebooks
          || flashcardsRef.current !== importDataSnapshot.flashcards
          || customChaptersBySubjectRef.current !== importDataSnapshot.customChaptersBySubject);
      const finalMerged = dataChangedDuringRestore
        ? mergeStudyBackupData({
            notebooks: notebooksRef.current,
            entries: entriesRef.current as BackupEntry[],
            flashcards: flashcardsRef.current as BackupFlashcard[],
            customChaptersBySubject: customChaptersBySubjectRef.current,
          }, compatibleBackup)
        : merged;
      if (dataChangedDuringRestore) {
        // The first write is no longer a safe rollback target; this second
        // merge preserves the edit and only fills missing imported fields.
        rollbackLocalData = persistStudyBackupLocalData(
          finalMerged,
          createAccountStorageAdapter(importOwnerId)
        );
      }
      if (!importIsCurrent()) return;
      entriesRef.current = finalMerged.entries;
      notebooksRef.current = finalMerged.notebooks;
      flashcardsRef.current = finalMerged.flashcards;
      customChaptersBySubjectRef.current = finalMerged.customChaptersBySubject;

      if (!replaceStudyCollections({
        nextNotebooks: finalMerged.notebooks,
        nextEntries: finalMerged.entries,
        nextFlashcards: finalMerged.flashcards,
        nextChapters: finalMerged.customChaptersBySubject,
      })) return;
      scheduleHistoryDeletionTombstones(restored.historyDeleted);
      const retainedHistorySessions = await refreshLocalStudyData();
      if (!importIsCurrent()) return;
      cloudRuntime.schedule(
        buildLocalCloudRecords({
          entries: entriesRef.current,
          notebooks: notebooksRef.current,
          flashcards: flashcardsRef.current,
          historySessions: retainedHistorySessions,
        })
      );
      markNewDeviceImportImported(importOwnerId);
      setBackupNotice(
        notebooksCopy.backupImportDone({ ...finalMerged, ...restored })
      );
    } catch (error) {
      if (!importIsCurrent()) return;
      const message =
        error instanceof StudyBackupError || error instanceof LocalStudyStorageError
          ? error.message
          : backupCopy.importFailed;
      setBackupError(message);
    } finally {
      if (backupImportRunRef.current === importRunId) setBackupBusy("");
    }
  };

  // 这是给本人排障用的隐藏恢复路径，不出现在普通备份操作里。恢复会把
  // localStorage 和 study-sessions 一起还原到迁移前，图片库不在这次迁移范围内。
  const handleRestorePreMigrationSnapshot = async () => {
    setBackupBusy("migration-restore");
    setBackupError("");
    setBackupNotice("");
    try {
      const latest = await getLatestPreMigrationSnapshot({ ownerId: historyOwnerId });
      if (!latest) {
        setBackupError(backupCopy.noSnapshot);
        return;
      }
      const confirmed = window.confirm(
        notebooksCopy.appMessages.restoreMigration(new Date(latest.createdAt).toLocaleString(intlLocale()))
      );
      if (!confirmed) return;
      const restored = await restorePreMigrationSnapshot({
        snapshotKey: latest.key,
        historyOwnerId,
        // 手动维护恢复的是学习数据；保留迁移完成标记，避免刷新后再次改写同一批旧数据。
        keepMigrationMarker: true,
      });
      const restoredEntries = restored.entriesRaw ? JSON.parse(restored.entriesRaw) : [];
      const restoredCards = restored.flashcardsRaw ? JSON.parse(restored.flashcardsRaw) : [];
      if (!Array.isArray(restoredEntries) || !Array.isArray(restoredCards)) {
        throw new LocalStudyMigrationError(backupCopy.snapshotCorrupt, "snapshot_corrupt");
      }
      const nextRestoredEntries = restoredEntries.map(migrateEntry);
      replaceStudyCollections({
        nextEntries: nextRestoredEntries,
        nextFlashcards: restoredCards,
        nextChapters: customChaptersBySubject,
      });
      writeAccountStorageValue(
        user!.id,
        ACCOUNT_LOCAL_STORAGE_KEYS.entries,
        JSON.stringify(nextRestoredEntries)
      );
      writeAccountStorageValue(
        user!.id,
        ACCOUNT_LOCAL_STORAGE_KEYS.flashcards,
        JSON.stringify(restoredCards)
      );
      await refreshLocalStudyData();
      setBackupNotice(backupCopy.snapshotRestored(restoredEntries.length, restoredCards.length, Number(restored.studySessions) || 0));
    } catch (error) {
      setBackupError((error as { message?: string })?.message || backupCopy.snapshotRestoreFailed);
    } finally {
      setBackupBusy("");
    }
  };

  return { backupBusy, backupNotice, backupError, acknowledgeHistoryPrune, handleHistoryPruneExport, handleExportStudyBackup, handleImportStudyBackup, handleRestorePreMigrationSnapshot };
}
