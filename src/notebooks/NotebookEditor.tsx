import { MotionLayer } from "../ui/Presence.tsx";
import { useState } from "react";
import { NOTEBOOK_COVERS, type Notebook, type NotebookCover, validateNotebookName } from "./notebookModel.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import useModalFocus from "../ui/useModalFocus.ts";
import NotebookOverlay from "./NotebookOverlay.tsx";

export default function NotebookEditor({
  notebook,
  existingNames = [],
  onCancel,
  onSave,
}: {
  notebook?: Notebook | null;
  existingNames?: string[];
  onCancel: () => void;
  onSave: (name: string, cover: NotebookCover) => void;
}) {
  const [name, setName] = useState(notebook?.name || "");
  const [cover, setCover] = useState<NotebookCover>((notebook?.cover as NotebookCover) || "ruled");
  const result = validateNotebookName(name);
  const duplicate = result.ok && existingNames.some((existing) => existing === result.name && existing !== notebook?.name);
  const ref = useModalFocus<HTMLDivElement>(true, onCancel);
  const error = !name.length ? "" : !result.ok
    ? result.code === "too_long" ? notebooksCopy.editor.longName : notebooksCopy.editor.emptyName
    : "";
  return (
    <NotebookOverlay>
    <MotionLayer className="msc-notebook-modal-layer" role="presentation">
      <button type="button" className="msc-notebook-modal-backdrop" onClick={onCancel} aria-label={notebooksCopy.actionMenu.closeMenu} />
      <div ref={ref} className="msc-notebook-modal" role="dialog" aria-modal="true" aria-labelledby="notebook-editor-title" tabIndex={-1}>
        <h2 id="notebook-editor-title">{notebook ? notebooksCopy.editor.editTitle : notebooksCopy.editor.createTitle}</h2>
        <label className="msc-notebook-field">
          <span>{notebooksCopy.editor.name}</span>
          <input className="msc-input" maxLength={30} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
        {duplicate && result.ok && <p className="msc-meta">{notebooksCopy.editor.duplicate}</p>}
        <fieldset className="msc-cover-picker">
          <legend>{notebooksCopy.editor.cover}</legend>
          {NOTEBOOK_COVERS.map((value) => (
            <label key={value} className={`msc-cover-choice cover-${value}${cover === value ? " is-selected" : ""}`}>
              <input type="radio" name="notebook-cover" value={value} checked={cover === value} onChange={() => setCover(value)} />
              <span>{notebooksCopy.editor.coverNames[value]}</span>
            </label>
          ))}
        </fieldset>
        <div className="msc-notebook-modal-actions">
          <button type="button" className="msc-btn msc-btn-secondary" onClick={onCancel}>{notebooksCopy.actionMenu.cancel}</button>
          <button type="button" className="msc-btn msc-btn-primary" disabled={!result.ok} onClick={() => result.ok && onSave(result.name, cover)}>
            {notebook ? notebooksCopy.editor.save : notebooksCopy.editor.create}
          </button>
        </div>
      </div>
    </MotionLayer>
    </NotebookOverlay>
  );
}
