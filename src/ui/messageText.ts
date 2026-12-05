/**
 * 文本消息的显示层判定。
 *
 * 图片消息以前会把“（题目图片）”或“（补充图片）”作为 displayText 写进
 * 转录。它对模型请求仍然有意义，但当缩略图已经显示时，这个内部占位符
 * 会变成一行多余的“图片文字”。只匹配应用自己生成的、完整相等的占位符，
 * 不吞掉学生真正写的图片说明。
 */
export function isImageOnlyPlaceholderText(value: unknown): boolean {
  const normalized = String(value ?? "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")");

  return /^(?:图片|题目图片|补充图片(?:×\d+)?|\(图片\)|\(题目图片\)|\(补充图片(?:×\d+)?\))$/.test(normalized);
}
