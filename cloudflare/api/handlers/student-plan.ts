import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { featureErrorResponse, reject, reply } from "../feature-http.ts";
import {
  RequestBodyTooLargeError, SMALL_REQUEST_MAX_BYTES, readBoundedRequestBody, requestBodyTooLargeResponse,
} from "../requestBody.ts";
import {
  StudentPlanStoreError, createStudentPlanStore, studentPlanEnabled,
  type PlanFailure, type StudentPlanStore,
} from "../studentPlan/store.ts";
import { STUDENT_PLAN_LIMITS } from "../../../shared/studentPlan.ts";
import { studentPlanServerCopy as copy } from "../../../shared/copy/studentPlan.ts";

/**
 * POST /api/student-plan (docs/STUDENT_ECOSYSTEM_PLAN.md S2): the student's profile, exams and study tasks, one route
 * with an `action` in the body. Every action runs as the signed-in student (actor "user"); the AI reaches the same
 * store from the teacher's tools (S4), not from here. With STUDENT_PLAN_ENABLED unset or no STUDY_DB it answers 404,
 * the same as if the route did not exist.
 */

type Kind = "profile" | "exam" | "task";

const rejection = (failure: PlanFailure, kind: Kind): [number, string] => {
  switch (failure.reason) {
    case "empty": return [400, copy.empty];
    case "too_long": return [400, copy.tooLong];
    case "sensitive": return [400, copy.sensitive];
    case "invalid_subject": return [400, copy.invalidSubject];
    case "out_of_range": return [400, copy.outOfRange];
    case "invalid_date": return [400, copy.invalidDate];
    case "invalid_time": return [400, copy.invalidTime];
    case "invalid_repeat": return [400, copy.invalidRepeat];
    case "invalid_count": return [400, copy.invalidCount(STUDENT_PLAN_LIMITS.tasksPerAdd)];
    case "portrait_disabled": return [400, copy.portraitDisabled];
    case "stale_revision": return [409, copy.staleRevision];
    case "limit_reached": return [409, kind === "exam" ? copy.examLimit(STUDENT_PLAN_LIMITS.openExams) : copy.taskLimit(STUDENT_PLAN_LIMITS.openTasks)];
    case "edited_by_user": return [409, copy.editedByUser];
    case "forbidden": return [403, copy.forbidden];
    case "not_found": return [404, copy.recordNotFound];
    case "exam_not_found": return [404, copy.examMissing];
    default: return [400, copy.invalid]; // invalid, unknown_field
  }
};

function answer(result: { ok: true } | PlanFailure, kind: Kind, success: Record<string, unknown>): Response {
  if (result.ok) return reply(200, { ok: true, ...success });
  const [status, error] = rejection(result, kind);
  return reply(status, { error, reason: result.reason, ...(result.field ? { field: result.field } : {}), ...(result.fields ? { fields: result.fields } : {}) });
}

/** A string id of the shape the store generates; anything else cannot name a row. */
function rowId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 64) reject(400, "invalid_id", copy.invalid);
  return value;
}

/** Writes to an existing exam or task must name the revision the client last saw. */
function requiredRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) reject(400, "invalid_revision", copy.invalid);
  return value;
}

/** saveProfile: null or absent means "I have no profile yet"; otherwise the revision the client last saw. */
function optionalRevision(value: unknown): number | null {
  return value === undefined || value === null ? null : requiredRevision(value);
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await readBoundedRequestBody(request, SMALL_REQUEST_MAX_BYTES);
  try {
    const parsed = JSON.parse(raw || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* falls through */ }
  return reject(400, "invalid_request", copy.invalid);
}

export function createStudentPlanHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<Pick<User, "id">>;
  store?: (env: CloudflareEnv) => StudentPlanStore;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    // Closed means closed: no authentication, no body read, nothing that tells this route from a missing one.
    if (!studentPlanEnabled(env)) return reply(404, { error: copy.notFound, reason: "not_found" });
    try {
      if (request.method !== "POST") reject(405, "method_not_allowed", copy.unknownAction);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      const body = await readBody(request);
      const store = (options.store || ((e) => createStudentPlanStore(e.STUDY_DB!)))(env);
      const actor = "user" as const;

      switch (body.action) {
        case "get": {
          const plan = await store.getPlan(user.id);
          return reply(200, { ok: true, ...plan, limits: STUDENT_PLAN_LIMITS });
        }
        case "saveProfile": {
          const result = await store.saveProfile(user.id, body.patch, actor, optionalRevision(body.revision));
          return answer(result, "profile", result.ok ? { profile: result.profile } : {});
        }
        case "addExam": {
          const result = await store.addExam(user.id, body.exam, actor);
          return answer(result, "exam", result.ok ? { exam: result.exam } : {});
        }
        case "updateExam": {
          const result = await store.updateExam(user.id, rowId(body.id), body.patch, actor, requiredRevision(body.revision));
          return answer(result, "exam", result.ok ? { exam: result.exam } : {});
        }
        case "deleteExam":
          return answer(await store.deleteExam(user.id, rowId(body.id)), "exam", {});
        case "addTasks": {
          const result = await store.addTasks(user.id, body.tasks, actor);
          return answer(result, "task", result.ok ? { tasks: result.tasks } : {});
        }
        case "updateTask": {
          const result = await store.updateTask(user.id, rowId(body.id), body.patch, actor, requiredRevision(body.revision));
          return answer(result, "task", result.ok ? { task: result.task } : {});
        }
        case "deleteTask":
          return answer(await store.deleteTask(user.id, rowId(body.id)), "task", {});
        default:
          return reject(400, "unknown_action", copy.unknownAction);
      }
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse(request);
      if (error instanceof StudentPlanStoreError) return reply(503, { error: copy.unavailable, reason: "student_plan_unavailable" });
      return featureErrorResponse(error);
    }
  };
}

export const handleStudentPlanRequest = createStudentPlanHandler();
