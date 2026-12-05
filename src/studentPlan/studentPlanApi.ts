import type { ExamInput, ExamPatch, ProfilePatch, StudentProfile, StudyExam, StudyTask, TaskInput, TaskPatch } from "../../shared/studentPlan.ts";
import { PROFILE_FIELDS, STUDENT_PLAN_LIMITS, validateProfilePatch } from "../../shared/studentPlan.ts";
import { fetchWithAuthRetry, type FetchWithAuthRetryOptions } from "../auth/sessionRequest.ts";
import { studentPlanCopy as copy } from "../copy/studentPlan.ts";
export type StudentPlanLimits = { [K in keyof typeof STUDENT_PLAN_LIMITS]: number };
export type StudentPlan = { profile: StudentProfile | null; exams: StudyExam[]; tasks: StudyTask[]; limits: StudentPlanLimits };
export type StudentPlanRequest =
  | { action: "get" }
  | { action: "saveProfile"; patch: ProfilePatch; revision: number | null }
  | { action: "addExam"; exam: ExamInput }
  | { action: "updateExam"; id: string; patch: ExamPatch; revision: number }
  | { action: "deleteExam"; id: string }
  | { action: "addTasks"; tasks: TaskInput[] }
  | { action: "updateTask"; id: string; patch: TaskPatch; revision: number }
  | { action: "deleteTask"; id: string };
export type StudentPlanResult<P extends StudentPlanRequest> = P extends { action: "get" } ? StudentPlan
  : P extends { action: "saveProfile" } ? { profile: StudentProfile }
  : P extends { action: "addExam" | "updateExam" } ? { exam: StudyExam }
  : P extends { action: "addTasks" } ? { tasks: StudyTask[] }
  : P extends { action: "updateTask" } ? { task: StudyTask } : { ok: true };
export type StudentPlanRequestOptions = FetchWithAuthRetryOptions & { isCurrent?: () => boolean };
export function assertStudentPlanCurrent(options: StudentPlanRequestOptions): void {
  if (options.signal?.aborted || options.isCurrent?.() === false) throw new DOMException("Stale student plan request", "AbortError");
}
export async function studentPlanRequest<P extends StudentPlanRequest>(payload: P, options: StudentPlanRequestOptions): Promise<StudentPlanResult<P>> {
  const { isCurrent, ...requestOptions } = options;
  assertStudentPlanCurrent(options);
  const getSession = options.getSession;
  let response: Response;
  try {
    response = await fetchWithAuthRetry("/api/student-plan", {
      ...requestOptions,
      signal: AbortSignal.any([AbortSignal.timeout(25_000), ...(options.signal ? [options.signal] : [])]),
      getSession: getSession ? async refreshOptions => {
        assertStudentPlanCurrent(options);
        const session = await getSession(refreshOptions);
        assertStudentPlanCurrent(options);
        return session;
      } : undefined,
      onAuthFailure: () => { if (isCurrent?.() !== false) options.onAuthFailure?.(); },
      method: "POST",
      headers: { ...requestOptions.headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    assertStudentPlanCurrent(options);
    if ((error as { reason?: string })?.reason === "auth_session_expired") throw error;
    throw new Error(copy.requestFailed);
  }
  assertStudentPlanCurrent(options);
  const raw: unknown = await response.json().catch(() => { throw new Error(copy.badResponse); });
  assertStudentPlanCurrent(options);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(copy.badResponse);
  const data = raw as Record<string, unknown>;
  if (!response.ok) throw Object.assign(new Error(typeof data.error === "string" ? data.error : copy.requestFailed), {
    status: response.status, reason: data.reason, field: data.field, fields: data.fields,
  });
  const row = (value: unknown): boolean => Boolean(value && typeof value === "object" && !Array.isArray(value)
    && Number.isInteger((value as { revision?: number }).revision) && Number((value as { revision?: number }).revision) >= 1);
  const profile = (value: unknown): boolean => {
    if (!row(value)) return false;
    const data = value as Record<string, unknown>;
    const keys = [...PROFILE_FIELDS, "portraitDisabled"];
    return keys.every(key => Object.prototype.hasOwnProperty.call(data, key))
      && validateProfilePatch(Object.fromEntries(keys.map(key => [key, data[key]]))).ok
      && (data.onboardedAt === null || typeof data.onboardedAt === "string")
      && typeof data.createdAt === "string" && typeof data.updatedAt === "string";
  };
  const valid = payload.action === "get"
    ? (data.profile === null || profile(data.profile)) && Array.isArray(data.exams) && data.exams.every(row)
      && Array.isArray(data.tasks) && data.tasks.every(row) && Boolean(data.limits && typeof data.limits === "object")
      && Object.keys(STUDENT_PLAN_LIMITS).every(key => Number.isInteger((data.limits as Record<string, unknown>)[key]) && Number((data.limits as Record<string, unknown>)[key]) >= 0)
    : payload.action === "saveProfile" ? profile(data.profile)
    : payload.action === "addExam" || payload.action === "updateExam" ? row(data.exam)
    : payload.action === "addTasks" ? Array.isArray(data.tasks) && data.tasks.every(row)
    : payload.action === "updateTask" ? row(data.task) : data.ok === true;
  if (!valid) throw new Error(copy.badResponse);
  return data as StudentPlanResult<P>;
}
