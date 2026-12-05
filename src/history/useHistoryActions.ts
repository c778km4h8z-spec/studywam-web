import { useEffect, useRef } from "react";
import useWrongBookActions from "../wrongBook/useWrongBookActions.ts";

import useAppNavigation from "../app/runtime/useAppNavigation.ts";
import { UNCLASSIFIED_TOPIC, UNFILLED_REASON, DEFAULT_SUBJECT } from "../study/subjects.ts";

import type { StudyDataRuntime } from "../study/runtimeTypes.ts";
import type { StoredHistorySession } from "./runtimeTypes.ts";

import { restoreHistoryMessages, persistedImageStateFromSession, historyQuestionImages } from "./historyImages.ts";

import { notebooksCopy } from "../copy/notebooks.ts";

import { HISTORY_TYPES, fallbackHistoryTitle, historyProblemForWrongBook, normalizeHistoryTitle } from "../history.ts";

import { useCloudSyncRuntime } from "../cloud/useCloudSyncController.tsx";

import { LocalStudyStorageError, clearHistorySessions, deleteHistorySession, patchHistorySessionMetadata } from "../localStudyStorage.ts";

import {
  buildLocalCloudRecords,
  createCloudTombstone,
} from "../cloudStudySync.ts";

import useChatThread, { type ChatMessage } from "../chat/useChatThread.ts";

import useExplainSession from "../explain/useExplainSession.ts";
import useSolveSession from "../solve/useSolveSession.ts";

import { entryImageIds } from "../study/studyData.ts";
import { historyCopy } from "../copy/history.ts";
import { cloudCopy } from "../copy/cloud.ts";
import { uiCopy } from "../copy/ui.ts";
import { redactTeammateRecoveriesForSessions } from "../ai/replyRecoveryStorage.ts";

export type HistoryActionsDeps = {
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  historySessions: StudyDataRuntime["historySessions"];
  setHistorySessions: StudyDataRuntime["setHistorySessions"];
  historyPruneAcknowledged: StudyDataRuntime["historyPruneAcknowledged"];
  scheduleHistoryDeletionTombstones: StudyDataRuntime["scheduleHistoryDeletionTombstones"];
  refreshLocalStudyData: StudyDataRuntime["refreshLocalStudyData"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  continuingHistoryId: string;
  setContinuingHistoryId: React.Dispatch<React.SetStateAction<string>>;
  addingHistoryId: string | null;
  setAddingHistoryId: React.Dispatch<React.SetStateAction<string | null>>;
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  handleSubjectChange: (subject: string) => void;
  addEntry: ReturnType<typeof useWrongBookActions>["addEntry"];
  solve: Pick<ReturnType<typeof useSolveSession>, "resumeHistorySession" | "renameActiveSession">;
  explain: Pick<ReturnType<typeof useExplainSession>, "resume" | "renameActiveSession">;
  chatThread: Pick<ReturnType<typeof useChatThread>, "resume"> & Partial<Pick<ReturnType<typeof useChatThread>, "renameActiveSession">>;
  cloudRuntime: Pick<ReturnType<typeof useCloudSyncRuntime>, "schedule"> & Partial<Pick<ReturnType<typeof useCloudSyncRuntime>, "restoreConversation">>;
};

/** 打开历史失败的原因代码；只用于选提示和 console.warn，不带对话原文。 */
export type HistoryOpenFailure = "offline" | "summary_only" | "restore_unavailable" | "restore_empty" | "restore_still_summary" | "restore_failed";
class HistoryOpenError extends Error {
  reason: HistoryOpenFailure;
  constructor(reason: HistoryOpenFailure, message: string) { super(message); this.name = "HistoryOpenError"; this.reason = reason; }
}
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
/** 恢复函数抛出的“云端没有这段完整对话”（cloudCopy.cloudMissing），按文案识别，因为底层只抛 Error。 */
const isCloudMissing = (error: unknown) => (error as Error)?.message === cloudCopy.cloudMissing;

function openFailure(reason: HistoryOpenFailure, cause?: unknown): HistoryOpenError {
  console.warn("[history] open failed:", reason, cause instanceof Error ? cause.name : "");
  const message = reason === "offline" ? historyCopy.cloudLoadFailed
    : reason === "summary_only" ? historyCopy.cloudSummaryOnly
      : historyCopy.cloudFetchFailed;
  return new HistoryOpenError(reason, message);
}

export default function useHistoryActions({
  entries, historyOwnerId, historySessions, setHistorySessions, refreshLocalStudyData, setLocalStorageError, continuingHistoryId, setContinuingHistoryId, addingHistoryId, setAddingHistoryId, handleTabChange, handleSubjectChange, addEntry, solve, explain, chatThread, cloudRuntime
}: HistoryActionsDeps) {
  const hydrate = async (session: StoredHistorySession): Promise<StoredHistorySession> => {
    if (!session.summaryOnly) return session;
    if (!cloudRuntime.restoreConversation) throw openFailure(isOffline() ? "offline" : "restore_unavailable");
    let restored;
    try {
      restored = await cloudRuntime.restoreConversation(session.id);
    } catch (error) {
      if (error instanceof HistoryOpenError) throw error;
      // 已经有明确提示的失败（图片校验、本机已改、被取消）保持原文；其余按原因分类。
      if (isCloudMissing(error)) throw openFailure("summary_only", error);
      if (isOffline()) throw openFailure("offline", error);
      if (error instanceof LocalStudyStorageError || (error as Error)?.name === "AbortError") throw error;
      throw openFailure("restore_failed", error);
    }
    if (!restored) throw openFailure(isOffline() ? "offline" : "restore_empty");
    if (restored.summaryOnly) throw openFailure(isOffline() ? "offline" : "restore_still_summary");
    return restored as StoredHistorySession;
  };
  // 只清“打开历史失败”留下的提示，其它错误（保存失败、删除失败……）不动。
  const openErrorRef = useRef("");
  const clearHistoryOpenError = () => {
    const message = openErrorRef.current;
    if (!message) return;
    openErrorRef.current = "";
    setLocalStorageError((current) => current === message ? "" : current);
  };
  const continuationRef = useRef<{ id: string; applying?: Promise<unknown> } | null>(null);
  const replacingRef = useRef(false);
  const actionScopeRef = useRef({ ownerId: historyOwnerId, active: true });
  if (actionScopeRef.current.ownerId !== historyOwnerId) actionScopeRef.current = { ownerId: historyOwnerId, active: true };
  useEffect(() => {
    const scope = actionScopeRef.current;
    scope.active = true;
    return () => { scope.active = false; continuationRef.current = null; };
  }, [historyOwnerId]);

  // Invalidate pending image I/O and serialize the replacement with an active resume.
  const replaceHistoryContinuation = async (replace: () => Promise<void>) => {
    if (replacingRef.current) return;
    replacingRef.current = true;
    const pending = continuationRef.current;
    continuationRef.current = null;
    clearHistoryOpenError();
    setContinuingHistoryId("");
    try {
      if (pending?.applying) await pending.applying.catch(() => undefined);
      await replace();
    } finally {
      replacingRef.current = false;
    }
  };

  /**
   * silent：打开 App 时自动接上今天的老师对话（teacherThread/useTeacherResume）。不切页、不弹错误；
   * stillValid 在套用前复查用户有没有已经开始别的事。只接做题类对话。返回是否接上。
   */
  const runContinue = async (session: StoredHistorySession, options?: { silent?: boolean; stillValid?: () => boolean }): Promise<boolean> => {
    if (!session || continuationRef.current || replacingRef.current) return false;
    const silent = Boolean(options?.silent);
    if (silent && (session.historyType === HISTORY_TYPES.chat || session.historyType === HISTORY_TYPES.explain || session.summaryOnly)) return false;
    let applied = false;
    const continuation = { id: session.id } as { id: string; applying?: Promise<unknown> };
    continuationRef.current = continuation;
    if (!silent) clearHistoryOpenError();
    // 静默接上不占用 continuingHistoryId：它同时是“用户已经在继续别的历史”的信号，自动恢复不能自己拦自己。
    if (!silent) setContinuingHistoryId(session.id);
    try {
      session = await hydrate(session);
      if (continuationRef.current !== continuation) return false;
      const sessionSubject = session.subject || DEFAULT_SUBJECT;
      const fallbackImageIds = historyImageIdsForSession(session);
      if (session.historyType === HISTORY_TYPES.chat) {
        handleTabChange("chat");
        const restoredMessages = await restoreHistoryMessages(session, historyOwnerId, fallbackImageIds);
        if (continuationRef.current !== continuation) return false;
        const { persistedMessageImageIds } = persistedImageStateFromSession(session, fallbackImageIds);
        // 恢复出来的记录带 id/role，只是公共类型按宽松形状收，这里按聊天侧的入口类型收窄
        continuation.applying = Promise.resolve(chatThread.resume({ ...session, persistedMessageImageIds }, restoredMessages as ChatMessage[]));
        await continuation.applying;
      } else if (session.historyType === HISTORY_TYPES.explain) {
        handleTabChange("explain");
        handleSubjectChange(sessionSubject);
        const restoredMessages = await restoreHistoryMessages(session, historyOwnerId, fallbackImageIds);
        if (continuationRef.current !== continuation) return false;
        const { persistedMessageImageIds } = persistedImageStateFromSession(session, fallbackImageIds);
        continuation.applying = Promise.resolve(explain.resume({ ...session, persistedMessageImageIds }, restoredMessages));
        await continuation.applying;
      } else {
        if (!silent) {
          handleTabChange("solve");
          handleSubjectChange(sessionSubject);
        }
        const restoredMessages = await restoreHistoryMessages(session, historyOwnerId, fallbackImageIds);
        if (continuationRef.current !== continuation) return false;
        if (silent && options?.stillValid && !options.stillValid()) return false;
        if (silent) handleSubjectChange(sessionSubject);
        const { persistedMessageImageIds } = persistedImageStateFromSession(session, fallbackImageIds);
        continuation.applying = Promise.resolve(solve.resumeHistorySession(session, restoredMessages, persistedMessageImageIds));
        await continuation.applying;
        applied = true;
      }
    } catch (error) {
      if (silent) return false;
      const message = (error as Error)?.message || historyCopy.cloudFetchFailed;
      if (error instanceof HistoryOpenError) openErrorRef.current = message;
      setLocalStorageError(message);
    } finally {
      if (continuationRef.current === continuation) {
        continuationRef.current = null;
        if (!silent) setContinuingHistoryId("");
      }
    }
    return applied;
  };

  const continueHistorySession = async (session: StoredHistorySession) => { await runContinue(session); };
  /** 打开 App 时静默接上今天的老师对话（teacherThread/useTeacherResume）。返回是否接上。 */
  const resumeTeacherSilently = (session: StoredHistorySession, options?: { stillValid?: () => boolean }) => runContinue(session, { ...options, silent: true });

  const isHistoryLinked = (session: StoredHistorySession) => {
    const sessionId = String(session?.id || "").trim();
    return Boolean(
      (session?.wrongBookEntryId && entries.some((entry) => entry.id === session.wrongBookEntryId))
      || (sessionId && entries.some((entry) => entry.historySessionId === sessionId))
    );
  };

  // 仅供尚未迁移、缺少自身图片引用的旧历史使用。
  const historyImageIdsForSession = (session: StoredHistorySession) => {
    const firstMessage = session?.messages?.[0] as { imageIds?: unknown[] } | undefined;
    if (session?.cloudCanonical || firstMessage?.imageIds?.length) return [];
    const sessionId = String(session?.id || "").trim();
    const contextTarget = session?.contextTarget as { kind?: unknown; id?: unknown } | undefined;
    const contextWrongId = contextTarget?.kind === "wrong"
      ? String(contextTarget.id || "").trim()
      : "";
    const linkedEntry = entries.find((entry) => (
      entry.id === session?.wrongBookEntryId
      || (contextWrongId && entry.id === contextWrongId)
      || (sessionId && entry.historySessionId === sessionId)
    ));
    return entryImageIds(linkedEntry);
  };

  const handleAddHistoryToWrongBook = async (session: StoredHistorySession) => {
    const sessionId = String(session?.id || "").trim();
    if (!sessionId || addingHistoryId || isHistoryLinked(session)) return;
    const scope = actionScopeRef.current;
    const isCurrent = () => actionScopeRef.current === scope && scope.ownerId === historyOwnerId && scope.active;
    if (!isCurrent()) return;

    setAddingHistoryId(sessionId);
    setLocalStorageError("");
    let entryId = null;
    try {
      session = await hydrate(session);
      if (!isCurrent()) return;
      const images = await historyQuestionImages(session, historyOwnerId, historyImageIdsForSession(session));
      if (!isCurrent()) return;
      entryId = await addEntry(
        historyProblemForWrongBook(session),
        UNCLASSIFIED_TOPIC,
        UNFILLED_REASON,
        session.subject || DEFAULT_SUBJECT,
        images,
        false,
        { historySessionId: sessionId },
        { title: normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem) }
      );
      if (!entryId || !isCurrent()) return;
      const linkedSession = await patchHistorySessionMetadata(historyOwnerId, sessionId, { wrongBookEntryId: entryId }) as StoredHistorySession;
      if (!isCurrent()) return;
      setHistorySessions((current) => current.map((item) => item.id === sessionId ? linkedSession : item));
      cloudRuntime.schedule(
        buildLocalCloudRecords({ historySessions: [linkedSession] })
      );
      await refreshLocalStudyData();
    } catch (error) {
      if (!isCurrent()) return;
      setLocalStorageError(
        entryId
          ? notebooksCopy.saveActions.historyLinkFailed
          : error instanceof LocalStudyStorageError
            ? error.message
            : notebooksCopy.saveActions.saveFailed
      );
    } finally {
      if (isCurrent()) setAddingHistoryId(null);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    const session = historySessions.find((item) => item.id === id);
    const title = normalizeHistoryTitle(session?.title) || fallbackHistoryTitle(session?.problem);
    if (!window.confirm(notebooksCopy.appMessages.deleteHistoryConfirm(title))) return;
    try {
      await deleteHistorySession(historyOwnerId, id);
      // History and reply receipts live in separate IndexedDB databases. Redact
      // immediately after the parent is fenced/deleted, without removing the
      // stopped job identity needed by the cancellation outbox.
      let recoveryCleanupFailed = false;
      try { await redactTeammateRecoveriesForSessions(historyOwnerId, [id]); } catch { recoveryCleanupFailed = true; }
      const tombstone = createCloudTombstone({
        recordType: "history",
        localId: id,
        subject: session?.subject || DEFAULT_SUBJECT,
        updatedAt: new Date().toISOString(),
      });
      if (tombstone) cloudRuntime.schedule([tombstone]);
      await refreshLocalStudyData();
      if (recoveryCleanupFailed) setLocalStorageError(historyCopy.recoveryCleanupFailedAfterDelete);
    } catch {
      setLocalStorageError(historyCopy.deleteFailed);
    }
  };

  const handleRenameHistory = async (id: string, title: string) => {
    const scope = actionScopeRef.current;
    const isCurrent = () => actionScopeRef.current === scope && scope.ownerId === historyOwnerId && scope.active;
    if (!isCurrent()) return;
    try {
      let session = historySessions.find((item) => item.id === id);
      if (!session) throw new Error(historyCopy.notFound);
      session = await hydrate(session as StoredHistorySession);
      if (!isCurrent()) return;
      const nextTitle = normalizeHistoryTitle(title);
      if (!nextTitle) throw new Error(uiCopy.nameEmpty);
      const updatedSession = await patchHistorySessionMetadata(historyOwnerId, id, { title: nextTitle }) as StoredHistorySession;
      if (!isCurrent()) return;
      solve.renameActiveSession(id, nextTitle);
      explain.renameActiveSession(id, nextTitle);
      chatThread.renameActiveSession?.(id, nextTitle);
      setHistorySessions((current) => current.map((item) => item.id === id ? updatedSession : item));
      cloudRuntime.schedule(
        buildLocalCloudRecords({ historySessions: [updatedSession] })
      );
      await refreshLocalStudyData();
    } catch (error) {
      if (isCurrent()) throw error;
    }
  };

  const handleClearHistory = async () => {
    if (!window.confirm(notebooksCopy.appMessages.clearHistoryConfirm)) return;
    try {
      await clearHistorySessions(historyOwnerId);
      let recoveryCleanupFailed = false;
      try { await redactTeammateRecoveriesForSessions(historyOwnerId); } catch { recoveryCleanupFailed = true; }
      const deletedAt = new Date().toISOString();
      const tombstones = historySessions
        .map((session) => createCloudTombstone({
          recordType: "history",
          localId: session.id,
          subject: session.subject || DEFAULT_SUBJECT,
          updatedAt: deletedAt,
        }))
        .filter(Boolean);
      if (tombstones.length) cloudRuntime.schedule(tombstones);
      await refreshLocalStudyData();
      if (recoveryCleanupFailed) setLocalStorageError(historyCopy.recoveryCleanupFailedAfterClear);
    } catch {
      setLocalStorageError(historyCopy.pruneFailed);
    }
  };

  return { continueHistorySession, resumeTeacherSilently, replaceHistoryContinuation, clearHistoryOpenError, isHistoryLinked, historyImageIdsForSession, handleAddHistoryToWrongBook, handleDeleteHistory, handleRenameHistory, handleClearHistory };
}
