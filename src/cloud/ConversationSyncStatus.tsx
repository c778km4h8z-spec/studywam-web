import { useState } from "react";
import { useOptionalCloudSyncRuntime } from "./useCloudSyncController.tsx";
import { readConversationConflicts } from "./conversationStorage.ts";
import { cloudCopy } from "../copy/cloud.ts";

async function exportConflicts(ownerId: string) {
  const records = await readConversationConflicts(ownerId);
  const encode = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const exported = await Promise.all(records.map(async record => ({
    ...record,
    images: await Promise.all((record.images || []).map(async (image: any) => ({ id: image.id, dataUrl: await encode(image.blob) }))),
    sync: record.sync?.pending ? { ...record.sync, pending: { ...record.sync.pending, images: await Promise.all(record.sync.pending.images.map(async (image: any) => ({ hash: image.hash, dataUrl: await encode(image.blob) }))) } } : record.sync,
  })));
  const url = URL.createObjectURL(new Blob([JSON.stringify({ schemaVersion: 1, ownerId, conflicts: exported }, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url; link.download = "studywam-conversation-conflicts.json"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ConversationSyncStatus() {
  const cloud = useOptionalCloudSyncRuntime();
  const state = cloud?.conversationState;
  const [actionError, setActionError] = useState("");
  if (!state || state.phase === "disabled") return null;
  const message = state.phase === "saved"
    ? state.images ? cloudCopy.savedWithImages : cloudCopy.savedTextOnly
    : state.phase === "syncing" ? cloudCopy.syncing
    : state.phase === "pending" ? cloudCopy.pending
    : cloudCopy.partial;
  return <section aria-label={cloudCopy.sectionLabel} role="status">
    <p>{message}</p>
    <p className="msc-muted">{cloudCopy.noOverwrite}</p>
    {state.ownerId && <button type="button" onClick={() => { void exportConflicts(state.ownerId).catch((error: Error) => setActionError(error.message)); }}>{cloudCopy.exportConflicts}</button>}
    {state.phase === "error" && <button type="button" onClick={() => { setActionError(""); void cloud.flush().catch((error: Error) => setActionError(error.message)); }}>{cloudCopy.retry}</button>}
    {state.errors?.map(({ id, error }: any, index: number) => <div key={id || index}>
      <p>{id ? cloudCopy.conversationPrefix(id) : ""}{error?.message || cloudCopy.failed}</p>
      {id && (error?.name === "ConversationConflict" || error?.reason === "conversation_conflict") && <button type="button" onClick={() => {
        if (!window.confirm(cloudCopy.resolveConfirm)) return;
        setActionError("");
        void state.resolveConflict(id).catch((cause: Error) => setActionError(cause.message));
      }}>{cloudCopy.resolve}</button>}
    </div>)}
    {actionError && <p role="alert">{actionError}</p>}
  </section>;
}
