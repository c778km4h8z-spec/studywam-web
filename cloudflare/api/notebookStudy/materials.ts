import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../types.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { validNotebookStudyId } from "../../../shared/notebookStudy.ts";
import { NOTEBOOK_MATERIAL_LIMITS, validMaterialId, validateMaterialUpload, validateMaterialPages, publicMaterial, materialHashPattern,
  type MaterialQuota, type MaterialPagesDocument } from "../../../shared/notebookMaterials.ts";
import { notebookStudyServerCopy as studyCopy } from "../../../shared/copy/notebookStudy.ts";
import { notebookMaterialsServerCopy as copy } from "../../../shared/copy/notebookMaterials.ts";
import { checked, reject, reply, featureErrorResponse } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { estimateNotebookTextTokens, NOTEBOOK_STUDY_LIMITS } from "../../../shared/notebookStudyLimits.ts";
import { loadNotebookStudyAccess, requireOwnedNotebook, type NotebookStudyAccess } from "./settings.ts";
import { boundedMaterialJson, confirmedMaterialPut, materialObjectKey, materialObjectConfirmed } from "./storage.ts";
import { deleteNotebookMaterial, deleteNotebookMaterials, type MaterialSource } from "./lifecycle.ts";
import { asMaterialStore, selectMaterialStore } from "../studyDomain/materials.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";

export type MaterialHandlerOptions = {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env?: CloudflareEnv) => Promise<User>;
  access?: (client: SupabaseClient, userId: string) => Promise<NotebookStudyAccess>;
  ownedNotebook?: (client: SupabaseClient, userId: string, notebookId: string) => Promise<void>;
};

export function materialRpcResult(result: unknown): Record<string, any> {
  const r = (Array.isArray(result) ? result[0] : result) as Record<string, any>;
  if (r?.ok === true) return r;
  const reason = String(r?.reason || "unconfirmed");
  const status = reason === "locked" ? 403 : reason === "missing" ? 404 : reason === "quota" ? 413 : reason === "conflict" ? 409 : reason === "invalid" ? 400 : 503;
  reject(status, `material_${reason}`, copy[reason as keyof typeof copy] || copy.unconfirmed);
}

async function ownedMaterial(source: MaterialSource, userId: string, id: unknown): Promise<Record<string, any>> {
  if (!validMaterialId(id)) reject(400, "invalid_material", copy.invalid);
  const row = checked(await asMaterialStore(source).ownedMaterial(userId, id));
  if (!row) reject(404, "material_missing", copy.missing);
  return row;
}

export async function notebookMaterialQuota(source: MaterialSource, userId: string, notebookId?: string): Promise<MaterialQuota> {
  const quota = checked(await asMaterialStore(source).rpc("notebook_material_quota", { p_user_id: userId, p_notebook_id: notebookId || null }));
  return { byteTotal: Number(quota.byteTotal) || 0, byteLimit: NOTEBOOK_MATERIAL_LIMITS.maxAccountBytes,
    materialCount: Number(quota.materialCount) || 0, materialLimit: NOTEBOOK_MATERIAL_LIMITS.maxMaterialsPerBook };
}

export async function storeMaterialAsset(source: MaterialSource, bucket: CloudflareR2BucketBinding, userId: string, row: Record<string, any>, part: string,
  bytes: ReadableStream<Uint8Array>, byteSize: number, sha256: string, contentType: string, document?: MaterialPagesDocument, expectedPagesHash?: string,
  options: { deadlineMs?: number } = {}): Promise<Record<string, any>> {
  const store = asMaterialStore(source);
  const deadlineMs = Math.max(1, Math.min(options.deadlineMs || NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs, NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs));
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, rejectTimeout) => { timer = setTimeout(() => {
    const cause = Object.assign(new Error(copy.unconfirmed), { statusCode: 503, reason: "material_upload_timed_out" });
    void bytes.cancel(cause).catch(() => {});
    rejectTimeout(cause);
  }, deadlineMs); });
  const within = <T>(operation: PromiseLike<T>): Promise<T> => Promise.race([Promise.resolve(operation), deadline]);
  try {
  const key = materialObjectKey(userId, row.id, part, sha256);
  const reservation = materialRpcResult(checked(await within(store.rpc("reserve_notebook_material_asset", {
    p_user_id: userId, p_material_id: row.id, p_part: part, p_object_key: key, p_sha256: sha256, p_byte_size: byteSize, p_expected_pages_sha256: expectedPagesHash || null,
  }))));
  // Repeated PUTs are content-addressed. A complete confirmed object can be finalized after a lost acknowledgement.
  const existing = reservation.status === "ready" && await within(materialObjectConfirmed(bucket, key, { byteSize, sha256, userId, contentType }));
  const remaining = deadlineMs - (Date.now() - started);
  if (remaining <= 0) {
    const cause = Object.assign(new Error(copy.unconfirmed), { statusCode: 503, reason: "material_upload_timed_out" });
    void bytes.cancel(cause).catch(() => {});
    throw cause;
  }
  if (!existing) await within(confirmedMaterialPut(bucket, key, bytes, { byteSize, sha256, userId, contentType, deadlineMs: remaining }));
  const status = document && document.pages.every(page => page.status === "ready") ? "ready" : "uploaded";
  // A failed/lost finalization response must not delete an object whose pointer may already be committed.
  // Pending bytes remain counted and the same deterministic PUT can be retried; maintenance cleans abandoned writes.
  const finalized = checked(await within(store.rpc("finalize_notebook_material_asset", {
    p_user_id: userId, p_material_id: row.id, p_object_key: key, p_status: status,
    p_outline: document?.outline || [], p_text_tokens: document ? document.pages.reduce((sum, page) => sum + estimateNotebookTextTokens(page.text), 0) : 0,
    p_expected_pages_sha256: expectedPagesHash || null,
  })));
  if (reservation.status === "pending" && finalized?.ok === false && ["missing", "conflict"].includes(finalized.reason)) {
    // Deletion may finish while R2 consumes the body. Remove this late object too.
    const cleanup = { p_user_id: userId, p_material_id: row.id, p_object_key: key };
    if (checked(await within(store.rpc("claim_notebook_material_asset_cleanup", { ...cleanup, p_before: null }))) === true) {
      await within(bucket.delete(key));
      checked(await within(store.rpc("rollback_notebook_material_asset", cleanup)));
    }
  }
  const result = materialRpcResult(finalized);
  if (typeof result.obsoleteKey === "string") {
    try {
      const cleanup = { p_user_id: userId, p_material_id: row.id, p_object_key: result.obsoleteKey };
      if (checked(await within(store.rpc("claim_notebook_material_asset_cleanup", { ...cleanup, p_before: null }))) === true) {
        await within(bucket.delete(result.obsoleteKey));
        checked(await within(store.rpc("rollback_notebook_material_asset", cleanup)));
      }
    } catch { /* Old bytes remain counted until maintenance retries deletion. */ }
  }
  return result.material;
  } finally { clearTimeout(timer); }
}

export function createNotebookMaterialHandler(options: MaterialHandlerOptions = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      if (!notebookStudyEnabled(env)) reject(403, "notebook_study_disabled", studyCopy.disabled);
      const bucket = env.R2_NOTEBOOK_MATERIALS;
      if (!bucket) reject(503, "material_storage_unconfigured", copy.unavailable);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const writable = (await (options.access || loadNotebookStudyAccess)(client, user.id)).writable;
      const store = selectMaterialStore(env, client);
      const notebookStore = selectNotebookStudyStore(env, client);
      if (writable) checked(await store.rpc("notebook_material_refresh_retention", { p_user_id: user.id }));
      const ownedNotebook = (_client: SupabaseClient, userId: string, notebookId: string) => options.ownedNotebook
        ? options.ownedNotebook(client, userId, notebookId) : requireOwnedNotebook(notebookStore, userId, notebookId);
      const url = new URL(request.url);
      if (request.method === "GET" || request.method === "PUT") {
        const row = await ownedMaterial(store, user.id, url.searchParams.get("materialId"));
        if (row.status === "deleting") reject(409, "material_conflict", copy.conflict);
        await ownedNotebook(client, user.id, row.notebook_id);
        const part = url.searchParams.get("part") || "original";
        if (!["original", "pages"].includes(part)) reject(400, "invalid_material", copy.invalid);
        if (request.method === "GET") {
          const key = part === "original" ? row.original_key : row.pages_key;
          if (!key) reject(409, "material_incomplete", copy.incomplete);
          const object = await bucket.get(key);
          if (!object) reject(503, "material_storage_unconfirmed", copy.unconfirmed);
          return new Response(object.body, { headers: { "Content-Type": part === "pages" ? "application/json" : row.content_type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
            ...(part === "pages" ? { "X-Material-Pages-Hash": row.pages_key.split("/").at(-1) } : {}) } });
        }
        if (!writable) reject(403, "notebook_study_locked", copy.locked);
        if (part === "original") {
          const type = String(request.headers.get("content-type") || "").split(";", 1)[0].trim();
          if (type !== row.content_type || request.headers.get("x-content-sha256") !== row.sha256 || !request.body) reject(400, "invalid_material", copy.invalid);
          if (Number(request.headers.get("content-length")) > row.byte_size) reject(413, "material_too_large", copy.tooLarge);
          const stored = await storeMaterialAsset(store, bucket, user.id, row, part, request.body, Number(row.byte_size), row.sha256, type);
          return reply(200, { ok: true, material: publicMaterial(stored) });
        }
        let document: MaterialPagesDocument;
        try { document = validateMaterialPages(await boundedMaterialJson(request, NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes), row.page_count); }
        catch (error) { if ((error as { statusCode?: number }).statusCode) throw error; return reject(400, "invalid_material_pages", copy.invalid); }
        const bytes = new TextEncoder().encode(JSON.stringify(document));
        if (bytes.byteLength > NOTEBOOK_MATERIAL_LIMITS.maxPagesPayloadBytes) reject(413, "material_too_large", copy.tooLarge);
        const expected = request.headers.get("x-material-pages-revision") || "";
        if (expected && !materialHashPattern.test(expected)) reject(400, "invalid_material", copy.invalid);
        const stored = await storeMaterialAsset(store, bucket, user.id, row, part, new Blob([bytes]).stream(), bytes.byteLength, await contentHash(bytes), "application/json", document, expected);
        return reply(200, { ok: true, material: publicMaterial(stored) });
      }
      if (request.method !== "POST") reject(405, "method_not_allowed", studyCopy.unknownAction);
      const body = await boundedMaterialJson(request, 8192) as Record<string, unknown>;
      if (!body || typeof body !== "object" || Array.isArray(body)) reject(400, "invalid_material", copy.invalid);
      if (body.action === "delete") {
        if (!writable) reject(403, "notebook_study_locked", copy.locked);
        const row = await ownedMaterial(store, user.id, body.materialId);
        await ownedNotebook(client, user.id, row.notebook_id);
        await deleteNotebookMaterial(store, user.id, row.id, bucket);
        return reply(200, { ok: true, deleted: true });
      }
      if (!validNotebookStudyId(body.notebookId)) reject(400, "invalid_material", copy.invalid);
      await ownedNotebook(client, user.id, body.notebookId);
      if (body.action === "deleteNotebookMaterials") {
        if (!writable) reject(403, "notebook_study_locked", copy.locked);
        await deleteNotebookMaterials(store, user.id, bucket, [body.notebookId]);
        return reply(200, { ok: true, deleted: true });
      }
      if (body.action === "moveNotebookMaterials") {
        if (!writable) reject(403, "notebook_study_locked", copy.locked);
        if (!validNotebookStudyId(body.destinationId)) reject(400, "invalid_material", copy.invalid);
        await ownedNotebook(client, user.id, body.destinationId);
        materialRpcResult(checked(await store.rpc("move_notebook_materials", { p_user_id: user.id, p_source_id: body.notebookId, p_destination_id: body.destinationId })));
        return reply(200, { ok: true });
      }
      if (body.action === "list") {
        const rows = checked(await store.listMaterials(user.id, body.notebookId as string));
        return reply(200, { ok: true, materials: (rows || []).map(publicMaterial), writable, quota: await notebookMaterialQuota(store, user.id, body.notebookId) });
      }
      if (body.action === "quota") return reply(200, { ok: true, quota: await notebookMaterialQuota(store, user.id, body.notebookId), writable });
      if (body.action === "prepare") {
        if (!writable) reject(403, "notebook_study_locked", copy.locked);
        let material;
        try { material = validateMaterialUpload(body); } catch { return reject(400, "invalid_material", copy.invalid); }
        const result = materialRpcResult(checked(await store.rpc("prepare_notebook_material", {
          p_user_id: user.id, p_id: crypto.randomUUID(), p_notebook_id: material.notebookId, p_section_id: material.sectionId,
          p_kind: material.kind, p_title: material.title, p_byte_size: material.byteSize, p_page_count: material.pageCount,
          p_sha256: material.sha256, p_content_type: material.contentType,
        })));
        return reply(200, { ok: true, material: publicMaterial(result.material), duplicate: result.duplicate === true });
      }
      reject(400, "unknown_action", studyCopy.unknownAction);
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleNotebookMaterialRequest = createNotebookMaterialHandler();
