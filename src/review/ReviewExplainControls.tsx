import { useRef, useState } from "react";
import ReviewSessionBar from "./ReviewSessionBar.tsx";
import { RedoVerdict } from "../solve/RedoVerdict.tsx";
import { reviewCopy } from "../copy/review.ts";
import type useReviewExplainBridge from "./useReviewExplainBridge.ts";

export type ReviewExplainControlProps = NonNullable<ReturnType<typeof useReviewExplainBridge>["controls"]>;
export default function ReviewExplainControls({ controls, busy, hasFeedback }: { controls: ReviewExplainControlProps; busy: boolean; hasFeedback: boolean }) {
  const [showScore, setShowScore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const score = async (quality: number) => {
    if (pending.current || busy) return;
    pending.current = true; setSaving(true); setError("");
    try { const result = await controls.onScore(quality); if (!result.ok) setError(result.error || reviewCopy.saveFailed); }
    catch { setError(reviewCopy.saveFailed); }
    finally { pending.current = false; setSaving(false); }
  };
  return <div className="msc-review-explain-controls">
    <ReviewSessionBar session={controls.session} busy={busy || saving} />
    <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm msc-review-return-question" disabled={busy || saving} onClick={() => { void controls.onReturn().catch(() => setError(reviewCopy.openFailed)); }}>{reviewCopy.returnQuestion}</button>
    {hasFeedback && <button type="button" className="msc-btn msc-btn-primary msc-review-explain-score" disabled={busy || saving} aria-expanded={showScore} onClick={() => setShowScore(value => !value)}>{reviewCopy.recordContinue}</button>}
    {hasFeedback && <RedoVerdict title={reviewCopy.ratingTitle} hint={reviewCopy.ratingHint} visible={showScore} onChoose={quality => void score(quality)} busy={busy || saving} error={error} />}
    {!hasFeedback && error && <p role="alert">{error}</p>}
  </div>;
}
