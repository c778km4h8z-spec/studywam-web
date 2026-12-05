import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
import { intlLocale } from "../i18n/locale.ts";

/**
 * Review in the conversation (docs/REVIEW_IN_CONVERSATION_PLAN.md, F19 R2): the lines and buttons the page itself puts into the
 * teacher conversation. None of them calls a model.
 */
const count = (value: number) => new Intl.NumberFormat(intlLocale()).format(value);

const zh = {
  sessionTitle: "复习",
  barLabel: "复习进度",
  bar: (position: number, total: number) => `复习 ${count(position)}/${count(total)}`,
  stop: "先停",
  cardLabel: (position: number, total: number) => `卡片 · 第 ${count(position)}/${count(total)} 项`,
  wrongLabel: (position: number, total: number) => `错题 · 第 ${count(position)}/${count(total)} 项`,
  cardHint: "在下面的输入框说出你的答案，或者点「看答案」。",
  wrongHint: "在下面的输入框作答，老师带你做。做完自己点下面的按钮。",
  imageQuestion: "（看图里的题）",
  imageUnavailable: (count: number) => `（这道题的 ${count} 张图在这台设备上还没有取到，所以现在看不到图。）`,
  showAnswer: "看答案",
  hideAnswer: "收起答案",
  answer: "答案",
  stuck: (text: string) => `上次卡在：${text}`,
  rateCard: "这张卡你记得怎么样？",
  rateWrong: "这道题现在怎么样？",
  good: "会",
  fuzzy: "模糊",
  again: "不会",
  gotIt: "会了",
  practice: "还要练",
  saving: "正在记下…",
  retry: "重试",
  messageSaveFailed: "复习消息还没保存。请重试，已记下的评分不会重复。",
  itemChanged: "这一项已在其他地方更新。请重新开始，接着复习剩余项目。",
  graded: (grade: string) => `已评：${grade}`,
  notGraded: "这一项没有评，下次复习还会出现。",
  paused: (rated: number, left: number) => left > 0
    ? `先停在这里。这次评了 ${count(rated)} 项，剩下 ${count(left)} 项下次接着来。`
    : `先停在这里。这次评了 ${count(rated)} 项。`,
  summaryAllGood: (rated: number) => `今天的复习做完了：一共 ${count(rated)} 项，都会了。接着聊吧。`,
  summaryPractice: (rated: number, titles: string) => `今天的复习做完了：一共 ${count(rated)} 项。还要练的：${titles}。接着聊吧。`,
  summaryNone: "今天的复习结束了。接着聊吧。",
  listJoin: "、",
  unnamed: "（未命名）",
  routeOpening: "正在打开老师，开始复习…",
  shelfListsLabel: "复习清单",
  shelfDue: "到期复习",
  shelfDueNote: "在这里查看和删除。复习在老师对话里做。",
  shelfMastered: "已掌握",
  shelfDeleteFailed: "这项没有删除成功。",
  stopWords: ["先停", "停", "暂停", "先停吧", "停一下", "不复习了", "先不复习了"],
} as const;

const en: CopyShape<typeof zh> = {
  sessionTitle: "Review",
  barLabel: "Review progress",
  bar: (position, total) => `Review ${count(position)}/${count(total)}`,
  stop: "Stop for now",
  cardLabel: (position, total) => `Card · ${count(position)} of ${count(total)}`,
  wrongLabel: (position, total) => `Mistake · ${count(position)} of ${count(total)}`,
  cardHint: "Type your answer in the box below, or tap “Show answer”.",
  wrongHint: "Work on it in the box below and your teacher will guide you. When you're done, tap a button below.",
  imageQuestion: "(The question is in the picture)",
  imageUnavailable: (count) => `(This question has ${count} picture${count === 1 ? "" : "s"} that could not be loaded on this device, so it cannot be shown right now.)`,
  showAnswer: "Show answer",
  hideAnswer: "Hide answer",
  answer: "Answer",
  stuck: (text) => `Last time you got stuck at: ${text}`,
  rateCard: "How well did you remember this card?",
  rateWrong: "How is this question for you now?",
  good: "Knew it",
  fuzzy: "Fuzzy",
  again: "Didn't know",
  gotIt: "Got it",
  practice: "Needs practice",
  saving: "Saving…",
  retry: "Try again",
  messageSaveFailed: "The review message hasn’t saved yet. Try again; your saved rating won’t be repeated.",
  itemChanged: "This item changed elsewhere. Start again to continue with the remaining items.",
  graded: (grade) => `Rated: ${grade}`,
  notGraded: "Not rated. It will come back in your next review.",
  paused: (rated, left) => left > 0
    ? `Stopping here. You rated ${count(rated)} item${rated === 1 ? "" : "s"}; the other ${count(left)} will be waiting next time.`
    : `Stopping here. You rated ${count(rated)} item${rated === 1 ? "" : "s"}.`,
  summaryAllGood: (rated) => `That's today's review done: ${count(rated)} item${rated === 1 ? "" : "s"}, all known. Let's keep going.`,
  summaryPractice: (rated, titles) => `That's today's review done: ${count(rated)} item${rated === 1 ? "" : "s"}. Still to practise: ${titles}. Let's keep going.`,
  summaryNone: "Today's review is over. Let's keep going.",
  listJoin: ", ",
  unnamed: "(untitled)",
  routeOpening: "Opening your teacher to start the review…",
  shelfListsLabel: "Review lists",
  shelfDue: "Due for review",
  shelfDueNote: "View and delete items here. Reviewing happens in the teacher conversation.",
  shelfMastered: "Mastered",
  shelfDeleteFailed: "Couldn't delete this item.",
  stopWords: ["stop", "pause", "stop for now", "let's stop", "no more review", "pause for now", "enough for now"],
};

export const reviewChatCopy = pickCopy("reviewChat", { zh, en });
