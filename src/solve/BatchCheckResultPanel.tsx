import { ChevronLeft, ChevronRight } from "lucide-react";
import { batchIssueId } from "./questionQueue.ts";
import { batchCheckIssueLabel, type BatchCheckIssue, type BatchCheckResult } from "./batchCheck.ts";
import { unreadableAnnotation, unreadableAnnotationLine } from "./unreadableAnnotations.ts";
import { ImagePreviewStrip, type PreviewImage } from "./conversationParts.tsx";
import { paperCompletionCopy as copy } from "../copy/paperCompletion.ts";
import "./paperBatch.css";
interface BatchCheckResultPanelProps {
  result: BatchCheckResult;
  subjectLabel?: string;
  problemImages?: PreviewImage[];
  onRetake?: () => void;
  feedbackGiven?: boolean;
  onFeedback: () => void;
  onSelectIssue: (issue: BatchCheckIssue) => void;
  batchDoneIssueIds?: string[];
  /** Inside a teacher reply (the list is part of the conversation): no "Find mistakes" heading of its own, just a small photo-count line. */
  embedded?: boolean;
}

export default function BatchCheckResultPanel({
  result,
  subjectLabel = "", problemImages = [], onRetake,
  feedbackGiven,
  onFeedback,
  onSelectIssue,
  batchDoneIssueIds = [],
  embedded = false,
}: BatchCheckResultPanelProps) {
  if (!result) return null;
  const unreadable = Array.isArray(result.unreadable) ? result.unreadable : [];
  const allIssues = Array.isArray(result.issues) ? result.issues : [];
  // 确定做错的题和"字迹/图片影响判断"的题分开呈现：后者很可能其实是对的，
  // 混在一起会让学生把一道自己写对、只是字迹潦草的题当成错题去查。
  const certainIssues = allIssues.filter((issue) => issue.confidence !== "image_affected");
  const uncertainIssues = allIssues.filter((issue) => issue.confidence === "image_affected");

  const renderIssueRow = (issue: BatchCheckIssue): React.ReactElement => {
    const isDone = batchDoneIssueIds.includes(batchIssueId(issue));
    return (
      <button
        type="button"
        className={`msc-batch-check-item${isDone ? " is-done" : ""}${issue.confidence === "image_affected" ? " is-uncertain" : ""}`}
        key={`${issue.imageIndex ?? 0}-${issue.number}`}
        aria-label={copy.issueAria(issue.number, issue.imageIndex, result.imageCount, batchCheckIssueLabel(issue), isDone)}
        onClick={() => onSelectIssue(issue)}
      >
        <span>
          {copy.issue(issue.number, issue.imageIndex, result.imageCount)}
        </span>
        <span className="msc-batch-check-status">
          <span>{batchCheckIssueLabel(issue)}</span>
          {isDone && <span className="msc-batch-check-done">{copy.done}</span>}
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    );
  };

  return (
    <section className={`paper-batch-result${embedded ? " is-embedded" : ""}`} aria-live="polite" aria-label={copy.batchLabel}>
      <header className="paper-batch-header"><div>{onRetake && <button type="button" className="msc-btn msc-btn-icon" aria-label={copy.back} onClick={onRetake}><ChevronLeft size={22} /></button>}<div>{!embedded && <h2>{copy.batchTitle}</h2>}<p className="paper-meta">{copy.batchMeta(subjectLabel, result.imageCount)}</p></div></div><ImagePreviewStrip images={problemImages} compact label={copy.photos} /></header>
      <div className="msc-batch-check-result paper-notebook">
      {result.parseFailed ? (
        <p className="msc-batch-check-title">{copy.parseFailed}</p>
      ) : result.allClear ? (
        <p className="msc-batch-check-title">{copy.allClear}</p>
      ) : !result.complete && result.issues.length === 0 && unreadable.length === 0 ? (
        <p className="msc-batch-check-title">{copy.incomplete}</p>
      ) : (
        <>
          {certainIssues.length > 0 && (
            <>
              <p className="msc-batch-check-title">{copy.found(certainIssues.length)}</p><p className="paper-meta">{copy.choose}</p>
              <div className="msc-batch-check-list">{certainIssues.map(renderIssueRow)}</div>
            </>
          )}
          {uncertainIssues.length > 0 && (
            <div className="msc-batch-check-uncertain" role="note">
              <p className="msc-batch-check-uncertain-title">
                {copy.uncertain(uncertainIssues.length)}
              </p>
              <div className="msc-batch-check-list">{uncertainIssues.map(renderIssueRow)}</div>
              <p className="msc-batch-check-remainder">
                {copy.uncertainHint}
              </p>
            </div>
          )}
          {unreadable.length > 0 && (
            /*
              V2 Phase 3（契约 §A.2）：图片看不清不是 ◎ 卡过，也不是 ▪ 断点，
              而是**朱色 unresolved annotation**；措辞沿用契约允许的四类标注词。
              2026-10-16 用户决定删除「这不代表做错了」免责句（契约 §A.2 已修订）。
            */
            <div className="msc-batch-check-unreadable" role="note">
              <p className="msc-batch-check-unreadable-title">
                {copy.unreadable(unreadable.length)}
              </p>
              <ul className="msc-batch-check-unreadable-list">
                {unreadable.map((item) => (
                  <li key={`${item.imageIndex}-${item.number}`}>
                    <span className="msc-unreadable-annotation">
                      {unreadableAnnotationLine(item, result.imageCount)}
                    </span>
                    <span className="msc-unreadable-annotation">
                      {unreadableAnnotation(item.reason)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="msc-batch-check-remainder">
                {copy.checkAgain}
              </p>
            </div>
          )}
          {result.hasRemainder && <p className="msc-batch-check-remainder">{copy.remainder}</p>}
          {!result.complete && !unreadable.length && (
            <p className="msc-batch-check-remainder">{copy.unfinished}</p>
          )}
        </>
      )}
      <div className="paper-batch-actions">{!result.parseFailed && result.complete && (
        <button
          type="button"
          className="msc-btn msc-btn-ghost msc-batch-check-feedback"
          disabled={feedbackGiven}
          onClick={onFeedback}
        >
          {feedbackGiven ? copy.recorded : copy.correctFeedback}
        </button>
      )}
      {onRetake && <button type="button" className="msc-btn msc-btn-secondary" onClick={onRetake}>{copy.retake}</button>}</div>
      </div>
    </section>
  );
}

