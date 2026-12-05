import test from "node:test";
import assert from "node:assert/strict";
import { createWrongBookImageHandler, wrongBookImagePath } from "../cloudflare/api/handlers/wrong-book-images.ts";

type ImageRow = { byte_size: number; reservation_key: string; status: "pending" | "ready" };

function fixture() {
  let row: ImageRow | null = null;
  let finalizeFails = false;
  let rollbacks = 0;
  let deletes = 0;
  const objects = new Map<string, Uint8Array>();
  const client: any = {
    from: (table: string) => {
      const query: any = { select: () => query, eq: () => query, not: () => query, limit: () => query, maybeSingle: async () => ({
        data: table === "admin_users" ? { user_id: "owner" }
          : table === "usage_entitlements" ? { user_id: "owner", plan_key: "max", unlocked: true, period_ends_at: "2099-01-01T00:00:00.000Z" }
          : null,
        error: null,
      }) };
      return query;
    },
    rpc: (name: string, args: any) => {
      if (name === "max_gift_project_entitlement") {
        return { abortSignal: async () => ({ data: null, error: null }) };
      }
      return (async () => {
        if (name === "reserve_wrong_book_image_upload") {
          if (row?.reservation_key === args.p_reservation_key) return { data: { ok: true, status: (row as ImageRow).status }, error: null };
          row = { byte_size: args.p_byte_size, reservation_key: args.p_reservation_key, status: "pending" };
          return { data: { ok: true, status: "pending" }, error: null };
        }
        if (name === "finalize_wrong_book_image_upload") {
          if (finalizeFails) return { data: null, error: new Error("database unavailable") };
          if (row !== null) (row as ImageRow).status = "ready";
          return { data: Boolean(row), error: null };
        }
        if (name === "rollback_wrong_book_image_upload") { rollbacks++; row = null; return { data: true, error: null }; }
        assert.fail(`unexpected RPC: ${name}`);
      })();
    },
  };
  const r2: any = {
    put: async (key: string, value: Uint8Array) => { objects.set(key, new Uint8Array(value)); return { key }; },
    head: async (key: string) => objects.has(key) ? { key } : null,
    get: async (key: string) => objects.has(key) ? { body: new Blob([new Uint8Array(objects.get(key)!)]).stream(), httpMetadata: { contentType: "image/jpeg" } } : null,
    delete: async (key: string) => { deletes++; objects.delete(key); },
  };
  const handler = createWrongBookImageHandler({
    getClient: () => client, requireUser: async () => ({ id: "owner" } as any),
    getMode: async () => "subscriptions" as any,
  });
  const env: any = { R2_WRONG_BOOK_IMAGES: r2 };
  const path = wrongBookImagePath("owner", "entry-1", "image-1");
  const upload = (value: string) => handler(new Request("https://test.example/api/image?entryId=entry-1&imageId=image-1", {
    method: "PUT", headers: { "content-type": "image/jpeg" }, body: value,
  }), env);
  const get = () => handler(new Request("https://test.example/api/image?entryId=entry-1&imageId=image-1"), env);
  return { upload, get, path, objects, row: () => row, deletes: () => deletes, rollbacks: () => rollbacks,
    failFinalize: (value: boolean) => { finalizeFails = value; } };
}

test("replacement finalize error keeps canonical R2 bytes and pending quota for retry", async () => {
  const f = fixture();
  const original = await f.upload("old-image");
  assert.equal(original.status, 200, await original.clone().text());
  assert.equal(f.row()?.status, "ready");
  f.failFinalize(true);
  const failed = await f.upload("new-image-longer");
  assert.equal(failed.status, 500, await failed.clone().text());
  assert.equal(f.row()?.status, "pending");
  assert.equal(f.row()?.byte_size, "new-image-longer".length);
  assert.equal(new TextDecoder().decode(f.objects.get(f.path)), "new-image-longer");
  assert.equal(f.deletes(), 0);
  assert.equal(f.rollbacks(), 0);
  assert.equal(await (await f.get()).text(), "new-image-longer");
  f.failFinalize(false);
  assert.equal((await f.upload("new-image-longer")).status, 200);
  assert.equal(f.row()?.status, "ready");
  assert.equal(f.row()?.byte_size, "new-image-longer".length);
  assert.equal(f.deletes(), 0);
  assert.equal(f.rollbacks(), 0);
});

test("first upload finalize error also retains object and pending quota", async () => {
  const f = fixture();
  f.failFinalize(true);
  const failed = await f.upload("first-image");
  assert.equal(failed.status, 500, await failed.clone().text());
  assert.equal(f.row()?.status, "pending");
  assert.equal(f.row()?.byte_size, "first-image".length);
  assert.equal(await (await f.get()).text(), "first-image");
  assert.equal(f.deletes(), 0);
  assert.equal(f.rollbacks(), 0);
});
