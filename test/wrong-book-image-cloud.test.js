import nodeTest from "node:test";
import assert from "node:assert/strict";
import { createWrongBookImageHandler as nativeFactory } from "../cloudflare/api/handlers/wrong-book-images.ts";
import { legacyFixtureAdapter } from "./worker-contract-adapter.ts";
import { wrongBookImagePath } from "../cloudflare/api/storage/wrong-book-image-storage.ts";
import {
  deleteWrongBookCloudEntry,
  retryWrongBookCloudDeletes,
  syncWrongBookCloudImages,
} from "../src/cloudWrongBookImages.ts";

for (const [runtime, createWrongBookImageHandler] of [
  ["Cloudflare", legacyFixtureAdapter(nativeFactory)],
]) {
const test = (name, run) => nodeTest(`${runtime}: ${name}`, run);

function event(body, { method = "POST", headers = {}, query = "" } = {}) {
  return {
    httpMethod: method,
    body: method === "GET" ? null : typeof body === "string" ? body : JSON.stringify(body),
    headers,
    url: `https://candidate.example/api/fixture${query ? `?${query}` : ""}`,
  };
}

function responseBody(response) {
  return JSON.parse(response.body);
}

function createMemoryR2({ failPut = false } = {}) {
  const objects = new Map();
  return {
    objects,
    async put(key, value, options) {
      if (failPut) throw new Error("r2 unavailable");
      const bytes = value instanceof Uint8Array
        ? new Uint8Array(value)
        : new Uint8Array(await new Response(value).arrayBuffer());
      objects.set(key, {
        bytes,
        contentType: options?.httpMetadata?.contentType,
        etag: `etag-${key}`,
      });
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { etag: object.etag } : null;
    },
    async get(key) {
      const object = objects.get(key);
      return object
        ? {
          body: new Blob([object.bytes], { type: object.contentType }).stream(),
          httpMetadata: { contentType: object.contentType },
          etag: object.etag,
        }
        : null;
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    async list() {
      return { objects: [], truncated: false };
    },
  };
}

function createClient({
  planKey = "free",
  unlocked = false,
  admin = false,
  pendingPlanKey = null,
  supabaseRemoveNotFound = false,
} = {}) {
  const files = new Map();
  const removed = [];
  const objects = [];
  const uploads = [];
  return {
    files,
    removed,
    objects,
    uploads,
    from(table) {
      let userId = "";
      const filters = {};
      const query = {
        select() { return this; },
        eq(column, value) { filters[column] = value; userId = value; return this; },
        not() { return this; },
        limit() { return this; },
        range() { return this; },
        then(resolve, reject) {
          const data = table === "wrong_book_image_objects"
            ? objects.filter((row) => Object.entries(filters).every(([key, value]) => row[key] === value))
            : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
        async maybeSingle() {
          if (table === "admin_users") {
            return { data: admin ? { user_id: userId } : null, error: null };
          }
          if (table === "payment_orders") {
            return {
              data: pendingPlanKey
                ? {
                    order_id: "pending-image-order",
                    status: "pending_review",
                    payment_kind: "new",
                    advance_tier: "new",
                    expires_at: "2099-01-01T00:00:00.000Z",
                    plan_key: pendingPlanKey,
                  }
                : null,
              error: null,
            };
          }
          return {
            data: {
              user_id: userId,
              plan_key: planKey,
              unlocked,
              period_ends_at: "2026-10-08T00:00:00.000Z",
            },
            error: null,
          };
        },
      };
      return query;
    },
    rpc(name, args) {
      // Free rows ask for a gift projection. The caller uses .abortSignal(), so this cannot be a bare promise.
      if (name === "max_gift_project_entitlement") {
        return {
          abortSignal: async () => ({
            data: {
              user_id: args.p_user,
              plan_key: planKey,
              unlocked,
              period_ends_at: "2026-10-08T00:00:00.000Z",
            },
            error: null,
          }),
        };
      }
      return (async () => {
        if (name === "reserve_wrong_book_image_upload") {
          const existing = objects.find((row) => row.user_id === args.p_user_id
            && row.entry_id === args.p_entry_id && row.image_id === args.p_image_id);
          if (existing?.reservation_key === args.p_reservation_key) {
            return { data: { ok: true, status: existing.status }, error: null };
          }
          if (existing) Object.assign(existing, {
            object_path: args.p_object_path, byte_size: args.p_byte_size,
            reservation_key: args.p_reservation_key, status: "pending",
          });
          else objects.push({
            user_id: args.p_user_id, entry_id: args.p_entry_id, image_id: args.p_image_id,
            object_path: args.p_object_path, byte_size: args.p_byte_size,
            reservation_key: args.p_reservation_key, status: "pending",
          });
          return { data: { ok: true, status: "pending" }, error: null };
        }
        if (name === "finalize_wrong_book_image_upload") {
          const row = objects.find((item) => item.user_id === args.p_user_id
            && item.reservation_key === args.p_reservation_key);
          if (row) row.status = "ready";
          return { data: Boolean(row), error: null };
        }
        if (name === "rollback_wrong_book_image_upload") {
          const index = objects.findIndex((item) => item.user_id === args.p_user_id
            && item.reservation_key === args.p_reservation_key);
          if (index >= 0) objects.splice(index, 1);
          return { data: index >= 0, error: null };
        }
        if (name === "delete_wrong_book_image_entry") {
          const before = objects.length;
          for (let i = objects.length - 1; i >= 0; i -= 1) {
            if (objects[i].user_id === args.p_user_id && objects[i].entry_id === args.p_entry_id) objects.splice(i, 1);
          }
          return { data: before - objects.length, error: null };
        }
        if (name === "clear_wrong_book_image_usage") {
          objects.length = 0;
          return { data: true, error: null };
        }
        return { data: null, error: null };
      })();
    },
    storage: {
      from() {
        return {
          async upload(path, bytes) {
            uploads.push(path);
            files.set(path, new Blob([bytes], { type: "image/jpeg" }));
            return { data: { path }, error: null };
          },
          async createSignedUrl(path, expiresIn) {
            return files.has(path)
              ? { data: { signedUrl: `https://storage.test/${path}?ttl=${expiresIn}` }, error: null }
              : { data: null, error: { message: "Object not found" } };
          },
          async createSignedUrls(paths, expiresIn) {
            return {
              data: paths.map((path) =>
                files.has(path)
                  ? { error: null, path, signedUrl: `https://storage.test/${path}?ttl=${expiresIn}` }
                  : { error: "Object not found", path, signedUrl: null },
              ),
              error: null,
            };
          },
          async list(prefix, { limit, offset }) {
            const names = [...files.keys()]
              .filter((path) => path.startsWith(`${prefix}/`))
              .map((path) => ({ name: path.slice(prefix.length + 1) }))
              .slice(offset, offset + limit);
            return { data: names, error: null };
          },
          async remove(paths) {
            removed.push(...paths);
            const hasMissingPath = paths.some((path) => !files.has(path));
            paths.forEach((path) => files.delete(path));
            return {
              data: paths,
              error: supabaseRemoveNotFound && hasMissingPath
                ? { message: "Object not found" }
                : null,
            };
          },
        };
      },
    },
  };
}

function handler(client, mode = "subscriptions", env = {}, userId = "owner") {
  return createWrongBookImageHandler({
    getClient: () => client,
    requireUser: async () => ({ id: userId }),
    getMode: async () => mode,
    now: () => new Date("2026-09-08T00:00:00.000Z"),
    env,
  });
}

test("Pro 可上传并恢复自己错题本的 JPEG 云端副本", async () => {
  const client = createClient({ planKey: "pro" });
  const r2 = runtime === "Cloudflare" ? createMemoryR2() : null;
  const run = handler(client, "subscriptions", r2 ? { R2_WRONG_BOOK_IMAGES: r2 } : {});
  const dataUrl = `data:image/jpeg;base64,${Buffer.from("jpeg-data").toString("base64")}`;
  const uploaded = await run(event({ action: "upload", entryId: "entry-1", imageId: "image-1", dataUrl }));
  assert.equal(uploaded.statusCode, 200);
  const objectPath = wrongBookImagePath("owner", "entry-1", "image-1");
  if (runtime === "Cloudflare") {
    assert.ok(r2.objects.has(objectPath));
    assert.deepEqual(client.uploads, []);
  } else {
    assert.ok(client.files.has(objectPath));
  }

  const downloaded = responseBody(await run(event({
    action: "download",
    entryId: "entry-1",
    imageIds: ["image-1"],
  })));
  // 恢复返回的是短时效签名 URL，不再把图片字节塞进函数响应。
  assert.equal(downloaded.images.length, 1);
  assert.equal(downloaded.images[0].imageId, "image-1");
  if (runtime === "Cloudflare") {
    assert.match(downloaded.images[0].url, /^\/api\/fixture\?/);
  } else {
    assert.match(downloaded.images[0].url, /^https:\/\/storage\.test\//);
  }
  assert.equal(downloaded.expiresIn, 300);

  // 云端缺的那张跳过即可，不能让整次恢复失败。
  const partial = responseBody(await run(event({
    action: "download",
    entryId: "entry-1",
    imageIds: ["image-1", "image-missing"],
  })));
  assert.deepEqual(partial.images.map((image) => image.imageId), ["image-1"]);
});

test("Cloudflare candidate 只写入 R2，R2 故障时 fail-closed 且不写 Supabase", async () => {
  if (runtime !== "Cloudflare") return;
  const r2 = createMemoryR2();
  const client = createClient({ planKey: "pro" });
  const run = handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 });
  const uploaded = await run(event("jpeg-data", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    query: "entryId=entry-1&imageId=image-1",
  }));
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  assert.ok(r2.objects.has(wrongBookImagePath("owner", "entry-1", "image-1")));
  assert.equal(r2.objects.size, 1);
  assert.equal(client.files.size, 0);
  assert.deepEqual(client.uploads, []);

  const downloaded = responseBody(await run(event({
    action: "download",
    entryId: "entry-1",
    imageIds: ["image-1"],
  })));
  assert.match(downloaded.images[0].url, /^\/api\/fixture\?/);
  const imageResponse = await run(event(null, {
    method: "GET",
    query: "entryId=entry-1&imageId=image-1",
  }));
  assert.equal(imageResponse.statusCode, 200);
  assert.equal(await new Response(imageResponse.body).text(), "jpeg-data");

  const failingR2 = createMemoryR2({ failPut: true });
  const fallbackClient = createClient({ planKey: "pro" });
  const fallbackRun = handler(fallbackClient, "subscriptions", { R2_WRONG_BOOK_IMAGES: failingR2 });
  const fallback = await fallbackRun(event("jpeg-data", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    query: "entryId=entry-1&imageId=image-1",
  }));
  assert.equal(fallback.statusCode, 503, fallback.body);
  assert.deepEqual(responseBody(fallback), {
    error: "文件存储暂不可用，请稍后重试",
    reason: "r2_write_failed",
  });
  assert.equal(fallbackClient.files.size, 0);
  assert.deepEqual(fallbackClient.uploads, []);
  assert.equal(fallbackClient.objects.length, 0, "R2 失败后必须回滚 reservation");

  const missingBindingClient = createClient({ planKey: "pro" });
  const missingBinding = await handler(missingBindingClient, "subscriptions", {})(event("jpeg-data", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    query: "entryId=entry-1&imageId=image-missing-binding",
  }));
  assert.equal(missingBinding.statusCode, 503, missingBinding.body);
  assert.deepEqual(responseBody(missingBinding), {
    error: "文件存储暂不可用，请稍后重试",
    reason: "r2_write_failed",
  });
  assert.equal(missingBindingClient.files.size, 0);
  assert.deepEqual(missingBindingClient.uploads, []);
  assert.equal(missingBindingClient.objects.length, 0);
});

test("Cloudflare candidate 超大的流式请求体在上限处被中止，不会读完整个请求体", async () => {
  if (runtime !== "Cloudflare") return;
  const r2 = createMemoryR2();
  const client = createClient({ planKey: "pro" });
  const chunk = new Uint8Array(256 * 1024);
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled > 1000) { controller.close(); return; }
      controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  });
  const request = new Request("https://candidate.example/api/fixture?entryId=entry-big&imageId=image-big", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    body: stream,
    duplex: "half",
  });
  const response = await nativeFactory({
    getClient: () => client,
    requireUser: async () => ({ id: "owner" }),
    getMode: async () => "subscriptions",
    now: () => new Date("2026-09-08T00:00:00.000Z"),
  })(request, { R2_WRONG_BOOK_IMAGES: r2 });
  assert.equal(response.status, 413, await response.clone().text());
  assert.equal((await response.json()).reason, "image_too_large");
  assert.ok(cancelled, "超限后必须取消读取");
  assert.ok(pulled < 20, `只应读到上限附近，实际拉取 ${pulled} 块`);
  assert.equal(r2.objects.size, 0);
  assert.equal(client.objects.length, 0);
});

test("Cloudflare candidate finalize 返回 false 时回 503，且不删除 R2 对象", async () => {
  if (runtime !== "Cloudflare") return;
  const r2 = createMemoryR2();
  const deleted = [];
  const originalDelete = r2.delete;
  r2.delete = async (keys) => { deleted.push(keys); return originalDelete(keys); };
  const client = createClient({ planKey: "pro" });
  const originalRpc = client.rpc.bind(client);
  const rpcNames = [];
  client.rpc = async (name, args) => {
    rpcNames.push(name);
    if (name === "finalize_wrong_book_image_upload") return { data: false, error: null };
    return originalRpc(name, args);
  };
  const response = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 })(event("jpeg-data", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    query: "entryId=entry-unconfirmed&imageId=image-unconfirmed",
  }));
  assert.equal(response.statusCode, 503, response.body);
  assert.equal(responseBody(response).reason, "wrong_book_image_unconfirmed");
  assert.ok(r2.objects.has(wrongBookImagePath("owner", "entry-unconfirmed", "image-unconfirmed")));
  assert.deepEqual(deleted, []);
  assert.ok(!rpcNames.includes("rollback_wrong_book_image_upload"));
});

test("Cloudflare candidate 不会把缺失 R2 对象的 ready metadata 当成上传成功", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "pro" });
  const r2 = createMemoryR2();
  const path = wrongBookImagePath("owner", "entry-stale", "image-stale");
  const bytes = Buffer.from("jpeg-data");
  const prefix = Buffer.from("owner:entry-stale:image-stale:");
  const reservationKey = `wrong-book:${await crypto.subtle.digest("SHA-256", Buffer.concat([prefix, bytes]))
    .then((digest) => Buffer.from(digest).toString("hex"))}`;
  client.objects.push({
    user_id: "owner",
    entry_id: "entry-stale",
    image_id: "image-stale",
    object_path: path,
    byte_size: bytes.length,
    reservation_key: reservationKey,
    status: "ready",
  });

  const response = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 })(event(bytes.toString(), {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    query: "entryId=entry-stale&imageId=image-stale",
  }));

  assert.equal(response.statusCode, 200, response.body);
  assert.ok(r2.objects.has(path), "ready metadata 缺少实体时必须重新写入 R2");
  assert.equal(client.objects[0].status, "ready");
  assert.deepEqual(client.uploads, []);
});

test("Cloudflare candidate R2 miss 仍返回 legacy Supabase signed URL", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "pro" });
  const path = wrongBookImagePath("owner", "entry-legacy", "image-legacy");
  client.files.set(path, new Blob(["legacy-jpeg"], { type: "image/jpeg" }));
  const r2 = createMemoryR2();
  const run = handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 });

  const downloaded = responseBody(await run(event({
    action: "download",
    entryId: "entry-legacy",
    imageIds: ["image-legacy"],
  })));
  assert.match(downloaded.images[0].url, /^https:\/\/storage\.test\//);

  const served = await run(event(null, {
    method: "GET",
    query: "entryId=entry-legacy&imageId=image-legacy",
  }));
  assert.equal(served.statusCode, 302);
  assert.match(served.headers.location, /^https:\/\/storage\.test\//);
});

test("Cloudflare candidate 不会把另一账号的 R2 或 legacy 图片返回给当前用户", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "pro" });
  const foreignPath = wrongBookImagePath("foreign-account", "entry-1", "image-1");
  client.files.set(foreignPath, new Blob(["foreign-legacy"], { type: "image/jpeg" }));
  const r2 = createMemoryR2();
  r2.objects.set(foreignPath, {
    bytes: new TextEncoder().encode("foreign-r2"),
    contentType: "image/jpeg",
    etag: `etag-${foreignPath}`,
  });

  const response = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 }, "owner-account")(event(null, {
    method: "GET",
    query: "entryId=entry-1&imageId=image-1",
  }));
  assert.notEqual(response.statusCode, 200);
  assert.equal(response.headers.location, undefined);
  assert.ok(r2.objects.has(foreignPath));
  assert.ok(client.files.has(foreignPath));
});

test("Cloudflare candidate 删除 R2-only、Supabase-only 和双写对象都保持幂等", async () => {
  if (runtime !== "Cloudflare") return;
  for (const provider of ["r2-only", "supabase-only", "both"]) {
    const client = createClient({
      planKey: "free",
      supabaseRemoveNotFound: provider === "r2-only",
    });
    const r2 = createMemoryR2();
    const path = wrongBookImagePath("owner", `entry-${provider}`, "image-a");
    client.objects.push({
      user_id: "owner",
      entry_id: `entry-${provider}`,
      image_id: "image-a",
      object_path: path,
    });
    if (provider !== "r2-only") client.files.set(path, new Blob(["supabase"]));
    if (provider !== "supabase-only") {
      r2.objects.set(path, {
        bytes: new TextEncoder().encode("r2"),
        contentType: "image/jpeg",
        etag: `etag-${path}`,
      });
    }

    const result = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 })(event({
      action: "deleteEntry",
      entryId: `entry-${provider}`,
    }));
    assert.equal(result.statusCode, 200, `${provider}: ${result.body}`);
    assert.equal(responseBody(result).deleted, 1);
    assert.equal(r2.objects.has(path), false);
    assert.equal(client.files.has(path), false);
  }
});

test("Cloudflare candidate 删除没有 metadata 的 legacy Supabase 图片", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "free" });
  const r2 = createMemoryR2();
  const path = wrongBookImagePath("owner", "entry-legacy-unindexed", "image-a");
  client.files.set(path, new Blob(["legacy"]));

  const result = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 })(event({
    action: "deleteEntry",
    entryId: "entry-legacy-unindexed",
  }));

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(responseBody(result).deleted, 1);
  assert.equal(client.files.has(path), false);
  assert.equal(client.objects.length, 0);
});

test("Cloudflare candidate 删除 legacy 图片时只列举当前账号目录", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "free" });
  const r2 = createMemoryR2();
  const foreignPath = wrongBookImagePath("foreign-account", "entry-shared", "image-a");
  client.files.set(foreignPath, new Blob(["foreign-legacy"]));

  const result = await handler(
    client,
    "subscriptions",
    { R2_WRONG_BOOK_IMAGES: r2 },
    "owner-account",
  )(event({ action: "deleteEntry", entryId: "entry-shared" }));

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(responseBody(result).deleted, 0);
  assert.equal(client.files.has(foreignPath), true);
});

test("Cloudflare candidate R2 delete failure 仍尝试 legacy 删除且保留 ownership metadata", async () => {
  if (runtime !== "Cloudflare") return;
  const client = createClient({ planKey: "free" });
  const path = wrongBookImagePath("owner", "entry-delete-failure", "image-a");
  client.files.set(path, new Blob(["legacy"]));
  client.objects.push({
    user_id: "owner",
    entry_id: "entry-delete-failure",
    image_id: "image-a",
    object_path: path,
  });
  const r2 = createMemoryR2();
  r2.delete = async () => { throw new Error("r2 unavailable"); };
  const result = await handler(client, "subscriptions", { R2_WRONG_BOOK_IMAGES: r2 })(event({
    action: "deleteEntry",
    entryId: "entry-delete-failure",
  }));
  assert.equal(result.statusCode, 500);
  assert.equal(client.files.has(path), false, "legacy provider 仍应被尝试删除");
  assert.equal(client.objects.length, 1, "任一 provider 失败时不能提前删除 metadata");
});

test("pending Pro 的错题图片云空间跟随 effective entitlement 开放", async () => {
  const client = createClient({ pendingPlanKey: "pro" });
  const run = handler(
    client,
    "subscriptions",
    runtime === "Cloudflare" ? { R2_WRONG_BOOK_IMAGES: createMemoryR2() } : {},
  );
  const result = await run(event({
    action: "upload",
    entryId: "entry-pending",
    imageId: "image-pending",
    dataUrl: "data:image/jpeg;base64,YQ==",
  }));

  assert.equal(result.statusCode, 200, result.body);
});

test("订阅模式的普通免费和 Plus 账号不能上传", async () => {
  for (const [planKey, mode] of [["free", "subscriptions"], ["plus", "subscriptions"]]) {
    const result = await handler(createClient({ planKey }), mode)(event({
      action: "upload",
      entryId: "entry-1",
      imageId: "image-1",
      dataUrl: "data:image/jpeg;base64,YQ==",
    }));
    assert.equal(result.statusCode, 403);
    assert.equal(responseBody(result).reason, "wrong_book_image_cloud_plan_required");
  }
});

test("内测模式的普通免费账号可以上传错题图片", async () => {
  const result = await handler(
    createClient({ planKey: "free" }),
    "all_free",
    runtime === "Cloudflare" ? { R2_WRONG_BOOK_IMAGES: createMemoryR2() } : {},
  )(event({ action: "upload", entryId: "entry-1", imageId: "image-1", dataUrl: "data:image/jpeg;base64,YQ==" }));
  assert.equal(result.statusCode, 200, result.body);
});

test("管理员和永久权益账号在公测模式也可以使用图片云空间", async () => {
  for (const client of [createClient({ admin: true }), createClient({ unlocked: true })]) {
    const result = await handler(
      client,
      "all_free",
      runtime === "Cloudflare" ? { R2_WRONG_BOOK_IMAGES: createMemoryR2() } : {},
    )(event({
      action: "upload",
      entryId: "entry-1",
      imageId: "image-1",
      dataUrl: "data:image/jpeg;base64,YQ==",
    }));
    assert.equal(result.statusCode, 200);
  }
});

test("删除错题会删除该题全部云端图片，套餐到期后仍允许删除", async () => {
  const client = createClient({ planKey: "free" });
  client.files.set("owner/entry-1--image-a.jpg", new Blob(["a"]));
  client.files.set("owner/entry-1--image-b.jpg", new Blob(["b"]));
  client.files.set("owner/entry-2--image-c.jpg", new Blob(["c"]));
  client.objects.push(
    { user_id: "owner", entry_id: "entry-1", image_id: "image-a", object_path: "owner/entry-1--image-a.jpg" },
    { user_id: "owner", entry_id: "entry-1", image_id: "image-b", object_path: "owner/entry-1--image-b.jpg" },
    { user_id: "owner", entry_id: "entry-2", image_id: "image-c", object_path: "owner/entry-2--image-c.jpg" },
  );
  const result = responseBody(await handler(client)(event({ action: "deleteEntry", entryId: "entry-1" })));
  assert.equal(result.deleted, 2);
  assert.deepEqual(client.removed.sort(), [
    "owner/entry-1--image-a.jpg",
    "owner/entry-1--image-b.jpg",
  ]);
  assert.ok(client.files.has("owner/entry-2--image-c.jpg"));
});

test("断网删除会排队，恢复网络后自动补删并清理本地同步记录", async () => {
  const values = new Map([
    ["studywam-wrong-book-cloud-images-v1:owner", JSON.stringify({
      "entry-1:image-a": "100:now",
      "entry-2:image-b": "200:now",
    })],
  ]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const failed = await deleteWrongBookCloudEntry("owner", "entry-1", {
    accessToken: "token",
    fetchImpl: async () => { throw new TypeError("offline"); },
  }, storage);
  assert.equal(failed, false);
  assert.deepEqual(
    JSON.parse(values.get("studywam-wrong-book-cloud-image-deletes-v1:owner")),
    ["entry-1"],
  );

  const requests = [];
  const retried = await retryWrongBookCloudDeletes("owner", {
    accessToken: "token",
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, deleted: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  }, storage);
  assert.deepEqual(retried, { retried: 1, remaining: 0 });
  assert.deepEqual(requests, [{ action: "deleteEntry", entryId: "entry-1" }]);
  assert.deepEqual(JSON.parse(values.get("studywam-wrong-book-cloud-image-deletes-v1:owner")), []);
  assert.deepEqual(JSON.parse(values.get("studywam-wrong-book-cloud-images-v1:owner")), {
    "entry-2:image-b": "200:now",
  });
});

test("错题图片同步 teardown 后，迟到的旧响应不会保存图片或 manifest", async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  let resolveRequest;
  let requestStarted;
  const started = new Promise((resolve) => {
    requestStarted = resolve;
  });
  const controller = new AbortController();
  let savedImages = 0;
  const run = syncWrongBookCloudImages({
    userId: "owner-a",
    entries: [{ id: "entry-a", imageIds: ["image-a"] }],
    getImage: async () => null,
    saveImage: async () => {
      savedImages += 1;
    },
    options: {
      accessToken: "token-a",
      signal: controller.signal,
      fetchImpl: async () => {
        requestStarted();
        return new Promise((resolve) => {
          resolveRequest = () => resolve(new Response(JSON.stringify({
            images: [{ imageId: "image-a", url: "https://storage.test/image-a" }],
          }), { status: 200 }));
        });
      },
    },
    storage,
  });

  await started;
  controller.abort();
  await assert.rejects(run);
  resolveRequest();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(savedImages, 0);
  assert.equal(values.get("studywam-wrong-book-cloud-images-v1:owner-a"), "{}");
});

}
