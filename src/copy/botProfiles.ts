import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  teacher: "AI 老师", name: "显示名称", personality: "性格特点", speakingStyle: "表达方式",
  teachingStyle: "教学风格", teachingStylePlaceholder: "比如：温柔的、严谨的、开朗的……",
  save: "保存", saved: "已保存。", invalid: "名字不能为空，各项文字不要超过上限。",
  limit: (max: number) => `最多 ${max} 个字符。可留空。`, nameLimit: (max: number) => `必填，最多 ${max} 个字符。`,
} as const;

const en: CopyShape<typeof zh> = {
  teacher: "AI teacher", name: "Display name", personality: "Personality", speakingStyle: "Speaking style",
  teachingStyle: "Teaching style", teachingStylePlaceholder: "e.g. gentle, rigorous, upbeat…",
  save: "Save", saved: "Saved.", invalid: "The name can't be empty, and each field has a length limit.",
  limit: max => `Up to ${max} characters. May be blank.`, nameLimit: max => `Required; up to ${max} characters.`,
};

export const botProfilesCopy = pickCopy("botProfiles", { zh, en });
