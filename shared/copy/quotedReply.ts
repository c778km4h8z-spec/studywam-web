import { defineCopy, type CopyShape } from "../i18n.ts";

const zh = {
  replyHeader: (ordinal: number) => `引用回答 ${ordinal}`,
  questionHeader: "我的问题",
} as const;
const en: CopyShape<typeof zh> = {
  replyHeader: (ordinal) => `Quoted reply ${ordinal}`,
  questionHeader: "My question",
};

export const quotedReplyText = defineCopy("quotedReply", { zh, en });
