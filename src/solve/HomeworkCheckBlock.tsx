import { homeworkIssueId, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";
import { homeworkCheckCopy as copy } from "../copy/homeworkCheck.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import BounceDots from "../ui/BounceDots.tsx";
import StatusPhrase from "../ui/StatusPhrase.tsx";
import BatchCheckResultPanel from "./BatchCheckResultPanel.tsx";
import type { BatchCheckIssue, BatchCheckResult } from "./batchCheck.ts";
import type { HomeworkIssuePick } from "../teacherTools/homeworkOnMessage.ts";

/**
 * The teacher's homework check under the reply it belongs to (F20 H5b), drawn from the saved message so it is still there after a
 * reload or from history:
 *  - running: one status line (only while the answer is on its way);
 *  - pending: the find-mistakes waiting state; the page keeps asking the job until it ends. When it cannot follow the job for now
 *    (`stalled`: timed out, needs reconciling, or the status request failed) the animation stops and a line with "check again" stands in;
 *  - done: the list (BatchCheckResultPanel). A tapped question goes on in this same conversation; the ones gone through are marked;
 *  - failed: the one existing failure line.
 * A half list is never drawn: a message only ever holds a whole list (shared/storedHomeworkCheck.ts) or none.
 */
export default function HomeworkCheckBlock({ message, onSelectIssue, onFeedback, stalled = false, onRetry }: {
  message: { id?: string; role?: string; homeworkCheck?: StoredHomeworkCheck | { status: "running" } };
  onSelectIssue?: (pick: HomeworkIssuePick) => void;
  onFeedback?: (messageId: string) => void;
  /** The page cannot follow this pending check for now (this visit only; nothing is saved for it). */
  stalled?: boolean;
  onRetry?: () => void;
}) {
  const check = message.role === "assistant" ? message.homeworkCheck : undefined;
  const messageId = message.id;
  if (!check || !messageId) return null;
  if (check.status === "pending" && stalled) {
    return (
      <div className="msc-batch-check-result msc-batch-check-stalled" data-homework-check="stalled" role="status" aria-live="polite">
        <p className="msc-meta">{copy.stalled}</p>
        {onRetry && <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onRetry}>{copy.retry}</button>}
      </div>
    );
  }
  if (check.status === "running" || check.status === "pending") {
    return (
      <div className="msc-batch-check-result msc-batch-check-pending" data-homework-check={check.status} role="status" aria-live="polite">
        <BounceDots size="md" motion="think" />
        <p className="msc-batch-check-title">
          {check.status === "running" ? copy.running : <StatusPhrase pool="batchCheck" phase="checking" srLabel={copy.running} />}
        </p>
      </div>
    );
  }
  if (check.status === "failed") {
    return (
      <p className="msc-meta msc-batch-check-failed" data-homework-check="failed" role="status">{solveSessionCopy.checkNotFinished}</p>
    );
  }
  return (
    <div className="msc-homework-check" data-homework-check="done">
      <BatchCheckResultPanel
        result={check.result as unknown as BatchCheckResult}
        feedbackGiven={check.feedbackGiven === true}
        onFeedback={() => onFeedback?.(messageId)}
        onSelectIssue={(issue: BatchCheckIssue) => onSelectIssue?.({ messageId, issueId: homeworkIssueId(issue) })}
        batchDoneIssueIds={check.seen ?? []}
        embedded
      />
    </div>
  );
}
