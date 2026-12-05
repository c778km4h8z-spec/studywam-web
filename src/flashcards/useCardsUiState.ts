import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";

/**
 * 学习卡片页面自己的 UI state：手动加卡的表单和"已揭晓"的卡片。
 *
 * 跟 wrongBook/useWrongBookUiState 一样，代码搬到 flashcards feature 下面，但仍由
 * App 调用，所以生命周期不变：离开 /cards 再回来，没写完的卡片草稿还在。
 */
export interface CardsUiState {
  showAddCard: boolean;
  setShowAddCard: Dispatch<SetStateAction<boolean>>;
  cardSubject: string;
  setCardSubject: Dispatch<SetStateAction<string>>;
  cardChapter: string;
  setCardChapter: Dispatch<SetStateAction<string>>;
  cardFront: string;
  setCardFront: Dispatch<SetStateAction<string>>;
  cardBack: string;
  setCardBack: Dispatch<SetStateAction<string>>;
  revealedIds: string[];
  setRevealedIds: Dispatch<SetStateAction<string[]>>;
  /** 加完一张卡之后清掉正文，学科保持不动（连着加同一科时少点两下）。 */
  clearCardDraft: () => void;
  /** 复习过的卡片重新盖上答案。 */
  hideRevealed: (id: string) => void;
  /** 揭晓答案；已经揭晓过的不重复入列。 */
  reveal: (id: string) => void;
}

export default function useCardsUiState({ defaultSubject }: { defaultSubject: string }): CardsUiState {
  const [showAddCard, setShowAddCard] = useState(false);
  const [cardSubject, setCardSubject] = useState(defaultSubject);
  const [cardChapter, setCardChapter] = useState("");
  const [cardFront, setCardFront] = useState("");
  const [cardBack, setCardBack] = useState("");
  const [revealedIds, setRevealedIds] = useState<string[]>([]);

  return {
    showAddCard,
    setShowAddCard,
    cardSubject,
    setCardSubject,
    cardChapter,
    setCardChapter,
    cardFront,
    setCardFront,
    cardBack,
    setCardBack,
    revealedIds,
    setRevealedIds,
    clearCardDraft: () => {
      setCardChapter("");
      setCardFront("");
      setCardBack("");
    },
    hideRevealed: (id: string) => setRevealedIds((ids) => ids.filter((x) => x !== id)),
    reveal: (id: string) => setRevealedIds((ids) => (ids.includes(id) ? ids : [...ids, id])),
  };
}
