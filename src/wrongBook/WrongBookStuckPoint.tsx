import { paperUiCopy } from "../copy/paperUi.ts";
import { useState } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import MathText from "../ui/MathText.tsx";
import {
  hasReliableAiStuckEvidence,
  normalizeStuckPoint,
  visibleStuckPoint,
} from "../study/stuckPoint.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { uiCopy } from "../copy/ui.ts";

type Entry = {
  id: string;
  stuckPoint?: unknown;
};

type Props = {
  entry: Entry;
  onSave: (entryId: string, text: string) => Promise<void> | void;
  onConfirm?: (entryId: string) => void;
  onClear?: (entryId: string) => void;
  mode?: "all" | "display" | "controls";
};

export default function WrongBookStuckPoint({ entry, onSave, onConfirm, onClear, mode = "all" }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const raw = normalizeStuckPoint(entry.stuckPoint);
  const point = visibleStuckPoint(entry.stuckPoint);
  const sourceLabel = point?.source === "student"
    ? wrongBookCopy.pointByYou
    : point?.confirmed
      ? wrongBookCopy.pointConfirmed
      : wrongBookCopy.pointAi;
  const showDisplay = mode !== "controls";
  const showControls = mode !== "display";

  const beginEdit = () => {
    setDraft(point?.text || "");
    setError("");
    setEditing(true);
  };

  const save = async () => {
    setError("");
    try {
      await onSave(entry.id, draft);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : paperUiCopy.savePointFailed);
    }
  };

  return (
    <>
      {showDisplay && point && (
        <div className="msc-entry-stuck-point" role="note">
          {mode === "display" && <svg className="msc-notebook-stuck-node" viewBox="0 0 11 11" aria-hidden="true"><circle cx="5.5" cy="5.5" r="4.25" fill="none" stroke="currentColor" strokeWidth="2.5" /></svg>}
          <span className="msc-entry-stuck-point-label">{mode === "display" ? notebooksCopy.notebook.stuckSummary : paperUiCopy.pointLabel}</span>
          <MathText text={point.text} />
          <span className={mode === "display" ? "msc-visually-hidden" : "msc-meta"}>{sourceLabel}</span>
        </div>
      )}
      {showDisplay && raw?.source === "ai"
        && !raw.cleared
        && !hasReliableAiStuckEvidence(raw)
        && !point && (
          <div className="msc-meta" role="note">{paperUiCopy.oldEvidence}</div>
        )}
      {showControls && editing && (
        <div className="msc-entry-stuck-point-editor">
          <label htmlFor={`stuck-point-${entry.id}`}>{paperUiCopy.pointInput}</label>
          <textarea
            id={`stuck-point-${entry.id}`}
            className="msc-input"
            rows={2}
            maxLength={240}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={wrongBookCopy.pointPlaceholder}
          />
          {error && <p className="msc-form-error" role="alert">{error}</p>}
          <div className="msc-classification-actions">
            <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={save}>{paperUiCopy.savePoint}</button>
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => setEditing(false)}>{uiCopy.cancel}</button>
          </div>
        </div>
      )}
      {showControls && !editing && (
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={beginEdit}>
          {point ? paperUiCopy.editPoint : paperUiCopy.recordPoint}
        </button>
      )}
      {showControls && point?.source === "ai" && !point.confirmed && (
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => onConfirm?.(entry.id)}>{paperUiCopy.confirmPoint}</button>
      )}
      {showControls && point && (
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => onClear?.(entry.id)}>{paperUiCopy.clearPoint}</button>
      )}
    </>
  );
}
