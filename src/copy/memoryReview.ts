import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  title: "学习方法建议", intro: "这些建议来自你的学习对话。接受后才会记为学习偏好。", accept: "接受并记住", reject: "不采用", reason: "建议原因", busy: "正在保存…", failed: "未能确认，请重试。", retry: "重试",
  usageTitle: "免费模型用量", usage: (requests: number, failures: number, limited: number) => `免费模型今日 ${requests} / 1,000；失败 ${failures}；限流 ${limited}`,
  week: "最近七天", high: "最近七天平均超过 700 次，请评估增加免费密钥或调整模型方案。",
};
const en: CopyShape<typeof zh> = {
  title: "Learning method suggestions", intro: "These suggestions come from your learning conversations. Accept one to save it as a learning preference.", accept: "Accept and remember", reject: "Decline", reason: "Why this helps", busy: "Saving…", failed: "Couldn't confirm. Please retry.", retry: "Retry",
  usageTitle: "Free model usage", usage: (requests, failures, limited) => `Free model today ${requests} / 1,000; failures ${failures}; rate limits ${limited}`,
  week: "Last seven days", high: "The seven-day average exceeds 700. Review additional free keys or the model plan.",
};
export const memoryReviewCopy = pickCopy("memoryReview", { zh, en });
