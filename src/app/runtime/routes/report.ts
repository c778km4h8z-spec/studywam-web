import useStudyViewModel from "../useStudyViewModel.ts";

import useWrongBookReviewActions from "../../../wrongBook/useWrongBookReviewActions.ts";

import { SUBJECTS, SCIENCE_SUBJECTS } from "../../../study/subjects.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import { REPORT_TOP_LIMIT, topicLabelFor, reasonLabelFor, percentFor } from "../../../report/wrongBookStats.ts";

import ReportRankingList from "../../../report/ReportRankingList.tsx";

import { useAuth } from "../../../auth/AuthContext.tsx";
import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { chartColors } from "../../../theme.ts";

import { useNotebookNavigator, useTabNavigator } from "../../routeGuards.tsx";

import useSolveSession from "../../../solve/useSolveSession.ts";

import useCardSourceSelection from "../../../flashcards/useCardSourceSelection.ts";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type ReportRouteContext = {
  subject: string;
  scienceSubjectEntries: ReturnType<typeof useStudyViewModel>["scienceSubjectEntries"];
  subjectEntries: ReturnType<typeof useStudyViewModel>["subjectEntries"];
  subjectStats: ReturnType<typeof useStudyViewModel>["subjectStats"];
  scienceStats: ReturnType<typeof useStudyViewModel>["scienceStats"];
  chart: ReturnType<typeof chartColors>;
  resetAll: ReturnType<typeof useWrongBookReviewActions>["resetAll"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  historySessions: StudyDataRuntime["historySessions"];
  flashcards: StudyDataRuntime["flashcards"];
  accessToken: ReturnType<typeof useAuth>["accessToken"];
  refreshSession: ReturnType<typeof useAuth>["refreshSession"];
  clearSession: ReturnType<typeof useAuth>["clearSession"];
  refreshEntitlement: ReturnType<typeof useEntitlement>["refreshEntitlement"];
  navigateToTab: ReturnType<typeof useTabNavigator>;
  setSubjectViewAll: React.Dispatch<React.SetStateAction<boolean>>;
  setWrongBookFocusEntryId: React.Dispatch<React.SetStateAction<string>>;
  entries: StudyDataRuntime["entries"];
  navigateToNotebook: ReturnType<typeof useNotebookNavigator>;
  setHistoryFocusSessionId: React.Dispatch<React.SetStateAction<string>>;
  solve: ReturnType<typeof useSolveSession>;
  cardSources: ReturnType<typeof useCardSourceSelection>;
};

export function buildReportRouteProps({
  subject, scienceSubjectEntries, subjectEntries, subjectStats, scienceStats, chart, resetAll, entitlement, historySessions, flashcards, accessToken, refreshSession, clearSession, refreshEntitlement, navigateToTab, setSubjectViewAll, setWrongBookFocusEntryId, entries, navigateToNotebook, setHistoryFocusSessionId, solve, cardSources
}: ReportRouteContext): RouteRuntime["report"] {
  return {
    SUBJECTS,
    subject,
    SCIENCE_SUBJECTS,
    scienceSubjectEntries,
    subjectEntries,
    subjectStats,
    scienceStats,
    chart,
    REPORT_TOP_LIMIT,
    percentFor,
    topicLabelFor,
    reasonLabelFor,
    resetAll,
    ReportRankingList,
    entitlement,
    historySessions,
    flashcards,
    accessToken,
    refreshSession,
    clearSession,
    refreshEntitlement,
    onOpenReview: () => navigateToTab("review"),
    onOpenWrongBook: (entryId = "") => {
      setSubjectViewAll(true);
      setWrongBookFocusEntryId(entryId || "");
      const entry = entries.find((item) => item.id === entryId);
      navigateToNotebook(entryId ? { notebookId: String(entry?.notebookId || "pending"), focus: entryId } : {});
    },
    onOpenHistory: (sessionId = "") => {
      setHistoryFocusSessionId(sessionId || "");
      navigateToTab("history");
    },
    onRedoWrongBook: (entryId = "") => {
      const entry = entries.find((candidate) => candidate.id === entryId);
      if (!entry) {
        setSubjectViewAll(true);
        setWrongBookFocusEntryId(entryId || "");
        navigateToNotebook(entryId ? { focus: entryId } : {});
        return;
      }
      void solve.openForRedo(entry);
    },
    onPrepareCard: (entryId = "") => {
      const entry = entries.find((candidate) => candidate.id === entryId);
      if (!entry) {
        setSubjectViewAll(true);
        setWrongBookFocusEntryId(entryId || "");
        navigateToNotebook(entryId ? { focus: entryId } : {});
        return;
      }
      setSubjectViewAll(true);
      cardSources.beginPick((id) => entries.some((candidate) => candidate.id === id));
      cardSources.setDraftIds([entry.id]);
      navigateToNotebook({ notebookId: String(entry.notebookId || "pending"), focus: entry.id });
    },
    onBack: () => navigateToTab("mine"),
  };
}
