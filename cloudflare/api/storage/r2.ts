import type { CloudflareR2BucketBinding } from "../types.ts";

import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
export const R2_ACCOUNT_METADATA_KEY = "account_id";
export const R2_WRITE_FAILED_REASON = "r2_write_failed";

type R2WriteKind = "wrong-book-image" | "payment-proof";

/**
 * Convert provider failures into the stable, retryable public storage error.
 * The provider's original error is intentionally not included in the response
 * or logs because it may contain implementation details or sensitive values.
 */
export function r2WriteFailed(kind: R2WriteKind, cause?: unknown) {
  console.error(JSON.stringify({
    message: "R2 object write failed",
    reason: R2_WRITE_FAILED_REASON,
    kind,
    cause: cause instanceof Error ? cause.name : "unknown",
  }));
  return Object.assign(new Error(cloudServerCopy.fileStoreUnavailable), {
    statusCode: 503,
    reason: R2_WRITE_FAILED_REASON,
    retryable: true,
  });
}

// Only "this object is already gone" counts as a finished delete. A missing bucket, a wrong binding, a 404 from a
// proxy or any other error that merely contains "not found" stays an error, so the copy is retried, not left behind.
export function isObjectNotFoundError(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message || error || "");
  if (/bucket/i.test(message)) return false;
  return /\b(object|key|file)\s+not[\s_-]*found\b|no[\s_-]*such[\s_-]*key|(object|key) does not exist/i.test(message);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function putPrivateR2Object(
  bucket: CloudflareR2BucketBinding,
  key: string,
  bytes: Uint8Array,
  {
    accountId,
    contentType,
    cacheControl = "private, no-store",
    kind,
  }: {
    accountId: string;
    contentType: string;
    cacheControl?: string;
    kind: string;
  },
) {
  const sha256 = await sha256Hex(bytes);
  await bucket.put(key, bytes, {
    httpMetadata: { contentType, cacheControl },
    customMetadata: {
      [R2_ACCOUNT_METADATA_KEY]: accountId,
      content_type: contentType,
      kind,
      byte_size: String(bytes.byteLength),
      sha256,
    },
  });
  return { key, byteSize: bytes.byteLength, sha256 };
}

export async function deleteR2Objects(
  bucket: CloudflareR2BucketBinding | undefined,
  keys: string[],
) {
  if (bucket && keys.length) await bucket.delete(keys);
}

export async function deleteR2Prefix(
  bucket: CloudflareR2BucketBinding | undefined,
  prefix: string,
) {
  if (!bucket) return;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    const keys = (page.objects || []).map((object) => object.key).filter(Boolean);
    if (keys.length) await bucket.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
