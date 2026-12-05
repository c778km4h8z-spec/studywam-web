import type { RouteRuntime } from "../../RouteContent.tsx";

import useStudyViewModel from "../useStudyViewModel.ts";

import useFlashcardActions from "../../../flashcards/useFlashcardActions.ts";

import { DEFAULT_SUBJECT, FLASHCARD_SUBJECTS } from "../../../study/subjects.ts";

import type { StudyCard, StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useNotebookNavigator, useTabNavigator } from "../../routeGuards.tsx";

import useCardsUiState from "../../../flashcards/useCardsUiState.ts";
import useCardSourceSelection from "../../../flashcards/useCardSourceSelection.ts";

import { daysUntil, formatShort } from "../../../study/dates.ts";

export type CardsRouteContext = {
  cardSources: ReturnType<typeof useCardSourceSelection>;
  entries: StudyDataRuntime["entries"];
  allFreeMode: ReturnType<typeof useEntitlement>["allFreeMode"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  retryEntitlement: ReturnType<typeof useEntitlement>["retryEntitlement"];
  viewDueCards: ReturnType<typeof useStudyViewModel>["viewDueCards"];
  currentSubjectLabel: ReturnType<typeof useStudyViewModel>["currentSubjectLabel"];
  subjectViewAll: boolean;
  showAddCard: ReturnType<typeof useCardsUiState>["showAddCard"];
  setShowAddCard: ReturnType<typeof useCardsUiState>["setShowAddCard"];
  cardSubject: ReturnType<typeof useCardsUiState>["cardSubject"];
  setCardSubject: ReturnType<typeof useCardsUiState>["setCardSubject"];
  cardChapter: ReturnType<typeof useCardsUiState>["cardChapter"];
  setCardChapter: ReturnType<typeof useCardsUiState>["setCardChapter"];
  cardFront: ReturnType<typeof useCardsUiState>["cardFront"];
  setCardFront: ReturnType<typeof useCardsUiState>["setCardFront"];
  cardBack: ReturnType<typeof useCardsUiState>["cardBack"];
  setCardBack: ReturnType<typeof useCardsUiState>["setCardBack"];
  addFlashcard: ReturnType<typeof useFlashcardActions>["addFlashcard"];
  viewUpcomingCards: ReturnType<typeof useStudyViewModel>["viewUpcomingCards"];
  revealedIds: ReturnType<typeof useCardsUiState>["revealedIds"];
  toggleReveal: ReturnType<typeof useFlashcardActions>["toggleReveal"];
  updateCardReview: ReturnType<typeof useFlashcardActions>["updateCardReview"];
  deleteFlashcard: ReturnType<typeof useFlashcardActions>["deleteFlashcard"];
  viewMasteredCards: ReturnType<typeof useStudyViewModel>["viewMasteredCards"];
  subject: string;
  setSubjectViewAll: React.Dispatch<React.SetStateAction<boolean>>;
  navigateToNotebook: ReturnType<typeof useNotebookNavigator>;
  saveGeneratedCardsToNotebook: (cards: StudyCard[], preferredNotebookId?: string) => Promise<boolean | null>;
  navigateToTab: ReturnType<typeof useTabNavigator>;
};

export function buildCardsRouteProps({
  cardSources, entries, allFreeMode, entitlement, retryEntitlement, viewDueCards, currentSubjectLabel, subjectViewAll, showAddCard, setShowAddCard, cardSubject, setCardSubject, cardChapter, setCardChapter, cardFront, setCardFront, cardBack, setCardBack, addFlashcard, viewUpcomingCards, revealedIds, toggleReveal, updateCardReview, deleteFlashcard, viewMasteredCards, subject, setSubjectViewAll, navigateToNotebook, saveGeneratedCardsToNotebook, navigateToTab
}: CardsRouteContext): RouteRuntime["notebooks"]["cardsProps"] {
  return {
    selectedSourceEntries: cardSources.sourceIds
      .map((id) => entries.find((entry) => entry.id === id))
      .filter(Boolean),
    allFree: allFreeMode,
    paid: Boolean(entitlement?.features?.aiCardGeneration),
    onUsageChange: retryEntitlement,
    dueCardCount: viewDueCards.length,
    subjectLabel: currentSubjectLabel,
    subjectViewAll,
    showAddCard,
    setShowAddCard,
    cardSubject,
    setCardSubject,
    FLASHCARD_SUBJECTS,
    cardChapter,
    setCardChapter,
    cardFront,
    setCardFront,
    cardBack,
    setCardBack,
    addFlashcard,
    dueCards: viewDueCards,
    upcomingCards: viewUpcomingCards,
    revealedIds,
    toggleReveal,
    updateCardReview,
    deleteFlashcard,
    daysUntil,
    formatShort,
    masteredCards: viewMasteredCards,
    actions: {
      chooseCardSources: (eligibleEntryIds?: readonly string[], notebookId?: string) => {
        const eligibleIds = eligibleEntryIds?.length
          ? new Set(eligibleEntryIds)
          : new Set(entries.filter((entry) => (entry.subject || DEFAULT_SUBJECT) === subject).map((entry) => entry.id));
        cardSources.beginPick((id) => eligibleIds.has(id));
        setSubjectViewAll(false);
        navigateToNotebook({ notebookId, tab: "wrong" });
      },
      useSelectedCardSources: (entryIds: readonly string[], notebookId?: string) => {
        cardSources.selectSourceIds([...entryIds]);
        navigateToNotebook({ notebookId, tab: "cards" });
      },
      saveGeneratedCards: saveGeneratedCardsToNotebook,
      openReview: () => navigateToTab("review"),
    },
  };
}
