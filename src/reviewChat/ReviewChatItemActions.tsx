import { useState } from "react";
import type { TranscriptMessage } from "../ui/workingLineModel.ts";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { reviewChatCopy as copy } from "../copy/reviewChat.ts";
import { CARD_GRADES, WRONG_GRADES, gradeLabel } from "./reviewChatModel.ts";
import type { ReviewChatControls } from "./useReviewChat.ts";
import "./reviewChat.css";

/**
 * Under a review item the page put into the conversation (F19 R2): which item it is, "Show answer" on a card, and the rating
 * buttons. The buttons are the page's, never the model's, and only the learner taps them (plan D-3). Only the item on screen has
 * live buttons; a rated item shows its rating, an item left when the round stopped says it comes back next time.
 */
export default function ReviewChatItemActions({ message, controls, aiBusy = false, MathText }: {
  message: TranscriptMessage;
  controls: Pick<ReviewChatControls, "view" | "grade" | "retry" | "isCurrent" | "cardBack" | "stuckPoint">;
  aiBusy?: boolean;
  MathText: MathTextComponent;
}) {
  const [revealed, setRevealed] = useState(false);
  const mark = message.review;
  if (!mark || (mark.kind !== "card" && mark.kind !== "wrong") || !mark.id) return null;
  const kind = mark.kind;
  const id = mark.id;
  const current = Boolean(message.id) && mark.grade === undefined && controls.isCurrent(message.id as string);
  const back = kind === "card" ? controls.cardBack(id) : "";
  const stuck = kind === "wrong" ? controls.stuckPoint(id) : "";
  const busy = controls.view.busy || aiBusy;
  const grades = kind === "card" ? CARD_GRADES : WRONG_GRADES;
  return (
    <div className="msc-review-chat-item" data-review-kind={kind} data-review-current={current ? "" : undefined}>
      <p className="msc-review-chat-label">{kind === "card" ? copy.cardLabel(mark.position, mark.total) : copy.wrongLabel(mark.position, mark.total)}</p>
      {stuck && <p className="msc-review-chat-stuck"><MathText text={copy.stuck(stuck)} /></p>}
      {kind === "card" && back && (
        <div className="msc-review-chat-answer">
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" aria-expanded={revealed} onClick={() => setRevealed(value => !value)}>
            {revealed ? copy.hideAnswer : copy.showAnswer}
          </button>
          {revealed && <div className="msc-review-chat-back"><p className="msc-review-chat-label">{copy.answer}</p><MathText text={back} /></div>}
        </div>
      )}
      {mark.grade !== undefined ? (
        <p className="msc-review-chat-graded" role="status">{copy.graded(gradeLabel(kind, mark.grade))}</p>
      ) : current ? (
        <div className="msc-review-chat-rate" role="group" aria-label={kind === "card" ? copy.rateCard : copy.rateWrong}>
          <p className="msc-review-chat-hint">{kind === "card" ? copy.cardHint : copy.wrongHint}</p>
          <p className="msc-review-chat-question">{kind === "card" ? copy.rateCard : copy.rateWrong}</p>
          <div className="msc-review-chat-buttons">
            {grades.map(grade => (
              <button key={grade} type="button" data-review-grade={grade}
                className={`msc-btn msc-btn-sm ${grade === 5 ? "msc-btn-blue" : grade === 0 ? "msc-btn-ghost" : "msc-btn-secondary"}`}
                disabled={busy} onClick={() => { void controls.grade(message.id as string, grade); }}>
                {gradeLabel(kind, grade)}
              </button>
            ))}
          </div>
          {controls.view.busy && <p className="msc-review-chat-hint" role="status">{copy.saving}</p>}
          {controls.view.error && (
            <p className="msc-review-chat-error" role="alert">
              <span className="msc-error-msg">{controls.view.error}</span>
              <button type="button" className="msc-btn msc-btn-text msc-btn-sm" disabled={busy} onClick={() => { void controls.retry(); }}>{copy.retry}</button>
            </p>
          )}
        </div>
      ) : (
        <p className="msc-review-chat-hint">{copy.notGraded}</p>
      )}
    </div>
  );
}
