import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 深度思考开关的文案（AGENTS.md「界面文案集中管理」）。 */
const zh = {
  label: "深度思考",
  onHint: "已开启：先想清楚再回答，适合复杂题目，回答前等待更久",
  offHint: "已关闭：直接生成回答，等待更短",
} as const;

const en: CopyShape<typeof zh> = {
  label: "Deep thinking",
  onHint: "On: thinks it through before answering. Good for hard questions; takes longer",
  offHint: "Off: answers right away with a shorter wait",
};

export const thinkingCopy = pickCopy("thinking", { zh, en });
