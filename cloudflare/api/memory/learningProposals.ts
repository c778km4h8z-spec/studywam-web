import { memoryFingerprint, validateMemoryInput, type MemoryEvidence } from "../../../shared/learningMemory.ts";
import type { D1DatabaseLike } from "../types.ts";
import type { MemoryService } from "./service.ts";
import { guardedReviewDatabase } from "./reviewTransaction.ts";
import { looksSecret, hasReviewUrl, sanitizeReviewText } from "./review.ts";
import type { LearningProposal } from "../../../shared/learningProposals.ts";
export async function proposeLearningMethod(db: D1DatabaseLike, userId: string, content: string, reason: string, evidence: MemoryEvidence[], now: string) {
  if (!evidence.length || evidence.some(item => item.type !== "conversation" || !item.messageId || !item.quote)) return;
  if (!validateMemoryInput({ content, kind: "preference", evidence }).ok || !reason.trim() || Array.from(reason).length > 300) return;
  if (looksSecret(content + " " + reason + " " + JSON.stringify(evidence)) || hasReviewUrl(content + " " + reason + " " + JSON.stringify(evidence))
    || sanitizeReviewText(content) !== content || sanitizeReviewText(reason) !== reason) return;
  const fingerprint = await memoryFingerprint(content);
  await db.prepare(`INSERT INTO learning_proposals(user_id,id,fingerprint,content,reason,evidence,created_at)
SELECT ?1,?2,?2,?3,?4,?5,?6 WHERE (SELECT count(*) FROM learning_proposals WHERE user_id=?1 AND status IN ('pending','accepting'))<20
ON CONFLICT(user_id,fingerprint) DO NOTHING`).bind(userId, fingerprint, content, reason, JSON.stringify(evidence), now).run();
}
export async function listLearningProposals(db: D1DatabaseLike, userId: string): Promise<LearningProposal[]> {
  const rows = (await db.prepare(`SELECT id,content,reason,evidence,created_at FROM learning_proposals WHERE user_id=?1 AND status IN ('pending','accepting') ORDER BY created_at DESC LIMIT 20`).bind(userId).all<{ id: string; content: string; reason: string; evidence: string; created_at: string }>()).results;
  return rows.map(row => ({ id: row.id, content: row.content, reason: row.reason, evidence: JSON.parse(row.evidence), createdAt: row.created_at }));
}
/** Accept uses existing memory validation, entitlement, tombstones and account guard. A failed save leaves the card open. */
export async function answerLearningProposal(db: D1DatabaseLike, serviceFor: (database: D1DatabaseLike) => MemoryService, userId: string, id: string, accept: boolean, limit: number, now = new Date()) {
  const row = await db.prepare(`SELECT content,evidence,status FROM learning_proposals WHERE user_id=?1 AND id=?2`).bind(userId, id).first<{ content: string; evidence: string; status: string }>();
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "accepted" || row.status === "rejected") return { ok: true, unchanged: true };
  if (!accept) {
    const rejected = await db.prepare(`UPDATE learning_proposals SET status='rejected' WHERE user_id=?1 AND id=?2 AND status='pending' RETURNING id`).bind(userId, id).first();
    return rejected ? { ok: true } : { ok: false, reason: "conflict" };
  }
  if (limit <= 0) return { ok: false, reason: "forbidden" };
  const token = crypto.randomUUID();
  const claim = await db.prepare(`UPDATE learning_proposals SET status='accepting',accept_token=?3,accept_until=?4
WHERE user_id=?1 AND id=?2 AND (status='pending' OR (status='accepting' AND accept_until<=?5)) RETURNING id`)
    .bind(userId, id, token, new Date(now.getTime() + 120000).toISOString(), now.toISOString()).first();
  if (!claim) return { ok: false, reason: "conflict" };
  const owned = `user_id=?1 AND id=?2 AND status='accepting' AND accept_token=?3`;
  const complete = () => db.prepare(`UPDATE learning_proposals SET status='accepted',accept_token=NULL,accept_until=NULL WHERE ${owned}`).bind(userId, id, token);
  const guarded = guardedReviewDatabase(db,
    () => [db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS(SELECT 1 FROM learning_proposals WHERE ${owned})`).bind(userId, id, token)],
    () => [db.prepare(`UPDATE learning_proposals SET status='accepted',accept_token=NULL,accept_until=NULL WHERE ${owned} AND changes()>0`).bind(userId, id, token)]);
  const reset = () => db.prepare(`UPDATE learning_proposals SET status='pending',accept_token=NULL,accept_until=NULL WHERE ${owned}`).bind(userId, id, token).run();
  try {
    // The memory write and accepted state commit together; a crash/retry cannot re-add a deleted memory.
    const result = await serviceFor(guarded).add(userId, "ai", { content: row.content, kind: "preference", evidence: JSON.parse(row.evidence) }, limit);
    if (!result.ok && result.reason !== "duplicate") {
      await reset();
      return result;
    }
    // A duplicate found before a domain write needs its own state transition.
    await complete().run();
  } catch (error) { await reset(); throw error; }
  return { ok: true };
}
export async function deleteMemoryReviewData(db: D1DatabaseLike, userId: string) {
  for (const table of ["memory_review_cursor", "memory_review_user_usage", "learning_proposals"]) {
    try { await db.prepare(`DELETE FROM ${table} WHERE user_id=?1`).bind(userId).run(); }
    catch (error) { if (!new RegExp(`no such table: (?:main\\.)?${table}\\b`).test(String(error))) throw error; }
  }
}
