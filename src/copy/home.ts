import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 主页（F20 H1）：对话列表最上面的「老师」一行。 */
const zh = {
  teacherIdle: "发题目、拍作业，或者随便聊聊",
  dueBadge: (count: number) => `${count} 项待复习`,
} as const;

const en: CopyShape<typeof zh> = {
  teacherIdle: "Send a problem, a photo of homework, or just chat",
  dueBadge: (count) => `${count} item${count === 1 ? "" : "s"} to review`,
};

export const homeCopy = pickCopy("home", { zh, en });
