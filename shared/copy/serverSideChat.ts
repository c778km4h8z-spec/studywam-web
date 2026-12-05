import { defineCopy, serverCopy, type CopyShape } from "../i18n.ts";
const zh = {
  invalid: "旁支内容超出限制或格式不正确，请缩短问题，或关闭后重新打开旁支",
  failed: "旁支未生成完整回答，可以重试原问题",
  cancelled: "旁支已停止",
} as const;
const en: CopyShape<typeof zh> = {
  invalid: "The side chat exceeds its limits or has an invalid format. Shorten the question or close and reopen the side chat",
  failed: "The side chat did not produce a complete answer. You can retry the question",
  cancelled: "The side chat was stopped",
};
export const sideChatServerText = defineCopy("server:sideChat", { zh, en });
export const sideChatServerCopy = serverCopy(sideChatServerText);
