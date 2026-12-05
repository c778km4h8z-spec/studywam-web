import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { featuresForPlan } from "../shared/billing.ts";
import { contentHash } from "../shared/conversationCloud.ts";
import { NOTEBOOK_MATERIAL_LIMITS, validateMaterialUpload, validateMaterialPages } from "../shared/notebookMaterials.ts";
import { createNotebookMaterialHandler } from "../cloudflare/api/notebookStudy/materials.ts";
import { confirmedMaterialPut, materialObjectKey } from "../cloudflare/api/notebookStudy/storage.ts";
import { deleteNotebookMaterial, deleteNotebookMaterials, maintainNotebookMaterials } from "../cloudflare/api/notebookStudy/lifecycle.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const BOOK = "nb-science";
const bytes = new TextEncoder().encode("one sample material");
const hash = await contentHash(bytes);
const created = "2026-10-13T00:00:00Z";
(globalThis as any).FixedLengthStream = class extends TransformStream<Uint8Array, Uint8Array> {
  constructor(_size: number) { super(); }
};
const material = () => ({ id: ID, user_id: USER, notebook_id: BOOK, section_id: null, kind: "note", title: "A note", byte_size: bytes.length,
  page_count: 1, sha256: hash, content_type: "text/plain", status: "pending", original_key: null as string | null, pages_key: null as string | null,
  outline: [], text_tokens: 0, created_at: created, updated_at: created, deleted_at: null as string | null });
type Row = ReturnType<typeof material>;

class MemoryR2 {
  objects = new Map<string, { bytes: Uint8Array; httpMetadata?: Record<string, string>; customMetadata?: Record<string, string>; checksums: { sha256: ArrayBuffer } }>();
  events: string[] = [];
  failPut = false;
  failDelete = false;
  corruptHead = false;
  async put(key: string, value: any, options: any = {}) {
    this.events.push("put");
    if (this.failPut) throw new Error("storage_network_failure");
    const payload = value instanceof ReadableStream ? new Uint8Array(await new Response(value).arrayBuffer()) : typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
    const checksum = await crypto.subtle.digest("SHA-256", payload);
    assert.equal(await contentHash(payload), options.sha256);
    this.objects.set(key, { bytes: payload, httpMetadata: options.httpMetadata, customMetadata: options.customMetadata, checksums: { sha256: checksum } });
    return { key };
  }
  async head(key: string) {
    this.events.push("head");
    const stored = this.objects.get(key);
    return stored ? { ...stored, body: new Blob([new Uint8Array(stored.bytes)]).stream(), size: this.corruptHead ? stored.bytes.length + 1 : stored.bytes.length } : null;
  }
  async get(key: string) { return this.head(key); }
  async list({ prefix = "" }: { prefix?: string }) { return { objects: [...this.objects.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false }; }
  async delete(keys: string | string[]) { this.events.push("delete"); if (this.failDelete) throw new Error("storage_network_failure"); for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key); }
}

function setup({ writable = true, failFinalize = false, deleteDuringUpload = false } = {}) {
  const row = material();
  const bucket = new MemoryR2();
  const calls: Array<{ name: string; args: Record<string, any> }> = [];
  const filters: Array<[string, unknown]> = [];
  const client = {
    from(table: string) {
      const query: any = {
        select() { return query; }, eq(key: string, value: unknown) { filters.push([key, value]); return query; },
        is() { return query; }, in() { return query; }, order() { return query; }, limit() { return query; },
        maybeSingle: async () => ({ data: row.deleted_at ? null : row, error: null }),
        then(resolve: (value: unknown) => void) { resolve({ data: row.deleted_at ? [] : table === "notebook_materials" ? [row] : [], error: null }); },
      };
      return query;
    },
    async rpc(name: string, args: Record<string, any>) {
      calls.push({ name, args });
      if (name === "prepare_notebook_material") return { data: { ok: true, material: row, duplicate: false }, error: null };
      if (name === "reserve_notebook_material_asset") return { data: { ok: true, status: "pending" }, error: null };
      if (name === "finalize_notebook_material_asset") {
        if (failFinalize) return { data: null, error: { message: "network_finalization_failure" } };
        if (deleteDuringUpload) return { data: { ok: false, reason: "missing" }, error: null };
        const key = args.p_object_key;
        if (key.includes("/original/")) row.original_key = key;
        else { row.pages_key = key; row.outline = args.p_outline; row.text_tokens = args.p_text_tokens; }
        row.status = args.p_status;
        bucket.events.push("finalize");
        return { data: { ok: true, material: row }, error: null };
      }
      if (name === "notebook_material_quota") return { data: { byteTotal: 100, materialCount: 1 }, error: null };
      if (name === "begin_notebook_material_delete") { row.status = "deleting"; return { data: true, error: null }; }
      if (name === "finish_notebook_material_delete") { row.deleted_at = created; return { data: true, error: null }; }
      return { data: true, error: null };
    },
  };
  const handler = createNotebookMaterialHandler({ getClient: () => client as any, requireUser: async () => ({ id: USER }) as any,
    access: async () => ({ writable }), ownedNotebook: async () => {} });
  const env: CloudflareEnv = { ASSETS: { fetch: async () => new Response() }, NOTEBOOK_STUDY_ENABLED: "true", R2_NOTEBOOK_MATERIALS: bucket as any };
  const request = (body: unknown) => new Request("https://example.test/api/notebook-materials", { method: "POST", body: JSON.stringify(body) });
  const upload = () => new Request(`https://example.test/api/notebook-materials?materialId=${ID}&part=original`, { method: "PUT", headers: { "content-type": "text/plain", "x-content-sha256": hash }, body: new Blob([bytes]) });
  return { row, bucket, client, calls, filters, handler, env, request, upload };
}

test("Material contracts enforce PDF, account and book hard limits", () => {
  const valid = { notebookId: BOOK, kind: "pdf", title: "Science", byteSize: NOTEBOOK_MATERIAL_LIMITS.maxFileBytes, pageCount: 300, sha256: hash, contentType: "application/pdf" };
  assert.equal(validateMaterialUpload(valid).pageCount, 300);
  for (const invalid of [{ ...valid, pageCount: 301 }, { ...valid, byteSize: valid.byteSize + 1 }, { ...valid, kind: "image" }, { ...valid, title: "x".repeat(61) }, { ...valid, notebookId: "../../other" }]) assert.throws(() => validateMaterialUpload(invalid));
  assert.equal(NOTEBOOK_MATERIAL_LIMITS.maxAccountBytes, 2147483648);
  assert.equal(NOTEBOOK_MATERIAL_LIMITS.maxMaterialsPerBook, 20);
});

test("Material pages require complete sequential pages and valid outline bounds", () => {
  assert.equal(validateMaterialPages({ pages: [{ page: 1, text: "Text", source: "text", status: "ready" }], outline: [{ title: "Chapter", fromPage: 1, toPage: 1 }] }, 1).version, 1);
  for (const v of [
    { pages: [], outline: [] },
    { pages: [{ page: 2, text: "Text", source: "text", status: "ready" }], outline: [] },
    { pages: [{ page: 1, text: "", source: "text", status: "ready" }], outline: [] },
    { pages: [{ page: 1, text: "Text", source: "text", status: "ready" }], outline: [{ title: "Chapter", fromPage: 1, toPage: 2 }] },
  ]) assert.throws(() => validateMaterialPages(v, 1));
});

test("Disabled material feature touches no auth, database or R2", async () => {
  const handler = createNotebookMaterialHandler({ getClient: () => { throw new Error("database_must_not_run"); } });
  const response = await handler(new Request("https://example.test/api/notebook-materials", { method: "POST", body: "{}" }), { ASSETS: { fetch: async () => new Response() } });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).reason, "notebook_study_disabled");
});

for (const plan of ["free", "plus", "pro", "max"] as const) test(`Materials: ${plan} reads own retained files; writes follow Max entitlement`, async () => {
  const s = setup({ writable: featuresForPlan(plan).notebookStudy });
  assert.equal((await s.handler(s.request({ action: "list", notebookId: BOOK }), s.env)).status, 200);
  const result = await s.handler(s.request({ action: "prepare", notebookId: BOOK, kind: "note", title: "A note", byteSize: bytes.length, pageCount: 1, sha256: hash, contentType: "text/plain" }), s.env);
  assert.equal(result.status, plan === "max" ? 200 : 403);
  if (plan !== "max") assert.equal(s.calls.some(call => call.name === "prepare_notebook_material"), false);
  assert.ok(s.filters.some(([field, value]) => field === "user_id" && value === USER));
});

test("Original upload confirms R2 checksum and size before publishing its pointer", async () => {
  const s = setup();
  const response = await s.handler(s.upload(), s.env);
  assert.equal(response.status, 200);
  assert.deepEqual(s.bucket.events, ["put", "head", "finalize"]);
  assert.ok(s.row.original_key?.startsWith(`${USER}/materials/${ID}/original/`));
  assert.equal(s.calls.find(call => call.name === "reserve_notebook_material_asset")?.args.p_byte_size, bytes.length);
});

test("A streaming body exceeding its declared allocation never publishes a pointer", async () => {
  const s = setup();
  const oversized = new Request(`https://example.test/api/notebook-materials?materialId=${ID}&part=original`, { method: "PUT", headers: { "content-type": "text/plain", "x-content-sha256": hash }, body: new Blob([bytes, bytes]) });
  assert.equal((await s.handler(oversized, s.env)).status, 413);
  assert.equal(s.calls.some(call => call.name === "finalize_notebook_material_asset"), false);
});

test("HEAD mismatch and provider failure preserve retryable quota without a ready pointer", async () => {
  for (const failure of ["put", "head"]) {
    const s = setup();
    s.bucket.failPut = failure === "put";
    s.bucket.corruptHead = failure === "head";
    const response = await s.handler(s.upload(), s.env);
    assert.ok(response.status >= 500);
    assert.equal(s.row.original_key, null);
    assert.equal(s.calls.some(call => call.name === "finalize_notebook_material_asset"), false);
    assert.equal(s.calls.some(call => call.name === "rollback_notebook_material_asset"), false);
  }
});

test("Unknown finalization outcome retains object for idempotent resume", async () => {
  const s = setup({ failFinalize: true });
  assert.equal((await s.handler(s.upload(), s.env)).status, 503);
  assert.equal(s.bucket.objects.size, 1);
  assert.equal(s.bucket.events.includes("delete"), false);
});

test("Deletion racing an upload removes the late unreferenced R2 object", async () => {
  const s = setup({ deleteDuringUpload: true });
  assert.equal((await s.handler(s.upload(), s.env)).status, 404);
  assert.equal(s.bucket.objects.size, 0);
  assert.equal(s.calls.at(-1)?.name, "rollback_notebook_material_asset");
});

test("Extracted pages are counted as an additional artifact and become ready without recognition", async () => {
  const s = setup();
  await s.handler(s.upload(), s.env);
  const request = new Request(`https://example.test/api/notebook-materials?materialId=${ID}&part=pages`, { method: "PUT", body: JSON.stringify({ pages: [{ page: 1, text: "A free text layer", source: "text", status: "ready" }], outline: [] }) });
  const response = await s.handler(request, s.env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).material.status, "ready");
  assert.equal(s.calls.filter(call => call.name === "reserve_notebook_material_asset").length, 2);
  assert.equal(s.bucket.objects.size, 2);
});

test("Failed R2 deletion is never reported as success", async () => {
  const s = setup();
  s.bucket.failDelete = true;
  await s.bucket.put(materialObjectKey(USER, ID, "original", hash), bytes, { sha256: hash });
  const failure = await s.handler(s.request({ action: "delete", materialId: ID }), s.env);
  assert.equal(failure.status, 503);
  assert.equal(s.row.deleted_at, null);
  assert.equal(s.calls.some(call => call.name === "finish_notebook_material_delete"), false);
  s.bucket.failDelete = false;
  assert.equal((await s.handler(s.request({ action: "delete", materialId: ID }), s.env)).status, 200);
  assert.equal(s.row.deleted_at, created);
});

test("Downgraded materials are read-only, including every delete and move action", async () => {
  const s = setup({ writable: false });
  for (const body of [{ action: "delete", materialId: ID }, { action: "deleteNotebookMaterials", notebookId: BOOK }, { action: "moveNotebookMaterials", notebookId: BOOK, destinationId: "nb-other" }]) {
    const response = await s.handler(s.request(body), s.env);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).reason, "notebook_study_locked");
  }
  assert.equal(s.calls.some(call => call.name.startsWith("begin_") || call.name.startsWith("move_")), false);
});

test("No materials binding leaves old lifecycle paths untouched", async () => {
  const client = { from() { throw new Error("must_not_query_new_table"); }, rpc() { throw new Error("must_not_query_new_rpc"); } };
  await deleteNotebookMaterials(client as any, USER, undefined);
  assert.deepEqual(await maintainNotebookMaterials(client as any, undefined), { purgedAccounts: 0, cleanedMaterials: 0 });
});

test("Material migration only adds data and exposes all tables/functions to service_role", () => {
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8");
  for (const table of ["notebook_materials", "notebook_material_assets", "notebook_material_retention"]) {
    assert.ok(sql.includes(`create table if not exists public.${table}`));
    assert.ok(sql.includes(`alter table public.${table} enable row level security`));
  }
  assert.match(sql, /from public,anon,authenticated/);
  assert.match(sql, /grant execute on function[\s\S]+to service_role/);
  assert.doesNotMatch(sql, /grant[^;]+to (anon|authenticated)/);
  assert.doesNotMatch(sql, /security definer|drop table|truncate table/i);
  assert.match(sql, /sum\(a.byte_size\)/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /when public\.notebook_material_can_write\(excluded\.user_id\) then null/);
  assert.match(sql, /r\.access_lost_at<p_cutoff/);
});
