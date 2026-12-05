import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareR2BucketBinding } from "../types.ts";
import { checked, reject } from "../feature-http.ts";
import { deleteR2Prefix } from "../storage/r2.ts";
import { materialPrefix } from "./storage.ts";
import { NOTEBOOK_MATERIAL_LIMITS } from "../../../shared/notebookMaterials.ts";
import { notebookMaterialsServerCopy as copy } from "../../../shared/copy/notebookMaterials.ts";
import { asMaterialStore, type MaterialStore } from "../studyDomain/materials.ts";
/** A Supabase client (today) or the store STUDY_RECORDS_STORE selects (studyDomain/materials.ts). */
export type MaterialSource = SupabaseClient | MaterialStore;
export type MaterialDeletionCondition = { retentionCutoff?: string; tombstoneNotebookId?: string; abandonedBefore?: string; bannedPurge?: boolean; frozenAccount?: boolean };

export async function scheduleNotebookMaterialAccountSweep(source: MaterialSource, userId: string, bucket: CloudflareR2BucketBinding | undefined): Promise<void> {
  if (bucket) checked(await asMaterialStore(source).rpc("schedule_notebook_material_account_sweep", { p_user_id: userId }));
}

/** Freeze uploads first. Never publish deletion until private objects are gone. */
export async function deleteNotebookMaterial(source: MaterialSource, userId: string, materialId: string, bucket: CloudflareR2BucketBinding, condition: MaterialDeletionCondition = {}): Promise<boolean> {
  const store = asMaterialStore(source);
  const name = condition.retentionCutoff ? "begin_notebook_material_retention_delete" : condition.tombstoneNotebookId ? "begin_notebook_material_tombstone_delete" : condition.abandonedBefore ? "begin_notebook_material_abandoned_delete" : condition.bannedPurge ? "begin_notebook_material_banned_delete" : "begin_notebook_material_delete";
  const begun = checked(await store.rpc(name, { p_user_id: userId, p_material_id: materialId,
    ...(condition.retentionCutoff ? { p_cutoff: condition.retentionCutoff } : {}), ...(condition.tombstoneNotebookId ? { p_notebook_id: condition.tombstoneNotebookId } : {}), ...(condition.abandonedBefore ? { p_before: condition.abandonedBefore } : {}) }));
  if (!begun) return false;
  try { await deleteR2Prefix(bucket, materialPrefix(userId, materialId)); }
  catch { reject(503, "material_deletion_incomplete", copy.deletionFailed); }
  if (checked(await store.rpc("finish_notebook_material_delete", { p_user_id: userId, p_material_id: materialId })) !== true) {
    reject(503, "material_deletion_incomplete", copy.deletionFailed);
  }
  return true;
}

/** Existing R2 binding is the cleanup boundary, including when the UI flag is off. */
export async function deleteNotebookMaterials(source: MaterialSource, userId: string, bucket: CloudflareR2BucketBinding | undefined, notebookIds?: string[], condition: MaterialDeletionCondition = {}): Promise<boolean> {
  if (!bucket || notebookIds && !notebookIds.length) return true;
  const store = asMaterialStore(source);
  for (let batch = 0; batch < 100; batch++) {
    const rows = checked(await store.liveMaterialIds(userId, notebookIds, 100));
    if (!rows?.length) break;
    for (const row of rows) if (!await deleteNotebookMaterial(store, userId, row.id, bucket, condition) && (condition.retentionCutoff || condition.tombstoneNotebookId || condition.bannedPurge)) return false;
    if (batch === 99) reject(503, "material_deletion_incomplete", copy.deletionFailed);
  }
  // Retention can race renewal/new uploads. Only explicitly frozen account deletion may wipe an account prefix.
  if (!notebookIds && condition.frozenAccount) await deleteR2Prefix(bucket, `${userId}/`);
  return true;
}

/** Retry deletions and abandoned writes; expired subscriptions retain materials for 90 days. */
export async function maintainNotebookMaterials(source: MaterialSource, bucket: CloudflareR2BucketBinding | undefined, now = new Date()): Promise<{ purgedAccounts: number; cleanedMaterials: number }> {
  if (!bucket) return { purgedAccounts: 0, cleanedMaterials: 0 };
  const store = asMaterialStore(source);
  const cutoff = new Date(now.getTime() - NOTEBOOK_MATERIAL_LIMITS.retentionDays * 86_400_000).toISOString();
  const due = checked(await store.rpc("notebook_material_retention_due", {
    p_cutoff: cutoff, p_limit: 20,
  }));
  let purgedAccounts = 0;
  for (const row of due || []) {
    try { if (await deleteNotebookMaterials(store, row.user_id, bucket, undefined, { retentionCutoff: cutoff })) purgedAccounts++; }
    catch { /* Preserve metadata for the next maintenance retry. */ }
  }
  const abandonedBefore = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
  const unfinished = checked(await store.unfinished(abandonedBefore, 20));
  let cleanedMaterials = 0;
  for (const row of unfinished || []) {
    try { if (await deleteNotebookMaterial(store, row.user_id, row.id, bucket, { abandonedBefore })) cleanedMaterials++; }
    catch { /* Storage failures must not erase the retryable metadata. */ }
  }
  const staleAssets = checked(await store.rpc("notebook_material_assets_cleanup_due", { p_before: abandonedBefore, p_limit: 30 }));
  for (const asset of staleAssets || []) {
    try {
      if (checked(await store.rpc("claim_notebook_material_asset_cleanup", {
        p_user_id: asset.user_id, p_material_id: asset.material_id, p_object_key: asset.object_key, p_before: abandonedBefore,
      })) !== true) continue;
      await bucket.delete(asset.object_key);
      checked(await store.rpc("finish_notebook_material_asset_cleanup", { p_user_id: asset.user_id, p_material_id: asset.material_id, p_object_key: asset.object_key, p_before: abandonedBefore }));
    } catch { /* Keep counted bytes and retry the cleanup. */ }
  }
  const tombstones = checked(await store.rpc("notebook_material_tombstone_cleanup_due", { p_before: abandonedBefore, p_limit: 20 }));
  for (const row of tombstones || []) {
    try {
      await deleteR2Prefix(bucket, materialPrefix(row.user_id, row.id));
      checked(await store.rpc("finish_notebook_material_tombstone_cleanup", { p_user_id: row.user_id, p_material_id: row.id, p_before: abandonedBefore }));
    } catch { /* Keep the tombstone until late objects have been verified absent. */ }
  }
  const accountSweeps = checked(await store.rpc("notebook_material_account_sweeps_due", { p_before: now.toISOString(), p_limit: 20 }));
  for (const row of accountSweeps || []) {
    try {
      // RPC selects only vanished Auth identities. An active user's prefix is never swept here.
      await deleteR2Prefix(bucket, `${row.user_id}/`);
      checked(await store.rpc("finish_notebook_material_account_sweep", { p_user_id: row.user_id }));
    } catch { /* The marker intentionally survives Auth cascading deletion and retries later. */ }
  }
  return { purgedAccounts, cleanedMaterials };
}
