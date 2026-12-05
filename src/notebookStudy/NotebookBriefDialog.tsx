import { useEffect, useRef, useState } from "react";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import NotebookStudyDialog from "./NotebookStudyDialog.tsx";
import useNotebookStudySettings from "./useNotebookStudySettings.ts";
import type { NotebookStudyRouteData } from "./types.ts";

export default function NotebookBriefDialog({ notebookId, study, onClose }: {
  notebookId: string; study: NotebookStudyRouteData; onClose: () => void;
}) {
  const settings = useNotebookStudySettings(study.ownerId, notebookId, study.requestOptions);
  const [brief, setBrief] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const closing = useRef(false);
  const close = () => { closing.current = true; onClose(); };
  const loadedBrief = settings.state.status === "ready" ? settings.state.result.settings?.brief || "" : "";
  useEffect(() => { setBrief(loadedBrief); }, [loadedBrief]);
  const writable = settings.state.status === "ready" && study.canStudy && settings.state.result.writable;
  const count = Array.from(brief).length;
  const save = async () => {
    if (saving || !writable) return;
    if (count > 500) { setError(copy.briefTooLong); return; }
    setSaving(true); setError("");
    try { if (await settings.save(brief) && !closing.current) close(); }
    catch (cause) { if (!closing.current) setError((cause as Error).message); }
    finally { if (!closing.current) setSaving(false); }
  };
  return <NotebookStudyDialog title={copy.briefTitle} onClose={close}>
    <p className="msc-meta">{copy.briefHint}</p>
    {settings.state.status === "loading" ? <p role="status">{copy.loading}</p> : settings.state.status === "error" ? <>
      <p className="msc-error-msg" role="status" aria-live="polite">{settings.state.message}</p>
      <button type="button" className="msc-btn msc-btn-secondary" onClick={() => void settings.reload()}>{copy.retry}</button>
      {settings.state.needsSync && <><p className="msc-meta">{copy.syncNeeded}</p>
        <button type="button" className="msc-btn msc-btn-secondary" onClick={study.onOpenBackup}>{copy.openBackup}</button></>}
    </> : <>
      {!writable && <p className="msc-meta">{copy.briefReadOnly}</p>}
      <label className="msc-notebook-field"><span>{copy.briefTitle}</span>
        <textarea className="msc-input msc-notebook-study-brief" aria-label={copy.briefLabel} placeholder={copy.briefPlaceholder}
          rows={5} value={brief} readOnly={!writable || saving} onChange={event => { setBrief(event.target.value); setError(""); }} />
      </label>
      <p className="msc-meta">{copy.briefCount(count)}</p>
    </>}
    {error && <p className="msc-error-msg" role="status" aria-live="polite">{error}</p>}
    {saving && <p className="msc-meta" role="status">{copy.briefSavingCloseHint}</p>}
    <div className="msc-notebook-modal-actions">
      <button type="button" className="msc-btn msc-btn-secondary" onClick={close}>{copy.close}</button>
      {writable && <button type="button" className="msc-btn msc-btn-primary" disabled={saving || count > 500 || brief === loadedBrief} onClick={() => void save()}>{saving ? copy.saving : copy.save}</button>}
    </div>
  </NotebookStudyDialog>;
}
