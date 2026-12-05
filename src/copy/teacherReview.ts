import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
import { intlLocale } from "../i18n/locale.ts";

/**
 * The teacher's opening line when today's review is waiting and the conversation has not started.
 * The page draws this itself. It does not call a model.
 */
const count = (value: number) => new Intl.NumberFormat(intlLocale()).format(value);

const zh = {
  due: (items: number) => `今天有 ${count(items)} 项该复习了`,
  start: "开始复习",
} as const;

const en: CopyShape<typeof zh> = {
  due: (items) => (items === 1 ? `${count(items)} item is due today` : `${count(items)} items are due today`),
  start: "Start review",
};

export const teacherReviewCopy = pickCopy("teacherReview", { zh, en });
