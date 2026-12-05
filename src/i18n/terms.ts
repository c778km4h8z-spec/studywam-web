import { studyTermsCopy } from "../copy/studyTerms.ts";

const terms = studyTermsCopy as Readonly<Record<string, string>>;

/**
 * 把存进数据的中文标识符（学科标签、错因、章节、「未分类」等）换成当前语言的显示名。
 * 只用于显示：写回数据、比较、筛选时一律用原值。不认识的值（用户自己起的名字等）原样返回。
 */
export function displayTerm(value: unknown): string {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return Object.hasOwn(terms, text) ? terms[text] : text;
}
