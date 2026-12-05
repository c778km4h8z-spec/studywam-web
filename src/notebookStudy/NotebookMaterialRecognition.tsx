import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { MaterialPagesDocument, NotebookMaterial } from "../../shared/notebookMaterials.ts";
import { MATERIAL_RECOGNITION_LIMITS } from "../../shared/notebookMaterialRecognition.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { notebookRecognitionCopy as copy } from "../copy/notebookMaterialRecognition.ts";
import { createMaterialRecognitionApi } from "./materialRecognitionApi.ts";
import { prepareRecognitionImage } from "./materialRecognitionImages.ts";
import { availableRecognitionPages, createMaterialRecognitionSession, recognitionJobCanResume, retryableRecognitionPages, visibleRecognitionJobs,
  type MaterialRecognitionSession, type RecognitionSessionState } from "./materialRecognitionSession.ts";
import "./notebookMaterialRecognition.css";

type RecognitionPanelProps = {
  material: NotebookMaterial; pages: MaterialPagesDocument; pdf: PDFDocumentProxy | null; image: Blob | null;
  writable: boolean; signal?: AbortSignal; onSaved: (signal: AbortSignal) => void | Promise<void>;
};
export default function NotebookMaterialRecognition(props: RecognitionPanelProps) {
  const { user } = useAuth();
  return <RecognitionSurface key={`${user?.id || ""}/${props.material.id}`} {...props} />;
}
function RecognitionSurface({ material, pages, pdf, image, writable, signal, onSaved }: RecognitionPanelProps) {
  const { user, accessToken, refreshSession, clearSession } = useAuth();
  const identity = `${user?.id || ""}/${material.id}`;
  const current = useRef({ ownerId: user?.id || "", accessToken, refreshSession, clearSession, pdf, image, onSaved });
  current.current = { ownerId: user?.id || "", accessToken, refreshSession, clearSession, pdf, image, onSaved };
  const session = useRef<MaterialRecognitionSession | null>(null);
  const [state, setState] = useState<RecognitionSessionState>({ jobs: [], estimate: null, busy: false, loading: true, error: "" });
  const available = useMemo(() => availableRecognitionPages(pages, state.jobs), [pages, state.jobs]);
  const [selected, setSelected] = useState<number[]>(() => available.slice(0, MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob));
  const [allHistory, setAllHistory] = useState(false);
  const availableKey = available.join(",");
  useEffect(() => {
    const remaining = selected.filter(page => available.includes(page));
    const next = remaining.length ? remaining : available.slice(0, MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob);
    if (next.length !== selected.length || next.some((page, index) => page !== selected[index])) {
      session.current?.clearEstimate(); setSelected(next);
    }
  }, [availableKey]);
  useEffect(() => {
    const ownerId = user?.id || "";
    const controller = createMaterialRecognitionSession({ materialId: material.id,
      getApi: requestSignal => createMaterialRecognitionApi(() => ({ ownerId, currentOwnerId: () => current.current.ownerId, accessToken: current.current.accessToken, getSession: current.current.refreshSession,
        onAuthFailure: current.current.clearSession, signal: signal ? AbortSignal.any([signal, requestSignal]) : requestSignal })),
      renderPage: (page, requestSignal) => prepareRecognitionImage({ pdf: current.current.pdf, image: current.current.image, page, signal: signal ? AbortSignal.any([signal, requestSignal]) : requestSignal }),
      onState: setState, onSaved: signal => current.current.onSaved(signal),
    });
    const cancel = () => controller.dispose();
    if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
    session.current = controller;
    setState(controller.getState());
    void controller.refresh();
    return () => { signal?.removeEventListener("abort", cancel); controller.dispose(); if (session.current === controller) session.current = null; };
  }, [identity, writable, signal]);

  const choose = (page: number, checked: boolean) => {
    session.current?.clearEstimate();
    setSelected(previous => checked ? [...previous, page].sort((a, b) => a - b) : previous.filter(value => value !== page));
  };
  const history = state.jobs.filter(job => job.approved || job.id !== state.estimate?.job.id);
  const visibleJobs = visibleRecognitionJobs(history, allHistory);
  return <section className="msc-material-recognition" aria-label={copy.recognize} aria-busy={state.busy || state.loading}>
    <h3>{copy.recognize}</h3>
    {state.loading && <p role="status">{copy.loading}</p>}
    {state.error && <p role="alert">{state.error}</p>}
    {writable && <>
      <p className="msc-meta">{copy.selectionLimit(MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob)}</p>
      {available.length ? <fieldset className="msc-recognition-pages" disabled={state.busy || state.loading}>
        <legend>{copy.selectPages}</legend>
        {available.map(page => <label key={page}><input type="checkbox" checked={selected.includes(page)}
          disabled={!selected.includes(page) && selected.length >= MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob}
          onChange={event => choose(page, event.target.checked)} />{copy.page(page)}</label>)}
      </fieldset> : <p className="msc-meta">{copy.noPending}</p>}
      <div className="msc-recognition-actions"><span className="msc-meta">{copy.selection(selected.length)}</span>
        <button type="button" className="msc-btn msc-btn-secondary" disabled={state.busy || state.loading || !selected.length}
          onClick={() => void session.current?.estimate(selected)}>{state.estimate ? copy.reviewAgain : copy.recognize}</button></div>
      {state.estimate && <div className="msc-recognition-approval">
        <h4>{copy.title}</h4><p>{copy.estimate(state.estimate.job.totalPages, state.estimate.job.estimatedCredits)}</p><p className="msc-meta">{state.estimate.job.estimatedCredits === 0 ? copy.chargingSkipped : copy.charging}</p>
        <div className="msc-recognition-actions"><button type="button" className="msc-btn msc-btn-primary" disabled={state.busy}
          onClick={() => void session.current?.confirm()}>{copy.confirm}</button>
          <button type="button" className="msc-btn msc-btn-secondary" disabled={state.busy} onClick={() => session.current?.clearEstimate()}>{copy.cancel}</button></div>
      </div>}
    </>}
    <div className="msc-recognition-jobs">{visibleJobs.map(job => {
      const retries = retryableRecognitionPages(job).slice(0, MATERIAL_RECOGNITION_LIMITS.maxPagesPerJob);
      const savedSources = job.pages.filter(page => page.hasSource).length;
      return <details key={job.id} open={recognitionJobCanResume(job) || job.unknownPages > 0}>
        <summary>{job.approved ? copy.progress(job.completedPages, job.totalPages) : copy.awaitingApproval}</summary>
        {job.approved && <><progress value={job.completedPages} max={job.totalPages} aria-label={copy.progress(job.completedPages, job.totalPages)} />
          <p className="msc-meta">{copy.uploading(savedSources, job.totalPages)}</p><p className="msc-meta">{copy.charged(job.chargedCredits)}</p></>}
        {job.unknownPages > 0 && <p role="status">{copy.unknown} {job.estimatedCredits === 0 ? copy.unknownSkipped : copy.unknownHold}</p>}
        {job.failedPages > 0 && <p className="msc-meta">{copy.failed(job.failedPages)}</p>}
        <ul>{job.pages.map(page => <li key={page.id}><span>{copy.page(page.page)}</span><span>{copy.status[page.status]}</span>
          <span className="msc-meta">{page.hasSource ? copy.readySource : copy.waitingSource}</span></li>)}</ul>
        {writable && <div className="msc-recognition-actions">
          {recognitionJobCanResume(job) && <button type="button" className="msc-btn msc-btn-secondary" disabled={state.busy}
            onClick={() => void session.current?.resume(job.id)}>{copy.resume}</button>}
          {retries.length > 0 && <button type="button" className="msc-btn msc-btn-secondary" disabled={state.busy}
            onClick={() => { setSelected(retries); void session.current?.estimate(retries); }}>{copy.retry}</button>}
        </div>}
      </details>;
    })}</div>
    {(allHistory || visibleJobs.length < history.length) && <button type="button" className="msc-btn msc-btn-text" onClick={() => setAllHistory(value => !value)}>
      {allHistory ? copy.hideHistory : copy.showHistory(history.length - visibleJobs.length)}</button>}
    <button type="button" className="msc-btn msc-btn-text" disabled={state.busy || state.loading} onClick={() => void session.current?.refresh()}>{copy.refresh}</button>
  </section>;
}
