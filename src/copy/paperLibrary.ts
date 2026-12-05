import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  reviewTitle: "复习", reviewLead: "快要忘掉的排在前面", due: "今天该复习了", upcoming: "还没到时间", mastered: "已掌握",
  count: (n: number) => `${n} 道`, progress: (n: number, total: number) => `已掌握 ${n} / ${total} 项`,
  masteredSummary: (n: number) => `已掌握 ${n} 项`,
  quiet: "不用提前刷——间隔本身就是在起作用。", redo: "重做", recall: "回忆", more: (title: string) => `${title} 的更多操作`,
  explain: "我来讲", remove: "删除", locked: "已锁定", reviewAt: (day: string) => `${day}复习`,
  subtitle: (subject: string, detail: string) => `${subject} · ${detail}`, stuck: (text: string) => `上次没想通：${text}`, question: (text: string) => `题目：${text}`,
  noneToday: "今天不用复习", today: (n: number) => `今天复习 ${n}`, pending: (n: number) => `${n} 道错题还没放进书本`, pendingCards: (n: number) => `${n} 张学习卡片待整理`, organize: "整理 →",
  bookCount: (w: number, c: number) => `错题 ${w} · 卡片 ${c}`, chapters: "章节", chapterCount: (n: number) => `${n} 道`, noChapter: "没有分章节", practice: "根据错题出题", manual: "+ 手动记一道",
  bookName: (name: string) => `书本名称：${name}`, bookMenu: (name: string) => `${name} · 操作`, contents: "书本内容", chapterFilter: "章节筛选",
  stageTitle: "学习阶段", stageHint: "你现在处于哪个学习阶段？", backup: "备份与恢复", backupHint: "导入导出备份 · 云备份", accountTitle: "我的",
  unnamedWrong: "未命名错题", unnamedCard: "未命名卡片", unsorted: "待整理", unknownTime: "时间未知",
  reviewNumber: (n: number) => `第 ${n} 次`, interval: (days: number) => `间隔 ${days} 天`,
} as const;

const en: CopyShape<typeof zh> = {
  reviewTitle: "Review", reviewLead: "What you're about to forget comes first", due: "Due today", upcoming: "Not yet", mastered: "Mastered",
  count: (n) => `${n}`, progress: (n, total) => `Mastered ${n} / ${total}`,
  masteredSummary: (n) => n === 1 ? "Mastered · 1" : `Mastered · ${n}`,
  quiet: "No need to cram ahead. The spacing itself is doing the work.", redo: "Redo", recall: "Recall", more: (title) => `More actions for ${title}`,
  explain: "I'll explain", remove: "Delete", locked: "Locked", reviewAt: (day) => `Review ${day}`,
  subtitle: (subject, detail) => `${subject} · ${detail}`, stuck: (text) => `Stuck last time: ${text}`, question: (text) => `Question: ${text}`,
  noneToday: "Nothing to review today", today: (n) => `Review ${n} today`, pending: (n) => `${n} mistake${n === 1 ? "" : "s"} not in a book yet`, pendingCards: (n) => `${n} study card${n === 1 ? "" : "s"} to sort`, organize: "Sort →",
  bookCount: (w, c) => `Mistakes ${w} · Cards ${c}`, chapters: "Chapters", chapterCount: (n) => `${n}`, noChapter: "No chapter", practice: "Practice from mistakes", manual: "+ Add one manually",
  bookName: (name) => `Book name: ${name}`, bookMenu: (name) => `${name} · Actions`, contents: "Book contents", chapterFilter: "Filter by chapter",
  stageTitle: "Study stage", stageHint: "Which stage of study are you at?", backup: "Backup & restore", backupHint: "Import/export · Cloud backup", accountTitle: "Me",
  unnamedWrong: "Untitled mistake", unnamedCard: "Untitled card", unsorted: "To sort", unknownTime: "Unknown time",
  reviewNumber: (n) => `Review ${n}`, interval: (days) => `every ${days} day${days === 1 ? "" : "s"}`,
};

export const paperLibraryCopy = pickCopy("paperLibrary", { zh, en });
