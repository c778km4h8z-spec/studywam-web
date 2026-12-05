import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeNotebookAwarePush } from "../../../shared/notebooks.ts";
import { CLOUD_BACKUP_RECORD_TYPES, MAX_PUSH_RECORDS, DEFAULT_PULL_LIMIT, MAX_PULL_LIMIT,
  HttpError, normalizePushBatch, recordKey,
  deduplicateRecords, isoTimestamp, positiveInteger, publicRecord, normalizePushRecord } from "./records.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { isBackupStore, type BackupStore, type StoredBackupRow } from "./types.ts";
const BACKUP_COLUMNS = "id,record_type,local_id,subject,payload,deleted_at,updated_at,created_at";

/** Today's store: Supabase tables and the CAS / retention SQL functions (supabase_cloud_backup_cas.sql). */
export function createSupabaseBackupStore(client: SupabaseClient): BackupStore {
  return {
    assertWritable: async () => {},
    async readRecords(userId, localIds) {
      if (!localIds.length) return [];
      const response = await client
        .from("study_records")
        .select(BACKUP_COLUMNS)
        .eq("user_id", userId)
        .in("local_id", [...new Set(localIds)]);
      if (response.error) throw response.error;
      return (response.data || []) as StoredBackupRow[];
    },
    async compareAndSet(userId, recordType, localId, expected, proposed) {
      const { data, error } = await client.rpc("study_backup_compare_and_set", {
        p_user_id: userId,
        p_record_type: recordType,
        p_local_id: localId,
        p_expected: expected || null,
        p_record: proposed,
      });
      if (error) {
        // These are the two exact existing trigger errors for an identified
        // record. Configuration/permission/unknown DB failures remain retryable.
        const reason = error.code === "22023" && error.message === "study_records payload exceeds 100 KiB" ? "payload_too_large"
          : error.code === "23514" && error.message === "study_records per-user record limit reached" ? "record_limit_reached" : null;
        if (reason) return { failed: reason };
        // Never fall back to an unconditional upsert when the RPC migration is
        // missing, inaccessible or failing. The client retains its pending item.
        throw new HttpError(503, cloudServerCopy.backupUnavailable, "cloud_backup_write_unavailable");
      }
      if (!data || typeof data !== "object" || typeof data.applied !== "boolean") {
        throw new HttpError(503, cloudServerCopy.backupUnavailable, "cloud_backup_write_unconfirmed");
      }
      return { applied: data.applied };
    },
    async touchSync(userId, syncedAt) {
      const { error } = await client
        .from("study_backup_sync_state")
        .upsert(
          {
            user_id: userId,
            last_sync_at: syncedAt,
            updated_at: syncedAt,
          },
          { onConflict: "user_id" }
        );
      if (error) throw error;
    },
    async pruneHistory() { return 0; },
    async pullPage(userId, { afterId, offset, limit }) {
      let query = client
        .from("study_records")
        .select(BACKUP_COLUMNS)
        .eq("user_id", userId);
      if (afterId) query = query.gt("id", afterId);
      const response = await query
        .order("id", { ascending: true })
        .range(afterId ? 0 : offset, (afterId ? 0 : offset) + limit);
      if (response.error) throw response.error;
      return (Array.isArray(response.data) ? response.data : []) as StoredBackupRow[];
    },
    async status(userId) {
      const [recordsResponse, stateResponse] = await Promise.all([
        client
          .from("study_records")
          .select("record_type")
          .eq("user_id", userId)
          .is("deleted_at", null),
        client
          .from("study_backup_sync_state")
          .select("last_sync_at")
          .eq("user_id", userId)
          .maybeSingle(),
      ]);
      if (recordsResponse.error) throw recordsResponse.error;
      if (stateResponse.error) throw stateResponse.error;
      const counts: Record<string, number> = {};
      for (const row of recordsResponse.data || []) counts[row.record_type] = (counts[row.record_type] || 0) + 1;
      return { counts, lastSyncAt: stateResponse.data?.last_sync_at || null };
    },
  };
}

/** Callers pass either a Supabase client (today) or a store chosen by storeSelection.ts. */
type BackupSource = SupabaseClient | BackupStore;
const asStore = (source: BackupSource): BackupStore => isBackupStore(source) ? source : createSupabaseBackupStore(source);

async function fetchExistingRecords(store: BackupStore, userId: string, records: ReturnType<typeof normalizePushRecord>[]) {
  if (!records.length) return new Map<string, StoredBackupRow>();
  const rows = await store.readRecords(userId, records.map((record) => record.localId));
  return new Map<string, StoredBackupRow>(rows.map((row) => [recordKey(row.record_type, row.local_id), row]));
}

export async function pruneCloudHistoryRecords(source: BackupSource, userId: string, now: () => Date) {
  return 0;
}

export async function pushRecords(source: BackupSource, userId: string, body: Record<string, any>, now: () => Date,
  options: { onNotebookDeleted?: (notebookIds: string[]) => Promise<void> } = {}) {
  const rawRecords = body.records;
  if (!Array.isArray(rawRecords)) {
    throw new HttpError(400, cloudServerCopy.recordListMissing, "missing_records");
  }
  if (rawRecords.length > MAX_PUSH_RECORDS) {
    throw new HttpError(413, cloudServerCopy.maxPushRecords(MAX_PUSH_RECORDS), "batch_too_large");
  }

  const store = asStore(source);
  await store.assertWritable(userId);
  const { records: normalized, failed } = normalizePushBatch(rawRecords);
  const records = deduplicateRecords(normalized);
  let pushed = 0;
  for (const incoming of records) {
    let completed = false;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await fetchExistingRecords(store, userId, [incoming]);
      const current = existing.get(recordKey(incoming.recordType, incoming.localId));
      const merged = mergeNotebookAwarePush(incoming, current);
      if (!merged) { completed = true; break; }
      // Recompute a migration union after every CAS conflict, using the same
      // merge implementation as before. A union can exceed either input size.
      const checked = normalizePushBatch([merged]);
      if (checked.failed.length) {
        failed.push(...checked.failed);
        completed = true;
        break;
      }
      const record = checked.records[0];
      const proposed = {
        subject: merged.subjectProvided ? record.subject : current?.subject || null,
        payload: record.payload,
        deleted_at: record.deletedAt,
        updated_at: record.updatedAt,
        created_at: record.recordType === "notebook" ? record.createdAt || record.updatedAt : current?.created_at || record.createdAt || record.updatedAt,
      };
      const outcome = await store.compareAndSet(userId, record.recordType, record.localId, current || null, proposed);
      if ("failed" in outcome) {
        failed.push({ recordType: record.recordType, localId: record.localId, reason: outcome.failed });
        completed = true;
        break;
      }
      if (outcome.applied) { pushed += 1; completed = true; break; }
    }
    if (!completed) throw new HttpError(503, cloudServerCopy.backupUnavailable, "cloud_backup_write_conflict");
  }

  if (options.onNotebookDeleted) {
    // Include confirmed old tombstones so a failed cleanup retries on re-sync.
    // Re-read after every CAS has completed: an attempted deletion that lost
    // to a newer edit must never remove that surviving notebook's materials.
    const deletions = records.filter(record => record.recordType === "notebook" && record.deletedAt);
    const confirmed = await fetchExistingRecords(store, userId, deletions);
    const deletedIds = deletions.filter(record => confirmed.get(recordKey("notebook", record.localId))?.deleted_at)
      .map(record => record.localId);
    if (deletedIds.length) await options.onNotebookDeleted(deletedIds);
  }

  const shouldTouchSyncState = failed.length === 0 || pushed > 0;
  const syncedAt = shouldTouchSyncState ? now().toISOString() : null;
  if (syncedAt) await store.touchSync(userId, syncedAt);

  return {
    ok: true,
    action: "push",
    received: rawRecords.length,
    pushed,
    skipped: rawRecords.length - pushed - failed.length,
    deduplicated: normalized.length - records.length,
    failed,
    syncedAt,
  };
}

export async function pullRecords(source: BackupSource, userId: string, body: Record<string, any>, now: () => Date, includeWidgetReviews = false) {
  const since = isoTimestamp(body.since, "since");
  const limit = positiveInteger(body.limit, "limit", DEFAULT_PULL_LIMIT, MAX_PULL_LIMIT);
  if (limit < 1) throw new HttpError(400, cloudServerCopy.limitInvalid, "invalid_pagination");
  const offset = positiveInteger(body.offset, "offset", 0);
  const afterId = body.afterId == null ? null : body.afterId;
  if (afterId !== null && (typeof afterId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(afterId))) {
    throw new HttpError(400, cloudServerCopy.cursorInvalid, "invalid_pagination");
  }

  // Logical edit time is not server receipt/commit time. Older offline edits
  // and notebook unions must remain discoverable, including by legacy clients.
  // Each run is a full scan, not a transactional snapshot or a time watermark.
  const store = asStore(source);
  const rows = await store.pullPage(userId, { afterId, offset, limit });
  const hasMore = rows.length > limit;
  const records = rows.slice(0, limit).map(publicRecord);
  const syncedAt = now().toISOString();
  await store.touchSync(userId, syncedAt);

  return {
    ok: true,
    action: "pull",
    records,
    count: records.length,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
    nextAfterId: hasMore ? rows[limit - 1].id : null,
    pullMode: "full",
    since,
    syncedAt,
  };
}

export async function backupStatus(source: BackupSource, userId: string, access: Record<string, any>) {
  const state = await asStore(source).status(userId);
  const counts = Object.fromEntries(CLOUD_BACKUP_RECORD_TYPES.map((type) => [type, 0]));
  for (const [type, count] of Object.entries(state.counts)) {
    if (Object.prototype.hasOwnProperty.call(counts, type)) counts[type] += count;
  }

  return {
    ok: true,
    action: "status",
    enabled: access.readOnly !== true,
    readOnly: access.readOnly === true,
    planKey: access.planKey,
    basePlanKey: access.basePlanKey || access.planKey,
    effectivePlanKey: access.effectivePlanKey || access.planKey,
    pendingAdvanceApplied: access.pendingAdvanceApplied === true,
    planLabel: access.planLabel,
    productMode: access.productMode,
    counts,
    total: Object.values(counts).reduce((sum, count) => sum + count, 0),
    lastSyncAt: state.lastSyncAt,
  };
}
