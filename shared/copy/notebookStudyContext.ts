import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

const zh = {
  omitted: (count: number) => `另有 ${count} 条未列出`,
  invalid: "书本学习状态格式不正确，请重新打开书本再试。",
  tooLarge: "书本学习状态超出本轮上限，请减少选中的条目后再试。",
} as const;
const en: CopyShape<typeof zh> = {
  omitted: (count) => `${count} more item${count === 1 ? " is" : "s are"} not listed`,
  invalid: "The notebook learning context is invalid. Reopen the notebook and try again.",
  tooLarge: "The notebook learning context exceeds this turn's limit. Select fewer items and try again.",
};
export const notebookStudyContextCopy = defineCopy("notebookStudyContext", { zh, en });
export const notebookStudyContextServerCopy = serverCopy(notebookStudyContextCopy);
