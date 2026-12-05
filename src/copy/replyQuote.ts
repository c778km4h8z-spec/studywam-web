import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  selectionAction: "引用追问",
  replyActions: "回答操作",
  quoteSentence: "引用一句",
  sentenceTitle: "选择一句回答",
  sentenceHelp: "选择后再输入你的问题。",
  noSentences: "这段回答没有可引用的完整句子。公式和图暂不支持选取。",
  cancel: "取消",
  preview: "准备引用的回答",
  source: (ordinal: number) => `引用第 ${ordinal} 条回答`,
  remove: "移除引用",
  added: "已加入引用，请输入你的问题。",
  removed: "已移除引用。",
  unsupported: "请选择同一段回答中的文字；公式、图片和图暂不支持。",
  tooLong: "引用最多 2000 个字符，请缩短选区。",
  stale: "原回答已变化，请重新选择引用。",
  busy: "回答生成中，请完成后再选择。",
  questionRequired: "请先输入你想问的问题。",
} as const;

const en: CopyShape<typeof zh> = {
  selectionAction: "Ask about selection",
  replyActions: "Reply actions",
  quoteSentence: "Quote a sentence",
  sentenceTitle: "Choose a reply sentence",
  sentenceHelp: "Choose a sentence, then type your question.",
  noSentences: "This section has no complete sentence to quote. Formulas and diagrams aren't supported yet.",
  cancel: "Cancel",
  preview: "Reply quote for your question",
  source: (ordinal) => `Quoting reply ${ordinal}`,
  remove: "Remove quote",
  added: "Quote added. Type your question.",
  removed: "Quote removed.",
  unsupported: "Select text within one reply section. Formulas, images, and diagrams aren't supported yet.",
  tooLong: "Quotes can contain up to 2000 characters. Select a shorter passage.",
  stale: "The original reply changed. Please select your quote again.",
  busy: "Wait for the reply to finish before choosing a quote.",
  questionRequired: "Type the question you want to ask first.",
};

export const replyQuoteCopy = pickCopy("replyQuote", { zh, en });
