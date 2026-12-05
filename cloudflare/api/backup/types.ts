/**
 * The storage a cloud backup runs on (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md, PR 2a).
 * store.ts keeps every sync rule (merge, retries, failure reasons); a BackupStore only reads and writes rows.
 * Two implementations: Supabase (today, through the SQL functions) and D1 (d1Store.ts).
 */

/** A study_records row as the sync code sees it. `revision` exists only on D1, where it is the CAS token. */
export type StoredBackupRow = {
  id: string;
  record_type: string;
  local_id: string;
  subject: string | null;
  payload: Record<string, any>;
  deleted_at: string | null;
  updated_at: string;
  created_at: string;
  revision?: number;
};

export type ProposedBackupRow = {
  subject: string | null;
  payload: Record<string, any>;
  deleted_at: string | null;
  /** Always set in practice (normalizePushRecord requires updatedAt); typed as the normaliser returns them. */
  updated_at: string | null;
  created_at: string | null;
};

/** applied=false: the row changed since it was read; re-read and merge again. failed: a per-record refusal. */
export type BackupCasOutcome = { applied: boolean } | { failed: "payload_too_large" | "record_limit_reached" };

export interface BackupStore {
  /** Called once before a push writes anything: refuses a frozen store, re-checks the account on D1. */
  assertWritable(userId: string): Promise<void>;
  /** Rows of the user whose local_id is one of these, of any record type. */
  readRecords(userId: string, localIds: string[]): Promise<StoredBackupRow[]>;
  compareAndSet(userId: string, recordType: string, localId: string, expected: StoredBackupRow | null, proposed: ProposedBackupRow): Promise<BackupCasOutcome>;
  touchSync(userId: string, syncedAt: string): Promise<void>;
  /** Legacy retention entry point; always returns zero without deleting records. */
  pruneHistory(userId: string, deletedAt: string): Promise<number>;
  /** One page in id order, `limit + 1` rows at most so the caller can tell whether more remain. */
  pullPage(userId: string, page: { afterId: string | null; offset: number; limit: number }): Promise<StoredBackupRow[]>;
  /** Active (non-tombstone) rows per record type, and the last completed sync. */
  status(userId: string): Promise<{ counts: Record<string, number>; lastSyncAt: string | null }>;
}

export function isBackupStore(value: unknown): value is BackupStore {
  return Boolean(value) && typeof (value as BackupStore).compareAndSet === "function"
    && typeof (value as BackupStore).pullPage === "function";
}
