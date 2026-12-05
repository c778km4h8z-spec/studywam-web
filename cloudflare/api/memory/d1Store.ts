import type { MemoryEvidence, MemoryKind, MemorySource, MemorySubject } from "../../../shared/learningMemory.ts";
import type { D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { MemoryStoreError, type Actor, type MemoryExportRow, type MemoryListPageRow, type MemoryRow, type MemoryStore, type StoreResult, type UndoOperation } from "./service.ts";

/**
 * Learning memories on Cloudflare D1 (docs/D1_MIGRATION_PLAN.md section 4, batch 1).
 * Behaviour mirrors the SQL functions in supabase_learning_memory.sql. D1 has no RLS, no advisory
 * locks and no stored procedures, so:
 *  - every statement is scoped by user_id (test/memory-store-contract.test.ts checks this statically);
 *  - "check then write" is one conditional statement, and a unique index on active fingerprints is the backstop;
 *  - multi-statement writes go through db.batch (one transaction).
 */

const COLUMNS = "id,user_id,source,kind,subject,content,evidence,status,deleted_by,fingerprint,previous_content,previous_fingerprint,created_at,updated_at,deleted_at,last_used_at";

/** Every statement this store prepares. Exported so the contract test can assert that each one names user_id. */
export const D1_MEMORY_SQL = {
  listActive: `SELECT ${COLUMNS} FROM learning_memories WHERE user_id = ?1 AND status = 'active' ORDER BY created_at ASC, rowid ASC`,
  // ?1 user ?2 subject ("" for any) ?3 limit ?4 offset
  listPage: `SELECT id, source, kind, subject, content, status, updated_at FROM learning_memories
WHERE user_id = ?1 AND status = 'active' AND (?2 = '' OR subject = ?2) ORDER BY id ASC LIMIT ?3 OFFSET ?4`,
  exportPage: `SELECT source, kind, subject, content, evidence, created_at, updated_at FROM learning_memories
WHERE user_id = ?1 AND status = 'active' ORDER BY created_at ASC, rowid ASC LIMIT ?2 OFFSET ?3`,
  // Account deletion and banned-account purge: every row of the user, tombstones included.
  deleteUser: `DELETE FROM learning_memories WHERE user_id = ?1`,
  activeEvidence: `SELECT evidence FROM learning_memories WHERE user_id = ?1 AND id = ?2 AND status = 'active'`,
  readById: `SELECT ${COLUMNS} FROM learning_memories WHERE user_id = ?1 AND id = ?2`,
  // ?1 id ?2 user ?3 source ?4 kind ?5 subject ?6 content ?7 evidence ?8 fingerprint ?9 now ?10 limit
  insert: `INSERT INTO learning_memories (id, user_id, source, kind, subject, content, evidence, fingerprint, created_at, updated_at)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9
WHERE NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?2 AND fingerprint = ?8 AND status = 'active')
  AND (?3 <> 'ai' OR NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?2 AND fingerprint = ?8 AND status = 'deleted'))
  AND (SELECT count(*) FROM learning_memories WHERE user_id = ?2 AND status = 'active') < ?10`,
  // ?1 user ?2 fingerprint ?3 id to ignore ("" for none)
  fingerprintFlags: `SELECT
  (SELECT count(*) FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?2 AND status = 'active' AND id <> ?3) AS active_other,
  (SELECT count(*) FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?2 AND status = 'deleted') AS deleted_any`,
  // ?1 user ?2 id ?3 actor ?4 old fingerprint ?5 content ?6 fingerprint ?7 now
  update: `UPDATE learning_memories
SET previous_content = content, previous_fingerprint = fingerprint, content = ?5, fingerprint = ?6, updated_at = ?7
WHERE user_id = ?1 AND id = ?2 AND status = 'active' AND fingerprint = ?4
  AND (?3 <> 'ai' OR source = 'ai')
  AND NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?6 AND status = 'active' AND id <> ?2)
  AND (?3 <> 'ai' OR NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?6 AND status = 'deleted'))`,
  // ?1 user ?2 id ?3 actor ?4 now
  remove: `UPDATE learning_memories
SET status = 'deleted', deleted_by = ?3, deleted_at = ?4, updated_at = ?4
WHERE user_id = ?1 AND id = ?2 AND status = 'active' AND (?3 <> 'ai' OR source = 'ai')`,
  undoAdd: `UPDATE learning_memories
SET status = 'deleted', deleted_by = 'undo', deleted_at = ?3, updated_at = ?3
WHERE user_id = ?1 AND id = ?2 AND status = 'active'`,
  // ?1 user ?2 id ?3 now ?4 previous fingerprint
  undoUpdate: `UPDATE learning_memories
SET content = previous_content, fingerprint = previous_fingerprint, previous_content = NULL, previous_fingerprint = NULL, updated_at = ?3
WHERE user_id = ?1 AND id = ?2 AND status = 'active' AND previous_content IS NOT NULL AND previous_fingerprint = ?4
  AND NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?4 AND status = 'active' AND id <> ?2)`,
  // ?1 user ?2 id ?3 now ?4 fingerprint
  undoForget: `UPDATE learning_memories
SET status = 'active', deleted_by = NULL, deleted_at = NULL, updated_at = ?3
WHERE user_id = ?1 AND id = ?2 AND status = 'deleted' AND deleted_by = 'ai' AND content IS NOT NULL AND fingerprint = ?4
  AND NOT EXISTS (SELECT 1 FROM learning_memories WHERE user_id = ?1 AND fingerprint = ?4 AND status = 'active')`,
  clearAll: `UPDATE learning_memories
SET status = 'deleted', deleted_by = 'user', deleted_at = ?2, updated_at = ?2
WHERE user_id = ?1 AND status = 'active'`,
  // ?1 user ?2 now, ids follow as ?3..
  touch: (count: number) => `UPDATE learning_memories SET last_used_at = ?2 WHERE user_id = ?1 AND status = 'active' AND id IN (${Array.from({ length: count }, (_, i) => `?${i + 3}`).join(",")})`,
  // Tombstone purge walks users, so the cross-user scan only selects user ids; the writes are per user.
  tombstoneUsers: `SELECT DISTINCT user_id FROM learning_memories
WHERE status = 'deleted' AND deleted_at < ?1 AND (content IS NOT NULL OR previous_content IS NOT NULL OR evidence <> '[]')
LIMIT ?2`,
  purgeTombstones: `UPDATE learning_memories
SET content = NULL, previous_content = NULL, previous_fingerprint = NULL, evidence = '[]'
WHERE user_id = ?1 AND status = 'deleted' AND deleted_at < ?2
  AND (content IS NOT NULL OR previous_content IS NOT NULL OR evidence <> '[]')`,
} as const;

type RawRow = Omit<MemoryRow, "evidence"> & {
  user_id: string; evidence: string; deleted_by: string | null; fingerprint: string;
  previous_content: string | null; previous_fingerprint: string | null; deleted_at: string | null;
};

function parseRow(raw: RawRow): MemoryRow & Record<string, unknown> {
  let evidence: MemoryEvidence[] = [];
  try { const parsed = JSON.parse(raw.evidence); if (Array.isArray(parsed)) evidence = parsed; } catch { /* stored value is CHECKed; keep [] */ }
  return { ...raw, evidence };
}

const TOMBSTONE_RETENTION_DAYS = 30;
const TOUCH_CHUNK = 50; // D1 allows 100 bound parameters per statement.
const MAX_ATTEMPTS = 3;

export interface D1MemoryStore extends MemoryStore {
  /** Soft-deleted rows older than the retention keep only their fingerprint (section 8). Returns rows cleared. */
  purgeTombstones(olderThanDays?: number): Promise<number>;
  /** Hard-deletes every memory row (tombstones too) of one user: account deletion and the banned-account purge. */
  deleteUser(userId: string): Promise<number>;
}

export function createD1MemoryStore(db: D1DatabaseLike, options: { now?: () => Date; newId?: () => string } = {}): D1MemoryStore {
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const newId = options.newId || (() => crypto.randomUUID());
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  const wrap = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (error) {
      if (error instanceof MemoryStoreError) throw error;
      throw new MemoryStoreError(label, { cause: error });
    }
  };
  const isUniqueViolation = (error: unknown) => /UNIQUE constraint/i.test(String((error as { cause?: unknown; message?: unknown })?.message ?? error));
  const readRow = async (userId: string, id: string) => {
    const raw = await sql(D1_MEMORY_SQL.readById, userId, id).first<RawRow>();
    return raw ? parseRow(raw) : null;
  };
  const flags = async (userId: string, fingerprint: string, ignoreId = "") => {
    const row = await sql(D1_MEMORY_SQL.fingerprintFlags, userId, fingerprint, ignoreId).first<{ active_other: number; deleted_any: number }>();
    return { activeOther: Number(row?.active_other) > 0, deletedAny: Number(row?.deleted_any) > 0 };
  };
  /** Run one write batch (statement + re-read); a unique-index race becomes "duplicate". */
  const apply = async (userId: string, id: string, statement: D1PreparedStatementLike): Promise<StoreResult | null> => {
    let results;
    try { results = await db.batch<RawRow>([statement, db.prepare(D1_MEMORY_SQL.readById).bind(userId, id)]); } catch (error) {
      if (isUniqueViolation(error)) return { ok: false, reason: "duplicate" };
      throw error;
    }
    if (!((results[0]?.meta?.changes ?? 0) > 0)) return null; // lost a race or a guard failed: caller re-reads
    const raw = results[1]?.results?.[0];
    return raw ? { ok: true, memory: parseRow(raw) } : null;
  };
  /** Re-read and decide, up to a few times, when the conditional write finds the row changed underneath. */
  const retrying = async (decide: () => Promise<StoreResult | null>): Promise<StoreResult> => {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const result = await decide();
      if (result) return result;
    }
    throw new MemoryStoreError("learning_memory_conflict");
  };

  return {
    listActive: (userId) => wrap("learning_memory_list_failed", async () =>
      (await sql(D1_MEMORY_SQL.listActive, userId).all<RawRow>()).results.map(parseRow)),
    listPage: (userId, { subject, offset, limit }) => wrap("learning_memory_list_failed", async () =>
      (await sql(D1_MEMORY_SQL.listPage, userId, subject || "", limit + 1, offset).all<MemoryListPageRow>()).results.map((row) => ({ ...row }))),
    exportPage: (userId, offset, limit) => wrap("learning_memory_export_failed", async () =>
      (await sql(D1_MEMORY_SQL.exportPage, userId, limit, offset).all<Omit<MemoryExportRow, "evidence"> & { evidence: string }>()).results
        .map((row) => ({ ...row, evidence: parseRow({ evidence: row.evidence } as RawRow).evidence }))),
    deleteUser: (userId) => wrap("learning_memory_delete_user_failed", async () =>
      Number((await sql(D1_MEMORY_SQL.deleteUser, userId).run()).meta?.changes ?? 0)),
    activeEvidence: (userId, id) => wrap("learning_memory_list_failed", async () => {
      const row = await sql(D1_MEMORY_SQL.activeEvidence, userId, id).first<{ evidence: string }>();
      return row ? parseRow({ evidence: row.evidence } as RawRow).evidence : null;
    }),
    add: (userId, input: { source: MemorySource; kind: MemoryKind; subject: MemorySubject | null; content: string; fingerprint: string; evidence: MemoryEvidence[] }, limit) =>
      wrap("learning_memory_add_failed", async () => {
        const id = newId();
        const insert = sql(D1_MEMORY_SQL.insert, id, userId, input.source, input.kind, input.subject || null, input.content,
          JSON.stringify(input.evidence ?? []), input.fingerprint, now(), Math.max(limit, 0));
        const done = await apply(userId, id, insert);
        if (done) return done;
        const seen = await flags(userId, input.fingerprint);
        if (seen.activeOther) return { ok: false, reason: "duplicate" };
        if (input.source === "ai" && seen.deletedAny) return { ok: false, reason: "forgotten" };
        return { ok: false, reason: "limit_reached" };
      }),
    update: (userId, id, actor, content, fingerprint) => wrap("learning_memory_update_failed", () => retrying(async () => {
      const row = await readRow(userId, id);
      if (!row || row.status !== "active") return { ok: false, reason: "not_found" };
      if (actor === "ai" && row.source !== "ai") return { ok: false, reason: "forbidden" };
      if (row.fingerprint === fingerprint) return { ok: true, memory: row, unchanged: true };
      const seen = await flags(userId, fingerprint, id);
      if (seen.activeOther) return { ok: false, reason: "duplicate" };
      if (actor === "ai" && seen.deletedAny) return { ok: false, reason: "forgotten" };
      return apply(userId, id, sql(D1_MEMORY_SQL.update, userId, id, actor, row.fingerprint, content, fingerprint, now()));
    })),
    remove: (userId, id, actor) => wrap("learning_memory_delete_failed", () => retrying(async () => {
      const row = await readRow(userId, id);
      if (!row || row.status !== "active") return { ok: false, reason: "not_found" };
      if (actor === "ai" && row.source !== "ai") return { ok: false, reason: "forbidden" };
      return apply(userId, id, sql(D1_MEMORY_SQL.remove, userId, id, actor, now()));
    })),
    undo: (userId, id, operation: UndoOperation) => wrap("learning_memory_undo_failed", () => retrying(async () => {
      const row = await readRow(userId, id);
      if (!row) return { ok: false, reason: "not_found" };
      if (operation === "add") {
        if (row.status !== "active") return { ok: false, reason: "not_found" };
        return apply(userId, id, sql(D1_MEMORY_SQL.undoAdd, userId, id, now()));
      }
      if (operation === "update") {
        const previous = row.previous_fingerprint as string | null;
        if (row.status !== "active" || row.previous_content == null || !previous) return { ok: false, reason: "nothing_to_undo" };
        if ((await flags(userId, previous, id)).activeOther) return { ok: false, reason: "duplicate" };
        return apply(userId, id, sql(D1_MEMORY_SQL.undoUpdate, userId, id, now(), previous));
      }
      if (operation === "forget") {
        if (row.status !== "deleted" || row.deleted_by !== "ai" || row.content == null) return { ok: false, reason: "nothing_to_undo" };
        if ((await flags(userId, row.fingerprint as string, id)).activeOther) return { ok: false, reason: "duplicate" };
        return apply(userId, id, sql(D1_MEMORY_SQL.undoForget, userId, id, now(), row.fingerprint));
      }
      return { ok: false, reason: "invalid_operation" };
    })),
    clearAll: (userId) => wrap("learning_memory_clear_failed", async () =>
      Number((await sql(D1_MEMORY_SQL.clearAll, userId, now()).run()).meta?.changes ?? 0)),
    touch: (userId, ids, at) => wrap("learning_memory_touch_failed", async () => {
      const statements: D1PreparedStatementLike[] = [];
      for (let i = 0; i < ids.length; i += TOUCH_CHUNK) {
        const chunk = ids.slice(i, i + TOUCH_CHUNK);
        statements.push(sql(D1_MEMORY_SQL.touch(chunk.length), userId, at, ...chunk));
      }
      if (statements.length) await db.batch(statements);
    }),
    purgeTombstones: (olderThanDays = TOMBSTONE_RETENTION_DAYS) => wrap("learning_memory_purge_failed", async () => {
      const cutoff = new Date((options.now?.() ?? new Date()).getTime() - olderThanDays * 86_400_000).toISOString();
      let total = 0;
      for (let round = 0; round < 100; round += 1) {
        const users = (await sql(D1_MEMORY_SQL.tombstoneUsers, cutoff, 50).all<{ user_id: string }>()).results;
        if (!users.length) break;
        const results = await db.batch(users.map(({ user_id }) => sql(D1_MEMORY_SQL.purgeTombstones, user_id, cutoff)));
        total += results.reduce((sum, result) => sum + Number(result.meta?.changes ?? 0), 0);
      }
      return total;
    }),
  };
}
