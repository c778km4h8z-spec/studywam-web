import test from "node:test";
import assert from "node:assert/strict";
import {
  createR2PaymentProofStorage,
  verifyPaymentProofUrl,
} from "../cloudflare/api/storage/payment-proof-storage.ts";
import { createManualPaymentRequestHandler } from "../cloudflare/api/handlers/billing-admin.ts";
import { handlePaymentProofRequest } from "../cloudflare/api/handlers/payment-proof.ts";
import { putPrivateR2Object } from "../cloudflare/api/storage/r2.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";

class MemoryR2 {
  objects = new Map<string, {
    bytes: Uint8Array;
    contentType: string;
    customMetadata: Record<string, string>;
  }>();

  async put(key: string, value: Uint8Array, options: any = {}) {
    this.objects.set(key, {
      bytes: new Uint8Array(value),
      contentType: options.httpMetadata?.contentType || "application/octet-stream",
      customMetadata: options.customMetadata || {},
    });
  }

  async head(key: string) {
    return this.objects.has(key) ? { etag: `etag-${key}` } : null;
  }

  async get(key: string) {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      body: new Response(object.bytes.buffer as ArrayBuffer).body!,
      httpMetadata: { contentType: object.contentType },
      customMetadata: object.customMetadata,
      etag: `etag-${key}`,
    };
  }

  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }

  async list() {
    return { objects: [], truncated: false };
  }
}

test("R2 private object metadata records account, kind, size, and SHA-256", async () => {
  const r2 = new MemoryR2();
  const bytes = new TextEncoder().encode("studywam-image");
  const result = await putPrivateR2Object(r2 as any, "account-a/entry-a--image-a.jpg", bytes, {
    accountId: "account-a",
    contentType: "image/jpeg",
    kind: "wrong-book-image",
  });
  const object = r2.objects.get(result.key);
  assert.ok(object);
  assert.equal(object.customMetadata.account_id, "account-a");
  assert.equal(object.customMetadata.kind, "wrong-book-image");
  assert.equal(object.customMetadata.byte_size, String(bytes.byteLength));
  assert.equal(object.customMetadata.sha256, result.sha256);
});

test("candidate payment proof storage uses signed authorized R2 reads and deletes both providers", async () => {
  const r2 = new MemoryR2();
  const supabaseCalls: string[] = [];
  const client = {
    storage: {
      from() {
        return {
          async upload() {
            supabaseCalls.push("upload");
            return { error: null };
          },
          async createSignedUrl() {
            supabaseCalls.push("signed-url");
            return { data: { signedUrl: "https://supabase.example/signed" }, error: null };
          },
          async remove() {
            supabaseCalls.push("remove");
            return { error: null };
          },
        };
      },
    },
  };
  const env: CloudflareEnv = {
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: r2 as any,
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
  };
  const storage = createR2PaymentProofStorage(env, client as any)!;
  const path = await storage.upload({
    userId: "account-a",
    orderId: "order-a",
    bytes: new TextEncoder().encode("proof"),
    contentType: "image/jpeg",
  });
  assert.equal(path, "account-a/order-a");
  assert.ok(r2.objects.has(path));
  assert.deepEqual(supabaseCalls, []);

  const url = await storage.createUrl(path);
  const parsed = new URL(`https://candidate.example${url}`);
  assert.equal(parsed.pathname, "/api/manual-payment-proof");
  assert.equal(parsed.searchParams.get("path"), path);
  assert.equal(await verifyPaymentProofUrl({
    path,
    expiresAt: Number(parsed.searchParams.get("exp")),
    signature: String(parsed.searchParams.get("sig")),
    secret: "candidate-proof-secret",
  }), true);
  assert.equal(await verifyPaymentProofUrl({
    path,
    expiresAt: Number(parsed.searchParams.get("exp")),
    signature: String(parsed.searchParams.get("sig")),
    secret: "wrong-secret",
  }), false);

  const served = await handlePaymentProofRequest(
    new Request(`https://candidate.example${url}`),
    env,
  );
  assert.equal(served.status, 200);
  assert.equal(await served.text(), "proof");
  const denied = await handlePaymentProofRequest(
    new Request("https://candidate.example/api/manual-payment-proof?path=account-a%2Forder-a&exp=9999999999&sig=bad"),
    env,
  );
  assert.equal(denied.status, 403);

  await storage.delete(path);
  assert.equal(r2.objects.has(path), false);
  assert.deepEqual(supabaseCalls, ["remove"]);
});

test("R2 payment proof read miss continues to the legacy Supabase signed URL", async () => {
  const r2 = new MemoryR2();
  const calls: string[] = [];
  const client = {
    storage: {
      from() {
        return {
          async createSignedUrl(path: string, expiresIn: number) {
            calls.push(`${path}:${expiresIn}`);
            return { data: { signedUrl: "https://supabase.example/legacy-proof" }, error: null };
          },
          async remove() { return { error: null }; },
        };
      },
    },
  };
  const storage = createR2PaymentProofStorage({
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: r2 as any,
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
  }, client as any);

  assert.equal(await storage.createUrl("account-a/order-a"), "https://supabase.example/legacy-proof");
  assert.deepEqual(calls, ["account-a/order-a:300"]);
});

test("R2 payment proof write failure returns retryable error and never writes Supabase", async () => {
  const r2 = new MemoryR2();
  r2.put = async () => { throw new Error("r2 unavailable"); };
  const calls: string[] = [];
  const client = {
    storage: {
      from() {
        return {
          async upload(path: string) {
            calls.push(path);
            return { error: null };
          },
          async createSignedUrl() { return { data: { signedUrl: "https://supabase.example/signed" }, error: null }; },
          async remove() { return { error: null }; },
        };
      },
    },
  };
  const storage = createR2PaymentProofStorage({
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: r2 as any,
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
  }, client as any);
  await assert.rejects(
    storage.upload({
      userId: "account-a",
      orderId: "order-a",
      bytes: new TextEncoder().encode("proof"),
      contentType: "image/jpeg",
    }),
    (error: any) => {
      assert.equal(error.statusCode, 503);
      assert.equal(error.reason, "r2_write_failed");
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.deepEqual(calls, []);
});

test("R2-only payment proof write rejects a missing R2 binding without writing Supabase", async () => {
  const calls: string[] = [];
  const client = {
    storage: {
      from() {
        return {
          async upload(path: string) {
            calls.push(path);
            return { error: null };
          },
        };
      },
    },
  };
  const storage = createR2PaymentProofStorage({
    ASSETS: { fetch: async () => new Response("asset") },
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
  }, client as any);

  await assert.rejects(
    storage.upload({
      userId: "account-a",
      orderId: "order-a",
      bytes: new TextEncoder().encode("proof"),
      contentType: "image/jpeg",
    }),
    (error: any) => {
      assert.equal(error.statusCode, 503);
      assert.equal(error.reason, "r2_write_failed");
      assert.equal(error.retryable, true);
      return true;
    },
  );
  assert.deepEqual(calls, []);
});

test("candidate manual payment attachProof fails with r2_write_failed and does not register or write legacy proof", async () => {
  const uploads: string[] = [];
  const rpcCalls: string[] = [];
  const orderId = "MSC-260913-ABC234";
  const userId = "account-a";
  const client = {
    from(table: string) {
      assert.equal(table, "payment_orders");
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return {
            data: {
              order_id: orderId,
              user_id: userId,
              status: "created",
              amount_cents: 990,
              currency: "CNY",
              proof_path: null,
            },
            error: null,
          };
        },
      };
    },
    async rpc(name: string) {
      rpcCalls.push(name);
      return { data: null, error: null };
    },
    storage: {
      from() {
        return {
          async upload(path: string) {
            uploads.push(path);
            return { error: null };
          },
          async remove() { return { error: null }; },
        };
      },
    },
  };
  const env: CloudflareEnv = {
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: {
      async put() { throw new Error("r2 unavailable"); },
    } as any,
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
  };
  const handler = createManualPaymentRequestHandler({
    getClient: () => client as any,
    requireUser: async () => ({ id: userId }),
    getClaimSecret: () => "candidate-proof-secret",
  });
  const response = await handler(new Request("https://candidate.example/api/manual-payment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "attachProof",
      orderId,
      operationId: "attach-proof-r2-failure",
      proofDataUrl: `data:image/jpeg;base64,${Buffer.from("proof").toString("base64")}`,
    }),
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "文件存储暂不可用，请稍后重试",
    reason: "r2_write_failed",
  });
  assert.deepEqual(uploads, []);
  assert.deepEqual(rpcCalls, []);
});

test("payment proof delete tolerates R2-only, Supabase-only, and both provider objects", async () => {
  const path = "account-a/order-a";
  for (const provider of ["r2-only", "supabase-only", "both"]) {
    const r2 = new MemoryR2();
    if (provider !== "supabase-only") {
      await r2.put(path, new TextEncoder().encode("proof"), {
        httpMetadata: { contentType: "image/jpeg" },
      });
    }
    let supabasePresent = provider !== "r2-only";
    let removeCalls = 0;
    const client = {
      storage: {
        from() {
          return {
            async remove() {
              removeCalls += 1;
              if (!supabasePresent) return { error: { message: "Object not found" } };
              supabasePresent = false;
              return { error: null };
            },
          };
        },
      },
    };
    const storage = createR2PaymentProofStorage({
      ASSETS: { fetch: async () => new Response("asset") },
      R2_PAYMENT_PROOFS: r2 as any,
      PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
    }, client as any);

    await storage.delete(path);
    assert.equal(r2.objects.has(path), false, provider);
    assert.equal(supabasePresent, false, provider);
    assert.equal(removeCalls, 1, provider);
  }
});

test("payment proof signing and serving fail with 503 without PAYMENT_TOKEN_SECRET", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "error", (line: unknown) => { logs.push(String(line)); });
  const supabaseKey = "supabase-service-role-test-key";
  const r2 = new MemoryR2();
  await r2.put("account-a/order-a", new TextEncoder().encode("proof"), {
    httpMetadata: { contentType: "image/jpeg" },
  });
  const env: CloudflareEnv = {
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: r2 as any,
    SUPABASE_SECRET_KEY: supabaseKey,
    SUPABASE_SERVICE_ROLE_KEY: supabaseKey,
  };
  const client = {
    storage: {
      from() {
        return { async createSignedUrl() { throw new Error("must not sign with the Supabase key"); } };
      },
    },
  };
  const storage = createR2PaymentProofStorage(env, client as any);
  await assert.rejects(
    storage.createUrl("account-a/order-a"),
    (error: any) => error.statusCode === 503 && error.reason === "payment_token_secret_missing",
  );
  const served = await handlePaymentProofRequest(
    new Request("https://candidate.example/api/manual-payment-proof?path=account-a%2Forder-a&exp=9999999999&sig=abc"),
    env,
  );
  assert.equal(served.status, 503);
  assert.equal(logs.length, 2);
  for (const line of logs) {
    assert.match(line, /payment_token_secret_missing/);
    assert.equal(line.includes(supabaseKey), false);
  }
});

test("payment proof signing and serving work when PAYMENT_TOKEN_SECRET is set", async () => {
  const r2 = new MemoryR2();
  await r2.put("account-a/order-a", new TextEncoder().encode("proof"), {
    httpMetadata: { contentType: "image/jpeg" },
  });
  const env: CloudflareEnv = {
    ASSETS: { fetch: async () => new Response("asset") },
    R2_PAYMENT_PROOFS: r2 as any,
    PAYMENT_TOKEN_SECRET: "candidate-proof-secret",
    SUPABASE_SECRET_KEY: "supabase-service-role-test-key",
  };
  const storage = createR2PaymentProofStorage(env, {} as any);
  const url = await storage.createUrl("account-a/order-a");
  const parsed = new URL(`https://candidate.example${url}`);
  assert.equal(await verifyPaymentProofUrl({
    path: "account-a/order-a",
    expiresAt: Number(parsed.searchParams.get("exp")),
    signature: String(parsed.searchParams.get("sig")),
    secret: "candidate-proof-secret",
  }), true);
  assert.equal(await verifyPaymentProofUrl({
    path: "account-a/order-a",
    expiresAt: Number(parsed.searchParams.get("exp")),
    signature: String(parsed.searchParams.get("sig")),
    secret: "supabase-service-role-test-key",
  }), false);
  const served = await handlePaymentProofRequest(new Request(`https://candidate.example${url}`), env);
  assert.equal(served.status, 200);
  assert.equal(await served.text(), "proof");
});
