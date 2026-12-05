import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/**
 * 老师在辅导里替学生做事时，学生看到的短状态和按钮（docs/TEACHER_TOOLS_PLAN.md §3.4）。
 * 只写学生看得懂的话：不出现工具名和内部字段。
 */
const zh = {
  /** 等待区：老师正在做的事，按 teacherTool 事件的 kind 取用。 */
  status: {
    records: "正在看你的学习记录…",
    insight: "正在分析薄弱点…",
    cards: "正在准备复习卡…",
    practice: "正在准备练习…",
    shelf: "正在翻书架…",
    explain: "老师在看你的思路…",
  },
  /** 点「好，开始」时发出的学生消息（可见，进对话）。 */
  consentMessage: "好，开始吧",
  start: "好，开始",
  notNow: "先不用",
  cost: (points: number) => `大约使用 ${points} 点额度`,
  /** 后续按钮，按 followUp 事件的 kind 取用。 */
  followUp: {
    open_report: "去看报告",
    open_cards: "去复习卡",
    open_practice: "去做练习",
    open_shelf: "打开书本",
    open_review: "开始复习",
  },
  followUpLabel: "接下来可以",
  offerLabel: "老师想帮你做一件事",
  modeSwitched: (mode: string) => `已切到「${mode}」模式`,
} as const;

const en: CopyShape<typeof zh> = {
  status: {
    records: "Looking through your study records…",
    insight: "Analyzing your weak spots…",
    cards: "Preparing review cards…",
    practice: "Preparing practice…",
    shelf: "Checking your shelf…",
    explain: "Your teacher is reading your reasoning…",
  },
  consentMessage: "OK, go ahead",
  start: "Start",
  notNow: "Not now",
  cost: (points) => `Uses about ${points} credit${points === 1 ? "" : "s"}`,
  followUp: {
    open_report: "View report",
    open_cards: "Go to review cards",
    open_practice: "Go to practice",
    open_shelf: "Open notebook",
    open_review: "Start review",
  },
  followUpLabel: "Next steps",
  offerLabel: "Your teacher offers to help",
  modeSwitched: (mode) => `Switched to ${mode} mode`,
};

export const teacherToolsCopy = pickCopy("teacherTools", { zh, en });
