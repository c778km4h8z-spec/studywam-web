import type { SlipKind } from "../../shared/slipKind.ts";
import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zhPrefixes: Record<SlipKind, string> = {
  misconception: "这里想岔了：", trap: "这里有个坑：", careless: "小心：", almost: "差一步：", omission: "这一步漏了：",
};
const enPrefixes: Record<SlipKind, string> = {
  misconception: "Off track here: ", trap: "Watch out for a trap: ", careless: "Careful: ", almost: "One step away: ", omission: "Missed a step: ",
};

const zh = {
  slip: (kind: SlipKind | undefined, detail = "") => `${kind ? zhPrefixes[kind] : "这里停一下："}${detail}`,
  desk: "摊在桌上的", today: "今天要复习", due: (count: number) => `${count} 道该复习了`, review: "开始复习 →", noneDue: "今天没有要复习的", reviewList: "看看复习列表 →",
  stopped: "上次停在哪里", stoppedAt: (text: string) => `停在：${text}`, waiting: "正在等你", pendingReview: "先打开记录确认",
  resume: "接着做 →", view: "查看上次记录 →", opening: "正在打开…",
  sessionMeta: (rounds: number, duration: string) => `聊了 ${rounds} 轮 · ${duration}`,
  question: "这道题",
  send: "发送", nextStep: "写下你的下一步…",
  emptyReply: "这次没有生成回答，请重新发送一次",
  homePlaceholder: "发题目、照片，或者想聊的事…",
} as const;

const rounds = (n: number) => `${n} round${n === 1 ? "" : "s"}`;

const en: CopyShape<typeof zh> = {
  slip: (kind, detail = "") => `${kind ? enPrefixes[kind] : "Pause here: "}${detail}`,
  desk: "On your desk", today: "Review today", due: (count) => `${count} due for review`, review: "Start review →", noneDue: "Nothing due today", reviewList: "See review list →",
  stopped: "Where you stopped", stoppedAt: (text) => `Stopped at: ${text}`, waiting: "Waiting for you", pendingReview: "Open the record to check first",
  resume: "Pick it up →", view: "See last record →", opening: "Opening…",
  sessionMeta: (n, duration) => `${rounds(n)} · ${duration}`,
  question: "This question",
  send: "Send", nextStep: "Write your next step…",
  emptyReply: "No reply came back this time. Please send it again",
  homePlaceholder: "Send a question, a photo, or anything you want to talk about…",
};

export const paperSolveCopy = pickCopy("paperSolve", { zh, en });
