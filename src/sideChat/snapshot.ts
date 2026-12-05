import { plainMarkedReply } from "../../shared/annotationMarks.ts";
import { createSideSnapshot } from "../../shared/sideChat.ts";
import { normalizeMessage } from "../ui/workingLineModel.ts";

export function sideSnapshotFromConversation(conversation: readonly { role?: string; generationStatus?: string; [key: string]: unknown }[], busy = false) {
  const completed = conversation.filter((message, index) =>
    (message.role === "user" || message.role === "assistant") &&
    message.generationStatus !== "incomplete" &&
    !(busy && index === conversation.length - 1 && message.role === "assistant"),
  ).map(normalizeMessage).filter(message => message.text.trim());
  // 老师回复里的批改代码块（D1）是页面格式，不带进旁支。
  return createSideSnapshot(completed.map(({ role, text }) => ({ role: role === "assistant" ? "assistant" : "user", text: role === "assistant" ? plainMarkedReply(text) : text })));
}
