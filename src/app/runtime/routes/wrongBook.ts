import type { RouteRuntime } from "../../RouteContent.tsx";

import useStudyViewModel from "../useStudyViewModel.ts";

import useExplainNavigation from "../../../explain/useExplainNavigation.ts";

import useWrongBookReviewActions from "../../../wrongBook/useWrongBookReviewActions.ts";
import useWrongBookActions from "../../../wrongBook/useWrongBookActions.ts";

import { CATEGORIES, UNFILLED_REASON, SUBJECTS } from "../../../study/subjects.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import WrongBookEntryCard from "../../../wrongBook/WrongBookEntryCard.tsx";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import type { PracticeQuestion } from "../../../wrongBook/practiceJobs.ts";

import { getWrongBookImage } from "../../../localStudyStorage.ts";

import { useTabNavigator } from "../../routeGuards.tsx";

import useSolveSession from "../../../solve/useSolveSession.ts";

import useWrongBookUiState from "../../../wrongBook/useWrongBookUiState.ts";

import useCardSourceSelection from "../../../flashcards/useCardSourceSelection.ts";

import { daysUntil, formatShort } from "../../../study/dates.ts";

export type WrongBookRouteContext = {
  subject: string;
  subjectViewAll: boolean;
  wrongBookFocusEntryId: string;
  wrongBookActiveList: ReturnType<typeof useStudyViewModel>["wrongBookActiveList"];
  wrongBookMasteredList: ReturnType<typeof useStudyViewModel>["wrongBookMasteredList"];
  wrongBookDueList: ReturnType<typeof useStudyViewModel>["wrongBookDueList"];
  wrongBookUpcomingList: ReturnType<typeof useStudyViewModel>["wrongBookUpcomingList"];
  showQuickAdd: ReturnType<typeof useWrongBookUiState>["showQuickAdd"];
  setShowQuickAdd: ReturnType<typeof useWrongBookUiState>["setShowQuickAdd"];
  quickProblem: ReturnType<typeof useWrongBookUiState>["quickProblem"];
  setQuickProblem: ReturnType<typeof useWrongBookUiState>["setQuickProblem"];
  quickChapter: ReturnType<typeof useWrongBookUiState>["quickChapter"];
  setQuickChapter: ReturnType<typeof useWrongBookUiState>["setQuickChapter"];
  addCustomChapter: ReturnType<typeof useWrongBookActions>["addCustomChapter"];
  allChapters: string[];
  quickCategory: ReturnType<typeof useWrongBookUiState>["quickCategory"];
  setQuickCategory: ReturnType<typeof useWrongBookUiState>["setQuickCategory"];
  addManualWrongBookEntry: ReturnType<typeof useWrongBookActions>["addManualWrongBookEntry"];
  classificationEditorEntryId: string | null;
  contentEditorEntryId: ReturnType<typeof useWrongBookUiState>["contentEditorEntryId"];
  chaptersFor: (subjectKey: string) => string[];
  allFreeMode: ReturnType<typeof useEntitlement>["allFreeMode"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  entries: StudyDataRuntime["entries"];
  retryEntitlement: ReturnType<typeof useEntitlement>["retryEntitlement"];
  cardSources: ReturnType<typeof useCardSourceSelection>;
  setClassificationEditorEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  setContentEditorEntryId: ReturnType<typeof useWrongBookUiState>["setContentEditorEntryId"];
  deleteEntry: ReturnType<typeof useWrongBookReviewActions>["deleteEntry"];
  deleteEntriesConfirmed: ReturnType<typeof useWrongBookReviewActions>["deleteEntriesConfirmed"];
  saveClassification: ReturnType<typeof useWrongBookActions>["saveClassification"];
  saveWrongBookContent: ReturnType<typeof useWrongBookActions>["saveWrongBookContent"];
  renameWrongBookEntry: ReturnType<typeof useWrongBookActions>["renameWrongBookEntry"];
  localWrongBookImagesEnabled: ReturnType<typeof useEntitlement>["localWrongBookImagesEnabled"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  saveEntryStuckPoint: ReturnType<typeof useWrongBookActions>["saveEntryStuckPoint"];
  confirmEntryStuckPoint: ReturnType<typeof useWrongBookActions>["confirmEntryStuckPoint"];
  clearEntryStuckPoint: ReturnType<typeof useWrongBookActions>["clearEntryStuckPoint"];
  openExplainFromWrongBook: ReturnType<typeof useExplainNavigation>["openExplainFromWrongBook"];
  solve: ReturnType<typeof useSolveSession>;
  openGeneratedPractice: (question: PracticeQuestion) => Promise<void>;
  addGeneratedPracticeQuestion: ReturnType<typeof useWrongBookActions>["addGeneratedPracticeQuestion"];
  navigateToTab: ReturnType<typeof useTabNavigator>;
};

export function buildWrongBookRouteProps({
  subject, subjectViewAll, wrongBookFocusEntryId, wrongBookActiveList, wrongBookMasteredList, wrongBookDueList, wrongBookUpcomingList, showQuickAdd, setShowQuickAdd, quickProblem, setQuickProblem, quickChapter, setQuickChapter, addCustomChapter, allChapters, quickCategory, setQuickCategory, addManualWrongBookEntry, classificationEditorEntryId, contentEditorEntryId, chaptersFor, allFreeMode, entitlement, entries, retryEntitlement, cardSources, setClassificationEditorEntryId, setContentEditorEntryId, deleteEntry, deleteEntriesConfirmed, saveClassification, saveWrongBookContent, renameWrongBookEntry, localWrongBookImagesEnabled, historyOwnerId, saveEntryStuckPoint, confirmEntryStuckPoint, clearEntryStuckPoint, openExplainFromWrongBook, solve, openGeneratedPractice, addGeneratedPracticeQuestion, navigateToTab
}: WrongBookRouteContext): RouteRuntime["notebooks"]["wrongBookProps"] {
  return {
    SUBJECTS,
    subject,
    subjectViewAll,
    focusEntryId: wrongBookFocusEntryId,
    activeList: wrongBookActiveList,
    masteredList: wrongBookMasteredList,
    dueList: wrongBookDueList,
    upcomingList: wrongBookUpcomingList,
    showQuickAdd,
    setShowQuickAdd,
    quickProblem,
    setQuickProblem,
    quickChapter,
    setQuickChapter,
    addCustomChapter,
    allChapters,
    quickCategory,
    setQuickCategory,
    CATEGORIES,
    UNFILLED_REASON,
    addEntry: addManualWrongBookEntry,
    classificationEditorEntryId,
    contentEditorEntryId,
    chaptersFor,
    allFree: allFreeMode,
    paid: Boolean(entitlement?.features?.aiPracticeGeneration),
    savedGeneratedQuestionIds: entries
      .map((entry) => entry.generatedQuestionId)
      .filter(Boolean),
    onUsageChange: retryEntitlement,
    cardPickMode: cardSources.pickMode,
    cardPickedIds: cardSources.draftIds,
    onCardPickedIdsChange: cardSources.setDraftIds,
    setClassificationEditorEntryId,
    setContentEditorEntryId,
    deleteEntry,
    deleteEntries: deleteEntriesConfirmed,
    saveClassification,
    saveWrongBookContent,
    renameWrongBookEntry,
    canEditWrongBookImages: localWrongBookImagesEnabled,
    loadWrongBookImage: (imageId: string) => getWrongBookImage(historyOwnerId, imageId),
    formatShort,
    daysUntil,
    WrongBookEntryCard,
    onSaveStuckPoint: saveEntryStuckPoint,
    onConfirmStuckPoint: confirmEntryStuckPoint,
    onClearStuckPoint: clearEntryStuckPoint,
    onOpenExplain: openExplainFromWrongBook,
    actions: {
      redoEntry: solve.openForRedo,
      startGeneratedQuestion: openGeneratedPractice,
      addGeneratedQuestion: addGeneratedPracticeQuestion,
      confirmCardSelection: () => {
        cardSources.commitDraft();
        navigateToTab("notebooks", { search: "?tab=cards" });
      },
      cancelCardSelection: () => {
        cardSources.cancelDraft();
        navigateToTab("notebooks", { search: "?tab=cards" });
      },
      openReview: () => navigateToTab("review"),
    },
  };
}
