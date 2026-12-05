import { sm2Update, MASTERED_INTERVAL_DAYS } from "../../shared/sm2.ts";
import type { GradedCard, StudyDataRuntime } from "../study/runtimeTypes.ts";

import { makeLocalId } from "../history/historyImages.ts";

import useCardsUiState from "./useCardsUiState.ts";

import { addDays, todayISO } from "../study/dates.ts";
import { flashcardsCopy } from "../copy/flashcards.ts";
import { OTHER_TERM } from "../study/subjects.ts";

export type FlashcardActionsDeps = {
  flashcards: StudyDataRuntime["flashcards"];
  persistFlashcards: StudyDataRuntime["persistFlashcards"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  cardFront: string;
  cardBack: string;
  cardSubject: string;
  cardChapter: string;
  clearCardDraft: ReturnType<typeof useCardsUiState>["clearCardDraft"];
  hideRevealed: ReturnType<typeof useCardsUiState>["hideRevealed"];
  revealCard: ReturnType<typeof useCardsUiState>["reveal"];
};

export default function useFlashcardActions({
  flashcards, persistFlashcards, setLocalStorageError, cardFront, cardBack, cardSubject, cardChapter, clearCardDraft, hideRevealed, revealCard
}: FlashcardActionsDeps) {
  const addFlashcard = (placement: { notebookId?: string; sectionId?: string | null } = {}) => {
    if (!cardFront.trim() || !cardBack.trim()) return;
    const updatedAt = new Date().toISOString();
    const card = {
      id: makeLocalId("flashcard-"),
      subject: cardSubject,
      chapter: cardChapter.trim() || OTHER_TERM,
      front: cardFront.trim(),
      back: cardBack.trim(),
      dateAdded: todayISO(),
      updatedAt,
      nextReview: todayISO(), // 学习卡片是主动提前刷的，加完当天就能复习，不用等到明天
      easiness: 2.5,
      repetition: 0,
      interval: 0,
      status: "active",
      reviewCount: 0,
      ...(placement.notebookId ? { notebookId: placement.notebookId, sectionId: placement.sectionId ?? null } : {}),
    };
    const saved = persistFlashcards((current) => [card, ...current]);
    if (!saved) {
      setLocalStorageError(flashcardsCopy.saveStorageFailed);
      return false;
    }
    setLocalStorageError("");
    clearCardDraft();
    return true;
  };

  const updateCardReview = (id: string, quality: number) => {
    const card = flashcards.find((item) => item.id === id);
    if (!card) return false;
    const updatedAt = new Date().toISOString();
    const next = flashcards.map((c) => {
      if (c.id !== id) return c;
      const graded = c as GradedCard;
      const { easiness, repetition, interval } = sm2Update(graded, quality);
      return {
        ...c,
        easiness,
        repetition,
        interval,
        nextReview: addDays(todayISO(), interval),
        status: interval >= MASTERED_INTERVAL_DAYS ? "mastered" : "active",
        reviewCount: (Number(graded.reviewCount) || 0) + 1,
        updatedAt,
      };
    });
    const saved = persistFlashcards(next);
    if (saved) hideRevealed(id);
    return saved;
  };

  const deleteCardsConfirmed = (ids: string[]) => {
    const deletingIds = new Set(ids);
    const deletingCards = flashcards.filter((item) => deletingIds.has(item.id));
    if (!deletingCards.length) return true;
    const storageSaved = persistFlashcards(
      flashcards.filter((card) => !deletingIds.has(card.id)),
      { deletedCards: deletingCards }
    );
    if (!storageSaved) {
      setLocalStorageError(flashcardsCopy.deleteStorageFailed);
      return false;
    }
    return true;
  };

  const deleteFlashcard = (id: string, { confirm = true }: { confirm?: boolean } = {}) => {
    if (confirm && !window.confirm(flashcardsCopy.deleteConfirm)) return false;
    return deleteCardsConfirmed([id]);
  };

  const toggleReveal = (id: string) => {
    revealCard(id);
  };

  return { addFlashcard, updateCardReview, deleteCardsConfirmed, deleteFlashcard, toggleReveal };
}
