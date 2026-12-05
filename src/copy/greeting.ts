import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/**
 * 首页问候语（时段划分在 src/solve/greeting.ts）。2026-10-16 起只用按时段的直述问候，
 * 不再用寒暄 / 拟人句（见 docs/LAYOUT_REFRESH_PLAN.md R6）。两种语言每个时段的条数必须一致。
 */
const zh = {
  solve: {
    "late-night": ["夜深了"],
    "early-morning": ["早上好"],
    "morning": ["上午好"],
    "noon": ["中午好"],
    "afternoon": ["下午好"],
    "evening": ["晚上好"],
    "night": ["晚上好"],
  },
  chat: {
    "late-night": ["夜深了"],
    "early-morning": ["早上好"],
    "morning": ["上午好"],
    "noon": ["中午好"],
    "afternoon": ["下午好"],
    "evening": ["晚上好"],
    "night": ["晚上好"],
  },
} as const;

const en: CopyShape<typeof zh> = {
  solve: {
    "late-night": ["It's late"],
    "early-morning": ["Good morning"],
    "morning": ["Good morning"],
    "noon": ["Good afternoon"],
    "afternoon": ["Good afternoon"],
    "evening": ["Good evening"],
    "night": ["Good evening"],
  },
  chat: {
    "late-night": ["It's late"],
    "early-morning": ["Good morning"],
    "morning": ["Good morning"],
    "noon": ["Good afternoon"],
    "afternoon": ["Good afternoon"],
    "evening": ["Good evening"],
    "night": ["Good evening"],
  },
};

export const greetingCopy = pickCopy("greeting", { zh, en });
