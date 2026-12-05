import { useEffect, useRef, useState } from 'react';
import type { Locale } from '../../shared/i18n.ts';
import type { NodeWidgetData, ReviewGrant, ReviewSavedData, ReviewWidgetData } from '../../shared/mcpWidgets.ts';
import { reviewCardFields, transitionReviewCard, type ReviewCardPhase, type ReviewCardChoice as ReviewChoice, type ReviewCardReason } from '../../shared/reviewCard.ts';
import { mcpWidgetsCopy } from '../copy/mcpWidgets.ts';
import { intlLocale } from '../i18n/locale.ts';
import { useReducedMotion } from '../ui/usePresence.ts';
import type { WidgetBridge, WidgetHostContext } from './bridge.ts';
import { readReviewGrant, readReviewSaved, readWidgetData, recoverableReviewGrantFailure, type ReviewAttempt } from './payload.ts';
import MathText from './MathText.tsx';
import './widget.css';
import { RootShellMarker } from "../app/rootFlags.ts";

type ToolBridge = Pick<WidgetBridge, 'callTool'>;
export type McpWidgetProps = {
  result?: unknown;
  bridge?: ToolBridge | null;
  canCallTools?: boolean;
  hostContext?: WidgetHostContext;
  status?: 'connecting' | 'ready' | 'unavailable';
};

function viewLocale(hostLocale: string | undefined, dataLocale: Locale | undefined): Locale {
  if (hostLocale) return hostLocale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  return dataLocale ?? 'en';
}
function identity(data: ReviewWidgetData): string { return `${data.card.id}:${data.card.updatedAt}`; }
function reasonText(reason: ReviewCardReason, copy: ReturnType<typeof mcpWidgetsCopy>): string {
  switch (reason.kind) {
    case 'stuck': return copy.reasonStuck(reason.text);
    case 'break': return copy.reasonBreak;
    case 'source': return copy.reasonSource(reason.title);
    case 'overdue': return copy.reasonOverdue(reason.days);
    case 'scheduled': return copy.reasonScheduled(reason.interval);
    case 'new': return copy.reasonNew;
  }
}
function reviewDate(value: string, locale: Locale): string {
  // The SM-2 nextReview is a calendar date, not UTC midnight in the student's timezone.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : value;
}

/** A single reusable surface for both hosts. No browser learning storage is read or written. */
export function McpWidget({ result, bridge = null, canCallTools = false, hostContext = {}, status = 'ready' }: McpWidgetProps) {
  const data = readWidgetData(result);
  const [lockedReview, setLockedReview] = useState<ReviewWidgetData | null>(null);
  const display = lockedReview ?? data;
  const locale = viewLocale(hostContext.locale, display?.locale);
  const copy = mcpWidgetsCopy(locale);
  const changed = lockedReview && data && (data.kind !== 'review_card' || identity(data) !== identity(lockedReview));

  return <section className="msc-app mcp-widget" data-theme={hostContext.theme === 'dark' ? 'night' : 'day'} lang={intlLocale(locale)}>
    <RootShellMarker shell="msc-app" theme={hostContext.theme === 'dark' ? 'night' : 'day'} />
    {display?.kind === 'review_card' ? <ReviewCard key={identity(display)} data={display} locale={locale} bridge={bridge}
      canCallTools={canCallTools && status === 'ready'} onAttempt={() => setLockedReview(display)} />
      : display?.kind === 'solution_nodes' ? <SolutionNodes data={display} locale={locale} />
        : <p className="mcp-widget-notice" role="status">{status === 'unavailable' ? copy.unavailable : copy.waiting}</p>}
    {changed ? <p className="mcp-widget-notice" role="status">{copy.changed}</p> : null}
  </section>;
}

function ReviewCard({ data, locale, bridge, canCallTools, onAttempt }: {
  data: ReviewWidgetData; locale: Locale; bridge: ToolBridge | null; canCallTools: boolean; onAttempt: () => void;
}) {
  const copy = mcpWidgetsCopy(locale);
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<ReviewCardPhase>('recalling');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [receipt, setReceipt] = useState<ReviewSavedData | null>(null);
  const attemptRef = useRef<ReviewAttempt | null>(null);
  const grantRef = useRef<ReviewGrant | null>(null);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const answerRef = useRef<HTMLHeadingElement>(null);
  const savedRef = useRef<HTMLParagraphElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const enabled = Boolean(data.gradingEnabled && canCallTools && bridge);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Focus after the reveal commit, without a delayed frame that can steal focus from a fast receipt.
  useEffect(() => { if (phase === 'revealed') answerRef.current?.focus(); }, [phase]);
  useEffect(() => { if (receipt) savedRef.current?.focus(); else if (failed) retryRef.current?.focus(); }, [receipt, failed]);

  function reveal(): void {
    setPhase(previous => transitionReviewCard(previous, { type: 'reveal' }));
  }
  async function grade(choice?: ReviewChoice): Promise<void> {
    if (!enabled || phase !== 'revealed' || inFlight.current || receipt) return;
    if (!attemptRef.current) {
      if (!choice) return;
      attemptRef.current = {
        cardId: data.card.id, expectedUpdatedAt: data.card.updatedAt,
        operationId: crypto.randomUUID(), choice, timeZone: data.timeZone, source: 'widget_click',
      };
      onAttempt();
    }
    const attempt = attemptRef.current;
    // Lock synchronously before the first await: rapid clicks cannot start two writes.
    inFlight.current = true; setPending(true); setFailed(false);
    try {
      let saved: ReviewSavedData | null = null;
      if (!grantRef.current) {
        const prepared = await bridge!.callTool('prepare_review_grade', { ...attempt });
        if (!alive.current) return;
        saved = readReviewSaved(prepared, attempt);
        if (!saved) {
          grantRef.current = readReviewGrant(prepared, attempt);
          if (!grantRef.current) throw new Error('review_prepare_not_confirmed');
        }
      }
      if (!saved) {
        const response = await bridge!.callTool('grade_review_card', { ...attempt, token: grantRef.current!.token });
        if (!alive.current) return;
        saved = readReviewSaved(response, attempt);
        if (!saved) {
          if (recoverableReviewGrantFailure(response)) grantRef.current = null;
          throw new Error('review_grade_not_confirmed');
        }
      }
      setReceipt(saved); setPhase(previous => transitionReviewCard(previous, { type: 'saved', choice: attempt.choice }));
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      inFlight.current = false;
      if (alive.current) setPending(false);
    }
  }

  const reason = reasonText(data.card.reason, copy);
  const fields = reviewCardFields(data.card, phase);
  return <article className="mcp-review" aria-busy={pending}>
    <header className="mcp-widget-header">
      <h2>{copy.reviewTitle}</h2>
      <p className="mcp-widget-meta">{data.card.subject}{data.card.chapter ? <><span aria-hidden="true"> · </span>{data.card.chapter}</> : null}</p>
    </header>
    <p className="mcp-widget-reason">{reason}</p>
    <div className="mcp-review-front"><MathText text={fields.front} /></div>
    {phase === 'recalling' ? <div className="mcp-review-recall">
      <p className="mcp-widget-note">{copy.recall}</p>
      <button className="mcp-widget-button is-primary" data-testid="review-reveal" type="button" onClick={reveal}>{copy.reveal}</button>
    </div> : <>
      <div className={`mcp-review-answer${reduced ? '' : ' is-revealed'}`}>
        <h3 ref={answerRef} tabIndex={-1}>{copy.answerTitle}</h3>
        <div className="mcp-review-back"><MathText text={fields.back} /></div>
      </div>
      {phase === 'revealed' ? <div className="mcp-review-grade">
        <p className="mcp-widget-note">{copy.choose}</p>
        <div className="mcp-review-actions">
          <button className="mcp-widget-button" data-testid="review-again" type="button" disabled={!enabled || pending || Boolean(attemptRef.current)} onClick={() => void grade('again')}>{copy.again}</button>
          <button className="mcp-widget-button is-primary" data-testid="review-know" type="button" disabled={!enabled || pending || Boolean(attemptRef.current)} onClick={() => void grade('know')}>{copy.know}</button>
        </div>
      </div> : null}
    </>}
    {pending ? <p className="mcp-widget-notice" role="status">{copy.saving}</p> : null}
    {failed ? <div className="mcp-widget-failure">
      <p className="mcp-widget-notice" role="alert">{copy.failed}</p>
      <button ref={retryRef} className="mcp-widget-button" data-testid="review-retry" type="button" disabled={!enabled || pending} onClick={() => void grade()}>{copy.retry}</button>
    </div> : null}
    {receipt ? <div className="mcp-review-receipt">
      <p ref={savedRef} data-testid="review-saved" tabIndex={-1} role="status">{copy.saved}</p>
      <p className="mcp-widget-meta"><time dateTime={receipt.nextReview}>{copy.nextReview(reviewDate(receipt.nextReview, locale))}</time></p>
    </div> : null}
    {!data.gradingEnabled ? <p className="mcp-widget-notice">{copy.readOnly}</p>
      : !canCallTools ? <p className="mcp-widget-notice">{copy.hostReadOnly}</p> : null}
    <p className="mcp-widget-notice">{copy.sync}</p>
  </article>;
}

function SolutionNodes({ data, locale }: { data: NodeWidgetData; locale: Locale }) {
  const copy = mcpWidgetsCopy(locale);
  const symbols = { open: '○', got_it: '●', stuck: '◎', break: '▪' } as const;
  return <article className="mcp-nodes">
    <header className="mcp-widget-header"><h2>{copy.nodesTitle}</h2></header>
    <p className="mcp-widget-notice">{copy.nodesReadOnly}</p>
    {data.nodes.length ? <ol className="mcp-node-list">
      {data.nodes.map((node, index) => <li className={`mcp-node is-${node.state}`} key={node.id} data-node-state={node.state}>
        <div className="mcp-node-margin"><span className="mcp-node-glyph" aria-hidden="true">{symbols[node.state]}</span>
          <span className="mcp-widget-meta">{index + 1}</span></div>
        <div><span className="mcp-node-state mcp-widget-meta">{copy[node.state]}</span><div className="mcp-node-label"><MathText text={node.label} /></div></div>
      </li>)}
    </ol> : <p className="mcp-widget-notice">{copy.emptyNodes}</p>}
    {data.nodes.some(node => node.state === 'break') ? <p className="mcp-widget-notice">{copy.breakNotice}</p> : null}
    {data.nextOffset !== null ? <p className="mcp-widget-notice">{copy.moreNodes}</p> : null}
  </article>;
}
