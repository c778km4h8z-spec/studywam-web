import type { ReactNode } from "react";
import NotebookOverlay from "../notebooks/NotebookOverlay.tsx";
import { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";

export default function NotebookStudyDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useModalFocus<HTMLDivElement>(true, onClose);
  return <NotebookOverlay><MotionLayer className="msc-notebook-modal-layer msc-notebook-study-modal-layer">
    <button type="button" className="msc-notebook-modal-backdrop" onClick={onClose} aria-label={copy.close} />
    <div ref={ref} className="msc-notebook-modal msc-notebook-study-modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <h2>{title}</h2>{children}
    </div>
  </MotionLayer></NotebookOverlay>;
}
