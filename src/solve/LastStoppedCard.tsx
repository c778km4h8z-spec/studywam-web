import type { LastStoppedCandidate } from "./lastStopped.ts";
import { aiStuckPointFromConversation } from "../study/stuckPoint.ts";
import { sessionReview, activeDurationLabel } from "./sessionReview.ts";
import { paperSolveCopy as copy } from "../copy/paperSolve.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import "./lastStopped.css";

type Props = { candidate: LastStoppedCandidate | null; busy?: boolean; onAction: (candidate: LastStoppedCandidate) => void; };
export default function LastStoppedCard({ candidate, busy = false, onAction }: Props) {
  if (!candidate) return null;
  const canResume = candidate.certainty === "resume";
  const session = candidate.session;
  const stuck = aiStuckPointFromConversation(session.messages);
  const duration = activeDurationLabel(session.activeDurationMs);
  return <section className="msc-last-stopped-card paper-sheet" aria-label={copy.stopped}>
    <PencilFrame />
    <div className="msc-last-stopped-copy">
      <h3 className="msc-last-stopped-title">{candidate.title}</h3>
      <p className={stuck ? "paper-stopped-detail" : "paper-meta"}>{copy.stoppedAt(stuck?.text || (canResume ? copy.waiting : copy.pendingReview))}</p>
      {duration && <p className="paper-meta">{copy.sessionMeta(sessionReview(session.messages).answeredTurns, duration)}</p>}
    </div>
    <button type="button" className="paper-text-button" disabled={busy} onClick={() => onAction(candidate)}>
      {busy ? copy.opening : canResume ? copy.resume : copy.view}
    </button>
  </section>;
}
