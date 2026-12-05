import MathText from "../ui/MathText.tsx";
import usePracticeController from "./usePracticeController.ts";
import { questionKey, questionStem } from "./practiceJobs.ts";
import {
  MAX_PRACTICE_IMAGES,
  MAX_PRACTICE_QUESTIONS,
  MAX_SOURCE_WRONG_BOOK_ENTRIES,
  PRACTICE_DIFFICULTY_STRATEGIES,
  type PracticeReplaceIntent,
} from "../../shared/practiceGeneration.ts";
import type { PracticeJob, PracticeQuestion, PracticeSourceEntry } from "./practiceJobs.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { displayTerm } from "../i18n/terms.ts";

const REPLACE_INTENTS = (["easier", "similar", "harder", "rephrase"] as PracticeReplaceIntent[])
  .map((intent) => [intent, wrongBookCopy.replaceIntents[intent]] as const);

/**
 * 「根据错题出题」：选中一道或多道错题，让 AI 看错题本身和记录的错误原因，
 * 出结构与难度相当的新题给学生重做。
 *
 * 跟学习卡片生成是两条独立流水线，互不影响，两边可以同时排队。
 *
 * Phase 5 起，任务的提交 / 轮询 / 恢复 / 换题 / 删除都归 usePracticeController，
 * 这里只剩视图。Practice 仍属于错题本领域，没有自己的 route。
 */
export default function PracticeGenerator({
  subject,
  subjectMismatch = false,
  pickMode,
  onTogglePickMode,
  selectedEntries,
  onClearSelection,
  allFree,
  paid,
  onStartQuestion,
  onUsageChange,
  onAddToWrongBook,
  savedGeneratedQuestionIds = [],
  selectionLocked = false,
  onClose,
}: {
  subject: string;
  subjectMismatch?: boolean;
  pickMode?: boolean;
  onTogglePickMode: () => void;
  selectedEntries: PracticeSourceEntry[];
  onClearSelection: () => void;
  allFree?: boolean;
  paid?: boolean;
  onStartQuestion: (question: PracticeQuestion) => void;
  onUsageChange?: (() => unknown) | null;
  onAddToWrongBook?: ((payload: {
    question: PracticeQuestion;
    job: PracticeJob;
  }) => Promise<{ entryId?: string } | null | undefined>) | null;
  savedGeneratedQuestionIds?: string[];
  selectionLocked?: boolean;
  onClose?: () => void;
}) {
  const {
    count,
    setCount,
    difficultyStrategy,
    setDifficultyStrategy,
    busy,
    error,
    notice,
    jobs,
    manageMode,
    setManageMode,
    selectedQuestionKeys,
    setSelectedQuestionKeys,
    actionBusy,
    replaceOpenKey,
    setReplaceOpenKey,
    replacePending,
    active,
    totalImages,
    tooManyImages,
    canSubmit,
    questionCount,
    selectedCount,
    generate,
    resetPendingSubmitId,
    setQuestionSelection,
    allQuestionRefs,
    addGeneratedQuestion,
    addSelectedQuestions,
    deleteQuestions,
    clearQuestions,
    replaceQuestion,
  } = usePracticeController({
    subject,
    selectedEntries,
    onClearSelection,
    onAddToWrongBook,
    onUsageChange,
  });

  return (
    <section className="community-panel msc-practice-panel">
      <div className="msc-practice-heading">
        <h2>{wrongBookCopy.practiceTitle}</h2>
        {selectionLocked ? (
          onClose && <button type="button" className="msc-btn msc-btn-text msc-btn-sm" onClick={onClose}>{notebooksCopy.notebook.closePractice}</button>
        ) : (
          <button
            type="button"
            className={`msc-btn msc-btn-sm ${pickMode ? "msc-btn-ghost" : "msc-btn-primary"}`}
            onClick={onTogglePickMode}
          >
            {pickMode ? wrongBookCopy.practiceExitPick : wrongBookCopy.practiceStartPick}
          </button>
        )}
      </div>
      <p className="msc-meta">
        {allFree
          ? wrongBookCopy.practiceFreeNote
          : wrongBookCopy.practicePaidNote}
      </p>

      {!paid && !allFree ? (
        <p className="msc-meta">{wrongBookCopy.practiceNeedsPlan}</p>
      ) : pickMode ? (
        <div className="msc-practice-picker">
          <p className="msc-meta">
            {wrongBookCopy.practicePickHint(MAX_SOURCE_WRONG_BOOK_ENTRIES)}
          </p>
          {selectedEntries.length === 0 ? (
            <p className="msc-meta">{wrongBookCopy.practiceNothingPicked}</p>
          ) : (
            <ul className="msc-practice-selected">
              {selectedEntries.map((entry) => (
                <li key={entry.id}>
                  <div className="msc-source-entry-line">
                    <span>{displayTerm(entry.chapter)} · </span>
                    <MathText text={entry.problem || wrongBookCopy.imageQuestion} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {tooManyImages && (
            <p className="msc-error-msg">
              {wrongBookCopy.practiceTooManyImages(totalImages, MAX_PRACTICE_IMAGES)}
            </p>
          )}
          <div className="msc-practice-controls">
            <div className="msc-count-field">
              <label htmlFor="practice-count">{wrongBookCopy.practiceCount}</label>
              <select
                id="practice-count"
                className="msc-input"
                value={count}
                disabled={busy || active}
                onChange={(e) => {
                  setCount(Number(e.target.value));
                  resetPendingSubmitId();
                }}
              >
                {Array.from({ length: MAX_PRACTICE_QUESTIONS }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {wrongBookCopy.practiceCountOption(i + 1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="msc-count-field">
              <label htmlFor="practice-difficulty">{wrongBookCopy.practiceDifficulty}</label>
              <select
                id="practice-difficulty"
                className="msc-input"
                value={difficultyStrategy}
                disabled={busy || active}
                onChange={(event) => {
                  setDifficultyStrategy(event.target.value);
                  resetPendingSubmitId();
                }}
              >
                {PRACTICE_DIFFICULTY_STRATEGIES.map((strategy) => (
                  <option key={strategy} value={strategy}>{wrongBookCopy.difficultyStrategies[strategy]}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="msc-btn msc-btn-primary"
              disabled={!canSubmit || subjectMismatch}
              onClick={generate}
            >
              {busy
                ? wrongBookCopy.practiceSubmitting
                : active
                  ? wrongBookCopy.practiceRunning
                  : allFree
                    ? wrongBookCopy.practiceFree
                    : wrongBookCopy.practiceStart}
            </button>
            {selectedEntries.length > 0 && (
              <button
                type="button"
                className="msc-btn msc-btn-ghost msc-btn-sm"
                onClick={onClearSelection}
              >
                {wrongBookCopy.practiceClearPick}
              </button>
            )}
          </div>
          {subjectMismatch && <p className="msc-error-msg" role="status">{notebooksCopy.notebook.practiceDifferentSubjects}</p>}
          <p className="msc-meta">
            {wrongBookCopy.practiceDisclaimer}
          </p>
        </div>
      ) : null}

      {error && (
        <p role="alert" className="community-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      {jobs.length > 0 && (
        <details open={active || manageMode} className="msc-generated-shelf">
          <summary>{wrongBookCopy.generatedShelf(questionCount)}</summary>
          <div className="msc-generated-toolbar" aria-label={wrongBookCopy.generatedToolbar}>
            <div className="community-actions">
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => {
                setManageMode((current) => !current);
                setSelectedQuestionKeys(new Set());
              }}>
                {manageMode ? wrongBookCopy.manageDone : wrongBookCopy.manage}
              </button>
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={actionBusy !== ""} onClick={() => clearQuestions(true)}>
                {notebooksCopy.generatedPractice.cleanupUnstored}
              </button>
              <button type="button" className="msc-btn msc-btn-danger msc-btn-sm" disabled={actionBusy !== ""} onClick={() => clearQuestions(false)}>
                {wrongBookCopy.clearGenerated}
              </button>
            </div>
            {manageMode && (
              <div className="msc-generated-selection-bar">
                <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => setSelectedQuestionKeys(new Set(allQuestionRefs().map((ref) => ref.questionKey)))}>
                  {wrongBookCopy.selectAll}
                </button>
                <span className="msc-meta">{wrongBookCopy.selectedCount(selectedCount)}</span>
                <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={selectedCount === 0 || actionBusy !== ""} onClick={addSelectedQuestions}>
                  {notebooksCopy.saveActions.saveToNotebook}
                </button>
                <button type="button" className="msc-btn msc-btn-danger msc-btn-sm" disabled={selectedCount === 0 || actionBusy !== ""} onClick={() => deleteQuestions(
                  allQuestionRefs().filter((ref) => selectedQuestionKeys.has(ref.questionKey)),
                  notebooksCopy.generatedPractice.deleteSelectedConfirm,
                )}>
                  {wrongBookCopy.delete}
                </button>
              </div>
            )}
          </div>

          {jobs.map((job) => (
            <article key={job.id} className="community-row msc-generated-batch">
              <strong>{wrongBookCopy.jobHeading(displayTerm(job.subject), job.source_ids?.length || 0)}</strong>
              <p>
                {job.status === "queued"
                  ? wrongBookCopy.jobQueued
                  : job.status === "running"
                    ? wrongBookCopy.jobRunning
                    : job.status === "failed"
                      ? wrongBookCopy.jobFailed
                      : wrongBookCopy.jobDelivered(job.questions.length, !job.note)}
              </p>
              {job.note && <p className="msc-meta">{job.note}</p>}
              {job.status === "succeeded" && job.questions.map((question, index) => {
                const key = questionKey(job, question, index);
                const saved = Boolean(question.wrongBookEntryId) || savedGeneratedQuestionIds.includes(key);
                const replaceBusy = Boolean(replacePending[key]);
                return (
                  <div className={`community-preview msc-generated-question${manageMode ? " is-managing" : ""}`} key={key}>
                    {manageMode && (
                      <label className="msc-generated-checkbox">
                        <input
                          type="checkbox"
                          checked={selectedQuestionKeys.has(key)}
                          onChange={(event) => setQuestionSelection(key, event.target.checked)}
                          aria-label={wrongBookCopy.selectGenerated(index + 1)}
                        />
                        <span>{wrongBookCopy.select}</span>
                      </label>
                    )}
                    {question.difficulty && <span className="msc-tag msc-generated-difficulty">{question.difficulty === "harder" ? wrongBookCopy.difficultyTags.harder : question.difficulty === "easier" ? wrongBookCopy.difficultyTags.easier : wrongBookCopy.difficultyTags.similar}</span>}
                    {question.focus && <p className="msc-meta">{wrongBookCopy.focusLabel}<MathText text={question.focus} /></p>}
                    <p className="community-message"><MathText text={questionStem(question)} /></p>
                    {!manageMode && (
                      <div className="community-actions msc-generated-actions">
                        <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={() => {
                          onStartQuestion(question);
                          void onUsageChange?.();
                        }}>
                          {wrongBookCopy.doThis}
                        </button>
                        <details>
                          <summary>{wrongBookCopy.peekAnswer}</summary>
                          <p className="community-message">{wrongBookCopy.answerLabel}<MathText text={question.answer} /></p>
                          {question.explanation && <p className="community-message">{wrongBookCopy.keyPointLabel}<MathText text={question.explanation} /></p>}
                        </details>
                        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={saved || actionBusy !== ""} onClick={() => addGeneratedQuestion(job, question)}>
                          {saved ? `✓ ${notebooksCopy.saveActions.savedToNotebook}` : actionBusy === `add:${key}` ? notebooksCopy.saveActions.saving : notebooksCopy.saveActions.saveToNotebook}
                        </button>
                        <div className="msc-generated-replace-control">
                          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={replaceBusy || actionBusy !== ""} onClick={() => setReplaceOpenKey((current) => current === key ? "" : key)}>
                            {replaceBusy ? wrongBookCopy.replacing : wrongBookCopy.replace}
                          </button>
                          {replaceOpenKey === key && !replaceBusy && (
                            <div className="msc-generated-replace-menu">
                              <p className="msc-meta">{wrongBookCopy.replaceCost}</p>
                              {REPLACE_INTENTS.map(([intent, label]) => (
                                <button type="button" key={intent} className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => replaceQuestion(job, question, intent)}>
                                  {label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        <button type="button" className="msc-btn msc-btn-danger msc-btn-sm" disabled={actionBusy !== ""} onClick={() => deleteQuestions(
                          [{ jobId: job.id, questionKey: key }],
                          notebooksCopy.generatedPractice.deleteOneConfirm,
                        )}>
                          {wrongBookCopy.delete}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </article>
          ))}
        </details>
      )}
    </section>
  );
}
