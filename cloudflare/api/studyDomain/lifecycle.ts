import type { D1DatabaseLike } from "../types.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canonicalTimestamp } from "../backup/d1Encoding.ts";
import { HttpError } from "../backup/records.ts";
import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";

/** The marker is written before the first D1 deletion and retained across retries. */
export async function fenceStudyAccount(db: D1DatabaseLike, userId: string, reason: "deleting" | "banned",
  bannedAt: string | null = null): Promise<void> {
  await db.prepare(`INSERT INTO study_domain_account_fences(user_id, reason, source_banned_at, created_at)
    VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id) DO UPDATE SET
      reason = CASE WHEN study_domain_account_fences.reason='deleting' THEN 'deleting' ELSE excluded.reason END,
      source_banned_at = CASE WHEN study_domain_account_fences.reason='deleting' THEN study_domain_account_fences.source_banned_at
        ELSE excluded.source_banned_at END,
      domain_deleted_at = CASE WHEN study_domain_account_fences.reason='deleting' THEN study_domain_account_fences.domain_deleted_at
        ELSE NULL END`)
    .bind(userId, reason, bannedAt ? canonicalTimestamp(bannedAt) : null, new Date().toISOString()).run();
}

/** Pre-migration default mode may bind only the independent memory database. */
export async function fenceStudyAccountIfInstalled(db: D1DatabaseLike, userId: string, reason: "deleting" | "banned",
  required = false, bannedAt: string | null = null): Promise<void> {
  try { await fenceStudyAccount(db, userId, reason, bannedAt); } catch (error) {
    if (!required && /no such table: study_domain_account_fences/.test(String((error as Error)?.message))) return;
    throw error;
  }
}

export async function studyAccountFenced(db: D1DatabaseLike, userId: string): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 FROM study_domain_account_fences WHERE user_id = ?1")
    .bind(userId).first());
}

/** A revoked ban may learn again. Account deletion markers are never cleared. */
export async function clearRevokedBanFence(db: D1DatabaseLike, userId: string, unbannedAt: string): Promise<void> {
  try { await db.prepare(`DELETE FROM study_domain_account_fences WHERE user_id = ?1 AND reason = 'banned'
    AND (source_banned_at IS NULL OR source_banned_at < ?2)`).bind(userId, canonicalTimestamp(unbannedAt)).run(); }
  catch (error) {
    if (!/no such table: study_domain_account_fences/.test(String((error as Error)?.message))) throw error;
  }
}

/** An unstarted estimate has no cost. Only audited settled receipts may bypass a deleting fence. */
export async function assertNoPendingRecognition(db: D1DatabaseLike, userId: string,
  settledReceiptKeys: ReadonlySet<string> = new Set()): Promise<void> {
  const settledException = settledReceiptKeys.size ? `AND NOT (coalesce(reservation_key IN (SELECT value FROM json_each(?2)), 0)
    AND EXISTS (SELECT 1 FROM study_domain_account_fences WHERE user_id=?1 AND reason='deleting'))` : "";
  const row = await db.prepare(`SELECT 1 FROM notebook_material_recognition_pages
    WHERE user_id = ?1 AND (billing_status IN ('reserved','provider_started','provider_completed')
      OR (status NOT IN ('failed','succeeded','canceled') AND
        (reservation_key IS NOT NULL OR token_reservation IS NOT NULL OR provider_started_at IS NOT NULL
         OR provider_completed_at IS NOT NULL OR billing_status NOT IN ('none','not_required'))))
      ${settledException} LIMIT 1`)
    .bind(...(settledReceiptKeys.size ? [userId, JSON.stringify([...settledReceiptKeys])] : [userId])).first();
  if (row) throw new HttpError(503, accountServerCopy.deleteIncomplete, "recognition_billing_pending");
}

/** Fence is already durable: resolve unstarted reservations and audit paid receipts before D1 deletion. */
export async function reconcileDeletionScanReceipts(client: SupabaseClient, db: D1DatabaseLike, userId: string): Promise<ReadonlySet<string>> {
  const settledReceiptKeys = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    let query = client.from("notebook_scan_billing_receipts").select("reservation_key").eq("user_id", userId)
      .order("reservation_key", { ascending: true });
    if (cursor) query = query.gt("reservation_key", cursor);
    const { data, error } = await query.limit(200);
    if (error || !Array.isArray(data)) throw new Error("recognition_receipt_audit_unknown");
    if (!data.length) break;
    for (const row of data) {
    if (typeof row.reservation_key !== "string") throw new Error("recognition_receipt_audit_unknown");
    if (cursor && row.reservation_key <= cursor) throw new Error("recognition_receipt_audit_cursor_invalid");
    cursor = row.reservation_key;
    const answer = await client.rpc("scan_billing_read", { p_user_id: userId, p_reservation_key: row.reservation_key });
    if (answer.error || !answer.data) throw new Error("recognition_receipt_audit_unknown");
    let receipt = answer.data as Record<string, unknown>;
    if (receipt.status === "none" && (receipt.reserve_result as Record<string, unknown> | null)?.ok === false) continue;
    if (receipt.status === "reserved") {
      const released = await client.rpc("scan_billing_release", { p_user_id: userId,
        p_reservation_key: row.reservation_key, p_release_reason: "account_deleting_before_provider" });
      if (released.error) throw new Error("recognition_billing_pending");
      const refreshed = await client.rpc("scan_billing_read", { p_user_id: userId, p_reservation_key: row.reservation_key });
      if (refreshed.error || !refreshed.data) throw new Error("recognition_billing_pending");
      receipt = refreshed.data as Record<string, unknown>;
    }
    if (receipt.status === "released") {
      await db.prepare(`UPDATE notebook_material_recognition_pages SET status='failed',billing_status='released',
        failure_kind='account_deleting',reserved_credits=0,updated_at=?1
        WHERE user_id=?2 AND reservation_key=?3 AND provider_started_at IS NULL
          AND status NOT IN ('succeeded','failed','canceled')`)
        .bind(new Date().toISOString(), userId, row.reservation_key).run();
      continue;
    }
    if (receipt.status === "settled" || receipt.status === "over_budget") {
      const page = await db.prepare(`SELECT 1 FROM notebook_material_recognition_pages
        WHERE user_id=?1 AND reservation_key=?2 LIMIT 1`)
        .bind(userId, row.reservation_key).first();
      if (page) {
        settledReceiptKeys.add(row.reservation_key);
        continue;
      }
      const previouslyDeleted = await db.prepare(`SELECT 1 FROM study_domain_account_fences
        WHERE user_id=?1 AND reason='deleting' AND domain_deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM notebook_material_recognition_pages WHERE user_id=?1)`)
        .bind(userId).first();
      if (previouslyDeleted) continue;
    }
    throw new Error("recognition_billing_pending");
    }
    if (data.length < 200) break;
  }
  return settledReceiptKeys;
}

/** Delete children before parents. Keep the sweep marker and the account fence. */
export async function deleteD1StudyAccount(db: D1DatabaseLike, userId: string,
  options: { requireSchema?: boolean; fence?: "deleting" | "banned"; bannedAt?: string | null;
    settledReceiptKeys?: ReadonlySet<string> } = {}): Promise<void> {
  const names = ["notebook_material_recognition_pages", "notebook_material_recognition_jobs", "notebook_material_assets",
    "notebook_materials", "notebook_material_retention", "study_mcp_learning_writes", "study_mcp_review_grants",
    "study_conversation_search_metadata", "notebook_study_conversation_placement", "study_conversation_receipts",
    "study_conversations", "notebook_study_settings", "study_records", "study_backup_sync_state"] as const;
  const existing = new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all<{ name: string }>()).results.map(row => row.name));
  const missing = names.filter(name => !existing.has(name));
  if (options.requireSchema && missing.length) throw new Error(`study_domain_schema_missing:${missing.join(",")}`);
  if (existing.has("notebook_material_recognition_pages") !== existing.has("notebook_material_recognition_jobs"))
    throw new Error("recognition_schema_partial");
  if (existing.has("notebook_material_recognition_pages"))
    await assertNoPendingRecognition(db, userId, options.fence === "deleting" ? options.settledReceiptKeys : undefined);
  const deletionOrder = names.filter(name => existing.has(name));
  if (options.fence && existing.has("study_domain_account_fences")) {
    const bannedAt=options.fence==="banned" ? canonicalTimestamp(options.bannedAt ?? "") : null;
    await db.batch([
      db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
        (SELECT 1 FROM study_domain_account_fences WHERE user_id=?1 AND reason=?2
          AND (?2='deleting' OR source_banned_at=?3))`).bind(userId,options.fence,bannedAt),
      ...deletionOrder.map(table=>db.prepare(`DELETE FROM ${table} WHERE user_id=?1 AND EXISTS
        (SELECT 1 FROM study_domain_account_fences WHERE user_id=?1 AND reason=?2
          AND (?2='deleting' OR source_banned_at=?3))`).bind(userId,options.fence,bannedAt)),
      db.prepare(`UPDATE study_domain_account_fences SET domain_deleted_at=?4 WHERE user_id=?1 AND reason=?2
        AND (?2='deleting' OR source_banned_at=?3)`).bind(userId,options.fence,bannedAt,new Date().toISOString()),
    ]);
  } else {
    if (options.requireSchema && !existing.has("study_domain_account_fences")) throw new Error("study_domain_fence_missing");
    for (const table of deletionOrder) await db.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(userId).run();
  }
}
