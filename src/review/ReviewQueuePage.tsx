import MotionSwap from "../ui/MotionSwap.tsx";
import ReviewStorageNotice from "./ReviewStorageNotice.tsx";
import type { ReviewStorageStatus } from "./useReviewCheckpoint.ts";
import { paperUiCopy } from "../copy/paperUi.ts";
import { paperLibraryCopy as copy } from "../copy/paperLibrary.ts";
import ReviewItemList, { displayItemTitle } from "./ReviewItemList.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, LockKeyhole, Pause, Play, RotateCcw, SkipForward, Trash2 } from "lucide-react";
import MathText from "../ui/MathText.tsx";
import {
  formatReviewDay,
  reviewItemKey,
  type ReviewItemView,
  type ReviewQueueSnapshot,
} from "./reviewQueue.ts";
import type { ReviewControllerSnapshot, ReviewScoreResult } from "./reviewController.ts";
import "./reviewQueue.css";
import { notebooksCopy } from "../copy/notebooks.ts";
import { reviewCopy } from "../copy/review.ts";
import ReviewRecallCard from "./ReviewRecallCard.tsx";
import ReviewCardSourceDialog from "./ReviewCardSourceDialog.tsx";
import { reviewCardExperienceEnabled } from "./reviewCardFeature.ts";
import type { ReviewCardSourceResult } from "./reviewCardSource.ts";
import { selectReviewCardReason, type ReviewCardReason } from "../../shared/reviewCard.ts";
import { displayTerm } from "../i18n/terms.ts";

type Controller = {
  snapshot: ReviewControllerSnapshot;
  start: (item?: ReviewItemView) => unknown;
  finish?: () => unknown;
  reset?: () => unknown;
  pause: () => unknown;
  resume: () => unknown;
  skipCurrent: () => ReviewScoreResult;
  markCurrentScored: (item: Pick<ReviewItemView, "kind" | "id">) => ReviewScoreResult;
  remove: (item: Pick<ReviewItemView, "kind" | "id">) => ReviewScoreResult;
  removeCurrent: () => ReviewScoreResult;
  scoreCurrent: (quality: number) => Promise<ReviewScoreResult>;
};

type Props = {
  reviewStorage?: ReviewStorageStatus;
  model: ReviewQueueSnapshot;
  controller: Controller;
  cardsById?: Readonly<Record<string, unknown>>;
  reviewCardContexts?: Readonly<Record<string, { source: ReviewCardSourceResult; reason: ReviewCardReason }>>;
  reviewOwnerId?: string;
  onStartWrongReview: (item: ReviewItemView) => void | Promise<unknown>;
  onDeleteItem: (item: ReviewItemView) => Promise<boolean> | boolean;
  onOpenWrongBook: () => void;
  onOpenCards: () => void;
  onOpenSubscription: () => void;
  onOpenExplain?: (item: ReviewItemView) => void;
  onOpenReport?: () => void;
  refreshNote?: string;
};

export default function ReviewQueuePage({
  reviewStorage,
  model,
  controller,
  cardsById = {},
  reviewCardContexts = {},
  reviewOwnerId = "",
  onStartWrongReview,
  onDeleteItem,
  onOpenWrongBook,
  onOpenCards: _onOpenCards,
  onOpenSubscription,
  onOpenExplain,
  onOpenReport,
  refreshNote = reviewCopy.refreshNote,
}: Props) {
  const state = controller.snapshot;
  const openingRef = useRef("");
  const [openError, setOpenError] = useState("");
  const startWrongRef = useRef(onStartWrongReview);
  startWrongRef.current = onStartWrongReview;
  const openWrong = (item: ReviewItemView) => {
    setOpenError("");
    void Promise.resolve().then(() => startWrongRef.current(item)).catch(() => setOpenError(reviewCopy.openFailed));
  };
  useEffect(() => {
    const item = state.currentItem;
    if (reviewStorage?.loading || state.phase !== "active" || item?.kind !== "wrong" || item.locked) { openingRef.current = ""; return; }
    const key = reviewItemKey(item);
    if (openingRef.current === key) return;
    openingRef.current = key;
    openWrong(item);
  }, [reviewStorage?.loading, state.phase, state.currentItem?.id, state.currentItem?.kind, state.currentItem?.locked]);
  const [revealedKey, setRevealedKey] = useState("");
  const [deletingKey, setDeletingKey] = useState("");
  const [actionError, setActionError] = useState("");
  const [sourceOpen, setSourceOpen] = useState<{ key: string; owner: string } | null>(null);
  useEffect(() => {
    // 每张卡片都从回忆开始，不能因为上一项是卡片而自动把答案翻出来。
    setRevealedKey("");
    setActionError("");
  }, [state.currentItem?.kind, state.currentItem?.id]);

  const handleDelete = async (item: ReviewItemView) => {
    const key = reviewItemKey(item);
    if (deletingKey) return;
    setDeletingKey(key);
    setActionError("");
    try {
      const deleted = await onDeleteItem(item);
      if (deleted === true) controller.remove(item);
      else if (deleted === false) setActionError(reviewCopy.deleteFailed);
    } catch {
      setActionError(reviewCopy.deleteFailed);
    } finally {
      setDeletingKey("");
    }
  };

  const handleScore = async (quality: number) => {
    setActionError("");
    const result = await controller.scoreCurrent(quality);
    if (!result.ok && !result.busy) setActionError(result.error || reviewCopy.scoreFailed);
  };

  const current = state.currentItem;
  const enhancedCard = reviewCardExperienceEnabled && current?.kind === "card" && !current.locked;
  const card = current?.kind === "card" ? cardsById[current.id] as { front?: unknown; back?: unknown; subject?: string; chapter?: string } | undefined : undefined;
  const cardContext = current?.kind === "card" ? reviewCardContexts[current.id] : undefined;
  const currentCardBack = current?.kind === "card" && revealedKey === reviewItemKey(current)
    ? String((cardsById[current.id] as any)?.back || "")
    : "";
  const hasDue = model.dueItems.length > 0;
  const allDueLocked = hasDue && model.executableDueItems.length === 0;
  const noDueButFuture = !hasDue && model.upcomingItems.length > 0;
  const noDueWithRecords = !hasDue && model.hasRecords;
  const isPlaying = state.phase === "active" || state.phase === "paused" || state.phase === "complete";

  return (
    <section className="msc-review-page">
      <ReviewStorageNotice status={reviewStorage} />
      <header className="msc-review-heading">
        <div>
          <h2>{copy.reviewTitle}</h2>
          {/* 还没有任何复习内容时不写排序说明，免得和下面的空状态互相矛盾 */}
          {model.hasRecords && <p>{copy.reviewLead}</p>}
        </div>
        <div className="msc-review-heading-actions">
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onOpenWrongBook}>
            <ArrowLeft size={14} aria-hidden="true" /> {notebooksCopy.review.openShelf}
          </button>
          {onOpenReport && (
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={onOpenReport}>
              {reviewCopy.openReport}
            </button>
          )}
        </div>
      </header>

      {actionError && <p className="msc-error-msg" role="status" aria-live="polite">{actionError}</p>}

      {!isPlaying && !reviewStorage?.loading && (
        <>
          {!model.hasRecords ? (
            <section className="msc-review-empty" aria-label={reviewCopy.emptyLabel}>
              <h2>{reviewCopy.emptyTitle}</h2>
              <div className="msc-review-empty-actions">
                <button type="button" className="msc-btn msc-btn-primary" onClick={onOpenWrongBook}>{notebooksCopy.review.emptyAction}</button>
              </div>
            </section>
          ) : allDueLocked ? (
            <section className="msc-review-empty" aria-label={reviewCopy.lockedLabel}>
              <h2>{reviewCopy.lockedTitle}</h2>
              <p>{paperUiCopy.reviewLocked}</p>
              <p className="msc-review-locked-notice">{reviewCopy.lockedNotice(model.dueItems.length)}</p>
              <div className="msc-review-empty-actions">
                <button type="button" className="msc-btn msc-btn-primary" onClick={onOpenSubscription}>{reviewCopy.seePlans}</button>
              </div>
            </section>
          ) : noDueButFuture || noDueWithRecords ? (
            <section className="msc-review-empty" aria-label={reviewCopy.noneTodayLabel}>
              <h2>{reviewCopy.noneTodayTitle}</h2>
              <p>
                {model.nextDueAt
                  ? reviewCopy.nextDue(formatReviewDay(model.nextDueAt))
                  : reviewCopy.roundDone}
              </p>
            </section>
          ) : null}

          {model.items.length > 0 && <div className="paper-review-progress paper-sheet"><PencilFrame /><span>{copy.progress(model.masteredItems.length, model.items.length)}</span><div className="paper-progress paper-progress--mastered" role="progressbar" aria-label={copy.mastered} aria-valuenow={model.masteredItems.length} aria-valuemin={0} aria-valuemax={model.items.length}><div className="paper-progress-fill" style={{ width: `${model.masteredItems.length / model.items.length * 100}%` }} /></div></div>}
          {model.executableDueItems.length > 0 && (
            <div className="msc-review-start">
              <p><strong>{reviewCopy.dueToday(model.executableDueItems.length)}</strong></p>
              <button type="button" className="msc-btn msc-btn-primary" onClick={() => controller.start()}>
                <Play size={15} aria-hidden="true" /> {reviewCopy.startToday(model.executableDueItems.length)}
              </button>
            </div>
          )}
          {model.hasRecords && <div className="paper-review-lists paper-notebook"><ReviewItemList title={copy.due} items={model.dueItems} onStart={(item) => { controller.start(item); }} onDelete={handleDelete} onOpenExplain={onOpenExplain} deletingKey={deletingKey} />
          <ReviewItemList title={copy.upcoming} items={model.upcomingItems} future onDelete={handleDelete} onOpenExplain={onOpenExplain} deletingKey={deletingKey} />
          <ReviewItemList title={copy.mastered} items={model.masteredItems} future collapsible onDelete={handleDelete} onOpenExplain={onOpenExplain} deletingKey={deletingKey} />
          <p className="paper-review-quiet paper-meta">{copy.quiet}</p></div>}
        </>
      )}

      <MotionSwap>{state.phase === "active" && current ? (
        <section key={reviewItemKey(current)} className="msc-review-player" aria-label={reviewCopy.playerLabel}>
          <div className="msc-review-player-head">
            <span className="msc-review-progress">{reviewCopy.position(state.currentIndex + 1, state.queue.length)}</span>
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => controller.pause()}>
              <Pause size={14} aria-hidden="true" /> {reviewCopy.pause}
            </button>
          </div>
          {enhancedCard ? <ReviewRecallCard
            key={`${reviewOwnerId}:${reviewItemKey(current)}`}
            card={card || { front: current.title }}
            reason={cardContext?.reason || selectReviewCardReason({ dueAt: current.dueAt, today: model.today, reviewCount: current.reviewCount })}
            contextText={[current.notebookName, displayTerm(card?.subject || ""), displayTerm(card?.chapter || "")].filter(Boolean).join(" · ")}
            pending={Boolean(state.pendingKey)}
            onScore={quality => controller.scoreCurrent(quality)}
            hasSource={cardContext?.source.status !== "unlinked" && Boolean(cardContext)}
            onOpenSource={() => setSourceOpen({ key: reviewItemKey(current), owner: reviewOwnerId })}
          /> : <>
          <p className="msc-review-card-kind">{current.kind === "wrong" ? reviewCopy.kindWrong : reviewCopy.kindCard}</p>
          {current.kind === "card"
            ? <div className="msc-review-card-front"><MathText text={String((cardsById[current.id] as { front?: string })?.front || current.title)} /></div>
            : <h2 className="msc-review-current-title">{displayItemTitle(current)}</h2>}
          <p className="msc-review-current-subtitle">{current.notebookName} · {current.subtitle}</p>
          {current.locked ? (
            <div className="msc-review-wrong-note"><LockKeyhole size={14} aria-hidden="true" /> {reviewCopy.lockedItem}</div>
          ) : current.kind === "wrong" ? (
            <div className="msc-review-wrong-note">{openError || reviewCopy.opening}</div>
          ) : currentCardBack ? (
            <div className="msc-review-card-back"><strong>{reviewCopy.answer}</strong><br /><MathText text={currentCardBack} /></div>
          ) : (
            <div className="msc-review-score-actions">
              <button type="button" className="msc-btn msc-btn-primary" onClick={() => setRevealedKey(reviewItemKey(current))}>{reviewCopy.reveal}</button>
            </div>
          )}
          {current.kind === "wrong" && !current.locked && (
            <div className="msc-review-current-actions">
              <button type="button" className="msc-btn msc-btn-primary" onClick={() => openWrong(current)}>
                <Play size={15} aria-hidden="true" /> {reviewCopy.retryOpen}
              </button>
              {onOpenExplain && (
                <button type="button" className="msc-btn msc-btn-ghost" onClick={() => onOpenExplain(current)}>
                  {reviewCopy.explainCheck}
                </button>
              )}
            </div>
          )}
          {current.kind === "card" && currentCardBack && !current.locked && (
            <div className="msc-review-score-actions">
              {onOpenExplain && (
                <button type="button" className="msc-btn msc-btn-ghost" onClick={() => onOpenExplain(current)}>
                  {reviewCopy.explainCheck}
                </button>
              )}
              <button type="button" className="msc-btn msc-btn-blue" disabled={Boolean(state.pendingKey)} onClick={() => void handleScore(5)}>
                <Check size={14} aria-hidden="true" /> {reviewCopy.gradeEasy}
              </button>
              <button type="button" className="msc-btn msc-btn-ghost" disabled={Boolean(state.pendingKey)} onClick={() => void handleScore(3)}>{reviewCopy.gradeHard}</button>
              <button type="button" className="msc-btn msc-btn-red" disabled={Boolean(state.pendingKey)} onClick={() => void handleScore(0)}>{reviewCopy.gradeAgain}</button>
            </div>
          )}
          </>}
          <div className="msc-review-player-actions">
            <div>
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={Boolean(state.pendingKey)} onClick={() => controller.skipCurrent()}>
                <SkipForward size={14} aria-hidden="true" /> {reviewCopy.skip}
              </button>
              <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={Boolean(state.pendingKey)} onClick={() => void handleDelete(current)}>
                <Trash2 size={13} aria-hidden="true" /> {reviewCopy.delete}
              </button>
            </div>
            {state.pendingKey && <span className="msc-meta" role="status">{reviewCopy.saving}</span>}
          </div>
        </section>
      ) : null}</MotionSwap>

      {enhancedCard && sourceOpen?.owner === reviewOwnerId && sourceOpen?.key === reviewItemKey(current) && <ReviewCardSourceDialog
        key={`${reviewOwnerId}:${sourceOpen.key}`}
        ownerId={reviewOwnerId}
        source={cardContext?.source || { status: "unlinked" }}
        onClose={() => setSourceOpen(null)}
      />}

      {state.phase === "paused" && (
        <section className="msc-review-paused" aria-label={reviewCopy.pausedLabel}>
          <h2>{reviewCopy.pausedTitle}</h2>
          <p>{reviewCopy.pausedNote}</p>
          <div className="msc-review-empty-actions">
            <button type="button" disabled={reviewStorage?.loading} className="msc-btn msc-btn-primary" onClick={() => controller.resume()}><Play size={15} aria-hidden="true" /> {reviewCopy.resume}</button>
            {controller.finish && <button type="button" className="msc-btn msc-btn-ghost" onClick={() => controller.finish?.()}>{reviewCopy.finishRound}</button>}
          </div>
        </section>
      )}

      {state.phase === "complete" && (
        <section className="msc-review-complete" aria-label={reviewCopy.completeLabel}>
          <h2>{reviewCopy.roundEnded}</h2>
          <p>{reviewCopy.outcome(state.completedCount, state.skippedCount, Math.max(0, state.queue.length - state.currentIndex))}</p>
          {!state.completedCount && <p>{reviewCopy.noScores}</p>}
          <div className="msc-review-empty-actions">
            <button type="button" className="msc-btn msc-btn-primary" onClick={() => controller.start()}><RotateCcw size={15} aria-hidden="true" /> {reviewCopy.reviewRest}</button>
            {controller.reset && <button type="button" className="msc-btn msc-btn-ghost" onClick={() => controller.reset?.()}>{reviewCopy.overview}</button>}
            <button type="button" className="msc-btn msc-btn-ghost" onClick={onOpenWrongBook}>{notebooksCopy.review.openShelf}</button>
          </div>
        </section>
      )}

      {isPlaying && state.phase !== "active" && state.phase !== "paused" && state.phase !== "complete" && (
        <p className="msc-review-refresh-note">{refreshNote}</p>
      )}
    </section>
  );
}
