import { MotionLayer } from "../ui/Presence.tsx";
import { useEffect, useMemo, useState } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import useModalFocus from "../ui/useModalFocus.ts";
import NotebookOverlay from "./NotebookOverlay.tsx";
import {
  NOTEBOOK_COVERS,
  displayNotebookCover,
  leastUsedNotebookCover,
  validateNotebookName,
  type Notebook,
  type NotebookCover as NotebookCoverName,
} from "./notebookModel.ts";
import {
  defaultNotebookForPicker,
  type NotebookPickerChoice,
  type NotebookPickerRequest,
} from "./useNotebookPicker.ts";
import { displayTerm } from "../i18n/terms.ts";

type Props = {
  request: NotebookPickerRequest;
  notebooks: Notebook[];
  lastNotebookId: string | null;
  reasons: readonly string[];
  onCreate: (name: string, cover?: NotebookCoverName) => Notebook | null;
  onConfirm: (choice: NotebookPickerChoice) => void;
  onCancel: () => void;
};

export default function NotebookPicker({
  request,
  notebooks,
  lastNotebookId,
  reasons,
  onCreate,
  onConfirm,
  onCancel,
}: Props) {
  const initialBook = useMemo(
    () => defaultNotebookForPicker(notebooks, request, lastNotebookId),
    [lastNotebookId, notebooks, request],
  );
  const [selectedId, setSelectedId] = useState(initialBook?.id || "");
  const [sectionId, setSectionId] = useState("");
  const [reason, setReason] = useState(request.initialReason || "");
  const [creating, setCreating] = useState(notebooks.length === 0);
  const [name, setName] = useState(request.subjectName);
  const [cover, setCover] = useState<NotebookCoverName>(() => leastUsedNotebookCover(notebooks));
  const [error, setError] = useState("");
  const dialogRef = useModalFocus<HTMLDivElement>(true, onCancel);
  const selectedBook = notebooks.find((book) => book.id === selectedId) || null;
  const lastBook = notebooks.find((book) => book.id === lastNotebookId) || null;

  useEffect(() => {
    setSelectedId(initialBook?.id || "");
    setSectionId("");
    setReason(request.initialReason || "");
    setCreating(notebooks.length === 0);
    setName(request.subjectName);
    setCover(leastUsedNotebookCover(notebooks));
    setError("");
  }, [initialBook?.id, notebooks.length, request]);

  const confirmExisting = () => {
    if (!selectedBook) return;
    onConfirm({
      notebookId: selectedBook.id,
      notebookName: selectedBook.name,
      sectionId: selectedBook.sections.some((section) => section.id === sectionId) ? sectionId : null,
      reason,
    });
  };

  const createAndConfirm = () => {
    const validation = validateNotebookName(name);
    if (!validation.ok) {
      setError(validation.code === "empty" ? notebooksCopy.editor.emptyName : notebooksCopy.editor.longName);
      return;
    }
    const book = onCreate(validation.name, cover);
    if (!book) {
      setError(notebooksCopy.picker.createFailed);
      return;
    }
    onConfirm({ notebookId: book.id, notebookName: book.name, sectionId: null, reason });
  };

  return (
    <NotebookOverlay>
    <MotionLayer className="msc-notebook-modal-layer msc-notebook-picker-layer" role="presentation">
      <button type="button" className="msc-notebook-modal-backdrop" onClick={onCancel} aria-label={notebooksCopy.actionMenu.closeMenu} />
      <div ref={dialogRef} className="msc-notebook-modal msc-notebook-picker" role="dialog" aria-modal="true" aria-labelledby="notebook-picker-title" tabIndex={-1}>
        <header>
          <h2 id="notebook-picker-title">{notebooksCopy.picker.title}</h2>
          {lastBook && <p className="msc-meta">{notebooksCopy.picker.lastUsed(lastBook.name)}</p>}
        </header>

        {creating ? (
          <section className="msc-notebook-picker-create" aria-labelledby="notebook-picker-create-title">
            <h3 id="notebook-picker-create-title">{notebooksCopy.picker.firstTitle}</h3>
            {notebooks.length === 0 && <p className="msc-meta">{notebooksCopy.picker.firstHint}</p>}
            <label className="msc-notebook-field">
              <span>{notebooksCopy.picker.notebookName}</span>
              <input className="msc-input" value={name} maxLength={30} onChange={(event) => { setName(event.target.value); setError(""); }} />
            </label>
            <fieldset className="msc-cover-picker">
              <legend>{notebooksCopy.picker.cover}</legend>
              {NOTEBOOK_COVERS.map((option) => (
                <label key={option} className={`msc-cover-choice${cover === option ? " is-selected" : ""}`}>
                  <input type="radio" name="notebook-picker-cover" value={option} checked={cover === option} onChange={() => setCover(option)} />
                  <span className={`msc-notebook-picker-swatch cover-${option}`} aria-hidden="true" />
                  <span>{notebooksCopy.editor.coverNames[option]}</span>
                </label>
              ))}
            </fieldset>
          </section>
        ) : (
          <>
            <fieldset className="msc-notebook-picker-books">
              <legend>{notebooksCopy.picker.selectNotebook}</legend>
              {notebooks.slice().sort((a, b) => a.sortOrder - b.sortOrder).map((book) => (
                <button
                  key={book.id}
                  type="button"
                  className={`msc-notebook-picker-book${book.id === selectedId ? " is-selected" : ""}`}
                  aria-pressed={book.id === selectedId}
                  onClick={() => { setSelectedId(book.id); setSectionId(""); }}
                >
                  <span className={`msc-notebook-picker-swatch cover-${displayNotebookCover(book.cover)}`} aria-hidden="true" />
                  <span>{book.name}</span>
                </button>
              ))}
            </fieldset>
            <button type="button" className="msc-btn msc-btn-text" onClick={() => setCreating(true)}>{notebooksCopy.picker.newNotebook}</button>
            <label className="msc-notebook-field">
              <span>{notebooksCopy.picker.selectSection}</span>
              <select className="msc-input" value={sectionId} onChange={(event) => setSectionId(event.target.value)}>
                <option value="">{notebooksCopy.picker.noSection}</option>
                {selectedBook?.sections.slice().sort((a, b) => a.sortOrder - b.sortOrder).map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
              </select>
            </label>
          </>
        )}

        {request.includeReason !== false && <label className="msc-notebook-field">
          <span>{notebooksCopy.picker.selectReason}</span>
          <select className="msc-input" value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="">{notebooksCopy.picker.noReason}</option>
            {reasons.filter(Boolean).map((item) => <option key={item} value={item}>{displayTerm(item)}</option>)}
          </select>
        </label>}
        {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
        <div className="msc-notebook-modal-actions">
          <button type="button" className="msc-btn msc-btn-secondary" onClick={onCancel}>{notebooksCopy.actionMenu.cancel}</button>
          <button
            type="button"
            className="msc-btn msc-btn-primary"
            disabled={creating ? !name.trim() : !selectedBook}
            onClick={creating ? createAndConfirm : confirmExisting}
          >
            {creating ? notebooksCopy.picker.createAndSave : notebooksCopy.picker.saveInto(selectedBook?.name || "")}
          </button>
        </div>
      </div>
    </MotionLayer>
    </NotebookOverlay>
  );
}

export function NotebookSavedNotice({
  choice,
  onView,
  onDismiss,
}: {
  choice: NotebookPickerChoice;
  onView: (notebookId: string) => void;
  onDismiss: () => void;
}) {
  return (
    <div className="msc-notebook-saved-notice" role="status">
      <span>{notebooksCopy.picker.saved(choice.notebookName)}</span>
      <button type="button" className="msc-btn msc-btn-text" onClick={() => onView(choice.notebookId)}>{notebooksCopy.picker.view}</button>
      <button type="button" className="msc-btn msc-btn-icon" aria-label={notebooksCopy.picker.dismissNotice} onClick={onDismiss}>×</button>
    </div>
  );
}
