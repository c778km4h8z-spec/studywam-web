import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike } from "../types.ts";
import { checked } from "../feature-http.ts";
import { HttpError } from "../backup/records.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { canonicalTimestamp, D1EncodingError } from "../backup/d1Encoding.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";

/**
 * Notebook-study settings and the notebook ownership check (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2,
 * put / cleanup_notebook_study_settings; PR 2b). The live notebook row is in study_records, so on D1 both live
 * in STUDY_DB and every check-then-write is one statement. STUDY_RECORDS_STORE picks the store for the whole domain.
 */

export type NotebookStudySettings = { notebookId: string; brief: string; updatedAt: string };
export type NotebookRow = { payload: unknown; deleted_at: string | null };

export interface NotebookStudyStore {
  notebookRow(userId: string, notebookId: string): Promise<NotebookRow | null>;
  readSettings(userId: string, notebookId: string): Promise<NotebookStudySettings | null>;
  /** Last-write-wins on updatedAt, only while the notebook is live. An older write is a successful no-op. */
  putSettings(userId: string, notebookId: string, brief: string, updatedAt: string): Promise<{ ok: true } | { ok: false; reason: "notebook_not_found" }>;
  /** Deletes settings of notebooks that are tombstoned right now; a restored notebook keeps its new settings. */
  cleanupSettings(userId: string, notebookIds: string[]): Promise<number>;
}

export function isNotebookStudyStore(value: unknown): value is NotebookStudyStore {
  return Boolean(value) && typeof (value as NotebookStudyStore).putSettings === "function";
}

export function createSupabaseNotebookStudyStore(client: SupabaseClient): NotebookStudyStore {
  return {
    async notebookRow(userId, notebookId) {
      return checked(await client.from("study_records").select("payload,deleted_at")
        .eq("user_id", userId).eq("record_type", "notebook").eq("local_id", notebookId).maybeSingle()) as NotebookRow | null;
    },
    async readSettings(userId, notebookId) {
      const row = checked(await client.from("notebook_study_settings").select("notebook_id,brief,updated_at")
        .eq("user_id", userId).eq("notebook_id", notebookId).maybeSingle()) as { notebook_id: string; brief: string; updated_at: string } | null;
      return row ? { notebookId: row.notebook_id, brief: row.brief, updatedAt: row.updated_at } : null;
    },
    async putSettings(userId, notebookId, brief, updatedAt) {
      // RPC rechecks ownership and applies last-write-wins atomically.
      const result = checked(await client.rpc("put_notebook_study_settings", {
        p_user_id: userId, p_notebook_id: notebookId, p_brief: brief, p_updated_at: updatedAt,
      })) as { reason?: string } | null;
      return result?.reason === "notebook_not_found" ? { ok: false, reason: "notebook_not_found" } : { ok: true };
    },
    async cleanupSettings(userId, notebookIds) {
      if (!notebookIds.length) return 0;
      return Number(checked(await client.rpc("cleanup_notebook_study_settings", { p_user_id: userId, p_notebook_ids: notebookIds })) || 0);
    },
  };
}

const ID_CHUNK = 90; // D1 allows 100 bound parameters per statement.

/** Every statement the D1 store prepares; the contract test asserts each one names user_id. */
export const D1_NOTEBOOK_STUDY_SQL = {
  notebookRow: `SELECT payload, deleted_at FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2`,
  readSettings: `SELECT notebook_id, brief, updated_at FROM notebook_study_settings WHERE user_id = ?1 AND notebook_id = ?2`,
  // One statement: the live-notebook check and the newer-only upsert cannot interleave with a tombstone write.
  putSettings: `INSERT INTO notebook_study_settings (user_id, notebook_id, brief, updated_at)
SELECT ?1, ?2, ?3, ?4
WHERE EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2 AND deleted_at IS NULL)
ON CONFLICT (user_id, notebook_id) DO UPDATE SET brief = excluded.brief, updated_at = excluded.updated_at
WHERE excluded.updated_at > notebook_study_settings.updated_at`,
  liveNotebook: `SELECT count(*) AS n FROM study_records WHERE user_id = ?1 AND record_type = 'notebook' AND local_id = ?2 AND deleted_at IS NULL`,
  // ?1 user, notebook ids follow as ?2..
  cleanupSettings: (count: number) => `DELETE FROM notebook_study_settings
WHERE user_id = ?1 AND notebook_id IN (${Array.from({ length: count }, (_, i) => `?${i + 2}`).join(",")})
  AND EXISTS (SELECT 1 FROM study_records WHERE user_id = ?1 AND record_type = 'notebook'
    AND local_id = notebook_study_settings.notebook_id AND deleted_at IS NOT NULL)`,
  deleteUser: `DELETE FROM notebook_study_settings WHERE user_id = ?1`,
} as const;

export function createD1NotebookStudyStore(db: D1DatabaseLike): NotebookStudyStore & { deleteUser(userId: string): Promise<void> } {
  const sql = (text: string, ...values: unknown[]) => db.prepare(text).bind(...values);
  return {
    async notebookRow(userId, notebookId) {
      const row = await sql(D1_NOTEBOOK_STUDY_SQL.notebookRow, userId, notebookId).first<{ payload: string; deleted_at: string | null }>();
      if (!row) return null;
      let payload: unknown = null;
      try { payload = JSON.parse(row.payload); } catch { /* CHECKed JSON; an unreadable row is not a live notebook */ }
      return { payload, deleted_at: row.deleted_at };
    },
    async readSettings(userId, notebookId) {
      const row = await sql(D1_NOTEBOOK_STUDY_SQL.readSettings, userId, notebookId).first<{ notebook_id: string; brief: string; updated_at: string }>();
      return row ? { notebookId: row.notebook_id, brief: row.brief, updatedAt: row.updated_at } : null;
    },
    async putSettings(userId, notebookId, brief, updatedAt) {
      let at: string;
      try { at = canonicalTimestamp(updatedAt); } catch (error) {
        if (error instanceof D1EncodingError) throw new HttpError(400, cloudServerCopy.fieldFormatInvalid("updatedAt"), "invalid_request");
        throw error;
      }
      const result = await sql(D1_NOTEBOOK_STUDY_SQL.putSettings, userId, notebookId, brief, at).run();
      if ((result.meta?.changes ?? 0) > 0) return { ok: true };
      // Nothing written: an older write (a successful no-op, as in Postgres) or no live notebook.
      const live = await sql(D1_NOTEBOOK_STUDY_SQL.liveNotebook, userId, notebookId).first<{ n: number }>();
      return Number(live?.n) > 0 ? { ok: true } : { ok: false, reason: "notebook_not_found" };
    },
    async cleanupSettings(userId, notebookIds) {
      const ids = [...new Set(notebookIds)];
      let removed = 0;
      for (let start = 0; start < ids.length; start += ID_CHUNK) {
        const chunk = ids.slice(start, start + ID_CHUNK);
        const result = await sql(D1_NOTEBOOK_STUDY_SQL.cleanupSettings(chunk.length), userId, ...chunk).run();
        removed += result.meta?.changes ?? 0;
      }
      return removed;
    },
    async deleteUser(userId) {
      await sql(D1_NOTEBOOK_STUDY_SQL.deleteUser, userId).run();
    },
  };
}

type SelectionEnv = Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">;

/** Same switch as cloud backup: the notebook rows and their settings move together. */
export function selectNotebookStudyStore(env: Partial<SelectionEnv>, client: SupabaseClient): NotebookStudyStore {
  const mode = studyRecordsStoreMode(env);
  if (mode === null) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  if (mode === "readonly") {
    const base = createSupabaseNotebookStudyStore(client);
    const refuse = async (): Promise<never> => { throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_readonly"); };
    return { ...base, putSettings: refuse, cleanupSettings: refuse };
  }
  if (mode === "d1") {
    if (!env.STUDY_DB) throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    return createD1NotebookStudyStore(env.STUDY_DB);
  }
  return createSupabaseNotebookStudyStore(client);
}

export const asNotebookStudyStore = (source: SupabaseClient | NotebookStudyStore): NotebookStudyStore =>
  isNotebookStudyStore(source) ? source : createSupabaseNotebookStudyStore(source);
