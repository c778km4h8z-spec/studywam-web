import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

const zh = {
  invalidPayload: "书本备份数据不完整，请重新同步",
} as const;

const en: CopyShape<typeof zh> = {
  invalidPayload: "The book backup data is incomplete. Please sync again",
};

export const notebookServerText = defineCopy("server:notebooks", { zh, en });
export const notebookServerCopy = serverCopy(notebookServerText);
