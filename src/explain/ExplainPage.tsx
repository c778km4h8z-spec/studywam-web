import Presence, { MotionButton } from "../ui/Presence.tsx";
import { uiCopy } from "../copy/ui.ts";
import { useFollowScroll } from "../ui/useFollowScroll.ts";
import { countStudentMessages } from "../ui/conversationScroll.ts";
import SearchToggle from "../search/SearchToggle.tsx";
import { diagramCopy } from "../copy/diagram.ts";
import { useReplyQuote } from "../replyQuote/useReplyQuote.ts";
import { ReplyQuoteActions, ReplyQuoteBody, ReplyQuoteProvider, ReplyQuotePreview } from "../replyQuote/ReplyQuote.tsx";
import type { QuotedReplyReference } from "../../shared/quotedReply.ts";
import DiagramText from "../ui/DiagramText.tsx";
import { extractDiagram } from "../../shared/diagramSpec.ts";
import ReviewStorageNotice from "../review/ReviewStorageNotice.tsx";
import type { ReviewStorageStatus } from "../review/useReviewCheckpoint.ts";
import ReviewExplainControls, { type ReviewExplainControlProps } from "../review/ReviewExplainControls.tsx";
import { reviewCopy } from "../copy/review.ts";
import { ExplainError } from "./ExplainFeedbackParts.tsx";
import { ProblemEditorBar } from "./ProblemEditorBar.tsx";
import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import { validatedComparisons } from "./comparison.ts";
import ExplainHistoryPanel from "./ExplainHistoryPanel.tsx";
import ExplainCheckPreview from "./ExplainCheckPreview.tsx";
import MemoryNotice from "../memory/MemoryNotice.tsx";
import ThinkingToggle from "../ai/ThinkingToggle.tsx";
import { cloneElement, isValidElement, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check, ChevronDown, MessageSquareText, Send, Square } from "lucide-react";
import TeacherByline from "../teacher/TeacherByline.tsx";
import StatusPhrase from "../ui/StatusPhrase.tsx";
import BounceDots from "../ui/BounceDots.tsx";
import useBounceMotion from "../ui/useBounceMotion.ts";
import { bounceMessageContext } from "../ui/bounceMessageContext.ts";
import { parseExplainFeedback } from "./feedback.ts";
import type { ExplainFeedbackBlocks } from "./feedback.ts";
import WorkingLineTranscript from "../ui/WorkingLineTranscript.tsx";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { IME_COMPOSING_CLASS, isSubmitEnter } from "../ui/imeKeyboard.ts";
import type { PreparedExplainContext } from "./explainContext.ts";
import ExplainAnnotationPanel from "./ExplainAnnotationPanel.tsx";
import type { ExplainAnnotation, ExplainRevisionRecord } from "./annotationModel.ts";
import type { CompressedStudyImage } from "../images/imageCompression.ts";
import type { ExplainMessage } from "./useExplainSession.ts";
import type { VoiceInputButtonComponent } from "../solve/conversationParts.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import ActionMenu from "../ui/ActionMenu.tsx";
import "./contextualExplain.css";
import "./paperExplain.css";
import { displayTerm } from "../i18n/terms.ts";
import { explainStreamCopy } from "../copy/explainStream.ts";

/** MathText 由页面传入；缺失时退回纯文本，不让整页崩掉。 */
function RichText({ text, MathText }: { text: string; MathText?: MathTextComponent }) {
  if (typeof MathText === "function") return <MathText text={text} />;
  return <span>{text}</span>;
}

/** Plain summaries and editable prompts retain prose, never diagram protocol. */
function feedbackProse(text: string): string {
  return extractDiagram(text).filter(fragment => fragment.kind === "text").map(fragment => fragment.text).join("").trim();
}

const CONTEXT_ORIGIN_LABELS: Record<string, string> = {
  "session-end": copy.originSessionEnd,
  review: copy.originReview,
  "wrong-book": notebooksCopy.explainSave.origin,
};

interface ExplainPageProps {
  replyQuoteOwnerId?: string;
  sessionId?: string;
  feedbackMessageId?: string;
  reviewStorage?: ReviewStorageStatus;
  reviewControls?: ReviewExplainControlProps;
  SUBJECTS: Record<string, { label: string }>;
  subject: string;
  sessionActions?: ReactNode;
  usageCheckError?: string;
  usageBlocked?: boolean;
  entitlement: { reason?: unknown };
  handleTabChange: (tab: string) => void;
  explainProblem: string;
  setExplainProblem: (next: string) => void;
  explainBusy?: boolean;
  explainThinkingPhase?: string;
  explainChunkProgress?: { index: number; total: number } | null;
  canUploadImages?: boolean;
  explainImages: CompressedStudyImage[];
  maxImagesThisTurn: number;
  handleExplainImageSelect: (files: File[]) => void | Promise<void>;
  setExplainImages: (
    next: CompressedStudyImage[] | ((previous: CompressedStudyImage[]) => CompressedStudyImage[]),
  ) => void;
  explainImgError?: string;
  explainText: string;
  setExplainText: (next: string) => void;
  handleCheckExplain: () => void | Promise<void>;
  explainError?: string;
  explainErrorRefunded?: boolean;
  explainRetryable?: boolean;
  explainFeedback: unknown;
  explainCheckPreview?: { text: string; incomplete: boolean } | null;
  explainMessages?: ExplainMessage[];
  explainAnnotations?: readonly ExplainAnnotation[];
  explainAnnotationNotice?: string;
  explainRevisionHistory?: readonly ExplainRevisionRecord[];
  onBeginExplainRevision?: () => unknown;
  explainSupplement?: string;
  setExplainSupplement?: (value: string) => void;
  explainSupplementing?: boolean;
  explainProblemChanged?: boolean;
  explainBookEntryId?: string;
  saveExplainToBook?: () => Promise<string | null>;
  onNewExplainQuestion?: () => Promise<unknown>;
  explainSessionCompleted?: boolean;
  onToggleExplainSessionCompleted: () => void;
  explainFollowUpInput: string;
  setExplainFollowUpInput: (next: string) => void;
  handleExplainFollowUp: (text: string, quote?: QuotedReplyReference) => void | Promise<void>;
  onStopExplain: () => void;
  saveExplainMissedPoint?: (missedPoint: string) => Promise<unknown>;
  explainContext?: PreparedExplainContext | null;
  UsageBlockedNotice: React.ComponentType<{
    reason?: unknown;
    upgradeHint?: string;
    onOpenSubscription?: () => void;
  }>;
  VoiceInputButton: VoiceInputButtonComponent;
  MathText: MathTextComponent;
}

export default function ExplainPage({
  replyQuoteOwnerId = "",
  sessionId = "",
  feedbackMessageId = "",
  reviewStorage,
  reviewControls,
  SUBJECTS,
  subject,
  sessionActions = null,
  usageCheckError,
  usageBlocked,
  entitlement,
  handleTabChange,
  explainProblem,
  setExplainProblem,
  explainBusy,
  explainThinkingPhase = "reasoning",
  explainChunkProgress = null,
  canUploadImages,
  explainImages,
  maxImagesThisTurn,
  handleExplainImageSelect,
  setExplainImages,
  explainImgError,
  explainText,
  setExplainText,
  handleCheckExplain,
  explainError,
  explainErrorRefunded,
  explainRetryable,
  explainFeedback,
  explainCheckPreview = null,
  explainMessages = [],
  explainAnnotations = [],
  explainAnnotationNotice = "",
  explainRevisionHistory = [],
  onBeginExplainRevision,
  explainSupplement = "", setExplainSupplement, explainSupplementing = false, explainProblemChanged = false, explainBookEntryId = "", saveExplainToBook, onNewExplainQuestion,
  explainSessionCompleted,
  onToggleExplainSessionCompleted,
  explainFollowUpInput,
  setExplainFollowUpInput,
  handleExplainFollowUp,
  onStopExplain,
  saveExplainMissedPoint,
  explainContext = null,
  UsageBlockedNotice,
  VoiceInputButton,
  MathText,
}: ExplainPageProps) {
  const hasFeedback = Boolean(explainFeedback);
  // Revisions retain older feedback and follow-ups; keep the wait tied to the current check.
  const waitingRequest = useRef({ busy: false, check: explainMessages.length === 0 });
  if (explainBusy && !waitingRequest.current.busy) {
    waitingRequest.current.check = Boolean(explainCheckPreview) || explainMessages.length === 0;
  }
  waitingRequest.current.busy = Boolean(explainBusy);
  const checking = Boolean(explainCheckPreview) || waitingRequest.current.check;
  const replyStarted = explainThinkingPhase === "composing" || explainThinkingPhase === "finalizing";
  const motionContext = bounceMessageContext(explainMessages, replyStarted);
  const previewContext = bounceMessageContext([{ role: "assistant", displayText: explainCheckPreview?.text || "" }], replyStarted);
  const currentContext = checking ? previewContext : motionContext;
  const completedCheck = checking && hasFeedback && !explainCheckPreview && explainThinkingPhase === "finalizing";
  const drawing = currentContext.drawing;
  const waiting = useBounceMotion("explain", explainThinkingPhase, {
    active: Boolean(explainBusy), drawing,
    answerStarted: currentContext.answerStarted || completedCheck,
    cancelled: currentContext.cancelled || Boolean(explainError) || Boolean(explainCheckPreview?.incomplete),
  });
  const waitingStatus = waiting.present && <div className="msc-thinking-status" role="status" aria-live="polite" aria-hidden={waiting.motion === "gather" || undefined}>
    <BounceDots motion={waiting.motion}/>
    {waiting.motion !== "gather" && <StatusPhrase pool="explain" phase={drawing ? "drawing" : explainThinkingPhase} srLabel={copy.checkingSr}/>}
  </div>;
  const feedback: ExplainFeedbackBlocks = useMemo(() => parseExplainFeedback(explainFeedback), [explainFeedback]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const saveSnapshot = JSON.stringify([explainProblem, explainText, explainFeedback, explainRevisionHistory, explainMessages]);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [bookSaving, setBookSaving] = useState(false);
  const [bookError, setBookError] = useState("");
  const [confirmNew, setConfirmNew] = useState(false);
  const [quoteFocusRequest, setQuoteFocusRequest] = useState(0);
  const [imeComposing, setImeComposing] = useState(false);
  const comparisons = validatedComparisons(feedback.comparisons, explainContext?.previousNodes || [], explainAnnotations);
  const studentSourceText = [explainText, ...explainRevisionHistory.filter(item => item.status !== "incomplete" && item.supplement).map(item => item.supplement)].join("\n\n");
  const quoteMessages = useMemo(() => [...(feedbackMessageId && explainFeedback
    ? [{ id: feedbackMessageId, role: "assistant", displayText: JSON.stringify(explainFeedback) }] : []), ...explainMessages],
    [feedbackMessageId, explainFeedback, explainMessages]);
  const reply = useReplyQuote({ ownerId: replyQuoteOwnerId, sessionId, busy: Boolean(explainBusy),
    messages: quoteMessages,
    onPrepare: () => setQuoteFocusRequest(value => value + 1) });
  const redrawDiagram = !explainBusy ? () => void handleExplainFollowUp(diagramCopy.redrawRequest) : undefined;
  const renderFeedback = (text: string) => <ReplyQuoteBody messageId={feedbackMessageId} showMenu={false}><DiagramText text={text} studentText={studentSourceText} onRedraw={redrawDiagram}
    streaming={false} renderText={part => <MathText text={part} />} /></ReplyQuoteBody>;
  const saveBook = async () => {
    if (!saveExplainToBook || bookSaving) return false;
    setBookSaving(true); setBookError("");
    try { const id = await saveExplainToBook(); if (!id) return false; setSavedSnapshot(saveSnapshot); return true; }
    catch (error) { setBookError((error as Error)?.message || copy.saveFailed); return false; }
    finally { setBookSaving(false); }
  };
  const newQuestion = async () => { await onNewExplainQuestion?.(); setConfirmNew(false); setSavedSnapshot(""); };
  const [problemBarOpen, setProblemBarOpen] = useState(() => {
    const desktop = Boolean(typeof window !== "undefined" && window.matchMedia?.("(min-width: 720px)").matches);
    return (!hasFeedback && desktop) || (!String(explainProblem || "").trim() && explainImages.length === 0);
  });
  const [savedMissedIds, setSavedMissedIds] = useState<string[]>([]);
  const [savingMissedId, setSavingMissedId] = useState("");
  const [missedSaveError, setMissedSaveError] = useState("");
  const feedbackScrollRef = useRef<HTMLDivElement | null>(null);
  const followUpInputRef = useRef<HTMLInputElement | null>(null);
  const followUpRowRef = useRef<HTMLDivElement | null>(null);
  const quoteRevealFrameRef = useRef<number | null>(null);
  const currentQuoteRef = useRef(reply.quote);
  currentQuoteRef.current = reply.quote;
  const revealQuotedFollowUpRow = () => {
    const quote = currentQuoteRef.current;
    if (!quote) return;
    if (quoteRevealFrameRef.current !== null) cancelAnimationFrame(quoteRevealFrameRef.current);
    quoteRevealFrameRef.current = requestAnimationFrame(() => {
      quoteRevealFrameRef.current = null;
      const row = followUpRowRef.current;
      const scroll = feedbackScrollRef.current;
      if (currentQuoteRef.current !== quote || !row?.isConnected || !scroll?.isConnected || !scroll.contains(row) || !row.contains(document.activeElement)) return;
      const viewport = window.visualViewport;
      let top = Math.max(0, viewport?.offsetTop ?? 0);
      let bottom = Math.min(window.innerHeight, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
      let ancestor = row.parentElement;
      while (ancestor) {
        if (/^(auto|scroll|hidden|clip)$/.test(window.getComputedStyle(ancestor).overflowY)) {
          const bounds = ancestor.getBoundingClientRect();
          const innerTop = bounds.top + ancestor.clientTop;
          top = Math.max(top, innerTop);
          bottom = Math.min(bottom, innerTop + ancestor.clientHeight);
        }
        ancestor = ancestor.parentElement;
      }
      const bounds = row.getBoundingClientRect();
      if (bottom <= top || bounds.height > bottom - top) return;
      const delta = bounds.bottom > bottom ? Math.ceil(bounds.bottom - bottom)
        : bounds.top < top ? Math.floor(bounds.top - top) : 0;
      if (!delta) return;
      const next = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, scroll.scrollTop + delta));
      if (next === scroll.scrollTop) return;
      const behavior = scroll.style.scrollBehavior;
      scroll.style.scrollBehavior = "auto";
      scroll.scrollTop = next;
      scroll.style.scrollBehavior = behavior;
    });
  };
  useEffect(() => () => {
    if (quoteRevealFrameRef.current !== null) cancelAnimationFrame(quoteRevealFrameRef.current);
  }, []);
  const prepareFollowUp = (text: string) => {
    setExplainFollowUpInput(text);
    followUpInputRef.current?.focus({ preventScroll: true });
  };

  // Quote insertion/removal changes the follow-up height. Focus and measure
  // after React commits that layout, so mobile scrolling reveals the input.
  useEffect(() => {
    if (quoteFocusRequest) {
      prepareFollowUp(explainFollowUpInput);
      revealQuotedFollowUpRow();
    }
  }, [quoteFocusRequest]);

  useEffect(() => {
    const desktop = Boolean(typeof window !== "undefined" && window.matchMedia?.("(min-width: 720px)").matches);
    if (hasFeedback || explainCheckPreview) setProblemBarOpen(false);
    else if (desktop || (!explainProblem.trim() && explainImages.length === 0)) setProblemBarOpen(true);
    if (hasFeedback) {
      setSavedMissedIds([]);
      setMissedSaveError("");
    }
  }, [hasFeedback, Boolean(explainCheckPreview)]);

  const { showJumpToLatest, jumpToLatest, ...feedbackFollowHandlers } = useFollowScroll(feedbackScrollRef, {
    hasMessages: hasFeedback || explainMessages.length > 0,
    studentCount: countStudentMessages(explainMessages),
    contentKey: explainMessages,
  });

  const saveMissedPoint = async (id: string, text: string): Promise<void> => {
    if (!saveExplainMissedPoint || savedMissedIds.includes(id) || savingMissedId) return;
    setSavingMissedId(id);
    setMissedSaveError("");
    try {
      const savedEntryId = await saveExplainMissedPoint(text);
      if (!savedEntryId) return;
      setSavedMissedIds((current) => [...current, id]);
    } catch (error) {
      setMissedSaveError((error as { message?: string })?.message || notebooksCopy.explainSave.failed);
    } finally {
      setSavingMissedId("");
    }
  };

  const sendFollowUp = (): void => {
    const text = String(explainFollowUpInput || "").trim();
    if (!text || explainBusy) return;
    if (!reply.quote) { void handleExplainFollowUp(text); return; }
    const prepared = reply.prepareSend(text);
    if (!prepared) return;
    void handleExplainFollowUp(text, prepared.reference);
    reply.didSend();
  };

  const completeLabel = explainSessionCompleted ? copy.completed : copy.complete;
  const completeMenuAction = (close: () => void) => (
    <button
      type="button"
      className="msc-btn msc-btn-ghost"
      data-session-menu-action="toggle-complete"
      aria-pressed={Boolean(explainSessionCompleted)}
      title={copy.completeHint}
      onClick={() => {
        close();
        onToggleExplainSessionCompleted();
      }}
    >
      {explainSessionCompleted ? <Check size={14} aria-hidden="true" /> : null} {completeLabel}
    </button>
  );
  const showResultMenu = hasFeedback;
  const headerSessionActions = showResultMenu && isValidElement(sessionActions)
    ? cloneElement(sessionActions as React.ReactElement<{ pageActions?: (close: () => void) => ReactNode }>, {
        pageActions: completeMenuAction,
      })
    : showResultMenu
      ? (
        <ActionMenu
          triggerAriaLabel={copy.resultMenu}
          menuAriaLabel={copy.resultMenu}
          items={[{ id: "toggle-complete", label: completeLabel, onSelect: onToggleExplainSessionCompleted }]}
        />
      )
      : sessionActions;
  const verdictFull = feedback.verdict || (feedback.structured ? "" : feedback.sourceText);
  const verdictProse = feedbackProse(verdictFull);
  const verdictDiagrams = extractDiagram(verdictFull).some(fragment => fragment.kind === "diagram");

  const problemBar = (
    <ProblemEditorBar
      open={problemBarOpen}
      onToggle={() => setProblemBarOpen((value) => !value)}
      feedbackMode={hasFeedback}
      problemChanged={explainProblemChanged}
      contextTag={explainContext?.bookEntryId ? <div className="paper-explain-source-tag"><span>{copy.source(explainContext.bookName || "")}</span>{hasFeedback && explainAnnotations.length > 0 && Boolean(explainContext.historyMessages?.length) && <button type="button" className="msc-btn msc-btn-ghost" onClick={() => setHistoryOpen(true)}>{copy.compareAction}</button>}</div> : null}
      explainProblem={explainProblem}
      setExplainProblem={setExplainProblem}
      explainImages={explainImages}
      setExplainImages={setExplainImages}
      maxImagesThisTurn={maxImagesThisTurn}
      handleExplainImageSelect={handleExplainImageSelect}
      explainImgError={explainImgError}
      explainBusy={explainBusy}
      canUploadImages={canUploadImages}
      onOpenSubscription={() => handleTabChange("subscription")}
      onRecheck={handleCheckExplain}
      canRecheck={Boolean((explainProblem.trim() || explainImages.length) && explainText.trim())}
      VoiceInputButton={VoiceInputButton}
      MathText={MathText}
    />
  );

  return (
    <ReplyQuoteProvider value={reply.context}>
    <section className={`msc-session-page msc-explain-page${hasFeedback ? " is-feedback" : " is-drafting"}`}>
      {reviewControls && <ReviewStorageNotice status={reviewStorage} />}
      {reviewControls && <ReviewExplainControls controls={reviewControls} busy={Boolean(explainBusy)} hasFeedback={hasFeedback} />}
      {explainImages.length > maxImagesThisTurn && <p className="msc-error-msg" role="status" aria-live="polite">{reviewCopy.imageOverflow(maxImagesThisTurn)}</p>}
      <header className="msc-session-header">
        <div className="msc-session-identity"><TeacherByline /><p className="msc-label">{copy.pageTitle(displayTerm(SUBJECTS[subject].label))}</p></div>
        {headerSessionActions}
      </header>
      {explainContext?.bookEntryId && <ExplainHistoryPanel context={explainContext} comparisons={comparisons} open={historyOpen} onClose={() => setHistoryOpen(false)} MathText={MathText} />}
      {usageCheckError && <p className="msc-error-msg msc-session-global-error">{usageCheckError}</p>}
      {!hasFeedback && waitingStatus}

      {usageBlocked && !hasFeedback && !explainBusy ? (
        <div className="msc-session-scroll">
          <UsageBlockedNotice
            reason={entitlement.reason}
            upgradeHint={copy.upgradeHint}
            onOpenSubscription={() => handleTabChange("subscription")}
          />
        </div>
      ) : explainCheckPreview && !hasFeedback ? (
        <div className="msc-session-stage msc-explain-feedback-stage">
          {problemBar}
          <ExplainCheckPreview preview={explainCheckPreview} busy={Boolean(explainBusy)} retryable={explainRetryable} error={explainError} chunkProgress={explainChunkProgress}
            onRetry={handleCheckExplain} onStop={onStopExplain} MathText={MathText} />
        </div>
      ) : hasFeedback ? (
        <div className="msc-session-stage msc-explain-feedback-stage">
          {explainAnnotations.length === 0 && problemBar}
          <div className="msc-conversation-viewport">
            <div ref={feedbackScrollRef} className="msc-feedback-scroll" {...feedbackFollowHandlers}>
              <section className="msc-feedback-score" aria-label={copy.scoreLabel}>
                <span className="msc-feedback-score-badge">
                  {feedback.score ? `${feedback.score.earned}/${feedback.score.total}` : "—"}
                </span>
                <div>{renderFeedback(verdictProse || copy.feedbackReady)}</div>
              </section>
              {verdictDiagrams && (
                <div className="msc-feedback-verdict-media">
                  <ReplyQuoteBody messageId={feedbackMessageId} showMenu={false}>
                    <DiagramText text={verdictFull} studentText={studentSourceText} onRedraw={redrawDiagram} streaming={false} renderText={() => null} />
                  </ReplyQuoteBody>
                </div>
              )}
              <ExplainAnnotationPanel
                renderReply={reply.enabled ? renderFeedback : undefined}
                sourceText={explainText}
                annotations={explainAnnotations}
                annotationNotice={explainAnnotationNotice}
                revisions={explainRevisionHistory}
                MathText={MathText}
                takeaway={feedback.takeaway}
                problemNode={explainAnnotations.length > 0 ? problemBar : undefined}
              />
              {feedback.structured && (
                <section className="msc-feedback-card msc-feedback-grid">
                  <div>
                    <h3>{copy.correctTitle(feedback.correct.length)}</h3>
                    {feedback.correct.length ? (
                      <ul className="msc-feedback-list">
                        {feedback.correct.map((item, index) => <li key={`${item}-${index}`}>{renderFeedback(item)}</li>)}
                      </ul>
                    ) : <p className="msc-meta">{copy.noCorrect}</p>}
                  </div>
                  <div className="msc-feedback-missed">
                    <h3>{copy.missedTitle(feedback.missed.length)}</h3>
                    {feedback.missed.length ? (
                      <ul className="msc-feedback-list msc-missed-list">
                        {feedback.missed.map((item, index) => {
                          const id = `missed-${index}-${item}`;
                          const saved = savedMissedIds.includes(id);
                          const saving = savingMissedId === id;
                          return (
                            <li className="msc-missed-item" key={id}>
                              <div><strong>{index + 1}.</strong> {renderFeedback(item)}</div>
                              <div className="msc-missed-item-actions">
                                <button
                                  type="button"
                                  className="msc-btn msc-btn-text msc-btn-sm"
                                  onClick={() => prepareFollowUp(copy.askAbout(feedbackProse(item) || copy.nextFallback))}
                                >
                                  {copy.askThis}
                                </button>
                                {saveExplainMissedPoint && (
                                  <ActionMenu
                                    triggerAriaLabel={copy.missedMore(index + 1)}
                                    menuAriaLabel={copy.missedMore(index + 1)}
                                    items={[{
                                      id: "save",
                                      label: saving ? notebooksCopy.explainSave.saving : saved ? notebooksCopy.explainSave.saved : notebooksCopy.explainSave.action,
                                      disabled: saved || saving,
                                      onSelect: () => { void saveMissedPoint(id, item); },
                                    }]}
                                  />
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    ) : <p className="msc-meta">{copy.noMissed}</p>}
                    {missedSaveError && <p className="msc-error-msg">{missedSaveError}</p>}
                  </div>
                  <div className="msc-feedback-next">
                    <h3>{copy.nextTitle}</h3>
                    <div>{renderFeedback(feedback.next || copy.nextFallback)}</div>
                  </div>
                </section>
              )}
              <div className="paper-explain-actions">
                <ReplyQuoteActions messageId={feedbackMessageId} />
                {onBeginExplainRevision && explainAnnotations.length > 0 && <button type="button" className="msc-btn msc-btn-secondary" disabled={explainBusy || explainSupplementing} onClick={onBeginExplainRevision}>{copy.again}</button>}
                {saveExplainToBook && <button type="button" className="msc-btn msc-btn-secondary paper-explain-save" disabled={explainBusy || bookSaving || savedSnapshot === saveSnapshot} onClick={() => void saveBook()}>{bookSaving ? copy.saving : savedSnapshot === saveSnapshot ? copy.saved : (explainBookEntryId || explainContext?.bookEntryId) ? copy.update : copy.save}</button>}
                {onNewExplainQuestion && <button type="button" className="msc-btn msc-btn-ghost" disabled={explainBusy || bookSaving} onClick={() => { if (savedSnapshot === saveSnapshot) void newQuestion(); else setConfirmNew(true); }}>{copy.newQuestion}</button>}
              </div>
              {bookError && <p className="msc-error-msg" role="status" aria-live="polite">{bookError}</p>}
              {confirmNew && <div className="paper-explain-confirm paper-sheet"><p>{copy.saveQuestion}</p><button className="msc-btn" type="button" disabled={bookSaving} onClick={async () => { if (await saveBook()) await newQuestion(); }}>{copy.saveFirst}</button><button className="msc-btn msc-btn-ghost" type="button" disabled={bookSaving} onClick={() => void newQuestion()}>{copy.discard}</button><button className="msc-btn msc-btn-ghost" type="button" disabled={bookSaving} onClick={() => setConfirmNew(false)}>{copy.cancel}</button></div>}
              {explainSupplementing && <section className="paper-explain-supplement paper-notebook"><label htmlFor="paper-explain-supplement">{copy.supplement}</label><textarea id="paper-explain-supplement" className="msc-textarea" placeholder={copy.supplementInput} value={explainSupplement} onChange={event => setExplainSupplement?.(event.target.value)} disabled={explainBusy} /><button type="button" className="msc-btn msc-btn-secondary" disabled={!explainBusy && !explainSupplement.trim()} onClick={explainBusy ? onStopExplain : handleCheckExplain}>{explainBusy ? copy.stop : copy.sendSupplement}</button></section>}
              {/*
                V2 Phase 2：讲题追问复用同一条 Working Line（节点 + 脊线 + 学生原文），
                不再用气泡。消息顺序与做题同构（学生先讲、AI 再反馈），所以用
                "explain" 模式：配对一致，但 AI 那侧渲染成批改结果而不是提问。
                思考状态仍留在转录外 —— 学生刚发出去、回复还没生成时，
                转录里没有可挂载的那一轮。
              */}
              <WorkingLineTranscript
                sessionId={sessionId}
                messages={explainMessages}
                initialStudentText={studentSourceText}
                onRedrawDiagram={redrawDiagram}
                mode="explain"
                MathText={MathText}
                className="msc-explain-transcript"
                lastTurnAccessory={!explainBusy && explainMessages.at(-1)?.role === "assistant"
                  ? <MemoryNotice messageId={String(explainMessages.at(-1)?.id || "")} />
                  : null}
              />
              {waitingStatus}
              <ExplainError
                error={explainError}
                refunded={explainErrorRefunded}
                retryable={explainRetryable}
                busy={explainBusy}
                onRetry={handleCheckExplain}
              />
            </div>
            <Presence>{showJumpToLatest && (
              <MotionButton
                type="button"
                className="msc-jump-to-latest"
                aria-label={uiCopy.jumpToLatest}
                title={uiCopy.jumpToLatest}
                onClick={jumpToLatest}
              >
                <ChevronDown size={20} aria-hidden="true" />
              </MotionButton>
            )}</Presence>
          </div>
          <div className="msc-chat-composer msc-composer msc-followup-composer">
            <ReplyQuotePreview quote={reply.quote} onRemove={() => { reply.remove(); setQuoteFocusRequest(value => value + 1); }} status={reply.status} />
            <div className="msc-explain-completion-row">
              <ThinkingToggle />
              <SearchToggle />
            </div>
            {usageBlocked && !explainBusy ? <UsageBlockedNotice
              reason={entitlement.reason}
              upgradeHint={copy.upgradeHint}
              onOpenSubscription={() => handleTabChange("subscription")}
            /> : <div ref={followUpRowRef} className="msc-followup-composer-row" onFocus={reply.quote ? revealQuotedFollowUpRow : undefined}>
              <input
                ref={followUpInputRef}
                className={`msc-input msc-composer-input${imeComposing ? ` ${IME_COMPOSING_CLASS}` : ""}`}
                aria-label={copy.followUpLabel}
                value={explainFollowUpInput}
                onChange={(event) => setExplainFollowUpInput(event.target.value)}
                onCompositionStart={() => setImeComposing(true)}
                onCompositionEnd={() => setImeComposing(false)}
                onKeyDown={(event) => {
                  if (isSubmitEnter(event)) {
                    event.preventDefault();
                    sendFollowUp();
                  }
                }}
                placeholder={copy.followUp}
              />
              <VoiceInputButton
                value={explainFollowUpInput}
                onChange={setExplainFollowUpInput}
                label={copy.voice}
                disabled={explainBusy}
              />
              <button
                type="button"
                className="msc-btn msc-btn-primary msc-chat-send"
                onClick={explainBusy ? onStopExplain : sendFollowUp}
                disabled={explainBusy ? false : !String(explainFollowUpInput || "").trim()}
                aria-label={explainBusy ? copy.stop : copy.sendFollowUp}
              >
                {explainBusy ? <Square size={15} /> : <Send size={15} />}
              </button>
            </div>}
          </div>
        </div>
      ) : (
        <div className="msc-session-stage msc-explain-draft-stage">
          <div className="msc-session-scroll">
            <div className="msc-explain-draft-grid">
              {problemBar}
              <section className="msc-explanation-card">
                <header className="msc-explanation-card-head">
                  <h2>{copy.draftTitle}</h2>
                </header>
                <textarea
                  className="msc-textarea msc-explanation-input"
                  aria-label={copy.draftInput}
                  placeholder={subject === "general" ? copy.draftPlaceholderGeneral : copy.draftPlaceholder}
                  value={explainText}
                  onChange={(event) => setExplainText(event.target.value)}
                />
                <footer className="msc-explanation-card-footer">
                  <VoiceInputButton value={explainText} onChange={setExplainText} label={copy.voiceDictate} disabled={explainBusy} />
                  <span>{copy.charCount(Array.from(explainText).length)}</span>
                </footer>
              </section>
            </div>
            <ExplainError
              error={explainError}
              refunded={explainErrorRefunded}
              retryable={explainRetryable}
              busy={explainBusy}
              onRetry={handleCheckExplain}
            />
          </div>
          <div className="msc-session-footer">
            {explainBusy && explainChunkProgress && (
              <p className="msc-meta" role="status" aria-live="polite">
                {explainStreamCopy.chunk(explainChunkProgress.index + 1, explainChunkProgress.total)}
              </p>
            )}
            <div className="msc-composer-tools"><ThinkingToggle /></div>
            <button
              type="button"
              className="msc-btn msc-btn-primary msc-session-primary"
              disabled={
                explainBusy
                  ? false
                  : (!explainProblem.trim() && !explainImages.length) || !explainText.trim()
              }
              onClick={explainBusy ? onStopExplain : handleCheckExplain}
            >
              {explainBusy ? <Square size={14} /> : <MessageSquareText size={14} />}
              {explainBusy ? copy.stop : copy.checkMine}
            </button>
          </div>
        </div>
      )}
    </section>
    </ReplyQuoteProvider>
  );
}
