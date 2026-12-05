import { useState, type ReactNode } from "react";
import type { ExplainCheckView } from "../teacherTools/explainOnMessage.ts";
import { explainCheckCopy as copy } from "../copy/explainCheck.ts";
import { AnnotatedSource, AnnotationCards, scrollToCard, scrollToSource } from "./AnnotationParts.tsx";
import "./explainCheckedMessage.css";

type MathTextComponent = (props: { text: string }) => ReactNode;

/**
 * A learner message the teacher has checked (docs/TEACHER_UNIFY_PLAN.md U6): the words with wavy underlines and numbered marks,
 * and the notes beside them on a wide screen or under them on a narrow one. Above the notes, one small line: the score and the
 * teacher's one-line verdict. The "what was right / missed / next" card is not shown; the teacher says those in the reply.
 * Display only: the notes were placed and re-checked in `explainCheckView`.
 */
export default function ExplainCheckedMessage({ view, MathText }: { view: ExplainCheckView; MathText: MathTextComponent }) {
  const [activeId, setActiveId] = useState("");
  const { annotations, score, verdict } = view;
  const hasSummary = Boolean(score || verdict);
  const hasNotes = annotations.length > 0 || hasSummary;
  return (
    <div className="msc-explain-checked">
      <div className={`msc-explain-checked-grid${hasNotes ? " has-notes" : ""}`}>
        <div className="msc-explain-checked-text">
          <AnnotatedSource sourceText={view.text} annotations={annotations} activeId={activeId} MathText={MathText}
            onSelect={id => { setActiveId(id); scrollToCard(id); }} />
        </div>
        {hasNotes && (
          <aside className="msc-explain-checked-notes" aria-label={copy.notesLabel}>
            {hasSummary && (
              <p className="msc-explain-checked-summary">
                {score && <strong className="msc-explain-checked-score" aria-label={copy.scoreLabel(score.earned, score.total)}>{copy.score(score.earned, score.total)}</strong>}
                {verdict && <span className="msc-explain-checked-verdict"><MathText text={verdict} /></span>}
              </p>
            )}
            {annotations.length > 0 && (
              <AnnotationCards annotations={annotations} activeId={activeId} MathText={MathText}
                onSelect={id => { setActiveId(id); scrollToSource(id); }} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
