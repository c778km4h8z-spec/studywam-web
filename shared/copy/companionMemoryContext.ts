import { defineCopy, type CopyShape } from "../i18n.ts";

const zh = {
  companionScope: (names: string) => `相处对象：${names}`,
  addedTeammate: "学生添加的 AI 队友",
} as const;

const en: CopyShape<typeof zh> = {
  companionScope: names => `AI role scope: ${names}`,
  addedTeammate: "an AI teammate the student added",
};

/** Paired wording used only inside the AI memory context. */
export const companionMemoryContextCopy = defineCopy("companionMemoryContext", { zh, en });
