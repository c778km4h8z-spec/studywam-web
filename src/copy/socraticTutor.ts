import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  label: "苏格拉底导师",
  onHint: "已开启：一次一问，先摸底画技能图，再练习并复习薄弱点",
  offHint: "已关闭：继续使用原有教学方式",
} as const;

const en: CopyShape<typeof zh> = {
  label: "Socratic tutor",
  onHint: "On: one question at a time, maps skills first, then practices and reviews weak spots",
  offHint: "Off: keeps the usual teaching style",
};

export const socraticTutorCopy = pickCopy("socratic-tutor", { zh, en });
