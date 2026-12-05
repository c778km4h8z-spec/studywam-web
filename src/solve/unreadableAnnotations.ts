/**
 * 不可读图片的朱色批注文案（V2 Phase 3）
 *
 * 契约：docs/studywam-v2/PRODUCT_CONTRACT.md §A.2
 *
 * 硬规则：
 *   - 图片模糊 / 反光 / 裁切 / 图形看不清 **不是** `◎ 卡过`，也 **不默认** 是 `▪ 断点`；
 *     节点保持 `○ open`，状态改由一条朱色 unresolved annotation 表达。
 *   - 必须明确告诉用户"这不代表做错了"。
 *   - 标注词表收敛到契约 §A.2 的四类：图片没看清 / 裁切不完整 / 字迹无法辨认 / 图形不清。
 *
 * 这里只做 reason → 四类标注词的映射；判定"哪张图不可读"仍然是既有
 * `shared/batchCheck.ts` 的职责，本模块不改判定契约。
 */
import type { BatchCheckUnreadableReason } from "../../shared/batchCheck.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";

/** 契约 §A.2 允许的四类标注词。 */
export const UNREADABLE_ANNOTATIONS = Object.freeze({ ...solveSessionCopy.unreadable });

export type UnreadableAnnotation =
  (typeof UNREADABLE_ANNOTATIONS)[keyof typeof UNREADABLE_ANNOTATIONS];

const REASON_TO_ANNOTATION: Readonly<Record<BatchCheckUnreadableReason, UnreadableAnnotation>> =
  Object.freeze({
    handwriting_unclear: UNREADABLE_ANNOTATIONS.handwriting,
    text_too_small: UNREADABLE_ANNOTATIONS.handwriting,
    image_blurry: UNREADABLE_ANNOTATIONS.unreadable,
    content_obscured: UNREADABLE_ANNOTATIONS.unreadable,
    other_visibility_issue: UNREADABLE_ANNOTATIONS.unreadable,
    question_cropped: UNREADABLE_ANNOTATIONS.cropped,
    answer_cropped: UNREADABLE_ANNOTATIONS.cropped,
    figure_unclear: UNREADABLE_ANNOTATIONS.figure,
    diagram_unclear: UNREADABLE_ANNOTATIONS.figure,
    table_unclear: UNREADABLE_ANNOTATIONS.figure,
  });

/**
 * 把协议层的 reason 收敛成契约允许的标注词。
 *
 * 未知 / 缺失 / 非字符串一律退回 `图片没看清` —— 宁可说得含糊，也不能编造一个
 * 具体到"字迹"或"裁切"的原因。
 */
export function unreadableAnnotation(reason: unknown): UnreadableAnnotation {
  if (typeof reason === "string" && reason in REASON_TO_ANNOTATION) {
    return REASON_TO_ANNOTATION[reason as BatchCheckUnreadableReason];
  }
  return UNREADABLE_ANNOTATIONS.unreadable;
}

/** 一行批注：`第 3 题 · 字迹无法辨认`。 */
export function unreadableAnnotationLine(
  item: { number?: unknown; imageIndex?: unknown },
  imageCount = 1,
): string {
  const number = Number(item?.number);
  const imageIndex = Number(item?.imageIndex);
  const parts: string[] = [];
  if (imageCount > 1 && Number.isFinite(imageIndex) && imageIndex > 0) {
    parts.push(solveSessionCopy.photoN(imageIndex));
  }
  parts.push(Number.isFinite(number) && number > 0 ? solveSessionCopy.questionN(number) : solveSessionCopy.someQuestion);
  return parts.join(" · ");
}
