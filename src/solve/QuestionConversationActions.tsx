import type { QueuedQuestion } from "./questionQueue.ts";
import { solvePageCopy as t } from "../copy/solvePage.ts";

interface QuestionConversationActionsProps {
  questions: QueuedQuestion[] | null | undefined;
  doneIds?: string[];
  selectedQuestionIds?: string[];
  aiBusy?: boolean;
  apiError?: string;
  onNext: (question: QueuedQuestion) => void;
  onBack: () => void;
}

export function QuestionConversationActions({
  questions,
  doneIds = [],
  selectedQuestionIds = [],
  aiBusy,
  apiError,
  onNext,
  onBack,
}: QuestionConversationActionsProps) {
  if (!questions) return null;
  const selectedSet = new Set(selectedQuestionIds);
  const selectedQuestions = questions?.filter((question) => selectedSet.has(question.id)) || [];
  if (!selectedQuestions.length || !doneIds.length || aiBusy) return null;
  const doneSet = new Set(doneIds);
  const doneSelectedCount = selectedQuestions.filter((question) => doneSet.has(question.id)).length;
  if (!doneSelectedCount) return null;
  const nextQuestion = selectedQuestions.find((question) => !doneSet.has(question.id));
  return (
    <div className="msc-batch-conversation-actions">
      {nextQuestion ? (
        <button
          type="button"
          className="msc-btn msc-btn-primary"
          disabled={Boolean(apiError)}
          onClick={() => onNext(nextQuestion)}
        >
          {t.nextQuestion}
        </button>
      ) : (
        <p className="msc-batch-conversation-complete">{questions.some((question) => !doneSet.has(question.id)) ? t.queueCanPickMore : t.queueAllStartedShort}</p>
      )}
      <button type="button" className="msc-btn msc-btn-ghost" onClick={onBack}>
        {t.backToQueue}
      </button>
    </div>
  );
}

