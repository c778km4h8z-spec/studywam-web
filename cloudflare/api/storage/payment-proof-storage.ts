import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding } from "../types.ts";
import {
  isObjectNotFoundError,
  putPrivateR2Object,
  r2WriteFailed,
} from "./r2.ts";
import { paymentServerCopy } from "../../../shared/copy/serverPayment.ts";

export const PAYMENT_PROOF_BUCKET = "payment-proofs";
export const PAYMENT_PROOF_DOWNLOAD_PATH = "/api/manual-payment-proof";
export const PAYMENT_PROOF_URL_TTL_SECONDS = 300;

export interface PaymentProofStorage {
  upload(input: {
    userId: string;
    orderId: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<string>;
  createUrl(path: string): Promise<string>;
  delete(path: string): Promise<void>;
}

function safePaymentProofPath(path: string): boolean {
  return /^[^/]{1,255}\/[^/]{1,255}$/.test(path)
    && !path.includes("..")
    && !path.includes("\\");
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function signatureFor(secret: string, path: string, expiresAt: number) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`payment-proof:${path}:${expiresAt}`),
  );
  return hex(new Uint8Array(signature));
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) {
    result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return result === 0;
}

export async function createPaymentProofUrl(
  path: string,
  secret: string,
  nowMs = Date.now(),
) {
  if (!safePaymentProofPath(path)) throw new Error("invalid_proof_path");
  if (!secret) throw new Error("payment_proof_url_secret_unconfigured");
  const expiresAt = Math.floor(nowMs / 1000) + PAYMENT_PROOF_URL_TTL_SECONDS;
  const signature = await signatureFor(secret, path, expiresAt);
  const query = new URLSearchParams({
    path,
    exp: String(expiresAt),
    sig: signature,
  });
  return `${PAYMENT_PROOF_DOWNLOAD_PATH}?${query.toString()}`;
}

export async function verifyPaymentProofUrl({
  path,
  expiresAt,
  signature,
  secret,
  nowMs = Date.now(),
}: {
  path: string;
  expiresAt: number;
  signature: string;
  secret: string;
  nowMs?: number;
}) {
  if (!safePaymentProofPath(path) || !secret || !Number.isInteger(expiresAt)) return false;
  if (expiresAt <= Math.floor(nowMs / 1000)) return false;
  const expected = await signatureFor(secret, path, expiresAt);
  return constantTimeEqual(expected, signature);
}

/**
 * 付款签名只使用 PAYMENT_TOKEN_SECRET，不回退到 Supabase 服务密钥。
 * 缺失时写一行不含密钥的日志，并抛出 503（调用方直接结束请求，不再签发或验证）。
 */
export function requirePaymentTokenSecret(env: CloudflareEnv, where: string): string {
  const secret = String(env.PAYMENT_TOKEN_SECRET || "").trim();
  if (secret) return secret;
  console.error(JSON.stringify({ event: "payment_token_secret_missing", where }));
  throw Object.assign(new Error(paymentServerCopy.serverBusy), {
    statusCode: 503,
    reason: "payment_token_secret_missing",
  });
}

function supabasePath(client: SupabaseClient) {
  return client.storage.from(PAYMENT_PROOF_BUCKET);
}

export function createR2PaymentProofStorage(
  env: CloudflareEnv,
  client: SupabaseClient,
): PaymentProofStorage {
  const bucket = env.R2_PAYMENT_PROOFS;

  return {
    async upload({ userId, orderId, bytes, contentType }) {
      const path = `${userId}/${orderId}`;
      try {
        if (!bucket) throw new Error("r2_binding_missing");
        await putPrivateR2Object(bucket, path, bytes, {
          accountId: userId,
          contentType,
          kind: "payment-proof",
          cacheControl: "private, no-store",
        });
        return path;
      } catch (error) {
        throw r2WriteFailed("payment-proof", error);
      }
    },

    async createUrl(path) {
      if (!safePaymentProofPath(path)) throw new Error("invalid_proof_path");
      let exists = false;
      if (bucket) {
        try {
          exists = Boolean(await bucket.head(path));
        } catch {
          // An R2 read failure is allowed to fall back to the historical provider.
        }
      }
      if (exists) {
        return createPaymentProofUrl(path, requirePaymentTokenSecret(env, "payment-proof-storage.createUrl"));
      }
      const { data, error } = await supabasePath(client).createSignedUrl(path, PAYMENT_PROOF_URL_TTL_SECONDS);
      if (error) throw error;
      return data.signedUrl;
    },

    async delete(path) {
      if (!safePaymentProofPath(path)) throw new Error("invalid_proof_path");
      const errors: unknown[] = [];
      if (bucket) {
        try {
          await bucket.delete(path);
        } catch (error) {
          if (!isObjectNotFoundError(error)) errors.push(error);
        }
      }
      try {
        const { error } = await supabasePath(client).remove([path]);
        if (error && !isObjectNotFoundError(error)) errors.push(error);
      } catch (error) {
        if (!isObjectNotFoundError(error)) errors.push(error);
      }
      if (errors.length) throw errors[0];
    },
  };
}

export function paymentProofR2Bucket(env: CloudflareEnv): CloudflareR2BucketBinding | undefined {
  return env.R2_PAYMENT_PROOFS;
}
