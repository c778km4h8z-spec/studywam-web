import { appNote, HISTORY_TITLE_INSTRUCTION } from "../../shared/appNote.ts";
import { GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION } from "../../shared/explainFeedbackFormat.ts";

/** 闲聊学科的讲题反馈格式已搬到 shared/explainFeedbackFormat.ts；这里保留原来的导出名。 */
export { GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION };

type Image = { mediaType: string; base64: string };
// Free conversation must not inherit question extraction or Socratic instructions.
export function generalConversationContent(text: string, images: Image[]) {
  const content = `${text.trim() || "请看这些图片，和我聊聊其中的内容。"}\n\n${appNote(HISTORY_TITLE_INSTRUCTION)}`;
  if (!images.length) return content;
  return [
    ...images.map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.base64 },
    })),
    { type: "text", text: content },
  ];
}
