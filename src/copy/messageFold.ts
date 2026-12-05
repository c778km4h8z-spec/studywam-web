import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  showAll: (count: string) => `展开全文 · ${count} 字符`,
  showLess: "收起全文",
} as const;
const en: CopyShape<typeof zh> = {
  showAll: (count) => `Show all · ${count} characters`,
  showLess: "Show less",
};
export const messageFoldCopy = pickCopy("messageFold", { zh, en });
