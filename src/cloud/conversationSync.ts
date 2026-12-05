import { HISTORY_BODY_CACHE_LIMIT } from "../../shared/conversationSummary.ts";
import { preserveDiagramFields } from "../../shared/diagramMessage.ts";
import { canonicalLocalSession, canonicalSession, contentHash, conversationOperationId, stableJson, validateConversation, type ConversationDocument } from "../../shared/conversationCloud.ts";
import type { ConversationSyncRecord } from "./conversationStorage.ts";
import { timingForMessages } from "../ai/studyTiming.ts";
import { setAttachmentReferenceCapability, rememberConfirmedAttachments, hasConfirmedAttachment, forgetConfirmedAttachments } from "../ai/attachmentReferences.ts";
import { cloudCopy } from "../copy/cloud.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";
import { preserveNotebookStudyPlacement, validNotebookStudyPlacement, type NotebookStudyPlacement } from "../../shared/notebookStudy.ts";
import { attachConversationSearchMetadata, buildConversationSearchMetadata, matchingConversationSearchMetadata, preserveConversationSearchMetadata, type ConversationSearchMetadata } from "../../shared/conversationSearchMetadata.ts";

type Remote = { row: any; document?: ConversationDocument; placement?: NotebookStudyPlacement; searchMetadata?: ConversationSearchMetadata; searchMetadataSupported?: boolean };
export type ConversationSyncDependencies = {
  ownerId: string;
  images: boolean;
  writable: boolean;
  signal: AbortSignal;
  listLocal: () => Promise<any[]>;
  getImage: (id: string) => Promise<Blob | null>;
  state: (id: string, value?: ConversationSyncRecord) => Promise<ConversationSyncRecord>;
  request: (body: any) => Promise<any>;
  upload: (hash: string, blob: Blob) => Promise<void>;
  download: (hash: string) => Promise<Blob>;
  summary?: (row: any) => Promise<void>;
  deleted?: (id: string) => Promise<void>;
  pendingDeletes?: () => Promise<string[]>;
  confirmDelete?: (id: string) => Promise<void>;
  evict?: (expected: any) => Promise<boolean>;
  restore: (expected: any, session: any, images: { id: string; blob: Blob }[]) => Promise<void>;
};
export class ConversationConflict extends Error {
  conversationId: string;
  constructor(id: string) { super(cloudCopy.conflict); this.name = "ConversationConflict"; this.conversationId = id; }
}
const check = (d: ConversationSyncDependencies) => d.signal.throwIfAborted();
export async function localConversationHash(session: any): Promise<string> {
  // Local image identities are included: replacing an attachment is a real edit.
  return contentHash(stableJson({ session: canonicalLocalSession(session), imageIds: session.messages.map((m: any) => m.imageIds || []) }));
}
export async function buildConversationDocument(session: any, images: boolean, getImage: ConversationSyncDependencies["getImage"]) {
  const document: ConversationDocument = { schemaVersion: 1, imageMode: images ? "full" : "text", session: canonicalSession(session), assets: [] };
  const placement = Object.fromEntries(["notebookId", "studyMode"].filter(key => Object.hasOwn(session, key) && session[key] !== undefined)
    .map(key => [key, session[key]]));
  // Immutable wire bytes remain readable by P4 clients with the old strict whitelist.
  if (Object.keys(placement).length && !validNotebookStudyPlacement(placement)) throw new Error("invalid_notebook_study_placement");
  const blobs: { hash: string; blob: Blob }[] = [];
  if (images) for (let index = 0; index < session.messages.length; index++) {
    const ids = session.messages[index].imageIds || [];
    for (let slot = 0; slot < ids.length; slot++) {
      const blob = await getImage(ids[slot]);
      if (!blob) throw new Error(cloudCopy.missingImages);
      // These are persisted AI-request bytes, not originals or another compression.
      const hash = await contentHash(new Uint8Array(await blob.arrayBuffer()));
      document.assets.push({ messageId: document.session.messages[index].id, slot, hash, size: blob.size, type: blob.type });
      if (!blobs.some(b => b.hash === hash)) blobs.push({ hash, blob });
    }
  }
  validateConversation(document);
  const searchMetadata = await buildConversationSearchMetadata(session, document.session);
  return { document, ...(Object.keys(placement).length ? { placement: placement as NotebookStudyPlacement } : {}), ...(searchMetadata ? { searchMetadata } : {}),
    images: blobs, hash: await contentHash(stableJson(document)), localHash: await localConversationHash(session) };
}
async function getRemote(d: ConversationSyncDependencies, id: string): Promise<Remote> {
  const remote = await d.request({ action: "get", conversationId: id });
  check(d);
  setAttachmentReferenceCapability(d.ownerId, d.images && remote.imageRequestReferences === true);
  if (remote.row) {
    validateConversation(remote.document);
    if (remote.document.session.id !== id || await contentHash(stableJson(remote.document)) !== remote.row.content_hash) throw new Error(cloudCopy.cloudInvalid);
    if (remote.placement !== undefined && !validNotebookStudyPlacement(remote.placement)) throw new Error(cloudCopy.cloudInvalid);
    if (remote.searchMetadataSupported === true && remote.searchMetadata === undefined) throw new Error(cloudCopy.cloudInvalid);
    if (remote.searchMetadata !== undefined) {
      if (remote.searchMetadataSupported !== true) throw new Error(cloudCopy.cloudInvalid);
      remote.searchMetadata = await matchingConversationSearchMetadata(remote.searchMetadata, remote.document.session, true);
    }
    check(d);
    rememberConfirmedAttachments(d.ownerId, remote.document.assets);
  }
  return remote;
}
export async function restoreConversation(d: ConversationSyncDependencies, id: string, expected: any, remote?: Remote) {
  const result = remote || await getRemote(d, id);
  if (!result.row || !result.document) throw new Error(cloudCopy.cloudMissing);
  const document = result.document;
  // Sidecar is attached only after getRemote verifies the original immutable hash.
  let incoming = { ...structuredClone(document.session), ...(result.placement || {}) };
  if (result.searchMetadata !== undefined) incoming = attachConversationSearchMetadata(incoming, result.searchMetadata);
  else if (expected && !expected.summaryOnly) {
    const localMetadata = await buildConversationSearchMetadata(expected, canonicalSession(expected));
    if (localMetadata) incoming = attachConversationSearchMetadata(incoming, await matchingConversationSearchMetadata(localMetadata, document.session));
  }
  const session: ConversationDocument["session"] = preserveNotebookStudyPlacement(expected,
    preserveDiagramFields(expected, incoming));
  if (session.diagramForbid === undefined && expected?.id === session.id
    && String(expected.problem || "").trim() === String(session.problem || "").trim()) {
    const localForbid = normalizeDiagramForbidList(expected.diagramForbid);
    if (localForbid) session.diagramForbid = localForbid;
  }
  // Ordinary sessions do not carry the teammates sidecar on the wire; a newer
  // remote copy must not discard the local discussion.
  if (!Object.hasOwn(session, "teammates") && expected?.id === session.id && Object.hasOwn(expected, "teammates")) {
    (session as Record<string, unknown>).teammates = expected.teammates;
  }
  const images: { id: string; blob: Blob }[] = [];
  for (const asset of document.assets) {
    const blob = await d.download(asset.hash);
    if (blob.size !== asset.size || await contentHash(new Uint8Array(await blob.arrayBuffer())) !== asset.hash) throw new Error(cloudCopy.cloudImageInvalid);
    const messageIndex = session.messages.findIndex(m => m.id === asset.messageId);
    const imageId = `history-img-${id}-${messageIndex}-${asset.slot}-${asset.hash}`;
    const message = session.messages.find(m => m.id === asset.messageId)!;
    message.imageIds ||= [];
    message.imageIds[asset.slot] = imageId;
    images.push({ id: imageId, blob: blob.type === asset.type ? blob : new Blob([blob], { type: asset.type }) });
  }
  check(d);
  await d.restore(expected, { ...session, ownerId: d.ownerId }, images);
  check(d);
  await d.state(id, { baseline: { revision: result.row.revision, hash: result.row.content_hash, localHash: await localConversationHash(session) } });
}
async function flushPending(d: ConversationSyncDependencies, id: string, state: ConversationSyncRecord) {
  const pending = state.pending;
  if (!pending) return state;
  if (!d.writable || (pending.document.imageMode === "full" && !d.images)) throw new Error(cloudCopy.planChanged);
  // Old endpoints ignore unknown envelope fields. Capability must be confirmed
  // before replaying persisted metadata, so a body-only ACK cannot lose sources.
  if (pending.searchMetadata && (await getRemote(d, id)).searchMetadataSupported !== true) throw new Error(cloudCopy.searchMetadataUnavailable);
  const timing = timingForMessages(pending.document.session.messages);
  for (const image of pending.images) {
    check(d);
    // Prior P4 confirmations are an upload hint, never a "saved" receipt.
    // The document commit still validates each R2 object server-side.
    if (hasConfirmedAttachment(d.ownerId, image.hash, image.blob.size, image.blob.type)) continue;
    if (timing) await timing.timed("cloud_image_upload", () => d.upload(image.hash, image.blob));
    else await d.upload(image.hash, image.blob);
  }
  check(d);
  const commit = () => d.request({ action: "put", conversationId: id, expectedRevision: pending.expectedRevision, operationId: pending.operationId,
    document: pending.document, ...(pending.placement ? { placement: pending.placement } : {}), ...(pending.searchMetadata ? { searchMetadata: pending.searchMetadata } : {}) });
  let result;
  try { result = timing ? await timing.timed("cloud_document_commit", commit) : await commit(); }
  catch (error) {
    // A stale hint must not prevent restoring missing bytes on a storage retry.
    forgetConfirmedAttachments(d.ownerId, pending.images.map(image => image.hash));
    throw error;
  }
  check(d);
  if (!result.ok || result.contentHash !== pending.hash || !Number.isSafeInteger(result.revision)) throw new Error(cloudCopy.notConfirmed);
  const next = { baseline: { revision: result.revision, hash: pending.hash, localHash: pending.localHash } };
  await d.state(id, next);
  rememberConfirmedAttachments(d.ownerId, pending.document.assets);
  timing?.mark("cloud_save");
  return next;
}
/** No wall-clock last-write-wins. Unknown ancestry is a conflict, not a new baseline. */
export async function syncOneConversation(d: ConversationSyncDependencies, id: string) {
  check(d);
  let state = await d.state(id);
  state = await flushPending(d, id, state);
  const local = (await d.listLocal()).find(s => s.id === id) || null;
  const remote = await getRemote(d, id);
  if (!local || local.summaryOnly) {
    // A disappeared, previously synced local record may have been explicitly deleted
    // or pruned. Do not resurrect it automatically or delete its cloud counterpart.
    if (!local && state.baseline) return;
    if (remote.row) await restoreConversation(d, id, local, remote);
    return;
  }
  const localHash = await localConversationHash(local);
  if (remote.row) {
    if (!state.baseline) {
      const candidate = await buildConversationDocument(local, remote.document!.imageMode === "full", d.getImage);
      if (candidate.hash !== remote.row.content_hash) throw new ConversationConflict(id);
      if (candidate.placement && remote.placement && Object.keys(candidate.placement)
        .some(key => Object.hasOwn(remote.placement!, key) && candidate.placement![key as keyof NotebookStudyPlacement] !== remote.placement![key as keyof NotebookStudyPlacement])) {
        throw new ConversationConflict(id);
      }
      const cloudEntries = new Map((remote.searchMetadata?.entries || []).map(entry => [entry.messageId, entry]));
      if (candidate.searchMetadata?.entries.some(entry => cloudEntries.has(entry.messageId) && stableJson(entry) !== stableJson(cloudEntries.get(entry.messageId)))) throw new ConversationConflict(id);
      // Identical immutable text proves ancestry, but a missing sidecar field
      // does not acknowledge a placement added locally. Adopt only the local
      // fields actually represented in the cloud so the missing placement is
      // committed through the existing revision CAS and durable pending bytes.
      let adoptedLocalHash = localHash;
      const missingPlacement = Object.keys(candidate.placement || {})
        .filter(key => !remote.placement || !Object.hasOwn(remote.placement, key));
      const missingSearchIds = new Set(candidate.searchMetadata?.entries.filter(entry => !cloudEntries.has(entry.messageId)).map(entry => entry.messageId) || []);
      if (missingPlacement.length || missingSearchIds.size) {
        const adoptedLocal = { ...local, messages: local.messages.map((message: any, index: number) => {
          if (!missingSearchIds.has(candidate.document.session.messages[index].id)) return message;
          const { webSearch: _search, searchSources: _sources, searchStatus: _status, ...body } = message;
          return body;
        }) };
        missingPlacement.forEach(key => { delete adoptedLocal[key]; });
        adoptedLocalHash = await localConversationHash(adoptedLocal);
      }
      check(d);
      state = { baseline: { revision: remote.row.revision, hash: remote.row.content_hash, localHash: adoptedLocalHash } };
      await d.state(id, state);
    } else if (remote.row.revision !== state.baseline.revision || remote.row.content_hash !== state.baseline.hash) {
      // Even a locally clean record can be open in an active runtime with old state.
      // Explicit restore + reload prevents that runtime writing over a newly adopted base.
      throw new ConversationConflict(id);
    }
    const restoredSearch = remote.searchMetadata ? attachConversationSearchMetadata(local, remote.searchMetadata) : local;
    if (localHash === state.baseline!.localHash && ((remote.placement
      && Object.keys(remote.placement).some(key => local[key] !== remote.placement![key as keyof NotebookStudyPlacement]))
      || await localConversationHash(restoredSearch) !== localHash)) {
      // An upgraded old client may already have a clean baseline without F11
      // metadata. Hydrate only after checking the unchanged local/remote ancestry.
      await restoreConversation(d, id, local, remote);
      return syncOneConversation(d, id);
    }
    if (localHash === state.baseline!.localHash && remote.document!.imageMode === (d.images ? "full" : "text")) return;
  } else if (state.baseline) throw new ConversationConflict(id);
  if (!d.writable) {
    if (!remote.row || localHash !== state.baseline?.localHash) throw new Error(cloudCopy.planCannotWrite);
    return;
  }
  const linkedLocal = await preserveConversationSearchMetadata(remote.searchMetadata,
    remote.placement ? preserveNotebookStudyPlacement(remote.placement, local) : local);
  const pending = await buildConversationDocument(linkedLocal, d.images, d.getImage);
  // Metadata absent from a modified old-client record is supplemented in the
  // outbound envelope; its actual local bytes remain the compare-and-swap base.
  pending.localHash = localHash;
  if (!d.images && remote.document?.assets.length) {
    pending.document.assets = structuredClone(remote.document.assets);
    validateConversation(pending.document);
    pending.hash = await contentHash(stableJson(pending.document));
  }
  const expectedRevision = state.baseline?.revision || 0;
  const operationId = await conversationOperationId(id, expectedRevision, pending.hash, pending.placement, pending.searchMetadata);
  check(d);
  // Persist retry bytes and identity BEFORE the first network write.
  state = { ...state, pending: { ...pending, expectedRevision, operationId } };
  await d.state(id, state);
  await flushPending(d, id, state);
  if ((pending.placement && remote.placement) || remote.searchMetadata) {
    const current = (await d.listLocal()).find(session => session.id === id);
    if (current && await localConversationHash(current) === pending.localHash
      && ((pending.placement && Object.keys(pending.placement).some(key => current[key] !== pending.placement![key as keyof NotebookStudyPlacement]))
        || await localConversationHash(await preserveConversationSearchMetadata(remote.searchMetadata, current)) !== pending.localHash)) {
      await restoreConversation(d, id, current);
    }
  }
}
/** Only catalog metadata is fetched in the background; bodies are restored on opening. */
export async function syncConversations(d: ConversationSyncDependencies) {
  const errors: { id: string; error: unknown }[] = [];
  const deleted = new Set(await d.pendingDeletes?.() || []);
  for (const id of deleted) {
    try {
      const result = await d.request({ action: "delete", conversationId: id });
      check(d);
      if (!result.ok || result.deleted !== true || result.conversationId !== id) throw new Error(cloudCopy.notConfirmed);
      await d.confirmDelete?.(id);
    } catch (error) { check(d); errors.push({ id, error }); }
  }
  const rows = new Map<string, any>();
  let offset: number | null = 0;
  do {
    const page = await d.request({ action: "list", offset });
    check(d);
    if (!page.ok || !Array.isArray(page.rows)) throw new Error(cloudCopy.indexNotConfirmed);
    if (page.deletedIds !== undefined && (!Array.isArray(page.deletedIds) || page.deletedIds.some((id: unknown) => typeof id !== "string"))) throw new Error(cloudCopy.indexNotConfirmed);
    for (const id of page.deletedIds || []) { deleted.add(id); await d.deleted?.(id); }
    for (const row of page.rows) {
      const id = row.conversation_id;
      if (row.deleted) { deleted.add(id); await d.deleted?.(id); }
      else if (!deleted.has(id)) { rows.set(id, row); await d.summary?.(row); }
    }
    const next = page.nextOffset;
    if (next !== null && (!Number.isSafeInteger(next) || next <= offset!)) throw new Error(cloudCopy.indexNotConfirmed);
    offset = next;
  } while (offset !== null);
  for (const local of (await d.listLocal()).filter(s => !s.summaryOnly && !deleted.has(s.id))) {
    const id = String(local.id);
    try {
      const state = await d.state(id);
      const row = rows.get(id);
      // A matching revision/hash and local receipt prove nothing changed. No R2 get is needed.
      if (!state.pending && state.baseline && row && state.baseline.revision === row.revision
        && state.baseline.hash === row.content_hash && row.image_mode === (d.images ? "full" : "text")
        && await localConversationHash(local) === state.baseline.localHash) continue;
      await syncOneConversation(d, id);
    } catch (error) { check(d); errors.push({ id, error }); }
  }
  // A limit on eligible clean bodies, never on history rows. Unsynced/offline edits
  // and locally unique pictures/classrooms may keep the cache above this budget.
  if (d.evict) {
    const bodies = (await d.listLocal()).filter(s => !s.summaryOnly)
      .sort((a, b) => String(b.cacheAccessedAt ? new Date(b.cacheAccessedAt).toISOString() : b.updatedAt || "")
        .localeCompare(String(a.cacheAccessedAt ? new Date(a.cacheAccessedAt).toISOString() : a.updatedAt || "")));
    for (const local of bodies.slice(HISTORY_BODY_CACHE_LIMIT)) {
      const state = await d.state(local.id);
      const row = rows.get(local.id);
      if (!errors.some(error => error.id === local.id) && !state.pending && state.baseline && row
        && row.revision === state.baseline.revision && row.content_hash === state.baseline.hash
        && await localConversationHash(local) === state.baseline.localHash) {
        check(d);
        await d.evict(local);
      }
    }
  }
  return errors;
}
