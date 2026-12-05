import { scheduleMemoryReview } from "../memory/reviewJob.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import { conversationHistorySummary, encodeConversationHistorySummary } from "../../../shared/conversationSummary.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../types.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { checked, reject, reply, featureErrorResponse } from "../feature-http.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { canonicalSession, contentHash, conversationId, conversationOperationId, hashPattern, MAX_CONVERSATION_BYTES, MAX_CONVERSATION_IMAGE_BYTES, stableJson, validateConversation } from "../../../shared/conversationCloud.ts";
import { validNotebookStudyPlacement } from "../../../shared/notebookStudy.ts";

import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { notebookStudyServerCopy } from "../../../shared/copy/notebookStudy.ts";
import { loadNotebookStudyAccess, requireOwnedNotebook } from "../notebookStudy/settings.ts";
import { isTeammatesCloudId, validateTeammatesDocument } from "../../../shared/teammatesCloud.ts";
import { conversationMessageVersions, conversationSearchMetadataEnabled, matchingConversationSearchMetadata, MAX_CONVERSATION_SEARCH_METADATA_BYTES } from "../../../shared/conversationSearchMetadata.ts";
import { uploadStudyImageDraft } from "../ai/studyImageDrafts.ts";
import { historySearchEnabled, indexableConversation, indexableTeammatesDocument, deleteConversationHistory } from "../history/index.ts";
import { conversationDeletionKey, indexConversationOrQueueRebuild } from "../history/reindex.ts";
import { selectConversationStore, type ConversationStore } from "../studyDomain/conversations.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
export type ConversationAccess = { writable: boolean; images: boolean; teammatesWritable?: boolean };
export async function conversationAccess(client: SupabaseClient, userId: string): Promise<ConversationAccess> {
  if (isAllFreeProductMode(await readProductMode(client))) return { writable: true, images: true, teammatesWritable: true };
  const [admin, entitlement] = await Promise.all([
    client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle(),
    loadEffectiveEntitlement(client, userId),
  ]);
  checked(admin);
  const developer = Boolean(admin.data || entitlement.row?.unlocked === true);
  return {
    writable: developer || entitlement.features.cloudBackup === true,
    teammatesWritable: developer || ["plus", "pro", "max", "lifetime"].includes(entitlement.effectivePlanKey),
    images: developer || ["pro", "max", "lifetime"].includes(entitlement.effectivePlanKey),
  };
}
/** Bound the stream before allocating a JSON/base64 payload. Never truncate history. */
export async function boundedBytes(request: Request, limit: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > limit) reject(413, "conversation_too_large", cloudServerCopy.conversationTooLarge);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) { await reader.cancel(); reject(413, "conversation_too_large", cloudServerCopy.conversationTooLarge); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
async function confirmedPut(bucket: CloudflareR2BucketBinding, key: string, bytes: Uint8Array, hash: string, userId: string, type: string, summary?: string) {
  const result = await bucket.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: "private, no-store" }, customMetadata: { sha256: hash, account_id: userId, ...(summary ? { history_summary: summary } : {}) } });
  if (!result) reject(503, "conversation_r2_failed", cloudServerCopy.fileStoreUnconfirmed);
  const stored = await bucket.head(key);
  if (!stored || stored.size !== bytes.length || stored.customMetadata?.sha256 !== hash || stored.customMetadata?.account_id !== userId) reject(503, "conversation_r2_failed", cloudServerCopy.fileStoreInvalid);
}
export function createConversationHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  access?: (client: SupabaseClient, userId: string) => Promise<ConversationAccess>;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const draftId = new URL(request.url).searchParams.get("draftImage");
      if (draftId !== null) return await uploadStudyImageDraft(request, env, client, user.id, draftId);
      const access = await (options.access || conversationAccess)(client, user.id);
      const imageRequestReferences = env.STUDY_IMAGE_REUSE_ENABLED === "1" && access.images;
      const searchMetadataSupported = conversationSearchMetadataEnabled(env);
      const bucket = env.R2_CONVERSATIONS;
      if (!bucket) reject(503, "conversation_storage_not_configured", cloudServerCopy.conversationStoreUnconfigured);
      const store = selectConversationStore(env, client);
      // A permanent per-account/id marker fences stale devices without mutating shared hash objects.
      const deletionKey = (id: string) => conversationDeletionKey(user.id, id);
      const isDeleted = async (id: string) => Boolean(await bucket.head(deletionKey(id)));
      const url = new URL(request.url);
      const imageHash = url.searchParams.get("asset");
      if (imageHash) {
        if (!hashPattern.test(imageHash)) reject(400, "invalid_asset", cloudServerCopy.imageIdInvalid);
        const key = `${user.id}/images/${imageHash}`;
        if (request.method === "GET") {
          // The key is always derived from authenticated ownership, never supplied by a caller.
          const image = await bucket.get(key);
          if (!image) reject(404, "conversation_image_missing", cloudServerCopy.conversationImageUnavailable);
          return new Response(image.body, { headers: { "Content-Type": image.httpMetadata?.contentType || "application/octet-stream", "Cache-Control": "private, no-store" } });
        }
        if (request.method !== "PUT") reject(405, "method_not_allowed", cloudServerCopy.unsupportedAction);
        if (!access.writable || !access.images) reject(403, "conversation_image_plan_required", cloudServerCopy.conversationImagePlan);
        const type = request.headers.get("content-type") || "";
        if (!["image/jpeg", "image/png", "image/webp"].includes(type)) reject(400, "invalid_asset", cloudServerCopy.unsupportedImageFormat);
        const bytes = await boundedBytes(request, MAX_CONVERSATION_IMAGE_BYTES);
        if (!bytes.length || await contentHash(bytes) !== imageHash) reject(400, "asset_hash_mismatch", cloudServerCopy.imageInvalid);
        await confirmedPut(bucket, key, bytes, imageHash, user.id, type);
        return reply(200, { ok: true, hash: imageHash });
      }
      if (request.method !== "POST") reject(405, "method_not_allowed", cloudServerCopy.unsupportedAction);
      let body: any;
      try { body = JSON.parse(new TextDecoder().decode(await boundedBytes(request, MAX_CONVERSATION_BYTES + MAX_CONVERSATION_SEARCH_METADATA_BYTES + 2048))); }
      catch (error: any) { if (error.statusCode) throw error; reject(400, "invalid_request", cloudServerCopy.conversationRequestInvalid); }
      if (body?.action === "list") {
        const offset = Number(body.offset || 0);
        if (!Number.isSafeInteger(offset) || offset < 0) reject(400, "invalid_cursor", cloudServerCopy.cursorInvalid);
        const limit = 100;
        const rows = await store.list(user.id, { teammates: false, offset, limit });
        if (!Array.isArray(rows)) reject(503, "conversation_index_unavailable", cloudServerCopy.indexUnconfirmed);
        const visible: any[] = [];
        // Bound R2 concurrency. Send deleted ids separately as explicit notifications;
        // pagination always follows the unfiltered catalog page.
        for (let start = 0; start < rows.length; start += 25) {
          visible.push(...await Promise.all(rows.slice(start, start + 25).map(async row => {
            if (await isDeleted(row.conversation_id)) return { ...row, deleted: true };
            const object = await bucket!.head(`${user.id}/documents/${row.content_hash}.json`);
            let summary: Record<string, unknown> | undefined;
            if (object?.customMetadata?.account_id === user.id && object.customMetadata.sha256 === row.content_hash) {
              try {
                const parsed = JSON.parse(object.customMetadata.history_summary || "null");
                if (parsed?.id === row.conversation_id) summary = conversationHistorySummary(parsed);
              } catch { /* Older documents have no small metadata sidecar. */ }
            }
            return { ...row, ...(summary ? { summary } : {}) };
          })));
        }
        return reply(200, { ok: true, rows: visible.filter(row => !row.deleted),
          deletedIds: visible.filter(row => row.deleted).map(row => row.conversation_id),
          nextOffset: rows.length === limit ? offset + limit : null, access });
      }
      if (typeof body?.action === "string" && body.action.startsWith("teammates_")) return await teammatesAction(body, { store, user, access, bucket: bucket!, env });
      let id: string;
      try { id = conversationId(body?.conversationId); } catch { reject(400, "invalid_conversation_id", cloudServerCopy.conversationIdInvalid); }
      // Schema-1 actions never read or overwrite a teammate document.
      if (isTeammatesCloudId(id)) reject(400, "invalid_conversation_id", cloudServerCopy.conversationIdInvalid);
      if (body.action === "delete") {
        if (!access.writable) reject(403, "conversation_plan_required", cloudServerCopy.restoreSyncedOnly);
        const bytes = new TextEncoder().encode(stableJson({ conversationId: id, deleted: true }));
        await confirmedPut(bucket!, deletionKey(id), bytes, await contentHash(bytes), user.id, "application/json");
        if (env.STUDY_DB) await deleteConversationHistory(env.STUDY_DB, user.id, id);
        return reply(200, { ok: true, conversationId: id, deleted: true });
      }
      if (await isDeleted(id)) {
        if (body.action === "get") return reply(200, { ok: true, row: null, deleted: true });
        reject(409, "conversation_deleted", cloudServerCopy.conversationFileUnavailable);
      }
      const row = await store.get(user.id, id);
      if (body.action === "get") {
        if (!row) return reply(200, { ok: true, row: null, imageRequestReferences, ...(searchMetadataSupported ? { searchMetadataSupported: true } : {}) });
        const object = await bucket.get(row.object_key);
        if (!object) reject(503, "conversation_document_missing", cloudServerCopy.conversationFileUnavailable);
        const bytes = await boundedBytes(new Request("https://storage.invalid", { method: "POST", body: object.body, duplex: "half" } as RequestInit), MAX_CONVERSATION_BYTES);
        if (await contentHash(bytes) !== row.content_hash) reject(503, "conversation_hash_mismatch", cloudServerCopy.conversationInvalid);
        let document: any;
        try {
          document = JSON.parse(new TextDecoder().decode(bytes));
          validateConversation(document);
        } catch { reject(503, "conversation_document_invalid", cloudServerCopy.conversationInvalid); }
        if (document.session.id !== id) reject(503, "conversation_identity_mismatch", cloudServerCopy.conversationIdentityMismatch);
        const placement = notebookStudyEnabled(env) ? await store.placement(user.id, id) : null;
        if (placement && (!Number.isSafeInteger(Number(placement.revision)) || Number(placement.revision) > Number(row.revision))) reject(503, "notebook_placement_invalid", notebookStudyServerCopy.placementInvalid);
        const searchRow = searchMetadataSupported ? await store.searchMetadata(user.id, id) : null;
        if (searchRow && (!Number.isSafeInteger(Number(searchRow.revision)) || Number(searchRow.revision) > Number(row.revision))) reject(503, "conversation_search_metadata_invalid", cloudServerCopy.conversationInvalid);
        const searchMetadata = searchMetadataSupported
          ? await matchingConversationSearchMetadata(searchRow?.metadata || { schemaVersion: 1, entries: [] }, document.session) : undefined;
        return reply(200, { ok: true, row, document, imageRequestReferences,
          ...(searchMetadataSupported ? { searchMetadataSupported: true, searchMetadata } : {}),
          ...(placement ? { placement: { notebookId: placement.notebook_id, studyMode: placement.study_mode } } : {}) });
      }
      if (body.action !== "put") reject(400, "unknown_action", cloudServerCopy.conversationActionInvalid);
      if (!access.writable) reject(403, "conversation_plan_required", cloudServerCopy.restoreSyncedOnly);
      const document = body.document;
      try { validateConversation(document); } catch (error: any) { reject(400, error.message, cloudServerCopy.linksIncomplete); }
      if (Object.hasOwn(document.session, "notebookId") || Object.hasOwn(document.session, "studyMode")) reject(400, "notebook_placement_envelope_required", notebookStudyServerCopy.invalid);
      if (body.placement !== undefined && !validNotebookStudyPlacement(body.placement)) reject(400, "invalid_notebook_study_placement", notebookStudyServerCopy.invalid);
      let storedSearchMetadata = body.searchMetadata;
      if (body.searchMetadata !== undefined) {
        if (!searchMetadataSupported) reject(503, "conversation_search_metadata_unavailable", cloudServerCopy.saveUnconfirmed);
        // Stored without any source list an older client may still send (students never see sources).
        try { storedSearchMetadata = await matchingConversationSearchMetadata(body.searchMetadata, document.session, true); }
        catch { reject(400, "invalid_conversation_search_metadata", cloudServerCopy.linksIncomplete); }
      }
      if (canonicalSession(document.session).id !== id) reject(400, "conversation_identity_mismatch", cloudServerCopy.identityImmutable);
      if (document.imageMode === "full" && !access.images) reject(403, "conversation_image_plan_required", cloudServerCopy.textOnlyPlan);
      if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || !hashPattern.test(body.operationId)) reject(400, "invalid_revision", cloudServerCopy.syncVersionInvalid);
      const encoded = stableJson(document);
      const hash = await contentHash(encoded);
      // A deterministic receipt survives reload and lost acknowledgements.
      if (body.operationId !== await conversationOperationId(id, body.expectedRevision, hash, body.placement, body.searchMetadata)) reject(400, "invalid_operation", cloudServerCopy.syncOperationInvalid);
      // Never treat a downgrade or a stale truncated document as permission to
      // remove an existing image. Plus can retain old references, never add bytes.
      let oldAssets: any[] = [];
      if (row) {
        const oldObject = await bucket.get(row.object_key);
        if (!oldObject) reject(503, "conversation_document_missing", cloudServerCopy.originalUnavailable);
        const oldBytes = await boundedBytes(new Request("https://storage.invalid", { method: "POST", body: oldObject.body, duplex: "half" } as RequestInit), MAX_CONVERSATION_BYTES);
        if (await contentHash(oldBytes) !== row.content_hash) reject(503, "conversation_hash_mismatch", cloudServerCopy.originalInvalid);
        let oldDocument: any;
        try {
          oldDocument = JSON.parse(new TextDecoder().decode(oldBytes));
          validateConversation(oldDocument);
        } catch { reject(503, "conversation_document_invalid", cloudServerCopy.originalInvalid); }
        oldAssets = oldDocument.assets;
        // A replay of an older successful operation is allowed to reach its receipt;
        // CAS still prevents publishing it over the current newer document.
        if (row.revision === body.expectedRevision && oldAssets.some(a => !document.assets.some((b: any) => stableJson(a) === stableJson(b)))) reject(409, "conversation_images_preserved", cloudServerCopy.cloudImagesKept);
      }
      if (!access.images && document.assets.some((a: any) => !oldAssets.some(b => stableJson(a) === stableJson(b)))) reject(403, "conversation_image_plan_required", cloudServerCopy.plusNoNewImages);
      for (const asset of document.assets) {
        const stored = await bucket.head(`${user.id}/images/${asset.hash}`);
        if (!stored || stored.size !== asset.size || stored.customMetadata?.sha256 !== asset.hash || stored.httpMetadata?.contentType !== asset.type) reject(503, "conversation_image_missing", cloudServerCopy.imagesNotStored);
      }
      const key = `${user.id}/documents/${hash}.json`;
      const placementFields = body.placement ? Object.keys(body.placement) : [];
      const placementWrite = notebookStudyEnabled(env) && placementFields.length > 0;
      if (placementWrite) {
        const previous = await store.placement(user.id, id);
        const samePlacement = previous !== null
          && placementFields.every(field => body.placement[field] === previous[field === "notebookId" ? "notebook_id" : "study_mode"]);
        // Retaining a known history link after downgrade doesn't open context.
        if (!samePlacement) {
          if (!(await loadNotebookStudyAccess(client, user.id)).writable) reject(403, "notebook_study_locked", notebookStudyServerCopy.locked);
          if (body.placement.notebookId) await requireOwnedNotebook(selectNotebookStudyStore(env, client), user.id, body.placement.notebookId);
        }
      }
      await confirmedPut(bucket, key, new TextEncoder().encode(encoded), hash, user.id, "application/json", encodeConversationHistorySummary(document.session));
      if (await isDeleted(id)) reject(409, "conversation_deleted", cloudServerCopy.conversationFileUnavailable);
      const receipt = await store.commit({
        userId: user.id, conversationId: id, expectedRevision: body.expectedRevision, operationId: body.operationId,
        contentHash: hash, objectKey: key, imageMode: document.imageMode,
        mode: searchMetadataSupported ? "search" : placementWrite ? "placement" : "plain",
        placement: placementWrite ? body.placement : null,
        ...(searchMetadataSupported ? { searchMetadata: storedSearchMetadata || null, messageVersions: await conversationMessageVersions(document.session) } : {}),
      });
      if (!receipt?.ok) return reply(409, { error: cloudServerCopy.conflict, ...receipt });
      if (receipt.contentHash !== hash || !Number.isSafeInteger(receipt.revision)) reject(503, "conversation_ack_invalid", cloudServerCopy.saveUnconfirmed);
      // The teacher's history search (docs/TEACHER_HISTORY_PLAN.md H2). The sync is already confirmed: an index failure only logs.
      if (historySearchEnabled(env) && !receipt.replayed) {
        const indexable = indexableConversation(document);
        if (indexable) {
          // Memory review reads the index, so it is scheduled only once this save's index write succeeded.
          if (await indexConversationOrQueueRebuild(env, user.id, id, receipt.revision, indexable)) {
            try { if (!await isDeleted(id)) await scheduleMemoryReview(env, user, id); }
            catch (error) { console.warn("memory_review_schedule_failed", { message: String((error as Error)?.message || error) }); }
          }
        }
      }
      if (env.STUDY_DB && await isDeleted(id)) await deleteConversationHistory(env.STUDY_DB, user.id, id);
      return reply(200, receipt);
    } catch (error) { return featureErrorResponse(error); }
  };
}
/** Teammate conversations and the roster (docs/TEAMMATE_CLOUD_PLAN.md): same table, R2 layout, CAS RPC and plan
 * gates as schema 1, with their own document validator. Listing pages through every row for every plan. */
async function teammatesAction(body: any, { store, user, access, bucket, env }: { store: ConversationStore; user: { id: string; user_metadata?: User["user_metadata"] }; access: ConversationAccess; bucket: CloudflareR2BucketBinding; env: CloudflareEnv }): Promise<Response> {
  if (body.action === "teammates_list") {
    const offset = Number(body.offset || 0), limit = 200;
    if (!Number.isSafeInteger(offset) || offset < 0) reject(400, "invalid_cursor", cloudServerCopy.cursorInvalid);
    const rows = await store.list(user.id, { teammates: true, offset, limit });
    if (!Array.isArray(rows)) reject(503, "conversation_index_unavailable", cloudServerCopy.indexUnconfirmed);
    return reply(200, { ok: true, rows, nextOffset: rows.length === limit ? offset + limit : null, access });
  }
  const id = body.conversationId;
  if (!isTeammatesCloudId(id)) reject(400, "invalid_conversation_id", cloudServerCopy.conversationIdInvalid);
  try { conversationId(id); } catch { reject(400, "invalid_conversation_id", cloudServerCopy.conversationIdInvalid); }
  const row = await store.get(user.id, id);
  const readDocument = async () => {
    const object = await bucket.get(row!.object_key);
    if (!object) reject(503, "conversation_document_missing", cloudServerCopy.conversationFileUnavailable);
    const bytes = await boundedBytes(new Request("https://storage.invalid", { method: "POST", body: object.body, duplex: "half" } as RequestInit), MAX_CONVERSATION_BYTES);
    if (await contentHash(bytes) !== row!.content_hash) reject(503, "conversation_hash_mismatch", cloudServerCopy.conversationInvalid);
    let document: any;
    try { document = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { reject(503, "conversation_document_invalid", cloudServerCopy.conversationInvalid); }
    try { validateTeammatesDocument(id, document); } catch { reject(503, "conversation_identity_mismatch", cloudServerCopy.conversationInvalid); }
    return document;
  };
  if (body.action === "teammates_get") return reply(200, { ok: true, row: row || null, ...(row ? { document: await readDocument() } : {}) });
  if (body.action !== "teammates_put") reject(400, "unknown_action", cloudServerCopy.conversationActionInvalid);
  if (!(access.teammatesWritable ?? access.writable)) reject(403, "conversation_plan_required", cloudServerCopy.restoreSyncedOnly);
  const document = body.document;
  try { validateTeammatesDocument(id, document); } catch (error: any) { reject(400, error.message, cloudServerCopy.linksIncomplete); }
  // Plus keeps picture references already stored (written from a Pro device or before a downgrade) but never adds new ones.
  if (document.kind === "teammates-segment" && document.assets.length && !access.images) {
    const old: any = row ? await readDocument() : null;
    if (document.assets.some((asset: any) => !old?.assets?.some((kept: any) => stableJson(kept) === stableJson(asset)))) reject(403, "conversation_image_plan_required", cloudServerCopy.plusNoNewImages);
  }
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || !hashPattern.test(body.operationId)) reject(400, "invalid_revision", cloudServerCopy.syncVersionInvalid);
  const encoded = stableJson(document);
  const hash = await contentHash(encoded);
  if (body.operationId !== await conversationOperationId(id, body.expectedRevision, hash)) reject(400, "invalid_operation", cloudServerCopy.syncOperationInvalid);
  const assets = document.kind === "teammates-segment" ? document.assets : [];
  for (const asset of assets) {
    const stored = await bucket.head(`${user.id}/images/${asset.hash}`);
    if (!stored || stored.size !== asset.size || stored.customMetadata?.sha256 !== asset.hash || stored.httpMetadata?.contentType !== asset.type) reject(503, "conversation_image_missing", cloudServerCopy.imagesNotStored);
  }
  const key = `${user.id}/documents/${hash}.json`;
  await confirmedPut(bucket, key, new TextEncoder().encode(encoded), hash, user.id, "application/json");
  const receipt = await store.commit({
    userId: user.id, conversationId: id, expectedRevision: body.expectedRevision, operationId: body.operationId,
    contentHash: hash, objectKey: key, imageMode: document.kind === "teammates-segment" ? document.imageMode : "text", mode: "plain",
  });
  if (!receipt?.ok) return reply(409, { error: cloudServerCopy.conflict, ...receipt });
  if (receipt.contentHash !== hash || !Number.isSafeInteger(receipt.revision)) reject(503, "conversation_ack_invalid", cloudServerCopy.saveUnconfirmed);
  if (historySearchEnabled(env) && !receipt.replayed) {
    const indexable = indexableTeammatesDocument(document);
    if (indexable) {
      if (await indexConversationOrQueueRebuild(env, user.id, id, receipt.revision, indexable)) {
        try { await scheduleMemoryReview(env, { id: user.id, user_metadata: user.user_metadata || {} }, id); }
        catch (error) { console.warn("memory_review_schedule_failed", { message: String((error as Error)?.message || error) }); }
      }
    }
  }
  return reply(200, receipt);
}
export const handleConversationRequest = createConversationHandler();
