import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  placeholder: "输入或粘贴题目",
  ariaLabel: "编辑题目",
  formulaSection: "编辑公式",
  formulaTitle: "编辑选中的公式",
  cancel: "取消",
  formulaHint: "直接在公式里编辑；输入 / 会排成上下分式，< > { } [ ] 可以直接使用，方向键可在结构中移动。",
  formulaField: "可视化公式编辑框",
  apply: "应用修改",
  deleteFormula: "删除公式",
} as const;

const en: CopyShape<typeof zh> = {
  placeholder: "Type or paste the question",
  ariaLabel: "Edit question",
  formulaSection: "Edit formula",
  formulaTitle: "Edit the selected formula",
  cancel: "Cancel",
  formulaHint: "Edit right in the formula. Typing / makes a fraction, < > { } [ ] work as typed, and arrow keys move through the structure.",
  formulaField: "Visual formula editor",
  apply: "Apply",
  deleteFormula: "Delete formula",
};

export const mathEditorCopy = pickCopy("mathEditor", { zh, en });
