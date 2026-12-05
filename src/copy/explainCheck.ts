import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/**
 * 老师看过学生的思路之后，画在学生那条消息上的批注（docs/TEACHER_UNIFY_PLAN.md U6）。
 * 批注本身的编号提示沿用 paperExplain.marker；这里只有这块新界面多出来的几句。
 */
const zh = {
  /** 批注列表这一块的读屏名称。 */
  notesLabel: "老师的批注",
  /** 列表顶上的得分，如「2/4」。 */
  score: (earned: number, total: number) => `${earned}/${total}`,
  /** 得分的读屏说法。 */
  scoreLabel: (earned: number, total: number) => `得分 ${earned} 分，满分 ${total} 分`,
} as const;

const en: CopyShape<typeof zh> = {
  notesLabel: "Your teacher's notes",
  score: (earned, total) => `${earned}/${total}`,
  scoreLabel: (earned, total) => `Score ${earned} out of ${total}`,
};

export const explainCheckCopy = pickCopy("explainCheck", { zh, en });
