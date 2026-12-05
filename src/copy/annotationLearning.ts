import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  requestFailed: "逐处学习记录暂未同步，请稍后重试",
} as const;
const en: CopyShape<typeof zh> = {
  requestFailed: "Annotation learning records could not sync. Try again later",
};
export const annotationLearningCopy = pickCopy("annotationLearning", { zh, en });
