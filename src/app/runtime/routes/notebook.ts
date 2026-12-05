import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useTabNavigator } from "../../routeGuards.tsx";

import useNotebooks from "../../../notebooks/useNotebooks.ts";

import { daysUntil } from "../../../study/dates.ts";

import type { RouteRuntime } from "../../RouteContent.tsx";
import type { NotebookStudyRouteData } from "../../../notebookStudy/types.ts";

export type NotebookRouteContext = {
  notebooks: StudyDataRuntime["notebooks"];
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  wrongBookRouteProps: RouteRuntime["notebooks"]["wrongBookProps"];
  cardsRouteProps: RouteRuntime["notebooks"]["cardsProps"];
  hasFeature: ReturnType<typeof useEntitlement>["hasFeature"];
  notebookActions: ReturnType<typeof useNotebooks>;
  navigateToTab: ReturnType<typeof useTabNavigator>;
  study?: NotebookStudyRouteData;
  /** F19 R3: "Start review" starts it in the teacher conversation. */
  onStartReview: () => void;
  reviewLists?: RouteRuntime["notebooks"]["reviewLists"];
};

export function buildNotebookRouteProps({
  notebooks, entries, flashcards, wrongBookRouteProps, cardsRouteProps, hasFeature, notebookActions, navigateToTab, study, onStartReview, reviewLists
}: NotebookRouteContext): RouteRuntime["notebooks"] {
  return {
    notebooks,
    entries,
    cards: flashcards,
    daysUntil,
    wrongBookProps: wrongBookRouteProps,
    cardsProps: cardsRouteProps,
    canUseWrongBook: hasFeature("wrongBook"),
    canUseCards: hasFeature("flashcards"),
    actions: notebookActions,
    onOpenReview: onStartReview,
    ...(reviewLists ? { reviewLists } : {}),
    ...(study ? { study } : {}),
  };
}
