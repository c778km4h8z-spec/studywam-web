import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { storeMaterialAsset } from "../cloudflare/api/notebookStudy/materials.ts";
import { confirmedMaterialPut } from "../cloudflare/api/notebookStudy/storage.ts";
import { contentHash } from "../shared/conversationCloud.ts";

const owner = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222";
(globalThis as any).FixedLengthStream = class extends TransformStream { constructor(_n: number) { super(); } };

test("Late obsolete same-hash PUT remains counted and is reswept before its asset tombstone is removed", async () => {
  let release!: () => void, notify!: () => void;
  const blocked = new Promise<void>(r => { release = r; }), started = new Promise<void>(r => { notify = r; });
  const objects = new Map<string, any>(), assets = new Map<string, { status: string; bytes: number; deletingAt?: number }>();
  let first = true, clock = 1;
  const bucket: any = {
    async put(key: string, stream: ReadableStream, options: any) {
      if (first) { first = false; notify(); await blocked; }
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      objects.set(key, { size: bytes.length, checksums: { sha256: await crypto.subtle.digest("SHA-256", bytes) }, customMetadata: options.customMetadata, httpMetadata: options.httpMetadata });
      return { key };
    }, async head(key: string) { return objects.get(key) || null; }, async delete(key: string) { objects.delete(key); },
  };
  const row: any = { id, original_key: "original", pages_key: null, page_count: 1, status: "uploaded" };
  const client: any = { async rpc(name: string, args: any) {
    const key = args.p_object_key, asset = assets.get(key);
    if (name === "reserve_notebook_material_asset") {
      if (asset?.status === "deleting") return { data: { ok: false, reason: "conflict" }, error: null };
      if (!asset) assets.set(key, { status: "pending", bytes: args.p_byte_size });
      return { data: { ok: true, status: asset?.status || "pending" }, error: null };
    }
    if (name === "finalize_notebook_material_asset") {
      if (!asset || asset.status === "deleting") return { data: { ok: false, reason: asset ? "conflict" : "missing" }, error: null };
      if (row.pages_key && row.pages_key !== key && row.pages_key.split("/").at(-1) !== args.p_expected_pages_sha256) return { data: { ok: false, reason: "conflict" }, error: null };
      const old = row.pages_key; row.pages_key = key; asset.status = "ready";
      return { data: { ok: true, material: { ...row }, obsoleteKey: old !== key ? old : null }, error: null };
    }
    if (name === "claim_notebook_material_asset_cleanup" || name === "rollback_notebook_material_asset") {
      const allowed = Boolean(asset) && row.pages_key !== key;
      if (allowed) { if (asset!.status !== "deleting") asset!.deletingAt = clock; asset!.status = "deleting"; }
      return { data: allowed, error: null };
    }
    if (name === "finish_notebook_material_asset_cleanup") {
      const allowed = asset?.status === "deleting" && asset.deletingAt! < args.p_before && row.pages_key !== key;
      if (allowed) assets.delete(key);
      return { data: allowed, error: null };
    }
    throw Error(name);
  } };
  const b = new TextEncoder().encode("page B"), c = new TextEncoder().encode("page C");
  const bh = await contentHash(b), ch = await contentHash(c);
  const doc = (text: string) => ({ version: 1 as const, pages: [{ page: 1, text, source: "text" as const, status: "ready" as const }], outline: [] });
  const store = (bytes: Uint8Array<ArrayBuffer>, hash: string, text: string, expected?: string) => storeMaterialAsset(client, bucket, owner, row, "pages", new Blob([bytes]).stream(), bytes.length, hash, "application/json", doc(text), expected);
  const slow = store(b, bh, "B").then(() => null, e => ({ reason: e.reason, status: e.statusCode }));
  await started;
  await store(b, bh, "B");
  await store(c, ch, "C", bh);
  const bkey = [...assets.keys()].find(k => k.endsWith(bh))!;
  assert.equal(objects.has(bkey), false);
  assert.equal(assets.get(bkey)?.status, "deleting");
  assert.equal([...assets.values()].reduce((sum, a) => sum + a.bytes, 0), b.length + c.length);
  release();
  assert.deepEqual(await slow, { reason: "material_conflict", status: 409 });
  assert.equal(objects.has(bkey), false, "The late writer atomically claims then removes its own obsolete object");
  assert.equal(assets.has(bkey), true, "A potentially still-live writer's bytes remain counted");
  assert.equal(row.pages_key.endsWith(ch), true);
  await assert.rejects(store(b, bh, "B", ch), (e: any) => e.statusCode === 409);
  clock += 86_400_001;
  await bucket.delete(bkey);
  assert.equal((await client.rpc("finish_notebook_material_asset_cleanup", { p_object_key: bkey, p_before: clock - 86_400_000 })).data, true);
  assert.equal(assets.has(bkey), false);
  assert.equal([...assets.values()].reduce((sum, a) => sum + a.bytes, 0), c.length);
});

test("A stalled R2 promise times out without hanging or releasing uncertain metadata", async () => {
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
  const bucket: any = { put: () => new Promise(() => {}), head: async () => { throw Error("Must not reach confirmation"); } };
  await assert.rejects(confirmedMaterialPut(bucket, "unused", body, { byteSize: 6, sha256: "a".repeat(64), userId: owner, contentType: "application/pdf", deadlineMs: 15 }), (e: any) => e.reason === "material_upload_timed_out");
  await Promise.resolve();
  assert.equal(canceled, true);
});

test("Size validation cancels its still-open source and errors the R2 sink before releasing stream locks", async () => {
  for (const kind of ["long", "short"] as const) {
    let sourceCanceled = false, sourceClosed = false, sinkCanceled = false;
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(kind === "long" ? "too-long" : "short"));
      if (kind === "short") { sourceClosed = true; controller.close(); }
    }, cancel() { sourceCanceled = true; } });
    const bucket: any = { async put(_key: string, stream: ReadableStream) {
      try { for await (const _chunk of stream) {} }
      catch { sinkCanceled = true; throw Error("sink_aborted"); }
      return { key: "unused" };
    }, async head() { return null; } };
    await assert.rejects(confirmedMaterialPut(bucket, "unused", body, { byteSize: 6, sha256: "a".repeat(64), userId: owner, contentType: "application/pdf", deadlineMs: 20 }), (e: any) => e.statusCode === (kind === "long" ? 413 : 400));
    assert.equal(kind === "long" ? sourceCanceled : sourceClosed, true);
    assert.equal(sinkCanceled, true);
  }
});

test("Write-only SQL retains counted deletion assets and only deletes them after the late-write window", () => {
  const sql = readFileSync(new URL("../supabase_notebook_materials.sql", import.meta.url), "utf8");
  const fn = (name: string) => sql.split(`create or replace function public.${name}(`)[1]?.split("end; $$;")[0] || "";
  for (const name of ["rollback_notebook_material_asset", "claim_notebook_material_asset_cleanup"]) {
    assert.match(fn(name), /case when a.status='deleting' then a.updated_at else now\(\) end/);
    assert.doesNotMatch(fn(name), /delete from public.notebook_material_assets/);
  }
  assert.doesNotMatch(fn("finish_notebook_material_delete"), /delete from public.notebook_material_assets/);
  assert.match(fn("finish_notebook_material_delete"), /update public.notebook_material_assets a set status='deleting'/);
  assert.match(fn("finish_notebook_material_asset_cleanup"), /a.status='deleting' and a.updated_at<least\(p_before,now\(\)-interval '24 hours'\)/);
  assert.match(fn("finish_notebook_material_asset_cleanup"), /not exists\(select 1 from public.notebook_materials/);
  assert.match(sql, /finish_notebook_material_asset_cleanup\(uuid,uuid,text,timestamptz\)/);
});

test("The whole upload deadline prevents a late reserve response or stalled prior HEAD from starting an R2 PUT", async () => {
  for (const stalled of ["reserve", "head"] as const) {
    let release!: (value: any) => void, canceled = false, puts = 0;
    const blocked = new Promise<any>(resolve => { release = resolve; });
    const client: any = { rpc(name: string) {
      assert.equal(name, "reserve_notebook_material_asset");
      return stalled === "reserve" ? blocked : Promise.resolve({ data: { ok: true, status: "ready" }, error: null });
    } };
    const bucket: any = { head: () => blocked, async put() { puts++; return {}; } };
    const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
    await assert.rejects(storeMaterialAsset(client, bucket, owner, { id }, "original", body, 6, "a".repeat(64), "application/pdf", undefined, undefined, { deadlineMs: 15 }), (e: any) => e.reason === "material_upload_timed_out");
    assert.equal(canceled, true); assert.equal(puts, 0);
    release(stalled === "reserve" ? { data: { ok: true, status: "pending" }, error: null } : null);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(puts, 0, "An acknowledgement after the operation timed out cannot resurrect the old upload");
  }
});

test("An already elapsed wall clock cancels the body even before the timeout callback can run", async () => {
  const originalNow = Date.now; let clock = originalNow(), canceled = false, puts = 0;
  Date.now = () => clock;
  const client: any = { async rpc() { clock += 100; return { data: { ok: true, status: "pending" }, error: null }; } };
  const bucket: any = { async put() { puts++; return {}; } };
  const body = new ReadableStream<Uint8Array>({ cancel() { canceled = true; } });
  try {
    await assert.rejects(storeMaterialAsset(client, bucket, owner, { id }, "original", body, 6, "a".repeat(64), "application/pdf", undefined, undefined, { deadlineMs: 15 }), (cause: any) => cause.reason === "material_upload_timed_out");
    assert.equal(canceled, true); assert.equal(puts, 0);
  } finally { Date.now = originalNow; }
});
