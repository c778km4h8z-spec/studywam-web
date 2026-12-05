import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createStudyJobHandlers, cleanupStudyJobs } from "../cloudflare/compat/_lib/study-jobs.ts";
import { expireUnrecoverableStudyJob, STUDY_ORPHAN_GRACE_MS } from "../cloudflare/compat/_lib/study-job-recovery.ts";
import { imageReplyJob } from "../src/ai/imageReplyJob.ts";
import { isRetryableAiError } from "../src/ai/studyApi.ts";
import { phaseForStudyProgress, statusPhraseFor } from "../src/ui/statusPhrases.ts";

type Row = Record<string, any>;
const oldId = "11111111-1111-4111-8111-111111111111";
const newId = "22222222-2222-4222-8222-222222222222";
const now = Date.now();
const old = new Date(now - STUDY_ORPHAN_GRACE_MS - 1000).toISOString();
const payload = { subject: "math", mode: "solve", modelKey: "default", messages: [{ role: "user", content: "question" }] };
const done = { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "current answer" }] }) };
const orphan = (extra: Row = {}): Row => ({ id: oldId, user_id: "a", mode: "solve", status: "needs_reconcile", attempt_count: 1,
  heartbeat_at: old, started_at: old, updated_at: old, created_at: old, parsed_result: null, response: null,
  reservation_key: "keep-reservation", billing_status: "pending", error_reason: "provider_result_unpersisted", request_payload: payload, ...extra });

function database(initial: Row[]) {
  const rows = new Map(initial.map(row => [row.id, structuredClone(row)]));
  let beforeWrite: (() => void) | undefined;
  const client: any = {
    from() {
      let operation = "select", value: Row = {}, single = false;
      const filters: ((row: Row) => boolean)[] = [];
      const q: any = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q; },
        is: (k: string, v: unknown) => { filters.push(r => (r[k] ?? null) === v); return q; },
        in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return q; },
        lt: (k: string, v: string) => { filters.push(r => r[k] < v); return q; },
        not: (k: string, _op: string, v: unknown) => { filters.push(r => (r[k] ?? null) !== v); return q; },
        update: (v: Row) => { operation = "update"; value = v; return q; },
        insert: (v: Row) => { operation = "insert"; value = v; return q; },
        delete: () => { operation = "delete"; return q; },
        maybeSingle: () => { single = true; return q; },
        then(resolve: any, reject: any) {
          return Promise.resolve().then(() => {
            if (operation === "insert") {
              if (rows.has(value.id) || [...rows.values()].some(r => r.user_id === value.user_id && r.mode === value.mode
                && ["queued", "running", "needs_reconcile"].includes(r.status))) return { error: { code: "23505" } };
              rows.set(value.id, { ...value }); return { data: { ...value } };
            }
            if (operation === "update") { const hook = beforeWrite; beforeWrite = undefined; hook?.(); }
            const found = [...rows.values()].filter(row => filters.every(f => f(row)));
            if (operation === "update") found.forEach(row => Object.assign(row, value));
            if (operation === "delete") found.forEach(row => rows.delete(row.id));
            return { data: single ? found[0] ? { ...found[0] } : null : found.map(row => ({ ...row })) };
          }).then(resolve, reject);
        },
      }; return q;
    },
    rpc: async () => ({ data: [] }),
  };
  return { client, rows, race: (fn: () => void) => { beforeWrite = fn; } };
}

test("orphan expiry unlocks sending, fences the old executor and preserves billing evidence", async () => {
  const db = database([orphan()]);
  const result = await expireUnrecoverableStudyJob(db.client, orphan(), now);
  assert.equal(result.status, "failed"); assert.equal(result.attempt_count, 2);
  assert.equal(result.request_payload, null);
  assert.equal(result.reservation_key, "keep-reservation"); assert.equal(result.billing_status, "pending");
  assert.equal(result.error_reason, "provider_result_unpersisted");
  assert.equal(JSON.parse(result.response.body).usageRefunded, undefined);
});

test("fresh jobs and saved results are never discarded, and receipt/heartbeat/epoch races win", async () => {
  for (const extra of [{ status: "running" }, { heartbeat_at: new Date(now).toISOString() }, { parsed_result: { content: [] } }]) {
    const row = orphan(extra), db = database([row]);
    assert.deepEqual(await expireUnrecoverableStudyJob(db.client, row, now), row);
  }
  for (const extra of [{ parsed_result: { content: ["saved"] } }, { attempt_count: 2 }, { heartbeat_at: new Date(now).toISOString() }]) {
    const db = database([orphan()]); db.race(() => Object.assign(db.rows.get(oldId)!, extra));
    await expireUnrecoverableStudyJob(db.client, orphan(), now);
    assert.equal(db.rows.get(oldId)!.status, "needs_reconcile");
    assert.deepEqual(db.rows.get(oldId)!.request_payload, payload);
  }
});

function handlers(db: ReturnType<typeof database>, userId = "a") {
  return createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => ({ id: userId }),
    env: { URL: "https://example.invalid", BATCH_CHECK_WORKER_SECRET: "test" },
    unlimitedMode: true, now: () => now,
    fetchImpl: async () => new Response(null, { status: 202 }),
  } as any);
}
const submitEvent = (extra: Row = {}) => ({ httpMethod: "POST", body: JSON.stringify({ ...payload, jobId: newId, recoveryProtocol: 1, ...extra }) });

test("submit repairs the stale lock and inserts the new request without changing the ledger", async () => {
  const db = database([orphan()]); const result = await handlers(db).submit(submitEvent());
  assert.equal(result.statusCode, 202); assert.equal(JSON.parse(result.body).jobId, newId);
  assert.equal(db.rows.get(oldId)!.status, "failed"); assert.equal(db.rows.get(newId)!.status, "queued");
});

test("another live question is queued in the client, without creating or confusing a second job", async () => {
  const db = database([orphan({ status: "running", request_payload: { ...payload, subject: "physics" } })]);
  const result = JSON.parse((await handlers(db).submit(submitEvent())).body);
  assert.deepEqual(result, { jobId: newId, status: "waiting_for_previous", activeJobId: oldId });
  assert.equal(db.rows.size, 1);
  const legacy = await handlers(db).submit(submitEvent({ recoveryProtocol: undefined }));
  assert.equal(legacy.statusCode, 409); assert.equal(db.rows.size, 1);
  const otherUser = await handlers(db, "b").submit(submitEvent());
  assert.equal(JSON.parse(otherUser.body).jobId, newId); assert.equal(db.rows.get(oldId)!.status, "running");
});

test("cleanup retains failed orphans with unresolved billing while removing ordinary expired results", async () => {
  const db = database([orphan()]);
  await cleanupStudyJobs(db.client, now);
  await cleanupStudyJobs(db.client, now + 25 * 60 * 60_000);
  assert.equal(db.rows.get(oldId)!.status, "failed"); assert.equal(db.rows.get(oldId)!.reservation_key, "keep-reservation");
});

test("client automatically waits for another job then delivers only its own answer", async () => {
  let submits = 0, ownId = "", polls = 0;
  const phases: string[] = [];
  const result = await imageReplyJob(payload, "a", async (path, init) => {
    if (path.endsWith("submit")) {
      submits++; ownId = JSON.parse(String(init.body)).jobId;
      return submits === 1 ? { jobId: ownId, status: "waiting_for_previous", activeJobId: oldId } : { jobId: ownId };
    }
    if (path.includes(oldId)) {
      polls++; return { jobId: oldId, status: polls === 1 ? "running" : "succeeded", response: { statusCode: 200, body: "wrong question" } };
    }
    return { jobId: ownId, status: "succeeded", response: done };
  }, { storage: undefined, pause: async () => {}, onProgress: p => phases.push(p) });
  assert.equal(result.content[0].text, "current answer"); assert.equal(submits, 2);
  assert.ok(phases.includes("waiting_for_previous"));
});

test("lost browser pointer reconnects to a matching server job and preserves it on interrupted polling", async () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (k: string) => saved.get(k) || null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } };
  let time = 0;
  await assert.rejects(imageReplyJob(payload, "a", async (path) => path.endsWith("submit")
    ? { jobId: oldId, resumed: true } : { jobId: oldId, status: "running" },
  { storage, now: () => time, pause: async () => { time += 17 * 60_000; } }), { reason: "study_job_wait_timeout" });
  assert.equal(JSON.parse([...saved.values()][0]).jobId, oldId);
});

test("transient legacy conflicts retry the same request ID; all recoverable send errors expose retry", async () => {
  const ids: string[] = []; let ownId = "";
  await imageReplyJob(payload, "a", async (path, init) => {
    if (path.endsWith("submit")) {
      ownId = JSON.parse(String(init.body)).jobId; ids.push(ownId);
      if (ids.length === 1) throw Object.assign(new Error(), { reason: "study_job_already_running", status: 409 });
      return { jobId: ownId };
    }
    return { jobId: ownId, status: "succeeded", response: done };
  }, { storage: undefined, pause: async () => {} });
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
  for (const reason of ["study_job_already_running", "study_job_invalid", "study_job_not_found", "study_job_storage_unavailable", "provider_result_unpersisted"])
    assert.equal(isRetryableAiError({ reason }), true, reason);
  for (const reason of ["quota_exhausted", "model_locked", "account_banned"])
    assert.equal(isRetryableAiError({ reason }), false, reason);
  assert.equal(phaseForStudyProgress("waiting_for_previous"), "waiting_for_previous");
  assert.match(statusPhraseFor("solve", "waiting_for_previous"), /自动发送/);
});

test("real SQL: expiring an orphan releases the unique slot and rejects late receipt/claim writes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key);
      create table public.token_usage_ledger(reservation_key text primary key, status text);`);
    for (const file of ["supabase_study_reply_jobs.sql", "supabase_study_reply_jobs_receipts.sql"])
      await db.exec(await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
    const fencing = await readFile(new URL("../supabase_cf_job_001_execution_fencing.sql", import.meta.url), "utf8");
    await db.exec(fencing.split("-- Batch-check lifecycle RPCs")[0] + "\ncommit;");
    const user = "33333333-3333-4333-8333-333333333333";
    await db.query("insert into auth.users values ($1)", [user]);
    await db.exec("insert into token_usage_ledger values ('reservation','settled')");
    await db.query(`insert into study_reply_jobs(id,user_id,mode,status,attempt_count,heartbeat_at,started_at,updated_at,
      billing_operation_id,reservation_key) values ($1,$2,'solve','needs_reconcile',1,$3,$3,$3,'operation','reservation')`, [oldId, user, old]);
    const snapshot = (await db.query<{ job: Row }>("select to_jsonb(j) as job from study_reply_jobs j where id=$1", [oldId])).rows[0].job;
    const client = { from() {
      const filters: string[] = [], values: unknown[] = []; let assignments: string[] = [];
      const add = (value: unknown) => { values.push(typeof value === "object" && value !== null ? JSON.stringify(value) : value); return `$${values.length}`; };
      const q = {
        update(fields: Row) { assignments = Object.entries(fields).map(([k, v]) => `"${k}"=${add(v)}`); return q; },
        eq(k: string, v: unknown) { filters.push(`"${k}"=${add(v)}`); return q; },
        is(k: string, _v: null) { filters.push(`"${k}" is null`); return q; },
        select() { return q; },
        async maybeSingle() { return { data: (await db.query<Row>(`update study_reply_jobs set ${assignments.join(",")} where ${filters.join(" and ")} returning *`, values)).rows[0] }; },
      }; return q;
    } };
    assert.equal((await expireUnrecoverableStudyJob(client, snapshot, now)).status, "failed");
    await db.query("insert into study_reply_jobs(id,user_id,mode,billing_operation_id) values ($1,$2,'solve','new-operation')", [newId, user]);
    const late = await db.query(`select * from persist_study_reply_provider_result($1,'operation',1,'deepseek','deepseek-flash',null,null,false,null,'{"content":[]}'::jsonb)`, [oldId]);
    assert.equal(late.rows.length, 0);
    assert.equal((await db.query("select * from claim_study_reply_job($1,now())", [oldId])).rows.length, 0);
    const row = (await db.query<Row>("select * from study_reply_jobs where id=$1", [oldId])).rows[0];
    assert.equal(row.attempt_count, 2); assert.equal(row.parsed_result, null); assert.equal(row.reservation_key, "reservation");
  } finally { await db.close(); }
});
