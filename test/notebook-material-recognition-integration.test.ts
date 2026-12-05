import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareQueueMessage, CloudflareR2BucketBinding } from "../cloudflare/api/types.ts";

const PAGE = "22222222-2222-4222-8222-222222222222";
const SECOND_PAGE = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const JOB = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-10-13T10:00:00.000Z");
type Row = Record<string, any>;

// In preparation this test applies the candidate patch only in memory. Once
// integrated, it reads the real sources and does not require the patch file.
const testRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = dirname(realpathSync(resolve(testRoot, "package.json")));
const patchPath = resolve(testRoot, "patches/recognition-routing.patch");
function candidateSource(relative: string, marker: string): string {
  const source = readFileSync(resolve(projectRoot, relative), "utf8");
  if (source.includes(marker)) return source;
  assert.ok(existsSync(patchPath), `Missing integration source or candidate patch for ${relative}`);
  const lines = readFileSync(patchPath, "utf8").split("\n");
  const start = lines.indexOf(`+++ b/${relative}`);
  assert.ok(start >= 0, `Candidate patch does not contain ${relative}`);
  const original = source.split("\n");
  const output: string[] = [];
  let cursor = 0, line = start + 1;
  while (line < lines.length && !lines[line]!.startsWith("--- ")) {
    const match = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(lines[line]!);
    assert.ok(match, `Expected a unified diff hunk for ${relative}`);
    const hunkStart = Number(match[1]) - 1;
    output.push(...original.slice(cursor, hunkStart));
    cursor = hunkStart;
    line++;
    while (line < lines.length && !lines[line]!.startsWith("@@ ") && !lines[line]!.startsWith("--- ")) {
      const value = lines[line++]!;
      if (!value && line === lines.length) break;
      if (value.startsWith("+")) output.push(value.slice(1));
      else if (value.startsWith(" ") || value.startsWith("-")) {
        assert.equal(original[cursor++], value.slice(1), `Patch context changed in ${relative}`);
        if (value.startsWith(" ")) output.push(value.slice(1));
      } else assert.fail(`Unexpected unified diff line in ${relative}`);
    }
  }
  output.push(...original.slice(cursor));
  return output.join("\n");
}

async function candidateModule(relative: string, marker: string): Promise<any> {
  const sourcePath = resolve(projectRoot, relative);
  const stripped = stripTypeScriptTypes(candidateSource(relative, marker), { mode: "strip" });
  const runnable = stripped.replace(/from\s+["']([^"']+)["']/g, (full, specifier: string) => {
    if (!specifier.startsWith(".")) return full;
    let target = resolve(dirname(sourcePath), specifier);
    // Recognition implementation is staged separately until the seventh batch.
    if (!existsSync(target)) target = resolve(dirname(resolve(testRoot, relative)), specifier);
    assert.ok(existsSync(target), `Missing runtime import ${specifier} in ${relative}`);
    return `from ${JSON.stringify(pathToFileURL(target).href)}`;
  });
  return import(`data:text/javascript;base64,${Buffer.from(runnable).toString("base64")}`);
}

const consumer = await candidateModule("cloudflare/api/jobs/consumer.ts", 'import { runMaterialRecognitionPage }');
const scheduled = await candidateModule("cloudflare/api/jobs/scheduled.ts", 'import { recoverMaterialRecognition }');
const routes = await candidateModule("cloudflare/api/routes.ts", 'import { handleNotebookMaterialRecognitionRequest }');

function queueMessage(body: unknown) {
  const state = { acknowledgements: 0, retries: [] as Array<{ delaySeconds?: number } | undefined> };
  const message: CloudflareQueueMessage = { body, ack() { state.acknowledgements++; }, retry(options) { state.retries.push(options); } };
  return { state, message };
}

function environment(): CloudflareEnv {
  return {
    ASSETS: { fetch: async () => new Response("unused") },
    SUPABASE_URL: "https://database.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "local-mock-secret",
    NOTEBOOK_STUDY_ENABLED: "false",
  };
}

function bucket(events: string[]): CloudflareR2BucketBinding {
  const forbidden = async (): Promise<never> => { events.push("storage-operation"); throw new Error("No recognition storage operations expected"); };
  return { get: forbidden, head: forbidden, put: forbidden, delete: forbidden, list: forbidden };
}

type FetchCall = { path: string; method: string; body: Row | null };
async function mockRest<T>(respond: (call: FetchCall) => unknown, action: (calls: FetchCall[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    assert.equal(url.origin, "https://database.invalid", "Real model, search and external service calls are forbidden");
    assert.ok(url.pathname.startsWith("/rest/v1/"));
    const rawBody = init?.body || (input instanceof Request ? await input.text() : null);
    const call = { path: url.pathname, method: init?.method || "GET", body: typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : null };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try { return await action(calls); }
  finally { globalThis.fetch = original; }
}

class MaintenanceClient {
  events: string[] = [];
  due: Row[] = [];
  failure = "";
  declined = new Set<string>();
  leaseFailures = new Set<string>();
  from(table: string): any {
    this.events.push(`query:${table}`);
    let query: any;
    query = new Proxy({}, { get: (_target, key) => {
      if (key === "then") return (fulfilled: (value: Row) => unknown, rejected?: (error: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(fulfilled, rejected);
      if (key === "maybeSingle" || key === "single") return async () => ({ data: null, error: null });
      return () => query;
    } });
    return query;
  }
  async rpc(name: string, args: Row = {}) {
    this.events.push(`rpc:${name}`);
    if (name === this.failure || name === "lease_notebook_material_recognition_dispatch" && this.leaseFailures.has(args.p_page_id)) return { data: null, error: { message: "mock_rpc_unavailable" } };
    if (name === "notebook_material_recognition_recovery_due") {
      assert.equal(args.p_before, NOW.toISOString()); assert.equal(args.p_limit, 30);
      return { data: this.due, error: null };
    }
    if (name === "lease_notebook_material_recognition_dispatch") {
      assert.ok(typeof args.p_before === "string");
      return { data: this.declined.has(args.p_page_id) ? null : this.due.find(row => row.id === args.p_page_id), error: null };
    }
    return { data: [], error: null };
  }
  native(): SupabaseClient { return this as unknown as SupabaseClient; }
}

test("Recognition registry adds exactly one migrated route with only POST and PUT", async () => {
  // The combined registry also retains the background task's owner cancel route.
  assert.equal(routes.API_ROUTES.length, 35);
  assert.equal(routes.API_ROUTES.filter((route: Row) => route.migration === "migrated").length, 35);
  assert.equal(new Set(routes.API_ROUTES.map((route: Row) => route.name)).size, 35);
  assert.deepEqual(routes.API_ROUTES.find((candidate: Row) => candidate.name === "study-reply-cancel")?.methods, ["POST"]);
  const route = routes.API_ROUTES.find((candidate: Row) => candidate.name === "notebook-material-recognition");
  assert.deepEqual(route.methods, ["POST", "PUT"]);
  assert.equal(routes.matchApiRoute("/api/notebook-material-recognition").route, route);
  assert.equal(routes.matchApiRoute("/.netlify/functions/notebook-material-recognition").route, route);
  // The actual handler fails closed before client configuration when off.
  const response = await route.handler(new Request("https://example.test/api/notebook-material-recognition", { method: "POST", body: JSON.stringify({ action: "estimate" }) }), { ASSETS: environment().ASSETS });
  assert.equal(response.status, 403);
});

test("The new family type requires a page UUID field without replacement IDs", () => {
  const source = candidateSource("cloudflare/api/types.ts", '| { family: "notebook_material_recognition"; jobId: string }');
  assert.match(source, /\| \{ family: "notebook_material_recognition"; jobId: string \}/);
});

test("The real default consumer routes recognition directly to the engine claim RPC", async () => {
  const env = environment(); const storage: string[] = []; env.R2_NOTEBOOK_MATERIALS = bucket(storage);
  const { message, state } = queueMessage({ family: "notebook_material_recognition", jobId: PAGE });
  await mockRest(call => {
    assert.equal(call.path, "/rest/v1/rpc/claim_notebook_material_recognition_page");
    assert.equal(call.method, "POST"); assert.deepEqual(call.body, { p_page_id: PAGE });
    return null;
  }, async calls => {
    await consumer.consumeAsyncJobMessage(message, env);
    assert.equal(calls.length, 1);
  });
  assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []); assert.deepEqual(storage, []);
});

test("The real recognition runner with no materials binding makes zero database or provider calls", async () => {
  const { message, state } = queueMessage({ family: "notebook_material_recognition", jobId: PAGE });
  await mockRest(() => assert.fail("No RPC allowed without a materials binding"), async calls => {
    await consumer.consumeAsyncJobMessage(message, environment()); assert.deepEqual(calls, []);
  });
  assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []);
});

test("A queued page with the flag off never reserves, authorizes or calls the provider", async () => {
  const env = environment(); const storage: string[] = []; env.R2_NOTEBOOK_MATERIALS = bucket(storage);
  const page = { id: PAGE, user_id: USER, job_id: JOB, approved_at: NOW.toISOString(), attempt_count: 1, status: "running", provider_started_at: null, provider_completed_at: null, token_reservation: null };
  const { message, state } = queueMessage({ family: "notebook_material_recognition", jobId: PAGE });
  await mockRest(call => {
    if (call.path.endsWith("/claim_notebook_material_recognition_page")) return page;
    if (call.path.endsWith("/notebook_material_recognition_jobs")) return { id: JOB, user_id: USER, user_approved_at: NOW.toISOString() };
    if (call.path.endsWith("/notebook_material_recognition_pages")) return page;
    if (call.path.endsWith("/defer_notebook_material_recognition_page")) {
      assert.deepEqual(call.body, { p_page_id: PAGE, p_execution_attempt: 1, p_failure_kind: "notebook_study_locked" });
      return { ...page, status: "failed" };
    }
    assert.fail(`No reservation/provider RPC allowed with flag off: ${call.path}`);
  }, async calls => {
    await consumer.consumeAsyncJobMessage(message, env);
    assert.deepEqual(calls.map(call => call.path), ["/rest/v1/rpc/claim_notebook_material_recognition_page", "/rest/v1/notebook_material_recognition_jobs", "/rest/v1/notebook_material_recognition_pages", "/rest/v1/rpc/defer_notebook_material_recognition_page"]);
  });
  assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []); assert.deepEqual(storage, []);
});

const malformed = [
  null, { family: "notebook_material_recognition" }, { family: "notebook_material_recognition", jobId: "not-a-uuid" },
  { family: "notebook_material_recognition", jobId: { id: PAGE } }, { family: "notebook_material_recognition", jobId: "https://example.test/page" },
  { family: "notebook_material_recognition", replacementId: PAGE }, { family: "notebook_material_recognition", jobId: PAGE, replacementId: PAGE },
  { family: "notebook_material_recognition", jobId: PAGE, prompt: "do not carry model prompts" },
  { family: "notebook_material_recognition", jobId: "22222222-2222-0222-8222-222222222222" }, { family: "unknown_family", jobId: PAGE },
];
for (const [index, body] of malformed.entries()) test(`Malformed queue payload ${index + 1} is acknowledged without a card or recognition run`, async () => {
  const { message, state } = queueMessage(body); let runs = 0;
  await consumer.consumeAsyncJobMessage(message, environment(), { run: async () => { runs++; return { statusCode: 200, body: "{}" }; } });
  assert.equal(runs, 0); assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []);
});

const legacyMessages = [
  { family: "study_reply", jobId: PAGE }, { family: "batch_check", jobId: PAGE },
  { family: "practice_generation", jobId: PAGE }, { family: "practice_generation", replacementId: PAGE },
  { family: "card_generation", jobId: PAGE }, { family: "card_generation", replacementId: PAGE },
];
for (const body of legacyMessages) test(`Existing ${body.family} ${"replacementId" in body ? "replacement" : "job"} dispatch remains unchanged`, async () => {
  const env = environment(); const { message, state } = queueMessage(body); let runs = 0;
  await consumer.consumeAsyncJobMessage(message, env, { run: async (actual: unknown, actualEnv: unknown) => {
    runs++; assert.equal(actual, body); assert.equal(actualEnv, env); return { statusCode: 200, body: "{}" };
  } });
  assert.equal(runs, 1); assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []);
});

test("The default legacy card runner still calls its existing card table and never recognition", async () => {
  const { message, state } = queueMessage({ family: "card_generation", jobId: PAGE });
  await mockRest(call => {
    assert.equal(call.path, "/rest/v1/card_generation_jobs"); return null;
  }, async calls => { await consumer.consumeAsyncJobMessage(message, environment()); assert.equal(calls.length, 1); });
  assert.equal(state.acknowledgements, 1); assert.deepEqual(state.retries, []);
});

for (const result of [{ statusCode: 503, body: "{}" }, { statusCode: 200, body: JSON.stringify({ status: "finalization_pending" }) }]) test(`Recognition transient result ${result.statusCode}/${result.body} uses the existing 30s retry`, async () => {
  const { message, state } = queueMessage({ family: "notebook_material_recognition", jobId: PAGE });
  await consumer.consumeAsyncJobMessage(message, environment(), { run: async () => result });
  assert.equal(state.acknowledgements, 0); assert.deepEqual(state.retries, [{ delaySeconds: 30 }]);
});

for (const [hasBucket, hasQueue] of [[false, false], [false, true], [true, false]]) test(`Scheduled recognition requires both bindings (R2=${hasBucket}, Queue=${hasQueue})`, async () => {
  const client = new MaintenanceClient(); const env = environment();
  if (hasBucket) env.R2_NOTEBOOK_MATERIALS = bucket(client.events);
  if (hasQueue) env.STUDY_JOBS = { send: async () => { assert.fail("No recovery dispatch expected"); } };
  const result = await scheduled.runCloudflareMaintenance(env, { client: client.native(), now: NOW });
  assert.equal(Object.hasOwn(result, "notebookMaterialRecognition"), false);
  assert.equal(client.events.some(event => event.includes("notebook_material_recognition")), false);
  if (!hasBucket) assert.equal(client.events.some(event => event.includes("notebook_material")), false);
  assert.equal(result.accountRetention.ok, true); assert.equal(result.textReceiptCleanup.ok, true);
});

test("Scheduled recovery with the flag off only leases and queues persisted pages; it never calls a model", async () => {
  const client = new MaintenanceClient(); client.due = [{ id: PAGE, status: "provider_completed" }, { id: SECOND_PAGE, status: "queued" }];
  const sent: unknown[] = []; const env = environment(); env.R2_NOTEBOOK_MATERIALS = bucket(client.events);
  env.STUDY_JOBS = { send: async message => { sent.push(message); } };
  const result = await mockRest(() => assert.fail("Cron recovery must not call any provider or network client"), async calls => {
    const output = await scheduled.runCloudflareMaintenance(env, { client: client.native(), now: NOW }); assert.deepEqual(calls, []); return output;
  });
  assert.deepEqual(sent, [{ family: "notebook_material_recognition", jobId: PAGE }, { family: "notebook_material_recognition", jobId: SECOND_PAGE }]);
  assert.deepEqual(result.notebookMaterialRecognition, { ok: true, result: 2 });
  assert.equal(result.accountRetention.ok, true); assert.equal(result.notebookMaterials.ok, true);
  assert.equal(client.events.filter(event => event === "rpc:lease_notebook_material_recognition_dispatch").length, 2);
  assert.equal(client.events.includes("storage-operation"), false);
});

test("Recognition recovery RPC failure is isolated from old cron and material cleanup", async () => {
  const client = new MaintenanceClient(); client.failure = "notebook_material_recognition_recovery_due";
  const env = environment(); env.R2_NOTEBOOK_MATERIALS = bucket(client.events); env.STUDY_JOBS = { send: async () => assert.fail("No dispatch after recovery error") };
  const result = await scheduled.runCloudflareMaintenance(env, { client: client.native(), now: NOW });
  assert.deepEqual(result.notebookMaterialRecognition, { ok: false, error: "maintenance_task_failed" });
  for (const name of ["accountRetention", "studyReplyCleanup", "textReceiptCleanup", "practiceCleanup", "cardCleanup", "batchReconcile", "paymentMaintenance", "notebookMaterials"]) assert.equal(result[name].ok, true, `${name} must remain independent`);
});

test("Material cleanup failure is isolated from recognition recovery and old cron", async () => {
  const client = new MaintenanceClient(); client.failure = "notebook_material_retention_due";
  const env = environment(); env.R2_NOTEBOOK_MATERIALS = bucket(client.events); env.STUDY_JOBS = { send: async () => {} };
  const result = await scheduled.runCloudflareMaintenance(env, { client: client.native(), now: NOW });
  assert.deepEqual(result.notebookMaterials, { ok: false, error: "maintenance_task_failed" });
  assert.deepEqual(result.notebookMaterialRecognition, { ok: true, result: 0 }); assert.equal(result.accountRetention.ok, true);
});

for (const failure of ["lease", "send", "declined"]) test(`One recovery ${failure} does not block the next persisted page`, async () => {
  const client = new MaintenanceClient(); client.due = [{ id: PAGE }, { id: SECOND_PAGE }];
  if (failure === "lease") client.leaseFailures.add(PAGE);
  if (failure === "declined") client.declined.add(PAGE);
  const sent: unknown[] = []; const env = environment(); env.R2_NOTEBOOK_MATERIALS = bucket(client.events);
  env.STUDY_JOBS = { send: async message => { if (failure === "send" && "jobId" in message && message.jobId === PAGE) throw new Error("mock_queue_unavailable"); sent.push(message); } };
  const result = await scheduled.runCloudflareMaintenance(env, { client: client.native(), now: NOW });
  assert.deepEqual(result.notebookMaterialRecognition, { ok: true, result: 1 });
  assert.deepEqual(sent, [{ family: "notebook_material_recognition", jobId: SECOND_PAGE }]); assert.equal(result.accountRetention.ok, true);
});
