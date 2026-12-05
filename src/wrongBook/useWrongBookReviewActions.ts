

import { sm2Update, MASTERED_INTERVAL_DAYS } from "../../shared/sm2.ts";
import type { GradedEntry, StudyDataRuntime } from "../study/runtimeTypes.ts";

import { notebooksCopy } from "../copy/notebooks.ts";

import { useAuth } from "../auth/AuthContext.tsx";

import { deleteWrongBookImages } from "../localStudyStorage.ts";

import {
  deleteWrongBookCloudEntry,
} from "../cloudWrongBookImages.ts";

import useSolveSession from "../solve/useSolveSession.ts";

import { entryImageIds } from "../study/studyData.ts";

import { addDays, todayISO } from "../study/dates.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";

export type WrongBookReviewActionsDeps = {
  entries: StudyDataRuntime["entries"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  refreshLocalStudyData: StudyDataRuntime["refreshLocalStudyData"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  persist: StudyDataRuntime["persistEntries"];
  accessToken: ReturnType<typeof useAuth>["accessToken"];
  user: ReturnType<typeof useAuth>["user"];
  refreshSession: ReturnType<typeof useAuth>["refreshSession"];
  clearSession: ReturnType<typeof useAuth>["clearSession"];
  setClassificationEditorEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  setContentEditorEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  solve: Pick<ReturnType<typeof useSolveSession>, "setLastSavedEntryId">;
};

export default function useWrongBookReviewActions({
  entries, historyOwnerId, refreshLocalStudyData, setLocalStorageError, persist, accessToken, user, refreshSession, clearSession, setClassificationEditorEntryId, setContentEditorEntryId, solve
}: WrongBookReviewActionsDeps) {
  const updateReview = (id: string, quality: number) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return false;
    const updatedAt = new Date().toISOString();
    const next = entries.map((e) => {
      if (e.id !== id) return e;
      // SM-2 计算要求 nextReview / easiness 这些字段已经落库，这里按已评分条目收窄
      const graded = e as GradedEntry;
      const { easiness, repetition, interval } = sm2Update(graded, quality);
      return {
        ...e,
        easiness,
        repetition,
        interval,
        nextReview: addDays(todayISO(), interval),
        status: interval >= MASTERED_INTERVAL_DAYS ? "mastered" : "active",
        reviewCount: (Number(graded.reviewCount) || 0) + 1,
        updatedAt,
      };
    });
    return persist(next);
  };

  const deleteEntriesConfirmed = async (ids: string[]) => {
    const deletingIds = new Set(ids);
    const deletingEntries = entries.filter((item) => deletingIds.has(item.id));
    if (!deletingEntries.length) return true;
    setClassificationEditorEntryId((currentId) => currentId && deletingIds.has(currentId) ? null : currentId);
    setContentEditorEntryId((currentId) => currentId && deletingIds.has(currentId) ? null : currentId);
    solve.setLastSavedEntryId((currentId) => currentId && deletingIds.has(currentId) ? null : currentId);
    const storageSaved = persist(entries.filter((entry) => !deletingIds.has(entry.id)), { deletedEntries: deletingEntries });
    if (!storageSaved) {
      setLocalStorageError(wrongBookCopy.deleteStorageFailed);
      return false;
    }
    try {
      const cloudResults = accessToken
        ? await Promise.all(deletingEntries.map((entry) => deleteWrongBookCloudEntry(user!.id, entry.id, {
            accessToken,
            getSession: refreshSession,
            onAuthFailure: clearSession,
          })))
        : [];
      await deleteWrongBookImages(historyOwnerId, deletingEntries.flatMap(entryImageIds));
      await refreshLocalStudyData();
      if (cloudResults.some((deleted) => !deleted)) {
        setLocalStorageError(wrongBookCopy.deleteCloudPending);
      }
    } catch {
      setLocalStorageError(wrongBookCopy.deleteImagesIncomplete);
      return false;
    }
    return true;
  };

  const deleteEntry = async (id: string, { confirm = true }: { confirm?: boolean } = {}) => {
    if (confirm && !window.confirm(wrongBookCopy.deleteConfirm)) return false;
    return deleteEntriesConfirmed([id]);
  };

  const resetAll = async () => {
    if (!window.confirm(notebooksCopy.appMessages.clearAllConfirm)) return;
    const imageIds = entries.flatMap((entry) => entryImageIds(entry));
    setClassificationEditorEntryId(null);
    setContentEditorEntryId(null);
    solve.setLastSavedEntryId(null);
    const storageSaved = persist([], { deletedEntries: entries });
    if (!storageSaved) {
      setLocalStorageError(wrongBookCopy.clearStorageFailed);
      return;
    }
    try {
      const cloudResults = accessToken
        ? await Promise.all(entries.map((entry) => deleteWrongBookCloudEntry(user!.id, entry.id, {
            accessToken,
            getSession: refreshSession,
            onAuthFailure: clearSession,
          })))
        : [];
      await deleteWrongBookImages(historyOwnerId, imageIds);
      await refreshLocalStudyData();
      if (cloudResults.some((deleted) => !deleted)) {
        setLocalStorageError(notebooksCopy.appMessages.clearCloudPending);
      }
    } catch {
      setLocalStorageError(notebooksCopy.appMessages.clearImagePending);
    }
  };

  return { updateReview, deleteEntriesConfirmed, deleteEntry, resetAll };
}
