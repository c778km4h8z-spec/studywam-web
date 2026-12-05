import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import { reviewCardFields, reviewCardQuality, reviewCardSwipe, transitionReviewCard, type ReviewCardChoice, type ReviewCardPhase, type ReviewCardReason } from "../../shared/reviewCard.ts";
import { reviewCardReasonText } from "../../shared/copy/reviewCard.ts";
import { getLocale } from "../i18n/locale.ts";
import { reviewCardsCopy as copy } from "../copy/reviewCards.ts";
import { reviewCopy } from "../copy/review.ts";
import MathText from "../ui/MathText.tsx";
import { useReducedMotion } from "../ui/usePresence.ts";
import type { ReviewScoreResult } from "./reviewController.ts";
import "./reviewRecallCard.css";

export type ReviewRecallCardProps = {
  card: { front?: unknown; back?: unknown };
  reason: ReviewCardReason;
  contextText: string;
  pending: boolean;
  onScore: (quality: number) => Promise<ReviewScoreResult>;
  onOpenSource: () => void;
  hasSource: boolean;
};

/** Key by card identity at the caller. All results still use the existing controller. */
export default function ReviewRecallCard({ card, reason, contextText, pending, onScore, onOpenSource, hasSource }: ReviewRecallCardProps) {
  const [phase, setPhase] = useState<ReviewCardPhase>("recalling");
  const [error, setError] = useState("");
  const saving = useRef(false);
  const reduced = useReducedMotion();
  const surface = useRef<HTMLDivElement>(null);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number; at: number } | null>(null);
  const fields = reviewCardFields(card, phase);
  const choose = async (choice: ReviewCardChoice) => {
    if (!fields.canScore || pending || saving.current) return;
    saving.current = true;
    setError("");
    try {
      const result = await onScore(reviewCardQuality(choice));
      if (result.ok) setPhase(current => transitionReviewCard(current, { type: "saved", choice }));
      else if (!result.busy) setError(result.error || reviewCopy.scoreFailed);
    } catch { setError(reviewCopy.scoreFailed); }
    finally { saving.current = false; }
  };
  useEffect(() => { if (phase === "revealed") firstChoice.current?.focus({ preventScroll: true }); }, [phase]);
  const clearGesture = () => {
    gesture.current = null;
    if (surface.current) {
      surface.current.classList.remove("is-dragging");
      surface.current.style.transform = "";
    }
  };
  useEffect(() => { if (pending || reduced) clearGesture(); }, [pending, reduced]);
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!fields.canScore || pending || saving.current || !event.isPrimary || event.pointerType === "mouse") return;
    if ((event.target as HTMLElement).closest("button,a,input,textarea,select") || window.getSelection()?.toString()) return;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const started = gesture.current;
    if (!started || started.id !== event.pointerId) return;
    const dx = event.clientX - started.x, dy = event.clientY - started.y;
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) { clearGesture(); return; }
    if (reduced) return;
    if (surface.current && Math.abs(dx) > Math.abs(dy) * 1.8) {
      surface.current.classList.add("is-dragging");
      surface.current.style.transform = `translateX(${Math.max(-24, Math.min(24, dx / 4))}px)`;
    }
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    const started = gesture.current;
    clearGesture();
    if (!started || started.id !== event.pointerId) return;
    const choice = reviewCardSwipe(event.clientX - started.x, event.clientY - started.y, performance.now() - started.at);
    if (choice) void choose(choice);
  };
  return <div className="msc-review-recall-card">
    <div className="msc-review-reason">
      <span>{copy.why}</span>
      <p><MathText text={reviewCardReasonText(reason, getLocale(), phase)} /></p>
    </div>
    <div ref={surface} className={`msc-review-recall-surface${phase !== "recalling" ? " is-revealed" : ""}`} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={clearGesture} onLostPointerCapture={clearGesture}>
      <p className="msc-review-recall-label">{copy.recall}</p>
      <div className="msc-review-card-front"><MathText text={fields.front} /></div>
      {fields.canReveal ? <>
        <p className="msc-review-recall-hint">{copy.recallHint}</p>
        <button type="button" className="msc-btn msc-btn-primary msc-review-card-reveal" onClick={() => setPhase(current => transitionReviewCard(current, { type: "reveal" }))} disabled={pending}>
          <RotateCcw size={16} aria-hidden="true" /> {copy.reveal}
        </button>
      </> : <div className="msc-review-card-back"><p className="msc-review-recall-label">{copy.answer}</p><MathText text={fields.back} /></div>}
    </div>
    {fields.canScore && <div className="msc-review-recall-choice">
      <p>{copy.choose}</p>
      <div className="msc-review-binary-actions">
        <button ref={firstChoice} type="button" data-review-choice="again" className="msc-btn msc-btn-ghost" disabled={pending} onClick={() => void choose("again")}><ArrowLeft size={16} aria-hidden="true" /> {copy.again}</button>
        <button type="button" data-review-choice="know" className="msc-btn msc-btn-blue" disabled={pending} onClick={() => void choose("know")}>{copy.know} <ArrowRight size={16} aria-hidden="true" /></button>
      </div>
      <p className="msc-review-recall-hint">{copy.choiceHint}</p>
      <p className="msc-review-swipe-hint">{copy.swipeHint}</p>
    </div>}
    {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
    <div className="msc-review-recall-source">
      <p>{contextText}</p>
      <button type="button" className="msc-btn msc-btn-text msc-review-card-source" disabled={pending} onClick={onOpenSource}>{hasSource ? copy.source : copy.sourceUnavailable}</button>
    </div>
  </div>;
}
