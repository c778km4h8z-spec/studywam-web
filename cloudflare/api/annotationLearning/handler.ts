import type { SupabaseClient, User } from "@supabase/supabase-js";
import { annotationIdentity, boundedIdentity } from "../../../shared/annotationLearning.ts";
import { projectAnnotationLearning } from "../../../shared/annotationLearningProjection.ts";
import { sm2Update } from "../../../shared/sm2.ts";
import { annotationLearningServerCopy as copy } from "../../../shared/copy/annotationLearning.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { featureErrorResponse, reject, reply } from "../feature-http.ts";
import { boundedBytes } from "../handlers/conversations.ts";
import { requireCloudBackupAccess } from "../handlers/cloud-backup.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import type { CloudflareEnv } from "../types.ts";
import { annotationLearningStore, type AnnotationLearningStore } from "./store.ts";

const object = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
function invalid(): never { return reject(400, "invalid_annotation_learning", copy.invalid); }
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
function validateMessages(value: unknown): asserts value is Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 2000) invalid();
  for (const m of value) {
    if (!object(m) || !keys(m, ["id", "role", "displayText", "revision", "evaluation", "generationStatus", "speaker", "authored"])
      || !["user", "assistant"].includes(String(m.role)) || (m.id !== undefined && !boundedIdentity(m.id))
      || typeof m.displayText !== "string" || m.displayText.length > 100_000
      || (m.revision !== undefined && !boundedIdentity(m.revision))
      || (m.generationStatus !== undefined && m.generationStatus !== "incomplete")
      || (m.speaker !== undefined && !boundedIdentity(m.speaker))
      || (m.authored !== undefined && typeof m.authored !== "boolean")
      || (m.evaluation !== undefined && m.evaluation !== null && !object(m.evaluation))) invalid();
  }
}
export function createAnnotationLearningHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<User>;
  getStore?: (client: SupabaseClient) => AnnotationLearningStore;
  getProductMode?: typeof readProductMode;
  now?: () => Date;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    // This must precede even client construction / authentication, so an unmigrated deployment is inert.
    if (env.STUDY_ANNOTATION_MARKS_ENABLED !== "1") return reply(200, { ok: true, disabled: true });
    try {
      if (request.method !== "POST") reject(405, "method_not_allowed", copy.invalid);
      let body: unknown;
      try { body = JSON.parse(new TextDecoder().decode(await boundedBytes(request, 1_000_000))); }
      catch (error) { if ((error as { statusCode?: number }).statusCode) throw error; invalid(); }
      if (!object(body)) invalid();
      const action = body.action;
      if (action === "upsert") {
        if (!keys(body, ["action", "sessionId", "subject", "messages"]) || !boundedIdentity(body.sessionId)
          || typeof body.subject !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(body.subject)) invalid();
        validateMessages(body.messages);
      } else if (action === "list") {
        if (!keys(body, ["action", "offset"]) || (body.offset !== undefined && (!Number.isSafeInteger(body.offset) || Number(body.offset) < 0 || Number(body.offset) > 2_147_483_500))) invalid();
      } else if (action === "grade") {
        if (!keys(body, ["action", "identity", "quality", "expectedReviewCount", "reviewId"])
          || !annotationIdentity(body.identity) || !keys(body.identity as unknown as Record<string, unknown>, ["session_id", "student_message_id", "student_revision", "reply_message_id", "mark_id"])
          || !Number.isInteger(body.quality) || Number(body.quality) < 0 || Number(body.quality) > 5
          || !Number.isSafeInteger(body.expectedReviewCount) || Number(body.expectedReviewCount) < 0 || !boundedIdentity(body.reviewId)) invalid();
      } else invalid();
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const now = options.now || (() => new Date());
      const productMode = await (options.getProductMode || readProductMode)(client);
      await requireCloudBackupAccess(client, user.id, now, action === "list" ? "pull" : "push", productMode);
      const store = (options.getStore || annotationLearningStore)(client);
      if (action === "list") {
        const offset = Number(body.offset || 0);
        const rows = await store.list(user.id, offset);
        return reply(200, { ok: true, rows, nextOffset: rows.length === 100 ? offset + 100 : null });
      }
      if (action === "upsert") {
        const { rows } = projectAnnotationLearning(body.messages, body.sessionId as string, body.subject as string);
        const timestamp = now().toISOString();
        await store.insert(user.id, rows, timestamp);
        for (const row of rows) if (row.state !== "active") await store.resolve(user.id, row, timestamp);
        return reply(200, { ok: true });
      }
      if (!annotationIdentity(body.identity)) invalid();
      const current = await store.get(user.id, body.identity);
      if (!current || current.state !== "active" || current.effect !== "stuck") reject(404, "annotation_learning_missing", copy.missing);
      // A retried network request must not count twice. Older retries also fail the count CAS.
      if (current.last_review_id === body.reviewId) return reply(200, { ok: true, row: current });
      if (current.review_count !== body.expectedReviewCount) reject(409, "annotation_learning_conflict", copy.conflict);
      const timestamp = now().toISOString();
      const schedule = sm2Update(current, Number(body.quality));
      const row = await store.grade(user.id, body.identity, current.review_count, {
        ...schedule, review_count: current.review_count + 1, last_review_at: timestamp,
        last_review_id: body.reviewId as string, next_review_at: new Date(Date.parse(timestamp) + schedule.interval * 86_400_000).toISOString(), updated_at: timestamp,
      });
      if (!row) reject(409, "annotation_learning_conflict", copy.conflict);
      return reply(200, { ok: true, row });
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleAnnotationLearningRequest = createAnnotationLearningHandler();
