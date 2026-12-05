import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { checked } from "../feature-http.ts";
import { HttpError } from "../backup/records.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { canonicalJson, formatMicros, postgresJsonbBytes, timestampMicros } from "../backup/d1Encoding.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { TEAMMATES_CLOUD_PREFIX } from "../../../shared/teammatesCloud.ts";

/**
 * The complete-conversation catalog (P4): R2 object pointers, operation receipts, notebook placement and search
 * metadata (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2, commit_study_conversation and its two wrappers; PR 2b-2).
 * Supabase runs the three SQL functions; D1 runs the same steps as one batch, so the pointer CAS, the receipt,
 * the placement and the metadata commit together or not at all.
 */

export type ConversationRow = {
  user_id: string; conversation_id: string; revision: number; content_hash: string;
  object_key: string; image_mode: "text" | "full"; updated_at: string;
};
export type ConversationListRow = Pick<ConversationRow, "conversation_id" | "revision" | "content_hash" | "image_mode" | "updated_at">;
export type ConversationPlacementRow = { notebook_id: string | null; study_mode: string | null; revision: number };
export type ConversationSearchRow = { revision: number; metadata: any };
export type ConversationReceipt =
  | { ok: true; revision: number; contentHash: string; replayed?: true }
  | { ok: false; reason: "conversation_conflict"; revision: number };

export type ConversationCommit = {
  userId: string; conversationId: string; expectedRevision: number; operationId: string;
  contentHash: string; objectKey: string; imageMode: string;
  /** plain: commit_study_conversation; placement: its notebook wrapper; search: the search-metadata wrapper. */
  mode: "plain" | "placement" | "search";
  placement?: Record<string, unknown> | null;
  searchMetadata?: unknown;
  messageVersions?: Record<string, string>;
};

export interface ConversationStore {
  /** Newest first. `teammates` lists only `tm:` documents; otherwise they are excluded. */
  list(userId: string, options: { teammates: boolean; offset: number; limit: number }): Promise<ConversationListRow[]>;
  get(userId: string, conversationId: string): Promise<ConversationRow | null>;
  placement(userId: string, conversationId: string): Promise<ConversationPlacementRow | null>;
  searchMetadata(userId: string, conversationId: string): Promise<ConversationSearchRow | null>;
  commit(input: ConversationCommit): Promise<ConversationReceipt>;
}

export function createSupabaseConversationStore(client: SupabaseClient): ConversationStore {
  const columns = "conversation_id,revision,content_hash,image_mode,updated_at";
  return {
    async list(userId, { teammates, offset, limit }) {
      const base = client.from("study_conversations").select(columns).eq("user_id", userId);
      const filtered = teammates ? base.like("conversation_id", `${TEAMMATES_CLOUD_PREFIX}%`)
        : base.not("conversation_id", "like", `${TEAMMATES_CLOUD_PREFIX}%`);
      return checked(await filtered.order("updated_at", { ascending: false }).order("conversation_id").range(offset, offset + limit - 1)) as ConversationListRow[];
    },
    async get(userId, conversationId) {
      return checked(await client.from("study_conversations").select("*").eq("user_id", userId).eq("conversation_id", conversationId).maybeSingle()) as ConversationRow | null;
    },
    async placement(userId, conversationId) {
      return checked(await client.from("notebook_study_conversation_placement").select("notebook_id,study_mode,revision")
        .eq("user_id", userId).eq("conversation_id", conversationId).maybeSingle()) as ConversationPlacementRow | null;
    },
    async searchMetadata(userId, conversationId) {
      return checked(await client.from("study_conversation_search_metadata").select("revision,metadata")
        .eq("user_id", userId).eq("conversation_id", conversationId).maybeSingle()) as ConversationSearchRow | null;
    },
    async commit(input) {
      const base = { p_user_id: input.userId, p_conversation_id: input.conversationId, p_expected_revision: input.expectedRevision,
        p_operation_id: input.operationId, p_content_hash: input.contentHash, p_object_key: input.objectKey, p_image_mode: input.imageMode };
      const name = input.mode === "search" ? "commit_study_conversation_search_metadata"
        : input.mode === "placement" ? "commit_notebook_study_conversation" : "commit_study_conversation";
      const params = input.mode === "search"
        ? { ...base, p_placement: input.placement ?? null, p_search_metadata: input.searchMetadata ?? null, p_message_versions: input.messageVersions ?? {} }
        : input.mode === "placement" ? { ...base, p_placement: input.placement } : base;
      return checked(await client.rpc(name, params)) as ConversationReceipt;
    },
  };
}

// ---- D1 ----

const HEX64 = /^[a-f0-9]{64}$/;
const NOTEBOOK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const STUDY_MODES = new Set(["preview", "learn", "review", "practice", "ask"]);
const MAX_ATTEMPTS = 4;

/** Postgres raised inside the RPC; checked() turned every such error into one 503. Keep that answer. */
const storageFailure = (reason: string): never => checked({ data: null, error: { message: reason } }) as never;

/** Every statement the D1 store prepares; the contract test asserts each one names user_id. */
export const D1_CONVERSATION_SQL = {
  list: `SELECT conversation_id, revision, content_hash, image_mode, updated_at FROM study_conversations
WHERE user_id = ?1 AND (substr(conversation_id, 1, 3) = 'tm:') = ?2 ORDER BY updated_at DESC, conversation_id ASC LIMIT ?3 OFFSET ?4`,
  get: `SELECT user_id, conversation_id, revision, content_hash, object_key, image_mode, updated_at FROM study_conversations WHERE user_id = ?1 AND conversation_id = ?2`,
  placement: `SELECT notebook_id, study_mode, revision FROM notebook_study_conversation_placement WHERE user_id = ?1 AND conversation_id = ?2`,
  searchMetadata: `SELECT revision, metadata FROM study_conversation_search_metadata WHERE user_id = ?1 AND conversation_id = ?2`,
  receipt: `SELECT content_hash, revision FROM study_conversation_receipts WHERE user_id = ?1 AND conversation_id = ?2 AND operation_id = ?3`,
  // ?1 user ?2 id ?3 next revision ?4 hash ?5 key ?6 image mode ?7 now ?8 expected revision
  insertConversation: `INSERT INTO study_conversations (user_id, conversation_id, revision, content_hash, object_key, image_mode, updated_at)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE ?8 = 0 AND NOT EXISTS (SELECT 1 FROM study_conversations WHERE user_id = ?1 AND conversation_id = ?2)`,
  updateConversation: `UPDATE study_conversations SET revision = ?3, content_hash = ?4, object_key = ?5, image_mode = ?6, updated_at = ?7
WHERE user_id = ?1 AND conversation_id = ?2 AND revision = ?8`,
  casGuard: `INSERT INTO study_batch_abort (reason) SELECT 'cas_miss' WHERE changes() <> 1`,
  insertReceipt: `INSERT INTO study_conversation_receipts (user_id, conversation_id, operation_id, content_hash, revision) VALUES (?1, ?2, ?3, ?4, ?5)`,
  // ?1 user ?2 notebook id
  notebookGuard: `INSERT INTO study_batch_abort (reason) SELECT 'notebook_not_found'
WHERE NOT EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2 AND deleted_at IS NULL)`,
  upsertPlacement: `INSERT INTO notebook_study_conversation_placement (user_id, conversation_id, notebook_id, study_mode, revision) VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (user_id, conversation_id) DO UPDATE SET notebook_id = excluded.notebook_id, study_mode = excluded.study_mode, revision = excluded.revision`,
  upsertSearchMetadata: `INSERT INTO study_conversation_search_metadata (user_id, conversation_id, revision, metadata) VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (user_id, conversation_id) DO UPDATE SET revision = excluded.revision, metadata = excluded.metadata`,
  deleteUser: [
    `DELETE FROM study_conversation_search_metadata WHERE user_id = ?1`,
    `DELETE FROM notebook_study_conversation_placement WHERE user_id = ?1`,
    `DELETE FROM study_conversation_receipts WHERE user_id = ?1`,
    `DELETE FROM study_conversations WHERE user_id = ?1`,
  ],
} as const;

const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const utf8 = (text: string) => new TextEncoder().encode(text).byteLength;
/** conversation_search_metadata_json_bytes: compact JSON bytes, counted structurally (no printing whitespace). */
const compactBytes = (value: unknown) => utf8(canonicalJson(value));

/** The checks commit_study_conversation_search_metadata makes before it writes; any failure is an RPC error. */
function validateSearchCommit(metadata: unknown, versions: unknown) {
  const fail = () => storageFailure("invalid_conversation_search_metadata");
  if (!isObject(versions) || postgresJsonbBytes(versions) > 8_388_608
    || Object.entries(versions).some(([key, value]) => key === "" || typeof value !== "string" || !HEX64.test(value))) {
    storageFailure("invalid_conversation_message_versions");
  }
  if (metadata === null || metadata === undefined) return;
  if (!Object.keys(versions as object).length || !isObject(metadata) || metadata.schemaVersion !== 1 || !Array.isArray(metadata.entries)
    || Object.keys(metadata).some((key) => key !== "schemaVersion" && key !== "entries") || postgresJsonbBytes(metadata) > 131_072
    || (metadata as Record<string, any>).entries.length > 1000) fail();
  const seen = new Set<string>();
  for (const entry of (metadata as Record<string, any>).entries) {
    if (!isObject(entry) || Object.keys(entry).some((key) => !["messageId", "role", "messageHash", "webSearch", "searchSources", "searchStatus"].includes(key))
      || typeof entry.messageId !== "string" || entry.messageId.length < 1 || [...entry.messageId].length > 256
      || (entry.role !== "user" && entry.role !== "assistant") || typeof entry.messageHash !== "string" || !HEX64.test(entry.messageHash)
      || (versions as Record<string, string>)[entry.messageId] !== entry.messageHash) fail();
    if (entry.role === "user") {
      if (entry.webSearch !== true || "searchSources" in entry || "searchStatus" in entry) fail();
    } else {
      if ("webSearch" in entry || !("searchSources" in entry || "searchStatus" in entry)
        || ("searchStatus" in entry && !["unavailable", "limit_reached", "no_results"].includes(entry.searchStatus))) fail();
      if ("searchSources" in entry) {
        if (!Array.isArray(entry.searchSources) || entry.searchSources.length > 10) fail();
        for (const source of entry.searchSources) {
          const length = (value: unknown) => (typeof value === "string" ? [...value].length : -1);
          if (!isObject(source) || Object.keys(source).some((key) => !["title", "url", "site", "publishedAt"].includes(key))
            || length(source.title) < 1 || length(source.title) > 200 || length(source.url) < 1 || length(source.url) > 2048
            || !String(source.url).startsWith("https://") || length(source.site) < 1 || length(source.site) > 253
            || ("publishedAt" in source && typeof source.publishedAt !== "string")) fail();
        }
      }
    }
    if (seen.has(entry.messageId)) fail();
    seen.add(entry.messageId);
  }
  if (compactBytes(metadata) > 65_536) fail();
}

function validPlacementShape(placement: unknown): placement is Record<string, string | null> {
  return isObject(placement) && Object.keys(placement).length > 0
    && Object.keys(placement).every((key) => key === "notebookId" || key === "studyMode")
    && Object.values(placement).every((value) => value === null || typeof value === "string");
}

export function createD1ConversationStore(db: D1DatabaseLike, options: { now?: () => Date } = {}): ConversationStore & { deleteUser(userId: string): Promise<void> } {
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  const nowMicros = () => formatMicros(timestampMicros((options.now?.() ?? new Date()).toISOString()));
  const parseMetadata = (text: string) => { try { return JSON.parse(text); } catch { return null; } };

  return {
    async list(userId, { teammates, offset, limit }) {
      const result = await sql(D1_CONVERSATION_SQL.list, userId, teammates ? 1 : 0, limit, offset).all<ConversationListRow>();
      return result.results.map((row) => ({ ...row, revision: Number(row.revision) }));
    },
    async get(userId, conversationId) {
      const row = await sql(D1_CONVERSATION_SQL.get, userId, conversationId).first<ConversationRow>();
      return row ? { ...row, revision: Number(row.revision) } : null;
    },
    async placement(userId, conversationId) {
      const row = await sql(D1_CONVERSATION_SQL.placement, userId, conversationId).first<ConversationPlacementRow>();
      return row ? { ...row, revision: Number(row.revision) } : null;
    },
    async searchMetadata(userId, conversationId) {
      const row = await sql(D1_CONVERSATION_SQL.searchMetadata, userId, conversationId).first<{ revision: number; metadata: string }>();
      return row ? { revision: Number(row.revision), metadata: parseMetadata(row.metadata) } : null;
    },

    async commit(input) {
      const { userId, conversationId: id, expectedRevision: expected, operationId, contentHash, objectKey, imageMode } = input;
      if (!Number.isSafeInteger(expected) || expected < 0 || !HEX64.test(contentHash) || !HEX64.test(operationId)
        || (imageMode !== "text" && imageMode !== "full") || objectKey !== `${userId}/documents/${contentHash}.json`) {
        storageFailure("invalid_conversation_commit");
      }
      const placement = (input.mode === "search" ? input.placement ?? null : input.mode === "placement" ? input.placement : null) as Record<string, string | null> | null | undefined;
      if (input.mode === "search") validateSearchCommit(input.searchMetadata, input.messageVersions ?? {});
      if (input.mode === "placement" || (input.mode === "search" && placement !== null)) {
        if (!validPlacementShape(placement)) storageFailure("invalid_notebook_study_placement");
      }

      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const receipt = await sql(D1_CONVERSATION_SQL.receipt, userId, id, operationId).first<{ content_hash: string; revision: number }>();
        if (receipt) {
          if (receipt.content_hash !== contentHash) storageFailure("operation_reused");
          return { ok: true, revision: Number(receipt.revision), contentHash: receipt.content_hash, replayed: true };
        }
        const current = await sql(D1_CONVERSATION_SQL.get, userId, id).first<ConversationRow>();
        const currentRevision = current ? Number(current.revision) : 0;
        if (currentRevision !== expected) return { ok: false, reason: "conversation_conflict", revision: currentRevision };
        const next = expected + 1;
        const at = nowMicros();
        // Placement and metadata change only through commits of this conversation, which the pointer CAS
        // serialises: if another commit lands after these reads, this batch's CAS misses and it re-reads.
        const statements: D1PreparedStatementLike[] = [
          current ? sql(D1_CONVERSATION_SQL.updateConversation, userId, id, next, contentHash, objectKey, imageMode, at, expected)
            : sql(D1_CONVERSATION_SQL.insertConversation, userId, id, next, contentHash, objectKey, imageMode, at, expected),
          sql(D1_CONVERSATION_SQL.casGuard),
          sql(D1_CONVERSATION_SQL.insertReceipt, userId, id, operationId, contentHash, next),
        ];
        if (placement) {
          const previous = await sql(D1_CONVERSATION_SQL.placement, userId, id).first<ConversationPlacementRow>();
          const previousNotebook = previous?.notebook_id ?? null;
          const nextNotebook = "notebookId" in placement ? placement.notebookId : previousNotebook;
          const nextMode = "studyMode" in placement ? placement.studyMode
            : "notebookId" in placement && nextNotebook !== previousNotebook ? null : previous?.study_mode ?? null;
          if (nextNotebook !== null) {
            if (!NOTEBOOK_ID.test(nextNotebook)) storageFailure("invalid_notebook_id");
            if (nextNotebook !== previousNotebook) statements.push(sql(D1_CONVERSATION_SQL.notebookGuard, userId, nextNotebook));
          } else if (nextMode !== null) storageFailure("invalid_notebook_study_placement");
          if (nextMode !== null && !STUDY_MODES.has(nextMode)) storageFailure("invalid_notebook_study_placement");
          statements.push(sql(D1_CONVERSATION_SQL.upsertPlacement, userId, id, nextNotebook, nextMode, next));
        }
        if (input.mode === "search") {
          const versions = input.messageVersions ?? {};
          const incoming = isObject(input.searchMetadata) ? input.searchMetadata.entries as Array<Record<string, any>> : [];
          const oldRow = await sql(D1_CONVERSATION_SQL.searchMetadata, userId, id).first<{ revision: number; metadata: string }>();
          const old = oldRow ? parseMetadata(oldRow.metadata) : null;
          const replaced = new Set(incoming.map((entry) => entry.messageId));
          const kept = (Array.isArray(old?.entries) ? old.entries as Array<Record<string, any>> : [])
            .filter((entry) => versions[entry.messageId] === entry.messageHash && !replaced.has(entry.messageId));
          const entries = [...kept, ...incoming].sort((left, right) => (left.messageId < right.messageId ? -1 : left.messageId > right.messageId ? 1 : 0));
          const merged = { schemaVersion: 1, entries };
          if (entries.length > 1000 || compactBytes(merged) > 65_536) storageFailure("conversation_search_metadata_too_large");
          // No empty sidecar for a metadata-free operation; an existing one is rewritten so stale entries stop.
          if (oldRow || (input.searchMetadata !== null && input.searchMetadata !== undefined)) {
            statements.push(sql(D1_CONVERSATION_SQL.upsertSearchMetadata, userId, id, next, canonicalJson(merged)));
          }
        }
        try {
          await db.batch(statements);
        } catch (error) {
          const message = String((error as { message?: unknown })?.message ?? error);
          // Lost the CAS or a concurrent same-operation receipt: re-read and answer from the new state.
          if (/cas_miss|UNIQUE constraint failed: study_conversation_receipts/.test(message)) continue;
          if (/notebook_not_found/.test(message)) storageFailure("notebook_not_found");
          storageFailure("conversation_commit_failed");
        }
        return { ok: true, revision: next, contentHash };
      }
      throw new HttpError(503, cloudServerCopy.saveUnconfirmed, "conversation_commit_contended");
    },

    async deleteUser(userId) {
      await db.batch(D1_CONVERSATION_SQL.deleteUser.map((text) => sql(text, userId)));
    },
  };
}

type SelectionEnv = Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">;

/** Same switch as the rest of the study domain (backup/storeSelection.ts). readonly refuses commits. */
export function selectConversationStore(env: Partial<SelectionEnv>, client: SupabaseClient): ConversationStore {
  const mode = studyRecordsStoreMode(env);
  if (mode === null) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  if (mode === "readonly") {
    const base = createSupabaseConversationStore(client);
    return { ...base, commit: async () => { throw new HttpError(503, cloudServerCopy.saveUnconfirmed, "study_records_readonly"); } };
  }
  if (mode === "d1") {
    if (!env.STUDY_DB) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    return createD1ConversationStore(env.STUDY_DB);
  }
  return createSupabaseConversationStore(client);
}
