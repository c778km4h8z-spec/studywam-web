import type { Notebook } from "../notebooks/notebookModel.ts";
import type { NotebookMaterialsApi } from "./materialsApi.ts";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { NOTEBOOK_STUDY_LIMITS } from "../../shared/notebookStudyLimits.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";

export type MaterialDeletionScope = { ownerId: string; writable: boolean; canManage: boolean; notebooks: readonly Notebook[] };
export type MaterialDeletionResult = { applied: boolean; remoteCommitted: boolean; stale: boolean };
export function materialDeletionOutcomeText(result: MaterialDeletionResult, kind: "delete" | "move"): string {
  return result.stale ? copy.remoteChangedIncomplete : kind === "move" ? copy.remoteMoveIncomplete : copy.remoteDeleteIncomplete;
}

/** After a private-file operation, only the original live actor/book may alter local F9 state. */
type MaterialDeletionApi = Pick<NotebookMaterialsApi, "deleteNotebook" | "moveNotebook">;
export async function applyNotebookMaterialDeletion({ kind, bookId, destinationId, api, current, applyLocal, signal, deadlineMs = NOTEBOOK_STUDY_LIMITS.materialDeleteDeadlineMs }: {
  kind: "delete" | "move"; bookId: string; destinationId?: string;
  api: MaterialDeletionApi | ((signal: AbortSignal) => MaterialDeletionApi);
  current: () => MaterialDeletionScope; applyLocal: () => boolean | Promise<boolean>;
  signal?: AbortSignal; deadlineMs?: number;
}): Promise<MaterialDeletionResult> {
  const scope = current(), source = scope.notebooks.find(book => book.id === bookId);
  const destination = kind === "move" ? scope.notebooks.find(book => book.id === destinationId) : null;
  if (!scope.ownerId || !scope.writable || !scope.canManage || !source || kind === "move" && (!destination || destination.id === bookId)) {
    return { applied: false, remoteCommitted: false, stale: true };
  }
  const live = () => {
    const now = current();
    return now.ownerId === scope.ownerId && now.writable && now.canManage
      && now.notebooks.some(book => book.id === bookId && book.createdAt === source.createdAt && book.updatedAt === source.updatedAt)
      && (!destination || now.notebooks.some(book => book.id === destination.id && book.createdAt === destination.createdAt && book.updatedAt === destination.updatedAt));
  };
  const stop = new AbortController();
  const canceled = () => stop.abort(signal?.reason);
  if (signal?.aborted) canceled(); else signal?.addEventListener("abort", canceled, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop.abort(); }, Math.max(1, Math.min(deadlineMs, NOTEBOOK_STUDY_LIMITS.materialDeleteDeadlineMs)));
  try {
  stop.signal.throwIfAborted();
  const remote = typeof api === "function" ? api(stop.signal) : api;
  let reply;
  try { reply = await awaitWithAbort<{ ok?: boolean; deleted?: boolean }>(kind === "move" ? remote.moveNotebook(bookId, destinationId!) : remote.deleteNotebook(bookId), stop.signal); }
  catch (cause) {
    if (timedOut) throw Object.assign(new Error("material_operation_timed_out"), { reason: "material_operation_timed_out" });
    throw cause;
  }
  clearTimeout(timer);
  if (kind === "move" ? !(reply as { ok?: boolean }).ok : !(reply as { deleted?: boolean }).deleted) {
    throw new Error("material_operation_unconfirmed");
  }
  if (!live()) return { applied: false, remoteCommitted: true, stale: true };
  try {
    const applied = await applyLocal();
    const after = current();
    if (after.ownerId !== scope.ownerId || !after.writable || !after.canManage) return { applied: false, remoteCommitted: true, stale: true };
    return { applied: applied === true, remoteCommitted: true, stale: false };
  } catch { return { applied: false, remoteCommitted: true, stale: false }; }
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", canceled); }
}
