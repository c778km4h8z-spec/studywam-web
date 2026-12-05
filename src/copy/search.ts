import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  label: "联网搜索",
  onHint: "已开启：需要时上网查资料，回答可能稍慢",
  offHint: "已关闭：这一轮只用已有资料回答",
  searching: "正在查资料…",
  searched: "已搜索网页",
  mateLabel: "让队友上网", teacherLabel: "让老师上网",
  unavailable: "暂时无法查阅可靠资料，已继续回答。",
  limitReached: "今天的搜索次数已用完，已继续回答。",
  noResults: "没有查到可靠资料，已继续回答。",
} as const;

const en: CopyShape<typeof zh> = {
  label: "Web search",
  onHint: "On: looks things up online when needed; replies may take a little longer",
  offHint: "Off: uses the existing material for this turn",
  searching: "Checking sources…",
  searched: "Searched the web",
  mateLabel: "Let teammates go online", teacherLabel: "Let the teacher go online",
  unavailable: "Reliable sources are unavailable right now. The reply continued.",
  limitReached: "Today's search limit has been reached. The reply continued.",
  noResults: "No reliable sources were found. The reply continued.",
};

export const searchCopy = pickCopy("search", { zh, en });
