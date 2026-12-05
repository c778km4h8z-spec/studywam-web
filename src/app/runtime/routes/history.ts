import useStudyViewModel from "../useStudyViewModel.ts";

import useHistoryActions from "../../../history/useHistoryActions.ts";

import { SUBJECTS } from "../../../study/subjects.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import HistorySessionList from "../../../history/HistorySessionList.tsx";

import { HISTORY_TYPE_LABELS } from "../../../history.ts";

import { useTabNavigator } from "../../routeGuards.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";
import type { HistorySession } from "../../../history.ts";

export type HistoryRouteContext = {
  subject: string;
  historySessions: StudyDataRuntime["historySessions"];
  handleClearHistory: ReturnType<typeof useHistoryActions>["handleClearHistory"];
  localStorageError: StudyDataRuntime["localStorageError"];
  historyReady: StudyDataRuntime["historyReady"];
  subjectSolveHistory: ReturnType<typeof useStudyViewModel>["subjectSolveHistory"];
  subjectExplainHistory: ReturnType<typeof useStudyViewModel>["subjectExplainHistory"];
  chatHistory: ReturnType<typeof useStudyViewModel>["chatHistory"];
  handleDeleteHistory: ReturnType<typeof useHistoryActions>["handleDeleteHistory"];
  handleRenameHistory: ReturnType<typeof useHistoryActions>["handleRenameHistory"];
  handleAddHistoryToWrongBook: ReturnType<typeof useHistoryActions>["handleAddHistoryToWrongBook"];
  addingHistoryId: string | null;
  isHistoryLinked: ReturnType<typeof useHistoryActions>["isHistoryLinked"];
  continueHistorySession: ReturnType<typeof useHistoryActions>["continueHistorySession"];
  continuingHistoryId: string;
  historyFocusSessionId: string;
  navigateToTab: ReturnType<typeof useTabNavigator>;
  focusSearchRequested?:boolean;onSearchFocused?:()=>void;
  sessionLabel?: (session: HistorySession) => string;
};

export function buildHistoryRouteProps({
  subject, historySessions, handleClearHistory, localStorageError, historyReady, subjectSolveHistory, subjectExplainHistory, chatHistory, handleDeleteHistory, handleRenameHistory, handleAddHistoryToWrongBook, addingHistoryId, isHistoryLinked, continueHistorySession, continuingHistoryId, historyFocusSessionId, navigateToTab, focusSearchRequested, onSearchFocused, sessionLabel
}: HistoryRouteContext): RouteRuntime["history"] {
  return {
    SUBJECTS,
    subject,
    historySessions,
    handleClearHistory,
    localStorageError,
    historyReady,
    focusSearchRequested, onSearchFocused,
    ...(sessionLabel ? { sessionLabel } : {}),
    subjectSolveHistory,
    subjectExplainHistory,
    chatHistory,
    HISTORY_TYPE_LABELS,
    handleDeleteHistory,
    onRenameHistory: handleRenameHistory,
    handleAddHistoryToWrongBook,
    addingHistoryId,
    isHistoryLinked,
    onContinueHistorySession: continueHistorySession,
    continuingHistoryId,
    focusSessionId: historyFocusSessionId,
    HistorySessionList,
    onBack: () => navigateToTab("mine"),
  };
}
