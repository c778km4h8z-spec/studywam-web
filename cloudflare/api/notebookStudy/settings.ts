import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { loadEffectiveEntitlement } from "../../compat/_lib/effective-entitlement.ts";
import { containsSensitivePersonalInfo, cleanMemoryContent } from "../../../shared/learningMemory.ts";
import { notebookPayload } from "../../../shared/notebooks.ts";
import { validNotebookStudyId } from "../../../shared/notebookStudy.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { notebookStudyServerCopy as copy } from "../../../shared/copy/notebookStudy.ts";
import { checked, featureErrorResponse, reject, reply } from "../feature-http.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import type { CloudflareEnv } from "../types.ts";
import { asNotebookStudyStore, selectNotebookStudyStore, type NotebookStudyStore, type NotebookStudySettings } from "../studyDomain/notebooks.ts";

export type NotebookStudyAccess = { writable: boolean };
export type { NotebookStudySettings };
/** A Supabase client (today) or the store STUDY_RECORDS_STORE selects (studyDomain/notebooks.ts). */
export type NotebookStudySource = SupabaseClient | NotebookStudyStore;

async function boundedSettingsBody(request: Request): Promise<string> {
  const limit = 8192;
  if (Number(request.headers.get("content-length")) > limit) reject(413, "payload_too_large", copy.invalid);
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel(); reject(413, "payload_too_large", copy.invalid); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

export async function loadNotebookStudyAccess(client: SupabaseClient, userId: string): Promise<NotebookStudyAccess> {
  if (isAllFreeProductMode(await readProductMode(client))) return { writable: true };
  const [admin, entitlement] = await Promise.all([
    client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle(),
    loadEffectiveEntitlement(client, userId),
  ]);
  checked(admin);
  return { writable: Boolean(admin.data || entitlement.row?.unlocked === true || entitlement.features.notebookStudy) };
}

/** The account's synced, live notebook is the ownership authority. */
export async function requireOwnedNotebook(source: NotebookStudySource, userId: string, notebookId: string): Promise<void> {
  const row = await asNotebookStudyStore(source).notebookRow(userId, notebookId);
  if (!row || row.deleted_at || notebookPayload(row.payload)?.id !== notebookId) reject(404, "notebook_not_found", copy.notebookMissing);
}

export async function readNotebookStudySettings(source: NotebookStudySource, userId: string, notebookId: string): Promise<NotebookStudySettings | null> {
  return asNotebookStudyStore(source).readSettings(userId, notebookId);
}

export async function deleteNotebookStudySettings(source: NotebookStudySource, userId: string, notebookIds: string[]): Promise<void> {
  if (!notebookIds.length) return;
  await asNotebookStudyStore(source).cleanupSettings(userId, notebookIds);
  // Placement survives deletion so history can identify the now-deleted notebook.
}

export function createNotebookStudySettingsHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env?: CloudflareEnv) => Promise<User>;
  access?: (client: SupabaseClient, userId: string) => Promise<NotebookStudyAccess>;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      if (request.method !== "POST") reject(405, "method_not_allowed", copy.unknownAction);
      // Do not construct a client or query a new table while F11 is disabled.
      if (!notebookStudyEnabled(env)) reject(403, "notebook_study_disabled", copy.disabled);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const bodyText = await boundedSettingsBody(request);
      let body: Record<string, unknown>;
      try { body = JSON.parse(bodyText); } catch { return reject(400, "invalid_request", copy.invalid); }
      if (!body || typeof body !== "object" || Array.isArray(body) || !validNotebookStudyId(body.notebookId)
        || Object.keys(body).some(key => !["action", "notebookId", "brief", "updatedAt"].includes(key))) reject(400, "invalid_request", copy.invalid);
      if (typeof body.action !== "string" || !["get", "put"].includes(body.action)) reject(400, "unknown_action", copy.unknownAction);
      const access = await (options.access || loadNotebookStudyAccess)(client, user.id);
      if (body.action === "put" && !access.writable) reject(403, "notebook_study_locked", copy.locked);
      const store = selectNotebookStudyStore(env, client);
      await requireOwnedNotebook(store, user.id, body.notebookId);
      if (body.action === "put") {
        if (typeof body.brief !== "string" || typeof body.updatedAt !== "string" || !Number.isFinite(Date.parse(body.updatedAt))) reject(400, "invalid_request", copy.invalid);
        const brief = cleanMemoryContent(body.brief);
        if (Array.from(brief).length > 500) reject(400, "notebook_brief_too_long", copy.briefTooLong);
        if (containsSensitivePersonalInfo(brief)) reject(400, "notebook_brief_sensitive", copy.sensitive);
        // The store rechecks ownership and applies last-write-wins atomically.
        const result = await store.putSettings(user.id, body.notebookId, brief, new Date(body.updatedAt).toISOString());
        if (!result.ok) reject(404, "notebook_not_found", copy.notebookMissing);
      }
      return reply(200, { ok: true, settings: await readNotebookStudySettings(store, user.id, body.notebookId), writable: access.writable });
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleNotebookStudySettingsRequest = createNotebookStudySettingsHandler();
