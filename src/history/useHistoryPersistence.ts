import { syncAnnotationLearning } from "../study/annotationLearningApi.ts";
import { DEFAULT_SUBJECT } from "../study/subjects.ts";

import type { StudyDataRuntime } from "../study/runtimeTypes.ts";

import { buildHistoryMessageRecords, persistHistoryMessageImages } from "./historyImages.ts";

import {
  buildExplainHistoryMessages,
  buildExplainHistorySession,
} from "../explain/explainHistory.ts";

import { HISTORY_TYPES, fallbackHistoryTitle, normalizeHistoryTitle } from "../history.ts";

import { useCloudSyncRuntime } from "../cloud/useCloudSyncController.tsx";

import { reserveHistoryWrite, saveHistorySession, supersededHistoryWrite } from "../localStudyStorage.ts";

import { buildLocalCloudRecords } from "../cloudStudySync.ts";

import useChatThread from "../chat/useChatThread.ts";

import { type ExplainSessionDeps } from "../explain/useExplainSession.ts";
import { type SolveSessionDeps } from "../solve/useSolveSession.ts";
import { normalizeActiveDuration } from "../solve/activeStudyDuration.ts";
import { historyCopy } from "../copy/history.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";
import { isNotebookStudyMode, validNotebookStudyId } from "../../shared/notebookStudy.ts";

export type HistoryPersistenceDeps = {
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  historyPruneAcknowledged: StudyDataRuntime["historyPruneAcknowledged"];
  scheduleHistoryDeletionTombstones: StudyDataRuntime["scheduleHistoryDeletionTombstones"];
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  refreshLocalStudyData: StudyDataRuntime["refreshLocalStudyData"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  hasFeature: (key: string) => boolean;
  historyOwnerRef: React.MutableRefObject<string>;
  explainRouteKeyRef: React.MutableRefObject<string>;
  cloudRuntime: Pick<ReturnType<typeof useCloudSyncRuntime>, "schedule">;
};

/**
 * 每个会话最近一次写入的序号。发送前只等「可恢复的待发状态」，云同步排队等收尾放到后台时，
 * 后台那一半若发现自己已被更新的写入取代，就不再用旧快照排队云同步（新的那次会自己排）。
 */
const latestWriteSeq = new Map<string, number>();
function takeWriteSeq(key: string): number {
  const seq = (latestWriteSeq.get(key) || 0) + 1;
  latestWriteSeq.set(key, seq);
  return seq;
}
const isLatestWrite = (key: string, seq: number) => latestWriteSeq.get(key) === seq;
/**
 * 发送路径拿到返回值后先把请求发出去，再做收尾：浏览器里等主线程空闲（最多 2 秒），
 * 这样构建云同步记录、重读本地数据不会挤在「点发送 → 请求发出」之间；没有 requestIdleCallback 时让出一个宏任务。
 */
const afterRequestStarts = (task: () => void) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => task(), { timeout: 2000 });
  else setTimeout(task, 0);
};

export default function useHistoryPersistence({
  historyOwnerId, historyPruneAcknowledged, scheduleHistoryDeletionTombstones, entries, flashcards, refreshLocalStudyData, setLocalStorageError, hasFeature, historyOwnerRef, explainRouteKeyRef, cloudRuntime
}: HistoryPersistenceDeps) {
  const persistChatHistory: NonNullable<Parameters<typeof useChatThread>[0]["persistChatHistory"]> = async (session, messages, isCurrent) => {
    if (!hasFeature("history") || !session) return;
    const canWrite = () => historyOwnerRef.current === historyOwnerId && (!isCurrent || isCurrent());
    if (!canWrite()) return false;
    try {
      const writeTicket = await reserveHistoryWrite(historyOwnerId, session.id);
      if (!canWrite()) return false;
      await persistHistoryMessageImages(session, messages, historyOwnerId, writeTicket);
      if (!canWrite()) return false;
      const messageRecords = buildHistoryMessageRecords(session, messages);
      const now = new Date().toISOString();
      const historySession = {
        id: session.id,
        ownerId: historyOwnerId,
        subject: "general",
        historyType: HISTORY_TYPES.chat,
        title: normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem),
        problem: session.problem,
        hadImage: Boolean(session.hadImage || messageRecords.some((message) => message.hadImage)),
        wrongBookEntryId: null,
        ...(validNotebookStudyId(session.notebookId) || session.notebookId === null ? { notebookId: session.notebookId } : {}),
        ...(isNotebookStudyMode(session.studyMode) || session.studyMode === null ? { studyMode: session.studyMode } : {}),
        completed: false,
        createdAt: session.createdAt,
        updatedAt: now,
        messages: messageRecords,
      };
      const prunedSessions = await saveHistorySession(historySession, {
        prune: historyPruneAcknowledged,
        writeTicket,
      });
      if (!canWrite()) return false;
      scheduleHistoryDeletionTombstones(prunedSessions);
      cloudRuntime.schedule(
        buildLocalCloudRecords({ entries, flashcards, historySessions: [historySession] })
      );
      await refreshLocalStudyData();
      void syncAnnotationLearning(historyOwnerId, session.id || "", historySession.subject, messageRecords, canWrite).catch(() => {});
      return true;
    } catch (error) {
      if (supersededHistoryWrite(error)) return false;
      if (canWrite()) setLocalStorageError(historyCopy.chatNotSaved);
      return false;
    }
  };

  const persistHistorySnapshot: SolveSessionDeps["persistHistorySnapshot"] = async ({
    session,
    messages,
    subjectKey,
    ownerId,
    isCurrent,
    deferMaintenance = false,
  }) => {
    const writeOwnerId = String(ownerId || historyOwnerId);
    const canWriteForOwner = () => (
      historyOwnerRef.current === writeOwnerId
      && historyOwnerId === writeOwnerId
    );
    const canWrite = () => canWriteForOwner() && (!isCurrent || isCurrent());
    if (!canWrite()) return false;
    const seqKey = `solve:${writeOwnerId}:${session.id}`;
    const seq = takeWriteSeq(seqKey);
    try {
      const writeTicket = await reserveHistoryWrite(writeOwnerId, session.id);
      if (!canWrite()) return false;
      await persistHistoryMessageImages(session, messages, writeOwnerId, writeTicket);
      if (!canWrite()) return false;
      const messageRecords = buildHistoryMessageRecords(session, messages);
      const now = new Date().toISOString();
      const activeDurationMs = normalizeActiveDuration(session.activeDurationMs);
      const lastStoppedAt = typeof session.lastStoppedAt === "string" && !Number.isNaN(Date.parse(session.lastStoppedAt))
        ? session.lastStoppedAt
        : undefined;
      const diagramForbid = normalizeDiagramForbidList(session.diagramForbid);
      const historySession = {
        id: session.id,
        ownerId: writeOwnerId,
        subject: subjectKey || DEFAULT_SUBJECT,
        historyType: HISTORY_TYPES.solve,
        title: normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem),
        problem: session.problem,
        hadImage: Boolean(session.hadImage || messageRecords.some((message) => message.hadImage)),
        wrongBookEntryId: session.wrongBookEntryId || null,
        ...(diagramForbid === null ? {} : { diagramForbid }),
        ...(session.source === "generated_practice" ? { source: session.source } : {}),
        completed: Boolean(session.completed),
        createdAt: session.createdAt,
        updatedAt: now,
        messages: messageRecords,
        ...(activeDurationMs ? { activeDurationMs } : {}),
        ...(lastStoppedAt ? { lastStoppedAt } : {}),
        ...(typeof session.lastStoppedMessageId === "string" ? { lastStoppedMessageId: session.lastStoppedMessageId } : {}),
      };
      if (!canWrite()) return false;
      const prunedSessions = await saveHistorySession(historySession, {
        prune: historyPruneAcknowledged,
        writeTicket,
      });
      if (!canWrite()) return false;
      // 只有后台收尾才需要让位给更新的写入；完整保存（不 defer）与改动前逐步相同。
      const superseded = () => deferMaintenance && !isLatestWrite(seqKey, seq);
      const maintain = async () => {
        scheduleHistoryDeletionTombstones(prunedSessions);
        if (!canWrite()) return;
        if (!superseded()) {
          cloudRuntime.schedule(
            buildLocalCloudRecords({ entries, flashcards, historySessions: [historySession] })
          );
        }
        await refreshLocalStudyData();
        if (superseded()) return;
        void syncAnnotationLearning(writeOwnerId, session.id, historySession.subject, messageRecords, canWrite).catch(() => {});
      };
      if (deferMaintenance) {
        // 会话已可恢复地写下；其余收尾不阻塞请求，失败沿用同一条提示，不重发请求。
        afterRequestStarts(() => {
          void maintain().catch(() => {
            if (canWrite()) setLocalStorageError(historyCopy.solveNotSaved);
          });
        });
      } else {
        if (!canWrite()) return false;
        await maintain();
      }
      if (!canWrite()) return false;
      setLocalStorageError((previous) => previous === historyCopy.solveNotSaved ? "" : previous);
      return true;
    } catch (error) {
      if (supersededHistoryWrite(error)) return false;
      if (canWrite()) setLocalStorageError(historyCopy.solveNotSaved);
      return false;
    }
  };

  const persistExplainHistory: ExplainSessionDeps["persistExplainHistory"] = async ({
    session,
    question,
    subjectKey,
    explanation,
    feedback,
    rawFeedback,
    hadImage,
    images = [],
    followUps = [],
    contextKey = "",
    revisionId = "",
    revisions = [],
    generationStatus,
    isCurrent,
    deferMaintenance = false,
  }) => {
    const canWrite = () => (
      historyOwnerRef.current === historyOwnerId
      && (isCurrent ? isCurrent() : !contextKey || explainRouteKeyRef.current === contextKey)
    );
    if (!canWrite()) return false;
    const baseMessages = buildExplainHistoryMessages({
      question,
      explanation,
      feedback,
      images,
      followUps,
      baseMessageIds: session.baseMessageIds,
      revisionId,
      revisions,
      generationStatus,
    });
    const seqKey = `explain:${historyOwnerId}:${session.id}`;
    const seq = takeWriteSeq(seqKey);
    try {
      const writeTicket = await reserveHistoryWrite(historyOwnerId, session.id);
      if (!canWrite()) return false;
      await persistHistoryMessageImages(session, baseMessages, historyOwnerId, writeTicket);
      if (!canWrite()) return false;
      const messageRecords = buildHistoryMessageRecords(session, baseMessages);
      const historySession = buildExplainHistorySession({
        session,
        ownerId: historyOwnerId,
        subjectKey,
        defaultSubject: DEFAULT_SUBJECT,
        question,
        explanation,
        rawFeedback,
        feedback,
        hadImage,
        messageRecords,
        contextTarget: session.contextTarget,
        revisions,
        now: new Date().toISOString(),
      });
      if (!canWrite()) return false;
      const prunedSessions = await saveHistorySession(historySession, {
        prune: historyPruneAcknowledged,
        writeTicket,
      });
      if (!canWrite()) return false;
      const maintain = async () => {
        scheduleHistoryDeletionTombstones(prunedSessions);
        // 完整保存与改动前相同；只有后台收尾才让位给更新的写入，并多一道 canWrite 守卫。
        if (deferMaintenance && (!canWrite() || !isLatestWrite(seqKey, seq))) {
          if (canWrite()) await refreshLocalStudyData();
          return;
        }
        cloudRuntime.schedule(
          buildLocalCloudRecords({ entries, flashcards, historySessions: [historySession] })
        );
        await refreshLocalStudyData();
      };
      if (deferMaintenance) {
        afterRequestStarts(() => {
          void maintain().catch(() => {
            if (canWrite()) setLocalStorageError(historyCopy.explainNotSaved);
          });
        });
      } else {
        await maintain();
      }
      return true;
    } catch (error) {
      if (supersededHistoryWrite(error)) return false;
      if (canWrite()) setLocalStorageError(historyCopy.explainNotSaved);
      return false;
    }
  };

  return { persistChatHistory, persistHistorySnapshot, persistExplainHistory };
}
