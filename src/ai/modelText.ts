/**
 * 只发给模型、不显示给学生的中文说明（AI 协议文字）。
 *
 * 教学提示词是中文的（计划 D3），这些拼进请求的补充说明也保持中文；回答用什么语言由服务端按
 * 界面语言追加的「回复语言」要求决定（shared/replyLanguage.ts）。学生看得到的文字不放这里，
 * 放 src/copy/。
 */

/** 图片消息的内部占位符：缩略图显示时由 src/ui/messageText.ts 隐藏，历史恢复时也作为兜底文字发给模型。 */
export const QUESTION_IMAGE_PLACEHOLDER = "（题目图片）";
export const addedImagesPlaceholder = (count: number) => count > 1 ? `（补充图片 ×${count}）` : "（补充图片）";
export const IMAGE_ONLY_TEXT = "（图片）";

export const imageCountNote = (count: number) => count > 1 ? `（共 ${count} 张）` : "";
export const SELECTED_QUESTION_FOCUS = "用户已经选择补充说明中的这一题。请直接看原图理解所选题，不要先转录，不判断或讲解同页其他题。符号或题意不一致时必须先确认，不能自动纠正原题，也不能仅凭目录判定作答正确。";
export const BATCH_ISSUE_FOCUS = "这道题来自整页作业检查，请只围绕补充说明中的题号继续引导，忽略图片中的其他题目。";
export const imageCaptionNote = (caption: string) => caption ? `图片补充说明：${caption}\n\n` : "";
export const imageQuestionText = (countNote: string, caption: string, recallNote: string, firstTurnNote: string) => caption
  ? `题目如图所示${countNote}，补充说明：${caption}${recallNote}\n\n${firstTurnNote}`
  : `题目如图所示${countNote}。${recallNote}\n\n${firstTurnNote}`;
export const textQuestion = (caption: string, recallNote: string, firstTurnNote: string) => `题目：${caption}${recallNote}\n\n${firstTurnNote}`;
export const addedImagesRequest = (count: number) => count > 1
  ? `我补充了 ${count} 张图片，请结合当前题目继续引导我。`
  : "我补充了一张图片，请结合当前题目继续引导我。";
export const transcribedQuestion = (transcript: string) => `题目原文：\n${transcript}\n\n（原题为图片，已转录）`;

export const batchCheckImagesRequest = (note: string) => note ? `请检查这几张作业图片。补充说明：${note}` : "请检查这几张作业图片。";
export const batchCheckTextRequest = (text: string) => `请检查下面这些题目和我的作答，找出做错的题：\n\n${text}`;
export const CHAT_IMAGES_ONLY = "看看这些图片。";

export const OMITTED_MIDDLE_MARKER = "\n…（中间内容已省略）…\n";
export const transcriptRoleLabel = (role: "assistant" | "user") => role === "assistant" ? "AI 反馈" : "学习记录";
export const cardBackReference = (back: string) => `卡片背面参考（仅供核对，不是本次学生讲解）：\n${back}`;
export const verifiedAnnotationCandidates = (json: string) => `\n本次已校验坐标候选：${json}`;
