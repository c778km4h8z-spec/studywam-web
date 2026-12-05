import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  edit: "修改批注", note: (removed: boolean, text: string) => `${removed ? "你已取消这个标记" : "你修改的批注"}${text ? ` · ${text}` : ""}`, state: "节点标记",
  open: "取消标记", gotIt: "想通了", stuck: "保留卡点", comment: "批注内容",
  save: "保存修改", saving: "保存中…", cancel: "取消", restore: "恢复老师批注",
  original: (text: string) => `老师原批注：${text}`, saveFailed: "修改没能保存，请再试一次",
  correctedStep: (label: string) => `${label} · 你修改的`,
} as const;
const en: CopyShape<typeof zh> = {
  edit: "Edit annotation", note: (removed, text) => `${removed ? "You removed this mark" : "Your edited annotation"}${text ? ` · ${text}` : ""}`, state: "Node mark",
  open: "Remove mark", gotIt: "Got it", stuck: "Keep as off track", comment: "Annotation",
  save: "Save changes", saving: "Saving…", cancel: "Cancel", restore: "Restore teacher annotation",
  original: text => `Original teacher annotation: ${text}`, saveFailed: "Couldn't save your changes. Please try again",
  correctedStep: label => `${label} · edited by you`,
};
export const nodeAnnotationCopy = pickCopy("nodeAnnotation", { zh, en });
