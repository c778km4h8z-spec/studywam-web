import test from "node:test";
import assert from "node:assert/strict";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAnnotationLearningHandler } from "../cloudflare/api/annotationLearning/handler.ts";
import { annotationIdentityKey, type AnnotationLearningRow } from "../shared/annotationLearning.ts";
import { API_ROUTES } from "../cloudflare/api/routes.ts";

const now = "2026-11-01T00:00:00.000Z";
const block = (raw: unknown, body = "") => `\`\`\`study-marks\n${JSON.stringify(raw)}\n\`\`\`\n${body}`;
const messages = [
  { role: "user", id: "msg-1-user", displayText: "alpha beta" },
  { role: "assistant", id: "msg-2-reply", displayText: block({ marks: [{ id: 1, kind: "cross", verdict: "wrong", quote: "alpha" }, { id: 2, kind: "cross", verdict: "wrong", quote: "beta" }] }, "[[mark:1]] Try alpha\n\n[[mark:2]] Try beta") },
];
const upsert = { action: "upsert", sessionId: "session-1", subject: "math", messages };
const identity = { session_id: "session-1", student_message_id: "msg-1-user", student_revision: "msg-1-user", reply_message_id: "msg-2-reply", mark_id: 1 };
const grade = { action: "grade", identity, quality: 5, expectedReviewCount: 0, reviewId: "attempt-1" };

type Row = Record<string, any>;
/** Executes the production store's filters/CAS, rather than replacing its write logic. */
class Query {
  filters: Array<(row: Row) => boolean> = [];
  patch?: Row; incoming?: Row[]; single = false; start = 0; end = Infinity;
  readonly client: Client; readonly name: string;
  constructor(client: Client, name: string) { this.client = client; this.name = name; }
  select(_columns?: string) { return this; }
  eq(key: string, value: unknown) { this.filters.push(row => row[key] === value); return this; }
  match(value: Row) { Object.entries(value).forEach(([key, v]) => this.eq(key, v)); return this; }
  not(key: string, _operator: string, value: unknown) { this.filters.push(row => row[key] !== value); return this; }
  order(_key: string) { return this; }
  limit(count: number) { this.end = count - 1; return this; }
  range(start: number, end: number) { this.start = start; this.end = end; return this; }
  abortSignal(_signal: AbortSignal) { return this; }
  upsert(rows: Row[], options: { ignoreDuplicates?: boolean; onConflict?: string }) {
    assert.equal(options.ignoreDuplicates, true);
    assert.equal(options.onConflict, "user_id,session_id,student_message_id,student_revision,reply_message_id,mark_id");
    this.incoming = rows; return this;
  }
  update(patch: Row) { this.patch = patch; return this; }
  maybeSingle() { this.single = true; return this; }
  async then(resolve: (value: { data: any; error: null }) => unknown, reject?: (reason: unknown) => unknown) {
    try {
      const table = this.client.tables[this.name] ||= [];
      if (this.incoming) for (const row of this.incoming) {
        if (!table.some(r => r.user_id === row.user_id && annotationIdentityKey(r as AnnotationLearningRow) === annotationIdentityKey(row as AnnotationLearningRow))) {
          table.push({ review_count: 0, interval: 0, easiness: 2.5, repetition: 0, last_review_at: null, last_review_id: null, ...structuredClone(row) });
        }
      }
      let rows = table.filter(row => this.filters.every(f => f(row)));
      if (this.patch) rows.forEach(row => Object.assign(row, structuredClone(this.patch)));
      rows = rows.slice(this.start, this.end + 1);
      return resolve({ data: structuredClone(this.single ? rows[0] || null : rows), error: null });
    } catch (error) { if (reject) return reject(error); throw error; }
  }
}
class Client {
  calls: string[] = [];
  user: string | null = "alice";
  tables: Record<string, Row[]> = { account_restrictions: [], usage_entitlements: [{ user_id: "alice", plan_key: "plus", period_ends_at: "2027-01-01T00:00:00Z" }], payment_orders: [] };
  auth = { getUser: async () => ({ data: { user: this.user ? { id: this.user } : null }, error: null }) };
  from(name: string) { this.calls.push(name); return new Query(this, name); }
  asSupabase() { return this as unknown as SupabaseClient; }
}
function setup(client = new Client(), productMode: "subscriptions" | "all_free" = "all_free") {
  const handler = createAnnotationLearningHandler({ getClient: () => client.asSupabase(), getProductMode: async () => productMode, now: () => new Date(now) });
  const call = async (body: unknown, enabled = "1") => {
    const response = await handler(new Request("https://studywam.test/api/annotation-learning", {
      method: "POST", body: JSON.stringify(body), headers: { Authorization: "Bearer opaque" },
    }), { STUDY_ANNOTATION_MARKS_ENABLED: enabled } as CloudflareEnv);
    return { status: response.status, data: await response.json() as any };
  };
  return { client, call, rows: () => client.tables.annotation_learning_marks || [] };
}

test("disabled exits before authentication/client/store for all actions and registered route stays inert", async () => {
  const handler = createAnnotationLearningHandler({ getClient: () => { throw new Error("must not construct client"); } });
  for (const flag of [undefined, "", "0", "true"]) {
    const result = await handler(new Request("https://studywam.test/api/annotation-learning", { method: "POST", body: "not json" }), { STUDY_ANNOTATION_MARKS_ENABLED: flag } as CloudflareEnv);
    assert.deepEqual(await result.json(), { ok: true, disabled: true });
  }
  const route = API_ROUTES.find(r => r.name === "annotation-learning")!;
  assert.deepEqual(route.methods, ["POST"]);
});

test("strict action/message/identity/rating validation happens before accessing tables", async () => {
  const { client, call } = setup();
  for (const body of [null, [], {}, { action: "unknown" }, { ...upsert, user_id: "bob" }, { ...upsert, sessionId: "a".repeat(201) },
    { ...upsert, subject: "" }, { ...upsert, messages: [{ ...messages[0], images: ["private"] }] },
    { ...upsert, messages: [{ ...messages[0], generationStatus: "completed" }] }, { ...upsert, messages: [{ ...messages[0], role: "system" }] },
    { action: "list", offset: -1 }, { action: "list", offset: "0" },
    { ...grade, quality: 6 }, { ...grade, quality: 2.5 }, { ...grade, expectedReviewCount: -1 }, { ...grade, reviewId: "" },
    { ...grade, identity: { ...identity, mark_id: 5 } }, { ...grade, identity: { ...identity, user_id: "bob" } }]) {
    assert.equal((await call(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(client.calls, []);
});

test("real account activation and cloud backup entitlements deny anonymous/banned accounts and follow the existing cloudBackup entitlement policy", async () => {
  const unauth = setup(); unauth.client.user = null;
  assert.equal((await unauth.call({ action: "list" })).status, 401);
  const banned = setup(); banned.client.tables.account_restrictions.push({ user_id: "alice", banned: true, reason: "policy" });
  assert.equal((await banned.call({ action: "list" })).status, 403);
  assert.ok(!banned.client.calls.includes("annotation_learning_marks"));
  const free = setup(new Client(), "subscriptions"); free.client.tables.usage_entitlements[0].plan_key = "free";
  // The current billing table explicitly grants cloudBackup to Free; do not invent a separate paid gate.
  assert.equal((await free.call(upsert)).status, 200);
  assert.equal((await free.call({ action: "list" })).status, 200);
  const paid = setup(new Client(), "subscriptions");
  assert.equal((await paid.call(upsert)).status, 200);
  const expired = setup(new Client(), "subscriptions"); expired.client.tables.usage_entitlements[0].period_ends_at = "2026-01-01T00:00:00Z";
  assert.equal((await expired.call(upsert)).status, 200);
  assert.equal((await expired.call({ action: "list" })).status, 200);
  assert.equal((await setup().call(upsert)).status, 200);
});

test("upsert is idempotent, keeps unknown fields/schedule, lists only owned active pending rows and never modifies legacy tables", async () => {
  const { call, client, rows } = setup();
  assert.equal((await call(upsert)).status, 200);
  assert.equal(rows().length, 2);
  Object.assign(rows()[0], { future_field: { version: 2 }, review_count: 8, interval: 30, next_review_at: "2026-12-01T00:00:00Z" });
  const before = structuredClone(rows());
  await Promise.all([call(upsert), call(upsert)]);
  assert.deepEqual(rows(), before);
  const result = await call({ action: "list" });
  assert.equal(result.data.rows.length, 2);
  client.user = "bob";
  assert.equal((await call({ action: "list" })).data.rows.length, 0);
  assert.equal((await call(grade)).status, 404);
  await call(upsert);
  assert.equal(rows().length, 4);
  assert.ok(rows().every(r => r.user_id === "alice" || r.user_id === "bob"));
  assert.ok(client.calls.every(name => ["account_restrictions", "annotation_learning_marks"].includes(name)));
});

const resolved = (kind: "fix" | "dispute", result: "fixed" | "retracted") => ({ ...upsert, messages: [...messages,
  { role: "user", id: "msg-3-action", displayText: `[[${kind}:1]] corrected` },
  { role: "assistant", id: "msg-4-result", displayText: block({ resolve: [{ of: 1, result }] }, "Reviewed") },
] });
test("fixed and retracted are terminal across stale/competing uploads and keep previously graded history", async () => {
  const { call, rows } = setup();
  await call(upsert);
  await call(grade);
  const schedule = { next_review_at: rows()[0].next_review_at, review_count: rows()[0].review_count, interval: rows()[0].interval, last_review_id: rows()[0].last_review_id };
  await call(resolved("fix", "fixed"));
  await Promise.all([call(upsert), call(resolved("dispute", "retracted"))]);
  assert.equal(rows()[0].state, "fixed");
  assert.equal(rows()[0].resolution_reply_id, "msg-4-result");
  assert.deepEqual({ next_review_at: rows()[0].next_review_at, review_count: rows()[0].review_count, interval: rows()[0].interval, last_review_id: rows()[0].last_review_id }, schedule);
  assert.equal((await call({ action: "list" })).data.rows.length, 1);
  assert.equal((await call({ ...grade, expectedReviewCount: 1, reviewId: "attempt-2" })).status, 404);
  const retracted = setup(); await retracted.call(resolved("dispute", "retracted")); await retracted.call(upsert);
  assert.equal(retracted.rows()[0].state, "retracted");
});

test("review scoring reuses SM-2, retries once, rejects stale concurrent grades and never scores unrelated sources", async () => {
  const { call, rows } = setup(); await call(upsert);
  const result = await call(grade);
  assert.equal(result.status, 200);
  assert.equal(result.data.row.review_count, 1);
  assert.equal(result.data.row.interval, 1);
  assert.equal(result.data.row.repetition, 1);
  assert.equal(result.data.row.easiness, 2.6);
  assert.equal((await call(grade)).data.row.review_count, 1);
  const competing = await Promise.all([call({ ...grade, reviewId: "second-a", expectedReviewCount: 1 }), call({ ...grade, reviewId: "second-b", expectedReviewCount: 1 })]);
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
  assert.equal(rows()[0].review_count, 2);
  assert.equal(rows()[0].interval, 6);
  assert.equal((await call({ ...grade, reviewId: "third", quality: 0, expectedReviewCount: 2 })).data.row.repetition, 0);
  assert.equal(rows()[0].interval, 1);
  assert.equal((await call({ ...grade, identity: { ...identity, reply_message_id: "msg-unknown" } })).status, 404);
});

test("upsert preserves a conclusion when the same reply also marks the learner's correction", async () => {
  for (const [kind, result] of [["fix", "fixed"], ["dispute", "retracted"]] as const) {
    const f = setup();
    await f.call(upsert);
    const combined = { ...upsert, messages: [...messages,
      { role: "user", id: "msg-3-action", displayText: `[[${kind}:1]] corrected alpha` },
      { role: "assistant", id: "msg-4-result", displayText: block({ resolve: [{ of: 1, result }],
        marks: [{ id: 1, kind: "tick", verdict: "right", quote: "corrected alpha" }],
      }, "[[mark:1]] This is right") },
    ] };
    assert.equal((await f.call(combined)).status, 200);
    assert.equal(f.rows().find(row => row.student_message_id === "msg-1-user" && row.mark_id === 1)?.state, result);
    assert.equal(f.rows().find(row => row.student_message_id === "msg-1-user" && row.mark_id === 2)?.state, "active");
    assert.equal(f.rows().length, 2);
  }
});
