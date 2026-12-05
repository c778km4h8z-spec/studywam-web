import type { SupabaseClient } from "@supabase/supabase-js";
import type { AsyncJobMessage, CloudflareEnv, D1DatabaseLike } from "../types.ts";
import { contentHash, MAX_CONVERSATION_BYTES, validateConversation } from "../../../shared/conversationCloud.ts";
import { isTeammatesCloudId, validateTeammatesDocument } from "../../../shared/teammatesCloud.ts";
import { selectConversationStore, type ConversationStore } from "../studyDomain/conversations.ts";
import { studyAccountFenced } from "../studyDomain/lifecycle.ts";
import {
  deleteConversationHistory, HISTORY_SQL, historySearchEnabled, indexableConversation, indexableTeammatesDocument,
  indexConversation, type IndexableConversation,
} from "./index.ts";

/**
 * Rebuilding the history search index (docs/DSBOT_026_ADOPTION_PLAN.md R2). The index is derived data: when its write
 * fails after a confirmed sync, a `history_reindex` job is queued on the existing jobs queue. The job carries only
 * identifiers; the text is read back from the stored conversation, so a stale job can never write stale text.
 */

export type HistoryReindexMessage = Extract<AsyncJobMessage, { family: "history_reindex" }>;
export type HistoryReindexOutcome = "indexed" | "skipped_current" | "dropped_deleted" | "dropped_fenced" | "dropped_missing" | "disabled";

/** The permanent per-account/id marker written by the conversation `delete` action. */
export const conversationDeletionKey = (userId: string, conversationId: string) => `${userId}/deleted/${encodeURIComponent(conversationId)}.json`;

const isMissingTable = (error: unknown, table: string) => new RegExp(`no such table: ${table}`).test(String((error as Error)?.message ?? error));

/** The save path's index write. A failure only logs and queues a rebuild; neither can change the save's result. True when indexed now. */
export async function indexConversationOrQueueRebuild(env: CloudflareEnv, userId: string, conversationId: string, revision: number,
  conversation: IndexableConversation): Promise<boolean> {
  try { await indexConversation(env.STUDY_DB!, userId, conversationId, revision, conversation); return true; }
  catch (error) {
    console.warn("history_index_failed", { message: String((error as Error)?.message || error) });
    try {
      if (!env.STUDY_JOBS) throw new Error("jobs_queue_unbound");
      await env.STUDY_JOBS.send({ family: "history_reindex", userId, conversationId, revision });
    } catch (queueError) {
      console.warn("history_reindex_enqueue_failed", { message: String((queueError as Error)?.message || queueError) });
    }
    return false;
  }
}

async function indexedRevision(db: D1DatabaseLike, userId: string, conversationId: string): Promise<number> {
  try {
    const row = await db.prepare(HISTORY_SQL.indexedRevision).bind(userId, conversationId).first<{ revision: number | null }>();
    return Number(row?.revision ?? 0) || 0;
  } catch (error) {
    if (isMissingTable(error, "conversation_text_index")) return 0;
    throw error;
  }
}

async function fenced(db: D1DatabaseLike, userId: string): Promise<boolean> {
  try { return await studyAccountFenced(db, userId); }
  catch (error) {
    if (isMissingTable(error, "study_domain_account_fences")) return false;
    throw error;
  }
}

/** Throws on any transient or integrity failure so the queue's own retry and dead-letter handling applies. */
export async function runHistoryReindex(env: CloudflareEnv, message: HistoryReindexMessage,
  deps: { store?: ConversationStore; client?: () => SupabaseClient } = {}): Promise<HistoryReindexOutcome> {
  if (!historySearchEnabled(env)) return "disabled";
  const db = env.STUDY_DB!;
  const bucket = env.R2_CONVERSATIONS;
  if (!bucket) throw new Error("conversation_storage_not_configured");
  const { userId, conversationId } = message;
  const deleted = async () => Boolean(await bucket.head(conversationDeletionKey(userId, conversationId)));
  if (await deleted()) return "dropped_deleted";
  if (await fenced(db, userId)) return "dropped_fenced";

  const store = deps.store || selectConversationStore(env, deps.client!());
  const row = await store.get(userId, conversationId);
  if (!row) return "dropped_missing";
  // The stored conversation is the truth: index it under its own revision, whatever revision the job was queued with.
  const revision = Number(row.revision);
  if (await indexedRevision(db, userId, conversationId) >= Number(row.revision)) return "skipped_current";

  if (!row.object_key.startsWith(`${userId}/`)) throw new Error("conversation_object_foreign");
  const object = await bucket.get(row.object_key);
  if (!object) throw new Error("conversation_document_missing");
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (bytes.length > MAX_CONVERSATION_BYTES || await contentHash(bytes) !== row.content_hash) throw new Error("conversation_hash_mismatch");
  const document: any = JSON.parse(new TextDecoder().decode(bytes));
  let indexable: IndexableConversation | null;
  if (isTeammatesCloudId(conversationId)) {
    validateTeammatesDocument(conversationId, document);
    indexable = indexableTeammatesDocument(document);
  } else {
    validateConversation(document);
    if (document.session.id !== conversationId) throw new Error("conversation_identity_mismatch");
    indexable = indexableConversation(document);
  }
  if (!indexable) return "skipped_current";
  await indexConversation(db, userId, conversationId, revision, indexable);
  // A delete that landed while the text was being read must not leave rows behind.
  if (await deleted()) { await deleteConversationHistory(db, userId, conversationId); return "dropped_deleted"; }
  return "indexed";
}
