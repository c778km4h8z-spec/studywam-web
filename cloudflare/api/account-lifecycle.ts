import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, reject } from "./feature-http.ts";
import { removeAllWrongBookImages } from "./storage/wrong-book-image-storage.ts";
import type { CloudflareEnv, CloudflareR2BucketBinding, D1DatabaseLike } from "./types.ts";
import { createD1MemoryStore } from "./memory/d1Store.ts";
import { deleteUserHistory } from "./history/index.ts";
import { deleteMemoryReviewData } from "./memory/learningProposals.ts";
import { deleteStudentPlan } from "./studentPlan/store.ts";
import { NOTION_OPERATION_TABLES } from "./notion/operationStore.ts";
import { deleteNotionData } from "./notion/store.ts";
import { deleteR2Prefix } from "./storage/r2.ts";
import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
import { notebookMaterialsServerCopy } from "../../shared/copy/notebookMaterials.ts";
import { deleteNotebookMaterials, scheduleNotebookMaterialAccountSweep } from "./notebookStudy/lifecycle.ts";
import { selectMaterialStore } from "./studyDomain/materials.ts";
import { studyRecordsStoreMode } from "./backup/storeSelection.ts";
import { assertNoPendingRecognition, clearRevokedBanFence, deleteD1StudyAccount, fenceStudyAccountIfInstalled, reconcileDeletionScanReceipts } from "./studyDomain/lifecycle.ts";
import { canonicalTimestamp } from "./backup/d1Encoding.ts";
import { purgeAnnotationLearningMarks } from "./annotationLearning/store.ts";
/**
 * Banned-account purge for the learning memories kept in D1 (docs/D1_MIGRATION_PLAN.md section 4, batch 2).
 * Same rule as purge_banned_learning_data: only a ban whose retention period has ended and that is not purged yet.
 * The rule is re-read from account_restrictions right before deleting, because the Supabase function
 * re-checks it under a lock and a revoked ban must not lose its D1 copy. Runs whenever STUDY_DB is bound,
 * whatever LEARNING_MEMORY_STORE says, so nothing is left behind before or after the cutover.
 * Returns whether the user was due. Must run before the Supabase purge, which stamps purged_at.
 */
export async function purgeBannedMemoriesD1(client: SupabaseClient, db: D1DatabaseLike, userId: string, now = new Date(), expectedBanAt?: string): Promise<boolean> {
  const row = checked<any>(
    await client.from("account_restrictions").select("banned,banned_at,delete_after,purged_at").eq("user_id", userId).maybeSingle(),
  );
  const due = Boolean(row?.banned && (!expectedBanAt || row.banned_at === expectedBanAt)
    && row.delete_after && Date.parse(row.delete_after) <= now.getTime()
    && (!row.purged_at || row.purged_at < row.banned_at));
  if (due) {
    const tables = new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all<{ name: string }>())
      .results.map(item => item.name));
    if (tables.has("study_domain_account_fences")) {
      // The Supabase check and D1 deletion cannot share a transaction. The D1 ban marker
      // is versioned, so a revoked or replaced ban cannot delete memories written after it.
      const bannedAt = canonicalTimestamp(row.banned_at);
      await db.batch([
        db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'stale_ban' WHERE NOT EXISTS
          (SELECT 1 FROM study_domain_account_fences WHERE user_id=?1 AND reason='banned' AND source_banned_at=?2)`)
          .bind(userId, bannedAt),
        db.prepare(`DELETE FROM learning_memories WHERE user_id=?1`).bind(userId),
        ...(tables.has("conversation_text_index")
          ? [db.prepare(`DELETE FROM conversation_text_index WHERE user_id=?1`).bind(userId)] : []),
        // The student plan (d1/0015) may not be migrated yet; each table is deleted only where it exists.
        ...(tables.has("student_profile") ? [db.prepare(`DELETE FROM student_profile WHERE user_id=?1`).bind(userId)] : []),
        ...(tables.has("study_exams") ? [db.prepare(`DELETE FROM study_exams WHERE user_id=?1`).bind(userId)] : []),
        ...(tables.has("study_tasks") ? [db.prepare(`DELETE FROM study_tasks WHERE user_id=?1`).bind(userId)] : []),
        ...["memory_review_cursor", "memory_review_user_usage", "learning_proposals", "notion_connections", "notion_oauth_states", "notion_export_throttle", ...NOTION_OPERATION_TABLES].filter(table => tables.has(table))
          .map(table => db.prepare(`DELETE FROM ${table} WHERE user_id=?1`).bind(userId)),
      ]);
    } else {
      // The independent memory-only deployment predates the study-domain fence.
      await createD1MemoryStore(db).deleteUser(userId);
      await deleteUserHistory(db, userId);
      await deleteStudentPlan(db, userId);
      await deleteMemoryReviewData(db, userId);
      await deleteNotionData(db, userId);
    }
  }
  return due;
}
export async function accountRestriction(
  client: SupabaseClient,
  userId: string,
  r2?: CloudflareR2BucketBinding,
  materialsBucket?: CloudflareR2BucketBinding,
  studyDb?: D1DatabaseLike,
  studyMode?: Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">,
) {
  let row = checked<any>(
    await client
      .from("account_restrictions")
      .select("banned,reason,banned_at,delete_after,purged_at,deleting,updated_at")
      .eq("user_id", userId)
      .maybeSingle(),
  );
  if (studyDb && row?.banned === false && row?.deleting !== true && row?.updated_at)
    await clearRevokedBanFence(studyDb, userId, row.updated_at);
  if (row?.deleting === true) return row;
  if (
    row?.banned &&
    row.delete_after &&
    Date.parse(row.delete_after) <= Date.now() &&
    (!row.purged_at || row.purged_at < row.banned_at)
  ) {
    if (studyDb) {
      await fenceStudyAccountIfInstalled(studyDb, userId, "banned", false, row.banned_at ?? null);
      // Material deletion cascades to recognition pages. Unknown/charged receipts
      // must remain intact until they are reconciled under their original key.
      if (studyMode && studyRecordsStoreMode(studyMode) === "d1")
        await assertNoPendingRecognition(studyDb, userId);
    }
    const source = studyMode ? selectMaterialStore(studyMode, client) : client;
    if (materialsBucket && !await deleteNotebookMaterials(source, userId, materialsBucket, undefined, { bannedPurge: true })) {
      // The SQL claim rechecks the current ban. A revoked claim stops the old purge too.
      return checked(await client.from("account_restrictions")
        .select("banned,reason,banned_at,delete_after,purged_at,deleting").eq("user_id", userId).maybeSingle());
    }
    await removeAllWrongBookImages(client, userId, r2);
    // D1 first: the Supabase purge stamps purged_at, after which this account would never be retried.
    if (studyDb) {
      const currentBan=checked<any>(await client.from("account_restrictions")
        .select("banned,reason,banned_at,delete_after,purged_at,deleting,updated_at").eq("user_id",userId).maybeSingle());
      if (currentBan?.deleting === true) return currentBan;
      if (!currentBan?.banned || currentBan.banned_at!==row.banned_at || !currentBan.delete_after
        || Date.parse(currentBan.delete_after)>Date.now() || currentBan.purged_at && currentBan.purged_at>=currentBan.banned_at) {
        if (currentBan?.banned===false && currentBan.updated_at)
          await clearRevokedBanFence(studyDb,userId,currentBan.updated_at);
        return currentBan;
      }
      await deleteD1StudyAccount(studyDb, userId, { requireSchema: studyMode ? studyRecordsStoreMode(studyMode) === "d1" : false,
        fence:"banned",bannedAt:row.banned_at });
      if (!await purgeBannedMemoriesD1(client, studyDb, userId, new Date(), row.banned_at)) return currentBan;
    }
    await purgeAnnotationLearningMarks(client, userId);
    checked(await client.rpc("purge_banned_learning_data", { p_user: userId }));
    row = checked<any>(
      await client
        .from("account_restrictions")
        .select("banned,reason,banned_at,delete_after,purged_at,deleting")
        .eq("user_id", userId)
        .maybeSingle(),
    );
  }
  return row;
}
export async function deleteOwnedAccount(
  client: SupabaseClient,
  userId: string,
  env?: Pick<CloudflareEnv, "R2_WRONG_BOOK_IMAGES" | "R2_PAYMENT_PROOFS" | "R2_CONVERSATIONS" | "R2_NOTEBOOK_MATERIALS" | "STUDY_DB" | "STUDY_RECORDS_STORE">,
) {
  const admin = checked(
    await client
      .from("admin_users")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle(),
  );
  if (admin)
    reject(
      403,
      "admin_protected",
      accountServerCopy.adminCannotDelete,
    );
  // Missing migration or preparation failure must stop before deleting any file.
  checked(await client.rpc("begin_account_deletion", { p_user: userId }));
  let settledReceiptKeys: ReadonlySet<string> = new Set();
  if (env?.STUDY_DB) {
    await fenceStudyAccountIfInstalled(env.STUDY_DB, userId, "deleting", studyRecordsStoreMode(env) === "d1");
    // Unknown costs and unpublished paid results retain their receipt for reconciliation.
    if (studyRecordsStoreMode(env) === "d1") {
      try {
        settledReceiptKeys = await reconcileDeletionScanReceipts(client, env.STUDY_DB, userId);
        await assertNoPendingRecognition(env.STUDY_DB, userId, settledReceiptKeys);
      } catch { reject(503, "deletion_incomplete", accountServerCopy.deleteIncomplete); }
    }
  } else if (env && studyRecordsStoreMode(env) === "d1") {
    reject(503, "deletion_incomplete", accountServerCopy.deleteIncomplete);
  }
  if (env?.R2_NOTEBOOK_MATERIALS) {
    const source = selectMaterialStore(env, client);
    // This marker survives Auth cascading deletion and catches a late in-flight upload.
    await scheduleNotebookMaterialAccountSweep(source, userId, env.R2_NOTEBOOK_MATERIALS);
    if (!await deleteNotebookMaterials(source, userId, env.R2_NOTEBOOK_MATERIALS, undefined, { frozenAccount: true })) {
      reject(503, "material_deletion_incomplete", notebookMaterialsServerCopy.deletionFailed);
    }
  }
  // Storage files must be removed via Storage API before Auth deletion. SQL alone would orphan files.
  // This runs only after the existing explicit account-deletion confirmation.
  await deleteR2Prefix(env?.R2_CONVERSATIONS, `${userId}/`);
  await deleteR2Prefix(env?.R2_PAYMENT_PROOFS, `${userId}/`);
  const bucket = client.storage.from("payment-proofs");
  for (let batch = 0; batch < 50; batch++) {
    const files = checked(await bucket.list(userId, { limit: 100, offset: 0 }));
    if (!files?.length) break;
    checked(await bucket.remove(files.map((f) => `${userId}/${f.name}`)));
    if (batch === 49)
      reject(
        503,
        "deletion_incomplete",
        accountServerCopy.deleteContinue,
      );
  }
  await removeAllWrongBookImages(client, userId, env?.R2_WRONG_BOOK_IMAGES);
  await deleteR2Prefix(env?.R2_WRONG_BOOK_IMAGES, `${userId}/`);
  // Learning memories in D1 have no foreign key to Auth, so they are deleted here, before Auth deletion:
  // a failure stops the chain with the same "deletion incomplete" answer and the user can simply retry.
  // Runs whenever STUDY_DB is bound, whichever store is active, so no copy survives the account.
  if (env?.STUDY_DB) {
    try {
      await deleteD1StudyAccount(env.STUDY_DB, userId, { requireSchema: studyRecordsStoreMode(env) === "d1",
        fence:"deleting", settledReceiptKeys });
      await createD1MemoryStore(env.STUDY_DB).deleteUser(userId);
      await deleteUserHistory(env.STUDY_DB, userId);
      await deleteStudentPlan(env.STUDY_DB, userId);
      await deleteMemoryReviewData(env.STUDY_DB, userId);
      await deleteNotionData(env.STUDY_DB, userId);
    } catch {
      reject(503, "deletion_incomplete", accountServerCopy.deleteIncomplete);
    }
  }
  const { error } = await client.auth.admin.deleteUser(userId, false);
  if (error)
    reject(
      503,
      "deletion_incomplete",
      accountServerCopy.deleteIncomplete,
    );
}
