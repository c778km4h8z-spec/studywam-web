import { useState } from "react";
import { createRoot } from "react-dom/client";
import NotebookShelfPage from "../../src/notebooks/NotebookShelfPage.tsx";
import NotebookPage from "../../src/notebooks/NotebookPage.tsx";
import NotebookPicker from "../../src/notebooks/NotebookPicker.tsx";
import WrongBookEntryCard from "../../src/wrongBook/WrongBookEntryCard.tsx";
import { AuthProvider } from "../../src/auth/AuthContext.tsx";

const notebooks = [
  { id: "nb-physics", name: "力学整理", cover: "ruled", sections: [{ id: "sec-force", name: "受力分析", sortOrder: 0 }], sortOrder: 0, createdAt: "2026-09-01", updatedAt: "2026-09-01" },
  { id: "nb-term", name: "期中复习", cover: "grid", sections: [], sortOrder: 1, createdAt: "2026-09-01", updatedAt: "2026-09-01" },
  { id: "nb-errors", name: "计算易错", cover: "dot", sections: [], sortOrder: 2, createdAt: "2026-09-01", updatedAt: "2026-09-01" },
  { id: "nb-mixed", name: "综合练习", cover: "kraft", sections: [], sortOrder: 3, createdAt: "2026-09-01", updatedAt: "2026-09-01" },
] as any[];
const entries = [
  { id: "e-physics", notebookId: "nb-physics", sectionId: "sec-force", problem: "质量为 $m$ 的物体在斜面上保持静止，求摩擦力。", title: "斜面受力", subject: "physics", category: "审题错误", status: "active", nextReview: "2026-09-17", dateAdded: "2026-09-10", reviewCount: 1, repetition: 1, interval: 3, imageIds: [] },
  { id: "e-math", notebookId: "nb-physics", sectionId: null, problem: "解方程 $x^2-5x+6=0$", title: "二次方程", subject: "math", category: "", status: "active", nextReview: "2026-09-20", dateAdded: "2026-09-11", reviewCount: 0, repetition: 0, interval: 1, imageIds: [] },
  { id: "e-pending", problem: "待整理题目", subject: "chemistry", status: "active", nextReview: "2026-09-17" },
] as any[];
const cards = [{ id: "c-1", notebookId: "nb-physics", front: "牛顿第二定律", back: "$F=ma$", subject: "物理", chapter: "力学", status: "active", nextReview: "2026-09-17", interval: 1 }] as any[];
const noop = () => {};

export function NotebookHarness() {
  const [open, setOpen] = useState(new URLSearchParams(location.search).get("view") === "book");
  const [pickerOpen, setPickerOpen] = useState(new URLSearchParams(location.search).get("view") === "picker");
  const wrongBookProps = {
    SUBJECTS: { physics: { label: "物理" }, math: { label: "数学" } }, subject: "physics", subjectViewAll: true,
    activeList: entries.slice(0, 2), masteredList: [], dueList: [entries[0]], upcomingList: [entries[1]],
    showQuickAdd: false, setShowQuickAdd: noop, quickProblem: "", setQuickProblem: noop, quickChapter: "未分类", setQuickChapter: noop,
    addCustomChapter: () => null, allChapters: ["未分类"], quickCategory: "", setQuickCategory: noop, CATEGORIES: [], UNFILLED_REASON: "未填写",
    addEntry: async () => {}, classificationEditorEntryId: null, contentEditorEntryId: null, chaptersFor: () => [], openForRedo: noop,
    setClassificationEditorEntryId: noop, setContentEditorEntryId: noop, deleteEntry: noop, saveClassification: noop, saveWrongBookContent: noop,
    renameWrongBookEntry: noop, canEditWrongBookImages: true, loadWrongBookImage: async () => null, formatShort: (value: unknown) => String(value),
    daysUntil: (value: unknown) => String(value).includes("17") ? 0 : 3, WrongBookEntryCard, allFree: false, paid: false,
    onStartGeneratedQuestion: noop, onAddGeneratedQuestion: async () => null, savedGeneratedQuestionIds: [], onUsageChange: noop,
    cardPickMode: false, cardPickedIds: [], onCardPickedIdsChange: noop, onConfirmCardSelection: noop, onCancelCardSelection: noop,
    onOpenReview: noop, onOpenExplain: noop, onSaveStuckPoint: noop, onConfirmStuckPoint: noop, onClearStuckPoint: noop,
    actions: { redoEntry: noop, startGeneratedQuestion: noop, addGeneratedQuestion: async () => null, confirmCardSelection: noop, cancelCardSelection: noop, openReview: noop },
  } as any;
  const cardsProps = { actions: { chooseCardSources: noop, saveGeneratedCards: () => true, openReview: noop } } as any;
  if (!open) return <><NotebookShelfPage notebooks={notebooks} entries={entries} cards={cards} daysUntil={(value) => String(value).includes("17") ? 0 : 3} onOpenNotebook={(id) => id === "nb-physics" && setOpen(true)} onOpenReview={noop} onCreate={() => null} onRename={() => true} onChangeCover={() => true} onReorder={() => true} onDelete={noop} />{pickerOpen && <NotebookPicker request={{ subjectKey: "physics", subjectName: "物理" }} notebooks={notebooks as any} lastNotebookId="nb-physics" reasons={["审题错误", "计算错了"]} onCreate={() => null} onConfirm={() => setPickerOpen(false)} onCancel={() => setPickerOpen(false)} />}</>;
  return <NotebookPage notebook={notebooks[0] as any} tab="wrong" entries={entries.slice(0, 2)} cards={cards} wrongBookProps={wrongBookProps} cardsProps={cardsProps} canUseWrongBook canUseCards daysUntil={(value) => String(value).includes("17") ? 0 : 3} onBack={() => setOpen(false)} onSelectTab={noop} onOpenReview={noop} onRename={noop} onChangeCover={noop} onManageSections={noop} onDelete={noop} />;
}

if (location.pathname.endsWith("/notebooks.html")) {
document.querySelector(".msc-app")?.setAttribute("data-theme", new URLSearchParams(location.search).get("theme") || "day");
const mount = document.querySelector("#mount");
if (!mount) throw new Error("缺少书架验收挂载点");
createRoot(mount).render(<AuthProvider><NotebookHarness /></AuthProvider>);

}
