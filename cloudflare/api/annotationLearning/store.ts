import type { SupabaseClient } from "@supabase/supabase-js";
import type { AnnotationLearningIdentity, AnnotationLearningMark, AnnotationLearningRow } from "../../../shared/annotationLearning.ts";
import { checked } from "../feature-http.ts";

export interface AnnotationLearningStore {
  insert(userId: string, rows: AnnotationLearningMark[], now: string): Promise<void>;
  resolve(userId: string, row: AnnotationLearningMark, now: string): Promise<void>;
  list(userId: string, offset: number): Promise<AnnotationLearningRow[]>;
  get(userId: string, identity: AnnotationLearningIdentity): Promise<AnnotationLearningRow | null>;
  grade(userId: string, identity: AnnotationLearningIdentity, expectedCount: number, patch: Partial<AnnotationLearningRow>): Promise<AnnotationLearningRow | null>;
}

/** Remove every annotation-learning row for an account before retention marks it purged. */
export async function purgeAnnotationLearningMarks(client: SupabaseClient, userId: string): Promise<void> {
  const result = await client.from("annotation_learning_marks").delete().eq("user_id", userId);
  if (result.error?.code !== "42P01" && result.error?.code !== "PGRST205") checked(result);
}

export function annotationLearningStore(client: SupabaseClient): AnnotationLearningStore {
  const table = () => client.from("annotation_learning_marks");
  const owned = (userId: string, identity: AnnotationLearningIdentity) => ({
    user_id: userId, session_id: identity.session_id, student_message_id: identity.student_message_id,
    student_revision: identity.student_revision, reply_message_id: identity.reply_message_id, mark_id: identity.mark_id,
  });
  return {
    async insert(userId, rows, now) {
      if (!rows.length) return;
      // ON CONFLICT DO NOTHING preserves terminal states, schedules and fields unknown to older clients.
      checked(await table().upsert(rows.map(row => ({ ...row, user_id: userId,
        next_review_at: row.state === "active" && row.effect === "stuck" ? new Date(Date.parse(now) + 86_400_000).toISOString() : null,
        created_at: now, updated_at: now,
      })), { onConflict: "user_id,session_id,student_message_id,student_revision,reply_message_id,mark_id", ignoreDuplicates: true }));
    },
    async resolve(userId, row, now) {
      if (row.state === "active") return;
      // Atomic compare-and-set: the first accepted terminal conclusion wins, including concurrent requests.
      checked(await table().update({ state: row.state, resolution_reply_id: row.resolution_reply_id, updated_at: now })
        .match(owned(userId, row)).eq("state", "active"));
    },
    async list(userId, offset) {
      return checked(await table().select("*").eq("user_id", userId).eq("state", "active").eq("effect", "stuck")
        .not("next_review_at", "is", null).order("next_review_at").order("session_id").order("student_message_id")
        .order("student_revision").order("reply_message_id").order("mark_id").range(offset, offset + 99)) || [];
    },
    async get(userId, identity) { return checked(await table().select("*").match(owned(userId, identity)).maybeSingle()); },
    async grade(userId, identity, expectedCount, patch) {
      return checked(await table().update(patch).match(owned(userId, identity)).eq("state", "active").eq("effect", "stuck")
        .eq("review_count", expectedCount).select("*").maybeSingle());
    },
  };
}
