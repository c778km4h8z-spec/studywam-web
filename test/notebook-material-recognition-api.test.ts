import test from "node:test";
import assert from "node:assert/strict";
import { createNotebookMaterialRecognitionHandler } from "../cloudflare/api/notebookStudy/recognition.ts";
import { contentHash } from "../shared/conversationCloud.ts";
import { featuresForPlan } from "../shared/billing.ts";
import { materialObjectKey } from "../cloudflare/api/notebookStudy/storage.ts";
import { NOTEBOOK_MATERIAL_LIMITS } from "../shared/notebookMaterials.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

type Row = Record<string, any>;
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const MATERIAL = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333333";
const PAGE = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-10-13T10:00:00.000Z");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]);
const JPEG_HASH = await contentHash(JPEG);
(globalThis as any).FixedLengthStream = class extends TransformStream<Uint8Array, Uint8Array> {
  constructor(_size: number) { super(); }
};

class MemoryR2 {
  objects = new Map<string, Row>();
  events: string[] = [];
  failPut = false;
  corruptHead = false;
  async save(key: string, bytes: Uint8Array, userId: string, type: string) {
    this.objects.set(key, { bytes, size: bytes.byteLength, checksums: { sha256: await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)) },
      httpMetadata: { contentType: type }, customMetadata: { account_id: userId, sha256: await contentHash(bytes) } });
  }
  async put(key: string, body: any, options: Row) {
    this.events.push("put");
    if (this.failPut) throw new Error("unconfirmed_storage_failure");
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    assert.equal(await contentHash(bytes), options.sha256);
    await this.save(key, bytes, options.customMetadata.account_id, options.httpMetadata.contentType);
    return { key };
  }
  async head(key: string) {
    this.events.push("head");
    const object = this.objects.get(key);
    return object ? { ...object, size: object.size + (this.corruptHead ? 1 : 0) } : null;
  }
  async get(key: string) {
    this.events.push("get");
    const object = this.objects.get(key);
    return object ? { ...object, body: new Blob([new Uint8Array(object.bytes)]).stream() } : null;
  }
  async delete(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key); }
  async list() { return { objects: [], truncated: false }; }
}

type SetupOptions = { writable?: boolean; materialOwner?: string; deleted?: boolean; deleting?: boolean; failPut?: boolean; failAttach?: boolean; failDispatch?: boolean; scanReadDeadlineMs?: number; billingSkipped?: boolean; admin?: boolean; productMode?: "all_free" | "subscriptions"; policyChangedOnEstimate?: boolean };
async function setup(options: SetupOptions = {}) {
  const bucket = new MemoryR2();
  bucket.failPut = Boolean(options.failPut);
  const document = { version: 1, pages: [{ page: 1, text: "", source: "scan", status: "pending" },
    { page: 2, text: "Electronic text layer", source: "text", status: "ready" }, { page: 3, text: "", source: "scan", status: "pending" }], outline: [] };
  const bytes = new TextEncoder().encode(JSON.stringify(document));
  const hash = await contentHash(bytes);
  const pagesKey = materialObjectKey(USER, MATERIAL, "pages", hash);
  await bucket.save(pagesKey, bytes, USER, "application/json");
  const material: Row = { id: MATERIAL, user_id: options.materialOwner || USER, notebook_id: "nb-science", page_count: 3,
    kind: "pdf", status: options.deleting ? "deleting" : "uploaded", deleted_at: options.deleted ? NOW.toISOString() : null,
    original_key: materialObjectKey(USER, MATERIAL, "original", "a".repeat(64)), pages_key: pagesKey };
  const tables: Record<string, Row[]> = {
    notebook_materials: [material],
    notebook_material_assets: [{ user_id: USER, material_id: MATERIAL, object_key: pagesKey, part: "pages", sha256: hash, byte_size: bytes.length, status: "ready" }],
    notebook_material_recognition_jobs: [], notebook_material_recognition_pages: [],
  };
  const queries: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
  const calls: Array<{ name: string; args: Row }> = [];
  const dispatches: string[] = [];
  const ownedBooks: string[] = [];
  let clientCalls = 0, authCalls = 0, accessCalls = 0;
  let writable = options.writable ?? true;
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      queries.push({ table, filters });
      const notNull: string[] = [];
      let membership: { key: string; values: unknown[] } | undefined;
      let limit = Infinity;
      let order: { key: string; ascending: boolean } | undefined;
      const rows = () => {
        let result = (tables[table] || []).filter(row => filters.every(([key, value]) => row[key] === value) && notNull.every(key => row[key] != null) && (!membership || membership.values.includes(row[membership.key])));
        if (order) result = [...result].sort((a, b) => String(a[order!.key] || "").localeCompare(String(b[order!.key] || "")) * (order!.ascending ? 1 : -1));
        return result.slice(0, limit);
      };
      const query: any = { select() { return query; }, eq(key: string, value: unknown) { filters.push([key, value]); return query; },
        is(key: string, value: unknown) { filters.push([key, value]); return query; },
        in(key: string, values: unknown[]) { membership = { key, values }; return query; },
        not(key: string, operator: string, value: unknown) { assert.equal(operator, "is"); assert.equal(value, null); notNull.push(key); return query; },
        order(key: string, settings: { ascending?: boolean } = {}) { order = { key, ascending: settings.ascending !== false }; return query; },
        limit(value: number) { limit = value; return query; },
        maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
        then(resolve: (result: unknown) => unknown) { return Promise.resolve({ data: rows(), error: null }).then(resolve); } };
      return query;
    },
    async rpc(name: string, args: Row) {
      calls.push({ name, args });
      bucket.events.push(name);
      if (name === "notebook_material_recognition_billing_policy") return { data: { ok: true, billingSkipped: Boolean(options.billingSkipped || options.admin || options.productMode === "all_free"),
        productMode: options.productMode || "subscriptions", policy: options.admin ? "admin" : options.productMode === "all_free" ? "all_free" : "subscriptions", version: 1 }, error: null };
      if (name === "create_notebook_material_recognition_estimate") {
        if (options.policyChangedOnEstimate) return { data: { ok: false, reason: "billing_policy_changed" }, error: null };
        const job = { id: args.p_job_id, user_id: args.p_user_id, material_id: args.p_material_id, selected_pages: args.p_pages,
          expected_pages_sha256: args.p_expected_pages_sha256, approval_hash: args.p_approval_hash, user_approved_at: null,
          estimated_credits: args.p_estimated_credits, per_page_credits: args.p_per_page_credits, pricing: args.p_pricing,
          max_tokens: args.p_max_tokens, expires_at: args.p_expires_at, created_at: NOW.toISOString() };
        tables.notebook_material_recognition_jobs!.push(job);
        for (const page of args.p_pages) tables.notebook_material_recognition_pages!.push({ id: crypto.randomUUID(), user_id: USER, job_id: job.id, material_id: MATERIAL, page_number: page,
          status: "pending_upload", billing_status: "none", charged_credits: 0, source_key: null, failure_kind: null });
        return { data: { ok: true, job }, error: null };
      }
      if (name === "approve_notebook_material_recognition") {
        const job = tables.notebook_material_recognition_jobs!.find(row => row.id === args.p_job_id && row.user_id === args.p_user_id)!;
        if (job.per_page_credits === 0 && !(options.billingSkipped || options.admin || options.productMode === "all_free")) return { data: { ok: false, reason: "billing_policy_changed" }, error: null };
        if (job.approval_hash !== args.p_approval_hash) return { data: { ok: false, reason: "invalid" }, error: null };
        if (job.expected_pages_sha256 !== material.pages_key.split("/").at(-1)) return { data: { ok: false, reason: "conflict" }, error: null };
        job.user_approved_at = NOW.toISOString();
        for (const page of tables.notebook_material_recognition_pages!) if (page.job_id === job.id) page.approved_at = job.user_approved_at;
        return { data: { ok: true, job }, error: null };
      }
      if (name === "reserve_notebook_material_asset") {
        const existing = tables.notebook_material_assets!.find(row => row.object_key === args.p_object_key);
        if (!existing) tables.notebook_material_assets!.push({ user_id: args.p_user_id, material_id: args.p_material_id, part: args.p_part,
          object_key: args.p_object_key, sha256: args.p_sha256, byte_size: args.p_byte_size, status: "pending" });
        return { data: { ok: true, status: existing?.status || "pending" }, error: null };
      }
      if (name === "finalize_notebook_material_asset") {
        const asset = tables.notebook_material_assets!.find(row => row.object_key === args.p_object_key)!;
        asset.status = "ready";
        return { data: { ok: true, material }, error: null };
      }
      if (name === "attach_notebook_material_recognition_source") {
        if (options.failAttach) return { data: { ok: false, reason: "locked" }, error: null };
        const page = tables.notebook_material_recognition_pages!.find(row => row.job_id === args.p_job_id && row.page_number === args.p_page_number)!;
        page.status = "queued"; page.source_key = args.p_source_key;
        return { data: { ok: true, page }, error: null };
      }
      if (name === "notebook_material_recognition_recovery_due") return { data: [{ id: "another-users-page", user_id: OTHER, status: "queued" }], error: null };
      throw new Error(`Unexpected RPC ${name}`);
    },
  };
  const handler = createNotebookMaterialRecognitionHandler({ getClient: () => { clientCalls++; return client as any; },
    requireUser: async () => { authCalls++; return { id: USER } as any; },
    access: async () => { accessCalls++; return { writable }; }, ownedNotebook: async (_client, user, book) => { assert.equal(user, USER); ownedBooks.push(book); },
    dispatch: async (_client, _env, id) => { dispatches.push(id); if (options.failDispatch) throw new Error("queue_unconfirmed"); return true; }, now: () => NOW, scanReadDeadlineMs: options.scanReadDeadlineMs });
  const env = { ASSETS: { fetch: async () => new Response() }, NOTEBOOK_STUDY_ENABLED: "true", R2_NOTEBOOK_MATERIALS: bucket, STUDY_JOBS: { send: async () => { throw new Error("default_queue_must_not_run"); } } } as CloudflareEnv;
  const post = (body: unknown, override: CloudflareEnv = env) => handler(new Request("https://example.test/api/notebook-material-recognition", { method: "POST", body: JSON.stringify(body) }), override);
  const seed = (values: Row = {}, pageValues: Row = {}) => {
    const job = { id: JOB, user_id: USER, material_id: MATERIAL, selected_pages: [1], expected_pages_sha256: hash, approval_hash: "b".repeat(64),
      user_approved_at: NOW.toISOString(), expires_at: new Date(NOW.getTime() + 60_000).toISOString(), estimated_credits: 50, per_page_credits: 50, created_at: NOW.toISOString(), ...values };
    const page = { approved_at: job.user_approved_at, id: PAGE, user_id: USER, job_id: JOB, material_id: MATERIAL, page_number: 1, status: "pending_upload", billing_status: "none", charged_credits: 0, source_key: null, ...pageValues };
    tables.notebook_material_recognition_jobs!.push(job); tables.notebook_material_recognition_pages!.push(page);
    return { job, page };
  };
  const upload = (jobId = JOB, page = 1, bytes: Uint8Array = JPEG, headers: Record<string, string> = {}) => handler(new Request(`https://example.test/api/notebook-material-recognition?jobId=${jobId}&page=${page}`, {
    method: "PUT", headers: { "content-type": "image/jpeg", "x-content-sha256": JPEG_HASH, ...headers }, body: new Blob([new Uint8Array(bytes)]) }), env);
  return { handler, env, post, upload, seed, bucket, tables, material, calls, queries, dispatches, ownedBooks,
    counts: () => ({ clientCalls, authCalls, accessCalls }), setWritable: (value: boolean) => { writable = value; } };
}

for (const flag of [undefined, "false", "1", true]) test(`Recognition disabled gate (${String(flag)}) touches no client, auth, R2 or queue`, async () => {
  const s = await setup();
  const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] }, { ...s.env, NOTEBOOK_STUDY_ENABLED: flag } as CloudflareEnv);
  assert.equal(response.status, 403); assert.deepEqual(s.counts(), { clientCalls: 0, authCalls: 0, accessCalls: 0 });
  assert.equal(s.bucket.events.length, 0); assert.equal(s.calls.length, 0);
});

for (const binding of ["R2_NOTEBOOK_MATERIALS", "STUDY_JOBS"] as const) test(`Missing ${binding} fails before constructing the service client`, async () => {
  const s = await setup();
  assert.equal((await s.post({ action: "status", materialId: MATERIAL }, { ...s.env, [binding]: undefined })).status, 503);
  assert.equal(s.counts().clientCalls, 0);
});

test("Recognition has no GET path and does not authenticate an unsupported method", async () => {
  const s = await setup();
  assert.equal((await s.handler(new Request("https://example.test/api/notebook-material-recognition"), s.env)).status, 405);
  assert.equal(s.counts().authCalls, 0);
});

for (const plan of ["free", "plus", "pro", "max"] as const) test(`Recognition ${plan} status stays readable; every new estimate follows Max entitlement`, async () => {
  const s = await setup({ writable: featuresForPlan(plan).notebookStudy }); s.seed();
  assert.equal((await s.post({ action: "status", materialId: MATERIAL })).status, 200);
  assert.equal((await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).status, plan === "max" ? 200 : 403);
  if (plan !== "max") assert.equal(s.calls.length, 0);
});

test("An estimate snapshots sorted pending scan pages, exact model/pricing, expiry and a hashed confirmation token without precharging", async () => {
  const s = await setup();
  const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [3, 1] });
  assert.equal(response.status, 200);
  const result = await response.json() as Row;
  assert.deepEqual(result.job.selectedPages, [1, 3]); assert.equal(result.job.approved, false);
  const call = s.calls.find(item => item.name === "create_notebook_material_recognition_estimate")!;
  assert.equal(call.args.p_approval_hash, await contentHash(result.approvalToken));
  assert.notEqual(call.args.p_approval_hash, result.approvalToken);
  assert.equal(call.args.p_estimated_credits, 2 * call.args.p_per_page_credits);
  assert.equal(call.args.p_pricing.provider, "deepseek"); assert.equal(call.args.p_pricing.model, "deepseek-flash"); assert.equal(call.args.p_max_tokens, 16000);
  assert.equal(result.expiresAt, "2026-10-13T10:15:00.000Z");
  assert.deepEqual(s.calls.map(item => item.name), ["notebook_material_recognition_billing_policy", "create_notebook_material_recognition_estimate"]);
  assert.equal(s.dispatches.length, 0);
  for (const privateField of ["approval_hash", "pricing", "provider_usage", "user_id", "source_key"]) assert.equal(JSON.stringify(result).includes(privateField), false);
});

test("Text-layer, already-ready, duplicate, out-of-range and over-ten-page estimates fail before creating a billable group", async () => {
  for (const pages of [[2], [1, 1], [0], [4], ["1"], [], Array.from({ length: 11 }, (_, i) => i + 1)]) {
    const s = await setup(); const response = await s.post({ action: "estimate", materialId: MATERIAL, pages });
    assert.ok([400, 409].includes(response.status), JSON.stringify(pages)); assert.equal(s.calls.length, 0);
  }
});

test("Estimate requires ready, confirmed, canonical private pages metadata", async () => {
  for (const corruption of ["asset", "hash", "head", "original"] as const) {
    const s = await setup();
    if (corruption === "asset") s.tables.notebook_material_assets![0]!.status = "pending";
    if (corruption === "hash") s.material.pages_key = `other/${"a".repeat(64)}`;
    if (corruption === "head") s.bucket.corruptHead = true;
    if (corruption === "original") s.material.original_key = null;
    const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] });
    assert.ok([409, 503].includes(response.status)); assert.equal(s.calls.length, 0);
  }
});

for (const options of [{ materialOwner: OTHER }, { deleted: true }, { deleting: true }]) test(`Recognition refuses unavailable or foreign material ${JSON.stringify(options)}`, async () => {
  const s = await setup(options);
  assert.ok([404, 409].includes((await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).status));
  assert.equal(s.calls.length, 0);
});

test("Confirmation requires literal consent and the original quote token; a changed material cannot be approved", async () => {
  const s = await setup();
  const estimate = await (await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).json() as Row;
  for (const consent of [undefined, false, 1, "true"]) assert.equal((await s.post({ action: "start", jobId: estimate.job.id, approvalToken: estimate.approvalToken, consent })).status, 400);
  assert.equal(s.calls.filter(call => call.name === "approve_notebook_material_recognition").length, 0);
  assert.equal((await s.post({ action: "start", jobId: estimate.job.id, approvalToken: "c".repeat(64), consent: true })).status, 400);
  s.material.pages_key = materialObjectKey(USER, MATERIAL, "pages", "d".repeat(64));
  assert.equal((await s.post({ action: "start", jobId: estimate.job.id, approvalToken: estimate.approvalToken, consent: true })).status, 409);
  assert.equal(s.dispatches.length, 0);
});

test("Exact confirmed quote succeeds without a provider call, and unuploaded pages do not dispatch", async () => {
  const s = await setup(); const estimate = await (await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).json() as Row;
  const result = await s.post({ action: "start", jobId: estimate.job.id, approvalToken: estimate.approvalToken, consent: true });
  assert.equal(result.status, 200); assert.equal((await result.json() as Row).job.approved, true);
  assert.equal(s.dispatches.length, 0);
  assert.equal(s.calls.some(call => /reserve_provider|authorize_.*provider|token_usage/.test(call.name)), false);
});

for (const action of ["start", "resume"]) test(`${action} refuses an expired unconfirmed quote and requires a new estimate`, async () => {
  const s = await setup(); s.seed({ user_approved_at: null, expires_at: "2026-10-13T09:59:00.000Z" });
  const response = await s.post({ action, jobId: JOB, ...(action === "start" ? { approvalToken: "b".repeat(64), consent: true } : {}) });
  assert.equal(response.status, 409); assert.equal((await response.json() as Row).reason, "recognition_estimate_expired"); assert.equal(s.calls.length, 0);
});

test("Status exposes only the owner group and public page progress after a downgrade", async () => {
  const s = await setup({ writable: false }); const { page } = s.seed({}, { status: "unknown", source_key: "private-source", provider_usage: { secret: true }, recognized_text: "secret receipt", charged_credits: 12 });
  s.tables.notebook_material_recognition_jobs!.push({ ...s.tables.notebook_material_recognition_jobs![0], id: crypto.randomUUID(), user_id: OTHER });
  s.tables.notebook_material_recognition_pages!.push({ ...page, id: crypto.randomUUID(), user_id: OTHER });
  const response = await s.post({ action: "status", materialId: MATERIAL }); const result = await response.json() as Row;
  assert.equal(response.status, 200); assert.equal(result.jobs.length, 1); assert.equal(result.jobs[0].pages.length, 1);
  assert.equal(result.jobs[0].unknownPages, 1); assert.equal(result.jobs[0].pages[0].retryable, false);
  assert.equal(JSON.stringify(result).includes("secret"), false); assert.equal(JSON.stringify(result).includes("private-source"), false);
  assert.ok(s.queries.every(query => query.filters.some(([key, value]) => key === "user_id" && value === USER)));
  assert.equal(s.calls.length, 0); assert.equal(s.counts().accessCalls, 0);
});

test("Resume dispatches only owned queued work and saved receipts, never unknown/succeeded/failed or another user's recovery result", async () => {
  const s = await setup(); const { page } = s.seed({}, { status: "queued", source_key: "source" });
  for (const status of ["provider_completed", "unknown", "succeeded", "failed"]) s.tables.notebook_material_recognition_pages!.push({ ...page, id: crypto.randomUUID(), page_number: 3, status });
  const response = await s.post({ action: "resume", jobId: JOB });
  assert.equal(response.status, 200); assert.equal(s.dispatches.length, 2);
  assert.equal(s.dispatches.includes("another-users-page"), false);
  assert.deepEqual(s.calls.map(call => call.name), []);
});

test("Downgrade blocks start, resume and scan PUT while preserving their durable state", async () => {
  const s = await setup({ writable: false }); const { page } = s.seed({}, { status: "queued" });
  assert.equal((await s.post({ action: "start", jobId: JOB, approvalToken: "b".repeat(64), consent: true })).status, 403);
  assert.equal((await s.post({ action: "resume", jobId: JOB })).status, 403);
  assert.equal((await s.upload()).status, 403); assert.equal(page.status, "queued"); assert.equal(s.calls.length, 0);
});

test("Scan upload verifies content, stores and HEAD-confirms it before attaching and dispatching", async () => {
  const s = await setup(); s.seed();
  const response = await s.upload(); assert.equal(response.status, 200);
  const key = materialObjectKey(USER, MATERIAL, "scan-1", JPEG_HASH);
  assert.ok(s.bucket.objects.has(key)); assert.equal(s.dispatches[0], PAGE);
  const events = s.bucket.events;
  assert.ok(events.indexOf("put") < events.indexOf("head"));
  assert.ok(events.indexOf("head") < events.indexOf("attach_notebook_material_recognition_source"));
  const attached = s.calls.find(call => call.name === "attach_notebook_material_recognition_source")!;
  assert.equal(attached.args.p_source_key, key); assert.equal(attached.args.p_byte_size, JPEG.length); assert.equal(attached.args.p_sha256, JPEG_HASH);
  assert.equal((await response.json() as Row).job.pages[0].status, "queued");
});

for (const status of ["queued", "running", "unknown", "provider_completed", "succeeded", "failed"]) test(`Scan PUT never resets a ${status} page`, async () => {
  const s = await setup(); s.seed({}, { status });
  assert.equal((await s.upload()).status, 409); assert.equal(s.calls.length, 0); assert.equal(s.dispatches.length, 0);
});

test("Unapproved, cross-user and missing selected scan pages cannot upload or reserve storage", async () => {
  for (const kind of ["unapproved", "foreign", "unselected"] as const) {
    const s = await setup(); s.seed(kind === "unapproved" ? { user_approved_at: null } : kind === "foreign" ? { user_id: OTHER } : {});
    const response = await s.upload(JOB, kind === "unselected" ? 2 : 1);
    assert.ok([400, 404, 409].includes(response.status)); assert.equal(s.calls.length, 0);
  }
});

test("Declared and actual oversized scan bodies stop before any R2 allocation", async () => {
  const tooLarge = new Uint8Array(NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes + 1);
  for (const headers of [{ "content-length": String(tooLarge.length) }, {}] as Array<Record<string, string>>) {
    const s = await setup(); s.seed();
    assert.equal((await s.upload(JOB, 1, tooLarge, headers)).status, 413); assert.equal(s.calls.length, 0); assert.equal(s.bucket.events.length, 0);
  }
});

test("Non-JPEG, truncated, mismatched hash and false declared size fail without storage writes", async () => {
  for (const [bytes, headers] of [
    [new Uint8Array([1, 2, 3, 4, 5]), {}], [JPEG.slice(0, -1), {}], [JPEG, { "x-content-sha256": "e".repeat(64) }],
    [JPEG, { "content-type": "image/png" }], [JPEG, { "content-length": "100" }],
  ] as Array<[Uint8Array, Record<string, string>]>) {
    const s = await setup(); s.seed(); assert.equal((await s.upload(JOB, 1, bytes, headers)).status, 400); assert.equal(s.calls.length, 0);
  }
});

test("Unconfirmed R2 writes never attach a page or dispatch; a post-upload entitlement race remains an actual 403", async () => {
  const failure = await setup({ failPut: true }); failure.seed();
  assert.equal((await failure.upload()).status, 503); assert.equal(failure.dispatches.length, 0);
  assert.equal(failure.calls.some(call => call.name === "attach_notebook_material_recognition_source"), false);
  const locked = await setup({ failAttach: true }); locked.seed();
  assert.equal((await locked.upload()).status, 403); assert.equal(locked.dispatches.length, 0);
});

test("A lost dispatch acknowledgement retains the confirmed queued page for status and resume", async () => {
  const s = await setup({ failDispatch: true }); const { page } = s.seed();
  assert.equal((await s.upload()).status, 503); assert.equal(page.status, "queued"); assert.ok(page.source_key);
  assert.equal((await s.post({ action: "status", materialId: MATERIAL })).status, 200);
  assert.equal(s.calls.some(call => /reserve_provider|authorize_.*provider|token_usage/.test(call.name)), false);
});

test("Bounded JSON and extra consent/model fields cannot sneak into a quote or resume", async () => {
  const s = await setup(); s.seed();
  assert.equal((await s.post({ action: "estimate", materialId: MATERIAL, pages: [1], consent: true })).status, 400);
  assert.equal((await s.post({ action: "resume", jobId: JOB, approvalToken: "b".repeat(64) })).status, 400);
  assert.equal((await s.post({ action: "estimate", materialId: MATERIAL, pages: [1], padding: "x".repeat(8192) })).status, 413);
  assert.equal(s.calls.length, 0);
});


test("Approved jobs keep their consent after quote expiry without recovering unrelated groups", async () => {
  const s = await setup(); s.seed({ expires_at: "2026-10-13T09:59:00.000Z" }, { status: "queued", source_key: "source" });
  assert.equal((await s.post({ action: "resume", jobId: JOB })).status, 200);
  assert.deepEqual(s.dispatches, [PAGE]); assert.equal(s.calls.length, 0);
});

test("Polling uses bounded owner-scoped pages queries for multiple groups instead of one query per group", async () => {
  const s = await setup(); s.seed();
  s.tables.notebook_material_recognition_jobs!.push({ ...s.tables.notebook_material_recognition_jobs![0], id: crypto.randomUUID() });
  assert.equal((await s.post({ action: "status", materialId: MATERIAL })).status, 200);
  assert.equal(s.queries.filter(query => query.table === "notebook_material_recognition_pages").length, 2);
});


test("Recent quote churn never hides an older approved unknown page from its owner", async () => {
  const s = await setup(); s.seed({ created_at: "2026-10-12T10:00:00.000Z" }, { status: "unknown" });
  for (let index = 0; index < 101; index++) s.tables.notebook_material_recognition_jobs!.push({ ...s.tables.notebook_material_recognition_jobs![0], id: crypto.randomUUID(), created_at: NOW.toISOString(), user_approved_at: null });
  const response = await s.post({ action: "status", materialId: MATERIAL });
  const result = await response.json() as Row;
  assert.equal(response.status, 200); assert.equal(result.jobs.length, 101);
  const unknown = result.jobs.find((job: Row) => job.id === JOB);
  assert.ok(unknown); assert.equal(unknown.unknownPages, 1); assert.equal(unknown.pages[0].retryable, false);
});

test("A stalled scan body is canceled by its bounded wall deadline without allocating R2 or dispatching", async () => {
  const s = await setup({ scanReadDeadlineMs: 1 }); s.seed();
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({ cancel() { canceled = true; return new Promise(() => {}); } });
  const response = await s.handler(new Request(`https://example.test/api/notebook-material-recognition?jobId=${JOB}&page=1`, {
    method: "PUT", headers: { "content-type": "image/jpeg", "x-content-sha256": JPEG_HASH }, body: stream, duplex: "half",
  } as RequestInit), s.env);
  assert.equal(response.status, 503); assert.equal((await response.json() as Row).reason, "recognition_source_timed_out");
  assert.equal(canceled, true); assert.equal(s.calls.length, 0); assert.equal(s.dispatches.length, 0);
});


for (const policy of ["admin", "all_free"] as const) test(`Server ${policy} recognition policy quotes zero credits without client skip fields`, async () => {
  const s = await setup(policy === "admin" ? { admin: true } : { productMode: "all_free" });
  const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1, 3] });
  assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.job.estimatedCredits, 0); assert.equal(body.job.perPageCredits, 0);
  assert.equal(s.calls[0].name, "notebook_material_recognition_billing_policy"); assert.deepEqual(s.calls[0].args, { p_user_id: USER });
  const rejected = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1], billingSkipped: true });
  assert.equal(rejected.status, 400);
  assert.equal(s.calls.some(call => /reserve_provider|consume_subscription|settle_provider/.test(call.name)), false);
});

test("Free has no recognition access even if the site policy would skip credits", async () => {
  const s = await setup({ writable: false, productMode: "all_free" });
  assert.equal((await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).status, 403); assert.equal(s.calls.length, 0);
});

test("A lifetime subscriptions quote retains the positive original token reservation ceiling", async () => {
  const s = await setup({ writable: true }); const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] });
  const body = await response.json(); assert.equal(response.status, 200); assert.ok(body.job.perPageCredits > 0); assert.equal(body.job.estimatedCredits, body.job.perPageCredits);
});

test("A server policy flip during quote is a requote business error with no approval or precharge", async () => {
  const s = await setup({ billingSkipped: true, policyChangedOnEstimate: true });
  const response = await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] });
  assert.equal(response.status, 409); assert.equal((await response.json()).reason, "recognition_billing_policy_changed");
  assert.equal(s.tables.notebook_material_recognition_jobs.length, 0); assert.equal(s.dispatches.length, 0);
});

test("A zero quote becoming paid before consent fails before source upload or native precharge", async () => {
  const options: SetupOptions = { billingSkipped: true }, s = await setup(options);
  const quote = await (await s.post({ action: "estimate", materialId: MATERIAL, pages: [1] })).json(); options.billingSkipped = false;
  const response = await s.post({ action: "start", jobId: quote.job.id, approvalToken: quote.approvalToken, consent: true });
  assert.equal(response.status, 409); assert.equal((await response.json()).reason, "recognition_billing_policy_changed");
  assert.equal(s.tables.notebook_material_recognition_jobs[0].user_approved_at, null); assert.equal(s.dispatches.length, 0); assert.equal(s.bucket.events.includes("put"), false);
});
