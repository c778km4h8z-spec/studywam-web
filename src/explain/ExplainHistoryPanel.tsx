import { restoreDiagramMarkers } from "../../shared/diagramMessage.ts";
import { intlLocale } from "../i18n/locale.ts";
import { useEffect, useRef } from "react";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { normalizeMessage, turnsFromMessages } from "../ui/workingLineModel.ts";
import type { PreparedExplainContext } from "./explainContext.ts";
import type { ExplainComparison } from "./comparison.ts";
import { paperExplainCopy as copy } from "../copy/paperExplain.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import { X } from "lucide-react";

export default function ExplainHistoryPanel({ context, comparisons, open, onClose, MathText }: {
  context: PreparedExplainContext; comparisons: readonly ExplainComparison[]; open: boolean; onClose: () => void; MathText: MathTextComponent;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dragStart = useRef<number | null>(null);
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); else if (!open && dialog.current?.open) dialog.current.close(); }, [open]);
  const messages = (context.historyMessages || []).map(normalizeMessage);
  const turns = turnsFromMessages(context.historyMessages, "solve");
  const date = context.historyCreatedAt && Number.isFinite(Date.parse(context.historyCreatedAt)) ? new Date(context.historyCreatedAt).toLocaleDateString(intlLocale(), { month: "long", day: "numeric" }) : "";
  return <dialog ref={dialog} className="paper-explain-history paper-notebook" aria-labelledby="paper-explain-history-title" onCancel={onClose} onClose={onClose} onClick={event => { if (event.target === event.currentTarget) { const bounds = event.currentTarget.getBoundingClientRect(); if (event.clientX < bounds.left || event.clientY < bounds.top) onClose(); } }}>
    <div className="paper-explain-drag" onPointerDown={event => { dragStart.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerUp={event => { if (dragStart.current !== null && event.clientY - dragStart.current > 72) onClose(); dragStart.current = null; }} />
    <header><h2 id="paper-explain-history-title">{copy.historyTitle}</h2><button type="button" className="msc-btn msc-btn-ghost" aria-label={copy.close} onClick={onClose}><X size={20} /></button></header>
    <p className="msc-meta">{copy.historyMeta(date, context.historyMode === "explain" ? copy.title : copy.guidedSolving, turns.filter(turn => !turn.opener).length)}</p>
    <div className="paper-explain-history-body">
      {comparisons.length > 0 && <section className="paper-explain-comparison paper-sheet"><PencilFrame /><h3>{copy.compare}</h3>{comparisons.map(item => <p key={item.annotationId} className={item.improved ? "is-strength" : "is-gap"}><MathText text={item.improved ? copy.improved(item.point) : copy.repeated(item.point)} /></p>)}</section>}
      <div className="paper-explain-old-messages">{messages.map((message, index) => {
        const node = context.previousNodes?.find(item => item.id === message.id);
        return <article key={message.id || index} className={message.role === "user" ? "paper-explain-user" : ""}><MathText text={restoreDiagramMarkers(message.text,message.diagrams)} />{node?.state === "stuck" && <p className="is-gap"><MathText text={copy.oldStuck(node.point)} /></p>}</article>;
      })}</div>
    </div>
  </dialog>;
}
