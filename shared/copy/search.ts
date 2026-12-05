import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";

const zh = {
  searching: "正在查资料…",
  unavailable: "没查到可靠资料，将继续根据已有信息回答。",
  limitReached: "今天的联网搜索已达到上限，将继续根据已有信息回答。",
  noResults: "没查到可靠资料，将继续根据已有信息回答。",
  disclosure: "网上资料可能不准确，请以教材和官方考纲为准。",
  disabled: "联网搜索暂未开放。",
  planRequired: "联网搜索需要 Pro。",
} as const;

const en: CopyShape<typeof zh> = {
  searching: "Looking up sources…",
  unavailable: "No reliable sources were found. I'll continue using the information already available.",
  limitReached: "Today's web search limit has been reached. I'll continue using the information already available.",
  noResults: "No reliable sources were found. I'll continue using the information already available.",
  disclosure: "Online information may be inaccurate; the textbook and official syllabus take precedence.",
  disabled: "Web search isn't available yet.",
  planRequired: "Web search needs Pro.",
};

export const searchServerText = defineCopy("server:search", { zh, en });
export const searchServerCopy = serverCopy(searchServerText);
