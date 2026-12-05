import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  title: "查看来源对话",
  close: "回到这张卡片",
  readOnly: "查看原记录，不会改变本次复习结果。",
  unlinked: "这张卡片没有保存原对话来源。仍然可以照常回忆和评分。",
  missing: "原对话已删除，或此设备暂时没有保存这段记录。仍然可以继续复习。",
  summary: "此设备只保留了对话概要，无法定位到当时的那条消息。",
  targetMissing: "当时对应的消息已不在这段记录中。这里展示仍保留的原对话。",
  noTarget: "原对话仍在，但没有保存具体停住的位置。",
  locatedStuck: "已定位到关联素材中保存的卡点。",
  locatedStopped: "已定位到当时停下的位置。",
  locatedBreak: "已定位到当时未完成的回复。",
  locatedSource: "已定位到这张卡片保存的原消息。",
  untitled: "原对话",
  imagesMissing: "这条消息的图片没有保存在此设备，文字记录仍可查看。",
  imagesLoading: "正在读取此设备保存的图片…",
} as const;

const en: CopyShape<typeof zh> = {
  title: "View the source conversation",
  close: "Back to this card",
  readOnly: "Viewing the original record keeps this review result unchanged.",
  unlinked: "This card has no saved conversation source. You can still recall and rate it.",
  missing: "The original conversation was deleted or isn't saved on this device. You can still continue reviewing.",
  summary: "This device only has a conversation summary, so the original message can't be located.",
  targetMissing: "The linked message is no longer in this record. The remaining original conversation is shown here.",
  noTarget: "The original conversation is available, but no exact stopping point was saved.",
  locatedStuck: "Located the saved sticking point in the source material.",
  locatedStopped: "Located where you stopped.",
  locatedBreak: "Located the unfinished reply.",
  locatedSource: "Located the original message saved with this card.",
  untitled: "Original conversation",
  imagesMissing: "This message's images aren't saved on this device. Its text is still available.",
  imagesLoading: "Reading images saved on this device…",
};

export const reviewCardSourceCopy = pickCopy("reviewCardSource", { zh, en });
