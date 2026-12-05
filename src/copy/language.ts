import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 语言切换的文案。语言名本身见 shared/i18n.ts 的 LOCALE_NAMES（不翻译）。 */
const zh = {
  label: "语言",
  hint: "切换后页面会重新加载",
} as const;

const en: CopyShape<typeof zh> = {
  label: "Language",
  hint: "The page reloads after switching",
};

export const languageCopy = pickCopy("language", { zh, en });
