import { expireStudyImageDrafts } from "../ai/studyImageDrafts.ts";
import { expireTextReceipts } from "../ai/textReceipt.ts";
import { runAccountRetention } from "../../../cloudflare/compat/account-retention-scheduled.ts";
import { runPaymentMaintenance } from "../../../cloudflare/compat/payment-maintenance-scheduled.ts";
import { cleanupStudyJobs } from "../../../cloudflare/compat/_lib/study-jobs.ts";
import { expirePracticeJobs } from "../../../cloudflare/compat/_lib/practice-jobs.ts";
import { expireCardJobs } from "../../../cloudflare/compat/_lib/card-jobs.ts";
import { createSupabasePaymentRepository } from "../../../cloudflare/compat/_lib/payment-repository.js";
import { workerClient } from "./legacy-runtime.ts";
import type { CloudflareEnv } from "../types.ts";
import { createR2PaymentProofStorage } from "../storage/payment-proof-storage.ts";
import { purgeBannedMemoriesD1 } from "../account-lifecycle.ts";
import { createD1MemoryStore } from "../memory/d1Store.ts";
import { removeAllWrongBookImages } from "../storage/wrong-book-image-storage.ts";
import { checked, reject } from "../feature-http.ts";
import { deleteNotebookMaterials, maintainNotebookMaterials } from "../notebookStudy/lifecycle.ts";
import { selectMaterialStore } from "../studyDomain/materials.ts";
import { recoverMaterialRecognition } from "../notebookStudy/recognitionEngine.ts";
import { maintainTeammateRounds } from "../teammates/roundMaintenance.ts";
import { expireMultiplayerRooms } from "../multiplayer/maintenance.ts";
import { roomPurge } from "../multiplayer/roomClient.ts";
import { notebookMaterialsServerCopy } from "../../../shared/copy/notebookMaterials.ts";
import { studyRecordsStoreMode } from "../backup/storeSelection.ts";
import { assertNoPendingRecognition, deleteD1StudyAccount, fenceStudyAccountIfInstalled } from "../studyDomain/lifecycle.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

const RUNNING_STALE_MS = 13 * 60 * 1000;
const QUEUED_STALE_MS = 30 * 1000;
const MAX_RECOVERY_JOBS = 10;

/** Materials use their own loss-of-access retention clock; only a due ban joins the old image purge. */
export async function removeRetentionImages(client: SupabaseClient, userId: string, env: CloudflareEnv, now = new Date(), expectedBanAt?: string): Promise<void> {
  if (env.R2_NOTEBOOK_MATERIALS) {
    const restriction = checked(await client.from("account_restrictions")
      .select("banned,banned_at,delete_after,purged_at").eq("user_id", userId).maybeSingle());
    if (expectedBanAt && restriction?.banned_at !== expectedBanAt) throw new Error("ban_version_changed");
    if (restriction?.banned && restriction.delete_after && Date.parse(restriction.delete_after) <= now.getTime()
      && (!restriction.purged_at || restriction.purged_at < restriction.banned_at)) {
      if (env.STUDY_DB) {
        await fenceStudyAccountIfInstalled(env.STUDY_DB, userId, "banned", studyRecordsStoreMode(env) === "d1", restriction.banned_at ?? null);
        if (studyRecordsStoreMode(env) === "d1") await assertNoPendingRecognition(env.STUDY_DB, userId);
      }
      if (!await deleteNotebookMaterials(selectMaterialStore(env, client), userId, env.R2_NOTEBOOK_MATERIALS, undefined, { bannedPurge: true })) {
        reject(503, "material_deletion_incomplete", notebookMaterialsServerCopy.deletionFailed);
      }
    }
  }
  await removeAllWrongBookImages(client, userId, env.R2_WRONG_BOOK_IMAGES);
}

function timestampMs(value: unknown): number | null {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function shouldReconcile(row: Record<string, any>, nowMs: number): boolean {
  if (
    row.parsed_result
    && ["pending", "settled", "not_required"].includes(row.billing_status)
  ) return ["queued", "running", "needs_reconcile"].includes(row.status);
  if (row.status === "queued") {
    const lastDispatch = timestampMs(row.last_dispatched_at || row.created_at);
    return lastDispatch === null || nowMs - lastDispatch >= QUEUED_STALE_MS;
  }
  if (row.status === "running" && !row.provider_started_at) {
    const heartbeat = timestampMs(row.heartbeat_at || row.started_at || row.updated_at);
    return heartbeat !== null && nowMs - heartbeat >= RUNNING_STALE_MS;
  }
  return false;
}

async function reconcileBatchCheckJobs(client: any, env: CloudflareEnv, now: Date) {
  if (!env.STUDY_JOBS) throw new Error("queue_binding_missing");
  const fields = "id,status,created_at,updated_at,started_at,heartbeat_at,provider_started_at,last_dispatched_at,parsed_result,billing_status";
  const [durable, queued, running] = await Promise.all([
    client.from("batch_check_jobs").select(fields).in("status", ["queued", "running", "needs_reconcile"]).not("parsed_result", "is", null).in("billing_status", ["pending", "settled", "not_required"]).order("updated_at", { ascending: true }).limit(20),
    client.from("batch_check_jobs").select(fields).eq("status", "queued").order("updated_at", { ascending: true }).limit(20),
    client.from("batch_check_jobs").select(fields).eq("status", "running").is("provider_started_at", null).order("updated_at", { ascending: true }).limit(20),
  ]);
  const firstError = [durable, queued, running].find((result) => result.error)?.error;
  if (firstError) throw firstError;
  const rows = new Map<string, Record<string, any>>();
  for (const result of [durable, queued, running]) {
    for (const row of Array.isArray(result.data) ? result.data : []) {
      if (row?.id) rows.set(row.id, row);
    }
  }
  const candidates = [...rows.values()]
    .filter((row) => shouldReconcile(row, now.getTime()))
    .sort((a, b) => (timestampMs(a.updated_at || a.created_at) || 0) - (timestampMs(b.updated_at || b.created_at) || 0))
    .slice(0, MAX_RECOVERY_JOBS);
  await Promise.all(candidates.map((row) => env.STUDY_JOBS!.send({ family: "batch_check", jobId: row.id })));
  return { candidates: candidates.length, dispatched: candidates.length };
}

const LISTEN_NONCE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Listener push nonces only need to outlive the 5-minute timestamp window; failures only log. */
export async function cleanupListenPushNonces(client: SupabaseClient, now: Date): Promise<void> {
  try {
    const cutoff = new Date(now.getTime() - LISTEN_NONCE_RETENTION_MS).toISOString();
    const { error } = await client.from("listener_push_nonces").delete().lt("created_at", cutoff);
    if (error) throw error;
  } catch (error) {
    console.error("[maintenance] listen nonce cleanup failed", {
      errorName: error instanceof Error ? error.name : "Error",
    });
  }
}

/**
 * Native scheduled maintenance for the candidate. It is exported for local
 * contract tests. wrangler.jsonc schedules these tasks every ten minutes;
 * verify per-task production logs before retiring the Netlify fallback.
 */
export async function runCloudflareMaintenance(env: CloudflareEnv, options: { client?: SupabaseClient; now?: Date } = {}) {
  const client = options.client || workerClient(env);
  const now = options.now || new Date();
  const tasks: Record<string, Promise<unknown>> = {
    accountRetention: runAccountRetention({
      client,
      now: () => now,
      removeImages: (storageClient, userId, expectedBanAt) => removeRetentionImages(storageClient, userId, env, now, expectedBanAt),
      ...(env.STUDY_DB ? { purgeExtraData: async (retentionClient: SupabaseClient, userId: string, expectedBanAt?: string) => {
        const ban=checked<any>(await retentionClient.from("account_restrictions")
          .select("banned,banned_at,delete_after,purged_at").eq("user_id",userId).maybeSingle());
        if (!ban?.banned || !ban.banned_at || ban.banned_at!==expectedBanAt || !ban.delete_after
          || Date.parse(ban.delete_after)>now.getTime() || ban.purged_at && ban.purged_at>=ban.banned_at)
          throw new Error("ban_version_changed");
        await fenceStudyAccountIfInstalled(env.STUDY_DB!, userId, "banned", studyRecordsStoreMode(env) === "d1", ban.banned_at);
        if (studyRecordsStoreMode(env) === "d1") await assertNoPendingRecognition(env.STUDY_DB!,userId);
        await deleteD1StudyAccount(env.STUDY_DB!, userId, { requireSchema: studyRecordsStoreMode(env) === "d1",
          fence:"banned",bannedAt:ban.banned_at });
        if (!await purgeBannedMemoriesD1(retentionClient, env.STUDY_DB!, userId, now, ban.banned_at))
          throw new Error("ban_version_changed");
        return true;
      } } : {}),
    }),
    studyReplyCleanup: cleanupStudyJobs(client),
    listenNonceCleanup: cleanupListenPushNonces(client, now),
    textReceiptCleanup: expireTextReceipts(client),
    practiceCleanup: expirePracticeJobs(client),
    cardCleanup: expireCardJobs(client),
    batchReconcile: reconcileBatchCheckJobs(client, env, now),
    paymentMaintenance: runPaymentMaintenance({
      client,
      repository: createSupabasePaymentRepository(client, {
        proofStorage: createR2PaymentProofStorage(env, client),
      }),
      batchSize: env.PAYMENT_MAINTENANCE_BATCH_SIZE
        ? Number(env.PAYMENT_MAINTENANCE_BATCH_SIZE)
        : undefined,
      operationRetentionDays: env.PAYMENT_OPERATION_RETENTION_DAYS,
    }),
  };
  // Learning memories in D1: tombstones older than 30 days keep only their fingerprint (the Supabase copy is
  // cleaned by accountRetention above). Runs whenever the database is bound, whatever LEARNING_MEMORY_STORE says.
  if (env.STUDY_DB) tasks.learningMemoryTombstones = createD1MemoryStore(env.STUDY_DB).purgeTombstones();
  // A configured bucket marks existing private data even when the creation/UI flag is off.
  if (env.R2_NOTEBOOK_MATERIALS && studyRecordsStoreMode(env) !== "readonly") tasks.notebookMaterials = Promise.resolve()
    .then(() => maintainNotebookMaterials(selectMaterialStore(env, client), env.R2_NOTEBOOK_MATERIALS, now));
  // Recovery only queues persisted pages; the engine retains receipt/consent and flag checks.
  if (env.R2_NOTEBOOK_MATERIALS && env.STUDY_JOBS) {
    tasks.notebookMaterialRecognition = recoverMaterialRecognition(client, env, now);
  }
  // Multiplayer rooms past their retention (Max 90 days, others 7, after the last activity) are deleted.
  tasks.multiplayerRooms = expireMultiplayerRooms(client, env.MULTIPLAYER_ROOMS ? roomId => roomPurge(env, roomId) : undefined);
  // Teammate rounds the server runs: expired ones removed, stalled ones queued again.
  if (env.R2_CONVERSATIONS) tasks.studyImageDrafts = expireStudyImageDrafts(env.R2_CONVERSATIONS, now.getTime());
  if (env.R2_CONVERSATIONS) tasks.teammateRounds = maintainTeammateRounds(env, now);
  const entries = Object.entries(tasks);
  const results = await Promise.allSettled(entries.map(([, task]) => task));
  return Object.fromEntries(entries.map(([name], index) => [
    name,
    results[index].status === "fulfilled"
      ? { ok: true, result: results[index].value }
      : { ok: false, error: "maintenance_task_failed" },
  ]));
}
