import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  open: "旁支追问", title: "旁支追问", close: "关闭旁支", send: "发送追问", stop: "停止", retry: "重试", question: "旁支问题", placeholder: "针对当前文字快照问一个问题…",
  note: "基于打开时的文字快照，按 AI 用量计费。仅在当前页面会话保留，关闭或切换会话后清除。主对话可以继续。",
  omitted: (count: number) => `为控制上下文预算，快照省略了 ${count} 条消息；图片不包含在快照中。`,
  textOnly: "快照只包含已完成的文字消息，不包含图片。", busy: "正在回答旁支…", stopped: "已停止；问题保留，可以重试", failed: "旁支回答失败；问题保留，可以重试", invalid: "旁支达到上下文限制，请缩短问题，或关闭后重新打开旁支", empty: "尚无可用于旁支的已完成文字消息",
  student: "你", teacher: "老师",
} as const;
const en: CopyShape<typeof zh> = {
  open: "Ask a side question", title: "Side chat", close: "Close side chat", send: "Send side question", stop: "Stop", retry: "Retry", question: "Side question", placeholder: "Ask about the current text snapshot…",
  note: "Uses the text snapshot from when you opened it and is billed as AI usage. Kept only on this page; closing or switching sessions clears it. You can continue the main chat.",
  omitted: count => `The snapshot omits ${count} messages to stay within the context budget. Images are not included.`,
  textOnly: "The snapshot contains completed text messages only, without images.", busy: "Answering the side question…", stopped: "Stopped; your question is kept for retry", failed: "The side answer failed; your question is kept for retry", invalid: "The side chat reached its context limit. Shorten the question or close and reopen the side chat", empty: "No completed text messages are available for a side chat yet",
  student: "You", teacher: "Teacher",
};
export const sideChatCopy = pickCopy("sideChat", { zh, en });
