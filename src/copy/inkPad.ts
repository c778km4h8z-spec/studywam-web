import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  open: "手写答题纸",
  close: "收起答题纸",
  paper: "手写答题区域，可用手指、手写笔或鼠标书写",
  tools: "手写工具",
  pen: "笔",
  eraser: "橡皮",
  undo: "撤销",
  clear: "清空",
  done: "完成",
  saving: "正在添加图片…",
  failed: "答题纸未能导出，请重试。笔画仍保留。",
  limit: "笔画已达上限，请完成并添加图片，或撤销部分笔画。",
} as const;
const en: CopyShape<typeof zh> = {
  open: "Handwriting paper",
  close: "Fold paper",
  paper: "Handwriting area: draw with a finger, stylus, or mouse",
  tools: "Handwriting tools",
  pen: "Pen",
  eraser: "Eraser",
  undo: "Undo",
  clear: "Clear",
  done: "Done",
  saving: "Adding image…",
  failed: "Could not export the paper. Try again; your strokes are still here.",
  limit: "Stroke limit reached. Add this image or undo some strokes.",
};
export const inkPadCopy = pickCopy("inkPad", { zh, en });
