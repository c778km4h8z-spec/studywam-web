import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createConversationHandler } from "../cloudflare/api/handlers/conversations.ts";
import { contentHash, conversationOperationId, stableJson } from "../shared/conversationCloud.ts";

export const alice = "00000000-0000-4000-8000-000000000001";
export const bob = "00000000-0000-4000-8000-000000000002";

/** The real conversation handler over real SQL (PGlite) and an in-memory R2, for teammates cloud tests. */
export async function teammatesCloudFixture(extraEnv: Record<string, unknown> = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); insert into auth.users values('${alice}'),('${bob}');`);
  await db.exec(await readFile(new URL("../supabase_conversations.sql", import.meta.url), "utf8"));
  const objects = new Map<string, any>();
  const r2: any = {
    put: async (key: string, bytes: Uint8Array, metadata: any) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
    head: async (key: string) => { const obj = objects.get(key); return obj ? { size: obj.bytes.length, ...obj } : null; },
    get: async (key: string) => { const obj = objects.get(key); return obj ? { ...obj, size: obj.bytes.length, body: new Blob([obj.bytes]).stream() } : null; },
  };
  const client: any = {
    from: () => {
      const filters: [string, any][] = []; let range: [number, number] | null = null;
      const execute = async (single: boolean) => {
        const result = await db.query<any>(`select * from study_conversations where ${filters.map(([k], i) => k.includes(" ") ? `${k} $${i + 1}` : `${k}=$${i + 1}`).join(" and ")} order by updated_at desc, conversation_id${range ? ` limit ${range[1] - range[0] + 1} offset ${range[0]}` : ""}`, filters.map(([, v]) => v));
        return { data: single ? result.rows[0] || null : result.rows, error: null };
      };
      const builder: any = { select: () => builder, eq: (k: string, v: any) => { filters.push([k, v]); return builder; },
        like: (k: string, v: string) => { filters.push([`${k} like`, v]); return builder; }, not: (k: string, _op: string, v: string) => { filters.push([`${k} not like`, v]); return builder; },
        order: () => builder, range: (a: number, b: number) => { range = [a, b]; return builder; }, maybeSingle: () => execute(true), then: (a: any, b: any) => execute(false).then(a, b) };
      return builder;
    },
    rpc: async (_name: string, p: any) => ({ data: (await db.query<any>("select commit_study_conversation($1,$2,$3,$4,$5,$6,$7) as receipt", [p.p_user_id, p.p_conversation_id, p.p_expected_revision, p.p_operation_id, p.p_content_hash, p.p_object_key, p.p_image_mode])).rows[0].receipt, error: null }),
  };
  const access = { writable: true, images: true };
  const handler = createConversationHandler({ getClient: () => client, requireUser: async request => ({ id: request.headers.get("x-test-user") === "alice" ? alice : request.headers.get("x-test-user") || alice } as any), access: async () => ({ ...access }) });
  const call = async (body: any, ownerId = alice) => {
    const response = await handler(new Request("https://app.test/api/conversations", { method: "POST", headers: { "x-test-user": ownerId }, body: JSON.stringify(body) }), { R2_CONVERSATIONS: r2, ...extraEnv } as any);
    return { status: response.status, body: await response.json() as any };
  };
  const put = async (id: string, document: any, expectedRevision = 0, ownerId = alice) =>
    call({ action: "teammates_put", conversationId: id, document, expectedRevision, operationId: await conversationOperationId(id, expectedRevision, await contentHash(stableJson(document))) }, ownerId);
  const upload = async (bytes: string, type = "image/jpeg") => {
    const hash = await contentHash(new TextEncoder().encode(bytes));
    const response = await handler(new Request(`https://app.test/api/conversations?asset=${hash}`, { method: "PUT", headers: { "x-test-user": alice, "Content-Type": type }, body: bytes }), { R2_CONVERSATIONS: r2 } as any);
    assert.equal(response.status, 200);
    return { hash, size: new TextEncoder().encode(bytes).length };
  };
  const asset = async (hash: string, blob?: Blob) => {
    const response = await handler(new Request(`https://app.test/api/conversations?asset=${hash}`, { method: blob ? "PUT" : "GET", headers: { "x-test-user": alice, ...(blob ? { "Content-Type": blob.type } : {}) }, ...(blob ? { body: blob } : {}) }), { R2_CONVERSATIONS: r2 } as any);
    if (!response.ok) throw Object.assign(new Error("asset request failed"), { status: response.status });
    return response;
  };
  /** As the browser client calls it: throws with status and reason when the response is not ok. */
  const request = async (body: any) => {
    const result = await call(body);
    if (result.status >= 400) throw Object.assign(new Error(result.body.error || "failed"), { status: result.status, reason: result.body.reason });
    return result.body;
  };
  const handle = (request: Request) => handler(request, { R2_CONVERSATIONS: r2 } as any);
  return { db, call, put, upload, access, asset, request, objects, handle };
}

