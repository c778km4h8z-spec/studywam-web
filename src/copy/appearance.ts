import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 设置 · 外观的文案。 */
const zh = {
  group: "外观",
  theme: "主题",
  themeHint: "自动：19:00–06:00 用夜间",
  themeAuto: "自动",
  themeDay: "日间",
  themeNight: "夜间",
  textSize: "正文字号",
  textSizeHint: "对话和讲题正文的大小",
  small: "小",
  medium: "中",
  large: "大",
  motion: "动效",
  motionHint: "减少界面动画与过渡",
  motionSystem: "跟随系统",
  motionReduce: "减少",
} as const;

const en: CopyShape<typeof zh> = {
  group: "Appearance",
  theme: "Theme",
  themeHint: "Auto: night from 19:00 to 06:00",
  themeAuto: "Auto",
  themeDay: "Day",
  themeNight: "Night",
  textSize: "Text size",
  textSizeHint: "Size of conversation and explanation text",
  small: "Small",
  medium: "Medium",
  large: "Large",
  motion: "Motion",
  motionHint: "Reduce animations and transitions",
  motionSystem: "System",
  motionReduce: "Reduced",
};

export const appearanceCopy = pickCopy("appearance", { zh, en });
