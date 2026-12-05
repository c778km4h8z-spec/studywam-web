import type { QueuedQuestion } from "./questionQueue.ts";
import { solvePageCopy as t } from "../copy/solvePage.ts";

interface QuestionQueueProgressProps {
  questions: QueuedQuestion[] | null | undefined;
  doneIds?: string[];
  selectedQuestionIds?: string[];
  onSelect: (question: QueuedQuestion) => void;
  onBack: () => void;
}

export function QuestionQueueProgress({
  questions,
  doneIds = [],
  selectedQuestionIds = [],
  onSelect,
  onBack,
}: QuestionQueueProgressProps) {
  if (!questions) return null;
  const selectedSet = new Set(selectedQuestionIds);
  const selectedQuestions = questions?.filter((question) => selectedSet.has(question.id)) || [];
  const doneSet = new Set(doneIds);
  const doneSelectedCount = selectedQuestions.filter((question) => doneSet.has(question.id)).length;
  if (!selectedQuestions.length || !doneSelectedCount) return null;
  const remaining = selectedQuestions.filter((question) => !doneSet.has(question.id));
  return (
    <section className="msc-batch-progress" aria-label={t.queueProgress}>
      <div className="msc-batch-progress-head">
        <span>{t.queueTitle}</span>
        <strong>{t.queueStarted(questions.filter((question) => doneSet.has(question.id)).length, questions.length)}</strong>
      </div>
      <div className="msc-batch-progress-remaining">
        {remaining.length ? (
          <>
            <span>{t.remaining}</span>
            {remaining.map((question) => (
              <button
                key={question.id}
                type="button"
                className="msc-batch-progress-chip"
                onClick={() => onSelect(question)}
              >
                {t.questionLabel(question.label)}
              </button>
            ))}
          </>
        ) : (
          <span>{questions.some((question) => !doneSet.has(question.id)) ? t.queueMoreAvailable : t.queueAllStarted}</span>
        )}
      </div>
      {questions.length >= 2 && (
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onBack}>
          {t.backToQueueCount(questions.length)}
        </button>
      )}
    </section>
  );
}

