import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  recall: "先在心里想一遍",
  recallHint: "试着说出答案，再翻面看看。",
  reveal: "翻面看答案",
  answer: "对照答案",
  know: "会",
  again: "不会",
  choose: "这次能自己想起来吗？",
  choiceHint: "按这次真实回忆选择，保存后继续下一张。",
  swipeHint: "也可以左滑「不会」，右滑「会」。",
  why: "为什么复习这张",
  source: "回到来源对话",
  fromShelf: "一张一张复习",
  sourceUnavailable: "查看来源说明",
} as const;
const en: CopyShape<typeof zh> = {
  recall: "Recall it first",
  recallHint: "Try saying the answer before turning the card over.",
  reveal: "Turn over for the answer",
  answer: "Compare your answer",
  know: "Know it",
  again: "Not yet",
  choose: "Could you recall it yourself?",
  choiceHint: "Choose based on this attempt. Save and continue to the next card.",
  swipeHint: "Or swipe left for Not yet, right for Know it.",
  why: "Why review this card",
  source: "Return to the source conversation",
  fromShelf: "Review one card at a time",
  sourceUnavailable: "About this card’s source",
};
export const reviewCardsCopy = pickCopy("reviewCards", { zh, en });
