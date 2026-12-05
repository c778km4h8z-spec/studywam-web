import { clearReviewCheckpoint } from "../review/reviewCheckpoint.ts";
import { deleteOwnerTeammateImages } from "../teammates/teammateImages.ts";
import { redactAccountMigrationSnapshots } from "../localStudyMigration.ts";
import {
  ACCOUNT_LOCAL_STORAGE_KEYS,
  accountStorageKey,
  readAccountStorageValue,
} from "../account/localAccountStorage.ts";
import {
  createStudyBackup,
  downloadStudyBackup,
  type BackupEntry,
  type BackupFlashcard,
  type BackupHistorySession,
} from "../studyBackup.ts";
import { mergeCloudStudyRecords } from "../cloudStudySync.ts";
import {
  clearBatchCheckSources,
  clearHistorySessions,
  clearHistoryWriteFences,
  deleteWrongBookImages,
  readAllHistorySessionsRaw,
} from "../localStudyStorage.ts";
import { clearReplyRecoveries } from "../ai/replyRecoveryStorage.ts";
import { featureRequest, type RequestOptions } from "./request.ts";
import { materializeCards } from "../../shared/cardGeneration.ts";
import { mergeGeneratedCards } from "../flashcards/generatedCardStorage.ts";
import { readNotebooks } from "../notebooks/notebookStore.ts";
import { memoryCopy } from "../copy/memory.ts";
import { communityCopy } from "../copy/community.ts";
import { localDateISO } from "../study/dates.ts";
function localData(userId: string) {
  const read = (key: string, fallback: unknown) => {
    const raw = readAccountStorageValue(userId, key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error(communityCopy.localDataInvalid);
    }
  };
  return {
    notebooks: readNotebooks(userId),
    entries: read(ACCOUNT_LOCAL_STORAGE_KEYS.entries, []) as any[],
    flashcards: read(ACCOUNT_LOCAL_STORAGE_KEYS.flashcards, []) as any[],
    customChaptersBySubject: read(
      ACCOUNT_LOCAL_STORAGE_KEYS.customChapters,
      {},
    ) as Record<string, string[]>,
  };
}
export async function exportRestrictedAccount(
  userId: string,
  options: RequestOptions,
) {
  const local = localData(userId),
    records: any[] = [];
  let generated: any[] = [];
  for (const action of ["export", "exportCards"]) {
    for (let offset = 0; ; offset += 50) {
      const d = await featureRequest(
        "account-status",
        { action, offset },
        options,
      );
      const rows = d.records;
      if (!Array.isArray(rows)) throw new Error(communityCopy.exportIncomplete);
      if (action === "export") records.push(...rows);
      else generated.push(...rows);
      if (rows.length < 50) break;
    }
  }
  const historySessions = await readAllHistorySessionsRaw(userId);
  const merged = mergeCloudStudyRecords(
    { ...local, historySessions } as any,
    records.map((r) => ({
      recordType: r.record_type,
      localId: r.local_id,
      subject: r.subject,
      payload: r.payload,
      deletedAt: r.deleted_at,
      updatedAt: r.updated_at,
    })) as any,
    { historyOwnerId: userId },
  );
  // 合并结果是没有逐字段校验的自由记录；备份构建器在写入前仍按名校验这些字段。
  const cards = mergeGeneratedCards(
    merged.flashcards as BackupFlashcard[],
    generated.flatMap(materializeCards),
  );
  const backup = await createStudyBackup({
    entries: merged.entries as BackupEntry[],
    flashcards: cards,
    notebooks: merged.notebooks,
    customChaptersBySubject: local.customChaptersBySubject,
    historyOwnerId: userId,
  });
  backup.data.historySessions = merged.historySessions.map(
    ({ ownerId: _ownerId, ...session }: any) => session,
  ) as BackupHistorySession[];
  downloadStudyBackup(backup);
  await exportLearningMemories(options);
  return backup.warnings!.missingImageCount;
}
/** 学习记忆只存在服务端，单独导出成一个 JSON 文件；没有记忆时不下载。 */
async function exportLearningMemories(options: RequestOptions) {
  const records: unknown[] = [];
  for (let offset = 0; ; offset += 50) {
    const d = await featureRequest("account-status", { action: "exportMemories", offset }, options);
    if (!Array.isArray(d.records)) throw new Error(communityCopy.exportIncomplete);
    records.push(...d.records);
    if (d.records.length < 50) break;
  }
  if (!records.length) return;
  const date = localDateISO(new Date());
  const blob = new Blob([JSON.stringify({ kind: "studywam-learning-memories", version: 1, exportedAt: new Date().toISOString(), memories: records }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = memoryCopy.exportFileName(date);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function clearAccountLocalData(userId: string) {
  const local = localData(userId),
    ids = local.entries.flatMap((e) =>
      e.imageIds?.length ? e.imageIds : e.imageId ? [e.imageId] : [],
    );
  let ownsLegacy = false;
  try {
    ownsLegacy =
      JSON.parse(
        localStorage.getItem("studywam-account-v1:legacy-claim") || "{}",
      ).userId === userId;
  } catch {}
  // Imported backups may reuse image IDs across accounts; retain any still referenced by another owner.
  const sharedIds = new Set<string>();
  for (const key of Object.keys(localStorage)) {
    if (
      key.startsWith("studywam-account-v1:") &&
      key.endsWith(":error-log") &&
      key !== accountStorageKey(userId, "error-log")
    ) {
      try {
        for (const e of JSON.parse(localStorage.getItem(key) || "[]"))
          for (const id of e.imageIds?.length
            ? e.imageIds
            : e.imageId
              ? [e.imageId]
              : [])
            sharedIds.add(id);
      } catch {}
    }
  }
  ids.push(...await redactAccountMigrationSnapshots(userId, ownsLegacy));
  if (ownsLegacy) { try { for (const e of JSON.parse(localStorage.getItem("error-log") || "[]")) ids.push(...(e.imageIds?.length ? e.imageIds : e.imageId ? [e.imageId] : [])); } catch {} }
  if (ownsLegacy) {
    for (const key of Object.values(ACCOUNT_LOCAL_STORAGE_KEYS))
      localStorage.removeItem(key);
    localStorage.removeItem("studywam-account-v1:legacy-claim");
  }
  await deleteWrongBookImages(userId, ids.filter((id) => !sharedIds.has(id)));
  await clearReviewCheckpoint(userId);
  await clearHistorySessions(userId);
  await deleteOwnerTeammateImages(userId);
  await clearReplyRecoveries(userId);
  await clearHistoryWriteFences(userId);
  await clearBatchCheckSources(userId);
  const prefix = accountStorageKey(userId, "");
  for (const store of [localStorage, sessionStorage]) {
    const keys = Object.keys(store).filter(
      (k) =>
        k.startsWith(prefix) ||
        k === `studywam-cloud-sync-queue-v1:${encodeURIComponent(userId)}` ||
        k === `studywam-cloud-sync-retry-policy-v3:${encodeURIComponent(userId)}` ||
        k.includes(`:${userId}:`) ||
        k.endsWith(`:${userId}`),
    );
    for (const key of keys) store.removeItem(key);
  }
}
