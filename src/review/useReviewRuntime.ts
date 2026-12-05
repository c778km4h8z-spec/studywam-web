import useFlashcardActions from "../flashcards/useFlashcardActions.ts";

import { SUBJECT_LABELS } from "../study/subjects.ts";

import type { StudyDataRuntime } from "../study/runtimeTypes.ts";

import { useMemo } from "react";

import useSolveSession from "../solve/useSolveSession.ts";

import { buildReviewQueue } from "./reviewQueue.ts";
import useReviewQueueController from "./useReviewQueueController.ts";
import { resolveReviewCardSource } from "./reviewCardSource.ts";
import { selectReviewCardReason } from "../../shared/reviewCard.ts";
import { visibleStuckPoint } from "../study/stuckPoint.ts";
import { reviewCardExperienceEnabled } from "./reviewCardFeature.ts";
import { canReviewCards as cardsAllowed, canReviewWrongBook as wrongBookAllowed } from "./reviewAccess.ts";
import useLocalDay from "../study/useLocalDay.ts";

const EMPTY_HISTORY: NonNullable<StudyDataRuntime["historySessions"]> = [];

export type ReviewRuntimeDeps = {
  entries: StudyDataRuntime["entries"];
  flashcards: StudyDataRuntime["flashcards"];
  notebooks: StudyDataRuntime["notebooks"];
  historySessions?: StudyDataRuntime["historySessions"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  hasFeature: (key: string) => boolean;
  updateWrongReview: (id: string, quality: number) => boolean;
  updateCardReview: ReturnType<typeof useFlashcardActions>["updateCardReview"];
  reviewQueueRedoRef: React.MutableRefObject<{ kind: string; id: string; ownerId: string } | null>;
  solve: Pick<ReturnType<typeof useSolveSession>, "resetSolve">;
};

export default function useReviewRuntime({
  entries, flashcards, notebooks, historySessions = EMPTY_HISTORY, historyOwnerId, hasFeature, updateCardReview, updateWrongReview, reviewQueueRedoRef, solve
}: ReviewRuntimeDeps) {
  const canReviewWrongBook = wrongBookAllowed(hasFeature);
  const canReviewCards = cardsAllowed(hasFeature);
  // Recomputed when the local day changes, so an app left open overnight shows what is due today.
  const today = useLocalDay();
  const reviewModel = useMemo(() => buildReviewQueue({
    wrongEntries: entries,
    flashcards,
    subjectLabels: SUBJECT_LABELS,
    notebookNames: Object.fromEntries(notebooks.map((book) => [book.id, book.name])),
    canReviewWrongBook,
    canReviewCards,
  }), [canReviewCards, canReviewWrongBook, entries, flashcards, notebooks, today]);
  const cardsById = useMemo(
    () => Object.fromEntries(flashcards.map((card) => [card.id, card])),
    [flashcards],
  );
  const reviewCardContexts = useMemo(() => reviewCardExperienceEnabled ? Object.fromEntries(flashcards.map(card => {
    const source = resolveReviewCardSource(card, entries, historySessions);
    const item = reviewModel.items.find(candidate => candidate.kind === "card" && candidate.id === card.id);
    const point = visibleStuckPoint(source.entry?.stuckPoint);
    const fixedPointMatches = card.sourceContextCaptured !== true && !card.sourceCreatedAt || Boolean(card.sourceMessageId
      && point?.evidenceMessageId === card.sourceMessageId && (!card.sourceMessageRevision || (point?.contentRevision || point?.evidenceMessageId) === card.sourceMessageRevision));
    const reason = selectReviewCardReason({
      stuckText: source.status === "available" && !source.targetMissing && fixedPointMatches ? point?.text : undefined,
      interrupted: source.targetKind === "break",
      sourceTitle: source.entry?.title || source.entry?.problem,
      dueAt: item?.dueAt,
      today: reviewModel.today,
      interval: card.interval,
      reviewCount: card.reviewCount,
    });
    return [card.id, { source, reason }];
  })) : {}, [flashcards, entries, historySessions, reviewModel]);
  const reviewQueue = useReviewQueueController({
    ownerId: historyOwnerId,
    availableItems: reviewModel.items,
    startItems: reviewModel.executableDueItems,
    onScore: (item, quality) => item.kind === "card"
      ? updateCardReview(item.id, quality)
      : updateWrongReview(item.id, quality),
    canExecute: (item) => item.kind === "wrong" ? canReviewWrongBook : canReviewCards,
  });
  const resetSolveFromRoute = async () => {
    if(!await solve.resetSolve())return false;
    reviewQueueRedoRef.current = null;
    return true;
  };

  // F19 R3: the review itself runs in the teacher conversation (src/reviewChat/). reviewModel is what is due and mastered;
  // the old page's queue controller (reviewQueue) is still built but nothing in the app drives it any more, and nothing here
  // opens a mistake on the teacher page or sends anyone to /review.
  return { canReviewWrongBook, canReviewCards, reviewModel, cardsById, reviewCardContexts, reviewQueue, resetSolveFromRoute };
}
