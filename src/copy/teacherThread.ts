import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 老师对话里往上翻到的以前的对话：分隔线、摘要段的按钮和失败提示。 */
const zh = {
  region: "以前的对话",
  loadingOlder: "正在载入以前的对话…",
  untitled: "未命名的话题",
  summaryNote: "这段只有摘要，完整对话还在云端。",
  loadFull: "载入完整对话",
  loadingFull: "正在载入…",
  loadFullFailed: "没能载入完整对话，请稍后再试。",
  retryFull: "重试",
  newTopicPlaceholder: "说点什么…",
  loadOlderFailed: "没能载入以前的对话，往上翻会再试一次。",
} as const;

const en: CopyShape<typeof zh> = {
  region: "Earlier conversations",
  loadingOlder: "Loading earlier conversations…",
  untitled: "Untitled topic",
  summaryNote: "Only a summary is on this device; the full conversation is in the cloud.",
  loadFull: "Load full conversation",
  loadingFull: "Loading…",
  loadFullFailed: "Couldn't load the full conversation. Please try again later.",
  retryFull: "Retry",
  newTopicPlaceholder: "Say something…",
  loadOlderFailed: "Couldn't load earlier conversations. Scrolling up will try again.",
};

export const teacherThreadCopy = pickCopy("teacherThread", { zh, en });
