/**
 * 「第 N 题（以原图为准）」是做题时从一页多题里选中一题后，告诉模型看原图哪一题的说明，
 * 不是题目文字。旧版本把它当题目存进了会话和书本；读出来时一律当作「没有题目文字」（题目在图片里）。
 */
const IMAGE_QUESTION_LABELS = [
  /^第\s*\S{1,12}?\s*题\s*[（(]\s*以原图为准\s*[）)]$/u,
  /^Question\s+\S{1,12}\s+\(see the original image\)$/i,
];

export function isImageQuestionLabel(value: unknown): boolean {
  const text = String(value ?? "").trim();
  return Boolean(text) && IMAGE_QUESTION_LABELS.some((pattern) => pattern.test(text));
}

/** 存储里的题目文字；只是选题说明时返回空字符串。 */
export function storedProblemText(value: unknown): string {
  const text = String(value ?? "").trim();
  return isImageQuestionLabel(text) ? "" : text;
}
