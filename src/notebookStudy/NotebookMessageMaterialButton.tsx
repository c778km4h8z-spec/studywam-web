import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";
import { createNotebookMaterialsApi } from "./materialsApi.ts";
import { notebookMessageImages, saveNotebookMessageMaterial, NotebookMessageMaterialError, type NotebookMessageImage } from "./notebookMessageMaterial.ts";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import "./notebookMessageMaterial.css";

type MessageMaterialProps = { notebookId: string; sectionId?: string | null; message: Record<string, unknown>; writable: boolean };
export default function NotebookMessageMaterialButton(props: MessageMaterialProps) {
  const { user } = useAuth();
  if (!props.writable || props.message.role !== "user" || typeof props.message.id !== "string" || !notebookMessageImages(props.message).hasImages) return null;
  return <MessageMaterialEditor key={`${user?.id || ""}/${props.notebookId}/${props.message.id}`} {...props} />;
}
function MessageMaterialEditor({ notebookId, sectionId, message, writable }: MessageMaterialProps) {
  const { user, accessToken, refreshSession, clearSession } = useAuth();
  const credentials = useRef({ ownerId: user?.id || "", writable, accessToken, refreshSession, clearSession });
  credentials.current = { ownerId: user?.id || "", writable, accessToken, refreshSession, clearSession };
  const source = notebookMessageImages(message);
  const [open, setOpen] = useState(false), [selected, setSelected] = useState(0), [title, setTitle] = useState(copy.messageImageTitle(1));
  const [localImage, setLocalImage] = useState<Blob | null>(null), [previews, setPreviews] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  useEffect(() => { epoch.current++; return () => { epoch.current++; controller.current?.abort(); }; }, []);
  useEffect(() => {
    if (!open) return;
    const urls: string[] = [];
    const images: NotebookMessageImage[] = localImage ? [{ kind: "blob", blob: localImage }] : source.images;
    setPreviews(images.map(image => { if (image.kind !== "blob") return image.url; const url = URL.createObjectURL(image.blob); urls.push(url); return url; }));
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [open, localImage, message]);
  const close = () => { controller.current?.abort(); epoch.current++; setPreviews([]); setOpen(false); setBusy(false); setError(""); };
  const save = async () => {
    const image = localImage ? { kind: "blob" as const, blob: localImage } : source.images[selected];
    if (!image || !title.trim() || busy || !credentials.current.writable || !credentials.current.ownerId) return;
    controller.current?.abort(); const stop = new AbortController(); controller.current = stop;
    const current = ++epoch.current;
    setBusy(true); setError(""); setNotice("");
    const auth = credentials.current;
    const api = createNotebookMaterialsApi({ ownerId: auth.ownerId, currentOwnerId: () => credentials.current.ownerId, accessToken: auth.accessToken, getSession: auth.refreshSession, onAuthFailure: auth.clearSession, signal: stop.signal });
    try {
      const result = await saveNotebookMessageMaterial({ api, notebookId, sectionId, source: image, title, consent: true, signal: stop.signal });
      if (current === epoch.current && !stop.signal.aborted) { setNotice(result.duplicate ? copy.duplicate : copy.messageImageSaved); setPreviews([]); setOpen(false); }
    } catch (cause) {
      const failure = cause as { status?: number; message?: string };
      if (current === epoch.current && !stop.signal.aborted) setError(cause instanceof NotebookMessageMaterialError || typeof failure.status === "number" && failure.message
        ? failure.message || copy.requestFailed : copy.requestFailed);
    }
    finally { if (current === epoch.current && !stop.signal.aborted) setBusy(false); }
  };
  const showLocalChoice = source.unavailable || Boolean(localImage) || error === copy.messageImageUnavailable;
  return <div className="msc-message-material">
    <button type="button" className="msc-btn msc-btn-text msc-btn-sm" disabled={busy} onClick={() => { setPreviews([]); setOpen(true); setNotice(""); }}>{copy.saveMessageImage}</button>
    {notice && <p role="status" className="msc-meta">{notice}</p>}
    {open && <form className="msc-message-material-editor" aria-label={copy.messageImageSelect} onSubmit={event => { event.preventDefault(); void save(); }}>
      {showLocalChoice && !localImage && <p className="msc-meta">{copy.messageImageUnavailable}</p>}
      <div className="msc-message-material-previews">{previews.map((url, index) => <label key={`${index}-${url.slice(-16)}`}>
        <input type="radio" name={`material-image-${message.id}`} checked={selected === index} disabled={busy} onChange={() => setSelected(index)} />
        <img src={url} alt={copy.messageImagePreview(index + 1)} />
      </label>)}</div>
      {showLocalChoice && <label className={`msc-btn msc-btn-secondary${busy ? " is-disabled" : ""}`} role="button" tabIndex={busy ? -1 : 0} aria-disabled={busy || undefined} onKeyDown={activateHiddenFileInput}>
        {copy.chooseLocalImage}
        <input type="file" accept="image/jpeg,image/png,image/webp" className="msc-visually-hidden" tabIndex={-1} disabled={busy}
          onChange={event => { const file = event.target.files?.[0]; if (file) { setLocalImage(file); setSelected(0); setError(""); } event.target.value = ""; }} />
      </label>}
      <label>{copy.messageImageTitleLabel}<input className="msc-input" value={title} disabled={busy} maxLength={60} onChange={event => setTitle(event.target.value)} /></label>
      <p className="msc-meta">{copy.messageImageConsent}</p>
      {error && <p role="alert">{error}</p>}
      <div className="msc-message-material-actions"><button type="submit" className="msc-btn msc-btn-secondary" disabled={busy || !previews.length || !title.trim()}>{busy ? copy.saving : copy.messageImageConfirm}</button>
        <button type="button" className="msc-btn msc-btn-text" onClick={close}>{copy.cancel}</button></div>
    </form>}
  </div>;
}
