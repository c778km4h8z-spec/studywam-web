import { useState, type ReactNode } from "react";
import type { ExplainAnnotation, ExplainRevisionRecord } from "./annotationModel.ts";
import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import { AnnotatedSource, AnnotationCards, annotatedSegments, scrollToCard, scrollToSource } from "./AnnotationParts.tsx";

type MathTextComponent = (props: { text: string }) => ReactNode;

/** The segment splitter moved to AnnotationParts.tsx (the solve and chat pages draw notes too); the old export name stays. */
export { annotatedSegments };

export default function ExplainAnnotationPanel({ sourceText, annotations = [], annotationNotice = "", revisions = [], onRevise, MathText, takeaway = "", problemNode, renderReply }: {
  sourceText: string; annotations?: readonly ExplainAnnotation[]; annotationNotice?: string; revisions?: readonly ExplainRevisionRecord[];
  onRevise?: () => unknown; MathText: MathTextComponent; takeaway?: string; problemNode?: ReactNode;
  renderReply?: (text: string) => ReactNode;
}) {
  const [activeId, setActiveId] = useState("");
  if (!sourceText) return null;
  return <section className="msc-explain-annotation-panel" aria-label={copy.annotations}>
    <div className="msc-explain-annotation-layout">
      <div className="msc-explain-annotation-source-column">
        {problemNode}
        <div className="paper-explain-original paper-notebook paper-torn">
        <h3>{copy.original}</h3>
        <div className="msc-explain-annotated-source" role="group" aria-label={copy.original}>
          <AnnotatedSource sourceText={sourceText} annotations={annotations} activeId={activeId} MathText={MathText}
            onSelect={id => { setActiveId(id); scrollToCard(id); }} />
        </div>
        </div>
      </div>
      <div className="msc-explain-annotation-list-column paper-sheet">
        <PencilFrame />
        <h3>{copy.annotations}</h3>
        {annotationNotice && <p className="msc-meta" role="status">{annotationNotice}</p>}
        <AnnotationCards annotations={annotations} activeId={activeId} MathText={MathText} renderReply={renderReply}
          onSelect={id => { setActiveId(id); scrollToSource(id); }} />
        {takeaway && (renderReply ? <div className="paper-explain-takeaway"><strong>{copy.takeaway}</strong>{renderReply(takeaway)}</div> : <p className="paper-explain-takeaway"><strong>{copy.takeaway}</strong><MathText text={takeaway} /></p>)}
      </div>
    </div>
    {onRevise && <button type="button" className="msc-btn" onClick={onRevise}>{copy.supplement}</button>}
    {revisions.length > 1 && <details className="msc-explain-revision-history"><summary>{copy.history}</summary>
      {revisions.map((revision, index) => <article className="msc-explain-revision" key={revision.id}>
        <h3>{copy.revision(index + 1)}</h3><div className="paper-explain-user"><MathText text={revision.supplement || revision.text} /></div>
        <ol>{revision.annotations.map(item => <li key={item.annotationId} className={item.kind === "strength" ? "is-strength" : "is-gap"}><MathText text={item.comment} /></li>)}</ol>
      </article>)}
    </details>}
  </section>;
}
