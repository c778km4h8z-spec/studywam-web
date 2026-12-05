import { copyFor, defineCopy, type CopyShape, type Locale } from "../i18n.ts";
import type { ReviewCardPhase, ReviewCardReason } from "../reviewCard.ts";

const zh = {
  stuckRecall: "来源素材中有过卡点，先试试这次能不能自己想起来。",
  stuck: (text: string) => `来源素材里曾卡在：${text}`,
  break: "来源对话在这里中断过，可以回去接着想。",
  source: (title: string) => `关联的错题素材：${title}`,
  overdue: (days: number) => `已超过计划复习日期 ${days} 天，今天再回忆一次。`,
  scheduled: (interval: number) => interval > 0 ? `已到计划复习时间，上次安排的间隔是 ${interval} 天。` : "已到计划复习时间，今天再回忆一次。",
  new: "还没有复习记录，先试着自己想起来。",
} as const;
const en: CopyShape<typeof zh> = {
  stuckRecall: "There was a sticking point in the source material. Try recalling it yourself first.",
  stuck: (text) => `A sticking point in the source material: ${text}`,
  break: "The source conversation was interrupted here. You can return and continue.",
  source: (title) => `Linked source question: ${title}`,
  overdue: (days) => `This review is ${days} day${days === 1 ? "" : "s"} overdue. Try recalling it today.`,
  scheduled: (interval) => interval > 0 ? `This review is due. The scheduled interval was ${interval} day${interval === 1 ? "" : "s"}.` : "This review is due. Try recalling it today.",
  new: "No review has been recorded yet. Try recalling it yourself first.",
};
export const reviewCardReasonCopy = defineCopy("shared:reviewCard", { zh, en });
export function reviewCardReasonText(reason: ReviewCardReason, locale: Locale, phase: ReviewCardPhase = "recalling"): string {
  const copy = copyFor(reviewCardReasonCopy, locale);
  switch (reason.kind) {
    case "stuck": return phase === "recalling" ? copy.stuckRecall : copy.stuck(reason.text);
    case "break": return copy.break;
    case "source": return copy.source(reason.title);
    case "overdue": return copy.overdue(reason.days);
    case "scheduled": return copy.scheduled(reason.interval);
    case "new": return copy.new;
  }
}
