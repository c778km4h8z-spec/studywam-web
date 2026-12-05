import { restoreDiagramMarkers } from "../../shared/diagramMessage.ts";
import { useEffect, useRef, useState } from "react";
import MathText from "../ui/MathText.tsx";
import StoredImageGallery from "../ui/StoredImageGallery.tsx";
import { getWrongBookImage } from "../localStudyStorage.ts";
import { intlLocale } from "../i18n/locale.ts";
import { reviewCopy as copy } from "../copy/review.ts";

export default function RedoHistoryPanel({ sessions, ownerId }: { sessions: Record<string, unknown>[]; ownerId: string }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  useEffect(() => setOpen(false), [ownerId]);
  if (!sessions.length) return null;
  return <>
    <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm msc-redo-history-open" onClick={() => setOpen(true)}>{copy.history}</button>
    <dialog ref={dialog} className="paper-explain-history paper-notebook" aria-label={copy.history} onCancel={() => setOpen(false)} onClose={() => setOpen(false)} onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) setOpen(false);
    }}>
      <header><h2>{copy.history}</h2><button type="button" className="msc-btn msc-btn-ghost" onClick={() => setOpen(false)}>{copy.historyClose}</button></header>
      <div className="paper-explain-history-body">{open && sessions.map((session, index) => <section key={String(session.id || index)}>
        <h3>{String(session.title || "")}</h3>
        {typeof session.createdAt === "string" && Number.isFinite(Date.parse(session.createdAt)) && <p className="msc-meta">{new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(new Date(session.createdAt))}</p>}
        {session.summaryOnly === true && <p>{copy.historySummary}</p>}
        <div className="paper-explain-old-messages">{(Array.isArray(session.messages) ? session.messages : []).map((value: unknown, i: number) => {
          if (!value || typeof value !== "object") return null;
          const message = value as Record<string, unknown>;
          if (message.role !== "user" && message.role !== "assistant") return null;
          const text = message.displayText ?? message.text ?? message.content;
          return <article key={String(message.id || i)} className={message.role === "user" ? "paper-explain-user" : ""}>
            <small className="msc-redo-history-role">{message.role === "user" ? copy.student : copy.assistant}</small>
            <div className="msc-redo-history-message"><MathText text={restoreDiagramMarkers(typeof text === "string" ? text : "", message.diagrams)} /></div>
            <StoredImageGallery imageIds={Array.isArray(message.imageIds) ? message.imageIds.filter((id): id is string => typeof id === "string") : []} loadImage={async id => { const image = await getWrongBookImage(ownerId, id); return image?.blob ? { blob: image.blob } : null; }} />
          </article>;
        })}</div>
      </section>)}</div>
    </dialog>
  </>;
}
