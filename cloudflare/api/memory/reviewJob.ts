import type { SupabaseClient, User } from "@supabase/supabase-js";
import { memorySettingsFromMetadata } from "../../../shared/memorySettings.ts";
import type { AsyncJobMessage, CloudflareEnv, D1DatabaseLike, D1PreparedStatementLike } from "../types.ts";
import { assertAccountActive, createWorkerSupabaseClient } from "../supabase.ts";
import { createMemoryService, learningMemoryEnabled, loadMemoryAccess, type MemoryAccess, type MemoryService } from "./service.ts";
import { createD1MemoryStore } from "./d1Store.ts";
import { learningMemoryStoreMode } from "./storeSelection.ts";
import { createOpenRouterReviewModel, OpenRouterError, type ReviewModel } from "../ai/openrouter.ts";
import { recordFreeModelFailure, reserveFreeModel } from "./freeModelUsage.ts";
import { parseReview, reviewEntries, sanitizeReviewText, supportedByStudent, type ReviewLine } from "./review.ts";
import { REVIEW_SYSTEM } from "./reviewPrompt.ts";
import { createStudentPlanStore, studentPlanEnabled } from "../studentPlan/store.ts";
import { proposeLearningMethod } from "./learningProposals.ts";
import { guardedReviewDatabase } from "./reviewTransaction.ts";
import type { LearningMemory } from "../../../shared/learningMemory.ts";
export type MemoryReviewMessage = Extract<AsyncJobMessage, { family: "memory_review" }>;
const IDLE = 600000, LEASE = 120000;
/** D1 is required so each domain write and its operation checkpoint can commit atomically. */
export const memoryReviewEnabled = (env: CloudflareEnv) => env.MEMORY_REVIEW_ENABLED === "true" && learningMemoryStoreMode(env) === "d1" && Boolean(env.STUDY_DB && env.STUDY_JOBS);
/** Called only AFTER confirmed sync and successful history indexing. Pending token is durable; send failure releases it. */
export async function scheduleMemoryReview(env: CloudflareEnv, user: Pick<User, "id" | "user_metadata">, conversationId: string, now = new Date()) {
  if (!memoryReviewEnabled(env) || !learningMemoryEnabled(env, user.id) || !memorySettingsFromMetadata(user.user_metadata).generate) return;
  const db = env.STUDY_DB!, token = crypto.randomUUID(), pending = new Date(now.getTime() + IDLE).toISOString();
  let scheduled = await db.prepare(`INSERT INTO memory_review_cursor(user_id,conversation_id,pending_until,token)
SELECT ?1,?2,?3,?4 WHERE (SELECT count(*) FROM conversation_text_index WHERE user_id=?1 AND conversation_id=?2 AND role='user')>=2
ON CONFLICT(user_id,conversation_id) DO UPDATE SET pending_until=?3,token=?4,lease_id=NULL,lease_until=NULL,response=NULL,lines=NULL,entries=NULL,applied=0,retries=0,call_started=0
WHERE memory_review_cursor.pending_until IS NULL AND (SELECT count(*) FROM conversation_text_index WHERE user_id=?1 AND conversation_id=?2 AND role='user' AND ordinal>memory_review_cursor.last_ordinal)>=2
RETURNING token`).bind(user.id, conversationId, pending, token).first<{ token: string }>();
  let recovered = false;
  if (!scheduled) {
    // Recover a delivery lost to exhausted queue retries or a rollback. Keep its saved response/applied cursor.
    scheduled = await db.prepare(`UPDATE memory_review_cursor SET pending_until=?3
WHERE user_id=?1 AND conversation_id=?2 AND token IS NOT NULL AND pending_until<?4
AND (lease_until IS NULL OR lease_until<=?5) RETURNING token`)
      .bind(user.id, conversationId, pending, new Date(now.getTime() - 3600000).toISOString(), now.toISOString()).first<{ token: string }>();
    recovered = Boolean(scheduled);
  }
  if (!scheduled) return;
  const deliveryToken = scheduled.token;
  try { await env.STUDY_JOBS!.send({ family: "memory_review", ownerId: user.id, conversationId, token: deliveryToken }, { delaySeconds: 600 }); }
  catch (error) {
    await db.prepare(`UPDATE memory_review_cursor SET pending_until=?4 WHERE user_id=?1 AND conversation_id=?2 AND token=?3 AND lease_id IS NULL`)
      .bind(user.id, conversationId, deliveryToken, recovered ? new Date(now.getTime() - 3600001).toISOString() : null).run();
    throw error;
  }
}
/** Marker for "this segment (ending at ordinal) already failed to parse once"; real ordinals are never negative below -1. */
const failedSegment = (ordinal: number) => -ordinal - 2;
type Cursor = { last_ordinal: number; target_ordinal: number; response: string | null; lines: string | null; entries: string | null; applied: number; retries: number; call_started: number };
type JobOptions = {
  now?: () => Date; client?: SupabaseClient; user?: (id: string) => Promise<User | null>;
  assertActive?: (client: SupabaseClient, id: string) => Promise<void>;
  access?: (client: SupabaseClient, id: string) => Promise<MemoryAccess>;
  service?: (db: D1DatabaseLike) => MemoryService; model?: ReviewModel;
};
/** Lease ownership, saved evidence and atomic per-operation checkpoints fence duplicate/stale deliveries. */
export async function runMemoryReview(message: MemoryReviewMessage, env: CloudflareEnv, options: JobOptions = {}): Promise<{ delaySeconds?: number }> {
  if (!memoryReviewEnabled(env) || !learningMemoryEnabled(env, message.ownerId)) return {};
  const db = env.STUDY_DB!, owner = message.ownerId, conversation = message.conversationId, token = message.token;
  const clock = () => options.now?.() || new Date(), now = clock(), stamp = now.toISOString(), lease = crypto.randomUUID();
  const client = options.client || createWorkerSupabaseClient(env);
  const getUser = () => options.user ? options.user(owner) : client.auth.admin.getUserById(owner).then(result => result.data.user);
  const user = await getUser();
  // A switch-off may cancel a currently running job too; that worker's later transaction guard will fail.
  const cancel = () => db.prepare(`UPDATE memory_review_cursor SET pending_until=NULL,lease_id=NULL,lease_until=NULL,response=NULL,lines=NULL,entries=NULL,token=NULL WHERE user_id=?1 AND conversation_id=?2 AND token=?3`).bind(owner, conversation, token).run();
  if (!user || !memorySettingsFromMetadata(user.user_metadata).generate) { await cancel(); return {}; }
  const active = () => (options.assertActive || assertAccountActive)(client, owner);
  await active();
  let access = await (options.access || loadMemoryAccess)(client, owner);
  if (access.limit <= 0) { await cancel(); return {}; }
  const row = await db.prepare(`UPDATE memory_review_cursor SET lease_id=?6,lease_until=?4
WHERE user_id=?1 AND conversation_id=?2 AND token=?3 AND pending_until IS NOT NULL
AND (lease_until IS NULL OR lease_until<=?5) RETURNING *`)
    .bind(owner, conversation, token, new Date(now.getTime() + LEASE).toISOString(), stamp, lease).first<Cursor>();
  if (!row) {
    const current = await db.prepare(`SELECT token,pending_until FROM memory_review_cursor WHERE user_id=?1 AND conversation_id=?2`).bind(owner, conversation).first<{ token: string | null; pending_until: string | null }>();
    return current?.token === token && current.pending_until ? { delaySeconds: 120 } : {};
  }
  const owned = `user_id=?1 AND conversation_id=?2 AND token=?3 AND lease_id=?4 AND pending_until IS NOT NULL`;
  const sql = (query: string, ...extra: unknown[]) => db.prepare(query).bind(owner, conversation, token, lease, ...extra);
  const release = () => sql(`UPDATE memory_review_cursor SET pending_until=NULL,lease_until=NULL,lease_id=NULL,response=NULL,lines=NULL,entries=NULL,token=NULL WHERE ${owned}`).run();
  const renew = async () => {
    const renewed = await sql(`UPDATE memory_review_cursor SET lease_until=?5 WHERE ${owned} RETURNING token`, new Date(clock().getTime() + LEASE).toISOString()).first();
    if (!renewed) throw new Error("memory_review_lease_lost");
  };
  const defer = async (delaySeconds: number) => {
    await sql(`UPDATE memory_review_cursor SET pending_until=?5 WHERE ${owned}`, new Date(clock().getTime() + delaySeconds * 1000).toISOString()).run();
    return { delaySeconds };
  };
  const serviceFor = options.service || ((database: D1DatabaseLike) => createMemoryService(createD1MemoryStore(database)));
  try {
    const newest = await db.prepare(`SELECT max(at) AS at FROM conversation_text_index WHERE user_id=?1 AND conversation_id=?2`).bind(owner, conversation).first<{ at: string | null }>();
    if (!newest?.at) { await release(); return {}; }
    if (!row.response && now.getTime() - Date.parse(newest.at) < IDLE) {
      if (row.retries >= 6) { await release(); return {}; }
      await sql(`UPDATE memory_review_cursor SET retries=retries+1 WHERE ${owned}`).run();
      return await defer(600);
    }
    let target = row.last_ordinal, lines: ReviewLine[] = row.lines ? JSON.parse(row.lines) : [];
    let entries: LearningMemory[] = row.entries ? JSON.parse(row.entries) : [];
    let parsed = row.response ? parseReview(row.response) : null;
    if (!row.response) {
      if (row.call_started) { await release(); return {}; } // ambiguous delivery: wait for a new confirmed save, never resend this attempt
      const rawLines = (await db.prepare(`SELECT message_id,ordinal,role,kind,at,text FROM conversation_text_index WHERE user_id=?1 AND conversation_id=?2 AND ordinal>?3 ORDER BY ordinal LIMIT 100`).bind(owner, conversation, row.last_ordinal).all<ReviewLine>()).results;
      let used = 0;
      for (const line of rawLines) {
        const text = sanitizeReviewText(line.text);
        // Oversize single lines are explicitly omitted whole, allowing subsequent messages to make progress.
        if (text.length > 6000) { target = line.ordinal; continue; }
        if (used + text.length > 6000) break;
        target = line.ordinal; used += text.length;
        if (text) lines.push({ ...line, text });
      }
      if (!lines.some(line => line.role === "user")) { await finish(target); return {}; }
      entries = reviewEntries(await serviceFor(db).list(owner), lines.map(l => l.text).join("\n"));
      const plan = studentPlanEnabled(env) ? await createStudentPlanStore(db).getPlan(owner, now) : null;
      const declined = (await db.prepare(`SELECT content FROM learning_proposals WHERE user_id=?1 AND status='rejected' ORDER BY created_at DESC LIMIT 50`).bind(owner).all<{ content: string }>()).results;
      const context = { entries: entries.map((e, i) => ({ entry: i + 1, source: e.source, text: e.content })), plan, declined,
        messages: lines.map(line => ({ messageId: line.message_id, speaker: line.role === "user" ? "Student" : line.kind === "teammates" ? "AI classmate" : "Teacher", text: line.text })) };
      const input = JSON.stringify(context, (_key, value) => typeof value === "string" ? sanitizeReviewText(value) : value);
      await renew();
      const reserved = await reserveFreeModel(db, owner, stamp.slice(0, 10), console.warn,
        sql(`UPDATE memory_review_cursor SET call_started=1 WHERE ${owned} AND call_started=0`));
      if (!reserved) return await defer(43200);
      let result;
      try { result = await (options.model || createOpenRouterReviewModel(env))(REVIEW_SYSTEM, input); }
      catch (error) {
        const limited = error instanceof OpenRouterError && error.rateLimited;
        await recordFreeModelFailure(db, stamp.slice(0, 10), limited);
        if (limited) {
          await sql(`UPDATE memory_review_cursor SET call_started=0 WHERE ${owned}`).run();
          return await defer(43200); // daily circuit breaker stops calls until the next UTC day
        }
        await release(); return {};
      }
      parsed = parseReview(result.text);
      if (!parsed) {
        await recordFreeModelFailure(db, stamp.slice(0, 10), false);
        // target_ordinal is only read together with a saved response, so a negative value is a free "this segment failed once" marker
        // (no new column; the schedule SQL never resets target_ordinal, unlike retries).
        // A retry only runs after the learner wrote more, so its window is longer than the failed one: match on the start, and
        // give up only the first failed window (up to its end). What came after it is reviewed on the next run.
        const firstEnd = row.target_ordinal <= -2 ? -row.target_ordinal - 2 : null;
        if (firstEnd !== null && firstEnd > row.last_ordinal && firstEnd <= target) {
          console.warn("memory_review_segment_abandoned", { reason: "unparseable_response", failures: 2, fromOrdinal: row.last_ordinal, toOrdinal: firstEnd });
          await finish(firstEnd); return {};
        }
        await sql(`UPDATE memory_review_cursor SET target_ordinal=?5 WHERE ${owned}`, failedSegment(target)).run();
        await release(); return {};
      }
      await renew();
      const saved = await sql(`UPDATE memory_review_cursor SET response=?5,entries=?6,lines=?7,target_ordinal=?8 WHERE ${owned} RETURNING token`, JSON.stringify(parsed), JSON.stringify(entries), JSON.stringify(lines), target).first();
      if (!saved) throw new Error("memory_review_lease_lost");
      console.info("memory_review", { tokens: result.tokens, changes: parsed.changes.length, proposals: parsed.proposals.length });
    } else target = row.target_ordinal;
    if (!parsed) throw new Error("memory_review_saved_response_invalid");
    const latestUser = await getUser();
    if (!latestUser || !memorySettingsFromMetadata(latestUser.user_metadata).generate) { await release(); return {}; }
    await active();
    access = await (options.access || loadMemoryAccess)(client, owner);
    if (access.limit <= 0) { await release(); return {}; }
    const evidence = (item: { messageId: string; quote: string }) => [{ type: "conversation" as const, id: conversation, messageId: item.messageId, quote: item.quote }];
    type Operation = { apply: (database: D1DatabaseLike) => Promise<unknown>; expected?: LearningMemory };
    const operations: Operation[] = [];
    for (const change of parsed.changes) {
      const original = change.op === "add" ? undefined : entries[change.entry - 1];
      operations.push({ expected: original, apply: async database => {
        if (!supportedByStudent(change, lines)) return;
        const service = serviceFor(database);
        if (change.op === "add") {
          if (change.kind === "preference") return proposeLearningMethod(database, owner, change.text, change.quote, evidence(change), stamp);
          return service.add(owner, "ai", { content: change.text, kind: change.kind, subject: change.subject, evidence: evidence(change) }, access.limit);
        }
        if (!original || original.source !== "ai") return;
        const current = (await service.list(owner)).find(e => e.id === original.id);
        if (!current || current.content !== original.content || current.updatedAt !== original.updatedAt) return;
        if (change.op === "edit" && original.kind === "preference") return proposeLearningMethod(database, owner, change.text, change.quote, evidence(change), stamp);
        return change.op === "edit" ? service.update(owner, original.id, "ai", change.text) : service.remove(owner, original.id, "ai");
      } });
    }
    for (const proposal of parsed.proposals) operations.push({ apply: async database => {
      if (supportedByStudent(proposal, lines)) await proposeLearningMethod(database, owner, proposal.text, proposal.reason, evidence(proposal), stamp);
    } });
    // Keep positions stable across rollbacks of STUDENT_PLAN_ENABLED; skipped plan operations still have a checkpoint.
    for (const exam of parsed.exams) operations.push({ apply: async database => {
      if (!studentPlanEnabled(env) || !supportedByStudent(exam, lines)) return;
      const store = createStudentPlanStore(database, { now: clock }), plan = await store.getPlan(owner, now);
      if (!plan.exams.some(e => e.title === exam.input.title && e.examDate === exam.input.examDate)) return store.addExam(owner, exam.input, "ai");
    } });
    for (const task of parsed.tasks) operations.push({ apply: async database => {
      if (!studentPlanEnabled(env) || !supportedByStudent(task, lines)) return;
      const store = createStudentPlanStore(database, { now: clock }), plan = await store.getPlan(owner, now);
      if (!plan.tasks.some(t => t.title === task.input.title && t.dueDate === task.input.dueDate)) return store.addTasks(owner, [task.input], "ai");
    } });
    const portrait = parsed.portrait;
    if (portrait) operations.push({ apply: async database => {
      if (!studentPlanEnabled(env) || !supportedByStudent(portrait, lines)) return;
      const store = createStudentPlanStore(database, { now: clock }), plan = await store.getPlan(owner, now);
      if (!plan.profile?.portraitDisabled && plan.profile?.portrait !== portrait.text) return store.saveProfile(owner, { portrait: portrait.text }, "ai", plan.profile?.revision ?? null);
    } });
    for (let index = row.applied; index < operations.length; index++) {
      if (!memoryReviewEnabled(env) || !learningMemoryEnabled(env, owner)) { await release(); return {}; }
      const currentUser = await getUser();
      if (!currentUser || !memorySettingsFromMetadata(currentUser.user_metadata).generate) { await release(); return {}; }
      await renew(); await active();
      const guard = () => sql(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS (SELECT 1 FROM memory_review_cursor WHERE ${owned} AND applied=?5)`, index);
      const checkpoint = () => sql(`UPDATE memory_review_cursor SET applied=?5 WHERE ${owned} AND applied=?6`, index + 1, index);
      const operation = operations[index]!;
      const guarded = guardedReviewDatabase(db, () => {
        const checks: D1PreparedStatementLike[] = [guard()];
        if (operation.expected) {
          const original = operation.expected;
          checks.push(db.prepare(`INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE NOT EXISTS
(SELECT 1 FROM learning_memories WHERE user_id=?1 AND id=?2 AND source='ai' AND status='active' AND content=?3 AND updated_at=?4)`)
            .bind(owner, original.id, original.content, original.updatedAt));
        }
        return checks;
      }, () => [checkpoint()]);
      await operation.apply(guarded);
      // Validation/no-op paths have no domain transaction. A write already advanced this exact checkpoint.
      await checkpoint().run();
    }
    await finish(target); return {};
    async function finish(ordinal: number) {
      const finished = await sql(`UPDATE memory_review_cursor SET last_ordinal=max(last_ordinal,?5),reviewed_at=?6,pending_until=NULL,lease_until=NULL,lease_id=NULL,response=NULL,lines=NULL,entries=NULL,token=NULL
WHERE ${owned} RETURNING token`, ordinal, clock().toISOString()).first();
      if (!finished) throw new Error("memory_review_lease_lost");
      // A long backlog is processed in bounded batches without waiting for another client save.
      await scheduleMemoryReview(env, user!, conversation, clock());
    }
  } finally {
    await sql(`UPDATE memory_review_cursor SET lease_until=NULL,lease_id=NULL WHERE ${owned}`).run();
  }
}
