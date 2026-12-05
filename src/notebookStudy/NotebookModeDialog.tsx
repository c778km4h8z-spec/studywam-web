import { useEffect, useRef, useState } from "react";
import { NOTEBOOK_STUDY_MODES, type NotebookStudyMode } from "../../shared/notebookStudy.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import NotebookStudyDialog from "./NotebookStudyDialog.tsx";
import type { NotebookStudySelection, NotebookContentOption } from "./types.ts";

export default function NotebookModeDialog({ notebook, onStart, onClose, onOpenBackup, content = [] }: {
  notebook: Notebook; onStart: (selection: NotebookStudySelection, signal?: AbortSignal) => Promise<boolean>; onClose: () => void; onOpenBackup: () => void; content?: NotebookContentOption[];
}) {
  const [mode, setMode] = useState<NotebookStudyMode>("learn");
  const [sectionId, setSectionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsSync, setNeedsSync] = useState(false);
  const [contentKey, setContentKey] = useState("");
  const openingController = useRef<AbortController | null>(null);
  useEffect(() => () => { openingController.current?.abort(); }, []);
  const close = () => { openingController.current?.abort(); onClose(); };
  const selectedContent = content.find(item => `${item.kind}:${item.id}` === contentKey);
  const start = async () => {
    if (busy) return;
    setBusy(true); setError(""); setNeedsSync(false);
    const controller = new AbortController();
    openingController.current = controller;
    try {
      if (await onStart({ notebookId: notebook.id, studyMode: mode, ...(sectionId ? { sectionId } : {}),
        ...(selectedContent ? selectedContent.kind === "wrong" ? { entryIds: [selectedContent.id] } : { cardIds: [selectedContent.id] } : {}),
      }, controller.signal)) { if (!controller.signal.aborted) onClose(); }
      else if (!controller.signal.aborted) setError(copy.startFailed);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const sync = (cause as { reason?: string }).reason === "notebook_not_found";
      setNeedsSync(sync); setError(sync ? copy.syncNeeded : (cause as Error).message || copy.startFailed);
    }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  return <NotebookStudyDialog title={copy.chooseMode} onClose={close}>
    <fieldset className="msc-notebook-study-modes" disabled={busy}>
      <legend className="msc-visually-hidden">{copy.chatModeLabel}</legend>
      {NOTEBOOK_STUDY_MODES.map(value => <label key={value} className={mode === value ? "is-selected" : ""}>
        <input type="radio" name="notebook-study-mode" value={value} checked={mode === value} onChange={() => setMode(value)} />
        <span><strong>{copy.modes[value]}</strong><small>{copy.modeHints[value]}</small></span>
      </label>)}
    </fieldset>
    <label className="msc-notebook-field"><span>{copy.chooseSection}</span><select className="msc-input" value={sectionId} disabled={busy} onChange={event => { setSectionId(event.target.value); setContentKey(""); }}>
      <option value="">{copy.wholeNotebook}</option>
      {[...notebook.sections].sort((a, b) => a.sortOrder - b.sortOrder).map(section => <option key={section.id} value={section.id}>{section.name}</option>)}
    </select></label>
    {content.length > 0 && <label className="msc-notebook-field"><span>{copy.chooseContent}</span><select className="msc-input" value={contentKey} disabled={busy} onChange={event => setContentKey(event.target.value)}>
      <option value="">{copy.noContent}</option>
      {content.filter(item => !sectionId || item.sectionId === sectionId).map(item => <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>{copy.contentLabel(item.kind, item.label)}</option>)}
    </select></label>}
    {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
    {needsSync && <button type="button" className="msc-btn msc-btn-secondary" onClick={onOpenBackup}>{copy.openBackup}</button>}
    <div className="msc-notebook-modal-actions">
      <button type="button" className="msc-btn msc-btn-secondary" onClick={close}>{copy.cancel}</button>
      <button type="button" className="msc-btn msc-btn-primary" disabled={busy} onClick={() => void start()}>{busy ? copy.opening : copy.start}</button>
    </div>
  </NotebookStudyDialog>;
}
