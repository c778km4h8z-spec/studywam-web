import { useCallback, useEffect, useRef, useState } from "react";
import { contentHash } from "../../shared/conversationCloud.ts";
import { NOTEBOOK_MATERIAL_LIMITS, type MaterialPagesDocument, type MaterialQuota, type NotebookMaterial } from "../../shared/notebookMaterials.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { readImageAsCompressedBase64 } from "../images/imageCompression.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";
import Presence from "../ui/Presence.tsx";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import { createNotebookMaterialsApi, type NotebookMaterialsApi } from "./materialsApi.ts";
import { extractMaterialPdf } from "./pdfMaterials.ts";
import NotebookMaterialViewer from "./NotebookMaterialViewer.tsx";
import "./notebookMaterials.css";

type PanelProps = { notebook: Notebook; writable: boolean };
/** Actor/book keys discard the old visible list before effects run for the new actor. */
export default function NotebookMaterialPanel(props: PanelProps) {
  const { user } = useAuth();
  return <MaterialPanelState key={`${user?.id || ""}/${props.notebook.id}`} {...props} ownerId={user?.id || ""} />;
}
function MaterialPanelState({ notebook, writable, ownerId }: PanelProps & { ownerId: string }) {
  const { user, accessToken, refreshSession, clearSession } = useAuth();
  const lifetime = useRef<AbortController | null>(null);
  if (!lifetime.current) lifetime.current = new AbortController();
  const operation = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const [materials, setMaterials] = useState<NotebookMaterial[]>([]);
  const [quota, setQuota] = useState<MaterialQuota | null>(null);
  const [serverWritable, setServerWritable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [writingNote, setWritingNote] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [selected, setSelected] = useState<NotebookMaterial | null>(null);
  const [removeId, setRemoveId] = useState("");
  const current = useRef({ ownerId: user?.id || "", notebook, writable, serverWritable, accessToken, refreshSession, clearSession });
  current.current = { ownerId: user?.id || "", notebook, writable, serverWritable, accessToken, refreshSession, clearSession };
  const canWrite = writable && serverWritable;
  const createApi = useCallback((signal: AbortSignal): NotebookMaterialsApi => {
    const auth = current.current;
    return createNotebookMaterialsApi({ accessToken: auth.accessToken, getSession: auth.refreshSession, onAuthFailure: auth.clearSession,
      ownerId, currentOwnerId: () => current.current.ownerId, signal: AbortSignal.any([signal, lifetime.current!.signal]) });
  }, [ownerId]);
  const load = useCallback(async () => {
    const stop = lifetime.current!;
    const request = ++generation.current;
    setLoading(true);
    try {
      const result = await createApi(stop.signal).list(notebook.id);
      if (request !== generation.current || stop.signal.aborted || current.current.ownerId !== ownerId) return;
      setMaterials(result.materials); setQuota(result.quota); setServerWritable(result.writable === true);
    } catch (cause) { if (request === generation.current && !stop.signal.aborted) setError(cause instanceof Error ? cause.message : copy.requestFailed); }
    finally { if (request === generation.current && !stop.signal.aborted) setLoading(false); }
  }, [createApi, notebook.id, ownerId]);
  useEffect(() => {
    if (lifetime.current!.signal.aborted) lifetime.current = new AbortController();
    void load();
    return () => { generation.current++; lifetime.current?.abort(); operation.current?.abort(); };
  }, [load]);
  const cancelWrite = () => { operation.current?.abort(); operation.current = null; setBusy(false); setProgress(null); };
  useEffect(() => {
    if (!canWrite) { operation.current?.abort(); operation.current = null; setBusy(false); setProgress(null); setWritingNote(false); setRemoveId(""); }
  }, [canWrite]);
  const assertWriting = (signal: AbortSignal) => {
    signal.throwIfAborted(); lifetime.current!.signal.throwIfAborted();
    if (current.current.ownerId !== ownerId || current.current.notebook.id !== notebook.id) throw Object.assign(new Error(copy.actorChanged), { name: "AbortError" });
    if (!current.current.writable || !current.current.serverWritable) throw new Error(copy.retained);
  };
  const write = async (task: (api: NotebookMaterialsApi, signal: AbortSignal) => Promise<void>) => {
    if (operation.current || !canWrite) return;
    const stop = new AbortController(); operation.current = stop;
    setBusy(true); setError(""); setNotice(""); setProgress(null);
    try { assertWriting(stop.signal); await task(createApi(stop.signal), stop.signal); }
    catch (cause) { if (!stop.signal.aborted && !lifetime.current!.signal.aborted) setError(cause instanceof Error ? cause.message : copy.requestFailed); }
    finally { if (operation.current === stop) { operation.current = null; if (!lifetime.current!.signal.aborted) { setBusy(false); setProgress(null); } } }
  };
  const uploaded = async (api: NotebookMaterialsApi, signal: AbortSignal, blob: Blob, name: string, kind: "note" | "pdf" | "image", document: MaterialPagesDocument) => {
    const bytes = await awaitWithAbort(blob.arrayBuffer(), signal);
    const sha256 = await awaitWithAbort(contentHash(new Uint8Array(bytes)), signal);
    assertWriting(signal);
    if (sectionId && !current.current.notebook.sections.some(section => section.id === sectionId)) throw new Error(copy.invalidFile);
    const prepared = await awaitWithAbort(api.prepare({ notebookId: notebook.id, sectionId: sectionId || null, kind, title: Array.from(name.trim()).slice(0, 60).join(""),
      byteSize: blob.size, pageCount: document.pages.length, sha256, contentType: blob.type }), signal);
    assertWriting(signal);
    if (prepared.duplicate && prepared.material.hasPages && ["ready", "uploaded", "extracting", "failed"].includes(prepared.material.status)) { setNotice(copy.duplicate); return; }
    await awaitWithAbort(api.uploadOriginal(prepared.material, blob), signal);
    assertWriting(signal);
    const result = await awaitWithAbort(api.uploadPages(prepared.material, document), signal);
    assertWriting(signal);
    const pending = document.pages.filter(page => page.status === "pending").length;
    setNotice(pending ? copy.scanPending(pending) : "");
    setMaterials(items => [...items.filter(item => item.id !== result.material.id), result.material]);
  };
  const uploadFile = (file: File) => write(async (api, signal) => {
    if (!file.size || file.size > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes) throw new Error(copy.invalidFile);
    if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      const pdf = new Blob([file], { type: "application/pdf" });
      const pages = await extractMaterialPdf(pdf, { signal, progress: (done, total) => { assertWriting(signal); setProgress({ done, total }); } });
      assertWriting(signal); await uploaded(api, signal, pdf, file.name, "pdf", pages);
    } else if (["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      const compressed = await awaitWithAbort(readImageAsCompressedBase64(file), signal);
      assertWriting(signal);
      await uploaded(api, signal, compressed.blob, file.name, "image", { version: 1, pages: [{ page: 1, text: "", source: "scan", status: "pending" }], outline: [] });
    } else throw new Error(copy.invalidFile);
    assertWriting(signal); await load();
  });
  const saveNote = () => {
    if (!title.trim() || !text.trim()) return;
    return write(async (api, signal) => {
      if (text.length > NOTEBOOK_MATERIAL_LIMITS.maxPageTextChars) throw new Error(copy.textTooLong);
      await uploaded(api, signal, new Blob([text], { type: "text/plain" }), title, "note", { version: 1, pages: [{ page: 1, text, source: "text", status: "ready" }], outline: [] });
      assertWriting(signal); setWritingNote(false); setTitle(""); setText(""); await load();
    });
  };
  const remove = (material: NotebookMaterial) => write(async (api, signal) => {
    await awaitWithAbort(api.delete(material.id), signal); assertWriting(signal); setRemoveId(""); await load();
  });

  return <section className="msc-material-panel" aria-label={copy.title}>
    <header><h2>{copy.title}</h2>{quota && <span className="msc-meta">{copy.quota(quota.byteTotal, quota.byteLimit)}</span>}</header>
    <p className="msc-meta">{copy.privacy}</p>
    {(!writable || !loading && !serverWritable) && <p className="msc-material-retained">{copy.retained}</p>}
    {canWrite && <div className="msc-material-actions">
      <label className={`msc-btn msc-btn-primary${busy ? " is-disabled" : ""}`} role="button" tabIndex={busy ? -1 : 0} aria-disabled={busy || undefined} onKeyDown={activateHiddenFileInput}>
        {copy.addFile}
        <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="msc-visually-hidden" tabIndex={-1} disabled={busy}
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void uploadFile(file); }} />
      </label>
      <button type="button" className="msc-btn msc-btn-secondary" disabled={busy} onClick={() => setWritingNote(true)}>{copy.addNote}</button>
    </div>}
    {writingNote && canWrite && <form className="msc-material-note-form" onSubmit={e => { e.preventDefault(); void saveNote(); }}>
      <label>{copy.noteTitle}<input className="msc-input" value={title} maxLength={60} onChange={e => setTitle(e.target.value)} disabled={busy} /></label>
      <label>{copy.noteBody}<textarea className="msc-input" value={text} maxLength={NOTEBOOK_MATERIAL_LIMITS.maxPageTextChars} rows={7} onChange={e => setText(e.target.value)} disabled={busy} /></label>
      <label>{copy.chapter}<select className="msc-input" value={sectionId} onChange={e => setSectionId(e.target.value)} disabled={busy}><option value="">{copy.noChapter}</option>{notebook.sections.map(section => <option key={section.id} value={section.id}>{section.name}</option>)}</select></label>
      <div className="msc-material-actions"><button type="submit" className="msc-btn msc-btn-primary" disabled={busy || !title.trim() || !text.trim()}>{copy.save}</button><button type="button" className="msc-btn msc-btn-secondary" onClick={() => { cancelWrite(); setWritingNote(false); }}>{copy.cancel}</button></div>
    </form>}
    {busy && <div className="msc-material-progress"><div role="status">{progress ? <><span>{copy.readPage(progress.done, progress.total)}</span><progress value={progress.done} max={progress.total} /></> : copy.saving}</div><button type="button" className="msc-btn msc-btn-secondary" onClick={cancelWrite}>{copy.cancel}</button></div>}
    {notice && <p role="status">{notice}</p>}
    {error && <div role="alert"><p>{error}</p><button type="button" className="msc-btn msc-btn-secondary" disabled={busy} onClick={() => { setError(""); void load(); }}>{copy.retry}</button></div>}
    {loading && !materials.length ? <p role="status">{copy.loading}</p> : !materials.length && !error && <p className="msc-empty">{copy.empty}</p>}
    <ul className="msc-material-list">{materials.map(material => <li key={material.id}>
      <div><button type="button" className="msc-btn msc-btn-text msc-material-title" aria-label={copy.open(material.title)} disabled={busy || material.status === "pending" || material.status === "deleting"} onClick={() => setSelected(material)}>{material.title}</button>
        <span className="msc-meta">{copy.pageCount(material.pageCount)} · {copy.status[material.status]}{material.sectionId && notebook.sections.find(section => section.id === material.sectionId) ? ` · ${notebook.sections.find(section => section.id === material.sectionId)?.name}` : ""}</span></div>
      {canWrite && (removeId === material.id ? <div className="msc-material-remove"><p>{copy.confirmRemove(material.title)}</p><div className="msc-material-actions"><button type="button" className="msc-btn msc-btn-danger" disabled={busy} onClick={() => void remove(material)}>{copy.remove}</button><button type="button" className="msc-btn msc-btn-secondary" disabled={busy} onClick={() => setRemoveId("")}>{copy.cancel}</button></div></div>
        : <button type="button" className="msc-btn msc-btn-secondary" disabled={busy} onClick={() => setRemoveId(material.id)}>{copy.remove}</button>)}
    </li>)}</ul>
    <Presence durationToken="--dur-fast">{selected && <NotebookMaterialViewer key={selected.id} material={selected} createApi={createApi} writable={canWrite} onClose={() => setSelected(null)} onUpdated={updated => { setSelected(updated); setMaterials(items => items.map(item => item.id === updated.id ? updated : item)); }} />}</Presence>
  </section>;
}
