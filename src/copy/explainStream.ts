import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  chunk: (index: number, total: number) => `讲解比较长，正在分段检查第 ${index}/${total} 段…`,
  stop: "停止",
  title: "检查反馈",
  reading: "正在核对你的讲解…",
  streaming: "正在生成反馈",
  incomplete: "回复未完成",
  stopped: "回复已停止，已保留收到的内容；重试会查看原任务",
  interrupted: "回复未完成，已保留收到的内容；可以重试查看原任务",
  invalidFormat: "检查反馈格式有误，已保留收到的内容；请重新检查",
  saveFailed: "反馈已保留，但历史保存失败；重试只保存，不重新生成",
  savePartialFailed: "记录保存失败，暂未切换会话；请重试保存",
  retry: "重试检查",
  correct: "讲对的地方",
  missed: "漏掉的关键点",
  next: "下一步",
  restored: "上次检查未完成，重试会查看原任务",
} as const;

const en: CopyShape<typeof zh> = {
  chunk: (index, total) => `Your explanation is long, so it's being checked in parts: part ${index} of ${total}…`,
  stop: "Stop",
  title: "Feedback",
  reading: "Checking your explanation…",
  streaming: "Writing feedback",
  incomplete: "Reply incomplete",
  stopped: "Reply stopped. What arrived has been kept; retrying will check the original task",
  interrupted: "Reply incomplete. What arrived has been kept; you can retry to check the original task",
  invalidFormat: "The feedback format is incomplete. What arrived has been kept; check again.",
  saveFailed: "The feedback is kept, but saving to history failed. Retrying only saves; it won't regenerate",
  savePartialFailed: "Couldn't save the record, so the session hasn't switched yet. Please retry saving",
  retry: "Check again",
  correct: "What you got right",
  missed: "Key points you missed",
  next: "Next step",
  restored: "Last check didn't finish. Retrying will check the original task",
};

export const explainStreamCopy = pickCopy("explainStream", { zh, en });
