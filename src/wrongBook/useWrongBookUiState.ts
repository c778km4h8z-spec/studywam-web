import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";

/**
 * 错题本页面自己的 UI state。
 *
 * Phase 5 把这份 state 的代码从 App.jsx 搬到 wrongBook feature 下面，但仍然由 App
 * 调用，所以生命周期跟迁移前完全一样：离开 /wrong-book 再回来，"手动记一道"的
 * 草稿和正在编辑内容的条目都还在。放进 WrongBookRoute 会随 route 卸载而清空，
 * 那是新语义，本阶段不引入。
 *
 * classificationEditorEntryId 不在这里：做题页保存错题后也会用它打开分类编辑器，
 * 它是 Solve 与 WrongBook 共用的 state，仍归 App 所有。
 */
export interface WrongBookUiState {
  showQuickAdd: boolean;
  setShowQuickAdd: Dispatch<SetStateAction<boolean>>;
  quickProblem: string;
  setQuickProblem: Dispatch<SetStateAction<string>>;
  quickChapter: string;
  setQuickChapter: Dispatch<SetStateAction<string>>;
  quickCategory: string;
  setQuickCategory: Dispatch<SetStateAction<string>>;
  contentEditorEntryId: string | null;
  setContentEditorEntryId: Dispatch<SetStateAction<string | null>>;
}

export default function useWrongBookUiState({
  defaultChapter,
  defaultCategory,
}: {
  defaultChapter: string;
  defaultCategory: string;
}): WrongBookUiState {
  const [quickProblem, setQuickProblem] = useState("");
  const [quickChapter, setQuickChapter] = useState(defaultChapter);
  const [quickCategory, setQuickCategory] = useState(defaultCategory);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [contentEditorEntryId, setContentEditorEntryId] = useState<string | null>(null);

  return {
    showQuickAdd,
    setShowQuickAdd,
    quickProblem,
    setQuickProblem,
    quickChapter,
    setQuickChapter,
    quickCategory,
    setQuickCategory,
    contentEditorEntryId,
    setContentEditorEntryId,
  };
}
