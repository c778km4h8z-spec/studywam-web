import { copyFor, defineCopy, type CopyPair, type CopyShape } from "../../shared/i18n.ts";
import { getLocale } from "./locale.ts";

/**
 * 登记一个前端文案模块，并按当前语言返回对应的那一份。
 * 调用处照旧写 `xxxCopy.key`，不需要知道当前语言。
 */
export function pickCopy<T>(name: string, pair: CopyPair<T>): CopyShape<T> {
  return copyFor(defineCopy(name, pair), getLocale());
}
