import type { D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { HttpError } from "./records.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import type { BackupStore, StoredBackupRow } from "./types.ts";
import { canonicalJson, canonicalTimestamp, canonicalTimestampOrNull, D1EncodingError, formatMicros, postgresJsonbBytes, timestampMicros } from "./d1Encoding.ts";

/**
 * Cloud backup rows on Cloudflare D1 (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md, PR 2a).
 * Behaviour mirrors supabase_cloud_backup.sql and supabase_cloud_backup_cas.sql. D1 has no RLS, no advisory
 * locks and no stored procedures, so:
 *  - every statement is scoped by user_id (test/study-domain-store-contract.test.ts checks this statically);
 *  - the CAS token is an internal `revision` column bumped by every write, instead of comparing the whole
 *    snapshot: one conditional UPDATE is atomic, and any other writer (MCP, notebooks, later batches) bumps it too;
 *  - "check the 5,000 limit then insert" is one INSERT ... SELECT ... WHERE count < 5000; a trigger is the backstop;
 *  - payload size is octet_length(payload::text) as Postgres prints jsonb (d1Encoding.ts), not JSON.stringify.
 */

export const STUDY_RECORD_TYPE_LIMIT = 5000;
export const STUDY_RECORD_PAYLOAD_LIMIT = 100 * 1024;
const READ_CHUNK = 90; // D1 allows 100 bound parameters per statement.

const COLUMNS = "id, record_type, local_id, subject, payload, deleted_at, updated_at, created_at, revision";

/** Every statement this store prepares. Exported so the contract test can assert that each one names user_id. */
export const D1_BACKUP_SQL = {
  // ?1 user, local ids follow as ?2..
  readRecords: (count: number) => `SELECT ${COLUMNS} FROM study_records
WHERE user_id = ?1 AND local_id IN (${Array.from({ length: count }, (_, i) => `?${i + 2}`).join(",")})`,
  // ?1 id ?2 user ?3 type ?4 local id ?5 subject ?6 payload ?7 payload bytes ?8 deleted ?9 updated ?10 created ?11 limit
  insert: `INSERT INTO study_records (id, user_id, record_type, local_id, subject, payload, payload_bytes, deleted_at, updated_at, created_at, revision)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1
WHERE (SELECT count(*) FROM study_records WHERE user_id = ?2 AND record_type = ?3) < ?11
ON CONFLICT (user_id, record_type, local_id) DO NOTHING`,
  // ?1 user ?2 type ?3 local id
  exists: `SELECT count(*) AS n FROM study_records WHERE user_id = ?1 AND record_type = ?2 AND local_id = ?3`,
  // ?1 user ?2 type ?3 local id ?4 expected id ?5 expected revision ?6 subject ?7 payload ?8 bytes ?9 deleted ?10 updated ?11 created
  update: `UPDATE study_records
SET subject = ?6, payload = ?7, payload_bytes = ?8, deleted_at = ?9, updated_at = ?10, created_at = ?11, revision = revision + 1
WHERE user_id = ?1 AND record_type = ?2 AND local_id = ?3 AND id = ?4 AND revision = ?5`,
  // ?1 user ?2 now
  touchSync: `INSERT INTO study_backup_sync_state (user_id, last_sync_at, created_at, updated_at) VALUES (?1, ?2, ?2, ?2)
ON CONFLICT (user_id) DO UPDATE SET last_sync_at = excluded.last_sync_at, updated_at = excluded.updated_at`,
  // ?1 user ?2 after id ("" for none) ?3 limit ?4 offset
  pullPage: `SELECT ${COLUMNS} FROM study_records
WHERE user_id = ?1 AND (?2 = '' OR id > ?2) ORDER BY id ASC LIMIT ?3 OFFSET ?4`,
  statusCounts: `SELECT record_type, count(*) AS n FROM study_records WHERE user_id = ?1 AND deleted_at IS NULL GROUP BY record_type`,
  statusSync: `SELECT last_sync_at FROM study_backup_sync_state WHERE user_id = ?1`,
  // Account deletion and banned-account purge (PR 2e wires these in): every row of the user.
  deleteUserRecords: `DELETE FROM study_records WHERE user_id = ?1`,
  deleteUserSync: `DELETE FROM study_backup_sync_state WHERE user_id = ?1`,
} as const;

type RawRow = Omit<StoredBackupRow, "payload"> & { payload: string };

function parseRow(raw: RawRow): StoredBackupRow {
  let payload: Record<string, any> = {};
  try {
    const parsed = JSON.parse(raw.payload);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed;
  } catch { /* stored value is CHECKed as a JSON object */ }
  return { ...raw, payload, revision: Number(raw.revision) };
}

const unavailable = (reason = "cloud_backup_write_unavailable", cause?: unknown) => {
  const error = new HttpError(503, cloudServerCopy.backupUnavailable, reason);
  if (cause !== undefined) (error as Error & { cause?: unknown }).cause = cause;
  return error;
};

export interface D1BackupStoreOptions {
  newId?: () => string;
  /** D1 has no RLS: a push re-checks the account (ban) before writing. storeSelection.ts supplies it. */
  assertActive?: (userId: string) => Promise<void>;
}

export interface D1BackupStore extends BackupStore {
  /** Hard-deletes every backup row and the sync state of one user (account deletion, banned purge). */
  deleteUser(userId: string): Promise<void>;
}

export function createD1BackupStore(db: D1DatabaseLike, options: D1BackupStoreOptions = {}): D1BackupStore {
  const newId = options.newId || (() => crypto.randomUUID());
  const sql = (text: string, ...values: unknown[]): D1PreparedStatementLike => db.prepare(text).bind(...values);
  /** Encoding refusals match what Postgres would reject (a timestamp or text it cannot store): a 503, item kept. */
  const encoded = <T>(run: () => T): T => {
    try { return run(); } catch (error) {
      if (error instanceof D1EncodingError) throw unavailable("cloud_backup_write_unavailable", error);
      throw error;
    }
  };

  return {
    async assertWritable(userId) {
      if (options.assertActive) await options.assertActive(userId);
    },

    async readRecords(userId, localIds) {
      const ids = [...new Set(localIds)];
      const rows: StoredBackupRow[] = [];
      for (let start = 0; start < ids.length; start += READ_CHUNK) {
        const chunk = ids.slice(start, start + READ_CHUNK);
        const result = await sql(D1_BACKUP_SQL.readRecords(chunk.length), userId, ...chunk).all<RawRow>();
        rows.push(...result.results.map(parseRow));
      }
      return rows;
    },

    async compareAndSet(userId, recordType, localId, expected, proposed) {
      const values = encoded(() => {
        const payload = canonicalJson(proposed.payload);
        return {
          payload,
          bytes: postgresJsonbBytes(proposed.payload),
          deletedAt: canonicalTimestampOrNull(proposed.deleted_at),
          updatedAt: canonicalTimestamp(proposed.updated_at ?? ""),
          createdAt: canonicalTimestamp(proposed.created_at ?? ""),
        };
      });
      // The Postgres trigger's exact check: the jsonb text of the payload, in UTF-8 bytes.
      if (values.bytes > STUDY_RECORD_PAYLOAD_LIMIT) return { failed: "payload_too_large" };
      if (expected) {
        if (typeof expected.revision !== "number" || !Number.isSafeInteger(expected.revision)) {
          // A snapshot without a revision was not read from D1: never write over a row it cannot vouch for.
          throw unavailable("cloud_backup_write_unconfirmed");
        }
        const result = await sql(D1_BACKUP_SQL.update, userId, recordType, localId, expected.id, expected.revision,
          proposed.subject, values.payload, values.bytes, values.deletedAt, values.updatedAt, values.createdAt).run();
        return { applied: (result.meta?.changes ?? 0) === 1 };
      }
      const result = await sql(D1_BACKUP_SQL.insert, newId(), userId, recordType, localId, proposed.subject,
        values.payload, values.bytes, values.deletedAt, values.updatedAt, values.createdAt, STUDY_RECORD_TYPE_LIMIT).run();
      if ((result.meta?.changes ?? 0) === 1) return { applied: true };
      // Nothing inserted: either the row appeared meanwhile (re-read and merge) or the type is full.
      const row = await sql(D1_BACKUP_SQL.exists, userId, recordType, localId).first<{ n: number }>();
      return Number(row?.n) > 0 ? { applied: false } : { failed: "record_limit_reached" };
    },

    async touchSync(userId, syncedAt) {
      await sql(D1_BACKUP_SQL.touchSync, userId, encoded(() => canonicalTimestamp(syncedAt))).run();
    },

    async pruneHistory() { return 0; },

    async pullPage(userId, { afterId, offset, limit }) {
      // uuid order in Postgres is the order of the lowercase hex text.
      const after = afterId ? afterId.toLowerCase() : "";
      const result = await sql(D1_BACKUP_SQL.pullPage, userId, after, limit + 1, after ? 0 : offset).all<RawRow>();
      return result.results.map(parseRow);
    },

    async status(userId) {
      const [counts, sync] = await Promise.all([
        sql(D1_BACKUP_SQL.statusCounts, userId).all<{ record_type: string; n: number }>(),
        sql(D1_BACKUP_SQL.statusSync, userId).first<{ last_sync_at: string | null }>(),
      ]);
      return {
        counts: Object.fromEntries(counts.results.map((row) => [row.record_type, Number(row.n)])),
        lastSyncAt: sync?.last_sync_at || null,
      };
    },

    async deleteUser(userId) {
      await db.batch([sql(D1_BACKUP_SQL.deleteUserRecords, userId), sql(D1_BACKUP_SQL.deleteUserSync, userId)]);
    },
  };
}
