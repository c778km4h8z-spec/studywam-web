import { ChevronRight, Loader2 } from "lucide-react";
import type { QueuedQuestion } from "./questionQueue.ts";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { solvePageCopy as t } from "../copy/solvePage.ts";

function RichText({ text, MathText }: { text: string; MathText?: MathTextComponent }) {
  if (typeof MathText === "function") return <MathText text={text} />;
  return <span>{text}</span>;
}

interface PendingQuestionsPanelProps {
  questions: QueuedQuestion[] | null | undefined;
  doneIds?: string[];
  selectedQuestionIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
  onStartSelected?: (ids: string[]) => void;
  onTreatAsSingle?: () => void;
  MathText?: MathTextComponent;
  busy?: boolean;
}

export function PendingQuestionsPanel({
  questions,
  doneIds = [],
  selectedQuestionIds = [],
  onSelectionChange,
  onStartSelected,
  onTreatAsSingle,
  MathText,
  busy = false,
}: PendingQuestionsPanelProps) {
  if (!questions?.length) return null;
  const selectedSet = new Set(selectedQuestionIds);
  const selectableQuestions = questions;
  if (!selectableQuestions.length) return null;
  const selectableIds = selectableQuestions.map((question) => question.id);
  const selectedPendingCount = selectableQuestions.filter((question) => selectedSet.has(question.id)).length;
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedSet.has(id));

  const updateSelection = (id: string, checked: boolean): void => {
    const next = new Set(selectedQuestionIds);
    if (checked) next.add(id);
    else next.delete(id);
    onSelectionChange?.([...next]);
  };

  const updateAllSelection = (checked: boolean): void => {
    const next = new Set(selectedQuestionIds);
    selectableIds.forEach((id) => {
      if (checked) next.add(id);
      else next.delete(id);
    });
    onSelectionChange?.([...next]);
  };

  return (
    <section className="msc-question-choice-panel" aria-label={t.chooseQuestions}>
      <p className="msc-question-choice-title">{t.foundQuestions(questions.length)}</p>
      <label className="msc-question-choice-select-all">
        <input
          type="checkbox"
          checked={allSelected}
          disabled={busy || selectableIds.length === 0}
          onChange={(event) => updateAllSelection(event.target.checked)}
        />
        <span>{t.allQuestions}</span>
        <span className="msc-question-choice-selection-count">{t.selectedCount(selectedPendingCount)}</span>
      </label>
      <div className="msc-question-choice-list">
        {questions.map((question, index) => {
          const label = question.label || String(index + 1);
          const isDone = doneIds.includes(question.id);
          const isSelected = selectedSet.has(question.id);
          return (
            <label
              key={question.id}
              className={`msc-question-choice-item${isDone ? " is-done" : ""}${isSelected ? " is-selected" : ""}`}
            >
              <input
                type="checkbox"
                checked={isSelected}
                disabled={busy}
                onChange={(event) => updateSelection(question.id, event.target.checked)}
                aria-label={t.questionLabel(label)}
              />
              <span>{t.questionLabel(label)}</span>
              {/* 题目 stem 里常带 LaTeX，必须走 MathText，否则页面上就是 $...$ 原文 */}
              <span className="msc-question-choice-stem"><RichText text={question.stem} MathText={MathText} /></span>
              {isDone ? <span className="msc-batch-check-done">{t.startedResumable}</span> : <ChevronRight size={16} aria-hidden="true" />}
            </label>
          );
        })}
      </div>
      <button
        type="button"
        className="msc-btn msc-btn-primary msc-question-choice-start"
        disabled={busy || selectedPendingCount === 0}
        onClick={() => onStartSelected?.(selectedQuestionIds)}
      >
        {busy ? <Loader2 size={14} className="msc-spin" aria-hidden="true" /> : null}
        {busy ? t.preparing : t.startSelected(selectedPendingCount)}
      </button>
      <button type="button" className="msc-btn msc-btn-ghost msc-question-choice-single" disabled={busy} onClick={onTreatAsSingle}>
        {t.actuallyOne}
      </button>
    </section>
  );
}

