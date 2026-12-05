import { reviewCopy as copy } from "../copy/review.ts";
import "./reviewQueue.css";

export type ReviewSessionControls = {
  index: number;
  total: number;
  onPause: () => void;
  onSkip: () => void;
};

export default function ReviewSessionBar({ session, busy = false, savedNote = "" }: { session: ReviewSessionControls; busy?: boolean; savedNote?: string }) {
  const note = savedNote.trim();
  return <nav className="msc-review-session-bar" aria-label={copy.round}>
    <div className="msc-review-session-lead">
      <strong>{copy.position(session.index + 1, session.total)}</strong>
      {note ? <span className="msc-review-session-note">{note}</span> : null}
    </div>
    <div>
      <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={busy} onClick={session.onPause}>{copy.barExit}</button>
      <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={busy} onClick={session.onSkip}>{copy.barSkip}</button>
    </div>
  </nav>;
}
