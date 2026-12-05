import { nodeAnnotationCopy } from "../copy/nodeAnnotation.ts";
import { paperCompletionCopy as copy } from "../copy/paperCompletion.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import { useEffect, useRef, type ReactNode } from "react";
import { sessionReview, activeDurationLabel } from "./sessionReview.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import "./sessionEnd.css";

type Props = {
  messages: unknown;
  problemContent: ReactNode;
  renderText: (text: string) => ReactNode;
  subject: string;
  activeDurationMs?: number;
  busy?: boolean;
  saved?: boolean;
  saveAllowed?: boolean;
  saving?: boolean;
  error?: string;
  onContinue: () => unknown;
  onExplain?: () => unknown;
  onSave: () => unknown;
  onNext: () => unknown;
  nextLabel?: string;
  children?: ReactNode;
};

/** S5 extends the Working Line: actual answer nodes, a short reflection, then actions. */
export default function SessionEndPanel(props: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const review = sessionReview(props.messages);
  const duration = activeDurationLabel(props.activeDurationMs);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="msc-session-end-scroll msc-scroll-region">
      <section className="msc-session-end" aria-labelledby="session-end-heading" aria-busy={props.busy || props.saving || undefined}>
        <header className="msc-session-end-meta">
          <span>{copy.finished(props.subject)}</span>
          {duration && <span>{copy.duration(duration)}</span>}
        </header>
        <div className="paper-session-receipt paper-sheet"><PencilFrame inset={10} /><h2 id="session-end-heading" tabIndex={-1} ref={heading}>{copy.reflectionTitle}</h2>
        {review.steps.length > 0 && (
          <ol className="msc-session-end-steps" aria-label={copy.nodesLabel} tabIndex={0}>
            {review.steps.map((step, index) => {
              const label = step.state === "got_it"
                ? copy.gotIt
                : step.state === "stuck"
                  ? copy.stuck
                  : copy.pending;
              const filled = step.state === "got_it";
              const shownState = step.state;
              return (
                <li key={step.id} data-state={shownState} aria-label={copy.step(index + 1, label)}>
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                    <circle cx="7" cy="7" r="5" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={step.state === "stuck" ? 2.5 : 1.5} />
                    {step.state === "stuck" && <circle cx="7" cy="7" r="1.5" fill="currentColor" />}
                  </svg>
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <span>{step.corrected ? nodeAnnotationCopy.correctedStep(label) : step.state === "got_it" ? copy.gotIt : label}</span>
                </li>
              );
            })}
          </ol>
        )}
        <p className="msc-session-end-count">
          {copy.summary(review.answeredTurns, review.supportedAnswers, review.stuckAnswers)}
        </p>
        {review.stuckPoint ? (
          <div className="msc-session-end-reflection">{copy.stuckLead}<span className="paper-session-slip">{props.renderText(review.stuckPoint.text)}</span></div>
        ) : (
          <p className="msc-session-end-reflection">{copy.continueHint}</p>
        )}
        <details className="msc-session-end-problem">
          <summary>{copy.showQuestion}</summary>
          <div>{props.problemContent}</div>
        </details>
        </div>
        {props.error && <p className="msc-error-msg" role="status" aria-live="polite">{props.error}</p>}
        <div className="msc-session-end-actions">
          <button type="button" className="msc-btn msc-btn-primary" disabled={props.busy || props.saving} onClick={props.onContinue}>
            {props.busy ? copy.saving : copy.continue}
          </button>
          {props.onExplain && (
            <button type="button" className="msc-btn msc-btn-ghost" disabled={props.busy || props.saving} onClick={props.onExplain}>
              {copy.explain}
            </button>
          )}
          {!props.saved && props.saveAllowed && (
            <button type="button" className="msc-btn msc-btn-ghost" disabled={props.saving || props.busy} onClick={props.onSave}>
              {props.saving ? notebooksCopy.saveActions.saving : notebooksCopy.saveActions.saveToNotebook}
            </button>
          )}
          <button type="button" className="msc-btn msc-btn-ghost" disabled={props.busy || props.saving} onClick={props.onNext}>{props.nextLabel || copy.next}</button>
        </div>
        {props.children}
      </section>
    </div>
  );
}
