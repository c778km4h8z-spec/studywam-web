import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { MaterialPagesDocument, NotebookMaterial } from "../../shared/notebookMaterials.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";
import NotebookOverlay from "../notebooks/NotebookOverlay.tsx";
import { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import type { NotebookMaterialsApi } from "./materialsApi.ts";
import { openMaterialPdf, parseMaterialOutline, renderMaterialPdfPage } from "./pdfMaterials.ts";
import NotebookMaterialRecognition from "./NotebookMaterialRecognition.tsx";
import { awaitWithAbort } from "../auth/sessionRequest.ts";

export default function NotebookMaterialViewer({ material, createApi, writable, onClose, onUpdated, initialPage = 1 }: {
  material: NotebookMaterial; createApi: (signal: AbortSignal) => NotebookMaterialsApi; writable: boolean; onClose: () => void;
  onUpdated: (material: NotebookMaterial) => void; initialPage?: number;
}) {
  const request = useRef<{ controller: AbortController; api: NotebookMaterialsApi } | null>(null);
  const current = useRef({ writable, onUpdated, onClose });
  current.current = { writable, onUpdated, onClose };
  const renderTask = useRef<RenderTask | null>(null);
  const close = () => { request.current?.controller.abort(); renderTask.current?.cancel(); current.current.onClose(); };
  const focus = useModalFocus<HTMLDivElement>(true, close);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pageHost = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<MaterialPagesDocument | null>(null);
  const [page, setPage] = useState(Math.min(material.pageCount, Math.max(1, initialPage)));
  const [originalUrl, setOriginalUrl] = useState("");
  const [originalBlob, setOriginalBlob] = useState<Blob | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [editingOutline, setEditingOutline] = useState(false);
  const outlineEditing = useRef(editingOutline); outlineEditing.current = editingOutline;
  const [outlineText, setOutlineText] = useState("");
  const [saving, setSaving] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => { if (!writable) setEditingOutline(false); }, [writable]);

  useEffect(() => {
    const controller = new AbortController();
    const run = { controller, api: createApi(controller.signal) };
    request.current = run;
    let document: PDFDocumentProxy | null = null;
    let url = "";
    setPdf(null); setPages(null); setOriginalUrl(""); setOriginalBlob(null); setNote(""); setError(""); setLoaded(false);
    void (async () => {
      const [blob, data] = await Promise.all([awaitWithAbort(run.api.original(material.id), controller.signal), awaitWithAbort(run.api.pages(material.id), controller.signal).catch(cause => {
        if (cause?.reason === "material_incomplete") return null;
        throw cause;
      })]);
      controller.signal.throwIfAborted();
      setOriginalBlob(material.kind === "image" ? blob : null);
      setPages(data);
      setOutlineText((data?.outline || material.outline).map(row => `${row.title} | ${row.fromPage}-${row.toPage}`).join("\n"));
      if (material.kind === "pdf") {
        document = await openMaterialPdf(blob, controller.signal);
        controller.signal.throwIfAborted(); setPdf(document);
      } else if (material.kind === "image") { url = URL.createObjectURL(blob); setOriginalUrl(url); }
      else { const text = await awaitWithAbort(blob.text(), controller.signal); controller.signal.throwIfAborted(); setNote(text); }
      setLoaded(true);
    })().catch(cause => { if (!controller.signal.aborted && request.current === run) setError(cause instanceof Error ? cause.message : copy.requestFailed); });
    return () => { controller.abort(); if (request.current === run) request.current = null; if (url) URL.revokeObjectURL(url); if (document) void document.loadingTask.destroy().catch(() => {}); };
  }, [createApi, material.id, retryKey]);

  useEffect(() => {
    const run = request.current;
    if (!pdf || !canvas.current || !pageHost.current || !run || run.controller.signal.aborted) return;
    let active = true;
    let task: RenderTask | null = null;
    const currentCanvas = canvas.current;
    const width = Math.min(760, Math.max(120, pageHost.current.clientWidth - 16));
    void awaitWithAbort(pdf.getPage(page), run.controller.signal).then(async p => {
      if (!active || run.controller.signal.aborted) { p.cleanup(); return; }
      try { task = renderMaterialPdfPage(p, currentCanvas, width); renderTask.current = task; await awaitWithAbort(task.promise, run.controller.signal); }
      finally { p.cleanup(); if (renderTask.current === task) renderTask.current = null; }
    }).catch(cause => { if (active && !run.controller.signal.aborted && cause?.name !== "RenderingCancelledException") setError(copy.requestFailed); });
    return () => { active = false; task?.cancel(); if (renderTask.current === task) renderTask.current = null; };
  }, [pdf, page]);

  const savingRef = useRef(false);
  const saveOutline = async () => {
    const run = request.current;
    if (!pages || !current.current.writable || !run || run.controller.signal.aborted || savingRef.current) return;
    savingRef.current = true; setSaving(true); setError("");
    try {
      const updated = { ...pages, outline: parseMaterialOutline(outlineText, material.pageCount), outlineSource: "manual" as const };
      const result = await awaitWithAbort(run.api.uploadPages(material, updated), run.controller.signal);
      if (request.current !== run || run.controller.signal.aborted || !current.current.writable) return;
      setPages({ ...updated, revision: result.material.pagesHash || "" }); current.current.onUpdated(result.material); setEditingOutline(false);
    } catch (cause) { if (request.current === run && !run.controller.signal.aborted) setError(cause instanceof Error ? cause.message : copy.requestFailed); }
    finally { savingRef.current = false; if (request.current === run && !run.controller.signal.aborted) setSaving(false); }
  };

  return <NotebookOverlay><MotionLayer className="msc-notebook-modal-layer msc-material-modal-layer">
    <button type="button" className="msc-notebook-modal-backdrop" onClick={close} aria-label={copy.close} />
    <div ref={focus} className="msc-notebook-modal msc-material-viewer" role="dialog" aria-modal="true" aria-label={material.title} tabIndex={-1}>
      <header><h2>{material.title}</h2><button type="button" className="msc-btn msc-btn-secondary" onClick={close}>{copy.close}</button></header>
      {error && <div role="alert"><p>{error}</p><button type="button" className="msc-btn msc-btn-secondary" onClick={() => setRetryKey(k => k + 1)}>{copy.retry}</button></div>}
      {!loaded && !error && <p role="status">{copy.loading}</p>}
      {material.kind === "pdf" && <nav className="msc-material-pagination" aria-label={copy.jumpPage}>
        <button type="button" className="msc-btn msc-btn-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{copy.previous}</button>
        <label><span className="msc-meta">{copy.pageNumber(page, material.pageCount)}</span><input className="msc-input" aria-label={copy.jumpPage} type="number" min={1} max={material.pageCount} value={page} onChange={e => { const next = Number(e.target.value); if (Number.isSafeInteger(next) && next >= 1 && next <= material.pageCount) setPage(next); }} /></label>
        <button type="button" className="msc-btn msc-btn-secondary" disabled={page >= material.pageCount} onClick={() => setPage(p => p + 1)}>{copy.next}</button>
      </nav>}
      <div className="msc-material-page" ref={pageHost}>
        {material.kind === "pdf" && <canvas ref={canvas} aria-label={copy.pageNumber(page, material.pageCount)} />}
        {originalUrl && <img src={originalUrl} alt={material.title} />}
        {material.kind === "note" && loaded && <pre>{note}</pre>}
      </div>
      {loaded && pages && material.kind !== "note" && <NotebookMaterialRecognition key={material.id} material={material} pages={pages} pdf={pdf}
        image={material.kind === "image" ? originalBlob : null} writable={writable} signal={request.current?.controller.signal} onSaved={async signal => {
          const run = request.current;
          if (!run || run.controller.signal.aborted || signal.aborted) return;
          const scope = AbortSignal.any([signal, run.controller.signal]);
          const api = createApi(scope);
          const [updated, list] = await awaitWithAbort(Promise.all([api.pages(material.id), api.list(material.notebookId)]), scope);
          if (request.current !== run || scope.aborted) return;
          setPages(updated);
          const refreshed = list.materials.find(row => row.id === material.id); if (refreshed) current.current.onUpdated(refreshed);
          if (!outlineEditing.current) setOutlineText(updated.outline.map(row => `${row.title} | ${row.fromPage}-${row.toPage}`).join("\n"));
        }} />}
      {pages && material.kind === "pdf" && <section className="msc-material-outline">
        <h3>{copy.outline}</h3>
        {editingOutline ? <><label><span className="msc-meta">{copy.outlineHint}</span><textarea className="msc-input" value={outlineText} onChange={e => setOutlineText(e.target.value)} rows={5} /></label>
          <div className="msc-material-actions"><button type="button" className="msc-btn msc-btn-primary" disabled={saving} onClick={() => void saveOutline()}>{copy.saveOutline}</button><button type="button" className="msc-btn msc-btn-secondary" disabled={saving} onClick={() => setEditingOutline(false)}>{copy.cancel}</button></div></>
          : <><ul>{pages.outline.map((row, i) => <li key={`${row.fromPage}-${i}`}><button type="button" className="msc-btn msc-btn-text" onClick={() => setPage(row.fromPage)}>{row.title}</button><span className="msc-meta">{copy.pageNumber(row.fromPage, material.pageCount)}</span></li>)}</ul>
            {writable && <button type="button" className="msc-btn msc-btn-secondary" onClick={() => setEditingOutline(true)}>{copy.editOutline}</button>}</>}
      </section>}
    </div>
  </MotionLayer></NotebookOverlay>;
}
