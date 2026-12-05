import test from "node:test";
import assert from "node:assert/strict";
import { studentPlanRequest, type StudentPlanRequest } from "../src/studentPlan/studentPlanApi.ts";
import { EMPTY_PROFILE_VALUES, STUDENT_PLAN_LIMITS } from "../shared/studentPlan.ts";
import { studentPlanClientEnabled } from "../shared/runtimeFlags.ts";
const profile = { ...EMPTY_PROFILE_VALUES, revision: 1, createdAt: "2026-10-24", updatedAt: "2026-10-24" };
const row = { id: "id-1", revision: 1 };
const plan = { profile, exams: [], tasks: [], limits: STUDENT_PLAN_LIMITS };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("client flag is explicitly opt-in", () => {
  for (const value of [undefined, false, true, "false", "TRUE", 1]) assert.equal(studentPlanClientEnabled({ VITE_STUDENT_PLAN_ENABLED: value }), false);
  assert.equal(studentPlanClientEnabled({ VITE_STUDENT_PLAN_ENABLED: "true" }), true);
});
test("all eight actions serialize the S2 protocol with bearer auth", async () => {
  const cases: [StudentPlanRequest, unknown][] = [
    [{ action: "get" }, plan], [{ action: "saveProfile", patch: { gradeYear: 2 }, revision: null }, { profile }],
    [{ action: "addExam", exam: { title: "Exam", examDate: "2026-11-01", subject: null, scope: null } }, { exam: row }],
    [{ action: "updateExam", id: "id-1", patch: { status: "done" }, revision: 1 }, { exam: row }],
    [{ action: "deleteExam", id: "id-1" }, { ok: true }], [{ action: "addTasks", tasks: [] }, { tasks: [row] }],
    [{ action: "updateTask", id: "id-1", patch: { status: "done" }, revision: 1 }, { task: row }], [{ action: "deleteTask", id: "id-1" }, { ok: true }],
  ];
  for (const [payload, result] of cases) {
    const actual = await studentPlanRequest(payload, { accessToken: "token", fetchImpl: async (input, init) => {
      assert.equal(input, "/api/student-plan"); assert.equal(init?.method, "POST");
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer token");
      assert.deepEqual(JSON.parse(String(init?.body)), payload);
      return json(result);
    } });
    assert.deepEqual(actual, result);
  }
});
test("get preserves all limits and accepts no profile", async () => {
  const response = await studentPlanRequest({ action: "get" }, { fetchImpl: async () => json({ ...plan, profile: null }) });
  assert.equal(response.profile, null); assert.deepEqual(response.limits, STUDENT_PLAN_LIMITS);
});
test("saveProfile forwards an existing revision unchanged", async () => {
  await studentPlanRequest({ action: "saveProfile", patch: { onboarded: true }, revision: 12 }, { fetchImpl: async (_input, init) => {
    assert.equal(JSON.parse(String(init?.body)).revision, 12); return json({ profile });
  } });
});
test("409 preserves server error, reason and field; 403 never refreshes auth", async () => {
  for (const status of [409, 403]) {
    let refreshes = 0;
    await assert.rejects(studentPlanRequest({ action: "get" }, { getSession: async () => { refreshes++; return null; }, fetchImpl: async () => json({ error: "server explanation", reason: "stale_revision", field: "gradeYear" }, status) }), (error: Error & { status?: number; reason?: string; field?: string }) => {
      assert.equal(error.message, "server explanation"); assert.equal(error.status, status); assert.equal(error.reason, "stale_revision"); assert.equal(error.field, "gradeYear"); return true;
    });
    assert.equal(refreshes, 0);
  }
});
test("401 forces one session refresh and retries with the renewed token", async () => {
  let calls = 0;
  const result = await studentPlanRequest({ action: "get" }, { accessToken: "old", getSession: async options => { assert.equal(options?.force, true); return { access_token: "new" }; }, fetchImpl: async (_input, init) => {
    calls++; if (calls === 1) return json({}, 401);
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer new"); return json(plan);
  } });
  assert.equal(calls, 2); assert.deepEqual(result, plan);
});
test("malformed success payloads fail visibly", async () => {
  for (const data of [null, [], {}, { ...plan, limits: {} }, { ...plan, profile: {} }, { ...plan, profile: { revision: 1 } }]) await assert.rejects(studentPlanRequest({ action: "get" }, { fetchImpl: async () => json(data) }));
});
test("account switches discard a response even when fetch ignores abort", async () => {
  let current = true;
  await assert.rejects(studentPlanRequest({ action: "get" }, { isCurrent: () => current, fetchImpl: async () => { current = false; return json(plan); } }), { name: "AbortError" });
});
test("stale accounts do not fetch, refresh auth or invoke auth failure", async () => {
  await assert.rejects(studentPlanRequest({ action: "get" }, { isCurrent: () => false, fetchImpl: async () => assert.fail("no fetch") }), { name: "AbortError" });
  let current = true, failures = 0;
  await assert.rejects(studentPlanRequest({ action: "get" }, { isCurrent: () => current, accessToken: "old", getSession: async () => { current = false; return null; }, onAuthFailure: () => { failures++; }, fetchImpl: async () => json({}, 401) }), { name: "AbortError" });
  assert.equal(failures, 0);
});
