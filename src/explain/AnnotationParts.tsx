import type { ReactNode } from "react";
import type { ExplainAnnotation } from "./annotationModel.ts";
import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import "./contextualExplain.css";

type MathTextComponent = (props: { text: string }) => ReactNode;

/** Display whole formula atoms even when a validated quote begins inside one. */
export function annotatedSegments(source: string, annotations: readonly ExplainAnnotation[]) {
  const formulas = [...source.matchAll(/\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\n])+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g)].map(match => ({ start: match.index!, end: match.index! + match[0].length }));
  const boundaries = new Set([0, source.length]);
  annotations.forEach(item => { boundaries.add(item.start); boundaries.add(item.end); });
  formulas.forEach(item => { boundaries.add(item.start); boundaries.add(item.end); });
  const ordered = [...boundaries].filter(pos => pos >= 0 && pos <= source.length && !formulas.some(item => pos > item.start && pos < item.end)).sort((a, b) => a - b);
  return ordered.slice(0, -1).map((start, index) => ({ start, end: ordered[index + 1], annotations: annotations.filter(item => item.start < ordered[index + 1] && item.end > start) }));
}

const TRAILING_PUNCTUATION = new Set("，。、；：！？,.;:!?）)」』”’…");

/** Show a note's underline and number after the punctuation that ends the marked stretch, not in front of it. */
function displayEnd(source: string, end: number) {
  let next = end;
  while (next < source.length && next - end < 3 && TRAILING_PUNCTUATION.has(source[next])) next += 1;
  return next;
}

/**
 * The learner's text with the marked stretches underlined and a numbered button after each one.
 * Used by the explain page's panel and by the checked message in the solve and chat pages; the page owns which note is active.
 */
export function AnnotatedSource({ sourceText, annotations, activeId, onSelect, MathText }: {
  sourceText: string; annotations: readonly ExplainAnnotation[]; activeId: string; onSelect: (annotationId: string) => void; MathText: MathTextComponent;
}) {
  const shown = annotations.map(item => ({ ...item, end: displayEnd(sourceText, item.end) }));
  return <>
    {annotatedSegments(sourceText, shown).map(segment => {
      const marked = segment.annotations.length > 0;
      const good = marked && segment.annotations.every(item => item.kind === "strength");
      return <span key={segment.start} className={marked ? `msc-explain-annotation-mark ${good ? "is-strength" : "is-gap"}${segment.annotations.some(item => item.annotationId === activeId) ? " is-active" : ""}` : undefined}>
        <MathText text={sourceText.slice(segment.start, segment.end)} />
        {segment.annotations.filter(item => item.end > segment.start && item.end <= segment.end).map(item => <button
          key={item.annotationId} id={`explain-source-annotation-${item.annotationId}`} type="button"
          className={`msc-explain-annotation-marker ${item.kind === "strength" ? "is-strength" : "is-gap"}`}
          aria-label={copy.marker(shown.indexOf(item) + 1)} aria-controls={`explain-annotation-${item.annotationId}`} onClick={() => onSelect(item.annotationId)}>{shown.indexOf(item) + 1}</button>)}
      </span>;
    })}
  </>;
}

/** The numbered list of notes. A click names the note to the page, which then scrolls to its place in the text. */
export function AnnotationCards({ annotations, activeId, onSelect, MathText, renderReply }: {
  annotations: readonly ExplainAnnotation[]; activeId: string; onSelect: (annotationId: string) => void; MathText: MathTextComponent;
  renderReply?: (text: string) => ReactNode;
}) {
  return <ol className="msc-explain-annotation-list">{annotations.map((item, index) => <li key={item.annotationId}>
    {renderReply ? <div className={`msc-explain-annotation-card ${item.kind === "strength" ? "is-strength" : "is-gap"}${item.annotationId === activeId ? " is-active" : ""}`}>
      <button id={`explain-annotation-${item.annotationId}`} type="button" className="msc-annotation-index"
        aria-label={copy.marker(index + 1)} aria-pressed={item.annotationId === activeId}
        onClick={() => onSelect(item.annotationId)}>{index + 1}</button>
      <div className="msc-explain-annotation-comment">{renderReply(item.comment)}</div>
    </div> :
    <button id={`explain-annotation-${item.annotationId}`} type="button" className={`msc-explain-annotation-card ${item.kind === "strength" ? "is-strength" : "is-gap"}${item.annotationId === activeId ? " is-active" : ""}`}
      aria-pressed={item.annotationId === activeId} onClick={() => onSelect(item.annotationId)}>
      <span className="msc-annotation-index">{index + 1}</span><span className="msc-explain-annotation-comment"><MathText text={item.comment} /></span>
    </button>}
  </li>)}</ol>;
}

/** Scroll the other half of a note into view: from the text to its card, and back. */
export function scrollToCard(annotationId: string) {
  document.getElementById(`explain-annotation-${annotationId}`)?.scrollIntoView?.({ block: "nearest", behavior: "auto" });
}
export function scrollToSource(annotationId: string) {
  document.getElementById(`explain-source-annotation-${annotationId}`)?.scrollIntoView?.({ block: "nearest" });
}
