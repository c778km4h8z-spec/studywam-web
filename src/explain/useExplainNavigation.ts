

import useAppNavigation from "../app/runtime/useAppNavigation.ts";
import { SUBJECTS, SUBJECT_LABELS, DEFAULT_SUBJECT } from "../study/subjects.ts";

import type { WrongBookEntry, StudyDataRuntime } from "../study/runtimeTypes.ts";

import { useEffect } from "react";

import useExplainRouteContext from "./useExplainRouteContext.ts";
import {
  createExplainLaunchState,
  EXPLAIN_ROUTE_STATE_KEY,
  queryForExplainTarget,
  resolveExplainContext,
  studentExplanationFromMessages,
  stuckPointTextFromMessages,
  transcriptReference,
} from "./explainContext.ts";

import { readStoredImage } from "../images/imageCompression.ts";

import { getWrongBookImage } from "../localStudyStorage.ts";

import { useRouteTab } from "../app/routeGuards.tsx";

import useExplainSession from "./useExplainSession.ts";
import useSolveSession from "../solve/useSolveSession.ts";

import { entryImageIds } from "../study/studyData.ts";
import { storedProblemText } from "../study/questionLabel.ts";

export type ExplainNavigationDeps = {
  entries: StudyDataRuntime["entries"];
  notebooks?: StudyDataRuntime["notebooks"];
  flashcards: StudyDataRuntime["flashcards"];
  historySessions: StudyDataRuntime["historySessions"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  problemText: StudyDataRuntime["problemText"];
  tab: ReturnType<typeof useRouteTab>;
  explainRouteContext: ReturnType<typeof useExplainRouteContext>;
  explainRef: React.MutableRefObject<ReturnType<typeof useExplainSession>>;
  subject: string;
  handleSubjectChange: (subject: string) => void;
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  solve: Pick<ReturnType<typeof useSolveSession>, "getActiveSessionId" | "activeSubject" | "conversation" | "problemImages">;
  explainContextHydrationRef: React.MutableRefObject<string>;
  explainContextHydrationPendingRef: React.MutableRefObject<string>;
  explainRouteKeyRef: React.MutableRefObject<string>;
  historyOwnerRef: React.MutableRefObject<string>;
};

export default function useExplainNavigation({
  entries, notebooks = [], flashcards, historySessions, historyOwnerId, problemText, tab, explainRouteContext, explainRef, subject, handleSubjectChange, handleTabChange, solve, explainContextHydrationRef, explainContextHydrationPendingRef, explainRouteKeyRef, historyOwnerRef
}: ExplainNavigationDeps) {
  // Contextual explain resolves opaque route state only after the account-scoped
  // collections are available. A source fingerprint allows an initial state-only
  // render to be upgraded to the full local record without resetting later edits.
  useEffect(() => {
    if (tab !== "explain") return undefined;
    const target = explainRouteContext.target;
    if (!target) {
      explainContextHydrationRef.current = "";
      if (explainRef.current.context) explainRef.current.clearContext();
      return undefined;
    }
    const targetRecord = target.kind === "wrong"
      ? entries.find((entry) => entry.id === target.id)
      : target.kind === "card"
        ? flashcards.find((card) => card.id === target.id)
        : historySessions.find((session) => session.id === target.id);
    const relatedSession = target.kind === "wrong" && targetRecord
      ? historySessions.find((session) => (
          session.id === targetRecord.historySessionId || session.wrongBookEntryId === target.id
        ))
      : null;
    const signature = [
      historyOwnerId,
      explainRouteContext.launchState?.reviewAttemptId || "",
      explainRouteContext.key,
      targetRecord?.updatedAt || targetRecord?.dateAdded || targetRecord?.createdAt || "missing",
      relatedSession?.updatedAt || relatedSession?.createdAt || "none",
      explainRouteContext.launchState?.problemText || "",
      explainRouteContext.launchState?.studentExplanation?.length || 0,
      explainRouteContext.launchState?.ownerId || "",
    ].join("|");
    if (
      explainContextHydrationRef.current === signature
      || explainContextHydrationPendingRef.current === signature
    ) return undefined;
    // A source save/refresh must not replace a draft or a checked explanation.
    const current = explainRef.current;
    if (current.context?.target.kind === target.kind && current.context.target.id === target.id
      && current.context.reviewAttemptId === explainRouteContext.launchState?.reviewAttemptId
      && (current.busy || current.feedback || current.text)) return undefined;
    let cancelled = false;
    const contextKey = explainRouteContext.key;
    explainContextHydrationPendingRef.current = signature;
    void resolveExplainContext({
      target,
      launchState: explainRouteContext.launchState,
      currentOwnerId: historyOwnerId,
      wrongEntries: entries,
      notebooks,
      flashcards,
      historySessions,
      subjectLabels: SUBJECT_LABELS,
      subjectKeysByLabel: Object.fromEntries(
        Object.entries(SUBJECT_LABELS).map(([key, label]) => [label, key]),
      ),
      loadImage: (imageId) => getWrongBookImage(historyOwnerId, imageId) as Promise<{ blob?: Blob } | null>,
      readImage: readStoredImage,
    }).then((resolved) => {
      if (
        cancelled
        || explainRouteKeyRef.current !== contextKey
        || historyOwnerRef.current !== historyOwnerId
      ) return;
      explainContextHydrationRef.current = signature;
      if (explainContextHydrationPendingRef.current === signature) {
        explainContextHydrationPendingRef.current = "";
      }
      if (SUBJECTS[resolved.subjectKey] && resolved.subjectKey !== subject) {
        handleSubjectChange(resolved.subjectKey);
      }
      explainRef.current.prepareContext(resolved, contextKey);
    }).catch(() => {
      // An unreadable image is already a per-image degradation. A failed
      // collection lookup leaves the old /explain editor usable instead of a
      // white screen; the opaque target remains visible in the address bar.
      if (explainContextHydrationPendingRef.current === signature) {
        explainContextHydrationPendingRef.current = "";
      }
    });
    return () => {
      cancelled = true;
      if (explainContextHydrationPendingRef.current === signature) {
        explainContextHydrationPendingRef.current = "";
      }
    };
  }, [
    entries, notebooks,
    explainRouteContext.key,
    explainRouteContext.launchState,
    explainRouteContext.target,
    flashcards,
    historyOwnerId,
    historySessions,
    subject,
    tab,
  ]);

  const openExplainContext = (
    target: Parameters<typeof createExplainLaunchState>[0],
    fields: Parameters<typeof createExplainLaunchState>[1] = {},
  ) => {
    if (!target?.kind || !target?.id) return;
    const state = createExplainLaunchState(target, { ...fields, ownerId: historyOwnerId });
    handleTabChange("explain", {
      search: queryForExplainTarget(target),
      state: { [EXPLAIN_ROUTE_STATE_KEY]: state },
    });
  };

  // 复习页顶部不再打开空白题（U3）。/explain 仍支持空上下文，函数先留着。
  const openExplainBlank = () => handleTabChange("explain", { search: "" });

  const openExplainFromSession = () => {
    const sessionId = solve.getActiveSessionId();
    if (!sessionId) return;
    openExplainContext(
      { kind: "session", id: sessionId },
      {
        origin: "session-end",
        subjectKey: solve.activeSubject || subject,
        problemText,
        studentExplanation: studentExplanationFromMessages(solve.conversation),
        historyReference: transcriptReference({ messages: solve.conversation }),
        stuckPoint: stuckPointTextFromMessages(solve.conversation),
        images: solve.problemImages,
      },
    );
  };

  const openExplainFromWrongBook = (entry: WrongBookEntry) => {
    if (!entry?.id) return;
    openExplainContext(
      { kind: "wrong", id: entry.id },
      {
        origin: "wrong-book",
        subjectKey: entry.subject || DEFAULT_SUBJECT,
        problemText: storedProblemText(entry.problem),
        historySessionId: entry.historySessionId,
        imageIds: entryImageIds(entry),
      },
    );
  };

  return { openExplainContext, openExplainBlank, openExplainFromSession, openExplainFromWrongBook };
}
